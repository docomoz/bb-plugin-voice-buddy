import { describe, expect, it, vi } from "vitest";
import { LiveSilenceGate } from "../../src/app/audio/live-silence-gate.js";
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

  it("LiveSilenceGate suppresses silence, flushes 300ms pre-roll on speech start, and emits onPauseStream after hangover", () => {
    const sentChunks: Int16Array[] = [];
    const onPauseStream = vi.fn();

    const gate = new LiveSilenceGate(
      {
        enabled: true,
        sensitivity: 3.0,
        bargeInEnabled: true,
        hangoverMs: 400, // 20 frames for fast test
        preRollFrames: 15, // 300ms
        batchFrames: 5,
      },
      {
        onAudioChunk: (pcm) => sentChunks.push(pcm),
        onPauseStream,
      },
    );

    const quiet = makeFrame(0.004);
    const speech = makeFrame(0.08);

    // 25 silent frames -> calibration + ring buffer filled, ZERO frames sent to Gemini!
    for (let i = 0; i < 25; i++) gate.processFrame(quiet.pcm, quiet.rms, false);
    expect(sentChunks).toHaveLength(0);
    expect(gate.isStreaming).toBe(false);

    // 2 speech frames (40ms) -> immediate wake-up with full 15-frame (300ms) pre-roll flushed!
    gate.processFrame(speech.pcm, speech.rms, false);
    gate.processFrame(speech.pcm, speech.rms, false);
    expect(gate.isStreaming).toBe(true);
    expect(sentChunks).toHaveLength(1);
    expect(sentChunks[0]!.length).toBe(15 * VAD_FRAME_SAMPLES);

    // 5 more speech frames -> 1 regular 100ms batch sent
    for (let i = 0; i < 5; i++) gate.processFrame(speech.pcm, speech.rms, false);
    expect(sentChunks).toHaveLength(2);
    expect(sentChunks[1]!.length).toBe(5 * VAD_FRAME_SAMPLES);

    // 20 silent frames (400ms hangover) -> gate pauses and signals audioStreamEnd
    for (let i = 0; i < 20; i++) gate.processFrame(quiet.pcm, quiet.rms, false);
    expect(gate.isStreaming).toBe(false);
    expect(onPauseStream).toHaveBeenCalledTimes(1);

    // Further silence sends zero additional chunks
    const countAfterPause = sentChunks.length;
    for (let i = 0; i < 20; i++) gate.processFrame(quiet.pcm, quiet.rms, false);
    expect(sentChunks).toHaveLength(countAfterPause);
  });
});
