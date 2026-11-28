/** Reactive UI state shared between the game controller and Preact components. */
import { signal } from '@preact/signals';
import type { HudStats } from '../shared/protocol';
import type { GameMessage, ZoneKind } from '../shared/types';
import { type GlobalSettings, loadSettings } from '../game/settings';

export type Screen = 'menu' | 'newgame' | 'loading' | 'game';
export type ToolId = 'pan' | 'query' | 'bulldoze' | 'road' | 'raise' | 'lower' | 'level' | 'water' | 'treesAdd' | 'treesRemove' | 'plop';
export type DialogId = null | 'save' | 'load' | 'settings' | 'menu' | 'help' | 'gallery';

export interface ToolState {
  id: ToolId;
  brush: number;
  plop: { zone: ZoneKind; density: 1 | 2 | 3; size: number };
}

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success' | 'warning';
  text: string;
}

export const screen = signal<Screen>('menu');
export const loadingText = signal('Loading…');
export const stats = signal<HudStats | null>(null);
export const tool = signal<ToolState>({ id: 'pan', brush: 1, plop: { zone: 'res', density: 1, size: 1 } });
export const messages = signal<GameMessage[]>([]);
export const toasts = signal<Toast[]>([]);
export const cursorInfo = signal<{ text: string; x: number; y: number; bad?: boolean } | null>(null);
export const dialog = signal<DialogId>(null);
export const settings = signal<GlobalSettings>(loadSettings());
export const fps = signal(0);
export const zoomLevel = signal(1);
export const rotationSig = signal(0);
/** Which toolbar flyout is open (closed when the player clicks the map). */
export const flyout = signal<null | 'land' | 'plop'>(null);

let toastId = 1;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3500): void {
  const t = { id: toastId++, kind, text };
  toasts.value = [...toasts.value.slice(-4), t];
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== t.id);
  }, ms);
}
