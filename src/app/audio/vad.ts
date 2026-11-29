import type { VoiceInputMode } from "../../shared/protocol.js";
import { concatInt16Arrays, encodeWavPcm16 } from "./wav-encoder.js";

export const VAD_FRAME_MS = 20;
export const VAD_FRAME_SAMPLES = 320; // 20ms at 16 kHz

export interface VadConfig {
  inputMode: VoiceInputMode;
  sensitivity: number; // 1.5..5.0 multiplier over adaptive noise floor
  silenceMs: number; // hangover duration before committing utterance
  bargeInEnabled: boolean;
  maxUtteranceMs: number; // 26000 for Yandex, 55000 for others
}

export interface VadCallbacks {
  onSpeechStart?: () => void;
  onBargeInDetected?: () => void;
  onUtteranceReady: (wavBytes: Uint8Array, meta: { triggeredBargeIn: boolean; durationMs: number }) => void;
}

const CALIBRATION_FRAMES = 20; // 400ms
const PRE_ROLL_HANDS_FREE_FRAMES = 15; // 300ms
const PRE_ROLL_PTT_FRAMES = 6; // 120ms
const MIN_SPEECH_START_FRAMES = 4; // 80ms
const BARGE_IN_CONFIRM_FRAMES = 12; // 240ms anti-echo confirmation
const MIN_UTTERANCE_MS = 360;
const NOISE_FLOOR_CAP = 0.06;
const MIN_SPEECH_THRESHOLD = 0.012;
const MIN_BARGE_IN_THRESHOLD = 0.032;

export class VadController {
  private config: VadConfig;
  private readonly callbacks: VadCallbacks;

  private calibrationCount = 0;
  private calibrationSum = 0;
  private noiseFloorRms = 0.008;

  private readonly preRoll: Int16Array[] = [];
  private isAssistantSpeaking = false;
  private muted = false;

  // Hands-free state
  private inSpeech = false;
  private speechCandidateFrames: Int16Array[] = [];
  private bargeInCandidateFrames: Int16Array[] = [];
  private capturedFrames: Int16Array[] = [];
  private silenceFramesCount = 0;
  private triggeredBargeIn = false;

  // Push-to-talk state
  private pttActive = false;

  constructor(config: VadConfig, callbacks: VadCallbacks) {
    this.config = { ...config };
    this.callbacks = callbacks;
  }

  get currentNoiseFloor(): number {
    return this.noiseFloorRms;
  }

  get currentThreshold(): number {
    return Math.max(MIN_SPEECH_THRESHOLD, this.noiseFloorRms * this.config.sensitivity);
  }

  get isCapturingSpeech(): boolean {
    return this.inSpeech || this.pttActive;
  }

  updateConfig(partial: Partial<VadConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  setAssistantSpeaking(speaking: boolean): void {
    this.isAssistantSpeaking = speaking;
    if (!speaking) {
      this.bargeInCandidateFrames = [];
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.resetCaptureState();
    }
  }

  startPtt(): void {
    if (this.muted || this.pttActive) return;
    if (this.isAssistantSpeaking && this.config.bargeInEnabled) {
      this.triggeredBargeIn = true;
      this.callbacks.onBargeInDetected?.();
    } else {
      this.triggeredBargeIn = false;
    }
    this.pttActive = true;
    const preRollSlice = this.preRoll.slice(-PRE_ROLL_PTT_FRAMES);
    this.capturedFrames = preRollSlice.map((f) => new Int16Array(f));
    this.callbacks.onSpeechStart?.();
  }

  stopPtt(): void {
    if (!this.pttActive) return;
    this.pttActive = false;
    this.commitCapturedFrames();
  }

  resetCaptureState(): void {
    this.inSpeech = false;
    this.pttActive = false;
    this.speechCandidateFrames = [];
    this.bargeInCandidateFrames = [];
    this.capturedFrames = [];
    this.silenceFramesCount = 0;
    this.triggeredBargeIn = false;
  }

  /**
   * Feeds one 20ms mono 16kHz PCM16 frame + its RMS level.
   */
  processFrame(pcm16: Int16Array, rms: number): void {
    if (this.muted) return;

    // Maintain pre-roll ring buffer
    const frameCopy = new Int16Array(pcm16);
    this.preRoll.push(frameCopy);
    if (this.preRoll.length > PRE_ROLL_HANDS_FREE_FRAMES) {
      this.preRoll.shift();
    }

    // Initial noise floor calibration (only when assistant is silent)
    if (this.calibrationCount < CALIBRATION_FRAMES && !this.isAssistantSpeaking && !this.pttActive) {
      this.calibrationCount += 1;
      this.calibrationSum += rms;
      this.noiseFloorRms = Math.min(NOISE_FLOOR_CAP, this.calibrationSum / this.calibrationCount);
    }

    // Push-to-Talk mode: only record while button/Space is held
    if (this.config.inputMode === "push-to-talk") {
      if (this.pttActive) {
        this.capturedFrames.push(frameCopy);
        const durationMs = this.capturedFrames.length * VAD_FRAME_MS;
        if (durationMs >= this.config.maxUtteranceMs) {
          this.commitCapturedFrames({ keepRecording: true });
        }
      }
      return;
    }

    // Hands-Free mode
    const speechThreshold = this.currentThreshold;

    if (!this.inSpeech) {
      if (this.isAssistantSpeaking) {
        if (!this.config.bargeInEnabled) {
          return;
        }
        const bargeInThreshold = Math.max(speechThreshold * 1.85, MIN_BARGE_IN_THRESHOLD);
        if (rms > bargeInThreshold) {
          this.bargeInCandidateFrames.push(frameCopy);
          if (this.bargeInCandidateFrames.length >= BARGE_IN_CONFIRM_FRAMES) {
            this.inSpeech = true;
            this.triggeredBargeIn = true;
            this.silenceFramesCount = 0;
            this.capturedFrames = [
              ...this.preRoll.slice(0, Math.max(0, this.preRoll.length - this.bargeInCandidateFrames.length)),
              ...this.bargeInCandidateFrames,
            ];
            this.bargeInCandidateFrames = [];
            this.callbacks.onBargeInDetected?.();
            this.callbacks.onSpeechStart?.();
          }
        } else {
          this.bargeInCandidateFrames = [];
        }
        return;
      }

      // Normal silence listening
      if (rms > speechThreshold) {
        this.speechCandidateFrames.push(frameCopy);
        if (this.speechCandidateFrames.length >= MIN_SPEECH_START_FRAMES) {
          this.inSpeech = true;
          this.triggeredBargeIn = false;
          this.silenceFramesCount = 0;
          // Prepend pre-roll frames prior to candidate frames so initial consonants aren't clipped
          const preCount = Math.max(0, this.preRoll.length - this.speechCandidateFrames.length);
          this.capturedFrames = [
            ...this.preRoll.slice(0, preCount),
            ...this.speechCandidateFrames,
          ];
          this.speechCandidateFrames = [];
          this.callbacks.onSpeechStart?.();
        }
      } else {
        this.speechCandidateFrames = [];
        // Slow EMA update of noise floor during silence
        if (this.calibrationCount >= CALIBRATION_FRAMES) {
          this.noiseFloorRms = Math.min(
            NOISE_FLOOR_CAP,
            this.noiseFloorRms * 0.985 + rms * 0.015,
          );
        }
      }
      return;
    }

    // Currently capturing speech in hands-free mode
    this.capturedFrames.push(frameCopy);

    if (rms > speechThreshold * 0.85) {
      this.silenceFramesCount = 0;
    } else {
      this.silenceFramesCount += 1;
    }

    const totalMs = this.capturedFrames.length * VAD_FRAME_MS;
    if (totalMs >= this.config.maxUtteranceMs) {
      this.commitCapturedFrames({ keepRecording: true });
      return;
    }

    const silenceMs = this.silenceFramesCount * VAD_FRAME_MS;
    if (silenceMs >= this.config.silenceMs) {
      this.inSpeech = false;
      this.commitCapturedFrames();
    }
  }

  private commitCapturedFrames(opts?: { keepRecording?: boolean }): void {
    const frames = this.capturedFrames;
    const wasBargeIn = this.triggeredBargeIn;
    this.capturedFrames = [];
    this.silenceFramesCount = 0;
    this.triggeredBargeIn = false;

    const durationMs = frames.length * VAD_FRAME_MS;
    if (durationMs < MIN_UTTERANCE_MS) {
      if (!opts?.keepRecording) {
        this.inSpeech = false;
      }
      return;
    }

    const merged = concatInt16Arrays(frames);
    const wavBytes = encodeWavPcm16(merged, 16000);
    this.callbacks.onUtteranceReady(wavBytes, {
      triggeredBargeIn: wasBargeIn,
      durationMs,
    });
  }
}
