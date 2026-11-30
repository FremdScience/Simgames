/**
 * The complete, authoritative city state. Everything in here is saved.
 * Derived caches (power network, etc.) live elsewhere and are rebuilt on load.
 */
import { generateNeighbors } from './names';
import { BALANCE } from '../config/balance';
import type {
  Budget, Building, CityMeta, CitySettings, CityStats, Demand, GameMessage, GoalState, Loan, MonthReport,
  DisasterState, MonthlyRecord, NewGameParams, Phase, PolicyState, RewardState,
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
  /** Underground water pipes (1 = pipe). */
  pipes: Uint8Array;
  /** Rail layer (1 = track). */
  rail: Uint8Array;
  /** Underground subway tunnels (1 = tunnel). */
  subway: Uint8Array;
  /** Elevated highway layer (1 = highway). */
  highway: Uint8Array;
  /** On-ramps: road tiles linked to an adjacent highway (1). */
  onramp: Uint8Array;
  /** One-way road direction (world dir 0..3) for one-way road tiles. */
  oneway: Uint8Array;
  /** Congestion 0..255 per road/highway tile (derived monthly, saved for visuals). */
  traffic: Uint8Array;
  /** Crime 0..255 per tile (derived monthly). */
  crime: Uint8Array;
  /** 1 where a tile receives water (derived every few days; saved so loads stay deterministic). */
  watered: Uint8Array;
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
  /** Ordinances, petitions, deals and news bookkeeping (Phase 4). */
  policy: PolicyState;
  /** Phase 5: rubble (1..4), burning days, flood days per tile. */
  rubble: Uint8Array;
  fire: Uint8Array;
  flood: Uint8Array;
  disasters: DisasterState;
  rewards: RewardState;
}

export function defaultDisasters(): DisasterState {
  return { active: [], units: [], nextId: 1, lastDay: 0 };
}

export function defaultPolicy(seed: number, cityName: string): PolicyState {
  return {
    ordinances: [],
    petitions: [],
    nextPetitionDay: BALANCE.time.daysPerMonth * 8,
    nextPetitionId: 1,
    goodwill: 0,
    neighbors: generateNeighbors(seed, cityName),
    deals: [],
    dealOffers: [],
    nextDealId: 1,
    businessOffer: null,
    businessPending: [],
    businessDeclined: {},
    approvalWhy: [],
    news: { milestone: 0, flags: 0, cooldown: {} },
  };
}

export function emptyReport(): MonthReport {
  return {
    resTax: 0, comTax: 0, indTax: 0, roads: 0, power: 0, loans: 0, construction: 0,
    police: 0, fire: 0, health: 0, education: 0, parks: 0, utilities: 0, transit: 0,
    ordinances: 0, ordinanceIncome: 0, deals: 0, dealIncome: 0, businessIncome: 0, landmarks: 0,
  };
}

export function emptyStats(): CityStats {
  return {
    population: 0, comJobs: 0, indJobs: 0, workforce: 0, unemployment: 0, powerSupply: 0, powerDemand: 0, unpowered: 0,
    avgLandValue: 0, avgPollution: 0, crime: 0, fireRisk: 0, health: 50, education: 20, lifeExpectancy: 60,
    waterSupply: 0, waterDemand: 0, waterTreated: 0, dry: 0, garbageMade: 0, garbageCapacity: 0, garbageBacklog: 0,
    traffic: 0, commute: 0, transitRiders: 0, inmates: 0, jailCapacity: 0, hasSeaport: false, airport: 0,
    burning: 0, flooded: 0, rubble: 0,
  };
}

export function defaultGoalState(): GoalState {
  return {
    milestones: 0, approvalMonths: 0, bankruptMonths: 0, lowApprovalMonths: 0, keepPlaying: false, canLoseAfterWin: false,
    wonDay: null, lostReason: null, healthyStreak: 0, pendingReward: null, boostMonths: 0, emergencyLoanDay: null,
    waterGraceMonths: 0,
  };
}

export function defaultBudget(): Budget {
  const t = BALANCE.taxes.default;
  return {
    tax: { res: t, com: t, ind: t },
    funding: { roads: 100, power: 100, police: 100, fire: 100, health: 100, education: 100, parks: 100, utilities: 100, transit: 100 },
  };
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
    pipes: new Uint8Array(n * n),
    rail: new Uint8Array(n * n),
    subway: new Uint8Array(n * n),
    highway: new Uint8Array(n * n),
    onramp: new Uint8Array(n * n),
    oneway: new Uint8Array(n * n),
    traffic: new Uint8Array(n * n),
    crime: new Uint8Array(n * n),
    watered: new Uint8Array(n * n),
    bldg: new Uint32Array(n * n),
    landValue: new Uint8Array(n * n),
    pollution: new Uint8Array(n * n),
    buildings: new Map(),
    nextBuildingId: 1,
    history: [],
    messages: [],
    settings: { autosaveYears: BALANCE.save.defaultAutosaveYears, disasters: params.difficulty !== 'sandbox' },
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
    policy: defaultPolicy(params.terrain.seed, params.cityName),
    rubble: new Uint8Array(n * n),
    fire: new Uint8Array(n * n),
    flood: new Uint8Array(n * n),
    disasters: defaultDisasters(),
    rewards: { unlocked: [] },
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

/** Monthly tax income in a report. */
export function reportIncome(r: MonthReport): number {
  return r.resTax + r.comTax + r.indTax + (r.ordinanceIncome ?? 0) + (r.dealIncome ?? 0) + (r.businessIncome ?? 0);
}

/** Monthly running costs in a report (everything except one-off construction). */
export function reportUpkeep(r: MonthReport): number {
  return r.roads + r.power + r.loans + r.police + r.fire + r.health + r.education + r.parks + r.utilities + r.transit
    + (r.ordinances ?? 0) + (r.deals ?? 0) + (r.landmarks ?? 0);
}
