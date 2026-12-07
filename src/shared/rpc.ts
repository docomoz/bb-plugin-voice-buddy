import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  cloudTtsProviderIdSchema,
  geminiLiveThinkingLevelSchema,
  sttProviderIdSchema,
  ttsProviderIdSchema,
  voiceEngineModeSchema,
  voiceInputModeSchema,
  voiceLanguageSchema,
  voicePresetModeSchema,
  voiceSessionStateSchema,
} from "./protocol.js";

export const voiceInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  gender: z.enum(["female", "male", "neutral"]).optional(),
  note: z.string().optional(),
});

export type VoiceInfo = z.infer<typeof voiceInfoSchema>;

export const voicePreferencesSchema = z.object({
  voicePreset: voicePresetModeSchema,
  voiceEngine: voiceEngineModeSchema,
  sttProvider: sttProviderIdSchema,
  ttsProvider: ttsProviderIdSchema,
  language: voiceLanguageSchema,
  inputMode: voiceInputModeSchema,
  bargeInEnabled: z.boolean(),
  liveSilenceGating: z.boolean(),
  geminiLiveModel: z.string().min(3).max(128),
  geminiLiveThinkingLevel: geminiLiveThinkingLevelSchema,
  geminiLiveVoice: z.string().min(1).max(64),
  defaultAgentProviderId: z.string().max(64),
  defaultAgentModel: z.string().max(128),
  defaultAgentReasoningLevel: z.string().max(32),
  yandexVoice: z.string().min(1).max(64),
  yandexEmotion: z.enum(["neutral", "good"]),
  yandexFolderId: z.string().max(128),
  elevenlabsVoiceId: z.string().min(1).max(128),
  openaiTtsModel: z.enum(["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]),
  openaiSttModel: z.enum(["gpt-4o-mini-transcribe", "whisper-1"]),
  openaiVoice: z.string().min(1).max(64),
  openaiBaseUrl: z.string().url(),
  googleVoice: z.string().min(1).max(64),
  googleProjectId: z.string().max(128),
  googleLocation: z.string().min(2).max(32),
  speechSpeed: z.number().min(0.5).max(2.0),
  vadSensitivity: z.number().min(1.5).max(5.0),
  vadSilenceMs: z.number().int().min(400).max(3000),
  voiceSystemPrompt: z.string().min(1).max(4000),
});

export const voicePreferencesPatchSchema = voicePreferencesSchema.partial().strict();

export type VoicePreferences = z.infer<typeof voicePreferencesSchema>;
export type VoicePreferencesPatch = z.infer<typeof voicePreferencesPatchSchema>;

export const configStatusOutputSchema = z.object({
  voicePreset: voicePresetModeSchema,
  voiceEngine: voiceEngineModeSchema,
  effectiveEngine: voiceEngineModeSchema,
  sttProvider: sttProviderIdSchema,
  ttsProvider: ttsProviderIdSchema,
  effectiveStt: sttProviderIdSchema,
  effectiveTts: ttsProviderIdSchema,
  language: voiceLanguageSchema,
  inputMode: voiceInputModeSchema,
  bargeInEnabled: z.boolean(),
  liveSilenceGating: z.boolean(),
  speechSpeed: z.number(),
  vadSensitivity: z.number(),
  vadSilenceMs: z.number(),
  voiceSystemPrompt: z.string(),
  yandexFolderId: z.string(),
  openaiBaseUrl: z.string(),
  googleProjectId: z.string(),
  googleLocation: z.string(),
  voices: z.object({
    yandex: z.string(),
    yandexEmotion: z.string(),
    elevenlabs: z.string(),
    openai: z.string(),
    openaiTtsModel: z.string(),
    openaiSttModel: z.string(),
    google: z.string(),
    geminiLive: z.string(),
    geminiLiveModel: z.string(),
    geminiLiveThinkingLevel: geminiLiveThinkingLevelSchema,
  }),
  defaultAgent: z.object({
    providerId: z.string(),
    model: z.string(),
    reasoningLevel: z.string(),
  }),
  keys: z.object({
    geminiApiKey: z.boolean(),
    yandexApiKey: z.boolean(),
    yandexFolderId: z.boolean(),
    elevenlabsApiKey: z.boolean(),
    openaiApiKey: z.boolean(),
    googleApiKey: z.boolean(),
    googleProjectId: z.boolean(),
  }),
  providersReady: z.object({
    geminiLive: z.boolean(),
    stt: z.record(sttProviderIdSchema, z.boolean()),
    tts: z.record(ttsProviderIdSchema, z.boolean()),
  }),
  ready: z.boolean(),
  warnings: z.array(z.string()),
  wsPath: z.string(),
});

export type ConfigStatusOutput = z.infer<typeof configStatusOutputSchema>;

export const activeSessionInfoSchema = z.object({
  sessionId: z.string(),
  threadId: z.string().nullable(),
  engine: voiceEngineModeSchema,
  state: voiceSessionStateSchema,
  startedAt: z.number(),
  turnsCount: z.number(),
  effectiveStt: sttProviderIdSchema,
  effectiveTts: ttsProviderIdSchema,
});

export type ActiveSessionInfo = z.infer<typeof activeSessionInfoSchema>;

export const SECRET_KEY_NAMES = [
  "geminiApiKey",
  "openaiApiKey",
  "elevenlabsApiKey",
  "yandexApiKey",
  "googleApiKey",
] as const;

export const secretKeyNameSchema = z.enum(SECRET_KEY_NAMES);
export type SecretKeyName = z.infer<typeof secretKeyNameSchema>;

export const VOICE_BUDDY_RPC_CONTRACT = defineRpcContract({
  getConfigStatus: {
    input: z.object({}).strict(),
    output: configStatusOutputSchema,
    tags: () => ["voice-buddy:config"],
  },
  updatePreferences: {
    input: voicePreferencesPatchSchema,
    output: configStatusOutputSchema,
  },
  resetPreferences: {
    input: z.object({}).strict(),
    output: configStatusOutputSchema,
  },
  setSecretKey: {
    input: z
      .object({
        key: secretKeyNameSchema,
        value: z.string().max(512).nullable(),
      })
      .strict(),
    output: configStatusOutputSchema,
  },
  listVoices: {
    input: z
      .object({
        provider: cloudTtsProviderIdSchema,
      })
      .strict(),
    output: z.object({
      provider: cloudTtsProviderIdSchema,
      voices: z.array(voiceInfoSchema),
      fetchedLive: z.boolean(),
      warning: z.string().optional(),
    }),
  },
  testTts: {
    input: z
      .object({
        provider: cloudTtsProviderIdSchema.optional(),
        voice: z.string().min(1).max(128).optional(),
        text: z.string().min(1).max(300).optional(),
        clientLocale: z.string().max(32).optional(),
      })
      .strict(),
    output: z.object({
      ok: z.literal(true),
      provider: cloudTtsProviderIdSchema,
      voice: z.string(),
      codec: z.enum(["wav", "mp3"]),
      sampleRate: z.number(),
      audioBase64: z.string(),
      latencyMs: z.number(),
    }),
  },
  testGeminiLive: {
    input: z
      .object({
        model: z.string().min(1).max(128).optional(),
        voice: z.string().min(1).max(64).optional(),
        thinkingLevel: geminiLiveThinkingLevelSchema.optional(),
      })
      .strict(),
    output: z.object({
      ok: z.literal(true),
      model: z.string(),
      voice: z.string(),
      thinkingLevel: geminiLiveThinkingLevelSchema.optional(),
      handshakeMs: z.number(),
    }),
  },
  getActiveSessions: {
    input: z.object({}).strict(),
    output: z.object({
      sessions: z.array(activeSessionInfoSchema),
    }),
  },
});

export type VoiceBuddyRpcContract = typeof VOICE_BUDDY_RPC_CONTRACT;
