import Link from "next/link";
import { List, PhoneCall } from "lucide-react";
import { requireMyCallsAccess } from "@/app/actions/calls";
import { CallStatsGrid } from "@/components/calls/call-stats-grid";
import { PastCampaignStatsList } from "@/components/calls/past-campaign-stats-list";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { canRetainContactsForCalling } from "@/lib/auth/assignments";
import {
  fetchMyCallSummary,
  fetchMyPastCampaignStats,
} from "@/lib/queries/calls";

export default async function MyCallsPage() {
  const { session } = await requireMyCallsAccess();
  const [summary, pastCampaigns] = await Promise.all([
    fetchMyCallSummary(),
    fetchMyPastCampaignStats(),
  ]);
  const stats = summary.stats;
  const canRetain = canRetainContactsForCalling(session.telepastor.role);
  const hasActiveCampaign = Boolean(summary.campaignId);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          My Calls
        </h2>
        <p className="text-sm text-muted-foreground">
          {hasActiveCampaign
            ? `Active campaign: ${summary.campaignName}. Only these assigned contacts appear in your queue.`
            : "No active campaign. Past campaign totals are shown below."}
        </p>
      </div>

      <CallStatsGrid stats={stats} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Ready to call?</CardTitle>
          <CardDescription>
            {hasActiveCampaign
              ? `${stats.remaining} contact${stats.remaining === 1 ? "" : "s"} waiting for a response.`
              : "Activate a campaign to start calling."}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <Button
            className="min-h-14 text-base"
            size="lg"
            disabled={!hasActiveCampaign || stats.assigned === 0}
            render={<Link href="/my-calls/queue" />}
          >
            <PhoneCall />
            Start Calling
          </Button>
          <Button
            variant="outline"
            className="min-h-14 text-base"
            size="lg"
            disabled={!hasActiveCampaign}
            render={<Link href="/my-calls/list" />}
          >
            <List />
            Contact List
          </Button>
        </CardContent>
      </Card>

      {hasActiveCampaign && stats.assigned === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-10 text-center">
          <h3 className="font-heading text-lg font-semibold">
            No contacts assigned yet
          </h3>
          <p className="mt-2 text-sm text-muted-foreground">
            {canRetain
              ? "Contacts will appear here when you keep names for your own calls during distribution, or when someone assigns them directly to you."
              : `Contacts will appear here once they are assigned to you, ${session.telepastor.name.split(" ")[0]}.`}
          </p>
        </div>
      ) : null}

      <PastCampaignStatsList campaigns={pastCampaigns} />
    </div>
  );
}
