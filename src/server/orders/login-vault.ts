import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { orderConfig } from "@/data/orders";
import { getDb, schema } from "@/server/db";
import { sniffImage, uploadRoot } from "@/server/payments/proof-storage";

/**
 * Roblox Plus logins (username is on the order; password + backup codes live here).
 *
 * - Encrypted with AES-256-GCM before they touch the database or disk. The key is LOGIN_DATA_KEY
 *   (32 random bytes, base64), only in the server's environment: a database dump or a backup of
 *   the uploads volume alone reveals nothing.
 * - Only admins read them (order page + /admin/order-logins/[id]), and only while the order is
 *   paid or being processed.
 * - Deleted (row + photo) as soon as the order is completed, failed or expired — see
 *   transitionOrder(). Never sent to Discord, the CSV export, Check Order or the logs.
 */

const { orderLogins } = schema;

export interface PlusLogin {
  password: string;
  /** What the buyer typed (may be empty when they sent a photo). */
  backupCodes: string[];
}

interface Sealed extends PlusLogin {
  /** MIME type of the encrypted photo, when there is one. */
  imageType: string | null;
}

/** null = not configured: Roblox Plus orders are then refused ("unavailable") instead of stored in plain text. */
function key(): Buffer | null {
  const raw = process.env.LOGIN_DATA_KEY;
  if (!raw) return null;
  const bytes = Buffer.from(raw, "base64");
  return bytes.length === 32 ? bytes : null;
}

export const loginVaultReady = () => key() !== null;

function requireKey() {
  const k = key();
  if (!k) throw new Error("LOGIN_DATA_KEY is missing or not 32 bytes (base64).");
  return k;
}

/** iv (12) + ciphertext + auth tag (16). */
function seal(plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", requireKey(), iv);
  return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function unseal(sealed: Buffer): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", requireKey(), sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]);
}

const folder = () => path.join(/*turbopackIgnore: true*/ uploadRoot(), "logins");
const IMAGE_FILE = /^[0-9a-f-]{36}\.bin$/;

export type LoginImageError = "tooBig" | "notImage";

/** Encrypts the backup-code photo to disk under a random name (before the order exists). */
export async function saveLoginImage(
  file: File,
): Promise<{ ok: true; file: string; type: string } | { ok: false; error: LoginImageError }> {
  if (file.size === 0 || file.size > orderConfig.proofMaxBytes) return { ok: false, error: "tooBig" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, error: "notImage" };
  const name = `${crypto.randomUUID()}.bin`;
  await mkdir(folder(), { recursive: true });
  await writeFile(path.join(folder(), name), seal(Buffer.from(bytes)), { flag: "wx", mode: 0o600 });
  return { ok: true, file: name, type: kind.type };
}

export async function deleteLoginImage(file: string) {
  if (IMAGE_FILE.test(file)) await rm(path.join(folder(), file), { force: true });
}

/** The row to insert together with the order (same transaction, so there is never one without the other). */
export function sealLogin(orderId: string, login: PlusLogin, image: { file: string; type: string } | null) {
  const sealed: Sealed = { ...login, imageType: image?.type ?? null };
  return {
    orderId,
    data: seal(Buffer.from(JSON.stringify(sealed), "utf8")).toString("base64"),
    imageFile: image?.file ?? null,
  };
}

/** For the admin order page. null = none stored (not a Plus order, or already deleted). */
export async function readOrderLogin(orderId: string): Promise<(PlusLogin & { hasImage: boolean }) | null> {
  const [row] = await getDb().select().from(orderLogins).where(eq(orderLogins.orderId, orderId)).limit(1);
  if (!row) return null;
  const sealed = JSON.parse(unseal(Buffer.from(row.data, "base64")).toString("utf8")) as Sealed;
  return { password: sealed.password, backupCodes: sealed.backupCodes, hasImage: Boolean(row.imageFile) };
}

/** Whether a login is still stored (without decrypting it). */
export async function hasOrderLogin(orderId: string) {
  const [row] = await getDb()
    .select({ id: orderLogins.orderId })
    .from(orderLogins)
    .where(eq(orderLogins.orderId, orderId))
    .limit(1);
  return Boolean(row);
}

/** The decrypted backup-code photo, for the admin-only route. */
export async function readOrderLoginImage(
  orderId: string,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null> {
  const [row] = await getDb().select().from(orderLogins).where(eq(orderLogins.orderId, orderId)).limit(1);
  if (!row?.imageFile || !IMAGE_FILE.test(row.imageFile)) return null;
  const { imageType } = JSON.parse(unseal(Buffer.from(row.data, "base64")).toString("utf8")) as Sealed;
  try {
    const bytes = unseal(await readFile(path.join(folder(), row.imageFile)));
    return { bytes: Uint8Array.from(bytes), type: imageType ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

/** Forget the login: the row and the photo. Safe to call for any order. */
export async function wipeOrderLogin(orderId: string) {
  const deleted = await getDb()
    .delete(orderLogins)
    .where(eq(orderLogins.orderId, orderId))
    .returning({ imageFile: orderLogins.imageFile });
  for (const { imageFile } of deleted) if (imageFile) await deleteLoginImage(imageFile);
}

/** Worker safety net (every minute): logins of finished orders whose wipe failed earlier. */
export async function purgeFinishedLogins(): Promise<number> {
  const db = getDb();
  const finished = await db
    .select({ orderId: orderLogins.orderId })
    .from(orderLogins)
    .innerJoin(schema.orders, eq(schema.orders.id, orderLogins.orderId))
    .where(inArray(schema.orders.status, ["completed", "failed", "expired"]))
    .limit(100);
  for (const { orderId } of finished) await wipeOrderLogin(orderId);
  return finished.length;
}
