import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;

export class SmsSecretsKeyMissingError extends Error {
  constructor() {
    super(
      "SMS_SECRETS_KEY is not set. Generate one with `openssl rand -base64 32` and add it to the server environment.",
    );
    this.name = "SmsSecretsKeyMissingError";
  }
}

function getKey(): Buffer {
  const raw = process.env.SMS_SECRETS_KEY?.trim();
  if (!raw) {
    throw new SmsSecretsKeyMissingError();
  }

  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("SMS_SECRETS_KEY must be 32 bytes, base64-encoded.");
  }

  return key;
}

export function isSmsSecretsKeyConfigured() {
  try {
    getKey();
    return true;
  } catch {
    return false;
  }
}

/** Encrypts a secret as `v1:<iv>:<tag>:<ciphertext>` (base64 parts, AES-256-GCM). */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

export function decryptSecret(payload: string): string {
  const [version, iv, tag, ciphertext] = payload.split(":");
  if (version !== VERSION || !iv || !tag || !ciphertext) {
    throw new Error("Stored SMS secret has an unknown format.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    getKey(),
    Buffer.from(iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64"));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
