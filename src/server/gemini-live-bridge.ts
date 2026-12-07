import type { GeminiLiveThinkingLevel } from "../shared/protocol.js";

export const GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

export function modelSupportsThinkingLevel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return lower.includes("gemini-4") || lower.includes("extended-thinking");
}

export function modelRequiresNonBlockingTools(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return (
    lower.includes("gemini-4") ||
    lower.includes("gemini-3.8") ||
    lower.includes("gemini-3.1") ||
    lower.includes("extended-thinking")
  );
}

export const DEFAULT_GEMINI_SETUP_TIMEOUT_MS = 12_000;
export const DEFAULT_CONTEXT_COMPRESSION_TRIGGER_TOKENS = 24_000;
export const DEFAULT_CONTEXT_COMPRESSION_TARGET_TOKENS = 12_000;

export interface MinimalWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: unknown) => void): void;
  removeEventListener?(type: string, listener: (ev: unknown) => void): void;
}

export type WebSocketFactory = (url: string) => MinimalWebSocket;

export interface GeminiToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiLiveCallbacks {
  onReady: () => void;
  onUserTranscript: (text: string, isFinal: boolean) => void;
  onAssistantDelta: (delta: string) => void;
  onAssistantAudioPcm24: (pcm24Bytes: Uint8Array) => void;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onToolCall: (call: GeminiToolCall) => Promise<Record<string, unknown>>;
  onSessionResumptionUpdate?: (update: { handle?: string; resumable: boolean }) => void;
  onGoAway?: (timeLeft?: string) => void;
  onError: (message: string, fatal: boolean) => void;
  onClose: (code: number, reason: string, wasSetupDone: boolean) => void;
}

export interface GeminiLiveSessionOptions {
  apiKey: string;
  model: string;
  voice: string;
  thinkingLevel?: GeminiLiveThinkingLevel;
  systemPrompt: string;
  threadContextSummary?: string;
  resumptionHandle?: string;
  enableContextCompression?: boolean;
  enableSessionResumption?: boolean;
  compressionTriggerTokens?: number;
  compressionTargetTokens?: number;
  setupTimeoutMs?: number;
  wsFactory?: WebSocketFactory;
}

export function normalizeGeminiModelName(model: string): string {
  const trimmed = model.trim();
  return trimmed.startsWith("models/") ? trimmed : `models/${trimmed}`;
}

export function buildHybridSystemInstruction(
  baseVoicePrompt: string,
  threadContextSummary?: string,
): string {
  const parts = [
    baseVoicePrompt.trim(),
    "You are BB Voice Buddy, operating in Hybrid Gemini Live mode inside the BB agentic IDE as a sharp, senior-level real-time voice partner.",
    "Response quality & depth rules:",
    "- Never give shallow, generic, or surface-level platitudes. Think through trade-offs, edge cases, and concrete next steps before speaking, while keeping delivery crisp and natural for voice.",
    "- Match the user's language and technical depth. Go straight to the core insight instead of repeating the question.",
    "Tool delegation rules:",
    "1. Handle direct discussion, architecture trade-offs, brainstorming, and clear explanations yourself with real substance—even while a background BB agent task is running.",
    "2. Whenever the user asks to inspect or act on their workspace, files, repository, terminal, email, calendar, Jira, Confluence, Mattermost, Grafana, web research, or any BB plugin/MCP tool—or asks for deep multi-file/codebase analysis—call `ask_bb_agent`.",
    "3. Conversational bridges (CRITICAL — never leave the user in dead silence): right before or as you call `ask_bb_agent`, naturally say a brief 1-sentence bridge in the user's language (e.g. \"Да, сейчас посмотрю…\" / \"Секунду, быстро гляну в интернете…\" / \"Sure, let me check that real quick…\"). Keep it warm, varied, and concise.",
    "4. Fast lookups return immediately, while longer tasks automatically return `status: \"running_in_background\"` within ~1 second so you can keep talking live. If you have not just acknowledged starting the task, speak a short natural bridge immediately. NEVER call `ask_bb_agent` again for a request that returned `status: \"running_in_background\"` or `status: \"already_running\"`—you will receive live progress cues and an automatic `[Background BB agent notification]` as soon as it finishes.",
    "5. When you receive a `[Background BB agent progress ...]` cue, speak ONE very brief, casual progress bridge in the user's language (under 10 words, e.g. \"Уже ищу в интернете, секунду…\" / \"Проверяю файлы, почти готово…\" / \"Still checking that, hang on…\"). Never repeat earlier phrasing verbatim and do not ask a new question.",
    "6. Only call `cancel_bb_agent_task` when the user explicitly asks you to stop or cancel the running BB agent task.",
    "7. When summarizing results from `ask_bb_agent`, `get_bb_thread_status`, or a `[Background BB agent notification]`, open with a quick natural handoff (e.g. \"Вот, нашёл —\" / \"Got it —\") and speak naturally and substantively without reading raw code, paths, or markdown syntax aloud.",
  ];

  if (threadContextSummary?.trim()) {
    parts.push(
      `Current BB thread context (for topic awareness only):\n${threadContextSummary.trim()}`,
    );
  }

  return parts.join("\n\n");
}

export function buildGeminiLiveSetupMessage(opts: {
  model: string;
  voice: string;
  thinkingLevel?: GeminiLiveThinkingLevel;
  systemPrompt: string;
  threadContextSummary?: string;
  includeTools?: boolean;
  resumptionHandle?: string;
  enableContextCompression?: boolean;
  enableSessionResumption?: boolean;
  compressionTriggerTokens?: number;
  compressionTargetTokens?: number;
}) {
  const useThinking =
    Boolean(opts.thinkingLevel) && modelSupportsThinkingLevel(opts.model);
  const useNonBlockingTools = modelRequiresNonBlockingTools(opts.model);

  const generationConfig: Record<string, unknown> = {
    responseModalities: ["AUDIO"],
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: opts.voice || "Puck",
        },
      },
    },
  };

  if (useThinking && opts.thinkingLevel) {
    generationConfig.thinkingConfig = {
      thinkingLevel: opts.thinkingLevel,
    };
  }

  const setup: Record<string, unknown> = {
    model: normalizeGeminiModelName(opts.model),
    generationConfig,
    systemInstruction: {
      parts: [
        {
          text: buildHybridSystemInstruction(opts.systemPrompt, opts.threadContextSummary),
        },
      ],
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  };

  if (opts.enableContextCompression !== false) {
    setup.contextWindowCompression = {
      triggerTokens: String(
        opts.compressionTriggerTokens ?? DEFAULT_CONTEXT_COMPRESSION_TRIGGER_TOKENS,
      ),
      slidingWindow: {
        targetTokens: String(
          opts.compressionTargetTokens ?? DEFAULT_CONTEXT_COMPRESSION_TARGET_TOKENS,
        ),
      },
    };
  }

  if (opts.enableSessionResumption !== false) {
    const trimmedHandle = opts.resumptionHandle?.trim();
    setup.sessionResumption = trimmedHandle ? { handle: trimmedHandle } : {};
  }

  if (opts.includeTools !== false) {
    const behaviorField = useNonBlockingTools ? { behavior: "NON_BLOCKING" } : {};
    setup.tools = [
      {
        functionDeclarations: [
          {
            name: "ask_bb_agent",
            description:
              "Delegate a task to the active BB engineering agent (Codex, Claude Code, Antigravity, Kimi, or any connected BB provider) in the workspace thread: code, files, terminal commands, email, calendar, Jira, Confluence, Mattermost, Grafana, web research, and any BB MCP tools. Tasks taking more than a few seconds automatically promote to the background so conversation stays live.",
            ...behaviorField,
            parameters: {
              type: "OBJECT",
              properties: {
                task: {
                  type: "STRING",
                  description: "Clear, actionable task prompt for the BB agent",
                },
                wait_for_result: {
                  type: "BOOLEAN",
                  description:
                    "true (default) to wait briefly for quick lookups before auto-promoting to background; false to immediately run in the background while keeping the voice conversation open",
                },
              },
              required: ["task"],
            },
          },
          {
            name: "get_bb_thread_status",
            description:
              "Check the current status of the bound BB thread and fetch the latest agent output (useful for checking on background tasks).",
            ...behaviorField,
            parameters: {
              type: "OBJECT",
              properties: {},
            },
          },
          {
            name: "cancel_bb_agent_task",
            description:
              "Stop and cancel the currently running or queued BB agent task. Call ONLY when the user explicitly asks to stop or cancel the BB task.",
            ...behaviorField,
            parameters: {
              type: "OBJECT",
              properties: {},
            },
          },
        ],
      },
    ];
  }

  return { setup };
}

async function decodeWsPayloadText(raw: unknown): Promise<string | null> {
  if (typeof raw === "string") return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  if (typeof Blob !== "undefined" && raw instanceof Blob) {
    return await raw.text();
  }
  return null;
}

function defaultWsFactory(url: string): MinimalWebSocket {
  const GlobalWs = globalThis.WebSocket as unknown as new (url: string) => MinimalWebSocket;
  if (typeof GlobalWs !== "function") {
    throw new Error("Global WebSocket is unavailable in this Node runtime (Node 22+ required).");
  }
  return new GlobalWs(url);
}

export class GeminiLiveBridge {
  private ws: MinimalWebSocket | null = null;
  private closed = false;
  private setupDone = false;
  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly callbacks: GeminiLiveCallbacks;
  private readonly opts: GeminiLiveSessionOptions;
  private readonly cancelledToolCallIds = new Set<string>();
  private pendingUserTranscript = "";

  constructor(opts: GeminiLiveSessionOptions, callbacks: GeminiLiveCallbacks) {
    this.opts = opts;
    this.callbacks = callbacks;
  }

  get isReady(): boolean {
    return !this.closed && this.setupDone && this.ws !== null && this.ws.readyState === 1;
  }

  connect(): void {
    const factory = this.opts.wsFactory ?? defaultWsFactory;
    const url = `${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(this.opts.apiKey)}`;
    const ws = factory(url);
    this.ws = ws;

    const setupTimeoutMs = this.opts.setupTimeoutMs ?? DEFAULT_GEMINI_SETUP_TIMEOUT_MS;
    this.clearSetupTimer();
    if (setupTimeoutMs > 0) {
      this.setupTimer = setTimeout(() => {
        if (this.closed || this.setupDone) return;
        const secs = Math.round(setupTimeoutMs / 1000);
        this.callbacks.onError(`Gemini Live handshake timed out (${secs}s).`, true);
        this.close();
      }, setupTimeoutMs);
    }

    ws.addEventListener("open", () => {
      if (this.closed) {
        ws.close(1000, "Closed");
        return;
      }
      const setupPayload = buildGeminiLiveSetupMessage({
        model: this.opts.model,
        voice: this.opts.voice,
        thinkingLevel: this.opts.thinkingLevel,
        systemPrompt: this.opts.systemPrompt,
        threadContextSummary: this.opts.threadContextSummary,
        resumptionHandle: this.opts.resumptionHandle,
        enableContextCompression: this.opts.enableContextCompression,
        enableSessionResumption: this.opts.enableSessionResumption,
        compressionTriggerTokens: this.opts.compressionTriggerTokens,
        compressionTargetTokens: this.opts.compressionTargetTokens,
      });
      this.sendRawJson(setupPayload);
    });

    ws.addEventListener("message", (ev: unknown) => {
      if (this.closed) return;
      const data = (ev as { data?: unknown })?.data;
      void this.handleMessageData(data).catch((err) => {
        this.callbacks.onError(
          `Failed to handle Gemini Live frame: ${err instanceof Error ? err.message : String(err)}`,
          false,
        );
      });
    });

    ws.addEventListener("error", (ev: unknown) => {
      if (this.closed) return;
      const fatal = !this.setupDone;
      if (fatal) {
        this.clearSetupTimer();
      }
      const msg =
        (ev as { message?: string; error?: { message?: string } })?.message ||
        (ev as { error?: { message?: string } })?.error?.message ||
        "WebSocket connection error with Gemini Live API.";
      this.callbacks.onError(msg, fatal);
    });

    ws.addEventListener("close", (ev: unknown) => {
      this.clearSetupTimer();
      const code = typeof (ev as { code?: number })?.code === "number" ? (ev as { code: number }).code : 1006;
      const reason = typeof (ev as { reason?: string })?.reason === "string" ? (ev as { reason: string }).reason : "";
      const wasSetupDone = this.setupDone;
      this.setupDone = false;
      if (this.ws === ws) {
        this.ws = null;
      }
      if (!this.closed) {
        if (!wasSetupDone) {
          this.callbacks.onError(
            `Gemini Live closed before setupComplete (code=${code}${reason ? `: ${reason}` : ""}). Check your Gemini API key and model ID.`,
            true,
          );
        }
        this.callbacks.onClose(code, reason, wasSetupDone);
      }
    });
  }

  sendAudioPcm16(pcm16Bytes: Uint8Array): void {
    if (!this.isReady || pcm16Bytes.byteLength === 0) return;
    this.sendRawJson({
      realtimeInput: {
        audio: {
          mimeType: "audio/pcm;rate=16000",
          data: Buffer.from(
            pcm16Bytes.buffer,
            pcm16Bytes.byteOffset,
            pcm16Bytes.byteLength,
          ).toString("base64"),
        },
      },
    });
  }

  sendAudioStreamEnd(): void {
    if (!this.isReady) return;
    this.sendRawJson({
      realtimeInput: {
        audioStreamEnd: true,
      },
    });
  }

  sendUserText(text: string): void {
    if (!this.isReady || !text.trim()) return;
    this.sendRawJson({
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [{ text: text.trim() }],
          },
        ],
        turnComplete: true,
      },
    });
  }

  injectBackgroundProgressBridge(activityLabel: string, elapsedSeconds: number): void {
    if (!this.isReady || !activityLabel.trim()) return;
    this.sendRawJson({
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [
              {
                text: `[Background BB agent progress (${elapsedSeconds}s): ${activityLabel.trim()}]\nSay ONE very brief, natural conversational bridge in the user's language (under 10 words) reflecting this step so the user doesn't hear dead silence. Vary your wording and do not ask a new question.`,
              },
            ],
          },
        ],
        turnComplete: true,
      },
    });
  }

  injectBackgroundAgentResult(summary: string): void {
    if (!this.isReady || !summary.trim()) return;
    this.sendRawJson({
      clientContent: {
        turns: [
          {
            role: "user",
            parts: [
              {
                text: `[Background BB agent notification: task completed]\n${summary.trim()}\nStart with a brief natural handoff (e.g. "Вот, нашёл —" / "Got it —") and share the outcome clearly in natural spoken language.`,
              },
            ],
          },
        ],
        turnComplete: true,
      },
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.setupDone = false;
    this.clearSetupTimer();
    if (this.ws) {
      try {
        this.ws.close(1000, "Session closed");
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private clearSetupTimer(): void {
    if (this.setupTimer) {
      clearTimeout(this.setupTimer);
      this.setupTimer = null;
    }
  }

  private sendRawJson(payload: unknown): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // ignore send race on closing socket
    }
  }

  private async handleMessageData(raw: unknown): Promise<void> {
    const text = await decodeWsPayloadText(raw);
    if (!text) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    if ("setupComplete" in msg) {
      this.clearSetupTimer();
      this.setupDone = true;
      this.callbacks.onReady();
      return;
    }

    if (msg.sessionResumptionUpdate && typeof msg.sessionResumptionUpdate === "object") {
      const upd = msg.sessionResumptionUpdate as {
        newHandle?: unknown;
        resumable?: unknown;
      };
      const handle =
        typeof upd.newHandle === "string" && upd.newHandle.trim()
          ? upd.newHandle.trim()
          : undefined;
      const resumable = upd.resumable !== false && Boolean(handle);
      this.callbacks.onSessionResumptionUpdate?.({ handle, resumable });
      return;
    }

    if (msg.goAway && typeof msg.goAway === "object") {
      const timeLeft =
        typeof (msg.goAway as { timeLeft?: unknown }).timeLeft === "string"
          ? (msg.goAway as { timeLeft: string }).timeLeft
          : undefined;
      this.callbacks.onGoAway?.(timeLeft);
      return;
    }

    if (msg.toolCallCancellation && typeof msg.toolCallCancellation === "object") {
      const ids = (msg.toolCallCancellation as { ids?: unknown }).ids;
      if (Array.isArray(ids)) {
        for (const id of ids) {
          if (typeof id === "string") {
            this.cancelledToolCallIds.add(id);
          }
        }
      }
      return;
    }

    if (msg.toolCall && typeof msg.toolCall === "object") {
      const calls = (msg.toolCall as { functionCalls?: unknown }).functionCalls;
      if (Array.isArray(calls)) {
        for (const rawCall of calls) {
          const fc = rawCall as { id?: string; name?: string; args?: Record<string, unknown> };
          if (!fc.id || !fc.name) continue;
          const call: GeminiToolCall = {
            id: fc.id,
            name: fc.name,
            args: fc.args && typeof fc.args === "object" ? fc.args : {},
          };
          void this.executeToolCall(call);
        }
      }
      return;
    }

    if (msg.serverContent && typeof msg.serverContent === "object") {
      const sc = msg.serverContent as {
        interrupted?: boolean;
        turnComplete?: boolean;
        inputTranscription?: { text?: string; finished?: boolean };
        outputTranscription?: { text?: string; finished?: boolean };
        modelTurn?: {
          parts?: Array<{
            text?: string;
            inlineData?: { mimeType?: string; data?: string };
          }>;
        };
      };

      if (sc.interrupted) {
        this.flushPendingUserTranscript();
        this.callbacks.onInterrupted();
        return;
      }

      if (sc.inputTranscription?.text) {
        this.pendingUserTranscript += sc.inputTranscription.text;
        if (sc.inputTranscription.finished) {
          this.flushPendingUserTranscript();
        }
      }

      if (sc.outputTranscription?.text) {
        this.flushPendingUserTranscript();
        this.callbacks.onAssistantDelta(sc.outputTranscription.text);
      }

      if (Array.isArray(sc.modelTurn?.parts)) {
        this.flushPendingUserTranscript();
        for (const part of sc.modelTurn.parts) {
          if (
            part.inlineData?.data &&
            typeof part.inlineData.mimeType === "string" &&
            part.inlineData.mimeType.toLowerCase().startsWith("audio/pcm")
          ) {
            const bytes = new Uint8Array(Buffer.from(part.inlineData.data, "base64"));
            if (bytes.byteLength > 0) {
              this.callbacks.onAssistantAudioPcm24(bytes);
            }
          }
        }
      }

      if (sc.turnComplete) {
        this.flushPendingUserTranscript();
        this.callbacks.onTurnComplete();
      }
    }
  }

  private flushPendingUserTranscript(): void {
    const clean = this.pendingUserTranscript.trim();
    if (!clean) return;
    this.pendingUserTranscript = "";
    this.callbacks.onUserTranscript(clean, true);
  }

  private async executeToolCall(call: GeminiToolCall): Promise<void> {
    let output: Record<string, unknown>;
    try {
      output = await this.callbacks.onToolCall(call);
    } catch (err) {
      output = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (this.closed || this.cancelledToolCallIds.has(call.id)) {
      this.cancelledToolCallIds.delete(call.id);
      return;
    }

    const usesNonBlocking = modelRequiresNonBlockingTools(this.opts.model);
    const scheduling =
      usesNonBlocking
        ? output.status === "already_running"
          ? "SILENT"
          : "WHEN_IDLE"
        : undefined;

    this.sendRawJson({
      toolResponse: {
        functionResponses: [
          {
            id: call.id,
            name: call.name,
            ...(scheduling ? { scheduling } : {}),
            response: { output },
          },
        ],
      },
    });
  }
}

export async function probeGeminiLiveHandshake(opts: {
  apiKey: string;
  model: string;
  voice: string;
  thinkingLevel?: GeminiLiveThinkingLevel;
  timeoutMs?: number;
  wsFactory?: WebSocketFactory;
}): Promise<{
  model: string;
  voice: string;
  thinkingLevel?: GeminiLiveThinkingLevel;
  handshakeMs: number;
}> {
  if (!opts.apiKey) {
    throw new Error("Gemini API key (AI Studio) is not configured.");
  }

  const startedAt = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_GEMINI_SETUP_TIMEOUT_MS;
  const effectiveThinking =
    opts.thinkingLevel && modelSupportsThinkingLevel(opts.model) ? opts.thinkingLevel : undefined;

  return await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      bridge.close();
      reject(new Error(`Gemini Live connection timed out after ${timeoutMs} ms.`));
    }, timeoutMs);

    const bridge = new GeminiLiveBridge(
      {
        apiKey: opts.apiKey,
        model: opts.model,
        voice: opts.voice,
        thinkingLevel: effectiveThinking,
        systemPrompt: "Handshake test.",
        setupTimeoutMs: timeoutMs,
        wsFactory: opts.wsFactory,
      },
      {
        onReady: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const handshakeMs = Date.now() - startedAt;
          bridge.close();
          resolve({
            model: opts.model,
            voice: opts.voice,
            ...(effectiveThinking ? { thinkingLevel: effectiveThinking } : {}),
            handshakeMs,
          });
        },
        onUserTranscript: () => {},
        onAssistantDelta: () => {},
        onAssistantAudioPcm24: () => {},
        onTurnComplete: () => {},
        onInterrupted: () => {},
        onToolCall: async () => ({ ok: true }),
        onError: (message, fatal) => {
          if (!fatal || settled) return;
          settled = true;
          clearTimeout(timer);
          bridge.close();
          reject(new Error(message));
        },
        onClose: (code, reason) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(
            new Error(
              `Gemini Live closed the connection (code=${code}${reason ? `: ${reason}` : ""}).`,
            ),
          );
        },
      },
    );

    try {
      bridge.connect();
    } catch (err) {
      settled = true;
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
