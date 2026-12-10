"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AUDIT_ACTIONS } from "@/lib/audit/types";
import { recordAuditEvent } from "@/lib/audit/log";
import { canSendSmsBroadcasts } from "@/lib/auth/broadcasts";
import { requireAuthSession } from "@/lib/auth/session";
import { toActionErrorMessage } from "@/lib/errors/client-message";
import {
  findUnknownPlaceholders,
  SMS_TEMPLATE_BODY_MAX,
  SMS_TEMPLATE_DEFINITIONS,
  SMS_TEMPLATE_KEYS,
  type SmsTemplateKey,
} from "@/lib/sms/templates";
import { createClient } from "@/lib/supabase/server";

type ActionResult = { success: true } | { success: false; error: string };

const saveSchema = z.object({
  key: z.enum(SMS_TEMPLATE_KEYS),
  body: z
    .string()
    .trim()
    .min(1, "The message can't be empty.")
    .max(SMS_TEMPLATE_BODY_MAX, `Keep the message under ${SMS_TEMPLATE_BODY_MAX} characters.`),
  isEnabled: z.boolean(),
});

async function requireTemplateAccess() {
  const session = await requireAuthSession();
  return canSendSmsBroadcasts({ telepastor: session.telepastor }) ? session : null;
}

async function upsertTemplate(
  session: NonNullable<Awaited<ReturnType<typeof requireTemplateAccess>>>,
  key: SmsTemplateKey,
  values: { body: string; is_enabled?: boolean },
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("sms_templates").upsert(
    {
      organization_id: session.telepastor.organization_id,
      template_key: key,
      updated_by: session.telepastor.id,
      ...values,
    },
    { onConflict: "organization_id,template_key" },
  );

  if (error) {
    return {
      success: false,
      error: toActionErrorMessage(error, "Failed to save the template."),
    };
  }

  await recordAuditEvent({
    actorId: session.telepastor.id,
    action: AUDIT_ACTIONS.SMS_TEMPLATE_SAVED,
    entityType: "sms_template",
    entityId: null,
    metadata: { key, ...values },
  });

  revalidatePath("/broadcasts/sms-templates");
  return { success: true };
}

export async function saveSmsTemplateAction(values: unknown): Promise<ActionResult> {
  const session = await requireTemplateAccess();
  if (!session) {
    return { success: false, error: "Only Super Admins can edit SMS templates." };
  }

  const parsed = saveSchema.safeParse(values);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid template.",
    };
  }

  const { key, body, isEnabled } = parsed.data;
  const unknown = findUnknownPlaceholders(key, body);
  if (unknown.length > 0) {
    return {
      success: false,
      error: `${unknown.join(", ")} can't be used in this template.`,
    };
  }

  return upsertTemplate(session, key, { body, is_enabled: isEnabled });
}

export async function resetSmsTemplateAction(key: unknown): Promise<ActionResult> {
  const session = await requireTemplateAccess();
  if (!session) {
    return { success: false, error: "Only Super Admins can edit SMS templates." };
  }

  const parsed = z.enum(SMS_TEMPLATE_KEYS).safeParse(key);
  if (!parsed.success) {
    return { success: false, error: "Unknown template." };
  }

  return upsertTemplate(session, parsed.data, {
    body: SMS_TEMPLATE_DEFINITIONS[parsed.data].defaultBody,
  });
}
