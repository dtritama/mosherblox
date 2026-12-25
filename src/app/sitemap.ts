import type { MetadataRoute } from "next";

import { siteConfig } from "@/config/site";
import { localeHref, locales } from "@/i18n/config";
import { getGamepassCatalog } from "@/server/gamepasses";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const games = await getGamepassCatalog();
  const paths = ["", "/robux", "/roblox-plus", "/check-order", "/limited", "/gamepass", ...games.map((game) => `/gamepass/${game.slug}`)];
  return paths.flatMap((path) => {
    const languages = Object.fromEntries(
      locales.map((locale) => [locale, `${siteConfig.url}${localeHref(locale, path)}`]),
    );
    return locales.map((locale) => ({
      url: `${siteConfig.url}${localeHref(locale, path)}`,
      changeFrequency: "weekly" as const,
      priority: path === "" ? 1 : 0.8,
      alternates: { languages },
    }));
  });
}
