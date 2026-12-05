"use client";

import { useEffect, useRef } from "react";

/**
 * Seasonal falling snow over the store pages (switched on in /admin/settings). A mix like a real
 * snowfall: six-armed crystal flakes of different sizes that slowly spin, a few big soft ones (out
 * of focus, "near the camera"); no round dots (client request). One canvas fixed over the
 * content, under the navbar, back-to-top and dialogs; it never takes clicks and is hidden from
 * screen readers. White in dark mode, icy blue in light mode (white wouldn't show on white).
 * Nothing moves for visitors who ask for reduced motion; it pauses while the tab is hidden.
 *
 * Every shape is drawn once into a small sprite (per theme colour) and then only copied each
 * frame, so it stays light on phones.
 */

type Kind = "crystal" | "soft";

interface Flake {
  kind: Kind;
  /** Crystal sprite variant (0–2). */
  shape: number;
  x: number;
  y: number;
  /** Drawn size in px (diameter). */
  size: number;
  speed: number;
  drift: number;
  phase: number;
  angle: number;
  spin: number;
  alpha: number;
}

const SPRITE = 96;
const CRYSTALS = 3;

/** Flakes per screen: fewer on phones (~14), never so many that it covers the shop (desktop ~54). */
const flakesFor = (width: number, height: number) => Math.round(Math.min(56, Math.max(12, (width * height) / 24000)));

/** A six-armed snowflake; `variant` changes the branches so not every flake looks the same. */
function drawCrystal(ctx: CanvasRenderingContext2D, color: string, variant: number) {
  const c = SPRITE / 2;
  const arm = SPRITE * 0.44;
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = SPRITE * (variant === 2 ? 0.045 : 0.055);
  const branches = variant === 0 ? [0.42, 0.68] : variant === 1 ? [0.3, 0.55, 0.78] : [0.5];
  const branchLength = variant === 2 ? 0.34 : 0.22;
  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate((i * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -arm);
    for (const at of branches) {
      const y = -arm * at;
      const len = arm * branchLength * (1 - at * 0.35);
      ctx.moveTo(0, y);
      ctx.lineTo(-len * 0.8, y - len * 0.6);
      ctx.moveTo(0, y);
      ctx.lineTo(len * 0.8, y - len * 0.6);
    }
    ctx.stroke();
    ctx.restore();
  }
  // Small hexagon in the middle.
  ctx.beginPath();
  for (let i = 0; i <= 6; i++) {
    const a = (i * Math.PI) / 3;
    const r = SPRITE * 0.07;
    ctx.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
  }
  ctx.fillStyle = color;
  ctx.fill();
}

function makeSprites(color: string) {
  const canvas = () => {
    const sprite = document.createElement("canvas");
    sprite.width = SPRITE;
    sprite.height = SPRITE;
    return sprite;
  };
  const crystals = Array.from({ length: CRYSTALS }, (_, variant) => {
    const sprite = canvas();
    drawCrystal(sprite.getContext("2d")!, color, variant);
    return sprite;
  });

  // Out of focus: the crystal copied a few times around itself, very faint (works in every browser).
  const soft = canvas();
  const softCtx = soft.getContext("2d")!;
  const sharp = canvas();
  drawCrystal(sharp.getContext("2d")!, color, 0);
  const offsets = [-4, -2, 0, 2, 4];
  softCtx.globalAlpha = 0.12;
  for (const dx of offsets) for (const dy of offsets) softCtx.drawImage(sharp, dx, dy);

  return { crystals, soft };
}

export function Snowfall() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sprites = { dark: makeSprites("#ffffff"), light: makeSprites("#8db6dc") };

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const newFlake = (anywhere: boolean): Flake => {
      const roll = Math.random();
      const kind: Kind = roll < 0.1 ? "soft" : "crystal";
      const size = kind === "soft" ? 34 + Math.random() * 22 : 8 + Math.random() * 18;
      return {
        kind,
        shape: Math.floor(Math.random() * CRYSTALS),
        x: Math.random() * width,
        y: anywhere ? Math.random() * height : -size,
        size,
        // Bigger flakes fall faster (they look nearer), in px per second.
        speed: kind === "soft" ? 55 + Math.random() * 25 : 16 + size * 2.2 + Math.random() * 14,
        drift: 6 + Math.random() * 16,
        phase: Math.random() * Math.PI * 2,
        angle: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * (kind === "crystal" ? 1.2 : 0.5),
        alpha: kind === "soft" ? 0.35 + Math.random() * 0.25 : 0.6 + Math.random() * 0.4,
      };
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = flakesFor(width, height);
      flakes = flakes.slice(0, count);
      while (flakes.length < count) flakes.push(newFlake(true));
    };

    const draw = (now: number) => {
      // Seconds since the last frame, capped so a tab coming back doesn't make flakes jump.
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const dark = document.documentElement.dataset.theme === "dark";
      const set = dark ? sprites.dark : sprites.light;
      ctx.clearRect(0, 0, width, height);
      for (const flake of flakes) {
        flake.y += flake.speed * dt;
        flake.phase += dt * 0.8;
        flake.angle += flake.spin * dt;
        if (flake.y - flake.size > height) Object.assign(flake, newFlake(false));
        const x = flake.x + Math.sin(flake.phase) * flake.drift;
        const half = flake.size / 2;
        ctx.globalAlpha = flake.alpha;
        ctx.save();
        ctx.translate(x, flake.y);
        ctx.rotate(flake.angle);
        ctx.drawImage(
          flake.kind === "soft" ? set.soft : set.crystals[flake.shape],
          -half,
          -half,
          flake.size,
          flake.size,
        );
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    };

    const start = () => {
      cancelAnimationFrame(frame);
      if (motion.matches) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };

    resize();
    start();
    window.addEventListener("resize", resize);
    motion.addEventListener("change", start);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      motion.removeEventListener("change", start);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-30 size-full motion-reduce:hidden"
    />
  );
}
