import { resolveSpokenLanguage } from "../../speech-text.js";
import {
  VoiceProviderError,
  combineSignals,
  isAbortError,
  readSafeErrorBody,
  type SttRequestOptions,
  type SttResult,
} from "../types.js";

export async function transcribeWithGoogle(
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  const { googleApiKey, googleProjectId, googleLocation } = opts.settings;
  if (!googleApiKey) {
    throw new VoiceProviderError("Google Cloud API key is not configured.", {
      code: "CONFIG_ERROR",
      provider: "google",
    });
  }
  if (!googleProjectId) {
    throw new VoiceProviderError(
      "Configure Google Cloud Project ID in plugin settings to use Google Cloud STT v2.",
      {
        code: "CONFIG_ERROR",
        provider: "google",
      },
    );
  }

  const location = googleLocation || "eu";
  const host =
    location === "global"
      ? "https://speech.googleapis.com"
      : `https://${encodeURIComponent(location)}-speech.googleapis.com`;
  const url = `${host}/v2/projects/${encodeURIComponent(googleProjectId)}/locations/${encodeURIComponent(location)}/recognizers/_:recognize`;

  const primaryLang = resolveSpokenLanguage("", opts.language, opts.clientLocale);
  const languageCodes =
    primaryLang === "ru-RU" ? ["ru-RU", "en-US"] : ["en-US", "ru-RU"];

  const startedAt = Date.now();
  const signal = combineSignals(opts.signal, 20_000);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "X-Goog-Api-Key": googleApiKey,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        config: {
          model: "chirp_3",
          languageCodes,
          autoDecodingConfig: {},
        },
        content: Buffer.from(wavBytes).toString("base64"),
      }),
      signal,
    });
  } catch (err) {
    if (opts.signal.aborted) throw err;
    throw new VoiceProviderError(
      isAbortError(err)
        ? "Google Cloud STT v2 timed out (20s)."
        : `Google STT network error: ${err instanceof Error ? err.message : String(err)}`,
      { code: "STT_FAILED", provider: "google", cause: err },
    );
  }

  if (!response.ok) {
    const detail = await readSafeErrorBody(response);
    const authHint =
      response.status === 401 || response.status === 403
        ? " (if your GCP project requires OAuth instead of an API key, switch STT to Yandex, OpenAI, or ElevenLabs)"
        : "";
    throw new VoiceProviderError(
      `Google STT v2 returned HTTP ${response.status}${authHint}${detail ? `: ${detail}` : ""}`,
      {
        code: response.status === 401 || response.status === 403 ? "CONFIG_ERROR" : "STT_FAILED",
        provider: "google",
        status: response.status,
      },
    );
  }

  const data = (await response.json()) as {
    results?: Array<{ alternatives?: Array<{ transcript?: string }> }>;
  };
  const text = (data.results ?? [])
    .map((r) => r.alternatives?.[0]?.transcript ?? "")
    .filter(Boolean)
    .join(" ")
    .trim();

  return {
    text,
    provider: "google",
    latencyMs: Date.now() - startedAt,
  };
}
