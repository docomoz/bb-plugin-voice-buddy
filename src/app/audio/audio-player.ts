export interface OutputFrequencyMetrics {
  level: number;
  bass: number;
  mid: number;
  treble: number;
}

interface QueuedBinaryChunk {
  chunkSeq: number;
  bytes: Uint8Array;
}

interface QueuedBrowserChunk {
  chunkSeq: number;
  text: string;
  lang: string;
  rate: number;
}

export class VoiceAudioPlayer {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;

  private activeGeneration = 0;
  private nextStartTime = 0;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private readonly pendingBinary = new Map<number, QueuedBinaryChunk>();
  private nextDecodeSeq = 0;
  private decoding = false;

  // Browser speechSynthesis fallback queue
  private readonly pendingBrowser = new Map<number, QueuedBrowserChunk>();
  private nextBrowserSeq = 0;
  private browserSpeaking = false;
  private browserStartTs = 0;

  private streamEndedForGeneration = false;
  private totalExpectedChunks = -1;
  private onDrainedCallback: (() => void) | null = null;

  setOnDrained(cb: (() => void) | null): void {
    this.onDrainedCallback = cb;
  }

  get isPlaying(): boolean {
    return (
      this.activeSources.size > 0 ||
      this.decoding ||
      this.pendingBinary.size > 0 ||
      this.browserSpeaking ||
      this.pendingBrowser.size > 0
    );
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtx();
      this.gainNode = this.audioCtx.createGain();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  /**
   * Call inside a user click gesture to unlock browser AudioContext autoplay policy.
   */
  unlock(): void {
    try {
      this.ensureAudioContext();
    } catch {
      // ignore if AudioContext unavailable
    }
  }

  enqueueBinaryChunk(generation: number, chunkSeq: number, bytes: Uint8Array): void {
    if (generation < this.activeGeneration) return;
    if (generation > this.activeGeneration) {
      this.stopImmediately(generation);
    }
    this.pendingBinary.set(chunkSeq, { chunkSeq, bytes });
    void this.pumpBinaryQueue(generation);
  }

  /**
   * Zero-latency playback for native Gemini Live 24 kHz mono signed 16-bit LE PCM chunks.
   */
  enqueuePcm24Chunk(generation: number, chunkSeq: number, pcmBytes: Uint8Array): void {
    if (generation < this.activeGeneration) return;
    if (generation > this.activeGeneration) {
      this.stopImmediately(generation);
    }
    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    if (sampleCount === 0) return;

    const ctx = this.ensureAudioContext();
    const audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
    const channelData = audioBuffer.getChannelData(0);
    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) {
      channelData[i] = view.getInt16(i * 2, true) / 32768;
    }

    if (chunkSeq >= this.nextDecodeSeq) {
      this.nextDecodeSeq = chunkSeq + 1;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode ?? ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.012, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.activeSources.add(source);

    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {
        // ignore
      }
      if (generation === this.activeGeneration) {
        this.checkDrained();
      }
    };

    source.start(startAt);
  }

  enqueueBrowserTts(
    generation: number,
    chunkSeq: number,
    text: string,
    lang: string,
    rate: number,
  ): void {
    if (generation < this.activeGeneration) return;
    if (generation > this.activeGeneration) {
      this.stopImmediately(generation);
    }
    this.pendingBrowser.set(chunkSeq, { chunkSeq, text, lang, rate });
    this.pumpBrowserQueue(generation);
  }

  markStreamEnded(generation: number, totalChunks: number): void {
    if (generation !== this.activeGeneration) return;
    this.streamEndedForGeneration = true;
    this.totalExpectedChunks = totalChunks;
    this.checkDrained();
  }

  stopImmediately(nextGeneration?: number): void {
    if (typeof nextGeneration === "number") {
      this.activeGeneration = nextGeneration;
    } else {
      this.activeGeneration += 1;
    }

    for (const source of Array.from(this.activeSources)) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources.clear();
    this.pendingBinary.clear();
    this.nextDecodeSeq = 0;
    this.decoding = false;
    this.nextStartTime = 0;

    this.pendingBrowser.clear();
    this.nextBrowserSeq = 0;
    this.browserSpeaking = false;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }

    this.streamEndedForGeneration = false;
    this.totalExpectedChunks = -1;
  }

  getOutputFrequencyMetrics(): OutputFrequencyMetrics {
    if (this.analyser && this.freqBins && this.activeSources.size > 0) {
      this.analyser.getByteFrequencyData(this.freqBins);
      const len = this.freqBins.length;
      const bassEnd = Math.max(1, Math.floor(len * 0.18));
      const midEnd = Math.max(bassEnd + 1, Math.floor(len * 0.55));

      let bassSum = 0;
      let midSum = 0;
      let trebleSum = 0;
      for (let i = 0; i < len; i++) {
        const v = this.freqBins[i]! / 255;
        if (i < bassEnd) bassSum += v;
        else if (i < midEnd) midSum += v;
        else trebleSum += v;
      }

      const bass = bassSum / bassEnd;
      const mid = midSum / (midEnd - bassEnd);
      const treble = trebleSum / Math.max(1, len - midEnd);
      const level = Math.min(1, bass * 0.45 + mid * 0.4 + treble * 0.15);
      return { level, bass, mid, treble };
    }

    if (this.browserSpeaking) {
      const t = (performance.now() - this.browserStartTs) * 0.006;
      const level = 0.28 + 0.18 * Math.sin(t) + 0.1 * Math.sin(t * 2.7);
      return {
        level: Math.max(0.08, Math.min(0.8, level)),
        bass: Math.max(0.1, level * 0.9),
        mid: Math.max(0.1, level * 1.05),
        treble: Math.max(0.05, level * 0.6),
      };
    }

    return { level: 0, bass: 0, mid: 0, treble: 0 };
  }

  /**
   * Plays a standalone base64-encoded WAV/MP3 clip (used by "Test Voice" in Settings).
   */
  async playBase64Audio(audioBase64: string): Promise<void> {
    const binaryStr = atob(audioBase64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    const ctx = this.ensureAudioContext();
    const copy = bytes.slice().buffer;
    const buffer = await ctx.decodeAudioData(copy);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode ?? ctx.destination);
    source.start();
  }

  dispose(): void {
    this.stopImmediately();
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      this.gainNode = null;
      this.analyser = null;
      this.freqBins = null;
      void ctx.close().catch(() => {});
    }
  }

  private async pumpBinaryQueue(generation: number): Promise<void> {
    if (this.decoding) return;
    this.decoding = true;
    try {
      while (
        generation === this.activeGeneration &&
        this.pendingBinary.has(this.nextDecodeSeq)
      ) {
        const item = this.pendingBinary.get(this.nextDecodeSeq)!;
        this.pendingBinary.delete(this.nextDecodeSeq);
        this.nextDecodeSeq += 1;

        const ctx = this.ensureAudioContext();
        const arrayBuffer = item.bytes.slice().buffer;
        let decoded: AudioBuffer;
        try {
          decoded = await ctx.decodeAudioData(arrayBuffer);
        } catch {
          continue;
        }

        if (generation !== this.activeGeneration) {
          return;
        }

        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(this.gainNode ?? ctx.destination);

        const startAt = Math.max(ctx.currentTime + 0.015, this.nextStartTime);
        this.nextStartTime = startAt + decoded.duration;
        this.activeSources.add(source);

        source.onended = () => {
          this.activeSources.delete(source);
          try {
            source.disconnect();
          } catch {
            // ignore
          }
          if (generation === this.activeGeneration) {
            this.checkDrained();
          }
        };

        source.start(startAt);
      }
    } finally {
      this.decoding = false;
      if (generation === this.activeGeneration) {
        this.checkDrained();
      }
    }
  }

  private pumpBrowserQueue(generation: number): void {
    if (this.browserSpeaking) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.pendingBrowser.clear();
      this.checkDrained();
      return;
    }

    if (generation !== this.activeGeneration) return;
    if (!this.pendingBrowser.has(this.nextBrowserSeq)) {
      this.checkDrained();
      return;
    }

    const item = this.pendingBrowser.get(this.nextBrowserSeq)!;
    this.pendingBrowser.delete(this.nextBrowserSeq);
    this.nextBrowserSeq += 1;

    const utterance = new SpeechSynthesisUtterance(item.text);
    utterance.lang = item.lang;
    utterance.rate = Math.max(0.6, Math.min(2.0, item.rate || 1.05));

    const voices = window.speechSynthesis.getVoices();
    const langPrefix = item.lang.slice(0, 2).toLowerCase();
    const preferredPattern =
      langPrefix === "ru"
        ? /milena|yuri|katya|irina|dmitry|svetlana|google русский|natural/i
        : /samantha|ava|allison|alex|daniel|aria|jenny|guy|google us english|natural/i;
    const preferredVoice =
      voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith(langPrefix) &&
          preferredPattern.test(v.name),
      ) ?? voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }

    this.browserSpeaking = true;
    this.browserStartTs = performance.now();

    const finish = () => {
      this.browserSpeaking = false;
      if (generation === this.activeGeneration) {
        this.pumpBrowserQueue(generation);
      }
    };

    utterance.onend = finish;
    utterance.onerror = finish;
    window.speechSynthesis.speak(utterance);
  }

  private checkDrained(): void {
    if (!this.streamEndedForGeneration) return;
    if (this.isPlaying) return;
    const processed = Math.max(this.nextDecodeSeq, this.nextBrowserSeq);
    if (this.totalExpectedChunks >= 0 && processed < this.totalExpectedChunks) {
      return;
    }
    this.streamEndedForGeneration = false;
    this.onDrainedCallback?.();
  }
}
