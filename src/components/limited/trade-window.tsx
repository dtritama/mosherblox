"use client";

import { AnimatePresence, m } from "motion/react";
import { ArrowUpDown, ExternalLink } from "lucide-react";

import { EditableText } from "@/components/content-edit/edit-mode";
import { LimitedImage } from "@/components/limited/limited-image";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { robloxCatalogUrl, type LimitedItem, type SmallLimited } from "@/lib/limited-catalog";
import { cn } from "@/lib/utils";

/** Both sides of the Roblox trade: the chosen item on lime, the buyer's small limited on pink. */
export function TradeWindow({
  item,
  small,
  className,
}: {
  /** undefined = nothing for sale right now. */
  item: LimitedItem | undefined;
  small: readonly SmallLimited[];
  className?: string;
}) {
  const { locale, dict } = useI18n();
  const t = dict.limited;
  return (
    <section aria-label={t.window.title} className={cn("relative grid gap-1.5", className)}>
      <div className="rounded-2xl bg-brand-400 p-4 pb-6 text-coal">
        <p className="text-sm font-semibold">
          <EditableText path="limited.window.get" />
        </p>
        <AnimatePresence mode="wait" initial={false}>
          <m.div
            key={item?.id ?? "none"}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="mt-3 flex min-h-24 items-center gap-4"
          >
            {item ? (
              <>
                <LimitedImage image={item.image} className="size-24 rounded-2xl bg-snow/70" />
                <div className="min-w-0">
                  <p className="text-lg leading-tight font-bold break-words">{item.name}</p>
                  <p className="mt-1 flex items-center gap-1 text-sm font-medium tabular-nums">
                    <RobuxIcon tone="ink" className="size-4" aria-hidden="true" />
                    <span className="sr-only">
                      {interpolate(t.value, { amount: formatNumber(item.robux, locale) })}
                    </span>
                    <span aria-hidden="true">{formatNumber(item.robux, locale)}</span>
                  </p>
                  <a
                    href={robloxCatalogUrl(item.assetId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 -mb-2 inline-flex min-h-11 items-center gap-1 text-xs font-semibold underline underline-offset-4"
                  >
                    <EditableText path="limited.viewOnRoblox" />
                    <ExternalLink className="size-3" aria-hidden="true" />
                    <span className="sr-only">{dict.contact.newTab}</span>
                  </a>
                </div>
              </>
            ) : (
              <>
                <span className="size-24 shrink-0 rounded-2xl border-2 border-dashed border-coal/40" />
                <p className="font-semibold">
                  <EditableText path="limited.window.any" />
                </p>
              </>
            )}
          </m.div>
        </AnimatePresence>
      </div>
      <div className="relative rounded-2xl bg-blush-100 p-4 pt-6 text-ink-900">
        <span
          aria-hidden="true"
          className="absolute -top-[1.4rem] left-1/2 grid size-10 -translate-x-1/2 place-items-center rounded-full border-4 border-white bg-coal text-snow"
        >
          <ArrowUpDown className="size-4" />
        </span>
        <p className="text-sm font-semibold">
          <EditableText path="limited.window.give" />
        </p>
        <div className="mt-3 flex items-center gap-4">
          <span className="flex shrink-0">
            {small.slice(0, 3).map((entry, index) => (
              <LimitedImage
                key={entry.assetId}
                image={entry.image}
                className={cn("size-12 border-2 border-blush-100 bg-white", index > 0 && "-ml-5")}
              />
            ))}
          </span>
          <div className="min-w-0">
            <p className="leading-tight font-bold">
              <EditableText path="limited.window.small" />
            </p>
            <p className="mt-1 text-xs text-ink-700">
              <EditableText path="limited.window.smallHint" />
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
