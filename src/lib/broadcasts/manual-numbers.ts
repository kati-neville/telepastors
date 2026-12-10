import { normalizePhone } from "@/lib/phone/normalize";

export type ParsedManualNumbers = {
  /** Normalized (+233…) numbers, in the order typed, without repeats. */
  valid: string[];
  /** Entries that aren't phone numbers, as typed. */
  invalid: string[];
  duplicates: number;
};

/** Splits numbers typed by hand: commas, semicolons or new lines between them. */
export function parseManualNumbers(text: string): ParsedManualNumbers {
  const entries = text
    .split(/[,;\n]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  for (const entry of entries) {
    const result = normalizePhone(entry);
    if (!result.ok) {
      invalid.push(entry);
      continue;
    }
    if (seen.has(result.normalized)) {
      duplicates += 1;
      continue;
    }
    seen.add(result.normalized);
    valid.push(result.normalized);
  }

  return { valid, invalid, duplicates };
}
