import { extractGoogleChirp3Persona } from "../../settings.js";
import { resolveSpokenLanguage } from "../../speech-text.js";
import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  type TtsRequestOptions,
  type TtsResult,
} from "../types.js";

export async function synthesizeWithGoogle(
  text: string,
  opts: TtsRequestOptions,
): Promise<TtsResult> {
  const { googleApiKey, googleVoice, language } = opts.settings;
  if (!googleApiKey) {
    throw new VoiceProviderError("Google Cloud API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "google",
    });
  }

  const rawVoice = opts.voiceOverride?.trim() || googleVoice || "Aoede";
  const resolvedLang = resolveSpokenLanguage(text, language, opts.clientLocale);
  const chirpPersona = extractGoogleChirp3Persona(rawVoice);

  let languageCode: string;
  let voiceName: string;
  if (chirpPersona) {
    languageCode = resolvedLang;
    voiceName = `${resolvedLang}-Chirp3-HD-${chirpPersona}`;
  } else {
    const langMatch = /^([a-z]{2}-[A-Z]{2})/.exec(rawVoice);
    languageCode = langMatch?.[1] ?? resolvedLang;
    voiceName = rawVoice;
  }

  // Chirp 3 HD does not support SSML or speakingRate in standard REST audioConfig
  const payload = {
    input: { text },
    voice: {
      languageCode,
      name: voiceName,
    },
    audioConfig: {
      audioEncoding: "LINEAR16",
      sampleRateHertz: 24000,
    },
  };

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);

  let response: Response;
  try {
    response = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
      method: "POST",
      headers: {
        "X-Goog-Api-Key": googleApiKey,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "Google Cloud TTS timed out (20s)."
        : `Google TTS network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "TTS_FAILED", provider: "google", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `Google TTS returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "TTS_FAILED",
        provider: "google",
        status: response.status,
      },
    );
  }

  const data = (await response.json()) as { audioContent?: unknown };
  if (typeof data.audioContent !== "string" || data.audioContent.length === 0) {
    throw new VoiceProviderError("Google TTS returned empty audioContent.", {
      code: "TTS_FAILED",
      provider: "google",
    });
  }

  const audioBytes = new Uint8Array(Buffer.from(data.audioContent, "base64"));

  return {
    audioBytes,
    codec: "wav",
    sampleRate: 24000,
    voice: voiceName,
    provider: "google",
    latencyMs: Date.now() - startedAt,
  };
}
