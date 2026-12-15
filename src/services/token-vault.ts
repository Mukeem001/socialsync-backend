import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import type { EncryptedAccessToken } from "../models/social-account.js";

export class OAuthConfigurationError extends Error {}

function getEncryptionKey() {
  const configuredKey = process.env.META_TOKEN_ENCRYPTION_KEY;
  if (!configuredKey) {
    throw new OAuthConfigurationError(
      "Set META_TOKEN_ENCRYPTION_KEY in the backend environment before connecting accounts.",
    );
  }

  const key = Buffer.from(configuredKey, "base64");
  if (key.length !== 32) {
    throw new OAuthConfigurationError(
      "META_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.",
    );
  }

  return key;
}

export function assertTokenEncryptionConfigured() {
  getEncryptionKey();
}

export function encryptAccessToken(token: string): EncryptedAccessToken {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(token, "utf8"),
    cipher.final(),
  ]);

  return {
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptAccessToken(token: EncryptedAccessToken) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(token.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(token.authTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(token.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
