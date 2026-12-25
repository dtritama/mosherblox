import { Gem } from "lucide-react";
import Image from "next/image";

import { limitedImageUrl } from "@/lib/limited-catalog";
import { cn } from "@/lib/utils";

/** Item picture on a soft tile (decorative: the name is always next to it). No picture → a gem. */
export function LimitedImage({ image, className }: { image?: string; className?: string }) {
  return (
    <span
      className={cn("relative grid shrink-0 place-items-center overflow-hidden rounded-xl bg-brand-100", className)}
    >
      {image ? (
        // Small WebP files, served as they are (built-in or uploaded).
        <Image src={limitedImageUrl(image)} alt="" fill unoptimized className="object-contain p-1" />
      ) : (
        <Gem className="size-1/3 text-brand-600" aria-hidden="true" />
      )}
    </span>
  );
}
