import { useSyncExternalStore } from "react";
import type { VoiceScope, VoiceSelection } from "../shared/protocol.js";

export interface VoiceLaunchRequest {
  launchId: number;
  scope: VoiceScope;
  selection: VoiceSelection;
}

export interface VoiceBusSnapshot {
  open: boolean;
  request: VoiceLaunchRequest | null;
}

let currentSnapshot: VoiceBusSnapshot = { open: false, request: null };
let nextLaunchId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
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

  close(): void {
    if (!currentSnapshot.open) return;
    currentSnapshot = { open: false, request: null };
    emit();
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
