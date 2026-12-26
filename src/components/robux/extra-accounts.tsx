"use client";

import { AnimatePresence, m } from "motion/react";
import { Plus, UserPlus, X } from "lucide-react";

import { EditableText } from "@/components/content-edit/edit-mode";
import { Field, inputClass } from "@/components/checkout/form-parts";
import { RobloxAccountCheck } from "@/components/checkout/roblox-account-check";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { robuxConfig } from "@/data/robux";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { MAX_GROUP_ACCOUNTS } from "@/lib/orders/types";
import { cn } from "@/lib/utils";
import { LIMITS, sanitizeUsername, type OrderErrorCode } from "@/lib/validation";

export interface ExtraAccount {
  /** Stable React key (not sent to the server). */
  key: string;
  account: string;
  /** null while the input is empty. */
  amount: number | null;
  confirmedAccount: boolean;
}

export type ExtraAccountErrors = Partial<Record<"account" | "amount" | "confirmAccount", OrderErrorCode>>;

const MAX_DIGITS = String(robuxConfig.maxAmount).length;

let nextKey = 0;
export const newExtraAccount = (): ExtraAccount => ({
  key: `extra-${++nextKey}`,
  account: "",
  amount: robuxConfig.defaultAmount,
  confirmedAccount: false,
});

/**
 * Send Username: more Roblox accounts in the same checkout (one payment). Account 1 is the
 * panel's own username + amount; these are accounts 2…MAX_GROUP_ACCOUNTS, each with its own
 * username, Roblox check and amount.
 */
export function ExtraAccounts({
  extras,
  onChange,
  errors,
  errorText,
  maxAmount,
  priceOf,
}: {
  extras: ExtraAccount[];
  onChange: (next: ExtraAccount[]) => void;
  /** Per extra account (same index), already filtered to "touched". */
  errors: ExtraAccountErrors[];
  errorText: (code?: OrderErrorCode) => string | undefined;
  /** Per-account max (daily limit / stock). */
  maxAmount: number;
  /** Price of one account's amount, or null while it isn't valid. */
  priceOf: (amount: number | null) => number | null;
}) {
  const { locale, dict } = useI18n();
  const t = dict.robux.extra;
  const c = dict.checkout;
  const n = (value: number) => formatNumber(value, locale);

  const edit = (index: number, patch: Partial<ExtraAccount>) =>
    onChange(extras.map((extra, i) => (i === index ? { ...extra, ...patch } : extra)));
  const canAdd = extras.length + 1 < MAX_GROUP_ACCOUNTS;

  return (
    <div className="mt-4 grid gap-3">
      <AnimatePresence initial={false}>
        {extras.map((extra, index) => {
          const number = index + 2;
          const error = errors[index] ?? {};
          const price = priceOf(extra.amount);
          return (
            <m.div
              key={extra.key}
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <fieldset className="rounded-2xl border-2 border-brand-100 bg-brand-50/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <legend className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                    <span className="grid size-6 place-items-center rounded-lg bg-brand-100 text-xs font-bold text-brand-800 dark:bg-brand-400 dark:text-coal">
                      {number}
                    </span>
                    {interpolate(t.title, { n: number })}
                  </legend>
                  <button
                    type="button"
                    onClick={() => onChange(extras.filter((_, i) => i !== index))}
                    aria-label={interpolate(t.remove, { n: number })}
                    className="grid size-9 place-items-center rounded-xl text-ink-500 transition-colors hover:bg-blush-50 hover:text-blush-700 active:scale-95"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                </div>
                <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
                  <div className="min-w-0">
                    <Field label={c.username.label} error={errorText(error.account)}>
                      {(props) => (
                        <input
                          {...props}
                          type="text"
                          autoComplete="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          maxLength={LIMITS.usernameMax}
                          placeholder={c.username.placeholder}
                          value={extra.account}
                          // A different username needs a fresh "ini akun saya" confirmation.
                          onChange={(e) =>
                            edit(index, { account: sanitizeUsername(e.target.value), confirmedAccount: false })
                          }
                          className={inputClass(Boolean(error.account))}
                        />
                      )}
                    </Field>
                    {!error.account ? (
                      <RobloxAccountCheck
                        username={extra.account}
                        confirmed={extra.confirmedAccount}
                        onConfirmedChange={(value) => edit(index, { confirmedAccount: value })}
                        invalid={Boolean(error.confirmAccount)}
                      />
                    ) : null}
                    {error.confirmAccount ? (
                      <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                        {errorText(error.confirmAccount)}
                      </p>
                    ) : null}
                  </div>
                  <Field
                    label={t.amountLabel}
                    error={errorText(error.amount)}
                    hint={
                      price !== null
                        ? formatIDR(price)
                        : interpolate(dict.robux.amountHint, { min: n(robuxConfig.minAmount), max: n(maxAmount) })
                    }
                  >
                    {(props) => (
                      <div className="relative">
                        <RobuxIcon
                          className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2"
                          aria-hidden="true"
                        />
                        <input
                          {...props}
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          value={extra.amount === null ? "" : n(extra.amount)}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, MAX_DIGITS);
                            edit(index, { amount: digits ? Number(digits) : null });
                          }}
                          className={cn(inputClass(Boolean(error.amount)), "pl-10 font-bold tabular-nums")}
                        />
                      </div>
                    )}
                  </Field>
                </div>
              </fieldset>
            </m.div>
          );
        })}
      </AnimatePresence>

      {canAdd ? (
        <button
          type="button"
          onClick={() => onChange([...extras, newExtraAccount()])}
          className="group flex items-center gap-3 rounded-2xl border-2 border-dashed border-brand-200 px-4 py-3 text-left transition-[border-color,background-color] hover:border-brand-400 hover:bg-brand-50 active:scale-[0.99]"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-100 text-brand-800 transition-colors group-hover:bg-brand-400 group-hover:text-coal">
            {extras.length === 0 ? (
              <UserPlus className="size-4" aria-hidden="true" />
            ) : (
              <Plus className="size-4" aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-ink-900">
              <EditableText path="robux.extra.add" />
            </span>
            <span className="block text-xs text-ink-500">{interpolate(t.addHint, { max: MAX_GROUP_ACCOUNTS })}</span>
          </span>
        </button>
      ) : null}
    </div>
  );
}
