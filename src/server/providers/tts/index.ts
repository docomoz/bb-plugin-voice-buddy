import type { CloudTtsProviderId } from "../../../shared/protocol.js";
import type { TtsRequestOptions, TtsResult } from "../types.js";
import { synthesizeWithElevenLabs } from "./elevenlabs.js";
import { synthesizeWithGoogle } from "./google.js";
import { synthesizeWithOpenAI } from "./openai.js";
import { synthesizeWithYandex } from "./yandex.js";

export async function runCloudTtsProvider(
  provider: CloudTtsProviderId,
  text: string,
  opts: TtsRequestOptions,
): Promise<TtsResult> {
  switch (provider) {
    case "yandex":
      return synthesizeWithYandex(text, opts);
    case "elevenlabs":
      return synthesizeWithElevenLabs(text, opts);
    case "openai":
      return synthesizeWithOpenAI(text, opts);
    case "google":
      return synthesizeWithGoogle(text, opts);
  }
}
