"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
	canAssignContact,
	canAssignContactToAssignee,
	canDistributeContacts,
	canRetainContactsForCalling,
} from "@/lib/auth/assignments";
import { assignContactToAssignee } from "@/lib/assignments/process-contact-assignment";
import { bulkAssignContactsRpc } from "@/lib/assignments/bulk-assign-contacts-rpc";
import {
	buildBulkDistributionPlan,
	chunkPartitionedContacts,
	DISTRIBUTION_CHUNK_SIZE,
	type BulkDistributionChunkAssignment,
} from "@/lib/assignments/bulk-distribution-plan";
import { validateDistributionTotals } from "@/lib/assignments/distribute-equally";
import type { CampaignAssigneeUndoRow } from "@/lib/assignments/assignee-undo";
import {
	classifyContactsCalledStatus,
	partitionContactsByCalledStatus,
	summarizeUndoAssigneePreview,
	type UndoAssigneePreviewCounts,
} from "@/lib/assignments/called-contacts";
import { markContactsHeldForOwnCalls } from "@/lib/assignments/retain-for-calling";
import { processDistributionJob } from "@/lib/assignments/process-distribution-job";
import { getCallListUrl } from "@/lib/app-url";
import { notifyContactsAssigned } from "@/lib/sms/contacts-assigned";
import {
	buildJobUndoUpdateForAssignee,
	flattenDistributionPlanItems,
	getUndoModeForRole,
	mapDistributionJobRow,
	parseUndoResultPayload,
	reclaimDistributionContacts,
	type DistributionJobPlan,
	type DistributionJobSummary,
	type UndoneAssigneeResult,
} from "@/lib/assignments/undo-distribution";
import { AUDIT_ACTIONS } from "@/lib/audit/types";
import { recordAuditEvent } from "@/lib/audit/log";
import { requireAuthSession } from "@/lib/auth/session";
import type { AuthorizationContext } from "@/lib/auth/permissions";
import {
	fetchAssigneeById,
	fetchCampaignAssigneeUndoRows,
	fetchContactsAssignedByActor,
	fetchContactsByIds,
	fetchDistributionContacts,
	fetchDistributionPoolContactIds,
	fetchHeldForOwnCallContactIds,
	fetchRecentDistributionJobsForActor,
} from "@/lib/queries/assignments";
import { fetchCampaignById } from "@/lib/queries/campaigns";
import { formatSupabaseError } from "@/lib/supabase/errors";
import { createClient } from "@/lib/supabase/server";
import {
	assignContactsSchema,
	bulkAssignContactsSchema,
	bulkDistributionChunkSchema,
	finalizeBulkDistributionSchema,
	redistributeHeldContactsSchema,
} from "@/lib/validations/assignments";
import type { ContactWithAssignee } from "@/types/domain";
import type { Json } from "@/types/database";

type ActionResult<T = undefined> =
	| { success: true; data?: T }
	| { success: false; error: string };

function getRequestedDistributionTotal(
	retainCount: number,
	assignments: Array<{ count: number }>,
): number {
	return (
		retainCount +
		assignments.reduce((sum, assignment) => sum + assignment.count, 0)
	);
}

function buildPoolChangedError(
	poolTotal: number,
	requestedTotal: number,
): string {
	return `The distribution pool changed while you were on this page. ${poolTotal} contacts are ready now, but your split totals ${requestedTotal}. Refresh the page to load the latest counts.`;
}

type AssigneeRecord = NonNullable<
	Awaited<ReturnType<typeof fetchAssigneeById>>
>;

async function loadValidatedAssignees(
	context: AuthorizationContext,
	assigneeIds: string[],
): Promise<
	| { success: true; assigneeById: Map<string, AssigneeRecord> }
	| { success: false; error: string }
> {
	const assigneeRecords = await Promise.all(
		assigneeIds.map(assigneeId => fetchAssigneeById(assigneeId)),
	);

	const assigneeById = new Map<string, AssigneeRecord>();

	for (let index = 0; index < assigneeIds.length; index += 1) {
		const assigneeId = assigneeIds[index]!;
		const assignee = assigneeRecords[index];

		if (!assignee || !assignee.is_active) {
			return {
				success: false,
				error: "One or more assignees were not found or are inactive.",
			};
		}

		if (!canAssignContactToAssignee(context, assignee)) {
			return {
				success: false,
				error: "You cannot assign contacts to one or more ministry members.",
			};
		}

		assigneeById.set(assigneeId, assignee);
	}

	return { success: true, assigneeById };
}

async function executeAssignmentGroups(
	supabase: Awaited<ReturnType<typeof createClient>>,
	_context: AuthorizationContext,
	params: {
		campaignId: string;
		assignmentGroups: BulkDistributionChunkAssignment[];
		assigneeById: Map<string, AssigneeRecord>;
		assignedBy: string;
		notes?: string | null;
	},
): Promise<
	| {
			success: true;
			assignedCount: number;
			reassignedCount: number;
			byAssignee: Array<{ assigneeId: string; name: string; count: number }>;
	  }
	| { success: false; error: string; assignedCount: number }
> {
	const { campaignId, assignmentGroups, assigneeById, assignedBy, notes } =
		params;

	const rpcAssignments = assignmentGroups.flatMap(group =>
		group.contactIds.map(contactId => ({
			contact_id: contactId,
			assignee_id: group.assigneeId,
		})),
	);

	if (rpcAssignments.length === 0) {
		return {
			success: true,
			assignedCount: 0,
			reassignedCount: 0,
			byAssignee: [],
		};
	}

	const rpcResult = await bulkAssignContactsRpc(supabase, {
		campaignId,
		assignments: rpcAssignments,
		assignedBy,
		notes,
	});

	if (!rpcResult.success) {
		return {
			success: false,
			error: rpcResult.error,
			assignedCount: 0,
		};
	}

	const byAssignee = assignmentGroups
		.map(group => ({
			assigneeId: group.assigneeId,
			name: assigneeById.get(group.assigneeId)?.name ?? "Unknown",
			count: group.contactIds.length,
		}))
		.filter(entry => entry.count > 0);

	return {
		success: true,
		assignedCount: rpcResult.data.assigned_count,
		reassignedCount: rpcResult.data.reassigned_count,
		byAssignee,
	};
}

function mergeAssigneeCounts(
	totals: Array<{ assigneeId: string; name: string; count: number }>,
	chunkCounts: Array<{ assigneeId: string; name: string; count: number }>,
) {
	const merged = new Map(totals.map(item => [item.assigneeId, { ...item }]));

	for (const item of chunkCounts) {
		const existing = merged.get(item.assigneeId);
		if (existing) {
			existing.count += item.count;
			continue;
		}

		merged.set(item.assigneeId, { ...item });
	}

	return [...merged.values()];
}

function revalidateAssignmentPaths(campaignId: string) {
	revalidatePath("/assignments");
	revalidatePath("/campaigns");
	revalidatePath("/dashboard");
	revalidatePath("/reports");
	revalidatePath("/my-calls");
	revalidatePath("/my-calls/queue");
	revalidatePath("/my-calls/list");
	revalidatePath(`/campaigns/${campaignId}`);
	revalidatePath(`/campaigns/${campaignId}/distribute`);
}

export async function assignContactsAction(
	values: unknown,
): Promise<ActionResult<{ assignedCount: number }>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const parsed = assignContactsSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error: parsed.error.issues[0]?.message ?? "Invalid assignment request.",
		};
	}

	const { campaignId, contactIds, assigneeId, notes } = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const assignee = await fetchAssigneeById(assigneeId);
	if (!assignee || !assignee.is_active) {
		return { success: false, error: "Assignee not found or inactive." };
	}

	if (!canAssignContactToAssignee(context, assignee)) {
		return {
			success: false,
			error: "You cannot assign contacts to this ministry member.",
		};
	}

	const contacts = await fetchContactsByIds(contactIds);

	if (contacts.length !== contactIds.length) {
		return { success: false, error: "One or more contacts were not found." };
	}

	const invalidContacts = contacts.filter(
		contact =>
			contact.campaign_id !== campaignId || !canAssignContact(context, contact),
	);

	if (invalidContacts.length > 0) {
		return {
			success: false,
			error: "You cannot assign one or more of the selected contacts.",
		};
	}

	const supabase = await createClient();
	const calledPartition = await partitionContactsByCalledStatus(
		supabase,
		contactIds,
	);

	if (calledPartition.calledIds.length > 0) {
		return {
			success: false,
			error:
				"Contacts with call attempts or saved responses stay with you and cannot be assigned.",
		};
	}

	let assignedCount = 0;
	let reassignedCount = 0;

	for (const contact of contacts) {
		const result = await assignContactToAssignee(supabase, {
			contact,
			assignee,
			campaignId,
			assignedBy: session.telepastor.id,
			notes,
		});

		if (!result.success) {
			return result;
		}

		assignedCount += 1;
		if (result.isReassignment) {
			reassignedCount += 1;
		}
	}

	revalidateAssignmentPaths(campaignId);

	await recordAuditEvent({
		actorId: session.telepastor.id,
		action:
			reassignedCount > 0
				? AUDIT_ACTIONS.CONTACTS_REASSIGNED
				: AUDIT_ACTIONS.CONTACTS_ASSIGNED,
		entityType: "campaign",
		entityId: campaignId,
		metadata: {
			assigneeId,
			assigneeName: assignee.name,
			assignedCount,
			reassignedCount,
			contactIds,
		},
	});

	const callListUrl = await getCallListUrl();
	after(() =>
		notifyContactsAssigned({
			campaignId,
			distributionKey: `manual:${crypto.randomUUID()}`,
			byAssignee: [{ assigneeId, count: assignedCount }],
			actorId: session.telepastor.id,
			callListUrl,
		}),
	);

	return {
		success: true,
		data: { assignedCount },
	};
}

export async function bulkAssignContactsAction(values: unknown): Promise<
	ActionResult<{
		assignedCount: number;
		byAssignee: Array<{ assigneeId: string; name: string; count: number }>;
	}>
> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const parsed = bulkAssignContactsSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error:
				parsed.error.issues[0]?.message ?? "Invalid bulk assignment request.",
		};
	}

	const { campaignId, assignments, notes, retainCount = 0 } = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const actorCanRetain = canRetainContactsForCalling(context.telepastor.role);
	if (retainCount > 0 && !actorCanRetain) {
		return {
			success: false,
			error: "You cannot retain contacts for your own calling.",
		};
	}

	const poolContactIds = await fetchDistributionPoolContactIds(
		campaignId,
		context,
	);

	if (poolContactIds.length === 0) {
		return {
			success: false,
			error: "No contacts are ready to assign.",
		};
	}

	if (retainCount > poolContactIds.length) {
		return {
			success: false,
			error: `You can retain at most ${poolContactIds.length} contacts.`,
		};
	}

	const splitMap = new Map(
		assignments.map(assignment => [assignment.assigneeId, assignment.count]),
	);

	const requestedTotal = getRequestedDistributionTotal(
		retainCount,
		assignments,
	);

	if (requestedTotal !== poolContactIds.length) {
		return {
			success: false,
			error: buildPoolChangedError(poolContactIds.length, requestedTotal),
		};
	}

	if (
		!validateDistributionTotals(poolContactIds.length, retainCount, splitMap)
	) {
		return {
			success: false,
			error: `Retained and assigned counts must total ${poolContactIds.length} contacts.`,
		};
	}

	const assigneeIds = assignments.map(assignment => assignment.assigneeId);
	const assigneeResult = await loadValidatedAssignees(context, assigneeIds);

	if (!assigneeResult.success) {
		return assigneeResult;
	}

	const plan = buildBulkDistributionPlan(
		poolContactIds,
		retainCount,
		splitMap,
		assigneeIds,
	);

	const supabase = await createClient();
	let assignedCount = 0;
	let reassignedCount = 0;
	let byAssignee: Array<{ assigneeId: string; name: string; count: number }> =
		[];

	for (const chunk of plan.chunks) {
		const chunkResult = await executeAssignmentGroups(supabase, context, {
			campaignId,
			assignmentGroups: chunk,
			assigneeById: assigneeResult.assigneeById,
			assignedBy: session.telepastor.id,
			notes,
		});

		if (!chunkResult.success) {
			return {
				success: false,
				error: chunkResult.error,
			};
		}

		assignedCount += chunkResult.assignedCount;
		reassignedCount += chunkResult.reassignedCount;
		byAssignee = mergeAssigneeCounts(byAssignee, chunkResult.byAssignee);
	}

	if (plan.retainedContactIds.length > 0) {
		const retainResult = await markContactsHeldForOwnCalls(supabase, {
			contactIds: plan.retainedContactIds,
			actorId: session.telepastor.id,
			campaignId,
		});

		if (!retainResult.success) {
			return {
				success: false,
				error:
					assignedCount > 0
						? `${retainResult.error} ${assignedCount} contacts were assigned before the error.`
						: retainResult.error,
			};
		}
	}

	revalidateAssignmentPaths(campaignId);

	await recordAuditEvent({
		actorId: session.telepastor.id,
		action: AUDIT_ACTIONS.CONTACTS_BULK_ASSIGNED,
		entityType: "campaign",
		entityId: campaignId,
		metadata: {
			assignedCount,
			reassignedCount,
			retainCount,
			poolTotal: poolContactIds.length,
			byAssignee,
		},
	});

	return {
		success: true,
		data: {
			assignedCount,
			byAssignee,
		},
	};
}

export async function prepareBulkDistributionAction(values: unknown): Promise<
	ActionResult<{
		chunks: BulkDistributionChunkAssignment[][];
		retainedContactIds: string[];
		poolTotal: number;
		distributableTotal: number;
		assigneeSummary: Array<{ assigneeId: string; name: string; count: number }>;
	}>
> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const parsed = bulkAssignContactsSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error:
				parsed.error.issues[0]?.message ?? "Invalid bulk assignment request.",
		};
	}

	const { campaignId, assignments, retainCount = 0 } = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const actorCanRetain = canRetainContactsForCalling(context.telepastor.role);
	if (retainCount > 0 && !actorCanRetain) {
		return {
			success: false,
			error: "You cannot retain contacts for your own calling.",
		};
	}

	const poolContactIds = await fetchDistributionPoolContactIds(
		campaignId,
		context,
	);

	if (poolContactIds.length === 0) {
		return {
			success: false,
			error: "No contacts are ready to assign.",
		};
	}

	if (retainCount > poolContactIds.length) {
		return {
			success: false,
			error: `You can retain at most ${poolContactIds.length} contacts.`,
		};
	}

	const splitMap = new Map(
		assignments.map(assignment => [assignment.assigneeId, assignment.count]),
	);

	const requestedTotal = getRequestedDistributionTotal(
		retainCount,
		assignments,
	);

	if (requestedTotal !== poolContactIds.length) {
		return {
			success: false,
			error: buildPoolChangedError(poolContactIds.length, requestedTotal),
		};
	}

	let plan;
	try {
		plan = buildBulkDistributionPlan(
			poolContactIds,
			retainCount,
			splitMap,
			assignments.map(assignment => assignment.assigneeId),
		);
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Distribution totals do not match the available contacts.",
		};
	}

	const assigneeResult = await loadValidatedAssignees(
		context,
		assignments.map(assignment => assignment.assigneeId),
	);

	if (!assigneeResult.success) {
		return assigneeResult;
	}

	const assigneeSummary = assignments.map(assignment => ({
		assigneeId: assignment.assigneeId,
		name:
			assigneeResult.assigneeById.get(assignment.assigneeId)?.name ?? "Unknown",
		count: assignment.count,
	}));

	return {
		success: true,
		data: {
			chunks: plan.chunks,
			retainedContactIds: plan.retainedContactIds,
			poolTotal: plan.poolTotal,
			distributableTotal: plan.distributableTotal,
			assigneeSummary,
		},
	};
}

export async function executeBulkDistributionChunkAction(
	values: unknown,
): Promise<
	ActionResult<{
		assignedCount: number;
		reassignedCount: number;
		byAssignee: Array<{ assigneeId: string; name: string; count: number }>;
	}>
> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const parsed = bulkDistributionChunkSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error: parsed.error.issues[0]?.message ?? "Invalid distribution chunk.",
		};
	}

	const { campaignId, assignments, notes } = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const assigneeIds = assignments.map(assignment => assignment.assigneeId);
	const assigneeResult = await loadValidatedAssignees(context, assigneeIds);

	if (!assigneeResult.success) {
		return assigneeResult;
	}

	const supabase = await createClient();
	const chunkResult = await executeAssignmentGroups(supabase, context, {
		campaignId,
		assignmentGroups: assignments,
		assigneeById: assigneeResult.assigneeById,
		assignedBy: session.telepastor.id,
		notes,
	});

	if (!chunkResult.success) {
		return {
			success: false,
			error: chunkResult.error,
		};
	}

	return {
		success: true,
		data: {
			assignedCount: chunkResult.assignedCount,
			reassignedCount: chunkResult.reassignedCount,
			byAssignee: chunkResult.byAssignee,
		},
	};
}

export async function finalizeBulkDistributionAction(
	values: unknown,
): Promise<ActionResult<{ assignedCount: number }>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const parsed = finalizeBulkDistributionSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error: parsed.error.issues[0]?.message ?? "Invalid distribution summary.",
		};
	}

	const {
		campaignId,
		retainedContactIds,
		poolTotal,
		retainCount,
		assignedCount,
		reassignedCount,
		byAssignee,
		notes,
	} = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const supabase = await createClient();

	if (retainedContactIds.length > 0) {
		const retainResult = await markContactsHeldForOwnCalls(supabase, {
			contactIds: retainedContactIds,
			actorId: session.telepastor.id,
			campaignId,
		});

		if (!retainResult.success) {
			return {
				success: false,
				error:
					assignedCount > 0
						? `${retainResult.error} ${assignedCount} contacts were assigned before the error.`
						: retainResult.error,
			};
		}
	}

	revalidateAssignmentPaths(campaignId);

	await recordAuditEvent({
		actorId: session.telepastor.id,
		action: AUDIT_ACTIONS.CONTACTS_BULK_ASSIGNED,
		entityType: "campaign",
		entityId: campaignId,
		metadata: {
			assignedCount,
			reassignedCount,
			retainCount,
			poolTotal,
			byAssignee,
			notes: notes ?? null,
		},
	});

	return {
		success: true,
		data: { assignedCount },
	};
}

export async function startDistributionJobAction(
	values: unknown,
): Promise<ActionResult<{ jobId: string }>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to assign contacts.",
		};
	}

	const prepared = await prepareBulkDistributionAction(values);
	if (!prepared.success) {
		return { success: false, error: prepared.error };
	}

	if (!prepared.data) {
		return { success: false, error: "Failed to prepare distribution." };
	}

	const {
		chunks,
		retainedContactIds,
		poolTotal,
		distributableTotal,
		assigneeSummary,
	} = prepared.data;

	const parsed = bulkAssignContactsSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error:
				parsed.error.issues[0]?.message ?? "Invalid bulk assignment request.",
		};
	}

	const { campaignId, retainCount = 0 } = parsed.data;
	const supabase = await createClient();

	const { data: job, error: insertError } = await supabase
		.from("distribution_jobs")
		.insert({
			campaign_id: campaignId,
			actor_id: session.telepastor.id,
			status: "pending",
			retain_count: retainCount,
			pool_total: poolTotal,
			progress_total:
				distributableTotal > 0 ? distributableTotal : retainedContactIds.length,
			plan: {
				chunks,
				retainedContactIds,
				byAssignee: assigneeSummary,
			},
		})
		.select("id")
		.single();

	if (insertError || !job) {
		return {
			success: false,
			error: formatSupabaseError(
				insertError,
				"Failed to start distribution job.",
			),
		};
	}

	const callListUrl = await getCallListUrl();
	after(async () => {
		await processDistributionJob(job.id, { callListUrl });
		revalidateAssignmentPaths(campaignId);
	});

	return {
		success: true,
		data: { jobId: job.id },
	};
}

export async function startHeldContactsDistributionJobAction(
	values: unknown,
): Promise<ActionResult<{ jobId: string }>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (
		!canDistributeContacts(context) ||
		!canRetainContactsForCalling(context.telepastor.role)
	) {
		return {
			success: false,
			error: "You cannot give out contacts kept for your own calls.",
		};
	}

	const parsed = redistributeHeldContactsSchema.safeParse(values);
	if (!parsed.success) {
		return {
			success: false,
			error:
				parsed.error.issues[0]?.message ??
				"Invalid request to give kept contacts.",
		};
	}

	const { campaignId, assigneeId, count } = parsed.data;

	const campaign = await fetchCampaignById(campaignId);
	if (!campaign) {
		return { success: false, error: "Campaign not found." };
	}

	const assignee = await fetchAssigneeById(assigneeId);
	if (!assignee || !assignee.is_active) {
		return { success: false, error: "Assignee not found or inactive." };
	}

	if (!canAssignContactToAssignee(context, assignee)) {
		return {
			success: false,
			error: "You cannot assign contacts to this ministry member.",
		};
	}

	const heldContactIds = await fetchHeldForOwnCallContactIds(
		campaignId,
		session.telepastor.id,
		{ uncalledOnly: true },
	);

	if (heldContactIds.length === 0) {
		return {
			success: false,
			error: "You have no contacts kept for your own calls in this campaign.",
		};
	}

	if (count > heldContactIds.length) {
		return {
			success: false,
			error: `You can give at most ${heldContactIds.length} kept contact${heldContactIds.length === 1 ? "" : "s"}. Refresh the page to load the latest count.`,
		};
	}

	const contactIds = heldContactIds.slice(0, count);
	const chunks = chunkPartitionedContacts(
		[{ assigneeId, contactIds }],
		DISTRIBUTION_CHUNK_SIZE,
	);

	const supabase = await createClient();
	const { data: job, error: insertError } = await supabase
		.from("distribution_jobs")
		.insert({
			campaign_id: campaignId,
			actor_id: session.telepastor.id,
			status: "pending",
			retain_count: 0,
			pool_total: heldContactIds.length,
			progress_total: contactIds.length,
			plan: {
				chunks,
				retainedContactIds: [],
				byAssignee: [
					{
						assigneeId,
						name: assignee.name,
						count: contactIds.length,
					},
				],
			},
		})
		.select("id")
		.single();

	if (insertError || !job) {
		return {
			success: false,
			error: formatSupabaseError(
				insertError,
				"Failed to start distribution job.",
			),
		};
	}

	const callListUrl = await getCallListUrl();
	after(async () => {
		await processDistributionJob(job.id, { callListUrl });
		revalidateAssignmentPaths(campaignId);
	});

	return {
		success: true,
		data: { jobId: job.id },
	};
}

export async function getDistributionJobStatusAction(jobId: string): Promise<
	ActionResult<{
		status: "pending" | "running" | "completed" | "failed" | "undone";
		progressCompleted: number;
		progressTotal: number;
		assignedCount: number;
		errorMessage: string | null;
		byAssignee: Array<{ assigneeId: string; name: string; count: number }>;
	}>
> {
	const session = await requireAuthSession();
	const supabase = await createClient();

	const { data: job, error } = await supabase
		.from("distribution_jobs")
		.select(
			"status, progress_completed, progress_total, assigned_count, error_message, result, actor_id",
		)
		.eq("id", jobId)
		.maybeSingle();

	if (error) {
		return { success: false, error: error.message };
	}

	if (!job || job.actor_id !== session.telepastor.id) {
		return { success: false, error: "Distribution job not found." };
	}

	const result = job.result as {
		byAssignee?: Array<{ assigneeId: string; name: string; count: number }>;
	} | null;

	return {
		success: true,
		data: {
			status: job.status as
				| "pending"
				| "running"
				| "completed"
				| "failed"
				| "undone",
			progressCompleted: job.progress_completed,
			progressTotal: job.progress_total,
			assignedCount: job.assigned_count,
			errorMessage: job.error_message,
			byAssignee: result?.byAssignee ?? [],
		},
	};
}

export async function listCampaignAssigneeUndoRowsAction(
	campaignId: string,
): Promise<ActionResult<CampaignAssigneeUndoRow[]>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to view distributions.",
		};
	}

	if (!campaignId.trim()) {
		return { success: false, error: "Campaign is required." };
	}

	try {
		const rows = await fetchCampaignAssigneeUndoRows(
			campaignId,
			session.telepastor.id,
		);
		return { success: true, data: rows };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error && error.message.trim()
					? error.message
					: "Failed to load assigned people.",
		};
	}
}

export async function listCampaignDistributionJobsAction(
	campaignId: string,
): Promise<ActionResult<DistributionJobSummary[]>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to view distributions.",
		};
	}

	if (!campaignId.trim()) {
		return { success: false, error: "Campaign is required." };
	}

	try {
		const jobs = await fetchRecentDistributionJobsForActor(
			campaignId,
			session.telepastor.id,
		);
		return { success: true, data: jobs };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error && error.message.trim()
					? error.message
					: "Failed to load distribution history.",
		};
	}
}

export async function previewUndoAssigneeAction(
	campaignId: string,
	assigneeId: string,
): Promise<ActionResult<UndoAssigneePreviewCounts>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to undo assignments.",
		};
	}

	if (!campaignId.trim() || !assigneeId.trim()) {
		return { success: false, error: "Campaign and assignee are required." };
	}

	const supabase = await createClient();
	const contacts = await fetchContactsAssignedByActor(
		campaignId,
		session.telepastor.id,
		assigneeId,
	);
	const preview = summarizeUndoAssigneePreview(
		contacts.map(contact => contact.id),
		assigneeId,
		await classifyContactsCalledStatus(
			supabase,
			contacts.map(contact => contact.id),
		),
	);

	return { success: true, data: preview };
}

export async function undoAssigneeAssignmentsAction(
	campaignId: string,
	assigneeId: string,
): Promise<
	ActionResult<{
		reclaimedCount: number;
		blockedCount: number;
		keptCalledCount: number;
		otherBlockedCount: number;
		assigneeId: string;
	}>
> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to undo assignments.",
		};
	}

	if (!campaignId.trim() || !assigneeId.trim()) {
		return { success: false, error: "Campaign and assignee are required." };
	}

	const assignee = await fetchAssigneeById(assigneeId);
	if (!assignee) {
		return { success: false, error: "Assignee not found." };
	}

	const supabase = await createClient();
	const contacts = await fetchContactsAssignedByActor(
		campaignId,
		session.telepastor.id,
		assigneeId,
	);

	if (contacts.length === 0) {
		return {
			success: false,
			error: "That person has no contacts assigned from you in this campaign.",
		};
	}

	const mode = getUndoModeForRole(session.telepastor.role);
	const reclaimResult = await reclaimDistributionContacts(supabase, {
		campaignId,
		actorId: session.telepastor.id,
		mode,
		items: contacts.map(contact => ({
			contact_id: contact.id,
			expected_assignee_id: assigneeId,
		})),
	});

	if (!reclaimResult.success) {
		return { success: false, error: reclaimResult.error };
	}

	const undoneAt = new Date().toISOString();
	const { reclaimedCount, blockedCount, keptCalledCount, otherBlockedCount } =
		reclaimResult.data;
	const assigneeUndo: UndoneAssigneeResult = {
		assigneeId,
		name: assignee.name,
		reclaimedCount,
		blockedCount,
		keptCalledCount,
		otherBlockedCount,
		undoneAt,
	};

	try {
		const jobs = await fetchRecentDistributionJobsForActor(
			campaignId,
			session.telepastor.id,
			100,
		);

		for (const job of jobs) {
			if (job.status !== "completed") {
				continue;
			}

			const jobRow = await supabase
				.from("distribution_jobs")
				.select("id, result, undo_result, status")
				.eq("id", job.id)
				.maybeSingle();

			if (jobRow.error || !jobRow.data) {
				continue;
			}

			const update = buildJobUndoUpdateForAssignee({
				result: jobRow.data.result,
				undoResult: jobRow.data.undo_result,
				assigneeUndo,
				mode,
			});

			if (!update.shouldUpdate) {
				continue;
			}

			const updatePayload: {
				undo_result: Json;
				status?: "undone";
				undone_at?: string;
			} = {
				undo_result: update.undoResultPayload as unknown as Json,
			};

			if (update.allAssigneesUndone) {
				updatePayload.status = "undone";
				updatePayload.undone_at = undoneAt;
			}

			await supabase
				.from("distribution_jobs")
				.update(updatePayload)
				.eq("id", job.id)
				.eq("actor_id", session.telepastor.id)
				.eq("status", "completed");
		}
	} catch {
		// Reclaim already succeeded; job history is bookkeeping only.
	}

	await recordAuditEvent({
		actorId: session.telepastor.id,
		action: AUDIT_ACTIONS.CONTACTS_DISTRIBUTION_UNDONE,
		entityType: "campaign",
		entityId: campaignId,
		metadata: {
			assigneeId,
			assigneeName: assignee.name,
			reclaimedCount,
			blockedCount,
			keptCalledCount,
			otherBlockedCount,
			mode,
			scope: "assignee",
		},
	});

	revalidateAssignmentPaths(campaignId);

	return {
		success: true,
		data: {
			reclaimedCount,
			blockedCount,
			keptCalledCount,
			otherBlockedCount,
			assigneeId,
		},
	};
}

export async function previewUndoDistributionAssigneeAction(
	jobId: string,
	assigneeId: string,
): Promise<ActionResult<UndoAssigneePreviewCounts>> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to undo distributions.",
		};
	}

	if (!jobId.trim()) {
		return { success: false, error: "Distribution job is required." };
	}

	if (!assigneeId.trim()) {
		return { success: false, error: "Assignee is required." };
	}

	const supabase = await createClient();
	const { data: job, error } = await supabase
		.from("distribution_jobs")
		.select("*")
		.eq("id", jobId)
		.maybeSingle();

	if (error) {
		return { success: false, error: error.message };
	}

	if (!job || job.actor_id !== session.telepastor.id) {
		return {
			success: false,
			error: "Only the person who ran this distribution can undo it.",
		};
	}

	if (job.status !== "completed") {
		return {
			success: false,
			error: "Only completed distributions can be previewed for undo.",
		};
	}

	const existingUndo = parseUndoResultPayload(job.undo_result);
	if (existingUndo.byAssignee[assigneeId]) {
		return {
			success: false,
			error: "That assignee's share of this distribution was already undone.",
		};
	}

	const plan = (job.plan ?? {}) as DistributionJobPlan;
	const items = flattenDistributionPlanItems(plan, assigneeId);
	const preview = summarizeUndoAssigneePreview(
		items.map(item => item.contact_id),
		assigneeId,
		await classifyContactsCalledStatus(
			supabase,
			items.map(item => item.contact_id),
		),
	);

	return { success: true, data: preview };
}

export async function undoDistributionJobAction(
	jobId: string,
	assigneeId: string,
): Promise<
	ActionResult<{
		reclaimedCount: number;
		blockedCount: number;
		keptCalledCount: number;
		otherBlockedCount: number;
		assigneeId: string;
		job: DistributionJobSummary;
	}>
> {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		return {
			success: false,
			error: "You are not allowed to undo distributions.",
		};
	}

	if (!jobId.trim()) {
		return { success: false, error: "Distribution job is required." };
	}

	if (!assigneeId.trim()) {
		return { success: false, error: "Assignee is required." };
	}

	const supabase = await createClient();
	const { data: job, error } = await supabase
		.from("distribution_jobs")
		.select("*")
		.eq("id", jobId)
		.maybeSingle();

	if (error) {
		return { success: false, error: error.message };
	}

	if (!job || job.actor_id !== session.telepastor.id) {
		return {
			success: false,
			error: "Only the person who ran this distribution can undo it.",
		};
	}

	if (job.status === "undone") {
		return {
			success: false,
			error: "This distribution has already been fully undone.",
		};
	}

	if (job.status !== "completed") {
		return {
			success: false,
			error: "Only completed distributions can be undone.",
		};
	}

	const existingUndo = parseUndoResultPayload(job.undo_result);
	if (existingUndo.byAssignee[assigneeId]) {
		return {
			success: false,
			error: "That assignee's share of this distribution was already undone.",
		};
	}

	const resultPayload =
		job.result && typeof job.result === "object" && !Array.isArray(job.result)
			? (job.result as Record<string, unknown>)
			: null;
	const byAssigneeList = Array.isArray(resultPayload?.byAssignee)
		? (resultPayload.byAssignee as Array<{
				assigneeId?: string;
				name?: string;
				count?: number;
			}>)
		: [];
	const assigneeSummary = byAssigneeList.find(
		entry => entry.assigneeId === assigneeId,
	);
	const assigneeName = assigneeSummary?.name?.trim() || "Unknown";

	const plan = (job.plan ?? {}) as DistributionJobPlan;
	const items = flattenDistributionPlanItems(plan, assigneeId);

	if (items.length === 0) {
		return {
			success: false,
			error: "No contacts from this distribution were assigned to that person.",
		};
	}

	const mode = getUndoModeForRole(session.telepastor.role);
	const reclaimResult = await reclaimDistributionContacts(supabase, {
		campaignId: job.campaign_id,
		actorId: session.telepastor.id,
		mode,
		items,
	});

	if (!reclaimResult.success) {
		return { success: false, error: reclaimResult.error };
	}

	const undoneAt = new Date().toISOString();
	const { reclaimedCount, blockedCount, keptCalledCount, otherBlockedCount } =
		reclaimResult.data;
	const assigneeUndo: UndoneAssigneeResult = {
		assigneeId,
		name: assigneeName,
		reclaimedCount,
		blockedCount,
		keptCalledCount,
		otherBlockedCount,
		undoneAt,
	};

	const nextByAssignee = {
		...existingUndo.byAssignee,
		[assigneeId]: assigneeUndo,
	};

	const undoableAssigneeIds = byAssigneeList
		.filter(entry => Boolean(entry.assigneeId) && Number(entry.count ?? 0) > 0)
		.map(entry => String(entry.assigneeId));
	const allAssigneesUndone =
		undoableAssigneeIds.length > 0 &&
		undoableAssigneeIds.every(id => Boolean(nextByAssignee[id]));

	const undoResultPayload = {
		byAssignee: nextByAssignee,
		mode,
		blocked: reclaimResult.data.blocked.slice(0, 50),
	};

	const updatePayload: {
		undo_result: Json;
		status?: "undone";
		undone_at?: string;
	} = {
		undo_result: undoResultPayload as unknown as Json,
	};

	if (allAssigneesUndone) {
		updatePayload.status = "undone";
		updatePayload.undone_at = undoneAt;
	}

	const { data: updatedJob, error: updateError } = await supabase
		.from("distribution_jobs")
		.update(updatePayload)
		.eq("id", jobId)
		.eq("actor_id", session.telepastor.id)
		.eq("status", "completed")
		.select(
			"id, campaign_id, status, retain_count, pool_total, assigned_count, completed_at, undone_at, result, undo_result, plan",
		)
		.maybeSingle();

	if (updateError) {
		// Migration may not include new columns yet; still report reclaim success.
		if (
			updateError.message?.includes("undone") ||
			updateError.code === "23514" ||
			updateError.code === "42703"
		) {
			await recordAuditEvent({
				actorId: session.telepastor.id,
				action: AUDIT_ACTIONS.CONTACTS_DISTRIBUTION_UNDONE,
				entityType: "campaign",
				entityId: job.campaign_id,
				metadata: {
					jobId,
					assigneeId,
					assigneeName,
					reclaimedCount,
					blockedCount,
					keptCalledCount,
					otherBlockedCount,
					mode,
					statusUpdateSkipped: true,
				},
			});

			revalidateAssignmentPaths(job.campaign_id);

			return {
				success: true,
				data: {
					reclaimedCount,
					blockedCount,
					keptCalledCount,
					otherBlockedCount,
					assigneeId,
					job: mapDistributionJobRow({
						...job,
						status: allAssigneesUndone ? "undone" : job.status,
						undone_at: allAssigneesUndone ? undoneAt : job.undone_at,
						undo_result: undoResultPayload as unknown as Json,
					}),
				},
			};
		}

		return { success: false, error: updateError.message };
	}

	if (!updatedJob) {
		return {
			success: false,
			error: "Distribution was already undone or changed.",
		};
	}

	await recordAuditEvent({
		actorId: session.telepastor.id,
		action: AUDIT_ACTIONS.CONTACTS_DISTRIBUTION_UNDONE,
		entityType: "campaign",
		entityId: job.campaign_id,
		metadata: {
			jobId,
			assigneeId,
			assigneeName,
			reclaimedCount,
			blockedCount,
			keptCalledCount,
			otherBlockedCount,
			mode,
			fullyUndone: allAssigneesUndone,
		},
	});

	revalidateAssignmentPaths(job.campaign_id);

	return {
		success: true,
		data: {
			reclaimedCount,
			blockedCount,
			keptCalledCount,
			otherBlockedCount,
			assigneeId,
			job: mapDistributionJobRow(updatedJob),
		},
	};
}

export async function requireCampaignDistributionAccess(campaignId: string) {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		redirect("/dashboard");
	}

	const campaign = await fetchCampaignById(campaignId);

	if (!campaign) {
		redirect(
			context.telepastor.role === "LEADER" ? "/assignments" : "/campaigns",
		);
	}

	if (context.telepastor.role === "LEADER") {
		const supabase = await createClient();
		const { count } = await supabase
			.from("contacts")
			.select("*", { count: "exact", head: true })
			.eq("campaign_id", campaignId)
			.eq("current_assignee_id", session.telepastor.id);

		if (!count) {
			redirect("/assignments");
		}
	} else if (
		context.telepastor.role === "GOVERNOR" ||
		context.telepastor.role === "SUPER_ADMIN"
	) {
		if (!canDistributeContacts(context)) {
			redirect("/campaigns");
		}
	}

	return { session, campaign, context };
}

export async function requireAssignmentsAccess() {
	const session = await requireAuthSession();
	const context = { telepastor: session.telepastor };

	if (!canDistributeContacts(context)) {
		redirect("/dashboard");
	}

	return { session, context };
}

export async function loadDistributionContactsAction(
	campaignId: string,
): Promise<ActionResult<ContactWithAssignee[]>> {
	if (!campaignId.trim()) {
		return { success: false, error: "Campaign is required." };
	}

	const { context } = await requireAssignmentsAccess();

	try {
		const contacts = await fetchDistributionContacts(campaignId, context, {
			pool: "all",
		});
		return { success: true, data: contacts };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error && error.message.trim()
					? error.message
					: "Failed to load contacts.",
		};
	}
}
