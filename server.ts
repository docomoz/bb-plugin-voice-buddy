import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  VOICE_BUDDY_RPC_CONTRACT,
  type ConfigStatusOutput,
  type SecretKeyName,
  type VoicePreferences,
  type VoicePreferencesPatch,
} from "./src/shared/rpc.js";
import type { CloudTtsProviderId } from "./src/shared/protocol.js";
import { createVoiceBuddyCli } from "./src/server/cli.js";
import { probeGeminiLiveHandshake } from "./src/server/gemini-live-bridge.js";
import {
  clearElevenLabsVoicesCache,
  fetchElevenLabsVoices,
} from "./src/server/providers/tts/elevenlabs.js";
import { runCloudTtsProvider } from "./src/server/providers/tts/index.js";
import { VoiceProviderError } from "./src/server/providers/types.js";
import { PluginSecretStore, type SecretValues } from "./src/server/secret-store.js";
import {
  DEFAULT_VOICE_PREFERENCES,
  PREFERENCES_KV_KEY,
  STATIC_VOICE_CATALOG,
  buildConfigStatus,
  extractPreferencesFromSettings,
  getEffectiveGeminiApiKey,
  mergeVoicePreferences,
  normalizeSettings,
  type ResolvedVoiceSettings,
} from "./src/server/settings.js";
import { VoiceOrchestrator } from "./src/server/voice-orchestrator.js";

const DEFAULT_RPC_TEST_PHRASE_EN =
  "Hello! BB Voice Buddy is ready to talk. Let's ship clean code.";
const DEFAULT_RPC_TEST_PHRASE_RU =
  "Привет! BB Voice Buddy готов к разговору. Давай писать чистый код.";

export default async function plugin(bb: BbPluginApi) {
  const secretStore = new PluginSecretStore(bb);

  const loadPreferences = async (): Promise<VoicePreferences> => {
    const stored = await bb.storage.kv.get<Record<string, unknown>>(PREFERENCES_KV_KEY);
    return extractPreferencesFromSettings(normalizeSettings(stored ?? {}));
  };

  let cachedPreferences: VoicePreferences = await loadPreferences();
  let cachedSecrets: SecretValues = await secretStore.getAll();
  let cachedSettings: ResolvedVoiceSettings = normalizeSettings({
    ...cachedPreferences,
    ...cachedSecrets,
  });

  const getSettings = async (): Promise<ResolvedVoiceSettings> => {
    const [rawSecrets, rawPrefs] = await Promise.all([
      secretStore.getAll(),
      bb.storage.kv.get<Record<string, unknown>>(PREFERENCES_KV_KEY),
    ]);
    cachedSecrets = rawSecrets;
    cachedPreferences = extractPreferencesFromSettings(
      normalizeSettings(rawPrefs ?? cachedPreferences),
    );
    cachedSettings = normalizeSettings({
      ...cachedPreferences,
      ...cachedSecrets,
    });
    return cachedSettings;
  };

  let prefsMutationChain: Promise<void> = Promise.resolve();
  const runSerializedPrefsWrite = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = prefsMutationChain.then(fn, fn);
    prefsMutationChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const updatePreferences = (patch: VoicePreferencesPatch): Promise<ConfigStatusOutput> =>
    runSerializedPrefsWrite(async () => {
      const current = await loadPreferences();
      const nextPrefs = mergeVoicePreferences(current, patch);
      await bb.storage.kv.set(PREFERENCES_KV_KEY, nextPrefs);
      cachedPreferences = nextPrefs;
      cachedSettings = normalizeSettings({
        ...cachedPreferences,
        ...cachedSecrets,
      });
      bb.rpc.experimental_invalidate(["voice-buddy:config"]);
      return buildConfigStatus(cachedSettings, bb.pluginId);
    });

  const resetPreferences = (): Promise<ConfigStatusOutput> =>
    runSerializedPrefsWrite(async () => {
      const nextPrefs: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES };
      await bb.storage.kv.set(PREFERENCES_KV_KEY, nextPrefs);
      cachedPreferences = nextPrefs;
      cachedSettings = normalizeSettings({
        ...cachedPreferences,
        ...cachedSecrets,
      });
      bb.rpc.experimental_invalidate(["voice-buddy:config"]);
      return buildConfigStatus(cachedSettings, bb.pluginId);
    });

  const setSecretKey = async (
    key: SecretKeyName,
    value: string | null,
  ): Promise<ConfigStatusOutput> => {
    cachedSecrets = await secretStore.set(key, value);
    cachedSettings = normalizeSettings({
      ...cachedPreferences,
      ...cachedSecrets,
    });
    if (key === "elevenlabsApiKey") {
      clearElevenLabsVoicesCache();
    }
    bb.rpc.experimental_invalidate(["voice-buddy:config"]);
    return buildConfigStatus(cachedSettings, bb.pluginId);
  };

  const orchestrator = new VoiceOrchestrator(bb, getSettings);

  // Real-time WebSocket endpoint: /api/v1/plugins/voice-buddy/http/ws
  bb.http.experimental_websocket(
    "/ws",
    () => orchestrator.createWebSocketHandlers(),
    { auth: "local" },
  );

  // Inject voice-buddy instruction ONLY for threads with an active voice WS session
  bb.agents.contributeInstructions(({ threadId }) => {
    if (!orchestrator.isThreadVoiceActive(threadId)) {
      return null;
    }
    return cachedSettings.voiceSystemPrompt;
  });

  // Safety-net event listeners (in addition to bb.sdk.subscribe)
  bb.events.on("experimental_thread.events", ({ thread }) => {
    orchestrator.onThreadEventsCoalesced(thread.id);
  });

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    orchestrator.onThreadIdle(thread.id, lastAssistantText);
  });

  bb.events.on("thread.failed", ({ thread, error }) => {
    orchestrator.onThreadFailed(thread.id, error);
  });

  // Frontend / CLI RPC data plane
  bb.rpc.register(VOICE_BUDDY_RPC_CONTRACT, {
    async getConfigStatus() {
      const settings = await getSettings();
      return buildConfigStatus(settings, bb.pluginId);
    },

    async updatePreferences(patch) {
      return await updatePreferences(patch);
    },

    async resetPreferences() {
      return await resetPreferences();
    },

    async setSecretKey({ key, value }) {
      return await setSecretKey(key, value);
    },

    async listVoices({ provider }, ctx) {
      if (provider === "elevenlabs") {
        const settings = await getSettings();
        const res = await fetchElevenLabsVoices(
          settings.elevenlabsApiKey,
          ctx.experimental_signal,
        );
        return {
          provider,
          voices: res.voices,
          fetchedLive: res.fetchedLive,
          ...(res.warning ? { warning: res.warning } : {}),
        };
      }

      return {
        provider,
        voices: [...STATIC_VOICE_CATALOG[provider]],
        fetchedLive: false,
      };
    },

    async testTts(input, ctx) {
      const settings = await getSettings();
      const targetProvider: CloudTtsProviderId | null =
        input.provider ??
        (settings.ttsProvider !== "browser" ? settings.ttsProvider : null);

      if (!targetProvider) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message:
            "Browser TTS is selected (runs locally in the browser). Pick a cloud TTS provider such as OpenAI, ElevenLabs, Yandex, or Google.",
        });
      }

      const defaultPhrase =
        settings.language === "ru-RU" ? DEFAULT_RPC_TEST_PHRASE_RU : DEFAULT_RPC_TEST_PHRASE_EN;

      try {
        const res = await runCloudTtsProvider(
          targetProvider,
          input.text ?? defaultPhrase,
          {
            voiceOverride: input.voice,
            clientLocale: input.clientLocale,
            settings,
            signal: ctx.experimental_signal,
          },
        );
        return {
          ok: true as const,
          provider: targetProvider,
          voice: res.voice,
          codec: res.codec,
          sampleRate: res.sampleRate,
          audioBase64: Buffer.from(res.audioBytes).toString("base64"),
          latencyMs: res.latencyMs,
        };
      } catch (err) {
        if (err instanceof VoiceProviderError) {
          throw new experimental_PluginRpcRefusal({
            code: err.code === "CONFIG_ERROR" ? "invalid" : "conflict",
            message: err.message,
          });
        }
        throw err;
      }
    },

    async testGeminiLive(input) {
      const settings = await getSettings();
      const apiKey = getEffectiveGeminiApiKey(settings);
      if (!apiKey) {
        throw new experimental_PluginRpcRefusal({
          code: "invalid",
          message: "Gemini API key is not configured (get one at aistudio.google.com/apikey).",
        });
      }

      try {
        const res = await probeGeminiLiveHandshake({
          apiKey,
          model: input.model ?? settings.geminiLiveModel,
          voice: input.voice ?? settings.geminiLiveVoice,
          thinkingLevel: input.thinkingLevel ?? settings.geminiLiveThinkingLevel,
        });
        return { ok: true as const, ...res };
      } catch (err) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    getActiveSessions() {
      return { sessions: orchestrator.listActiveSessions() };
    },
  });

  // CLI: `bb voice-buddy status|config|key|test`
  bb.cli.register(
    createVoiceBuddyCli({
      bb,
      getSettings,
      updatePreferences,
      resetPreferences,
      setSecretKey,
      orchestrator,
    }),
  );

  bb.onDispose(() => {
    orchestrator.dispose();
  });

  bb.log.info(
    `BB Voice Buddy loaded (Preset=${cachedSettings.voicePreset}, Engine=${cachedSettings.voiceEngine}, STT=${cachedSettings.sttProvider}, TTS=${cachedSettings.ttsProvider})`,
  );
}
