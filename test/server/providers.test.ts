import { afterEach, describe, expect, it, vi } from "vitest";
import { wrapPcm16AsWav } from "../../src/server/audio/wav.js";
import { transcribeWithElevenLabs } from "../../src/server/providers/stt/elevenlabs.js";
import { transcribeWithOpenAI } from "../../src/server/providers/stt/openai.js";
import {
  YANDEX_STT_MAX_PCM_BYTES,
  transcribeWithYandex,
} from "../../src/server/providers/stt/yandex.js";
import { synthesizeWithElevenLabs } from "../../src/server/providers/tts/elevenlabs.js";
import { synthesizeWithGoogle } from "../../src/server/providers/tts/google.js";
import { synthesizeWithOpenAI } from "../../src/server/providers/tts/openai.js";
import { synthesizeWithYandex } from "../../src/server/providers/tts/yandex.js";
import { normalizeSettings } from "../../src/server/settings.js";

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

function makeSettings(overrides: Record<string, unknown> = {}) {
  return normalizeSettings({
    yandexApiKey: "ya-secret",
    yandexFolderId: "b1g-folder",
    elevenlabsApiKey: "el-secret",
    openaiApiKey: "oa-secret",
    googleApiKey: "gc-secret",
    googleProjectId: "my-proj",
    ...overrides,
  });
}

describe("server/providers STT & TTS adapters", () => {
  it("Yandex STT sends raw LPCM 16kHz with Api-Key header and enforces 30s/960KB limit", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toContain("https://stt.api.cloud.yandex.net/speech/v1/stt:recognize");
      expect(url).toContain("format=lpcm");
      expect(url).toContain("sampleRateHertz=16000");
      expect(url).toContain("folderId=b1g-folder");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Api-Key ya-secret");
      expect((init?.body as ArrayBuffer).byteLength).toBe(6400);
      return new Response(JSON.stringify({ result: "привет кодекс" }), { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const wav = wrapPcm16AsWav(new Uint8Array(6400), 16000, 1);
    const res = await transcribeWithYandex(wav, {
      language: "ru-RU",
      settings: makeSettings(),
      signal: new AbortController().signal,
    });
    expect(res.text).toBe("привет кодекс");

    // Over 30s limit rejected before fetch
    const tooBig = wrapPcm16AsWav(new Uint8Array(YANDEX_STT_MAX_PCM_BYTES + 2), 16000, 1);
    await expect(
      transcribeWithYandex(tooBig, {
        language: "ru-RU",
        settings: makeSettings(),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/maximum 30s/i);
  });

  it("OpenAI STT passes response_format=json for gpt-4o-mini-transcribe", async () => {
    let capturedForm: FormData | null = null;
    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedForm = init?.body as FormData;
      return new Response(JSON.stringify({ text: "check AudioWorklet" }), { status: 200 });
    }) as typeof fetch;

    const wav = wrapPcm16AsWav(new Uint8Array(3200), 16000, 1);
    const res = await transcribeWithOpenAI(wav, {
      language: "ru-RU",
      settings: makeSettings({ openaiSttModel: "gpt-4o-mini-transcribe" }),
      signal: new AbortController().signal,
    });
    expect(res.text).toBe("check AudioWorklet");
    expect(capturedForm!.get("response_format")).toBe("json");
    expect(capturedForm!.get("model")).toBe("gpt-4o-mini-transcribe");
  });

  it("ElevenLabs STT sends xi-api-key and scribe_v2", async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedForm: FormData | null = null;
    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedHeaders = init?.headers as Record<string, string>;
      capturedForm = init?.body as FormData;
      return new Response(JSON.stringify({ text: "привет" }), { status: 200 });
    }) as typeof fetch;

    const wav = wrapPcm16AsWav(new Uint8Array(3200), 16000, 1);
    const res = await transcribeWithElevenLabs(wav, {
      language: "ru-RU",
      settings: makeSettings(),
      signal: new AbortController().signal,
    });
    expect(res.text).toBe("привет");
    expect(capturedHeaders["xi-api-key"]).toBe("el-secret");
    expect(capturedForm!.get("model_id")).toBe("scribe_v2");
  });

  it("Yandex TTS v3 sends utteranceSynthesis JSON, decodes NDJSON PCM chunks as 22050Hz WAV, and omits unsupported role on kirill", async () => {
    let capturedJson: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input, init) => {
      expect(String(input)).toContain("tts/v3/utteranceSynthesis");
      capturedJson = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const chunk1 = JSON.stringify({
        result: { audioChunk: { data: Buffer.from(new Uint8Array(320)).toString("base64") } },
      });
      const chunk2 = JSON.stringify({
        result: { audioChunk: { data: Buffer.from(new Uint8Array(320)).toString("base64") } },
      });
      return new Response(`${chunk1}\n${chunk2}\n`, { status: 200 });
    }) as typeof fetch;

    const res = await synthesizeWithYandex("Привет!", {
      settings: makeSettings({ yandexVoice: "kirill", yandexEmotion: "good" }),
      signal: new AbortController().signal,
    });
    expect(res.codec).toBe("wav");
    expect(res.sampleRate).toBe(22050);
    expect(res.audioBytes.byteLength).toBe(44 + 640);
    expect(capturedJson.unsafeMode).toBe(true);
    const hints = capturedJson.hints as Array<Record<string, unknown>>;
    expect(hints.some((h) => h.voice === "kirill")).toBe(true);
    expect(hints.some((h) => "role" in h)).toBe(false);
  });

  it("ElevenLabs TTS clamps speed strictly into [0.7..1.2] and uses eleven_flash_v2_5", async () => {
    let capturedJson: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (input, init) => {
      expect(String(input)).toContain("output_format=mp3_44100_128");
      capturedJson = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), { status: 200 });
    }) as typeof fetch;

    const res = await synthesizeWithElevenLabs("Тест", {
      settings: makeSettings({ speechSpeed: 1.9 }),
      signal: new AbortController().signal,
    });
    expect(res.codec).toBe("mp3");
    expect(capturedJson.model_id).toBe("eleven_flash_v2_5");
    expect((capturedJson.voice_settings as { speed: number }).speed).toBe(1.2);
  });

  it("OpenAI TTS includes instructions only for gpt-4o-mini-tts", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(wrapPcm16AsWav(new Uint8Array(320), 24000, 1), { status: 200 });
    }) as typeof fetch;

    await synthesizeWithOpenAI("Один", {
      settings: makeSettings({ openaiTtsModel: "gpt-4o-mini-tts" }),
      signal: new AbortController().signal,
    });
    await synthesizeWithOpenAI("Два", {
      settings: makeSettings({ openaiTtsModel: "tts-1" }),
      signal: new AbortController().signal,
    });

    expect(typeof bodies[0]!.instructions).toBe("string");
    expect(bodies[1]!.instructions).toBeUndefined();
  });

  it("Google Chirp 3 HD TTS resolves language dynamically for persona names and legacy ru-RU names", async () => {
    const wavSample = wrapPcm16AsWav(new Uint8Array(320), 24000, 1);
    const capturedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ audioContent: Buffer.from(wavSample).toString("base64") }),
        { status: 200 },
      );
    }) as typeof fetch;

    const resEn = await synthesizeWithGoogle("Hello from Google Chirp", {
      settings: makeSettings({ googleVoice: "Aoede", language: "auto" }),
      signal: new AbortController().signal,
    });
    expect(resEn.codec).toBe("wav");
    expect(resEn.voice).toBe("en-US-Chirp3-HD-Aoede");
    expect((capturedBodies[0]!.voice as Record<string, unknown>).languageCode).toBe("en-US");
    expect((capturedBodies[0]!.audioConfig as Record<string, unknown>).speakingRate).toBeUndefined();

    // Legacy ru-RU-Chirp3-HD-Kore value still adapts to text language
    const resRu = await synthesizeWithGoogle("Привет из Google", {
      settings: makeSettings({ googleVoice: "ru-RU-Chirp3-HD-Kore", language: "auto" }),
      signal: new AbortController().signal,
    });
    expect(resRu.voice).toBe("ru-RU-Chirp3-HD-Kore");
    expect((capturedBodies[1]!.voice as Record<string, unknown>).languageCode).toBe("ru-RU");
  });
});
