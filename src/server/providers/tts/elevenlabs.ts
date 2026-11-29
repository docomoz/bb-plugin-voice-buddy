import type { VoiceInfo } from "../../../shared/rpc.js";
import { STATIC_VOICE_CATALOG } from "../../settings.js";
import {
  VoiceProviderError,
  clamp,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  type TtsRequestOptions,
  type TtsResult,
} from "../types.js";

const VOICES_CACHE_TTL_MS = 5 * 60 * 1000;
let voicesCache: { keyPrefix: string; fetchedAt: number; voices: VoiceInfo[] } | null = null;

export function clearElevenLabsVoicesCache(): void {
  voicesCache = null;
}

export async function fetchElevenLabsVoices(
  apiKey: string,
  signal?: AbortSignal,
): Promise<{ voices: VoiceInfo[]; fetchedLive: boolean; warning?: string }> {
  if (!apiKey) {
    return {
      voices: [...STATIC_VOICE_CATALOG.elevenlabs],
      fetchedLive: false,
      warning: "ElevenLabs API key is not configured — showing default presets.",
    };
  }

  const keyPrefix = apiKey.slice(0, 8);
  if (
    voicesCache &&
    voicesCache.keyPrefix === keyPrefix &&
    Date.now() - voicesCache.fetchedAt < VOICES_CACHE_TTL_MS
  ) {
    return { voices: voicesCache.voices, fetchedLive: true };
  }

  try {
    const reqSignal = signal
      ? combineSignals(signal, 10_000)
      : AbortSignal.timeout(10_000);
    const res = await fetch("https://api.elevenlabs.io/v1/voices", {
      method: "GET",
      headers: {
        "xi-api-key": apiKey,
        Accept: "application/json",
      },
      signal: reqSignal,
    });
    if (!res.ok) {
      const detail = await readSafeErrorBody(res);
      return {
        voices: [...STATIC_VOICE_CATALOG.elevenlabs],
        fetchedLive: false,
        warning: `Failed to fetch ElevenLabs voices (HTTP ${res.status}${detail ? `: ${detail}` : ""}).`,
      };
    }

    const data = (await res.json()) as {
      voices?: Array<{
        voice_id?: string;
        name?: string;
        labels?: Record<string, string>;
        category?: string;
      }>;
    };

    const voices: VoiceInfo[] = (data.voices ?? [])
      .filter((v): v is { voice_id: string; name: string; labels?: Record<string, string>; category?: string } =>
        Boolean(v.voice_id && v.name),
      )
      .slice(0, 60)
      .map((v) => {
        const genderRaw = v.labels?.gender?.toLowerCase();
        const gender: VoiceInfo["gender"] =
          genderRaw === "female" || genderRaw === "male" ? genderRaw : undefined;
        const noteParts = [v.labels?.accent, v.labels?.description, v.category].filter(Boolean);
        return {
          id: v.voice_id,
          label: v.name,
          ...(gender ? { gender } : {}),
          ...(noteParts.length > 0 ? { note: noteParts.slice(0, 2).join(", ") } : {}),
        };
      });

    if (voices.length > 0) {
      voicesCache = { keyPrefix, fetchedAt: Date.now(), voices };
      return { voices, fetchedLive: true };
    }
    return { voices: [...STATIC_VOICE_CATALOG.elevenlabs], fetchedLive: false };
  } catch (err) {
    return {
      voices: [...STATIC_VOICE_CATALOG.elevenlabs],
      fetchedLive: false,
      warning: `Error loading ElevenLabs voices: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function synthesizeWithElevenLabs(
  text: string,
  opts: TtsRequestOptions,
): Promise<TtsResult> {
  const { elevenlabsApiKey, elevenlabsVoiceId, language, speechSpeed } = opts.settings;
  if (!elevenlabsApiKey) {
    throw new VoiceProviderError("ElevenLabs API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "elevenlabs",
    });
  }

  const voice = opts.voiceOverride?.trim() || elevenlabsVoiceId || "EXAVITQu4vr4xnSDxMaL";
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`;

  const payload: Record<string, unknown> = {
    text,
    model_id: "eleven_flash_v2_5",
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75,
      speed: Number(clamp(speechSpeed, 0.7, 1.2).toFixed(2)),
    },
  };

  if (language === "ru-RU") {
    payload.language_code = "ru";
  } else if (language === "en-US") {
    payload.language_code = "en";
  }

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 15_000);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": elevenlabsApiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "ElevenLabs TTS timed out (15s)."
        : `ElevenLabs TTS network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "TTS_FAILED", provider: "elevenlabs", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `ElevenLabs TTS returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "TTS_FAILED",
        provider: "elevenlabs",
        status: response.status,
      },
    );
  }

  const audioBytes = new Uint8Array(await response.arrayBuffer());

  return {
    audioBytes,
    codec: "mp3",
    sampleRate: 44100,
    voice,
    provider: "elevenlabs",
    latencyMs: Date.now() - startedAt,
  };
}
