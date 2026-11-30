/**
 * Zone growth: buildings sprout on zoned land with road access and power when there
 * is demand, rise through construction stages, fill up or empty out with conditions,
 * get abandoned, recover, and upgrade into bigger buildings.
 */
import { BALANCE } from '../config/balance';
import { chooseFacing } from '../shared/plans';
import { isWaterTile, tileCorners } from '../shared/terrain';
import { type Building, type ZoneKind, zoneDensityOf, zoneKindOf } from '../shared/types';
import type { SimCtx } from './ctx';
import type { CityState } from './state';

const Z = BALANCE.zones;
const E = BALANCE.services.effects;
const STAGES = Z.constructionStages;
/** Each zoned tile is looked at this many times a month. */
const VISITS_PER_MONTH = 2;

export interface TileEval {
  score: number;
  powered: boolean;
  road: boolean;
  landValue: number;
  pollution: number;
  water: boolean;
  crime: number;
}

/** Medium and dense buildings need water (after any grace period). */
export function waterRequired(s: CityState): boolean {
  return s.goal.waterGraceMonths <= 0;
}

/** How attractive a tile is for a zone kind (0..1), plus the raw inputs. */
export function evaluate(ctx: SimCtx, x: number, y: number, kind: ZoneKind): TileEval {
  const s = ctx.state;
  const ti = y * s.n + x;
  const lv = s.landValue[ti] / 255;
  const pol = s.pollution[ti] / 255;
  let score: number;
  if (kind === 'res') score = 0.35 + lv * 0.75 - pol * 1.1;
  else if (kind === 'com') score = 0.4 + lv * 0.6 - pol * 0.4;
  else score = 0.75 + (1 - lv) * 0.15 - pol * 0.05;
  const crime = s.crime[ti] / 255;
  if (kind === 'res') score -= crime * E.crimeScore;
  else if (kind === 'com') score -= crime * E.crimeScore * 0.6;
  const cov = ctx.coverage;
  if (cov) {
    score += cov.fire[ti] * E.fireScore;
    if (kind === 'res') score += cov.health[ti] * E.healthScore;
    if (kind === 'com') score += (s.stats.education / 100) * E.educationComScore;
    if (kind === 'ind') score += cov.freight[ti] * E.freightIndScore;
  }
  return {
    score: Math.max(0, Math.min(1, score)),
    powered: ctx.poweredTiles[ti] === 1,
    road: ctx.roadDist[ti] <= Z.roadReach,
    landValue: s.landValue[ti],
    pollution: s.pollution[ti],
    water: ctx.wateredTiles[ti] === 1,
    crime: s.crime[ti],
  };
}

function footprintOk(s: CityState, ctx: SimCtx, x: number, y: number, size: number, code: number, allowIds?: Set<number>): boolean {
  const n = s.n;
  if (x < 0 || y < 0 || x + size > n || y + size > n) return false;
  let lo = 255, hi = 0, road = false;
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      const ti = (y + dy) * n + x + dx;
      if (s.zones[ti] !== code || s.transport[ti] || s.power[ti] || s.rail[ti] || s.highway[ti] || s.rubble[ti]) return false;
      if (s.bldg[ti] && !(allowIds && allowIds.has(s.bldg[ti]))) return false;
      if (isWaterTile(s, x + dx, y + dy)) return false;
      const c = tileCorners(s, x + dx, y + dy);
      lo = Math.min(lo, c[0], c[1], c[2], c[3]);
      hi = Math.max(hi, c[0], c[1], c[2], c[3]);
      if (ctx.roadDist[ti] <= Z.roadReach) road = true;
    }
  }
  return road && hi - lo <= 1;
}

function newBuilding(ctx: SimCtx, kind: ZoneKind, density: 1 | 2 | 3, x: number, y: number, size: number): Building {
  const s = ctx.state;
  let hi = 0;
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
    const c = tileCorners(s, x + dx, y + dy);
    hi = Math.max(hi, c[0], c[1], c[2], c[3]);
  }
  const cap = Z.capacity[kind][density] * size * size * ctx.rng.range(0.85, 1.15);
  return {
    id: s.nextBuildingId++,
    kind: `${kind}-${density}`,
    zone: kind,
    density,
    x, y, size,
    facing: chooseFacing(s, x, y, size),
    variant: ctx.rng.int(0, 0xffff),
    baseHeight: hi,
    builtDay: s.day,
    stage: 0,
    stageDay: s.day,
    capacity: Math.max(1, Math.round(cap)),
    occupancy: 0,
    abandoned: false,
    emptyMonths: 0,
    powered: false,
  };
}

/** Advance construction sites (called daily). */
export function advanceConstruction(ctx: SimCtx): void {
  const s = ctx.state;
  for (const id of Array.from(ctx.underConstruction)) {
    const b = s.buildings.get(id);
    if (!b) { ctx.underConstruction.delete(id); continue; }
    if (s.day - b.stageDay < Z.daysPerStage) continue;
    b.stage++;
    b.stageDay = s.day;
    if (b.stage >= STAGES) {
      b.occupancy = 0.2;
      ctx.underConstruction.delete(id);
      ctx.markPowerDirty();
    }
    ctx.simUpdateBuilding(b);
  }
}

/** Visit one stripe of the map: grow, fill, empty, abandon, recover, upgrade. */
export function growthStripe(ctx: SimCtx, dayOfMonth: number): void {
  const s = ctx.state;
  const n = s.n;
  const period = Math.round(BALANCE.time.daysPerMonth / VISITS_PER_MONTH);
  const phase = dayOfMonth % period;
  for (let y = phase; y < n; y += period) {
    for (let x = 0; x < n; x++) {
      const ti = y * n + x;
      const code = s.zones[ti];
      const id = s.bldg[ti];
      if (id) {
        const b = s.buildings.get(id);
        if (b && b.x === x && b.y === y && b.zone !== 'civic') visitBuilding(ctx, b);
        continue;
      }
      if (!code) continue;
      tryGrow(ctx, x, y, code);
    }
  }
}

function tryGrow(ctx: SimCtx, x: number, y: number, code: number): void {
  const s = ctx.state;
  const kind = zoneKindOf(code);
  if (!kind) return;
  const d = s.demand[kind];
  if (d <= 0) return;
  const ev = evaluate(ctx, x, y, kind);
  if (!ev.powered || !ev.road) return;
  const p = Z.growthChance / VISITS_PER_MONTH * Math.min(1, d * 1.6) * (0.35 + 0.65 * ev.score);
  if (!ctx.rng.chance(p)) return;
  // Without water, medium and dense zones only grow light buildings.
  const density = zoneDensityOf(code) >= 2 && waterRequired(s) && !ev.water ? 1 : zoneDensityOf(code);
  const sizes = Z.sizes[`${kind}-${density}`] ?? [1];
  // Bigger buildings when demand and land value are high.
  for (let si = sizes.length - 1; si >= 0; si--) {
    const size = sizes[si];
    if (si > 0 && !ctx.rng.chance(0.35 + 0.5 * Math.min(1, d) * ev.score)) continue;
    const offsets: [number, number][] = [];
    for (let oy = 0; oy < size; oy++) for (let ox = 0; ox < size; ox++) offsets.push([ox, oy]);
    for (let i = offsets.length - 1; i > 0; i--) { const j = ctx.rng.int(0, i); [offsets[i], offsets[j]] = [offsets[j], offsets[i]]; }
    for (const [ox, oy] of offsets) {
      const ax = x - ox, ay = y - oy;
      if (!footprintOk(s, ctx, ax, ay, size, code)) continue;
      const b = newBuilding(ctx, kind, density, ax, ay, size);
      for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
        const t = (ay + dy) * s.n + ax + dx;
        if (s.trees[t]) ctx.simSetTree(t, 0);
      }
      ctx.simAddBuilding(b);
      ctx.underConstruction.add(b.id);
      return;
    }
  }
}

function visitBuilding(ctx: SimCtx, b: Building): void {
  const s = ctx.state;
  if (b.stage < STAGES) return;
  const kind = b.zone as ZoneKind;
  const ev = evaluate(ctx, b.x, b.y, kind);
  let road = ev.road;
  if (!road) {
    // Any footprint tile near a road counts.
    for (let dy = 0; dy < b.size && !road; dy++) for (let dx = 0; dx < b.size && !road; dx++) {
      if (ctx.roadDist[(b.y + dy) * s.n + b.x + dx] <= Z.roadReach) road = true;
    }
  }
  const d = s.demand[kind];
  const half = 1 / VISITS_PER_MONTH;
  if (b.abandoned) {
    if (b.powered && road && d > 0.15 && ev.score > 0.35 && ctx.rng.chance(0.12 * half)) {
      b.abandoned = false;
      b.occupancy = 0.15;
      b.emptyMonths = 0;
      ctx.markPowerDirty();
      ctx.simUpdateBuilding(b);
    }
    return;
  }
  let target = 0.35 + 0.45 * ev.score + 0.35 * d;
  if (kind === 'res' && b.commute !== undefined) {
    if (b.commute === 255) { if (s.stats.comJobs + s.stats.indJobs > 0) target -= E.noJobsPenalty; }
    else if (b.commute > E.commuteOk) target -= Math.min(0.25, (b.commute - E.commuteOk) / 100);
  }
  if (kind !== 'res' && b.workers !== undefined) target = Math.min(target, E.workersFloor + b.workers);
  const dry = b.density >= 2 && waterRequired(s) && !b.water;
  if (dry) target = Math.min(target, E.waterlessCap);
  if (!b.powered) target = Math.min(target, 0.08);
  if (!road) target = Math.min(target, 0.08);
  target = Math.max(0, Math.min(1, target));
  const before = b.occupancy;
  b.occupancy = Math.round((b.occupancy + (target - b.occupancy) * 0.3 * half * 2) * 1000) / 1000;
  if (b.occupancy < 0.1) b.emptyMonths += half;
  else b.emptyMonths = 0;
  if (b.emptyMonths >= Z.abandonAfterMonths) {
    b.abandoned = true;
    b.occupancy = 0;
    b.emptyMonths = 0;
    ctx.markPowerDirty();
    ctx.simUpdateBuilding(b);
    return;
  }
  if (Math.abs(before - b.occupancy) > 0.05) ctx.markPowerDirty();
  // Upgrade into a bigger building, or redevelop at the zone's density once water arrives.
  const zoneDensity = zoneDensityOf(s.zones[b.y * s.n + b.x]);
  const denser = zoneDensity > b.density && (!waterRequired(s) || b.water);
  if (b.occupancy > 0.85 && d > 0.25 && ev.score > 0.5 && ctx.rng.chance(Z.upgradeChance * half * (denser ? 3 : 1))) {
    tryUpgrade(ctx, b, denser ? (zoneDensity as 1 | 2 | 3) : b.density);
  }
}

function tryUpgrade(ctx: SimCtx, b: Building, density: 1 | 2 | 3): void {
  const s = ctx.state;
  const code = s.zones[b.y * s.n + b.x];
  const kind = b.zone as ZoneKind;
  const sizes = (Z.sizes[`${kind}-${density}`] ?? []).filter((z) => z > b.size || (density > b.density && z >= b.size));
  for (const size of sizes) {
    for (let oy = size - b.size; oy >= 0; oy--) {
      for (let ox = size - b.size; ox >= 0; ox--) {
        const ax = b.x - ox, ay = b.y - oy;
        // Other buildings inside must be small, finished buildings of the same zone.
        const ids = new Set<number>();
        let ok = ax >= 0 && ay >= 0 && ax + size <= s.n && ay + size <= s.n;
        for (let dy = 0; dy < size && ok; dy++) for (let dx = 0; dx < size && ok; dx++) {
          const id = s.bldg[(ay + dy) * s.n + ax + dx];
          if (!id) continue;
          const o = s.buildings.get(id);
          if (!o || o.zone !== kind || (o.size >= size && o.id !== b.id) || o.stage < STAGES || o.plant
            || o.x < ax || o.y < ay || o.x + o.size > ax + size || o.y + o.size > ay + size) ok = false;
          else ids.add(id);
        }
        if (!ok || !footprintOk(s, ctx, ax, ay, size, code, ids)) continue;
        for (const id of ids) ctx.simRemoveBuilding(id);
        const nb = newBuilding(ctx, kind, density, ax, ay, size);
        ctx.simAddBuilding(nb);
        ctx.underConstruction.add(nb.id);
        return;
      }
    }
  }
}

/** Recompute the road-distance map (multi-source BFS from road tiles). */
export function computeRoadDist(state: CityState, out: Uint8Array): void {
  const n = state.n;
  out.fill(255);
  const queue = new Int32Array(n * n);
  let head = 0, tail = 0;
  for (let i = 0; i < n * n; i++) if (state.transport[i]) { out[i] = 0; queue[tail++] = i; }
  const cap = Z.roadReach + 1;
  while (head < tail) {
    const ti = queue[head++];
    const d = out[ti];
    if (d >= cap) continue;
    const x = ti % n, y = (ti - x) / n;
    if (x > 0 && out[ti - 1] > d + 1) { out[ti - 1] = d + 1; queue[tail++] = ti - 1; }
    if (x < n - 1 && out[ti + 1] > d + 1) { out[ti + 1] = d + 1; queue[tail++] = ti + 1; }
    if (y > 0 && out[ti - n] > d + 1) { out[ti - n] = d + 1; queue[tail++] = ti - n; }
    if (y < n - 1 && out[ti + n] > d + 1) { out[ti + n] = d + 1; queue[tail++] = ti + n; }
  }
}
