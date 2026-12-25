import "server-only";
import { robloxFetch, safeCdnUrl } from "@/server/roblox/users";

/** What Roblox says about one catalog item (admin: filling in /admin/limited from a link). */
export interface RobloxLimited {
  assetId: number;
  name: string;
  /** Roblox sells it as Limited / Limited U. */
  limited: boolean;
  /** Only Limited items made by Roblox itself can be traded (UGC limiteds can't). */
  tradable: boolean;
  /** Recent average price in Robux; null = no sales known. */
  rap: number | null;
  /** 420×420 picture on Roblox's CDN; null = none ready. */
  imageUrl: string | null;
}

/** The account "Roblox". */
const ROBLOX_CREATOR_ID = 1;

/** null = no such item. Throws when Roblox can't be reached. */
export async function fetchRobloxLimited(assetId: number): Promise<RobloxLimited | null> {
  const details = (await robloxFetch(`https://economy.roblox.com/v2/assets/${assetId}/details`, undefined, true)) as {
    Name?: string;
    IsLimited?: boolean;
    IsLimitedUnique?: boolean;
    Creator?: { Id?: number };
    CollectibleItemId?: string | null;
    CollectiblesItemDetails?: { IsLimited?: boolean } | null;
  } | null;
  if (!details || typeof details.Name !== "string") return null;
  const limited = Boolean(details.IsLimited || details.IsLimitedUnique || details.CollectiblesItemDetails?.IsLimited);
  // The old economy resale API stopped updating in 2025: the marketplace one has the RAP Roblox shows.
  const collectible = /^[0-9a-f-]{36}$/i.test(details.CollectibleItemId ?? "") ? details.CollectibleItemId : null;
  const [resale, thumbnails] = await Promise.all([
    limited && collectible
      ? robloxFetch(`https://apis.roblox.com/marketplace-sales/v1/item/${collectible}/resale-data`).catch(() => null)
      : null,
    robloxFetch(
      `https://thumbnails.roblox.com/v1/assets?assetIds=${assetId}&size=420x420&format=Webp&isCircular=false`,
    ).catch(() => null),
  ]);
  const rap = Math.round(Number((resale as { recentAveragePrice?: number } | null)?.recentAveragePrice));
  const picture = (thumbnails as { data?: { state?: string; imageUrl?: string }[] } | null)?.data?.[0];
  return {
    assetId,
    name: details.Name.trim(),
    limited,
    tradable: limited && details.Creator?.Id === ROBLOX_CREATOR_ID,
    rap: rap > 0 ? rap : null,
    imageUrl: picture?.state === "Completed" ? safeCdnUrl(picture.imageUrl) : null,
  };
}

const PICTURE_MAX_BYTES = 2 * 1024 * 1024;

/** The item's picture, to keep our own copy (Roblox's links change). null = not available. */
export async function downloadRobloxPicture(url: string): Promise<File | null> {
  if (!safeCdnUrl(url)) return null;
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), cache: "no-store", redirect: "error" });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > PICTURE_MAX_BYTES) return null;
  const bytes = await response.arrayBuffer();
  return bytes.byteLength > 0 && bytes.byteLength <= PICTURE_MAX_BYTES ? new File([bytes], "roblox") : null;
}
