import type {
  SmsBulkSendResult,
  SmsDeliveryState,
  SmsDeliveryStatus,
  SmsProvider,
  SmsSendResult,
} from "@/lib/sms/types";

export const SAILUP_BASE_URL = "https://api.sailup.io/v1";

/** Recipients per POST /sms/ request. Sailup does not document a limit. */
const RECIPIENTS_PER_REQUEST = 100;
const MAX_CONCURRENT_REQUESTS = 4;
const REQUEST_TIMEOUT_MS = 30_000;

type SailupMessage = {
  id: string;
  to: string[] | string;
  sender: string;
  body: string;
  quantity: number;
  status: string;
  delivery_status: string;
  created_at: string;
};

type SailupSendResponse = {
  count: number;
  total_quantity: number;
  messages: SailupMessage[];
};

export type SailupSenderId = {
  id: string;
  name: string;
  use_case: string;
  status: "pending" | "active" | "rejected" | "inactive";
  status_reason: string | null;
  is_default: boolean;
};

export type SailupBalance = {
  balance: number;
  auto_topup?: {
    enabled: boolean;
    threshold: number;
    topup_quantity: number;
  } | null;
};

export class SailupApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code: string | null,
  ) {
    super(message);
    this.name = "SailupApiError";
  }
}

export function mapSailupDeliveryStatus(
  deliveryStatus: string | null | undefined,
): SmsDeliveryState {
  switch (deliveryStatus) {
    case "pending":
      return "sent";
    case "delivered":
      return "delivered";
    case "failed":
    case "expired":
    case "rejected":
      return "failed";
    default:
      return "unknown";
  }
}

/** Last 9 digits identify a Ghana number regardless of 0 / 233 / +233 prefix. */
function phoneKey(phone: string) {
  return phone.replace(/\D/g, "").slice(-9);
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;

  async function worker() {
    while (next < tasks.length) {
      const index = next;
      next += 1;
      results[index] = await tasks[index]!();
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, () => worker()),
  );
  return results;
}

export class SailupClient {
  constructor(
    private apiKey: string,
    private baseUrl = SAILUP_BASE_URL,
  ) {}

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      throw new SailupApiError(
        error instanceof Error && error.name === "TimeoutError"
          ? "Sailup did not respond in time."
          : "Could not reach Sailup.",
        0,
        null,
      );
    }

    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const errorBody = (payload ?? {}) as {
        error?: string;
        message?: string;
        detail?: string;
        errors?: Array<string | { message?: string }>;
      };
      const firstFieldError = errorBody.errors?.[0];
      const message =
        errorBody.message ??
        errorBody.detail ??
        (typeof firstFieldError === "string"
          ? firstFieldError
          : firstFieldError?.message) ??
        (response.status === 401
          ? "Sailup rejected the API key."
          : `Sailup request failed (HTTP ${response.status}).`);

      throw new SailupApiError(
        message,
        response.status,
        errorBody.error ?? null,
      );
    }

    return payload as T;
  }

  sendSms(input: { from: string; to: string[]; body: string }) {
    return this.request<SailupSendResponse>("POST", "/sms/", input);
  }

  getMessage(messageId: string) {
    return this.request<SailupMessage>(
      "GET",
      `/sms/${encodeURIComponent(messageId)}/`,
    );
  }

  getBalance() {
    return this.request<SailupBalance>("GET", "/sms/credits/");
  }

  async listSenderIds(): Promise<SailupSenderId[]> {
    const payload = await this.request<
      SailupSenderId[] | { results: SailupSenderId[] }
    >("GET", "/senders/");
    return Array.isArray(payload) ? payload : (payload?.results ?? []);
  }
}

export class SailupSmsProvider implements SmsProvider {
  name = "sailup";
  isConfigured = true;
  private client: SailupClient;

  constructor(
    apiKey: string,
    private senderId: string,
  ) {
    this.client = new SailupClient(apiKey);
  }

  async getCreditBalance(): Promise<number> {
    const { balance } = await this.client.getBalance();
    return balance;
  }

  async send(input: { to: string; body: string }): Promise<SmsSendResult> {
    const { results } = await this.sendBulk({ messages: [input] });
    const [result] = results;
    return result ?? { success: false, status: "failed", error: "No result." };
  }

  /**
   * Sailup sends one body to many numbers per request, so messages that share
   * a body are batched together. Results keep the order of `input.messages`.
   */
  async sendBulk(input: {
    messages: Array<{ to: string; body: string; metadata?: Record<string, string> }>;
  }): Promise<SmsBulkSendResult> {
    const results: SmsBulkSendResult["results"] = new Array(input.messages.length);
    const indexesByBody = new Map<string, number[]>();

    input.messages.forEach((message, index) => {
      const indexes = indexesByBody.get(message.body) ?? [];
      indexes.push(index);
      indexesByBody.set(message.body, indexes);
    });

    const tasks: Array<() => Promise<void>> = [];

    for (const [body, indexes] of indexesByBody) {
      for (const batch of chunk(indexes, RECIPIENTS_PER_REQUEST)) {
        tasks.push(async () => {
          const to = batch.map((index) => input.messages[index]!.to);

          try {
            const response = await this.client.sendSms({
              from: this.senderId,
              to,
              body,
            });

            const messageByPhone = new Map<string, SailupMessage>();
            for (const message of response.messages ?? []) {
              const recipients = Array.isArray(message.to)
                ? message.to
                : [message.to];
              for (const recipient of recipients) {
                messageByPhone.set(phoneKey(recipient), message);
              }
            }

            batch.forEach((index, position) => {
              const original = input.messages[index]!;
              const message =
                messageByPhone.get(phoneKey(original.to)) ??
                (response.messages?.length === batch.length
                  ? response.messages[position]
                  : undefined);

              if (!message) {
                results[index] = {
                  success: false,
                  status: "failed",
                  error: "Sailup did not return a message for this number.",
                  to: original.to,
                  metadata: original.metadata,
                };
                return;
              }

              const deliveryState = mapSailupDeliveryStatus(
                message.delivery_status,
              );
              const failed =
                message.status === "failed" || deliveryState === "failed";

              results[index] = {
                success: !failed,
                messageId: message.id,
                status: failed
                  ? "failed"
                  : deliveryState === "delivered"
                    ? "delivered"
                    : "queued",
                error: failed
                  ? `Sailup did not send this message (${message.delivery_status || message.status}).`
                  : undefined,
                to: original.to,
                metadata: original.metadata,
              };
            });
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "Sailup send failed.";
            for (const index of batch) {
              const original = input.messages[index]!;
              results[index] = {
                success: false,
                status: "failed",
                error: message,
                to: original.to,
                metadata: original.metadata,
              };
            }
          }
        });
      }
    }

    await runWithConcurrency(tasks, MAX_CONCURRENT_REQUESTS);
    return { results };
  }

  async getDeliveryStatus(messageId: string): Promise<SmsDeliveryStatus> {
    try {
      const message = await this.client.getMessage(messageId);
      return {
        messageId,
        status: mapSailupDeliveryStatus(message.delivery_status),
      };
    } catch (error) {
      return {
        messageId,
        status: "unknown",
        error: error instanceof Error ? error.message : "Lookup failed.",
      };
    }
  }
}
