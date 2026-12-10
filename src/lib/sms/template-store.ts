import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SMS_TEMPLATE_DEFINITIONS,
  SMS_TEMPLATE_KEYS,
  type SmsTemplateKey,
} from "@/lib/sms/templates";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

export type SmsTemplateView = {
  key: SmsTemplateKey;
  body: string;
  isEnabled: boolean;
  /** True when the organization saved its own text instead of the default. */
  isCustomized: boolean;
  updatedAt: string | null;
};

/** Every template for the organization, falling back to the built-in default. */
export async function fetchSmsTemplates(
  organizationId: string,
  client?: SupabaseClient<Database>,
): Promise<SmsTemplateView[]> {
  const supabase = client ?? (await createClient());
  const { data, error } = await supabase
    .from("sms_templates")
    .select("template_key, body, is_enabled, updated_at")
    .eq("organization_id", organizationId);

  if (error) throw new Error(error.message);

  const rows = new Map((data ?? []).map((row) => [row.template_key, row]));

  return SMS_TEMPLATE_KEYS.map((key) => {
    const row = rows.get(key);
    return {
      key,
      body: row?.body ?? SMS_TEMPLATE_DEFINITIONS[key].defaultBody,
      isEnabled: row?.is_enabled ?? true,
      isCustomized: Boolean(row) && row!.body !== SMS_TEMPLATE_DEFINITIONS[key].defaultBody,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export async function fetchSmsTemplate(
  organizationId: string,
  key: SmsTemplateKey,
  client?: SupabaseClient<Database>,
): Promise<SmsTemplateView> {
  const templates = await fetchSmsTemplates(organizationId, client);
  return templates.find((template) => template.key === key)!;
}
