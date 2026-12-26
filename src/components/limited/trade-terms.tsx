"use client";

import { Check, ChevronDown, ExternalLink } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { EditableText, useContentEdit } from "@/components/content-edit/edit-mode";
import { LimitedImage } from "@/components/limited/limited-image";
import { localeHref } from "@/i18n/config";
import { formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { ROBLOX_TRADES_URL, robloxCatalogUrl, type SmallLimited, type TradeTerm } from "@/lib/limited-catalog";
import { cn } from "@/lib/utils";

const ROBLOX_TRADE_HELP = "https://en.help.roblox.com/hc/en-us/articles/203313310";
const linkClass =
  "inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-brand-700 underline decoration-brand-300 decoration-2 underline-offset-4 hover:decoration-brand-500";

/**
 * What the buyer needs before Roblox lets a trade through, each with its own tick. Checked against
 * Roblox's help pages on 2026-12-26 (Plus or 2 free trades a month, age check, Trading + Inventory
 * visibility under Privacy & content restrictions, only Limiteds made by Roblox).
 */
export function TradeTerms({
  accepted,
  onChange,
  small,
  invalid,
  readOnly = false,
}: {
  accepted: readonly TradeTerm[];
  onChange: (accepted: TradeTerm[]) => void;
  small: readonly SmallLimited[];
  invalid: boolean;
  /** Nothing to buy: just the information, no ticks. */
  readOnly?: boolean;
}) {
  const { locale, dict } = useI18n();
  const t = dict.limited.terms;
  // Clicks do nothing in the content editor: show the guide so its texts can be edited.
  const { editing } = useContentEdit();
  const row = (term: TradeTerm, children: ReactNode) => (
    <Term
      title={<EditableText path={`limited.terms.${term}.title`} />}
      text={<EditableText path={`limited.terms.${term}.text`} />}
      checked={accepted.includes(term)}
      invalid={invalid && !accepted.includes(term)}
      readOnly={readOnly}
      onChange={(checked) => onChange(checked ? [...accepted, term] : accepted.filter((item) => item !== term))}
    >
      {children}
    </Term>
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      {!readOnly ? (
        <p className="mb-3 text-sm text-ink-500">
          <EditableText path="limited.terms.intro" />
        </p>
      ) : null}
      <ul className="divide-y-2 divide-brand-100 overflow-hidden rounded-2xl border-2 border-brand-100">
        {row(
          "plus",
          <div className="flex flex-wrap gap-x-6">
            <a href={ROBLOX_TRADES_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
              <EditableText path="limited.terms.plus.check" />
              <ExternalLink className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{dict.contact.newTab}</span>
            </a>
            <Link href={localeHref(locale, "/roblox-plus")} className={linkClass}>
              <EditableText path="limited.terms.plus.buy" />
            </Link>
          </div>,
        )}
        {row(
          "small",
          <>
            {small.length > 0 ? (
              <>
                <p className="text-sm font-semibold text-ink-900">
                  <EditableText path="limited.terms.small.examples" />
                </p>
                <ul className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 sm:grid-cols-2">
                  {small.map((item) => (
                    <li key={item.assetId}>
                      <a
                        href={robloxCatalogUrl(item.assetId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`${interpolate(t.small.open, { name: item.name })} ${dict.contact.newTab}`}
                        className="group -mx-2 flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-brand-50"
                      >
                        <LimitedImage image={item.image} className="size-12" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-ink-900">{item.name}</span>
                          <span className="block text-xs text-ink-500 tabular-nums">
                            {interpolate(t.small.rap, { amount: formatNumber(item.rap, locale) })} Robux
                            {item.tag ? ` · ${t.small.tags[item.tag]}` : ""}
                          </span>
                        </span>
                        <ExternalLink
                          className="size-4 shrink-0 text-ink-300 transition-colors group-hover:text-ink-900"
                          aria-hidden="true"
                        />
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <p className="mt-3 rounded-xl bg-blush-50 px-3 py-2.5 text-sm text-blush-900">
              <EditableText path="limited.terms.small.hold" />
            </p>
          </>,
        )}
        {row(
          "settings",
          <details className="group/guide" open={editing || undefined}>
            <summary className={cn(linkClass, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
              <EditableText path="limited.terms.settings.guide" />
              <ChevronDown className="size-4 transition-transform group-open/guide:rotate-180" aria-hidden="true" />
            </summary>
            <ol className="mt-1 grid list-decimal gap-2.5 pl-5 text-sm text-ink-700 marker:font-semibold marker:text-ink-900">
              {t.settings.steps.map((_, index) => (
                <li key={index}>
                  <EditableText path={`limited.terms.settings.steps.${index}`} />
                  {index === 1 ? (
                    // Setting names as Roblox writes them (English in the app too).
                    <dl className="mt-2 divide-y divide-brand-100 rounded-xl border border-brand-100 bg-white">
                      {(
                        [
                          ["Trading", t.settings.rows.trading],
                          ["Inventory visibility", t.settings.rows.inventory],
                        ] as const
                      ).map(([name, setting]) => (
                        <div key={name} className="flex items-center justify-between gap-3 px-3 py-2.5">
                          <dt className="text-ink-900">{name}</dt>
                          <dd className="rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-semibold text-brand-800">
                            {setting}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-sm text-ink-700">
              <EditableText path="limited.terms.settings.tip" />
            </p>
            <a href={ROBLOX_TRADE_HELP} target="_blank" rel="noopener noreferrer" className={linkClass}>
              <EditableText path="limited.terms.settings.source" />
              <ExternalLink className="size-3.5" aria-hidden="true" />
              <span className="sr-only">{dict.contact.newTab}</span>
            </a>
          </details>,
        )}
      </ul>
      {invalid ? (
        <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
          {dict.checkout.errors.confirmTrade}
        </p>
      ) : null}
    </div>
  );
}

function Term({
  title,
  text,
  checked,
  invalid,
  readOnly,
  onChange,
  children,
}: {
  title: ReactNode;
  text: ReactNode;
  checked: boolean;
  invalid: boolean;
  readOnly: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const body = (
    <span className="min-w-0">
      <span className="block font-semibold text-ink-900">{title}</span>
      <span className="mt-1 block text-sm text-ink-700">{text}</span>
    </span>
  );
  return (
    <li className={cn("p-4 transition-colors sm:p-5", checked && "bg-brand-50/70", invalid && "bg-blush-50")}>
      {readOnly ? (
        body
      ) : (
        <label className="flex cursor-pointer items-start gap-3 rounded-lg has-focus-visible:ring-2 has-focus-visible:ring-brand-400">
          <input
            type="checkbox"
            checked={checked}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className={cn(
              "grid size-6 shrink-0 place-items-center rounded-lg border-2 transition-colors",
              checked
                ? "border-brand-500 bg-brand-400 text-coal"
                : invalid
                  ? "border-blush-500 bg-white"
                  : "border-brand-300 bg-white",
            )}
          >
            {checked ? <Check className="size-4" strokeWidth={3} /> : null}
          </span>
          {body}
        </label>
      )}
      <div className={cn("mt-2", !readOnly && "sm:pl-9")}>{children}</div>
    </li>
  );
}
