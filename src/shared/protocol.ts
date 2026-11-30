/**
 * Messages between the main thread (UI/renderer) and the simulation worker.
 */
import type { Dept, DisasterKind, PlantKind, RoadKind, SpeedName } from '../config/balance';
import type {
  Budget, Building, CityStats, Demand, GameMessage, GoalConfig, GoalHealth, Loan, LoseReason, MonthReport, MonthlyRecord, NewGameParams, Phase,
  DisasterState, PolicyState, RewardState, ZoneKind,
} from './types';

export type TerraformOp = 'raise' | 'lower' | 'level' | 'water';

export type Command =
  | { type: 'terraform'; op: TerraformOp; cx: number; cy: number; radius: number; level?: number; stroke?: number }
  | { type: 'trees'; op: 'add' | 'remove'; x: number; y: number; radius: number; stroke?: number }
  | { type: 'road'; x0: number; y0: number; x1: number; y1: number; kind?: RoadKind }
  | { type: 'rail'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'underground'; layer: 'pipes' | 'subway'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'onramp'; x: number; y: number }
  | { type: 'civic'; kind: string; x: number; y: number }
  | { type: 'bulldoze'; x0: number; y0: number; x1: number; y1: number; layer?: 'surface' | 'underground' }
  | { type: 'plop'; zone: ZoneKind; density: 1 | 2 | 3; x: number; y: number; size: number }
  | { type: 'zone'; x0: number; y0: number; x1: number; y1: number; zone: ZoneKind; density: 1 | 2 | 3 }
  | { type: 'dezone'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'powerLine'; x0: number; y0: number; x1: number; y1: number }
  | { type: 'plant'; kind: PlantKind; x: number; y: number }
  | { type: 'setTax'; zone: ZoneKind; rate: number }
  | { type: 'setFunding'; dept: 'roads' | 'power' | Dept; pct: number }
  | { type: 'borrow'; emergency?: boolean }
  | { type: 'repay'; loanId: number }
  | { type: 'chooseReward'; choice: 'grant' | 'boost' }
  | { type: 'keepPlaying'; canLose: boolean }
  | { type: 'undo' }
  | { type: 'foundCity' }
  | { type: 'setAutosave'; years: number }
  | { type: 'ordinance'; id: string; on: boolean }
  | { type: 'petition'; id: number; accept: boolean }
  | { type: 'acceptDeal'; offerId: number }
  | { type: 'cancelDeal'; dealId: number }
  | { type: 'business'; accept: boolean }
  | { type: 'placeBusiness'; kind: string; x: number; y: number }
  | { type: 'reward'; kind: string; x: number; y: number }
  | { type: 'disaster'; kind: DisasterKind; x?: number; y?: number }
  | { type: 'dispatch'; unit: 'fire' | 'police'; x: number; y: number }
  | { type: 'recallUnits' }
  | { type: 'setDisasters'; on: boolean };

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
  power: Uint8Array;
  pipes: Uint8Array;
  rail: Uint8Array;
  subway: Uint8Array;
  highway: Uint8Array;
  onramp: Uint8Array;
  oneway: Uint8Array;
  traffic: Uint8Array;
  watered: Uint8Array;
  rubble: Uint8Array;
  fire: Uint8Array;
  flood: Uint8Array;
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
  power: Uint8Array;
  pipes: Uint8Array;
  rail: Uint8Array;
  subway: Uint8Array;
  highway: Uint8Array;
  onramp: Uint8Array;
  oneway: Uint8Array;
  rubble: Uint8Array;
  fire: Uint8Array;
  flood: Uint8Array;
  bldg: Uint32Array;
  /** Building changes in the order they happened. */
  buildings: BuildingOp[];
  /** Full congestion map, when it changed (monthly). */
  traffic?: Uint8Array;
  /** Full water-coverage map, when it changed. */
  watered?: Uint8Array;
}

/** Overlay maps the player can view (values 0..255 per tile, 0 = nothing to show). */
export type DataMapKind =
  | 'landValue' | 'pollution' | 'crime' | 'traffic' | 'police' | 'fire' | 'fireRisk' | 'health'
  | 'education' | 'parks' | 'water' | 'power' | 'density' | 'garbage';

export type BuildingOp = { op: 'add'; b: Building } | { op: 'remove'; id: number } | { op: 'update'; b: Building };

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
  approval: number;
  demand: Demand;
  /** Biggest factors behind each demand bar, e.g. "+ Jobs waiting for workers". */
  demandWhy: Record<ZoneKind, string[]>;
  city: CityStats;
  budget: Budget;
  report: MonthReport;
  loans: Loan[];
  maxLoans: number;
  loanAmount: number;
  loanRate: number;
  canEmergencyLoan: boolean;
  goalHealth: GoalHealth | null;
  /** Milestone fraction awaiting a reward choice, and the cash grant on offer. */
  pendingReward: number | null;
  grantOffer: number;
  boostMonths: number;
  keepPlaying: boolean;
  /** Months of bankruptcy / low approval so far (for warnings in the UI). */
  bankruptMonths: number;
  lowApprovalMonths: number;
  /** Ordinances, petitions, deals (Phase 4). */
  policy: PolicyState;
  /** What reaches each map edge (N, E, S, W): power, water pipes, roads. */
  connections: { power: boolean; water: boolean; road: boolean }[];
  /** Disasters under way and dispatched units (Phase 5). */
  disasters: DisasterState;
  /** Fire and police units the city can dispatch. */
  unitsAvailable: { fire: number; police: number };
  randomDisasters: boolean;
  rewards: RewardState;
  /** Reward/landmark/arcology kinds already standing in the city. */
  built: string[];
}

export interface CitySummary {
  cityName: string;
  mayorName: string;
  goal: GoalConfig;
  population: number;
  funds: number;
  approval: number;
  years: number;
  year: number;
  history: { day: number; population: number; funds: number }[];
}

export type GameEvent =
  | { kind: 'milestone'; fraction: number }
  | { kind: 'won'; summary: CitySummary }
  | { kind: 'lost'; reason: LoseReason; summary: CitySummary }
  | { kind: 'disaster'; disaster: DisasterKind; x: number; y: number }
  | { kind: 'shake'; days: number };

export interface QueryResult {
  title: string;
  lines: string[];
  problems: { text: string; fix: string }[];
}

export type ToWorker =
  | { type: 'new'; params: NewGameParams }
  | { type: 'load'; save: unknown }
  | { type: 'cmd'; id: number; cmd: Command }
  | { type: 'speed'; speed: SpeedName }
  | { type: 'snapshot'; reqId: number }
  | { type: 'query'; reqId: number; x: number; y: number }
  | { type: 'dataMap'; reqId: number; map: DataMapKind }
  | { type: 'history'; reqId: number };

export type FromWorker =
  | { type: 'ready'; world: WorldInit; stats: HudStats }
  | { type: 'delta'; delta: WorldDelta }
  | { type: 'stats'; stats: HudStats }
  | { type: 'cmdResult'; id: number; result: CommandResult }
  | { type: 'snapshot'; reqId: number; save: unknown }
  | { type: 'messages'; messages: GameMessage[] }
  | { type: 'yearStart'; year: number }
  | { type: 'event'; event: GameEvent }
  | { type: 'queryResult'; reqId: number; result: QueryResult | null }
  | { type: 'dataMap'; reqId: number; map: DataMapKind; values: Uint8Array }
  | { type: 'history'; reqId: number; history: MonthlyRecord[] }
  | { type: 'error'; message: string };
