import type { Locale } from "@/i18n/config";
import { isTextPath, type SiteContent } from "@/lib/site-content";

/**
 * Messages between the visual editor (/admin/content, parent window) and the store page it shows
 * in an iframe (edit mode). Same origin only; the store page never saves anything itself: the
 * admin page holds the draft and saves it with the normal content actions.
 */

export const EDIT_SOURCE = "mb-content-edit";

/** What is selected in the preview (the admin side panel shows its details). */
export type EditTarget =
  { kind: "text"; path: string } | { kind: "faq"; index: number } | { kind: "banner"; index: number };

export type ListOp = "add" | "remove" | "up" | "down";

/** Parent → preview. */
export type ToPreview = {
  source: typeof EDIT_SOURCE;
  type: "content";
  /** Draft content, every field filled in (defaults included). */
  content: SiteContent;
  readOnly: boolean;
  selected: EditTarget | null;
};

/** Preview → parent. */
export type ToEditor = { source: typeof EDIT_SOURCE } & (
  | { type: "ready"; locale: Locale }
  | { type: "text"; path: string; value: string }
  | { type: "select"; target: EditTarget }
  | { type: "faq"; op: ListOp; index: number }
  | { type: "banner"; op: "remove" | "up" | "down" | "toggle"; index: number }
  | { type: "bannerFile"; index: number | null; file: File }
);

export const FAQ_PATH = /^faq\.items\.(\d{1,2})\.(question|answer)$/;

/** Texts the preview may change: the editable dictionary texts and the FAQ items. */
export const isEditablePath = (path: string) => isTextPath(path) || FAQ_PATH.test(path);

export const isEditMessage = (data: unknown): data is { source: typeof EDIT_SOURCE; type: string } =>
  typeof data === "object" && data !== null && (data as { source?: unknown }).source === EDIT_SOURCE;
