"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Copy, Info, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import {
  confirmBroadcastAction,
  previewBroadcastAction,
} from "@/app/actions/broadcasts";
import { BroadcastStatusBadge } from "@/components/broadcasts/broadcast-status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  BROADCAST_SCOPE_DESCRIPTIONS,
  BROADCAST_SCOPE_LABELS,
} from "@/lib/broadcasts/labels";
import { parseManualNumbers } from "@/lib/broadcasts/manual-numbers";
import type { BroadcastDraft } from "@/lib/broadcasts/draft";
import type { BroadcastAudienceCounts } from "@/lib/broadcasts/recipients";
import type { BroadcastComposerValues } from "@/lib/validations/broadcasts";
import {
  BROADCAST_AUDIENCES,
  MANUAL_NUMBERS_MAX,
  type BroadcastAudience,
  type BroadcastPreview,
} from "@/types/domain";

type BroadcastComposerProps = {
  audienceCounts: BroadcastAudienceCounts;
  providerMode: "live" | "test" | "unconfigured";
  providerName: string | null;
  providerStatusMessage: string | null;
  /** Pre-fills the composer when re-sending an earlier broadcast. */
  initialDraft?: BroadcastDraft | null;
};

export function BroadcastComposer({
  audienceCounts,
  providerMode,
  providerName,
  providerStatusMessage,
  initialDraft = null,
}: BroadcastComposerProps) {
  const router = useRouter();
  const providerConfigured = providerMode !== "unconfigured";
  const [isPending, startTransition] = useTransition();
  const [audience, setAudience] = useState<BroadcastAudience>(
    initialDraft?.audience ?? "ALL_MEMBERS",
  );
  const [message, setMessage] = useState(initialDraft?.message ?? "");
  const [phoneNumbers, setPhoneNumbers] = useState(
    initialDraft?.phoneNumbers ?? "",
  );
  const [draft, setDraft] = useState(initialDraft);
  const [preview, setPreview] = useState<BroadcastPreview | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingValues, setPendingValues] =
    useState<BroadcastComposerValues | null>(null);

  const audienceItems = useMemo(
    () =>
      BROADCAST_AUDIENCES.map((item) => ({
        value: item,
        label:
          item === "MANUAL_NUMBERS"
            ? BROADCAST_SCOPE_LABELS[item]
            : `${BROADCAST_SCOPE_LABELS[item]} (${audienceCounts[item]})`,
      })),
    [audienceCounts],
  );

  // Re-sending to whoever didn't get an earlier broadcast: the server finds them.
  const retry = draft?.retry ? { sourceId: draft.sourceId, ...draft.retry } : null;
  const isManual = !retry && audience === "MANUAL_NUMBERS";
  const parsedNumbers = useMemo(
    () => parseManualNumbers(phoneNumbers),
    [phoneNumbers],
  );
  const manualNumbersReady =
    parsedNumbers.valid.length > 0 &&
    parsedNumbers.valid.length <= MANUAL_NUMBERS_MAX &&
    parsedNumbers.invalid.length === 0;

  const handlePreview = () => {
    const values: BroadcastComposerValues = retry
      ? { message: message.trim(), audience: "MANUAL_NUMBERS", retryOf: retry.sourceId }
      : {
          message: message.trim(),
          audience,
          phoneNumbers: isManual ? phoneNumbers : undefined,
        };

    startTransition(async () => {
      const result = await previewBroadcastAction(values);
      if (!result.success || !result.data) {
        toast.error(
          (!result.success && result.error) || "Unable to preview broadcast.",
        );
        return;
      }

      setPendingValues(values);
      setPreview(result.data);
      setConfirmOpen(true);
    });
  };

  const handleConfirmSend = () => {
    if (!pendingValues) return;

    startTransition(async () => {
      const result = await confirmBroadcastAction(pendingValues);
      setConfirmOpen(false);
      setPreview(null);
      setPendingValues(null);

      if (!result.success) {
        toast.error(result.error ?? "Broadcast failed.");
        return;
      }

      if (result.data?.status === "UNAVAILABLE") {
        toast.warning(
          "Broadcast recorded but SMS was not sent. Set up Sailup in SMS settings to enable delivery.",
        );
      } else if (providerMode === "test") {
        toast.success("Test broadcast recorded. No SMS was sent.");
      } else {
        toast.success("Broadcast sent.");
      }

      setMessage("");
      setPhoneNumbers("");
      if (draft) {
        setDraft(null);
        router.replace("/broadcasts");
      }
      router.refresh();
    });
  };

  const creditShortfall =
    preview &&
    preview.creditBalance !== null &&
    preview.creditBalance < preview.estimatedSmsUnits
      ? preview.estimatedSmsUnits - preview.creditBalance
      : 0;

  const skippedTotal = preview
    ? preview.skippedNoPhone + preview.skippedDuplicatePhone
    : 0;

  return (
    <>
      <Card id="composer" className="scroll-mt-6">
        <CardHeader>
          <CardTitle>New SMS broadcast</CardTitle>
          <CardDescription>
            Send an SMS to ministry members. Preview and confirm before
            anything is sent. Use {"{name}"} for the member&apos;s name and{" "}
            {"{campaign}"} for the active campaign.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {draft ? (
            <div className="flex items-start gap-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
              <Copy className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">Sending again</p>
                <p className="mt-1 text-muted-foreground">
                  {draft.note} Nothing is sent until you preview and confirm.
                </p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  <Link
                    href={`/broadcasts/${draft.sourceId}`}
                    className="font-medium underline underline-offset-4"
                  >
                    View original
                  </Link>
                  <button
                    type="button"
                    className="font-medium underline underline-offset-4"
                    onClick={() => {
                      setDraft(null);
                      setAudience("ALL_MEMBERS");
                      setMessage("");
                      setPhoneNumbers("");
                      router.replace("/broadcasts");
                    }}
                  >
                    Clear
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {!providerConfigured ? (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium text-amber-900 dark:text-amber-100">
                  SMS isn&apos;t ready to send
                </p>
                <p className="mt-1 text-amber-800/90 dark:text-amber-200/90">
                  {providerStatusMessage} You can still compose and preview
                  broadcasts; confirmed sends will be recorded as unavailable.
                </p>
                <Link
                  href="/broadcasts/settings"
                  className="mt-2 inline-block font-medium text-amber-900 underline underline-offset-4 dark:text-amber-100"
                >
                  Open SMS settings
                </Link>
              </div>
            </div>
          ) : providerMode === "test" ? (
            <div className="flex items-start gap-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm">
              <Info className="mt-0.5 size-4 shrink-0 text-sky-600" />
              <div>
                <p className="font-medium text-sky-900 dark:text-sky-100">
                  Test mode
                </p>
                <p className="mt-1 text-sky-800/90 dark:text-sky-200/90">
                  {providerStatusMessage}{" "}
                  <Link
                    href="/broadcasts/settings"
                    className="font-medium underline underline-offset-4"
                  >
                    SMS settings
                  </Link>
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Sending via <span className="font-medium">{providerName}</span>
            </p>
          )}

          {retry ? (
            <div className="space-y-1">
              <p className="text-sm font-medium">Recipients</p>
              <p className="text-sm">
                The {retry.count} {retry.count === 1 ? "person" : "people"} who
                didn&apos;t get the{" "}
                <Link
                  href={`/broadcasts/${retry.sourceId}`}
                  className="underline underline-offset-4"
                >
                  earlier broadcast
                </Link>
              </p>
              <p className="text-xs text-muted-foreground">
                Only these numbers are sent to. To pick a different group, use
                Clear above.
              </p>
            </div>
          ) : (
            <>
            <div className="space-y-2">
              <Label htmlFor="broadcast-audience">Recipient group</Label>
              <Select
                value={audience}
                items={audienceItems}
                onValueChange={(value) => {
                  if (value) setAudience(value as BroadcastAudience);
                }}
              >
                <SelectTrigger id="broadcast-audience" className="w-full sm:max-w-sm">
                  <SelectValue placeholder="Select recipient group" />
                </SelectTrigger>
                <SelectContent>
                  {audienceItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {isManual
                  ? `${BROADCAST_SCOPE_DESCRIPTIONS[audience]}.`
                  : `${BROADCAST_SCOPE_DESCRIPTIONS[audience]}. Inactive members and you are left out.`}
              </p>
            </div>
  
            {isManual ? (
              <div className="space-y-2">
                <Label htmlFor="broadcast-numbers">Phone numbers</Label>
                <Textarea
                  id="broadcast-numbers"
                  value={phoneNumbers}
                  onChange={(event) => setPhoneNumbers(event.target.value)}
                  placeholder="0241234567, 0501234567"
                  rows={2}
                  maxLength={2000}
                  aria-invalid={parsedNumbers.invalid.length > 0 || undefined}
                />
                <p className="text-xs text-muted-foreground">
                  Separate numbers with commas. Up to {MANUAL_NUMBERS_MAX}. If a
                  number belongs to a member, {"{name}"} uses their name;
                  otherwise {"{name}"} is left out.
                </p>
                {parsedNumbers.invalid.length > 0 ? (
                  <p className="text-sm text-destructive">
                    Not a valid phone number: {parsedNumbers.invalid.join(", ")}
                  </p>
                ) : parsedNumbers.valid.length > MANUAL_NUMBERS_MAX ? (
                  <p className="text-sm text-destructive">
                    That&apos;s {parsedNumbers.valid.length} numbers. Type at most{" "}
                    {MANUAL_NUMBERS_MAX}.
                  </p>
                ) : parsedNumbers.valid.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {parsedNumbers.valid.length}{" "}
                    {parsedNumbers.valid.length === 1 ? "number" : "numbers"}:{" "}
                    {parsedNumbers.valid.join(", ")}
                    {parsedNumbers.duplicates > 0
                      ? ` (${parsedNumbers.duplicates} repeated left out)`
                      : ""}
                  </p>
                ) : null}
              </div>
            ) : null}
            </>
          )}

          <div className="space-y-2">
            <Label htmlFor="broadcast-message">Message</Label>
            <Textarea
              id="broadcast-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Hello {name}, ..."
              rows={5}
              maxLength={1600}
            />
            <p className="text-xs text-muted-foreground">
              {message.length}/1600 characters
            </p>
          </div>

          <Button
            type="button"
            className="w-full sm:w-auto"
            disabled={
              isPending ||
              !message.trim() ||
              (isManual && !manualNumbersReady)
            }
            onClick={handlePreview}
          >
            {isPending ? (
              <>
                <Loader2 className="animate-spin" />
                Preparing preview...
              </>
            ) : (
              <>
                <Send />
                Preview broadcast
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="w-[calc(100%-1.5rem)] max-w-[calc(100vw-1.5rem)] max-h-[90vh] gap-5 overflow-y-auto sm:max-w-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm SMS broadcast</AlertDialogTitle>
            <AlertDialogDescription>
              Review the details below. Messages are only sent after you confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {preview ? (
            <div className="space-y-4 text-sm">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="text-muted-foreground">
                    Recipients
                    {pendingValues
                      ? ` · ${BROADCAST_SCOPE_LABELS[pendingValues.audience]}`
                      : ""}
                  </p>
                  <p className="text-lg font-semibold">{preview.recipientCount}</p>
                  {preview.recipientPhones.length > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {preview.recipientPhones.join(", ")}
                    </p>
                  ) : null}
                </div>
                <div>
                  <p className="text-muted-foreground">Estimated SMS credits</p>
                  <p className="text-lg font-semibold">
                    {preview.estimatedSmsUnits.toLocaleString()}
                  </p>
                  {preview.creditBalance !== null ? (
                    <p
                      className={
                        creditShortfall > 0
                          ? "text-xs font-medium text-destructive"
                          : "text-xs text-muted-foreground"
                      }
                    >
                      {preview.creditBalance.toLocaleString()} credits left
                    </p>
                  ) : preview.providerMode === "live" ? (
                    <p className="text-xs text-muted-foreground">
                      Couldn&apos;t check your credit balance
                    </p>
                  ) : null}
                </div>
              </div>

              {creditShortfall > 0 ? (
                <div className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p className="font-medium">Not enough SMS credits</p>
                    <p className="mt-1">
                      This broadcast needs about{" "}
                      {preview.estimatedSmsUnits.toLocaleString()} credits but
                      you have {preview.creditBalance?.toLocaleString()}, so{" "}
                      {creditShortfall.toLocaleString()} more are needed. Top up
                      your Sailup account, then preview again. Or send to fewer
                      people, or shorten the message.
                    </p>
                  </div>
                </div>
              ) : null}

              {skippedTotal > 0 ? (
                <p className="text-muted-foreground">
                  Left out:{" "}
                  {[
                    preview.skippedNoPhone
                      ? `${preview.skippedNoPhone} with no usable phone number`
                      : null,
                    preview.skippedDuplicatePhone
                      ? `${preview.skippedDuplicatePhone} sharing a number already in the list`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  .
                </p>
              ) : null}

              <div>
                <p className="mb-1 text-muted-foreground">
                  Preview
                  {preview.sampleRecipientName
                    ? ` (${preview.sampleRecipientName})`
                    : ""}
                </p>
                <p className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3">
                  {preview.messagePreview}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Provider:</span>
                {preview.providerConfigured ? (
                  <span className="font-medium">{preview.providerName}</span>
                ) : (
                  <BroadcastStatusBadge status="UNAVAILABLE" />
                )}
              </div>

              {!preview.providerConfigured ? (
                <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-100">
                  {providerStatusMessage} This broadcast will be saved but not
                  delivered.
                </p>
              ) : null}
            </div>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending || !pendingValues || creditShortfall > 0}
              onClick={(event) => {
                event.preventDefault();
                handleConfirmSend();
              }}
            >
              {isPending ? (
                <>
                  <Loader2 className="animate-spin" />
                  Sending...
                </>
              ) : creditShortfall > 0 ? (
                "Not enough credits"
              ) : preview?.providerMode === "test" ? (
                "Confirm (test mode)"
              ) : preview?.providerConfigured ? (
                "Confirm and send"
              ) : (
                "Confirm (record only)"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
