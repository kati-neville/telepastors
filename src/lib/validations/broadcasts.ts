import { z } from "zod";
import { parseManualNumbers } from "@/lib/broadcasts/manual-numbers";
import {
  BROADCAST_AUDIENCES,
  BROADCAST_RECIPIENT_SCOPES,
  MANUAL_NUMBERS_MAX,
} from "@/types/domain";

export type BroadcastRecipientScope = (typeof BROADCAST_RECIPIENT_SCOPES)[number];

export const broadcastComposerSchema = z
  .object({
    message: z.string().trim().min(1, "Message is required.").max(1600),
    audience: z.enum(BROADCAST_AUDIENCES, {
      error: "Select a recipient group.",
    }),
    /** Comma-separated numbers, used when audience is MANUAL_NUMBERS. */
    phoneNumbers: z.string().max(2000).optional(),
    /**
     * Re-send to the recipients of this earlier broadcast who didn't get it.
     * The server looks them up, so there is no limit on how many.
     */
    retryOf: z.string().uuid().optional(),
  })
  .superRefine((values, ctx) => {
    if (values.audience !== "MANUAL_NUMBERS" || values.retryOf) return;

    const parsed = parseManualNumbers(values.phoneNumbers ?? "");
    if (parsed.invalid.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["phoneNumbers"],
        message: `Not a valid phone number: ${parsed.invalid.join(", ")}`,
      });
    } else if (parsed.valid.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["phoneNumbers"],
        message: "Type at least one phone number.",
      });
    } else if (parsed.valid.length > MANUAL_NUMBERS_MAX) {
      ctx.addIssue({
        code: "custom",
        path: ["phoneNumbers"],
        message: `Type at most ${MANUAL_NUMBERS_MAX} numbers. Use a recipient group for more.`,
      });
    }
  });

export type BroadcastComposerValues = z.infer<typeof broadcastComposerSchema>;

export const whatsAppTemplateSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(80),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "Use lowercase letters, numbers, and hyphens."),
  body: z.string().trim().min(1, "Message body is required.").max(1000),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export type WhatsAppTemplateValues = z.infer<typeof whatsAppTemplateSchema>;
