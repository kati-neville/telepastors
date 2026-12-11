import {
  BROADCAST_AUDIENCES,
  MANUAL_NUMBERS_MAX,
  type BroadcastAudience,
  type SmsBroadcastDetail,
} from "@/types/domain";

/** A composer pre-filled from an earlier broadcast ("Send again"). */
export type BroadcastDraft = {
  sourceId: string;
  audience: BroadcastAudience;
  message: string;
  phoneNumbers: string;
  /** Shown above the composer so the sender knows where the draft came from. */
  note: string;
};

export type RedistributeMode = "all" | "failed";

export function failedRecipientPhones(broadcast: SmsBroadcastDetail): string[] {
  return [
    ...new Set(
      broadcast.recipients
        .filter((recipient) => recipient.status === "FAILED")
        .map((recipient) => recipient.phone_normalized),
    ),
  ];
}

function isCurrentAudience(scope: string): scope is BroadcastAudience {
  return (BROADCAST_AUDIENCES as readonly string[]).includes(scope);
}

/**
 * Builds the composer draft for re-sending a broadcast. Nothing is sent here:
 * the sender still previews and confirms in the composer.
 */
export function buildBroadcastDraft(
  broadcast: SmsBroadcastDetail,
  mode: RedistributeMode,
): BroadcastDraft {
  if (mode === "failed") {
    const phones = failedRecipientPhones(broadcast).slice(0, MANUAL_NUMBERS_MAX);
    return {
      sourceId: broadcast.id,
      audience: "MANUAL_NUMBERS",
      message: broadcast.message,
      phoneNumbers: phones.join(", "),
      note: `Re-sending to the ${phones.length} ${
        phones.length === 1 ? "number" : "numbers"
      } that failed last time.`,
    };
  }

  if (broadcast.recipient_scope === "MANUAL_NUMBERS") {
    const phones = [
      ...new Set(
        broadcast.recipients.map((recipient) => recipient.phone_normalized),
      ),
    ].slice(0, MANUAL_NUMBERS_MAX);
    return {
      sourceId: broadcast.id,
      audience: "MANUAL_NUMBERS",
      message: broadcast.message,
      phoneNumbers: phones.join(", "),
      note: "Copied from an earlier broadcast, with the same numbers.",
    };
  }

  if (isCurrentAudience(broadcast.recipient_scope)) {
    return {
      sourceId: broadcast.id,
      audience: broadcast.recipient_scope,
      message: broadcast.message,
      phoneNumbers: "",
      note: "Copied from an earlier broadcast. The group is worked out again now, so new members are included.",
    };
  }

  return {
    sourceId: broadcast.id,
    audience: "ALL_MEMBERS",
    message: broadcast.message,
    phoneNumbers: "",
    note: "Copied the message from an earlier broadcast. Its old recipient group no longer exists, so choose a group.",
  };
}
