import { VAD_FRAME_MS } from "./vad.js";
import { concatInt16Arrays } from "./wav-encoder.js";

export interface LiveSilenceGateConfig {
  enabled: boolean;
  sensitivity: number; // 1.5..5.0 noise-floor multiplier
  bargeInEnabled: boolean;
  hangoverMs?: number; // silence duration before pausing stream (default 2200ms)
  preRollFrames?: number; // ring buffer size in 20ms frames (default 15 = 300ms)
  batchFrames?: number; // outgoing PCM batch size in 20ms frames (default 5 = 100ms)
}

export interface LiveSilenceGateCallbacks {
  onAudioChunk: (pcm16: Int16Array) => void;
  onPauseStream: () => void;
  onStateChange?: (streaming: boolean) => void;
}

const CALIBRATION_FRAMES = 20; // 400ms initial noise calibration
const DEFAULT_PRE_ROLL_FRAMES = 15; // 300ms
const DEFAULT_HANGOVER_MS = 2_200; // generous hangover so Gemini server VAD always finishes end-of-speech
const DEFAULT_BATCH_FRAMES = 5; // 100ms chunks
const MIN_SPEECH_START_FRAMES = 2; // 40ms ultra-fast wake-up
const BARGE_IN_START_FRAMES = 4; // 80ms anti-echo confirmation
const NOISE_FLOOR_CAP = 0.05;
const MIN_SPEECH_THRESHOLD = 0.01;
const MIN_BARGE_IN_THRESHOLD = 0.028;

/**
 * Client-side silence gate for Gemini Live Hands-Free streaming.
 *
 * When enabled:
 * - While speech is active (and for `hangoverMs` after speech ends), streams 100ms PCM16 chunks live.
 * - After sustained silence, flushes any buffered frames, fires `onPauseStream()` (`live.audio_end`),
 *   and stops sending silent frames (saving ~60-80% of input audio tokens / TPM).
 * - Maintains a 300ms rolling pre-roll ring buffer during silence so the very first consonant of
 *   the user's next sentence is flushed immediately on wake-up with zero clipping.
 */
export class LiveSilenceGate {
  private config: Required<LiveSilenceGateConfig>;
  private readonly callbacks: LiveSilenceGateCallbacks;

  private calibrationCount = 0;
  private calibrationSum = 0;
  private noiseFloorRms = 0.007;

  private readonly preRoll: Int16Array[] = [];
  private batch: Int16Array[] = [];
  private speechCandidateCount = 0;
  private silenceFramesCount = 0;
  private streaming = false;

  constructor(config: LiveSilenceGateConfig, callbacks: LiveSilenceGateCallbacks) {
    this.config = {
      enabled: config.enabled,
      sensitivity: config.sensitivity,
      bargeInEnabled: config.bargeInEnabled,
      hangoverMs: config.hangoverMs ?? DEFAULT_HANGOVER_MS,
      preRollFrames: config.preRollFrames ?? DEFAULT_PRE_ROLL_FRAMES,
      batchFrames: config.batchFrames ?? DEFAULT_BATCH_FRAMES,
    };
    this.callbacks = callbacks;
  }

  get isStreaming(): boolean {
    return this.streaming;
  }

  get currentThreshold(): number {
    // Slightly gentler multiplier than cascade VAD so soft beginnings are never missed
    return Math.max(
      MIN_SPEECH_THRESHOLD,
      this.noiseFloorRms * Math.max(1.5, this.config.sensitivity * 0.85),
    );
  }

  updateConfig(partial: Partial<LiveSilenceGateConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  reset(opts?: { notifyPause?: boolean }): void {
    const wasStreaming = this.streaming;
    this.batch = [];
    this.preRoll.length = 0;
    this.speechCandidateCount = 0;
    this.silenceFramesCount = 0;
    this.streaming = false;
    if (wasStreaming) {
      this.callbacks.onStateChange?.(false);
      if (opts?.notifyPause) {
        this.callbacks.onPauseStream();
      }
    }
  }

  processFrame(pcm16: Int16Array, rms: number, isAssistantSpeaking: boolean): void {
    // Pass-through mode when silence gating is disabled
    if (!this.config.enabled) {
      const frameToSend =
        !this.config.bargeInEnabled && isAssistantSpeaking
          ? new Int16Array(pcm16.length)
          : pcm16;
      this.batch.push(frameToSend);
      if (this.batch.length >= this.config.batchFrames) {
        const merged = concatInt16Arrays(this.batch);
        this.batch = [];
        this.callbacks.onAudioChunk(merged);
      }
      return;
    }

    const frameCopy = new Int16Array(pcm16);

    // Keep rolling 300ms pre-roll ring buffer
    this.preRoll.push(frameCopy);
    if (this.preRoll.length > this.config.preRollFrames) {
      this.preRoll.shift();
    }

    // Initial noise floor calibration during assistant silence
    if (this.calibrationCount < CALIBRATION_FRAMES && !isAssistantSpeaking) {
      this.calibrationCount += 1;
      this.calibrationSum += rms;
      this.noiseFloorRms = Math.min(NOISE_FLOOR_CAP, this.calibrationSum / this.calibrationCount);
    }

    // When assistant is speaking and barge-in is disabled, pause mic stream completely (saves tokens + prevents echo)
    if (isAssistantSpeaking && !this.config.bargeInEnabled) {
      this.speechCandidateCount = 0;
      if (this.streaming) {
        this.pauseNow();
      }
      return;
    }

    const threshold = this.currentThreshold;

    if (!this.streaming) {
      const neededFrames = isAssistantSpeaking ? BARGE_IN_START_FRAMES : MIN_SPEECH_START_FRAMES;
      const wakeThreshold = isAssistantSpeaking
        ? Math.max(threshold * 1.6, MIN_BARGE_IN_THRESHOLD)
        : threshold;

      if (rms > wakeThreshold) {
        this.speechCandidateCount += 1;
        if (this.speechCandidateCount >= neededFrames) {
          this.streaming = true;
          this.speechCandidateCount = 0;
          this.silenceFramesCount = 0;
          this.callbacks.onStateChange?.(true);

          // Flush the entire 300ms rolling pre-roll (includes the wake-up frames) immediately
          const mergedPreRoll = concatInt16Arrays(this.preRoll);
          this.preRoll.length = 0;
          this.batch = [];
          if (mergedPreRoll.length > 0) {
            this.callbacks.onAudioChunk(mergedPreRoll);
          }
        }
      } else {
        this.speechCandidateCount = 0;
        if (this.calibrationCount >= CALIBRATION_FRAMES && !isAssistantSpeaking) {
          this.noiseFloorRms = Math.min(
            NOISE_FLOOR_CAP,
            this.noiseFloorRms * 0.985 + rms * 0.015,
          );
        }
      }
      return;
    }

    // Currently streaming live to Gemini
    this.batch.push(frameCopy);
    if (this.batch.length >= this.config.batchFrames) {
      const merged = concatInt16Arrays(this.batch);
      this.batch = [];
      this.callbacks.onAudioChunk(merged);
    }

    if (rms > threshold * 0.8) {
      this.silenceFramesCount = 0;
    } else {
      this.silenceFramesCount += 1;
    }

    const silenceMs = this.silenceFramesCount * VAD_FRAME_MS;
    if (silenceMs >= this.config.hangoverMs && !isAssistantSpeaking) {
      this.pauseNow();
    }
  }

  private pauseNow(): void {
    if (this.batch.length > 0) {
      const merged = concatInt16Arrays(this.batch);
      this.batch = [];
      this.callbacks.onAudioChunk(merged);
    }
    this.streaming = false;
    this.silenceFramesCount = 0;
    this.speechCandidateCount = 0;
    this.callbacks.onStateChange?.(false);
    this.callbacks.onPauseStream();
  }
}
