import crypto from "crypto";
import { env } from "../config/env";

/**
 * Authenticated encryption for third-party OAuth tokens held at rest.
 *
 * Spotify access and refresh tokens grant control of a user's account. Storing
 * them as plaintext means a database leak is an account compromise for every
 * user, so they are sealed with AES-256-GCM before they touch Mongo.
 *
 * Key material comes from TOKEN_ENCRYPTION_KEY when set, otherwise it is
 * derived from JWT_SECRET via HKDF with a distinct `info` label so the two uses
 * never share key bytes. The trade-off of deriving: rotating JWT_SECRET
 * invalidates stored Spotify tokens and users must reconnect. Set an explicit
 * TOKEN_ENCRYPTION_KEY to decouple the two.
 */

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12; // GCM standard nonce length
const TAG_BYTES = 16;

const deriveKey = (): Buffer => {
  if (env.TOKEN_ENCRYPTION_KEY) {
    const explicit = env.TOKEN_ENCRYPTION_KEY.trim();

    // Accept a 32-byte key supplied as hex or base64; otherwise stretch it.
    if (/^[0-9a-f]{64}$/i.test(explicit)) return Buffer.from(explicit, "hex");

    const decoded = Buffer.from(explicit, "base64");
    if (decoded.length === 32) return decoded;

    return Buffer.from(
      crypto.hkdfSync("sha256", explicit, Buffer.alloc(0), "spotify-token-v1", 32),
    );
  }

  return Buffer.from(
    crypto.hkdfSync("sha256", env.JWT_SECRET, Buffer.alloc(0), "spotify-token-v1", 32),
  );
};

let cachedKey: Buffer | null = null;
const key = (): Buffer => (cachedKey ??= deriveKey());

/** Serialised as `v1:<iv>:<tag>:<ciphertext>`, all base64url. */
export const encryptToken = (plaintext: string): string => {
  if (!plaintext) return plaintext;

  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(":");
};

const looksEncrypted = (value: string): boolean =>
  value.startsWith(`${VERSION}:`) && value.split(":").length === 4;

/**
 * Reverses `encryptToken`.
 *
 * Values that are not in the sealed format are returned unchanged. That is what
 * makes the rollout non-breaking: rows written before this change hold
 * plaintext, and they keep working until the next refresh rewrites them sealed.
 * Returns null when a sealed value fails authentication — a wrong or rotated
 * key — so the caller can treat it as "not connected" and re-prompt.
 */
export const decryptToken = (stored: string | null | undefined): string | null => {
  if (!stored) return null;
  if (!looksEncrypted(stored)) return stored;

  const [, ivPart, tagPart, dataPart] = stored.split(":");

  try {
    const iv = Buffer.from(ivPart, "base64url");
    const tag = Buffer.from(tagPart, "base64url");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;

    const decipher = crypto.createDecipheriv(ALGORITHM, key(), iv);
    decipher.setAuthTag(tag);

    return Buffer.concat([
      decipher.update(Buffer.from(dataPart, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Authentication failure: tampered ciphertext or a rotated key.
    return null;
  }
};

export const isEncrypted = looksEncrypted;

/** Constant-time string comparison, for future secret comparisons. */
export const safeEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

/** Resets the memoised key. Test-only. */
export const __resetKeyCache = (): void => {
  cachedKey = null;
};
