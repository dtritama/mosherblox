import { isReviewFilter } from "@/lib/review-categories";
import { rateLimit } from "@/server/rate-limit";
import { getPublicReviews } from "@/server/reviews";

/** One page of approved reviews for the home section (`?page=2&category=limited`; no category = all). Public data only, masked names. */
export async function GET(request: Request) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

  if (!(await rateLimit("reviews"))) return json({ error: "rateLimited" }, 429);
  const params = new URL(request.url).searchParams;
  const raw = params.get("page") ?? "";
  const category = params.get("category") ?? "all";
  // Only pages that exist: anything else must not fill the cache.
  if (!isReviewFilter(category)) return json({ error: "notFound", pages: 0 }, 404);
  const { pages } = await getPublicReviews(1, category);
  const page = /^\d{1,5}$/.test(raw) ? Number(raw) : 0;
  if (page < 1 || page > pages) return json({ error: "notFound", pages }, 404);
  const { items } = await getPublicReviews(page, category);
  return items.length > 0 ? json({ items, pages }) : json({ error: "unavailable" }, 503);
}
