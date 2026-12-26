import { ExternalLink, LogOut } from "lucide-react";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { adminCopy } from "@/app/admin/copy";
import { StoreSwitch } from "@/components/admin/store-switch";
import { ThemeButton } from "@/components/layout/theme-toggle";
import { Logo } from "@/components/ui/logo";
import { cn } from "@/lib/utils";
import type { AdminUser } from "@/server/auth/admin";
import { logoutAction } from "@/server/admin/actions";
import { getFreshSettings } from "@/server/settings";

const t = adminCopy.nav;

async function StoreStatus({ admin }: { admin: AdminUser }) {
  const { storeOpen, closedMessage } = await getFreshSettings();
  return <StoreSwitch open={storeOpen} owner={admin.role === "owner"} closedMessage={closedMessage.id} />;
}

/** Header + page frame for logged-in admin pages. */
export function AdminShell({
  admin,
  current,
  children,
}: {
  admin: AdminUser;
  current:
    | "dashboard"
    | "orders"
    | "reviews"
    | "content"
    | "payments"
    | "gamepasses"
    | "limiteds"
    | "shop"
    | "autoDelivery"
    | "settings";
  children: ReactNode;
}) {
  return (
    <>
      <header className="sticky top-0 z-20 border-b border-brand-100 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-[120rem] flex-wrap items-center gap-x-3 px-4 pt-1 sm:px-6 lg:h-16 lg:flex-nowrap lg:pt-0">
          {/* Both sides take the same width from lg, so the list sits in the middle of the page. */}
          <div className="flex shrink-0 lg:flex-1">
            <Link
              href="/admin"
              className="flex min-h-11 shrink-0 items-center gap-2 rounded-xl focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none"
            >
              <Logo eager height={32} />
              <span className="hidden rounded-full bg-ink-900 px-2 py-0.5 text-[11px] font-bold tracking-wider text-white uppercase sm:inline">
                Admin
              </span>
            </Link>
          </div>
          <nav
            aria-label="Admin"
            className="order-last -mx-2 no-scrollbar flex w-full min-w-0 justify-center-safe gap-0.5 overflow-x-auto pb-1 lg:order-none lg:mx-0 lg:w-auto lg:gap-0.5 lg:pb-0"
          >
            {(
              [
                ["dashboard", "/admin/dashboard", t.dashboard],
                ["orders", "/admin", t.orders],
                ["reviews", "/admin/reviews", t.reviews],
                ["content", "/admin/content", t.content],
                ["payments", "/admin/payments", t.payments],
                ["gamepasses", "/admin/gamepasses", t.gamepasses],
                ["limiteds", "/admin/limited", t.limiteds],
                ["shop", "/admin/shop", t.shop],
                ["autoDelivery", "/admin/delivery", t.autoDelivery],
                ["settings", "/admin/settings", t.settings],
              ] as const
            ).map(([key, href, label]) => (
              <Link
                key={key}
                href={href}
                aria-current={current === key ? "page" : undefined}
                className={cn(
                  "inline-flex h-11 shrink-0 items-center rounded-xl px-2.5 text-sm font-semibold transition-colors sm:px-3 lg:px-2",
                  current === key ? "bg-brand-100 text-ink-900" : "text-ink-500 hover:bg-brand-50 hover:text-ink-900",
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex shrink-0 items-center justify-end gap-1 lg:flex-1">
            <Suspense fallback={null}>
              <StoreStatus admin={admin} />
            </Suspense>
            <ThemeButton labels={adminCopy.theme} className="size-11 bg-transparent" />
            <a
              href="/id"
              target="_blank"
              rel="noopener"
              className="hidden h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm text-ink-500 hover:bg-brand-50 hover:text-ink-900 md:inline-flex lg:hidden min-[120rem]:inline-flex"
            >
              {t.site}
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
            <span className="hidden max-w-40 truncate px-2 text-sm text-ink-500 sm:inline lg:hidden min-[120rem]:inline" title={admin.email}>
              {admin.name}
            </span>
            <form action={logoutAction}>
              <button
                type="submit"
                className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors hover:bg-blush-50 hover:text-blush-800 active:scale-[0.97]"
              >
                <LogOut className="size-4" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">{t.logout}</span>
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </>
  );
}
