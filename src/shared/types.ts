import type { Difficulty } from '../config/balance';

export type Rotation = 0 | 1 | 2 | 3;
export type Phase = 'terraform' | 'running' | 'won' | 'lost';
export type ZoneKind = 'res' | 'com' | 'ind';

export type GoalType = 'none' | 'population' | 'treasury' | 'approval' | 'landmark';

export interface GoalConfig {
  type: GoalType;
  /** Population count, dollars, or approval percent depending on type. */
  target: number;
  /** For landmark goals: the reward building id (enabled in Phase 5). */
  landmark?: string;
  /** Optional deadline: the goal must be met before Jan 1 of this year. */
  deadlineYear?: number | null;
}

export interface TerrainParams {
  mode: 'generated' | 'flat';
  seed: number;
  /** 0..1 sliders */
  hills: number;
  water: number;
  trees: number;
}

export interface NewGameParams {
  cityName: string;
  mayorName: string;
  difficulty: Difficulty;
  size: number;
  terrain: TerrainParams;
  startYear: number;
  goal: GoalConfig;
}

export interface CityMeta {
  cityName: string;
  mayorName: string;
  difficulty: Difficulty;
  startYear: number;
  goal: GoalConfig;
  terrain: TerrainParams;
  createdAt: string;
}

/** A placed building. Footprints are square: size x size tiles starting at (x, y). */
export interface Building {
  id: number;
  /** Catalog key, e.g. "res-1" (zone-density) or a civic/landmark id. */
  kind: string;
  zone: ZoneKind | 'civic';
  density: 1 | 2 | 3;
  x: number;
  y: number;
  size: number;
  /** Which way the front faces in world space: 0:-y 1:+x 2:+y 3:-x */
  facing: Rotation;
  /** Index into the visual variant pool for this kind/size. */
  variant: number;
  /** Height level of the foundation top. */
  baseHeight: number;
  builtDay: number;
}

/** Per-city settings that travel with the save file. */
export interface CitySettings {
  autosaveYears: number;
}

export interface MonthlyRecord {
  day: number;
  funds: number;
  income: number;
  expenses: number;
  population: number;
}

/** Transport layer values (one per tile). Later phases add more kinds. */
export const TRANSPORT_NONE = 0;
export const TRANSPORT_ROAD = 1;

export interface GameMessage {
  kind: 'info' | 'warning' | 'success' | 'news';
  text: string;
  day: number;
}
