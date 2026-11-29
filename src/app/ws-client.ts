import {
  decodeServerAudioFrame,
  encodeClientAudioFrame,
  type ClientWsMessage,
  type DecodedServerAudioFrame,
  type ServerWsMessage,
} from "../shared/protocol.js";

const RECONNECT_BACKOFF_MS = [800, 2000, 4500] as const;

export interface VoiceWsCallbacks {
  onOpen?: (isReconnect: boolean) => void;
  onMessage: (msg: ServerWsMessage) => void;
  onAudioFrame: (frame: DecodedServerAudioFrame) => void;
  onReconnecting?: (attempt: number, maxAttempts: number) => void;
  onClose?: (event: { code: number; reason: string; willReconnect: boolean }) => void;
  onError?: (message: string) => void;
}

export class VoiceWsClient {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByClient = false;
  private hasOpenedOnce = false;
  private reconnectAttempt = 0;
  private liveSeq = 1;
  private readonly url: string;
  private readonly callbacks: VoiceWsCallbacks;

  constructor(pluginId: string, callbacks: VoiceWsCallbacks) {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    this.url = `${protocol}//${window.location.host}/api/v1/plugins/${encodeURIComponent(pluginId)}/http/ws`;
    this.callbacks = callbacks;
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.closedByClient = false;
    this.clearReconnectTimer();
    this.openSocket();
  }

  private openSocket(): void {
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (this.closedByClient) {
        ws.close(1000, "Closed");
        return;
      }
      const isReconnect = this.hasOpenedOnce;
      this.hasOpenedOnce = true;
      this.reconnectAttempt = 0;
      this.startHeartbeat();
      this.callbacks.onOpen?.(isReconnect);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        try {
          const parsed = JSON.parse(ev.data) as ServerWsMessage;
          this.callbacks.onMessage(parsed);
        } catch {
          // ignore malformed JSON
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer) {
        const decoded = decodeServerAudioFrame(new Uint8Array(ev.data));
        if (decoded) {
          this.callbacks.onAudioFrame(decoded);
        }
      }
    };

    ws.onerror = () => {
      if (!this.closedByClient) {
        this.callbacks.onError?.("WebSocket connection error with BB server.");
      }
    };

    ws.onclose = (ev) => {
      this.stopHeartbeat();
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this.closedByClient) return;

      const canRetry =
        ev.code !== 1000 && this.reconnectAttempt < RECONNECT_BACKOFF_MS.length;
      this.callbacks.onClose?.({
        code: ev.code,
        reason: ev.reason,
        willReconnect: canRetry,
      });

      if (canRetry) {
        const delayMs = RECONNECT_BACKOFF_MS[this.reconnectAttempt]!;
        this.reconnectAttempt += 1;
        this.callbacks.onReconnecting?.(
          this.reconnectAttempt,
          RECONNECT_BACKOFF_MS.length,
        );
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.closedByClient) {
            this.openSocket();
          }
        }, delayMs);
      }
    };
  }

  sendJson(msg: ClientWsMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  sendAudioUtterance(
    utteranceSeq: number,
    wavBytes: Uint8Array,
    opts?: { bargeIn?: boolean },
  ): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const frame = encodeClientAudioFrame(utteranceSeq, wavBytes, opts);
    this.ws.send(frame);
    return true;
  }

  /**
   * Streams raw 16 kHz mono signed 16-bit LE PCM directly into Gemini Live.
   */
  sendLivePcm16Chunk(pcm16: Int16Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || pcm16.length === 0) {
      return false;
    }
    const rawBytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
    const frame = encodeClientAudioFrame(this.liveSeq++, rawBytes, { liveStream: true });
    this.ws.send(frame);
    return true;
  }

  sendLiveAudioEnd(): boolean {
    return this.sendJson({ type: "live.audio_end" });
  }

  sendDelegationCancel(): boolean {
    return this.sendJson({ type: "delegation.cancel" });
  }

  close(): void {
    this.closedByClient = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    if (this.ws) {
      try {
        this.ws.close(1000, "Client closed");
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      this.sendJson({ type: "ping", ts: Date.now() });
    }, 20_000);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
