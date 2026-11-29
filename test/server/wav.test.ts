import { describe, expect, it } from "vitest";
import {
  WAV_HEADER_SIZE,
  parseWavHeader,
  stripWavHeader,
  validateWav16kMono,
  wrapPcm16AsWav,
} from "../../src/server/audio/wav.js";

describe("server/audio/wav", () => {
  it("wraps PCM16 mono 16kHz into valid 44-byte RIFF/WAVE and strips back cleanly", () => {
    const pcm = new Uint8Array(3200); // 100ms at 16kHz mono 16-bit
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = i & 0xff;
    }

    const wav = wrapPcm16AsWav(pcm, 16000, 1);
    expect(wav.byteLength).toBe(WAV_HEADER_SIZE + pcm.byteLength);

    const parsed = validateWav16kMono(wav);
    expect(parsed.audioFormat).toBe(1);
    expect(parsed.channels).toBe(1);
    expect(parsed.sampleRate).toBe(16000);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.dataSize).toBe(3200);
    expect(parsed.durationMs).toBe(100);

    const stripped = stripWavHeader(wav);
    expect(stripped.byteLength).toBe(pcm.byteLength);
    expect(stripped[0]).toBe(0);
    expect(stripped[255]).toBe(255);
  });

  it("rejects corrupted or non-16kHz WAV buffers", () => {
    expect(parseWavHeader(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const wav48 = wrapPcm16AsWav(new Uint8Array(640), 48000, 1);
    expect(() => validateWav16kMono(wav48)).toThrow(/16000/);
    const wavStereo = wrapPcm16AsWav(new Uint8Array(640), 16000, 2);
    expect(() => validateWav16kMono(wavStereo)).toThrow(/mono/i);
  });
});
