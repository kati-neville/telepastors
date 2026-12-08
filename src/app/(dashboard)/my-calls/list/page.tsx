import { requireMyCallsAccess } from "@/app/actions/calls";
import { AssignedContactsPageClient } from "@/components/calls/assigned-contacts-page-client";
import { fetchActiveCampaign } from "@/lib/campaigns/active-campaign";
import { fetchAssignedContacts } from "@/lib/queries/calls";

export default async function MyCallsListPage() {
  const { context } = await requireMyCallsAccess();
  const activeCampaign = await fetchActiveCampaign();

  if (!activeCampaign) {
    return (
      <div className="mx-auto max-w-3xl rounded-xl border border-dashed px-6 py-12 text-center">
        <h2 className="font-heading text-xl font-semibold">No active campaign</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your contact list only shows assignments for the active campaign.
        </p>
      </div>
    );
  }

  const contacts = await fetchAssignedContacts(context, {
    campaignId: activeCampaign.id,
  });

  return <AssignedContactsPageClient contacts={contacts} />;
}
