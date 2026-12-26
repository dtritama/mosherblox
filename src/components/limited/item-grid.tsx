"use client";

import { m } from "motion/react";
import { ArrowUpRight, MessageCircle, Search } from "lucide-react";
import { useId, useState, type MouseEvent } from "react";

import { EditableText } from "@/components/content-edit/edit-mode";
import { inputClass } from "@/components/checkout/form-parts";
import { LimitedImage } from "@/components/limited/limited-image";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { buttonVariants } from "@/components/ui/button";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { SelectMenu } from "@/components/ui/select-menu";
import { useTilt } from "@/hooks/use-tilt";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import {
  limitedLeft,
  limitedState,
  type LimitedHolds,
  type LimitedItem,
  type LimitedState,
} from "@/lib/limited-catalog";
import { cn, normalize } from "@/lib/utils";
import { whatsappDigits } from "@/lib/validation";

const SORTS = ["store", "cheapest", "priciest"] as const;
type Sort = (typeof SORTS)[number];

export const limitedCardId = (itemId: string) => `limited-card-${itemId}`;

/** A normal click stays on the page; new tab / new window clicks are left to the browser. */
export const isPlainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** The Limited items for sale as cards; a card opens the order steps. Taken ones stay visible at the end. */
export function ItemGrid({
  items,
  holds,
  itemHref,
  onOpen,
}: {
  items: readonly LimitedItem[];
  holds: LimitedHolds;
  itemHref: (id: string) => string;
  onOpen: (id: string) => void;
}) {
  const { locale, dict } = useI18n();
  const t = dict.limited;
  const sortId = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("store");

  const q = normalize(query);
  const cards = items
    .map((item) => ({ item, state: limitedState(item, holds) }))
    .filter(({ item }) => normalize(item.name).includes(q))
    .sort(
      (a, b) =>
        Number(a.state !== "available") - Number(b.state !== "available") ||
        (sort === "store" ? 0 : (a.item.price - b.item.price) * (sort === "cheapest" ? 1 : -1)),
    );
  // Real orders only. Once something sold, every card keeps the line's space so the prices stay level.
  const anySold = items.some((item) => holds[item.id]?.sold);
  const available = cards.filter(({ state }) => state === "available").length;

  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <label className="relative block">
          <span className="sr-only">{t.searchLabel}</span>
          <Search className="absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-500" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value.slice(0, 80))}
            placeholder={t.searchPlaceholder}
            autoComplete="off"
            className={cn(inputClass(false), "h-11 bg-white pl-11")}
          />
        </label>
        <div>
          <label id={`${sortId}-label`} htmlFor={sortId} className="sr-only">
            {t.sortLabel}
          </label>
          <SelectMenu
            id={sortId}
            labelId={`${sortId}-label`}
            value={sort}
            options={SORTS.map((value) => ({ value, label: t.sorts[value] }))}
            onChange={setSort}
          />
        </div>
      </div>
      <p role="status" className="mt-4 text-sm text-ink-500">
        {cards.length === 0
          ? interpolate(t.noMatch, { query })
          : interpolate(t.available, { count: formatNumber(available, locale) })}
      </p>

      <ul
        aria-label={t.itemsLabel}
        className="mt-5 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-6 lg:grid-cols-4"
      >
        {cards.map(({ item, state }, index) => (
          <m.li
            key={item.id}
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            whileInView={{ opacity: 1, y: 0, scale: 1 }}
            viewport={{ once: true, margin: "0px 0px -40px 0px" }}
            transition={{ duration: 0.45, delay: Math.min(index, 8) * 0.05 }}
          >
            <ItemCard
              item={item}
              state={state}
              left={limitedLeft(item, holds)}
              sold={anySold ? (holds[item.id]?.sold ?? 0) : null}
              href={itemHref(item.id)}
              onOpen={onOpen}
            />
          </m.li>
        ))}
        {/* Always last, also when a search finds nothing. */}
        <m.li
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          whileInView={{ opacity: 1, y: 0, scale: 1 }}
          viewport={{ once: true, margin: "0px 0px -40px 0px" }}
          transition={{ duration: 0.45, delay: Math.min(cards.length, 8) * 0.05 }}
        >
          <AskCard />
        </m.li>
      </ul>
      {cards.some(({ state }) => state === "held") ? <p className="mt-5 text-xs text-ink-500">{t.heldHint}</p> : null}
    </div>
  );
}

/** Moves like the shop's ProductCard: tilts to the mouse, shine sweep, picture turn. Not a link when nothing is left. */
function ItemCard({
  item,
  state,
  left,
  sold,
  href,
  onOpen,
}: {
  item: LimitedItem;
  state: LimitedState;
  left: number;
  /** Copies paid or delivered; null = nothing in the shop sold yet, so no line at all. */
  sold: number | null;
  href: string;
  onOpen: (id: string) => void;
}) {
  const { locale, dict } = useI18n();
  const t = dict.limited;
  const tilt = useTilt(8);
  const off = state !== "available";
  const className = cn(
    "group relative flex h-full flex-col rounded-3xl border-2 border-brand-100 bg-white p-2 shadow-sm transition-[box-shadow,border-color] duration-300 will-change-transform hover:shadow-2xl hover:shadow-brand-300/30",
    off
      ? "border-dashed"
      : "outline-none hover:border-brand-200 focus-visible:border-brand-500 focus-visible:ring-2 focus-visible:ring-brand-400",
  );
  const content = (
    <>
      <LimitedImage
        image={item.image}
        className={cn(
          "aspect-square w-full rounded-2xl bg-brand-50 [&>img]:p-4 [&>img]:transition-transform [&>img]:duration-500 motion-safe:group-hover:[&>img]:scale-110 motion-safe:group-hover:[&>img]:-rotate-6",
          off && "opacity-50 grayscale",
        )}
      />
      {/* Shine sweep on hover; clipped here because the label sticks out of the card. */}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-[1.375rem]">
        <span className="absolute inset-y-0 -left-full w-1/2 -skew-x-12 bg-linear-to-r from-transparent via-white/40 to-transparent transition-[left] duration-700 motion-safe:group-hover:left-[150%]" />
      </span>
      {!off ? (
        <span
          aria-hidden="true"
          className="absolute top-4 right-4 grid size-8 translate-y-1 place-items-center rounded-full bg-white/90 text-ink-900 opacity-0 transition-[opacity,transform,translate] duration-300 group-hover:translate-y-0 group-hover:opacity-100"
        >
          <ArrowUpRight className="size-4" />
        </span>
      ) : null}
      <span className="flex flex-1 flex-col px-1 pt-3 pb-1 sm:px-2 sm:pb-2">
        <span className={cn("line-clamp-2 leading-tight font-semibold", off ? "text-ink-500" : "text-ink-900")}>
          {item.name}
        </span>
        <span className="mt-1 mb-2 flex items-center gap-1 text-xs text-ink-500 tabular-nums">
          <RobuxIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{interpolate(t.value, { amount: formatNumber(item.robux, locale) })}</span>
          <span aria-hidden="true">{formatNumber(item.robux, locale)}</span>
        </span>
        <span className="mt-auto flex flex-wrap items-baseline justify-between gap-x-2">
          <span className={cn("font-extrabold tabular-nums sm:text-lg", off ? "text-ink-500" : "text-ink-900")}>
            {formatIDR(item.price)}
          </span>
          {!off ? (
            <span className="text-xs font-medium text-ink-500 tabular-nums">
              {interpolate(t.stock, { count: formatNumber(left, locale) })}
            </span>
          ) : null}
        </span>
        {sold !== null ? (
          <span className="mt-1 min-h-4 text-xs text-ink-500 tabular-nums">
            {sold > 0 ? <SoldCount text={sold === 1 ? t.soldOne : t.sold} count={formatNumber(sold, locale)} /> : null}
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
          {off ? t.states[state] : item.tag ? { ...dict.shop.tags, ...t.tags }[item.tag] : null}
        </span>
      ) : null}
    </>
  );
  if (off) {
    return (
      <m.div {...tilt} className={className}>
        {content}
      </m.div>
    );
  }
  return (
    <m.a
      {...tilt}
      whileTap={{ scale: 0.97 }}
      id={limitedCardId(item.id)}
      href={href}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(item.id);
      }}
      className={className}
    >
      {content}
    </m.a>
  );
}

/** "Terjual: {count} item" with the number standing out. */
function SoldCount({ text, count }: { text: string; count: string }) {
  const [before, after] = text.split("{count}");
  return (
    <>
      {before}
      <strong className="font-bold text-brand-700">{count}</strong>
      {after}
    </>
  );
}

/** Looking for something else: opens a WhatsApp chat with CS, the message already started. */
function AskCard() {
  const { dict } = useI18n();
  const { contact } = useStoreSettings();
  const tilt = useTilt(8);
  return (
    <m.a
      {...tilt}
      whileTap={{ scale: 0.97 }}
      href={askUrl(contact.whatsapp, dict.limited.empty.message)}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex h-full min-h-64 flex-col rounded-3xl bg-brand-400 p-4 text-coal shadow-sm transition-shadow duration-300 will-change-transform outline-none hover:shadow-2xl hover:shadow-brand-300/30 focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white sm:p-5"
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-coal text-snow transition-transform duration-500 motion-safe:group-hover:scale-110 motion-safe:group-hover:-rotate-6">
        <MessageCircle className="size-6" aria-hidden="true" />
      </span>
      <span className="mt-auto pt-6 text-lg leading-tight font-bold sm:text-xl">
        <EditableText path="limited.ask.title" />
      </span>
      <span className="mt-2 text-sm leading-snug">
        <EditableText path="limited.ask.text" />
      </span>
      <span className="mt-4 inline-flex items-center gap-1 text-sm font-bold underline decoration-2 underline-offset-4">
        <EditableText path="limited.ask.action" />
        <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
        <span className="sr-only">{dict.contact.newTab}</span>
      </span>
    </m.a>
  );
}

const askUrl = (whatsapp: string, message: string) =>
  `https://wa.me/${whatsappDigits(whatsapp)}?text=${encodeURIComponent(message)}`;

/** Nothing for sale right now: ask for an item on WhatsApp. */
export function NoItems() {
  const { dict } = useI18n();
  const { contact } = useStoreSettings();
  const t = dict.limited.empty;
  return (
    <div className="rounded-2xl border-2 border-dashed border-brand-200 p-5 sm:p-6">
      <p className="font-bold text-ink-900">
        <EditableText path="limited.empty.title" />
      </p>
      <p className="mt-1 max-w-lg text-sm text-ink-500">
        <EditableText path="limited.empty.text" />
      </p>
      <a
        href={askUrl(contact.whatsapp, t.message)}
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
