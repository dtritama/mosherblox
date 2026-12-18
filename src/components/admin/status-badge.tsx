import { Bot, Users } from "lucide-react";

import { adminCopy } from "@/app/admin/copy";
import { statusStyles } from "@/components/orders/status-styles";
import { interpolate } from "@/i18n/format";
import type { DeliveryStatus } from "@/lib/delivery/status";
import type { OrderStatus } from "@/lib/orders/types";
import { cn } from "@/lib/utils";
import { formatForeignWhatsapp } from "@/lib/validation";

export function StatusBadge({ status, className }: { status: OrderStatus; className?: string }) {
  const { badge, icon: Icon } = statusStyles[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap",
        badge,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {adminCopy.status[status]}
    </span>
  );
}

/** The delivery bot's job for this order (only shown while it matters: not cancelled). */
export function DeliveryBadge({ status }: { status: DeliveryStatus }) {
  if (status === "cancelled") return null;
  const problem = status === "failed" || status === "needs_check";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap",
        problem
          ? "bg-blush-100 text-blush-800"
          : status === "sent"
            ? "bg-brand-100 text-brand-800"
            : "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200",
      )}
    >
      <Bot className="size-3.5" aria-hidden="true" />
      {interpolate(adminCopy.autoDelivery.badge, { status: adminCopy.autoDelivery.jobs.statuses[status] })}
    </span>
  );
}

/** Made while the store was closed. */
export function PreorderBadge() {
  return (
    <span className="rounded-full bg-blush-100 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-blush-800">
      {adminCopy.orders.preorder}
    </span>
  );
}

/** Bought together with other Roblox accounts (one payment). */
export function GroupBadge({ groupId }: { groupId: string }) {
  return (
    <span
      title={`${adminCopy.group.badgeHint} (${groupId})`}
      className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-sky-800 dark:bg-sky-400/15 dark:text-sky-300"
    >
      <Users className="size-3.5" aria-hidden="true" />
      {adminCopy.group.badge}
    </span>
  );
}

/** Dates in the store's time zone (WIB), whatever the admin's device is set to. */
const dateTime = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

export const formatAdminDate = (iso: string) => `${dateTime.format(new Date(iso))} WIB`;

/** 6281234567890 → 0812-3456-7890 (how people read Indonesian numbers). */
export function formatWhatsapp(normalized: string) {
  if (normalized.startsWith("+")) return formatForeignWhatsapp(normalized);
  const local = `0${normalized.slice(2)}`;
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}
