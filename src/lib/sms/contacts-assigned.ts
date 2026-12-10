import "server-only";

import { sendAutomatedSms, type AutomatedSmsOutcome } from "@/lib/sms/automated";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { tryGetTelepastorPhoneNormalized } from "@/lib/telepastors/phone";

/**
 * "Contacts assigned" SMS: one per member who received contacts in a
 * distribution, with the count, the campaign and a link to their call list.
 * Never throws: an SMS problem must not affect the distribution itself.
 */
export async function notifyContactsAssigned(input: {
  campaignId: string;
  /** Identifies this distribution, e.g. the job id; part of the dedupe key. */
  distributionKey: string;
  byAssignee: Array<{ assigneeId: string; count: number }>;
  /** The person who distributed; they don't get an SMS about it. */
  actorId: string;
  callListUrl: string | null;
}): Promise<AutomatedSmsOutcome | null> {
  try {
    const counts = new Map<string, number>();
    for (const { assigneeId, count } of input.byAssignee) {
      if (count > 0 && assigneeId !== input.actorId) {
        counts.set(assigneeId, (counts.get(assigneeId) ?? 0) + count);
      }
    }
    if (counts.size === 0) return null;

    const supabase = createServiceRoleClient();
    const [{ data: campaign, error: campaignError }, { data: members, error: membersError }] =
      await Promise.all([
        supabase
          .from("campaigns")
          .select("organization_id, name")
          .eq("id", input.campaignId)
          .maybeSingle(),
        supabase
          .from("telepastors")
          .select("id, name, phone, phone_normalized, is_active")
          .in("id", [...counts.keys()]),
      ]);

    if (campaignError) throw new Error(campaignError.message);
    if (membersError) throw new Error(membersError.message);
    if (!campaign) return null;

    const messages = (members ?? []).flatMap((member) => {
      const phone =
        member.phone_normalized ?? tryGetTelepastorPhoneNormalized(member.phone);
      if (!member.is_active || !phone) return [];
      return [
        {
          dedupeKey: `contacts-assigned:${input.distributionKey}:${member.id}`,
          telepastorId: member.id,
          phone,
          values: {
            name: member.name,
            count: counts.get(member.id) ?? 0,
            campaign: campaign.name,
            link: input.callListUrl,
          },
        },
      ];
    });

    return await sendAutomatedSms({
      organizationId: campaign.organization_id,
      templateKey: "CONTACTS_ASSIGNED",
      messages,
      client: supabase,
    });
  } catch (error) {
    console.error("[sms:contacts-assigned]", error);
    return null;
  }
}
