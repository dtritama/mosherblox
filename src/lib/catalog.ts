import { gamepassGames, type GamepassGame } from "@/data/gamepasses";
import { PLUS_SLUG, products } from "@/data/products";
import { LIMITED_SLUG } from "@/data/limiteds";
import { gamepassImageUrl } from "@/lib/gamepass-catalog";
import { limitedProduct, type LimitedItem } from "@/lib/limited-catalog";
import { defaultShopProducts, shopProductToProduct, type ShopProduct } from "@/lib/shop-catalog";
import type { Locale } from "@/i18n/config";
import type { Product, ProductCategory, ProductOption } from "@/types";
import { normalize } from "@/lib/utils";

export const GAMEPASS_SLUG_PREFIX = "gamepass-";

/**
 * A gamepass game seen as a checkout product: its gamepasses become the selectable options.
 * Gamepasses are delivered as an in-game gift to the customer's Roblox username.
 */
function gamepassGameToProduct(game: GamepassGame): Product {
  return {
    slug: `${GAMEPASS_SLUG_PREFIX}${game.slug}`,
    name: game.name,
    subtitle: game.description,
    category: "gamepass",
    icon: game.icon,
    ...(game.image ? { image: gamepassImageUrl(game.image) } : {}),
    accent: game.accent,
    tag: game.tag,
    delivery: "gift",
    options: game.passes.map((pass) => ({
      id: pass.id,
      label: { id: pass.name, en: pass.name },
      amount: pass.robux,
      price: pass.price,
      ...(pass.originalPrice ? { originalPrice: pass.originalPrice } : {}),
      ...(pass.image ? { image: gamepassImageUrl(pass.image) } : {}),
    })),
  };
}

type Games = readonly GamepassGame[];

/**
 * What the admin set, wherever it comes from:
 * - games: gamepass catalog (server: getGamepassCatalog / getFreshGamepassCatalog; client: useStoreSettings().gamepassGames)
 * - shop: shop products (server: getShopCatalog / getFreshShopCatalog; client: useStoreSettings().shopProducts)
 * - plusPlans: Roblox Plus plans (settings `plusPlans`; client: useStoreSettings().plusPlans)
 * - limiteds: Roblox Limited items for sale; only the /limited checkout passes them, so nothing else can sell one
 * Anything left out = the built-in defaults (src/data/*).
 */
export interface CatalogSources {
  games?: Games;
  shop?: readonly ShopProduct[];
  plusPlans?: readonly ProductOption[];
  limiteds?: readonly LimitedItem[];
}

const plusProduct = products.find((product) => product.slug === PLUS_SLUG)!;

/** Roblox Plus (with the admin's plans) followed by the shop products as the admin set them. */
export function getShopProducts({ shop = defaultShopProducts, plusPlans }: CatalogSources = {}): readonly Product[] {
  return [
    plusPlans ? { ...plusProduct, options: [...plusPlans] } : plusProduct,
    ...shop.map(shopProductToProduct),
  ];
}

/** Looks up regular products and gamepass products (slug `gamepass-<game>`). */
export function getProductBySlug(slug: string, sources: CatalogSources = {}) {
  if (slug === LIMITED_SLUG) return sources.limiteds ? limitedProduct(sources.limiteds) : undefined;
  if (!slug.startsWith(GAMEPASS_SLUG_PREFIX)) return getShopProducts(sources).find((item) => item.slug === slug);
  const game = (sources.games ?? gamepassGames).find((item) => `${GAMEPASS_SLUG_PREFIX}${item.slug}` === slug);
  return game ? gamepassGameToProduct(game) : undefined;
}

/** Everything that can be bought: Roblox Plus, shop products and gamepass games. */
export function getAllCheckoutProducts(sources: CatalogSources = {}): readonly Product[] {
  return [...getShopProducts(sources), ...(sources.games ?? gamepassGames).map(gamepassGameToProduct)];
}

export const gamepassProductSlug = (gameSlug: string) => `${GAMEPASS_SLUG_PREFIX}${gameSlug}`;

export function getGamepassGame(slug: string, games: Games = gamepassGames) {
  return games.find((game) => game.slug === slug);
}

export function getGamepassStartingPrice(game: GamepassGame) {
  return Math.min(...game.passes.map((pass) => pass.price));
}

export function filterGamepassGames(query: string, games: Games = gamepassGames) {
  const q = normalize(query);
  if (!q) return games;
  return games.filter((game) =>
    normalize([game.name, ...game.passes.map((pass) => pass.name)].join(" ")).includes(q),
  );
}

export function getStartingPrice(product: Product) {
  return Math.min(...product.options.map((option) => option.price));
}

export function filterProducts(
  list: readonly Product[],
  category: ProductCategory | "all",
  query: string,
  locale: Locale,
) {
  const q = normalize(query);
  return list.filter((product) => {
    if (category !== "all" && product.category !== category) return false;
    if (!q) return true;
    const haystack = [
      product.name,
      product.subtitle[locale],
      ...product.options.map((option) => option.label[locale]),
    ].join(" ");
    return normalize(haystack).includes(q);
  });
}

export interface FlashDeal {
  product: Product;
  option: ProductOption & { originalPrice: number };
}

/** Flash deals are derived from the catalogue: any option with an `originalPrice`. */
export function getFlashDeals(sources: CatalogSources = {}): FlashDeal[] {
  return getShopProducts(sources).flatMap((product) =>
    product.options
      .filter((option): option is FlashDeal["option"] => typeof option.originalPrice === "number")
      .map((option) => ({ product, option })),
  );
}
