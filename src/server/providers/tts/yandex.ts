import { wrapPcm16AsWav } from "../../audio/wav.js";
import { YANDEX_EMOTION_SUPPORTED_VOICES } from "../../settings.js";
import {
  VoiceProviderError,
  clamp,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  type TtsRequestOptions,
  type TtsResult,
} from "../types.js";

const YANDEX_TTS_V3_URL =
  "https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis";
const YANDEX_TTS_V3_SAMPLE_RATE = 22050;

const YANDEX_ROLE_MAP: Record<string, string> = {
  good: "friendly",
  friendly: "friendly",
  neutral: "neutral",
};

/**
 * Parses NDJSON or single JSON response from Yandex SpeechKit TTS v3 `utteranceSynthesis`
 * and concatenates all decoded `result.audioChunk.data` buffers.
 */
function decodeYandexV3AudioChunks(bodyText: string): Uint8Array {
  const trimmed = bodyText.trim();
  if (!trimmed) return new Uint8Array(0);

  const chunks: Buffer[] = [];
  const lines = trimmed.split(/\r?\n/);

  for (const line of lines) {
    const cleanLine = line.trim();
    if (!cleanLine) continue;
    let parsed: {
      result?: { audioChunk?: { data?: string } };
      audioChunk?: { data?: string };
      error?: { message?: string };
    };
    try {
      parsed = JSON.parse(cleanLine) as typeof parsed;
    } catch {
      continue;
    }
    if (parsed.error?.message) {
      throw new VoiceProviderError(`Yandex TTS v3: ${parsed.error.message}`, {
        code: "TTS_FAILED",
        provider: "yandex",
      });
    }
    const b64 = parsed.result?.audioChunk?.data ?? parsed.audioChunk?.data;
    if (typeof b64 === "string" && b64.length > 0) {
      chunks.push(Buffer.from(b64, "base64"));
    }
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function synthesizeWithYandex(
  text: string,
  opts: TtsRequestOptions,
): Promise<TtsResult> {
  const { yandexApiKey, yandexFolderId, yandexVoice, yandexEmotion, speechSpeed } = opts.settings;
  if (!yandexApiKey) {
    throw new VoiceProviderError("Yandex Cloud API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "yandex",
    });
  }

  const voice = opts.voiceOverride?.trim() || yandexVoice || "dasha";
  const safeText = text.length > 4800 ? text.slice(0, 4800) : text;

  const hints: Array<Record<string, unknown>> = [
    { voice },
    { speed: Number(clamp(speechSpeed, 0.1, 3.0).toFixed(2)) },
  ];

  const mappedRole = YANDEX_ROLE_MAP[yandexEmotion];
  if (mappedRole && mappedRole !== "neutral" && YANDEX_EMOTION_SUPPORTED_VOICES.has(voice)) {
    hints.push({ role: mappedRole });
  }

  const headers: Record<string, string> = {
    Authorization: `Api-Key ${yandexApiKey}`,
    "Content-Type": "application/json",
  };
  if (yandexFolderId) {
    headers["x-folder-id"] = yandexFolderId;
  }

  const payload = {
    text: safeText,
    outputAudioSpec: {
      rawAudio: {
        audioEncoding: "LINEAR16_PCM",
        sampleRateHertz: YANDEX_TTS_V3_SAMPLE_RATE,
      },
    },
    hints,
    loudnessNormalizationType: "LUFS",
    unsafeMode: true,
  };

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 15_000);

  let response: Response;
  try {
    response = await fetch(YANDEX_TTS_V3_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "Yandex SpeechKit TTS v3 timed out (15s)."
        : `Yandex TTS v3 network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "TTS_FAILED", provider: "yandex", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `Yandex TTS v3 returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "TTS_FAILED",
        provider: "yandex",
        status: response.status,
      },
    );
  }

  const bodyText = await response.text();
  const pcmBytes = decodeYandexV3AudioChunks(bodyText);
  if (pcmBytes.byteLength === 0) {
    throw new VoiceProviderError("Yandex TTS v3 returned an empty audio stream.", {
      code: "TTS_FAILED",
      provider: "yandex",
    });
  }

  const wavBytes = wrapPcm16AsWav(pcmBytes, YANDEX_TTS_V3_SAMPLE_RATE, 1);

  return {
    audioBytes: wavBytes,
    codec: "wav",
    sampleRate: YANDEX_TTS_V3_SAMPLE_RATE,
    voice,
    provider: "yandex",
    latencyMs: Date.now() - startedAt,
  };
}
