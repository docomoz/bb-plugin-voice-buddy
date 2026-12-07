import { z } from "zod";

export const VOICE_PRESET_MODES = [
  "zero-config",
  "gemini-live",
  "studio-cascade",
] as const;

export const VOICE_ENGINE_MODES = ["cascade", "gemini-live"] as const;

export const STT_PROVIDER_IDS = [
  "bb-builtin",
  "yandex",
  "openai",
  "elevenlabs",
  "google",
] as const;

export const TTS_PROVIDER_IDS = [
  "browser",
  "yandex",
  "elevenlabs",
  "openai",
  "google",
] as const;

export const CLOUD_TTS_PROVIDER_IDS = [
  "yandex",
  "elevenlabs",
  "openai",
  "google",
] as const;

export const GEMINI_LIVE_VOICES = [
  "Puck",
  "Charon",
  "Kore",
  "Fenrir",
  "Aoede",
  "Leda",
  "Orus",
  "Zephyr",
] as const;

export const GEMINI_LIVE_MODELS = [
  "gemini-4-live",
  "gemini-3.8-live",
  "gemini-3.8-live-extended-thinking",
  "gemini-2.5-flash-native-audio-preview-12-2025",
] as const;

export const GEMINI_LIVE_THINKING_LEVELS = [
  "MINIMAL",
  "LOW",
  "MEDIUM",
  "HIGH",
] as const;

export const geminiLiveThinkingLevelSchema = z.enum(GEMINI_LIVE_THINKING_LEVELS);
export type GeminiLiveThinkingLevel = z.infer<typeof geminiLiveThinkingLevelSchema>;

export interface GeminiLiveModelCapabilities {
  supportsThinkingLevel: boolean;
  allowedThinkingLevels: readonly GeminiLiveThinkingLevel[];
  effectiveThinkingLevel: GeminiLiveThinkingLevel | undefined;
  toolBehavior: "NON_BLOCKING" | undefined;
  supportsResponseScheduling: boolean;
}

export function getGeminiLiveModelCapabilities(
  model: string,
  requestedThinkingLevel?: GeminiLiveThinkingLevel,
): GeminiLiveModelCapabilities {
  const lower = model.trim().toLowerCase();

  if (lower.includes("gemini-4")) {
    const allowed: readonly GeminiLiveThinkingLevel[] = ["MINIMAL", "LOW", "MEDIUM", "HIGH"];
    const effective: GeminiLiveThinkingLevel | undefined =
      requestedThinkingLevel && allowed.includes(requestedThinkingLevel)
        ? requestedThinkingLevel
        : undefined;
    const isThinkingActive = Boolean(effective && effective !== "MINIMAL");
    return {
      supportsThinkingLevel: true,
      allowedThinkingLevels: allowed,
      effectiveThinkingLevel: effective,
      toolBehavior: "NON_BLOCKING",
      // Google Gemini 4 Live forbids FunctionResponse.scheduling when thinking is active (> MINIMAL)
      supportsResponseScheduling: !isThinkingActive,
    };
  }

  if (lower.includes("extended-thinking")) {
    const allowed: readonly GeminiLiveThinkingLevel[] = ["LOW", "MEDIUM", "HIGH"];
    const effective: GeminiLiveThinkingLevel | undefined = requestedThinkingLevel
      ? allowed.includes(requestedThinkingLevel)
        ? requestedThinkingLevel
        : "LOW"
      : undefined;
    return {
      supportsThinkingLevel: true,
      allowedThinkingLevels: allowed,
      effectiveThinkingLevel: effective,
      toolBehavior: "NON_BLOCKING",
      supportsResponseScheduling: false,
    };
  }

  if (lower.includes("gemini-3.8")) {
    return {
      supportsThinkingLevel: false,
      allowedThinkingLevels: [],
      effectiveThinkingLevel: undefined,
      toolBehavior: "NON_BLOCKING",
      supportsResponseScheduling: true,
    };
  }

  // Legacy 2.5 Flash Native Audio & 3.1 Flash Live Preview: blocking tools, no thinkingLevel
  return {
    supportsThinkingLevel: false,
    allowedThinkingLevels: [],
    effectiveThinkingLevel: undefined,
    toolBehavior: undefined,
    supportsResponseScheduling: false,
  };
}

export const VOICE_LANGUAGES = ["ru-RU", "en-US", "auto"] as const;
export const VOICE_INPUT_MODES = ["hands-free", "push-to-talk"] as const;

export const VOICE_SESSION_STATES = [
  "idle",
  "listening",
  "transcribing",
  "thinking",
  "tool_use",
  "speaking",
  "error",
] as const;

export const voicePresetModeSchema = z.enum(VOICE_PRESET_MODES);
export const voiceEngineModeSchema = z.enum(VOICE_ENGINE_MODES);
export const sttProviderIdSchema = z.enum(STT_PROVIDER_IDS);
export const ttsProviderIdSchema = z.enum(TTS_PROVIDER_IDS);
export const cloudTtsProviderIdSchema = z.enum(CLOUD_TTS_PROVIDER_IDS);
export const voiceLanguageSchema = z.enum(VOICE_LANGUAGES);
export const voiceInputModeSchema = z.enum(VOICE_INPUT_MODES);
export const voiceSessionStateSchema = z.enum(VOICE_SESSION_STATES);

export type VoicePresetMode = z.infer<typeof voicePresetModeSchema>;
export type VoiceEngineMode = z.infer<typeof voiceEngineModeSchema>;
export type SttProviderId = z.infer<typeof sttProviderIdSchema>;
export type TtsProviderId = z.infer<typeof ttsProviderIdSchema>;
export type CloudTtsProviderId = z.infer<typeof cloudTtsProviderIdSchema>;
export type VoiceLanguage = z.infer<typeof voiceLanguageSchema>;
export type VoiceInputMode = z.infer<typeof voiceInputModeSchema>;
export type VoiceSessionState = z.infer<typeof voiceSessionStateSchema>;

export const voiceScopeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("thread"),
    threadId: z.string().min(1),
  }),
  z.object({
    kind: z.literal("new-thread"),
    projectId: z.string().min(1).nullable(),
  }),
  z.object({
    kind: z.literal("queued-message"),
    threadId: z.string().min(1),
  }),
]);

export type VoiceScope = z.infer<typeof voiceScopeSchema>;

export const voiceSelectionSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    environment: z.record(z.string(), z.unknown()).optional(),
    providerId: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    reasoningLevel: z.string().min(1).optional(),
    serviceTier: z.string().min(1).optional(),
    permissionMode: z.enum(["accept-edits", "auto", "full"]).optional(),
  })
  .nullable()
  .optional();

export type VoiceSelection = z.infer<typeof voiceSelectionSchema>;

export const sessionOverridesSchema = z.object({
  engine: voiceEngineModeSchema.optional(),
  sttProvider: sttProviderIdSchema.optional(),
  ttsProvider: ttsProviderIdSchema.optional(),
  inputMode: voiceInputModeSchema.optional(),
  bargeInEnabled: z.boolean().optional(),
  voiceId: z.string().min(1).max(128).optional(),
  geminiLiveModel: z.string().min(3).max(128).optional(),
  geminiLiveThinkingLevel: geminiLiveThinkingLevelSchema.optional(),
  selection: voiceSelectionSchema,
});

export type SessionOverrides = z.infer<typeof sessionOverridesSchema>;

export const clientWsMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.start"),
    sessionId: z.string().min(1).max(128).optional(),
    scope: voiceScopeSchema,
    selection: voiceSelectionSchema,
    overrides: sessionOverridesSchema.optional(),
    clientLocale: z.string().max(32).optional(),
  }),
  z.object({
    type: z.literal("session.update"),
    overrides: sessionOverridesSchema,
  }),
  z.object({
    type: z.literal("text.send"),
    text: z.string().min(1).max(8000),
  }),
  z.object({
    type: z.literal("live.audio_end"),
  }),
  z.object({
    type: z.literal("turn.interrupt"),
    reason: z.enum(["barge_in", "user_stop", "mute"]).optional(),
  }),
  z.object({
    type: z.literal("delegation.cancel"),
  }),
  z.object({
    type: z.literal("ping"),
    ts: z.number().finite(),
  }),
]);

export type ClientWsMessage = z.infer<typeof clientWsMessageSchema>;

export type VoiceErrorCode =
  | "STT_FAILED"
  | "TTS_FAILED"
  | "LIVE_FAILED"
  | "THREAD_FAILED"
  | "CONFIG_ERROR"
  | "AUDIO_TOO_SHORT"
  | "AUDIO_TOO_LONG"
  | "EMPTY_TRANSCRIPT"
  | "BAD_MESSAGE";

export type ServerWsMessage =
  | {
      type: "session.ready";
      sessionId: string;
      threadId: string | null;
      turnGeneration: number;
      effectiveEngine: VoiceEngineMode;
      effectiveStt: SttProviderId;
      effectiveTts: TtsProviderId;
      activeVoice: string;
      effectiveGeminiLiveModel?: string;
      effectiveGeminiLiveThinkingLevel?: GeminiLiveThinkingLevel;
      effectiveSelection?: VoiceSelection;
      fallbackNotice?: string;
    }
  | {
      type: "state";
      state: VoiceSessionState;
      turnGeneration: number;
      detail?: string;
      threadId?: string | null;
    }
  | {
      type: "delegation.status";
      active: boolean;
      taskId?: string;
      taskSummary?: string;
      toolLabel?: string;
      startedAt?: number;
      queuedCount?: number;
    }
  | {
      type: "thread.bound";
      threadId: string;
      projectId: string;
      title?: string;
    }
  | {
      type: "transcript.user";
      utteranceSeq: number;
      turnGeneration: number;
      text: string;
    }
  | {
      type: "transcript.assistant_delta";
      turnGeneration: number;
      itemId: string;
      delta: string;
    }
  | {
      type: "transcript.assistant_done";
      turnGeneration: number;
      text: string;
    }
  | {
      type: "audio.browser_tts";
      turnGeneration: number;
      chunkSeq: number;
      text: string;
      lang: string;
      rate: number;
    }
  | {
      type: "audio.end";
      turnGeneration: number;
      totalChunks: number;
    }
  | {
      type: "turn.interrupted";
      turnGeneration: number;
    }
  | {
      type: "error";
      code: VoiceErrorCode;
      message: string;
      recoverable: boolean;
      turnGeneration: number;
    }
  | {
      type: "pong";
      ts: number;
    };

// Binary wire protocol constants
export const CLIENT_AUDIO_HEADER_BYTES = 8;
export const CLIENT_AUDIO_FLAG_BARGE_IN = 1 << 0;
/** When set, payload is raw 16kHz mono PCM16 LE streaming chunk for Gemini Live (no WAV header). */
export const CLIENT_AUDIO_FLAG_LIVE_STREAM = 1 << 1;
export const MAX_CLIENT_AUDIO_BYTES = 20 * 1024 * 1024;

export const SERVER_AUDIO_MAGIC = [0x42, 0x42, 0x56, 0x42] as const; // "BBVB"
export const SERVER_AUDIO_HEADER_BYTES = 16;

export const AUDIO_CODEC_WAV = 1 as const;
export const AUDIO_CODEC_MP3 = 2 as const;
/** Raw 24 kHz mono signed 16-bit LE PCM (native Gemini Live output — zero-latency playback). */
export const AUDIO_CODEC_PCM24 = 3 as const;

export type BinaryAudioCodecCode =
  | typeof AUDIO_CODEC_WAV
  | typeof AUDIO_CODEC_MP3
  | typeof AUDIO_CODEC_PCM24;
export type AudioCodecName = "wav" | "mp3" | "pcm24";

export function codecNameToCode(codec: AudioCodecName): BinaryAudioCodecCode {
  if (codec === "wav") return AUDIO_CODEC_WAV;
  if (codec === "mp3") return AUDIO_CODEC_MP3;
  return AUDIO_CODEC_PCM24;
}

export function codecCodeToName(code: number): AudioCodecName | null {
  if (code === AUDIO_CODEC_WAV) return "wav";
  if (code === AUDIO_CODEC_MP3) return "mp3";
  if (code === AUDIO_CODEC_PCM24) return "pcm24";
  return null;
}

export function encodeClientAudioFrame(
  utteranceSeq: number,
  audioBytes: Uint8Array,
  opts?: { bargeIn?: boolean; liveStream?: boolean },
): Uint8Array {
  const out = new Uint8Array(CLIENT_AUDIO_HEADER_BYTES + audioBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let flags = 0;
  if (opts?.bargeIn) flags |= CLIENT_AUDIO_FLAG_BARGE_IN;
  if (opts?.liveStream) flags |= CLIENT_AUDIO_FLAG_LIVE_STREAM;
  view.setUint32(0, utteranceSeq >>> 0, true);
  view.setUint32(4, flags >>> 0, true);
  out.set(audioBytes, CLIENT_AUDIO_HEADER_BYTES);
  return out;
}

export interface DecodedClientAudioFrame {
  utteranceSeq: number;
  bargeIn: boolean;
  liveStream: boolean;
  wavBytes: Uint8Array;
}

export function decodeClientAudioFrame(frame: Uint8Array): DecodedClientAudioFrame | null {
  if (frame.byteLength <= CLIENT_AUDIO_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const utteranceSeq = view.getUint32(0, true);
  const flags = view.getUint32(4, true);
  return {
    utteranceSeq,
    bargeIn: (flags & CLIENT_AUDIO_FLAG_BARGE_IN) !== 0,
    liveStream: (flags & CLIENT_AUDIO_FLAG_LIVE_STREAM) !== 0,
    wavBytes: frame.subarray(CLIENT_AUDIO_HEADER_BYTES),
  };
}

export function encodeServerAudioFrame(params: {
  turnGeneration: number;
  chunkSeq: number;
  codec: AudioCodecName;
  audioBytes: Uint8Array;
}): Uint8Array {
  const out = new Uint8Array(SERVER_AUDIO_HEADER_BYTES + params.audioBytes.byteLength);
  out[0] = SERVER_AUDIO_MAGIC[0];
  out[1] = SERVER_AUDIO_MAGIC[1];
  out[2] = SERVER_AUDIO_MAGIC[2];
  out[3] = SERVER_AUDIO_MAGIC[3];
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(4, params.turnGeneration >>> 0, true);
  view.setUint32(8, params.chunkSeq >>> 0, true);
  out[12] = codecNameToCode(params.codec);
  out[13] = 0;
  out[14] = 0;
  out[15] = 0;
  out.set(params.audioBytes, SERVER_AUDIO_HEADER_BYTES);
  return out;
}

export interface DecodedServerAudioFrame {
  turnGeneration: number;
  chunkSeq: number;
  codec: AudioCodecName;
  audioBytes: Uint8Array;
}

export function decodeServerAudioFrame(frame: Uint8Array): DecodedServerAudioFrame | null {
  if (frame.byteLength <= SERVER_AUDIO_HEADER_BYTES) {
    return null;
  }
  if (
    frame[0] !== SERVER_AUDIO_MAGIC[0] ||
    frame[1] !== SERVER_AUDIO_MAGIC[1] ||
    frame[2] !== SERVER_AUDIO_MAGIC[2] ||
    frame[3] !== SERVER_AUDIO_MAGIC[3]
  ) {
    return null;
  }
  const codec = codecCodeToName(frame[12]!);
  if (!codec) return null;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    turnGeneration: view.getUint32(4, true),
    chunkSeq: view.getUint32(8, true),
    codec,
    audioBytes: frame.subarray(SERVER_AUDIO_HEADER_BYTES),
  };
}
