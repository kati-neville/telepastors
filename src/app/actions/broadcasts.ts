"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  resolveBroadcastRecipients,
  type BroadcastRecipient,
  type ResolvedBroadcastRecipients,
} from "@/lib/broadcasts/recipients";
import { canSendSmsBroadcasts } from "@/lib/auth/broadcasts";
import { AUDIT_ACTIONS } from "@/lib/audit/types";
import { recordAuditEvent } from "@/lib/audit/log";
import { requireAuthSession } from "@/lib/auth/session";
import { toActionErrorMessage } from "@/lib/errors/client-message";
import { getSmsProviderForOrganization } from "@/lib/sms/get-provider";
import {
  estimateSmsUnits,
  personalizeBroadcastMessage,
} from "@/lib/sms/message-utils";
import { SmsProviderNotConfiguredError, type SmsProvider } from "@/lib/sms/types";
import { getSmsProviderStatusMessage } from "@/lib/sms/unconfigured-provider";
import { buildScopeConfig } from "@/lib/queries/broadcasts";
import { createClient } from "@/lib/supabase/server";
import {
  broadcastComposerSchema,
  type BroadcastComposerValues,
} from "@/lib/validations/broadcasts";
import type { AuthSession, BroadcastPreview } from "@/types/domain";

type ActionResult<T = undefined> =
  | { success: true; data?: T }
  | { success: false; error: string };

export async function requireBroadcastsAccess() {
  const session = await requireAuthSession();
  const context = { telepastor: session.telepastor };

  if (!canSendSmsBroadcasts(context)) {
    redirect("/dashboard");
  }

  return { session, context };
}

type PreparedBroadcast = {
  session: AuthSession;
  values: BroadcastComposerValues;
  resolved: ResolvedBroadcastRecipients;
  bodies: string[];
  estimatedSmsUnits: number;
};

async function prepareBroadcast(
  values: unknown,
): Promise<ActionResult<PreparedBroadcast>> {
  const session = await requireAuthSession();
  if (!canSendSmsBroadcasts({ telepastor: session.telepastor })) {
    return { success: false, error: "You are not allowed to send SMS broadcasts." };
  }

  const parsed = broadcastComposerSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid broadcast request.",
    };
  }

  // A retry goes to numbers looked up from the earlier broadcast, saved like typed-in numbers.
  const input: BroadcastComposerValues = parsed.data.retryOf
    ? { ...parsed.data, audience: "MANUAL_NUMBERS", phoneNumbers: undefined }
    : parsed.data;

  let resolved: ResolvedBroadcastRecipients;
  try {
    resolved = await resolveBroadcastRecipients({
      audience: input.audience,
      phoneNumbers: input.phoneNumbers,
      retryOf: input.retryOf,
      organizationId: session.telepastor.organization_id,
      senderId: session.telepastor.id,
    });
  } catch (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Failed to load recipients."),
    };
  }

  if (resolved.recipients.length === 0) {
    return {
      success: false,
      error: input.retryOf
        ? "Everyone in the earlier broadcast already got it."
        : resolved.skippedNoPhone > 0
          ? "No one in this group has a usable phone number."
          : "No active members are in this group.",
    };
  }

  const bodies = resolved.recipients.map((recipient) =>
    personalizeBroadcastMessage(input.message, {
      name: recipient.name,
      campaignName: resolved.campaignName,
    }),
  );

  return {
    success: true,
    data: {
      session,
      values: input,
      resolved,
      bodies,
      estimatedSmsUnits: bodies.reduce(
        (total, body) => total + estimateSmsUnits(body, 1),
        0,
      ),
    },
  };
}

export async function previewBroadcastAction(
  values: unknown,
): Promise<ActionResult<BroadcastPreview>> {
  const prepared = await prepareBroadcast(values);
  if (!prepared.success) return prepared;

  const { session, values: input, resolved, bodies, estimatedSmsUnits } =
    prepared.data!;
  const provider = await getSmsProviderForOrganization(
    session.telepastor.organization_id,
  );
  const creditBalance =
    provider.mode === "live" ? await readCreditBalance(provider.provider) : null;

  return {
    success: true,
    data: {
      recipientCount: resolved.recipients.length,
      estimatedSmsUnits,
      messagePreview: bodies[0] ?? "",
      sampleRecipientName: resolved.recipients[0]?.name ?? null,
      skippedNoPhone: resolved.skippedNoPhone,
      skippedDuplicatePhone: resolved.skippedDuplicatePhone,
      recipientPhones:
        input.audience === "MANUAL_NUMBERS"
          ? resolved.recipients.map((recipient) => recipient.phone_normalized)
          : [],
      providerConfigured: provider.provider.isConfigured,
      providerMode: provider.mode,
      providerName: provider.label,
      creditBalance,
    },
  };
}

/** Best effort: null when the provider has no balance or Sailup doesn't answer. */
async function readCreditBalance(provider: SmsProvider): Promise<number | null> {
  if (!provider.getCreditBalance) return null;
  try {
    return await provider.getCreditBalance();
  } catch (error) {
    console.error("[broadcasts] credit balance", error);
    return null;
  }
}

function insufficientCreditsMessage(needed: number, balance: number) {
  return `Not enough SMS credits: this broadcast needs about ${needed.toLocaleString()} and you have ${balance.toLocaleString()}. Top up your Sailup account, or send to fewer people or a shorter message.`;
}

export async function confirmBroadcastAction(
  values: unknown,
): Promise<ActionResult<{ broadcastId: string; status: string }>> {
  const prepared = await prepareBroadcast(values);
  if (!prepared.success) return prepared;

  const {
    session,
    values: input,
    resolved,
    bodies,
    estimatedSmsUnits,
  } = prepared.data!;
  const recipients = resolved.recipients;

  const { provider, statusMessage } = await getSmsProviderForOrganization(
    session.telepastor.organization_id,
  );
  const unavailableMessage = statusMessage ?? getSmsProviderStatusMessage();

  // Checked again here: the balance may have changed since the preview.
  const creditBalance = provider.isConfigured
    ? await readCreditBalance(provider)
    : null;
  if (creditBalance !== null && creditBalance < estimatedSmsUnits) {
    return {
      success: false,
      error: insufficientCreditsMessage(estimatedSmsUnits, creditBalance),
    };
  }
  const supabase = await createClient();
  const now = new Date().toISOString();

  const { data: broadcast, error: broadcastError } = await supabase
    .from("sms_broadcasts")
    .insert({
      organization_id: session.telepastor.organization_id,
      message: input.message,
      campaign_id: null,
      recipient_scope: input.audience,
      scope_config: buildScopeConfig({
        audience: input.audience,
        phones:
          input.audience === "MANUAL_NUMBERS"
            ? recipients.map((recipient) => recipient.phone_normalized)
            : undefined,
      }),
      recipient_count: recipients.length,
      estimated_sms_units: estimatedSmsUnits,
      provider: provider.isConfigured ? provider.name : null,
      status: provider.isConfigured ? "SENDING" : "UNAVAILABLE",
      pending_count: recipients.length,
      created_by: session.telepastor.id,
      confirmed_at: now,
      error_message: provider.isConfigured ? null : unavailableMessage,
    })
    .select("id, status")
    .single();

  if (broadcastError || !broadcast) {
    return {
      success: false,
      error: toActionErrorMessage(broadcastError, "Failed to create broadcast record."),
    };
  }

  const { data: recipientRows, error: recipientsError } = await supabase
    .from("sms_broadcast_recipients")
    .insert(
      recipients.map((recipient: BroadcastRecipient) => ({
        broadcast_id: broadcast.id,
        contact_id: null,
        telepastor_id: recipient.telepastorId,
        phone_normalized: recipient.phone_normalized,
        contact_name: recipient.name,
        status: provider.isConfigured ? ("PENDING" as const) : ("SKIPPED" as const),
        error_message: provider.isConfigured ? null : unavailableMessage,
      })),
    )
    .select("id, phone_normalized");

  if (recipientsError || !recipientRows) {
    await supabase.from("sms_broadcasts").delete().eq("id", broadcast.id);
    return {
      success: false,
      error: toActionErrorMessage(recipientsError, "Failed to save recipients."),
    };
  }

  // Phone numbers are unique within a broadcast (duplicates are removed).
  const rowIdByPhone = new Map(
    recipientRows.map((row) => [row.phone_normalized, row.id]),
  );

  const auditBase = {
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.SMS_BROADCAST_INITIATED,
    entityType: "sms_broadcast",
    entityId: broadcast.id,
  };

  if (!provider.isConfigured) {
    await supabase
      .from("sms_broadcasts")
      .update({ failed_count: 0, pending_count: 0, completed_at: now })
      .eq("id", broadcast.id);

    revalidatePath("/broadcasts");
    revalidatePath(`/broadcasts/${broadcast.id}`);

    await recordAuditEvent({
      ...auditBase,
      metadata: {
        status: "UNAVAILABLE",
        recipientCount: recipients.length,
        audience: input.audience,
        providerConfigured: false,
      },
    });

    return {
      success: true,
      data: { broadcastId: broadcast.id, status: "UNAVAILABLE" },
    };
  }

  try {
    const bulkResult = await provider.sendBulk({
      messages: recipients.map((recipient, index) => ({
        to: recipient.phone_normalized,
        body: bodies[index]!,
        metadata: recipient.telepastorId
          ? { telepastorId: recipient.telepastorId }
          : undefined,
      })),
    });

    let deliveredCount = 0;
    let failedCount = 0;
    let pendingCount = 0;

    const recipientUpdates = bulkResult.results.map((result, index) => {
      const recipient = recipients[index];
      const rowId = recipient
        ? rowIdByPhone.get(recipient.phone_normalized)
        : undefined;
      if (!rowId) return null;

      let recipientStatus: "SENT" | "DELIVERED" | "FAILED" = "SENT";
      if (!result.success) {
        recipientStatus = "FAILED";
        failedCount += 1;
      } else if (result.status === "delivered") {
        recipientStatus = "DELIVERED";
        deliveredCount += 1;
      } else {
        pendingCount += 1;
      }

      return supabase
        .from("sms_broadcast_recipients")
        .update({
          status: recipientStatus,
          provider_message_id: result.messageId ?? null,
          error_message: result.error ?? null,
          sent_at: result.success ? now : null,
          delivered_at: result.status === "delivered" ? now : null,
        })
        .eq("id", rowId);
    });

    await Promise.all(recipientUpdates.filter(Boolean));

    const finalStatus =
      failedCount === recipients.length ? "FAILED" : "COMPLETED";

    await supabase
      .from("sms_broadcasts")
      .update({
        status: finalStatus,
        delivered_count: deliveredCount,
        failed_count: failedCount,
        pending_count: pendingCount,
        sent_at: now,
        completed_at: now,
      })
      .eq("id", broadcast.id);

    revalidatePath("/broadcasts");
    revalidatePath(`/broadcasts/${broadcast.id}`);

    await recordAuditEvent({
      ...auditBase,
      metadata: {
        status: finalStatus,
        recipientCount: recipients.length,
        audience: input.audience,
        provider: provider.name,
        deliveredCount,
        failedCount,
        pendingCount,
      },
    });

    return {
      success: true,
      data: { broadcastId: broadcast.id, status: finalStatus },
    };
  } catch (error) {
    const message =
      error instanceof SmsProviderNotConfiguredError
        ? getSmsProviderStatusMessage()
        : error instanceof Error
          ? error.message
          : "SMS send failed.";

    await supabase
      .from("sms_broadcasts")
      .update({
        status: "FAILED",
        failed_count: recipients.length,
        pending_count: 0,
        error_message: message,
        completed_at: now,
      })
      .eq("id", broadcast.id);

    await supabase
      .from("sms_broadcast_recipients")
      .update({ status: "FAILED", error_message: message })
      .eq("broadcast_id", broadcast.id);

    revalidatePath("/broadcasts");
    revalidatePath(`/broadcasts/${broadcast.id}`);

    return {
      success: false,
      error: toActionErrorMessage(error, "SMS send failed."),
    };
  }
}
