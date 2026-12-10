import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { SailupSmsProvider } from "@/lib/sms/providers/sailup";
import { TestModeSmsProvider } from "@/lib/sms/providers/test-mode";
import { decryptSecret } from "@/lib/sms/secrets";
import {
  fetchOrganizationSmsSettings,
  getSharedSailupConfig,
  type OrganizationSmsSettingsRow,
  type SharedSailupConfig,
} from "@/lib/sms/settings";
import type { SmsProvider } from "@/lib/sms/types";
import { UnconfiguredSmsProvider } from "@/lib/sms/unconfigured-provider";
import type { Database } from "@/types/database";

export type SmsProviderMode = "live" | "test" | "unconfigured";

export type ResolvedSmsProvider = {
  provider: SmsProvider;
  mode: SmsProviderMode;
  /** Short description for the UI, e.g. `Sailup · Telepastors`. */
  label: string | null;
  /** Why sending is unavailable, or a note about test mode. Null when live. */
  statusMessage: string | null;
};

export const SMS_TEST_MODE_MESSAGE =
  "Test mode is on: messages are recorded but not sent, and no Sailup credits are used.";

/**
 * An organization's own API key wins; otherwise the shared key from the server
 * env (SAILUP_API_KEY) is used. Same for the sender ID (SAILUP_SENDER_ID).
 * Test mode is the organization's setting; with no saved settings it is off.
 */
export function resolveSmsProviderFromSettings(
  settings: OrganizationSmsSettingsRow | null,
  shared: SharedSailupConfig | null = getSharedSailupConfig(),
): ResolvedSmsProvider {
  const senderId = settings?.sender_id ?? shared?.senderId ?? null;

  if (settings?.test_mode) {
    return {
      provider: new TestModeSmsProvider(senderId),
      mode: "test",
      label: "Test mode (not sent)",
      statusMessage: SMS_TEST_MODE_MESSAGE,
    };
  }

  let apiKey: string | null = shared?.apiKey ?? null;
  let usingSharedKey = true;

  if (settings?.api_key_ciphertext) {
    try {
      apiKey = decryptSecret(settings.api_key_ciphertext);
      usingSharedKey = false;
    } catch (error) {
      return unconfigured(
        error instanceof Error
          ? `The saved Sailup API key can't be read: ${error.message}`
          : "The saved Sailup API key can't be read.",
      );
    }
  }

  if (!apiKey) {
    return unconfigured(
      "SMS is not set up yet. A Super Admin needs to add the Sailup API key and sender ID in SMS settings.",
    );
  }

  if (!senderId) {
    return unconfigured(
      usingSharedKey
        ? "The shared Sailup account is set, but there's no sender ID. Save one in SMS settings, or set SAILUP_SENDER_ID on the server."
        : "SMS is not set up yet. Add the sender ID in SMS settings.",
    );
  }

  return {
    provider: new SailupSmsProvider(apiKey, senderId),
    mode: "live",
    label: `Sailup · ${senderId}${usingSharedKey ? " (shared account)" : ""}`,
    statusMessage: null,
  };
}

export async function getSmsProviderForOrganization(
  organizationId: string,
  client?: SupabaseClient<Database>,
): Promise<ResolvedSmsProvider> {
  const settings = await fetchOrganizationSmsSettings(organizationId, client);
  return resolveSmsProviderFromSettings(settings);
}

function unconfigured(message: string): ResolvedSmsProvider {
  return {
    provider: new UnconfiguredSmsProvider(),
    mode: "unconfigured",
    label: null,
    statusMessage: message,
  };
}
