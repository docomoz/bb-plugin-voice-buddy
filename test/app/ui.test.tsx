// @vitest-environment jsdom
import { act, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { toast } from "sonner";
import { voiceBus } from "../../src/app/voice-bus.js";
import type { ConfigStatusOutput } from "../../src/shared/rpc.js";

// bb's real ProviderModelPicker normalizes the value it is given against the
// live catalog (fills an empty model with the provider default, drops a
// reasoning level the model does not support) and reports the result through
// onChange. The SDK's test picker only calls onChange on an explicit click, so
// this stand-in reproduces the host behavior that used to drive the
// Settings -> Default BB Agent save loop.
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin-sdk/app")>();
  const React = await import("react");
  type PickerValue = import("@get-bb/plugin-sdk/app").ExperimentalProviderModelPickerValue;
  const catalog: Record<string, { defaultModel: string; reasoning: Record<string, string[]> }> = {
    "claude-code": { defaultModel: "opus", reasoning: { opus: ["low", "high"], haiku: [] } },
    codex: { defaultModel: "gpt-5", reasoning: { "gpt-5": ["low", "medium", "high"] } },
  };
  function NormalizingPicker(props: {
    value: PickerValue;
    onChange(value: PickerValue): void;
  }) {
    const { value, onChange } = props;
    React.useEffect(() => {
      const entry = catalog[value.providerId];
      if (!entry) return;
      const model = value.model || entry.defaultModel;
      const levels = entry.reasoning[model] ?? [];
      const reasoningLevel = levels.includes(value.reasoningLevel)
        ? value.reasoningLevel
        : (undefined as unknown as PickerValue["reasoningLevel"]);
      if (model !== value.model || reasoningLevel !== value.reasoningLevel) {
        onChange({ providerId: value.providerId, model, reasoningLevel });
      }
    }, [value]);
    return React.createElement(
      "div",
      { "data-testid": "normalizing-picker" },
      React.createElement(
        "span",
        { "data-testid": "picker-value" },
        `${value.providerId}/${value.model}/${value.reasoningLevel}`,
      ),
      React.createElement(
        "button",
        {
          type: "button",
          onClick: () =>
            onChange({ providerId: "claude-code", model: "opus", reasoningLevel: "high" }),
        },
        "Pick claude-code opus high",
      ),
      React.createElement(
        "button",
        { type: "button", onClick: () => onChange({ ...value }) },
        "Re-pick current selection",
      ),
    );
  }
  return { ...actual, experimental_ProviderModelPicker: NormalizingPicker };
});

const mountedSlots: Array<{ lifecycle: { unmount(): void } }> = [];

afterEach(() => {
  voiceBus.close();
  for (const slot of mountedSlots.splice(0)) {
    try {
      slot.lifecycle.unmount();
    } catch {
      // already unmounted by the test
    }
  }
  vi.restoreAllMocks();
});

function makeConfigStatus(overrides: Partial<ConfigStatusOutput> = {}): ConfigStatusOutput {
  return {
    voicePreset: "zero-config",
    voiceEngine: "cascade",
    effectiveEngine: "cascade",
    sttProvider: "bb-builtin",
    ttsProvider: "browser",
    effectiveStt: "bb-builtin",
    effectiveTts: "browser",
    language: "auto",
    inputMode: "hands-free",
    bargeInEnabled: true,
    liveSilenceGating: true,
    speechSpeed: 1.05,
    vadSensitivity: 3.0,
    vadSilenceMs: 700,
    voiceSystemPrompt: "Reply concisely.",
    yandexFolderId: "",
    openaiBaseUrl: "https://api.openai.com/v1",
    googleProjectId: "",
    googleLocation: "eu",
    voices: {
      yandex: "alexander",
      yandexEmotion: "neutral",
      elevenlabs: "EXAVITQu4vr4xnSDxMaL",
      openai: "coral",
      openaiTtsModel: "gpt-4o-mini-tts",
      openaiSttModel: "gpt-4o-mini-transcribe",
      google: "Aoede",
      geminiLive: "Puck",
      geminiLiveModel: "gemini-4-live",
      geminiLiveThinkingLevel: "MEDIUM",
    },
    defaultAgent: {
      providerId: "",
      model: "",
      reasoningLevel: "",
    },
    keys: {
      geminiApiKey: false,
      yandexApiKey: false,
      yandexFolderId: false,
      elevenlabsApiKey: false,
      openaiApiKey: false,
      googleApiKey: false,
      googleProjectId: false,
    },
    providersReady: {
      geminiLive: false,
      stt: { "bb-builtin": true, yandex: false, openai: false, elevenlabs: false, google: false },
      tts: { browser: true, yandex: false, elevenlabs: false, openai: false, google: false },
    },
    ready: true,
    warnings: [],
    wsPath: "/api/v1/plugins/voice-buddy/http/ws",
    ...overrides,
  };
}

describe("app UI slots & Guided Setup Studio", () => {
  it("loads plugin app slots and opens voiceBus from composer action button", async () => {
    const app = await loadPluginApp(() => import("../../app.js"));

    expect(app.composerCustomizations).toHaveLength(1);
    expect(app.composerCustomizations[0]!.scopes).toEqual(["thread"]);
    expect(app.composerCustomizations[0]!.actions).toHaveLength(1);
    expect(app.sidebarFooterActions).toHaveLength(1);
    expect(app.sidebarFooterActions[0]!.id).toBe("open-voice-buddy");
    expect(app.appOverlays).toHaveLength(1);
    expect(app.settingsSections).toHaveLength(1);
    expect(app.settingsSections[0]!.id).toBe("voice-buddy-studio");

    const action = app.composerCustomizations[0]!.actions[0]!;
    const slot = renderSlot(action, {}, {
      composer: {
        scope: { kind: "thread", threadId: "th_ui_1" },
        selection: { providerId: "codex", model: "gpt-5" },
      },
    });

    const btn = await slot.findByRole("button", { name: /Open Voice Buddy/i });
    fireEvent.click(btn);

    const snap = voiceBus.getSnapshot();
    expect(snap.open).toBe(true);
    expect(snap.request?.scope).toEqual({ kind: "thread", threadId: "th_ui_1" });
    expect(snap.request?.selection?.providerId).toBe("codex");
    expect(snap.request?.selection?.model).toBe("gpt-5");

    slot.lifecycle.unmount();
  });

  it("renders Guided Setup Studio with progressive disclosure across Zero-Config, Gemini Live, and Studio Cascade", async () => {
    const app = await loadPluginApp(() => import("../../app.js"));
    const settingsSlot = app.settingsSections[0]!;

    let currentConfig = makeConfigStatus();

    const slot = renderSlot(settingsSlot, {}, {
      rpc: {
        getConfigStatus: () => currentConfig,
        updatePreferences: (patch: Record<string, unknown>) => {
          currentConfig = {
            ...currentConfig,
            ...(patch as Partial<ConfigStatusOutput>),
          };
          return currentConfig;
        },
        listVoices: ({ provider }: { provider: string }) => ({
          provider,
          voices:
            provider === "yandex"
              ? [{ id: "alexander", label: "Alexander", gender: "male", note: "clear" }]
              : [{ id: "coral", label: "Coral", gender: "female", note: "lively" }],
          fetchedLive: false,
        }),
      },
    });

    // Starts in Instant Zero-Config: zero API key inputs visible, Default BB Agent card shown!
    await slot.findByText(/Step 1 · Choose Your Mode/i);
    await slot.findByText(/Default BB Agent/i);
    await slot.findByText(/Test Browser Voice/i);
    expect(slot.queryByLabelText(/gemini API key/i)).toBeNull();
    expect(slot.queryByLabelText(/openai API key/i)).toBeNull();

    // Switch to Gemini Live Hybrid -> shows ONLY Gemini key guide & voice picker
    const geminiCard = await slot.findByRole("radio", { name: /Gemini Live Hybrid/i });
    fireEvent.click(geminiCard);
    await slot.findByText(/Where to get your Gemini key/i);
    await slot.findByLabelText(/gemini API key/i);
    expect(slot.queryByLabelText(/openai API key/i)).toBeNull();

    // Switch to Studio Cascade -> shows provider tabs and ONLY OpenAI setup by default
    const studioCard = await slot.findByRole("radio", { name: /Studio Cascade/i });
    fireEvent.click(studioCard);
    await slot.findByText(/Where to get your OpenAI key/i);
    expect(slot.queryByText(/Yandex Folder ID/i)).toBeNull();

    // Switch Cascade tab to Yandex -> reveals Yandex Folder ID & hides OpenAI
    const yandexTab = await slot.findByRole("tab", { name: /Yandex SpeechKit/i });
    fireEvent.click(yandexTab);
    await slot.findByText(/Where to get your Yandex SpeechKit key/i);
    await slot.findByText(/Yandex Folder ID/i);
    expect(slot.queryByText(/Where to get your OpenAI key/i)).toBeNull();

    expect(slot.inspection.rpcCalls.some((c) => c.method === "updatePreferences")).toBe(true);

    slot.lifecycle.unmount();
  });

  it("toggles VoiceOverlay between fullscreen dialog and floating mini player without closing the session", async () => {
    const app = await loadPluginApp(() => import("../../app.js"));
    const overlaySlot = app.appOverlays[0]!;

    voiceBus.open({
      scope: { kind: "thread", threadId: "th_mini_1" },
      selection: { providerId: "codex", model: "gpt-5" },
    });

    const slot = renderSlot(overlaySlot, {}, {
      rpc: {
        getConfigStatus: () => makeConfigStatus({ voicePreset: "gemini-live", voiceEngine: "gemini-live", effectiveEngine: "gemini-live" }),
      },
    });

    // Starts fullscreen with unified setup pill + Minimize button
    await slot.findByRole("dialog", { name: /BB Voice Buddy/i });

    // Clicking the unified header setup pill opens the Glass popover with Model, Thinking, and Voice controls
    const setupPill = await slot.findByRole("button", {
      name: /Configure voice model, thinking, and BB agent/i,
    });
    fireEvent.click(setupPill);
    await slot.findByRole("region", { name: /Voice and agent settings/i });
    await slot.findByRole("group", { name: /Gemini Live thinking level/i });

    // Escape closes the popover FIRST without closing the voice overlay
    fireEvent.keyDown(window, { key: "Escape" });
    expect(voiceBus.getSnapshot().open).toBe(true);
    expect(slot.queryByRole("region", { name: /Voice and agent settings/i })).toBeNull();

    const miniBtn = await slot.findByRole("button", { name: /Minimize Voice Buddy/i });
    fireEvent.click(miniBtn);

    // Switches to floating mini player region while session stays open
    const miniRegion = await slot.findByRole("region", { name: /BB Voice Buddy mini player/i });
    expect(miniRegion.querySelector("canvas")).not.toBeNull();
    expect(voiceBus.getSnapshot().open).toBe(true);

    // Pressing Escape while minimized must NOT close the active voice session
    fireEvent.keyDown(window, { key: "Escape" });
    expect(voiceBus.getSnapshot().open).toBe(true);

    // Expand back to fullscreen
    const expandBtn = await slot.findByRole("button", { name: /Expand Voice Buddy/i });
    fireEvent.click(expandBtn);
    await slot.findByRole("dialog", { name: /BB Voice Buddy/i });

    slot.lifecycle.unmount();
  });
});

describe("Default BB Agent picker", () => {
  const providers = {
    status: "ready" as const,
    providers: [
      { id: "claude-code", label: "Claude Code", available: true },
      { id: "codex", label: "Codex", available: true },
    ],
  } as unknown as Parameters<typeof renderSlot>[2] extends infer O
    ? O extends { providers?: infer P }
      ? P
      : never
    : never;

  type DefaultAgent = ConfigStatusOutput["defaultAgent"];

  async function renderSettings(initialAgent: DefaultAgent) {
    const app = await loadPluginApp(() => import("../../app.js"));
    let currentConfig = makeConfigStatus({ defaultAgent: initialAgent });
    const slot = renderSlot(app.settingsSections[0]!, {}, {
      providers,
      rpc: {
        getConfigStatus: () => currentConfig,
        updatePreferences: (patch: Record<string, unknown>) => {
          const p = patch as {
            defaultAgentProviderId?: string;
            defaultAgentModel?: string;
            defaultAgentReasoningLevel?: string;
          };
          currentConfig = {
            ...currentConfig,
            defaultAgent: {
              providerId: p.defaultAgentProviderId ?? currentConfig.defaultAgent.providerId,
              model: p.defaultAgentModel ?? currentConfig.defaultAgent.model,
              reasoningLevel:
                p.defaultAgentReasoningLevel ?? currentConfig.defaultAgent.reasoningLevel,
            },
          };
          return currentConfig;
        },
      },
    });
    mountedSlots.push(slot);
    await slot.findByTestId("normalizing-picker");
    return { slot, config: () => currentConfig };
  }

  // Lets the picker effect, the rpc round trip and the re-render settle; a
  // save loop keeps producing calls across these turns. The stand-in picker
  // re-checks every new value object, as the host picker did in the report.
  async function settle() {
    for (let i = 0; i < 10; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
  }

  const updateCalls = (slot: Awaited<ReturnType<typeof renderSettings>>["slot"]) =>
    slot.inspection.rpcCalls.filter((c) => c.method === "updatePreferences");

  it("does not save anything when Settings opens in Auto mode", async () => {
    const success = vi.spyOn(toast, "success");
    const { slot, config } = await renderSettings({ providerId: "", model: "", reasoningLevel: "" });
    await settle();

    expect(updateCalls(slot)).toHaveLength(0);
    expect(success).not.toHaveBeenCalled();
    expect(config().defaultAgent).toEqual({ providerId: "", model: "", reasoningLevel: "" });
    await slot.findByText(/Auto — inherits from BB/i);
    slot.lifecycle.unmount();
  });

  it("does not loop for a saved agent whose model has no reasoning levels", async () => {
    const success = vi.spyOn(toast, "success");
    const { slot } = await renderSettings({
      providerId: "claude-code",
      model: "haiku",
      reasoningLevel: "",
    });
    await settle();

    expect(updateCalls(slot)).toHaveLength(0);
    expect(success).not.toHaveBeenCalled();
    slot.lifecycle.unmount();
  });

  it("ignores a picker callback that repeats the saved selection", async () => {
    const { slot } = await renderSettings({
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
    });
    await settle();
    fireEvent.click(await slot.findByRole("button", { name: "Re-pick current selection" }));
    await settle();

    expect(updateCalls(slot)).toHaveLength(0);
    slot.lifecycle.unmount();
  });

  it("saves a real pick once, and Reset to Auto stays in Auto", async () => {
    const success = vi.spyOn(toast, "success");
    const { slot, config } = await renderSettings({ providerId: "", model: "", reasoningLevel: "" });
    await settle();

    fireEvent.click(await slot.findByRole("button", { name: "Pick claude-code opus high" }));
    await settle();
    expect(updateCalls(slot)).toHaveLength(1);
    expect(config().defaultAgent).toEqual({
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
    });
    expect(success).toHaveBeenCalledTimes(1);

    fireEvent.click(await slot.findByRole("button", { name: /Reset to Auto/i }));
    await settle();
    expect(updateCalls(slot)).toHaveLength(2);
    expect(config().defaultAgent).toEqual({ providerId: "", model: "", reasoningLevel: "" });
    expect(success).toHaveBeenCalledTimes(2);
    await slot.findByText(/Auto — inherits from BB/i);
    slot.lifecycle.unmount();
  });
});
