import { VAD_FRAME_SAMPLES } from "./vad.js";
import { computePcm16Rms, downsampleTo16kPcm16 } from "./wav-encoder.js";

export interface AudioCaptureCallbacks {
  onFrame: (pcm16: Int16Array, rms: number) => void;
  onError?: (error: Error) => void;
}

const WORKLET_PROCESSOR_NAME = "bb-voice-buddy-capture";

const WORKLET_SOURCE = `
class BbVoiceCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor("${WORKLET_PROCESSOR_NAME}", BbVoiceCaptureProcessor);
`;

export class MicrophoneCapture {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private muteGain: GainNode | null = null;
  private pendingPcm: number[] = [];
  private active = false;
  private startEpoch = 0;

  async start(callbacks: AudioCaptureCallbacks): Promise<void> {
    if (this.active) return;
    const epoch = ++this.startEpoch;

    if (typeof window === "undefined" || !window.isSecureContext) {
      throw new Error(
        "Microphone access requires a secure context (HTTPS or localhost).",
      );
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not support microphone capture (getUserMedia).");
    }

    let acquiredStream: MediaStream;
    try {
      acquiredStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        throw new Error("Microphone permission denied. Allow microphone access in browser settings.");
      }
      if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        throw new Error("No microphone found. Connect an input device and try again.");
      }
      throw new Error(
        `Failed to start microphone: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (epoch !== this.startEpoch) {
      for (const track of acquiredStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      return;
    }
    this.stream = acquiredStream;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    this.audioCtx = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (epoch !== this.startEpoch) {
      this.stop();
      return;
    }

    const sampleRate = ctx.sampleRate;
    this.sourceNode = ctx.createMediaStreamSource(this.stream);
    this.muteGain = ctx.createGain();
    this.muteGain.gain.value = 0;

    const handleFloatChunk = (float32: Float32Array) => {
      if (!this.active || epoch !== this.startEpoch) return;
      const pcm16 = downsampleTo16kPcm16(float32, sampleRate, 16000);
      for (let i = 0; i < pcm16.length; i++) {
        this.pendingPcm.push(pcm16[i]!);
      }

      while (this.pendingPcm.length >= VAD_FRAME_SAMPLES) {
        const frame = new Int16Array(this.pendingPcm.splice(0, VAD_FRAME_SAMPLES));
        const rms = computePcm16Rms(frame);
        callbacks.onFrame(frame, rms);
      }
    };

    this.active = true;
    this.pendingPcm = [];

    // Try inline Blob AudioWorklet first; fall back cleanly to ScriptProcessorNode
    let workletLoaded = false;
    if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet) {
      let blobUrl: string | null = null;
      try {
        const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
        blobUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(blobUrl);
        if (epoch !== this.startEpoch) {
          this.stop();
          return;
        }
        this.workletNode = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME);
        this.workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
          if (ev.data instanceof Float32Array) {
            handleFloatChunk(ev.data);
          }
        };
        this.sourceNode.connect(this.workletNode);
        this.workletNode.connect(this.muteGain);
        this.muteGain.connect(ctx.destination);
        workletLoaded = true;
      } catch {
        workletLoaded = false;
      } finally {
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
        }
      }
    }

    if (epoch !== this.startEpoch) {
      this.stop();
      return;
    }

    if (!workletLoaded) {
      try {
        this.scriptNode = ctx.createScriptProcessor(2048, 1, 1);
        this.scriptNode.onaudioprocess = (ev) => {
          const channel = ev.inputBuffer.getChannelData(0);
          handleFloatChunk(channel);
        };
        this.sourceNode.connect(this.scriptNode);
        this.scriptNode.connect(this.muteGain);
        this.muteGain.connect(ctx.destination);
      } catch (err) {
        this.stop();
        const error = err instanceof Error ? err : new Error(String(err));
        callbacks.onError?.(error);
        throw error;
      }
    }
  }

  stop(): void {
    this.startEpoch += 1;
    this.active = false;
    this.pendingPcm = [];

    try {
      this.workletNode?.port.close();
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    this.workletNode = null;

    try {
      if (this.scriptNode) {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      }
    } catch {
      // ignore
    }
    this.scriptNode = null;

    try {
      this.sourceNode?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.muteGain = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }

    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      void ctx.close().catch(() => {});
    }
  }
}
