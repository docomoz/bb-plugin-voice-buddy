import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SttProviderId } from "../../../shared/protocol.js";
import type { SttRequestOptions, SttResult } from "../types.js";
import { transcribeWithBbBuiltin } from "./bb-builtin.js";
import { transcribeWithElevenLabs } from "./elevenlabs.js";
import { transcribeWithGoogle } from "./google.js";
import { transcribeWithOpenAI } from "./openai.js";
import { transcribeWithYandex } from "./yandex.js";

export async function runSttProvider(
  bb: BbPluginApi,
  provider: SttProviderId,
  wavBytes: Uint8Array,
  opts: SttRequestOptions,
): Promise<SttResult> {
  switch (provider) {
    case "bb-builtin":
      return transcribeWithBbBuiltin(bb, wavBytes, opts);
    case "yandex":
      return transcribeWithYandex(wavBytes, opts);
    case "elevenlabs":
      return transcribeWithElevenLabs(wavBytes, opts);
    case "openai":
      return transcribeWithOpenAI(wavBytes, opts);
    case "google":
      return transcribeWithGoogle(wavBytes, opts);
  }
}
