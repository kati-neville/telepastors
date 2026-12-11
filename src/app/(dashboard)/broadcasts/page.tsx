import Link from "next/link";
import { requireBroadcastsAccess } from "@/app/actions/broadcasts";
import { BroadcastComposer } from "@/components/broadcasts/broadcast-composer";
import { BroadcastHistoryPanel } from "@/components/broadcasts/broadcast-history-panel";
import { Button } from "@/components/ui/button";
import { buildBroadcastDraft } from "@/lib/broadcasts/draft";
import { fetchBroadcastAudienceCounts } from "@/lib/broadcasts/recipients";
import { getSmsProviderForOrganization } from "@/lib/sms/get-provider";
import {
  fetchSmsBroadcastById,
  fetchSmsBroadcasts,
} from "@/lib/queries/broadcasts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type BroadcastsPageProps = {
  searchParams: Promise<{ from?: string | string[]; only?: string | string[] }>;
};

export default async function BroadcastsPage({
  searchParams,
}: BroadcastsPageProps) {
  const { session } = await requireBroadcastsAccess();
  const { from, only } = await searchParams;
  const sourceId = typeof from === "string" && UUID_PATTERN.test(from) ? from : null;
  const source = sourceId ? await fetchSmsBroadcastById(sourceId) : null;
  const initialDraft = source
    ? buildBroadcastDraft(source, only === "failed" ? "failed" : "all")
    : null;

  const [audienceCounts, broadcasts, provider] = await Promise.all([
    fetchBroadcastAudienceCounts({
      organizationId: session.telepastor.organization_id,
      senderId: session.telepastor.id,
    }),
    fetchSmsBroadcasts(),
    getSmsProviderForOrganization(session.telepastor.organization_id),
  ]);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="font-heading text-2xl font-semibold tracking-tight">
            Broadcasts
          </h2>
          <p className="text-sm text-muted-foreground">
            Send SMS broadcasts to governors, leaders and telepastors. Preview
            and confirm before any message is sent.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" nativeButton={false} render={<Link href="/broadcasts/sms-templates" />}>
            SMS templates
          </Button>
          <Button variant="outline" nativeButton={false} render={<Link href="/broadcasts/settings" />}>
            SMS settings
          </Button>
          <Button variant="outline" nativeButton={false} render={<Link href="/broadcasts/templates" />}>
            WhatsApp templates
          </Button>
        </div>
      </div>

      <BroadcastComposer
        key={initialDraft ? `${initialDraft.sourceId}-${only ?? "all"}` : "new"}
        initialDraft={initialDraft}
        audienceCounts={audienceCounts}
        providerMode={provider.mode}
        providerName={provider.label}
        providerStatusMessage={provider.statusMessage}
      />

      <div className="space-y-3">
        <div>
          <h3 className="font-heading text-lg font-semibold">Broadcast history</h3>
          <p className="text-sm text-muted-foreground">
            Past broadcasts with delivery counts and status.
          </p>
        </div>
        <BroadcastHistoryPanel broadcasts={broadcasts} />
      </div>
    </div>
  );
}
