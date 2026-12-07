import { describe, expect, it } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import {
  GeminiLiveBridge,
  buildGeminiLiveSetupMessage,
  type MinimalWebSocket,
} from "../../src/server/gemini-live-bridge.js";
import { normalizeSettings } from "../../src/server/settings.js";
import {
  VoiceOrchestrator,
  computeTaskJaccard,
  isDuplicateDelegation,
  resolveInitialVoiceSelection,
} from "../../src/server/voice-orchestrator.js";
import {
  decodeServerAudioFrame,
  encodeClientAudioFrame,
  type ServerWsMessage,
} from "../../src/shared/protocol.js";

class FakeUpstreamWebSocket implements MinimalWebSocket {
  readyState = 0;
  readonly sent: string[] = [];
  readonly url: string;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = 3;
    this.emit("close", { code, reason });
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  triggerServerJson(obj: unknown): void {
    this.emit("message", { data: JSON.stringify(obj) });
  }
}

async function flush(ticks = 8): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

function parseJsonMsgs(sent: ReadonlyArray<string | Uint8Array>): ServerWsMessage[] {
  return sent
    .filter((m): m is string => typeof m === "string")
    .map((s) => JSON.parse(s) as ServerWsMessage);
}

describe("server/gemini-live hybrid engine & DelegationCoordinator", () => {
  it("computes normalized Jaccard similarity and detects duplicate delegation tasks", () => {
    expect(
      isDuplicateDelegation(
        "Check my calendar for tomorrow!",
        "check my calendar for tomorrow",
      ),
    ).toBe(true);
    expect(
      computeTaskJaccard(
        "Check my calendar for tomorrow morning",
        "Check my calendar for tomorrow",
      ),
    ).toBeGreaterThanOrEqual(0.72);
    expect(
      isDuplicateDelegation(
        "Check my calendar for tomorrow",
        "Run unit tests and check git status",
      ),
    ).toBe(false);
  });

  it("streams 16kHz PCM up, 24kHz PCM down, handles native barge-in, and returns fast ask_bb_agent inline", async () => {
    let upstream: FakeUpstreamWebSocket | null = null;

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        threads: {
          send: async () => ({ delivery: "started" }),
          stop: async () => ({ ok: true }),
          output: async () => ({ output: "Previous thread context" }),
          get: async () => makeThreadResponse({ id: "th_hybrid_1", status: "idle" }),
          events: { list: async () => [] },
        },
        subscribe: () => () => {},
      },
    });

    const settings = normalizeSettings({
      voiceEngine: "gemini-live",
      geminiApiKey: "AIza-fake-gemini-key",
      geminiLiveVoice: "Puck",
    });
    expect(settings.geminiLiveModel).toBe("gemini-4-live");
    expect(settings.geminiLiveThinkingLevel).toBe("MINIMAL");

    const orchestrator = new VoiceOrchestrator(bb, async () => settings, {
      geminiWsFactory: (url) => {
        upstream = new FakeUpstreamWebSocket(url);
        return upstream;
      },
      fastDelegationWindowMs: 250,
    });

    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });
    bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
      orchestrator.onThreadIdle(thread.id, lastAssistantText);
    });

    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_hybrid_1" },
        clientLocale: "en-US",
      }),
    );
    await flush();

    expect(upstream).not.toBeNull();
    expect(upstream!.url).toContain("BidiGenerateContent");

    upstream!.triggerOpen();
    expect(upstream!.sent).toHaveLength(1);
    const setupMsg = JSON.parse(upstream!.sent[0]!) as {
      setup: {
        model: string;
        tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
        contextWindowCompression?: { triggerTokens?: string; slidingWindow?: { targetTokens?: string } };
        sessionResumption?: Record<string, unknown>;
      };
    };
    const toolNames = setupMsg.setup.tools[0]!.functionDeclarations.map((d) => d.name);
    expect(toolNames).toContain("ask_bb_agent");
    expect(toolNames).toContain("get_bb_thread_status");
    expect(toolNames).toContain("cancel_bb_agent_task");
    expect(setupMsg.setup.contextWindowCompression?.triggerTokens).toBe("24000");
    expect(setupMsg.setup.contextWindowCompression?.slidingWindow?.targetTokens).toBe("12000");
    expect(setupMsg.setup.sessionResumption).toEqual({});

    upstream!.triggerServerJson({ setupComplete: {} });
    await flush();

    // Client streams live 16kHz PCM16 frame -> forwarded to Gemini realtimeInput
    const rawPcm16 = new Uint8Array(3200);
    await clientSocket.receive(encodeClientAudioFrame(1, rawPcm16, { liveStream: true }));
    await flush();
    expect(
      upstream!.sent.some((s) => s.includes("realtimeInput") && s.includes("audio/pcm;rate=16000")),
    ).toBe(true);

    // Gemini responds with 24kHz PCM audio + outputTranscription (BBVB frame magic)
    const fakePcm24 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    upstream!.triggerServerJson({
      serverContent: {
        outputTranscription: { text: "One second, checking with the BB agent." },
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from(fakePcm24).toString("base64"),
              },
            },
          ],
        },
      },
    });
    await flush();

    const binaryFrames = clientSocket.sent.filter((m): m is Uint8Array => m instanceof Uint8Array);
    expect(binaryFrames).toHaveLength(1);
    expect(String.fromCharCode(...binaryFrames[0]!.subarray(0, 4))).toBe("BBVB");
    const decoded = decodeServerAudioFrame(binaryFrames[0]!);
    expect(decoded).not.toBeNull();
    expect(decoded!.codec).toBe("pcm24");

    // Fast ask_bb_agent finishes inside fast window -> returns status="completed" inline
    upstream!.triggerServerJson({
      toolCall: {
        functionCalls: [
          {
            id: "call_fast_1",
            name: "ask_bb_agent",
            args: { task: "Check git status", wait_for_result: true },
          },
        ],
      },
    });
    await flush();

    const sendCalls = harness.inspection.sdk.callsTo("threads.send");
    expect(sendCalls).toHaveLength(1);
    expect((sendCalls[0]![0] as { mode: string }).mode).toBe("queue-if-active");

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_hybrid_1" }),
      lastAssistantText: "Working tree is clean on main.",
    });
    await flush();

    const toolRespRaw = upstream!.sent.find((s) => s.includes("call_fast_1"));
    expect(toolRespRaw).toBeDefined();
    expect(toolRespRaw).toContain('"status":"completed"');
    expect(toolRespRaw).toContain("Working tree is clean on main.");

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });

  it("auto-promotes slow ask_bb_agent (>fastWindow) to background, survives turn.interrupt, deduplicates 3x calls, queues distinct 2nd task, and injects politely after turnComplete", async () => {
    let upstream: FakeUpstreamWebSocket | null = null;
    let subscribeCb: ((ev: { changes: string[]; metadata?: Record<string, unknown> }) => void) | null = null;
    const threadEvents: Array<Record<string, unknown>> = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        threads: {
          send: async () => ({ delivery: "started" }),
          stop: async () => ({ ok: true }),
          output: async () => ({ output: "" }),
          get: async () => makeThreadResponse({ id: "th_slow_1", status: "running" }),
          events: {
            list: async ({ afterSeq }: { afterSeq?: string }) => {
              const minSeq = Number(afterSeq ?? "0");
              return threadEvents.filter((e) => (e.seq as number) > minSeq);
            },
          },
        },
        subscribe: ({ callback }: { callback: typeof subscribeCb }) => {
          subscribeCb = callback;
          return () => {
            subscribeCb = null;
          };
        },
      },
    });

    const settings = normalizeSettings({
      voiceEngine: "gemini-live",
      geminiApiKey: "AIza-fake-key",
    });

    const orchestrator = new VoiceOrchestrator(bb, async () => settings, {
      geminiWsFactory: (url) => {
        upstream = new FakeUpstreamWebSocket(url);
        return upstream;
      },
      fastDelegationWindowMs: 40,
      announcementFallbackMs: 2_000,
    });

    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });
    bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
      orchestrator.onThreadIdle(thread.id, lastAssistantText);
    });

    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_slow_1" },
      }),
    );
    await flush();
    upstream!.triggerOpen();
    upstream!.triggerServerJson({ setupComplete: {} });
    await flush();

    // 1. Slow task #1 -> auto-promotes to background after 40ms
    upstream!.triggerServerJson({
      toolCall: {
        functionCalls: [
          {
            id: "call_cal_1",
            name: "ask_bb_agent",
            args: { task: "Check my calendar for tomorrow" },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 80));

    const bgResp = upstream!.sent.find((s) => s.includes("call_cal_1"));
    expect(bgResp).toBeDefined();
    expect(bgResp).toContain('"status":"running_in_background"');
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);

    // 2. Live tool activity updates delegation.status pill without setting VoiceOrb to tool_use
    threadEvents.push({
      id: "e1",
      scope: "thread",
      threadId: "th_slow_1",
      seq: 1,
      createdAt: Date.now(),
      type: "item/started",
      data: { item: { type: "mcpToolCall", toolName: "ktalk_list_events" } },
    });
    subscribeCb?.({ changes: ["events-appended"] });
    await flush();

    const msgsAfterTool = parseJsonMsgs(clientSocket.sent);
    expect(
      msgsAfterTool.some(
        (m) =>
          m.type === "delegation.status" &&
          m.active &&
          m.toolLabel === "MCP: ktalk_list_events",
      ),
    ).toBe(true);
    expect(msgsAfterTool.some((m) => m.type === "state" && m.state === "tool_use")).toBe(false);

    // 3. Rapid duplicate calls (2nd & 3rd) MUST be deduplicated -> still only 1 threads.send!
    upstream!.triggerServerJson({
      toolCall: {
        functionCalls: [
          {
            id: "call_cal_2",
            name: "ask_bb_agent",
            args: { task: "Check my calendar for tomorrow!" },
          },
          {
            id: "call_cal_3",
            name: "ask_bb_agent",
            args: { task: "check calendar for tomorrow" },
          },
        ],
      },
    });
    await flush();

    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);
    const dupResp2 = upstream!.sent.find((s) => s.includes("call_cal_2"));
    const dupResp3 = upstream!.sent.find((s) => s.includes("call_cal_3"));
    expect(dupResp2).toContain('"status":"already_running"');
    expect(dupResp3).toContain('"status":"already_running"');

    // 4. User speaks / triggers turn.interrupt in Gemini Live -> MUST NOT call threads.stop!
    await clientSocket.receive(JSON.stringify({ type: "turn.interrupt", reason: "barge_in" }));
    await flush();
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);

    // 5. Distinct 2nd task queues cleanly via mode="queue-if-active"
    upstream!.triggerServerJson({
      toolCall: {
        functionCalls: [
          {
            id: "call_tests_1",
            name: "ask_bb_agent",
            args: { task: "Run the vitest unit test suite" },
          },
        ],
      },
    });
    await flush();
    expect(harness.inspection.sdk.callsTo("threads.send")).toHaveLength(2);
    const secondSendArgs = harness.inspection.sdk.callsTo("threads.send")[1]![0] as { mode: string };
    expect(secondSendArgs.mode).toBe("queue-if-active");

    // 6. Polite completion injection: Gemini is speaking -> result waits until turnComplete!
    upstream!.triggerServerJson({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from(new Uint8Array([1, 2, 3, 4])).toString("base64"),
              },
            },
          ],
        },
      },
    });
    await flush();

    // Task #1 completes while Gemini is mid-sentence
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_slow_1" }),
      lastAssistantText: "You have two meetings tomorrow at 10am and 2pm.",
    });
    await flush();

    // Must NOT have interrupted Gemini mid-sentence!
    expect(
      upstream!.sent.some(
        (s) => s.includes("clientContent") && s.includes("Background BB agent notification"),
      ),
    ).toBe(false);

    // Now Gemini finishes its sentence -> announcement is injected politely!
    upstream!.triggerServerJson({ serverContent: { turnComplete: true } });
    await flush();

    expect(
      upstream!.sent.some(
        (s) =>
          s.includes("clientContent") &&
          s.includes("Background BB agent notification") &&
          s.includes("two meetings tomorrow"),
      ),
    ).toBe(true);

    // 7. Explicit delegation.cancel stops task #2 and calls threads.stop
    await clientSocket.receive(JSON.stringify({ type: "delegation.cancel" }));
    await flush();
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(1);
    const msgsAfterCancel = parseJsonMsgs(clientSocket.sent);
    const lastDelegationMsg = [...msgsAfterCancel]
      .reverse()
      .find((m) => m.type === "delegation.status");
    expect(lastDelegationMsg?.type === "delegation.status" && lastDelegationMsg.active).toBe(false);

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });

  it("reconnects Gemini Live once transparently on unexpected close after setupComplete", async () => {
    const sockets: FakeUpstreamWebSocket[] = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        threads: {
          output: async () => ({ output: "Context" }),
        },
      },
    });

    const settings = normalizeSettings({
      voiceEngine: "gemini-live",
      geminiApiKey: "AIza-fake-key",
    });

    const orchestrator = new VoiceOrchestrator(bb, async () => settings, {
      geminiWsFactory: (url) => {
        const ws = new FakeUpstreamWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });

    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_rollover" },
      }),
    );
    await flush();

    expect(sockets).toHaveLength(1);
    sockets[0]!.triggerOpen();
    sockets[0]!.triggerServerJson({ setupComplete: {} });
    await flush();

    // Unexpected upstream close (e.g. 15-min Gemini Live session window)
    sockets[0]!.close(1006, "Session rollover");
    await flush(12);

    // Orchestrator automatically opened a 2nd socket!
    expect(sockets).toHaveLength(2);
    sockets[1]!.triggerOpen();
    sockets[1]!.triggerServerJson({ setupComplete: {} });
    await flush();

    const jsonMsgs = parseJsonMsgs(clientSocket.sent);
    expect(
      jsonMsgs.some(
        (m) => m.type === "session.ready" && m.fallbackNotice?.includes("Reconnected live voice stream"),
      ),
    ).toBe(true);

    expect(typeof GeminiLiveBridge).toBe("function");

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });

  it("saves sessionResumptionUpdate handle, rolls over seamlessly after goAway on turnComplete, and forwards handle in next setup", async () => {
    const sockets: FakeUpstreamWebSocket[] = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        threads: {
          output: async () => ({ output: "Context" }),
        },
      },
    });

    const settings = normalizeSettings({
      voiceEngine: "gemini-live",
      geminiApiKey: "AIza-fake-key",
    });

    const orchestrator = new VoiceOrchestrator(bb, async () => settings, {
      geminiWsFactory: (url) => {
        const ws = new FakeUpstreamWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });

    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_resume" },
      }),
    );
    await flush();

    expect(sockets).toHaveLength(1);
    sockets[0]!.triggerOpen();
    sockets[0]!.triggerServerJson({ setupComplete: {} });
    await flush();

    // Server delivers a fresh resumption handle
    sockets[0]!.triggerServerJson({
      sessionResumptionUpdate: { newHandle: "resume-handle-abc123", resumable: true },
    });
    await flush();

    // Assistant starts speaking
    sockets[0]!.triggerServerJson({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from(new Uint8Array([1, 2, 3, 4])).toString("base64"),
              },
            },
          ],
        },
      },
    });
    await flush();

    // Google sends goAway mid-sentence -> MUST wait for turnComplete so we don't cut off speech!
    sockets[0]!.triggerServerJson({ goAway: { timeLeft: "55s" } });
    await flush();
    expect(sockets).toHaveLength(1);

    // Assistant finishes sentence -> proactive rollover opens socket #2 with saved handle!
    sockets[0]!.triggerServerJson({ serverContent: { turnComplete: true } });
    await flush(12);

    expect(sockets).toHaveLength(2);
    sockets[1]!.triggerOpen();
    const secondSetup = JSON.parse(sockets[1]!.sent[0]!) as {
      setup: { sessionResumption?: { handle?: string } };
    };
    expect(secondSetup.setup.sessionResumption?.handle).toBe("resume-handle-abc123");

    sockets[1]!.triggerServerJson({ setupComplete: {} });
    await flush();

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });

  it("includes thinkingConfig.thinkingLevel and NON_BLOCKING tool behavior for gemini-4-live, and omits thinkingConfig for legacy 2.5 flash", () => {
    const g4 = buildGeminiLiveSetupMessage({
      model: "gemini-4-live",
      voice: "Charon",
      thinkingLevel: "HIGH",
      systemPrompt: "Be sharp.",
    });
    const g4Gen = g4.setup.generationConfig as Record<string, unknown>;
    expect(g4Gen.thinkingConfig).toEqual({ thinkingLevel: "HIGH" });
    const g4Tools = g4.setup.tools as Array<{ functionDeclarations: Array<{ behavior?: string }> }>;
    expect(g4Tools[0]!.functionDeclarations[0]!.behavior).toBe("NON_BLOCKING");

    const g38 = buildGeminiLiveSetupMessage({
      model: "gemini-3.8-live",
      voice: "Charon",
      thinkingLevel: "MEDIUM",
      systemPrompt: "Be sharp.",
    });
    const g38Gen = g38.setup.generationConfig as Record<string, unknown>;
    expect(g38Gen.thinkingConfig).toBeUndefined();
    const g38Tools = g38.setup.tools as Array<{
      functionDeclarations: Array<{ behavior?: string }>;
    }>;
    expect(g38Tools[0]!.functionDeclarations[0]!.behavior).toBe("NON_BLOCKING");

    const legacy = buildGeminiLiveSetupMessage({
      model: "gemini-2.5-flash-native-audio-preview-12-2025",
      voice: "Puck",
      thinkingLevel: "HIGH",
      systemPrompt: "Be sharp.",
    });
    const legacyGen = legacy.setup.generationConfig as Record<string, unknown>;
    expect(legacyGen.thinkingConfig).toBeUndefined();
    const legacyTools = legacy.setup.tools as Array<{
      functionDeclarations: Array<{ behavior?: string }>;
    }>;
    expect(legacyTools[0]!.functionDeclarations[0]!.behavior).toBeUndefined();
  });

  it("streams 16kHz PCM16 using canonical realtimeInput.audio (required by Gemini 4 Live)", async () => {
    let ws: FakeUpstreamWebSocket | null = null;
    const bridge = new GeminiLiveBridge(
      {
        apiKey: "fake",
        model: "gemini-4-live",
        voice: "Charon",
        thinkingLevel: "MEDIUM",
        systemPrompt: "Test",
        wsFactory: (url) => {
          ws = new FakeUpstreamWebSocket(url);
          return ws;
        },
      },
      {
        onReady: () => {},
        onUserTranscript: () => {},
        onAssistantDelta: () => {},
        onAssistantAudioPcm24: () => {},
        onTurnComplete: () => {},
        onInterrupted: () => {},
        onToolCall: async () => ({ ok: true }),
        onError: () => {},
        onClose: () => {},
      },
    );
    bridge.connect();
    ws!.triggerOpen();
    ws!.triggerServerJson({ setupComplete: {} });
    await flush();
    bridge.sendAudioPcm16(new Uint8Array([1, 2, 3, 4]));
    const frame = JSON.parse(ws!.sent[1]!) as {
      realtimeInput?: { audio?: { mimeType?: string; data?: string }; mediaChunks?: unknown };
    };
    expect(frame.realtimeInput?.audio?.mimeType).toBe("audio/pcm;rate=16000");
    expect(frame.realtimeInput?.audio?.data).toBe(Buffer.from([1, 2, 3, 4]).toString("base64"));
    expect(frame.realtimeInput?.mediaChunks).toBeUndefined();
    bridge.close();
  });

  it("emits throttled conversational progress bridges during long background delegations and respects speaking/cap guards", async () => {
    let upstream: FakeUpstreamWebSocket | null = null;
    let subscribeCb: ((ev: { changes: string[]; metadata?: Record<string, unknown> }) => void) | null = null;
    const threadEvents: Array<Record<string, unknown>> = [];

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        threads: {
          send: async () => ({ delivery: "started" }),
          stop: async () => ({ ok: true }),
          output: async () => ({ output: "" }),
          get: async () => makeThreadResponse({ id: "th_bridge_1", status: "running" }),
          events: {
            list: async ({ afterSeq }: { afterSeq?: string }) => {
              const minSeq = Number(afterSeq ?? "0");
              return threadEvents.filter((e) => (e.seq as number) > minSeq);
            },
          },
        },
        subscribe: ({ callback }: { callback: typeof subscribeCb }) => {
          subscribeCb = callback;
          return () => {
            subscribeCb = null;
          };
        },
      },
    });

    const settings = normalizeSettings({
      voiceEngine: "gemini-live",
      geminiApiKey: "AIza-fake-key",
      geminiLiveModel: "gemini-4-live",
      geminiLiveThinkingLevel: "MEDIUM",
    });

    const orchestrator = new VoiceOrchestrator(bb, async () => settings, {
      geminiWsFactory: (url) => {
        upstream = new FakeUpstreamWebSocket(url);
        return upstream;
      },
      fastDelegationWindowMs: 25,
      progressBridgeInitialDelayMs: 35,
      progressBridgeMinIntervalMs: 55,
      progressBridgeFallbackMs: 5_000,
    });

    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });

    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_bridge_1" },
      }),
    );
    await flush();
    upstream!.triggerOpen();
    upstream!.triggerServerJson({ setupComplete: {} });
    await flush();

    // Start background delegation
    upstream!.triggerServerJson({
      toolCall: {
        functionCalls: [
          {
            id: "call_web_1",
            name: "ask_bb_agent",
            args: { task: "Search the web for latest Node.js LTS" },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 55));

    // Verify NON_BLOCKING toolResponse carries scheduling: "WHEN_IDLE"
    const bgResp = upstream!.sent.find((s) => s.includes("call_web_1"));
    expect(bgResp).toBeDefined();
    expect(bgResp).toContain('"scheduling":"WHEN_IDLE"');

    // Emit live tool activity after initial delay -> triggers first progress bridge!
    threadEvents.push({
      id: "e1",
      scope: "thread",
      threadId: "th_bridge_1",
      seq: 1,
      createdAt: Date.now(),
      type: "item/started",
      data: { item: { type: "webSearch" } },
    });
    subscribeCb?.({ changes: ["events-appended"] });
    await flush();

    const isProgressBridgeMsg = (s: string) =>
      s.includes("clientContent") && s.includes("Background BB agent progress");

    const bridgesAfter1 = upstream!.sent.filter(isProgressBridgeMsg);
    expect(bridgesAfter1).toHaveLength(1);
    expect(bridgesAfter1[0]).toContain("Searching the web");

    // Emit another tool immediately inside cooldown -> throttled (no spam)
    threadEvents.push({
      id: "e2",
      scope: "thread",
      threadId: "th_bridge_1",
      seq: 2,
      createdAt: Date.now(),
      type: "item/started",
      data: { item: { type: "webFetch" } },
    });
    subscribeCb?.({ changes: ["events-appended"] });
    await flush();

    expect(upstream!.sent.filter(isProgressBridgeMsg)).toHaveLength(1);

    // Wait past cooldown, then simulate Gemini currently speaking -> must NOT interrupt!
    await new Promise((r) => setTimeout(r, 65));
    upstream!.triggerServerJson({
      serverContent: {
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: Buffer.from(new Uint8Array([1, 2, 3, 4])).toString("base64"),
              },
            },
          ],
        },
      },
    });
    await flush();
    threadEvents.push({
      id: "e3",
      scope: "thread",
      threadId: "th_bridge_1",
      seq: 3,
      createdAt: Date.now(),
      type: "item/started",
      data: { item: { type: "fileChange" } },
    });
    subscribeCb?.({ changes: ["events-appended"] });
    await flush();

    expect(upstream!.sent.filter(isProgressBridgeMsg)).toHaveLength(1);

    // Finish Gemini speech, then emit new tool -> second progress bridge fires
    upstream!.triggerServerJson({ serverContent: { turnComplete: true } });
    await flush();
    threadEvents.push({
      id: "e4",
      scope: "thread",
      threadId: "th_bridge_1",
      seq: 4,
      createdAt: Date.now(),
      type: "item/started",
      data: { item: { type: "commandExecution", command: "npm test" } },
    });
    subscribeCb?.({ changes: ["events-appended"] });
    await flush();

    const bridgesAfter2 = upstream!.sent.filter(isProgressBridgeMsg);
    expect(bridgesAfter2).toHaveLength(2);
    expect(bridgesAfter2[1]).toContain("Command: npm test");

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });

  it("applies per-instance default BB Agent settings on new-thread sessions while preserving existing thread providers", async () => {
    const ilyaSettings = normalizeSettings({
      voiceEngine: "cascade",
      defaultAgentProviderId: "codex",
      defaultAgentModel: "gpt-5.4",
      defaultAgentReasoningLevel: "high",
    });

    // 1. New voice thread opened from Sidebar Footer (composer defaulted to kimi) -> uses saved Codex + high!
    const newThreadSel = resolveInitialVoiceSelection(
      { kind: "new-thread", projectId: "proj_1" },
      { projectId: "proj_1", providerId: "kimi", model: "kimi-k2", reasoningLevel: "medium" },
      ilyaSettings,
    );
    expect(newThreadSel).toMatchObject({
      projectId: "proj_1",
      providerId: "codex",
      model: "gpt-5.4",
      reasoningLevel: "high",
    });

    // 2. Existing thread already running Kimi -> preserves Kimi instead of overriding
    const existingThreadSel = resolveInitialVoiceSelection(
      { kind: "thread", threadId: "th_kimi_1" },
      { providerId: "kimi", model: "kimi-k2", reasoningLevel: "low" },
      ilyaSettings,
    );
    expect(existingThreadSel).toMatchObject({
      providerId: "kimi",
      model: "kimi-k2",
      reasoningLevel: "low",
    });

    // 3. Orchestrator session.ready echoes resolved defaultAgent selection to the overlay
    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
    });
    const orchestrator = new VoiceOrchestrator(bb, async () => ilyaSettings);
    bb.http.experimental_websocket("/ws", () => orchestrator.createWebSocketHandlers(), {
      auth: "local",
    });
    const clientSocket = await harness.behavior.experimental_openWebSocket("/ws");
    await clientSocket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "new-thread", projectId: "proj_1" },
        selection: { projectId: "proj_1" },
      }),
    );
    await flush();

    const readyMsg = parseJsonMsgs(clientSocket.sent).find((m) => m.type === "session.ready");
    expect(readyMsg?.type === "session.ready" && readyMsg.effectiveSelection).toMatchObject({
      projectId: "proj_1",
      providerId: "codex",
      model: "gpt-5.4",
      reasoningLevel: "high",
    });

    await clientSocket.close();
    orchestrator.dispose();
    await harness.lifecycle.dispose();
  });
});
