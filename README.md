# BB Voice Buddy (`bb-plugin-voice-buddy`)

Full-duplex real-time voice overlay and floating mini player for [BB](https://getbb.app) coding agents with a GPU-rendered WebGL 3D iridescent audio orb, optional live captions, barge-in interruption, and non-blocking background BB task delegation.

![BB Voice Buddy fullscreen voice overlay with WebGL 3D orb](./screenshots/voice-overlay.png)

## Floating Mini Player

Keep talking while reading diffs, running commands, or editing inside your BB thread — minimize the overlay into a draggable Liquid Glass floating widget with a live compact 52px WebGL orb and background BB Agent progress strip:

![BB Voice Buddy floating Liquid Glass mini player over a BB thread](./screenshots/mini-player.png)

## Mobile Web Support

Works seamlessly on mobile browsers with responsive touch controls in both fullscreen voice mode and floating mini-player mode over your thread:

![BB Voice Buddy on mobile — fullscreen dark overlay and light floating mini player](./screenshots/mobile-view.png)

## Highlights

- **WebGL 3D Iridescent Audio Orb:** Custom GPU shader with dynamic floating hues, dual-layer refracted silk caustics, acoustic pulse ripples, and seamless phase handoff between fullscreen and floating mini player.
- **Instant Zero-Config Mode:** Starts working immediately after install with BB's built-in transcription and browser speech synthesis (auto-detecting English and Russian).
- **Gemini Live Hybrid Mode (~0.4s):** Native speech-to-speech via Google Gemini 4 Live with sliding context window compression, session resumption rollover on long conversations, and client-side silence gating. Tasks taking longer than ~0.9s automatically promote to a non-blocking background status pill with natural conversational progress bridges so you never hear dead silence.
- **Studio Cascade Mode:** Talk directly to your thread's exact model (Claude, Codex, Gemini, etc.) using OpenAI, ElevenLabs, Yandex SpeechKit v3, Google Cloud Chirp 3 HD, or any custom STT/TTS mix.
- **Guided Setup & Voice Studio:** Pick a preset card in Settings, paste an optional API key with direct provider instructions, select a voice, and run a one-click live test.
- **Server-Side Secret Storage:** API keys stay in `0600` secret files on the BB server (`<dataDir>/plugins/voice-buddy/secrets/`) and are never returned to the browser.

![BB Voice Buddy Guided Setup & Voice Studio](./screenshots/guided-setup.png)

## Installation

Install directly from Git in BB:

```bash
bb plugin install git:https://github.com/docomoz/bb-plugin-voice-buddy.git@semver:>=0.1.0 --yes
```

Click the **Voice** button in the BB sidebar footer, press `Cmd/Ctrl+Shift+V` from anywhere, or click the **Voice Buddy** orb icon inside any open thread composer.

## Keyboard Shortcuts

| Shortcut | Scope | Action |
| :--- | :--- | :--- |
| `Cmd/Ctrl+Shift+V` | Anywhere in BB | Open BB Voice Buddy |
| `Alt/Option+M` | Anywhere in BB (incl. mini player) | Mute / unmute microphone |
| `Alt/Option+Space` (hold) | Anywhere in BB (incl. mini player) | Push-to-Talk when in Push-to-Talk mode |
| `Space` (hold) | Fullscreen overlay | Push-to-Talk when in Push-to-Talk mode |
| `M` | Fullscreen overlay | Mute / unmute microphone |
| `Esc` | Fullscreen overlay | Close overlay |

*(When minimized to the floating mini player, bare `Esc`, `M`, and `Space` are released so you can type and navigate threads freely, while `Alt/Option+M` and `Alt/Option+Space` remain active.)*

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
