import "server-only";

import { headers } from "next/headers";

/** Page a member opens to see the contacts assigned to them. */
export const CALL_LIST_PATH = "/my-calls/list";

function withProtocol(host: string, protocol = "https") {
  const trimmed = host.trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(trimmed) ? trimmed : `${protocol}://${trimmed}`;
}

/**
 * The app's public address, found automatically:
 * 1. `APP_URL`, if set (optional override, e.g. a custom domain);
 * 2. on Vercel production, the project's production domain;
 * 3. the host of the current request (also covers local development);
 * 4. the Vercel deployment URL.
 */
export async function getAppBaseUrl(): Promise<string | null> {
  if (process.env.APP_URL?.trim()) {
    return withProtocol(process.env.APP_URL);
  }

  if (
    process.env.VERCEL_ENV === "production" &&
    process.env.VERCEL_PROJECT_PRODUCTION_URL
  ) {
    return withProtocol(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  }

  try {
    const requestHeaders = await headers();
    const host =
      requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
    if (host) {
      const forwardedProto = requestHeaders.get("x-forwarded-proto");
      const protocol =
        forwardedProto?.split(",")[0]?.trim() ||
        (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https");
      return withProtocol(host, protocol);
    }
  } catch {
    // Outside a request (e.g. a script): fall through.
  }

  if (process.env.VERCEL_URL) {
    return withProtocol(process.env.VERCEL_URL);
  }

  return null;
}

/** Full link to the call list, e.g. https://example.com/my-calls/list. */
export async function getCallListUrl(): Promise<string | null> {
  const base = await getAppBaseUrl();
  return base ? `${base}${CALL_LIST_PATH}` : null;
}
