import { create } from "zustand";

/** A local filter selection copied from one component, to paste into another. */
export type LocalFilterClip = {
  params: Record<string, string>;
  /** The event log it was copied from; values may not exist in another log. */
  fileId: string | null;
};

const STORAGE_KEY = "totem_local_filter_clipboard";

function load(): LocalFilterClip | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const clip = raw ? JSON.parse(raw) : null;
    return clip && typeof clip.params === "object" && clip.params ? clip : null;
  } catch {
    return null;
  }
}

/**
 * Shared by every local filter dropdown, including the ones in dashboard
 * widgets (separate React roots, same module). Kept in localStorage so a
 * copy survives navigating between pages and reloading.
 */
export const useLocalFilterClipboard = create<{
  clip: LocalFilterClip | null;
  copy: (clip: LocalFilterClip) => void;
}>((set) => ({
  clip: load(),
  copy: (clip) => {
    set({ clip });
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clip));
    } catch {
      // Storage full or blocked: the copy still works for this session.
    }
  },
}));
