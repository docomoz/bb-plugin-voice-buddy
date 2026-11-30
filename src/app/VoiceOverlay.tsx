import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_usePluginId as usePluginId,
  experimental_useProviders as useProviders,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { usePortalScopeProps } from "@/lib/portal-scope";
import {
  GEMINI_LIVE_VOICES,
  STT_PROVIDER_IDS,
  TTS_PROVIDER_IDS,
  type CloudTtsProviderId,
  type ServerWsMessage,
  type SttProviderId,
  type TtsProviderId,
  type VoiceEngineMode,
  type VoiceInputMode,
  type VoiceSessionState,
} from "../shared/protocol.js";
import type { VoiceBuddyRpcContract, VoiceInfo } from "../shared/rpc.js";
import { VoiceOrb } from "./VoiceOrb.js";
import { MicrophoneCapture } from "./audio/audio-capture.js";
import { VoiceAudioPlayer } from "./audio/audio-player.js";
import { LiveSilenceGate } from "./audio/live-silence-gate.js";
import { VadController } from "./audio/vad.js";
import { concatInt16Arrays } from "./audio/wav-encoder.js";
import {
  CaptionsIcon,
  CloseIcon,
  ExpandIcon,
  MicIcon,
  MicOffIcon,
  MinimizeIcon,
  StopSquareIcon,
  ThreadLinkIcon,
  VoiceBuddyIcon,
} from "./icons.js";
import { useVoiceBus, voiceBus, type VoiceLaunchRequest } from "./voice-bus.js";
import { VoiceWsClient } from "./ws-client.js";

interface CaptionEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
}

interface BackgroundDelegationState {
  active: boolean;
  taskId?: string;
  taskSummary?: string;
  toolLabel?: string;
  startedAt?: number;
  queuedCount?: number;
}

const STT_LABELS: Record<SttProviderId, string> = {
  "bb-builtin": "BB STT",
  yandex: "Yandex STT",
  openai: "OpenAI STT",
  elevenlabs: "ElevenLabs STT",
  google: "Google STT",
};

const TTS_LABELS: Record<TtsProviderId, string> = {
  browser: "Browser TTS",
  yandex: "Yandex v3",
  elevenlabs: "ElevenLabs",
  openai: "OpenAI TTS",
  google: "Google Chirp 3",
};

const LIVE_BATCH_FRAMES = 5; // 5 * 20ms = 100ms chunks -> 3200 bytes PCM16

const DRAG_REGION_STYLE = {
  WebkitAppRegion: "drag",
  appRegion: "drag",
} as CSSProperties;

const NO_DRAG_REGION_STYLE = {
  WebkitAppRegion: "no-drag",
  appRegion: "no-drag",
} as CSSProperties;

const MINI_POS_STORAGE_KEY = "bb-voice-buddy:mini-pos:v1";
const MINI_MARGIN_PX = 12;

interface MiniPosition {
  x: number;
  y: number;
}

function clampMiniPosition(pos: MiniPosition, width: number, height: number): MiniPosition {
  if (typeof window === "undefined") return pos;
  const maxX = Math.max(MINI_MARGIN_PX, window.innerWidth - width - MINI_MARGIN_PX);
  const maxY = Math.max(MINI_MARGIN_PX, window.innerHeight - height - MINI_MARGIN_PX);
  return {
    x: Math.min(maxX, Math.max(MINI_MARGIN_PX, Math.round(pos.x))),
    y: Math.min(maxY, Math.max(MINI_MARGIN_PX, Math.round(pos.y))),
  };
}

function loadSavedMiniPosition(): MiniPosition | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(MINI_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === "number" && typeof parsed.y === "number" && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return clampMiniPosition({ x: parsed.x, y: parsed.y }, 344, 180);
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function detectMacElectronApp(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const platform = navigator.platform || "";
  return /Electron/i.test(ua) && (/Mac/i.test(platform) || /Mac OS X/i.test(ua));
}

function formatStateLabel(
  state: VoiceSessionState,
  opts: {
    engine: VoiceEngineMode;
    detail: string | null;
    muted: boolean;
    inputMode: VoiceInputMode;
    isCapturingSpeech: boolean;
    wsConnected: boolean;
    reconnectingText: string | null;
  },
): string {
  if (!opts.wsConnected) {
    return opts.reconnectingText ?? "Connecting to BB server…";
  }
  if (opts.muted && (state === "idle" || state === "listening")) {
    return "Microphone muted (M)";
  }
  switch (state) {
    case "idle":
      if (opts.detail) return opts.detail;
      return opts.inputMode === "push-to-talk"
        ? "Hold Space or orb to speak"
        : "Ready to talk";
    case "listening":
      if (opts.engine === "gemini-live") {
        return opts.inputMode === "push-to-talk"
          ? opts.isCapturingSpeech
            ? "Listening live…"
            : "Gemini Live • Hold Space or orb"
          : "Gemini Live • Listening live…";
      }
      if (opts.isCapturingSpeech) return "Listening to you…";
      return opts.inputMode === "push-to-talk"
        ? "Hold Space or orb to speak"
        : "Listening…";
    case "transcribing":
      return "Transcribing…";
    case "thinking":
      return opts.engine === "gemini-live" ? "Thinking…" : "Agent thinking…";
    case "tool_use":
      return opts.detail ? opts.detail : "BB agent working with tools…";
    case "speaking":
      return opts.engine === "gemini-live"
        ? "Gemini Live speaking… (interrupt anytime)"
        : "Speaking… (speak or tap to interrupt)";
    case "error":
      return opts.detail ? `Error: ${opts.detail}` : "Something went wrong";
  }
}

export function VoiceOverlay() {
  const bus = useVoiceBus();
  if (!bus.open || !bus.request) {
    return null;
  }
  return <VoiceOverlaySession key={bus.request.launchId} request={bus.request} />;
}

function VoiceOverlaySession({ request }: { request: VoiceLaunchRequest }) {
  const pluginId = usePluginId();
  const portalScopeProps = usePortalScopeProps();
  const navigate = useBbNavigate();
  const rpc = useRpc<VoiceBuddyRpcContract>();
  const providersState = useProviders();

  const [wsConnected, setWsConnected] = useState(false);
  const [reconnectingText, setReconnectingText] = useState<string | null>(null);
  const [sessionState, setSessionState] = useState<VoiceSessionState>("idle");
  const [stateDetail, setStateDetail] = useState<string | null>(null);
  const [boundThreadId, setBoundThreadId] = useState<string | null>(
    request.scope.kind === "thread" || request.scope.kind === "queued-message"
      ? request.scope.threadId
      : null,
  );
  const [effectiveEngine, setEffectiveEngine] = useState<VoiceEngineMode>("cascade");
  const [effectiveStt, setEffectiveStt] = useState<SttProviderId>("bb-builtin");
  const [effectiveTts, setEffectiveTts] = useState<TtsProviderId>("browser");
  const [activeVoice, setActiveVoice] = useState<string>("browser");
  const [cloudVoices, setCloudVoices] = useState<VoiceInfo[]>([]);
  const [inputMode, setInputMode] = useState<VoiceInputMode>("hands-free");
  const [bargeInEnabled, setBargeInEnabled] = useState<boolean>(true);
  const [muted, setMuted] = useState(false);
  const [isCapturingSpeech, setIsCapturingSpeech] = useState(false);
  const [showCaptions, setShowCaptions] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [miniPos, setMiniPos] = useState<MiniPosition | null>(() => loadSavedMiniPosition());
  const [captions, setCaptions] = useState<CaptionEntry[]>([]);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [delegation, setDelegation] = useState<BackgroundDelegationState>({ active: false });
  const [delegationNow, setDelegationNow] = useState<number>(() => Date.now());
  const [readyProviders, setReadyProviders] = useState<{
    geminiLive: boolean;
    stt: Record<SttProviderId, boolean>;
    tts: Record<TtsProviderId, boolean>;
  } | null>(null);

  const wsRef = useRef<VoiceWsClient | null>(null);
  const captureRef = useRef<MicrophoneCapture | null>(null);
  const vadRef = useRef<VadController | null>(null);
  const liveGateRef = useRef<LiveSilenceGate | null>(null);
  const playerRef = useRef<VoiceAudioPlayer | null>(null);
  const micRmsRef = useRef(0);
  const turnGenRef = useRef(1);
  const utteranceSeqRef = useRef(1);
  const captionsEndRef = useRef<HTMLDivElement | null>(null);
  const miniCardRef = useRef<HTMLDivElement | null>(null);
  const sessionStateRef = useRef<VoiceSessionState>("idle");
  sessionStateRef.current = sessionState;

  const boundThreadIdRef = useRef<string | null>(boundThreadId);
  boundThreadIdRef.current = boundThreadId;
  const engineRef = useRef<VoiceEngineMode>(effectiveEngine);
  engineRef.current = effectiveEngine;
  const inputModeRef = useRef<VoiceInputMode>(inputMode);
  inputModeRef.current = inputMode;
  const bargeInRef = useRef<boolean>(bargeInEnabled);
  bargeInRef.current = bargeInEnabled;
  const mutedRef = useRef<boolean>(muted);
  mutedRef.current = muted;
  const livePttHeldRef = useRef<boolean>(false);
  const liveBatchRef = useRef<Int16Array[]>([]);

  // Fetch authoritative server config & sync VAD + barge-in settings immediately
  useEffect(() => {
    let cancelled = false;
    void rpc
      .call("getConfigStatus", {})
      .then((res) => {
        if (cancelled) return;
        setReadyProviders(res.providersReady);
        setEffectiveEngine(res.effectiveEngine);
        setEffectiveStt(res.effectiveStt);
        setEffectiveTts(res.effectiveTts);
        setInputMode(res.inputMode);
        setBargeInEnabled(res.bargeInEnabled);
        bargeInRef.current = res.bargeInEnabled;
        vadRef.current?.updateConfig({
          inputMode: res.inputMode,
          sensitivity: res.vadSensitivity,
          silenceMs: res.vadSilenceMs,
          bargeInEnabled: res.bargeInEnabled,
          maxUtteranceMs: res.effectiveStt === "yandex" ? 26_000 : 55_000,
        });
        liveGateRef.current?.updateConfig({
          enabled: res.liveSilenceGating,
          sensitivity: res.vadSensitivity,
          bargeInEnabled: res.bargeInEnabled,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  // Fetch voices for any active cloud Cascade TTS provider (OpenAI, ElevenLabs, Yandex, Google)
  useEffect(() => {
    if (effectiveEngine !== "cascade" || effectiveTts === "browser") {
      setCloudVoices([]);
      return;
    }
    let cancelled = false;
    void rpc
      .call("listVoices", { provider: effectiveTts as CloudTtsProviderId })
      .then((res) => {
        if (!cancelled) {
          setCloudVoices(res.voices);
        }
      })
      .catch(() => {
        if (!cancelled) setCloudVoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveEngine, effectiveTts, rpc]);

  // Live elapsed timer for background BB agent pill
  useEffect(() => {
    if (!delegation.active) return;
    setDelegationNow(Date.now());
    const timer = setInterval(() => {
      setDelegationNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [delegation.active, delegation.startedAt]);

  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [captions, showCaptions]);

  const handleInterrupt = useCallback((reason: "barge_in" | "user_stop" | "mute" = "user_stop") => {
    turnGenRef.current += 1;
    playerRef.current?.stopImmediately(turnGenRef.current);
    vadRef.current?.setAssistantSpeaking(false);
    wsRef.current?.sendJson({ type: "turn.interrupt", reason });
    setSessionState("listening");
    setStateDetail(null);
  }, []);

  const handleCancelDelegation = useCallback(() => {
    wsRef.current?.sendDelegationCancel();
    setDelegation({ active: false });
    toast.info("Stopped background BB agent task");
  }, []);

  const handleClose = useCallback(() => {
    playerRef.current?.stopImmediately();
    captureRef.current?.stop();
    wsRef.current?.close();
    voiceBus.close();
  }, []);

  const startPttHold = useCallback(() => {
    if (engineRef.current === "gemini-live") {
      if (mutedRef.current || livePttHeldRef.current) return;
      livePttHeldRef.current = true;
      liveBatchRef.current = [];
      setIsCapturingSpeech(true);
      if (playerRef.current?.isPlaying) {
        handleInterrupt("barge_in");
      }
      return;
    }
    vadRef.current?.startPtt();
  }, [handleInterrupt]);

  const stopPttHold = useCallback(() => {
    if (engineRef.current === "gemini-live") {
      if (!livePttHeldRef.current) return;
      livePttHeldRef.current = false;
      setIsCapturingSpeech(false);
      if (liveBatchRef.current.length > 0) {
        const merged = concatInt16Arrays(liveBatchRef.current);
        liveBatchRef.current = [];
        wsRef.current?.sendLivePcm16Chunk(merged);
      }
      wsRef.current?.sendLiveAudioEnd();
      return;
    }
    vadRef.current?.stopPtt();
  }, []);

  useEffect(() => {
    const player = new VoiceAudioPlayer();
    player.unlock();
    playerRef.current = player;

    const vad = new VadController(
      {
        inputMode: inputModeRef.current,
        sensitivity: 3.0,
        silenceMs: 700,
        bargeInEnabled: bargeInRef.current,
        maxUtteranceMs: 55_000,
      },
      {
        onSpeechStart: () => {
          setIsCapturingSpeech(true);
          setErrorBanner(null);
        },
        onBargeInDetected: () => {
          turnGenRef.current += 1;
          player.stopImmediately(turnGenRef.current);
          vad.setAssistantSpeaking(false);
          wsRef.current?.sendJson({ type: "turn.interrupt", reason: "barge_in" });
        },
        onUtteranceReady: (wavBytes, meta) => {
          setIsCapturingSpeech(false);
          const seq = utteranceSeqRef.current++;
          const sent = wsRef.current?.sendAudioUtterance(seq, wavBytes, {
            bargeIn: meta.triggeredBargeIn,
          });
          if (!sent) {
            setErrorBanner("Not connected to BB server — please try speaking again.");
          }
        },
      },
    );
    vadRef.current = vad;

    player.setOnDrained(() => {
      vad.setAssistantSpeaking(false);
      if (sessionStateRef.current === "speaking") {
        setSessionState("listening");
      }
    });

    const handleServerMessage = (msg: ServerWsMessage) => {
      switch (msg.type) {
        case "session.ready": {
          turnGenRef.current = msg.turnGeneration;
          setEffectiveEngine(msg.effectiveEngine);
          setEffectiveStt(msg.effectiveStt);
          setEffectiveTts(msg.effectiveTts);
          setActiveVoice(msg.activeVoice);
          liveBatchRef.current = [];
          vad.updateConfig({
            maxUtteranceMs: msg.effectiveStt === "yandex" ? 26_000 : 55_000,
          });
          if (msg.threadId) {
            setBoundThreadId(msg.threadId);
          }
          setBannerNotice(msg.fallbackNotice ?? null);
          break;
        }
        case "state": {
          if (msg.turnGeneration < turnGenRef.current) return;
          setSessionState(msg.state);
          setStateDetail(msg.detail ?? null);
          if (msg.state === "speaking") {
            vad.setAssistantSpeaking(true);
          } else if (msg.state === "listening" || msg.state === "idle") {
            if (!player.isPlaying) {
              vad.setAssistantSpeaking(false);
            }
          }
          break;
        }
        case "delegation.status": {
          setDelegation({
            active: msg.active,
            taskId: msg.taskId,
            taskSummary: msg.taskSummary,
            toolLabel: msg.toolLabel,
            startedAt: msg.startedAt,
            queuedCount: msg.queuedCount,
          });
          break;
        }
        case "thread.bound": {
          setBoundThreadId(msg.threadId);
          navigate.toThread(msg.threadId);
          break;
        }
        case "transcript.user": {
          setErrorBanner(null);
          setCaptions((prev) => [
            ...prev.slice(-14),
            { id: `u_${msg.turnGeneration}_${msg.utteranceSeq}`, role: "user", text: msg.text },
          ]);
          break;
        }
        case "transcript.assistant_delta": {
          if (msg.turnGeneration < turnGenRef.current) return;
          const entryId = `a_${msg.turnGeneration}`;
          setCaptions((prev) => {
            const idx = prev.findIndex((c) => c.id === entryId);
            if (idx === -1) {
              return [...prev.slice(-14), { id: entryId, role: "assistant", text: msg.delta }];
            }
            const next = [...prev];
            next[idx] = { ...next[idx]!, text: next[idx]!.text + msg.delta };
            return next;
          });
          break;
        }
        case "transcript.assistant_done": {
          if (msg.turnGeneration < turnGenRef.current) return;
          if (!msg.text) return;
          const entryId = `a_${msg.turnGeneration}`;
          setCaptions((prev) => {
            const idx = prev.findIndex((c) => c.id === entryId);
            if (idx === -1) {
              return [...prev.slice(-14), { id: entryId, role: "assistant", text: msg.text }];
            }
            const next = [...prev];
            next[idx] = { ...next[idx]!, text: msg.text };
            return next;
          });
          break;
        }
        case "audio.browser_tts": {
          if (msg.turnGeneration < turnGenRef.current) return;
          vad.setAssistantSpeaking(true);
          setSessionState("speaking");
          player.enqueueBrowserTts(
            msg.turnGeneration,
            msg.chunkSeq,
            msg.text,
            msg.lang,
            msg.rate,
          );
          break;
        }
        case "audio.end": {
          if (msg.turnGeneration < turnGenRef.current) return;
          player.markStreamEnded(msg.turnGeneration, msg.totalChunks);
          if (msg.totalChunks === 0) {
            vad.setAssistantSpeaking(false);
            setSessionState("listening");
          }
          break;
        }
        case "turn.interrupted": {
          turnGenRef.current = Math.max(turnGenRef.current, msg.turnGeneration);
          player.stopImmediately(turnGenRef.current);
          vad.setAssistantSpeaking(false);
          setSessionState("listening");
          break;
        }
        case "error": {
          setErrorBanner(msg.message);
          if (!msg.recoverable) {
            setSessionState("error");
            setStateDetail(msg.message);
          }
          break;
        }
        case "pong":
          break;
      }
    };

    const ws = new VoiceWsClient(pluginId, {
      onOpen: (isReconnect) => {
        setWsConnected(true);
        setReconnectingText(null);
        setErrorBanner(null);
        const currentThreadId = boundThreadIdRef.current;
        const scope =
          isReconnect && currentThreadId
            ? ({ kind: "thread", threadId: currentThreadId } as const)
            : request.scope;
        ws.sendJson({
          type: "session.start",
          scope,
          selection: request.selection ?? null,
          overrides: {
            inputMode: inputModeRef.current,
          },
          clientLocale: typeof navigator !== "undefined" ? navigator.language : undefined,
        });
      },
      onMessage: handleServerMessage,
      onAudioFrame: (frame) => {
        if (frame.turnGeneration < turnGenRef.current) return;
        vad.setAssistantSpeaking(true);
        setSessionState("speaking");
        if (frame.codec === "pcm24") {
          player.enqueuePcm24Chunk(frame.turnGeneration, frame.chunkSeq, frame.audioBytes);
        } else {
          player.enqueueBinaryChunk(frame.turnGeneration, frame.chunkSeq, frame.audioBytes);
        }
      },
      onReconnecting: (attempt, maxAttempts) => {
        setReconnectingText(`Reconnecting to BB server (${attempt}/${maxAttempts})…`);
      },
      onError: (message) => {
        setErrorBanner(message);
      },
      onClose: ({ willReconnect }) => {
        setWsConnected(false);
        if (!willReconnect) {
          setReconnectingText(null);
        }
      },
    });
    wsRef.current = ws;
    ws.connect();

    const liveGate = new LiveSilenceGate(
      {
        enabled: true,
        sensitivity: 3.0,
        bargeInEnabled: bargeInRef.current,
        batchFrames: LIVE_BATCH_FRAMES,
      },
      {
        onAudioChunk: (pcm16) => {
          ws.sendLivePcm16Chunk(pcm16);
        },
        onPauseStream: () => {
          ws.sendJson({ type: "live.audio_end" });
        },
      },
    );
    liveGateRef.current = liveGate;

    const capture = new MicrophoneCapture();
    captureRef.current = capture;
    void capture
      .start({
        onFrame: (pcm16, rms) => {
          micRmsRef.current = rms;

          if (engineRef.current === "gemini-live") {
            if (mutedRef.current) return;
            if (inputModeRef.current === "push-to-talk") {
              if (!livePttHeldRef.current) return;
              liveBatchRef.current.push(pcm16);
              if (liveBatchRef.current.length >= LIVE_BATCH_FRAMES) {
                const merged = concatInt16Arrays(liveBatchRef.current);
                liveBatchRef.current = [];
                ws.sendLivePcm16Chunk(merged);
              }
              return;
            }
            // Hands-Free Gemini Live: client-side silence gating with 300ms pre-roll
            liveGate.processFrame(pcm16, rms, player.isPlaying);
            return;
          }

          vad.processFrame(pcm16, rms);
        },
        onError: (err) => {
          setErrorBanner(err.message);
          setSessionState("error");
          setStateDetail(err.message);
        },
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        setErrorBanner(message);
        setSessionState("error");
        setStateDetail(message);
      });

    return () => {
      capture.stop();
      liveGate.reset();
      ws.close();
      player.dispose();
      captureRef.current = null;
      wsRef.current = null;
      playerRef.current = null;
      vadRef.current = null;
      liveGateRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginId, request.launchId]);

  useEffect(() => {
    vadRef.current?.updateConfig({ inputMode });
    if (inputMode === "push-to-talk") {
      setIsCapturingSpeech(false);
      livePttHeldRef.current = false;
      liveBatchRef.current = [];
      liveGateRef.current?.reset({ notifyPause: true });
    }
  }, [inputMode]);

  useEffect(() => {
    vadRef.current?.setMuted(muted);
    if (muted) {
      micRmsRef.current = 0;
      setIsCapturingSpeech(false);
      livePttHeldRef.current = false;
      liveBatchRef.current = [];
      liveGateRef.current?.reset({ notifyPause: true });
    }
  }, [muted]);

  // Keep floating mini-widget clamped inside viewport on window resize
  useEffect(() => {
    if (!minimized || !miniPos) return;
    const onResize = () => {
      const rect = miniCardRef.current?.getBoundingClientRect();
      const w = rect?.width ?? 344;
      const h = rect?.height ?? 180;
      setMiniPos((prev) => (prev ? clampMiniPosition(prev, w, h) : prev));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [minimized, miniPos]);

  const handleMiniDragStart = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, select, input, a")) return;
    const card = miniCardRef.current;
    if (!card) return;

    e.preventDefault();
    const rect = card.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;
    let latestPos: MiniPosition = clampMiniPosition(
      { x: rect.left, y: rect.top },
      rect.width,
      rect.height,
    );
    setMiniPos(latestPos);

    const onPointerMove = (moveEvent: PointerEvent) => {
      latestPos = clampMiniPosition(
        { x: moveEvent.clientX - offsetX, y: moveEvent.clientY - offsetY },
        rect.width,
        rect.height,
      );
      setMiniPos(latestPos);
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      try {
        window.localStorage?.setItem(MINI_POS_STORAGE_KEY, JSON.stringify(latestPos));
      } catch {
        // ignore storage errors
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  }, []);

  useEffect(() => {
    // When minimized into the floating widget, don't hijack keyboard shortcuts (Esc/M/Space)
    // so the user can type, edit, and dismiss BB dialogs freely while talking.
    if (minimized) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }
      if (
        (e.key === "m" || e.key === "M" || e.key === "ь" || e.key === "Ь") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        setMuted((prev) => !prev);
        return;
      }
      if (e.code === "Space" && inputMode === "push-to-talk" && !e.repeat) {
        e.preventDefault();
        startPttHold();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && inputMode === "push-to-talk") {
        e.preventDefault();
        stopPttHold();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [handleClose, inputMode, minimized, startPttHold, stopPttHold]);

  const activeProvider = useMemo(() => {
    const providerId = request.selection?.providerId;
    if (!providerId) return null;
    return providersState.providers.find((p) => p.id === providerId) ?? null;
  }, [providersState.providers, request.selection?.providerId]);

  const handleSessionOverride = (patch: {
    engine?: VoiceEngineMode;
    sttProvider?: SttProviderId;
    ttsProvider?: TtsProviderId;
    voiceId?: string;
  }) => {
    if (patch.engine) {
      playerRef.current?.stopImmediately();
      liveBatchRef.current = [];
      toast.info(
        patch.engine === "gemini-live"
          ? "Switching to Gemini Live Hybrid (~0.4s)…"
          : "Switching to Cascade mode (direct BB agent)",
      );
    }
    if (patch.sttProvider) {
      toast.info(`STT switched to ${STT_LABELS[patch.sttProvider]}`);
    }
    if (patch.ttsProvider) {
      toast.info(`TTS switched to ${TTS_LABELS[patch.ttsProvider]}`);
    }
    if (patch.voiceId) {
      setActiveVoice(patch.voiceId);
      toast.info(`Voice: ${patch.voiceId}`);
    }
    wsRef.current?.sendJson({
      type: "session.update",
      overrides: patch,
    });
  };

  // In Gemini Live mode, never allow orb tap / turn.interrupt to kill background BB agent tasks
  const canInterrupt =
    effectiveEngine === "gemini-live"
      ? sessionState === "speaking" || sessionState === "thinking"
      : sessionState === "speaking" ||
        sessionState === "thinking" ||
        sessionState === "tool_use" ||
        sessionState === "transcribing";

  const statusText = formatStateLabel(sessionState, {
    engine: effectiveEngine,
    detail: stateDetail,
    muted,
    inputMode,
    isCapturingSpeech,
    wsConnected,
    reconnectingText,
  });

  const isMacDesktop = useMemo(() => detectMacElectronApp(), []);
  const geminiReady = readyProviders ? readyProviders.geminiLive : true;
  const delegationElapsedSec =
    delegation.active && delegation.startedAt
      ? Math.max(0, Math.floor((delegationNow - delegation.startedAt) / 1000))
      : 0;

  const overlay = (
    <div
      {...portalScopeProps}
      role="dialog"
      aria-modal="true"
      aria-label="BB Voice Buddy"
      className="fixed inset-0 z-50 flex flex-col bg-background/95 text-foreground backdrop-blur-md"
    >
      {/* Header (draggable titlebar region on BB Desktop; reserves space for macOS traffic lights) */}
      <header
        style={DRAG_REGION_STYLE}
        className={`flex select-none flex-wrap items-center justify-between gap-3 border-b border-border/60 py-3 pr-4 sm:pr-6 ${
          isMacDesktop ? "pl-[84px]" : "pl-4 sm:pl-6"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <VoiceBuddyIcon className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-tight">BB Voice Buddy</span>
              {activeProvider ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs text-muted-foreground">
                  <ProviderIcon providerKind="agent" provider={activeProvider} className="size-3.5" />
                  <span className="truncate max-w-[140px]">
                    {request.selection?.model || activeProvider.displayName}
                  </span>
                </span>
              ) : request.selection?.model ? (
                <span className="inline-flex items-center rounded-full border border-border bg-card px-2 py-0.5 text-xs text-muted-foreground">
                  {request.selection.model}
                </span>
              ) : null}
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {boundThreadId ? `Thread ${boundThreadId}` : "New voice thread"}
            </p>
          </div>
        </div>

        {/* Engine / Voice / Provider controls (explicitly non-draggable so clicks & selects work cleanly) */}
        <div style={NO_DRAG_REGION_STYLE} className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Voice engine"
            value={effectiveEngine}
            onChange={(e) =>
              handleSessionOverride({ engine: e.target.value as VoiceEngineMode })
            }
            className="h-8 rounded-md border border-border bg-card px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="cascade">Cascade (BB agent)</option>
            <option value="gemini-live" disabled={!geminiReady}>
              Gemini Live (~0.4s + BB){!geminiReady ? " (no key)" : ""}
            </option>
          </select>

          {effectiveEngine === "gemini-live" ? (
            <select
              aria-label="Gemini Live voice"
              value={activeVoice}
              onChange={(e) => handleSessionOverride({ voiceId: e.target.value })}
              className="h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            >
              {GEMINI_LIVE_VOICES.map((v) => (
                <option key={v} value={v}>
                  Voice: {v}
                </option>
              ))}
            </select>
          ) : (
            <>
              <select
                aria-label="STT provider"
                value={effectiveStt}
                onChange={(e) =>
                  handleSessionOverride({ sttProvider: e.target.value as SttProviderId })
                }
                className="h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                {STT_PROVIDER_IDS.map((id) => {
                  const ready = readyProviders ? readyProviders.stt[id] : true;
                  return (
                    <option key={id} value={id} disabled={!ready}>
                      {STT_LABELS[id]}
                      {!ready ? " (no key)" : ""}
                    </option>
                  );
                })}
              </select>

              <select
                aria-label="TTS provider"
                value={effectiveTts}
                onChange={(e) =>
                  handleSessionOverride({ ttsProvider: e.target.value as TtsProviderId })
                }
                className="h-8 rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              >
                {TTS_PROVIDER_IDS.map((id) => {
                  const ready = readyProviders ? readyProviders.tts[id] : true;
                  return (
                    <option key={id} value={id} disabled={!ready}>
                      {TTS_LABELS[id]}
                      {!ready ? " (no key)" : ""}
                    </option>
                  );
                })}
              </select>

              {effectiveTts !== "browser" && cloudVoices.length > 0 && (
                <select
                  aria-label="Cloud TTS voice"
                  value={activeVoice}
                  onChange={(e) => handleSessionOverride({ voiceId: e.target.value })}
                  className="h-8 max-w-[160px] rounded-md border border-border bg-card px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {!cloudVoices.some((v) => v.id === activeVoice) && activeVoice && (
                    <option value={activeVoice}>{activeVoice}</option>
                  )}
                  {cloudVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}

          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 rounded-md px-2.5 text-xs font-medium"
            aria-label="Minimize Voice Buddy"
            onClick={() => setMinimized(true)}
          >
            <MinimizeIcon className="size-3.5" />
            <span>Mini</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 rounded-md px-2.5 text-xs font-medium"
            aria-label="Close Voice Buddy"
            onClick={handleClose}
          >
            <CloseIcon className="size-3.5" />
            <span>Close</span>
            <kbd className="hidden rounded border border-border/80 bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground sm:inline">
              Esc
            </kbd>
          </Button>
        </div>
      </header>

      {/* Banners */}
      {(bannerNotice || errorBanner) && (
        <div className="mx-auto mt-3 flex w-full max-w-xl flex-col gap-2 px-4">
          {bannerNotice && (
            <div className="rounded-lg border border-border bg-card/90 px-3 py-2 text-xs text-muted-foreground">
              {bannerNotice}
            </div>
          )}
          {errorBanner && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <span className="min-w-0 flex-1">{errorBanner}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {effectiveEngine === "gemini-live" && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      setErrorBanner(null);
                      handleSessionOverride({ engine: "cascade" });
                    }}
                  >
                    Use Cascade
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setErrorBanner(null)}
                >
                  Dismiss
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Stage */}
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-4 py-4">
        <VoiceOrb
          state={sessionState}
          getMicLevel={() => (muted ? 0 : micRmsRef.current)}
          getOutputMetrics={() =>
            playerRef.current?.getOutputFrequencyMetrics() ?? {
              level: 0,
              bass: 0,
              mid: 0,
              treble: 0,
            }
          }
          isCapturingSpeech={isCapturingSpeech}
          isPttMode={inputMode === "push-to-talk"}
          onClick={() => {
            if (canInterrupt) {
              handleInterrupt("user_stop");
            }
          }}
          onPttStart={startPttHold}
          onPttEnd={stopPttHold}
        />

        <div className="text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-card/80 px-3.5 py-1.5 text-sm font-medium text-foreground">
            <span
              className={`size-2 rounded-full ${
                !wsConnected
                  ? "bg-muted-foreground"
                  : sessionState === "error"
                    ? "bg-destructive"
                    : sessionState === "speaking" || isCapturingSpeech
                      ? "bg-primary animate-pulse"
                      : "bg-primary/70"
              }`}
            />
            <span>{statusText}</span>
          </div>
        </div>

        {/* Non-blocking Background BB Agent Delegation Pill */}
        {delegation.active && (
          <div
            role="status"
            aria-label="Background BB Agent Task"
            className="flex w-full max-w-2xl flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs text-foreground shadow-sm"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="size-2 shrink-0 animate-ping rounded-full bg-primary" />
              <span className="font-semibold text-primary">BB Agent</span>
              <span className="text-muted-foreground">·</span>
              <span className="truncate font-medium">
                {delegation.toolLabel || delegation.taskSummary || "Working in background…"}
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="tabular-nums text-muted-foreground">{delegationElapsedSec}s</span>
              {(delegation.queuedCount ?? 0) > 0 && (
                <span className="rounded-full bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                  +{delegation.queuedCount} queued
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {boundThreadId && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 rounded-full px-2.5 text-[11px]"
                  onClick={() => {
                    navigate.toThread(boundThreadId);
                    setMinimized(true);
                  }}
                >
                  Open thread
                </Button>
              )}
              <Button
                variant="destructive"
                size="sm"
                className="h-6 rounded-full px-2.5 text-[11px]"
                onClick={handleCancelDelegation}
              >
                Stop
              </Button>
            </div>
          </div>
        )}

        {/* Live Captions */}
        {showCaptions && (
          <div className="w-full max-w-2xl rounded-xl border border-border/60 bg-card/70 px-4 py-3">
            {captions.length === 0 ? (
              <p className="text-center text-xs text-muted-foreground">
                {effectiveEngine === "gemini-live"
                  ? "Gemini Live is listening in real time — talk naturally, and coding or tool tasks run automatically in the background on your BB agent."
                  : inputMode === "push-to-talk"
                    ? "Press and hold Space or the orb to speak."
                    : "Start speaking — your agent will reply aloud and save the conversation in the thread."}
              </p>
            ) : (
              <div className="max-h-40 space-y-2 overflow-y-auto pr-1 text-sm">
                {captions.map((entry) => (
                  <div
                    key={entry.id}
                    className={
                      entry.role === "user"
                        ? "text-muted-foreground"
                        : "text-foreground"
                    }
                  >
                    <span className="mr-1.5 text-xs font-semibold uppercase tracking-wide opacity-70">
                      {entry.role === "user" ? "You:" : "AI:"}
                    </span>
                    <span className="whitespace-pre-wrap break-words">
                      {entry.text.replace(/```[\s\S]*?```/g, "[code snippet in thread]")}
                    </span>
                  </div>
                ))}
                <div ref={captionsEndRef} />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Bottom Controls Dock — clear, labeled primary actions + explicit mic mode switch */}
      <footer className="border-t border-border/60 bg-background/80 px-4 py-3.5">
        <div className="mx-auto flex max-w-2xl flex-col items-center gap-2.5">
          {/* Primary action row: every button has an icon + clear label */}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <Button
              variant={muted ? "destructive" : "secondary"}
              size="sm"
              className="h-10 gap-2 rounded-full px-4 text-sm font-medium"
              aria-label={muted ? "Unmute microphone" : "Mute microphone"}
              onClick={() => setMuted((prev) => !prev)}
            >
              {muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
              <span>{muted ? "Unmute" : "Mute"}</span>
            </Button>

            {canInterrupt && (
              <Button
                variant="destructive"
                size="sm"
                className="h-10 gap-2 rounded-full px-4 text-sm font-medium"
                onClick={() => handleInterrupt("user_stop")}
              >
                <StopSquareIcon className="size-4" />
                <span>Stop speaking</span>
              </Button>
            )}

            <Button
              variant={showCaptions ? "secondary" : "outline"}
              size="sm"
              className="h-10 gap-2 rounded-full px-4 text-sm font-medium"
              aria-label={showCaptions ? "Hide captions" : "Show captions"}
              aria-pressed={showCaptions}
              onClick={() => setShowCaptions((prev) => !prev)}
            >
              <CaptionsIcon className="size-4" />
              <span>Captions</span>
            </Button>

            {boundThreadId && (
              <Button
                variant="outline"
                size="sm"
                className="h-10 gap-2 rounded-full px-4 text-sm font-medium"
                onClick={() => {
                  navigate.toThread(boundThreadId);
                  setMinimized(true);
                }}
              >
                <ThreadLinkIcon className="size-4" />
                <span>Minimize to thread</span>
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              className="h-10 gap-2 rounded-full border-destructive/40 px-4 text-sm font-medium text-destructive hover:bg-destructive hover:text-destructive-foreground"
              aria-label="End voice session"
              onClick={handleClose}
            >
              <CloseIcon className="size-4" />
              <span>End</span>
            </Button>
          </div>

          {/* Secondary row: clear segmented mic-mode toggle + subtle keyboard hints */}
          <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-muted-foreground">
            <div
              role="group"
              aria-label="Microphone mode"
              className="inline-flex items-center rounded-full border border-border/80 bg-card/80 p-0.5"
            >
              <button
                type="button"
                aria-pressed={inputMode === "hands-free"}
                onClick={() => setInputMode("hands-free")}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  inputMode === "hands-free"
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Hands-Free
              </button>
              <button
                type="button"
                aria-pressed={inputMode === "push-to-talk"}
                onClick={() => setInputMode("push-to-talk")}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  inputMode === "push-to-talk"
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Push-to-Talk
              </button>
            </div>

            <span className="hidden text-[11px] text-muted-foreground/80 sm:inline">
              {inputMode === "push-to-talk"
                ? "Hold Space to talk · M mute · Esc close"
                : "M mute · Esc close"}
            </span>
          </div>
        </div>
      </footer>
    </div>
  );

  const lastCaption = captions.length > 0 ? captions[captions.length - 1] : null;
  const miniOrbClass = !wsConnected
    ? "bg-muted-foreground/40"
    : muted
      ? "bg-gradient-to-br from-rose-400 to-red-500 shadow-[0_0_12px_rgba(244,63,94,0.45)]"
      : sessionState === "error"
        ? "bg-gradient-to-br from-rose-400 to-amber-400 shadow-[0_0_12px_rgba(244,63,94,0.5)]"
        : sessionState === "speaking"
          ? "bg-gradient-to-tr from-sky-400 via-violet-400 to-pink-400 shadow-[0_0_18px_rgba(167,139,250,0.65)] animate-pulse"
          : isCapturingSpeech
            ? "bg-gradient-to-tr from-cyan-400 via-teal-300 to-indigo-400 shadow-[0_0_18px_rgba(45,212,191,0.65)] animate-pulse"
            : sessionState === "thinking" || sessionState === "tool_use" || sessionState === "transcribing"
              ? "bg-gradient-to-tr from-indigo-400 via-fuchsia-400 to-sky-300 shadow-[0_0_16px_rgba(129,140,248,0.55)] animate-pulse"
              : "bg-gradient-to-tr from-sky-300 via-purple-300 to-teal-300 shadow-[0_0_14px_rgba(125,211,252,0.5)]";

  const miniOverlay = (
    <div
      {...portalScopeProps}
      ref={miniCardRef}
      role="region"
      aria-label="BB Voice Buddy mini player"
      style={
        miniPos
          ? { left: `${miniPos.x}px`, top: `${miniPos.y}px` }
          : undefined
      }
      className={`fixed z-50 flex w-[344px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-white/25 bg-card/80 text-foreground shadow-[0_18px_50px_-12px_rgba(0,0,0,0.28)] ring-1 ring-border/50 backdrop-blur-2xl ${
        miniPos ? "" : "bottom-5 right-5"
      }`}
    >
      {/* Draggable mini header */}
      <div
        onPointerDown={handleMiniDragStart}
        className="flex cursor-grab select-none items-center justify-between gap-2.5 border-b border-border/60 px-3 py-2.5 active:cursor-grabbing"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            aria-label={canInterrupt ? "Stop speaking" : "BB Voice Buddy status"}
            onClick={() => {
              if (canInterrupt) {
                handleInterrupt("user_stop");
              }
            }}
            className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-background/80 ring-1 ring-border/70"
          >
            <span className={`size-4 rounded-full transition-all ${miniOrbClass}`} />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold tracking-tight">BB Voice Buddy</span>
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {effectiveEngine === "gemini-live" ? activeVoice : effectiveTts}
              </span>
            </div>
            <p className="truncate text-[11px] text-muted-foreground">{statusText}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-7 rounded-md"
            aria-label="Expand Voice Buddy"
            onClick={() => setMinimized(false)}
          >
            <ExpandIcon className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 rounded-md text-muted-foreground hover:text-destructive"
            aria-label="Close Voice Buddy"
            onClick={handleClose}
          >
            <CloseIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      {/* Compact error strip if any */}
      {errorBanner && (
        <div className="flex items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive">
          <span className="min-w-0 flex-1 truncate">{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 font-medium underline-offset-2 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Compact non-blocking background BB Agent delegation strip */}
      {delegation.active && (
        <div
          role="status"
          aria-label="Background BB Agent Task"
          className="flex items-center justify-between gap-2 border-b border-primary/25 bg-primary/10 px-3 py-1.5 text-[11px]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="size-1.5 shrink-0 animate-ping rounded-full bg-primary" />
            <span className="shrink-0 font-semibold text-primary">BB Agent</span>
            <span className="truncate text-foreground/90">
              {delegation.toolLabel || delegation.taskSummary || "Working…"}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {delegationElapsedSec}s
            </span>
          </div>
          <button
            type="button"
            onClick={handleCancelDelegation}
            className="shrink-0 rounded-full bg-destructive px-2 py-0.5 text-[10px] font-semibold text-destructive-foreground hover:opacity-90"
          >
            Stop
          </button>
        </div>
      )}

      {/* Compact live caption preview (latest utterance) */}
      {showCaptions && lastCaption && (
        <div className="border-b border-border/50 bg-background/40 px-3 py-2 text-xs">
          <p
            className={`line-clamp-2 break-words ${
              lastCaption.role === "user" ? "text-muted-foreground" : "text-foreground"
            }`}
          >
            <span className="mr-1 font-semibold uppercase tracking-wide opacity-70">
              {lastCaption.role === "user" ? "You:" : "AI:"}
            </span>
            {lastCaption.text.replace(/```[\s\S]*?```/g, "[code snippet in thread]")}
          </p>
        </div>
      )}

      {/* Compact controls bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Button
            variant={muted ? "destructive" : "secondary"}
            size="sm"
            className="h-8 gap-1.5 rounded-full px-3 text-xs font-medium"
            aria-label={muted ? "Unmute microphone" : "Mute microphone"}
            onClick={() => setMuted((prev) => !prev)}
          >
            {muted ? <MicOffIcon className="size-3.5" /> : <MicIcon className="size-3.5" />}
            <span>{muted ? "Unmute" : "Mute"}</span>
          </Button>

          {inputMode === "push-to-talk" && (
            <Button
              variant={isCapturingSpeech ? "default" : "outline"}
              size="sm"
              className="h-8 select-none rounded-full px-3 text-xs font-medium"
              onPointerDown={startPttHold}
              onPointerUp={stopPttHold}
              onPointerLeave={stopPttHold}
              onPointerCancel={stopPttHold}
            >
              {isCapturingSpeech ? "Listening…" : "Hold to talk"}
            </Button>
          )}

          {canInterrupt && (
            <Button
              variant="destructive"
              size="sm"
              className="h-8 gap-1 rounded-full px-2.5 text-xs font-medium"
              onClick={() => handleInterrupt("user_stop")}
            >
              <StopSquareIcon className="size-3" />
              <span>Stop</span>
            </Button>
          )}
        </div>

        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 rounded-full px-3 text-xs font-medium"
          onClick={() => setMinimized(false)}
        >
          <ExpandIcon className="size-3.5" />
          <span>Expand</span>
        </Button>
      </div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(minimized ? miniOverlay : overlay, document.body);
}
