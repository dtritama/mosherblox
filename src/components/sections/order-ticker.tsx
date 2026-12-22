"use client";

import { AnimatePresence, m } from "motion/react";
import { BadgeCheck, UserRound } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { RobuxIcon } from "@/components/ui/robux-icon";
import { formatNumber } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import type { RecentDelivery } from "@/lib/recent-deliveries";
import { cn } from "@/lib/utils";

/** Pills side by side on desktop (Tailwind `xl`); one below that. */
const PILLS = 3;
const DESKTOP = "(min-width: 80rem)";
/** Time between two changes, in ms. On desktop the pills take turns, so each stays three times as long. */
const INTERVAL = { one: 3200, three: 1800 } as const;

function subscribeDesktop(onChange: () => void) {
  const query = window.matchMedia(DESKTOP);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * The latest real completed orders in slim pills (masked name, avatar, Robux): three on desktop,
 * changing one after the other and never showing the same order twice, one on smaller screens.
 * Hidden from screen readers, like the order cards; never shows sample orders.
 */
export function OrderTicker({ orders, running }: { orders: RecentDelivery[]; running: boolean }) {
  const desktop = useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP).matches,
    () => false,
  );
  const [step, setStep] = useState(0);
  const pills = Math.min(PILLS, orders.length);
  const turns = desktop ? pills : 1;
  const moving = running && orders.length > turns;

  useEffect(() => {
    if (!moving) return;
    const id = window.setInterval(() => setStep((value) => value + 1), desktop ? INTERVAL.three : INTERVAL.one);
    return () => window.clearInterval(id);
  }, [moving, desktop]);

  if (pills === 0) return null;

  return (
    <div aria-hidden="true" className="flex justify-center gap-3">
      {Array.from({ length: pills }, (_, pill) => {
        // Pill 0 changes first, then 1, then 2; together they always show `pills` orders in a row.
        const position = pill + turns * Math.floor((step + turns - 1 - (pill % turns)) / turns);
        const index = position % orders.length;
        return <OrderPill key={pill} id={index} order={orders[index]!} className={pill > 0 ? "max-xl:hidden" : ""} />;
      })}
    </div>
  );
}

/** One pill; a new `id` slides the next order in. */
function OrderPill({ id, order, className }: { id: number; order: RecentDelivery; className?: string }) {
  const { locale, dict } = useI18n();
  return (
    <div
      className={cn(
        "relative h-11 w-[min(19.5rem,calc(100vw-5.5rem))] overflow-hidden rounded-full border border-brand-200 bg-white/85 text-sm shadow-[0_8px_24px_-12px_rgb(95_154_23/0.35)] xl:w-72",
        className,
      )}
    >
      <AnimatePresence initial={false}>
        <m.div
          key={id}
          initial={{ y: "100%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "-100%", opacity: 0 }}
          transition={{ duration: 0.45 }}
          className="absolute inset-0 flex items-center gap-2 pr-3.5 pl-1.5"
        >
          {order.avatarUrl ? (
            // Roblox CDN headshot (allowed in the CSP).
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={order.avatarUrl}
              alt=""
              width={32}
              height={32}
              draggable={false}
              className="size-8 shrink-0 rounded-full bg-brand-100"
            />
          ) : (
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700">
              <UserRound className="size-4" />
            </span>
          )}
          <span className="min-w-0 truncate text-ink-500">{order.name}</span>
          <span className="flex shrink-0 items-center gap-1 font-bold text-ink-900 tabular-nums">
            <RobuxIcon className="size-4" />
            {formatNumber(order.robux, locale)}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs font-semibold text-brand-700">
            <BadgeCheck className="size-4" />
            {dict.hero.card.success}
          </span>
        </m.div>
      </AnimatePresence>
    </div>
  );
}
