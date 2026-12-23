import {
  definePluginApp,
  useComposer,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { VoiceSelection } from "./src/shared/protocol.js";
import { SettingsSection } from "./src/app/SettingsSection.js";
import { VoiceOverlay } from "./src/app/VoiceOverlay.js";
import { VoiceBuddyIcon } from "./src/app/icons.js";
import { voiceBus } from "./src/app/voice-bus.js";

function extractSelection(composer: PluginComposerApi): VoiceSelection {
  const sel = composer.selection;
  if (!sel) return null;
  return {
    ...(sel.projectId ? { projectId: sel.projectId } : {}),
    ...(sel.environment
      ? { environment: sel.environment as unknown as Record<string, unknown> }
      : {}),
    ...(sel.providerId ? { providerId: sel.providerId } : {}),
    ...(sel.model ? { model: sel.model } : {}),
    ...(sel.reasoningLevel ? { reasoningLevel: sel.reasoningLevel } : {}),
    ...(sel.serviceTier ? { serviceTier: sel.serviceTier } : {}),
    ...(sel.permissionMode ? { permissionMode: sel.permissionMode } : {}),
  };
}

function VoiceBuddyComposerButton() {
  const composer = useComposer();

  const handleOpen = () => {
    voiceBus.open({
      scope: composer.scope,
      selection: extractSelection(composer),
    });
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Open Voice Buddy"
      onClick={handleOpen}
      className="size-8 rounded-full text-muted-foreground hover:bg-primary/15 hover:text-primary"
    >
      <VoiceBuddyIcon className="size-4" />
    </Button>
  );
}

export default definePluginApp((app) => {
  // Primary app-wide entry point in BB's sidebar footer (works from any screen)
  app.slots.sidebarFooterAction({
    id: "open-voice-buddy",
    title: "Open BB Voice Buddy",
    icon: "voice-buddy",
    run() {
      voiceBus.openAuto();
    },
  });

  // In-thread composer button only (keeps New Thread prompt area clean; inherits thread's model)
  app.composer.customize({
    id: "voice-buddy-composer",
    scopes: ["thread"],
    actions: [
      {
        id: "open-voice-buddy",
        component: VoiceBuddyComposerButton,
      },
    ],
  });

  // Global command + Cmd/Ctrl+Shift+V shortcut (works across every BB surface)
  app.commands.register({
    id: "open-voice-buddy",
    title: "Open BB Voice Buddy",
    defaultShortcut: { key: "v", mod: true, shift: true },
    run({ threadId, projectId }) {
      voiceBus.openAuto({ threadId, projectId });
    },
  });

  // Command palette action to toggle mute even while minimized
  // (keyboard shortcut Alt/Option+M is handled directly in VoiceOverlay to avoid browser Cmd+Shift+M conflicts)
  app.commands.register({
    id: "toggle-voice-buddy-mute",
    title: "Toggle BB Voice Buddy Mute",
    run() {
      voiceBus.toggleMute();
    },
  });

  app.slots.experimental_appOverlay({
    id: "voice-buddy-overlay",
    component: VoiceOverlay,
  });

  app.slots.settingsSection({
    id: "voice-buddy-studio",
    title: "Guided Setup & Voice Studio",
    description:
      "Pick how you want to talk, test your voice in one click, and get talking in under a minute.",
    component: SettingsSection,
  });
});
