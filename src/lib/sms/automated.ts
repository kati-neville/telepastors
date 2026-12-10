import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getSmsProviderForOrganization, type SmsProviderMode } from "@/lib/sms/get-provider";
import { fetchSmsTemplate } from "@/lib/sms/template-store";
import { renderSmsTemplate, type SmsTemplateKey } from "@/lib/sms/templates";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

export type AutomatedSmsMessage = {
  /** Unique per organization: a key already in the log is never sent again. */
  dedupeKey: string;
  /** The member receiving the SMS, if it is a member. */
  telepastorId: string | null;
  phone: string;
  values: Record<string, string | number | null | undefined>;
};

export type AutomatedSmsOutcome = {
  mode: SmsProviderMode | null;
  /** Why nothing was sent (template off, SMS not set up), if so. */
  skippedReason: string | null;
  sent: number;
  failed: number;
  /** Already in the log, so not sent again. */
  alreadySent: number;
};

const UPDATE_CONCURRENCY = 10;

function emptyOutcome(
  mode: SmsProviderMode | null,
  skippedReason: string | null,
): AutomatedSmsOutcome {
  return { mode, skippedReason, sent: 0, failed: 0, alreadySent: 0 };
}

/**
 * Sends one template to many recipients for an organization, using its saved
 * template text (or the default) and its SMS settings (or the shared account).
 *
 * Each message is first claimed in `sms_automated_messages` by its dedupe key,
 * so a retried job or a repeated cron run never sends the same SMS twice.
 * When the template is turned off or SMS isn't set up, nothing is claimed,
 * which lets a later run send once it is fixed.
 */
export async function sendAutomatedSms(input: {
  organizationId: string;
  templateKey: SmsTemplateKey;
  messages: AutomatedSmsMessage[];
  client?: SupabaseClient<Database>;
}): Promise<AutomatedSmsOutcome> {
  if (input.messages.length === 0) return emptyOutcome(null, null);

  const supabase = input.client ?? createServiceRoleClient();
  const template = await fetchSmsTemplate(
    input.organizationId,
    input.templateKey,
    supabase,
  );
  if (!template.isEnabled) {
    return emptyOutcome(null, "Template is turned off.");
  }

  const resolved = await getSmsProviderForOrganization(input.organizationId, supabase);
  if (resolved.mode === "unconfigured") {
    return emptyOutcome(resolved.mode, resolved.statusMessage ?? "SMS is not set up.");
  }

  const uniqueMessages = [
    ...new Map(input.messages.map((message) => [message.dedupeKey, message])).values(),
  ];

  const { data: claimed, error: claimError } = await supabase
    .from("sms_automated_messages")
    .upsert(
      uniqueMessages.map((message) => ({
        organization_id: input.organizationId,
        template_key: input.templateKey,
        dedupe_key: message.dedupeKey,
        telepastor_id: message.telepastorId,
        phone_normalized: message.phone,
        body: renderSmsTemplate(template.body, message.values),
        status: "pending" as const,
        provider: resolved.provider.name,
      })),
      { onConflict: "organization_id,dedupe_key", ignoreDuplicates: true },
    )
    .select("id, phone_normalized, body");

  if (claimError) throw new Error(claimError.message);

  const rows = claimed ?? [];
  const outcome = emptyOutcome(resolved.mode, null);
  outcome.alreadySent = uniqueMessages.length - rows.length;
  if (rows.length === 0) return outcome;

  const { results } = await resolved.provider.sendBulk({
    messages: rows.map((row) => ({
      to: row.phone_normalized,
      body: row.body,
      metadata: { rowId: row.id },
    })),
  });

  const resultByRowId = new Map(
    results.map((result) => [result.metadata?.rowId, result]),
  );

  const updates = rows.map((row) => {
    const result = resultByRowId.get(row.id);
    const success = Boolean(result?.success);
    if (success) outcome.sent += 1;
    else outcome.failed += 1;
    return {
      id: row.id,
      status: success ? ("sent" as const) : ("failed" as const),
      provider_message_id: result?.messageId ?? null,
      error_message: success ? null : (result?.error ?? "No result from the SMS provider."),
    };
  });

  for (let index = 0; index < updates.length; index += UPDATE_CONCURRENCY) {
    await Promise.all(
      updates.slice(index, index + UPDATE_CONCURRENCY).map(({ id, ...values }) =>
        supabase.from("sms_automated_messages").update(values).eq("id", id),
      ),
    );
  }

  return outcome;
}
