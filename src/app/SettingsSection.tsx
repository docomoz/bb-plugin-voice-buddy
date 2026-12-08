import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  UrlLink,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useProviders as useProviders,
  useRpc,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  GEMINI_LIVE_MODELS,
  STT_PROVIDER_IDS,
  TTS_PROVIDER_IDS,
  getGeminiLiveModelCapabilities,
  type CloudTtsProviderId,
  type GeminiLiveThinkingLevel,
  type SttProviderId,
  type TtsProviderId,
  type VoiceInputMode,
  type VoiceLanguage,
  type VoicePresetMode,
} from "../shared/protocol.js";
import type {
  ConfigStatusOutput,
  VoiceBuddyRpcContract,
  VoiceInfo,
  VoicePreferencesPatch,
} from "../shared/rpc.js";
import { VoiceAudioPlayer } from "./audio/audio-player.js";
import { SettingsSlidersIcon, VoiceBuddyIcon, VolumeIcon } from "./icons.js";

type SecretKeyName =
  | "geminiApiKey"
  | "openaiApiKey"
  | "elevenlabsApiKey"
  | "yandexApiKey"
  | "googleApiKey";

type CascadeSelection = CloudTtsProviderId | "custom";

const GEMINI_VOICE_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "Puck", label: "Puck — male, lively" },
  { id: "Aoede", label: "Aoede — female, natural" },
  { id: "Kore", label: "Kore — female, confident" },
  { id: "Charon", label: "Charon — male, deep" },
  { id: "Fenrir", label: "Fenrir — male, energetic" },
  { id: "Leda", label: "Leda — female, soft" },
  { id: "Orus", label: "Orus — male, calm" },
  { id: "Zephyr", label: "Zephyr — female, light" },
];

const GEMINI_LIVE_MODEL_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "gemini-4-live", label: "Gemini 4 Live (Recommended — flagship + thinking)" },
  { id: "gemini-3.8-live", label: "Gemini 3.8 Live (fast native audio)" },
  { id: "gemini-3.8-live-extended-thinking", label: "Gemini 3.8 Live Extended Thinking" },
  {
    id: "gemini-2.5-flash-native-audio-preview-12-2025",
    label: "Gemini 2.5 Flash Native Audio (Legacy)",
  },
];

const THINKING_LEVEL_OPTIONS: ReadonlyArray<{
  id: GeminiLiveThinkingLevel;
  label: string;
}> = [
  { id: "MINIMAL", label: "Fast + Tools" },
  { id: "LOW", label: "Low" },
  { id: "MEDIUM", label: "Medium" },
  { id: "HIGH", label: "High" },
];

const STT_OPTION_LABELS: Record<SttProviderId, string> = {
  "bb-builtin": "BB Built-in (no key needed)",
  openai: "OpenAI (gpt-4o-mini-transcribe)",
  elevenlabs: "ElevenLabs (Scribe v2)",
  yandex: "Yandex SpeechKit",
  google: "Google Cloud STT v2 (Chirp 3)",
};

const TTS_OPTION_LABELS: Record<TtsProviderId, string> = {
  browser: "Browser (Web Speech, no key)",
  openai: "OpenAI (gpt-4o-mini-tts)",
  elevenlabs: "ElevenLabs (Flash v2.5)",
  yandex: "Yandex SpeechKit v3",
  google: "Google Cloud TTS (Chirp 3 HD)",
};

const CASCADE_PROVIDER_TABS: ReadonlyArray<{ id: CascadeSelection; label: string }> = [
  { id: "openai", label: "OpenAI" },
  { id: "elevenlabs", label: "ElevenLabs" },
  { id: "yandex", label: "Yandex SpeechKit" },
  { id: "google", label: "Google Cloud" },
  { id: "custom", label: "Custom Mix (STT ≠ TTS)" },
];

interface ProviderGuide {
  title: string;
  keyName: SecretKeyName;
  placeholder: string;
  linkLabel: string;
  linkHref: string;
  steps: readonly string[];
}

const PROVIDER_GUIDES: Record<"gemini" | CloudTtsProviderId, ProviderGuide> = {
  gemini: {
    title: "Where to get your Gemini key (30 sec)",
    keyName: "geminiApiKey",
    placeholder: "AIza…",
    linkLabel: "Google AI Studio — API Keys",
    linkHref: "https://aistudio.google.com/apikey",
    steps: [
      "Open Google AI Studio and sign in with your Google account.",
      "Click Create API key (both free-tier and paid-tier keys support Gemini Live audio).",
      "Paste the AIza… key below and click Save & Test Gemini Live.",
    ],
  },
  openai: {
    title: "Where to get your OpenAI key",
    keyName: "openaiApiKey",
    placeholder: "sk-…",
    linkLabel: "OpenAI Platform — API Keys",
    linkHref: "https://platform.openai.com/api-keys",
    steps: [
      "Sign in to OpenAI Platform and confirm API billing has credits.",
      "Open Dashboard → API keys and click Create new secret key.",
      "Paste the sk-… key below and click Save & Test Voice.",
    ],
  },
  elevenlabs: {
    title: "Where to get your ElevenLabs key",
    keyName: "elevenlabsApiKey",
    placeholder: "sk_…",
    linkLabel: "ElevenLabs — API Keys",
    linkHref: "https://elevenlabs.io/app/settings/api-keys",
    steps: [
      "Open Developers → API Keys in your ElevenLabs workspace.",
      "Click Create API Key (if restricted, enable Text to Speech, Speech to Text, and Voices Read).",
      "Paste the sk_… key below and click Save & Test Voice.",
    ],
  },
  yandex: {
    title: "Where to get your Yandex SpeechKit key",
    keyName: "yandexApiKey",
    placeholder: "AQVN…",
    linkLabel: "Yandex Cloud Console",
    linkHref: "https://console.yandex.cloud",
    steps: [
      "Open your cloud folder in Yandex Cloud Console.",
      "In Service accounts, create an account with roles ai.speechkit-stt.user and ai.speechkit-tts.user.",
      "Under that service account, click Create new key → Create API key and copy the AQVN… secret.",
    ],
  },
  google: {
    title: "Where to get your Google Cloud key",
    keyName: "googleApiKey",
    placeholder: "AIza…",
    linkLabel: "Google Cloud — APIs Library",
    linkHref: "https://console.cloud.google.com/apis/library",
    steps: [
      "Enable Cloud Text-to-Speech API and Cloud Speech-to-Text API in your GCP project.",
      "Go to APIs & Services → Credentials → Create credentials → API key.",
      "Copy your Project ID from the GCP dashboard (required for Cloud STT v2 Chirp 3).",
    ],
  },
};

function deriveCascadeSelection(status: ConfigStatusOutput): CascadeSelection {
  if (
    status.sttProvider === status.ttsProvider &&
    (status.ttsProvider === "openai" ||
      status.ttsProvider === "elevenlabs" ||
      status.ttsProvider === "yandex" ||
      status.ttsProvider === "google")
  ) {
    return status.ttsProvider;
  }
  return "custom";
}

function getNeededCloudProviders(status: ConfigStatusOutput, tab: CascadeSelection): CloudTtsProviderId[] {
  if (tab !== "custom") {
    return [tab];
  }
  const set = new Set<CloudTtsProviderId>();
  if (status.sttProvider !== "bb-builtin") set.add(status.sttProvider);
  if (status.ttsProvider !== "browser") set.add(status.ttsProvider);
  return Array.from(set);
}

export function SettingsSection() {
  const rpc = useRpc<VoiceBuddyRpcContract>();
  const providersState = useProviders();

  const [status, setStatus] = useState<ConfigStatusOutput | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [savingKey, setSavingKey] = useState<SecretKeyName | null>(null);
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<SecretKeyName, string>>>({});
  const [voices, setVoices] = useState<VoiceInfo[]>([]);
  const [voicesWarning, setVoicesWarning] = useState<string | null>(null);
  const [testingVoice, setTestingVoice] = useState(false);
  const [testingLive, setTestingLive] = useState(false);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [lastLiveMs, setLastLiveMs] = useState<number | null>(null);
  const [cascadeTab, setCascadeTab] = useState<CascadeSelection>("openai");

  // Local text drafts for fields where typing shouldn't fire an RPC on every keystroke
  const [yandexFolderDraft, setYandexFolderDraft] = useState("");
  const [googleProjectDraft, setGoogleProjectDraft] = useState("");
  const [geminiModelDraft, setGeminiModelDraft] = useState("");
  const [openaiBaseUrlDraft, setOpenaiBaseUrlDraft] = useState("");
  const [systemPromptDraft, setSystemPromptDraft] = useState("");

  const playerRef = useRef<VoiceAudioPlayer | null>(null);

  const syncDraftsFromStatus = useCallback((next: ConfigStatusOutput) => {
    setYandexFolderDraft(next.yandexFolderId);
    setGoogleProjectDraft(next.googleProjectId);
    setGeminiModelDraft(next.voices.geminiLiveModel);
    setOpenaiBaseUrlDraft(next.openaiBaseUrl);
    setSystemPromptDraft(next.voiceSystemPrompt);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await rpc.call("getConfigStatus", {});
      setStatus(res);
      syncDraftsFromStatus(res);
      if (res.voicePreset === "studio-cascade") {
        setCascadeTab(deriveCascadeSelection(res));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load BB Voice Buddy status");
    } finally {
      setLoading(false);
    }
  }, [rpc, syncDraftsFromStatus]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    return () => {
      playerRef.current?.dispose();
      playerRef.current = null;
    };
  }, []);

  const activeCloudTts: CloudTtsProviderId | null =
    status && status.voicePreset === "studio-cascade" && status.ttsProvider !== "browser"
      ? status.ttsProvider
      : null;

  useEffect(() => {
    if (!activeCloudTts) {
      setVoices([]);
      setVoicesWarning(null);
      return;
    }
    let cancelled = false;
    void rpc
      .call("listVoices", { provider: activeCloudTts })
      .then((res) => {
        if (cancelled) return;
        setVoices(res.voices);
        setVoicesWarning(res.warning ?? null);
      })
      .catch(() => {
        if (!cancelled) setVoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCloudTts, rpc, status?.keys.elevenlabsApiKey]);

  const applyPreferences = useCallback(
    async (patch: VoicePreferencesPatch, toastMessage?: string) => {
      setSavingPrefs(true);
      try {
        const next = await rpc.call("updatePreferences", patch);
        setStatus(next);
        syncDraftsFromStatus(next);
        if (toastMessage) {
          toast.success(toastMessage);
        }
        return next;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save preferences");
        return null;
      } finally {
        setSavingPrefs(false);
      }
    },
    [rpc, syncDraftsFromStatus],
  );

  const saveSecretKey = useCallback(
    async (key: SecretKeyName, clear = false): Promise<boolean> => {
      const val = clear ? null : (keyDrafts[key] ?? "").trim();
      if (!clear && !val) return false;
      setSavingKey(key);
      try {
        const next = await rpc.call("setSecretKey", {
          key,
          value: val,
        });
        setStatus(next);
        syncDraftsFromStatus(next);
        setKeyDrafts((prev) => ({ ...prev, [key]: "" }));
        toast.success(clear ? "API key cleared" : "API key saved securely on BB server");
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save API key");
        return false;
      } finally {
        setSavingKey(null);
      }
    },
    [keyDrafts, rpc, syncDraftsFromStatus],
  );

  const handleSelectPreset = async (preset: VoicePresetMode) => {
    if (!status) return;
    if (preset === "zero-config") {
      await applyPreferences(
        {
          voicePreset: "zero-config",
          voiceEngine: "cascade",
          sttProvider: "bb-builtin",
          ttsProvider: "browser",
        },
        "Switched to Instant Zero-Config mode",
      );
      return;
    }

    if (preset === "gemini-live") {
      await applyPreferences(
        {
          voicePreset: "gemini-live",
          voiceEngine: "gemini-live",
        },
        "Switched to Gemini Live Hybrid mode",
      );
      return;
    }

    // Studio Cascade: pick currently configured cloud provider, or first ready cloud provider, or OpenAI
    const currentCloud: CloudTtsProviderId =
      status.ttsProvider !== "browser"
        ? status.ttsProvider
        : status.keys.openaiApiKey
          ? "openai"
          : status.keys.elevenlabsApiKey
            ? "elevenlabs"
            : status.keys.yandexApiKey
              ? "yandex"
              : status.keys.googleApiKey
                ? "google"
                : "openai";

    const nextStt: SttProviderId =
      status.sttProvider !== "bb-builtin" ? status.sttProvider : currentCloud;
    const nextTts: TtsProviderId =
      status.ttsProvider !== "browser" ? status.ttsProvider : currentCloud;

    const next = await applyPreferences(
      {
        voicePreset: "studio-cascade",
        voiceEngine: "cascade",
        sttProvider: nextStt,
        ttsProvider: nextTts,
      },
      "Switched to Studio Cascade mode",
    );
    if (next) {
      setCascadeTab(deriveCascadeSelection(next));
    }
  };

  const handleSelectCascadeTab = async (tab: CascadeSelection) => {
    setCascadeTab(tab);
    if (tab === "custom") {
      return;
    }
    await applyPreferences(
      {
        voicePreset: "studio-cascade",
        voiceEngine: "cascade",
        sttProvider: tab,
        ttsProvider: tab,
      },
      `Studio Cascade provider: ${tab}`,
    );
  };

  const handleSaveAndTestGeminiLive = async () => {
    const draft = (keyDrafts.geminiApiKey ?? "").trim();
    if (draft) {
      const saved = await saveSecretKey("geminiApiKey", false);
      if (!saved) return;
    }
    setTestingLive(true);
    try {
      const res = await rpc.call("testGeminiLive", {});
      setLastLiveMs(res.handshakeMs);
      toast.success(`Gemini Live OK (${res.voice}, handshake ${res.handshakeMs} ms)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to connect to Gemini Live");
    } finally {
      setTestingLive(false);
    }
  };

  const handleSaveAndTestCascadeVoice = async (provider?: CloudTtsProviderId) => {
    if (!status) return;
    if (!playerRef.current) {
      playerRef.current = new VoiceAudioPlayer();
    }
    playerRef.current.unlock();

    // Save any pending secret key draft for the active provider(s) first
    const keyForProvider: Record<CloudTtsProviderId, SecretKeyName> = {
      openai: "openaiApiKey",
      elevenlabs: "elevenlabsApiKey",
      yandex: "yandexApiKey",
      google: "googleApiKey",
    };

    const targetProvider =
      provider ?? (status.ttsProvider !== "browser" ? status.ttsProvider : null);

    if (targetProvider) {
      const keyName = keyForProvider[targetProvider];
      if ((keyDrafts[keyName] ?? "").trim()) {
        const ok = await saveSecretKey(keyName, false);
        if (!ok) return;
      }
    }

    if (!targetProvider) {
      setTestingVoice(true);
      try {
        const isRussian = status.language === "ru-RU";
        playerRef.current.enqueueBrowserTts(
          Date.now(),
          0,
          isRussian
            ? "Привет! BB Voice Buddy использует встроенный голос браузера."
            : "Hello! BB Voice Buddy is ready using your browser speech engine.",
          isRussian ? "ru-RU" : "en-US",
          status.speechSpeed,
        );
        setLastLatencyMs(0);
        toast.success("Playing via browser speech synthesis");
      } finally {
        setTestingVoice(false);
      }
      return;
    }

    setTestingVoice(true);
    try {
      const res = await rpc.call("testTts", {
        provider: targetProvider,
        clientLocale: typeof navigator !== "undefined" ? navigator.language : undefined,
      });
      setLastLatencyMs(res.latencyMs);
      await playerRef.current.playBase64Audio(res.audioBase64);
      toast.success(`Voice OK (${res.provider} / ${res.voice}, ${res.latencyMs} ms)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to synthesize test speech");
    } finally {
      setTestingVoice(false);
    }
  };

  const handleResetDefaults = async () => {
    setSavingPrefs(true);
    try {
      const next = await rpc.call("resetPreferences", {});
      setStatus(next);
      syncDraftsFromStatus(next);
      toast.success("Preferences reset to defaults (saved API keys kept)");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reset preferences");
    } finally {
      setSavingPrefs(false);
    }
  };

  const fallbackProvider = useMemo(
    () =>
      providersState.providers.find((p) => p.available) ?? providersState.providers[0] ?? null,
    [providersState.providers],
  );

  const hasCustomDefaultAgent = Boolean(
    status &&
      (status.defaultAgent.providerId ||
        status.defaultAgent.model ||
        status.defaultAgent.reasoningLevel),
  );

  const savedProviderId = status?.defaultAgent.providerId ?? "";
  const savedModel = status?.defaultAgent.model ?? "";
  const savedReasoningLevel = status?.defaultAgent.reasoningLevel ?? "";
  const hasStatus = status !== null;

  // Hand the picker exactly what is saved (no invented "medium"), and only a
  // new object when those fields change, so unrelated preference saves do not
  // make the host picker re-normalize.
  const defaultAgentPickerValue = useMemo<ExperimentalProviderModelPickerValue | null>(() => {
    if (!hasStatus) return null;
    const providerId = savedProviderId || fallbackProvider?.id;
    if (!providerId) return null;
    return {
      providerId,
      model: savedModel,
      reasoningLevel: savedReasoningLevel as ExperimentalProviderModelPickerValue["reasoningLevel"],
    };
  }, [hasStatus, savedProviderId, savedModel, savedReasoningLevel, fallbackProvider?.id]);

  // The host picker reports its own normalization (a default model filled in,
  // an unsupported reasoning level dropped) through onChange. Only a change
  // that follows the user's own input in the picker is a choice worth saving;
  // otherwise merely opening Settings would replace Auto with a custom agent,
  // and saving the normalized value can feed straight back into the picker.
  const pickerInteractionRef = useRef(false);
  const markPickerInteraction = useCallback(() => {
    pickerInteractionRef.current = true;
  }, []);

  const handleDefaultAgentChange = useCallback(
    (next: ExperimentalProviderModelPickerValue) => {
      const providerId = next.providerId ?? "";
      const model = next.model ?? "";
      const reasoningLevel = next.reasoningLevel ?? "";
      if (
        providerId === savedProviderId &&
        model === savedModel &&
        reasoningLevel === savedReasoningLevel
      ) {
        return;
      }
      if (!pickerInteractionRef.current) return;
      pickerInteractionRef.current = false;
      void applyPreferences(
        {
          defaultAgentProviderId: providerId,
          defaultAgentModel: model,
          defaultAgentReasoningLevel: reasoningLevel,
        },
        `Default BB Agent: ${model || providerId}${reasoningLevel ? ` (${reasoningLevel})` : ""}`,
      );
    },
    [applyPreferences, savedProviderId, savedModel, savedReasoningLevel],
  );

  if (loading || !status) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-muted-foreground">
          Loading BB Voice Buddy studio…
        </CardContent>
      </Card>
    );
  }

  const activePreset = status.voicePreset;
  const currentVoiceId =
    activeCloudTts === "yandex"
      ? status.voices.yandex
      : activeCloudTts === "elevenlabs"
        ? status.voices.elevenlabs
        : activeCloudTts === "openai"
          ? status.voices.openai
          : activeCloudTts === "google"
            ? status.voices.google
            : "";

  const neededCloudProviders = getNeededCloudProviders(status, cascadeTab);

  const renderProviderKeyCard = (providerId: "gemini" | CloudTtsProviderId) => {
    const guide = PROVIDER_GUIDES[providerId];
    const isSet =
      providerId === "gemini"
        ? status.providersReady.geminiLive
        : status.keys[guide.keyName];
    const draft = keyDrafts[guide.keyName] ?? "";

    return (
      <div
        key={providerId}
        className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-foreground">{guide.title}</div>
          <span
            className={
              isSet
                ? "rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-medium text-primary"
                : "rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400"
            }
          >
            {isSet ? "✓ Key saved" : "Setup needed"}
          </span>
        </div>

        <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
          {guide.steps.map((step, idx) => (
            <li key={idx}>
              {idx === 0 ? (
                <>
                  {step}{" "}
                  <UrlLink
                    href={guide.linkHref}
                    target="_blank"
                    className="font-medium text-primary underline underline-offset-2"
                  >
                    {guide.linkLabel}
                  </UrlLink>
                </>
              ) : (
                step
              )}
            </li>
          ))}
        </ol>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            autoComplete="off"
            aria-label={`${providerId} API key`}
            placeholder={isSet ? "•••••••• (key saved on BB server)" : guide.placeholder}
            value={draft}
            onChange={(e) =>
              setKeyDrafts((prev) => ({ ...prev, [guide.keyName]: e.target.value }))
            }
            className="h-8 min-w-[200px] flex-1 text-xs"
          />
          {providerId === "gemini" ? (
            <Button
              size="sm"
              disabled={
                savingKey === guide.keyName ||
                testingLive ||
                (!draft.trim() && !isSet)
              }
              onClick={() => void handleSaveAndTestGeminiLive()}
            >
              <VoiceBuddyIcon className="size-3.5" />
              <span>
                {testingLive
                  ? "Connecting…"
                  : draft.trim()
                    ? "Save & Test Gemini Live"
                    : "Test Gemini Live"}
              </span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled={savingKey === guide.keyName || !draft.trim()}
              onClick={() => void saveSecretKey(guide.keyName, false)}
            >
              Save key
            </Button>
          )}
          {status.keys[guide.keyName] && (
            <Button
              size="sm"
              variant="ghost"
              disabled={savingKey === guide.keyName}
              onClick={() => void saveSecretKey(guide.keyName, true)}
            >
              Clear
            </Button>
          )}
        </div>

        {/* Provider-specific fields shown ONLY for this provider */}
        {providerId === "yandex" && (
          <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Yandex Folder ID (optional for service account keys)
              </label>
              <div className="flex gap-1.5">
                <Input
                  value={yandexFolderDraft}
                  onChange={(e) => setYandexFolderDraft(e.target.value)}
                  placeholder="b1g…"
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingPrefs || yandexFolderDraft === status.yandexFolderId}
                  onClick={() =>
                    void applyPreferences(
                      { yandexFolderId: yandexFolderDraft.trim() },
                      "Yandex Folder ID saved",
                    )
                  }
                >
                  Save
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Yandex Voice Style
              </label>
              <select
                aria-label="Yandex voice style"
                value={status.voices.yandexEmotion}
                onChange={(e) =>
                  void applyPreferences(
                    { yandexEmotion: e.target.value as "neutral" | "good" },
                    "Yandex voice style updated",
                  )
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="neutral">Neutral</option>
                <option value="good">Friendly</option>
              </select>
            </div>
          </div>
        )}

        {providerId === "google" && (
          <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                GCP Project ID (required for Cloud STT v2)
              </label>
              <div className="flex gap-1.5">
                <Input
                  value={googleProjectDraft}
                  onChange={(e) => setGoogleProjectDraft(e.target.value)}
                  placeholder="my-gcp-project-id"
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingPrefs || googleProjectDraft === status.googleProjectId}
                  onClick={() =>
                    void applyPreferences(
                      { googleProjectId: googleProjectDraft.trim() },
                      "Google Cloud Project ID saved",
                    )
                  }
                >
                  Save
                </Button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Google Cloud STT Region
              </label>
              <select
                aria-label="Google Cloud STT location"
                value={status.googleLocation}
                onChange={(e) =>
                  void applyPreferences(
                    { googleLocation: e.target.value },
                    `Google STT region: ${e.target.value}`,
                  )
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="eu">eu (Europe)</option>
                <option value="us">us (United States)</option>
                <option value="global">global</option>
              </select>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Step 1: Choose Your Mode (3 Interactive Cards) */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <VoiceBuddyIcon className="size-4 text-primary" />
            <span>Step 1 · Choose Your Mode</span>
          </CardTitle>
          <CardDescription>
            Switch anytime — your API keys stay safely stored on the BB server.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Voice mode preset">
            {(
              [
                {
                  id: "zero-config" as const,
                  title: "Instant Zero-Config",
                  badge: "No API keys needed",
                  summary:
                    "Works immediately after install using BB's built-in transcription and your browser's speech engine.",
                },
                {
                  id: "gemini-live" as const,
                  title: "Gemini Live Hybrid",
                  badge: "~0.4s real-time · Recommended",
                  summary:
                    "Natural full-duplex speech-to-speech via Google Gemini Live. Coding, repo, terminal, and MCP tasks run automatically on your BB agent.",
                },
                {
                  id: "studio-cascade" as const,
                  title: "Studio Cascade",
                  badge: "Direct BB agent",
                  summary:
                    "Talk directly to your thread's exact model (Claude, Codex, Gemini) with studio voices from OpenAI, ElevenLabs, Yandex, or Google Cloud.",
                },
              ] as const
            ).map((card) => {
              const selected = activePreset === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={savingPrefs}
                  onClick={() => void handleSelectPreset(card.id)}
                  className={`flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-colors ${
                    selected
                      ? "border-primary bg-primary/10 ring-1 ring-primary"
                      : "border-border bg-card hover:border-primary/50 hover:bg-muted/30"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">{card.title}</span>
                    {selected && (
                      <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                    )}
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      selected
                        ? "bg-primary/20 text-primary"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {card.badge}
                  </span>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {card.summary}
                  </p>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Step 2: Focused Provider Setup Card (Progressive Disclosure) */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                Step 2 ·{" "}
                {activePreset === "zero-config"
                  ? "Ready to Talk"
                  : activePreset === "gemini-live"
                    ? "Gemini Live Setup & Voice"
                    : "Studio Cascade Provider & Voice"}
              </CardTitle>
              <CardDescription>
                {activePreset === "zero-config"
                  ? "No external accounts or API keys required."
                  : activePreset === "gemini-live"
                    ? "Connect one Google AI Studio key for ~0.4s real-time audio."
                    : "Pick a cloud voice provider or mix any STT and TTS engine."}
              </CardDescription>
            </div>
            {(lastLiveMs !== null || lastLatencyMs !== null) && (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                {lastLiveMs !== null && (
                  <span>
                    Handshake: <strong>{lastLiveMs} ms</strong>
                  </span>
                )}
                {lastLatencyMs !== null && (
                  <span>
                    Voice test: <strong>{lastLatencyMs} ms</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {activePreset === "zero-config" && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  Ready right now
                </div>
                <p className="text-xs text-muted-foreground">
                  Click the Voice Buddy orb icon in any chat composer or press{" "}
                  <kbd className="rounded border border-border bg-background px-1 py-0.5 text-[11px]">
                    Cmd/Ctrl+Shift+V
                  </kbd>
                  .
                </p>
              </div>
              <Button
                size="sm"
                onClick={() => void handleSaveAndTestCascadeVoice()}
                disabled={testingVoice}
              >
                <VolumeIcon className="size-4" />
                <span>{testingVoice ? "Playing…" : "Test Browser Voice"}</span>
              </Button>
            </div>
          )}

          {activePreset === "gemini-live" && (
            <>
              {renderProviderKeyCard("gemini")}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="vb-gemini-model"
                    className="text-xs font-medium text-foreground"
                  >
                    Gemini Live Model
                  </label>
                  <select
                    id="vb-gemini-model"
                    aria-label="Gemini Live model"
                    value={status.voices.geminiLiveModel}
                    disabled={savingPrefs}
                    onChange={(e) =>
                      void applyPreferences(
                        { geminiLiveModel: e.target.value },
                        `Gemini Live model: ${e.target.value}`,
                      )
                    }
                    className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
                  >
                    {!(GEMINI_LIVE_MODELS as readonly string[]).includes(
                      status.voices.geminiLiveModel,
                    ) && (
                      <option value={status.voices.geminiLiveModel}>
                        {status.voices.geminiLiveModel}
                      </option>
                    )}
                    {GEMINI_LIVE_MODEL_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="vb-gemini-voice"
                    className="text-xs font-medium text-foreground"
                  >
                    Gemini Live Voice
                  </label>
                  <select
                    id="vb-gemini-voice"
                    aria-label="Gemini Live voice"
                    value={status.voices.geminiLive}
                    onChange={(e) =>
                      void applyPreferences(
                        { geminiLiveVoice: e.target.value },
                        `Gemini Live voice: ${e.target.value}`,
                      )
                    }
                    className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
                  >
                    {GEMINI_VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {(() => {
                const liveCaps = getGeminiLiveModelCapabilities(
                  status.voices.geminiLiveModel,
                  status.voices.geminiLiveThinkingLevel,
                );
                if (!liveCaps.supportsThinkingLevel) return null;
                const effectiveLvl =
                  liveCaps.effectiveThinkingLevel ?? status.voices.geminiLiveThinkingLevel;
                const opts = THINKING_LEVEL_OPTIONS.filter((o) =>
                  liveCaps.allowedThinkingLevels.includes(o.id),
                );
                return (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        Live Thinking Depth ({status.voices.geminiLiveModel})
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {liveCaps.allowedThinkingLevels.includes("MINIMAL")
                          ? "Fast + Tools recommended for reliable BB agent delegation"
                          : "Extended thinking depth"}
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Gemini Live thinking level"
                      className={`grid gap-1.5 rounded-lg border border-border bg-muted/40 p-1 ${
                        opts.length === 3 ? "grid-cols-3" : "grid-cols-4"
                      }`}
                    >
                      {opts.map((opt) => {
                        const active = effectiveLvl === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={savingPrefs}
                            aria-pressed={active}
                            onClick={() =>
                              void applyPreferences(
                                { geminiLiveThinkingLevel: opt.id },
                                `Thinking depth: ${opt.label}`,
                              )
                            }
                            className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                              active
                                ? "bg-primary text-primary-foreground shadow-xs"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </>
          )}

          {activePreset === "studio-cascade" && (
            <>
              {/* Provider selector pills */}
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Cascade provider">
                {CASCADE_PROVIDER_TABS.map((tab) => {
                  const active = cascadeTab === tab.id;
                  return (
                    <Button
                      key={tab.id}
                      type="button"
                      size="sm"
                      role="tab"
                      aria-selected={active}
                      variant={active ? "default" : "outline"}
                      className="h-8 rounded-full px-3 text-xs"
                      onClick={() => void handleSelectCascadeTab(tab.id)}
                    >
                      {tab.label}
                    </Button>
                  );
                })}
              </div>

              {cascadeTab === "custom" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="vb-custom-stt"
                      className="text-xs font-medium text-foreground"
                    >
                      Speech-to-Text (STT)
                    </label>
                    <select
                      id="vb-custom-stt"
                      aria-label="Speech-to-Text provider"
                      value={status.sttProvider}
                      onChange={(e) =>
                        void applyPreferences(
                          { sttProvider: e.target.value as SttProviderId },
                          `STT provider: ${e.target.value}`,
                        )
                      }
                      className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                    >
                      {STT_PROVIDER_IDS.map((id) => (
                        <option key={id} value={id}>
                          {STT_OPTION_LABELS[id]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="vb-custom-tts"
                      className="text-xs font-medium text-foreground"
                    >
                      Text-to-Speech (TTS)
                    </label>
                    <select
                      id="vb-custom-tts"
                      aria-label="Text-to-Speech provider"
                      value={status.ttsProvider}
                      onChange={(e) =>
                        void applyPreferences(
                          { ttsProvider: e.target.value as TtsProviderId },
                          `TTS provider: ${e.target.value}`,
                        )
                      }
                      className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                    >
                      {TTS_PROVIDER_IDS.map((id) => (
                        <option key={id} value={id}>
                          {TTS_OPTION_LABELS[id]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Only render setup card(s) for active selected provider(s) */}
              {neededCloudProviders.map((prov) => renderProviderKeyCard(prov))}

              {/* Voice picker + Save & Test Voice */}
              <div className="flex flex-wrap items-end gap-3">
                {activeCloudTts && (
                  <div className="min-w-[220px] flex-1 space-y-1">
                    <label
                      htmlFor="vb-cascade-voice"
                      className="text-xs font-medium text-foreground"
                    >
                      Voice ({activeCloudTts})
                    </label>
                    <select
                      id="vb-cascade-voice"
                      aria-label="Cascade TTS voice"
                      value={currentVoiceId}
                      onChange={(e) => {
                        const fieldMap: Record<CloudTtsProviderId, keyof VoicePreferencesPatch> = {
                          yandex: "yandexVoice",
                          elevenlabs: "elevenlabsVoiceId",
                          openai: "openaiVoice",
                          google: "googleVoice",
                        };
                        void applyPreferences(
                          { [fieldMap[activeCloudTts]]: e.target.value },
                          `Voice updated: ${e.target.value}`,
                        );
                      }}
                      className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
                    >
                      {!voices.some((v) => v.id === currentVoiceId) && currentVoiceId && (
                        <option value={currentVoiceId}>{currentVoiceId} (current)</option>
                      )}
                      {voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                          {v.note ? ` — ${v.note}` : ""}
                        </option>
                      ))}
                    </select>
                    {voicesWarning && (
                      <p className="text-[11px] text-muted-foreground">{voicesWarning}</p>
                    )}
                  </div>
                )}

                <Button
                  size="sm"
                  onClick={() => void handleSaveAndTestCascadeVoice(activeCloudTts ?? undefined)}
                  disabled={testingVoice}
                >
                  <VolumeIcon className="size-4" />
                  <span>
                    {testingVoice
                      ? "Synthesizing…"
                      : activeCloudTts
                        ? "Save & Test Voice"
                        : "Test Browser Voice"}
                  </span>
                </Button>
              </div>
            </>
          )}

          {status.warnings.length > 0 && (
            <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
              {status.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 3: Default BB Agent (for new voice threads & background delegation) */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">Default BB Agent (for voice tasks)</CardTitle>
              <CardDescription className="text-xs">
                Pick which connected BB agent, model, and reasoning depth Voice Buddy uses for new
                voice sessions (Codex, Claude Code, Kimi, Antigravity, etc.).
              </CardDescription>
            </div>
            {hasCustomDefaultAgent && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingPrefs}
                onClick={() => {
                  pickerInteractionRef.current = false;
                  void applyPreferences(
                    {
                      defaultAgentProviderId: "",
                      defaultAgentModel: "",
                      defaultAgentReasoningLevel: "",
                    },
                    "Default BB Agent reset to Auto",
                  );
                }}
              >
                Reset to Auto
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {defaultAgentPickerValue ? (
            // React events from the picker's portaled popover still bubble
            // through this wrapper.
            <div
              className="contents"
              onPointerDownCapture={markPickerInteraction}
              onClickCapture={markPickerInteraction}
              onKeyDownCapture={markPickerInteraction}
            >
              <ProviderModelPicker
                value={defaultAgentPickerValue}
                allowProviderChange
                align="start"
                onChange={handleDefaultAgentChange}
              />
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              {hasCustomDefaultAgent
                ? `${status.defaultAgent.providerId || "auto"} / ${status.defaultAgent.model || "default"}${status.defaultAgent.reasoningLevel ? ` (${status.defaultAgent.reasoningLevel})` : ""}`
                : "Auto (inherits BB default provider)"}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {hasCustomDefaultAgent
              ? `Saved: ${status.defaultAgent.providerId || "auto"}${status.defaultAgent.model ? ` · ${status.defaultAgent.model}` : ""}${status.defaultAgent.reasoningLevel ? ` · ${status.defaultAgent.reasoningLevel}` : ""}`
              : "Auto — inherits from BB"}
          </span>
        </CardContent>
      </Card>

      {/* Step 4: Essential Conversation Controls (Compact 2-Column Row) */}
      <Card>
        <CardContent className="grid gap-4 py-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="vb-language" className="text-xs font-semibold text-foreground">
              Spoken Language
            </label>
            <select
              id="vb-language"
              aria-label="Spoken language"
              value={status.language}
              onChange={(e) =>
                void applyPreferences(
                  { language: e.target.value as VoiceLanguage },
                  "Spoken language updated",
                )
              }
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
            >
              <option value="auto">Auto-detect (English / Russian)</option>
              <option value="en-US">English</option>
              <option value="ru-RU">Russian (+ tech English)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="vb-input-mode" className="text-xs font-semibold text-foreground">
              Microphone Mode
            </label>
            <select
              id="vb-input-mode"
              aria-label="Microphone mode"
              value={status.inputMode}
              onChange={(e) =>
                void applyPreferences(
                  { inputMode: e.target.value as VoiceInputMode },
                  "Microphone mode updated",
                )
              }
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm text-foreground"
            >
              <option value="hands-free">Hands-Free (Auto VAD)</option>
              <option value="push-to-talk">Push-to-Talk (Hold Space or Orb)</option>
            </select>
          </div>
        </CardContent>
      </Card>

      {/* Step 4: Collapsible Advanced Audio & Prompt Tuning (Closed by Default) */}
      <details className="rounded-xl border border-border bg-card">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium text-foreground">
          <span className="flex items-center gap-2">
            <SettingsSlidersIcon className="size-4 text-muted-foreground" />
            <span>Advanced Audio & Prompt Tuning</span>
          </span>
          <span className="text-xs text-muted-foreground">Optional</span>
        </summary>

        <div className="space-y-4 border-t border-border px-4 py-4 text-xs">
          {/* Speech speed + barge-in */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="vb-speed" className="font-medium text-foreground">
                  Speech Speed (TTS)
                </label>
                <span className="tabular-nums text-muted-foreground">
                  {status.speechSpeed.toFixed(2)}x
                </span>
              </div>
              <input
                id="vb-speed"
                type="range"
                min={0.7}
                max={1.6}
                step={0.05}
                value={status.speechSpeed}
                onChange={(e) =>
                  void applyPreferences({ speechSpeed: Number(e.target.value) })
                }
                className="w-full accent-primary"
              />
            </div>

            <div className="space-y-2.5 pt-2">
              <div className="flex items-center gap-2.5">
                <input
                  id="vb-barge-in"
                  type="checkbox"
                  checked={status.bargeInEnabled}
                  onChange={(e) =>
                    void applyPreferences(
                      { bargeInEnabled: e.target.checked },
                      e.target.checked ? "Barge-in enabled" : "Barge-in disabled",
                    )
                  }
                  className="size-4 rounded border-border accent-primary"
                />
                <label htmlFor="vb-barge-in" className="font-medium text-foreground">
                  Allow Barge-In Interruption
                </label>
              </div>

              <div className="flex items-center gap-2.5">
                <input
                  id="vb-live-silence-gate"
                  type="checkbox"
                  checked={status.liveSilenceGating}
                  onChange={(e) =>
                    void applyPreferences(
                      { liveSilenceGating: e.target.checked },
                      e.target.checked
                        ? "Gemini Live silence gating enabled"
                        : "Gemini Live silence gating disabled",
                    )
                  }
                  className="size-4 rounded border-border accent-primary"
                />
                <label htmlFor="vb-live-silence-gate" className="font-medium text-foreground">
                  Gemini Live Silence Gating (saves audio tokens on pauses)
                </label>
              </div>
            </div>
          </div>

          {/* VAD tuning */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="vb-vad-sens" className="font-medium text-foreground">
                VAD Sensitivity (Noise Multiplier: {status.vadSensitivity.toFixed(1)})
              </label>
              <input
                id="vb-vad-sens"
                type="range"
                min={1.5}
                max={5.0}
                step={0.1}
                value={status.vadSensitivity}
                onChange={(e) =>
                  void applyPreferences({ vadSensitivity: Number(e.target.value) })
                }
                className="w-full accent-primary"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="vb-vad-silence" className="font-medium text-foreground">
                VAD End-of-Speech Pause ({status.vadSilenceMs} ms)
              </label>
              <input
                id="vb-vad-silence"
                type="range"
                min={400}
                max={2500}
                step={50}
                value={status.vadSilenceMs}
                onChange={(e) =>
                  void applyPreferences({ vadSilenceMs: Number(e.target.value) })
                }
                className="w-full accent-primary"
              />
            </div>
          </div>

          {/* Model & Endpoint overrides */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="vb-gemini-model" className="font-medium text-foreground">
                Gemini Live Model ID
              </label>
              <div className="flex gap-1.5">
                <Input
                  id="vb-gemini-model"
                  value={geminiModelDraft}
                  onChange={(e) => setGeminiModelDraft(e.target.value)}
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingPrefs || geminiModelDraft.trim() === status.voices.geminiLiveModel}
                  onClick={() =>
                    void applyPreferences(
                      { geminiLiveModel: geminiModelDraft.trim() },
                      "Gemini Live model updated",
                    )
                  }
                >
                  Save
                </Button>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="vb-openai-url" className="font-medium text-foreground">
                OpenAI Base URL
              </label>
              <div className="flex gap-1.5">
                <Input
                  id="vb-openai-url"
                  value={openaiBaseUrlDraft}
                  onChange={(e) => setOpenaiBaseUrlDraft(e.target.value)}
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingPrefs || openaiBaseUrlDraft.trim() === status.openaiBaseUrl}
                  onClick={() =>
                    void applyPreferences(
                      { openaiBaseUrl: openaiBaseUrlDraft.trim() },
                      "OpenAI Base URL updated",
                    )
                  }
                >
                  Save
                </Button>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="vb-openai-tts-model" className="font-medium text-foreground">
                OpenAI TTS Model
              </label>
              <select
                id="vb-openai-tts-model"
                value={status.voices.openaiTtsModel}
                onChange={(e) =>
                  void applyPreferences(
                    {
                      openaiTtsModel: e.target.value as
                        | "gpt-4o-mini-tts"
                        | "tts-1"
                        | "tts-1-hd",
                    },
                    "OpenAI TTS model updated",
                  )
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="gpt-4o-mini-tts">gpt-4o-mini-tts</option>
                <option value="tts-1">tts-1</option>
                <option value="tts-1-hd">tts-1-hd</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="vb-openai-stt-model" className="font-medium text-foreground">
                OpenAI STT Model
              </label>
              <select
                id="vb-openai-stt-model"
                value={status.voices.openaiSttModel}
                onChange={(e) =>
                  void applyPreferences(
                    {
                      openaiSttModel: e.target.value as
                        | "gpt-4o-mini-transcribe"
                        | "whisper-1",
                    },
                    "OpenAI STT model updated",
                  )
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                <option value="gpt-4o-mini-transcribe">gpt-4o-mini-transcribe</option>
                <option value="whisper-1">whisper-1</option>
              </select>
            </div>
          </div>

          {/* Voice System Prompt */}
          <div className="space-y-1.5">
            <label htmlFor="vb-sys-prompt" className="font-medium text-foreground">
              Voice System Prompt
            </label>
            <textarea
              id="vb-sys-prompt"
              rows={3}
              value={systemPromptDraft}
              onChange={(e) => setSystemPromptDraft(e.target.value)}
              className="w-full rounded-md border border-border bg-background p-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={savingPrefs || systemPromptDraft.trim() === status.voiceSystemPrompt}
                onClick={() =>
                  void applyPreferences(
                    { voiceSystemPrompt: systemPromptDraft.trim() },
                    "Voice system prompt saved",
                  )
                }
              >
                Save Prompt
              </Button>

              <Button
                size="sm"
                variant="ghost"
                disabled={savingPrefs}
                onClick={() => void handleResetDefaults()}
              >
                Reset Advanced Settings to Defaults
              </Button>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
