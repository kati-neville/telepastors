import {
  canManageWhatsAppTemplates,
  canSendSmsBroadcasts,
  canViewWhatsAppTemplates,
} from "@/lib/auth/broadcasts";
import {
  BROADCAST_SCOPE_LABELS,
  formatStoredScopeContext,
} from "@/lib/broadcasts/labels";
import { parseManualNumbers } from "@/lib/broadcasts/manual-numbers";
import {
  isBirthdayOn,
  planBirthdaySms,
  todayInBirthdayTimeZone,
} from "@/lib/sms/birthday-plan";
import {
  selectAudienceRecipients,
  selectManualRecipients,
} from "@/lib/broadcasts/recipients";
import { buildScopeConfig } from "@/lib/queries/broadcasts";
import { mapSailupDeliveryStatus } from "@/lib/sms/providers/sailup";
import { TestModeSmsProvider } from "@/lib/sms/providers/test-mode";
import {
  findUnknownPlaceholders,
  renderSmsTemplate,
  renderSmsTemplateSample,
  SMS_TEMPLATE_DEFINITIONS,
  SMS_TEMPLATE_KEYS,
} from "@/lib/sms/templates";
import {
  buildMessagePreview,
  estimateSmsUnits,
  personalizeBroadcastMessage,
} from "@/lib/sms/message-utils";
import { SmsProviderNotConfiguredError } from "@/lib/sms/types";
import { UnconfiguredSmsProvider } from "@/lib/sms/unconfigured-provider";
import { broadcastComposerSchema } from "@/lib/validations/broadcasts";
import { buildBroadcastDraft, failedRecipientPhones } from "@/lib/broadcasts/draft";
import {
  BROADCAST_AUDIENCES,
  type SmsBroadcastDetail,
  type Telepastor,
} from "@/types/domain";

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(message);
  }
}

function makeTelepastor(
  overrides: Partial<Telepastor> & Pick<Telepastor, "id" | "role">,
): Telepastor {
  return {
    auth_user_id: null,
    organization_id: overrides.organization_id ?? "org-1",
    name: overrides.name ?? "Test User",
    phone: "+233000000000",
    phone_normalized: null,
    address: null,
    profile_picture_url: null,
    date_of_birth: null,
    occupation: null,
    is_active: true,
    must_change_password: false,
    leader_id: null,
    governor_id: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function testBroadcastPermissions() {
  const superAdmin = makeTelepastor({ id: "sa", role: "SUPER_ADMIN" });
  const governor = makeTelepastor({ id: "gov", role: "GOVERNOR" });
  const leader = makeTelepastor({ id: "lead", role: "LEADER" });
  const telepastor = makeTelepastor({ id: "tp", role: "TELEPASTOR" });

  assert(
    canSendSmsBroadcasts({ telepastor: superAdmin }),
    "Super admin can send broadcasts",
  );
  assert(
    !canSendSmsBroadcasts({ telepastor: governor }),
    "Governor cannot send broadcasts",
  );
  assert(
    !canSendSmsBroadcasts({ telepastor: leader }),
    "Leader cannot send broadcasts",
  );
  assert(
    !canSendSmsBroadcasts({ telepastor: telepastor }),
    "Telepastor cannot send broadcasts",
  );

  assert(
    canManageWhatsAppTemplates({ telepastor: superAdmin }),
    "Super admin manages templates",
  );
  assert(
    canManageWhatsAppTemplates({ telepastor: leader }),
    "Leader manages templates",
  );
  assert(
    !canManageWhatsAppTemplates({ telepastor: telepastor }),
    "Telepastor cannot manage templates",
  );
  assert(
    canViewWhatsAppTemplates({ telepastor: telepastor }),
    "Telepastor can view templates",
  );
}

function testRecipientSelectionValidation() {
  for (const audience of BROADCAST_AUDIENCES) {
    if (audience === "MANUAL_NUMBERS") continue; // covered by testManualNumbers
    const result = broadcastComposerSchema.safeParse({
      message: "Hello {name}",
      audience,
    });
    assert(result.success, `${audience} validates`);
  }

  const retired = broadcastComposerSchema.safeParse({
    message: "Hello",
    audience: "CAMPAIGN",
  });
  assert(!retired.success, "Retired contact scopes are rejected");

  const missingMessage = broadcastComposerSchema.safeParse({
    message: "   ",
    audience: "ALL_MEMBERS",
  });
  assert(!missingMessage.success, "Message is required");
}

function testAudienceSelection() {
  const members = [
    { id: "sa", name: "Admin", role: "SUPER_ADMIN" as const, phone: "0240000001", phone_normalized: "+233240000001" },
    { id: "sa2", name: "Admin Two", role: "SUPER_ADMIN" as const, phone: "0240000002", phone_normalized: "+233240000002" },
    { id: "g1", name: "Gov", role: "GOVERNOR" as const, phone: "0240000003", phone_normalized: "+233240000003" },
    { id: "l1", name: "Lead", role: "LEADER" as const, phone: "0240000004", phone_normalized: "+233240000004" },
    { id: "t1", name: "Tele One", role: "TELEPASTOR" as const, phone: "0240000005", phone_normalized: "+233240000005" },
    { id: "t2", name: "Tele Two", role: "TELEPASTOR" as const, phone: "0240000005", phone_normalized: "+233240000005" },
    { id: "t3", name: "Tele Three", role: "TELEPASTOR" as const, phone: "not a phone", phone_normalized: null },
    { id: "t4", name: "Tele Four", role: "TELEPASTOR" as const, phone: "0240000006", phone_normalized: null },
  ];

  const governors = selectAudienceRecipients(members, "ALL_GOVERNORS", "sa");
  assert(governors.recipients.map((r) => r.telepastorId).join() === "g1", "All governors");

  const leaders = selectAudienceRecipients(members, "ALL_LEADERS", "sa");
  assert(leaders.recipients.map((r) => r.telepastorId).join() === "l1", "All leaders");

  const telepastors = selectAudienceRecipients(members, "ALL_TELEPASTORS", "sa");
  assert(
    telepastors.recipients.map((r) => r.telepastorId).join() === "t1,t4",
    "All telepastors: duplicate number and bad phone left out, raw phone normalized",
  );
  assert(telepastors.skippedDuplicatePhone === 1, "Duplicate phone counted");
  assert(telepastors.skippedNoPhone === 1, "Missing phone counted");
  assert(
    telepastors.recipients[1]?.phone_normalized === "+233240000006",
    "Phone normalized when phone_normalized is empty",
  );

  const everybody = selectAudienceRecipients(members, "ALL_MEMBERS", "sa");
  const everybodyIds = everybody.recipients.map((r) => r.telepastorId);
  assert(!everybodyIds.includes("sa"), "Everybody leaves out the sender");
  assert(everybodyIds.includes("sa2"), "Everybody includes other Super Admins");
  assert(everybodyIds.length === 5, "Everybody covers every role");
}

function testMessagePreviewAndUnits() {
  const message = "Hi {name}, see you at {campaign}.";
  const preview = buildMessagePreview(message, {
    name: "Ama",
    campaignName: "Sunday Service",
  });
  assert(preview.includes("Ama"), "Preview personalizes name");
  assert(preview.includes("Sunday Service"), "Preview personalizes campaign");

  const personalized = personalizeBroadcastMessage(message, {
    name: "Kofi",
    campaignName: "Youth Night",
  });
  assert(personalized.includes("Kofi"), "Personalization replaces name");

  const noCampaign = personalizeBroadcastMessage("Hi {name}, about {campaign} today", {
    name: "Esi",
    campaignName: null,
  });
  assert(noCampaign === "Hi Esi, about today", "{campaign} dropped when none is active");

  const shortUnits = estimateSmsUnits("Hello world", 10);
  assert(shortUnits === 10, "Single-segment SMS units");

  const longMessage = "x".repeat(161);
  const longUnits = estimateSmsUnits(longMessage, 5);
  assert(longUnits === 10, "Multi-segment SMS units (2 segments x 5 recipients)");
}

function testProviderAbstraction() {
  const provider = new UnconfiguredSmsProvider();
  assert(!provider.isConfigured, "Unconfigured provider reports not configured");
  assert(provider.name === "unconfigured", "Unconfigured provider name");

  const testProvider = new TestModeSmsProvider("Telepastors");
  assert(testProvider.isConfigured, "Test-mode provider reports configured");
  assert(typeof testProvider.send === "function", "Provider exposes send");
  assert(typeof testProvider.sendBulk === "function", "Provider exposes sendBulk");
  assert(
    typeof testProvider.getDeliveryStatus === "function",
    "Provider exposes getDeliveryStatus",
  );

  assert(mapSailupDeliveryStatus("pending") === "sent", "Sailup pending maps to sent");
  assert(mapSailupDeliveryStatus("delivered") === "delivered", "Sailup delivered");
  assert(mapSailupDeliveryStatus("expired") === "failed", "Sailup expired maps to failed");
  assert(mapSailupDeliveryStatus("rejected") === "failed", "Sailup rejected maps to failed");
}

async function testTestModeProvider() {
  const provider = new TestModeSmsProvider("Telepastors");
  const { results } = await provider.sendBulk({
    messages: [
      { to: "+233200000001", body: "Hello A" },
      { to: "+233200000002", body: "Hello B" },
    ],
  });
  assert(results.length === 2, "Test-mode sendBulk returns one result per message");
  assert(results.every((result) => result.success), "Test-mode sends succeed");
  assert(
    results.every((result) => result.messageId?.startsWith("test-")),
    "Test-mode message ids are marked as test",
  );
}

async function testMissingProviderBehavior() {
  const provider = new UnconfiguredSmsProvider();

  try {
    await provider.send({ to: "+233000000000", body: "Test" });
    assert(false, "Unconfigured send should throw");
  } catch (error) {
    assert(
      error instanceof SmsProviderNotConfiguredError,
      "Unconfigured send throws SmsProviderNotConfiguredError",
    );
  }

  try {
    await provider.sendBulk({
      messages: [{ to: "+233000000000", body: "Test" }],
    });
    assert(false, "Unconfigured bulk send should throw");
  } catch (error) {
    assert(
      error instanceof SmsProviderNotConfiguredError,
      "Unconfigured bulk send throws",
    );
  }
}

function testBroadcastHistoryShape() {
  const scopeConfig = buildScopeConfig({ audience: "ALL_LEADERS" });
  assert(scopeConfig.scope === "ALL_LEADERS", "Scope config stores audience");
  assert(
    BROADCAST_SCOPE_LABELS.ALL_MEMBERS === "Everybody",
    "Everybody label",
  );
  assert(
    Boolean(BROADCAST_SCOPE_LABELS.RESPONSE_TYPE),
    "Retired scopes keep labels for history",
  );
}

function testStoredScopeContextLabels() {
  const label = formatStoredScopeContext(
    {
      governorId: "gov-1",
      response: "COMING",
      contactIds: ["c1", "c2"],
    },
    new Map([["gov-1", "Pastor Kwame"]]),
  );

  assert(Boolean(label?.includes("Pastor Kwame")), "Governor name shown in context");
  assert(Boolean(label?.includes("Coming")), "Response label shown in context");
  assert(Boolean(label?.includes("2 selected contact")), "Selected contact count shown");
}

function testManualNumbers() {
  const parsed = parseManualNumbers("0241234567, +233501234567;0241234567\n233 20 123 4567, abc");
  assert(
    parsed.valid.join() === "+233241234567,+233501234567,+233201234567",
    "Typed numbers are normalized, in order",
  );
  assert(parsed.duplicates === 1, "Repeated number counted once");
  assert(parsed.invalid.join() === "abc", "Invalid entry reported");

  assert(
    broadcastComposerSchema.safeParse({
      message: "Hi",
      audience: "MANUAL_NUMBERS",
      phoneNumbers: "0241234567",
    }).success,
    "One typed number validates",
  );
  assert(
    !broadcastComposerSchema.safeParse({
      message: "Hi",
      audience: "MANUAL_NUMBERS",
      phoneNumbers: "0241234567, 12",
    }).success,
    "Invalid typed number rejected",
  );
  assert(
    !broadcastComposerSchema.safeParse({ message: "Hi", audience: "MANUAL_NUMBERS" })
      .success,
    "Typed numbers required",
  );
  assert(
    !broadcastComposerSchema.safeParse({
      message: "Hi",
      audience: "MANUAL_NUMBERS",
      phoneNumbers: Array.from({ length: 21 }, (_, i) => `02400000${String(i).padStart(2, "0")}`).join(","),
    }).success,
    "More than 20 typed numbers rejected",
  );
  assert(
    broadcastComposerSchema.safeParse({
      message: "Hi",
      audience: "MANUAL_NUMBERS",
      retryOf: "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f",
    }).success,
    "Retry of an earlier broadcast needs no typed numbers",
  );
  assert(
    !broadcastComposerSchema.safeParse({
      message: "Hi",
      audience: "MANUAL_NUMBERS",
      retryOf: "not-a-uuid",
    }).success,
    "Retry id must be a UUID",
  );

  const members = [
    { id: "t1", name: "Tele One", role: "TELEPASTOR" as const, phone: "0241234567", phone_normalized: "+233241234567" },
  ];
  const manual = selectManualRecipients(members, "0241234567, 0509999999");
  assert(manual.recipients[0]?.name === "Tele One", "Member number gets member name");
  assert(manual.recipients[0]?.telepastorId === "t1", "Member number linked to member");
  assert(manual.recipients[1]?.name === null, "Unknown number has no name");

  assert(
    personalizeBroadcastMessage("Hello {name}, test.", { name: null }) === "Hello, test.",
    "{name} dropped for unknown numbers",
  );
}

function testBirthdayPlan() {
  assert(isBirthdayOn("1990-12-10", "2026-12-10"), "Birthday matches month and day");
  assert(!isBirthdayOn("1990-12-11", "2026-12-10"), "Other day does not match");
  assert(isBirthdayOn("1992-02-29", "2027-02-28"), "29 Feb celebrated on 28 Feb in non-leap years");
  assert(!isBirthdayOn("1992-02-29", "2028-02-28"), "29 Feb not moved in leap years");
  assert(isBirthdayOn("1992-02-29", "2028-02-29"), "29 Feb on leap day");
  assert(/^\d{4}-\d{2}-\d{2}$/.test(todayInBirthdayTimeZone()), "Today is YYYY-MM-DD");
  assert(
    todayInBirthdayTimeZone(new Date("2026-12-10T23:30:00Z")) === "2026-12-10",
    "Accra date is the UTC date",
  );

  const member = (
    id: string,
    role: "SUPER_ADMIN" | "GOVERNOR" | "LEADER" | "TELEPASTOR",
    dob: string | null,
    phone: string | null,
    org = "org1",
  ) => ({
    id,
    organization_id: org,
    name: `Name ${id}`,
    role,
    phone,
    phone_normalized: null,
    date_of_birth: dob,
  });

  const plans = planBirthdaySms(
    [
      member("a1", "SUPER_ADMIN", "1980-12-10", "0241111111"),
      member("a2", "SUPER_ADMIN", null, "0242222222"),
      member("t1", "TELEPASTOR", "1995-12-10", "0243333333"),
      member("t2", "TELEPASTOR", "1995-12-10", null),
      member("t3", "TELEPASTOR", "1995-01-01", "0244444444"),
      member("x1", "TELEPASTOR", "1995-12-10", "0245555555", "org2"),
    ],
    "2026-12-10",
  );
  const org1 = plans.find((plan) => plan.organizationId === "org1");
  const org2 = plans.find((plan) => plan.organizationId === "org2");
  assert(org1?.birthdays.length === 3, "Three birthdays in org1");
  assert(org1?.wishes.length === 2, "Wishes only to celebrants with a phone");
  // a1 (admin) gets alerts for t1, t2; a2 gets alerts for a1, t1, t2.
  assert(org1?.adminAlerts.length === 5, "Admins alerted, but not about themselves");
  assert(
    org1?.wishes[0]?.dedupeKey === "birthday-wish:2026-12-10:a1",
    "Wish dedupe key is per member per day",
  );
  assert(org2?.adminAlerts.length === 0, "No Super Admin, no alerts");
  assert(
    org1?.adminAlerts.every((alert) => alert.values.role) ?? false,
    "Alert includes the role",
  );
}

function testSmsTemplates() {
  for (const key of SMS_TEMPLATE_KEYS) {
    const definition = SMS_TEMPLATE_DEFINITIONS[key];
    assert(
      findUnknownPlaceholders(key, definition.defaultBody).length === 0,
      `${key} default only uses its own placeholders`,
    );
    assert(
      !renderSmsTemplateSample(key, definition.defaultBody).includes("{"),
      `${key} sample fills every placeholder`,
    );
  }

  assert(
    findUnknownPlaceholders("BIRTHDAY_WISH", "Hi {name} {count} {nmae}").join() ===
      "{count},{nmae}",
    "Unknown placeholders are reported",
  );

  const assigned = renderSmsTemplate(
    SMS_TEMPLATE_DEFINITIONS.CONTACTS_ASSIGNED.defaultBody,
    { name: "Kofi", count: 45, campaign: "Sunday Service", link: null },
  );
  assert(assigned.includes("45 new contacts for Sunday Service"), "Assignment values filled");
  assert(!assigned.includes("{link}") && !assigned.includes(":  "), "Missing link dropped cleanly");
}

function testResendFailedDraft() {
  const recipient = (phone: string, status: string) =>
    ({ phone_normalized: phone, status }) as SmsBroadcastDetail["recipients"][number];
  const broadcast = {
    id: "b1",
    message: "Hello {name}",
    recipient_scope: "ALL_MEMBERS",
    recipients: [
      ...Array.from({ length: 25 }, (_, i) =>
        recipient(`+2332400000${String(i).padStart(2, "0")}`, "FAILED"),
      ),
      recipient("+233200000099", "SKIPPED"),
      recipient("+233200000098", "DELIVERED"),
    ],
  } as unknown as SmsBroadcastDetail;

  assert(failedRecipientPhones(broadcast).length === 26, "Failed and skipped count as undelivered");
  const draft = buildBroadcastDraft(broadcast, "failed");
  assert(draft.retry?.count === 26, "Resend-to-failed is not capped at 20");
  assert(draft.phoneNumbers === "", "Retry draft leaves typed numbers empty");
  assert(buildBroadcastDraft(broadcast, "all").retry === null, "Send again is not a retry");
}

async function main() {
  testResendFailedDraft();
  testBroadcastPermissions();
  testRecipientSelectionValidation();
  testAudienceSelection();
  testSmsTemplates();
  testManualNumbers();
  testBirthdayPlan();
  testMessagePreviewAndUnits();
  testProviderAbstraction();
  await testMissingProviderBehavior();
  await testTestModeProvider();
  testBroadcastHistoryShape();
  testStoredScopeContextLabels();
  console.log("Phase 7 broadcast tests passed.");
}

void main();
