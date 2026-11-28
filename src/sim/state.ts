/**
 * The complete, authoritative city state. Everything in here is saved.
 * Derived caches (power network, etc.) live elsewhere and are rebuilt on load.
 */
import { BALANCE } from '../config/balance';
import type {
  Budget, Building, CityMeta, CitySettings, CityStats, Demand, GameMessage, GoalState, Loan, MonthReport,
  MonthlyRecord, NewGameParams, Phase,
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
  /** Power line layer (1 = line). */
  power: Uint8Array;
  bldg: Uint32Array;
  /** Derived each month but saved so a loaded city looks the same immediately. */
  landValue: Uint8Array;
  pollution: Uint8Array;
  buildings: Map<number, Building>;
  nextBuildingId: number;
  history: MonthlyRecord[];
  messages: GameMessage[];
  settings: CitySettings;
  /** Running totals for the current month (reset monthly). */
  month: { income: number; expenses: number };
  budget: Budget;
  loans: Loan[];
  nextLoanId: number;
  approval: number;
  demand: Demand;
  stats: CityStats;
  goal: GoalState;
  /** Money in/out this month so far and the last complete month. */
  report: MonthReport;
  lastReport: MonthReport;
  /** Bitmask of getting-started tips already shown. */
  tipsShown: number;
}

export function emptyReport(): MonthReport {
  return { resTax: 0, comTax: 0, indTax: 0, roads: 0, power: 0, loans: 0, construction: 0 };
}

export function emptyStats(): CityStats {
  return { population: 0, comJobs: 0, indJobs: 0, workforce: 0, unemployment: 0, powerSupply: 0, powerDemand: 0, unpowered: 0, avgLandValue: 0, avgPollution: 0 };
}

export function defaultGoalState(): GoalState {
  return {
    milestones: 0, approvalMonths: 0, bankruptMonths: 0, lowApprovalMonths: 0, keepPlaying: false, canLoseAfterWin: false,
    wonDay: null, lostReason: null, healthyStreak: 0, pendingReward: null, boostMonths: 0, emergencyLoanDay: null,
  };
}

export function defaultBudget(): Budget {
  const t = BALANCE.taxes.default;
  return { tax: { res: t, com: t, ind: t }, funding: { roads: 100, power: 100 } };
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
    power: new Uint8Array(n * n),
    bldg: new Uint32Array(n * n),
    landValue: new Uint8Array(n * n),
    pollution: new Uint8Array(n * n),
    buildings: new Map(),
    nextBuildingId: 1,
    history: [],
    messages: [],
    settings: { autosaveYears: BALANCE.save.defaultAutosaveYears },
    month: { income: 0, expenses: 0 },
    budget: defaultBudget(),
    loans: [],
    nextLoanId: 1,
    approval: BALANCE.approval.start,
    demand: { res: 0.5, com: 0.1, ind: 0.45 },
    stats: emptyStats(),
    goal: defaultGoalState(),
    report: emptyReport(),
    lastReport: emptyReport(),
    tipsShown: 0,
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
