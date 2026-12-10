import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

export type OrganizationSmsSettingsRow =
  Database["public"]["Tables"]["organization_sms_settings"]["Row"];

/** Settings as shown in the UI: never includes secrets or ciphertext. */
export type SmsSettingsView = {
  senderId: string | null;
  apiKeyLast4: string | null;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  testMode: boolean;
  updatedAt: string | null;
};

export const SENDER_ID_PATTERN = /^[A-Za-z0-9 ]{1,11}$/;

export type SharedSailupConfig = {
  apiKey: string;
  /** Sender ID for organizations that haven't set their own. */
  senderId: string | null;
};

/**
 * Sailup account shared by every organization that hasn't saved its own API
 * key: `SAILUP_API_KEY` and optional `SAILUP_SENDER_ID` in the server env.
 */
export function getSharedSailupConfig(): SharedSailupConfig | null {
  const apiKey = process.env.SAILUP_API_KEY?.trim();
  if (!apiKey) return null;

  const senderId = process.env.SAILUP_SENDER_ID?.trim() || null;
  return {
    apiKey,
    senderId: senderId && SENDER_ID_PATTERN.test(senderId) ? senderId : null,
  };
}

export async function fetchOrganizationSmsSettings(
  organizationId: string,
  client?: SupabaseClient<Database>,
): Promise<OrganizationSmsSettingsRow | null> {
  const supabase = client ?? (await createClient());
  const { data, error } = await supabase
    .from("organization_sms_settings")
    .select("*")
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data;
}

export function toSmsSettingsView(
  row: OrganizationSmsSettingsRow | null,
): SmsSettingsView {
  return {
    senderId: row?.sender_id ?? null,
    apiKeyLast4: row?.api_key_last4 ?? null,
    hasApiKey: Boolean(row?.api_key_ciphertext),
    hasWebhookSecret: Boolean(row?.webhook_secret_ciphertext),
    testMode: row?.test_mode ?? true,
    updatedAt: row?.updated_at ?? null,
  };
}
