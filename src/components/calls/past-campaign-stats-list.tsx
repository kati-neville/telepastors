import type { PastCampaignStats } from "@/types/domain";

export function PastCampaignStatsList({
  campaigns,
}: {
  campaigns: PastCampaignStats[];
}) {
  if (campaigns.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="font-heading text-base font-semibold">Past campaigns</h3>
        <p className="text-sm text-muted-foreground">
          Your totals from previous campaigns. These contacts are not in your
          current calling queue.
        </p>
      </div>
      <ul className="divide-y rounded-xl border bg-card">
        {campaigns.map((campaign) => (
          <li key={campaign.campaignId} className="space-y-2 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">{campaign.campaignName}</p>
                <p className="text-xs text-muted-foreground capitalize">
                  {campaign.status.toLowerCase().replaceAll("_", " ")}
                </p>
              </div>
              <p className="text-sm font-medium tabular-nums">
                {campaign.completionPercentage}% complete
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">Assigned</dt>
                <dd className="font-medium tabular-nums">{campaign.assigned}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Called</dt>
                <dd className="font-medium tabular-nums">{campaign.completed}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Coming</dt>
                <dd className="font-medium tabular-nums">{campaign.coming}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Reached</dt>
                <dd className="font-medium tabular-nums">{campaign.reached}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
