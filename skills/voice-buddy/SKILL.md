---
name: voice-buddy
description: "Full-duplex BB Voice Buddy overlay: Hybrid Gemini Live (~0.4s speech-to-speech with background BB agent delegation) and Cascade STT/TTS (OpenAI, ElevenLabs, Yandex SpeechKit v3, Google Cloud, or Zero-Config)."
---

# BB Voice Buddy

The `voice-buddy` plugin adds a fullscreen voice conversation overlay with a reactive audio orb, live captions, barge-in interruption, and non-blocking background BB task delegation.

## Voice Engines

1. **Instant Zero-Config (`voiceEngine: "cascade"`, `sttProvider: "bb-builtin"`, `ttsProvider: "browser"`):** Works immediately after install with zero API keys using BB built-in transcription and browser speech synthesis.
2. **Gemini Live Hybrid (`voiceEngine: "gemini-live"`):** Native ~0.4s speech-to-speech via Google Gemini 4 Live that delegates workspace, repository, terminal, email, calendar, and MCP tasks to the active BB agent via `ask_bb_agent`, `get_bb_thread_status`, and `cancel_bb_agent_task`. Tasks taking longer than ~0.9 seconds automatically promote to the background with natural spoken progress bridges so the live conversation stays open and uninterrupted.
3. **Studio Cascade (`voiceEngine: "cascade"`):** Talks directly to your thread's exact coding model (Claude, Codex, Gemini, etc.) through `STT → BB Agent → Streaming TTS` using OpenAI, ElevenLabs, Yandex SpeechKit v3, Google Cloud, or a custom STT/TTS mix.

## CLI Commands

- `bb voice-buddy status [--json]` — show active engine, STT/TTS providers, key status, and active voice sessions.
- `bb voice-buddy config show [--json]` — show all non-secret voice preferences stored in plugin KV.
- `bb voice-buddy config set <key> <value>` — update a preference (for example `voiceEngine`, `sttProvider`, `ttsProvider`, `language`, `inputMode`, `geminiLiveModel`, `geminiLiveThinkingLevel`, `geminiLiveVoice`, `defaultAgentProviderId`, `defaultAgentModel`, `defaultAgentReasoningLevel`).
- `bb voice-buddy config clear-agent` — clear the saved Default BB Agent back to auto (inherit from BB).
- `bb voice-buddy config reset` — reset all non-secret preferences to defaults.
- `bb voice-buddy test --gemini-live [--model <id>] [--voice <name>] [--json]` — verify the Gemini Live WebSocket handshake and measure RTT.
- `bb voice-buddy test --tts [--provider <yandex|elevenlabs|openai|google>] [--voice <id>] [--out <path>] [--json]` — run a live cloud TTS synthesis check.

## Secret API Keys

API keys are stored server-side in `0600` files under `<dataDir>/plugins/voice-buddy/secrets/` and are never sent back to the browser. Configure them in **Settings → Plugins → BB Voice Buddy** or via CLI:

```bash
bb voice-buddy config set geminiApiKey <AI_STUDIO_KEY>
bb voice-buddy config set voiceEngine gemini-live
bb voice-buddy test --gemini-live
```
