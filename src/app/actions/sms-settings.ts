"use server";

import { revalidatePath } from "next/cache";
import { AUDIT_ACTIONS } from "@/lib/audit/types";
import { recordAuditEvent } from "@/lib/audit/log";
import { canSendSmsBroadcasts } from "@/lib/auth/broadcasts";
import { requireAuthSession } from "@/lib/auth/session";
import { toActionErrorMessage } from "@/lib/errors/client-message";
import { SailupApiError, SailupClient } from "@/lib/sms/providers/sailup";
import { decryptSecret, encryptSecret } from "@/lib/sms/secrets";
import {
  fetchOrganizationSmsSettings,
  getSharedSailupConfig,
} from "@/lib/sms/settings";
import { createClient } from "@/lib/supabase/server";
import { smsSettingsSchema } from "@/lib/validations/sms-settings";

type ActionResult<T = undefined> =
  | { success: true; data?: T }
  | { success: false; error: string };

export type SailupConnectionCheck = {
  balance: number;
  senderIds: Array<{
    name: string;
    status: string;
    statusReason: string | null;
  }>;
  configuredSenderId: string | null;
  configuredSenderStatus: string | null;
  usingSharedKey: boolean;
};

async function requireSmsSettingsAccess() {
  const session = await requireAuthSession();
  if (!canSendSmsBroadcasts({ telepastor: session.telepastor })) {
    return null;
  }
  return session;
}

export async function saveSmsSettingsAction(
  values: unknown,
): Promise<ActionResult> {
  const session = await requireSmsSettingsAccess();
  if (!session) {
    return { success: false, error: "Only Super Admins can change SMS settings." };
  }

  const parsed = smsSettingsSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid SMS settings.",
    };
  }

  const organizationId = session.telepastor.organization_id;
  const { senderId, apiKey, testMode } = parsed.data;

  try {
    const existing = await fetchOrganizationSmsSettings(organizationId);
    const hasApiKey =
      Boolean(apiKey) ||
      Boolean(existing?.api_key_ciphertext) ||
      Boolean(getSharedSailupConfig());

    if (!testMode && !hasApiKey) {
      return {
        success: false,
        error: "Add the Sailup API key before turning test mode off.",
      };
    }

    const supabase = await createClient();
    const { error } = await supabase.from("organization_sms_settings").upsert(
      {
        organization_id: organizationId,
        provider: "sailup",
        sender_id: senderId,
        test_mode: testMode,
        updated_by: session.telepastor.id,
        ...(apiKey
          ? {
              api_key_ciphertext: encryptSecret(apiKey),
              api_key_last4: apiKey.slice(-4),
            }
          : {}),
      },
      { onConflict: "organization_id" },
    );

    if (error) {
      return {
        success: false,
        error: toActionErrorMessage(error, "Failed to save SMS settings."),
      };
    }

    await recordAuditEvent({
      actorId: session.telepastor.id,
      action: AUDIT_ACTIONS.SMS_SETTINGS_UPDATED,
      entityType: "organization_sms_settings",
      entityId: organizationId,
      metadata: {
        senderId,
        testMode,
        apiKeyChanged: Boolean(apiKey),
      },
    });

    revalidatePath("/broadcasts");
    revalidatePath("/broadcasts/settings");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Failed to save SMS settings."),
    };
  }
}

/** Calls Sailup with the saved key: credit balance and sender ID approval. */
export async function checkSailupConnectionAction(): Promise<
  ActionResult<SailupConnectionCheck>
> {
  const session = await requireSmsSettingsAccess();
  if (!session) {
    return { success: false, error: "Only Super Admins can check SMS settings." };
  }

  try {
    const settings = await fetchOrganizationSmsSettings(
      session.telepastor.organization_id,
    );

    const shared = getSharedSailupConfig();
    const usingSharedKey = !settings?.api_key_ciphertext;
    const apiKey = settings?.api_key_ciphertext
      ? decryptSecret(settings.api_key_ciphertext)
      : shared?.apiKey;

    if (!apiKey) {
      return { success: false, error: "Save a Sailup API key first." };
    }

    const senderId = settings?.sender_id ?? shared?.senderId ?? null;
    const client = new SailupClient(apiKey);
    const [balance, senderIds] = await Promise.all([
      client.getBalance(),
      client.listSenderIds(),
    ]);

    const configured = senderId
      ? senderIds.find(
          (sender) => sender.name.toLowerCase() === senderId.toLowerCase(),
        )
      : undefined;

    return {
      success: true,
      data: {
        balance: balance.balance,
        senderIds: senderIds.map((sender) => ({
          name: sender.name,
          status: sender.status,
          statusReason: sender.status_reason,
        })),
        configuredSenderId: senderId,
        configuredSenderStatus: configured?.status ?? null,
        usingSharedKey,
      },
    };
  } catch (error) {
    if (error instanceof SailupApiError) {
      return { success: false, error: error.message };
    }
    return {
      success: false,
      error: toActionErrorMessage(error, "Could not check the Sailup connection."),
    };
  }
}

/** Deletes the organization's own API key so it uses the shared one (SAILUP_API_KEY). */
export async function removeSmsApiKeyAction(): Promise<ActionResult> {
  const session = await requireSmsSettingsAccess();
  if (!session) {
    return { success: false, error: "Only Super Admins can change SMS settings." };
  }

  const organizationId = session.telepastor.organization_id;
  const supabase = await createClient();
  const { error } = await supabase
    .from("organization_sms_settings")
    .update({
      api_key_ciphertext: null,
      api_key_last4: null,
      updated_by: session.telepastor.id,
    })
    .eq("organization_id", organizationId);

  if (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Failed to remove the API key."),
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.SMS_SETTINGS_UPDATED,
    entityType: "organization_sms_settings",
    entityId: organizationId,
    metadata: { apiKeyRemoved: true },
  });

  revalidatePath("/broadcasts");
  revalidatePath("/broadcasts/settings");
  return { success: true };
}
