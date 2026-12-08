import Link from "next/link";
import { List, PhoneCall } from "lucide-react";
import { CallStatsGrid } from "@/components/calls/call-stats-grid";
import { PastCampaignStatsList } from "@/components/calls/past-campaign-stats-list";
import { ReportHeadlineStats } from "@/components/reports/report-headline-stats";
import { RecentActivityPanel } from "@/components/stats/recent-activity-panel";
import { ContactsWithNotesCard } from "@/components/stats/contacts-with-notes-card";
import { Button } from "@/components/ui/button";
import type {
  CallQueueStats,
  PastCampaignStats,
  RecentCallActivity,
} from "@/types/domain";

export function TelepastorDashboard({
  stats,
  telepastorName,
  organizationName,
  activeCampaignName = null,
  contactsWithNotesCount = 0,
  recentActivity = [],
  pastCampaigns = [],
}: {
  stats: CallQueueStats;
  telepastorName: string;
  organizationName?: string;
  activeCampaignName?: string | null;
  contactsWithNotesCount?: number;
  recentActivity?: RecentCallActivity[];
  pastCampaigns?: PastCampaignStats[];
}) {
  const ctaLabel = stats.remaining > 0 ? "Continue Calling" : "Start Calling";
  const hasActiveCampaign = Boolean(activeCampaignName);

  return (
    <div className="space-y-6">
      <div>
        {organizationName ? (
          <p className="text-sm font-medium text-muted-foreground">
            {organizationName}
          </p>
        ) : null}
        <h2 className="font-heading text-2xl font-semibold tracking-tight">
          Welcome back, {telepastorName.split(" ")[0]}
        </h2>
        <p className="text-sm text-muted-foreground">
          {hasActiveCampaign
            ? `Showing contacts for ${activeCampaignName}. Work through your assigned list one at a time from your phone.`
            : "There is no active campaign right now. Past campaign totals stay available below."}
        </p>
      </div>

      <ReportHeadlineStats
        stats={{
          completed: stats.completed,
          coming: stats.coming,
          notComing: stats.notComing,
          wrongNumber: stats.wrongNumber,
          other: stats.other,
          totalContacts: stats.assigned,
        }}
        size="lg"
      />

      <CallStatsGrid stats={stats} />

      <ContactsWithNotesCard
        count={contactsWithNotesCount}
        href="/contacts-with-notes"
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <Button
          className="min-h-14 w-full text-base"
          size="lg"
          disabled={!hasActiveCampaign || stats.assigned === 0}
          render={<Link href="/my-calls/queue" />}
        >
          <PhoneCall />
          {ctaLabel}
        </Button>
        <Button
          variant="outline"
          className="min-h-14 w-full text-base"
          size="lg"
          disabled={!hasActiveCampaign}
          render={<Link href="/my-calls/list" />}
        >
          <List />
          View Contact List
        </Button>
      </div>

      <RecentActivityPanel
        activity={recentActivity}
        title="Recent call history"
        viewAllHref="/activity"
      />

      <PastCampaignStatsList campaigns={pastCampaigns} />
    </div>
  );
}
