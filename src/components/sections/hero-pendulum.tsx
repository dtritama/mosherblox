"use client";

import { m, useInView, useReducedMotion } from "motion/react";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { EditableText, useContentEdit } from "@/components/content-edit/edit-mode";
import { HeroBackdrop } from "@/components/sections/hero";
import { OrderTicker } from "@/components/sections/order-ticker";
import { Container } from "@/components/ui/container";
import { Logo } from "@/components/ui/logo";
import { useI18n } from "@/i18n/i18n-provider";
import type { RecentDeliveries } from "@/lib/recent-deliveries";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;
/** One full swing (left → right → left), in ms. */
const SWING = 6400;
/** Logo height at full size, in px. */
const LOGO_HEIGHT = 124;
const ANSWER_HIDDEN = { clipPath: "inset(0 100% 0 0)" } as const;

const headline =
  "mx-auto max-w-[8em] text-center text-[clamp(2rem,9.4vw,4rem)] leading-[0.98] font-extrabold tracking-tight text-balance uppercase lg:max-w-[11em] lg:text-[clamp(3rem,min(6.2vw,10svh),7rem)]";
/** What the swing is drawn from, in px inside the section. */
interface Stage {
  width: number;
  height: number;
  /** How far above the section the string is tied: a long string swings calmly. */
  above: number;
  /** tan(angle) at the end of a swing: the string has just passed the widest text. */
  reach: number;
}

/**
 * Home hero: the MOSHERBLOX logo hangs from a long string and swings across the screen. The string
 * wipes the text: right of it a question, left of it the answer (the shop's name). The real heading and description stand still underneath, so screen readers and
 * search engines never depend on the animation. Chosen in /admin/content (`content.hero`).
 */
export function HeroPendulum({ deliveries }: { deliveries: RecentDeliveries }) {
  const { dict } = useI18n();
  const { editing } = useContentEdit();
  const hero = dict.hero;
  const reduce = useReducedMotion();
  // Both Robux methods in one list, newest first. Real orders only: nothing completed yet = no line.
  const orders = useMemo(
    () =>
      [...deliveries["send-username"], ...deliveries.gamepass].sort((a, b) =>
        (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""),
      ),
    [deliveries],
  );

  const sectionRef = useRef<HTMLElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const stringRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  /** Position in the swing in radians: 0 = far left, π = far right. Only grows. */
  const phase = useRef(0);

  const inView = useInView(sectionRef);
  const [paused, setPaused] = useState(false);
  const [ready, setReady] = useState(false);

  /** Puts string, logo and both text layers where the current phase says. */
  const draw = useCallback(() => {
    const s = stage.current;
    if (!s || !questionRef.current || !answerRef.current || !stringRef.current || !logoRef.current) return;
    // A sine of a sine rests a little longer at both ends: time to read the text.
    const swing = Math.sin((Math.PI / 2) * -Math.cos(phase.current));
    const slope = s.reach * swing;
    const xAt = (y: number) => s.width / 2 + slope * (y + s.above);
    const top = `${xAt(0).toFixed(1)}px 0`;
    const bottom = `${xAt(s.height).toFixed(1)}px ${s.height}px`;
    questionRef.current.style.clipPath = `polygon(${top}, 100% 0, 100% 100%, ${bottom})`;
    answerRef.current.style.clipPath = `polygon(0 0, ${top}, ${bottom}, 0 100%)`;
    stringRef.current.style.transform = `rotate(${-Math.atan(slope)}rad)`;
    // The logo itself tips a little further than its string.
    logoRef.current.style.transform = `rotate(${(-7 * swing).toFixed(2)}deg)`;
  }, []);

  // Measure the texts and tie the string; again on resize, font load and edited texts.
  useEffect(() => {
    const section = sectionRef.current;
    if (editing || !section) return;
    const measure = () => {
      const box = section.getBoundingClientRect();
      const string = stringRef.current;
      const logo = logoRef.current;
      if (!string || !logo || box.width === 0) return;
      let half = 0;
      let textTop = box.height;
      let textBottom = 0;
      // Real line widths: the boxes themselves are as wide as the longest allowed line.
      for (const element of section.querySelectorAll("[data-swing-text]")) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const rect = range.getBoundingClientRect();
        half = Math.max(half, rect.width / 2);
        textTop = Math.min(textTop, rect.top - box.top);
        textBottom = Math.max(textBottom, rect.bottom - box.top);
      }
      const above = box.height * (box.width < 640 ? 1.9 : 1);
      // The logo hangs between the big text and the heading below: smaller when there is little room.
      const copy = section.querySelector("#hero-title")?.getBoundingClientRect();
      const room = Math.max(0, (copy ? copy.top - box.top : box.height) - textBottom);
      const gap = Math.min(box.height * 0.06, room * 0.25);
      const scale = Math.min(box.width < 640 ? 0.5 : 1, (room - gap - 20) / LOGO_HEIGHT);
      string.style.setProperty("--logo-scale", String(Math.max(0.3, scale)));
      const length = above + textBottom + gap;
      string.style.top = `${-above}px`;
      string.style.height = `${length}px`;
      stage.current = {
        width: box.width,
        height: box.height,
        above,
        reach: (half + 8) / (textTop + above),
      };
      if (reduce) phase.current = Math.PI; // At rest on the right: the answer is readable.
      draw();
      setReady(true);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    void document.fonts.ready.then(measure);
    return () => observer.disconnect();
  }, [draw, editing, reduce, hero.question, hero.answer]);

  const running = ready && inView && !paused && !reduce && !editing;
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      // Capped, so a tab coming back doesn't make the logo jump.
      phase.current += (Math.min(now - last, 50) / SWING) * Math.PI * 2;
      last = now;
      draw();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [running, draw]);

  return (
    <section
      ref={sectionRef}
      id="home"
      aria-labelledby="hero-title"
      className="relative isolate flex min-h-[max(100svh,38rem)] flex-col justify-end overflow-hidden pt-24 pb-10 lg:pb-14"
    >
      <HeroBackdrop />

      {editing ? (
        // Visual editor: every text stands still and can be typed into; the logo just hangs there.
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-[18%] h-[16%] w-0.5 bg-coal lg:right-[14%] lg:h-[30%] dark:bg-ink-300"
          >
            <div className="absolute top-full left-1/2 flex w-max origin-top -translate-x-1/2 scale-50 flex-col items-center drop-shadow-[0_18px_16px_rgb(26_35_18/0.35)] lg:scale-100">
              <Logo height={LOGO_HEIGHT} />
            </div>
          </div>
          <div className="my-auto grid gap-4 py-8 text-center text-3xl font-extrabold text-ink-900 uppercase sm:text-5xl">
            <p>
              <EditableText path="hero.question" />
            </p>
            <p>
              <span className="text-highlight">
                <EditableText path="hero.answer" />
              </span>
            </p>
          </div>
        </>
      ) : (
        <div aria-hidden="true" className="absolute inset-0 select-none">
          <div ref={questionRef} className="absolute inset-0 text-ink-900">
            <div className="absolute inset-x-4 top-[40%] -translate-y-1/2 [@media(max-height:760px)]:top-[37%]">
              <p data-swing-text="" className={headline}>
                {hero.question}
              </p>
            </div>
          </div>
          <div ref={answerRef} style={ANSWER_HIDDEN} className="absolute inset-0">
            <div className="absolute inset-x-4 top-[40%] -translate-y-1/2 [@media(max-height:760px)]:top-[37%]">
              <p data-swing-text="" className={cn(headline, "lg:text-[clamp(4.5rem,min(8vw,15svh),9rem)]")}>
                <span className="text-highlight">{hero.answer}</span>
              </p>
            </div>
          </div>

          <m.div
            initial={{ y: "-60%", opacity: 0 }}
            animate={ready ? { y: 0, opacity: 1 } : undefined}
            transition={{ duration: 0.9, ease: EASE }}
            className="pointer-events-none absolute inset-0"
          >
            <div
              ref={stringRef}
              className="absolute left-1/2 -ml-px w-0.5 origin-top bg-coal will-change-transform dark:bg-ink-300"
            >
              <div ref={logoRef} className="absolute top-full left-1/2 w-0 origin-top will-change-transform">
                <div className="-mt-1 flex w-max -translate-x-1/2 flex-col items-center drop-shadow-[0_18px_16px_rgb(26_35_18/0.35)]">
                  <span className="-mb-1.5 size-4 rounded-full border-[3px] border-coal dark:border-ink-300" />
                  <Logo height={LOGO_HEIGHT} className="origin-top scale-(--logo-scale)" />
                </div>
              </div>
            </div>
          </m.div>
        </div>
      )}

      <Container className="relative text-center">
        <h1 id="hero-title" className="text-lg font-bold text-balance text-ink-900 sm:text-xl">
          <EditableText path="hero.headline" /> <EditableText path="hero.highlight" />
        </h1>
        <p className="mx-auto mt-2 max-w-2xl text-sm text-pretty text-ink-500 sm:text-base">
          <EditableText path="hero.description" />
        </p>
        <div className="mt-4 flex items-center justify-center gap-1">
          <OrderTicker orders={orders} running={running} />
          {editing ? null : (
            <button
              type="button"
              aria-label={paused ? hero.play : hero.pause}
              onClick={() => setPaused((value) => !value)}
              className="grid size-11 shrink-0 place-items-center rounded-full text-ink-700 transition-colors hover:bg-brand-100 motion-reduce:hidden lg:absolute lg:right-8 lg:bottom-0"
            >
              {paused ? (
                <Play className="size-4" aria-hidden="true" />
              ) : (
                <Pause className="size-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </Container>
    </section>
  );
}
