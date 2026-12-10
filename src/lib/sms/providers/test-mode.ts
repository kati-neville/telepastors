import { randomUUID } from "node:crypto";
import type {
  SmsBulkSendResult,
  SmsDeliveryStatus,
  SmsProvider,
  SmsSendResult,
} from "@/lib/sms/types";

/**
 * Logs messages instead of sending them. Used while an organization's Sailup
 * account or sender ID is not ready; uses no credits.
 */
export class TestModeSmsProvider implements SmsProvider {
  name = "test";
  isConfigured = true;

  constructor(private senderId: string | null) {}

  async send(input: { to: string; body: string }): Promise<SmsSendResult> {
    console.info(
      `[sms:test] from=${this.senderId ?? "(none)"} to=${input.to} body=${JSON.stringify(input.body)}`,
    );
    return { success: true, messageId: `test-${randomUUID()}`, status: "sent" };
  }

  async sendBulk(input: {
    messages: Array<{ to: string; body: string; metadata?: Record<string, string> }>;
  }): Promise<SmsBulkSendResult> {
    const results: SmsBulkSendResult["results"] = [];
    for (const message of input.messages) {
      const result = await this.send(message);
      results.push({ ...result, to: message.to, metadata: message.metadata });
    }
    return { results };
  }

  async getDeliveryStatus(messageId: string): Promise<SmsDeliveryStatus> {
    return { messageId, status: "sent" };
  }
}
