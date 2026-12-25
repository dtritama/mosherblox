"use client";

import { Check, MessageCircle, Search } from "lucide-react";
import { useState } from "react";

import { inputClass } from "@/components/checkout/form-parts";
import { LimitedImage } from "@/components/limited/limited-image";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { buttonVariants } from "@/components/ui/button";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { limitedLeft, limitedState, type LimitedHolds, type LimitedItem } from "@/lib/limited-catalog";
import { cn, normalize } from "@/lib/utils";
import { whatsappDigits } from "@/lib/validation";

/** A search box only helps once the list is long. */
const SEARCH_FROM = 9;

/** The Limited items for sale as radio rows; taken ones stay visible at the end. */
export function ItemPicker({
  items,
  holds,
  value,
  onChange,
  invalid,
}: {
  items: readonly LimitedItem[];
  holds: LimitedHolds;
  value: string;
  onChange: (id: string) => void;
  invalid: boolean;
}) {
  const { locale, dict } = useI18n();
  const { contact } = useStoreSettings();
  const t = dict.limited;
  const [query, setQuery] = useState("");

  if (items.length === 0) {
    return (
      <div className="rounded-2xl border-2 border-dashed border-brand-200 p-5 sm:p-6">
        <p className="font-bold text-ink-900">{t.empty.title}</p>
        <p className="mt-1 max-w-lg text-sm text-ink-500">{t.empty.text}</p>
        <a
          href={`https://wa.me/${whatsappDigits(contact.whatsapp)}?text=${encodeURIComponent(t.empty.message)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ className: "mt-4" })}
        >
          <MessageCircle className="size-4" aria-hidden="true" />
          {dict.contact.whatsapp.description}
          <span className="sr-only">{dict.contact.newTab}</span>
        </a>
      </div>
    );
  }

  const q = normalize(query);
  const rows = items
    .map((item) => ({ item, state: limitedState(item, holds) }))
    .filter(({ item }) => normalize(item.name).includes(q))
    .sort((a, b) => Number(a.state !== "available") - Number(b.state !== "available"));

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {items.length >= SEARCH_FROM ? (
        <label className="relative block">
          <span className="sr-only">{t.searchLabel}</span>
          <Search className="absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-500" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
            placeholder={t.searchPlaceholder}
            className={cn(inputClass(false), "pl-11")}
          />
        </label>
      ) : null}
      <fieldset className="grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-4 pt-1 sm:grid-cols-2">
        <legend className="sr-only">{t.itemsLabel}</legend>
        {rows.map(({ item, state }) => {
          const off = state !== "available";
          const selected = item.id === value && !off;
          return (
            <label
              key={item.id}
              className={cn(
                "relative flex items-center gap-3 rounded-2xl border-2 p-3 transition-[border-color,background-color] duration-150 has-focus-visible:ring-2 has-focus-visible:ring-brand-400",
                off
                  ? "cursor-not-allowed border-dashed border-brand-100"
                  : selected
                    ? "cursor-pointer border-brand-500 bg-brand-50"
                    : "cursor-pointer border-brand-100 hover:border-brand-300",
                invalid && !off && "border-blush-300",
              )}
            >
              <input
                type="radio"
                name="limited-item"
                value={item.id}
                checked={selected}
                disabled={off}
                data-invalid={invalid && !off}
                onChange={() => onChange(item.id)}
                className="sr-only"
              />
              <LimitedImage image={item.image} className={cn("size-20", off && "opacity-50 grayscale")} />
              <span className="min-w-0 flex-1">
                <span
                  className={cn("line-clamp-2 pr-6 leading-tight font-semibold", off ? "text-ink-500" : "text-ink-900")}
                >
                  {item.name}
                </span>
                <span className="mt-1 flex items-center gap-1 text-xs text-ink-500 tabular-nums">
                  <RobuxIcon className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">{interpolate(t.value, { amount: formatNumber(item.robux, locale) })}</span>
                  <span aria-hidden="true">{formatNumber(item.robux, locale)}</span>
                </span>
                <span className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className={cn("font-extrabold tabular-nums", off ? "text-ink-500" : "text-ink-900")}>
                    {formatIDR(item.price)}
                  </span>
                  {!off ? (
                    <span className="text-xs font-medium text-ink-500 tabular-nums">
                      {interpolate(t.stock, { count: formatNumber(limitedLeft(item, holds), locale) })}
                    </span>
                  ) : null}
                </span>
                {/* On the card's top edge, like the badges on the Robux amounts. */}
                {off || item.tag ? (
                  <span
                    className={cn(
                      "absolute -top-2.5 left-4 rounded-full px-2 py-0.5 text-[11px] font-bold text-snow shadow-sm",
                      off ? "bg-coal" : "bg-blush-500",
                    )}
                  >
                    {off ? t.states[state] : item.tag ? dict.shop.tags[item.tag] : null}
                  </span>
                ) : null}
              </span>
              {!off ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-3 right-3 grid size-5 place-items-center rounded-full border-2 transition-colors",
                    selected ? "border-brand-500 bg-brand-400 text-coal" : "border-brand-200",
                  )}
                >
                  {selected ? <Check className="size-3" strokeWidth={3} /> : null}
                </span>
              ) : null}
            </label>
          );
        })}
      </fieldset>
      {rows.length === 0 ? (
        <p role="status" className="text-sm text-ink-500">
          {interpolate(t.noMatch, { query })}
        </p>
      ) : null}
      {rows.some(({ state }) => state === "held") ? <p className="text-xs text-ink-500">{t.heldHint}</p> : null}
    </div>
  );
}
