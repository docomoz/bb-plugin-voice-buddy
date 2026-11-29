import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { VoiceLanguage } from "../../../shared/protocol.js";
import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  toExactArrayBuffer,
  type SttRequestOptions,
  type SttResult,
} from "../types.js";

function buildHintPrompt(language: VoiceLanguage): string {
  if (language === "ru-RU") {
    return "Software engineering voice conversation in Russian with English technical terms (BB, Codex, Antigravity, API, Git, TypeScript, WebSocket).";
  }
  return "Software engineering voice conversation with technical terms (BB, Codex, Antigravity, API, Git, TypeScript, WebSocket).";
}

export async function transcribeWithBbBuiltin(
  bb: BbPluginApi,
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);
  try {
    const file = new Blob([toExactArrayBuffer(wavBytes)], { type: "audio/wav" });
    const res = await bb.sdk.system.transcribeVoice({
      file,
      prompt: buildHintPrompt(opts.language),
      signal,
    });
    return {
      text: (res.text ?? "").trim(),
      provider: "bb-builtin",
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (opts.signal.aborted) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const looksUnconfigured =
      /no .*voice|not configured|unavailable|400|503/i.test(msg);
    throw new VoiceProviderError(
      looksUnconfigured
        ? `BB built-in voice service is unavailable (${msg}). Configure a Yandex, OpenAI, or ElevenLabs API key in plugin settings.`
        : isAbortError(err)
          ? "BB built-in STT timed out (20s)."
          : `BB built-in STT error: ${msg}`,
      {
        code: looksUnconfigured ? "CONFIG_ERROR" : "STT_FAILED",
        provider: "bb-builtin",
        cause: err,
      },
    );
  }
}
