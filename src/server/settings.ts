import { z } from "zod";
import {
  GEMINI_LIVE_THINKING_LEVELS,
  STT_PROVIDER_IDS,
  TTS_PROVIDER_IDS,
  VOICE_ENGINE_MODES,
  VOICE_INPUT_MODES,
  VOICE_LANGUAGES,
  VOICE_PRESET_MODES,
  type CloudTtsProviderId,
  type GeminiLiveThinkingLevel,
  type SttProviderId,
  type TtsProviderId,
  type VoiceEngineMode,
  type VoiceInputMode,
  type VoiceLanguage,
  type VoicePresetMode,
} from "../shared/protocol.js";
import type {
  ConfigStatusOutput,
  VoiceInfo,
  VoicePreferences,
  VoicePreferencesPatch,
} from "../shared/rpc.js";

export const PREFERENCES_KV_KEY = "preferences:v1";

export const DEFAULT_VOICE_SYSTEM_PROMPT =
  "A live voice conversation is active. Respond as a sharp, senior-level partner in the user's language: give concrete, substantive, insightful answers with zero filler, fluff, or generic disclaimers. Keep spoken phrasing crisp and natural without reading raw markdown tables, URLs, or ASCII diagrams aloud; when writing code, briefly explain the key idea aloud and put code in a fenced ``` block.";

export const DEFAULT_GEMINI_LIVE_MODEL = "gemini-4-live";
export const DEFAULT_GEMINI_LIVE_THINKING_LEVEL: GeminiLiveThinkingLevel = "MINIMAL";

export const GEMINI_LIVE_MODEL_CATALOG: ReadonlyArray<{
  id: string;
  label: string;
  shortLabel: string;
  note: string;
  supportsThinking: boolean;
}> = [
  {
    id: "gemini-4-live",
    label: "Gemini 4 Live (Recommended)",
    shortLabel: "Gemini 4 Live",
    note: "Flagship real-time native audio + built-in thinking",
    supportsThinking: true,
  },
  {
    id: "gemini-3.8-live",
    label: "Gemini 3.8 Live",
    shortLabel: "Gemini 3.8 Live",
    note: "Fast real-time native audio + BB tools",
    supportsThinking: false,
  },
  {
    id: "gemini-3.8-live-extended-thinking",
    label: "Gemini 3.8 Live Extended Thinking",
    shortLabel: "Gemini 3.8 Think",
    note: "Deep reasoning live model",
    supportsThinking: true,
  },
  {
    id: "gemini-2.5-flash-native-audio-preview-12-2025",
    label: "Gemini 2.5 Flash Native Audio (Legacy)",
    shortLabel: "Gemini 2.5 Flash",
    note: "Legacy lightweight native audio",
    supportsThinking: false,
  },
];

export const YANDEX_VOICES = [
  "dasha",
  "alexander",
  "kirill",
  "anton",
  "alena",
  "filipp",
  "ermil",
  "jane",
] as const;

export const YANDEX_EMOTION_SUPPORTED_VOICES = new Set([
  "alena",
  "ermil",
  "jane",
  "omazh",
  "zahar",
  "dasha",
]);

export const OPENAI_VOICES = [
  "coral",
  "sage",
  "alloy",
  "ash",
  "ballad",
  "echo",
  "fable",
  "nova",
  "onyx",
  "shimmer",
  "verse",
] as const;

export const GOOGLE_CHIRP3_PERSONAS = [
  "Aoede",
  "Kore",
  "Leda",
  "Zephyr",
  "Charon",
  "Fenrir",
  "Orus",
  "Puck",
] as const;

export const GEMINI_LIVE_VOICE_CATALOG: readonly VoiceInfo[] = [
  { id: "Puck", label: "Puck", gender: "male", note: "lively, upbeat" },
  { id: "Aoede", label: "Aoede", gender: "female", note: "natural, warm" },
  { id: "Kore", label: "Kore", gender: "female", note: "confident, clear" },
  { id: "Charon", label: "Charon", gender: "male", note: "deep, grounded" },
  { id: "Fenrir", label: "Fenrir", gender: "male", note: "energetic" },
  { id: "Leda", label: "Leda", gender: "female", note: "soft, calm" },
  { id: "Orus", label: "Orus", gender: "male", note: "steady, composed" },
  { id: "Zephyr", label: "Zephyr", gender: "female", note: "light, crisp" },
];

export const STATIC_VOICE_CATALOG: Record<CloudTtsProviderId, readonly VoiceInfo[]> = {
  yandex: [
    { id: "alexander", label: "Alexander", gender: "male", note: "clear, crisp Russian" },
    { id: "dasha", label: "Dasha", gender: "female", note: "modern, natural Russian" },
    { id: "kirill", label: "Kirill", gender: "male", note: "neutral, calm" },
    { id: "anton", label: "Anton", gender: "male", note: "expressive" },
    { id: "alena", label: "Alena", gender: "female", note: "warm (supports friendly/neutral)" },
    { id: "filipp", label: "Filipp", gender: "male", note: "deep" },
    { id: "ermil", label: "Ermil", gender: "male", note: "steady (supports friendly/neutral)" },
    { id: "jane", label: "Jane", gender: "female", note: "classic (supports friendly/neutral)" },
  ],
  elevenlabs: [
    { id: "EXAVITQu4vr4xnSDxMaL", label: "Sarah", gender: "female", note: "warm, multilingual" },
    { id: "JBFqnCBsd6RMkjVDRZzb", label: "George", gender: "male", note: "expressive, multilingual" },
    { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel", gender: "female", note: "clear, neutral" },
    { id: "pNInz6obpgDQGcFmaJgB", label: "Adam", gender: "male", note: "deep, narrator" },
    { id: "XrExE9yKIg1WjnnlVkGX", label: "Matilda", gender: "female", note: "conversational" },
  ],
  openai: [
    { id: "coral", label: "Coral", gender: "female", note: "lively, conversational" },
    { id: "sage", label: "Sage", gender: "female", note: "calm, analytical" },
    { id: "ash", label: "Ash", gender: "male", note: "crisp, technical" },
    { id: "alloy", label: "Alloy", gender: "neutral", note: "balanced" },
    { id: "ballad", label: "Ballad", gender: "male", note: "soft, expressive" },
    { id: "echo", label: "Echo", gender: "male", note: "steady" },
    { id: "fable", label: "Fable", gender: "neutral", note: "narrative" },
    { id: "nova", label: "Nova", gender: "female", note: "energetic" },
    { id: "onyx", label: "Onyx", gender: "male", note: "deep, confident" },
    { id: "shimmer", label: "Shimmer", gender: "female", note: "bright" },
    { id: "verse", label: "Verse", gender: "male", note: "dynamic" },
  ],
  google: [
    { id: "Aoede", label: "Aoede (Chirp 3 HD)", gender: "female", note: "natural generative" },
    { id: "Kore", label: "Kore (Chirp 3 HD)", gender: "female", note: "confident" },
    { id: "Leda", label: "Leda (Chirp 3 HD)", gender: "female", note: "soft" },
    { id: "Zephyr", label: "Zephyr (Chirp 3 HD)", gender: "female", note: "light" },
    { id: "Charon", label: "Charon (Chirp 3 HD)", gender: "male", note: "deep" },
    { id: "Fenrir", label: "Fenrir (Chirp 3 HD)", gender: "male", note: "energetic" },
    { id: "Orus", label: "Orus (Chirp 3 HD)", gender: "male", note: "calm" },
    { id: "Puck", label: "Puck (Chirp 3 HD)", gender: "male", note: "lively" },
  ],
};

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  voicePreset: "zero-config",
  voiceEngine: "cascade",
  sttProvider: "bb-builtin",
  ttsProvider: "browser",
  language: "auto",
  inputMode: "hands-free",
  bargeInEnabled: true,
  liveSilenceGating: true,
  geminiLiveModel: DEFAULT_GEMINI_LIVE_MODEL,
  geminiLiveThinkingLevel: DEFAULT_GEMINI_LIVE_THINKING_LEVEL,
  geminiLiveVoice: "Puck",
  defaultAgentProviderId: "",
  defaultAgentModel: "",
  defaultAgentReasoningLevel: "",
  yandexVoice: "alexander",
  yandexEmotion: "neutral",
  yandexFolderId: "",
  elevenlabsVoiceId: "EXAVITQu4vr4xnSDxMaL",
  openaiTtsModel: "gpt-4o-mini-tts",
  openaiSttModel: "gpt-4o-mini-transcribe",
  openaiVoice: "coral",
  openaiBaseUrl: "https://api.openai.com/v1",
  googleVoice: "Aoede",
  googleProjectId: "",
  googleLocation: "eu",
  speechSpeed: 1.05,
  vadSensitivity: 3.0,
  vadSilenceMs: 700,
  voiceSystemPrompt: DEFAULT_VOICE_SYSTEM_PROMPT,
};

export interface ResolvedVoiceSettings extends VoicePreferences {
  geminiApiKey: string;
  yandexApiKey: string;
  elevenlabsApiKey: string;
  openaiApiKey: string;
  googleApiKey: string;
}

/**
 * Extracts the language-agnostic Chirp 3 HD persona name from either
 * `"Aoede"` or legacy `"ru-RU-Chirp3-HD-Aoede"` / `"en-US-Chirp3-HD-Aoede"`.
 */
export function extractGoogleChirp3Persona(voice: string): string | null {
  const trimmed = voice.trim();
  if (!trimmed) return null;
  if ((GOOGLE_CHIRP3_PERSONAS as readonly string[]).includes(trimmed)) {
    return trimmed;
  }
  const match = /^[a-z]{2}-[A-Z]{2}-Chirp3-HD-([A-Za-z0-9]+)$/.exec(trimmed);
  if (match?.[1]) {
    return match[1];
  }
  return null;
}

export function deriveVoicePreset(prefs: {
  voiceEngine: VoiceEngineMode;
  sttProvider: SttProviderId;
  ttsProvider: TtsProviderId;
}): VoicePresetMode {
  if (prefs.voiceEngine === "gemini-live") {
    return "gemini-live";
  }
  if (prefs.sttProvider === "bb-builtin" && prefs.ttsProvider === "browser") {
    return "zero-config";
  }
  return "studio-cascade";
}

export function normalizeSettings(raw: Record<string, unknown>): ResolvedVoiceSettings {
  const str = (key: string, fallback = ""): string => {
    const val = raw[key];
    return typeof val === "string" ? val.trim() : fallback;
  };
  const num = (key: string, fallback: number, min?: number, max?: number): number => {
    const val = raw[key];
    if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
    let clamped = val;
    if (typeof min === "number") clamped = Math.max(min, clamped);
    if (typeof max === "number") clamped = Math.min(max, clamped);
    return clamped;
  };
  const bool = (key: string, fallback: boolean): boolean => {
    const val = raw[key];
    return typeof val === "boolean" ? val : fallback;
  };

  const engineRaw = str("voiceEngine", DEFAULT_VOICE_PREFERENCES.voiceEngine);
  const voiceEngine: VoiceEngineMode = (VOICE_ENGINE_MODES as readonly string[]).includes(engineRaw)
    ? (engineRaw as VoiceEngineMode)
    : "cascade";

  const sttRaw = str("sttProvider", DEFAULT_VOICE_PREFERENCES.sttProvider);
  const sttProvider: SttProviderId = (STT_PROVIDER_IDS as readonly string[]).includes(sttRaw)
    ? (sttRaw as SttProviderId)
    : "bb-builtin";

  const ttsRaw = str("ttsProvider", DEFAULT_VOICE_PREFERENCES.ttsProvider);
  const ttsProvider: TtsProviderId = (TTS_PROVIDER_IDS as readonly string[]).includes(ttsRaw)
    ? (ttsRaw as TtsProviderId)
    : "browser";

  const presetRaw = str("voicePreset", "");
  const derivedPreset = deriveVoicePreset({ voiceEngine, sttProvider, ttsProvider });
  const voicePreset: VoicePresetMode =
    (VOICE_PRESET_MODES as readonly string[]).includes(presetRaw) &&
    ((presetRaw === "gemini-live" && voiceEngine === "gemini-live") ||
      (presetRaw === "zero-config" && voiceEngine === "cascade" && sttProvider === "bb-builtin" && ttsProvider === "browser") ||
      (presetRaw === "studio-cascade" && voiceEngine === "cascade"))
      ? (presetRaw as VoicePresetMode)
      : derivedPreset;

  const langRaw = str("language", DEFAULT_VOICE_PREFERENCES.language);
  const language: VoiceLanguage = (VOICE_LANGUAGES as readonly string[]).includes(langRaw)
    ? (langRaw as VoiceLanguage)
    : "auto";

  const modeRaw = str("inputMode", DEFAULT_VOICE_PREFERENCES.inputMode);
  const inputMode: VoiceInputMode = (VOICE_INPUT_MODES as readonly string[]).includes(modeRaw)
    ? (modeRaw as VoiceInputMode)
    : "hands-free";

  const openaiTtsRaw = str("openaiTtsModel", DEFAULT_VOICE_PREFERENCES.openaiTtsModel);
  const openaiTtsModel =
    openaiTtsRaw === "tts-1" || openaiTtsRaw === "tts-1-hd" ? openaiTtsRaw : "gpt-4o-mini-tts";

  const openaiSttRaw = str("openaiSttModel", DEFAULT_VOICE_PREFERENCES.openaiSttModel);
  const openaiSttModel = openaiSttRaw === "whisper-1" ? "whisper-1" : "gpt-4o-mini-transcribe";

  const yandexEmotionRaw = str("yandexEmotion", DEFAULT_VOICE_PREFERENCES.yandexEmotion);
  const yandexEmotion = yandexEmotionRaw === "good" ? "good" : "neutral";

  const rawGoogleVoice = str("googleVoice", DEFAULT_VOICE_PREFERENCES.googleVoice) || "Aoede";
  const googleVoice = extractGoogleChirp3Persona(rawGoogleVoice) ?? rawGoogleVoice;

  const rawBaseUrl = str("openaiBaseUrl", DEFAULT_VOICE_PREFERENCES.openaiBaseUrl);
  let openaiBaseUrl = DEFAULT_VOICE_PREFERENCES.openaiBaseUrl;
  if (rawBaseUrl) {
    try {
      const parsed = new URL(rawBaseUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        openaiBaseUrl = rawBaseUrl;
      }
    } catch {
      // keep default
    }
  }

  const thinkingRaw = str(
    "geminiLiveThinkingLevel",
    DEFAULT_VOICE_PREFERENCES.geminiLiveThinkingLevel,
  ).toUpperCase();
  const geminiLiveThinkingLevel: GeminiLiveThinkingLevel = (
    GEMINI_LIVE_THINKING_LEVELS as readonly string[]
  ).includes(thinkingRaw)
    ? (thinkingRaw as GeminiLiveThinkingLevel)
    : DEFAULT_GEMINI_LIVE_THINKING_LEVEL;

  return {
    voicePreset,
    voiceEngine,
    geminiApiKey: str("geminiApiKey"),
    geminiLiveModel: str("geminiLiveModel", DEFAULT_GEMINI_LIVE_MODEL) || DEFAULT_GEMINI_LIVE_MODEL,
    geminiLiveThinkingLevel,
    geminiLiveVoice: str("geminiLiveVoice", "Puck") || "Puck",
    defaultAgentProviderId: str("defaultAgentProviderId"),
    defaultAgentModel: str("defaultAgentModel"),
    defaultAgentReasoningLevel: str("defaultAgentReasoningLevel"),
    sttProvider,
    ttsProvider,
    language,
    yandexVoice: str("yandexVoice", "alexander") || "alexander",
    yandexEmotion,
    elevenlabsVoiceId: str("elevenlabsVoiceId", "EXAVITQu4vr4xnSDxMaL") || "EXAVITQu4vr4xnSDxMaL",
    openaiTtsModel,
    openaiSttModel,
    openaiVoice: str("openaiVoice", "coral") || "coral",
    googleVoice,
    speechSpeed: num("speechSpeed", 1.05, 0.5, 2.0),
    inputMode,
    bargeInEnabled: bool("bargeInEnabled", true),
    liveSilenceGating: bool("liveSilenceGating", true),
    vadSensitivity: num("vadSensitivity", 3.0, 1.5, 5.0),
    vadSilenceMs: Math.round(num("vadSilenceMs", 700, 400, 3000)),
    voiceSystemPrompt:
      str("voiceSystemPrompt", DEFAULT_VOICE_SYSTEM_PROMPT) || DEFAULT_VOICE_SYSTEM_PROMPT,
    yandexApiKey: str("yandexApiKey"),
    yandexFolderId: str("yandexFolderId"),
    elevenlabsApiKey: str("elevenlabsApiKey"),
    openaiApiKey: str("openaiApiKey"),
    openaiBaseUrl,
    googleApiKey: str("googleApiKey"),
    googleProjectId: str("googleProjectId"),
    googleLocation: str("googleLocation", "eu") || "eu",
  };
}

export function extractPreferencesFromSettings(s: ResolvedVoiceSettings): VoicePreferences {
  return {
    voicePreset: s.voicePreset,
    voiceEngine: s.voiceEngine,
    sttProvider: s.sttProvider,
    ttsProvider: s.ttsProvider,
    language: s.language,
    inputMode: s.inputMode,
    bargeInEnabled: s.bargeInEnabled,
    liveSilenceGating: s.liveSilenceGating,
    geminiLiveModel: s.geminiLiveModel,
    geminiLiveThinkingLevel: s.geminiLiveThinkingLevel,
    geminiLiveVoice: s.geminiLiveVoice,
    defaultAgentProviderId: s.defaultAgentProviderId,
    defaultAgentModel: s.defaultAgentModel,
    defaultAgentReasoningLevel: s.defaultAgentReasoningLevel,
    yandexVoice: s.yandexVoice,
    yandexEmotion: s.yandexEmotion,
    yandexFolderId: s.yandexFolderId,
    elevenlabsVoiceId: s.elevenlabsVoiceId,
    openaiTtsModel: s.openaiTtsModel,
    openaiSttModel: s.openaiSttModel,
    openaiVoice: s.openaiVoice,
    openaiBaseUrl: s.openaiBaseUrl,
    googleVoice: s.googleVoice,
    googleProjectId: s.googleProjectId,
    googleLocation: s.googleLocation,
    speechSpeed: s.speechSpeed,
    vadSensitivity: s.vadSensitivity,
    vadSilenceMs: s.vadSilenceMs,
    voiceSystemPrompt: s.voiceSystemPrompt,
  };
}

export function mergeVoicePreferences(
  current: VoicePreferences,
  patch: VoicePreferencesPatch,
): VoicePreferences {
  const mergedRaw: Record<string, unknown> = {
    ...current,
    ...patch,
  };

  // If caller explicitly changed voicePreset without specifying engine/stt/tts, align them cleanly
  if (patch.voicePreset && !patch.voiceEngine) {
    if (patch.voicePreset === "gemini-live") {
      mergedRaw.voiceEngine = "gemini-live";
    } else if (patch.voicePreset === "zero-config") {
      mergedRaw.voiceEngine = "cascade";
      if (!patch.sttProvider) mergedRaw.sttProvider = "bb-builtin";
      if (!patch.ttsProvider) mergedRaw.ttsProvider = "browser";
    } else if (patch.voicePreset === "studio-cascade") {
      mergedRaw.voiceEngine = "cascade";
    }
  } else if (
    !patch.voicePreset &&
    (patch.voiceEngine !== undefined ||
      patch.sttProvider !== undefined ||
      patch.ttsProvider !== undefined)
  ) {
    delete mergedRaw.voicePreset;
  }

  return extractPreferencesFromSettings(normalizeSettings(mergedRaw));
}

export function isGeminiLiveReady(s: ResolvedVoiceSettings): boolean {
  return s.geminiApiKey.length > 0 || s.googleApiKey.length > 0;
}

export function getEffectiveGeminiApiKey(s: ResolvedVoiceSettings): string {
  return s.geminiApiKey || s.googleApiKey;
}

export function isSttProviderReady(provider: SttProviderId, s: ResolvedVoiceSettings): boolean {
  switch (provider) {
    case "bb-builtin":
      return true;
    case "yandex":
      return s.yandexApiKey.length > 0;
    case "openai":
      return s.openaiApiKey.length > 0;
    case "elevenlabs":
      return s.elevenlabsApiKey.length > 0;
    case "google":
      return s.googleApiKey.length > 0 && s.googleProjectId.length > 0;
  }
}

export function isTtsProviderReady(provider: TtsProviderId, s: ResolvedVoiceSettings): boolean {
  switch (provider) {
    case "browser":
      return true;
    case "yandex":
      return s.yandexApiKey.length > 0;
    case "elevenlabs":
      return s.elevenlabsApiKey.length > 0;
    case "openai":
      return s.openaiApiKey.length > 0;
    case "google":
      return s.googleApiKey.length > 0;
  }
}

export function getActiveVoiceName(
  s: ResolvedVoiceSettings,
  effectiveEngine: VoiceEngineMode,
  effectiveTts: TtsProviderId,
  voiceOverride?: string,
): string {
  if (voiceOverride?.trim()) return voiceOverride.trim();
  if (effectiveEngine === "gemini-live") {
    return s.geminiLiveVoice;
  }
  switch (effectiveTts) {
    case "yandex":
      return s.yandexVoice;
    case "elevenlabs":
      return s.elevenlabsVoiceId;
    case "openai":
      return s.openaiVoice;
    case "google":
      return s.googleVoice;
    case "browser":
      return "browser";
  }
}

export function resolveEffectiveProviders(
  s: ResolvedVoiceSettings,
  overrides?: {
    engine?: VoiceEngineMode;
    sttProvider?: SttProviderId;
    ttsProvider?: TtsProviderId;
  },
): {
  effectiveEngine: VoiceEngineMode;
  effectiveStt: SttProviderId;
  effectiveTts: TtsProviderId;
  warnings: string[];
} {
  const requestedEngine = overrides?.engine ?? s.voiceEngine;
  const requestedStt = overrides?.sttProvider ?? s.sttProvider;
  const requestedTts = overrides?.ttsProvider ?? s.ttsProvider;
  const warnings: string[] = [];

  let effectiveEngine = requestedEngine;
  if (requestedEngine === "gemini-live" && !isGeminiLiveReady(s)) {
    effectiveEngine = "cascade";
    warnings.push(
      "Gemini API key is not configured — falling back to Cascade mode.",
    );
  }

  let effectiveStt = requestedStt;
  if (!isSttProviderReady(requestedStt, s)) {
    effectiveStt = "bb-builtin";
    if (effectiveEngine === "cascade") {
      warnings.push(
        `Missing credentials for STT provider "${requestedStt}" — using BB Built-in STT.`,
      );
    }
  }

  let effectiveTts = requestedTts;
  if (!isTtsProviderReady(requestedTts, s)) {
    effectiveTts = "browser";
    if (effectiveEngine === "cascade") {
      warnings.push(
        `Missing API key for TTS provider "${requestedTts}" — using browser speech synthesis.`,
      );
    }
  }

  return { effectiveEngine, effectiveStt, effectiveTts, warnings };
}

export function buildConfigStatus(
  s: ResolvedVoiceSettings,
  pluginId = "voice-buddy",
): ConfigStatusOutput {
  const { effectiveEngine, effectiveStt, effectiveTts, warnings } = resolveEffectiveProviders(s);

  const sttReady: Record<SttProviderId, boolean> = {
    "bb-builtin": isSttProviderReady("bb-builtin", s),
    yandex: isSttProviderReady("yandex", s),
    openai: isSttProviderReady("openai", s),
    elevenlabs: isSttProviderReady("elevenlabs", s),
    google: isSttProviderReady("google", s),
  };

  const ttsReady: Record<TtsProviderId, boolean> = {
    browser: isTtsProviderReady("browser", s),
    yandex: isTtsProviderReady("yandex", s),
    elevenlabs: isTtsProviderReady("elevenlabs", s),
    openai: isTtsProviderReady("openai", s),
    google: isTtsProviderReady("google", s),
  };

  return {
    voicePreset: s.voicePreset,
    voiceEngine: s.voiceEngine,
    effectiveEngine,
    sttProvider: s.sttProvider,
    ttsProvider: s.ttsProvider,
    effectiveStt,
    effectiveTts,
    language: s.language,
    inputMode: s.inputMode,
    bargeInEnabled: s.bargeInEnabled,
    liveSilenceGating: s.liveSilenceGating,
    speechSpeed: s.speechSpeed,
    vadSensitivity: s.vadSensitivity,
    vadSilenceMs: s.vadSilenceMs,
    voiceSystemPrompt: s.voiceSystemPrompt,
    yandexFolderId: s.yandexFolderId,
    openaiBaseUrl: s.openaiBaseUrl,
    googleProjectId: s.googleProjectId,
    googleLocation: s.googleLocation,
    voices: {
      yandex: s.yandexVoice,
      yandexEmotion: s.yandexEmotion,
      elevenlabs: s.elevenlabsVoiceId,
      openai: s.openaiVoice,
      openaiTtsModel: s.openaiTtsModel,
      openaiSttModel: s.openaiSttModel,
      google: s.googleVoice,
      geminiLive: s.geminiLiveVoice,
      geminiLiveModel: s.geminiLiveModel,
      geminiLiveThinkingLevel: s.geminiLiveThinkingLevel,
    },
    defaultAgent: {
      providerId: s.defaultAgentProviderId,
      model: s.defaultAgentModel,
      reasoningLevel: s.defaultAgentReasoningLevel,
    },
    keys: {
      geminiApiKey: s.geminiApiKey.length > 0,
      yandexApiKey: s.yandexApiKey.length > 0,
      yandexFolderId: s.yandexFolderId.length > 0,
      elevenlabsApiKey: s.elevenlabsApiKey.length > 0,
      openaiApiKey: s.openaiApiKey.length > 0,
      googleApiKey: s.googleApiKey.length > 0,
      googleProjectId: s.googleProjectId.length > 0,
    },
    providersReady: {
      geminiLive: isGeminiLiveReady(s),
      stt: sttReady,
      tts: ttsReady,
    },
    ready: true,
    warnings,
    wsPath: `/api/v1/plugins/${pluginId}/http/ws`,
  };
}
