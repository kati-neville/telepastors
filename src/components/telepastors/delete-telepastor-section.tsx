"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteTelepastorAction } from "@/app/actions/telepastors";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { RoleBadge } from "@/components/telepastors/telepastor-status-badge";
import type { TelepastorDetail, TelepastorSummary } from "@/types/domain";

/** Select value for "leave them without a leader" (leaders only). */
const NO_LEADER = "__none__";

export function DeleteTelepastorSection({
	telepastor,
	reportingMembers = [],
	replacementOptions = [],
}: {
	telepastor: TelepastorDetail;
	/** People who report directly to this leader or governor. */
	reportingMembers?: TelepastorSummary[];
	/** Other active leaders (or governors) who can take them over. */
	replacementOptions?: TelepastorSummary[];
}) {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();
	const [open, setOpen] = useState(false);
	const [confirmName, setConfirmName] = useState("");
	const [reassignTo, setReassignTo] = useState<string>("");

	const isGovernor = telepastor.role === "GOVERNOR";
	const hasMembers = reportingMembers.length > 0;
	const positionLabel = isGovernor ? "governor" : "leader";
	const reassignItems = [
		...replacementOptions.map((option) => ({
			value: option.id,
			label: option.name,
		})),
		...(!isGovernor ? [{ value: NO_LEADER, label: "Don't move them (no leader)" }] : []),
	];
	const reassignChosen = !hasMembers || reassignTo !== "";

	const nameMatches =
		confirmName.trim().toLocaleLowerCase() ===
		telepastor.name.trim().toLocaleLowerCase();

	const handleConfirm = () => {
		if (!nameMatches || !reassignChosen) return;

		startTransition(async () => {
			const result = await deleteTelepastorAction(telepastor.id, {
				confirmName,
				confirm: true,
				...(hasMembers && reassignTo && reassignTo !== NO_LEADER
					? { reassignToId: reassignTo }
					: {}),
			});

			if (!result.success) {
				toast.error(result.error);
				return;
			}

			const movedTo = replacementOptions.find((option) => option.id === reassignTo);
			toast.success(
				movedTo
					? `${telepastor.name} was deleted. ${reportingMembers.length} member${
							reportingMembers.length === 1 ? "" : "s"
						} moved to ${movedTo.name}.`
					: `${telepastor.name} was permanently deleted`,
			);
			setOpen(false);
			router.push("/telepastors");
			router.refresh();
		});
	};

	return (
		<section className="rounded-xl border border-destructive/30 bg-card p-6 shadow-sm">
			<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-2">
					<h3 className="font-heading text-lg font-semibold text-destructive">
						Delete permanently
					</h3>
					<p className="text-sm text-muted-foreground">
						Removes {telepastor.name}&apos;s account, sign-in access, and
						related assignment/call history.
						{hasMembers
							? ` ${reportingMembers.length} ${
									reportingMembers.length === 1 ? "person reports" : "people report"
								} to this ${positionLabel}; you'll choose who takes them over.`
							: ""}{" "}
						This cannot be undone.
					</p>
				</div>

				<AlertDialog
					open={open}
					onOpenChange={(nextOpen) => {
						setOpen(nextOpen);
						if (!nextOpen) {
							setConfirmName("");
							setReassignTo("");
						}
					}}
				>
					<AlertDialogTrigger
						render={
							<Button variant="destructive" disabled={isPending}>
								<Trash2 />
								Delete member
							</Button>
						}
					/>
					<AlertDialogContent className="sm:max-w-xl">
						<AlertDialogHeader>
							<AlertDialogTitle>Delete {telepastor.name}?</AlertDialogTitle>
							<AlertDialogDescription>
								This permanently deletes the ministry profile and login. Type{" "}
								<span className="font-medium text-foreground">
									{telepastor.name}
								</span>{" "}
								to confirm.
							</AlertDialogDescription>
						</AlertDialogHeader>

						{hasMembers ? (
							<div className="space-y-3 rounded-lg border bg-muted/30 p-3">
								<p className="text-sm font-medium">
									{reportingMembers.length}{" "}
									{reportingMembers.length === 1 ? "person reports" : "people report"} to{" "}
									{telepastor.name}
								</p>
								<ul className="max-h-40 space-y-1.5 overflow-y-auto text-sm">
									{reportingMembers.map((member) => (
										<li
											key={member.id}
											className="flex items-center justify-between gap-2"
										>
											<span className="truncate">{member.name}</span>
											<RoleBadge role={member.role} />
										</li>
									))}
								</ul>
								<div className="space-y-2">
									<Label htmlFor="delete-telepastor-reassign">
										Move them to
									</Label>
									<Select
										value={reassignTo || null}
										items={reassignItems}
										onValueChange={(value) => setReassignTo(value ? String(value) : "")}
										disabled={isPending}
									>
										<SelectTrigger id="delete-telepastor-reassign" className="w-full">
											<SelectValue placeholder={`Choose another ${positionLabel}`} />
										</SelectTrigger>
										<SelectContent>
											{reassignItems.map((item) => (
												<SelectItem key={item.value} value={item.value}>
													{item.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<p className="text-xs text-muted-foreground">
										{isGovernor
											? "They keep their roles. Leaders move with their teams to the new governor."
											: "They stay telepastors and report to the new leader and that leader's governor."}
									</p>
									{replacementOptions.length === 0 ? (
										<p className="text-xs text-destructive">
											There&apos;s no other active {positionLabel} to move them to.
											{isGovernor ? " Make someone a governor first." : ""}
										</p>
									) : null}
								</div>
							</div>
						) : null}

						<div className="space-y-2">
							<Label htmlFor="delete-telepastor-confirm-name">
								Member name
							</Label>
							<Input
								id="delete-telepastor-confirm-name"
								value={confirmName}
								onChange={(event) => setConfirmName(event.target.value)}
								placeholder={telepastor.name}
								autoComplete="off"
								disabled={isPending}
							/>
						</div>

						<AlertDialogFooter>
							<AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={handleConfirm}
								disabled={isPending || !nameMatches || !reassignChosen}
							>
								{isPending ? (
									<>
										<Loader2 className="animate-spin" />
										Deleting...
									</>
								) : (
									"Delete permanently"
								)}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</div>
		</section>
	);
}
