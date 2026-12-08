import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { formatSupabaseError } from "@/lib/supabase/errors";
import type { Campaign } from "@/types/domain";

export type ActiveCampaignSummary = Pick<
  Campaign,
  "id" | "name" | "status" | "organization_id"
>;

export const fetchActiveCampaign = cache(
  async (): Promise<ActiveCampaignSummary | null> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("campaigns")
      .select("id, name, status, organization_id")
      .eq("status", "ACTIVE")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(
        formatSupabaseError(error, "Failed to load the active campaign."),
      );
    }

    return data;
  },
);

/** Always resolves to the org's single ACTIVE campaign. */
export async function resolveActiveCampaignId(): Promise<string | null> {
  const active = await fetchActiveCampaign();
  return active?.id ?? null;
}
