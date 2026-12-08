import { cache } from "react";
import { sortContactsForCalling } from "@/lib/calls/queue-order";
import {
  fetchActiveCampaign,
  resolveActiveCampaignId,
} from "@/lib/campaigns/active-campaign";
import { fetchNextQueueContacts } from "@/lib/queries/next-queue-contacts";
import { formatSupabaseError } from "@/lib/supabase/errors";
import { createClient } from "@/lib/supabase/server";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";
import { buildContactSearchFilter } from "@/lib/utils/search";
import type { AuthorizationContext } from "@/lib/auth/permissions";
import type {
  AssignedContact,
  CallAttempt,
  CallQueueContact,
  CallQueueStats,
  CallResponse,
  Contact,
  PastCampaignStats,
} from "@/types/domain";
import type { AssignedContactsFilterValues } from "@/lib/validations/calls";

const CONTACT_ID_BATCH_SIZE = 200;

function chunkIds(ids: string[], size: number) {
  const batches: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    batches.push(ids.slice(index, index + size));
  }
  return batches;
}

async function fetchAssignedContactRows(
  telepastorId: string,
  filters?: AssignedContactsFilterValues,
) {
  const campaignId = await resolveActiveCampaignId();
  if (!campaignId) {
    return [];
  }

  if (filters?.campaignId && filters.campaignId !== campaignId) {
    return [];
  }

  const supabase = await createClient();

  return fetchAllPages<Contact>(async (from, to) => {
    let query = supabase
      .from("contacts")
      .select("*")
      .eq("current_assignee_id", telepastorId)
      .eq("campaign_id", campaignId)
      .order("name", { ascending: true })
      .range(from, to);

    const search = filters?.q?.trim();
    if (search) {
      const filter = buildContactSearchFilter(search);
      if (filter) {
        query = query.or(filter);
      }
    }

    return query;
  });
}

async function enrichAssignedContacts(
  contacts: Awaited<ReturnType<typeof fetchAssignedContactRows>>,
): Promise<AssignedContact[]> {
  if (contacts.length === 0) {
    return [];
  }

  const supabase = await createClient();
  const campaignIds = [...new Set(contacts.map((contact) => contact.campaign_id))];
  const contactIds = contacts.map((contact) => contact.id);

  const { data: campaigns, error: campaignsError } = await supabase
    .from("campaigns")
    .select("id, name, call_script")
    .in("id", campaignIds);

  if (campaignsError) {
    throw new Error(campaignsError.message);
  }

  const attemptCountMap = new Map<string, number>();

  for (const batch of chunkIds(contactIds, CONTACT_ID_BATCH_SIZE)) {
    const { data: attempts, error: attemptsError } = await supabase
      .from("call_attempts")
      .select("contact_id")
      .in("contact_id", batch);

    if (attemptsError) {
      throw new Error(attemptsError.message);
    }

    for (const attempt of attempts ?? []) {
      attemptCountMap.set(
        attempt.contact_id,
        (attemptCountMap.get(attempt.contact_id) ?? 0) + 1,
      );
    }
  }

  const campaignMap = new Map(
    (campaigns ?? []).map((campaign) => [
      campaign.id,
      {
        name: campaign.name,
        call_script: campaign.call_script,
      },
    ]),
  );

  return sortContactsForCalling(
    contacts.map((contact) => {
      const campaign = campaignMap.get(contact.campaign_id);
      return {
        ...contact,
        latest_response: contact.latest_response as CallResponse | null,
        campaign_name: campaign?.name ?? "Unknown campaign",
        campaign_call_script: campaign?.call_script ?? null,
        attempt_count: attemptCountMap.get(contact.id) ?? 0,
      };
    }),
  );
}

export type MyCallSummary = {
  stats: CallQueueStats;
  contactsWithNotes: number;
  campaignId: string | null;
  campaignName: string | null;
};

function asCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * One aggregate RPC for the signed-in caller's active-campaign queue.
 * Deduped per request so the stats + notes count on the same page share a
 * single round-trip.
 */
export const fetchMyCallSummary = cache(async (): Promise<MyCallSummary> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_my_call_stats");

  if (error) {
    throw new Error(formatSupabaseError(error, "Failed to load call stats."));
  }

  const raw = (data ?? {}) as Record<string, unknown>;

  return {
    stats: {
      assigned: asCount(raw.assigned),
      completed: asCount(raw.completed),
      remaining: asCount(raw.remaining),
      coming: asCount(raw.coming),
      notComing: asCount(raw.notComing),
      unreachable: asCount(raw.unreachable),
      switchedOff: asCount(raw.switchedOff),
      wrongNumber: asCount(raw.wrongNumber),
      other: asCount(raw.other),
    },
    contactsWithNotes: asCount(raw.contactsWithNotes),
    campaignId:
      typeof raw.campaignId === "string" ? raw.campaignId : null,
    campaignName:
      typeof raw.campaignName === "string" ? raw.campaignName : null,
  };
});

export const fetchMyPastCampaignStats = cache(
  async (): Promise<PastCampaignStats[]> => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_my_past_campaign_stats");

    if (error) {
      throw new Error(
        formatSupabaseError(error, "Failed to load past campaign stats."),
      );
    }

    return ((data ?? []) as PastCampaignStats[]).map((row) => ({
      campaignId: row.campaignId,
      campaignName: row.campaignName,
      status: row.status,
      assigned: asCount(row.assigned),
      completed: asCount(row.completed),
      coming: asCount(row.coming),
      reached: asCount(row.reached),
      completionPercentage: asCount(row.completionPercentage),
    }));
  },
);

/** Stats for the signed-in caller (the RPC resolves the caller itself). */
export async function fetchCallQueueStats(): Promise<CallQueueStats> {
  return (await fetchMyCallSummary()).stats;
}

export async function fetchAssignedContacts(
  context: AuthorizationContext,
  filters: AssignedContactsFilterValues = {},
): Promise<AssignedContact[]> {
  return enrichAssignedContacts(
    await fetchAssignedContactRows(context.telepastor.id, filters),
  );
}

export async function fetchOwnAssignedContactRow(
  context: AuthorizationContext,
  contactId: string,
): Promise<Contact | null> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("contacts")
    .select("*")
    .eq("id", contactId)
    .eq("current_assignee_id", context.telepastor.id)
    .maybeSingle();

  if (error) {
    throw new Error(
      formatSupabaseError(error, "Failed to load the assigned contact."),
    );
  }

  return (data as Contact | null) ?? null;
}

export async function fetchCallAttemptsForContact(
  contactId: string,
): Promise<CallAttempt[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("call_attempts")
    .select("*")
    .eq("contact_id", contactId)
    .order("attempted_at", { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as CallAttempt[];
}

export { fetchNextQueueContacts };

export async function fetchCallQueueContact(
  context: AuthorizationContext,
  contactId: string,
): Promise<CallQueueContact | null> {
  const contact = await fetchOwnAssignedContactRow(context, contactId);

  if (!contact) {
    return null;
  }

  const activeCampaignId = await resolveActiveCampaignId();
  if (!activeCampaignId || contact.campaign_id !== activeCampaignId) {
    return null;
  }

  const supabase = await createClient();
  const [campaignResult, priorAttempts] = await Promise.all([
    supabase
      .from("campaigns")
      .select("name, call_script")
      .eq("id", contact.campaign_id)
      .maybeSingle(),
    fetchCallAttemptsForContact(contact.id),
  ]);

  if (campaignResult.error) {
    throw new Error(
      formatSupabaseError(
        campaignResult.error,
        "Failed to load campaign details for the call queue.",
      ),
    );
  }

  return {
    ...contact,
    latest_response: contact.latest_response as CallResponse | null,
    campaign_name: campaignResult.data?.name ?? "Unknown campaign",
    campaign_call_script: campaignResult.data?.call_script ?? null,
    attempt_count: priorAttempts.length,
    prior_attempts: priorAttempts,
  };
}

export async function fetchActiveCampaignsForTelepastor(
  context: AuthorizationContext,
) {
  const active = await fetchActiveCampaign();
  if (!active) {
    return [];
  }

  const contacts = await fetchAssignedContacts(context, {
    campaignId: active.id,
  });
  if (contacts.length === 0) {
    return [];
  }

  return [
    {
      id: active.id,
      name: active.name,
      status: active.status,
    },
  ];
}
