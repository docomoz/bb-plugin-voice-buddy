import { describe, expect, it, vi } from "vitest";
import { VAD_FRAME_SAMPLES, VadController } from "../../src/app/audio/vad.js";
import { parseWavHeader } from "../../src/server/audio/wav.js";

function makeFrame(amplitude: number): { pcm: Int16Array; rms: number } {
  const pcm = new Int16Array(VAD_FRAME_SAMPLES);
  const val = Math.round(amplitude * 32767);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = i % 2 === 0 ? val : -val;
  }
  return { pcm, rms: amplitude };
}

describe("app/audio/vad", () => {
  it("calibrates noise floor, includes 300ms pre-roll, ignores clicks, and commits after silenceMs", () => {
    const onSpeechStart = vi.fn();
    const onUtteranceReady = vi.fn();

    const vad = new VadController(
      {
        inputMode: "hands-free",
        sensitivity: 2.5,
        silenceMs: 400, // 20 frames
        bargeInEnabled: true,
        maxUtteranceMs: 26_000,
      },
      { onSpeechStart, onUtteranceReady },
    );

    const quiet = makeFrame(0.005);
    const speech = makeFrame(0.08);

    // 25 quiet frames -> calibration (400ms) + fill pre-roll (300ms)
    for (let i = 0; i < 25; i++) vad.processFrame(quiet.pcm, quiet.rms);
    expect(onSpeechStart).not.toHaveBeenCalled();

    // Short click (2 frames = 40ms < 80ms) must be ignored
    vad.processFrame(speech.pcm, speech.rms);
    vad.processFrame(speech.pcm, speech.rms);
    vad.processFrame(quiet.pcm, quiet.rms);
    expect(onSpeechStart).not.toHaveBeenCalled();

    // Real speech: 15 frames (300ms) + 20 quiet frames (400ms hangover)
    for (let i = 0; i < 15; i++) vad.processFrame(speech.pcm, speech.rms);
    expect(onSpeechStart).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 20; i++) vad.processFrame(quiet.pcm, quiet.rms);
    expect(onUtteranceReady).toHaveBeenCalledTimes(1);

    const [wavBytes, meta] = onUtteranceReady.mock.calls[0]!;
    expect(meta.triggeredBargeIn).toBe(false);
    // Should include pre-roll + speech + hangover (>= 300 + 300 + 400 - small margin)
    const parsed = parseWavHeader(wavBytes);
    expect(parsed).not.toBeNull();
    expect(parsed!.durationMs).toBeGreaterThanOrEqual(800);
  });

  it("enforces anti-echo barge-in barrier while assistant is speaking", () => {
    const onBargeInDetected = vi.fn();
    const onUtteranceReady = vi.fn();

    const vad = new VadController(
      {
        inputMode: "hands-free",
        sensitivity: 2.5,
        silenceMs: 400,
        bargeInEnabled: true,
        maxUtteranceMs: 26_000,
      },
      { onBargeInDetected, onUtteranceReady },
    );

    const quiet = makeFrame(0.004);
    for (let i = 0; i < 20; i++) vad.processFrame(quiet.pcm, quiet.rms);

    vad.setAssistantSpeaking(true);

    // Mild echo (0.025 < 0.032 min barge-in threshold) must NOT trigger barge-in
    const echo = makeFrame(0.025);
    for (let i = 0; i < 15; i++) vad.processFrame(echo.pcm, echo.rms);
    expect(onBargeInDetected).not.toHaveBeenCalled();

    // Strong sustained user voice (0.12 for 12+ frames = 240ms) triggers barge-in
    const loud = makeFrame(0.12);
    for (let i = 0; i < 16; i++) vad.processFrame(loud.pcm, loud.rms);
    expect(onBargeInDetected).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 20; i++) vad.processFrame(quiet.pcm, quiet.rms);
    expect(onUtteranceReady).toHaveBeenCalledTimes(1);
    expect(onUtteranceReady.mock.calls[0]![1].triggeredBargeIn).toBe(true);
  });
});
