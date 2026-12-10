export function estimateSmsUnits(message: string, recipientCount: number) {
  const segmentSize = /[^\u0000-\u007F]/.test(message) ? 70 : 160;
  const segmentsPerMessage = Math.max(1, Math.ceil(message.length / segmentSize));
  return segmentsPerMessage * recipientCount;
}

/** `{name}` / `{campaign}` are dropped (with one adjoining space) when unknown. */
export function personalizeBroadcastMessage(
  template: string,
  recipient: { name: string | null; campaignName?: string | null },
) {
  const fill = (text: string, token: string, value: string | null | undefined) =>
    value
      ? text.replaceAll(token, value)
      : text.replace(new RegExp(` ?${token.replace(/[{}]/g, "\\$&")}`, "g"), "");

  return fill(
    fill(template, "{name}", recipient.name),
    "{campaign}",
    recipient.campaignName,
  );
}

export function buildMessagePreview(
  template: string,
  sampleContact?: { name: string; campaignName?: string | null },
) {
  return personalizeBroadcastMessage(
    template,
    sampleContact ?? { name: "John Mensah", campaignName: "Sunday Service" },
  );
}
