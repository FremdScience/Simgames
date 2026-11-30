/**
 * Phase 2 services: water network, garbage, and coverage-based city services
 * (police, fire, health, education, parks) with the crime, fire-risk, health and
 * education maps they produce. Coverage fades with distance, so placement matters.
 */
import { BALANCE, type CivicSpec, type Dept } from '../config/balance';
import { inBounds, isWaterTile } from '../shared/terrain';
import type { Building } from '../shared/types';
import { cityModifiers } from './policy';
import type { CityState } from './state';

const STAGES = BALANCE.zones.constructionStages;
const SV = BALANCE.services;

export function civicSpec(b: Building): CivicSpec | undefined {
  return b.zone === 'civic' && !b.plant ? BALANCE.civic[b.kind] : undefined;
}

/** Service buildings need power to work; parks, bus stops, landfills and generators don't. */
export function civicNeedsPower(spec: CivicSpec): boolean {
  return !spec.power && spec.category !== 'park' && spec.category !== 'busStop' && spec.category !== 'landfill';
}

export function fundingFactor(state: CityState, dept: Dept): number {
  const f = (state.budget.funding[dept] ?? 100) / 100;
  // 0% funding = no service; 100% = full; up to 120% gives a little extra.
  return Math.max(0, Math.min(1.12, f <= 1 ? f : 1 + (f - 1) * 0.6));
}

/** True if any tile touching the footprint's edge is water. */
export function touchesWater(state: CityState, x: number, y: number, size: number): boolean {
  for (let k = -1; k <= size; k++) {
    for (const [tx, ty] of [[x + k, y - 1], [x + k, y + size], [x - 1, y + k], [x + size, y + k]]) {
      if (inBounds(state.n, tx, ty) && isWaterTile(state, tx, ty)) return true;
    }
  }
  return false;
}

export function touchesLayer(layer: Uint8Array, n: number, x: number, y: number, size: number): boolean {
  for (let k = 0; k < size; k++) {
    for (const [tx, ty] of [[x + k, y - 1], [x + k, y + size], [x - 1, y + k], [x + size, y + k]]) {
      if (inBounds(n, tx, ty) && layer[ty * n + tx]) return true;
    }
  }
  return false;
}

// -------------------------------------------------------------------- water

export interface WaterResult {
  /** 1 where tiles receive water. */
  watered: Uint8Array;
  supply: number;
  demand: number;
  dry: number;
  treated: number;
  /** Neighbor water deals that went through (deal id -> delivered). */
  dealDelivered: Map<number, boolean>;
  /** The pipe network each water facility feeds (building id -> network totals). */
  nets: Map<number, { own: number; supply: number; demand: number }>;
}

export function buildingWaterUse(b: Building): number {
  const rs = b.zone === 'civic' ? BALANCE.rewards[b.kind] : undefined;
  if (rs) return rs.group === 'arcology' ? (rs.water ?? 0) * (0.3 + 0.7 * b.occupancy) : 0;
  if (b.zone === 'civic' || b.abandoned || b.stage < STAGES) return 0;
  return b.size * b.size * SV.waterUse[b.density] * (0.4 + 0.6 * b.occupancy);
}

/**
 * Water flows through connected pipes (and facility footprints). Every tile within
 * pipeReach of the network can draw from it. Shortages hit buildings farthest from the
 * facilities first.
 */
export function computeWater(state: CityState): WaterResult {
  const n = state.n;
  const N = n * n;
  const net = new Uint8Array(N); // pipes + facility tiles
  const facilities: { b: Building; spec: CivicSpec }[] = [];
  for (const b of state.buildings.values()) {
    const spec = civicSpec(b);
    if (!spec || (spec.category !== 'water' && spec.category !== 'waterTreatment')) continue;
    facilities.push({ b, spec });
    for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) net[(b.y + dy) * n + b.x + dx] = 1;
  }
  for (let i = 0; i < N; i++) if (state.pipes[i]) net[i] = 1;
  // Neighbor water deals connect through pipes that reach the map edge on their side.
  const neighbors = state.policy?.neighbors ?? [];
  const waterDeals = (state.policy?.deals ?? []).filter((d) => d.type === 'buyWater' || d.type === 'sellWater');
  const edgeBySide = new Map<number, number[]>();
  for (const d of waterDeals) {
    const side = neighbors[d.neighbor]?.side ?? -1;
    if (side < 0 || edgeBySide.has(side)) continue;
    const list: number[] = [];
    for (let k = 0; k < n; k++) {
      const [x, y] = side === 0 ? [k, 0] : side === 1 ? [n - 1, k] : side === 2 ? [k, n - 1] : [0, k];
      if (net[y * n + x]) list.push(y * n + x);
    }
    edgeBySide.set(side, list);
  }
  const edgeStarts = Array.from(edgeBySide.values()).flat();
  // Label pipe networks and measure distance (in pipe steps) from facilities.
  const comp = new Int32Array(N).fill(-1);
  const dist = new Uint16Array(N).fill(65535);
  const queue = new Int32Array(N);
  const supplyByComp: number[] = [];
  const fund = fundingFactor(state, 'utilities');
  let treated = 0;
  let compId = 0;
  for (const start of [...facilities.map(({ b }) => b.y * n + b.x), ...edgeStarts]) {
    if (comp[start] !== -1) continue;
    let head = 0, tail = 0;
    queue[tail++] = start;
    comp[start] = compId;
    while (head < tail) {
      const ti = queue[head++];
      const x = ti % n, y = (ti - x) / n;
      for (const nb of [x > 0 ? ti - 1 : -1, x < n - 1 ? ti + 1 : -1, y > 0 ? ti - n : -1, y < n - 1 ? ti + n : -1]) {
        if (nb >= 0 && net[nb] && comp[nb] === -1) { comp[nb] = compId; queue[tail++] = nb; }
      }
    }
    supplyByComp.push(0);
    compId++;
  }
  const ownCap = new Map<number, number>();
  for (const { b, spec } of facilities) {
    const c = comp[b.y * n + b.x];
    if (!b.powered) continue; // pumps and plants need electricity
    if (spec.category === 'waterTreatment') { treated += (spec.capacity ?? 0) * fund; continue; }
    let cap = (spec.capacity ?? 0) * fund;
    if (b.kind === 'water-pump' && touchesWater(state, b.x, b.y, b.size)) cap *= 2;
    supplyByComp[c] += cap;
    ownCap.set(b.id, cap);
  }
  // Purchased water enters the network at the edge.
  const dealDelivered = new Map<number, boolean>();
  /** The pipe network touching a neighbor's edge (the first one found), or -1. */
  const sideComp = (side: number | undefined): number => {
    for (const t of edgeBySide.get(side ?? -1) ?? []) if (comp[t] >= 0) return comp[t];
    return -1;
  };
  for (const d of waterDeals) {
    if (d.type !== 'buyWater') continue;
    const c = sideComp(neighbors[d.neighbor]?.side);
    dealDelivered.set(d.id, c >= 0);
    if (c >= 0) supplyByComp[c] += d.amount;
  }
  // Pipe distance from facility tiles (multi-source BFS within each network).
  {
    let head = 0, tail = 0;
    for (const t of edgeStarts) if (dist[t] !== 0) { dist[t] = 0; queue[tail++] = t; }
    for (const { b } of facilities) {
      for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) {
        const ti = (b.y + dy) * n + b.x + dx;
        if (dist[ti] !== 0) { dist[ti] = 0; queue[tail++] = ti; }
      }
    }
    while (head < tail) {
      const ti = queue[head++];
      const x = ti % n, y = (ti - x) / n;
      for (const nb of [x > 0 ? ti - 1 : -1, x < n - 1 ? ti + 1 : -1, y > 0 ? ti - n : -1, y < n - 1 ? ti + n : -1]) {
        if (nb >= 0 && net[nb] && dist[nb] > dist[ti] + 1) { dist[nb] = dist[ti] + 1; queue[tail++] = nb; }
      }
    }
  }
  // Reach: tiles within pipeReach of a networked tile take that network (and its distance + reach).
  const R = SV.pipeReach;
  const reachComp = new Int32Array(N).fill(-1);
  const reachDist = new Uint16Array(N).fill(65535);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const ti = y * n + x;
      if (!net[ti] || comp[ti] < 0) continue;
      for (let dy = -R; dy <= R; dy++) {
        const ty = y + dy;
        if (ty < 0 || ty >= n) continue;
        const span = R - Math.abs(dy);
        for (let dx = -span; dx <= span; dx++) {
          const tx = x + dx;
          if (tx < 0 || tx >= n) continue;
          const t = ty * n + tx;
          const d = dist[ti] + Math.abs(dx) + Math.abs(dy);
          if (d < reachDist[t]) { reachDist[t] = d; reachComp[t] = comp[ti]; }
        }
      }
    }
  }
  // Allocate supply to buildings nearest the facilities first.
  const consumers: { b: Building; use: number; c: number; d: number }[] = [];
  let demand = 0;
  const useK = Math.max(0.3, 1 + cityModifiers(state).water);
  for (const b of state.buildings.values()) {
    const use = buildingWaterUse(b) * useK;
    let best = 65535, c = -1;
    for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) {
      const t = (b.y + dy) * n + b.x + dx;
      if (reachDist[t] < best) { best = reachDist[t]; c = reachComp[t]; }
    }
    if (use > 0) demand += use;
    consumers.push({ b, use, c, d: best });
  }
  consumers.sort((a, b2) => a.d - b2.d);
  const left = supplyByComp.slice();
  const watered = new Uint8Array(N);
  let dry = 0;
  const demandByComp = supplyByComp.map(() => 0);
  for (const { use, c } of consumers) if (c >= 0 && use > 0) demandByComp[c] += use;
  const nets = new Map<number, { own: number; supply: number; demand: number }>();
  for (const { b, spec } of facilities) {
    const c = comp[b.y * n + b.x];
    if (spec.category === 'water' && c >= 0) nets.set(b.id, { own: ownCap.get(b.id) ?? 0, supply: supplyByComp[c], demand: demandByComp[c] });
  }
  for (const { b, use, c } of consumers) {
    let ok = c >= 0 && (use === 0 || left[c] >= use);
    if (ok && use > 0) left[c] -= use;
    if (c < 0 && use === 0) ok = false;
    b.water = ok;
    if (!ok && use > 0) dry++;
  }
  for (let i = 0; i < N; i++) if (reachComp[i] >= 0 && supplyByComp[reachComp[i]] > 0) watered[i] = 1;
  // Water sales only take what the city doesn't need.
  for (const d of waterDeals) {
    if (d.type !== 'sellWater') continue;
    const c = sideComp(neighbors[d.neighbor]?.side);
    const ok = c >= 0 && left[c] >= d.amount;
    if (ok) { left[c] -= d.amount; demand += d.amount; }
    dealDelivered.set(d.id, ok);
  }
  return { watered, supply: Math.round(supplyByComp.reduce((a, v) => a + v, 0)), demand: Math.round(demand), dry, treated, dealDelivered, nets };
}

// ------------------------------------------------------------------ garbage

export interface GarbageResult {
  made: number;
  capacity: number;
  backlog: number;
  /** Landfills whose fill stage changed (need a sprite update). */
  changed: Building[];
}

export function buildingGarbage(b: Building): number {
  const rs = b.zone === 'civic' ? BALANCE.rewards[b.kind] : undefined;
  if (rs) return rs.group === 'arcology' ? (rs.residents ?? 0) * 0.004 * b.occupancy : 0; // arcologies recycle most of their waste
  if (b.zone === 'civic' || b.abandoned || b.stage < STAGES) return 0;
  return b.size * b.size * SV.garbage[b.density] * (0.3 + 0.7 * b.occupancy);
}

export function landfillStage(b: Building): number {
  const cap = BALANCE.civic.landfill.capacity ?? 1;
  return Math.min(3, Math.floor(((b.fill ?? 0) / cap) * 4));
}

export function monthlyGarbage(state: CityState, prevBacklog: number, importTons = 0, exportTons = 0): GarbageResult {
  let made = 0;
  let recyclers = 0;
  for (const b of state.buildings.values()) {
    made += buildingGarbage(b);
    if (b.kind === 'recycling') recyclers++;
  }
  made *= Math.max(0.3, 1 + cityModifiers(state).garbage);
  // Each recycling center handles the recyclables of roughly 6,000 tons/month.
  const recycleShare = Math.min(1, (recyclers * 6000) / Math.max(1, made));
  made *= 1 - SV.recyclingCut * recycleShare * fundingFactor(state, 'utilities');
  const fund = fundingFactor(state, 'utilities');
  // Neighbors' garbage comes in by truck; exported garbage leaves the same way.
  let toDispose = Math.max(0, made + prevBacklog + importTons - exportTons);
  let burnCap = 0;
  const landfills: Building[] = [];
  for (const b of state.buildings.values()) {
    const spec = civicSpec(b);
    if (!spec) continue;
    if (spec.category === 'incinerator') burnCap += (spec.capacity ?? 0) * fund;
    else if (spec.category === 'landfill') landfills.push(b);
  }
  const burned = Math.min(toDispose, burnCap);
  toDispose -= burned;
  let landfillRoom = 0;
  const changed: Building[] = [];
  for (const b of landfills) {
    const cap = BALANCE.civic.landfill.capacity ?? 0;
    const room = Math.max(0, cap - (b.fill ?? 0));
    landfillRoom += room;
    const take = Math.min(room, toDispose, 4000 * fund);
    if (take > 0) {
      const before = landfillStage(b);
      b.fill = (b.fill ?? 0) + take;
      toDispose -= take;
      if (landfillStage(b) !== before) { b.variant = landfillStage(b); changed.push(b); }
    }
  }
  // Uncollected garbage piles up; a little rots away or gets hauled informally.
  const backlog = Math.max(0, toDispose * 0.85);
  return { made: Math.round(made), capacity: Math.round(burnCap + Math.min(landfillRoom, 4000 * landfills.length * fund)), backlog: Math.round(backlog), changed };
}

// ---------------------------------------------------------------- coverage

export interface CoverageMaps {
  police: Float32Array;
  fire: Float32Array;
  health: Float32Array;
  education: Float32Array;
  /** Land value bonus from parks (0..~60). */
  parks: Float32Array;
  /** Freight-yard boost for industry (0..1). */
  freight: Float32Array;
  /** Nuisance from jails/landfills (0..1). */
  nuisance: Float32Array;
  approvalBonus: number;
  libraryBoost: number;
  museumBoost: number;
}

/** Stamp a linear falloff disc into a field (max or add). */
function stamp(field: Float32Array, n: number, cx: number, cy: number, r: number, strength: number, mode: 'max' | 'add'): void {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(n - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(n - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d >= r) continue;
      const v = strength * (1 - d / r);
      const i = y * n + x;
      if (mode === 'max') { if (v > field[i]) field[i] = v; } else field[i] += v;
    }
  }
}

export function computeCoverage(state: CityState): CoverageMaps {
  const n = state.n;
  const N = n * n;
  const m: CoverageMaps = {
    police: new Float32Array(N), fire: new Float32Array(N), health: new Float32Array(N), education: new Float32Array(N),
    parks: new Float32Array(N), freight: new Float32Array(N), nuisance: new Float32Array(N),
    approvalBonus: 0, libraryBoost: 0, museumBoost: 0,
  };
  for (const b of state.buildings.values()) {
    const spec = civicSpec(b);
    if (!spec) continue;
    const cx = b.x + b.size / 2, cy = b.y + b.size / 2;
    const f = fundingFactor(state, spec.dept) * (civicNeedsPower(spec) && !b.powered ? SV.unpoweredService : 1);
    const r = (spec.radius ?? 0) * (0.6 + 0.4 * Math.min(1, f));
    switch (spec.category) {
      case 'police': stamp(m.police, n, cx, cy, r, f, 'max'); break;
      case 'fire': stamp(m.fire, n, cx, cy, r, f, 'max'); break;
      case 'health': stamp(m.health, n, cx, cy, r, f * (b.kind === 'hospital' ? 1 : 0.75), 'max'); break;
      case 'school': stamp(m.education, n, cx, cy, r, f * (b.kind === 'college' ? 0.6 : b.kind === 'high-school' ? 0.5 : 0.45), 'add'); break;
      case 'library': stamp(m.education, n, cx, cy, r, f * 0.2, 'add'); m.libraryBoost += 0.5 * f; break;
      case 'museum': m.museumBoost += 2 * f; m.approvalBonus += (spec.approval ?? 0) * f; break;
      case 'park':
        stamp(m.parks, n, cx, cy, r + b.size / 2, (spec.landValue ?? 0) * Math.min(1, f + 0.3), 'add');
        m.approvalBonus += (spec.approval ?? 0) * Math.min(1, f);
        break;
      case 'freightYard': stamp(m.freight, n, cx, cy, spec.radius ?? 12, 1, 'max'); break;
      case 'jail': stamp(m.nuisance, n, cx, cy, 6, 0.8, 'max'); break;
      case 'landfill': stamp(m.nuisance, n, cx, cy, 7, 0.9, 'max'); break;
      default: break;
    }
  }
  // Reward buildings and landmarks lift the land around them.
  for (const b of state.buildings.values()) {
    const rs = b.zone === 'civic' ? BALANCE.rewards[b.kind] : undefined;
    if (rs?.landValue) stamp(m.parks, n, b.x + b.size / 2, b.y + b.size / 2, (rs.radius ?? 6) + b.size / 2, rs.landValue, 'add');
  }
  // Business deals that make bad neighbors (prison, toxic dump, test range).
  for (const b of state.buildings.values()) {
    const bs = b.zone === 'civic' ? BALANCE.business[b.kind] : undefined;
    if (bs?.nuisance) stamp(m.nuisance, n, b.x + b.size / 2, b.y + b.size / 2, bs.nuisanceRadius ?? 8, bs.nuisance, 'max');
  }
  for (let i = 0; i < N; i++) {
    if (m.education[i] > 1) m.education[i] = 1;
    if (m.parks[i] > 60) m.parks[i] = 60;
  }
  m.approvalBonus = Math.min(10, m.approvalBonus);
  return m;
}

export interface CityConditions {
  crime: number;
  fireRisk: number;
  health: number;
  lifeExpectancy: number;
  inmates: number;
  jailCapacity: number;
  /** Per-tile fire risk and health (0..255) for data maps. */
  fireMap: Uint8Array;
  healthMap: Uint8Array;
}

/** Monthly crime, fire risk and health maps from density, land value and coverage. */
export function computeConditions(
  state: CityState, cov: CoverageMaps, treatedWater: number, waterDemand: number, crimeOut: Uint8Array = state.crime,
): CityConditions {
  const n = state.n;
  const N = n * n;
  const fireMap = new Uint8Array(N);
  const healthMap = new Uint8Array(N);
  let jailCapacity = 0;
  const mods = cityModifiers(state);
  const crimeK = Math.max(0.2, 1 + mods.crime);
  const fireK = Math.max(0.2, 1 + mods.fireRisk);
  for (const b of state.buildings.values()) {
    jailCapacity += (b.zone === 'civic' ? BALANCE.business[b.kind]?.jailCapacity : 0) ?? 0;
    const spec = civicSpec(b);
    if (spec?.category === 'jail') jailCapacity += (spec.capacity ?? 0) * fundingFactor(state, 'police');
    // Stations have a few holding cells, so small towns don't need a jail yet.
    else if (spec?.category === 'police') jailCapacity += b.size >= 3 ? 150 : 50;
  }
  // Raw crime before policing, to size the jail requirement. Small towns have little crime.
  const unemployment = state.stats.unemployment;
  const townSize = 0.4 + 0.6 * Math.min(1, state.stats.population / BALANCE.services.effects.crimeFullPop);
  const raw = new Float32Array(N);
  let arrests = 0;
  for (const b of state.buildings.values()) {
    if (b.zone === 'civic' || b.stage < STAGES) continue;
    const density = (b.capacity / (b.size * b.size)) / (b.zone === 'res' ? 260 : 150);
    for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) {
      const i = (b.y + dy) * n + b.x + dx;
      const lv = state.landValue[i] / 255;
      let c = (0.25 + 0.75 * Math.min(1, density)) * (1.25 - lv) * (0.6 + unemployment * 1.5) * (b.abandoned ? 1.6 : b.occupancy + 0.2);
      if (b.zone === 'com') c *= 1.15;
      raw[i] = Math.min(1.4, c * townSize * crimeK);
      arrests += raw[i] * cov.police[i];
    }
  }
  const inmates = arrests * BALANCE.services.arrestsPerCrime * 255;
  const jailFactor = inmates <= 0 ? 1 : Math.min(1, 0.45 + 0.55 * (jailCapacity / inmates));
  let crimeSum = 0, crimeN = 0, fireSum = 0, healthSum = 0, healthN = 0;
  const treatedShare = waterDemand > 0 ? Math.min(1, treatedWater / waterDemand) : 0;
  for (let i = 0; i < N; i++) {
    const r = raw[i];
    if (r > 0) {
      const c = r * (1 - 0.85 * cov.police[i] * jailFactor);
      crimeOut[i] = Math.max(0, Math.min(255, Math.round(c * 180)));
      crimeSum += crimeOut[i]; crimeN++;
    } else crimeOut[i] = Math.round(crimeOut[i] * 0.5);
    const id = state.bldg[i];
    if (id) {
      const b = state.buildings.get(id)!;
      const base = b.zone === 'ind' ? 0.75 : b.zone === 'com' ? 0.5 : b.zone === 'res' ? 0.4 : 0.2;
      const risk = base * (0.5 + 0.5 * b.density / 3) * (1 - 0.9 * cov.fire[i]) * fireK;
      fireMap[i] = Math.round(Math.min(1, risk) * 255);
      fireSum += fireMap[i];
      const h = Math.max(0, Math.min(1, 0.5 + 0.45 * cov.health[i] + 0.08 * treatedShare - state.pollution[i] / 255 * 0.4 + mods.health));
      healthMap[i] = Math.round(h * 255);
      if (b.zone === 'res') { healthSum += h * b.capacity * b.occupancy; healthN += b.capacity * b.occupancy; }
    }
  }
  const crime = crimeN ? crimeSum / crimeN : 0;
  const health = healthN ? healthSum / healthN : 0.45;
  return {
    crime: Math.round(crime),
    fireRisk: crimeN ? Math.round(fireSum / Math.max(1, crimeN)) : 0,
    health: Math.round(health * 100),
    lifeExpectancy: Math.round(55 + health * 30),
    inmates: Math.round(inmates),
    jailCapacity: Math.round(jailCapacity),
    fireMap,
    healthMap,
  };
}

/** Education drifts slowly toward local school coverage (weighted by residents). */
export function updateEducation(state: CityState, cov: CoverageMaps): number {
  let sum = 0, w = 0;
  for (const b of state.buildings.values()) {
    if (b.zone !== 'res' || b.abandoned || b.stage < STAGES) continue;
    const people = b.capacity * b.occupancy;
    sum += cov.education[b.y * state.n + b.x] * people;
    w += people;
  }
  const target = Math.min(100, (w > 0 ? (sum / w) * 100 : 0) + cov.libraryBoost * 2 + cov.museumBoost * 3 + 10 + cityModifiers(state).education);
  const cur = state.stats.education;
  return Math.round((cur + (target - cur) * SV.educationDrift * 4) * 10) / 10;
}

/** Department upkeep for the monthly report. */
export function civicUpkeep(state: CityState): Record<Dept, number> {
  const out: Record<Dept, number> = { police: 0, fire: 0, health: 0, education: 0, parks: 0, utilities: 0, transit: 0 };
  for (const b of state.buildings.values()) {
    const spec = civicSpec(b);
    if (!spec) continue;
    out[spec.dept] += (spec.upkeep / 12) * ((state.budget.funding[spec.dept] ?? 100) / 100);
  }
  return out;
}
