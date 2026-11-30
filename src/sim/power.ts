/**
 * Power grid. Electricity flows through power lines, buildings and zoned land
 * (like the classics: a zone passes power to its neighbors). Each connected grid
 * shares its plants' output; when demand exceeds supply, buildings nearest the
 * plants keep power and the far end of the grid goes dark.
 */
import { BALANCE } from '../config/balance';
import type { Building } from '../shared/types';
import { cityModifiers } from './policy';
import { rewardSpec } from './rewards';
import { civicNeedsPower, civicSpec, fundingFactor } from './services';
import type { CityState } from './state';

export interface PowerResult {
  powered: Uint8Array;
  supply: number;
  demand: number;
  unpoweredBuildings: number;
  /** Neighbor power deals that went through (deal id -> delivered). */
  dealDelivered: Map<number, boolean>;
  /** The grid each generator feeds (generator building id -> grid totals, MW). */
  grids: Map<number, { own: number; supply: number; demand: number }>;
}

const DPY = BALANCE.time.daysPerMonth * BALANCE.time.monthsPerYear;

export function plantAgeYears(state: CityState, b: Building): number {
  return (state.day - b.builtDay) / DPY;
}

/** Current output of a plant (MW), including wear-out and funding. */
export function plantOutput(state: CityState, b: Building): number {
  if (!b.plant) return 0;
  const spec = BALANCE.power.plants[b.plant];
  const age = plantAgeYears(state, b);
  const wear = age <= spec.lifespan ? 1 : Math.max(0, 1 - (age - spec.lifespan) / BALANCE.power.wearOutYears);
  const funding = Math.max(0.5, Math.min(1.2, state.budget.funding.power / 100));
  return spec.output * wear * (funding >= 1 ? 1 : funding);
}

/** Output of a non-plant generator (waste-to-energy), or 0. */
export function generatorOutput(state: CityState, b: Building): number {
  const spec = civicSpec(b);
  return spec?.power ? spec.power * Math.min(1, fundingFactor(state, spec.dept)) : 0;
}

function isGenerator(b: Building): boolean {
  return !!b.plant || !!civicSpec(b)?.power;
}

export function buildingPowerUse(b: Building): number {
  if (b.plant || b.abandoned) return 0;
  if (b.zone === 'civic') {
    const rs = rewardSpec(b);
    if (rs) return rs.group === 'arcology' ? (rs.power ?? 0) * (0.2 + 0.8 * b.occupancy) : 0;
    const spec = civicSpec(b);
    if (!spec || !civicNeedsPower(spec)) return 0;
    return b.size * b.size * BALANCE.services.civicPowerPerTile;
  }
  if (b.stage < BALANCE.zones.constructionStages) return 0;
  const per = BALANCE.zones.powerUse[b.density] * (b.zone === 'ind' ? 1.5 : 1);
  return b.size * b.size * per * (0.35 + 0.65 * b.occupancy);
}

export function computePower(state: CityState): PowerResult {
  const n = state.n;
  const N = n * n;
  const { bldg, zones, power, transport } = state;
  const solid = (ti: number) => bldg[ti] !== 0 || zones[ti] !== 0 || power[ti] !== 0;
  // A road tile passes power across when developed land touches it on opposite sides
  // (so built-up blocks share power, but power can't run along an empty road).
  const bridge = new Uint8Array(N);
  for (let ti = 0; ti < N; ti++) {
    if (!transport[ti] || solid(ti)) continue;
    const x = ti % n, y = (ti - x) / n;
    const side = (tx: number, ty: number) => tx >= 0 && ty >= 0 && tx < n && ty < n && (solid(ty * n + tx) || transport[ty * n + tx] !== 0);
    const sideSolid = (tx: number, ty: number) => tx >= 0 && ty >= 0 && tx < n && ty < n && solid(ty * n + tx);
    if ((sideSolid(x - 1, y) && sideSolid(x + 1, y)) || (sideSolid(x, y - 1) && sideSolid(x, y + 1))) bridge[ti] = 1;
    // Intersections inside developed blocks: road neighbors on all sides plus a solid diagonal.
    else if (side(x - 1, y) && side(x + 1, y) && side(x, y - 1) && side(x, y + 1)
      && (sideSolid(x - 1, y - 1) || sideSolid(x + 1, y + 1) || sideSolid(x + 1, y - 1) || sideSolid(x - 1, y + 1))) bridge[ti] = 1;
  }
  const conductive = (ti: number) => solid(ti) || bridge[ti] === 1;
  const comp = new Int32Array(N).fill(-1);
  const powered = new Uint8Array(N);
  const queue = new Int32Array(N);
  let supplyTotal = 0;
  let demandTotal = 0;
  let unpowered = 0;
  const buildings = state.buildings;
  let compId = 0;
  // Conservation ordinances scale demand; neighbor deals add or take power at the map edges.
  const useK = Math.max(0.3, 1 + cityModifiers(state).power);
  const use = (b: Building) => buildingPowerUse(b) * useK;
  const neighbors = state.policy?.neighbors ?? [];
  const pending = (state.policy?.deals ?? []).filter((d) => d.type === 'buyPower' || d.type === 'sellPower');
  const dealDelivered = new Map<number, boolean>();
  const grids = new Map<number, { own: number; supply: number; demand: number }>();
  for (let start = 0; start < N; start++) {
    if (comp[start] !== -1 || !conductive(start)) continue;
    // Label one grid.
    let head = 0, tail = 0;
    queue[tail++] = start;
    comp[start] = compId;
    const tiles: number[] = [];
    const ids = new Set<number>();
    let sides = 0;
    while (head < tail) {
      const ti = queue[head++];
      tiles.push(ti);
      if (bldg[ti]) ids.add(bldg[ti]);
      const x = ti % n, y = (ti - x) / n;
      if (y === 0) sides |= 1;
      if (x === n - 1) sides |= 2;
      if (y === n - 1) sides |= 4;
      if (x === 0) sides |= 8;
      if (x > 0 && comp[ti - 1] === -1 && conductive(ti - 1)) { comp[ti - 1] = compId; queue[tail++] = ti - 1; }
      if (x < n - 1 && comp[ti + 1] === -1 && conductive(ti + 1)) { comp[ti + 1] = compId; queue[tail++] = ti + 1; }
      if (y > 0 && comp[ti - n] === -1 && conductive(ti - n)) { comp[ti - n] = compId; queue[tail++] = ti - n; }
      if (y < n - 1 && comp[ti + n] === -1 && conductive(ti + n)) { comp[ti + n] = compId; queue[tail++] = ti + n; }
    }
    let supply = 0, demand = 0;
    const plantTiles: number[] = [];
    for (const id of ids) {
      const b = buildings.get(id);
      if (!b) continue;
      if (isGenerator(b)) {
        supply += b.plant ? plantOutput(state, b) : generatorOutput(state, b);
        for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) plantTiles.push((b.y + dy) * n + b.x + dx);
      } else demand += use(b);
    }
    // Deals on edges this grid touches: purchases add supply; sales only take what's spare.
    for (let i = pending.length - 1; i >= 0; i--) {
      const d = pending[i];
      const side = neighbors[d.neighbor]?.side ?? -1;
      if (side < 0 || !(sides & (1 << side))) continue;
      pending.splice(i, 1);
      if (d.type === 'buyPower') { supply += d.amount; dealDelivered.set(d.id, true); }
    }
    for (const d of (state.policy?.deals ?? [])) {
      if (d.type !== 'sellPower' || dealDelivered.has(d.id)) continue;
      const side = neighbors[d.neighbor]?.side ?? -1;
      if (side < 0 || !(sides & (1 << side))) continue;
      const ok = supply - demand >= d.amount;
      dealDelivered.set(d.id, ok);
      if (ok) { supply -= d.amount; demandTotal += d.amount; supplyTotal += d.amount; }
    }
    supplyTotal += supply;
    demandTotal += demand;
    for (const id of ids) {
      const b = buildings.get(id);
      if (b && isGenerator(b)) grids.set(id, { own: b.plant ? plantOutput(state, b) : generatorOutput(state, b), supply, demand });
    }
    const setBuilding = (b: Building, on: boolean) => {
      b.powered = on;
      if (on) for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) powered[(b.y + dy) * n + b.x + dx] = 1;
    };
    if (supply <= 0) {
      for (const id of ids) {
        const b = buildings.get(id);
        if (!b) continue;
        b.powered = false;
        if (use(b) > 0) unpowered++;
      }
    } else if (supply >= demand) {
      for (const ti of tiles) powered[ti] = 1;
      for (const id of ids) { const b = buildings.get(id); if (b) b.powered = true; }
    } else {
      // Brownout: hand out power in order of distance from the plants.
      let left = supply;
      const visited = new Set<number>(plantTiles);
      const done = new Set<number>();
      head = 0; tail = 0;
      for (const ti of plantTiles) queue[tail++] = ti;
      while (head < tail) {
        const ti = queue[head++];
        const id = bldg[ti];
        if (id && !done.has(id)) {
          done.add(id);
          const b = buildings.get(id);
          if (b) {
            const u = use(b);
            if (isGenerator(b) || u <= left) { left -= u; setBuilding(b, true); }
            else { b.powered = false; if (u > 0) unpowered++; }
          }
        } else if (!id && left > 0) powered[ti] = 1;
        const x = ti % n, y = (ti - x) / n;
        for (const nb of [x > 0 ? ti - 1 : -1, x < n - 1 ? ti + 1 : -1, y > 0 ? ti - n : -1, y < n - 1 ? ti + n : -1]) {
          if (nb >= 0 && comp[nb] === compId && !visited.has(nb)) { visited.add(nb); queue[tail++] = nb; }
        }
      }
    }
    compId++;
  }
  for (const d of state.policy?.deals ?? []) if ((d.type === 'buyPower' || d.type === 'sellPower') && !dealDelivered.has(d.id)) dealDelivered.set(d.id, false);
  // Buildings that use no electricity (parks, landmarks, rewards) never count as blacked out.
  for (const b of buildings.values()) if (b.zone === 'civic' && !isGenerator(b) && use(b) === 0) b.powered = true;
  return { powered, supply: Math.round(supplyTotal), demand: Math.round(demandTotal), unpoweredBuildings: unpowered, dealDelivered, grids };
}
