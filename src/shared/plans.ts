/**
 * Pure planning functions for player actions. The UI runs them for live previews
 * (valid/invalid, cost) and the simulation runs the exact same code to apply them,
 * so what you see is what you get.
 */
import { BALANCE, type PlantKind, type RoadKind } from '../config/balance';
import { DIR_DX, DIR_DY } from './geom';
import {
  HeightOverlay, MapLayers, RoadAxis, cornerLockedBy, inBounds, isWaterTile, networkAxis, propagateTargets,
  slopeSupportsAxis, tileCornerIndices, tileHasStructure, tileRoadSlope,
} from './terrain';
import { type Rotation, type ZoneKind, zoneCode } from './types';

export interface PlanTile {
  x: number;
  y: number;
  ok: boolean;
  /** World direction of travel along the drag (for one-way roads). */
  dir?: number;
  /** Over water (bridge). */
  bridge?: boolean;
  /** Already has this structure: costs nothing. */
  existing?: boolean;
  /** Power line plans: this tile already carries power (zone or building), so no line is placed. */
  carries?: boolean;
}

export interface RoadPlan {
  ok: boolean;
  reason?: string;
  tiles: PlanTile[];
  cost: number;
  /** Corner height changes needed for grading: corner index -> new height. */
  heights: Map<number, number>;
  /** Tiles that need trees cleared. */
  clearTrees: number[];
}

/** Every new stretch of bridge must have land (or an existing crossing) at both ends of the drag. */
function checkBridgeEnds(tiles: PlanTile[]): string | undefined {
  let reason: string | undefined;
  for (let i = 0; i < tiles.length; i++) {
    if (!tiles[i].bridge || tiles[i].existing) continue;
    let j = i;
    while (j + 1 < tiles.length && tiles[j + 1].bridge && !tiles[j + 1].existing) j++;
    const before = tiles[i - 1];
    const after = tiles[j + 1];
    if (!before || !after || !before.ok || !after.ok) {
      for (let k = i; k <= j; k++) tiles[k].ok = false;
      reason ??= 'Bridges must start and end on land.';
    }
    i = j;
  }
  return reason;
}

/** L-shaped path from (x0,y0) to (x1,y1): first along the longer axis. */
export function lPath(x0: number, y0: number, x1: number, y1: number): { x: number; y: number; axis: RoadAxis; dir?: number }[] {
  const out: { x: number; y: number; axis: RoadAxis; dir?: number }[] = [];
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (dx === 0 && dy === 0) return [{ x: x0, y: y0, axis: 3 }];
  const xFirst = Math.abs(dx) >= Math.abs(dy);
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  if (xFirst) {
    // |dx| >= |dy| and not both zero, so dx != 0.
    const dxDir = sx > 0 ? 1 : 3;
    const dyDir = sy > 0 ? 2 : 0;
    for (let x = x0; ; x += sx) {
      out.push({ x, y: y0, axis: 1, dir: dxDir });
      if (x === x1) break;
    }
    if (dy !== 0) {
      out[out.length - 1].axis = 3;
      out[out.length - 1].dir = dyDir;
      for (let y = y0 + sy; y !== y1 + sy; y += sy) out.push({ x: x1, y, axis: 2, dir: dyDir });
    }
  } else {
    const dxDir = sx > 0 ? 1 : 3;
    const dyDir = sy > 0 ? 2 : 0;
    for (let y = y0; y !== y1 + sy; y += sy) out.push({ x: x0, y, axis: 2, dir: dyDir });
    if (dx !== 0) {
      out[out.length - 1].axis = 3;
      out[out.length - 1].dir = dxDir;
      for (let x = x0 + sx; x !== x1 + sx; x += sx) out.push({ x, y: y1, axis: 1, dir: dxDir });
    }
  }
  return out;
}

export function planRoad(m: MapLayers, x0: number, y0: number, x1: number, y1: number, kind: RoadKind = 'road'): RoadPlan {
  if (kind === 'highway') return planHighway(m, x0, y0, x1, y1);
  const spec = BALANCE.transport.roads[kind];
  const n = m.n;
  const path = lPath(x0, y0, x1, y1).filter((p) => inBounds(n, p.x, p.y));
  const hv = new HeightOverlay(m.heights);
  const planned = new Set<number>();
  const tiles: PlanTile[] = [];
  const clearTrees: number[] = [];
  let ok = path.length > 0;
  let reason: string | undefined;
  let newTiles = 0;
  let bridgeTiles = 0;
  let gradeSteps = 0;

  const lockedTile = (ti: number) => tileHasStructure(m, ti) || planned.has(ti);

  for (const p of path) {
    const ti = p.y * n + p.x;
    const fail = (why: string) => {
      tiles.push({ x: p.x, y: p.y, ok: false });
      ok = false;
      reason ??= why;
    };
    if (m.bldg[ti] !== 0) { fail('A building is in the way.'); continue; }
    if (m.rail[ti] && !m.transport[ti]) {
      const ra = networkAxis(m.rail, n, p.x, p.y);
      if (p.axis === 3 || ra === 3 || ra === p.axis || (ra === 0 && path.length > 1)) { fail('Roads can only cross rail at right angles.'); continue; }
    }
    if (isWaterTile(m, p.x, p.y)) {
      if (p.axis === 3) { fail('Bridges must be straight.'); continue; }
      if (m.transport[ti] && m.transport[ti] === spec.code) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true, bridge: true }); planned.add(ti); continue; }
      tiles.push({ x: p.x, y: p.y, ok: true, bridge: true, dir: p.dir });
      planned.add(ti);
      bridgeTiles++;
      continue;
    }
    if (m.power[ti] !== 0) {
      const la = networkAxis(m.power, n, p.x, p.y);
      if (p.axis === 3 || la === 3 || la === p.axis || (la === 0 && path.length > 1)) { fail('Roads can only cross power lines at right angles.'); continue; }
    }

    const ci = tileCornerIndices(n, p.x, p.y);
    const hs = ci.map((c) => hv.get(c));
    const slope = tileRoadSlope(hs);

    if (m.transport[ti] !== 0) {
      // Existing road: dragging along it upgrades it to the new kind; crossing it leaves it alone.
      const ea = networkAxis(m.transport, n, p.x, p.y);
      const along = p.axis !== 3 && (ea === p.axis || ea === 0);
      const sameDir = kind !== 'oneway' || m.oneway[ti] === p.dir;
      if (along && (m.transport[ti] !== spec.code || !sameDir)) {
        tiles.push({ x: p.x, y: p.y, ok: true, dir: p.dir });
        planned.add(ti);
        newTiles++;
        continue;
      }
      tiles.push({ x: p.x, y: p.y, ok: true, existing: true });
      planned.add(ti);
      continue;
    }

    let axis: RoadAxis = p.axis;
    if (path.length === 1) {
      // A single tile accepts any road-compatible slope.
      axis = slope === 1 ? 1 : slope === 2 ? 2 : 3;
    }

    if (!slopeSupportsAxis(slope, axis)) {
      // Level it into a tidy ramp when that only moves a little nearby ground; otherwise the
      // road simply follows the hillside (the terrain is never steeper than one level per tile).
      const g = gradeTile(m, hv, ci, axis, lockedTile);
      if (g > 0) gradeSteps += g;
    }
    if (m.trees[ti] > 0) clearTrees.push(ti);
    planned.add(ti);
    newTiles++;
    tiles.push({ x: p.x, y: p.y, ok: true, dir: p.dir });
  }

  const c = BALANCE.costs;
  const cost = newTiles * spec.cost + bridgeTiles * spec.cost * BALANCE.transport.bridgeMultiplier
    + gradeSteps * c.roadGradePerStep + clearTrees.length * c.bulldoze.tree;
  const br = checkBridgeEnds(tiles);
  if (br) { ok = false; reason ??= br; }
  return { ok, reason, tiles, cost, heights: hv.changes, clearTrees };
}

/**
 * Adjust a tile's corners so a road along `axis` fits. Returns the number of
 * height steps moved, or -1 if impossible without disturbing locked corners.
 */
/** Most height steps a road may move to level one tile; beyond this it follows the slope instead. */
const MAX_GRADE_STEPS = 6;

function gradeTile(
  m: MapLayers, hv: HeightOverlay, ci: [number, number, number, number], axis: RoadAxis,
  lockedTile: (ti: number) => boolean,
): number {
  const isLocked = (c: number) => cornerLockedBy(m, c, lockedTile);
  const groups: number[][] = axis === 1 ? [[0, 3], [1, 2]] : axis === 2 ? [[0, 1], [3, 2]] : [[0, 1, 2, 3]];
  // Each group of corners must end up level. A group touching a locked corner is pinned to it;
  // a free group may take a nearby height. Try the combinations closest to the ground first.
  const options: number[][] = [];
  const avgs: number[] = [];
  for (const g of groups) {
    let fixed: number | undefined;
    let sum = 0;
    for (const k of g) {
      const h = hv.get(ci[k]);
      sum += h;
      if (isLocked(ci[k])) {
        if (fixed !== undefined && fixed !== h) return -1;
        fixed = h;
      }
    }
    const avg = sum / g.length;
    avgs.push(avg);
    if (fixed !== undefined) options.push([fixed]);
    else {
      const base = Math.round(avg);
      options.push([base, base + 1, base - 1].filter((v) => v >= m.waterLevel && v <= BALANCE.map.maxHeight));
    }
  }
  const combos: number[][] = [];
  if (groups.length === 1) for (const a of options[0]) combos.push([a]);
  else for (const a of options[0]) for (const b of options[1]) if (Math.abs(a - b) <= 1) combos.push([a, b]);
  const est = (c: number[]) => c.reduce((acc, v, i) => acc + Math.abs(v - avgs[i]) * groups[i].length, 0);
  combos.sort((a, b) => est(a) - est(b));
  for (const combo of combos) {
    const snapshot = new Map(hv.changes);
    const targets = new Map<number, number>();
    groups.forEach((g, gi) => g.forEach((k) => targets.set(ci[k], combo[gi])));
    const r = propagateTargets(m.n, BALANCE.map.maxHeight, hv, targets, isLocked);
    // Keep earthworks local, and never grade a tile down into the sea.
    if (r.ok && r.totalDelta <= MAX_GRADE_STEPS && ci.every((c) => hv.get(c) >= m.waterLevel)) return r.totalDelta;
    hv.changes = snapshot;
  }
  return -1;
}

export interface BulldozePlan {
  ok: boolean;
  cost: number;
  roads: number[];
  lines: number[];
  trees: number[];
  buildings: number[];
  rail: number[];
  highway: number[];
  ramps: number[];
  pipes: number[];
  subway: number[];
  rubble: number[];
}

export function planBulldoze(
  m: MapLayers, x0: number, y0: number, x1: number, y1: number, buildingSize: (id: number) => number,
  layer: 'surface' | 'underground' = 'surface',
): BulldozePlan {
  const n = m.n;
  const minX = Math.max(0, Math.min(x0, x1));
  const maxX = Math.min(n - 1, Math.max(x0, x1));
  const minY = Math.max(0, Math.min(y0, y1));
  const maxY = Math.min(n - 1, Math.max(y0, y1));
  const roads: number[] = [];
  const lines: number[] = [];
  const trees: number[] = [];
  const rail: number[] = [];
  const highway: number[] = [];
  const ramps: number[] = [];
  const pipes: number[] = [];
  const subway: number[] = [];
  const rubble: number[] = [];
  const bset = new Set<number>();
  const c = BALANCE.costs.bulldoze;
  if (layer === 'underground') {
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const ti = y * n + x;
      if (m.pipes[ti]) pipes.push(ti);
      if (m.subway[ti]) subway.push(ti);
    }
    const cost = (pipes.length + subway.length) * c.road;
    return { ok: pipes.length + subway.length > 0, cost, roads, lines, trees, buildings: [], rail, highway, ramps, pipes, subway, rubble };
  }
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const ti = y * n + x;
      if (m.bldg[ti]) { bset.add(m.bldg[ti]); continue; }
      if (m.transport[ti]) roads.push(ti);
      if (m.power[ti]) lines.push(ti);
      if (m.rail[ti]) rail.push(ti);
      if (m.highway[ti]) highway.push(ti);
      if (m.onramp[ti]) ramps.push(ti);
      if (m.rubble?.[ti]) rubble.push(ti);
      if (!m.transport[ti] && !m.power[ti] && !m.rail[ti] && m.trees[ti]) trees.push(ti);
    }
  }
  let cost = (roads.length + lines.length + rail.length + highway.length * 2) * c.road + trees.length * c.tree
    + rubble.length * BALANCE.disasters.rubbleClear;
  for (const id of bset) cost += buildingSize(id) ** 2 * c.buildingPerTile;
  const buildings = Array.from(bset);
  const any = roads.length + lines.length + trees.length + buildings.length + rail.length + highway.length + ramps.length + rubble.length;
  return { ok: any > 0, cost, roads, lines, trees, buildings, rail, highway, ramps, pipes, subway, rubble };
}

export interface BuildingPlan {
  ok: boolean;
  reason?: string;
  cost: number;
  baseHeight: number;
  facing: Rotation;
  clearTrees: number[];
  tiles: PlanTile[];
  /** Corner height changes that level the site (corner index -> new height). */
  heights: Map<number, number>;
  /** Part of the cost that pays for leveling. */
  levelCost: number;
}

/** Most height steps automatic site leveling may move for a building of this size. */
export function maxLevelSteps(size: number): number {
  return 12 + 10 * size * size;
}

/** Deepest foundation (in height steps) a placed building may stand on. */
export const MAX_FOUNDATION_STEPS = 3;

/**
 * Level a building site so its corners lie within a narrow band (foundations cover the rest).
 * The band is one step where possible; it widens (deeper foundations) only when corners pinned by
 * roads, lines or other buildings span more than that. The sea floor is never touched.
 * Returns the cheapest workable leveling, or null if none fits within the earthworks limit.
 */
function levelSite(m: MapLayers, x: number, y: number, size: number): { heights: Map<number, number>; steps: number } | null {
  const n = m.n;
  const W = n + 1;
  const lockedTile = (ti: number) => tileHasStructure(m, ti);
  const isLocked = (ci: number) => cornerLockedBy(m, ci, lockedTile) || m.heights[ci] < m.waterLevel;
  const corners: number[] = [];
  for (let cy = y; cy <= y + size; cy++) for (let cx = x; cx <= x + size; cx++) corners.push(cy * W + cx);
  let lo = 255, hi = 0, lockLo = 255, lockHi = -1;
  for (const c of corners) {
    const h = m.heights[c];
    lo = Math.min(lo, h); hi = Math.max(hi, h);
    if (isLocked(c)) { lockLo = Math.min(lockLo, h); lockHi = Math.max(lockHi, h); }
  }
  const hasLock = lockHi >= 0;
  const cap = maxLevelSteps(size);
  // Squeeze every corner into the band [t, t+k]; locked corners must already be inside it.
  for (let k = Math.max(1, hasLock ? lockHi - lockLo : 0); k <= MAX_FOUNDATION_STEPS; k++) {
    const tMin = Math.max(m.waterLevel, hasLock ? lockHi - k : lo - k);
    const tMax = Math.min(hasLock ? lockLo : hi, BALANCE.map.maxHeight - k);
    const options: { t: number; est: number }[] = [];
    for (let t = tMin; t <= tMax; t++) {
      let est = 0;
      for (const c of corners) { const h = m.heights[c]; est += h < t ? t - h : h > t + k ? h - t - k : 0; }
      options.push({ t, est });
    }
    options.sort((a, b) => a.est - b.est);
    for (const { t, est } of options) {
      if (est > cap) break;
      const hv = new HeightOverlay(m.heights);
      const targets = new Map<number, number>();
      for (const c of corners) {
        const h = m.heights[c];
        if (h < t) targets.set(c, t);
        else if (h > t + k) targets.set(c, t + k);
      }
      const r = propagateTargets(n, BALANCE.map.maxHeight, hv, targets, isLocked);
      if (r.ok && r.totalDelta <= cap) return { heights: hv.changes, steps: r.totalDelta };
    }
  }
  return null;
}

/** Check whether a size x size building fits with its top-left tile at (x,y). */
export function planBuilding(m: MapLayers, x: number, y: number, size: number, costPerTile: number): BuildingPlan {
  const n = m.n;
  const tiles: PlanTile[] = [];
  const clearTrees: number[] = [];
  let ok = true;
  let reason: string | undefined;
  let lo = 255;
  let hi = 0;
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      const tx = x + dx;
      const ty = y + dy;
      if (!inBounds(n, tx, ty)) { ok = false; reason ??= 'Off the edge of the map.'; continue; }
      const ti = ty * n + tx;
      let tileOk = true;
      if (tileHasStructure(m, ti)) { tileOk = false; reason ??= 'Something is already built here.'; }
      else if (isWaterTile(m, tx, ty)) { tileOk = false; reason ??= 'Cannot build on water.'; }
      const ci = tileCornerIndices(n, tx, ty);
      for (const c of ci) { lo = Math.min(lo, m.heights[c]); hi = Math.max(hi, m.heights[c]); }
      if (m.trees[ti]) clearTrees.push(ti);
      tiles.push({ x: tx, y: ty, ok: tileOk });
      if (!tileOk) ok = false;
    }
  }
  let heights = new Map<number, number>();
  let levelCost = 0;
  if (ok && hi - lo > 1) {
    // Sloped site: level it automatically, like a real builder would (for a fee).
    const lv = levelSite(m, x, y, size);
    if (lv) {
      heights = lv.heights;
      levelCost = lv.steps * BALANCE.costs.terraformPerStep;
      hi = 0;
      const W = n + 1;
      for (let cy = y; cy <= y + size; cy++) for (let cx = x; cx <= x + size; cx++) {
        const ci = cy * W + cx;
        hi = Math.max(hi, heights.get(ci) ?? m.heights[ci]);
      }
    } else {
      ok = false;
      reason = 'Too steep to level here (roads and buildings beside it hold the ground in place). Try a flatter spot.';
      tiles.forEach((t) => (t.ok = false));
    }
  }
  const facing = chooseFacing(m, x, y, size);
  const cost = size * size * costPerTile + clearTrees.length * BALANCE.costs.bulldoze.tree + levelCost;
  return { ok, reason, cost, baseHeight: hi, facing, clearTrees, tiles, heights, levelCost };
}

/** Face the building toward an adjacent road if there is one (prefers +y, then +x, -y, -x). */
export function chooseFacing(m: MapLayers, x: number, y: number, size: number): Rotation {
  const n = m.n;
  const order: Rotation[] = [2, 1, 0, 3];
  for (const d of order) {
    for (let k = 0; k < size; k++) {
      let tx: number;
      let ty: number;
      if (DIR_DX[d] === 0) { tx = x + k; ty = DIR_DY[d] < 0 ? y - 1 : y + size; }
      else { ty = y + k; tx = DIR_DX[d] < 0 ? x - 1 : x + size; }
      if (inBounds(n, tx, ty) && m.transport[ty * n + tx] !== 0) return d;
    }
  }
  return 2;
}

// ------------------------------------------------------------------ zoning

export interface ZonePlan {
  ok: boolean;
  cost: number;
  /** Tiles that will receive the zone. */
  tiles: number[];
  /** Power-line tiles the zone replaces. */
  clearPower: number[];
}

function rectTiles(n: number, x0: number, y0: number, x1: number, y1: number): number[] {
  const out: number[] = [];
  for (let y = Math.max(0, Math.min(y0, y1)); y <= Math.min(n - 1, Math.max(y0, y1)); y++) {
    for (let x = Math.max(0, Math.min(x0, x1)); x <= Math.min(n - 1, Math.max(x0, x1)); x++) out.push(y * n + x);
  }
  return out;
}

/**
 * Zone every empty land tile in the rectangle (existing zones without buildings are re-zoned).
 * Power lines standing alone on a tile are taken down and replaced by the zone: zoned land
 * carries power itself, so the grid stays connected through it.
 */
export function planZone(m: MapLayers, x0: number, y0: number, x1: number, y1: number, kind: ZoneKind, density: 1 | 2 | 3): ZonePlan {
  const n = m.n;
  const code = zoneCode(kind, density);
  const clearPower: number[] = [];
  const tiles = rectTiles(n, x0, y0, x1, y1).filter((ti) => {
    if (m.zones[ti] === code || isWaterTile(m, ti % n, Math.floor(ti / n))) return false;
    if (!tileHasStructure(m, ti)) return true;
    const lineOnly = m.power[ti] !== 0 && m.transport[ti] === 0 && m.bldg[ti] === 0 && !(m.rail?.[ti]) && !(m.highway?.[ti]) && !(m.rubble?.[ti]);
    if (lineOnly) clearPower.push(ti);
    return lineOnly;
  });
  const cost = tiles.length * BALANCE.costs.zone[density];
  return { ok: tiles.length > 0, cost, tiles, clearPower };
}

export interface DezonePlan {
  ok: boolean;
  cost: number;
  tiles: number[];
  buildings: number[];
}

export function planDezone(m: MapLayers, x0: number, y0: number, x1: number, y1: number, buildingSize: (id: number) => number): DezonePlan {
  const tiles = rectTiles(m.n, x0, y0, x1, y1).filter((ti) => m.zones[ti] !== 0);
  const ids = new Set<number>();
  for (const ti of tiles) if (m.bldg[ti]) ids.add(m.bldg[ti]);
  let cost = 0;
  for (const id of ids) cost += buildingSize(id) ** 2 * BALANCE.costs.bulldoze.buildingPerTile;
  return { ok: tiles.length > 0, cost, tiles, buildings: Array.from(ids) };
}

// -------------------------------------------------------------- power lines

export function planPowerLine(m: MapLayers, x0: number, y0: number, x1: number, y1: number): RoadPlan {
  const n = m.n;
  const path = lPath(x0, y0, x1, y1).filter((p) => inBounds(n, p.x, p.y));
  const tiles: PlanTile[] = [];
  let ok = path.length > 0;
  let reason: string | undefined;
  let cost = 0;
  const clearTrees: number[] = [];
  for (const p of path) {
    const ti = p.y * n + p.x;
    const fail = (why: string) => { tiles.push({ x: p.x, y: p.y, ok: false }); ok = false; reason ??= why; };
    if (m.power[ti]) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true }); continue; }
    // Zoned land and buildings already conduct power: the line passes through them untouched and free.
    if (m.bldg[ti] || m.zones[ti]) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true, carries: true }); continue; }
    if (m.transport[ti]) {
      const ra = networkAxis(m.transport, n, p.x, p.y);
      if (p.axis === 3 || ra === 3 || ra === p.axis || (ra === 0 && path.length > 1)) { fail('Power lines can only cross roads at right angles.'); continue; }
    }
    if (m.rail[ti]) {
      const ra = networkAxis(m.rail, n, p.x, p.y);
      if (p.axis === 3 || ra === 3 || ra === p.axis || (ra === 0 && path.length > 1)) { fail('Power lines can only cross rail at right angles.'); continue; }
    }
    const water = isWaterTile(m, p.x, p.y);
    cost += water ? BALANCE.costs.powerLineWater : BALANCE.costs.powerLine;
    if (m.trees[ti]) { clearTrees.push(ti); cost += BALANCE.costs.bulldoze.tree; }
    tiles.push({ x: p.x, y: p.y, ok: true });
  }
  return { ok, reason, tiles, cost, heights: new Map(), clearTrees };
}

// ------------------------------------------------------------- power plants

/** Check a power plant site. Plants sit on a foundation like any building. */
export function planPlant(m: MapLayers, kind: PlantKind, x: number, y: number, year: number, sandbox: boolean): BuildingPlan {
  const spec = BALANCE.power.plants[kind];
  const plan = planBuilding(m, x, y, spec.size, 0);
  plan.cost = spec.cost + plan.clearTrees.length * BALANCE.costs.bulldoze.tree + plan.levelCost;
  if (!sandbox && year < spec.unlockYear) {
    plan.ok = false;
    plan.reason = `${spec.name} technology arrives in ${spec.unlockYear}.`;
  }
  if (plan.ok && spec.needsWater) {
    // Must touch water along one side of the footprint.
    let touches = false;
    for (let k = -1; k <= spec.size && !touches; k++) {
      for (const [tx, ty] of [[x + k, y - 1], [x + k, y + spec.size], [x - 1, y + k], [x + spec.size, y + k]]) {
        if (inBounds(m.n, tx, ty) && isWaterTile(m, tx, ty)) { touches = true; break; }
      }
    }
    if (!touches) { plan.ok = false; plan.reason = 'A hydroelectric dam must be built right next to water.'; }
  }
  return plan;
}

// --------------------------------------------------------- highways & rail

/** Elevated highway: passes over roads, rail, lines and water; needs land free of buildings and zones. */
export function planHighway(m: MapLayers, x0: number, y0: number, x1: number, y1: number): RoadPlan {
  const n = m.n;
  const spec = BALANCE.transport.roads.highway;
  const path = lPath(x0, y0, x1, y1).filter((p) => inBounds(n, p.x, p.y));
  const tiles: PlanTile[] = [];
  let ok = path.length > 0;
  let reason: string | undefined;
  let cost = 0;
  const clearTrees: number[] = [];
  for (const p of path) {
    const ti = p.y * n + p.x;
    const fail = (why: string) => { tiles.push({ x: p.x, y: p.y, ok: false }); ok = false; reason ??= why; };
    if (m.highway[ti]) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true }); continue; }
    if (m.bldg[ti]) { fail('A building is in the way.'); continue; }
    if (m.zones[ti]) { fail('Highways need land that is not zoned. De-zone first.'); continue; }
    const water = isWaterTile(m, p.x, p.y);
    if (water && p.axis === 3) { fail('Highway bridges must be straight.'); continue; }
    cost += spec.cost * (water ? BALANCE.transport.bridgeMultiplier / 2 : 1);
    if (m.trees[ti]) { clearTrees.push(ti); cost += BALANCE.costs.bulldoze.tree; }
    tiles.push({ x: p.x, y: p.y, ok: true, bridge: water });
  }
  const br = checkBridgeEnds(tiles);
  if (br) { ok = false; reason ??= br; }
  return { ok, reason, tiles, cost, heights: new Map(), clearTrees };
}

/** Rail: follows the same placement and grading rules as roads; crosses roads at right angles. */
export function planRail(m: MapLayers, x0: number, y0: number, x1: number, y1: number): RoadPlan {
  const n = m.n;
  const path = lPath(x0, y0, x1, y1).filter((p) => inBounds(n, p.x, p.y));
  const hv = new HeightOverlay(m.heights);
  const planned = new Set<number>();
  const tiles: PlanTile[] = [];
  const clearTrees: number[] = [];
  let ok = path.length > 0;
  let reason: string | undefined;
  let newTiles = 0, bridgeTiles = 0, gradeSteps = 0;
  const lockedTile = (ti: number) => tileHasStructure(m, ti) || planned.has(ti);
  for (const p of path) {
    const ti = p.y * n + p.x;
    const fail = (why: string) => { tiles.push({ x: p.x, y: p.y, ok: false }); ok = false; reason ??= why; };
    if (m.rail[ti]) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true }); planned.add(ti); continue; }
    if (m.bldg[ti]) { fail('A building is in the way.'); continue; }
    if (m.transport[ti]) {
      const ra = networkAxis(m.transport, n, p.x, p.y);
      if (p.axis === 3 || ra === 3 || ra === p.axis || (ra === 0 && path.length > 1)) { fail('Rail can only cross roads at right angles.'); continue; }
    }
    if (isWaterTile(m, p.x, p.y)) {
      if (p.axis === 3) { fail('Rail bridges must be straight.'); continue; }
      tiles.push({ x: p.x, y: p.y, ok: true, bridge: true });
      planned.add(ti);
      bridgeTiles++;
      continue;
    }
    const ci = tileCornerIndices(n, p.x, p.y);
    const slope = tileRoadSlope(ci.map((c) => hv.get(c)));
    if (!m.transport[ti] && !slopeSupportsAxis(slope, p.axis)) {
      const g = gradeTile(m, hv, ci, p.axis, lockedTile);
      if (g > 0) gradeSteps += g;
    }
    if (m.trees[ti]) clearTrees.push(ti);
    planned.add(ti);
    newTiles++;
    tiles.push({ x: p.x, y: p.y, ok: true });
  }
  const R = BALANCE.transport.rail;
  const cost = newTiles * R.cost + bridgeTiles * R.cost * BALANCE.transport.bridgeMultiplier
    + gradeSteps * BALANCE.costs.roadGradePerStep + clearTrees.length * BALANCE.costs.bulldoze.tree;
  const br = checkBridgeEnds(tiles);
  if (br) { ok = false; reason ??= br; }
  return { ok, reason, tiles, cost, heights: hv.changes, clearTrees };
}

/** Underground line (water pipes or subway tunnels). */
export function planUnderground(m: MapLayers, x0: number, y0: number, x1: number, y1: number, layer: 'pipes' | 'subway'): RoadPlan {
  const n = m.n;
  const path = lPath(x0, y0, x1, y1).filter((p) => inBounds(n, p.x, p.y));
  const tiles: PlanTile[] = [];
  let ok = path.length > 0;
  let reason: string | undefined;
  let cost = 0;
  const unit = layer === 'pipes' ? BALANCE.transport.pipe.cost : BALANCE.transport.subway.cost;
  for (const p of path) {
    const ti = p.y * n + p.x;
    if (m[layer][ti]) { tiles.push({ x: p.x, y: p.y, ok: true, existing: true }); continue; }
    if (layer === 'pipes' && isWaterTile(m, p.x, p.y)) { tiles.push({ x: p.x, y: p.y, ok: false }); ok = false; reason ??= 'Pipes cannot run under water.'; continue; }
    cost += unit * (isWaterTile(m, p.x, p.y) ? 2 : 1);
    tiles.push({ x: p.x, y: p.y, ok: true });
  }
  return { ok, reason, tiles, cost, heights: new Map(), clearTrees: [] };
}

/** On-ramp: a road tile beside or under a highway. */
export function planOnRamp(m: MapLayers, x: number, y: number): { ok: boolean; reason?: string; cost: number } {
  const n = m.n;
  if (!inBounds(n, x, y)) return { ok: false, cost: 0 };
  const ti = y * n + x;
  if (m.onramp[ti]) return { ok: false, reason: 'There is already an on-ramp here.', cost: 0 };
  if (!m.transport[ti]) return { ok: false, reason: 'Place on-ramps on a road next to (or under) a highway.', cost: 0 };
  let near = m.highway[ti] !== 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const tx = x + dx, ty = y + dy;
    if (inBounds(n, tx, ty) && m.highway[ty * n + tx]) near = true;
  }
  if (!near) return { ok: false, reason: 'On-ramps must touch a highway.', cost: 0 };
  return { ok: true, cost: BALANCE.transport.onRamp };
}

// ---------------------------------------------------------- civic buildings

/** Check a service/utility/park/transport building site. */
export function planCivic(m: MapLayers, kind: string, x: number, y: number, year: number, sandbox: boolean): BuildingPlan {
  const spec = BALANCE.civic[kind];
  const plan = planBuilding(m, x, y, spec?.size ?? 1, 0);
  if (!spec) { plan.ok = false; plan.reason = 'Unknown building.'; return plan; }
  plan.cost = spec.cost + plan.clearTrees.length * BALANCE.costs.bulldoze.tree + plan.levelCost;
  if (!sandbox && spec.unlockYear && year < spec.unlockYear) {
    plan.ok = false;
    plan.reason = `Available in ${spec.unlockYear}.`;
  }
  const touches = (pred: (tx: number, ty: number) => boolean) => {
    for (let k = -1; k <= spec.size; k++) {
      for (const [tx, ty] of [[x + k, y - 1], [x + k, y + spec.size], [x - 1, y + k], [x + spec.size, y + k]]) {
        if (inBounds(m.n, tx, ty) && pred(tx, ty)) return true;
      }
    }
    return false;
  };
  if (plan.ok && spec.needsWater && !touches((tx, ty) => isWaterTile(m, tx, ty))) { plan.ok = false; plan.reason = `${spec.name} must be built right next to water.`; }
  if (plan.ok && spec.needsRail && !touches((tx, ty) => m.rail[ty * m.n + tx] !== 0)) { plan.ok = false; plan.reason = `${spec.name} must touch a rail line.`; }
  return plan;
}
