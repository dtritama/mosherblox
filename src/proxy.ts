import { NextResponse, type NextRequest } from "next/server";
import postgres from "postgres";

import { gamepassGames } from "@/data/gamepasses";
import { LOCALE_COOKIE, defaultLocale, hasLocale } from "@/i18n/config";
import { GAMEPASS_CATALOG_KEY } from "@/lib/gamepass-catalog";

/**
 * Game slugs as the admin set them (/admin/gamepasses), kept in memory for 30 s. An unknown slug
 * asks the database again at once (at most every 5 s), so a game added a moment ago works right
 * away. No database (build) or an error → the last known list (at first the built-in games).
 */
const slugCache = {
  slugs: new Set(gamepassGames.map((game) => game.slug)),
  fetchedAt: 0,
  forcedAt: 0,
  sql: null as ReturnType<typeof postgres> | null,
};

async function knownGameSlugs(force: boolean) {
  const now = Date.now();
  const fresh = now - slugCache.fetchedAt < 30_000;
  if ((fresh && !force) || (force && now - slugCache.forcedAt < 5_000)) return slugCache.slugs;
  if (force) slugCache.forcedAt = now;
  slugCache.fetchedAt = now;
  const url = process.env.DATABASE_URL;
  if (!url) return slugCache.slugs;
  try {
    slugCache.sql ??= postgres(url, { max: 1, idle_timeout: 30 });
    const rows = await slugCache.sql<{ value: unknown }[]>`select value from settings where key = ${GAMEPASS_CATALOG_KEY}`;
    const stored = rows[0]?.value;
    slugCache.slugs = Array.isArray(stored)
      ? new Set(stored.map((game) => String((game as { slug?: unknown })?.slug ?? "")))
      : new Set(gamepassGames.map((game) => game.slug));
  } catch (error) {
    console.warn("[proxy] game list not refreshed:", error instanceof Error ? error.message : error);
  }
  return slugCache.slugs;
}

async function isGameSlug(slug: string) {
  return (await knownGameSlugs(false)).has(slug) || (await knownGameSlugs(true)).has(slug);
}

/**
 * 1. Locale routing: every page lives under /id or /en. A path without a locale (e.g. "/") is
 *    redirected to the visitor's saved language (cookie set by the switcher) or Bahasa Indonesia.
 *    /admin is left alone (no locale; it checks the admin session itself).
 * 2. Unknown games (/id/gamepass/does-not-exist) are rewritten to the catch-all route so they
 *    return a real 404 status instead of a streamed 200 page.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const [, firstSegment = "", section, slug, ...rest] = pathname.split("/");

  // The admin panel has no locale (Indonesian only) and does its own auth checks.
  if (firstSegment === "admin") return NextResponse.next();

  if (hasLocale(firstSegment)) {
    if (section === "gamepass" && slug && (rest.length > 0 || !(await isGameSlug(slug)))) {
      return NextResponse.rewrite(new URL(`/${firstSegment}/not-found`, request.url));
    }
    return NextResponse.next();
  }

  const saved = request.cookies.get(LOCALE_COOKIE)?.value ?? "";
  const locale = hasLocale(saved) ? saved : defaultLocale;
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  url.search = search;
  return NextResponse.redirect(url);
}

export const config = {
  // Skip Next internals, API routes and any file with an extension (icon.png, robots.txt, sitemap.xml, fonts…).
  matcher: ["/((?!_next|api|.*\\..*).*)"],
};
