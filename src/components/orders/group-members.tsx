"use client";

import { ChevronRight, Users } from "lucide-react";

import { statusStyles } from "@/components/orders/status-styles";
import { formatIDR, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import type { Order } from "@/lib/orders/types";
import { cn } from "@/lib/utils";

/**
 * Every Roblox account of a group order (bought and paid together), each with its own status.
 * `onOpen` (Check Order) lets the buyer switch to another account's order.
 */
export function GroupMembers({
  order,
  onOpen,
  className,
}: {
  order: Order;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  const { locale, dict } = useI18n();
  const t = dict.checkOrder.group;
  const group = order.group;
  if (!group) return null;

  return (
    <section className={cn("w-full rounded-2xl border border-brand-100 bg-white p-4 text-left", className)}>
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-100 text-brand-800">
          <Users className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="font-semibold text-ink-900">{interpolate(t.title, { count: group.members.length })}</h2>
          <p className="text-sm text-ink-500">{t.description}</p>
        </div>
      </div>
      <ul className="mt-3 divide-y divide-brand-100">
        {group.members.map((member) => {
          const style = statusStyles[member.status];
          const Icon = style.icon;
          const current = member.id === order.id;
          return (
            <li key={member.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink-900">{member.account}</p>
                <p className="truncate text-xs text-ink-500">
                  {member.item[locale]} · <span className="font-mono">{member.id}</span>
                </p>
              </div>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
                  style.badge,
                )}
              >
                <Icon className="size-3.5" aria-hidden="true" />
                {dict.checkOrder.status[member.status]}
              </span>
              {onOpen ? (
                current ? (
                  <span className="shrink-0 text-right text-xs font-medium whitespace-nowrap text-ink-500 sm:w-24">
                    {t.current}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpen(member.id)}
                    className="inline-flex h-9 w-20 shrink-0 items-center justify-end gap-0.5 rounded-xl text-sm font-semibold text-ink-900 hover:text-brand-700"
                  >
                    {t.open}
                    <ChevronRight className="size-4" aria-hidden="true" />
                  </button>
                )
              ) : (
                <span className="shrink-0 text-sm font-semibold text-ink-900 tabular-nums">
                  {formatIDR(member.total)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
