const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const base64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Constant-time byte comparison to avoid timing side-channels.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Cryptographically secure URL-safe random slug (no Math.random).
 */
export function generateRandomSlug(length = 10): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Cryptographically strong opaque URL-safe token (default 256-bit entropy).
 */
export function generateOpaqueToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * SHA-256 hash encoded as base64url (for storing single-use verification tokens safely).
 */
export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(input));
  return bytesToBase64Url(new Uint8Array(digest));
}

/** Domain-separated keys for short-lived room operations. */
export async function temporaryKey(purpose: "network" | "invite" | "phrase" | "attempt", input: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const value = textEncoder.encode(`dakenbu-temporary-${purpose}-v1\0${input}`);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, value)));
}

export function temporaryNetworkKey(network: string, secret: string) {
  return temporaryKey("network", network, secret);
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plaintext: string, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, textEncoder.encode(plaintext)),
  );
  return `${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
}

export async function decryptSecret(encoded: string, secret: string): Promise<string> {
  const parts = encoded.split(".");
  if (parts.length !== 2) throw new Error("Invalid encrypted payload");
  const iv = base64UrlToBytes(parts[0]);
  const ciphertext = base64UrlToBytes(parts[1]);
  const key = await deriveAesKey(secret);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return textDecoder.decode(plaintext);
}

// Cloudflare Workers rejects a single PBKDF2 call above 100,000 iterations.
// A stable secret pepper protects hashes if D1 alone is exposed.
const PASSWORD_HASH_ITERATIONS = 100_000;
const LEGACY_PASSWORD_HASH_ITERATIONS = 100_000;

async function pepperPassword(password: string, secret: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    "raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return crypto.subtle.sign("HMAC", key, textEncoder.encode(`dakenbu-password-v1\0${password}`));
}

/** PBKDF2-SHA256 with a server-side HMAC pepper stored outside D1. */
export async function hashPassword(password: string, pepper: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const peppered = await pepperPassword(password, pepper);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    peppered,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PASSWORD_HASH_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return `pbkdf2h$${PASSWORD_HASH_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(new Uint8Array(bits))}`;
}

export function needsPasswordRehash(stored: string): boolean {
  const parts = stored.split("$");
  return parts[0] === "pbkdf2" && parts.length === 3;
}

export async function verifyPassword(password: string, stored: string, pepper: string): Promise<boolean> {
  const parts = stored.split("$");
  const isLegacy = parts[0] === "pbkdf2" && parts.length === 3;
  const isPeppered = parts[0] === "pbkdf2h" && parts.length === 4;
  if (!isLegacy && !isPeppered) return false;
  const iterations = isLegacy ? LEGACY_PASSWORD_HASH_ITERATIONS : Number(parts[1]);
  if (!Number.isSafeInteger(iterations) || iterations !== PASSWORD_HASH_ITERATIONS) return false;
  let salt: Uint8Array;
  let expectedHash: Uint8Array;
  try {
    salt = base64UrlToBytes(parts[parts.length - 2]);
    expectedHash = base64UrlToBytes(parts[parts.length - 1]);
  } catch {
    return false;
  }
  if (salt.length !== 16 || expectedHash.length !== 32) return false;

  const passwordBytes = isLegacy ? textEncoder.encode(password) : await pepperPassword(password, pepper);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    passwordBytes,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return constantTimeEqual(new Uint8Array(bits), expectedHash);
}

/**
 * HMAC-SHA256 signed JWT-like session token.
 */
export async function signSessionToken(
  payload: Record<string, unknown>,
  secret: string,
): Promise<string> {
  const body = bytesToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(body)));
  return `${body}.${bytesToBase64Url(sig)}`;
}

export async function verifySessionToken<T extends Record<string, unknown>>(
  token: string,
  secret: string,
): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigStr] = parts;
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, textEncoder.encode(body)),
  );
  const actualSig = base64UrlToBytes(sigStr);
  if (!constantTimeEqual(expectedSig, actualSig)) return null;

  try {
    const decoded = JSON.parse(textDecoder.decode(base64UrlToBytes(body))) as T & {
      exp?: number;
    };
    if (typeof decoded.exp === "number" && Date.now() > decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}
