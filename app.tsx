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
  app.composer.customize({
    id: "voice-buddy-composer",
    scopes: ["thread", "new-thread"],
    actions: [
      {
        id: "open-voice-buddy",
        component: VoiceBuddyComposerButton,
      },
    ],
  });

  app.composer.experimental_registerCommand({
    id: "open-voice-buddy",
    title: "Open Voice Buddy",
    defaultShortcut: { key: "v", mod: true, shift: true },
    run({ composer }) {
      voiceBus.open({
        scope: composer.scope,
        selection: extractSelection(composer),
      });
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
