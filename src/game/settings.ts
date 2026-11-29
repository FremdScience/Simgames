/** Global (per-browser) settings. City-specific settings live in the save file. */
export type Quality = 'low' | 'medium' | 'high';

export interface GlobalSettings {
  quality: Quality;
  edgeScroll: boolean;
  showFps: boolean;
  /** Keyboard / edge scroll speed multiplier (0.5..2.5). */
  scrollSpeed: number;
}

const KEY = 'simbuilder.settings.v1';
const DEFAULTS: GlobalSettings = { quality: 'high', edgeScroll: false, showFps: false, scrollSpeed: 1 };

export function loadSettings(): GlobalSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // Storage unavailable (private mode etc.) — use defaults.
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: GlobalSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Ignore: settings just won't persist.
  }
}

/** Sprite resolution for buildings/trees and the cap for ground textures. */
export function qualityRes(q: Quality): { obj: number; groundMax: number } {
  switch (q) {
    case 'low': return { obj: 1, groundMax: 1 };
    case 'medium': return { obj: 1, groundMax: 2 };
    default: return { obj: 2, groundMax: 2 };
  }
}
