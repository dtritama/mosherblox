import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { orderConfig } from "@/data/orders";

/**
 * Uploaded images, stored on disk OUTSIDE public/ in UPLOAD_DIR (default ./storage/uploads,
 * a Docker volume in production):
 * - proofs/  transfer screenshots ("bukti transfer"), shown to admins only via a logged-in route
 * - qris/      the store's QRIS uploaded in /admin/settings, served publicly via /payments/qris/[file]
 * - banners/   home banners uploaded in /admin/content, served publicly via /banners/[file]
 * - gamepass-images/ pictures of gamepass games (/admin/gamepasses), served publicly via /games/[file]
 * - payment-logos/ own logos of payment methods (/admin/payments), served publicly via /payments/logo/[file]
 * - delivery/  "bukti pengiriman" an admin uploads on an order, served via /orders/delivery/[file]
 *              (random name, only revealed to the buyer after an order ID + WhatsApp lookup)
 */

// The upload folder is only known at runtime: tell Turbopack not to trace it into the build.
export const uploadRoot = () => path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR || "storage/uploads");

/** Real file type from the first bytes — the browser's MIME type and file name are not trusted. */
export function sniffImage(bytes: Uint8Array): { ext: string; type: string } | null {
  const startsWith = (...sig: number[]) => sig.every((byte, i) => bytes[i] === byte);
  if (startsWith(0xff, 0xd8, 0xff)) return { ext: "jpg", type: "image/jpeg" };
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { ext: "png", type: "image/png" };
  const riff = startsWith(0x52, 0x49, 0x46, 0x46);
  const webp = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (riff && webp) return { ext: "webp", type: "image/webp" };
  return null;
}

export type ProofError = "tooBig" | "notImage";

/** Validates and saves a proof image. Returns the path relative to UPLOAD_DIR. */
export async function saveProof(
  file: File,
  orderId: string,
): Promise<{ ok: true; path: string } | { ok: false; error: ProofError }> {
  if (file.size === 0 || file.size > orderConfig.proofMaxBytes) return { ok: false, error: "tooBig" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind || !(orderConfig.proofTypes as readonly string[]).includes(kind.type)) {
    return { ok: false, error: "notImage" };
  }
  const month = new Date().toISOString().slice(0, 7); // 2026-11
  // Order ID (already reduced to A–Z, 0–9 and "-") + a random UUID: the buyer's file name is never used.
  const relative = path.posix.join("proofs", month, `${orderId}-${crypto.randomUUID()}.${kind.ext}`);
  const absolute = path.join(/*turbopackIgnore: true*/ uploadRoot(), relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, bytes, { flag: "wx" });
  return { ok: true, path: relative };
}

/** Removes a saved proof again (when the database update that should reference it failed). */
export async function deleteProof(relative: string) {
  await rm(path.join(/*turbopackIgnore: true*/ uploadRoot(), relative), { force: true });
}

const contentTypes: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

/**
 * Reads a stored proof for the admin proof route. The path comes from our own database, but it is
 * still resolved and checked to stay inside UPLOAD_DIR.
 */
export async function readProof(relative: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string } | null> {
  const root = uploadRoot();
  const absolute = path.resolve(/*turbopackIgnore: true*/ root, relative);
  const type = contentTypes[path.extname(absolute).slice(1).toLowerCase()];
  if (!type || !absolute.startsWith(root + path.sep)) return null;
  try {
    return { bytes: Uint8Array.from(await readFile(absolute)), type };
  } catch {
    return null;
  }
}

/** File names we create for qris/, banners/ and delivery/: a UUID + image extension. Anything else is refused. */
const RANDOM_FILE = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;
export const QRIS_FILE = RANDOM_FILE;

/** Saves an image under a random, never-reused name in `folder`. Returns the file name. */
async function saveRandomImage(
  folder: "qris" | "banners" | "delivery" | "payment-logos" | "gamepass-images" | "agent-shots",
  file: File,
): Promise<{ ok: true; file: string } | { ok: false; error: ProofError }> {
  if (file.size === 0 || file.size > orderConfig.proofMaxBytes) return { ok: false, error: "tooBig" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, error: "notImage" };
  const name = `${crypto.randomUUID()}.${kind.ext}`;
  const absolute = path.join(/*turbopackIgnore: true*/ uploadRoot(), folder, name);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, bytes, { flag: "wx" });
  return { ok: true, file: name };
}

/** Saves a new QRIS image (admin settings). Returns the file name inside qris/. */
export const saveQrisImage = (file: File) => saveRandomImage("qris", file);

export async function readQrisImage(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`qris/${file}`) : null;
}

/** Payment method logo (/admin/payments). Never deleted: orders may still show it. */
export const savePaymentLogo = (file: File) => saveRandomImage("payment-logos", file);

export async function readPaymentLogo(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`payment-logos/${file}`) : null;
}

/** Gamepass game picture (/admin/gamepasses). Never deleted: a page opened earlier may still show it. */
export const saveGamepassImage = (file: File) => saveRandomImage("gamepass-images", file);

export async function readGamepassImage(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`gamepass-images/${file}`) : null;
}

/** Home banner (admin content). Returns the file name inside banners/. */
export const saveBannerImage = (file: File) => saveRandomImage("banners", file);

export async function readBannerImage(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`banners/${file}`) : null;
}

export async function deleteBannerImage(file: string) {
  if (RANDOM_FILE.test(file)) await deleteProof(`banners/${file}`);
}

/** "Bukti pengiriman" (admin, order page). Returns the file name inside delivery/. */
export const saveDeliveryProof = (file: File) => saveRandomImage("delivery", file);

export async function readDeliveryProof(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`delivery/${file}`) : null;
}

export async function deleteDeliveryProof(file: string) {
  if (RANDOM_FILE.test(file)) await deleteProof(`delivery/${file}`);
}

/**
 * Screenshot a delivery agent sent with a result that was not a clean send (refused, unclear, dry run).
 * Admin only: never shown to buyers. Returns the file name inside agent-shots/.
 */
export const saveAgentShot = (file: File) => saveRandomImage("agent-shots", file);

export async function readAgentShot(file: string) {
  return RANDOM_FILE.test(file) ? readProof(`agent-shots/${file}`) : null;
}

export async function deleteAgentShot(file: string) {
  if (RANDOM_FILE.test(file)) await deleteProof(`agent-shots/${file}`);
}

/** Where the browser loads a delivery proof from. */
export const deliveryProofUrl = (file: string) => `/orders/delivery/${file}`;
