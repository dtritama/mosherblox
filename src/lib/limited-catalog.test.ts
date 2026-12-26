import assert from "node:assert/strict";
import { test } from "node:test";

import { getAllCheckoutProducts, getProductBySlug } from "@/lib/catalog";
import { LIMITED_SLUG } from "@/data/limiteds";
import {
  acceptsTradeTerms,
  assetIdFromLimitedId,
  cleanLimitedNote,
  defaultLimitedCatalog,
  LIMITED_LIMITS,
  LIMITED_NOTE_MAX,
  limitedImageUrl,
  limitedLeft,
  limitedState,
  parseLimitedCatalog,
  parseRobloxAssetId,
} from "@/lib/limited-catalog";

const item = { id: "", assetId: "1028606", name: "Test Hat", robux: "7000", price: "700000" };
const parsed = (raw: unknown) => {
  const result = parseLimitedCatalog(raw);
  assert.ok(result.ok, JSON.stringify(result));
  return result.catalog;
};
const errors = (raw: unknown) => {
  const result = parseLimitedCatalog(raw);
  assert.ok(!result.ok);
  return result.issues.map((issue) => `${issue.list}.${issue.index}.${issue.error}`);
};

test("Roblox links and bare IDs", () => {
  assert.equal(parseRobloxAssetId("https://www.roblox.com/catalog/3016210752/Rocket-Eggscape"), 3016210752);
  assert.equal(parseRobloxAssetId("roblox.com/id/catalog/152980428?x=1"), 152980428);
  assert.equal(parseRobloxAssetId("https://www.roblox.com/pt-br/catalog/152980428"), 152980428);
  assert.equal(parseRobloxAssetId(" 1556204905 "), 1556204905);
  assert.equal(parseRobloxAssetId(42), 42);
  for (const bad of ["", "0", "abc", "https://evil.com/catalog/1", "https://roblox.com.evil.com/catalog/1", null]) {
    assert.equal(parseRobloxAssetId(bad), null, String(bad));
  }
  assert.equal(parseRobloxAssetId("https://www.roblox.com/bundles/192/Korblox"), null);
});

test("the built-in lists are valid: nothing for sale, six small limiteds with pictures", () => {
  assert.deepEqual(parsed(defaultLimitedCatalog), defaultLimitedCatalog);
  assert.equal(defaultLimitedCatalog.items.length, 0);
  assert.equal(defaultLimitedCatalog.small.length, 6);
  assert.equal(limitedImageUrl(defaultLimitedCatalog.small[0].image!), "/limiteds/3016210752.webp");
});

test("a new item gets an id with its Roblox ID; a saved one keeps it", () => {
  const first = parsed({ items: [item] }).items[0];
  assert.equal(assetIdFromLimitedId(first.id), 1028606);
  assert.equal(first.price, 700000);
  assert.equal(parsed({ items: [{ ...first, price: 800000 }] }).items[0].id, first.id);
});

test("another Roblox item in the same row, or a copied row, gets a new id", () => {
  const first = parsed({ items: [item] }).items[0];
  assert.notEqual(parsed({ items: [{ ...first, assetId: 5 }] }).items[0].id, first.id);
  const [a, b] = parsed({ items: [first, first] }).items;
  assert.equal(a.id, first.id);
  assert.notEqual(b.id, first.id);
});

test("problems point at their row", () => {
  assert.deepEqual(errors({ items: [item, { ...item, assetId: "x", name: " ", robux: 0, price: "" }] }), [
    "items.1.asset",
    "items.1.name",
    "items.1.robux",
    "items.1.price",
  ]);
  assert.deepEqual(errors({ items: [{ ...item, price: LIMITED_LIMITS.price + 1 }] }), ["items.0.price"]);
  const small = { assetId: 1, name: "Egg", rap: 300 };
  assert.deepEqual(errors({ small: [small, small] }), ["small.1.duplicate"]);
  assert.deepEqual(errors({ items: Array(LIMITED_LIMITS.items + 1).fill(item) }), ["items.-1.tooMany"]);
});

test("unknown pictures and tags are dropped", () => {
  const [row] = parsed({ items: [{ ...item, image: "../../etc/passwd", tag: "x", soldOut: "yes" }] }).items;
  assert.equal(row.image, undefined);
  assert.equal(row.tag, undefined);
  assert.equal(parsed({ items: [{ ...item, tag: "po-2-4" }] }).items[0].tag, "po-2-4");
  assert.equal(row.soldOut, undefined);
});

test("stock: one copy when none was saved, zero allowed, nonsense refused", () => {
  assert.equal(parsed({ items: [item] }).items[0].stock, 1);
  assert.equal(parsed({ items: [{ ...item, stock: 0 }] }).items[0].stock, 0);
  for (const stock of ["", -1, 1.5, null, "x", LIMITED_LIMITS.stock + 1]) {
    assert.deepEqual(errors({ items: [{ ...item, stock }] }), ["items.0.stock"], String(stock));
  }
});

test("orders take copies; the state follows what is left", () => {
  const row = parsed({ items: [{ ...item, stock: 3 }] }).items[0];
  const holds = (held: number, sold: number) => ({ [row.id]: { held, sold } });
  assert.equal(limitedLeft(row, {}), 3);
  assert.equal(limitedLeft(row, holds(1, 1)), 1);
  assert.equal(limitedLeft(row, holds(0, 9)), 0);
  assert.equal(limitedState(row, holds(1, 1)), "available");
  assert.equal(limitedState(row, holds(1, 2)), "held");
  assert.equal(limitedState(row, holds(0, 3)), "sold");
  assert.equal(limitedState({ ...row, stock: 0 }, {}), "soldOut");
  assert.equal(limitedState({ ...row, soldOut: true }, {}), "soldOut");
});

test("every trade requirement must be accepted", () => {
  assert.equal(acceptsTradeTerms(["plus", "small", "settings"]), true);
  assert.equal(acceptsTradeTerms(["plus", "small"]), false);
  assert.equal(acceptsTradeTerms(true), false);
});

test("buyer notes are trimmed and cut", () => {
  assert.equal(cleanLimitedNote("  a\r\n\n\n\nb "), "a\n\nb");
  assert.equal(cleanLimitedNote("x".repeat(999)).length, LIMITED_NOTE_MAX);
  assert.equal(cleanLimitedNote(5), "");
});

test("limited items are only sold where they are passed in, never in the shop lists", () => {
  const { items } = parsed({ items: [item] });
  assert.equal(getProductBySlug(LIMITED_SLUG), undefined);
  assert.equal(getProductBySlug(LIMITED_SLUG, { limiteds: items })?.options[0].price, 700000);
  assert.ok(!getAllCheckoutProducts({ limiteds: items }).some((product) => product.slug === LIMITED_SLUG));
});
