"use client";

import { ArrowRightLeft } from "lucide-react";

import { interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import type { Order } from "@/lib/orders/types";
import { cn } from "@/lib/utils";

/** What the buyer of a Limited item still has to do (accept the trade), until the order is finished. */
export function LimitedNote({ order, className }: { order: Order; className?: string }) {
  const { limited: t } = useI18n().dict;
  const open = order.status === "pending" || order.status === "paid" || order.status === "processing";
  if (!order.isLimited || !open) return null;
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-2xl border border-brand-200 bg-brand-50 px-4 py-3 text-left text-sm text-ink-900",
        className,
      )}
    >
      <ArrowRightLeft className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden="true" />
      <span className="min-w-0">
        {interpolate(order.status === "pending" ? t.orderNote : t.orderNotePaid, { account: order.account })}
      </span>
    </p>
  );
}
