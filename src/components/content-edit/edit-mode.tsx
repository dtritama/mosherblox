"use client";

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { SettingsProvider, useStoreSettings } from "@/components/providers/settings-provider";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionaries/id";
import { I18nProvider, useI18n } from "@/i18n/i18n-provider";
import { EDIT_SOURCE, isEditMessage, type EditTarget, type ToEditor, type ToPreview } from "@/lib/content-edit";
import { applyContent, readText, type SiteContent } from "@/lib/site-content";
import { cn } from "@/lib/utils";

/**
 * Edit mode of the store page, used only when the page is shown inside the visual editor
 * (/admin/content, same origin). The editor sends its draft; texts, the FAQ and banners render from
 * it and send changes back. Nothing here saves: the admin page does that with the owner's session.
 * Outside that iframe this is a pass-through (no extra DOM, same texts).
 */

interface EditMode {
  editing: boolean;
  readOnly: boolean;
  content: SiteContent | null;
  selected: EditTarget | null;
  send: (message: DistributiveOmit<ToEditor, "source">) => void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const OFF: EditMode = { editing: false, readOnly: true, content: null, selected: null, send: () => {} };
const EditContext = createContext<EditMode>(OFF);

export const useContentEdit = () => use(EditContext);

const loadDictionary = (locale: Locale): Promise<Dictionary> =>
  locale === "en"
    ? import("@/i18n/dictionaries/en").then((module) => module.en)
    : import("@/i18n/dictionaries/id").then((module) => module.id);

/** True when this page is the preview inside /admin/content (same origin, so the parent is readable). */
function insideEditor() {
  if (typeof window === "undefined" || window.parent === window) return false;
  try {
    return (
      window.parent.location.origin === window.location.origin &&
      window.parent.location.pathname.startsWith("/admin/content")
    );
  } catch {
    return false;
  }
}

export function ContentEditMode({ children }: { children: ReactNode }) {
  const { locale, dict } = useI18n();
  const settings = useStoreSettings();
  const [base, setBase] = useState<Dictionary | null>(null);
  const [state, setState] = useState<Pick<ToPreview, "content" | "readOnly" | "selected"> | null>(null);

  const send = useCallback<EditMode["send"]>((message) => {
    window.parent.postMessage({ source: EDIT_SOURCE, ...message }, window.location.origin);
  }, []);

  useEffect(() => {
    if (!insideEditor()) return;
    let cancelled = false;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (!isEditMessage(event.data) || event.data.type !== "content") return;
      const { content, readOnly, selected } = event.data as ToPreview;
      setState({ content, readOnly, selected });
    };
    window.addEventListener("message", onMessage);
    // The built-in texts (without the saved edits): the draft is laid over them.
    void loadDictionary(locale).then((dictionary) => {
      if (cancelled) return;
      setBase(dictionary);
      send({ type: "ready", locale });
    });
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
    };
  }, [locale, send]);

  const editing = Boolean(base && state);

  // Links and buttons of the shop do nothing while editing (only the edit controls work).
  useEffect(() => {
    if (!editing) return;
    const block = (event: Event) => {
      const target = event.target as Element | null;
      // Edit buttons work normally (a file picker label needs its default action).
      if (target?.closest("[data-mb-edit-ui]")) return;
      // A text inside a link or button: place the caret, never follow the link.
      if (target?.closest("[data-mb-editable]")) return event.preventDefault();
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("click", block, true);
    document.addEventListener("submit", block, true);
    document.documentElement.dataset.contentEdit = "";
    return () => {
      document.removeEventListener("click", block, true);
      document.removeEventListener("submit", block, true);
      delete document.documentElement.dataset.contentEdit;
    };
  }, [editing]);

  const editedDict = useMemo(
    () => (base && state ? applyContent(base, state.content, locale) : dict),
    [base, state, dict, locale],
  );
  const editedSettings = useMemo(
    () => (state ? { ...settings, contact: state.content.contact } : settings),
    [state, settings],
  );
  const value = useMemo<EditMode>(
    () =>
      editing && state
        ? { editing: true, readOnly: state.readOnly, content: state.content, selected: state.selected, send }
        : OFF,
    [editing, state, send],
  );

  // Same tree with or without edit mode, so entering it never remounts the page.
  return (
    <EditContext value={value}>
      <I18nProvider locale={locale} dict={editedDict}>
        <SettingsProvider value={editedSettings}>{children}</SettingsProvider>
      </I18nProvider>
    </EditContext>
  );
}

const sameTarget = (a: EditTarget | null, b: EditTarget) =>
  a !== null &&
  a.kind === b.kind &&
  (a.kind === "text" ? a.path === (b as { path: string }).path : a.index === (b as { index: number }).index);

/**
 * A text the owner can change in /admin/content. Normally it is just the text (no extra element
 * unless `className` is given); in the visual editor it becomes a field you type into.
 */
export function EditableText({ path, className }: { path: string; className?: string }) {
  const { dict } = useI18n();
  const edit = useContentEdit();
  const text = readText(dict, path);
  if (!edit.editing) return className ? <span className={className}>{text}</span> : <>{text}</>;
  return <EditingText path={path} text={text} edit={edit} className={className} />;
}

function EditingText({
  path,
  text,
  edit,
  className,
}: {
  path: string;
  text: string;
  edit: EditMode;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const target: EditTarget = { kind: "text", path };
  const selected = sameTarget(edit.selected, target);

  // Uncontrolled while typing (React never rewrites what the caret is in); updated from the draft otherwise.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && document.activeElement !== element && element.textContent !== text) element.textContent = text;
  }, [text]);

  return (
    <span
      ref={ref}
      data-mb-editable=""
      contentEditable={edit.readOnly ? false : "plaintext-only"}
      suppressContentEditableWarning
      spellCheck={false}
      role={edit.readOnly ? undefined : "textbox"}
      tabIndex={edit.readOnly ? 0 : undefined}
      onFocus={() => edit.send({ type: "select", target })}
      onClick={() => edit.send({ type: "select", target })}
      onInput={(event) => edit.send({ type: "text", path, value: event.currentTarget.textContent ?? "" })}
      onKeyDown={(event) => {
        // One paragraph per text: Enter / Escape finish editing.
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => {
        // Show what will be saved (an empty text falls back to the built-in one).
        if (event.currentTarget.textContent !== text) event.currentTarget.textContent = text;
      }}
      className={cn(
        "cursor-text rounded-[0.3em] outline-2 outline-offset-2 outline-transparent transition-[outline-color] outline-dashed hover:outline-brand-500 focus:outline-brand-500 focus:outline-solid",
        selected && "outline-blush-400 outline-solid",
        className,
      )}
    />
  );
}

/** Small round buttons the editor shows on lists (FAQ, banners) in the preview. */
export function EditButton({
  label,
  onClick,
  children,
  tone = "default",
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  tone?: "default" | "danger";
}) {
  return (
    <button
      type="button"
      data-mb-edit-ui=""
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-lg border border-brand-200 bg-white text-ink-700 shadow-sm transition-colors focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none",
        tone === "danger"
          ? "hover:border-blush-300 hover:bg-blush-50 hover:text-blush-700"
          : "hover:bg-brand-50 hover:text-ink-900",
      )}
    >
      {children}
    </button>
  );
}
