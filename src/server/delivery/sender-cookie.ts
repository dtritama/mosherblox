import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Sender accounts' `.ROBLOSECURITY` cookies: encrypted at rest and only ever sent to roblox.com.
 *
 * - AES-256-GCM with a key derived (HKDF) from LOGIN_DATA_KEY, the secret the deploy already made for
 *   Roblox Plus logins. A database dump or backup alone reveals nothing. Changing LOGIN_DATA_KEY makes
 *   stored cookies unreadable: the admin then pastes them again.
 * - Write-only for admins: the panel shows whether a cookie is set and working, never the value.
 * - Never logged: errors carry HTTP status codes only.
 */

function key(): Buffer | null {
  const raw = process.env.LOGIN_DATA_KEY;
  if (!raw) return null;
  const secret = Buffer.from(raw, "base64");
  if (secret.length !== 32) return null;
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "mosherblox sender cookie v1", 32));
}

export const cookieVaultReady = () => key() !== null;

/** iv (12) + ciphertext + tag (16), base64. */
export function sealCookie(cookie: string): string {
  const k = key();
  if (!k) throw new Error("LOGIN_DATA_KEY is missing or not 32 bytes (base64).");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  return Buffer.concat([iv, cipher.update(cookie, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

/** null = no key, or sealed with another key (the admin must paste the cookie again). */
export function openCookie(sealed: string): string | null {
  const k = key();
  if (!k) return null;
  try {
    const bytes = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", k, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * What the admin pasted → the bare cookie value. Accepts the value alone or `.ROBLOSECURITY=…`.
 * Roblox's cookie starts with its "_|WARNING:-DO-NOT-SHARE-THIS…" notice; we only check it looks sane.
 */
export function normalizeCookie(input: string): string | null {
  const value = input
    .trim()
    .replace(/^\.ROBLOSECURITY=/, "")
    .split(";")[0]
    .trim();
  return value.length >= 100 && value.length <= 4000 && /^[\x21-\x7e]+$/.test(value) ? value : null;
}

export type CookieCheck =
  | { ok: true; userId: number; username: string; balance: number | null; rotated: string | null }
  | { ok: false; status: "invalid" | "error" };

const TIMEOUT_MS = 8000;

/** Roblox may hand out a refreshed cookie; keep it, or the stored one stops working. */
function rotatedCookie(response: Response): string | null {
  for (const header of response.headers.getSetCookie()) {
    const match = /^\.ROBLOSECURITY=([^;]+)/.exec(header);
    if (match?.[1]) return match[1];
  }
  return null;
}

async function robloxGet(url: string, cookie: string) {
  return fetch(url, {
    headers: { Cookie: `.ROBLOSECURITY=${cookie}`, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
    redirect: "error",
  });
}

/** Logs in with the cookie: which account it is, and its Robux balance. */
export async function checkSenderCookie(cookie: string): Promise<CookieCheck> {
  try {
    const me = await robloxGet("https://users.roblox.com/v1/users/authenticated", cookie);
    if (me.status === 401 || me.status === 403) return { ok: false, status: "invalid" };
    if (!me.ok) return { ok: false, status: "error" };
    let current = cookie;
    let rotated = rotatedCookie(me);
    if (rotated) current = rotated;
    const user = (await me.json()) as { id?: unknown; name?: unknown };
    if (typeof user.id !== "number" || typeof user.name !== "string") return { ok: false, status: "error" };

    let balance: number | null = null;
    const currency = await robloxGet(`https://economy.roblox.com/v1/users/${user.id}/currency`, current);
    if (currency.ok) {
      const body = (await currency.json()) as { robux?: unknown };
      if (typeof body.robux === "number" && Number.isSafeInteger(body.robux)) balance = body.robux;
      rotated = rotatedCookie(currency) ?? rotated;
    }
    return { ok: true, userId: user.id, username: user.name, balance, rotated };
  } catch {
    return { ok: false, status: "error" };
  }
}
