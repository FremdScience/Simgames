/**
 * Messages between the main thread (UI/renderer) and the simulation worker.
 */
import type { SpeedName } from '../config/balance';
import type { Building, GameMessage, GoalConfig, NewGameParams, Phase, ZoneKind } from './types';

export type TerraformOp = 'raise' | 'lower' | 'level' | 'water';

export type Command =
  | { type: 'terraform'; op: TerraformOp; cx: number; cy: number; radius: number; level?: number; stroke?: number }
  | { type: 'trees'; op: 'add' | 'remove'; x: number; y: number; radius: number; stroke?: number }
  | { type: 'road'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'bulldoze'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'plop'; zone: ZoneKind; density: 1 | 2 | 3; x: number; y: number; size: number }
  | { type: 'undo' }
  | { type: 'foundCity' }
  | { type: 'setAutosave'; years: number };

export interface CommandResult {
  ok: boolean;
  message?: string;
  cost?: number;
}

/** Everything the renderer needs to draw the world, sent once on start/load. */
export interface WorldInit {
  n: number;
  waterLevel: number;
  heights: Uint8Array;
  trees: Uint8Array;
  transport: Uint8Array;
  zones: Uint8Array;
  bldg: Uint32Array;
  buildings: Building[];
}

/** Incremental world changes since the last delta. */
export interface WorldDelta {
  cornerIdx: Int32Array;
  cornerVal: Uint8Array;
  tileIdx: Int32Array;
  trees: Uint8Array;
  transport: Uint8Array;
  zones: Uint8Array;
  bldg: Uint32Array;
  /** Building changes in the order they happened. */
  buildings: BuildingOp[];
}

export type BuildingOp = { op: 'add'; b: Building } | { op: 'remove'; id: number };

export interface HudStats {
  phase: Phase;
  day: number;
  year: number;
  month: number;
  funds: number;
  population: number;
  speed: SpeedName;
  canUndo: boolean;
  cityName: string;
  mayorName: string;
  difficulty: string;
  goal: GoalConfig;
  startYear: number;
  autosaveYears: number;
}

export type ToWorker =
  | { type: 'new'; params: NewGameParams }
  | { type: 'load'; save: unknown }
  | { type: 'cmd'; id: number; cmd: Command }
  | { type: 'speed'; speed: SpeedName }
  | { type: 'snapshot'; reqId: number };

export type FromWorker =
  | { type: 'ready'; world: WorldInit; stats: HudStats }
  | { type: 'delta'; delta: WorldDelta }
  | { type: 'stats'; stats: HudStats }
  | { type: 'cmdResult'; id: number; result: CommandResult }
  | { type: 'snapshot'; reqId: number; save: unknown }
  | { type: 'messages'; messages: GameMessage[] }
  | { type: 'yearStart'; year: number }
  | { type: 'error'; message: string };
