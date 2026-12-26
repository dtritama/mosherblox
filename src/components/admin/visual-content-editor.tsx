"use client";

import { Eye, EyeOff, ImagePlus, Laptop, MousePointerClick, RotateCcw, Smartphone, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";

import { adminCopy } from "@/app/admin/copy";
import { HeroDesignPicker } from "@/components/admin/hero-design-picker";
import { Button } from "@/components/ui/button";
import { SelectMenu } from "@/components/ui/select-menu";
import { orderConfig } from "@/data/orders";
import { locales, type Locale, type LocalizedText } from "@/i18n/config";
import { interpolate } from "@/i18n/format";
import { resolveBannerImage } from "@/lib/banners";
import {
  EDIT_SOURCE,
  FAQ_PATH,
  isEditMessage,
  type EditTarget,
  type ToEditor,
  type ToPreview,
} from "@/lib/content-edit";
import {
  CONTENT_LIMITS,
  isTextPath,
  parseBanners,
  parseContact,
  parseFaq,
  TEXT_GROUPS,
  type BannerContent,
  type ContactContent,
  type FaqItemContent,
  type HeroDesign,
  type SiteContent,
  type TextContent,
} from "@/lib/site-content";
import { cn } from "@/lib/utils";
import { saveContentAction, uploadBannerAction, type ContentState } from "@/server/admin/content-actions";

const t = adminCopy.content;
const v = adminCopy.content.visual;
const inputClass =
  "w-full min-w-0 rounded-xl border-2 border-brand-100 bg-white px-3 py-2.5 text-sm text-ink-900 outline-none placeholder:text-ink-500 focus:border-brand-500 disabled:bg-brand-50/60";

/** Every part filled in (defaults included), so the preview and the side panel never guess. */
interface Draft {
  hero: HeroDesign;
  banners: BannerContent[];
  contact: ContactContent;
  faq: FaqItemContent[];
  texts: TextContent;
}

type Field = keyof Draft;
const FIELDS: Field[] = ["hero", "banners", "contact", "faq", "texts"];
const DEVICES = { phone: 390, desktop: 1440 } as const;
type Device = keyof typeof DEVICES;

/** Store pages the preview can show; each is a path after the locale. */
const PAGES = {
  home: "",
  robux: "/robux",
  plus: "/roblox-plus",
  gamepass: "/gamepass",
  gamepassGame: "/gamepass/",
  limited: "/limited",
  limitedSteps: "/limited?item=preview",
  checkOrder: "/check-order",
} as const;
type Page = keyof typeof PAGES;

const LABELS = new Map(
  TEXT_GROUPS.flatMap((group) => group.fields.map((field) => [field.path, { group: group.title, ...field }] as const)),
);

const move = <T,>(list: T[], from: number, to: number) => {
  if (to < 0 || to >= list.length) return list;
  const copy = [...list];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
};

const NARROW = "(max-width: 1023px)";
const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const isNarrow = () => window.matchMedia(NARROW).matches;

const newId = () => `banner-${crypto.randomUUID().slice(0, 8)}`;

/**
 * /admin/content, visual mode: a real store page in an iframe (edit mode), the owner types into it.
 * This component keeps the draft, mirrors it into the preview, shows the selected item's details in
 * both languages and saves only the parts that changed, with the same actions and checks as the form.
 */
export function VisualContentEditor({
  initial,
  defaultTexts,
  gameSlug,
  owner,
}: {
  initial: Draft;
  defaultTexts: Record<string, LocalizedText>;
  /** A game to show the "inside a game" page with; undefined = no games. */
  gameSlug: string | undefined;
  owner: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [locale, setLocale] = useState<Locale>("id");
  const [page, setPage] = useState<Page>("home");
  const pageId = useId();
  // Until chosen: phone size on a phone or small tablet (the desktop preview would be too small to read).
  const [chosenDevice, setDevice] = useState<Device | null>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const device: Device = chosenDevice ?? (narrow ? "phone" : "desktop");
  const [selected, setSelected] = useState<EditTarget | null>(null);
  const [ready, setReady] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  // Latest draft for handlers that confirm or select first (never inside a state updater).
  const draftRef = useRef(draft);
  useLayoutEffect(() => {
    draftRef.current = draft;
  });

  const changed = FIELDS.filter((field) => JSON.stringify(draft[field]) !== JSON.stringify(saved[field]));
  const dirty = changed.length > 0;

  // ------------------------------------------------------------------ draft updates
  const setText = useCallback((path: string, lang: Locale, value: string) => {
    const text = value.replace(/\s+/g, " ").slice(0, CONTENT_LIMITS.text);
    setDraft((current) => {
      const faq = FAQ_PATH.exec(path);
      if (faq) {
        const [, index, part] = faq as unknown as [string, string, "question" | "answer"];
        const max = part === "question" ? CONTENT_LIMITS.question : CONTENT_LIMITS.answer;
        return {
          ...current,
          faq: current.faq.map((item, i) =>
            i === Number(index)
              ? { ...item, [part]: { ...item[part], [lang]: value.replace(/\s+/g, " ").slice(0, max) } }
              : item,
          ),
        };
      }
      if (!isTextPath(path)) return current;
      const entry = { ...current.texts[path] };
      if (text.trim()) entry[lang] = text;
      else delete entry[lang];
      const texts = { ...current.texts };
      if (Object.keys(entry).length > 0) texts[path] = entry;
      else delete texts[path];
      return { ...current, texts };
    });
  }, []);

  const uploadBanner = useCallback(async (index: number | null, file: File) => {
    setMessage(null);
    if (file.size > orderConfig.proofMaxBytes || !(orderConfig.proofTypes as readonly string[]).includes(file.type)) {
      setMessage({ tone: "error", text: t.errors.badImage });
      return;
    }
    setUploading(true);
    const formData = new FormData();
    formData.set("image", file);
    const result = await uploadBannerAction(formData).catch((): ContentState & { file?: string } => ({
      error: "unavailable",
    }));
    setUploading(false);
    if (!result.ok || !result.file) {
      setMessage({ tone: "error", text: t.errors[result.error ?? "unavailable"] });
      return;
    }
    const image = result.file;
    if (index === null) {
      const current = draftRef.current;
      if (current.banners.length >= CONTENT_LIMITS.banners) return;
      const banners = [
        ...current.banners,
        { id: newId(), image, alt: { id: v.newBannerAlt, en: "" }, href: "", visible: true },
      ];
      setDraft({ ...current, banners });
      setSelected({ kind: "banner", index: banners.length - 1 });
      return;
    }
    setDraft((current) => ({
      ...current,
      banners: current.banners.map((b, i) => (i === index ? { ...b, image } : b)),
    }));
  }, []);

  const listOp = useCallback((kind: "faq" | "banner", op: string, index: number) => {
    const current = draftRef.current;
    const step = op === "up" ? -1 : 1;
    if (kind === "faq") {
      if (op === "add") {
        if (current.faq.length >= CONTENT_LIMITS.faqItems) return;
        const faq = [...current.faq, { question: { id: v.newQuestion, en: "" }, answer: { id: v.newAnswer, en: "" } }];
        setDraft({ ...current, faq });
        setSelected({ kind: "faq", index: faq.length - 1 });
      } else if (op === "remove") {
        if (!window.confirm(v.confirmRemoveQuestion)) return;
        setDraft({ ...current, faq: current.faq.filter((_, i) => i !== index) });
        setSelected(null);
      } else {
        setDraft({ ...current, faq: move(current.faq, index, index + step) });
        setSelected({ kind: "faq", index: Math.min(Math.max(index + step, 0), current.faq.length - 1) });
      }
      return;
    }
    if (op === "remove") {
      if (!window.confirm(v.confirmRemoveBanner)) return;
      setDraft({ ...current, banners: current.banners.filter((_, i) => i !== index) });
      setSelected(null);
    } else if (op === "toggle") {
      setDraft({
        ...current,
        banners: current.banners.map((b, i) => (i === index ? { ...b, visible: !b.visible } : b)),
      });
    } else {
      setDraft({ ...current, banners: move(current.banners, index, index + step) });
      setSelected({ kind: "banner", index: Math.min(Math.max(index + step, 0), current.banners.length - 1) });
    }
  }, []);

  // ------------------------------------------------------------------ preview link
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      if (!isEditMessage(event.data)) return;
      const data = event.data as ToEditor;
      if (data.type === "ready") return setReady(true);
      if (data.type === "select") return setSelected(data.target);
      if (!owner) return;
      if (data.type === "text") return setText(data.path, locale, data.value);
      if (data.type === "faq") return listOp("faq", data.op, data.index);
      if (data.type === "banner") return listOp("banner", data.op, data.index);
      if (data.type === "bannerFile" && data.file instanceof File) void uploadBanner(data.index, data.file);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [locale, owner, setText, listOp, uploadBanner]);

  useEffect(() => {
    if (!ready) return;
    const content: SiteContent = { ...draft };
    const payload: ToPreview = { source: EDIT_SOURCE, type: "content", content, readOnly: !owner, selected };
    frameRef.current?.contentWindow?.postMessage(payload, window.location.origin);
  }, [draft, selected, ready, owner]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ------------------------------------------------------------------ save
  const errorFor = (field: Field, error: NonNullable<ContentState["error"]>, index?: number) => {
    const name = field === "banners" ? t.banners.name : field === "faq" ? t.faq.name : "";
    if (index !== undefined) setSelected({ kind: field === "banners" ? "banner" : "faq", index });
    return (index !== undefined && name ? interpolate(t.at, { name, number: index + 1 }) : "") + t.errors[error];
  };

  const save = () => {
    setMessage(null);
    // Check everything first with the server's own rules, so nothing is half saved.
    const checks = {
      banners: parseBanners(draft.banners),
      contact: parseContact(draft.contact),
      faq: parseFaq(draft.faq),
    };
    for (const field of ["banners", "contact", "faq"] as const) {
      const result = checks[field];
      if (changed.includes(field) && !result.ok) {
        setMessage({ tone: "error", text: errorFor(field, result.error, result.index) });
        return;
      }
    }
    startTransition(async () => {
      const done: Field[] = [];
      for (const field of changed) {
        const result = await saveContentAction(field, draft[field]).catch((): ContentState => ({
          error: "unavailable",
        }));
        if (!result.ok) {
          setSaved((current) => ({ ...current, ...Object.fromEntries(done.map((f) => [f, draft[f]])) }));
          setMessage({ tone: "error", text: errorFor(field, result.error ?? "invalid", result.index) });
          return;
        }
        done.push(field);
      }
      setSaved(draft);
      setMessage({ tone: "ok", text: t.saved });
    });
  };

  const discard = () => {
    setDraft(saved);
    setSelected(null);
    setMessage(null);
  };

  return (
    <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="w-60 max-sm:w-full">
            <label id={`${pageId}-label`} htmlFor={pageId} className="sr-only">
              {v.page}
            </label>
            <SelectMenu
              id={pageId}
              labelId={`${pageId}-label`}
              value={page}
              options={(Object.keys(PAGES) as Page[])
                .filter((value) => value !== "gamepassGame" || gameSlug)
                .map((value) => ({ value, label: v.pages[value] }))}
              // The draft stays: changes on several pages are saved together.
              onChange={(next) => {
                if (next === page) return;
                setReady(false);
                setSelected(null);
                setPage(next);
              }}
            />
          </div>
          <Segmented
            label={v.language}
            value={locale}
            options={locales.map((code) => ({ value: code, label: code.toUpperCase(), title: t.languages[code] }))}
            onChange={(next) => {
              if (next === locale) return;
              setReady(false);
              setLocale(next);
            }}
          />
          <Segmented
            label={v.device}
            value={device}
            options={[
              { value: "phone", label: <Smartphone className="size-4" aria-hidden="true" />, title: v.phone },
              { value: "desktop", label: <Laptop className="size-4" aria-hidden="true" />, title: v.desktop },
            ]}
            onChange={setDevice}
          />
          <p className="min-w-0 flex-1 text-xs text-ink-500 max-sm:basis-full">{owner ? v.hint : v.readOnlyHint}</p>
        </div>
        <Preview
          frameRef={frameRef}
          src={`/${locale}${PAGES[page]}${page === "gamepassGame" ? gameSlug : ""}`}
          title={`${v.previewTitle}: ${v.pages[page]}`}
          device={device}
          ready={ready}
        />
      </div>

      <aside className="grid content-start gap-4 lg:sticky lg:top-20 lg:max-h-[calc(100svh-6rem)] lg:overflow-y-auto">
        {page === "home" ? (
          <Panel title={t.hero.title}>
            <HeroDesignPicker
              value={draft.hero}
              disabled={!owner}
              onChange={(hero) => {
                setDraft((current) => ({ ...current, hero }));
                frameRef.current?.contentWindow?.scrollTo({ top: 0 });
              }}
            />
          </Panel>
        ) : null}
        <Inspector
          draft={draft}
          selected={selected}
          defaultTexts={defaultTexts}
          owner={owner}
          uploading={uploading}
          onText={setText}
          onBanner={(index, patch) =>
            setDraft((current) => ({
              ...current,
              banners: current.banners.map((b, i) => (i === index ? { ...b, ...patch } : b)),
            }))
          }
          onBannerFile={(index, file) => void uploadBanner(index, file)}
          onListOp={listOp}
          onResetText={(path) =>
            setDraft((current) => {
              const texts = { ...current.texts };
              delete texts[path];
              return { ...current, texts };
            })
          }
        />
        <ContactPanel
          contact={draft.contact}
          owner={owner}
          onChange={(contact) => setDraft((current) => ({ ...current, contact }))}
        />
      </aside>

      {owner && (dirty || message || uploading) ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-3 rounded-2xl border border-brand-200 bg-white/95 p-3 shadow-lg backdrop-blur sm:p-4 lg:col-span-2">
          <p
            role="status"
            className={cn(
              "min-w-0 flex-1 text-sm",
              message?.tone === "error" ? "font-medium text-blush-700" : message ? "text-brand-700" : "text-ink-700",
            )}
          >
            {uploading ? t.banners.uploading : message && !(message.tone === "ok" && dirty) ? message.text : t.unsaved}
          </p>
          {dirty ? (
            <div className="flex gap-2 max-sm:w-full">
              <Button variant="outline" onClick={discard} disabled={pending} className="max-sm:flex-1">
                {v.discard}
              </Button>
              <Button onClick={save} disabled={pending || uploading} className="max-sm:flex-1">
                {pending ? t.saving : t.save}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------ */

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: React.ReactNode; title: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-xl border border-brand-100 bg-white p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-label={option.title}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "grid h-9 min-w-10 place-items-center rounded-lg px-3 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none",
            value === option.value ? "bg-brand-400 text-coal" : "text-ink-500 hover:bg-brand-50 hover:text-ink-900",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The store page at phone or desktop width, scaled down to fit the space. */
function Preview({
  frameRef,
  src,
  title,
  device,
  ready,
}: {
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  src: string;
  title: string;
  device: Device;
  ready: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setBox({ width: entry.contentRect.width, height: entry.contentRect.height }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const width = DEVICES[device];
  const scale = box.width > 0 ? Math.min(1, box.width / width) : 1;

  return (
    <div
      ref={boxRef}
      className="relative h-[calc(100svh-13rem)] min-h-[32rem] overflow-hidden rounded-[1.75rem] border border-brand-100 bg-brand-50/60"
    >
      <iframe
        ref={frameRef}
        // A new frame per page and language; the editor sends its draft once the page says it is ready.
        key={src}
        src={src}
        title={title}
        style={{
          width,
          height: box.height / scale,
          transform: `scale(${scale})`,
          left: Math.max(0, (box.width - width * scale) / 2),
        }}
        className={cn(
          "absolute top-0 origin-top-left border-0 bg-white transition-opacity",
          device === "phone" && "border-x border-brand-100",
          ready ? "opacity-100" : "opacity-40",
        )}
      />
      {!ready ? (
        <p className="pointer-events-none absolute inset-x-0 top-6 text-center text-sm font-medium text-ink-500">
          {v.loading}
        </p>
      ) : null}
    </div>
  );
}

function Panel({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-[1.75rem] border border-brand-100 bg-white p-4">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h2 className="text-sm font-bold text-ink-900">{title}</h2>
        {action}
      </div>
      <div className="grid gap-3">{children}</div>
    </section>
  );
}

function TextInput({
  label,
  value,
  placeholder,
  onChange,
  disabled,
  multiline,
  lang,
  max,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  multiline?: boolean;
  lang?: string;
  max: number;
}) {
  const id = useId();
  const props = {
    id,
    lang,
    value,
    placeholder,
    disabled,
    maxLength: max,
    className: inputClass,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-ink-700">
        {label}
      </label>
      {multiline ? <textarea {...props} rows={3} /> : <input {...props} type="text" />}
    </div>
  );
}

function Inspector({
  draft,
  selected,
  defaultTexts,
  owner,
  uploading,
  onText,
  onBanner,
  onBannerFile,
  onListOp,
  onResetText,
}: {
  draft: Draft;
  selected: EditTarget | null;
  defaultTexts: Record<string, LocalizedText>;
  owner: boolean;
  uploading: boolean;
  onText: (path: string, locale: Locale, value: string) => void;
  onBanner: (index: number, patch: Partial<BannerContent>) => void;
  onBannerFile: (index: number, file: File) => void;
  onListOp: (kind: "faq" | "banner", op: string, index: number) => void;
  onResetText: (path: string) => void;
}) {
  const faqMatch = selected?.kind === "text" ? FAQ_PATH.exec(selected.path) : null;
  const target: EditTarget | null = faqMatch ? { kind: "faq", index: Number(faqMatch[1]) } : selected;

  if (!target) {
    return (
      <Panel title={v.inspectorTitle}>
        <p className="flex gap-2 text-sm text-ink-500">
          <MousePointerClick className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden="true" />
          {v.nothingSelected}
        </p>
      </Panel>
    );
  }

  if (target.kind === "text") {
    const label = LABELS.get(target.path);
    const edited = draft.texts[target.path];
    const defaults = defaultTexts[target.path] ?? { id: "", en: "" };
    return (
      <Panel
        title={label ? `${label.group} · ${label.label}` : target.path}
        action={
          owner && edited ? (
            <button
              type="button"
              onClick={() => onResetText(target.path)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-ink-700 hover:bg-brand-50"
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              {v.resetText}
            </button>
          ) : null
        }
      >
        {locales.map((code) => (
          <TextInput
            key={code}
            label={t.languages[code]}
            lang={code}
            value={edited?.[code] ?? ""}
            placeholder={defaults[code]}
            disabled={!owner}
            multiline={label?.multiline}
            max={CONTENT_LIMITS.text}
            onChange={(value) => onText(target.path, code, value)}
          />
        ))}
        <p className="text-xs text-ink-500">{v.textHint}</p>
      </Panel>
    );
  }

  if (target.kind === "faq") {
    const item = draft.faq[target.index];
    if (!item) return null;
    return (
      <Panel
        title={interpolate(v.faqTitle, { number: target.index + 1 })}
        action={
          owner ? (
            <button
              type="button"
              aria-label={v.removeQuestion}
              title={v.removeQuestion}
              onClick={() => onListOp("faq", "remove", target.index)}
              className="grid size-8 place-items-center rounded-lg text-ink-500 hover:bg-blush-50 hover:text-blush-700"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </button>
          ) : null
        }
      >
        {(["question", "answer"] as const).map((part) =>
          locales.map((code) => (
            <TextInput
              key={`${part}-${code}`}
              label={`${part === "question" ? v.question : v.answer} · ${t.languages[code]}`}
              lang={code}
              value={item[part][code]}
              placeholder={code === "en" ? item[part].id : undefined}
              disabled={!owner}
              multiline={part === "answer"}
              max={part === "question" ? CONTENT_LIMITS.question : CONTENT_LIMITS.answer}
              onChange={(value) => onText(`faq.items.${target.index}.${part}`, code, value)}
            />
          )),
        )}
      </Panel>
    );
  }

  const banner = draft.banners[target.index];
  if (!banner) return null;
  const image = resolveBannerImage(banner.image);
  return (
    <Panel title={interpolate(v.bannerTitle, { number: target.index + 1 })}>
      {image ? (
        // Small admin preview of a built-in or uploaded banner.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={typeof image === "string" ? image : image.src}
          alt=""
          className={cn(
            "aspect-[71/25] w-full rounded-xl border border-brand-100 object-cover",
            !banner.visible && "opacity-40",
          )}
        />
      ) : null}
      {owner ? (
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-brand-200 px-3 text-xs font-semibold text-ink-900 hover:bg-brand-50 has-focus-visible:ring-2 has-focus-visible:ring-brand-400">
            <ImagePlus className="size-4" aria-hidden="true" />
            {uploading ? t.banners.uploading : t.banners.replace}
            <input
              type="file"
              accept={orderConfig.proofTypes.join(",")}
              className="sr-only"
              disabled={uploading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onBannerFile(target.index, file);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => onBanner(target.index, { visible: !banner.visible })}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-brand-200 px-3 text-xs font-semibold text-ink-900 hover:bg-brand-50"
          >
            {banner.visible ? (
              <EyeOff className="size-4" aria-hidden="true" />
            ) : (
              <Eye className="size-4" aria-hidden="true" />
            )}
            {banner.visible ? v.hide : v.show}
          </button>
          <button
            type="button"
            onClick={() => onListOp("banner", "remove", target.index)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-blush-200 px-3 text-xs font-semibold text-blush-800 hover:bg-blush-50"
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {v.removeBanner}
          </button>
        </div>
      ) : null}
      {locales.map((code) => (
        <TextInput
          key={code}
          label={`${t.banners.alt} · ${t.languages[code]}`}
          lang={code}
          value={banner.alt[code]}
          placeholder={code === "en" ? banner.alt.id : undefined}
          disabled={!owner}
          max={CONTENT_LIMITS.alt}
          onChange={(value) => onBanner(target.index, { alt: { ...banner.alt, [code]: value } })}
        />
      ))}
      <TextInput
        label={t.banners.link}
        value={banner.href}
        placeholder="#robux"
        disabled={!owner}
        max={CONTENT_LIMITS.href}
        onChange={(href) => onBanner(target.index, { href: href.trim() })}
      />
      <p className="text-xs text-ink-500">{t.banners.linkHint}</p>
    </Panel>
  );
}

function ContactPanel({
  contact,
  owner,
  onChange,
}: {
  contact: ContactContent;
  owner: boolean;
  onChange: (contact: ContactContent) => void;
}) {
  return (
    <Panel title={t.contact.title}>
      <TextInput
        label={t.contact.whatsapp}
        value={contact.whatsapp}
        disabled={!owner}
        max={30}
        onChange={(whatsapp) => onChange({ ...contact, whatsapp })}
      />
      <TextInput
        label={t.contact.discord}
        value={contact.discord}
        disabled={!owner}
        max={200}
        onChange={(discord) => onChange({ ...contact, discord })}
      />
      <TextInput
        label={t.contact.whatsappGroup}
        value={contact.whatsappGroup}
        disabled={!owner}
        max={200}
        onChange={(whatsappGroup) => onChange({ ...contact, whatsappGroup })}
      />
    </Panel>
  );
}
