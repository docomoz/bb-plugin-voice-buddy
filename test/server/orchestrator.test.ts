import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../../server.js";
import { wrapPcm16AsWav } from "../../src/server/audio/wav.js";
import {
  decodeServerAudioFrame,
  encodeClientAudioFrame,
  type ServerWsMessage,
} from "../../src/shared/protocol.js";

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

async function flushMicrotasks(ticks = 8): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

function parseSentMessages(sent: ReadonlyArray<string | Uint8Array>) {
  const json: ServerWsMessage[] = [];
  const binary: Uint8Array[] = [];
  for (const item of sent) {
    if (typeof item === "string") {
      json.push(JSON.parse(item) as ServerWsMessage);
    } else {
      binary.push(item);
    }
  }
  return { json, binary };
}

describe("server/voice-orchestrator (fake plugin host)", () => {
  it("handles full new-thread voice loop, KV preferences, agent-only instructions, subagent filtering, and Yandex binary TTS (BBVB)", async () => {
    let subscribeCb: ((ev: { changes: string[]; metadata?: Record<string, unknown> }) => void) | null = null;
    const queuedEvents: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (input) => {
      expect(String(input)).toContain("tts.api.cloud.yandex.net");
      return new Response(
        JSON.stringify({
          result: { audioChunk: { data: Buffer.from(new Uint8Array(640)).toString("base64") } },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        system: {
          transcribeVoice: async () => ({ text: "Проверь статус сборки" }),
        },
        projects: {
          list: async () => [{ id: "proj_1", name: "Demo" }],
        },
        threads: {
          spawn: async () => makeThreadResponse({ id: "th_voice_1", projectId: "proj_1" }),
          stop: async () => ({ ok: true }),
          events: {
            list: async ({ afterSeq }: { afterSeq?: string }) => {
              const minSeq = Number(afterSeq ?? "0");
              return queuedEvents.filter((e) => (e.seq as number) > minSeq);
            },
          },
          output: async () => ({ output: "" }),
        },
        subscribe: ({ callback }: { callback: typeof subscribeCb }) => {
          subscribeCb = callback;
          return () => {
            subscribeCb = null;
          };
        },
      },
    });

    await plugin(bb);

    // Save secret key via setSecretKey RPC (never returned in payload!)
    const keyRes = (await harness.behavior.callRpc("setSecretKey", {
      key: "yandexApiKey",
      value: "ya-key-secret-value",
    })) as Record<string, unknown>;
    expect(JSON.stringify(keyRes)).not.toContain("ya-key-secret-value");
    expect((keyRes.keys as Record<string, boolean>).yandexApiKey).toBe(true);

    // Update non-secret preferences via updatePreferences RPC (stored in bb.storage.kv)
    const updated = (await harness.behavior.callRpc("updatePreferences", {
      voicePreset: "studio-cascade",
      sttProvider: "bb-builtin",
      ttsProvider: "yandex",
    })) as Record<string, unknown>;
    expect(updated.effectiveTts).toBe("yandex");

    // Secrets must NEVER leak via getConfigStatus RPC or CLI
    const status = (await harness.behavior.callRpc("getConfigStatus", {})) as Record<string, unknown>;
    expect(JSON.stringify(status)).not.toContain("ya-key-secret-value");
    expect((status.keys as Record<string, boolean>).yandexApiKey).toBe(true);
    expect(status.wsPath).toBe("/api/v1/plugins/voice-buddy/http/ws");

    // CLI status and config check
    const cliRes = await harness.behavior.runCli(["status", "--json"]);
    expect(cliRes.exitCode).toBe(0);
    expect(cliRes.stdout).not.toContain("ya-key-secret-value");

    const cliCfg = await harness.behavior.runCli(["config", "show", "--json"]);
    expect(cliCfg.exitCode).toBe(0);
    expect(cliCfg.stdout).toContain('"ttsProvider": "yandex"');
    expect(cliCfg.stdout).not.toContain("ya-key-secret-value");

    // Open WebSocket session
    const socket = await harness.behavior.experimental_openWebSocket("/ws");
    await socket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "new-thread", projectId: "proj_1" },
        selection: { providerId: "codex", model: "gpt-5" },
      }),
    );
    await flushMicrotasks();

    // Send 500ms WAV utterance
    const wav = wrapPcm16AsWav(new Uint8Array(16000), 16000, 1);
    await socket.receive(encodeClientAudioFrame(1, wav));
    await flushMicrotasks();

    // Verify threads.spawn received agent-only voice instruction + user transcript
    const spawnCalls = harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawnCalls).toHaveLength(1);
    const spawnArgs = spawnCalls[0]![0] as {
      input: Array<{ type: string; text: string; visibility?: string }>;
    };
    expect(spawnArgs.input).toHaveLength(2);
    expect(spawnArgs.input[0]!.visibility).toBe("agent-only");
    expect(spawnArgs.input[1]!.text).toBe("Проверь статус сборки");
    expect(spawnArgs.input[1]!.visibility).toBeUndefined();

    // contributeInstructions active for th_voice_1 and null for unrelated threads
    const instrProvider = harness.inspection.registrations.instructionProvider;
    expect(instrProvider).not.toBeNull();
    expect(instrProvider!({ threadId: "th_voice_1", projectId: "proj_1" })).toMatch(/voice/i);
    expect(instrProvider!({ threadId: "th_other", projectId: "proj_1" })).toBeNull();

    // Emit subagent delta (must be ignored!) + root assistant delta
    queuedEvents.push(
      {
        id: "ev1",
        scope: "thread",
        threadId: "th_voice_1",
        seq: 1,
        createdAt: Date.now(),
        type: "item/agentMessage/delta",
        data: { itemId: "sub1", parentToolCallId: "tool_9", delta: "Скрытый текст субагента." },
      },
      {
        id: "ev2",
        scope: "thread",
        threadId: "th_voice_1",
        seq: 2,
        createdAt: Date.now(),
        type: "item/agentMessage/delta",
        data: {
          itemId: "root1",
          delta: "Сборка прошла успешно, все тесты зелёные и плагин готов к работе!",
        },
      },
      {
        id: "ev3",
        scope: "thread",
        threadId: "th_voice_1",
        seq: 3,
        createdAt: Date.now(),
        type: "turn/completed",
        data: { status: "completed" },
      },
    );

    subscribeCb?.({ changes: ["events-appended"] });
    await flushMicrotasks(15);

    const { json, binary } = parseSentMessages(socket.sent);
    expect(json.some((m) => m.type === "thread.bound" && m.threadId === "th_voice_1")).toBe(true);
    expect(json.some((m) => m.type === "transcript.assistant_delta" && m.delta.includes("субагента"))).toBe(false);
    expect(json.some((m) => m.type === "audio.end")).toBe(true);

    // Binary BBVB audio frame delivered
    expect(binary.length).toBeGreaterThanOrEqual(1);
    expect(String.fromCharCode(...binary[0]!.subarray(0, 4))).toBe("BBVB");
    const decoded = decodeServerAudioFrame(binary[0]!);
    expect(decoded).not.toBeNull();
    expect(decoded!.codec).toBe("wav");
    expect(decoded!.chunkSeq).toBe(0);

    // Closing socket clears voiceActiveThreads
    await socket.close();
    expect(instrProvider!({ threadId: "th_voice_1", projectId: "proj_1" })).toBeNull();

    // Public SDK scan check (zero private @bb/* imports or escaping relative imports)
    const scan = await experimental_scanPublicSdkOnly(path.resolve(__dirname, "../.."), {
      allow: [
        /^react(\/.*)?$/,
        /^react-dom(\/.*)?$/,
        /^sonner$/,
        /^vitest(\/.*)?$/,
        /^@testing-library\/.+$/,
        /^@radix-ui\/.+$/,
        /^class-variance-authority$/,
        /^clsx$/,
        /^tailwind-merge$/,
        /^vaul$/,
        /^@\//,
      ],
    });
    expect(scan.violations).toEqual([]);
    expect(scan.privateDependencies).toEqual([]);

    await harness.lifecycle.dispose();
  });

  it("auto-detects English & Russian for Browser TTS and supports Cascade barge-in", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-buddy",
      sdk: {
        system: {
          transcribeVoice: async () => ({ text: "Tell me quickly" }),
        },
        threads: {
          send: async () => ({ delivery: "started" }),
          stop: async () => ({ ok: true }),
          events: {
            list: async () => [],
          },
          output: async () => ({ output: "" }),
        },
        subscribe: () => () => {},
      },
    });

    await plugin(bb);
    const socket = await harness.behavior.experimental_openWebSocket("/ws");
    await socket.receive(
      JSON.stringify({
        type: "session.start",
        scope: { kind: "thread", threadId: "th_existing" },
        clientLocale: "en-US",
      }),
    );
    await flushMicrotasks();

    // English reply with default language: "auto" MUST use lang: "en-US"
    await socket.receive(JSON.stringify({ type: "text.send", text: "Hello" }));
    await flushMicrotasks();

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "th_existing" }),
      lastAssistantText: "All tests passed and the build is ready.",
    });
    await flushMicrotasks();

    const parsed1 = parseSentMessages(socket.sent);
    const browserChunks = parsed1.json.filter((m) => m.type === "audio.browser_tts");
    expect(browserChunks).toHaveLength(1);
    expect(browserChunks[0]!.type === "audio.browser_tts" && browserChunks[0]!.lang).toBe("en-US");

    // Start second turn and interrupt mid-turn (Cascade barge-in DOES call threads.stop)
    await socket.receive(JSON.stringify({ type: "text.send", text: "Long question" }));
    await flushMicrotasks();
    await socket.receive(JSON.stringify({ type: "turn.interrupt", reason: "barge_in" }));
    await flushMicrotasks();

    const stopCalls = harness.inspection.sdk.callsTo("threads.stop");
    expect(stopCalls.length).toBeGreaterThanOrEqual(1);
    const parsed2 = parseSentMessages(socket.sent);
    expect(parsed2.json.some((m) => m.type === "turn.interrupted")).toBe(true);

    await socket.close();
    await harness.lifecycle.dispose();
  });
});
