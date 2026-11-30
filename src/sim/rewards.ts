/**
 * Reward buildings, landmarks and arcologies (Phase 5).
 *  - Rewards are gifts: they unlock at population/approval/education thresholds, are free
 *    to place, and stay available once offered (one of each).
 *  - Landmarks are decorative wonders you can buy at any time (one of each).
 *  - Arcologies are huge self-contained mega-structures that house tens of thousands; they
 *    unlock late (year and population), need power and water, and fill up over a few years.
 */
import { BALANCE, type RewardSpec } from '../config/balance';
import type { Building } from '../shared/types';
import type { SimCtx } from './ctx';
import { type CityState, dateOf } from './state';

const STAGES = BALANCE.zones.constructionStages;

export function rewardSpec(b: Building): RewardSpec | undefined {
  return b.zone === 'civic' ? BALANCE.rewards[b.kind] : undefined;
}

export function isArcology(b: Building): boolean {
  return rewardSpec(b)?.group === 'arcology';
}

export function rewardOnMap(state: CityState, kind: string): boolean {
  for (const b of state.buildings.values()) if (b.kind === kind) return true;
  return false;
}

/** What the reward rules need to know (the sim and the Rewards menu both use this). */
export interface RewardContext {
  sandbox: boolean;
  unlocked: readonly string[];
  /** Kinds of reward buildings, landmarks and arcologies already on the map. */
  built: readonly string[];
  year: number;
  population: number;
}

/** Why a reward/landmark/arcology can't be placed (null = it can). */
export function rewardLock(c: RewardContext, kind: string): string | null {
  const spec = BALANCE.rewards[kind];
  if (!spec) return 'Unknown building.';
  if (spec.group === 'reward') {
    if (!c.sandbox && !c.unlocked.includes(kind)) return 'Not offered yet.';
    if (c.built.includes(kind)) return 'Already built.';
  } else if (spec.group === 'landmark') {
    if (c.built.includes(kind)) return 'Already built.';
  } else if (!c.sandbox) {
    if (spec.unlockYear && c.year < spec.unlockYear) return `Available in ${spec.unlockYear}.`;
    if (spec.minPop && c.population < spec.minPop) return `Needs ${spec.minPop.toLocaleString()} residents.`;
  }
  return null;
}

/** What a reward still needs before citizens offer it, e.g. "2,000 residents · 55% approval". */
export function rewardNeeds(spec: RewardSpec): string {
  const parts: string[] = [];
  if (spec.minPop) parts.push(`${spec.minPop.toLocaleString()} residents`);
  if (spec.minApproval) parts.push(`${spec.minApproval}% approval`);
  if (spec.minEducation) parts.push(`${spec.minEducation}% education`);
  return parts.join(' · ');
}

export function rewardBlocker(state: CityState, kind: string): string | null {
  const built = Array.from(state.buildings.values()).filter((b) => rewardSpec(b)).map((b) => b.kind);
  return rewardLock({
    sandbox: state.meta.difficulty === 'sandbox', unlocked: state.rewards.unlocked, built,
    year: dateOf(state).year, population: state.stats.population,
  }, kind);
}

function requirementsMet(state: CityState, spec: RewardSpec): boolean {
  const st = state.stats;
  return (!spec.minPop || st.population >= spec.minPop) && (!spec.minApproval || state.approval >= spec.minApproval)
    && (!spec.minEducation || st.education >= spec.minEducation);
}

/** Monthly: offer new rewards, fill arcologies, pay upkeep. */
export function monthlyRewards(ctx: SimCtx): void {
  const s = ctx.state;
  if (s.phase !== 'running') return;
  for (const [kind, spec] of Object.entries(BALANCE.rewards)) {
    if (spec.group !== 'reward' || s.rewards.unlocked.includes(kind) || !requirementsMet(s, spec)) continue;
    s.rewards.unlocked = [...s.rewards.unlocked, kind];
    ctx.message('success', `Grateful citizens offer you a ${spec.name}! Place it for free from the Rewards menu (★).`);
  }
  const year = dateOf(s).year;
  for (const [kind, spec] of Object.entries(BALANCE.rewards)) {
    if (spec.group === 'arcology' && spec.unlockYear === year && dateOf(s).month === 0) ctx.message('news', `New technology: the ${spec.name} can now be built (once the city is big enough).`);
    void kind;
  }
  for (const b of s.buildings.values()) {
    const spec = rewardSpec(b);
    if (!spec) continue;
    s.report.landmarks += spec.upkeep / 12;
    if (spec.group !== 'arcology') continue;
    // Arcologies fill slowly while they have power and water and people like the city.
    const appeal = Math.max(0.2, Math.min(1, 0.45 + s.approval / 150 + s.demand.res * 0.3));
    const target = (b.powered ? 1 : 0.12) * (b.water === false ? 0.3 : 1) * appeal;
    const before = b.occupancy;
    b.occupancy = Math.round((b.occupancy + (target - b.occupancy) * 0.06) * 1000) / 1000;
    if (Math.abs(b.occupancy - before) > 0.02) ctx.simUpdateBuilding(b);
  }
}

/** Residents and jobs living in arcologies (for the census and taxes). */
export function arcologyPeople(b: Building): { residents: number; jobs: number } {
  const spec = rewardSpec(b);
  if (!spec || spec.group !== 'arcology' || b.stage < STAGES) return { residents: 0, jobs: 0 };
  return { residents: (spec.residents ?? 0) * b.occupancy, jobs: (spec.jobs ?? 0) * b.occupancy };
}

/** Progress toward a landmark goal (0..1; 1 once it stands). */
export function landmarkProgress(state: CityState, kind: string | undefined): number {
  if (!kind) return 0;
  if (rewardOnMap(state, kind)) return 1;
  const spec = BALANCE.rewards[kind];
  if (!spec) return 0;
  const st = state.stats;
  const parts: number[] = [];
  if (spec.minPop) parts.push(st.population / spec.minPop);
  if (spec.minApproval) parts.push(state.approval / spec.minApproval);
  if (spec.minEducation) parts.push(st.education / spec.minEducation);
  if (spec.unlockYear) {
    const span = Math.max(1, spec.unlockYear - state.meta.startYear);
    parts.push(Math.max(0, (dateOf(state).year - state.meta.startYear) / span));
  }
  const p = parts.length ? Math.min(...parts.map((v) => Math.min(1, v))) : 1;
  return Math.min(0.99, p * 0.99);
}
