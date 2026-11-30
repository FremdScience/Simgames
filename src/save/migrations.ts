/**
 * Save-file migrations. Every time the save format changes:
 *   1. bump SAVE_VERSION,
 *   2. add MIGRATIONS[oldVersion] that converts an old save object into the new shape,
 *   3. commit a fixture save from the old version under tests/fixtures/ (the test suite
 *      loads every fixture, so old saves keep working forever).
 */

import { defaultPolicy } from '../sim/state';
import { BALANCE } from '../config/balance';
import { decodeTA, encodeTA } from './codec';

export const SAVE_VERSION = 5;

export type Migration = (save: any) => any;

/** MIGRATIONS[v] upgrades a version-v save to version v+1. */
export const MIGRATIONS: Record<number, Migration> = {
  /**
   * v1 (Phase 1A) -> v2 (Phase 1B): adds power lines, land value, pollution, budget,
   * loans, approval, demand, stats and goal tracking. Phase 1A sample buildings become
   * finished zoned buildings, so their tiles get the matching zone.
   */
  1: (save) => {
    const s = save.state;
    const n: number = s.n;
    const zones = decodeTA(s.zones) as Uint8Array;
    const kindCode: Record<string, number> = { res: 1, com: 2, ind: 3 };
    for (const b of s.buildings as any[]) {
      const cap = (BALANCE.zones.capacity as any)[b.zone]?.[b.density] ?? 0;
      b.stage = BALANCE.zones.constructionStages;
      b.stageDay = b.builtDay ?? 0;
      b.capacity = Math.round(cap * b.size * b.size);
      b.occupancy = 0.5;
      b.abandoned = false;
      b.emptyMonths = 0;
      b.powered = false;
      const code = (kindCode[b.zone] ?? 0) * 4 + b.density;
      if (kindCode[b.zone]) {
        for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) zones[(b.y + dy) * n + b.x + dx] = code;
      }
    }
    s.zones = encodeTA(zones);
    s.power = encodeTA(new Uint8Array(n * n));
    s.landValue = encodeTA(new Uint8Array(n * n));
    s.pollution = encodeTA(new Uint8Array(n * n));
    const t = BALANCE.taxes.default;
    s.budget = { tax: { res: t, com: t, ind: t }, funding: { roads: 100, power: 100 } };
    s.loans = [];
    s.nextLoanId = 1;
    s.approval = BALANCE.approval.start;
    s.demand = { res: 0.5, com: 0.1, ind: 0.45 };
    s.stats = { population: 0, comJobs: 0, indJobs: 0, workforce: 0, unemployment: 0, powerSupply: 0, powerDemand: 0, unpowered: 0, avgLandValue: 0, avgPollution: 0 };
    s.goal = {
      milestones: 0, approvalMonths: 0, bankruptMonths: 0, lowApprovalMonths: 0, keepPlaying: false, canLoseAfterWin: false,
      wonDay: null, lostReason: null, healthyStreak: 0, pendingReward: null, boostMonths: 0, emergencyLoanDay: null,
    };
    const empty = { resTax: 0, comTax: 0, indTax: 0, roads: 0, power: 0, loans: 0, construction: 0 };
    s.report = { ...empty };
    s.lastReport = { ...empty };
    s.tipsShown = 0;
    return save;
  },
  /**
   * v2 (Phase 1B) -> v3 (Phases 2-3): adds pipes, rail, subway, highway, on-ramp, one-way, traffic and
   * crime layers, department funding, new stats and report categories. Existing cities get a water
   * grace period so medium/dense buildings don't empty out the moment water arrives.
   */
  2: (save) => {
    const s = save.state;
    const n: number = s.n;
    for (const l of ['pipes', 'rail', 'subway', 'highway', 'onramp', 'oneway', 'traffic', 'crime', 'watered']) s[l] = encodeTA(new Uint8Array(n * n));
    const f = s.budget.funding;
    for (const d of ['police', 'fire', 'health', 'education', 'parks', 'utilities', 'transit']) f[d] = f[d] ?? 100;
    Object.assign(s.stats, {
      crime: 0, fireRisk: 0, health: 50, education: 20, lifeExpectancy: 60, waterSupply: 0, waterDemand: 0, waterTreated: 0, dry: 0,
      garbageMade: 0, garbageCapacity: 0, garbageBacklog: 0, traffic: 0, commute: 0, transitRiders: 0, inmates: 0,
      jailCapacity: 0, hasSeaport: false, airport: 0,
    });
    for (const r of [s.report, s.lastReport]) {
      for (const k of ['police', 'fire', 'health', 'education', 'parks', 'utilities', 'transit']) r[k] = r[k] ?? 0;
    }
    s.goal.waterGraceMonths = s.phase === 'terraform' ? 0 : BALANCE.services.waterGraceMonths;
    return save;
  },
  /**
   * v3 (Phases 2-3) -> v4 (Phase 4): ordinances, petitions, neighbor and business deals, news.
   * Neighbors are generated from the terrain seed, so every copy of a save gets the same towns.
   */
  3: (save) => {
    const s = save.state;
    s.policy = defaultPolicy(s.meta.terrain.seed, s.meta.cityName);
    // Petitions start a few months after loading an old city, not immediately.
    s.policy.nextPetitionDay = (s.day ?? 0) + 30 * 6;
    for (const r of [s.report, s.lastReport]) {
      for (const k of ['ordinances', 'ordinanceIncome', 'deals', 'dealIncome', 'businessIncome']) r[k] = r[k] ?? 0;
    }
    return save;
  },
  /**
   * v4 (Phase 4) -> v5 (Phase 5): rubble, fire and flood layers, disasters, emergency units,
   * reward unlocks, landmark upkeep. Random disasters start switched on (off in Sandbox).
   */
  4: (save) => {
    const s = save.state;
    const n: number = s.n;
    for (const l of ['rubble', 'fire', 'flood']) s[l] = encodeTA(new Uint8Array(n * n));
    s.disasters = { active: [], units: [], nextId: 1, lastDay: s.day ?? 0 };
    s.rewards = { unlocked: [] };
    s.settings.disasters = s.meta.difficulty !== 'sandbox';
    for (const r of [s.report, s.lastReport]) r.landmarks = r.landmarks ?? 0;
    Object.assign(s.stats, { burning: 0, flooded: 0, rubble: 0 });
    return save;
  },
};

export class SaveVersionError extends Error {}

export function runMigrations(save: any, migrations: Record<number, Migration> = MIGRATIONS, target = SAVE_VERSION): any {
  if (!save || typeof save !== 'object' || save.format !== 'simbuilder') {
    throw new SaveVersionError('This is not a SimBuilder save file.');
  }
  let v = Number(save.version);
  if (!Number.isInteger(v) || v < 1) throw new SaveVersionError('Save file has an invalid version number.');
  if (v > target) {
    throw new SaveVersionError(`This save was made by a newer version of SimBuilder (save v${v}, game supports v${target}).`);
  }
  while (v < target) {
    const m = migrations[v];
    if (!m) throw new SaveVersionError(`No migration from save version ${v}.`);
    save = m(save);
    v++;
    save.version = v;
  }
  return save;
}
