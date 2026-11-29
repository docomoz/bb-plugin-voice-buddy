import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  toExactArrayBuffer,
  type SttRequestOptions,
  type SttResult,
} from "../types.js";

export async function transcribeWithElevenLabs(
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  const { elevenlabsApiKey } = opts.settings;
  if (!elevenlabsApiKey) {
    throw new VoiceProviderError("ElevenLabs API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "elevenlabs",
    });
  }

  const form = new FormData();
  form.set("model_id", "scribe_v2");
  form.set("file", new File([toExactArrayBuffer(wavBytes)], "speech.wav", { type: "audio/wav" }));
  if (opts.language === "ru-RU") {
    form.set("language_code", "ru");
  } else if (opts.language === "en-US") {
    form.set("language_code", "en");
  }

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);

  let response: Response;
  try {
    response = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: {
        "xi-api-key": elevenlabsApiKey,
      },
      body: form,
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "ElevenLabs Scribe STT timed out (20s)."
        : `ElevenLabs STT network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "STT_FAILED", provider: "elevenlabs", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `ElevenLabs STT returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "STT_FAILED",
        provider: "elevenlabs",
        status: response.status,
      },
    );
  }

  const data = (await response.json()) as { text?: unknown };
  const text = typeof data.text === "string" ? data.text.trim() : "";

  return {
    text,
    provider: "elevenlabs",
    latencyMs: Date.now() - startedAt,
  };
}
