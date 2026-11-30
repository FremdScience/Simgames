/**
 * CityState <-> plain JSON-safe object. Typed arrays are stored as base64.
 * Pure code: runs in the worker, the main thread, and Node tests.
 */
import type { CityState } from '../sim/state';
import type { Building } from '../shared/types';
import { decodeTA, encodeTA } from './codec';
import { SAVE_VERSION } from './migrations';

export { encodeTA, decodeTA, bytesToBase64, base64ToBytes, type EncodedArray } from './codec';

export { GAME_VERSION } from '../version';
import { GAME_VERSION } from '../version';

export interface SaveMeta {
  cityName: string;
  mayorName: string;
  population: number;
  year: number;
  month: number;
  funds: number;
  size: number;
  difficulty: string;
  phase: string;
}

export interface SaveFile {
  format: 'simbuilder';
  version: number;
  gameVersion: string;
  savedAt: string;
  meta: SaveMeta;
  state: Record<string, unknown>;
}

/** Convert a CityState into a save file object. */
export function serializeState(state: CityState, population = state.stats.population): SaveFile {
  const dpm = 30;
  const totalMonths = Math.floor(state.day / dpm);
  const body: Record<string, unknown> = {
    meta: state.meta,
    phase: state.phase,
    day: state.day,
    funds: state.funds,
    rngState: state.rngState.slice(),
    n: state.n,
    waterLevel: state.waterLevel,
    heights: encodeTA(state.heights),
    trees: encodeTA(state.trees),
    transport: encodeTA(state.transport),
    zones: encodeTA(state.zones),
    power: encodeTA(state.power),
    pipes: encodeTA(state.pipes),
    rail: encodeTA(state.rail),
    subway: encodeTA(state.subway),
    highway: encodeTA(state.highway),
    onramp: encodeTA(state.onramp),
    oneway: encodeTA(state.oneway),
    traffic: encodeTA(state.traffic),
    crime: encodeTA(state.crime),
    watered: encodeTA(state.watered),
    bldg: encodeTA(state.bldg),
    landValue: encodeTA(state.landValue),
    pollution: encodeTA(state.pollution),
    buildings: Array.from(state.buildings.values()),
    nextBuildingId: state.nextBuildingId,
    history: state.history,
    messages: state.messages,
    settings: state.settings,
    month: state.month,
    budget: state.budget,
    loans: state.loans,
    nextLoanId: state.nextLoanId,
    approval: state.approval,
    demand: state.demand,
    stats: state.stats,
    goal: state.goal,
    report: state.report,
    lastReport: state.lastReport,
    tipsShown: state.tipsShown,
    policy: state.policy,
    rubble: encodeTA(state.rubble),
    fire: encodeTA(state.fire),
    flood: encodeTA(state.flood),
    disasters: state.disasters,
    rewards: state.rewards,
  };
  return {
    format: 'simbuilder',
    version: SAVE_VERSION,
    gameVersion: GAME_VERSION,
    savedAt: new Date().toISOString(),
    meta: {
      cityName: state.meta.cityName,
      mayorName: state.meta.mayorName,
      population,
      year: state.meta.startYear + Math.floor(totalMonths / 12),
      month: totalMonths % 12,
      funds: Math.round(state.funds),
      size: state.n,
      difficulty: state.meta.difficulty,
      phase: state.phase,
    },
    // Deep copy so later mutations of the live state can't leak into the save object.
    state: JSON.parse(JSON.stringify(body)),
  };
}

/** Rebuild a CityState from an (already migrated) save file. */
export function deserializeState(save: SaveFile): CityState {
  const s = save.state as Record<string, any>;
  const n = s.n as number;
  const heights = decodeTA(s.heights) as Uint8Array;
  const trees = decodeTA(s.trees) as Uint8Array;
  const transport = decodeTA(s.transport) as Uint8Array;
  const zones = decodeTA(s.zones) as Uint8Array;
  const power = decodeTA(s.power) as Uint8Array;
  const pipes = decodeTA(s.pipes) as Uint8Array;
  const rail = decodeTA(s.rail) as Uint8Array;
  const subway = decodeTA(s.subway) as Uint8Array;
  const highway = decodeTA(s.highway) as Uint8Array;
  const onramp = decodeTA(s.onramp) as Uint8Array;
  const oneway = decodeTA(s.oneway) as Uint8Array;
  const traffic = decodeTA(s.traffic) as Uint8Array;
  const crime = decodeTA(s.crime) as Uint8Array;
  const watered = decodeTA(s.watered) as Uint8Array;
  const bldg = decodeTA(s.bldg) as Uint32Array;
  const landValue = decodeTA(s.landValue) as Uint8Array;
  const pollution = decodeTA(s.pollution) as Uint8Array;
  if (heights.length !== (n + 1) * (n + 1) || trees.length !== n * n || bldg.length !== n * n || power.length !== n * n || pipes.length !== n * n) {
    throw new Error('Save file is damaged (map layers have the wrong size).');
  }
  const buildings = new Map<number, Building>();
  for (const b of s.buildings as Building[]) buildings.set(b.id, b);
  return {
    meta: s.meta,
    phase: s.phase,
    day: s.day,
    funds: s.funds,
    rngState: s.rngState,
    n,
    waterLevel: s.waterLevel,
    heights,
    trees,
    transport,
    zones,
    power,
    pipes,
    rail,
    subway,
    highway,
    onramp,
    oneway,
    traffic,
    crime,
    watered,
    bldg,
    landValue,
    pollution,
    buildings,
    nextBuildingId: s.nextBuildingId,
    history: s.history ?? [],
    messages: s.messages ?? [],
    settings: s.settings,
    month: s.month ?? { income: 0, expenses: 0 },
    budget: s.budget,
    loans: s.loans,
    nextLoanId: s.nextLoanId,
    approval: s.approval,
    demand: s.demand,
    stats: s.stats,
    goal: s.goal,
    report: s.report,
    lastReport: s.lastReport,
    tipsShown: s.tipsShown ?? 0,
    policy: s.policy,
    rubble: decodeTA(s.rubble) as Uint8Array,
    fire: decodeTA(s.fire) as Uint8Array,
    flood: decodeTA(s.flood) as Uint8Array,
    disasters: s.disasters,
    rewards: s.rewards,
  };
}
