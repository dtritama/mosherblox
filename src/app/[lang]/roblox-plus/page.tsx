import type { Metadata } from "next";
import { Suspense } from "react";

import { PlusPanel } from "@/components/plus/plus-panel";
import { getI18n } from "@/i18n/get-dictionary";
import { localeAlternates } from "@/i18n/metadata";

export async function generateMetadata(): Promise<Metadata> {
  const { locale, dict } = await getI18n();
  return {
    title: dict.plus.metaTitle,
    description: dict.plus.metaDescription,
    alternates: localeAlternates(locale, "/roblox-plus"),
  };
}

export default function RobloxPlusPage() {
  return (
    <div className="relative isolate overflow-clip pt-24 pb-14 lg:pt-32 lg:pb-20">
      <div aria-hidden="true" className="absolute inset-x-0 top-0 -z-10 h-[38rem]">
        <div className="absolute inset-0 bg-grid mask-[radial-gradient(ellipse_at_top,black_30%,transparent_75%)]" />
        <div className="absolute -top-32 -right-24 size-[30rem] rounded-full bg-brand-200/40 blur-3xl dark:bg-brand-200/70 dark:opacity-30" />
        <div className="absolute top-10 -left-40 size-[24rem] rounded-full bg-blush-100/40 blur-3xl dark:bg-blush-100/70 dark:opacity-30" />
      </div>
      {/* The panel reads ?option= (a plan picked in the shop or a flash deal): needs a Suspense boundary. */}
      <Suspense fallback={<div className="mx-auto h-[40rem] max-w-7xl animate-pulse rounded-[2rem] bg-brand-50" />}>
        <PlusPanel />
      </Suspense>
    </div>
  );
}
