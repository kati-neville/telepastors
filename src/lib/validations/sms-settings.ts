import { z } from "zod";

export const smsSettingsSchema = z.object({
  senderId: z
    .string()
    .trim()
    .min(1, "Sender ID is required.")
    .max(11, "Sender ID can be at most 11 characters.")
    .regex(
      /^[A-Za-z0-9 ]+$/,
      "Sender ID may only contain letters, numbers and spaces.",
    ),
  /** Leave empty to keep the saved key. */
  apiKey: z
    .string()
    .trim()
    .max(200, "API key is too long.")
    .refine((value) => value === "" || value.length >= 12, {
      message: "That doesn't look like a full Sailup API key.",
    })
    .refine((value) => !/\s/.test(value), {
      message: "API key can't contain spaces.",
    }),
  testMode: z.boolean(),
});

export type SmsSettingsValues = z.infer<typeof smsSettingsSchema>;
