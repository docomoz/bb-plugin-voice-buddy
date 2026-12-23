// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { voiceBus } from "../../src/app/voice-bus.js";
import type { ConfigStatusOutput } from "../../src/shared/rpc.js";

afterEach(() => {
  voiceBus.close();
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

  it("supports BB-wide Alt+M mute toggle, command action, and Alt+Space push-to-talk while minimized", async () => {
    const app = await loadPluginApp(() => import("../../app.js"));
    const overlaySlot = app.appOverlays[0]!;

    const muteCmd = app.commandPaletteActions.find((c) => c.id === "toggle-voice-buddy-mute");
    expect(muteCmd).toBeDefined();

    voiceBus.open({
      scope: { kind: "thread", threadId: "th_hotkey_1" },
      selection: { providerId: "codex", model: "gpt-5" },
    });

    const slot = renderSlot(overlaySlot, {}, {
      rpc: {
        getConfigStatus: () =>
          makeConfigStatus({
            voicePreset: "gemini-live",
            voiceEngine: "gemini-live",
            effectiveEngine: "gemini-live",
            inputMode: "push-to-talk",
          }),
      },
    });

    await slot.findByRole("dialog", { name: /BB Voice Buddy/i });

    // Minimize into floating mini player
    const miniBtn = await slot.findByRole("button", { name: /Minimize Voice Buddy/i });
    fireEvent.click(miniBtn);
    await slot.findByRole("region", { name: /BB Voice Buddy mini player/i });

    // Bare 'm' while minimized must NOT hijack typing or toggle mute
    await slot.findByRole("button", { name: /^Mute microphone$/i });
    fireEvent.keyDown(window, { key: "m", code: "KeyM" });
    await slot.findByRole("button", { name: /^Mute microphone$/i });

    // Alt/Option+M (which produces key="µ" on macOS) toggles mute while minimized
    fireEvent.keyDown(window, { key: "µ", code: "KeyM", altKey: true });
    await slot.findByRole("button", { name: /^Unmute microphone$/i });

    // Unmute again via command palette action so PTT can capture
    muteCmd!.run({ threadId: "th_hotkey_1", projectId: null } as never);
    await slot.findByRole("button", { name: /^Mute microphone$/i });

    // Bare Space while minimized must NOT start push-to-talk
    await slot.findByRole("button", { name: /Hold to talk/i });
    fireEvent.keyDown(window, { code: "Space", key: " " });
    await slot.findByRole("button", { name: /Hold to talk/i });

    // Alt/Option+Space while minimized activates push-to-talk and releasing Space stops it
    fireEvent.keyDown(window, { code: "Space", key: " ", altKey: true });
    await slot.findByRole("button", { name: /Listening…/i });

    fireEvent.keyUp(window, { code: "Space", key: " ", altKey: true });
    await slot.findByRole("button", { name: /Hold to talk/i });

    // Releasing Alt before Space also cleanly ends push-to-talk
    fireEvent.keyDown(window, { code: "Space", key: " ", altKey: true });
    await slot.findByRole("button", { name: /Listening…/i });

    fireEvent.keyUp(window, { code: "AltLeft", key: "Alt", altKey: false });
    await slot.findByRole("button", { name: /Hold to talk/i });

    slot.lifecycle.unmount();
  });
});
