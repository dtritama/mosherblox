/**
 * Roblox Limited items (/limited): the starting lists of /admin/limited. Items for sale start empty: the
 * owner adds them. The small limiteds ("item tumbal") are examples of what a buyer can give back in the
 * trade; names, pictures (public/limiteds) and RAP were taken from Roblox on 2026-12-26, all six are
 * Limited items made by Roblox, so they can be traded.
 */
export const LIMITED_SLUG = "limited_item";

export const defaultSmallLimiteds = [
  { assetId: 3016210752, name: "Rocket Eggscape", rap: 322, image: "3016210752.webp" },
  { assetId: 152980428, name: "Egg of Life", rap: 323, image: "152980428.webp" },
  { assetId: 1556204905, name: "Inkwell Egg", rap: 328, image: "1556204905.webp" },
  { assetId: 4786877411, name: "Tiny Tank Egg", rap: 332, image: "4786877411.webp" },
  { assetId: 1556235379, name: "Teapot Egg", rap: 339, image: "1556235379.webp" },
  { assetId: 4786883113, name: "Fried Chicken Egg", rap: 342, image: "4786883113.webp" },
] as const;
