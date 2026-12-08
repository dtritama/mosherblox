import { readGamepassImage } from "@/server/payments/proof-storage";

/**
 * Picture of a gamepass game (uploaded in /admin/gamepasses). Public: shown in the store.
 * File names are random and never reused, so the response can be cached forever.
 */
export async function GET(_request: Request, { params }: RouteContext<"/games/[file]">) {
  const { file } = await params;
  const image = await readGamepassImage(file);
  if (!image) return new Response("Not found", { status: 404 });
  return new Response(image.bytes, {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
