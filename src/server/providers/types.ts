import type { AudioCodecName, VoiceErrorCode, VoiceLanguage } from "../../shared/protocol.js";
import type { ResolvedVoiceSettings } from "../settings.js";

export class VoiceProviderError extends Error {
  readonly code: VoiceErrorCode;
  readonly provider: string;
  readonly status?: number;
  readonly recoverable: boolean;

  constructor(
    message: string,
    opts: {
      code: VoiceErrorCode;
      provider: string;
      status?: number;
      recoverable?: boolean;
      cause?: unknown;
    },
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "VoiceProviderError";
    this.code = opts.code;
    this.provider = opts.provider;
    this.status = opts.status;
    this.recoverable = opts.recoverable ?? true;
  }
}

export interface SttRequestOptions {
  language: VoiceLanguage;
  clientLocale?: string;
  settings: ResolvedVoiceSettings;
  signal: AbortSignal;
}

export interface SttResult {
  text: string;
  provider: string;
  latencyMs: number;
}

export interface TtsRequestOptions {
  voiceOverride?: string;
  clientLocale?: string;
  settings: ResolvedVoiceSettings;
  signal: AbortSignal;
}

export interface TtsResult {
  audioBytes: Uint8Array;
  codec: "wav" | "mp3";
  sampleRate: number;
  voice: string;
  provider: string;
  latencyMs: number;
}

export function combineSignals(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

export async function readSafeErrorBody(response: Response, limit = 400): Promise<string> {
  try {
    const text = await response.text();
    const cleaned = text.replace(/\s+/g, " ").trim();
    return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
  } catch {
    return "";
  }
}

export function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === "AbortError" || err.name === "TimeoutError";
  }
  return false;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}
