import {
  VoiceProviderError,
  clamp,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  type TtsRequestOptions,
  type TtsResult,
} from "../types.js";

export async function synthesizeWithOpenAI(
  text: string,
  opts: TtsRequestOptions,
): Promise<TtsResult> {
  const { openaiApiKey, openaiBaseUrl, openaiTtsModel, openaiVoice, speechSpeed } = opts.settings;
  if (!openaiApiKey) {
    throw new VoiceProviderError("OpenAI API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "openai",
    });
  }

  const baseUrl = openaiBaseUrl.replace(/\/+$/, "");
  const voice = opts.voiceOverride?.trim() || openaiVoice || "coral";
  const payload: Record<string, unknown> = {
    model: openaiTtsModel,
    voice,
    input: text,
    response_format: "wav",
    speed: Number(clamp(speechSpeed, 0.25, 4.0).toFixed(2)),
  };

  if (openaiTtsModel === "gpt-4o-mini-tts") {
    payload.instructions =
      "Speak naturally, clearly and concisely as a helpful engineering partner. Keep English technical terms crisp.";
  }

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "OpenAI TTS timed out (20s)."
        : `OpenAI TTS network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "TTS_FAILED", provider: "openai", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `OpenAI TTS returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "TTS_FAILED",
        provider: "openai",
        status: response.status,
      },
    );
  }

  const audioBytes = new Uint8Array(await response.arrayBuffer());

  return {
    audioBytes,
    codec: "wav",
    sampleRate: 24000,
    voice,
    provider: "openai",
    latencyMs: Date.now() - startedAt,
  };
}
