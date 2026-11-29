import { useEffect, useRef } from "react";
import type { VoiceSessionState } from "../shared/protocol.js";
import type { OutputFrequencyMetrics } from "./audio/audio-player.js";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface ResolvedPalette {
  primary: Rgb;
  ink: Rgb;
  canvas: Rgb;
  success: Rgb;
  warning: Rgb;
  attention: Rgb;
  destructive: Rgb;
  merged: Rgb;
}

const FALLBACK_PALETTE: ResolvedPalette = {
  primary: { r: 217, g: 119, b: 87 },
  ink: { r: 230, g: 230, b: 235 },
  canvas: { r: 20, g: 20, b: 24 },
  success: { r: 34, g: 197, b: 94 },
  warning: { r: 245, g: 158, b: 11 },
  attention: { r: 59, g: 130, b: 246 },
  destructive: { r: 239, g: 68, b: 68 },
  merged: { r: 168, g: 85, b: 247 },
};

function resolveCssColorToRgb(probeCtx: CanvasRenderingContext2D, cssValue: string, fallback: Rgb): Rgb {
  const trimmed = cssValue.trim();
  if (!trimmed) return fallback;
  try {
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.fillStyle = "rgba(0,0,0,0)";
    probeCtx.fillStyle = trimmed;
    probeCtx.fillRect(0, 0, 1, 1);
    const data = probeCtx.getImageData(0, 0, 1, 1).data;
    if (data[3] === 0) return fallback;
    return { r: data[0]!, g: data[1]!, b: data[2]! };
  } catch {
    return fallback;
  }
}

function readThemePalette(el: HTMLElement | null): ResolvedPalette {
  if (typeof document === "undefined" || !el) return FALLBACK_PALETTE;
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return FALLBACK_PALETTE;

  const styles = getComputedStyle(el);
  const rootStyles = getComputedStyle(document.documentElement);
  const pick = (name: string): string =>
    styles.getPropertyValue(name).trim() || rootStyles.getPropertyValue(name).trim();

  return {
    primary: resolveCssColorToRgb(ctx, pick("--primary"), FALLBACK_PALETTE.primary),
    ink: resolveCssColorToRgb(ctx, pick("--ink") || pick("--foreground"), FALLBACK_PALETTE.ink),
    canvas: resolveCssColorToRgb(ctx, pick("--canvas") || pick("--background"), FALLBACK_PALETTE.canvas),
    success: resolveCssColorToRgb(ctx, pick("--success"), FALLBACK_PALETTE.success),
    warning: resolveCssColorToRgb(ctx, pick("--warning"), FALLBACK_PALETTE.warning),
    attention: resolveCssColorToRgb(ctx, pick("--attention"), FALLBACK_PALETTE.attention),
    destructive: resolveCssColorToRgb(ctx, pick("--destructive"), FALLBACK_PALETTE.destructive),
    merged: resolveCssColorToRgb(ctx, pick("--pr-merged"), FALLBACK_PALETTE.merged),
  };
}

function rgba(c: Rgb, a: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${a.toFixed(3)})`;
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

export interface VoiceOrbProps {
  state: VoiceSessionState;
  getMicLevel: () => number;
  getOutputMetrics: () => OutputFrequencyMetrics;
  isCapturingSpeech: boolean;
  isPttMode: boolean;
  onClick?: () => void;
  onPttStart?: () => void;
  onPttEnd?: () => void;
}

export function VoiceOrb({
  state,
  getMicLevel,
  getOutputMetrics,
  isCapturingSpeech,
  isPttMode,
  onClick,
  onPttStart,
  onPttEnd,
}: VoiceOrbProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<ResolvedPalette>(FALLBACK_PALETTE);

  const stateRef = useRef(state);
  stateRef.current = state;
  const capturingRef = useRef(isCapturingSpeech);
  capturingRef.current = isCapturingSpeech;
  const getMicRef = useRef(getMicLevel);
  getMicRef.current = getMicLevel;
  const getOutputRef = useRef(getOutputMetrics);
  getOutputRef.current = getOutputMetrics;

  useEffect(() => {
    const refreshPalette = () => {
      paletteRef.current = readThemePalette(containerRef.current);
    };
    refreshPalette();

    const observer = new MutationObserver(refreshPalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const SIZE = 260;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let rafId = 0;
    let smoothLevel = 0;
    let smoothBass = 0;
    let smoothMid = 0;
    let smoothTreble = 0;
    let phase = 0;

    const drawBlob = (
      cx: number,
      cy: number,
      baseR: number,
      amp: number,
      t: number,
      seedOffset: number,
      fillStyle: CanvasGradient | string,
    ) => {
      const steps = 64;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        const w1 = Math.sin(angle * 3 + t * 1.9 + seedOffset) * amp;
        const w2 = Math.cos(angle * 5 - t * 2.6 + seedOffset * 1.4) * (amp * 0.55);
        const w3 = Math.sin(angle * 2 + t * 1.1 - seedOffset) * (amp * 0.35);
        const r = baseR + w1 + w2 + w3;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = fillStyle;
      ctx.fill();
    };

    const render = () => {
      const st = stateRef.current;
      const pal = paletteRef.current;
      const mic = Math.min(1, getMicRef.current() * 7.5);
      const out = getOutputRef.current();

      const targetLevel =
        st === "speaking"
          ? Math.max(0.15, out.level)
          : st === "listening" || capturingRef.current
            ? mic
            : st === "thinking" || st === "tool_use"
              ? 0.22
              : st === "transcribing"
                ? 0.32
                : 0.05;

      smoothLevel += (targetLevel - smoothLevel) * 0.16;
      smoothBass += (out.bass - smoothBass) * 0.18;
      smoothMid += (out.mid - smoothMid) * 0.18;
      smoothTreble += (out.treble - smoothTreble) * 0.18;

      const speed = reducedMotion
        ? 0.008
        : st === "speaking"
          ? 0.045 + smoothLevel * 0.04
          : st === "transcribing"
            ? 0.055
            : st === "thinking" || st === "tool_use"
              ? 0.032
              : 0.02 + smoothLevel * 0.025;
      phase += speed;

      ctx.clearRect(0, 0, SIZE, SIZE);
      const cx = SIZE / 2;
      const cy = SIZE / 2;

      // Pick theme-harmonized core & aura colors per state
      let coreA = pal.primary;
      let coreB = pal.merged;
      if (st === "listening") {
        coreA = capturingRef.current ? pal.success : pal.primary;
        coreB = pal.success;
      } else if (st === "transcribing") {
        coreA = pal.attention;
        coreB = pal.primary;
      } else if (st === "thinking") {
        const mix = (Math.sin(phase * 0.8) + 1) * 0.5;
        coreA = lerpRgb(pal.primary, pal.merged, mix);
        coreB = lerpRgb(pal.merged, pal.attention, mix);
      } else if (st === "tool_use") {
        coreA = pal.attention;
        coreB = pal.warning;
      } else if (st === "speaking") {
        coreA = pal.primary;
        coreB = pal.attention;
      } else if (st === "error") {
        coreA = pal.destructive;
        coreB = pal.warning;
      }

      const breathe = reducedMotion ? 0 : Math.sin(phase * 1.2) * 2.5;
      const baseRadius =
        st === "transcribing"
          ? 64 - smoothLevel * 5 + breathe
          : 68 + smoothLevel * 18 + smoothBass * 10 + breathe;

      // Outer ambient glow
      const glowRadius = baseRadius + 44 + smoothLevel * 22;
      const glow = ctx.createRadialGradient(cx, cy, baseRadius * 0.4, cx, cy, glowRadius);
      glow.addColorStop(0, rgba(coreA, 0.28 + smoothLevel * 0.22));
      glow.addColorStop(0.55, rgba(coreB, 0.12 + smoothLevel * 0.1));
      glow.addColorStop(1, rgba(coreB, 0));
      ctx.beginPath();
      ctx.arc(cx, cy, glowRadius, 0, Math.PI * 2);
      ctx.fillStyle = glow;
      ctx.fill();

      // Tool-use segmented rotating ring
      if (st === "tool_use") {
        const segments = 12;
        const ringR = baseRadius + 20;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(phase * 0.9);
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        for (let i = 0; i < segments; i++) {
          const a0 = (i / segments) * Math.PI * 2;
          const a1 = a0 + (Math.PI * 2) / segments * 0.52;
          ctx.beginPath();
          ctx.arc(0, 0, ringR, a0, a1);
          ctx.strokeStyle = rgba(i % 2 === 0 ? pal.attention : pal.warning, 0.72);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Thinking orbital rings
      if (st === "thinking") {
        ctx.save();
        ctx.translate(cx, cy);
        for (let i = 0; i < 2; i++) {
          ctx.save();
          ctx.rotate(phase * (i === 0 ? 0.75 : -0.55) + i * 1.1);
          ctx.beginPath();
          ctx.ellipse(0, 0, baseRadius + 20, baseRadius + 4, 0, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(i === 0 ? coreA : coreB, 0.45);
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }

      // Transcribing converging ripples
      if (st === "transcribing") {
        for (let i = 0; i < 2; i++) {
          const prog = ((phase * 0.65 + i * 0.5) % 1);
          const r = baseRadius + (1 - prog) * 36;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(pal.attention, prog * 0.55);
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      // Multi-layer organic fluid orb
      const outerAmp = reducedMotion
        ? 0
        : st === "speaking"
          ? 4 + smoothMid * 16 + smoothTreble * 8
          : st === "listening"
            ? 2 + smoothLevel * 14
            : 2.2;

      const gradOuter = ctx.createRadialGradient(
        cx - baseRadius * 0.25,
        cy - baseRadius * 0.25,
        baseRadius * 0.1,
        cx,
        cy,
        baseRadius + 16,
      );
      gradOuter.addColorStop(0, rgba(coreB, 0.55));
      gradOuter.addColorStop(1, rgba(coreA, 0.28));
      drawBlob(cx, cy, baseRadius + 6, outerAmp * 1.15, phase, 2.1, gradOuter);

      const gradCore = ctx.createRadialGradient(
        cx - baseRadius * 0.28,
        cy - baseRadius * 0.3,
        baseRadius * 0.08,
        cx,
        cy,
        baseRadius,
      );
      gradCore.addColorStop(0, rgba(lerpRgb(coreA, { r: 255, g: 255, b: 255 }, 0.38), 0.96));
      gradCore.addColorStop(0.55, rgba(coreA, 0.92));
      gradCore.addColorStop(1, rgba(coreB, 0.88));
      drawBlob(cx, cy, baseRadius, outerAmp * 0.8, phase * 1.1, 0, gradCore);

      // Subtle inner specular highlight
      const spec = ctx.createRadialGradient(
        cx - baseRadius * 0.28,
        cy - baseRadius * 0.28,
        2,
        cx - baseRadius * 0.2,
        cy - baseRadius * 0.2,
        baseRadius * 0.52,
      );
      spec.addColorStop(0, "rgba(255, 255, 255, 0.38)");
      spec.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = spec;
      ctx.fill();

      // Idle subtle border ring
      if (st === "idle") {
        ctx.beginPath();
        ctx.arc(cx, cy, baseRadius + 12, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(pal.ink, 0.18);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const ariaLabel = isPttMode
    ? "Hold to speak"
    : state === "speaking" || state === "thinking" || state === "tool_use"
      ? "Tap to interrupt assistant"
      : "Voice orb";

  return (
    <div ref={containerRef} className="relative flex items-center justify-center">
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={isPttMode ? undefined : onClick}
        onPointerDown={
          isPttMode
            ? (e) => {
                e.preventDefault();
                onPttStart?.();
              }
            : undefined
        }
        onPointerUp={isPttMode ? () => onPttEnd?.() : undefined}
        onPointerCancel={isPttMode ? () => onPttEnd?.() : undefined}
        onPointerLeave={isPttMode ? () => onPttEnd?.() : undefined}
        className="group relative flex size-[260px] cursor-pointer select-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <canvas
          ref={canvasRef}
          className="size-[260px] transition-transform duration-150 group-active:scale-95"
        />
      </button>
    </div>
  );
}
