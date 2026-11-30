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

interface PaletteTriad {
  deep: Rgb;
  a: Rgb;
  b: Rgb;
  c: Rgb;
  pearl: Rgb;
}

/**
 * Curated 6-stop luxury iridescent color stops (HSL degrees for primary, secondary, tertiary).
 * Smoothly loops 360° through sapphire, iris violet, orchid rose, sunset peach, rose gold, and glacier aqua,
 * intentionally avoiding muddy olive/chartreuse zones.
 */
const LUXURY_HUE_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [212, 256, 186], // Electric Sapphire -> Iris -> Glacier Aqua
  [254, 294, 206], // Iris Violet -> Orchid -> Sky Cyan
  [298, 342, 248], // Orchid Magenta -> Rose Quartz -> Periwinkle
  [340, 18, 292],  // Rose Coral -> Warm Peach -> Soft Lavender
  [16, 346, 266],  // Sunset Apricot -> Rose Gold -> Violet Mist
  [184, 218, 272], // Glacier Aqua -> Azure -> Amethyst
];

/**
 * Shared clock across mount/unmount transitions (Fullscreen <-> Floating Mini Player)
 * so switching overlay modes keeps the exact same hue & fluid wave phase seamlessly.
 */
const sharedOrbClock = {
  time: Math.random() * 12,
  colorCyclePos: Math.random() * LUXURY_HUE_STOPS.length,
};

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
    r: (r1 + m) * 255,
    g: (g1 + m) * 255,
    b: (b1 + m) * 255,
  };
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  let diff = ((b - a + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return (a + diff * t + 360) % 360;
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

function sampleIridescentPalette(
  cyclePos: number,
  isLight: boolean,
  energy: number,
  errorMix: number,
  mutedMix: number,
): PaletteTriad {
  const count = LUXURY_HUE_STOPS.length;
  const wrapped = ((cyclePos % count) + count) % count;
  const idx0 = Math.floor(wrapped);
  const idx1 = (idx0 + 1) % count;
  const frac = wrapped - idx0;
  // Smooth cubic Hermite ease between curated color stops
  const smooth = frac * frac * (3 - 2 * frac);

  const stop0 = LUXURY_HUE_STOPS[idx0]!;
  const stop1 = LUXURY_HUE_STOPS[idx1]!;
  const hA = lerpAngleDeg(stop0[0], stop1[0], smooth);
  const hB = lerpAngleDeg(stop0[1], stop1[1], smooth);
  const hC = lerpAngleDeg(stop0[2], stop1[2], smooth);

  const satBoost = Math.min(0.08, energy * 0.08);
  let deep = hslToRgb(hA - 20, 0.78, isLight ? 0.44 : 0.30);
  let a = hslToRgb(hA, Math.min(0.94, 0.86 + satBoost), isLight ? 0.56 : 0.52);
  let b = hslToRgb(hB, Math.min(0.95, 0.88 + satBoost), isLight ? 0.63 : 0.59);
  let c = hslToRgb(hC, Math.min(0.92, 0.84 + satBoost), isLight ? 0.70 : 0.65);
  let pearl = lerpRgb(hslToRgb(hB, 0.45, 0.96), { r: 255, g: 255, b: 255 }, 0.62);

  if (mutedMix > 0.005) {
    // Softly cool/dim into frosted slate-lavender when mic is muted
    const m = mutedMix * 0.65;
    const muteDeep = isLight ? { r: 120, g: 126, b: 142 } : { r: 64, g: 68, b: 82 };
    const muteA = isLight ? { r: 156, g: 162, b: 178 } : { r: 102, g: 108, b: 126 };
    const muteB = isLight ? { r: 184, g: 188, b: 202 } : { r: 132, g: 138, b: 156 };
    const muteC = isLight ? { r: 210, g: 214, b: 226 } : { r: 162, g: 168, b: 186 };
    deep = lerpRgb(deep, muteDeep, m);
    a = lerpRgb(a, muteA, m);
    b = lerpRgb(b, muteB, m);
    c = lerpRgb(c, muteC, m);
  }

  if (errorMix > 0.005) {
    const errDeep = { r: 168, g: 36, b: 68 };
    const errA = { r: 244, g: 82, b: 112 };
    const errB = { r: 251, g: 136, b: 148 };
    const errC = { r: 253, g: 186, b: 116 };
    const errPearl = { r: 255, g: 241, b: 242 };
    deep = lerpRgb(deep, errDeep, errorMix);
    a = lerpRgb(a, errA, errorMix);
    b = lerpRgb(b, errB, errorMix);
    c = lerpRgb(c, errC, errorMix);
    pearl = lerpRgb(pearl, errPearl, errorMix);
  }

  return { deep, a, b, c, pearl };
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
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

// ============================================================================
// WebGL Holographic Liquid-Crystal Silk Sphere Shader (60fps GPU)
// ============================================================================

const VERT_SHADER_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SHADER_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uTreble;
uniform float uIsLight;
uniform float uCompact;
uniform float uSpeaking;
uniform float uThinking;
uniform float uListening;
uniform float uTranscribing;
uniform vec3 uColDeep;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform vec3 uColPearl;

vec3 evalWaves(vec3 p, float t, float energy) {
  float freq = 2.35 + energy * 0.48;
  float w1 = sin(p.x * freq + cos(p.y * (freq * 0.92) + t * 0.78) * 1.15 + t * 0.48);
  float w2 = cos(p.y * (freq * 1.06) - sin(p.z * freq - t * 0.66) * 1.18 - t * 0.54);
  float w3 = sin((p.x - p.y * 0.85 + p.z * 0.35) * (freq * 0.90) + w1 * 0.92 + w2 * 0.82 + t * 0.42);
  return vec3(w1, w2, w3);
}

void main() {
  vec2 uv = vec2(vUv.x, -vUv.y);
  float d = length(uv);
  float ang = atan(uv.y, uv.x);

  float energy = clamp(uLevel + uBass * 0.45, 0.0, 1.3);
  float breathe = sin(uTime * 1.15) * mix(0.008, 0.012, uCompact);
  float baseR = mix(0.545, 0.675, uCompact)
    + uLevel * mix(0.045, 0.055, uCompact)
    + uBass * mix(0.032, 0.038, uCompact)
    - uTranscribing * 0.032
    + breathe;

  // Sleek organic acoustic micro-breathing (never lumpy, keeps sculptural form)
  float microAmp = (0.003 + uSpeaking * 0.009 + uListening * 0.005) * (0.45 + uLevel + uMid * 0.6);
  float microWave = sin(ang * 2.0 + uTime * 1.65) * 0.62 + cos(ang * 3.0 - uTime * 2.15) * 0.38;
  float R = baseR + microAmp * microWave;

  // 1. Airy directional atmospheric ambient glow behind the sphere
  float gOffY = mix(0.015, 0.075, uIsLight) * mix(1.0, 0.45, uCompact);
  float dGlow = length(vec2(uv.x, uv.y - gOffY));
  float bloomTight = mix(mix(2.15, 2.95, uIsLight), mix(3.4, 4.1, uIsLight), uCompact);
  float wideBloom = exp(-dGlow * dGlow * bloomTight)
    * (mix(0.42, 0.24, uIsLight) + energy * mix(0.18, 0.12, uIsLight))
    * mix(1.0, 0.82, uCompact);
  float haloWidth = mix(0.115, 0.095, uCompact);
  float haloDist = (d - R * 1.015) / haloWidth;
  float tightHalo = exp(-(haloDist * haloDist)) * mix(0.32, 0.20, uIsLight);

  // Soft Gaussian acoustic pulse ripples during active speech / listening / transcribing
  float activeWave = clamp(uSpeaking + uListening * 0.85 + uTranscribing * 0.85, 0.0, 1.0);
  float rippleSum = 0.0;
  if (activeWave > 0.01 && uCompact < 0.5) {
    for (int i = 0; i < 2; i++) {
      float fi = float(i);
      float prog = fract(uTime * 0.36 + fi * 0.5);
      float ripR = mix(R + 0.02 + prog * (0.28 + uLevel * 0.12), R + (1.0 - prog) * 0.28, uTranscribing);
      float env = sin(prog * 3.14159265);
      float ripDist = (d - ripR) / 0.022;
      rippleSum += exp(-(ripDist * ripDist)) * env * 0.24 * activeWave;
    }
  }

  float haloMix = clamp(0.5 + 0.5 * cos(ang - uTime * 0.42), 0.0, 1.0);
  vec3 haloCol = mix(uColA, uColB, haloMix);
  vec3 tightCol = mix(uColB, uColC, 0.5 + 0.5 * sin(ang * 2.0 + uTime * 0.65));

  // Smooth circular containment fade before canvas border so ambient bloom & ripples never show a square edge
  float edgeFade = 1.0 - smoothstep(mix(0.74, 0.84, uCompact), 0.99, d);
  float rawGlowA = clamp(wideBloom + tightHalo * (1.0 - wideBloom), 0.0, 0.92);
  vec3 glowRgb = (wideBloom * haloCol + tightHalo * (1.0 - wideBloom) * tightCol) / max(rawGlowA, 0.0001);
  float glowA = rawGlowA * edgeFade;

  float ripA = clamp(rippleSum * mix(0.95, 0.78, uIsLight), 0.0, 0.55) * edgeFade;
  float bgA = ripA + glowA * (1.0 - ripA);
  vec3 bgRgb = (tightCol * ripA + glowRgb * glowA * (1.0 - ripA)) / max(bgA, 0.0001);

  // 2. Sculptural 3D holographic liquid-crystal sphere
  float edgeAA = mix(0.013, 0.032, uCompact);
  float mask = 1.0 - smoothstep(R - edgeAA, R + edgeAA, d);
  vec3 sphereCol = vec3(0.0);

  if (mask > 0.001) {
    vec2 nxy = clamp(uv / R, vec2(-1.0), vec2(1.0));
    float r2 = clamp(dot(nxy, nxy), 0.0, 1.0);
    float nz = sqrt(max(0.0, 1.0 - r2));
    vec3 N = vec3(nxy, nz);

    // 3D rotation + gentle vortex swirl when thinking
    float rotSpeed = 0.34 + uThinking * 0.42 + uMid * 0.18;
    float a1 = uTime * rotSpeed;
    float a2 = uTime * 0.18 + sin(uTime * 0.25) * 0.16;
    float c1 = cos(a1), s1 = sin(a1);
    float c2 = cos(a2), s2 = sin(a2);

    vec3 rotP;
    rotP.x = N.x * c1 + N.z * s1;
    float rz0 = -N.x * s1 + N.z * c1;
    rotP.y = N.y * c2 - rz0 * s2;
    rotP.z = N.y * s2 + rz0 * c2;

    // Subtle swirling torsion during thinking / tool_use
    if (uThinking > 0.01) {
      float tw = uThinking * 0.85 * (1.0 - r2 * 0.45);
      float ct = cos(tw), st = sin(tw);
      rotP.xy = vec2(rotP.x * ct - rotP.y * st, rotP.x * st + rotP.y * ct);
    }

    // Layer 1: Deep refracted inner aurora (optical parallax via surface normal)
    vec3 deepP = rotP * 0.78 - vec3(N.xy * 0.28, N.z * 0.14);
    vec3 deepW = evalWaves(deepP, uTime * 0.65 + 2.4, energy * 0.5);
    float deepFold = 0.5 + 0.5 * sin(deepW.z * 1.9 + deepW.x * 0.7);

    vec3 deepCol = mix(uColDeep, uColA, smoothstep(-0.85, 0.75, deepW.x));
    deepCol = mix(deepCol, uColB, deepFold * 0.85);
    deepCol = mix(deepCol, uColC, smoothstep(-0.35, 0.90, deepW.y) * 0.65);

    // Layer 2: Front silky wave-interference caustics with micro chromatic dispersion
    vec3 frontW = evalWaves(rotP, uTime, energy);
    float disp = 0.052 + energy * 0.024 + uTreble * 0.025;
    vec3 frontWDisp = evalWaves(rotP + vec3(disp, -disp * 0.7, 0.0), uTime, energy);

    float fold = 0.5 + 0.5 * sin(frontW.z * 2.0 + frontW.x * 0.75);
    float cR = pow(max(0.0001, clamp(1.0 - abs(frontW.z) * 1.45, 0.0, 1.0)), 2.45);
    float cG = pow(max(0.0001, clamp(1.0 - abs((frontW.z + frontWDisp.z) * 0.5) * 1.45, 0.0, 1.0)), 2.45);
    float cB = pow(max(0.0001, clamp(1.0 - abs(frontWDisp.z) * 1.45, 0.0, 1.0)), 2.45);
    float cSoft = pow(max(0.0001, clamp(1.0 - abs(frontW.x + frontW.y * 0.55) * 0.92, 0.0, 1.0)), 2.6);

    vec3 frontCol = mix(uColA, uColB, fold * 0.92);
    frontCol = mix(frontCol, uColC, smoothstep(-0.35, 0.95, frontW.y) * 0.80);

    // Blend deep refracted core + front silky surface by optical thickness
    vec3 col = mix(deepCol, frontCol, 0.58 + 0.22 * nz);

    // Luminous dichromatic silk crests flowing across the 3D volume
    float cStrength = 0.50 + energy * 0.22 + uTreble * 0.24;
    col.r = mix(col.r, uColPearl.r, clamp(cR * cStrength + cSoft * 0.34, 0.0, 0.88));
    col.g = mix(col.g, uColPearl.g, clamp(cG * cStrength + cSoft * 0.34, 0.0, 0.88));
    col.b = mix(col.b, uColPearl.b, clamp(cB * cStrength + cSoft * 0.34, 0.0, 0.88));

    // Studio 3D lighting (velvety wrap, zero cartoon crescent or dot highlights!)
    float wrap = clamp((dot(N, normalize(vec3(-0.38, -0.46, 0.80))) + 0.58) / 1.58, 0.0, 1.0);
    float shade = mix(mix(0.62, 0.80, uIsLight), 1.12, pow(max(0.0001, wrap), 0.92));
    col *= shade;

    // Subtle incandescent heart reacting to voice energy
    float core = pow(max(0.0001, nz), 2.2) * (0.10 + energy * 0.20 + uThinking * 0.08);
    col = mix(col, uColPearl, core);

    // Soft prismatic Fresnel light wrap around the 3D horizon (zero sharp outline!)
    float fresnel = pow(max(0.0001, 1.0 - nz), 2.55);
    vec3 rimCol = mix(mix(uColB, uColC, 0.55), uColPearl, mix(0.44, 0.58, uIsLight));
    col = mix(col, rimCol, fresnel * mix(0.78, 0.68, uIsLight));

    // Opposite subtle refracted caustic bounce light
    float bounce = clamp(dot(N, normalize(vec3(0.55, 0.68, 0.25))), 0.0, 1.0) * fresnel * 0.38;
    col = mix(col, uColC, bounce);

    // Filmic soft tone curve
    sphereCol = clamp(col / (0.89 + col * 0.14), 0.0, 1.0);
  }

  // Exact Porter-Duff source-over composite (premultiplied RGBA)
  float outA = mask + bgA * (1.0 - mask);
  vec3 outRgb = (sphereCol * mask + bgRgb * bgA * (1.0 - mask)) / max(outA, 0.0001);

  // Subtle 1/255 filmic dither to prevent 8-bit gradient banding
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  outRgb = clamp(outRgb + dither, 0.0, 1.0);

  gl_FragColor = vec4(outRgb * outA, outA);
}
`;

interface WebGlOrbRenderer {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function initWebGlOrb(canvas: HTMLCanvasElement): WebGlOrbRenderer | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  const compile = (type: number, source: string): WebGLShader | null => {
    const shader = gl!.createShader(type);
    if (!shader) return null;
    gl!.shaderSource(shader, source);
    gl!.compileShader(shader);
    if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
      gl!.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const vs = compile(gl.VERTEX_SHADER, VERT_SHADER_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SHADER_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );

  const aPos = gl.getAttribLocation(program, "aPos");
  gl.useProgram(program);
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uniformNames = [
    "uTime",
    "uLevel",
    "uBass",
    "uMid",
    "uTreble",
    "uIsLight",
    "uCompact",
    "uSpeaking",
    "uThinking",
    "uListening",
    "uTranscribing",
    "uColDeep",
    "uColA",
    "uColB",
    "uColC",
    "uColPearl",
  ];
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }

  return { gl, program, buffer, uniforms };
}

/**
 * Clean 2D fallback renderer (only used when WebGL is unavailable, e.g. jsdom tests).
 * Matches the sculptural volumetric iridescent sphere without soap-bubble outlines.
 */
function renderFallback2d(
  ctx: CanvasRenderingContext2D,
  size: number,
  pal: PaletteTriad,
  isLight: boolean,
  phase: number,
  level: number,
): void {
  ctx.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * (0.275 + level * 0.025);

  const halo = ctx.createRadialGradient(cx, cy + (isLight ? 10 : 2), r * 0.25, cx, cy, r * 1.65);
  halo.addColorStop(0, rgba(pal.a, isLight ? 0.28 : 0.42));
  halo.addColorStop(0.55, rgba(pal.b, isLight ? 0.14 : 0.2));
  halo.addColorStop(1, rgba(pal.c, 0));
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.65, 0, Math.PI * 2);
  ctx.fillStyle = halo;
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();

  const body = ctx.createRadialGradient(cx - r * 0.28, cy - r * 0.32, r * 0.08, cx, cy, r * 1.05);
  body.addColorStop(0, rgba(pal.pearl, 0.96));
  body.addColorStop(0.35, rgba(pal.a, 0.95));
  body.addColorStop(0.72, rgba(pal.b, 0.95));
  body.addColorStop(1, rgba(pal.deep, 0.98));
  ctx.fillStyle = body;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  const lx = cx + Math.cos(phase * 0.7) * r * 0.35;
  const ly = cy + Math.sin(phase * 0.6) * r * 0.35;
  const swirl = ctx.createRadialGradient(lx, ly, 2, lx, ly, r * 0.9);
  swirl.addColorStop(0, rgba(pal.c, 0.72));
  swirl.addColorStop(1, rgba(pal.c, 0));
  ctx.fillStyle = swirl;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  ctx.restore();
}

export interface VoiceOrbProps {
  state: VoiceSessionState;
  getMicLevel: () => number;
  getOutputMetrics: () => OutputFrequencyMetrics;
  isCapturingSpeech: boolean;
  isPttMode: boolean;
  muted?: boolean;
  size?: number;
  compact?: boolean;
  ariaLabel?: string;
  className?: string;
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
  muted = false,
  size = 300,
  compact = false,
  ariaLabel: ariaLabelProp,
  className,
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
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const compactRef = useRef(compact);
  compactRef.current = compact;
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

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);

    const webgl = initWebGlOrb(canvas);
    let ctx2d: CanvasRenderingContext2D | null = null;
    if (webgl) {
      webgl.gl.viewport(0, 0, canvas.width, canvas.height);
    } else {
      ctx2d = canvas.getContext("2d");
      if (!ctx2d) return;
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    let rafId = 0;
    let smoothLevel = 0;
    let smoothBass = 0;
    let smoothMid = 0;
    let smoothTreble = 0;
    let speakingMix = 0;
    let thinkingMix = 0;
    let listeningMix = 0;
    let transcribingMix = 0;
    let errorMix = 0;
    let mutedMix = mutedRef.current ? 1 : 0;

    const setRgbUniform = (loc: WebGLUniformLocation | null, c: Rgb) => {
      if (!webgl || !loc) return;
      webgl.gl.uniform3f(loc, c.r / 255, c.g / 255, c.b / 255);
    };

    const render = () => {
      const st = stateRef.current;
      const { isLight } = themeRef.current;
      const mic = Math.min(1, getMicRef.current() * 7.5);
      const out = getOutputRef.current();

      const targetLevel =
        st === "speaking"
          ? Math.max(0.2, out.level)
          : st === "listening" || capturingRef.current
            ? mic
            : st === "thinking" || st === "tool_use"
              ? 0.24
              : st === "transcribing"
                ? 0.3
                : 0.05;

      smoothLevel += (targetLevel - smoothLevel) * 0.14;
      smoothBass += (out.bass - smoothBass) * 0.16;
      smoothMid += (out.mid - smoothMid) * 0.16;
      smoothTreble += (out.treble - smoothTreble) * 0.16;

      speakingMix += ((st === "speaking" ? 1 : 0) - speakingMix) * 0.1;
      thinkingMix += ((st === "thinking" || st === "tool_use" ? 1 : 0) - thinkingMix) * 0.08;
      listeningMix += ((capturingRef.current ? 1 : 0) - listeningMix) * 0.12;
      transcribingMix += ((st === "transcribing" ? 1 : 0) - transcribingMix) * 0.12;
      errorMix += ((st === "error" ? 1 : 0) - errorMix) * 0.1;
      mutedMix += ((mutedRef.current ? 1 : 0) - mutedMix) * 0.12;

      const timeStep = reducedMotion
        ? 0.004
        : st === "speaking"
          ? 0.026 + smoothLevel * 0.028 + smoothMid * 0.018
          : st === "thinking" || st === "tool_use"
            ? 0.025
            : st === "transcribing"
              ? 0.03
              : 0.014 + smoothLevel * 0.022;
      sharedOrbClock.time += timeStep;

      // Dynamic floating hue progression across our 6 curated luxury stops (~24s full tour at rest, faster when speaking)
      const hueStep = reducedMotion
        ? 0.0008
        : st === "speaking"
          ? 0.0065 + smoothLevel * 0.0085 + smoothTreble * 0.007
          : capturingRef.current
            ? 0.0055 + smoothLevel * 0.006
            : st === "thinking" || st === "tool_use"
              ? 0.0052
              : 0.0038;
      sharedOrbClock.colorCyclePos =
        (sharedOrbClock.colorCyclePos + hueStep) % LUXURY_HUE_STOPS.length;

      const pal = sampleIridescentPalette(
        sharedOrbClock.colorCyclePos,
        isLight,
        smoothLevel,
        errorMix,
        mutedMix,
      );

      if (webgl) {
        const { gl, program, uniforms } = webgl;
        gl.useProgram(program);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.uniform1f(uniforms.uTime ?? null, sharedOrbClock.time);
        gl.uniform1f(uniforms.uLevel ?? null, smoothLevel);
        gl.uniform1f(uniforms.uBass ?? null, smoothBass);
        gl.uniform1f(uniforms.uMid ?? null, smoothMid);
        gl.uniform1f(uniforms.uTreble ?? null, smoothTreble);
        gl.uniform1f(uniforms.uIsLight ?? null, isLight ? 1 : 0);
        gl.uniform1f(uniforms.uCompact ?? null, compactRef.current ? 1 : 0);
        gl.uniform1f(uniforms.uSpeaking ?? null, speakingMix);
        gl.uniform1f(uniforms.uThinking ?? null, thinkingMix);
        gl.uniform1f(uniforms.uListening ?? null, listeningMix);
        gl.uniform1f(uniforms.uTranscribing ?? null, transcribingMix);

        setRgbUniform(uniforms.uColDeep ?? null, pal.deep);
        setRgbUniform(uniforms.uColA ?? null, pal.a);
        setRgbUniform(uniforms.uColB ?? null, pal.b);
        setRgbUniform(uniforms.uColC ?? null, pal.c);
        setRgbUniform(uniforms.uColPearl ?? null, pal.pearl);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      } else if (ctx2d) {
        renderFallback2d(ctx2d, size, pal, isLight, sharedOrbClock.time, smoothLevel);
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      if (webgl) {
        webgl.gl.deleteBuffer(webgl.buffer);
        webgl.gl.deleteProgram(webgl.program);
      }
    };
  }, [size]);

  const computedAriaLabel =
    ariaLabelProp ??
    (isPttMode
      ? "Hold to speak"
      : state === "speaking" || state === "thinking" || state === "tool_use"
        ? "Tap to interrupt assistant"
        : "Voice orb");

  return (
    <div
      ref={containerRef}
      className={`relative flex shrink-0 items-center justify-center ${className ?? ""}`}
    >
      <button
        type="button"
        aria-label={computedAriaLabel}
        style={{ width: `${size}px`, height: `${size}px` }}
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
        className="group relative flex cursor-pointer select-none items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <canvas
          ref={canvasRef}
          style={{ width: `${size}px`, height: `${size}px` }}
          className="transition-transform duration-200 ease-out group-hover:scale-[1.04] group-active:scale-95"
        />
      </button>
    </div>
  );
}
