import type { CivicCategory, DealType, Dept, Difficulty, DisasterKind, PlantKind } from '../config/balance';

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
  /** Construction stage: 0..stages-1 while building, === stages when complete. */
  stage: number;
  /** Day the current stage started. */
  stageDay: number;
  /** Residents (res) or jobs (com/ind) at full occupancy. */
  capacity: number;
  /** Fraction of capacity in use, 0..1. */
  occupancy: number;
  abandoned: boolean;
  /** Consecutive months (nearly) empty. */
  emptyMonths: number;
  powered: boolean;
  /** Set for power plants. */
  plant?: PlantKind;
  /** Receives water (Phase 2). */
  water?: boolean;
  /** Landfill tons stored. */
  fill?: number;
  /** Residential: average commute cost (255 = can't reach jobs). Jobs: share of jobs workers can reach (0..1). */
  commute?: number;
  workers?: number;
}

export interface Loan {
  id: number;
  emergency?: boolean;
  principal: number;
  remaining: number;
  rate: number;
  payment: number;
  monthsLeft: number;
}

export interface Budget {
  tax: { res: number; com: number; ind: number };
  /** Department funding in percent (0..120). */
  funding: { roads: number; power: number } & Record<Dept, number>;
}

/** One month of money in and out, by category. */
export interface MonthReport {
  resTax: number;
  comTax: number;
  indTax: number;
  roads: number;
  power: number;
  loans: number;
  construction: number;
  police: number;
  fire: number;
  health: number;
  education: number;
  parks: number;
  utilities: number;
  transit: number;
  /** Phase 4: ordinance costs and income, neighbor deals, business deals. */
  ordinances: number;
  ordinanceIncome: number;
  deals: number;
  dealIncome: number;
  businessIncome: number;
  /** Upkeep of reward buildings, landmarks and arcologies (Phase 5). */
  landmarks: number;
}

export interface Demand {
  res: number;
  com: number;
  ind: number;
}

export interface CityStats {
  population: number;
  comJobs: number;
  indJobs: number;
  workforce: number;
  unemployment: number;
  powerSupply: number;
  powerDemand: number;
  unpowered: number;
  avgLandValue: number;
  avgPollution: number;
  /** Phase 2/3 city statistics. */
  crime: number;
  fireRisk: number;
  health: number;
  /** City education level 0..100. */
  education: number;
  lifeExpectancy: number;
  waterSupply: number;
  waterDemand: number;
  waterTreated: number;
  dry: number;
  garbageMade: number;
  garbageCapacity: number;
  garbageBacklog: number;
  traffic: number;
  commute: number;
  transitRiders: number;
  inmates: number;
  jailCapacity: number;
  hasSeaport: boolean;
  airport: 0 | 1 | 2;
  /** Phase 5: tiles on fire, flooded, and covered in rubble. */
  burning: number;
  flooded: number;
  rubble: number;
}

export interface GoalState {
  /** Bitmask of milestones already announced. */
  milestones: number;
  /** Consecutive months with approval at/above an approval goal's target. */
  approvalMonths: number;
  bankruptMonths: number;
  lowApprovalMonths: number;
  /** The player chose "Keep playing" after winning: the goal is off, economy continues. */
  keepPlaying: boolean;
  /** Whether defeat conditions still apply after "Keep playing". */
  canLoseAfterWin: boolean;
  wonDay: number | null;
  lostReason: LoseReason | null;
  /** Consecutive months the goal target has been met while the city was healthy. */
  healthyStreak: number;
  /** Pending milestone reward choice (index into milestones), if any. */
  pendingReward: number | null;
  /** Months left on a growth boost reward. */
  boostMonths: number;
  /** Day of the last emergency loan (null = never). */
  emergencyLoanDay: number | null;
  /** Months left in which buildings don't yet need water (cities from before water existed). */
  waterGraceMonths: number;
}

/** Health checklist for the goal, computed monthly. */
export interface GoalHealth {
  income: boolean;
  power: boolean;
  water: boolean;
  approval: boolean;
  target: boolean;
  /** Progress toward the target, 0..1 (before the healthy streak). */
  progress: number;
  streak: number;
  needed: number;
}

export type LoseReason = 'bankrupt' | 'ousted' | 'deadline';

/** Per-city settings that travel with the save file. */
export interface CitySettings {
  autosaveYears: number;
  /** Random disasters on/off (Phase 5). */
  disasters: boolean;
}

export interface MonthlyRecord {
  day: number;
  funds: number;
  income: number;
  expenses: number;
  population: number;
  approval?: number;
  crime?: number;
  pollution?: number;
  traffic?: number;
  education?: number;
  health?: number;
  jobs?: number;
}

/** Transport layer values (one per tile): road kinds. Highways, rail and subway have their own layers. */
export const TRANSPORT_NONE = 0;
export const TRANSPORT_ROAD = 1;
export const TRANSPORT_STREET = 2;
export const TRANSPORT_AVENUE = 3;
export const TRANSPORT_ONEWAY = 4;

/** Zone layer values: kind * 4 + density (0 = unzoned). */
export const ZONE_KIND_CODE: Record<ZoneKind, number> = { res: 1, com: 2, ind: 3 };
export const ZONE_KINDS: ZoneKind[] = ['res', 'com', 'ind'];

export function zoneCode(kind: ZoneKind, density: 1 | 2 | 3): number {
  return ZONE_KIND_CODE[kind] * 4 + density;
}

export function zoneKindOf(code: number): ZoneKind | null {
  const k = code >> 2;
  return k === 1 ? 'res' : k === 2 ? 'com' : k === 3 ? 'ind' : null;
}

export function zoneDensityOf(code: number): 1 | 2 | 3 {
  return Math.max(1, Math.min(3, code & 3)) as 1 | 2 | 3;
}

export interface GameMessage {
  kind: 'info' | 'warning' | 'success' | 'news';
  text: string;
  day: number;
}

// ------------------------------------------------------------- Phase 4

export interface Neighbor {
  name: string;
  /** Map edge as a world direction: 0 north (y=0), 1 east, 2 south, 3 west. */
  side: number;
  /** 0..100: affects prices; drops when you break deals. */
  mood: number;
}

export interface DealOffer {
  id: number;
  neighbor: number;
  type: DealType;
  /** MW of power, units of water, or tons of garbage per month. */
  amount: number;
  /** Payment per month (to the city for sales and imports; from the city for purchases and exports). */
  price: number;
  months: number;
  expiresDay: number;
}

export interface Deal extends DealOffer {
  signedDay: number;
  monthsLeft: number;
  /** Consecutive months the city failed to deliver (or wasn't connected). */
  missed: number;
  /** Whether last month's delivery happened. */
  delivered: boolean;
}

export type PetitionAsk =
  | { type: 'tax'; zone: ZoneKind; max: number }
  | { type: 'ordinance'; id: string; enact: boolean }
  | { type: 'build'; category: CivicCategory; label: string; baseline: number }
  | { type: 'funding'; dept: Dept; min: number };

export interface Petition {
  id: number;
  from: string;
  /** Who is asking: "Residents of the east side", "The Chamber of Commerce"... */
  group: string;
  text: string;
  ask: PetitionAsk;
  day: number;
  status: 'open' | 'promised';
  /** Answer by this day (open) or keep the promise by this day (promised). */
  deadlineDay: number;
}

export interface PolicyState {
  ordinances: string[];
  petitions: Petition[];
  nextPetitionDay: number;
  nextPetitionId: number;
  /** Approval points from answered petitions; fades over time. */
  goodwill: number;
  neighbors: Neighbor[];
  deals: Deal[];
  dealOffers: DealOffer[];
  nextDealId: number;
  businessOffer: { kind: string; expiresDay: number } | null;
  /** Business deals accepted but not yet placed on the map. */
  businessPending: string[];
  /** Day each business was last declined. */
  businessDeclined: Record<string, number>;
  /** The biggest reasons behind approval, e.g. "+ Low taxes", "− Traffic". */
  approvalWhy: string[];
  news: { milestone: number; flags: number; cooldown: Record<string, number> };
}

// ------------------------------------------------------------- Phase 5

export interface Disaster {
  id: number;
  kind: DisasterKind;
  /** Current center (tiles; movers like tornadoes and UFOs drift). */
  x: number;
  y: number;
  /** Direction of travel in radians (movers). */
  heading: number;
  day: number;
  daysLeft: number;
  radius: number;
}

export interface EmergencyUnit {
  id: number;
  kind: 'fire' | 'police';
  x: number;
  y: number;
}

export interface DisasterState {
  active: Disaster[];
  units: EmergencyUnit[];
  nextId: number;
  /** Day of the last disaster (random disasters wait a while after one). */
  lastDay: number;
}

export interface RewardState {
  /** Reward buildings the citizens have offered (they stay available once unlocked). */
  unlocked: string[];
}
