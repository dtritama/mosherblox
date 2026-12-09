"use client";

import { createContext, useContext, type ReactNode } from "react";

import { defaultSettings, type SiteSettings } from "@/lib/settings";
import type { PaymentOption } from "@/lib/payment-methods";
import { gamepassGames as defaultGamepassGames, type GamepassGame } from "@/data/gamepasses";
import { defaultContact, type ContactContent } from "@/lib/site-content";
import { defaultShopProducts, type ShopProduct } from "@/lib/shop-catalog";
import type { PublicStats } from "@/server/stats";

/** The admin-editable values the shop's client components need (prices, QRIS). */
export type StoreSettings = Pick<SiteSettings, "robuxRates" | "qris" | "soldOut" | "robuxStock" | "storeOpen" | "closedMessage" | "plusPlans"> & {
  stats: PublicStats;
  contact: ContactContent;
  /** Transfer accounts offered next to the QRIS (names and logos only). */
  paymentOptions: PaymentOption[];
  /** Gamepass games + passes as the admin set them (/admin/gamepasses). */
  gamepassGames: readonly GamepassGame[];
  /** Shop products (items, gift cards) as the admin set them (/admin/shop). */
  shopProducts: readonly ShopProduct[];
};

const SettingsContext = createContext<StoreSettings>({
  robuxRates: defaultSettings.robuxRates,
  qris: defaultSettings.qris,
  soldOut: defaultSettings.soldOut,
  robuxStock: defaultSettings.robuxStock,
  storeOpen: defaultSettings.storeOpen,
  closedMessage: defaultSettings.closedMessage,
  plusPlans: defaultSettings.plusPlans,
  stats: { sendUsernameCompleted: null, robuxSold: null },
  contact: defaultContact,
  paymentOptions: [],
  gamepassGames: defaultGamepassGames,
  shopProducts: defaultShopProducts,
});

export function SettingsProvider({ value, children }: { value: StoreSettings; children: ReactNode }) {
  return <SettingsContext value={value}>{children}</SettingsContext>;
}

/** Current Robux rates and QRIS. Falls back to the src/data/* defaults outside the provider. */
export function useStoreSettings() {
  return useContext(SettingsContext);
}
