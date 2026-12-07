// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { MicrophoneCapture } from "../../src/app/audio/audio-capture.js";
import { VoiceAudioPlayer } from "../../src/app/audio/audio-player.js";

describe("app/audio-player & audio-capture regressions", () => {
  it("plays two consecutive completed Cascade turns via VoiceAudioPlayer when turnGeneration increments (P0-3)", () => {
    const spoken: string[] = [];
    const utterances: Array<{ text: string; onend?: (() => void) | null }> = [];

    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
        utterances.push(this);
      }
    }

    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [],
        cancel: () => {},
        speak: (u: FakeUtterance) => {
          spoken.push(u.text);
        },
      },
    });

    const player = new VoiceAudioPlayer();
    let drainedCount = 0;
    player.setOnDrained(() => {
      drainedCount += 1;
    });

    // Turn 1 (generation=2, chunkSeq=0)
    player.enqueueBrowserTts(2, 0, "First Cascade reply.", "en-US", 1.0);
    player.markStreamEnded(2, 1);
    expect(spoken).toEqual(["First Cascade reply."]);
    utterances[0]!.onend?.();
    expect(drainedCount).toBe(1);
    expect(player.isPlaying).toBe(false);

    // Turn 2 (generation=3, chunkSeq=0) — must NOT stay silent!
    player.enqueueBrowserTts(3, 0, "Second Cascade reply.", "en-US", 1.0);
    player.markStreamEnded(3, 1);
    expect(spoken).toEqual(["First Cascade reply.", "Second Cascade reply."]);
    utterances[1]!.onend?.();
    expect(drainedCount).toBe(2);
    expect(player.isPlaying).toBe(false);

    player.dispose();
  });

  it("stops late-resolved MediaStream tracks if MicrophoneCapture.stop() is called while getUserMedia is pending (P0-4)", async () => {
    let resolveGum: ((stream: MediaStream) => void) | null = null;
    const stopTrack = vi.fn();

    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: () =>
          new Promise<MediaStream>((resolve) => {
            resolveGum = resolve;
          }),
      },
    });

    const capture = new MicrophoneCapture();
    const startPromise = capture.start({ onFrame: () => {} });

    // Overlay closes before user finishes granting permission
    capture.stop();

    resolveGum!({
      getTracks: () => [{ stop: stopTrack }],
    } as unknown as MediaStream);

    await startPromise;
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });
});
