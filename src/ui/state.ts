/** Reactive UI state shared between the game controller and Preact components. */
import { signal } from '@preact/signals';
import type { DisasterKind, PlantKind, RoadKind } from '../config/balance';
import type { CitySummary, DataMapKind, HudStats, QueryResult } from '../shared/protocol';
import type { GameMessage, LoseReason, ZoneKind } from '../shared/types';
import { type GlobalSettings, loadSettings } from '../game/settings';

export type Screen = 'menu' | 'newgame' | 'loading' | 'game';
export type ToolId = 'pan' | 'query' | 'bulldoze' | 'road' | 'raise' | 'lower' | 'level' | 'water' | 'treesAdd' | 'treesRemove' | 'plop'
  | 'zone' | 'dezone' | 'powerLine' | 'plant' | 'rail' | 'pipe' | 'subway' | 'onramp' | 'civic' | 'business'
  | 'reward' | 'disaster' | 'dispatch';
export type DialogId = null | 'save' | 'load' | 'settings' | 'menu' | 'help' | 'gallery' | 'budget' | 'graphs' | 'cityhall';
/** Which City Hall tab is showing. */
export const cityHallTab = signal<'advisors' | 'ordinances' | 'petitions' | 'deals'>('advisors');

export interface ToolState {
  id: ToolId;
  brush: number;
  plop: { zone: ZoneKind; density: 1 | 2 | 3; size: number };
  zone: { kind: ZoneKind; density: 1 | 2 | 3 };
  plant: PlantKind;
  road: RoadKind;
  /** Service, utility, park or transit building to place (BALANCE.civic key). */
  civic: string;
  /** Signed business deal being placed (BALANCE.business key). */
  business: string;
  /** Reward building, landmark or arcology being placed (BALANCE.rewards key). */
  reward: string;
  /** Disaster to start where the player clicks. */
  disaster: DisasterKind;
  /** Emergency unit to dispatch. */
  unit: 'fire' | 'police';
}

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success' | 'warning';
  text: string;
}

export const screen = signal<Screen>('menu');
export const loadingText = signal('Loading…');
export const stats = signal<HudStats | null>(null);
export const tool = signal<ToolState>({
  id: 'pan', brush: 1, plop: { zone: 'res', density: 1, size: 1 }, zone: { kind: 'res', density: 1 }, plant: 'coal',
  road: 'road', civic: 'police', business: '', reward: 'statue', disaster: 'fire', unit: 'fire',
});
/** A game message as the UI tracks it (id = arrival order, for the scrolling ticker). */
export interface UiMessage extends GameMessage {
  id: number;
}
export const messages = signal<UiMessage[]>([]);
let messageSeq = 1;
/** Add messages from the simulation (keeps the last 60 for the message log). */
export function pushMessages(m: GameMessage[]): void {
  if (!m.length) return;
  messages.value = [...messages.value, ...m.map((x) => ({ ...x, id: messageSeq++ }))].slice(-60);
}
export const toasts = signal<Toast[]>([]);
export const cursorInfo = signal<{ text: string; x: number; y: number; bad?: boolean } | null>(null);
export const dialog = signal<DialogId>(null);
export const settings = signal<GlobalSettings>(loadSettings());
export const fps = signal(0);
export const zoomLevel = signal(1);
export const rotationSig = signal(0);
/** Which toolbar flyout is open (closed when the player clicks the map). */
export const flyout = signal<null | 'land' | 'plop' | 'zone' | 'power' | 'roads' | 'water' | 'garbage' | 'services' | 'parks' | 'transit' | 'data' | 'rewards' | 'disasters'>(null);
/** Underground view (pipes and subways) on/off. */
export const undergroundSig = signal(false);
/** Data map overlay being shown. */
export const dataMapSig = signal<DataMapKind | null>(null);
/** Win / game-over screen. */
export const endScreen = signal<null | { kind: 'won' | 'lost'; reason?: LoseReason; summary: CitySummary }>(null);
/** Result of the last query click. */
export const queryInfo = signal<null | (QueryResult & { x: number; y: number })>(null);

let toastId = 1;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3500): void {
  const t = { id: toastId++, kind, text };
  toasts.value = [...toasts.value.slice(-4), t];
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== t.id);
  }, ms);
}
