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

/**
 * Converts HSL (h in degrees [0..360), s & l in [0..1]) into clean sRGB.
 * Used for silky, mud-free iridescent Liquid Glass color drift.
 */
function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) {
    r1 = c;
    g1 = x;
  } else if (hue < 120) {
    r1 = x;
    g1 = c;
  } else if (hue < 180) {
    g1 = c;
    b1 = x;
  } else if (hue < 240) {
    g1 = x;
    b1 = c;
  } else if (hue < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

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

    const SIZE = 300;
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
    // Continuous floating iridescent hue (starts at a fresh violet-rose-aqua triad and drifts endlessly)
    let baseHue = 225 + Math.random() * 110;
    let errorMix = 0;

    const traceLiquidPath = (
      cx: number,
      cy: number,
      baseR: number,
      amp: number,
      t: number,
      seed: number,
    ) => {
      const steps = 108;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        const w1 = Math.sin(angle * 2 + t * 1.05 + seed) * amp;
        const w2 = Math.cos(angle * 3 - t * 1.55 + seed * 1.35) * (amp * 0.52);
        const w3 = Math.sin(angle * 5 + t * 2.1 - seed * 0.8) * (amp * 0.22);
        const r = baseR + w1 + w2 + w3;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    const drawSilkRibbon = (
      cx: number,
      cy: number,
      baseR: number,
      rot: number,
      stretchX: number,
      stretchY: number,
      colorA: Rgb,
      colorB: Rgb,
      alpha: number,
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      const w = baseR * stretchX;
      const h = baseR * stretchY;
      const grad = ctx.createLinearGradient(-w, -h * 0.4, w, h * 0.4);
      grad.addColorStop(0, rgba(colorA, 0));
      grad.addColorStop(0.28, rgba(colorA, alpha));
      grad.addColorStop(0.72, rgba(colorB, alpha * 0.92));
      grad.addColorStop(1, rgba(colorB, 0));

      ctx.beginPath();
      ctx.moveTo(-w, 0);
      ctx.bezierCurveTo(-w * 0.45, -h, w * 0.45, h, w, 0);
      ctx.bezierCurveTo(w * 0.45, h * 0.42, -w * 0.45, -h * 0.42, -w, 0);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    };

    const render = () => {
      const st = stateRef.current;
      const { isLight } = themeRef.current;
      const mic = Math.min(1, getMicRef.current() * 7.5);
      const out = getOutputRef.current();

      const targetLevel =
        st === "speaking"
          ? Math.max(0.18, out.level)
          : st === "listening" || capturingRef.current
            ? mic
            : st === "thinking" || st === "tool_use"
              ? 0.22
              : st === "transcribing"
                ? 0.3
                : 0.06;

      smoothLevel += (targetLevel - smoothLevel) * 0.14;
      smoothBass += (out.bass - smoothBass) * 0.16;
      smoothMid += (out.mid - smoothMid) * 0.16;
      smoothTreble += (out.treble - smoothTreble) * 0.16;
      errorMix += ((st === "error" ? 1 : 0) - errorMix) * 0.1;

      const motionSpeed = reducedMotion
        ? 0.005
        : st === "speaking"
          ? 0.038 + smoothLevel * 0.036
          : st === "transcribing"
            ? 0.044
            : st === "thinking" || st === "tool_use"
              ? 0.03
              : 0.018 + smoothLevel * 0.025;
      phase += motionSpeed;

      // Dynamic floating hue cycle: full 360-degree prism drift (~22s calm, faster when speaking!)
      const hueDrift = reducedMotion
        ? 0.08
        : st === "speaking"
          ? 0.55 + smoothLevel * 0.9 + smoothTreble * 0.8
          : capturingRef.current
            ? 0.48 + smoothLevel * 0.65
            : st === "thinking" || st === "tool_use"
              ? 0.42
              : 0.26;
      baseHue = (baseHue + hueDrift) % 360;

      // Keep harmonious luminous triads (avoid muddy olive/brown zones by keeping saturation & lightness crystal-clean!)
      const sat = isLight
        ? Math.min(0.92, 0.78 + smoothLevel * 0.14)
        : Math.min(0.95, 0.82 + smoothLevel * 0.13);
      const lum = isLight ? 0.64 : 0.62;

      const rawA = hslToRgb(baseHue, sat, lum);
      const rawB = hslToRgb(baseHue + 62, Math.min(0.94, sat + 0.05), isLight ? 0.67 : 0.64);
      const rawC = hslToRgb(baseHue + 132, Math.min(0.9, sat), isLight ? 0.68 : 0.65);
      const rawD = hslToRgb(baseHue + 205, Math.min(0.88, sat), isLight ? 0.72 : 0.66);

      // Smoothly blend toward rose-quartz / coral on error state
      const errA = { r: 251, g: 113, b: 133 };
      const errB = { r: 253, g: 164, b: 175 };
      const errC = { r: 251, g: 191, b: 36 };
      const colA = errorMix > 0.01 ? lerpRgb(rawA, errA, errorMix) : rawA;
      const colB = errorMix > 0.01 ? lerpRgb(rawB, errB, errorMix) : rawB;
      const colC = errorMix > 0.01 ? lerpRgb(rawC, errC, errorMix) : rawC;
      const colD = errorMix > 0.01 ? lerpRgb(rawD, errB, errorMix) : rawD;

      ctx.clearRect(0, 0, SIZE, SIZE);
      const cx = SIZE / 2;
      const cy = SIZE / 2;

      const breathe = reducedMotion ? 0 : Math.sin(phase * 1.05) * 2.4;
      const baseR =
        st === "transcribing"
          ? 74 - smoothLevel * 4 + breathe
          : 78 + smoothLevel * 14 + smoothBass * 8 + breathe;

      const deformAmp = reducedMotion
        ? 0
        : st === "speaking"
          ? 2.2 + smoothMid * 7.2 + smoothTreble * 3.8
          : st === "listening"
            ? 1.2 + smoothLevel * 5.6
            : 1.5;

      // 1. Floating prismatic caustic shadow / ambient light projection
      const shadowY = cy + (isLight ? 18 : 6);
      const auraR = baseR + 58 + smoothLevel * 20;
      const aura1 = ctx.createRadialGradient(
        cx - baseR * 0.18,
        shadowY,
        baseR * 0.2,
        cx,
        shadowY,
        auraR,
      );
      aura1.addColorStop(0, rgba(colA, isLight ? 0.24 + smoothLevel * 0.1 : 0.34 + smoothLevel * 0.16));
      aura1.addColorStop(0.45, rgba(colB, isLight ? 0.14 + smoothLevel * 0.06 : 0.18 + smoothLevel * 0.08));
      aura1.addColorStop(0.78, rgba(colC, isLight ? 0.06 : 0.07));
      aura1.addColorStop(1, rgba(colC, 0));
      ctx.beginPath();
      ctx.arc(cx, shadowY, auraR, 0, Math.PI * 2);
      ctx.fillStyle = aura1;
      ctx.fill();

      // Secondary opposing warm/cool prism glow off-center
      const gx2 = cx + Math.cos(phase * 0.55) * (baseR * 0.28);
      const gy2 = cy + Math.sin(phase * 0.55) * (baseR * 0.24) + (isLight ? 10 : 0);
      const aura2 = ctx.createRadialGradient(gx2, gy2, 4, gx2, gy2, baseR * 1.45);
      aura2.addColorStop(0, rgba(colC, isLight ? 0.16 : 0.22));
      aura2.addColorStop(1, rgba(colC, 0));
      ctx.beginPath();
      ctx.arc(gx2, gy2, baseR * 1.45, 0, Math.PI * 2);
      ctx.fillStyle = aura2;
      ctx.fill();

      // 2. Prismatic glass sound ripples on speech / capturing / transcribing
      if (!reducedMotion && (st === "speaking" || capturingRef.current || st === "transcribing")) {
        for (let i = 0; i < 3; i++) {
          const prog = (phase * 0.38 + i / 3) % 1;
          const r =
            st === "transcribing"
              ? baseR + (1 - prog) * 38
              : baseR + 4 + prog * (36 + smoothLevel * 18);
          const alpha = Math.sin(prog * Math.PI) * (isLight ? 0.4 : 0.34);
          const ripColor = i === 0 ? colA : i === 1 ? colB : colC;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(ripColor, alpha);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }

      // Gossamer glass orbit ring for thinking / tool_use
      if (st === "thinking" || st === "tool_use") {
        for (let i = 0; i < 2; i++) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(phase * (i === 0 ? 0.72 : -0.52) + i * 1.2);
          ctx.beginPath();
          ctx.ellipse(0, 0, baseR + 20, baseR + 6, 0, 0, Math.PI * 2);
          ctx.strokeStyle = rgba(i === 0 ? colA : colB, isLight ? 0.36 : 0.42);
          ctx.lineWidth = 1.25;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 3. Main Liquid Glass droplet shell + clipped luminous refraction interior
      ctx.save();
      traceLiquidPath(cx, cy, baseR, deformAmp, phase, 0);

      // Ultra-airy translucent glass body
      const bodyGrad = ctx.createRadialGradient(
        cx - baseR * 0.24,
        cy - baseR * 0.32,
        baseR * 0.04,
        cx,
        cy,
        baseR * 1.08,
      );
      if (isLight) {
        bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
        bodyGrad.addColorStop(0.48, rgba(lerpRgb(colA, { r: 255, g: 255, b: 255 }, 0.72), 0.46));
        bodyGrad.addColorStop(0.84, rgba(lerpRgb(colB, { r: 255, g: 255, b: 255 }, 0.42), 0.38));
        bodyGrad.addColorStop(1, rgba(colC, 0.32));
      } else {
        bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.24)");
        bodyGrad.addColorStop(0.4, rgba(colA, 0.28));
        bodyGrad.addColorStop(0.78, rgba(colB, 0.24));
        bodyGrad.addColorStop(1, rgba(colC, 0.2));
      }
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      ctx.clip();

      // 4 orbiting prismatic liquid-light clouds inside the glass sphere
      const clouds: Array<{ angle: number; dist: number; rad: number; color: Rgb; alpha: number }> = [
        {
          angle: phase * 0.85,
          dist: baseR * (0.36 + smoothLevel * 0.1),
          rad: baseR * 0.82,
          color: colA,
          alpha: isLight ? 0.46 : 0.6,
        },
        {
          angle: -phase * 0.72 + 1.8,
          dist: baseR * (0.4 + smoothMid * 0.12),
          rad: baseR * 0.76,
          color: colB,
          alpha: isLight ? 0.42 : 0.56,
        },
        {
          angle: phase * 0.62 + 3.7,
          dist: baseR * (0.36 + smoothTreble * 0.14),
          rad: baseR * 0.7,
          color: colC,
          alpha: isLight ? 0.38 : 0.5,
        },
        {
          angle: -phase * 0.5 + 5.1,
          dist: baseR * 0.44,
          rad: baseR * 0.6,
          color: colD,
          alpha: isLight ? 0.3 : 0.4,
        },
      ];

      ctx.globalCompositeOperation = isLight ? "source-over" : "screen";
      for (const c of clouds) {
        const lx = cx + Math.cos(c.angle) * c.dist;
        const ly = cy + Math.sin(c.angle) * c.dist;
        const g = ctx.createRadialGradient(lx, ly, 2, lx, ly, c.rad);
        g.addColorStop(0, rgba(c.color, c.alpha));
        g.addColorStop(0.5, rgba(c.color, c.alpha * 0.38));
        g.addColorStop(1, rgba(c.color, 0));
        ctx.beginPath();
        ctx.arc(lx, ly, c.rad, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
      }

      // 2 flowing internal silk-aurora light ribbons (Siri / Apple Intelligence fluid energy)
      ctx.globalCompositeOperation = isLight ? "lighter" : "screen";
      const ribbonBoost = 0.24 + smoothLevel * 0.26 + smoothMid * 0.14;
      drawSilkRibbon(
        cx,
        cy,
        baseR,
        phase * 0.68,
        1.12,
        0.58 + smoothBass * 0.24,
        colB,
        colC,
        isLight ? ribbonBoost * 0.85 : ribbonBoost,
      );
      drawSilkRibbon(
        cx,
        cy,
        baseR,
        -phase * 0.54 + 1.35,
        1.06,
        0.5 + smoothTreble * 0.28,
        colA,
        { r: 255, g: 255, b: 255 },
        isLight ? ribbonBoost * 0.75 : ribbonBoost * 0.9,
      );

      // Luminous pearl center veil for airy crystal depth
      ctx.globalCompositeOperation = "source-over";
      const pearl = ctx.createRadialGradient(
        cx - baseR * 0.14,
        cy - baseR * 0.18,
        2,
        cx,
        cy,
        baseR * 0.78,
      );
      pearl.addColorStop(0, isLight ? "rgba(255, 255, 255, 0.82)" : "rgba(255, 255, 255, 0.34)");
      pearl.addColorStop(0.5, isLight ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.08)");
      pearl.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, 0, Math.PI * 2);
      ctx.fillStyle = pearl;
      ctx.fill();

      // Inner Fresnel edge glow (bright crystalline thickness around the perimeter)
      const innerFresnel = ctx.createRadialGradient(
        cx,
        cy,
        baseR * 0.68,
        cx,
        cy,
        baseR * 1.02,
      );
      innerFresnel.addColorStop(0, "rgba(255, 255, 255, 0)");
      innerFresnel.addColorStop(0.7, rgba(colB, isLight ? 0.14 : 0.2));
      innerFresnel.addColorStop(1, isLight ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.52)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.04, 0, Math.PI * 2);
      ctx.fillStyle = innerFresnel;
      ctx.fill();

      // Bottom-right refracted caustic bounce light (opposite side of main specular)
      const bounceGrad = ctx.createRadialGradient(
        cx + baseR * 0.34,
        cy + baseR * 0.4,
        2,
        cx + baseR * 0.26,
        cy + baseR * 0.34,
        baseR * 0.68,
      );
      bounceGrad.addColorStop(
        0,
        rgba(lerpRgb(colC, { r: 255, g: 255, b: 255 }, isLight ? 0.42 : 0.52), isLight ? 0.68 : 0.64),
      );
      bounceGrad.addColorStop(0.5, rgba(colB, isLight ? 0.22 : 0.24));
      bounceGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.05, 0, Math.PI * 2);
      ctx.fillStyle = bounceGrad;
      ctx.fill();

      // 4. Curved optical Liquid Glass crescent highlight (top-left arc)
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 0.84, Math.PI * 1.07, Math.PI * 1.46);
      const arcGrad = ctx.createLinearGradient(
        cx - baseR * 0.8,
        cy - baseR * 0.2,
        cx,
        cy - baseR * 0.85,
      );
      arcGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
      arcGrad.addColorStop(0.35, isLight ? "rgba(255, 255, 255, 0.96)" : "rgba(255, 255, 255, 0.86)");
      arcGrad.addColorStop(0.75, isLight ? "rgba(255, 255, 255, 0.88)" : "rgba(255, 255, 255, 0.72)");
      arcGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.strokeStyle = arcGrad;
      ctx.lineWidth = Math.max(4, baseR * 0.085);
      ctx.lineCap = "round";
      ctx.stroke();

      // Soft wide glass sheen behind the crisp crescent
      ctx.translate(cx - baseR * 0.28, cy - baseR * 0.34);
      ctx.rotate(-0.66);
      const sheenW = baseR * 0.42;
      const sheenH = baseR * 0.18;
      const sheenGrad = ctx.createLinearGradient(0, -sheenH, 0, sheenH);
      sheenGrad.addColorStop(0, isLight ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.56)");
      sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.beginPath();
      ctx.ellipse(0, 0, sheenW, sheenH, 0, 0, Math.PI * 2);
      ctx.fillStyle = sheenGrad;
      ctx.fill();
      ctx.restore();

      // Crisp micro-glint dot on the lower-left inner rim + warm opposite pinpoint
      ctx.beginPath();
      ctx.arc(cx - baseR * 0.56, cy - baseR * 0.04, Math.max(2.2, baseR * 0.035), 0, Math.PI * 2);
      ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.92)" : "rgba(255, 255, 255, 0.72)";
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx + baseR * 0.44, cy + baseR * 0.44, Math.max(1.8, baseR * 0.026), 0, Math.PI * 2);
      ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.75)" : "rgba(255, 255, 255, 0.55)";
      ctx.fill();

      ctx.restore(); // exit interior clip

      // 5. Prismatic Dispersion Rim (3 subtle offset strokes: chromic A, white glass, chromic C)
      const disp = 1.4 + smoothLevel * 1.4;
      traceLiquidPath(cx - disp * 0.6, cy - disp * 0.6, baseR + 0.5, deformAmp, phase, 0.15);
      ctx.strokeStyle = rgba(colA, isLight ? 0.34 : 0.46);
      ctx.lineWidth = 1.25;
      ctx.stroke();

      traceLiquidPath(cx + disp * 0.6, cy + disp * 0.6, baseR + 0.5, deformAmp, phase, -0.15);
      ctx.strokeStyle = rgba(colC, isLight ? 0.32 : 0.42);
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Primary crystal specular rim
      traceLiquidPath(cx, cy, baseR, deformAmp, phase, 0);
      const rimGrad = ctx.createLinearGradient(
        cx - baseR,
        cy - baseR,
        cx + baseR,
        cy + baseR,
      );
      rimGrad.addColorStop(0, isLight ? "rgba(255, 255, 255, 0.98)" : "rgba(255, 255, 255, 0.88)");
      rimGrad.addColorStop(0.32, rgba(colA, isLight ? 0.52 : 0.64));
      rimGrad.addColorStop(0.66, rgba(colB, isLight ? 0.54 : 0.62));
      rimGrad.addColorStop(1, isLight ? "rgba(255, 255, 255, 0.92)" : "rgba(255, 255, 255, 0.68)");
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = isLight ? 1.9 : 1.6;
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
        className="group relative flex size-[300px] cursor-pointer select-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <canvas
          ref={canvasRef}
          className="size-[300px] transition-transform duration-200 ease-out group-hover:scale-[1.03] group-active:scale-95"
        />
      </button>
    </div>
  );
}
