import fs from "node:fs/promises";
import path from "node:path";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  CLOUD_TTS_PROVIDER_IDS,
  GEMINI_LIVE_THINKING_LEVELS,
  type CloudTtsProviderId,
  type GeminiLiveThinkingLevel,
} from "../shared/protocol.js";
import {
  SECRET_KEY_NAMES,
  voicePreferencesPatchSchema,
  type ConfigStatusOutput,
  type SecretKeyName,
  type VoicePreferencesPatch,
} from "../shared/rpc.js";
import { probeGeminiLiveHandshake } from "./gemini-live-bridge.js";
import { runCloudTtsProvider } from "./providers/tts/index.js";
import {
  DEFAULT_VOICE_PREFERENCES,
  buildConfigStatus,
  extractPreferencesFromSettings,
  getEffectiveGeminiApiKey,
  type ResolvedVoiceSettings,
} from "./settings.js";
import type { VoiceOrchestrator } from "./voice-orchestrator.js";

const DEFAULT_TEST_TEXT =
  "Hello! BB Voice Buddy is ready to talk. Let's ship clean code.";

const SECRET_KEY_SET = new Set<string>(SECRET_KEY_NAMES);

function coercePreferenceValue(key: string, rawValue: string): unknown {
  if (key === "bargeInEnabled" || key === "liveSilenceGating") {
    if (rawValue === "true" || rawValue === "1" || rawValue === "on") return true;
    if (rawValue === "false" || rawValue === "0" || rawValue === "off") return false;
    throw new PluginCliError(`Invalid boolean value "${rawValue}" for ${key}. Use true or false.`, {
      code: "invalid_value",
    });
  }
  if (key === "speechSpeed" || key === "vadSensitivity" || key === "vadSilenceMs") {
    const n = Number(rawValue);
    if (!Number.isFinite(n)) {
      throw new PluginCliError(`Invalid numeric value "${rawValue}" for ${key}.`, {
        code: "invalid_value",
      });
    }
    return n;
  }
  if (key === "geminiLiveThinkingLevel") {
    return rawValue.trim().toUpperCase();
  }
  if (
    key === "defaultAgentProviderId" ||
    key === "defaultAgentModel" ||
    key === "defaultAgentReasoningLevel"
  ) {
    const trimmed = rawValue.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "auto" || lower === "none" || lower === "default" || lower === "clear") {
      return "";
    }
    return trimmed;
  }
  return rawValue;
}

export interface VoiceBuddyCliDeps {
  bb: BbPluginApi;
  getSettings: () => Promise<ResolvedVoiceSettings>;
  updatePreferences: (patch: VoicePreferencesPatch) => Promise<ConfigStatusOutput>;
  resetPreferences: () => Promise<ConfigStatusOutput>;
  setSecretKey: (key: SecretKeyName, value: string | null) => Promise<ConfigStatusOutput>;
  orchestrator: VoiceOrchestrator;
}

export function createVoiceBuddyCli({
  bb,
  getSettings,
  updatePreferences,
  resetPreferences,
  setSecretKey,
  orchestrator,
}: VoiceBuddyCliDeps) {
  const showConfig = async (asJson: boolean) => {
    const settings = await getSettings();
    const prefs = extractPreferencesFromSettings(settings);
    if (asJson) {
      return {
        exitCode: 0,
        stdout: JSON.stringify(prefs, null, 2),
      };
    }
    const lines = [
      `BB Voice Buddy preferences (${bb.pluginId})`,
      ...Object.entries(prefs).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`),
    ];
    return { exitCode: 0, stdout: lines.join("\n") };
  };

  return defineCli({
    name: "voice-buddy",
    summary: "BB Voice Buddy: inspect status, manage voice preferences, or test speech engines",
    commands: {
      status: cliCommand({
        summary: "Show active engine, STT/TTS providers, key status, and live sessions",
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          const settings = await getSettings();
          const config = buildConfigStatus(settings, bb.pluginId);
          const sessions = orchestrator.listActiveSessions();

          if (input.options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ config, activeSessions: sessions }, null, 2),
            };
          }

          const defaultAgentSummary =
            config.defaultAgent.providerId ||
            config.defaultAgent.model ||
            config.defaultAgent.reasoningLevel
              ? [
                  config.defaultAgent.providerId || "auto-provider",
                  config.defaultAgent.model || "default-model",
                  ...(config.defaultAgent.reasoningLevel
                    ? [`reasoning=${config.defaultAgent.reasoningLevel}`]
                    : []),
                ].join(" / ")
              : "auto (inherit from BB)";

          const lines: string[] = [
            `BB Voice Buddy (${bb.pluginId})`,
            `  Preset: ${config.voicePreset} | Engine: ${config.voiceEngine} -> effective: ${config.effectiveEngine}`,
            `  Gemini Live: ${config.providersReady.geminiLive ? "ready" : "missing key"} (model=${config.voices.geminiLiveModel}, thinking=${config.voices.geminiLiveThinkingLevel}, voice=${config.voices.geminiLive})`,
            `  Default BB Agent: ${defaultAgentSummary}`,
            `  Cascade STT: ${config.sttProvider} -> effective: ${config.effectiveStt}`,
            `  Cascade TTS: ${config.ttsProvider} -> effective: ${config.effectiveTts}`,
            `  Language: ${config.language} | Input: ${config.inputMode} | Barge-in: ${config.bargeInEnabled ? "on" : "off"}`,
            `  Keys: gemini=${config.keys.geminiApiKey ? "set" : "missing"}, openai=${config.keys.openaiApiKey ? "set" : "missing"}, elevenlabs=${config.keys.elevenlabsApiKey ? "set" : "missing"}, yandex=${config.keys.yandexApiKey ? "set" : "missing"}, google=${config.keys.googleApiKey ? "set" : "missing"}`,
            `  WebSocket: ${config.wsPath}`,
            `  Active sessions: ${sessions.length}`,
          ];

          if (config.warnings.length > 0) {
            lines.push("  Warnings:");
            for (const w of config.warnings) {
              lines.push(`    - ${w}`);
            }
          }

          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),

      config: cliCommand({
        summary: "Show non-secret BB Voice Buddy preferences",
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          return showConfig(Boolean(input.options.json));
        },
      }),

      "config show": cliCommand({
        summary: "Show all non-secret BB Voice Buddy preferences",
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          return showConfig(Boolean(input.options.json));
        },
      }),

      "config set": cliCommand({
        summary: "Set a non-secret BB Voice Buddy preference",
        positionals: [
          { name: "key", description: "Preference key (e.g. voiceEngine, sttProvider, ttsProvider, language, geminiLiveVoice)", required: true },
          { name: "value", description: "New value", required: true },
        ],
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          const key = String(input.positionals.key ?? "").trim();
          const rawValue = String(input.positionals.value ?? "");

          if (SECRET_KEY_SET.has(key)) {
            const nextConfig = await setSecretKey(
              key as SecretKeyName,
              rawValue.trim() ? rawValue : null,
            );
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(nextConfig, null, 2) };
            }
            return {
              exitCode: 0,
              stdout: `Saved secret ${key} securely in 0600 file (effectiveEngine=${nextConfig.effectiveEngine}).`,
            };
          }

          if (!(key in DEFAULT_VOICE_PREFERENCES)) {
            throw new PluginCliError(
              `Unknown preference "${key}". Valid keys: ${Object.keys(DEFAULT_VOICE_PREFERENCES).join(", ")}`,
              { code: "unknown_key" },
            );
          }

          const coerced = coercePreferenceValue(key, rawValue);
          const parsed = voicePreferencesPatchSchema.safeParse({ [key]: coerced });
          if (!parsed.success) {
            throw new PluginCliError(
              `Invalid value for "${key}": ${parsed.error.issues[0]?.message ?? "validation failed"}`,
              { code: "invalid_value" },
            );
          }

          const nextConfig = await updatePreferences(parsed.data);
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(nextConfig, null, 2) };
          }
          return {
            exitCode: 0,
            stdout: `Updated ${key} = ${JSON.stringify(coerced)} (effectiveEngine=${nextConfig.effectiveEngine}, effectiveStt=${nextConfig.effectiveStt}, effectiveTts=${nextConfig.effectiveTts})`,
          };
        },
      }),

      "config clear-agent": cliCommand({
        summary: "Reset Default BB Agent (provider, model, reasoning) back to Auto",
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          const nextConfig = await updatePreferences({
            defaultAgentProviderId: "",
            defaultAgentModel: "",
            defaultAgentReasoningLevel: "",
          });
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(nextConfig, null, 2) };
          }
          return {
            exitCode: 0,
            stdout: "Cleared Default BB Agent back to auto (inherit from BB).",
          };
        },
      }),

      "config reset": cliCommand({
        summary: "Reset all non-secret BB Voice Buddy preferences to defaults (preserves API keys)",
        options: {
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input) {
          const nextConfig = await resetPreferences();
          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(nextConfig, null, 2) };
          }
          return {
            exitCode: 0,
            stdout: `Reset BB Voice Buddy preferences to defaults (preset=${nextConfig.voicePreset}, engine=${nextConfig.effectiveEngine}). Saved API keys were preserved.`,
          };
        },
      }),

      "key unset": cliCommand({
        summary: "Remove a stored cloud API key from the BB server",
        positionals: [
          { name: "key", description: "Secret key name (geminiApiKey, openaiApiKey, elevenlabsApiKey, yandexApiKey, googleApiKey)", required: true },
        ],
        async run(input) {
          const key = String(input.positionals.key ?? "").trim();
          if (!SECRET_KEY_SET.has(key)) {
            throw new PluginCliError(
              `Unknown secret key "${key}". Valid keys: ${SECRET_KEY_NAMES.join(", ")}`,
              { code: "unknown_key" },
            );
          }
          await setSecretKey(key as SecretKeyName, null);
          return { exitCode: 0, stdout: `Cleared secret ${key}.` };
        },
      }),

      test: cliCommand({
        summary: "Test cloud TTS synthesis or Gemini Live WebSocket handshake",
        options: {
          "gemini-live": {
            type: "boolean",
            description: "Verify Gemini Live WebSocket handshake and measure RTT",
          },
          tts: {
            type: "boolean",
            description: "Run a live cloud TTS synthesis request",
          },
          provider: {
            type: "enum",
            values: [...CLOUD_TTS_PROVIDER_IDS],
            description: "Cloud TTS provider (yandex, elevenlabs, openai, google)",
          },
          voice: {
            type: "string",
            description: "Voice ID or name to test",
          },
          model: {
            type: "string",
            description: "Gemini Live model ID to test",
          },
          thinking: {
            type: "enum",
            values: [...GEMINI_LIVE_THINKING_LEVELS],
            description: "Gemini Live thinking level (MINIMAL, LOW, MEDIUM, HIGH)",
          },
          text: {
            type: "string",
            description: "Sample phrase to synthesize (max 300 chars)",
          },
          out: {
            type: "string",
            description: "Server-side file path to save the synthesized audio clip",
          },
          json: {
            type: "boolean",
            description: "Output machine-readable JSON",
          },
        },
        async run(input, ctx) {
          const settings = await getSettings();
          const config = buildConfigStatus(settings, bb.pluginId);

          if (input.options["gemini-live"]) {
            const apiKey = getEffectiveGeminiApiKey(settings);
            if (!apiKey) {
              throw new PluginCliError("Gemini API key (geminiApiKey) is not set.", {
                code: "missing_key",
                hint: `Set it in Settings -> Plugins -> BB Voice Buddy or run \`bb plugin config ${bb.pluginId} set geminiApiKey <KEY>\`.`,
              });
            }
            const res = await probeGeminiLiveHandshake({
              apiKey,
              model: input.options.model ?? settings.geminiLiveModel,
              voice: input.options.voice ?? settings.geminiLiveVoice,
              thinkingLevel:
                (input.options.thinking as GeminiLiveThinkingLevel | undefined) ??
                settings.geminiLiveThinkingLevel,
            });
            const payload = { ok: true, ...res };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(payload, null, 2)
                : `Gemini Live OK: model=${res.model}, voice=${res.voice}${res.thinkingLevel ? `, thinking=${res.thinkingLevel}` : ""}, handshake=${res.handshakeMs} ms`,
            };
          }

          let targetProvider: CloudTtsProviderId | null =
            (input.options.provider as CloudTtsProviderId | undefined) ?? null;

          if (!targetProvider && settings.ttsProvider !== "browser") {
            targetProvider = settings.ttsProvider;
          }

          if (!input.options.tts && !targetProvider) {
            const payload = {
              ok: true,
              mode: "zero-config",
              effectiveEngine: config.effectiveEngine,
              effectiveStt: config.effectiveStt,
              effectiveTts: config.effectiveTts,
              note: "BB Voice Buddy is ready in Instant Zero-Config mode (bb-builtin + browser). Pass --tts --provider <yandex|elevenlabs|openai|google> or --gemini-live to test cloud endpoints.",
            };
            return {
              exitCode: 0,
              stdout: input.options.json ? JSON.stringify(payload, null, 2) : payload.note,
            };
          }

          if (!targetProvider) {
            throw new PluginCliError(
              "Current TTS provider is browser (client-side only). Pass --provider yandex|elevenlabs|openai|google.",
              {
                code: "provider_required",
                hint: "Example: bb voice-buddy test --tts --provider yandex --voice alexander",
              },
            );
          }

          const phrase = (input.options.text ?? DEFAULT_TEST_TEXT).slice(0, 300);
          const result = await runCloudTtsProvider(targetProvider, phrase, {
            voiceOverride: input.options.voice,
            settings,
            signal: ctx.signal ?? new AbortController().signal,
          });

          let savedPath: string | null = null;
          if (input.options.out) {
            savedPath = path.resolve(input.options.out);
            await fs.writeFile(savedPath, result.audioBytes);
          }

          const summary = {
            ok: true,
            provider: result.provider,
            voice: result.voice,
            codec: result.codec,
            sampleRate: result.sampleRate,
            bytes: result.audioBytes.byteLength,
            latencyMs: result.latencyMs,
            ...(savedPath ? { savedPath } : {}),
          };

          if (input.options.json) {
            return { exitCode: 0, stdout: JSON.stringify(summary, null, 2) };
          }

          const msg = [
            `TTS OK: provider=${summary.provider}, voice=${summary.voice}, codec=${summary.codec}, sampleRate=${summary.sampleRate}Hz`,
            `  Size: ${summary.bytes} bytes | Latency: ${summary.latencyMs} ms`,
            ...(savedPath ? [`  Saved to: ${savedPath}`] : []),
          ].join("\n");

          return { exitCode: 0, stdout: msg };
        },
      }),
    },
  });
}
