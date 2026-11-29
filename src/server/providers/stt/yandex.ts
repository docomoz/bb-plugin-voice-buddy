import { stripWavHeader, validateWav16kMono } from "../../audio/wav.js";
import { resolveSpokenLanguage } from "../../speech-text.js";
import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  toExactArrayBuffer,
  type SttRequestOptions,
  type SttResult,
} from "../types.js";

export const YANDEX_STT_MAX_PCM_BYTES = 960_000; // 30 sec at 16 kHz mono 16-bit (< 1 MB)

export async function transcribeWithYandex(
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  const { yandexApiKey, yandexFolderId } = opts.settings;
  if (!yandexApiKey) {
    throw new VoiceProviderError("Yandex Cloud API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "yandex",
    });
  }

  validateWav16kMono(wavBytes);
  const pcmBytes = stripWavHeader(wavBytes);
  if (pcmBytes.byteLength > YANDEX_STT_MAX_PCM_BYTES) {
    throw new VoiceProviderError(
      `Audio is too long for Yandex SpeechKit v1 (${Math.round(pcmBytes.byteLength / 32000)}s, maximum 30s).`,
      {
        code: "AUDIO_TOO_LONG",
        provider: "yandex",
      },
    );
  }

  const lang = resolveSpokenLanguage("", opts.language, opts.clientLocale);
  const params = new URLSearchParams({
    lang,
    topic: "general",
    format: "lpcm",
    sampleRateHertz: "16000",
  });
  if (yandexFolderId) {
    params.set("folderId", yandexFolderId);
  }

  const url = `https://stt.api.cloud.yandex.net/speech/v1/stt:recognize?${params.toString()}`;
  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 15_000);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Api-Key ${yandexApiKey}`,
        "Content-Type": "application/octet-stream",
      },
      body: toExactArrayBuffer(pcmBytes),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "Yandex SpeechKit STT timed out (15s)."
        : `Yandex STT network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "STT_FAILED", provider: "yandex", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `Yandex STT returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "STT_FAILED",
        provider: "yandex",
        status: response.status,
      },
    );
  }

  const data = (await response.json()) as { result?: unknown };
  const text = typeof data.result === "string" ? data.result.trim() : "";

  return {
    text,
    provider: "yandex",
    latencyMs: Date.now() - startedAt,
  };
}
