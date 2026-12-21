"use client";

import { useContentEdit } from "@/components/content-edit/edit-mode";
import { Hero } from "@/components/sections/hero";
import { HeroPendulum } from "@/components/sections/hero-pendulum";
import type { RecentDeliveries } from "@/lib/recent-deliveries";
import type { HeroDesign } from "@/lib/site-content";

/** The hero design chosen in /admin/content; the visual editor shows the unsaved choice. */
export function HomeHero({ design, deliveries }: { design: HeroDesign; deliveries: RecentDeliveries }) {
  const { content } = useContentEdit();
  return (content?.hero ?? design) === "cards" ? (
    <Hero deliveries={deliveries} />
  ) : (
    <HeroPendulum deliveries={deliveries} />
  );
}
