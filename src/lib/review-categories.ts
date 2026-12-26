/** Filter on the home page's reviews, in the order it is shown. What belongs where: `categoryOf` in server/reviews.ts. */
export const REVIEW_CATEGORIES = [
  "send-username",
  "robux-gamepass",
  "roblox-plus",
  "gamepass",
  "limited",
  "shop",
] as const;

export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];
export type ReviewFilter = "all" | ReviewCategory;

export const REVIEWS_PER_PAGE = 9;

export const isReviewFilter = (value: unknown): value is ReviewFilter =>
  value === "all" || (REVIEW_CATEGORIES as readonly unknown[]).includes(value);

export const reviewPageCount = (total: number) => Math.ceil(total / REVIEWS_PER_PAGE);
