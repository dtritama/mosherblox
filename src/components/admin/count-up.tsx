"use client";

import { useLayoutEffect, useRef } from "react";

import { formatIDR, formatNumber } from "@/i18n/format";

const format = { idr: formatIDR, number: (n: number) => formatNumber(n, "id") } as const;

/**
 * A number that counts up from 0 when it appears (dashboard headline). React always renders the
 * final value (right without JavaScript, for screen readers and on reduced motion); the count
 * only rewrites the visible text for under a second, without re-rendering.
 */
export function CountUp({
  value,
  as = "number",
  duration = 900,
}: {
  value: number;
  as?: keyof typeof format;
  duration?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  // Layout effect: starts before the first paint on a client navigation, so the final value never flashes.
  useLayoutEffect(() => {
    // Change React's own text node (never replace it), so a later render still updates it.
    const node = ref.current?.firstChild;
    if (!node || value === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const final = format[as](value);
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      node.nodeValue = progress < 1 ? format[as](Math.round(value * eased)) : final;
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    node.nodeValue = format[as](0);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      node.nodeValue = final;
    };
  }, [value, as, duration]);

  return <span ref={ref}>{format[as](value)}</span>;
}
