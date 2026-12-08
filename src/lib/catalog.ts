import { gamepassGames, type GamepassGame } from "@/data/gamepasses";
import { PLUS_SLUG, products } from "@/data/products";
import { gamepassImageUrl } from "@/lib/gamepass-catalog";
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

/**
 * Gamepass games come from the admin catalog (server: getGamepassCatalog / getFreshGamepassCatalog;
 * client: useStoreSettings().gamepassGames). Every helper below takes that list; without one it
 * uses the built-in defaults (src/data/gamepasses.ts).
 */
type Games = readonly GamepassGame[];

/** Roblox Plus plans as the admin set them (settings `plusPlans`; client: useStoreSettings().plusPlans). */
type Plans = readonly ProductOption[];

/** The shop products with the admin's Roblox Plus plans in place of the built-in ones. */
export function getShopProducts(plusPlans?: Plans): readonly Product[] {
  if (!plusPlans) return products;
  return products.map((product) => (product.slug === PLUS_SLUG ? { ...product, options: [...plusPlans] } : product));
}

/** Looks up regular products and gamepass products (slug `gamepass-<game>`). */
export function getProductBySlug(slug: string, games: Games = gamepassGames, plusPlans?: Plans) {
  const product = getShopProducts(plusPlans).find((item) => item.slug === slug);
  if (product || !slug.startsWith(GAMEPASS_SLUG_PREFIX)) return product;
  const game = games.find((item) => `${GAMEPASS_SLUG_PREFIX}${item.slug}` === slug);
  return game ? gamepassGameToProduct(game) : undefined;
}

/** Everything that can be bought through the checkout dialog: shop products + gamepass games. */
export function getAllCheckoutProducts(games: Games = gamepassGames): readonly Product[] {
  return [...products, ...games.map(gamepassGameToProduct)];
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
export function getFlashDeals(plusPlans?: Plans): FlashDeal[] {
  return getShopProducts(plusPlans).flatMap((product) =>
    product.options
      .filter((option): option is FlashDeal["option"] => typeof option.originalPrice === "number")
      .map((option) => ({ product, option })),
  );
}
