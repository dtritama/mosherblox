"use client";

import { CircleCheck, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, use, useState, useTransition, type ReactNode } from "react";

import { adminCopy } from "@/app/admin/copy";
import { DialogButtons, ModalShell } from "@/components/admin/auto-delivery";
import { SubmitError } from "@/components/checkout/submit-error";
import { Button } from "@/components/ui/button";
import { BULK_PAID_MAX } from "@/data/orders";
import { formatIDR, interpolate } from "@/i18n/format";
import { markPaidBulkAction, type BulkPaidState } from "@/server/admin/actions";

const t = adminCopy.autoDelivery.bulk;

type Selection = {
  /** Order ID → what the buyer paid and how many orders that is (a group: on the lead's ID). */
  selected: ReadonlyMap<string, Picked>;
  toggle: (id: string, picked: Picked, on: boolean) => void;
};

type Picked = { total: number; orders: number };

const SelectionContext = createContext<Selection | null>(null);

/**
 * "Perlu dicek" list: tick orders whose money arrived, then "Tandai dibayar" once. The table (desktop)
 * and the cards (phone) both show a checkbox per order; they share this one selection.
 */
export function BulkPaid({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [selected, setSelected] = useState<ReadonlyMap<string, Picked>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const toggle = (id: string, picked: Picked, on: boolean) => {
    setMessage(null);
    setSelected((current) => {
      const next = new Map(current);
      if (on && next.size < BULK_PAID_MAX) next.set(id, picked);
      else next.delete(id);
      return next;
    });
  };
  const total = [...selected.values()].reduce((sum, value) => sum + value.total, 0);
  // A group is one tick but several orders (all marked paid together).
  const orders = [...selected.values()].reduce((sum, value) => sum + value.orders, 0);

  return (
    <SelectionContext value={{ selected, toggle }}>
      {message ? (
        <p role="status" className="mb-3 flex items-start gap-2 rounded-xl bg-brand-50 px-4 py-3 text-sm text-ink-900">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden="true" />
          {message}
        </p>
      ) : null}
      {children}
      {selected.size > 0 ? (
        <div className="sticky bottom-4 z-10 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-brand-200 bg-white/95 p-3 shadow-xl backdrop-blur sm:p-4">
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-bold text-ink-900">{interpolate(t.selected, { n: orders })}</span>
            <span className="text-ink-500 tabular-nums"> · {interpolate(t.total, { total: formatIDR(total) })}</span>
            {selected.size >= BULK_PAID_MAX ? (
              <span className="block text-xs text-blush-800">{interpolate(t.max, { n: BULK_PAID_MAX })}</span>
            ) : null}
          </p>
          <div className="flex gap-2 max-sm:w-full">
            <Button variant="ghost" onClick={() => setSelected(new Map())} className="max-sm:flex-1">
              <X className="size-4" aria-hidden="true" />
              {t.clear}
            </Button>
            <Button onClick={() => setConfirming(true)} className="max-sm:flex-1">
              {t.markPaid}
            </Button>
          </div>
        </div>
      ) : null}
      {confirming ? (
        <ConfirmPaid
          ids={[...selected.keys()]}
          orders={orders}
          total={total}
          onClose={() => setConfirming(false)}
          onDone={(result) => {
            setSelected(new Map());
            setMessage(
              result.failed
                ? interpolate(t.partial, { n: result.paid ?? 0, failed: result.failed })
                : interpolate(t.done, { n: result.paid ?? 0 }),
            );
            router.refresh();
          }}
        />
      ) : null}
    </SelectionContext>
  );
}

function ConfirmPaid({
  ids,
  orders,
  total,
  onClose,
  onDone,
}: {
  ids: string[];
  orders: number;
  total: number;
  onClose: () => void;
  onDone: (result: BulkPaidState) => void;
}) {
  const [busy, start] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <ModalShell title={interpolate(t.confirmTitle, { n: orders })} busy={busy} onClose={onClose}>
      {(close) => (
        <>
          <p className="mt-2 text-sm text-ink-700">{interpolate(t.confirmText, { total: formatIDR(total) })}</p>
          <p className="mt-3 font-mono text-xs break-words text-ink-500">{ids.join(" · ")}</p>
          <SubmitError message={failed ? adminCopy.autoDelivery.errors.unavailable : null} className="mt-4" />
          <DialogButtons
            busy={busy}
            confirm={t.confirm}
            cancel={t.back}
            onCancel={close}
            onConfirm={() =>
              start(async () => {
                const result = await markPaidBulkAction(ids).catch((): BulkPaidState => ({ error: "unavailable" }));
                if (!result.ok) return setFailed(true);
                close();
                onDone(result);
              })
            }
          />
        </>
      )}
    </ModalShell>
  );
}

/** One order's (or group's) tick box; renders nothing outside a BulkPaid list. */
export function BulkCheckbox({
  id,
  total,
  orders = 1,
  label,
}: {
  id: string;
  total: number;
  /** Orders this tick marks paid (a group's size). */
  orders?: number;
  label: string;
}) {
  const selection = use(SelectionContext);
  if (!selection) return null;
  const checked = selection.selected.has(id);
  return (
    <label className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl hover:bg-brand-50">
      <input
        type="checkbox"
        checked={checked}
        aria-label={label}
        onChange={(event) => selection.toggle(id, { total, orders }, event.target.checked)}
        className="size-5 accent-brand-500"
      />
    </label>
  );
}
