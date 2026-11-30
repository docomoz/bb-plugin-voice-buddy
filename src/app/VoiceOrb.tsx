import { useEffect, useRef } from "react";
import type { VoiceSessionState } from "../shared/protocol.js";
import type { OutputFrequencyMetrics } from "./audio/audio-player.js";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface ThemeContext {
  isLight: boolean;
  canvas: Rgb;
}

const DEFAULT_THEME: ThemeContext = {
  isLight: false,
  canvas: { r: 20, g: 20, b: 24 },
};

// Pure, airy Liquid Glass crystal palettes (intentionally decoupled from muddy earthy theme primaries)
const GLASS_PALETTES = {
  idle: {
    a: { r: 125, g: 211, b: 252 }, // ice sky
    b: { r: 196, g: 181, b: 253 }, // soft lavender pearl
    c: { r: 153, g: 246, b: 228 }, // mint crystal
  },
  listening: {
    a: { r: 56, g: 189, b: 248 }, // luminous sky
    b: { r: 94, g: 234, b: 212 }, // aqua glass
    c: { r: 165, g: 180, b: 252 }, // periwinkle refraction
  },
  capturing: {
    a: { r: 14, g: 165, b: 233 }, // vivid azure
    b: { r: 45, g: 212, b: 191 }, // radiant teal
    c: { r: 129, g: 140, b: 248 }, // bright indigo
  },
  transcribing: {
    a: { r: 99, g: 102, b: 241 }, // crystal indigo
    b: { r: 56, g: 189, b: 248 }, // ice cyan
    c: { r: 216, g: 180, b: 254 }, // airy violet
  },
  thinking: {
    a: { r: 129, g: 140, b: 248 }, // soft indigo
    b: { r: 192, g: 132, b: 252 }, // opal purple
    c: { r: 103, g: 232, b: 249 }, // glacier cyan
  },
  tool_use: {
    a: { r: 59, g: 130, b: 246 }, // sapphire
    b: { r: 56, g: 189, b: 248 }, // sky
    c: { r: 167, g: 139, b: 250 }, // soft amethyst
  },
  speaking: {
    a: { r: 56, g: 189, b: 248 }, // vibrant sky
    b: { r: 167, g: 139, b: 250 }, // iridescent violet
    c: { r: 244, g: 114, b: 182 }, // prism rose glint
  },
  error: {
    a: { r: 251, g: 113, b: 133 }, // rose quartz
    b: { r: 253, g: 164, b: 175 }, // soft coral
    c: { r: 251, g: 191, b: 36 }, // warm amber edge
  },
} as const;

function resolveCssColorToRgb(
  probeCtx: CanvasRenderingContext2D,
  cssValue: string,
  fallback: Rgb,
): Rgb {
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

function readThemeContext(el: HTMLElement | null): ThemeContext {
  if (typeof document === "undefined" || !el) return DEFAULT_THEME;
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return DEFAULT_THEME;

  const styles = getComputedStyle(el);
  const rootStyles = getComputedStyle(document.documentElement);
  const bgCss =
    styles.getPropertyValue("--background").trim() ||
    styles.getPropertyValue("--canvas").trim() ||
    rootStyles.getPropertyValue("--background").trim() ||
    rootStyles.getPropertyValue("--canvas").trim();

  const canvas = resolveCssColorToRgb(ctx, bgCss, DEFAULT_THEME.canvas);
  const luminance = (0.2126 * canvas.r + 0.7152 * canvas.g + 0.0722 * canvas.b) / 255;
  return {
    isLight: luminance > 0.55,
    canvas,
  };
}

function rgba(c: Rgb, a: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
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
  const themeRef = useRef<ThemeContext>(DEFAULT_THEME);

  const stateRef = useRef(state);
  stateRef.current = state;
  const capturingRef = useRef(isCapturingSpeech);
  capturingRef.current = isCapturingSpeech;
  const getMicRef = useRef(getMicLevel);
  getMicRef.current = getMicLevel;
  const getOutputRef = useRef(getOutputMetrics);
  getOutputRef.current = getOutputMetrics;

  useEffect(() => {
    const refreshTheme = () => {
      themeRef.current = readThemeContext(containerRef.current);
    };
    refreshTheme();

    const observer = new MutationObserver(refreshTheme);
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

    const SIZE = 280;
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

    // Smooth color transitions between states so the glass never snaps harshly
    let curA: Rgb = { ...GLASS_PALETTES.listening.a };
    let curB: Rgb = { ...GLASS_PALETTES.listening.b };
    let curC: Rgb = { ...GLASS_PALETTES.listening.c };

    const traceLiquidPath = (
      cx: number,
      cy: number,
      baseR: number,
      amp: number,
      t: number,
      seed: number,
    ) => {
      const steps = 96;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        // Subtle, silky surface-tension harmonics — stays spherical like a floating glass droplet
        const w1 = Math.sin(angle * 2 + t * 1.15 + seed) * amp;
        const w2 = Math.cos(angle * 3 - t * 1.65 + seed * 1.3) * (amp * 0.55);
        const w3 = Math.sin(angle * 4 + t * 2.1 - seed * 0.7) * (amp * 0.22);
        const r = baseR + w1 + w2 + w3;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    const render = () => {
      const st = stateRef.current;
      const { isLight } = themeRef.current;
      const mic = Math.min(1, getMicRef.current() * 7.5);
      const out = getOutputRef.current();

      const targetLevel =
        st === "speaking"
          ? Math.max(0.16, out.level)
          : st === "listening" || capturingRef.current
            ? mic
            : st === "thinking" || st === "tool_use"
              ? 0.2
              : st === "transcribing"
                ? 0.28
                : 0.05;

      smoothLevel += (targetLevel - smoothLevel) * 0.14;
      smoothBass += (out.bass - smoothBass) * 0.16;
      smoothMid += (out.mid - smoothMid) * 0.16;
      smoothTreble += (out.treble - smoothTreble) * 0.16;

      const speed = reducedMotion
        ? 0.006
        : st === "speaking"
          ? 0.036 + smoothLevel * 0.032
          : st === "transcribing"
            ? 0.044
            : st === "thinking" || st === "tool_use"
              ? 0.028
              : 0.016 + smoothLevel * 0.022;
      phase += speed;

      // Resolve target crystal palette and lerp smoothly
      const targetPal =
        st === "listening" && capturingRef.current
          ? GLASS_PALETTES.capturing
          : GLASS_PALETTES[st] ?? GLASS_PALETTES.listening;
      curA = lerpRgb(curA, targetPal.a, 0.08);
      curB = lerpRgb(curB, targetPal.b, 0.08);
      curC = lerpRgb(curC, targetPal.c, 0.08);

      ctx.clearRect(0, 0, SIZE, SIZE);
      const cx = SIZE / 2;
      const cy = SIZE / 2;

      const breathe = reducedMotion ? 0 : Math.sin(phase * 1.1) * 2.2;
      const baseR =
        st === "transcribing"
          ? 70 - smoothLevel * 4 + breathe
          : 74 + smoothLevel * 13 + smoothBass * 7 + breathe;

      // Very gentle liquid distortion — retains glass-droplet elegance
      const deformAmp = reducedMotion
        ? 0
        : st === "speaking"
          ? 2.0 + smoothMid * 6.5 + smoothTreble * 3.5
          : st === "listening"
            ? 1.1 + smoothLevel * 5.2
            : 1.3;

      // 1. Airy ambient caustic aura / drop-shadow underneath the glass sphere
      const auraOffsetY = isLight ? 12 : 4;
      const auraR = baseR + 48 + smoothLevel * 18;
      const aura = ctx.createRadialGradient(
        cx,
        cy + auraOffsetY,
        baseR * 0.35,
        cx,
        cy + auraOffsetY,
        auraR,
      );
      aura.addColorStop(0, rgba(curA, isLight ? 0.22 + smoothLevel * 0.12 : 0.32 + smoothLevel * 0.16));
      aura.addColorStop(0.5, rgba(curB, isLight ? 0.11 + smoothLevel * 0.06 : 0.15 + smoothLevel * 0.08));
      aura.addColorStop(1, rgba(curC, 0));
      ctx.beginPath();
      ctx.arc(cx, cy + auraOffsetY, auraR, 0, Math.PI * 2);
      ctx.fillStyle = aura;
      ctx.fill();

      // 2. Delicate outward glass ripples during speech / listening activity / transcribing
      if (!reducedMotion && (st === "speaking" || capturingRef.current || st === "transcribing")) {
        const rippleCount = 2;
        for (let i = 0; i < rippleCount; i++) {
          const prog = (phase * 0.42 + i / rippleCount) % 1;
          const r =
            st === "transcribing"
              ? baseR + (1 - prog) * 34
              : baseR + 4 + prog * (28 + smoothLevel * 16);
          const alpha = Math.sin(prog * Math.PI) * (isLight ? 0.38 : 0.32);
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(i === 0 ? curA : curB, alpha);
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
      }

      // Subtle thinking / tool-use gossamer orbit
      if (st === "thinking" || st === "tool_use") {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(phase * 0.65);
        ctx.beginPath();
        ctx.ellipse(0, 0, baseR + 18, baseR + 6, 0, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(curA, isLight ? 0.32 : 0.38);
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();
      }

      // 3. Outer liquid-glass shell & clipped translucent interior caustics
      ctx.save();
      traceLiquidPath(cx, cy, baseR, deformAmp, phase, 0);

      // Soft translucent frosted-glass base fill (lets background breathe through!)
      const glassBase = ctx.createRadialGradient(
        cx - baseR * 0.25,
        cy - baseR * 0.3,
        baseR * 0.06,
        cx,
        cy,
        baseR * 1.08,
      );
      if (isLight) {
        glassBase.addColorStop(0, "rgba(255, 255, 255, 0.88)");
        glassBase.addColorStop(0.55, rgba(lerpRgb(curA, { r: 255, g: 255, b: 255 }, 0.62), 0.52));
        glassBase.addColorStop(0.88, rgba(lerpRgb(curB, { r: 255, g: 255, b: 255 }, 0.35), 0.44));
        glassBase.addColorStop(1, rgba(curA, 0.32));
      } else {
        glassBase.addColorStop(0, "rgba(255, 255, 255, 0.26)");
        glassBase.addColorStop(0.45, rgba(curA, 0.32));
        glassBase.addColorStop(0.82, rgba(curB, 0.28));
        glassBase.addColorStop(1, rgba(curC, 0.22));
      }
      ctx.fillStyle = glassBase;
      ctx.fill();

      // Clip interior so liquid light swirls stay smoothly refracted inside the droplet
      ctx.clip();

      // Orbiting internal liquid-light ribbons (3 soft translucent chromatic lobes)
      const lobes: Array<{ angle: number; dist: number; rad: number; color: Rgb; alpha: number }> = [
        {
          angle: phase * 0.9,
          dist: baseR * (0.34 + smoothLevel * 0.1),
          rad: baseR * 0.78,
          color: curA,
          alpha: isLight ? 0.46 : 0.58,
        },
        {
          angle: -phase * 0.75 + 2.1,
          dist: baseR * (0.38 + smoothMid * 0.12),
          rad: baseR * 0.72,
          color: curB,
          alpha: isLight ? 0.42 : 0.52,
        },
        {
          angle: phase * 0.6 + 4.2,
          dist: baseR * (0.32 + smoothTreble * 0.12),
          rad: baseR * 0.66,
          color: curC,
          alpha: isLight ? 0.36 : 0.46,
        },
      ];

      ctx.globalCompositeOperation = isLight ? "source-over" : "screen";
      for (const lobe of lobes) {
        const lx = cx + Math.cos(lobe.angle) * lobe.dist;
        const ly = cy + Math.sin(lobe.angle) * lobe.dist;
        const lg = ctx.createRadialGradient(lx, ly, 2, lx, ly, lobe.rad);
        lg.addColorStop(0, rgba(lobe.color, lobe.alpha));
        lg.addColorStop(0.55, rgba(lobe.color, lobe.alpha * 0.38));
        lg.addColorStop(1, rgba(lobe.color, 0));
        ctx.beginPath();
        ctx.arc(lx, ly, lobe.rad, 0, Math.PI * 2);
        ctx.fillStyle = lg;
        ctx.fill();
      }

      // Luminous frosted center core (gives airy pearl translucency)
      ctx.globalCompositeOperation = "source-over";
      const pearlCore = ctx.createRadialGradient(
        cx - baseR * 0.14,
        cy - baseR * 0.18,
        2,
        cx,
        cy,
        baseR * 0.75,
      );
      pearlCore.addColorStop(0, isLight ? "rgba(255, 255, 255, 0.78)" : "rgba(255, 255, 255, 0.36)");
      pearlCore.addColorStop(0.55, isLight ? "rgba(255, 255, 255, 0.22)" : "rgba(255, 255, 255, 0.08)");
      pearlCore.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
      ctx.fillStyle = pearlCore;
      ctx.fill();

      // 4. Bottom-right internal refraction bounce (Fresnel caustic glow inside glass edge)
      const bounceGrad = ctx.createRadialGradient(
        cx + baseR * 0.36,
        cy + baseR * 0.42,
        2,
        cx + baseR * 0.28,
        cy + baseR * 0.34,
        baseR * 0.72,
      );
      bounceGrad.addColorStop(
        0,
        rgba(lerpRgb(curB, { r: 255, g: 255, b: 255 }, isLight ? 0.35 : 0.5), isLight ? 0.55 : 0.62),
      );
      bounceGrad.addColorStop(0.55, rgba(curA, isLight ? 0.18 : 0.22));
      bounceGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.05, 0, Math.PI * 2);
      ctx.fillStyle = bounceGrad;
      ctx.fill();

      // 5. Crisp curved Liquid-Glass specular highlight crescent (top-left optical reflection)
      ctx.save();
      ctx.translate(cx - baseR * 0.27, cy - baseR * 0.34);
      ctx.rotate(-0.62);
      const specW = baseR * 0.46;
      const specH = baseR * 0.22;
      const specGrad = ctx.createLinearGradient(0, -specH, 0, specH);
      specGrad.addColorStop(0, isLight ? "rgba(255, 255, 255, 0.96)" : "rgba(255, 255, 255, 0.78)");
      specGrad.addColorStop(0.6, isLight ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.22)");
      specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.ellipse(0, 0, specW, specH, 0, 0, Math.PI * 2);
      ctx.fillStyle = specGrad;
      ctx.fill();
      ctx.restore();

      // Small sharp secondary glint dot
      ctx.beginPath();
      ctx.arc(cx - baseR * 0.42, cy - baseR * 0.12, Math.max(2.5, baseR * 0.045), 0, Math.PI * 2);
      ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.6)";
      ctx.fill();

      ctx.restore(); // exit clip

      // 6. Iridescent Fresnel glass rim stroke around outer contour
      traceLiquidPath(cx, cy, baseR, deformAmp, phase, 0);
      const rimGrad = ctx.createLinearGradient(
        cx - baseR,
        cy - baseR,
        cx + baseR,
        cy + baseR,
      );
      if (isLight) {
        rimGrad.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        rimGrad.addColorStop(0.38, rgba(curA, 0.45));
        rimGrad.addColorStop(0.72, rgba(curB, 0.5));
        rimGrad.addColorStop(1, "rgba(255, 255, 255, 0.85)");
      } else {
        rimGrad.addColorStop(0, "rgba(255, 255, 255, 0.75)");
        rimGrad.addColorStop(0.38, rgba(curA, 0.55));
        rimGrad.addColorStop(0.72, rgba(curC, 0.5));
        rimGrad.addColorStop(1, "rgba(255, 255, 255, 0.55)");
      }
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = isLight ? 1.8 : 1.5;
      ctx.stroke();

      // Hairline outer prismatic halo ring
      traceLiquidPath(cx, cy, baseR + 1.5, deformAmp * 0.95, phase, 0);
      ctx.strokeStyle = rgba(curA, isLight ? 0.18 : 0.22);
      ctx.lineWidth = 1;
      ctx.stroke();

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
        className="group relative flex size-[280px] cursor-pointer select-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <canvas
          ref={canvasRef}
          className="size-[280px] transition-transform duration-200 ease-out group-hover:scale-[1.02] group-active:scale-95"
        />
      </button>
    </div>
  );
}
