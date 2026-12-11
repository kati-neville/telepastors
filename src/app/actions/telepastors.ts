"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  resolveHierarchyFields,
  validateCreatePlacement,
  validateHierarchy,
} from "@/lib/auth/hierarchy";
import { AUDIT_ACTIONS } from "@/lib/audit/types";
import { recordAuditEvent } from "@/lib/audit/log";
import {
  canChangeRole,
  canCreateTelepastor,
  canDeleteTelepastor,
  canEditTelepastorProfile,
  canManageTelepastor,
  canToggleTelepastorActive,
  canViewUser,
} from "@/lib/auth/permissions";
import { getDefaultTelepastorPassword } from "@/lib/auth/default-password";
import {
  deleteAuthUser,
  provisionTelepastorAuthUser,
} from "@/lib/auth/provision-auth-user";
import { resetTelepastorPassword } from "@/lib/auth/reset-telepastor-password";
import { requireAuthSession } from "@/lib/auth/session";
import { getTelepastorPhoneNormalized } from "@/lib/telepastors/phone";
import { toActionErrorMessage } from "@/lib/errors/client-message";
import { fetchTelepastorById } from "@/lib/queries/telepastors";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  createTelepastorSchema,
  deleteTelepastorSchema,
  PROFILE_PHOTO_ACCEPT,
  PROFILE_PHOTO_MAX_BYTES,
  toggleActiveSchema,
  updateTelepastorProfileSchema,
  updateTelepastorRoleSchema,
} from "@/lib/validations/telepastors";

type ActionResult =
  | {
      success: true;
      id?: string;
      temporaryPassword?: string;
      phone?: string;
      name?: string;
    }
  | { success: false; error: string };

function revalidateTelepastorPaths(id?: string) {
  revalidatePath("/profile");
  revalidatePath("/telepastors");
  if (id) {
    revalidatePath(`/telepastors/${id}`);
    revalidatePath(`/telepastors/${id}/edit`);
  }
}

export async function createTelepastorAction(
  values: unknown,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };

  if (!canCreateTelepastor(context)) {
    return { success: false, error: "You are not allowed to create Telepastors." };
  }

  const parsed = createTelepastorSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid form data.",
    };
  }

  const supabase = await createClient();
  // Writes use service role after app-level authz; RLS INSERT has historically
  // blocked Governors due to ambiguous "role" column checks.
  const admin = createServiceRoleClient();

  let leaderId = parsed.data.leader_id ?? null;
  let governorId = parsed.data.governor_id ?? null;

  if (parsed.data.role === "TELEPASTOR") {
    if (session.telepastor.role === "LEADER") {
      leaderId = session.telepastor.id;
      governorId = session.telepastor.governor_id;
    } else if (session.telepastor.role === "GOVERNOR") {
      governorId = session.telepastor.id;
    }
  }

  if (parsed.data.role === "LEADER" && session.telepastor.role === "GOVERNOR") {
    governorId = session.telepastor.id;
  }

  let leaderRecord = null;
  let governorRecord = null;

  if (leaderId) {
    const { data } = await supabase
      .from("telepastors")
      .select("id, role, governor_id, leader_id")
      .eq("id", leaderId)
      .maybeSingle();
    leaderRecord = data;
    if (
      parsed.data.role === "TELEPASTOR" &&
      leaderRecord?.governor_id &&
      (!governorId || governorId === leaderRecord.governor_id)
    ) {
      governorId = leaderRecord.governor_id;
    }
  }

  if (governorId) {
    const { data } = await supabase
      .from("telepastors")
      .select("id, role, governor_id, leader_id")
      .eq("id", governorId)
      .maybeSingle();
    governorRecord = data;
  }

  const hierarchyError = validateHierarchy({
    role: parsed.data.role,
    leader_id: leaderId,
    governor_id: governorId,
  });

  if (hierarchyError) {
    return { success: false, error: hierarchyError };
  }

  const hierarchy = resolveHierarchyFields({
    role: parsed.data.role,
    leader_id: leaderId,
    governor_id: governorId,
  });

  const placementError = validateCreatePlacement(
    session.telepastor,
    {
      role: parsed.data.role,
      leader_id: hierarchy.leader_id,
      governor_id: hierarchy.governor_id,
    },
    leaderRecord,
    governorRecord,
  );

  if (placementError) {
    return { success: false, error: placementError };
  }

  if (parsed.data.role === "LEADER" && !hierarchy.governor_id) {
    return {
      success: false,
      error: "Leaders must be assigned to a Governor.",
    };
  }

  if (parsed.data.role === "TELEPASTOR" && !hierarchy.governor_id) {
    return {
      success: false,
      error: "Telepastors must be assigned to a Governor.",
    };
  }

  let phoneNormalized: string;

  try {
    phoneNormalized = getTelepastorPhoneNormalized(parsed.data.phone);
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Enter a valid phone number.",
    };
  }

  const { data, error } = await admin
    .from("telepastors")
    .insert({
      organization_id: session.telepastor.organization_id,
      name: parsed.data.name,
      phone: parsed.data.phone,
      phone_normalized: phoneNormalized,
      address: parsed.data.address || null,
      role: parsed.data.role,
      leader_id: hierarchy.leader_id,
      governor_id: hierarchy.governor_id,
      is_active: true,
      must_change_password: true,
    })
    .select("id")
    .single();

  if (error || !data) {
    console.error("[createTelepastorAction] insert failed", {
      code: error && "code" in error ? error.code : undefined,
      message: error?.message,
      details: error && "details" in error ? error.details : undefined,
      hint: error && "hint" in error ? error.hint : undefined,
      role: parsed.data.role,
      actorRole: session.telepastor.role,
      actorId: session.telepastor.id,
      governorId: hierarchy.governor_id,
      leaderId: hierarchy.leader_id,
    });

    return {
      success: false,
      error: toActionErrorMessage(error, "Unable to create Telepastor."),
    };
  }

  const temporaryPassword = getDefaultTelepastorPassword();

  try {
    const { authUserId } = await provisionTelepastorAuthUser({
      telepastorId: data.id,
      phoneNormalized,
      password: temporaryPassword,
    });

    const { error: linkError } = await admin
      .from("telepastors")
      .update({
        auth_user_id: authUserId,
      })
      .eq("id", data.id);

    if (linkError) {
      await deleteAuthUser(authUserId);
      await admin.from("telepastors").delete().eq("id", data.id);
      return {
        success: false,
        error: toActionErrorMessage(
          linkError,
          "Unable to link the new sign-in account.",
        ),
      };
    }
  } catch (provisionError) {
    await admin.from("telepastors").delete().eq("id", data.id);
    return {
      success: false,
      error:
        provisionError instanceof Error
          ? provisionError.message
          : "Unable to create the sign-in account.",
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.TELEPASTOR_CREATED,
    entityType: "telepastor",
    entityId: data.id,
    metadata: {
      name: parsed.data.name,
      role: parsed.data.role,
      accountProvisioned: true,
    },
  });

  revalidateTelepastorPaths(data.id);

  return {
    success: true,
    id: data.id,
    temporaryPassword,
    phone: parsed.data.phone,
    name: parsed.data.name,
  };
}

export async function updateTelepastorProfileAction(
  id: string,
  values: unknown,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };
  const existing = await fetchTelepastorById(id);

  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canEditTelepastorProfile(context, existing)) {
    return { success: false, error: "You are not allowed to edit this profile." };
  }

  const parsed = updateTelepastorProfileSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid form data.",
    };
  }

  const supabase = await createClient();
  let phoneNormalized: string;

  try {
    phoneNormalized = getTelepastorPhoneNormalized(parsed.data.phone);
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Enter a valid phone number.",
    };
  }

  const { error } = await supabase
    .from("telepastors")
    .update({
      name: parsed.data.name,
      phone: parsed.data.phone,
      phone_normalized: phoneNormalized,
      address: parsed.data.address || null,
      date_of_birth: parsed.data.date_of_birth || null,
      occupation: parsed.data.occupation || null,
    })
    .eq("id", id);

  if (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Unable to update profile."),
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.TELEPASTOR_PROFILE_UPDATED,
    entityType: "telepastor",
    entityId: id,
    metadata: { name: parsed.data.name },
  });

  revalidateTelepastorPaths(id);
  return { success: true, id };
}

export async function updateTelepastorRoleAction(
  id: string,
  values: unknown,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };
  const existing = await fetchTelepastorById(id);

  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canChangeRole(context)) {
    return {
      success: false,
      error: "Only Super Admins can change ministry roles.",
    };
  }

  if (existing.role === "SUPER_ADMIN") {
    return {
      success: false,
      error: "Super Admin roles cannot be changed from the directory.",
    };
  }

  const parsed = updateTelepastorRoleSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid role change request.",
    };
  }

  const hierarchyError = validateHierarchy({
    role: parsed.data.role,
    leader_id: parsed.data.leader_id ?? null,
    governor_id: parsed.data.governor_id ?? null,
  });

  if (hierarchyError) {
    return { success: false, error: hierarchyError };
  }

  let hierarchy = resolveHierarchyFields({
    role: parsed.data.role,
    leader_id: parsed.data.leader_id,
    governor_id: parsed.data.governor_id,
  });

  const supabase = await createClient();

  if (parsed.data.role === "TELEPASTOR" && hierarchy.leader_id) {
    const { data: leaderRecord } = await supabase
      .from("telepastors")
      .select("governor_id")
      .eq("id", hierarchy.leader_id)
      .maybeSingle();

    if (leaderRecord?.governor_id) {
      hierarchy = {
        ...hierarchy,
        governor_id: leaderRecord.governor_id,
      };
    }
  }

  const { error } = await supabase
    .from("telepastors")
    .update({
      role: parsed.data.role,
      leader_id: hierarchy.leader_id,
      governor_id: hierarchy.governor_id,
    })
    .eq("id", id);

  if (error) {
    return { success: false, error: toActionErrorMessage(error, "Unable to change role.") };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.TELEPASTOR_ROLE_CHANGED,
    entityType: "telepastor",
    entityId: id,
    metadata: {
      previousRole: existing.role,
      newRole: parsed.data.role,
      name: existing.name,
    },
  });

  revalidateTelepastorPaths(id);
  return { success: true, id };
}

export async function toggleTelepastorActiveAction(
  id: string,
  values: unknown,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };
  const existing = await fetchTelepastorById(id);

  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canToggleTelepastorActive(context, existing)) {
    return {
      success: false,
      error: "You are not allowed to change this member's status.",
    };
  }

  if (existing.role === "SUPER_ADMIN") {
    return {
      success: false,
      error: "Super Admin accounts cannot be deactivated from the directory.",
    };
  }

  const parsed = toggleActiveSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Confirmation is required.",
    };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("telepastors")
    .update({ is_active: parsed.data.is_active })
    .eq("id", id);

  if (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Unable to change member status."),
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: parsed.data.is_active
      ? AUDIT_ACTIONS.TELEPASTOR_ACTIVATED
      : AUDIT_ACTIONS.TELEPASTOR_DEACTIVATED,
    entityType: "telepastor",
    entityId: id,
    metadata: { name: existing.name },
  });

  revalidateTelepastorPaths(id);
  return { success: true, id };
}

export async function deleteTelepastorAction(
  id: string,
  values: unknown,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };
  const existing = await fetchTelepastorById(id);

  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canDeleteTelepastor(context, existing)) {
    return {
      success: false,
      error: "Only Super Admins can permanently delete members.",
    };
  }

  const parsed = deleteTelepastorSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Confirmation is required.",
    };
  }

  if (
    parsed.data.confirmName.trim().toLocaleLowerCase() !==
    existing.name.trim().toLocaleLowerCase()
  ) {
    return {
      success: false,
      error: "Typed name does not match this member. Deletion cancelled.",
    };
  }

  const admin = createServiceRoleClient();

  const reassignToId = parsed.data.reassignToId ?? null;
  let movedCount = 0;
  let movedToName: string | null = null;

  if (reassignToId) {
    if (existing.role !== "LEADER" && existing.role !== "GOVERNOR") {
      return {
        success: false,
        error: "Only leaders and governors have members to move.",
      };
    }

    if (reassignToId === id) {
      return {
        success: false,
        error: "Choose someone other than the member being deleted.",
      };
    }

    const { data: target, error: targetError } = await admin
      .from("telepastors")
      .select("id, name, role, is_active, governor_id, organization_id")
      .eq("id", reassignToId)
      .maybeSingle();

    if (targetError) {
      return {
        success: false,
        error: toActionErrorMessage(targetError, "Unable to check the new account."),
      };
    }

    if (
      !target ||
      target.organization_id !== existing.organization_id ||
      target.role !== existing.role ||
      !target.is_active
    ) {
      return {
        success: false,
        error: `Choose an active ${
          existing.role === "LEADER" ? "leader" : "governor"
        } to move the members to.`,
      };
    }

    // Members keep their own roles: telepastors stay telepastors under the new
    // leader (and that leader's governor); leaders and telepastors under a
    // governor move to the new governor with their teams intact.
    const { data: moved, error: moveError } =
      existing.role === "LEADER"
        ? await admin
            .from("telepastors")
            .update({ leader_id: target.id, governor_id: target.governor_id })
            .eq("leader_id", id)
            .select("id")
        : await admin
            .from("telepastors")
            .update({ governor_id: target.id })
            .eq("governor_id", id)
            .select("id");

    if (moveError) {
      return {
        success: false,
        error: toActionErrorMessage(moveError, "Unable to move the members."),
      };
    }

    movedCount = moved?.length ?? 0;
    movedToName = target.name;
  }

  // Leaders are optional on telepastors — detach anyone left so the leader can be removed.
  const { error: detachLeaderError } = await admin
    .from("telepastors")
    .update({ leader_id: null })
    .eq("leader_id", id);

  if (detachLeaderError) {
    return {
      success: false,
      error: toActionErrorMessage(
        detachLeaderError,
        "Unable to detach members who report to this leader.",
      ),
    };
  }

  // Governors are required — refuse if anyone still sits under this governor.
  const { count: governorDependents, error: governorCountError } = await admin
    .from("telepastors")
    .select("id", { count: "exact", head: true })
    .eq("governor_id", id);

  if (governorCountError) {
    return {
      success: false,
      error: toActionErrorMessage(
        governorCountError,
        "Unable to check members under this governor.",
      ),
    };
  }

  if ((governorDependents ?? 0) > 0) {
    return {
      success: false,
      error: `This governor still has ${governorDependents} member${
        governorDependents === 1 ? "" : "s"
      } assigned. Choose another governor to move them to.`,
    };
  }

  // Clear call/assignment history in small batches first; deleting it all in
  // one statement (via ON DELETE CASCADE) can exceed the statement timeout.
  for (let batch = 0; batch < 1000; batch += 1) {
    const { data: cleared, error: purgeError } = await admin.rpc(
      "purge_telepastor_history_batch",
      { p_telepastor_id: id, p_limit: 500 },
    );

    if (purgeError) {
      return {
        success: false,
        error: toActionErrorMessage(
          purgeError,
          "Unable to clear this member's call history. Nothing else was deleted; try again.",
        ),
      };
    }

    if (!cleared) break;
  }

  // Delete the profile before the sign-in account, so a failure never leaves a
  // profile that can't sign in.
  const { error } = await admin.from("telepastors").delete().eq("id", id);

  if (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Unable to delete this member."),
    };
  }

  let authDeleteFailed = false;
  if (existing.auth_user_id) {
    try {
      await deleteAuthUser(existing.auth_user_id);
    } catch {
      authDeleteFailed = true;
    }
  }

  if (existing.profile_picture_url) {
    const pathMatch = existing.profile_picture_url.match(
      /profile-pictures\/(.+?)(?:\?|$)/,
    );
    const storagePath = pathMatch?.[1];
    if (storagePath) {
      await admin.storage.from("profile-pictures").remove([storagePath]);
    }
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.TELEPASTOR_DELETED,
    entityType: "telepastor",
    entityId: id,
    metadata: {
      name: existing.name,
      phone: existing.phone,
      role: existing.role,
      ...(authDeleteFailed ? { authUserDeleteFailed: true } : {}),
      ...(movedToName
        ? { membersMovedTo: movedToName, membersMovedToId: reassignToId, membersMoved: movedCount }
        : {}),
    },
  });

  revalidateTelepastorPaths();
  return { success: true, id };
}

export async function resetTelepastorPasswordAction(
  id: string,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };
  const existing = await fetchTelepastorById(id);

  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canManageTelepastor(context, existing)) {
    return {
      success: false,
      error: "You are not allowed to reset this member's password.",
    };
  }

  if (existing.role === "SUPER_ADMIN") {
    return {
      success: false,
      error: "Super Admin passwords cannot be reset from the directory.",
    };
  }

  try {
    const result = await resetTelepastorPassword(id);

    await recordAuditEvent({
      actorId: session.telepastor.id,
      action: AUDIT_ACTIONS.TELEPASTOR_PASSWORD_RESET,
      entityType: "telepastor",
      entityId: id,
      metadata: { name: existing.name },
    });

    revalidateTelepastorPaths(id);

    return {
      success: true,
      id: result.telepastorId,
      name: result.name,
      phone: result.phone,
      temporaryPassword: result.temporaryPassword,
    };
  } catch (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Unable to reset password."),
    };
  }
}

export async function uploadProfilePhotoAction(
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };

  const telepastorId = formData.get("telepastorId");
  const file = formData.get("file");

  if (typeof telepastorId !== "string" || !(file instanceof File)) {
    return { success: false, error: "Invalid upload request." };
  }

  const existing = await fetchTelepastorById(telepastorId);
  if (!existing) {
    return { success: false, error: "Telepastor not found." };
  }

  if (!canEditTelepastorProfile(context, existing)) {
    return { success: false, error: "You are not allowed to update this photo." };
  }

  if (!PROFILE_PHOTO_ACCEPT.split(",").includes(file.type)) {
    return {
      success: false,
      error: "Photo must be a JPEG, PNG, or WebP image.",
    };
  }

  if (file.size > PROFILE_PHOTO_MAX_BYTES) {
    return { success: false, error: "Photo must be 2MB or smaller." };
  }

  const extension = file.type.split("/")[1]?.replace("jpeg", "jpg") ?? "jpg";
  const path = `${telepastorId}/avatar.${extension}`;

  const supabase = await createClient();
  const { error: uploadError } = await supabase.storage
    .from("profile-pictures")
    .upload(path, file, {
      upsert: true,
      contentType: file.type,
    });

  if (uploadError) {
    return {
      success: false,
      error: toActionErrorMessage(uploadError, "Unable to upload photo."),
    };
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from("profile-pictures").getPublicUrl(path);

  const cacheBustedUrl = `${publicUrl}?t=${Date.now()}`;

  const { error: updateError } = await supabase
    .from("telepastors")
    .update({ profile_picture_url: cacheBustedUrl })
    .eq("id", telepastorId);

  if (updateError) {
    return {
      success: false,
      error: toActionErrorMessage(updateError, "Unable to save photo."),
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.TELEPASTOR_PHOTO_UPDATED,
    entityType: "telepastor",
    entityId: telepastorId,
  });

  revalidateTelepastorPaths(telepastorId);
  return { success: true, id: telepastorId };
}

export async function requireProfileAccess() {
  const session = await requireAuthSession();
  const telepastor = await fetchTelepastorById(session.telepastor.id);

  if (!telepastor) {
    redirect("/login?error=profile_missing");
  }

  return { session, telepastor };
}

export async function requireTelepastorAccess(id: string) {
  const session = await requireAuthSession();
  const telepastor = await fetchTelepastorById(id);

  if (
    !telepastor ||
    !canViewUser(
      { telepastor: session.telepastor },
      telepastor,
      telepastor.leader,
    )
  ) {
    redirect("/telepastors");
  }

  return { session, telepastor };
}

export async function requireTelepastorEditAccess(id: string) {
  const { session, telepastor } = await requireTelepastorAccess(id);

  if (!canEditTelepastorProfile({ telepastor: session.telepastor }, telepastor)) {
    redirect(`/telepastors/${id}`);
  }

  return { session, telepastor };
}

export async function requireTelepastorManageAccess(id: string) {
  const { session, telepastor } = await requireTelepastorAccess(id);

  if (!canManageTelepastor({ telepastor: session.telepastor }, telepastor)) {
    redirect(`/telepastors/${id}`);
  }

  return { session, telepastor };
}
