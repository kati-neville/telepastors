import type { AutomatedSmsMessage } from "@/lib/sms/automated";
import { getRoleLabel } from "@/lib/auth/roles";
import { tryGetTelepastorPhoneNormalized } from "@/lib/telepastors/phone";
import type { MinistryRole } from "@/types/domain";

/** Birthdays are matched on the calendar date here (Ghana, UTC+0). */
export const BIRTHDAY_TIME_ZONE = "Africa/Accra";

export type BirthdayMember = {
  id: string;
  organization_id: string;
  name: string;
  role: MinistryRole;
  phone: string | null;
  phone_normalized: string | null;
  date_of_birth: string | null;
};

/** Today's date (YYYY-MM-DD) in the birthday time zone. */
export function todayInBirthdayTimeZone(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: BIRTHDAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function isLeapYear(year: number) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * True when `dateOfBirth` (YYYY-MM-DD…) falls on `date` (YYYY-MM-DD).
 * 29 February birthdays are celebrated on 28 February in other years.
 */
export function isBirthdayOn(dateOfBirth: string, date: string): boolean {
  const birth = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!birth || !day) return false;

  const [, , birthMonth, birthDay] = birth;
  const [, year, month, dayOfMonth] = day;
  if (birthMonth === month && birthDay === dayOfMonth) return true;

  return (
    birthMonth === "02" &&
    birthDay === "29" &&
    month === "02" &&
    dayOfMonth === "28" &&
    !isLeapYear(Number(year))
  );
}

function phoneOf(member: BirthdayMember) {
  if (member.phone_normalized) return member.phone_normalized;
  return member.phone ? tryGetTelepastorPhoneNormalized(member.phone) : null;
}

/** Pure planning, exported for tests: who gets which SMS for `date`. */
export function planBirthdaySms(members: BirthdayMember[], date: string) {
  const byOrganization = new Map<string, BirthdayMember[]>();
  for (const member of members) {
    const list = byOrganization.get(member.organization_id) ?? [];
    list.push(member);
    byOrganization.set(member.organization_id, list);
  }

  return [...byOrganization.entries()].flatMap(([organizationId, orgMembers]) => {
    const celebrants = orgMembers.filter(
      (member) => member.date_of_birth && isBirthdayOn(member.date_of_birth, date),
    );
    if (celebrants.length === 0) return [];

    const admins = orgMembers.filter((member) => member.role === "SUPER_ADMIN");

    const wishes: AutomatedSmsMessage[] = celebrants.flatMap((member) => {
      const phone = phoneOf(member);
      return phone
        ? [
            {
              dedupeKey: `birthday-wish:${date}:${member.id}`,
              telepastorId: member.id,
              phone,
              values: { name: member.name },
            },
          ]
        : [];
    });

    const adminAlerts: AutomatedSmsMessage[] = celebrants.flatMap((member) =>
      admins.flatMap((admin) => {
        const adminPhone = phoneOf(admin);
        if (admin.id === member.id || !adminPhone) return [];
        return [
          {
            dedupeKey: `birthday-alert:${date}:${member.id}:${admin.id}`,
            telepastorId: admin.id,
            phone: adminPhone,
            values: {
              name: member.name,
              role: getRoleLabel(member.role),
              phone: member.phone,
            },
          },
        ];
      }),
    );

    return [
      {
        organizationId,
        birthdays: celebrants.map((member) => member.name),
        wishes,
        adminAlerts,
      },
    ];
  });
}
