# BB Voice Buddy (`bb-plugin-voice-buddy`)

Full-duplex real-time voice overlay for [BB](https://getbb.app) coding agents with reactive audio orb, live captions, barge-in interruption, and non-blocking background BB task delegation.

## Highlights

- **Instant Zero-Config Mode:** Starts working immediately after install with BB's built-in transcription and browser speech synthesis (auto-detecting English and Russian).
- **Gemini Live Hybrid Mode (~0.4s):** Native speech-to-speech via Google Gemini Live that delegates repository, terminal, email, calendar, and MCP work to your BB agent. Tasks taking longer than 3.5 seconds automatically promote to a non-blocking background status pill so you can keep talking without cancelling the BB task.
- **Studio Cascade Mode:** Talk directly to your thread's exact model (Claude, Codex, Gemini, etc.) using OpenAI, ElevenLabs, Yandex SpeechKit v3, Google Cloud Chirp 3 HD, or any custom STT/TTS mix.
- **Guided Setup & Voice Studio:** Pick a preset card in Settings, paste an optional API key with direct provider instructions, select a voice, and run a one-click live test.
- **Server-Side Secret Storage:** API keys stay in `0600` secret files on the BB server (`<dataDir>/plugins/voice-buddy/secrets/`) and are never returned to the browser.

## Installation

Install directly from Git in BB:

```bash
bb plugin install git:https://github.com/docomoz/bb-plugin-voice-buddy.git@^0.1.0 --yes
```

Open any thread or new-thread composer and click the **Voice Buddy** orb icon, or press `Cmd/Ctrl+Shift+V`.

## Keyboard Shortcuts (Inside Overlay)

| Shortcut | Action |
| :--- | :--- |
| `Cmd/Ctrl+Shift+V` | Open BB Voice Buddy |
| `M` | Mute / unmute microphone |
| `Space` (hold) | Push-to-Talk when in Push-to-Talk mode |
| `Esc` | Close overlay |

## CLI Commands

```bash
bb voice-buddy status [--json]
bb voice-buddy config show [--json]
bb voice-buddy config set <key> <value>
bb voice-buddy config reset
bb voice-buddy test --gemini-live [--model <id>] [--voice <name>] [--json]
bb voice-buddy test --tts --provider <yandex|elevenlabs|openai|google> [--voice <id>] [--json]
```

To set a secret API key from CLI:

```bash
bb voice-buddy config set geminiApiKey <AI_STUDIO_KEY>
bb voice-buddy config set voiceEngine gemini-live
bb voice-buddy test --gemini-live
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run check:marketplace
```

## License

MIT
