/**
 * The complete, authoritative city state. Everything in here is saved.
 * Derived caches (network components, etc.) live elsewhere and are rebuilt on load.
 */
import { BALANCE } from '../config/balance';
import type {
  Building, CityMeta, CitySettings, GameMessage, MonthlyRecord, NewGameParams, Phase,
} from '../shared/types';
import { generateTerrain } from './terrain/generate';

export interface CityState {
  meta: CityMeta;
  phase: Phase;
  /** Days elapsed since Jan 1 of meta.startYear. */
  day: number;
  funds: number;
  rngState: number[];
  n: number;
  waterLevel: number;
  heights: Uint8Array;
  trees: Uint8Array;
  transport: Uint8Array;
  zones: Uint8Array;
  bldg: Uint32Array;
  buildings: Map<number, Building>;
  nextBuildingId: number;
  history: MonthlyRecord[];
  messages: GameMessage[];
  settings: CitySettings;
  /** Running totals for the current month (reset monthly). */
  month: { income: number; expenses: number };
}

export function createCityState(params: NewGameParams): CityState {
  const n = params.size;
  const t = generateTerrain(n, params.terrain);
  return {
    meta: {
      cityName: params.cityName.trim() || 'New City',
      mayorName: params.mayorName.trim() || 'Mayor',
      difficulty: params.difficulty,
      startYear: params.startYear,
      goal: params.difficulty === 'sandbox' ? { type: 'none', target: 0 } : params.goal,
      terrain: { ...params.terrain },
      createdAt: new Date(0).toISOString(),
    },
    phase: 'terraform',
    day: 0,
    funds: BALANCE.difficulty[params.difficulty].startFunds,
    rngState: [],
    n,
    waterLevel: BALANCE.map.waterLevel,
    heights: t.heights,
    trees: t.trees,
    transport: new Uint8Array(n * n),
    zones: new Uint8Array(n * n),
    bldg: new Uint32Array(n * n),
    buildings: new Map(),
    nextBuildingId: 1,
    history: [],
    messages: [],
    settings: { autosaveYears: BALANCE.save.defaultAutosaveYears },
    month: { income: 0, expenses: 0 },
  };
}

export function dateOf(state: Pick<CityState, 'day' | 'meta'>): { year: number; month: number; dayOfMonth: number } {
  const dpm = BALANCE.time.daysPerMonth;
  const mpy = BALANCE.time.monthsPerYear;
  const totalMonths = Math.floor(state.day / dpm);
  return {
    year: state.meta.startYear + Math.floor(totalMonths / mpy),
    month: totalMonths % mpy,
    dayOfMonth: (state.day % dpm) + 1,
  };
}

export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
