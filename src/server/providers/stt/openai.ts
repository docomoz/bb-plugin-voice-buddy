import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  toExactArrayBuffer,
  type SttRequestOptions,
  type SttResult,
} from "../types.js";

export async function transcribeWithOpenAI(
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  const { openaiApiKey, openaiBaseUrl, openaiSttModel } = opts.settings;
  if (!openaiApiKey) {
    throw new VoiceProviderError("OpenAI API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "openai",
    });
  }

  const baseUrl = openaiBaseUrl.replace(/\/+$/, "");
  const form = new FormData();
  form.set("model", openaiSttModel);
  form.set("file", new File([toExactArrayBuffer(wavBytes)], "speech.wav", { type: "audio/wav" }));
  form.set("response_format", "json");
  if (opts.language === "ru-RU") {
    form.set("language", "ru");
  } else if (opts.language === "en-US") {
    form.set("language", "en");
  }
  form.set(
    "prompt",
    "Software engineering voice conversation with technical terms (BB, Codex, Antigravity, API, Git, TypeScript, WebSocket).",
  );

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiApiKey}`,
      },
      body: form,
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "OpenAI STT timed out (20s)."
        : `OpenAI STT network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "STT_FAILED", provider: "openai", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    throw new VoiceProviderError(
      `OpenAI STT returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "STT_FAILED",
        provider: "openai",
        status: response.status,
      },
    );
  }

  const data = (await response.json()) as { text?: unknown };
  const text = typeof data.text === "string" ? data.text.trim() : "";

  return {
    text,
    provider: "openai",
    latencyMs: Date.now() - startedAt,
  };
}
