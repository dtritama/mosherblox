import type { ComponentProps } from "react";

/**
 * The Roblox Plus symbol (hexagon with a "P", one continuous line), redrawn as an SVG from the image
 * the client supplied. Roblox Plus is a Roblox Corporation trademark, used here only to label the
 * Roblox Plus product. One colour: currentColor, so it follows the text colour (and dark mode).
 */
// A strokeWidth passed in (ProductArt does) only lands on the <svg>; the path keeps its own width.
export function RobloxPlusIcon(props: ComponentProps<"svg">) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 652 704" fill="none" {...props}>
      <path
        stroke="currentColor"
        strokeWidth={48}
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M76 534L50.5 519.5Q25 505 25 453L25 251Q25 199 70 173L281 51Q326 25 371 51L582 173Q627 199 627 251L627 453Q627 505 582 531L371 653Q326 679 281 653L248 634Q203 608 203 556L203 280Q203 228 255 228L399 228Q451 228 451 280L451 400Q451 452 399 452L326 452"
      />
    </svg>
  );
}
