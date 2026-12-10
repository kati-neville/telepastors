import "server-only";

import { sendAutomatedSms, type AutomatedSmsOutcome } from "@/lib/sms/automated";
import {
  planBirthdaySms,
  todayInBirthdayTimeZone,
  type BirthdayMember,
} from "@/lib/sms/birthday-plan";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";

export type BirthdayRunSummary = {
  date: string;
  dryRun: boolean;
  organizations: Array<{
    organizationId: string;
    birthdays: string[];
    wishes?: AutomatedSmsOutcome | { planned: number };
    adminAlerts?: AutomatedSmsOutcome | { planned: number };
    error?: string;
  }>;
};

/**
 * Daily job: a birthday wish to each active member whose birthday is `date`,
 * and an alert about each of them to the organization's Super Admins.
 * Safe to run more than once a day: each SMS is logged and sent only once.
 */
export async function runBirthdaySms(
  options: { date?: string; organizationId?: string; dryRun?: boolean } = {},
): Promise<BirthdayRunSummary> {
  const date = options.date ?? todayInBirthdayTimeZone();
  const dryRun = Boolean(options.dryRun);
  const supabase = createServiceRoleClient();

  const members = await fetchAllPages<BirthdayMember>(async (from, to) => {
    let query = supabase
      .from("telepastors")
      .select("id, organization_id, name, role, phone, phone_normalized, date_of_birth")
      .eq("is_active", true)
      .order("id")
      .range(from, to);
    if (options.organizationId) {
      query = query.eq("organization_id", options.organizationId);
    }
    return await query;
  });

  const summary: BirthdayRunSummary = { date, dryRun, organizations: [] };

  for (const plan of planBirthdaySms(members, date)) {
    if (dryRun) {
      summary.organizations.push({
        organizationId: plan.organizationId,
        birthdays: plan.birthdays,
        wishes: { planned: plan.wishes.length },
        adminAlerts: { planned: plan.adminAlerts.length },
      });
      continue;
    }

    // One organization's problem must not stop the others.
    try {
      const wishes = await sendAutomatedSms({
        organizationId: plan.organizationId,
        templateKey: "BIRTHDAY_WISH",
        messages: plan.wishes,
        client: supabase,
      });
      const adminAlerts = await sendAutomatedSms({
        organizationId: plan.organizationId,
        templateKey: "BIRTHDAY_ADMIN_ALERT",
        messages: plan.adminAlerts,
        client: supabase,
      });
      summary.organizations.push({
        organizationId: plan.organizationId,
        birthdays: plan.birthdays,
        wishes,
        adminAlerts,
      });
    } catch (error) {
      console.error("[sms:birthday]", plan.organizationId, error);
      summary.organizations.push({
        organizationId: plan.organizationId,
        birthdays: plan.birthdays,
        error: error instanceof Error ? error.message : "Birthday SMS failed.",
      });
    }
  }

  return summary;
}
