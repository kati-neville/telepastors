import { TelepastorsDirectoryClient } from "@/components/telepastors/telepastors-directory-client";
import { enforcePageAccess } from "@/lib/auth/guards";
import {
	canBulkImportTelepastors,
	canCreateTelepastor,
} from "@/lib/auth/permissions";
import { requireAuthSession } from "@/lib/auth/session";
import { fetchActiveCampaign } from "@/lib/campaigns/active-campaign";
import {
	fetchGovernorOptions,
	fetchLeaderOptions,
	fetchVisibleTelepastorsDirectoryEntries,
} from "@/lib/queries/telepastors";

export default async function TelepastorsPage() {
	await enforcePageAccess("/telepastors");
	const session = await requireAuthSession();

	const [{ telepastors, counts }, governors, leaders, activeCampaign] =
		await Promise.all([
		fetchVisibleTelepastorsDirectoryEntries(),
		session.telepastor.role === "SUPER_ADMIN"
			? fetchGovernorOptions()
			: Promise.resolve([]),
		fetchLeaderOptions(
			session.telepastor.role === "GOVERNOR"
				? session.telepastor.id
				: undefined,
		),
		fetchActiveCampaign(),
	]);

	return (
		<TelepastorsDirectoryClient
			telepastors={telepastors}
			counts={counts}
			activeCampaignName={activeCampaign?.name ?? null}
			viewerRole={session.telepastor.role}
			governors={governors}
			leaders={leaders}
			canCreate={canCreateTelepastor({ telepastor: session.telepastor })}
			canImport={canBulkImportTelepastors({
				telepastor: session.telepastor,
			})}
		/>
	);
}
