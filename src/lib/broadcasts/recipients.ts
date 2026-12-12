import { parseManualNumbers } from "@/lib/broadcasts/manual-numbers";
import { fetchActiveCampaign } from "@/lib/campaigns/active-campaign";
import { createClient } from "@/lib/supabase/server";
import { tryGetTelepastorPhoneNormalized } from "@/lib/telepastors/phone";
import type { BroadcastAudience, MinistryRole } from "@/types/domain";

export type BroadcastRecipient = {
  /** Null for a typed-in number that doesn't belong to a member. */
  telepastorId: string | null;
  /** Null when unknown; `{name}` is then left out of the message. */
  name: string | null;
  role: MinistryRole | null;
  phone_normalized: string;
};

export type MemberGroupAudience = Exclude<BroadcastAudience, "MANUAL_NUMBERS">;

export type ResolvedBroadcastRecipients = {
  recipients: BroadcastRecipient[];
  /** Members in the audience with no usable phone number. */
  skippedNoPhone: number;
  /** Members whose number was already in the list. */
  skippedDuplicatePhone: number;
  /** Name of the organization's active campaign, for `{campaign}`. */
  campaignName: string | null;
};

const AUDIENCE_ROLES: Record<MemberGroupAudience, MinistryRole[]> = {
  ALL_GOVERNORS: ["GOVERNOR"],
  ALL_LEADERS: ["LEADER"],
  ALL_TELEPASTORS: ["TELEPASTOR"],
  ALL_MEMBERS: ["SUPER_ADMIN", "GOVERNOR", "LEADER", "TELEPASTOR"],
};

type MemberRow = {
  id: string;
  name: string;
  role: MinistryRole;
  phone: string;
  phone_normalized: string | null;
};

async function fetchActiveMembers(organizationId: string): Promise<MemberRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("telepastors")
    .select("id, name, role, phone, phone_normalized")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .order("name");

  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Pure selection logic, exported for tests. */
export function selectAudienceRecipients(
  members: MemberRow[],
  audience: MemberGroupAudience,
  senderId: string,
): Omit<ResolvedBroadcastRecipients, "campaignName"> {
  const roles = new Set(AUDIENCE_ROLES[audience]);
  const seenPhones = new Set<string>();
  const recipients: BroadcastRecipient[] = [];
  let skippedNoPhone = 0;
  let skippedDuplicatePhone = 0;

  for (const member of members) {
    if (member.id === senderId || !roles.has(member.role)) continue;

    const phone =
      member.phone_normalized ?? tryGetTelepastorPhoneNormalized(member.phone);
    if (!phone) {
      skippedNoPhone += 1;
      continue;
    }
    if (seenPhones.has(phone)) {
      skippedDuplicatePhone += 1;
      continue;
    }

    seenPhones.add(phone);
    recipients.push({
      telepastorId: member.id,
      name: member.name,
      role: member.role,
      phone_normalized: phone,
    });
  }

  return { recipients, skippedNoPhone, skippedDuplicatePhone };
}

/** Typed-in numbers; a number that belongs to an active member gets their name. */
export function selectManualRecipients(
  members: MemberRow[],
  phoneNumbers: string,
): Omit<ResolvedBroadcastRecipients, "campaignName"> {
  const parsed = parseManualNumbers(phoneNumbers);
  const memberByPhone = new Map<string, MemberRow>();
  for (const member of members) {
    const phone =
      member.phone_normalized ?? tryGetTelepastorPhoneNormalized(member.phone);
    if (phone && !memberByPhone.has(phone)) memberByPhone.set(phone, member);
  }

  return {
    recipients: parsed.valid.map((phone) => {
      const member = memberByPhone.get(phone);
      return {
        telepastorId: member?.id ?? null,
        name: member?.name ?? null,
        role: member?.role ?? null,
        phone_normalized: phone,
      };
    }),
    skippedNoPhone: 0,
    skippedDuplicatePhone: parsed.duplicates,
  };
}

/** Recipient statuses that mean the SMS never reached the person. */
export const UNDELIVERED_RECIPIENT_STATUSES = ["FAILED", "SKIPPED"] as const;

/** Recipients of an earlier broadcast (same organization) who didn't get it. */
async function selectUndeliveredRecipients(
  members: MemberRow[],
  broadcastId: string,
  organizationId: string,
): Promise<Omit<ResolvedBroadcastRecipients, "campaignName">> {
  const supabase = await createClient();
  const { data: broadcast, error: broadcastError } = await supabase
    .from("sms_broadcasts")
    .select("id")
    .eq("id", broadcastId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (broadcastError) throw new Error(broadcastError.message);
  if (!broadcast) throw new Error("The earlier broadcast was not found.");

  const { data, error } = await supabase
    .from("sms_broadcast_recipients")
    .select("telepastor_id, contact_name, phone_normalized")
    .eq("broadcast_id", broadcastId)
    .in("status", [...UNDELIVERED_RECIPIENT_STATUSES]);
  if (error) throw new Error(error.message);

  const memberById = new Map(members.map((member) => [member.id, member]));
  const seenPhones = new Set<string>();
  const recipients: BroadcastRecipient[] = [];
  let skippedDuplicatePhone = 0;

  for (const row of data ?? []) {
    if (seenPhones.has(row.phone_normalized)) {
      skippedDuplicatePhone += 1;
      continue;
    }
    seenPhones.add(row.phone_normalized);
    const member = row.telepastor_id ? memberById.get(row.telepastor_id) : undefined;
    recipients.push({
      telepastorId: member?.id ?? null,
      name: member?.name ?? row.contact_name ?? null,
      role: member?.role ?? null,
      phone_normalized: row.phone_normalized,
    });
  }

  return { recipients, skippedNoPhone: 0, skippedDuplicatePhone };
}

export async function resolveBroadcastRecipients(input: {
  audience: BroadcastAudience;
  phoneNumbers?: string;
  /** Re-send to whoever didn't get this earlier broadcast. */
  retryOf?: string;
  organizationId: string;
  senderId: string;
}): Promise<ResolvedBroadcastRecipients> {
  const [members, activeCampaign] = await Promise.all([
    fetchActiveMembers(input.organizationId),
    fetchActiveCampaign(),
  ]);

  const selected = input.retryOf
    ? await selectUndeliveredRecipients(members, input.retryOf, input.organizationId)
    : input.audience === "MANUAL_NUMBERS"
      ? selectManualRecipients(members, input.phoneNumbers ?? "")
      : selectAudienceRecipients(members, input.audience, input.senderId);

  return { ...selected, campaignName: activeCampaign?.name ?? null };
}

export type BroadcastAudienceCounts = Record<MemberGroupAudience, number>;

/** Members per audience (excluding the sender), shown in the composer. */
export async function fetchBroadcastAudienceCounts(input: {
  organizationId: string;
  senderId: string;
}): Promise<BroadcastAudienceCounts> {
  const members = await fetchActiveMembers(input.organizationId);
  const others = members.filter((member) => member.id !== input.senderId);
  const countRoles = (roles: MinistryRole[]) =>
    others.filter((member) => roles.includes(member.role)).length;

  return {
    ALL_MEMBERS: countRoles(AUDIENCE_ROLES.ALL_MEMBERS),
    ALL_GOVERNORS: countRoles(AUDIENCE_ROLES.ALL_GOVERNORS),
    ALL_LEADERS: countRoles(AUDIENCE_ROLES.ALL_LEADERS),
    ALL_TELEPASTORS: countRoles(AUDIENCE_ROLES.ALL_TELEPASTORS),
  };
}
