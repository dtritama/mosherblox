"use client";

import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Trash2 } from "lucide-react";
import Image from "next/image";

import { EditButton, useContentEdit } from "@/components/content-edit/edit-mode";
import { Container } from "@/components/ui/container";
import { useI18n } from "@/i18n/i18n-provider";
import { resolveBannerImage } from "@/lib/banners";
import { CONTENT_LIMITS, type BannerContent } from "@/lib/site-content";
import { cn } from "@/lib/utils";

const IMAGE_TYPES = "image/jpeg,image/png,image/webp";

/**
 * Banners in the visual editor: every banner (hidden ones dimmed) one under the other, at the
 * carousel's width and 71:25 frame, with buttons to replace, hide, move and remove, and a tile to add one.
 * Description and link are edited in the editor's side panel (click a banner).
 */
export function BannerEditStrip({ banners }: { banners: readonly BannerContent[] }) {
  const { locale } = useI18n();
  const edit = useContentEdit();
  const can = !edit.readOnly;

  return (
    <section aria-label="Banner" className="relative pt-2 pb-8 lg:pb-12">
      <Container className="grid gap-4">
        {banners.map((banner, index) => {
          const image = resolveBannerImage(banner.image);
          const selected = edit.selected?.kind === "banner" && edit.selected.index === index;
          return (
            <div
              key={banner.id}
              data-mb-edit-ui=""
              onClick={() => edit.send({ type: "select", target: { kind: "banner", index } })}
              className={cn(
                "relative cursor-pointer rounded-[1.6rem] outline-2 outline-offset-4 transition-[outline-color]",
                selected ? "outline-blush-400" : "outline-transparent hover:outline-brand-500",
              )}
            >
              <div className={cn("transition-opacity", !banner.visible && "opacity-40")}>
                {image ? (
                  <Image
                    src={image}
                    alt={banner.alt[locale] || banner.alt.id}
                    {...(typeof image === "string" ? { width: 2130, height: 750 } : {})}
                    sizes="(min-width: 1280px) 1216px, 100vw"
                    className="aspect-[71/25] h-auto w-full rounded-[1.5rem] border border-brand-100 bg-brand-50 object-cover object-center shadow-xl shadow-brand-900/10 sm:rounded-[1.75rem]"
                  />
                ) : (
                  <div className="grid aspect-[71/25] place-items-center rounded-[1.5rem] border border-dashed border-blush-300 bg-blush-50 text-sm text-blush-800">
                    Gambar tidak ditemukan
                  </div>
                )}
              </div>
              {!banner.visible ? (
                <span className="absolute top-3 left-3 rounded-full bg-coal px-3 py-1 text-xs font-semibold text-snow">
                  Disembunyikan
                </span>
              ) : null}
              {can ? (
                <div className="absolute top-3 right-3 flex flex-wrap justify-end gap-1">
                  <FileButton label="Ganti gambar" onPick={(file) => edit.send({ type: "bannerFile", index, file })} />
                  <EditButton
                    label={banner.visible ? "Sembunyikan" : "Tampilkan"}
                    onClick={() => edit.send({ type: "banner", op: "toggle", index })}
                  >
                    {banner.visible ? (
                      <EyeOff className="size-4" aria-hidden="true" />
                    ) : (
                      <Eye className="size-4" aria-hidden="true" />
                    )}
                  </EditButton>
                  <EditButton label="Naikkan" onClick={() => edit.send({ type: "banner", op: "up", index })}>
                    <ArrowUp className="size-4" aria-hidden="true" />
                  </EditButton>
                  <EditButton label="Turunkan" onClick={() => edit.send({ type: "banner", op: "down", index })}>
                    <ArrowDown className="size-4" aria-hidden="true" />
                  </EditButton>
                  <EditButton
                    tone="danger"
                    label="Hapus banner"
                    onClick={() => edit.send({ type: "banner", op: "remove", index })}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </EditButton>
                </div>
              ) : null}
            </div>
          );
        })}
        {can && banners.length < CONTENT_LIMITS.banners ? (
          <label
            data-mb-edit-ui=""
            className="flex aspect-[71/12] cursor-pointer items-center justify-center gap-2 rounded-[1.5rem] border-2 border-dashed border-brand-200 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50 has-focus-visible:ring-2 has-focus-visible:ring-brand-400"
          >
            <ImagePlus className="size-5" aria-hidden="true" />
            Tambah banner
            <input
              type="file"
              accept={IMAGE_TYPES}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) edit.send({ type: "bannerFile", index: null, file });
              }}
            />
          </label>
        ) : null}
      </Container>
    </section>
  );
}

function FileButton({ label, onPick }: { label: string; onPick: (file: File) => void }) {
  return (
    <label
      data-mb-edit-ui=""
      title={label}
      onClick={(event) => event.stopPropagation()}
      className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg border border-brand-200 bg-white text-ink-700 shadow-sm transition-colors hover:bg-brand-50 hover:text-ink-900 has-focus-visible:ring-2 has-focus-visible:ring-brand-400"
    >
      <ImagePlus className="size-4" aria-hidden="true" />
      <span className="sr-only">{label}</span>
      <input
        type="file"
        accept={IMAGE_TYPES}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onPick(file);
        }}
      />
    </label>
  );
}
