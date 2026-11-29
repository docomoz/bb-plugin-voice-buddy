import { describe, expect, it } from "vitest";
import {
  computePcm16Rms,
  downsampleTo16kPcm16,
  encodeWavPcm16,
} from "../../src/app/audio/wav-encoder.js";
import { validateWav16kMono } from "../../src/server/audio/wav.js";

describe("app/audio/wav-encoder", () => {
  it("downsamples 48kHz sine wave to 16kHz mono PCM16 and encodes valid 44-byte WAV", () => {
    const srcRate = 48000;
    const durationSec = 0.25;
    const srcLen = srcRate * durationSec;
    const sine = new Float32Array(srcLen);
    for (let i = 0; i < srcLen; i++) {
      sine[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / srcRate);
    }

    const pcm16 = downsampleTo16kPcm16(sine, srcRate, 16000);
    expect(pcm16.length).toBe(Math.floor(srcLen / 3));
    expect(computePcm16Rms(pcm16)).toBeGreaterThan(0.25);

    const wav = encodeWavPcm16(pcm16, 16000);
    const parsed = validateWav16kMono(wav);
    expect(parsed.durationMs).toBe(250);
    expect(parsed.dataSize).toBe(pcm16.length * 2);
  });
});
