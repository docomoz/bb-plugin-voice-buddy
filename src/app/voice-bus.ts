import { useSyncExternalStore } from "react";
import type { VoiceScope, VoiceSelection } from "../shared/protocol.js";

export interface VoiceLaunchHint {
  threadId?: string | null;
  projectId?: string | null;
}

export interface VoiceLaunchRequest {
  launchId: number;
  scope: VoiceScope | null;
  selection: VoiceSelection;
  hint?: VoiceLaunchHint;
}

export interface VoiceBusSnapshot {
  open: boolean;
  request: VoiceLaunchRequest | null;
}

export type VoiceBusAction = { type: "toggle-mute" };

let currentSnapshot: VoiceBusSnapshot = { open: false, request: null };
let nextLaunchId = 1;
const listeners = new Set<() => void>();
const actionListeners = new Set<(action: VoiceBusAction) => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function emitAction(action: VoiceBusAction): void {
  for (const listener of actionListeners) {
    listener(action);
  }
}

export const voiceBus = {
  open(params: { scope: VoiceScope; selection?: VoiceSelection }): void {
    currentSnapshot = {
      open: true,
      request: {
        launchId: nextLaunchId++,
        scope: params.scope,
        selection: params.selection ?? null,
      },
    };
    emit();
  },

  /**
   * Opens Voice Buddy from an app-wide surface (sidebar footer or global command)
   * without an explicit composer handle; VoiceOverlay resolves the active thread,
   * project, and composer model/provider selection dynamically via SDK hooks.
   */
  openAuto(hint?: VoiceLaunchHint): void {
    currentSnapshot = {
      open: true,
      request: {
        launchId: nextLaunchId++,
        scope: null,
        selection: null,
        hint,
      },
    };
    emit();
  },

  close(): void {
    if (!currentSnapshot.open) return;
    currentSnapshot = { open: false, request: null };
    emit();
  },

  toggleMute(): void {
    if (!currentSnapshot.open) return;
    emitAction({ type: "toggle-mute" });
  },

  onAction(listener: (action: VoiceBusAction) => void): () => void {
    actionListeners.add(listener);
    return () => {
      actionListeners.delete(listener);
    };
  },

  getSnapshot(): VoiceBusSnapshot {
    return currentSnapshot;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useVoiceBus(): VoiceBusSnapshot {
  return useSyncExternalStore(
    voiceBus.subscribe,
    voiceBus.getSnapshot,
    voiceBus.getSnapshot,
  );
}
