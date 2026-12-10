/**
 * Automatic SMS templates. Safe to import from client components: no server
 * code here. Each organization can override `defaultBody` (sms_templates).
 */

export const SMS_TEMPLATE_KEYS = [
  "BIRTHDAY_WISH",
  "BIRTHDAY_ADMIN_ALERT",
  "CONTACTS_ASSIGNED",
] as const;

export type SmsTemplateKey = (typeof SMS_TEMPLATE_KEYS)[number];

export type SmsTemplatePlaceholder = {
  token: string;
  description: string;
  sample: string;
};

export type SmsTemplateDefinition = {
  key: SmsTemplateKey;
  name: string;
  /** When the message is sent and to whom. */
  trigger: string;
  defaultBody: string;
  placeholders: SmsTemplatePlaceholder[];
};

export const SMS_TEMPLATE_BODY_MAX = 1000;

export const SMS_TEMPLATE_DEFINITIONS: Record<SmsTemplateKey, SmsTemplateDefinition> = {
  BIRTHDAY_WISH: {
    key: "BIRTHDAY_WISH",
    name: "Birthday wish",
    trigger:
      "Sent each morning to every active member whose birthday is today.",
    defaultBody:
      "Happy birthday {name}! Thank you for all you do in the Telepastors ministry. May God bless you abundantly this new year. - Telepastor Family",
    placeholders: [
      { token: "{name}", description: "Member's name", sample: "Ama Reignolds" },
    ],
  },
  BIRTHDAY_ADMIN_ALERT: {
    key: "BIRTHDAY_ADMIN_ALERT",
    name: "Birthday alert to Super Admin",
    trigger:
      "Sent each morning to Super Admins, once for every member whose birthday is today.",
    defaultBody:
      "Birthday today: {name} ({role}), {phone}. Remember to celebrate them! - Telepastor Family",
    placeholders: [
      { token: "{name}", description: "Birthday member's name", sample: "Ama Reignolds" },
      { token: "{role}", description: "Their role", sample: "Leader" },
      { token: "{phone}", description: "Their phone number", sample: "0503390369" },
    ],
  },
  CONTACTS_ASSIGNED: {
    key: "CONTACTS_ASSIGNED",
    name: "Contacts assigned",
    trigger:
      "Sent to a member when contacts are assigned to them: one message per member per distribution, however many contacts.",
    defaultBody:
      "Hello {name}, {count} new contacts for {campaign} have been assigned to you. Open your call list: {link} - Telepastor Family",
    placeholders: [
      { token: "{name}", description: "Member's name", sample: "Kofi Mensah" },
      { token: "{count}", description: "Number of contacts assigned", sample: "45" },
      { token: "{campaign}", description: "Campaign name", sample: "Sunday Service" },
      {
        token: "{link}",
        description: "Link to their call list (the app's address + /my-calls/list, filled in automatically)",
        sample: "https://your-app/my-calls/list",
      },
    ],
  },
};

export function isSmsTemplateKey(value: string): value is SmsTemplateKey {
  return (SMS_TEMPLATE_KEYS as readonly string[]).includes(value);
}

/** Placeholders in `body` that this template doesn't support, e.g. `{nmae}`. */
export function findUnknownPlaceholders(key: SmsTemplateKey, body: string): string[] {
  const allowed = new Set(
    SMS_TEMPLATE_DEFINITIONS[key].placeholders.map((placeholder) => placeholder.token),
  );
  const found = body.match(/\{[^{}\s]*\}/g) ?? [];
  return [...new Set(found.filter((token) => !allowed.has(token)))];
}

/** Fills placeholders; a value that is null or empty is dropped with one adjoining space. */
export function renderSmsTemplate(
  body: string,
  values: Record<string, string | number | null | undefined>,
): string {
  return body.replace(/ ?\{([a-z_]+)\}/g, (match, name: string) => {
    const value = values[name];
    if (value === null || value === undefined || value === "") {
      return "";
    }
    const leadingSpace = match.startsWith(" ") ? " " : "";
    return `${leadingSpace}${value}`;
  });
}

/** Fills placeholders with sample values; `overrides` (e.g. the real `link`) win. */
export function renderSmsTemplateSample(
  key: SmsTemplateKey,
  body: string,
  overrides: Record<string, string | null | undefined> = {},
): string {
  const values: Record<string, string | null | undefined> = Object.fromEntries(
    SMS_TEMPLATE_DEFINITIONS[key].placeholders.map((placeholder) => [
      placeholder.token.slice(1, -1),
      placeholder.sample,
    ]),
  );
  for (const [name, value] of Object.entries(overrides)) {
    if (value) values[name] = value;
  }
  return renderSmsTemplate(body, values);
}

/** SMS segments for one message: 160 chars (GSM) or 70 when non-GSM characters appear. */
export function countSmsSegments(message: string): number {
  const segmentSize = /[^\u0000-\u007F]/.test(message) ? 70 : 160;
  return Math.max(1, Math.ceil(message.length / segmentSize));
}
