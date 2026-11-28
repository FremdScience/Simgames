/**
 * CityState <-> plain JSON-safe object. Typed arrays are stored as base64.
 * Pure code: runs in the worker, the main thread, and Node tests.
 */
import type { CityState } from '../sim/state';
import type { Building } from '../shared/types';
import { SAVE_VERSION } from './migrations';

export const GAME_VERSION = '0.1.0';

type TAName = 'u8' | 'u32' | 'i32' | 'f32';
export interface EncodedArray {
  $ta: TAName;
  b64: string;
}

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

export function encodeTA(arr: Uint8Array | Uint32Array | Int32Array | Float32Array): EncodedArray {
  const name: TAName = arr instanceof Uint8Array ? 'u8' : arr instanceof Uint32Array ? 'u32' : arr instanceof Int32Array ? 'i32' : 'f32';
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  return { $ta: name, b64: bytesToBase64(bytes) };
}

export function decodeTA(e: EncodedArray): Uint8Array | Uint32Array | Int32Array | Float32Array {
  const bytes = base64ToBytes(e.b64);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  switch (e.$ta) {
    case 'u8': return new Uint8Array(buf);
    case 'u32': return new Uint32Array(buf);
    case 'i32': return new Int32Array(buf);
    case 'f32': return new Float32Array(buf);
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Convert a CityState into a save file object. */
export function serializeState(state: CityState, population = 0): SaveFile {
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
    bldg: encodeTA(state.bldg),
    buildings: Array.from(state.buildings.values()),
    nextBuildingId: state.nextBuildingId,
    history: state.history,
    messages: state.messages,
    settings: state.settings,
    month: state.month,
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
  const bldg = decodeTA(s.bldg) as Uint32Array;
  if (heights.length !== (n + 1) * (n + 1) || trees.length !== n * n || bldg.length !== n * n) {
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
    bldg,
    buildings,
    nextBuildingId: s.nextBuildingId,
    history: s.history ?? [],
    messages: s.messages ?? [],
    settings: s.settings,
    month: s.month ?? { income: 0, expenses: 0 },
  };
}
