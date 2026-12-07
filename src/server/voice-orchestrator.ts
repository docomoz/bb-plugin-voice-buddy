import crypto from "node:crypto";
import type {
  BbPluginApi,
  ExperimentalPluginWebSocket,
  ExperimentalPluginWebSocketHandlers,
} from "@get-bb/plugin-sdk";

type ThreadSendInput = Parameters<BbPluginApi["sdk"]["threads"]["send"]>[0]["input"];
type CreateThreadEnvironmentArgs = Parameters<
  BbPluginApi["sdk"]["threads"]["spawn"]
>[0]["environment"];
type ThreadEventRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>[number];

import {
  MAX_CLIENT_AUDIO_BYTES,
  clientWsMessageSchema,
  decodeClientAudioFrame,
  encodeServerAudioFrame,
  type ClientWsMessage,
  type ServerWsMessage,
  type SessionOverrides,
  type SttProviderId,
  type TtsProviderId,
  type VoiceEngineMode,
  type VoiceErrorCode,
  type VoiceScope,
  type VoiceSelection,
  type VoiceSessionState,
} from "../shared/protocol.js";
import type { ActiveSessionInfo } from "../shared/rpc.js";
import { parseWavHeader } from "./audio/wav.js";
import {
  DEFAULT_GEMINI_SETUP_TIMEOUT_MS,
  GeminiLiveBridge,
  type GeminiToolCall,
  type WebSocketFactory,
} from "./gemini-live-bridge.js";
import { runSttProvider } from "./providers/stt/index.js";
import { runCloudTtsProvider } from "./providers/tts/index.js";
import { VoiceProviderError, isAbortError } from "./providers/types.js";
import {
  getActiveVoiceName,
  getEffectiveGeminiApiKey,
  resolveEffectiveProviders,
  type ResolvedVoiceSettings,
} from "./settings.js";
import { SpeechStreamChunker, resolveSpokenLanguage } from "./speech-text.js";

const MIN_UTTERANCE_MS = 120;
const TTS_PREFETCH_CONCURRENCY = 2;

export const FAST_DELEGATION_WINDOW_MS = 900;
export const MAX_BACKGROUND_LIFETIME_MS = 300_000;
export const PROGRESS_BRIDGE_INITIAL_DELAY_MS = 4_500;
export const PROGRESS_BRIDGE_MIN_INTERVAL_MS = 9_000;
export const PROGRESS_BRIDGE_FALLBACK_MS = 7_500;
const PROGRESS_BRIDGE_USER_QUIET_MS = 2_000;
const MAX_PROGRESS_BRIDGES_PER_TASK = 3;
const DUPLICATE_ACTIVE_WINDOW_MS = 60_000;
const DUPLICATE_RECENT_COMPLETED_WINDOW_MS = 8_000;
const DUPLICATE_JACCARD_THRESHOLD = 0.72;
const ANNOUNCEMENT_QUIET_MS = 900;
const ANNOUNCEMENT_FALLBACK_MS = 4_000;
const MAX_ANNOUNCEMENT_DEFERRALS = 3;
const LIVE_SPEECH_RMS_THRESHOLD = 0.012;
const MAX_GEMINI_LIVE_ROLLOVERS = 2;
const GEMINI_STABLE_UPTIME_MS = 60_000;
const GEMINI_GO_AWAY_FORCE_ROLLOVER_MS = 15_000;

export function resolveInitialVoiceSelection(
  scope: VoiceScope,
  incoming: VoiceSelection,
  settings: Pick<
    ResolvedVoiceSettings,
    "defaultAgentProviderId" | "defaultAgentModel" | "defaultAgentReasoningLevel"
  >,
): VoiceSelection {
  const defaultProvider = settings.defaultAgentProviderId.trim();
  const defaultModel = settings.defaultAgentModel.trim();
  const defaultReasoning = settings.defaultAgentReasoningLevel.trim();
  const hasDefaults = Boolean(defaultProvider || defaultModel || defaultReasoning);
  if (!hasDefaults) {
    return incoming ?? null;
  }

  const base = incoming ? { ...incoming } : {};

  if (scope.kind === "new-thread") {
    const providerChanged = Boolean(
      defaultProvider && base.providerId && base.providerId !== defaultProvider,
    );
    const nextProviderId = defaultProvider || base.providerId;
    const nextModel = defaultModel || (providerChanged ? undefined : base.model);
    const nextReasoning = defaultReasoning || (providerChanged ? undefined : base.reasoningLevel);
    const result: NonNullable<VoiceSelection> = {
      ...(base.projectId ? { projectId: base.projectId } : {}),
      ...(base.environment ? { environment: base.environment } : {}),
      ...(!providerChanged && base.permissionMode ? { permissionMode: base.permissionMode } : {}),
      ...(!providerChanged && base.serviceTier ? { serviceTier: base.serviceTier } : {}),
      ...(nextProviderId ? { providerId: nextProviderId } : {}),
      ...(nextModel ? { model: nextModel } : {}),
      ...(nextReasoning ? { reasoningLevel: nextReasoning } : {}),
    };
    return result;
  }

  // Existing thread: preserve thread's provider/model; only fill missing fields from saved defaults
  const sameOrUnsetProvider =
    !defaultProvider || !base.providerId || base.providerId === defaultProvider;
  const nextProviderId = base.providerId || defaultProvider || undefined;
  const nextModel = base.model || (sameOrUnsetProvider ? defaultModel || undefined : undefined);
  const nextReasoning =
    base.reasoningLevel || (sameOrUnsetProvider ? defaultReasoning || undefined : undefined);

  return {
    ...base,
    ...(nextProviderId ? { providerId: nextProviderId } : {}),
    ...(nextModel ? { model: nextModel } : {}),
    ...(nextReasoning ? { reasoningLevel: nextReasoning } : {}),
  };
}

export function buildVoiceInput(voicePrompt: string, transcript: string): ThreadSendInput {
  const blocks: ThreadSendInput = [];
  const trimmedPrompt = voicePrompt.trim();
  if (trimmedPrompt) {
    blocks.push({
      type: "text",
      text: `[BB Voice Buddy]\n${trimmedPrompt}`,
      mentions: [],
      visibility: "agent-only",
    });
  }
  blocks.push({
    type: "text",
    text: transcript,
    mentions: [],
  });
  return blocks;
}

export function normalizeDelegationText(task: string): string {
  return task
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractDelegationTokens(task: string): Set<string> {
  const normalized = normalizeDelegationText(task);
  const tokens = new Set<string>();
  for (const part of normalized.split(" ")) {
    if (part.length >= 3) {
      tokens.add(part);
    }
  }
  return tokens;
}

export function computeTaskJaccard(a: string, b: string): number {
  const normA = normalizeDelegationText(a);
  const normB = normalizeDelegationText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const setA = extractDelegationTokens(a);
  const setB = extractDelegationTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function isDuplicateDelegation(candidateTask: string, existingTask: string): boolean {
  const normA = normalizeDelegationText(candidateTask);
  const normB = normalizeDelegationText(existingTask);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  return computeTaskJaccard(candidateTask, existingTask) >= DUPLICATE_JACCARD_THRESHOLD;
}

function computePcm16BytesRms(pcmBytes: Uint8Array): number {
  const samples = Math.floor(pcmBytes.byteLength / 2);
  if (samples === 0) return 0;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, samples * 2);
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples);
}

function formatToolLabel(item: Record<string, unknown>): string {
  const type = typeof item.type === "string" ? item.type : "tool";
  const name =
    (typeof item.toolName === "string" && item.toolName) ||
    (typeof item.name === "string" && item.name) ||
    (typeof item.command === "string" && item.command.slice(0, 32)) ||
    "";

  switch (type) {
    case "commandExecution":
      return name ? `Command: ${name}` : "Running command";
    case "fileChange":
      return "Editing files";
    case "webSearch":
      return "Searching the web";
    case "webFetch":
      return "Reading web page";
    case "mcpToolCall":
      return name ? `MCP: ${name}` : "Calling MCP tool";
    case "delegation":
      return "Running subagent";
    default:
      return name ? `Tool: ${name}` : "Using tool";
  }
}

function sanitizeToolLabelForCloudBridge(label: string): string {
  const lower = label.trim().toLowerCase();
  if (lower.startsWith("command:") || lower.includes("running command")) {
    return "Running a command";
  }
  if (lower.startsWith("mcp:") || lower.includes("mcp tool")) {
    return "Using a workspace tool";
  }
  if (lower.startsWith("tool:") || lower.includes("using tool")) {
    return "Using a workspace tool";
  }
  if (lower.includes("searching the web")) return "Searching the web";
  if (lower.includes("reading web page")) return "Reading a web page";
  if (lower.includes("editing files")) return "Editing files";
  if (lower.includes("subagent")) return "Running a helper agent";
  if (lower.includes("waiting for approval")) return "Waiting for approval in BB";
  return "Still working on the request";
}

export interface DelegationTask {
  taskId: string;
  task: string;
  taskSummary: string;
  startedAt: number;
  executionStartedAt: number;
  status: "in_flight" | "queued" | "completed" | "failed" | "cancelled";
  queuedMessageId?: string;
  promotedToBackground: boolean;
  latestToolLabel: string;
  lastBridgeAt: number;
  bridgeCount: number;
  lastBridgedLabel: string;
  fastTimer: ReturnType<typeof setTimeout> | null;
  bridgeTimer: ReturnType<typeof setTimeout> | null;
  lifetimeTimer: ReturnType<typeof setTimeout> | null;
  resolveFast: ((response: Record<string, unknown>) => void) | null;
  completedAt?: number;
}

interface DelegationStatusSnapshot {
  active: boolean;
  taskId?: string;
  taskSummary?: string;
  toolLabel?: string;
  startedAt?: number;
  queuedCount?: number;
}

export class DelegationCoordinator {
  private seq = 0;
  private readonly queue: DelegationTask[] = [];
  private readonly recentCompleted: DelegationTask[] = [];
  private unsubscribeRealtime: (() => void) | null = null;
  private subscribedThreadId: string | null = null;
  private lastEventSeq = 0;
  private inFlightEventPull: Promise<void> | null = null;
  private pendingEventPull = false;

  get hasActive(): boolean {
    return this.queue.length > 0;
  }

  get activeTask(): DelegationTask | null {
    return this.queue[0] ?? null;
  }

  get queuedCount(): number {
    return Math.max(0, this.queue.length - 1);
  }

  findDuplicate(task: string, now = Date.now()): DelegationTask | null {
    for (const existing of this.queue) {
      if (
        now - existing.startedAt <= DUPLICATE_ACTIVE_WINDOW_MS &&
        isDuplicateDelegation(task, existing.task)
      ) {
        return existing;
      }
    }

    // Prune stale completed entries while checking recent completions
    for (let i = this.recentCompleted.length - 1; i >= 0; i--) {
      const done = this.recentCompleted[i]!;
      if (now - (done.completedAt ?? done.startedAt) > DUPLICATE_RECENT_COMPLETED_WINDOW_MS) {
        this.recentCompleted.splice(i, 1);
        continue;
      }
      if (isDuplicateDelegation(task, done.task)) {
        return done;
      }
    }

    return null;
  }

  enqueue(taskText: string, now = Date.now()): DelegationTask {
    const isQueued = this.queue.length > 0;
    const task: DelegationTask = {
      taskId: `del_${++this.seq}`,
      task: taskText,
      taskSummary: taskText.length > 64 ? `${taskText.slice(0, 61)}…` : taskText,
      startedAt: now,
      executionStartedAt: now,
      status: isQueued ? "queued" : "in_flight",
      promotedToBackground: false,
      latestToolLabel: isQueued ? "Queued behind active task" : "Starting BB agent…",
      lastBridgeAt: 0,
      bridgeCount: 0,
      lastBridgedLabel: "",
      fastTimer: null,
      bridgeTimer: null,
      lifetimeTimer: null,
      resolveFast: null,
    };
    this.queue.push(task);
    return task;
  }

  removeTask(taskId: string): DelegationTask | null {
    const idx = this.queue.findIndex((t) => t.taskId === taskId);
    if (idx === -1) return null;
    const [removed] = this.queue.splice(idx, 1);
    if (removed) {
      this.clearTaskTimers(removed);
    }
    this.promoteNextIfNeeded();
    return removed ?? null;
  }

  shiftFront(): DelegationTask | null {
    const front = this.queue.shift() ?? null;
    if (front) {
      this.clearTaskTimers(front);
      front.completedAt = Date.now();
      this.recentCompleted.push(front);
      if (this.recentCompleted.length > 10) {
        this.recentCompleted.shift();
      }
    }
    this.promoteNextIfNeeded();
    return front;
  }

  promoteAllPendingFastToBackground(): void {
    for (const task of this.queue) {
      if (task.fastTimer) {
        clearTimeout(task.fastTimer);
        task.fastTimer = null;
      }
      if (!task.promotedToBackground) {
        task.promotedToBackground = true;
      }
      if (task.resolveFast) {
        const resolve = task.resolveFast;
        task.resolveFast = null;
        resolve({
          ok: true,
          status: "running_in_background",
          taskId: task.taskId,
          message: "BB agent is continuing in the background while the live stream reconnects.",
        });
      }
    }
  }

  cancelAll(): { cancelledCount: number; hadOwnedInFlight: boolean; queuedMessageIds: string[] } {
    const count = this.queue.length;
    let hadOwnedInFlight = false;
    const queuedMessageIds: string[] = [];
    while (this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (task.status === "in_flight") {
        hadOwnedInFlight = true;
      } else if (task.status === "queued" && task.queuedMessageId) {
        queuedMessageIds.push(task.queuedMessageId);
      }
      this.clearTaskTimers(task);
      task.status = "cancelled";
      if (task.resolveFast) {
        const resolve = task.resolveFast;
        task.resolveFast = null;
        resolve({
          ok: true,
          status: "cancelled",
          taskId: task.taskId,
          message: "Delegated BB agent task was cancelled.",
        });
      }
    }
    this.detachSubscription();
    return { cancelledCount: count, hadOwnedInFlight, queuedMessageIds };
  }

  updateActiveToolLabel(label: string): boolean {
    const active = this.queue[0];
    if (!active || active.latestToolLabel === label) return false;
    active.latestToolLabel = label;
    return true;
  }

  getStatusSnapshot(): DelegationStatusSnapshot {
    const active = this.queue[0];
    if (!active) {
      return { active: false };
    }
    return {
      active: true,
      taskId: active.taskId,
      taskSummary: active.taskSummary,
      toolLabel: active.latestToolLabel,
      startedAt: active.startedAt,
      queuedCount: this.queuedCount,
    };
  }

  attachSubscription(
    bb: BbPluginApi,
    threadId: string,
    onToolLabelUpdated: (snapshot: DelegationStatusSnapshot) => void,
    initialSeq = 0,
  ): void {
    if (this.subscribedThreadId === threadId && this.unsubscribeRealtime) {
      return;
    }
    this.detachSubscription();
    this.subscribedThreadId = threadId;
    this.lastEventSeq = initialSeq;

    try {
      this.unsubscribeRealtime = bb.sdk.subscribe({
        event: "thread:changed",
        threadId,
        callback: (ev) => {
          if (!this.hasActive) return;
          if (
            ev.changes.includes("interactions-changed") &&
            ev.metadata &&
            "hasPendingInteraction" in ev.metadata &&
            ev.metadata.hasPendingInteraction
          ) {
            if (this.updateActiveToolLabel("Waiting for approval in BB")) {
              onToolLabelUpdated(this.getStatusSnapshot());
            }
          }
          if (ev.changes.includes("events-appended")) {
            this.scheduleEventPull(bb, threadId, onToolLabelUpdated);
          }
        },
      });
    } catch {
      this.unsubscribeRealtime = null;
    }
  }

  detachSubscription(): void {
    if (this.unsubscribeRealtime) {
      try {
        this.unsubscribeRealtime();
      } catch {
        // ignore unsubscribe errors
      }
      this.unsubscribeRealtime = null;
    }
    this.subscribedThreadId = null;
    this.pendingEventPull = false;
  }

  private promoteNextIfNeeded(): void {
    const next = this.queue[0];
    if (next && next.status === "queued") {
      next.status = "in_flight";
      next.executionStartedAt = Date.now();
      next.latestToolLabel = "Starting BB agent…";
    }
    if (this.queue.length === 0) {
      this.detachSubscription();
    }
  }

  private clearTaskTimers(task: DelegationTask): void {
    if (task.fastTimer) {
      clearTimeout(task.fastTimer);
      task.fastTimer = null;
    }
    if (task.bridgeTimer) {
      clearTimeout(task.bridgeTimer);
      task.bridgeTimer = null;
    }
    if (task.lifetimeTimer) {
      clearTimeout(task.lifetimeTimer);
      task.lifetimeTimer = null;
    }
  }

  private scheduleEventPull(
    bb: BbPluginApi,
    threadId: string,
    onToolLabelUpdated: (snapshot: DelegationStatusSnapshot) => void,
  ): void {
    if (this.inFlightEventPull) {
      this.pendingEventPull = true;
      return;
    }
    this.inFlightEventPull = this.pullToolEvents(bb, threadId, onToolLabelUpdated).finally(() => {
      this.inFlightEventPull = null;
      if (this.pendingEventPull && this.hasActive && this.subscribedThreadId === threadId) {
        this.pendingEventPull = false;
        this.scheduleEventPull(bb, threadId, onToolLabelUpdated);
      }
    });
  }

  private async pullToolEvents(
    bb: BbPluginApi,
    threadId: string,
    onToolLabelUpdated: (snapshot: DelegationStatusSnapshot) => void,
  ): Promise<void> {
    let rows: ThreadEventRow[];
    try {
      rows = await bb.sdk.threads.events.list({
        threadId,
        afterSeq: String(this.lastEventSeq),
        limit: "50",
        order: "asc",
      });
    } catch {
      return;
    }
    if (!rows || rows.length === 0 || !this.hasActive) return;

    for (const row of rows) {
      if (row.seq > this.lastEventSeq) {
        this.lastEventSeq = row.seq;
      }
      if (row.type !== "item/started") continue;
      const data = row.data as Record<string, unknown> | undefined;
      if (!data || (typeof data.parentToolCallId === "string" && data.parentToolCallId.length > 0)) {
        continue;
      }
      const item = data.item as Record<string, unknown> | undefined;
      if (!item) continue;
      const itemType = item.type;
      if (
        itemType === "commandExecution" ||
        itemType === "fileChange" ||
        itemType === "toolCall" ||
        itemType === "webSearch" ||
        itemType === "webFetch" ||
        itemType === "mcpToolCall" ||
        itemType === "delegation"
      ) {
        const label = formatToolLabel(item);
        if (this.updateActiveToolLabel(label)) {
          onToolLabelUpdated(this.getStatusSnapshot());
        }
      }
    }
  }
}

interface TtsChunkTask {
  chunkSeq: number;
  text: string;
}

interface ActiveTurnState {
  generation: number;
  abortController: AbortController;
  lastSeq: number;
  chunker: SpeechStreamChunker;
  accumulatedFullText: string;
  accumulatedByItem: Map<string, string>;
  totalAssistantCharsFed: number;
  inFlightPull: Promise<void> | null;
  pendingPull: boolean;
  unsubscribeRealtime: (() => void) | null;
  turnFinished: boolean;
  fallbackFinalized: boolean;
  // Pipelined TTS state
  nextChunkSeq: number;
  pendingChunks: TtsChunkTask[];
  activeTtsCount: number;
  readyToSend: Map<number, () => void>;
  nextSendSeq: number;
  speakingNotified: boolean;
  audioEndSent: boolean;
  effectiveTts: TtsProviderId;
  voiceOverride?: string;
}

interface VoiceSession {
  sessionId: string;
  socket: ExperimentalPluginWebSocket;
  closed: boolean;
  startedAt: number;
  turnsCount: number;
  scope: VoiceScope | null;
  selection: VoiceSelection;
  overrides: SessionOverrides;
  clientLocale?: string;
  threadId: string | null;
  state: VoiceSessionState;
  turnGeneration: number;
  activeTurn: ActiveTurnState | null;
  isThreadBusy: boolean;
  effectiveEngine: VoiceEngineMode;
  effectiveStt: SttProviderId;
  effectiveTts: TtsProviderId;
  // Hybrid Gemini Live state
  geminiBridge: GeminiLiveBridge | null;
  liveChunkSeq: number;
  liveSpeaking: boolean;
  liveAssistantText: string;
  liveUtteranceSeq: number;
  liveReconnectAttempts: number;
  liveConnectedAt: number;
  liveResumptionHandle: string | null;
  liveGoAwayPending: boolean;
  liveGoAwayTimer: ReturnType<typeof setTimeout> | null;
  lastClientSpeechAt: number;
  delegations: DelegationCoordinator;
  pendingLiveAnnouncements: string[];
  announcementFallbackTimer: ReturnType<typeof setTimeout> | null;
  announcementDeferralCount: number;
  pendingProviderUnbind: boolean;
  pendingThreadSpawn: Promise<string> | null;
}

export interface VoiceOrchestratorOptions {
  geminiWsFactory?: WebSocketFactory;
  fastDelegationWindowMs?: number;
  maxBackgroundLifetimeMs?: number;
  geminiSetupTimeoutMs?: number;
  announcementFallbackMs?: number;
  progressBridgeInitialDelayMs?: number;
  progressBridgeMinIntervalMs?: number;
  progressBridgeFallbackMs?: number;
}

export class VoiceOrchestrator {
  private readonly bb: BbPluginApi;
  private readonly getSettings: () => Promise<ResolvedVoiceSettings>;
  private readonly geminiWsFactory?: WebSocketFactory;
  private readonly fastDelegationWindowMs: number;
  private readonly maxBackgroundLifetimeMs: number;
  private readonly geminiSetupTimeoutMs: number;
  private readonly announcementFallbackMs: number;
  private readonly progressBridgeInitialDelayMs: number;
  private readonly progressBridgeMinIntervalMs: number;
  private readonly progressBridgeFallbackMs: number;
  private readonly sessions = new Map<string, VoiceSession>();
  private readonly threadSessionCounts = new Map<string, number>();
  private disposed = false;

  constructor(
    bb: BbPluginApi,
    getSettings: () => Promise<ResolvedVoiceSettings>,
    opts?: VoiceOrchestratorOptions,
  ) {
    this.bb = bb;
    this.getSettings = getSettings;
    this.geminiWsFactory = opts?.geminiWsFactory;
    this.fastDelegationWindowMs = opts?.fastDelegationWindowMs ?? FAST_DELEGATION_WINDOW_MS;
    this.maxBackgroundLifetimeMs = opts?.maxBackgroundLifetimeMs ?? MAX_BACKGROUND_LIFETIME_MS;
    this.geminiSetupTimeoutMs = opts?.geminiSetupTimeoutMs ?? DEFAULT_GEMINI_SETUP_TIMEOUT_MS;
    this.announcementFallbackMs = opts?.announcementFallbackMs ?? ANNOUNCEMENT_FALLBACK_MS;
    this.progressBridgeInitialDelayMs =
      opts?.progressBridgeInitialDelayMs ?? PROGRESS_BRIDGE_INITIAL_DELAY_MS;
    this.progressBridgeMinIntervalMs =
      opts?.progressBridgeMinIntervalMs ?? PROGRESS_BRIDGE_MIN_INTERVAL_MS;
    this.progressBridgeFallbackMs =
      opts?.progressBridgeFallbackMs ?? PROGRESS_BRIDGE_FALLBACK_MS;
  }

  isThreadVoiceActive(threadId: string): boolean {
    return (this.threadSessionCounts.get(threadId) ?? 0) > 0;
  }

  listActiveSessions(): ActiveSessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      threadId: s.threadId,
      engine: s.effectiveEngine,
      state: s.state,
      startedAt: s.startedAt,
      turnsCount: s.turnsCount,
      effectiveStt: s.effectiveStt,
      effectiveTts: s.effectiveTts,
    }));
  }

  createWebSocketHandlers(): ExperimentalPluginWebSocketHandlers {
    let session: VoiceSession | null = null;

    return {
      onOpen: (socket) => {
        if (this.disposed) {
          socket.close(1012, "Plugin disposed");
          return;
        }
        const sessionId = `vb_${crypto.randomUUID().slice(0, 12)}`;
        session = {
          sessionId,
          socket,
          closed: false,
          startedAt: Date.now(),
          turnsCount: 0,
          scope: null,
          selection: null,
          overrides: {},
          threadId: null,
          state: "idle",
          turnGeneration: 1,
          activeTurn: null,
          isThreadBusy: false,
          effectiveEngine: "cascade",
          effectiveStt: "bb-builtin",
          effectiveTts: "browser",
          geminiBridge: null,
          liveChunkSeq: 0,
          liveSpeaking: false,
          liveAssistantText: "",
          liveUtteranceSeq: 1,
          liveReconnectAttempts: 0,
          liveConnectedAt: 0,
          liveResumptionHandle: null,
          liveGoAwayPending: false,
          liveGoAwayTimer: null,
          lastClientSpeechAt: 0,
          delegations: new DelegationCoordinator(),
          pendingLiveAnnouncements: [],
          announcementFallbackTimer: null,
          announcementDeferralCount: 0,
          pendingProviderUnbind: false,
          pendingThreadSpawn: null,
        };
        this.sessions.set(sessionId, session);
      },

      // Intentionally synchronous/non-blocking so `turn.interrupt`, `delegation.cancel`,
      // and `ping` are NEVER blocked behind an active STT/turn/TTS pipeline.
      onMessage: (_socket, data) => {
        if (!session || session.closed || this.disposed) return;
        const currentSession = session;

        if (typeof data === "string") {
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(data);
          } catch {
            this.sendJson(currentSession, {
              type: "error",
              code: "BAD_MESSAGE",
              message: "Invalid JSON in WebSocket message.",
              recoverable: true,
              turnGeneration: currentSession.turnGeneration,
            });
            return;
          }

          const parsed = clientWsMessageSchema.safeParse(parsedJson);
          if (!parsed.success) {
            this.sendJson(currentSession, {
              type: "error",
              code: "BAD_MESSAGE",
              message: `Invalid message: ${parsed.error.issues[0]?.message ?? "unknown"}`,
              recoverable: true,
              turnGeneration: currentSession.turnGeneration,
            });
            return;
          }

          this.handleClientMessage(currentSession, parsed.data);
          return;
        }

        // Binary audio frame (either live PCM16 stream chunk OR complete WAV utterance)
        if (data.byteLength > MAX_CLIENT_AUDIO_BYTES) {
          this.sendJson(currentSession, {
            type: "error",
            code: "AUDIO_TOO_LONG",
            message: "Audio clip exceeds the 20 MB limit.",
            recoverable: true,
            turnGeneration: currentSession.turnGeneration,
          });
          return;
        }

        const decoded = decodeClientAudioFrame(data);
        if (!decoded) {
          this.sendJson(currentSession, {
            type: "error",
            code: "BAD_MESSAGE",
            message: "Invalid binary audio frame.",
            recoverable: true,
            turnGeneration: currentSession.turnGeneration,
          });
          return;
        }

        // Fast-path: continuous 16kHz PCM16 streaming directly into Gemini Live
        if (decoded.liveStream) {
          if (currentSession.effectiveEngine === "gemini-live" && currentSession.geminiBridge?.isReady) {
            if (computePcm16BytesRms(decoded.wavBytes) >= LIVE_SPEECH_RMS_THRESHOLD) {
              currentSession.lastClientSpeechAt = Date.now();
            }
            currentSession.geminiBridge.sendAudioPcm16(decoded.wavBytes);
          }
          return;
        }

        void this.handleClientAudioFrame(currentSession, decoded).catch((err) => {
          this.bb.log.warn(
            `Voice audio handling error [${currentSession.sessionId}]: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      },

      onClose: () => {
        if (session) {
          this.cleanupSession(session);
          session = null;
        }
      },

      onError: (_socket, error) => {
        this.bb.log.warn(
          `Voice WS error [${session?.sessionId ?? "uninitialized"}]: ${error.message}`,
        );
      },
    };
  }

  onThreadEventsCoalesced(threadId: string): void {
    for (const session of this.sessions.values()) {
      if (session.threadId === threadId && session.activeTurn && !session.activeTurn.turnFinished) {
        this.schedulePullEvents(session, session.activeTurn.generation);
      }
    }
  }

  onThreadIdle(threadId: string, lastAssistantText: string | null): void {
    for (const session of this.sessions.values()) {
      if (session.threadId !== threadId) continue;

      // Resolve only an in_flight delegation owned by this session; if our front task is queued
      // behind a foreign turn on the same thread, this idle means the foreign turn finished and
      // our queued task is now starting!
      if (session.delegations.hasActive) {
        const front = session.delegations.activeTask;
        if (front && front.status === "queued") {
          front.status = "in_flight";
          front.executionStartedAt = Date.now();
          front.latestToolLabel = "Starting BB agent…";
          this.emitDelegationStatus(session);
          if (front.promotedToBackground) {
            this.scheduleFallbackProgressBridge(session, front);
          }
        } else {
          const finishedTask = session.delegations.shiftFront();
          if (!session.delegations.hasActive) {
            session.isThreadBusy = false;
            if (session.pendingProviderUnbind && !session.activeTurn) {
              session.pendingProviderUnbind = false;
              this.bindThread(session, null);
            }
          } else {
            const nextActive = session.delegations.activeTask;
            if (nextActive && nextActive.status === "in_flight" && nextActive.promotedToBackground) {
              this.scheduleFallbackProgressBridge(session, nextActive);
            }
          }
          this.emitDelegationStatus(session);
          if (finishedTask) {
            finishedTask.status = "completed";
            void this.resolveDelegationResult(session, finishedTask, threadId, lastAssistantText);
          }
        }
      } else {
        session.isThreadBusy = false;
        if (session.pendingProviderUnbind && !session.activeTurn) {
          session.pendingProviderUnbind = false;
          this.bindThread(session, null);
        }
      }

      if (session.activeTurn) {
        const gen = session.activeTurn.generation;
        void this.handleThreadIdleFallback(session, gen, lastAssistantText).catch((err) => {
          this.bb.log.warn(
            `Voice thread.idle fallback error [${session.sessionId}]: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }
  }

  onThreadFailed(threadId: string, errorMessage: string | null): void {
    for (const session of this.sessions.values()) {
      if (session.threadId !== threadId) continue;

      if (session.delegations.hasActive) {
        const front = session.delegations.activeTask;
        if (front && front.status === "queued") {
          front.status = "in_flight";
          front.executionStartedAt = Date.now();
          front.latestToolLabel = "Starting BB agent…";
          this.emitDelegationStatus(session);
          if (front.promotedToBackground) {
            this.scheduleFallbackProgressBridge(session, front);
          }
        } else {
          const failedTask = session.delegations.shiftFront();
          if (!session.delegations.hasActive) {
            session.isThreadBusy = false;
            if (session.pendingProviderUnbind && !session.activeTurn) {
              session.pendingProviderUnbind = false;
              this.bindThread(session, null);
            }
          } else {
            const nextActive = session.delegations.activeTask;
            if (nextActive && nextActive.status === "in_flight" && nextActive.promotedToBackground) {
              this.scheduleFallbackProgressBridge(session, nextActive);
            }
          }
          this.emitDelegationStatus(session);
          if (failedTask) {
            failedTask.status = "failed";
            const msg = errorMessage ?? "The delegated BB thread task failed.";
            if (!failedTask.promotedToBackground && failedTask.resolveFast) {
              const resolve = failedTask.resolveFast;
              failedTask.resolveFast = null;
              resolve({
                ok: false,
                status: "failed",
                taskId: failedTask.taskId,
                error: msg,
              });
            } else {
              this.queueLiveAnnouncement(session, `Task "${failedTask.taskSummary}" failed: ${msg}`);
            }
          }
        }
      } else {
        session.isThreadBusy = false;
        if (session.pendingProviderUnbind && !session.activeTurn) {
          session.pendingProviderUnbind = false;
          this.bindThread(session, null);
        }
      }

      if (session.activeTurn) {
        const gen = session.activeTurn.generation;
        this.teardownTurnSubscriptions(session.activeTurn);
        session.activeTurn.turnFinished = true;
        this.sendJson(session, {
          type: "error",
          code: "THREAD_FAILED",
          message: errorMessage ?? "Agent turn failed.",
          recoverable: true,
          turnGeneration: gen,
        });
        this.setState(session, "error", errorMessage ?? undefined);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const session of Array.from(this.sessions.values())) {
      this.cleanupSession(session);
      try {
        session.socket.close(1012, "Plugin reloading");
      } catch {
        // ignore close errors during disposal
      }
    }
    this.sessions.clear();
    this.threadSessionCounts.clear();
  }

  private emitDelegationStatus(session: VoiceSession): void {
    const snap = session.delegations.getStatusSnapshot();
    this.sendJson(session, {
      type: "delegation.status",
      ...snap,
    });
  }

  private handleDelegationToolLabelUpdated(
    session: VoiceSession,
    snap: DelegationStatusSnapshot,
  ): void {
    this.sendJson(session, { type: "delegation.status", ...snap });
    const active = session.delegations.activeTask;
    if (!active || !snap.toolLabel) return;
    if (
      snap.toolLabel === "Starting BB agent…" ||
      snap.toolLabel === "Queued behind active task"
    ) {
      return;
    }
    this.maybeEmitProgressBridge(session, active, snap.toolLabel, false);
  }

  private scheduleFallbackProgressBridge(session: VoiceSession, task: DelegationTask): void {
    if (task.bridgeTimer || this.progressBridgeFallbackMs <= 0) return;
    task.bridgeTimer = setTimeout(() => {
      task.bridgeTimer = null;
      if (task.bridgeCount > 0) return;
      const label =
        task.latestToolLabel &&
        task.latestToolLabel !== "Starting BB agent…" &&
        task.latestToolLabel !== "Queued behind active task"
          ? task.latestToolLabel
          : "Still working on the request";
      this.maybeEmitProgressBridge(session, task, label, true);
    }, this.progressBridgeFallbackMs);
  }

  private maybeEmitProgressBridge(
    session: VoiceSession,
    task: DelegationTask,
    activityLabel: string,
    isFallback: boolean,
  ): boolean {
    if (
      session.closed ||
      session.effectiveEngine !== "gemini-live" ||
      !session.geminiBridge?.isReady
    ) {
      return false;
    }
    if (
      !task.promotedToBackground ||
      task.status !== "in_flight" ||
      session.delegations.activeTask?.taskId !== task.taskId
    ) {
      return false;
    }
    if (task.bridgeCount >= MAX_PROGRESS_BRIDGES_PER_TASK) return false;
    if (session.liveSpeaking || session.pendingLiveAnnouncements.length > 0) return false;

    const now = Date.now();
    if (session.lastClientSpeechAt > 0 && now - session.lastClientSpeechAt < PROGRESS_BRIDGE_USER_QUIET_MS) {
      return false;
    }
    const baseStart = task.executionStartedAt || task.startedAt;
    if (!isFallback && now - baseStart < this.progressBridgeInitialDelayMs) {
      return false;
    }
    if (task.lastBridgeAt > 0 && now - task.lastBridgeAt < this.progressBridgeMinIntervalMs) {
      return false;
    }
    const sanitizedLabel = sanitizeToolLabelForCloudBridge(activityLabel);
    if (!isFallback && sanitizedLabel === task.lastBridgedLabel) {
      return false;
    }

    if (task.bridgeTimer) {
      clearTimeout(task.bridgeTimer);
      task.bridgeTimer = null;
    }

    task.bridgeCount += 1;
    task.lastBridgeAt = now;
    task.lastBridgedLabel = sanitizedLabel;
    const elapsedSeconds = Math.max(1, Math.round((now - baseStart) / 1000));
    session.geminiBridge.injectBackgroundProgressBridge(sanitizedLabel, elapsedSeconds);
    return true;
  }

  private async resolveDelegationResult(
    session: VoiceSession,
    task: DelegationTask,
    threadId: string,
    lastAssistantText: string | null,
  ): Promise<void> {
    let text = (lastAssistantText ?? "").trim();
    if (!text) {
      try {
        const out = await this.bb.sdk.threads.output({ threadId });
        text = (out.output ?? "").trim();
      } catch {
        // ignore
      }
    }
    const finalText = text || "BB agent finished without text output.";
    if (!task.promotedToBackground && task.resolveFast) {
      const resolve = task.resolveFast;
      task.resolveFast = null;
      resolve({
        ok: true,
        status: "completed",
        taskId: task.taskId,
        threadId,
        result: finalText.slice(0, 4000),
      });
    } else {
      this.queueLiveAnnouncement(
        session,
        `Task "${task.taskSummary}" finished:\n${finalText.slice(0, 3000)}`,
      );
    }
  }

  private queueLiveAnnouncement(session: VoiceSession, summary: string): void {
    if (session.closed || !summary.trim()) return;
    session.pendingLiveAnnouncements.push(summary.trim());
    this.maybeFlushLiveAnnouncements(session, false);
  }

  private maybeFlushLiveAnnouncements(session: VoiceSession, force: boolean): void {
    if (
      session.closed ||
      session.pendingLiveAnnouncements.length === 0 ||
      !session.geminiBridge?.isReady
    ) {
      return;
    }

    const userQuiet = Date.now() - session.lastClientSpeechAt > ANNOUNCEMENT_QUIET_MS;
    const shouldForce = force && session.announcementDeferralCount >= MAX_ANNOUNCEMENT_DEFERRALS;
    if (shouldForce || (!session.liveSpeaking && userQuiet)) {
      if (session.announcementFallbackTimer) {
        clearTimeout(session.announcementFallbackTimer);
        session.announcementFallbackTimer = null;
      }
      session.announcementDeferralCount = 0;
      const batch = session.pendingLiveAnnouncements.splice(0);
      const combined = batch.join("\n\n---\n\n");
      session.geminiBridge.injectBackgroundAgentResult(combined);
      return;
    }

    if (!session.announcementFallbackTimer) {
      session.announcementFallbackTimer = setTimeout(() => {
        session.announcementFallbackTimer = null;
        session.announcementDeferralCount += 1;
        this.maybeFlushLiveAnnouncements(session, true);
      }, this.announcementFallbackMs);
    }
  }

  private cancelDelegations(session: VoiceSession): { cancelledCount: number; stoppedThread: boolean } {
    const { cancelledCount, hadOwnedInFlight, queuedMessageIds } = session.delegations.cancelAll();
    if (hadOwnedInFlight || !session.delegations.hasActive) {
      session.isThreadBusy = false;
    }
    this.emitDelegationStatus(session);

    let stoppedThread = false;
    if (session.threadId) {
      const tid = session.threadId;
      for (const queuedMessageId of queuedMessageIds) {
        const qmApi = this.bb.sdk.threads.queuedMessages;
        if (qmApi?.delete) {
          void qmApi.delete({ threadId: tid, queuedMessageId }).catch((err) => {
            this.bb.log.warn(
              `Voice failed to delete queued message ${queuedMessageId} on ${tid}: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        }
      }
      if (hadOwnedInFlight) {
        stoppedThread = true;
        void this.bb.sdk.threads.stop({ threadId: tid }).catch((err) => {
          this.bb.log.warn(
            `Voice failed to stop thread ${tid}: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }
    return { cancelledCount, stoppedThread };
  }

  private handleClientMessage(session: VoiceSession, msg: ClientWsMessage): void {
    switch (msg.type) {
      case "ping": {
        this.sendJson(session, { type: "pong", ts: msg.ts });
        return;
      }
      case "turn.interrupt": {
        this.interruptCurrentTurn(session);
        return;
      }
      case "delegation.cancel": {
        this.cancelDelegations(session);
        return;
      }
      case "live.audio_end": {
        if (session.effectiveEngine === "gemini-live" && session.geminiBridge?.isReady) {
          session.geminiBridge.sendAudioStreamEnd();
        }
        return;
      }
      case "session.start": {
        void this.handleSessionStart(session, msg).catch((err) => {
          this.sendJson(session, {
            type: "error",
            code: "CONFIG_ERROR",
            message: err instanceof Error ? err.message : String(err),
            recoverable: true,
            turnGeneration: session.turnGeneration,
          });
        });
        return;
      }
      case "session.update": {
        void this.handleSessionUpdate(session, msg.overrides).catch((err) => {
          this.sendJson(session, {
            type: "error",
            code: "CONFIG_ERROR",
            message: err instanceof Error ? err.message : String(err),
            recoverable: true,
            turnGeneration: session.turnGeneration,
          });
        });
        return;
      }
      case "text.send": {
        const text = msg.text.trim();
        if (!text) return;
        if (session.effectiveEngine === "gemini-live" && session.geminiBridge?.isReady) {
          session.turnsCount += 1;
          this.sendJson(session, {
            type: "transcript.user",
            utteranceSeq: session.liveUtteranceSeq++,
            turnGeneration: session.turnGeneration,
            text,
          });
          this.setState(session, "thinking");
          session.geminiBridge.sendUserText(text);
          return;
        }
        void this.handleUserTranscript(session, text, 0, true).catch((err) => {
          this.bb.log.warn(
            `Voice text.send error [${session.sessionId}]: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
        return;
      }
    }
  }

  private async hydrateSelectionFromBoundThread(
    session: VoiceSession,
    threadId: string,
  ): Promise<void> {
    try {
      const thread = await this.bb.sdk.threads.get({ threadId });
      if (session.closed || !thread) return;
      const current = session.selection ? { ...session.selection } : {};
      if (!current.projectId && thread.projectId) {
        current.projectId = thread.projectId;
      }
      if (!current.environment && thread.environmentId) {
        current.environment = {
          type: "reuse",
          environmentId: thread.environmentId,
        };
      }
      if (!current.providerId && thread.providerId) {
        current.providerId = thread.providerId;
      }
      session.selection = current;
    } catch {
      // non-fatal when thread metadata is unavailable
    }
  }

  private async handleSessionStart(
    session: VoiceSession,
    msg: Extract<ClientWsMessage, { type: "session.start" }>,
  ): Promise<void> {
    if (session.closed) return;

    session.scope = msg.scope;
    session.overrides = { ...(msg.overrides ?? {}) };
    session.clientLocale = msg.clientLocale;
    session.liveReconnectAttempts = 0;
    session.liveResumptionHandle = null;
    session.liveGoAwayPending = false;
    session.pendingProviderUnbind = false;

    const boundThreadId =
      msg.scope.kind === "thread" || msg.scope.kind === "queued-message"
        ? msg.scope.threadId
        : null;
    this.bindThread(session, boundThreadId);

    const settings = await this.getSettings();
    session.selection = resolveInitialVoiceSelection(msg.scope, msg.selection ?? null, settings);
    if (boundThreadId) {
      await this.hydrateSelectionFromBoundThread(session, boundThreadId);
    }
    if (session.closed) return;
    await this.configureSessionEngine(session, settings);
  }

  private async handleSessionUpdate(
    session: VoiceSession,
    overrides: SessionOverrides,
  ): Promise<void> {
    if (session.closed) return;
    const prevEngine = session.effectiveEngine;
    const prevVoice = session.overrides.voiceId;
    const prevModel = session.overrides.geminiLiveModel;
    const prevThinking = session.overrides.geminiLiveThinkingLevel;

    if (overrides.selection !== undefined) {
      if (session.threadId) {
        await this.hydrateSelectionFromBoundThread(session, session.threadId);
        if (session.closed) return;
      }
      const prevSelection = session.selection;
      const prevProviderId = prevSelection?.providerId;
      const incoming = overrides.selection;
      const nextProviderId = incoming?.providerId;
      const providerChanged = Boolean(
        prevProviderId && nextProviderId && prevProviderId !== nextProviderId,
      );

      const nextSelection: VoiceSelection = incoming
        ? providerChanged
          ? {
              ...(prevSelection?.projectId ? { projectId: prevSelection.projectId } : {}),
              ...(prevSelection?.environment ? { environment: prevSelection.environment } : {}),
              ...incoming,
            }
          : { ...(prevSelection ?? {}), ...incoming }
        : null;

      // If user explicitly switched BB agent provider mid-session (e.g. Kimi -> Codex),
      // preserve projectId + environment and unbind the previous thread (immediately when idle,
      // or right after the active turn/delegation finishes so we never send mismatched models).
      if (providerChanged && session.threadId) {
        if (!session.delegations.hasActive && !session.activeTurn) {
          session.pendingProviderUnbind = false;
          this.bindThread(session, null);
        } else {
          session.pendingProviderUnbind = true;
        }
      }
      session.selection = nextSelection;
    }

    const { selection: _ignoredSelection, ...restOverrides } = overrides;
    session.overrides = { ...session.overrides, ...restOverrides };

    const settings = await this.getSettings();
    const resolved = resolveEffectiveProviders(settings, session.overrides);

    const liveModelChanged = Boolean(
      overrides.geminiLiveModel && overrides.geminiLiveModel !== prevModel,
    );
    const liveThinkingChanged = Boolean(
      overrides.geminiLiveThinkingLevel && overrides.geminiLiveThinkingLevel !== prevThinking,
    );
    const liveVoiceChanged = Boolean(overrides.voiceId && overrides.voiceId !== prevVoice);

    const needsReconnectGemini =
      resolved.effectiveEngine === "gemini-live" &&
      (prevEngine !== "gemini-live" ||
        !session.geminiBridge ||
        liveVoiceChanged ||
        liveModelChanged ||
        liveThinkingChanged);

    if (prevEngine === "gemini-live" && resolved.effectiveEngine !== "gemini-live") {
      this.teardownGeminiBridge(session);
    }

    if (needsReconnectGemini) {
      session.liveReconnectAttempts = 0;
      if (liveVoiceChanged || liveModelChanged || liveThinkingChanged) {
        session.liveResumptionHandle = null;
      }
      await this.configureSessionEngine(session, settings);
      return;
    }

    session.effectiveEngine = resolved.effectiveEngine;
    session.effectiveStt = resolved.effectiveStt;
    session.effectiveTts = resolved.effectiveTts;

    this.sendJson(session, {
      type: "session.ready",
      sessionId: session.sessionId,
      threadId: session.threadId,
      turnGeneration: session.turnGeneration,
      effectiveEngine: session.effectiveEngine,
      effectiveStt: session.effectiveStt,
      effectiveTts: session.effectiveTts,
      activeVoice: getActiveVoiceName(
        settings,
        session.effectiveEngine,
        session.effectiveTts,
        session.overrides.voiceId,
      ),
      effectiveGeminiLiveModel:
        session.overrides.geminiLiveModel?.trim() || settings.geminiLiveModel,
      effectiveGeminiLiveThinkingLevel:
        session.overrides.geminiLiveThinkingLevel ?? settings.geminiLiveThinkingLevel,
      effectiveSelection: session.selection,
      ...(resolved.warnings.length > 0 ? { fallbackNotice: resolved.warnings.join(" ") } : {}),
    });
  }

  private async configureSessionEngine(
    session: VoiceSession,
    settings: ResolvedVoiceSettings,
  ): Promise<void> {
    const resolved = resolveEffectiveProviders(settings, session.overrides);
    session.effectiveEngine = resolved.effectiveEngine;
    session.effectiveStt = resolved.effectiveStt;
    session.effectiveTts = resolved.effectiveTts;

    if (session.effectiveEngine === "gemini-live") {
      await this.startGeminiLiveForSession(session, settings, resolved.warnings);
      return;
    }

    this.teardownGeminiBridge(session);
    this.sendJson(session, {
      type: "session.ready",
      sessionId: session.sessionId,
      threadId: session.threadId,
      turnGeneration: session.turnGeneration,
      effectiveEngine: "cascade",
      effectiveStt: session.effectiveStt,
      effectiveTts: session.effectiveTts,
      activeVoice: getActiveVoiceName(
        settings,
        "cascade",
        session.effectiveTts,
        session.overrides.voiceId,
      ),
      effectiveGeminiLiveModel:
        session.overrides.geminiLiveModel?.trim() || settings.geminiLiveModel,
      effectiveGeminiLiveThinkingLevel:
        session.overrides.geminiLiveThinkingLevel ?? settings.geminiLiveThinkingLevel,
      effectiveSelection: session.selection,
      ...(resolved.warnings.length > 0 ? { fallbackNotice: resolved.warnings.join(" ") } : {}),
    });
    this.setState(session, "listening");
  }

  private async startGeminiLiveForSession(
    session: VoiceSession,
    settings: ResolvedVoiceSettings,
    warnings: string[],
  ): Promise<void> {
    this.teardownGeminiBridge(session, { preserveDelegations: true, preserveResumption: true });
    this.setState(session, "idle", "Connecting to Gemini Live…");

    const apiKey = getEffectiveGeminiApiKey(settings);
    const voice = session.overrides.voiceId?.trim() || settings.geminiLiveVoice || "Puck";
    const liveModel = session.overrides.geminiLiveModel?.trim() || settings.geminiLiveModel;
    const liveThinkingLevel =
      session.overrides.geminiLiveThinkingLevel ?? settings.geminiLiveThinkingLevel;
    const usedResumptionHandle = session.liveResumptionHandle ?? undefined;

    // Grab brief recent thread context so Gemini Live already knows what the thread is about
    let threadContextSummary = "";
    if (session.threadId) {
      try {
        const out = await this.bb.sdk.threads.output({ threadId: session.threadId });
        if (out.output?.trim()) {
          threadContextSummary = `Latest BB agent reply in thread (${session.threadId}): ${out.output.trim().slice(0, 1200)}`;
        }
      } catch {
        // non-fatal
      }
    }

    if (session.closed) return;

    session.liveChunkSeq = 0;
    session.liveSpeaking = false;
    session.liveAssistantText = "";
    session.liveGoAwayPending = false;

    const triggerPlannedRollover = (notice: string): void => {
      if (session.closed || session.effectiveEngine !== "gemini-live") return;
      if (session.liveGoAwayTimer) {
        clearTimeout(session.liveGoAwayTimer);
        session.liveGoAwayTimer = null;
      }
      session.liveGoAwayPending = false;
      // Promote any fast-waiting delegations to background BEFORE tearing down the old socket
      // so their results route through pendingLiveAnnouncements on the new socket instead of dropping.
      session.delegations.promoteAllPendingFastToBackground();
      this.bb.log.info(
        `Gemini Live proactive rollover [${session.sessionId}] (resumable=${Boolean(session.liveResumptionHandle)})`,
      );
      void this.getSettings()
        .then((freshSettings) => {
          if (session.closed || session.effectiveEngine !== "gemini-live") return;
          return this.startGeminiLiveForSession(session, freshSettings, [notice]);
        })
        .catch(() => {
          if (!session.closed) {
            this.fallbackGeminiToCascade(
              session,
              settings,
              "Gemini Live connection rollover failed. Switched to Cascade mode.",
            );
          }
        });
    };

    const bridge = new GeminiLiveBridge(
      {
        apiKey,
        model: liveModel,
        voice,
        thinkingLevel: liveThinkingLevel,
        systemPrompt: settings.voiceSystemPrompt,
        threadContextSummary,
        resumptionHandle: usedResumptionHandle,
        setupTimeoutMs: this.geminiSetupTimeoutMs,
        wsFactory: this.geminiWsFactory,
      },
      {
        onReady: () => {
          if (session.closed || session.geminiBridge !== bridge) return;
          session.liveConnectedAt = Date.now();
          this.sendJson(session, {
            type: "session.ready",
            sessionId: session.sessionId,
            threadId: session.threadId,
            turnGeneration: session.turnGeneration,
            effectiveEngine: "gemini-live",
            effectiveStt: session.effectiveStt,
            effectiveTts: session.effectiveTts,
            activeVoice: voice,
            effectiveGeminiLiveModel: liveModel,
            effectiveGeminiLiveThinkingLevel: liveThinkingLevel,
            effectiveSelection: session.selection,
            ...(warnings.length > 0 ? { fallbackNotice: warnings.join(" ") } : {}),
          });
          this.setState(session, "listening");
          this.maybeFlushLiveAnnouncements(session, false);
        },

        onSessionResumptionUpdate: ({ handle, resumable }) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          if (resumable && handle) {
            session.liveResumptionHandle = handle;
          } else if (!resumable) {
            session.liveResumptionHandle = null;
          }
        },

        onGoAway: (timeLeft) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          this.bb.log.info(
            `Gemini Live goAway received [${session.sessionId}] (timeLeft=${timeLeft ?? "unknown"}, speaking=${session.liveSpeaking})`,
          );
          session.liveGoAwayPending = true;
          if (!session.liveSpeaking) {
            triggerPlannedRollover("Refreshed live voice session seamlessly");
            return;
          }
          if (!session.liveGoAwayTimer) {
            session.liveGoAwayTimer = setTimeout(() => {
              session.liveGoAwayTimer = null;
              if (!session.closed && session.geminiBridge === bridge && session.liveGoAwayPending) {
                triggerPlannedRollover("Refreshed live voice session seamlessly");
              }
            }, GEMINI_GO_AWAY_FORCE_ROLLOVER_MS);
          }
        },

        onUserTranscript: (text) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          session.lastClientSpeechAt = Date.now();
          session.turnsCount += 1;
          this.sendJson(session, {
            type: "transcript.user",
            utteranceSeq: session.liveUtteranceSeq++,
            turnGeneration: session.turnGeneration,
            text,
          });
        },

        onAssistantDelta: (delta) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          session.liveSpeaking = true;
          session.liveAssistantText += delta;
          this.sendJson(session, {
            type: "transcript.assistant_delta",
            turnGeneration: session.turnGeneration,
            itemId: `live_${session.turnGeneration}`,
            delta,
          });
        },

        onAssistantAudioPcm24: (pcm24Bytes) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          if (!session.liveSpeaking) {
            session.liveSpeaking = true;
            this.setState(session, "speaking");
          }
          const frame = encodeServerAudioFrame({
            turnGeneration: session.turnGeneration,
            chunkSeq: session.liveChunkSeq++,
            codec: "pcm24",
            audioBytes: pcm24Bytes,
          });
          this.sendBinary(session, frame);
        },

        onTurnComplete: () => {
          if (session.closed || session.geminiBridge !== bridge) return;
          const totalChunks = session.liveChunkSeq;
          const fullText = session.liveAssistantText;
          session.liveChunkSeq = 0;
          session.liveSpeaking = false;
          session.liveAssistantText = "";

          const finishedGen = session.turnGeneration;
          if (fullText) {
            this.sendJson(session, {
              type: "transcript.assistant_done",
              turnGeneration: finishedGen,
              text: fullText,
            });
          }
          this.sendJson(session, {
            type: "audio.end",
            turnGeneration: finishedGen,
            totalChunks,
          });
          // Advance turnGeneration after each completed assistant turn so subsequent live replies
          // get fresh caption entries and fresh audio chunk sequencing.
          session.turnGeneration += 1;
          if (totalChunks === 0) {
            this.setState(session, "listening");
          }

          if (session.liveGoAwayPending) {
            triggerPlannedRollover("Refreshed live voice session seamlessly");
            return;
          }

          this.maybeFlushLiveAnnouncements(session, false);
        },

        onInterrupted: () => {
          if (session.closed || session.geminiBridge !== bridge) return;
          session.turnGeneration += 1;
          session.liveChunkSeq = 0;
          session.liveSpeaking = false;
          session.liveAssistantText = "";
          this.sendJson(session, {
            type: "turn.interrupted",
            turnGeneration: session.turnGeneration,
          });
          this.setState(session, "listening");
        },

        onToolCall: async (call) => {
          if (session.closed || session.geminiBridge !== bridge) {
            return { ok: false, error: "Session closed" };
          }
          return await this.handleGeminiToolCall(session, call);
        },

        onError: (message, fatal) => {
          if (session.closed || session.geminiBridge !== bridge) return;
          // If a stale resumption handle failed during setup, clear it and retry fresh once
          if (fatal && usedResumptionHandle && !bridge.isReady && session.liveResumptionHandle === usedResumptionHandle) {
            this.bb.log.warn(
              `Gemini Live resumption handle rejected [${session.sessionId}] — retrying fresh session without handle`,
            );
            session.liveResumptionHandle = null;
            triggerPlannedRollover("Reconnected live voice stream");
            return;
          }
          this.sendJson(session, {
            type: "error",
            code: "LIVE_FAILED",
            message,
            recoverable: !fatal,
            turnGeneration: session.turnGeneration,
          });
          if (fatal) {
            this.fallbackGeminiToCascade(session, settings, `${message} Switched to Cascade mode.`);
          }
        },

        onClose: (_code, _reason, wasSetupDone) => {
          if (session.geminiBridge !== bridge) return;
          session.geminiBridge = null;
          session.liveSpeaking = false;
          if (session.liveGoAwayTimer) {
            clearTimeout(session.liveGoAwayTimer);
            session.liveGoAwayTimer = null;
          }

          if (session.closed || session.effectiveEngine !== "gemini-live" || !wasSetupDone) {
            return;
          }

          // Long-lived connection (e.g. Google ~10-min WebSocket rotation) resets quick-drop counter
          if (session.liveConnectedAt > 0 && Date.now() - session.liveConnectedAt >= GEMINI_STABLE_UPTIME_MS) {
            session.liveReconnectAttempts = 0;
          }

          if (session.liveGoAwayPending || session.liveReconnectAttempts < MAX_GEMINI_LIVE_ROLLOVERS) {
            if (!session.liveGoAwayPending) {
              session.liveReconnectAttempts += 1;
            }
            session.liveGoAwayPending = false;
            this.bb.log.info(
              `Gemini Live stream closed [${session.sessionId}] — reconnecting (attempt ${session.liveReconnectAttempts}, resumable=${Boolean(session.liveResumptionHandle)})`,
            );
            void this.getSettings()
              .then((freshSettings) => {
                if (session.closed || session.effectiveEngine !== "gemini-live") return;
                return this.startGeminiLiveForSession(session, freshSettings, [
                  session.liveResumptionHandle
                    ? "Reconnected live voice stream (context preserved)"
                    : "Reconnected live voice stream",
                ]);
              })
              .catch(() => {
                if (!session.closed) {
                  this.fallbackGeminiToCascade(
                    session,
                    settings,
                    "Gemini Live connection closed. Switched to Cascade mode.",
                  );
                }
              });
            return;
          }

          this.fallbackGeminiToCascade(
            session,
            settings,
            "Gemini Live stream ended after reconnect. Switched to Cascade mode.",
          );
        },
      },
    );

    session.geminiBridge = bridge;
    bridge.connect();
  }

  private fallbackGeminiToCascade(
    session: VoiceSession,
    settings: ResolvedVoiceSettings,
    notice: string,
  ): void {
    this.teardownGeminiBridge(session, { preserveDelegations: false });
    session.effectiveEngine = "cascade";
    this.sendJson(session, {
      type: "session.ready",
      sessionId: session.sessionId,
      threadId: session.threadId,
      turnGeneration: session.turnGeneration,
      effectiveEngine: "cascade",
      effectiveStt: session.effectiveStt,
      effectiveTts: session.effectiveTts,
      activeVoice: getActiveVoiceName(
        settings,
        "cascade",
        session.effectiveTts,
        session.overrides.voiceId,
      ),
      fallbackNotice: notice,
    });
    this.setState(session, "listening");
  }

  private async handleGeminiToolCall(
    session: VoiceSession,
    call: GeminiToolCall,
  ): Promise<Record<string, unknown>> {
    if (call.name === "get_bb_thread_status") {
      if (!session.threadId) {
        return { ok: true, hasThread: false, message: "No active BB thread has been created yet." };
      }
      try {
        const [thread, outputRes] = await Promise.all([
          this.bb.sdk.threads.get({ threadId: session.threadId }),
          this.bb.sdk.threads.output({ threadId: session.threadId }).catch(() => ({ output: "" })),
        ]);
        const activeDelegation = session.delegations.activeTask;
        return {
          ok: true,
          threadId: session.threadId,
          status: thread.status,
          ...(activeDelegation
            ? {
                activeDelegation: {
                  taskId: activeDelegation.taskId,
                  taskSummary: activeDelegation.taskSummary,
                  currentActivity: activeDelegation.latestToolLabel,
                  elapsedSeconds: Math.max(
                    0,
                    Math.round((Date.now() - activeDelegation.startedAt) / 1000),
                  ),
                },
              }
            : {}),
          lastOutput: (outputRes.output ?? "").slice(0, 3000),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (call.name === "cancel_bb_agent_task") {
      const { cancelledCount, stoppedThread } = this.cancelDelegations(session);
      return {
        ok: true,
        status: "cancelled",
        cancelledCount,
        stoppedThread,
        message:
          cancelledCount > 0 || stoppedThread
            ? "Stopped the running BB agent task."
            : "No BB agent task was running.",
      };
    }

    if (call.name === "ask_bb_agent") {
      const taskText = typeof call.args.task === "string" ? call.args.task.trim() : "";
      if (!taskText) {
        return { ok: false, error: "Empty task description." };
      }

      // 1. Deduplicate identical or near-identical tasks (Jaccard >= 0.72)
      const duplicate = session.delegations.findDuplicate(taskText);
      if (duplicate) {
        const elapsedSeconds = Math.max(0, Math.round((Date.now() - duplicate.startedAt) / 1000));
        return {
          ok: true,
          status: "already_running",
          taskId: duplicate.taskId,
          elapsedSeconds,
          currentActivity: duplicate.latestToolLabel,
          message:
            "This task is already running on the BB agent. Do not call ask_bb_agent again; wait for the completion notification.",
        };
      }

      const waitForResult = call.args.wait_for_result !== false;
      const task = session.delegations.enqueue(taskText);
      const isTaskCancelled = (): boolean => task.status === "cancelled";
      this.emitDelegationStatus(session);

      const input: ThreadSendInput = [
        {
          type: "text",
          text: "[Delegated from BB Voice Buddy. Return a clear, compact summary that the voice assistant can briefly speak to the user.]",
          mentions: [],
          visibility: "agent-only",
        },
        {
          type: "text",
          text: taskText,
          mentions: [],
        },
      ];

      const sel = session.selection ?? undefined;

      // Set up fast-wait promise BEFORE sending so immediate thread.idle never races
      const fastPromise = new Promise<Record<string, unknown>>((resolve) => {
        task.resolveFast = resolve;
      });

      // Set max background lifetime guard
      task.lifetimeTimer = setTimeout(() => {
        const removed = session.delegations.removeTask(task.taskId);
        if (!removed) return;
        this.emitDelegationStatus(session);
        if (!removed.promotedToBackground && removed.resolveFast) {
          const resolve = removed.resolveFast;
          removed.resolveFast = null;
          resolve({
            ok: false,
            status: "timeout",
            taskId: removed.taskId,
            error: "BB agent task exceeded maximum background lifetime.",
          });
        }
      }, this.maxBackgroundLifetimeMs);

      try {
        // If another concurrent ask_bb_agent call is already spawning the thread for this session,
        // wait for that single spawn to finish instead of creating a duplicate thread!
        if (!session.threadId && session.pendingThreadSpawn) {
          await session.pendingThreadSpawn;
          if (session.closed || isTaskCancelled()) {
            return { ok: true, status: "cancelled", taskId: task.taskId };
          }
        }

        if (session.threadId) {
          let initialSeq = 0;
          try {
            const tail = await this.bb.sdk.threads.events.list({
              threadId: session.threadId,
              limit: "1",
              order: "desc",
            });
            initialSeq = tail[0]?.seq ?? 0;
          } catch {
            initialSeq = 0;
          }
          if (session.closed || isTaskCancelled()) {
            return { ok: true, status: "cancelled", taskId: task.taskId };
          }
          session.delegations.attachSubscription(
            this.bb,
            session.threadId,
            (snap) => {
              this.handleDelegationToolLabelUpdated(session, snap);
            },
            initialSeq,
          );
          session.isThreadBusy = true;
          const sendRes = (await this.bb.sdk.threads.send({
            threadId: session.threadId,
            mode: "queue-if-active",
            input,
            ...(sel?.model ? { model: sel.model } : {}),
            ...(sel?.reasoningLevel ? { reasoningLevel: sel.reasoningLevel } : {}),
            ...(sel?.permissionMode ? { permissionMode: sel.permissionMode } : {}),
            ...(sel?.serviceTier ? { serviceTier: sel.serviceTier } : {}),
          })) as { delivery?: string; queuedMessage?: { id?: string } } | undefined;

          if (sendRes?.delivery === "queued") {
            task.status = "queued";
            task.queuedMessageId = sendRes.queuedMessage?.id;
            task.latestToolLabel = "Queued behind active task";
            this.emitDelegationStatus(session);
          } else if (task.status === "in_flight") {
            task.executionStartedAt = Date.now();
          }
        } else {
          let projectId =
            sel?.projectId ??
            (session.scope?.kind === "new-thread" ? session.scope.projectId : null);
          if (!projectId) {
            const projects = await this.bb.sdk.projects.list({ includePersonal: true });
            projectId = projects[0]?.id ?? null;
          }
          if (!projectId) {
            session.delegations.removeTask(task.taskId);
            this.emitDelegationStatus(session);
            return { ok: false, error: "No BB project is selected to launch the agent." };
          }
          if (session.closed || isTaskCancelled()) {
            return { ok: true, status: "cancelled", taskId: task.taskId };
          }

          const environment =
            (sel?.environment as CreateThreadEnvironmentArgs | undefined) ??
            ({ type: "project-default" } as CreateThreadEnvironmentArgs);

          session.isThreadBusy = true;
          const spawnPromise = (async () => {
            const created = await this.bb.sdk.threads.spawn({
              projectId,
              environment,
              input,
              ...(sel?.providerId ? { providerId: sel.providerId } : {}),
              ...(sel?.model ? { model: sel.model } : {}),
              ...(sel?.reasoningLevel ? { reasoningLevel: sel.reasoningLevel } : {}),
              ...(sel?.permissionMode ? { permissionMode: sel.permissionMode } : {}),
              ...(sel?.serviceTier ? { serviceTier: sel.serviceTier } : {}),
            });
            if (!session.closed) {
              this.bindThread(session, created.id);
              this.sendJson(session, {
                type: "thread.bound",
                threadId: created.id,
                projectId: created.projectId,
                ...(created.title ? { title: created.title } : {}),
              });
            }
            return created.id;
          })();
          session.pendingThreadSpawn = spawnPromise;
          let createdId: string;
          try {
            createdId = await spawnPromise;
          } finally {
            if (session.pendingThreadSpawn === spawnPromise) {
              session.pendingThreadSpawn = null;
            }
          }
          if (session.closed || isTaskCancelled()) {
            return { ok: true, status: "cancelled", taskId: task.taskId };
          }
          task.executionStartedAt = Date.now();
          session.delegations.attachSubscription(
            this.bb,
            createdId,
            (snap) => {
              this.handleDelegationToolLabelUpdated(session, snap);
            },
            0,
          );
        }

        const buildBackgroundResponse = (): Record<string, unknown> => ({
          ok: true,
          status: "running_in_background",
          taskId: task.taskId,
          threadId: session.threadId,
          message:
            "BB agent is actively working on this request in the background. If you haven't already acknowledged starting it, immediately speak a warm, brief 1-sentence conversational bridge in the user's language (e.g. \"Да, сейчас посмотрю…\" / \"Sure, checking that now…\") so there is zero silence. You can keep talking live while waiting. Do NOT call ask_bb_agent again for this same request; you will receive progress cues and an automatic [Background BB agent notification] when finished.",
        });

        // If task already finished during threads.send / threads.spawn, return completed immediately
        if (task.status === "completed" || task.status === "failed") {
          return await fastPromise;
        }

        if (!waitForResult || task.status === "queued") {
          task.promotedToBackground = true;
          task.resolveFast = null;
          if (task.status === "in_flight") {
            this.scheduleFallbackProgressBridge(session, task);
          }
          return buildBackgroundResponse();
        }

        // Measure fast window from task receipt (not after threads.send/spawn latency!)
        const remainingFastMs = Math.max(
          0,
          this.fastDelegationWindowMs - (Date.now() - task.startedAt),
        );
        if (remainingFastMs === 0) {
          task.promotedToBackground = true;
          task.resolveFast = null;
          this.emitDelegationStatus(session);
          this.scheduleFallbackProgressBridge(session, task);
          return buildBackgroundResponse();
        }

        task.fastTimer = setTimeout(() => {
          task.fastTimer = null;
          if (!task.resolveFast) return;
          task.promotedToBackground = true;
          const resolve = task.resolveFast;
          task.resolveFast = null;
          this.emitDelegationStatus(session);
          if (task.status === "in_flight") {
            this.scheduleFallbackProgressBridge(session, task);
          }
          resolve(buildBackgroundResponse());
        }, remainingFastMs);

        return await fastPromise;
      } catch (err) {
        session.delegations.removeTask(task.taskId);
        if (!session.delegations.hasActive) {
          session.isThreadBusy = false;
        }
        this.emitDelegationStatus(session);
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return { ok: false, error: `Unknown tool: ${call.name}` };
  }

  private teardownGeminiBridge(
    session: VoiceSession,
    opts?: { preserveDelegations?: boolean; preserveResumption?: boolean },
  ): void {
    if (!opts?.preserveDelegations) {
      session.delegations.cancelAll();
      this.emitDelegationStatus(session);
      session.pendingLiveAnnouncements.length = 0;
    }
    if (!opts?.preserveResumption) {
      session.liveResumptionHandle = null;
    }
    if (session.liveGoAwayTimer) {
      clearTimeout(session.liveGoAwayTimer);
      session.liveGoAwayTimer = null;
    }
    session.liveGoAwayPending = false;
    if (session.announcementFallbackTimer) {
      clearTimeout(session.announcementFallbackTimer);
      session.announcementFallbackTimer = null;
    }
    if (session.geminiBridge) {
      session.geminiBridge.close();
      session.geminiBridge = null;
    }
    session.liveChunkSeq = 0;
    session.liveSpeaking = false;
    session.liveAssistantText = "";
  }

  private async handleClientAudioFrame(
    session: VoiceSession,
    frame: { utteranceSeq: number; bargeIn: boolean; wavBytes: Uint8Array },
  ): Promise<void> {
    if (session.closed) return;

    const wavInfo = parseWavHeader(frame.wavBytes);
    if (!wavInfo || wavInfo.durationMs < MIN_UTTERANCE_MS) {
      this.sendJson(session, {
        type: "error",
        code: "AUDIO_TOO_SHORT",
        message: "Recording is too short.",
        recoverable: true,
        turnGeneration: session.turnGeneration,
      });
      if (!session.activeTurn) {
        this.setState(session, "listening");
      }
      return;
    }

    // If speaking/thinking or explicit barge-in, interrupt current turn immediately
    if (frame.bargeIn || session.activeTurn) {
      this.interruptCurrentTurn(session, { silentStateTransition: true });
    }

    session.turnGeneration += 1;
    const gen = session.turnGeneration;
    const settings = await this.getSettings();
    if (session.closed || gen !== session.turnGeneration) return;

    const resolved = resolveEffectiveProviders(settings, session.overrides);
    session.effectiveStt = resolved.effectiveStt;
    session.effectiveTts = resolved.effectiveTts;

    const abortController = new AbortController();
    const turn = this.createActiveTurn(session, gen, abortController, resolved.effectiveTts);
    session.activeTurn = turn;
    this.setState(session, "transcribing");

    let transcript = "";
    try {
      const sttRes = await runSttProvider(this.bb, resolved.effectiveStt, frame.wavBytes, {
        language: settings.language,
        clientLocale: session.clientLocale,
        settings,
        signal: abortController.signal,
      });
      transcript = sttRes.text.trim();
    } catch (err) {
      if (abortController.signal.aborted || gen !== session.turnGeneration || session.closed) {
        return;
      }
      session.activeTurn = null;
      const code: VoiceErrorCode =
        err instanceof VoiceProviderError ? err.code : "STT_FAILED";
      const message =
        err instanceof Error ? err.message : "Failed to transcribe speech.";
      this.sendJson(session, {
        type: "error",
        code,
        message,
        recoverable: true,
        turnGeneration: gen,
      });
      this.setState(session, "listening");
      return;
    }

    if (abortController.signal.aborted || gen !== session.turnGeneration || session.closed) {
      return;
    }

    if (!transcript) {
      session.activeTurn = null;
      this.sendJson(session, {
        type: "error",
        code: "EMPTY_TRANSCRIPT",
        message: "No speech recognized — try speaking a bit louder.",
        recoverable: true,
        turnGeneration: gen,
      });
      this.setState(session, "listening");
      return;
    }

    await this.dispatchTranscriptToThread(session, turn, transcript, frame.utteranceSeq, settings);
  }

  private async handleUserTranscript(
    session: VoiceSession,
    transcript: string,
    utteranceSeq: number,
    allowInterrupt: boolean,
  ): Promise<void> {
    if (session.closed) return;
    if (allowInterrupt && session.activeTurn) {
      this.interruptCurrentTurn(session, { silentStateTransition: true });
    } else {
      session.turnGeneration += 1;
    }
    const gen = session.turnGeneration;
    const settings = await this.getSettings();
    if (session.closed || gen !== session.turnGeneration) return;

    const resolved = resolveEffectiveProviders(settings, session.overrides);
    session.effectiveStt = resolved.effectiveStt;
    session.effectiveTts = resolved.effectiveTts;

    const abortController = new AbortController();
    const turn = this.createActiveTurn(session, gen, abortController, resolved.effectiveTts);
    session.activeTurn = turn;

    await this.dispatchTranscriptToThread(session, turn, transcript, utteranceSeq, settings);
  }

  private createActiveTurn(
    session: VoiceSession,
    generation: number,
    abortController: AbortController,
    effectiveTts: TtsProviderId,
  ): ActiveTurnState {
    const turn: ActiveTurnState = {
      generation,
      abortController,
      lastSeq: 0,
      chunker: new SpeechStreamChunker((chunkText) => {
        this.enqueueTtsChunk(session, turn, chunkText);
      }),
      accumulatedFullText: "",
      accumulatedByItem: new Map(),
      totalAssistantCharsFed: 0,
      inFlightPull: null,
      pendingPull: false,
      unsubscribeRealtime: null,
      turnFinished: false,
      fallbackFinalized: false,
      nextChunkSeq: 0,
      pendingChunks: [],
      activeTtsCount: 0,
      readyToSend: new Map(),
      nextSendSeq: 0,
      speakingNotified: false,
      audioEndSent: false,
      effectiveTts,
      voiceOverride: session.overrides.voiceId,
    };
    return turn;
  }

  private async dispatchTranscriptToThread(
    session: VoiceSession,
    turn: ActiveTurnState,
    transcript: string,
    utteranceSeq: number,
    settings: ResolvedVoiceSettings,
  ): Promise<void> {
    const gen = turn.generation;
    session.turnsCount += 1;

    this.sendJson(session, {
      type: "transcript.user",
      utteranceSeq,
      turnGeneration: gen,
      text: transcript,
    });
    this.setState(session, "thinking");

    const input = buildVoiceInput(settings.voiceSystemPrompt, transcript);
    const sel = session.selection ?? undefined;

    try {
      if (session.threadId) {
        try {
          const tail = await this.bb.sdk.threads.events.list({
            threadId: session.threadId,
            limit: "1",
            order: "desc",
          });
          turn.lastSeq = tail[0]?.seq ?? 0;
        } catch {
          turn.lastSeq = 0;
        }

        if (gen !== session.turnGeneration || session.closed) return;

        this.attachThreadSubscription(session, turn, session.threadId);
        session.isThreadBusy = true;

        await this.bb.sdk.threads.send({
          threadId: session.threadId,
          mode: "auto",
          input,
          ...(sel?.model ? { model: sel.model } : {}),
          ...(sel?.reasoningLevel ? { reasoningLevel: sel.reasoningLevel } : {}),
          ...(sel?.permissionMode ? { permissionMode: sel.permissionMode } : {}),
          ...(sel?.serviceTier ? { serviceTier: sel.serviceTier } : {}),
        });

        if (gen !== session.turnGeneration || session.closed) return;
        this.schedulePullEvents(session, gen);
      } else {
        let projectId = sel?.projectId ?? (session.scope?.kind === "new-thread" ? session.scope.projectId : null);
        if (!projectId) {
          const projects = await this.bb.sdk.projects.list({ includePersonal: true });
          projectId = projects[0]?.id ?? null;
        }
        if (!projectId) {
          throw new VoiceProviderError(
            "Select a BB project before starting a voice conversation.",
            { code: "CONFIG_ERROR", provider: "bb" },
          );
        }

        const environment =
          (sel?.environment as CreateThreadEnvironmentArgs | undefined) ??
          ({ type: "project-default" } as CreateThreadEnvironmentArgs);

        session.isThreadBusy = true;
        const created = await this.bb.sdk.threads.spawn({
          projectId,
          environment,
          input,
          ...(sel?.providerId ? { providerId: sel.providerId } : {}),
          ...(sel?.model ? { model: sel.model } : {}),
          ...(sel?.reasoningLevel ? { reasoningLevel: sel.reasoningLevel } : {}),
          ...(sel?.permissionMode ? { permissionMode: sel.permissionMode } : {}),
          ...(sel?.serviceTier ? { serviceTier: sel.serviceTier } : {}),
        });

        if (gen !== session.turnGeneration || session.closed) return;

        this.bindThread(session, created.id);
        this.sendJson(session, {
          type: "thread.bound",
          threadId: created.id,
          projectId: created.projectId,
          ...(created.title ? { title: created.title } : {}),
        });

        turn.lastSeq = 0;
        this.attachThreadSubscription(session, turn, created.id);
        this.schedulePullEvents(session, gen);
      }
    } catch (err) {
      if (gen !== session.turnGeneration || session.closed) return;
      session.isThreadBusy = false;
      this.teardownTurnSubscriptions(turn);
      session.activeTurn = null;
      const code: VoiceErrorCode =
        err instanceof VoiceProviderError ? err.code : "THREAD_FAILED";
      const message =
        err instanceof Error ? err.message : "Failed to send message to BB thread.";
      this.sendJson(session, {
        type: "error",
        code,
        message,
        recoverable: true,
        turnGeneration: gen,
      });
      this.setState(session, "error", message);
    }
  }

  private attachThreadSubscription(
    session: VoiceSession,
    turn: ActiveTurnState,
    threadId: string,
  ): void {
    try {
      const unsub = this.bb.sdk.subscribe({
        event: "thread:changed",
        threadId,
        callback: (ev) => {
          if (session.closed || turn.generation !== session.turnGeneration) return;
          if (ev.changes.includes("events-appended")) {
            this.schedulePullEvents(session, turn.generation);
          }
          if (
            ev.changes.includes("interactions-changed") &&
            ev.metadata &&
            "hasPendingInteraction" in ev.metadata &&
            ev.metadata.hasPendingInteraction
          ) {
            this.setState(session, "tool_use", "Waiting for approval in BB");
          }
        },
      });
      turn.unsubscribeRealtime = unsub;
    } catch {
      turn.unsubscribeRealtime = null;
    }
  }

  private schedulePullEvents(session: VoiceSession, expectedGen: number): void {
    const turn = session.activeTurn;
    if (!turn || turn.generation !== expectedGen || session.closed || !session.threadId) {
      return;
    }
    if (turn.inFlightPull) {
      turn.pendingPull = true;
      return;
    }
    turn.inFlightPull = this.pullEventsLoop(session, turn).finally(() => {
      turn.inFlightPull = null;
      if (turn.pendingPull && !session.closed && turn.generation === session.turnGeneration) {
        turn.pendingPull = false;
        this.schedulePullEvents(session, expectedGen);
      }
    });
  }

  private async pullEventsLoop(session: VoiceSession, turn: ActiveTurnState): Promise<void> {
    const threadId = session.threadId;
    if (!threadId) return;

    while (!session.closed && turn.generation === session.turnGeneration) {
      let rows: ThreadEventRow[];
      try {
        rows = await this.bb.sdk.threads.events.list({
          threadId,
          afterSeq: String(turn.lastSeq),
          limit: "200",
          order: "asc",
        });
      } catch {
        return;
      }

      if (session.closed || turn.generation !== session.turnGeneration) return;
      if (!rows || rows.length === 0) return;

      for (const row of rows) {
        if (row.seq > turn.lastSeq) {
          turn.lastSeq = row.seq;
        }
        this.processThreadEventRow(session, turn, row);
        if (session.closed || turn.generation !== session.turnGeneration) return;
      }

      if (rows.length < 200) {
        return;
      }
    }
  }

  private processThreadEventRow(
    session: VoiceSession,
    turn: ActiveTurnState,
    row: ThreadEventRow,
  ): void {
    const data = row.data as Record<string, unknown> | undefined;
    if (!data) return;

    if (typeof data.parentToolCallId === "string" && data.parentToolCallId.length > 0) {
      return;
    }

    switch (row.type) {
      case "item/started": {
        const item = data.item as Record<string, unknown> | undefined;
        if (!item) return;
        const itemType = item.type;
        if (
          itemType === "commandExecution" ||
          itemType === "fileChange" ||
          itemType === "toolCall" ||
          itemType === "webSearch" ||
          itemType === "webFetch" ||
          itemType === "mcpToolCall" ||
          itemType === "delegation"
        ) {
          if (!turn.speakingNotified) {
            this.setState(session, "tool_use", formatToolLabel(item));
          }
        }
        return;
      }

      case "item/agentMessage/delta": {
        const itemId = typeof data.itemId === "string" ? data.itemId : "msg";
        const delta = typeof data.delta === "string" ? data.delta : "";
        if (!delta) return;

        const prev = turn.accumulatedByItem.get(itemId) ?? "";
        turn.accumulatedByItem.set(itemId, prev + delta);
        turn.accumulatedFullText += delta;
        turn.totalAssistantCharsFed += delta.length;

        this.sendJson(session, {
          type: "transcript.assistant_delta",
          turnGeneration: turn.generation,
          itemId,
          delta,
        });
        turn.chunker.pushDelta(itemId, delta);
        return;
      }

      case "item/completed": {
        const item = data.item as Record<string, unknown> | undefined;
        if (!item || item.type !== "agentMessage") return;
        const itemId = typeof item.id === "string" ? item.id : "msg";
        const text = typeof item.text === "string" ? item.text : "";
        const alreadyFed = turn.chunker.getFedLength(itemId);

        if (text.length > alreadyFed) {
          const suffix = text.slice(alreadyFed);
          turn.accumulatedByItem.set(itemId, text);
          turn.accumulatedFullText += suffix;
          turn.totalAssistantCharsFed += suffix.length;
          this.sendJson(session, {
            type: "transcript.assistant_delta",
            turnGeneration: turn.generation,
            itemId,
            delta: suffix,
          });
          turn.chunker.completeItem(itemId, text);
        } else {
          turn.chunker.flushItem(itemId);
        }
        return;
      }

      case "turn/completed": {
        const status = typeof data.status === "string" ? data.status : "completed";
        if (status === "interrupted") {
          this.interruptCurrentTurn(session);
          return;
        }
        if (status === "failed") {
          const errMsg =
            typeof data.error === "string"
              ? data.error
              : "Agent turn ended with an error.";
          this.teardownTurnSubscriptions(turn);
          turn.turnFinished = true;
          session.isThreadBusy = false;
          this.sendJson(session, {
            type: "error",
            code: "THREAD_FAILED",
            message: errMsg,
            recoverable: true,
            turnGeneration: turn.generation,
          });
          this.setState(session, "error", errMsg);
          return;
        }
        turn.chunker.flushAll();
        turn.turnFinished = true;
        session.isThreadBusy = false;
        this.teardownTurnSubscriptions(turn);
        this.maybeCompleteAudioStream(session, turn);
        return;
      }

      case "provider/error":
      case "system/error": {
        const errMsg =
          typeof data.message === "string"
            ? data.message
            : typeof data.error === "string"
              ? data.error
              : "BB provider error.";
        this.sendJson(session, {
          type: "error",
          code: "THREAD_FAILED",
          message: errMsg,
          recoverable: true,
          turnGeneration: turn.generation,
        });
        return;
      }
    }
  }

  private async handleThreadIdleFallback(
    session: VoiceSession,
    expectedGen: number,
    lastAssistantText: string | null,
  ): Promise<void> {
    const turn = session.activeTurn;
    if (!turn || turn.generation !== expectedGen || turn.fallbackFinalized || session.closed) {
      return;
    }

    if (turn.inFlightPull) {
      await turn.inFlightPull;
    }
    await this.pullEventsLoop(session, turn);

    if (session.closed || turn.generation !== session.turnGeneration || turn.fallbackFinalized) {
      return;
    }
    turn.fallbackFinalized = true;

    if (turn.totalAssistantCharsFed === 0 && session.threadId) {
      let fallbackText = (lastAssistantText ?? "").trim();
      if (!fallbackText) {
        try {
          const outputRes = await this.bb.sdk.threads.output({ threadId: session.threadId });
          fallbackText = (outputRes.output ?? "").trim();
        } catch {
          // ignore
        }
      }

      if (session.closed || turn.generation !== session.turnGeneration) return;

      if (fallbackText) {
        turn.accumulatedFullText = fallbackText;
        turn.totalAssistantCharsFed = fallbackText.length;
        this.sendJson(session, {
          type: "transcript.assistant_delta",
          turnGeneration: turn.generation,
          itemId: "fallback",
          delta: fallbackText,
        });
        turn.chunker.completeItem("fallback", fallbackText);
      }
    }

    turn.chunker.flushAll();
    turn.turnFinished = true;
    this.teardownTurnSubscriptions(turn);
    this.maybeCompleteAudioStream(session, turn);
  }

  private enqueueTtsChunk(session: VoiceSession, turn: ActiveTurnState, text: string): void {
    const clean = text.trim();
    if (!clean || session.closed || turn.generation !== session.turnGeneration) return;

    const chunkSeq = turn.nextChunkSeq++;
    turn.pendingChunks.push({ chunkSeq, text: clean });
    this.pumpTtsQueue(session, turn);
  }

  private pumpTtsQueue(session: VoiceSession, turn: ActiveTurnState): void {
    if (session.closed || turn.generation !== session.turnGeneration) return;

    while (
      turn.activeTtsCount < TTS_PREFETCH_CONCURRENCY &&
      turn.pendingChunks.length > 0
    ) {
      const task = turn.pendingChunks.shift()!;
      turn.activeTtsCount += 1;
      void this.runTtsTask(session, turn, task).finally(() => {
        turn.activeTtsCount -= 1;
        this.pumpTtsQueue(session, turn);
        this.maybeCompleteAudioStream(session, turn);
      });
    }
  }

  private async runTtsTask(
    session: VoiceSession,
    turn: ActiveTurnState,
    task: TtsChunkTask,
  ): Promise<void> {
    const gen = turn.generation;
    const settings = await this.getSettings();
    if (session.closed || gen !== session.turnGeneration) return;

    const lang = resolveSpokenLanguage(task.text, settings.language, session.clientLocale);

    if (turn.effectiveTts === "browser") {
      turn.readyToSend.set(task.chunkSeq, () => {
        if (!turn.speakingNotified) {
          turn.speakingNotified = true;
          this.setState(session, "speaking");
        }
        this.sendJson(session, {
          type: "audio.browser_tts",
          turnGeneration: gen,
          chunkSeq: task.chunkSeq,
          text: task.text,
          lang,
          rate: settings.speechSpeed,
        });
      });
      this.flushOrderedAudioChunks(session, turn);
      return;
    }

    try {
      const ttsRes = await runCloudTtsProvider(turn.effectiveTts, task.text, {
        voiceOverride: turn.voiceOverride,
        clientLocale: session.clientLocale,
        settings,
        signal: turn.abortController.signal,
      });

      if (session.closed || gen !== session.turnGeneration || turn.abortController.signal.aborted) {
        return;
      }

      const frame = encodeServerAudioFrame({
        turnGeneration: gen,
        chunkSeq: task.chunkSeq,
        codec: ttsRes.codec,
        audioBytes: ttsRes.audioBytes,
      });

      turn.readyToSend.set(task.chunkSeq, () => {
        if (!turn.speakingNotified) {
          turn.speakingNotified = true;
          this.setState(session, "speaking");
        }
        this.sendBinary(session, frame);
      });
    } catch (err) {
      if (
        turn.abortController.signal.aborted ||
        (isAbortError(err) && gen !== session.turnGeneration) ||
        gen !== session.turnGeneration ||
        session.closed
      ) {
        return;
      }

      const errMsg = err instanceof Error ? err.message : "Speech synthesis failed.";
      this.bb.log.warn(`Voice TTS chunk #${task.chunkSeq} fallback to browser: ${errMsg}`);

      turn.readyToSend.set(task.chunkSeq, () => {
        this.sendJson(session, {
          type: "error",
          code: err instanceof VoiceProviderError ? err.code : "TTS_FAILED",
          message: `${errMsg} (spoken via browser fallback).`,
          recoverable: true,
          turnGeneration: gen,
        });
        if (!turn.speakingNotified) {
          turn.speakingNotified = true;
          this.setState(session, "speaking");
        }
        this.sendJson(session, {
          type: "audio.browser_tts",
          turnGeneration: gen,
          chunkSeq: task.chunkSeq,
          text: task.text,
          lang,
          rate: settings.speechSpeed,
        });
      });
    }

    this.flushOrderedAudioChunks(session, turn);
  }

  private flushOrderedAudioChunks(session: VoiceSession, turn: ActiveTurnState): void {
    if (session.closed || turn.generation !== session.turnGeneration) return;
    while (turn.readyToSend.has(turn.nextSendSeq)) {
      const sendFn = turn.readyToSend.get(turn.nextSendSeq)!;
      turn.readyToSend.delete(turn.nextSendSeq);
      turn.nextSendSeq += 1;
      sendFn();
    }
  }

  private maybeCompleteAudioStream(session: VoiceSession, turn: ActiveTurnState): void {
    if (session.closed || turn.generation !== session.turnGeneration) return;
    if (turn.audioEndSent) return;
    if (!turn.turnFinished) return;
    if (turn.pendingChunks.length > 0 || turn.activeTtsCount > 0 || turn.readyToSend.size > 0) {
      return;
    }

    turn.audioEndSent = true;
    this.sendJson(session, {
      type: "transcript.assistant_done",
      turnGeneration: turn.generation,
      text: turn.accumulatedFullText,
    });
    this.sendJson(session, {
      type: "audio.end",
      turnGeneration: turn.generation,
      totalChunks: turn.nextChunkSeq,
    });

    if (session.activeTurn === turn) {
      session.activeTurn = null;
    }
    if (session.pendingProviderUnbind && !session.delegations.hasActive) {
      session.pendingProviderUnbind = false;
      this.bindThread(session, null);
    }
    if (turn.nextChunkSeq === 0) {
      this.setState(session, "listening");
    }
  }

  private interruptCurrentTurn(
    session: VoiceSession,
    opts?: { silentStateTransition?: boolean },
  ): void {
    session.turnGeneration += 1;
    session.liveChunkSeq = 0;
    session.liveSpeaking = false;
    session.liveAssistantText = "";

    const prevTurn = session.activeTurn;
    session.activeTurn = null;
    if (session.pendingProviderUnbind && !session.delegations.hasActive) {
      session.pendingProviderUnbind = false;
      this.bindThread(session, null);
    }

    if (prevTurn) {
      this.teardownTurnSubscriptions(prevTurn);
      prevTurn.pendingChunks.length = 0;
      prevTurn.readyToSend.clear();
      try {
        prevTurn.abortController.abort(new Error("Interrupted by user"));
      } catch {
        // ignore abort errors
      }
    }

    // In Gemini Live mode, speech barge-in / turn.interrupt MUST ONLY silence voice playback
    // and NEVER kill a background BB agent task (use delegation.cancel / cancel_bb_agent_task instead).
    if (session.effectiveEngine === "cascade" && session.threadId && session.isThreadBusy) {
      session.isThreadBusy = false;
      const tid = session.threadId;
      void this.bb.sdk.threads.stop({ threadId: tid }).catch(() => {
        // Ignore if thread already stopped or idle
      });
    }

    this.sendJson(session, {
      type: "turn.interrupted",
      turnGeneration: session.turnGeneration,
    });

    if (!opts?.silentStateTransition) {
      this.setState(session, "listening");
    }
  }

  private teardownTurnSubscriptions(turn: ActiveTurnState): void {
    if (turn.unsubscribeRealtime) {
      try {
        turn.unsubscribeRealtime();
      } catch {
        // ignore unsubscribe errors
      }
      turn.unsubscribeRealtime = null;
    }
  }

  private bindThread(session: VoiceSession, nextThreadId: string | null): void {
    if (session.threadId === nextThreadId) return;

    if (session.threadId) {
      const prev = this.threadSessionCounts.get(session.threadId) ?? 0;
      if (prev <= 1) {
        this.threadSessionCounts.delete(session.threadId);
      } else {
        this.threadSessionCounts.set(session.threadId, prev - 1);
      }
    }

    session.threadId = nextThreadId;

    if (nextThreadId) {
      this.threadSessionCounts.set(
        nextThreadId,
        (this.threadSessionCounts.get(nextThreadId) ?? 0) + 1,
      );
    }
  }

  private cleanupSession(session: VoiceSession): void {
    if (session.closed) return;
    session.closed = true;
    session.turnGeneration += 1;

    this.teardownGeminiBridge(session, { preserveDelegations: false });

    if (session.activeTurn) {
      this.teardownTurnSubscriptions(session.activeTurn);
      session.activeTurn.pendingChunks.length = 0;
      session.activeTurn.readyToSend.clear();
      try {
        session.activeTurn.abortController.abort(new Error("Session closed"));
      } catch {
        // ignore
      }
      session.activeTurn = null;
    }

    this.bindThread(session, null);
    this.sessions.delete(session.sessionId);
  }

  private setState(session: VoiceSession, state: VoiceSessionState, detail?: string): void {
    session.state = state;
    this.sendJson(session, {
      type: "state",
      state,
      turnGeneration: session.turnGeneration,
      ...(detail ? { detail } : {}),
      threadId: session.threadId,
    });
  }

  private sendJson(session: VoiceSession, payload: ServerWsMessage): void {
    if (session.closed) return;
    try {
      session.socket.send(JSON.stringify(payload));
    } catch {
      // socket might have closed concurrently
    }
  }

  private sendBinary(session: VoiceSession, bytes: Uint8Array): void {
    if (session.closed) return;
    try {
      session.socket.send(bytes);
    } catch {
      // socket might have closed concurrently
    }
  }
}
