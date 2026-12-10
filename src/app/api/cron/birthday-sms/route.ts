import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { runBirthdaySms } from "@/lib/sms/birthday-sms";

// Vercel Cron calls this once a day (vercel.json) with
// `Authorization: Bearer <CRON_SECRET>`.
//
// For testing, with the same header:
//   ?dryRun=1            list today's birthdays and planned SMS, send nothing
//   ?date=YYYY-MM-DD     run as if it were that day
//   ?organizationId=…    only that organization
export const maxDuration = 60;

function isAuthorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return Response.json({ error: "CRON_SECRET is not set on the server." }, { status: 500 });
  }
  if (!isAuthorized(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const date = params.get("date") ?? undefined;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return Response.json({ error: "date must be YYYY-MM-DD." }, { status: 400 });
  }

  try {
    const summary = await runBirthdaySms({
      date,
      organizationId: params.get("organizationId") ?? undefined,
      dryRun: params.get("dryRun") === "1",
    });
    return Response.json(summary);
  } catch (error) {
    console.error("[cron:birthday-sms]", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "Birthday SMS failed." },
      { status: 500 },
    );
  }
}
