/**
 * Disasters and emergency response (Phase 5): fire, flood, tornado, earthquake, riot and a
 * UFO attack. Fires live on a per-tile layer and spread day by day; fire stations nearby
 * and dispatched fire units put them out. Movers (tornado, UFO, riot) drift across the map.
 * Destroyed buildings leave rubble that has to be bulldozed. All randomness uses ctx.rng.
 */
import { BALANCE, type DisasterKind } from '../config/balance';
import type { CommandResult } from '../shared/protocol';
import { inBounds, isWaterTile } from '../shared/terrain';
import type { Building, Disaster } from '../shared/types';
import type { SimCtx } from './ctx';
import { fundingFactor } from './services';
import type { CityState } from './state';

const DZ = BALANCE.disasters;
const NAMES: Record<DisasterKind, string> = {
  fire: 'Fire', flood: 'Flood', tornado: 'Tornado', earthquake: 'Earthquake', riot: 'Riot', ufo: 'UFO attack',
};

export function disasterName(k: DisasterKind): string {
  return NAMES[k];
}

/** Fire and police units the city can dispatch (headquarters count double). */
export function unitsAvailable(state: CityState): { fire: number; police: number } {
  let fire = 0, police = 0;
  for (const b of state.buildings.values()) {
    if (b.zone !== 'civic') continue;
    if (b.kind === 'fire') fire += DZ.unitsPerStation;
    else if (b.kind === 'fire-hq') fire += 2 * DZ.unitsPerStation;
    else if (b.kind === 'police') police += DZ.unitsPerStation;
    else if (b.kind === 'police-hq') police += 2 * DZ.unitsPerStation;
  }
  return { fire, police };
}

function flammable(s: CityState, ti: number): boolean {
  return s.bldg[ti] !== 0 || s.trees[ti] > 0;
}

/** Replace a building with rubble (zones stay, so it can regrow once cleared). */
export function destroyBuilding(ctx: SimCtx, b: Building): void {
  const s = ctx.state;
  ctx.simRemoveBuilding(b.id);
  for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) {
    const ti = (b.y + dy) * s.n + b.x + dx;
    if (s.fire[ti]) ctx.simSetTile('fire', ti, 0);
    ctx.simSetTile('rubble', ti, 1 + ctx.rng.int(0, 3));
  }
}

function ignite(ctx: SimCtx, ti: number): void {
  const s = ctx.state;
  if (s.fire[ti] || !flammable(s, ti)) return;
  ctx.simSetTile('fire', ti, 1);
  s.stats.burning = Math.max(1, s.stats.burning); // wakes the daily fire step
}

/** Set a whole building alight. */
function igniteBuilding(ctx: SimCtx, b: Building): void {
  for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) ignite(ctx, (b.y + dy) * ctx.state.n + b.x + dx);
}

function buildingsWithin(s: CityState, x: number, y: number, r: number): Building[] {
  const out: Building[] = [];
  for (const b of s.buildings.values()) {
    const cx = b.x + b.size / 2, cy = b.y + b.size / 2;
    if (Math.hypot(cx - x, cy - y) <= r + b.size / 2) out.push(b);
  }
  return out;
}

function randomBuilding(ctx: SimCtx, filter: (b: Building) => boolean = () => true): Building | null {
  const list = Array.from(ctx.state.buildings.values()).filter(filter);
  return list.length ? ctx.rng.pick(list) : null;
}

// ------------------------------------------------------------------ starting

/** Start a disaster (random spot if none is given). */
export function startDisaster(ctx: SimCtx, kind: DisasterKind, px?: number, py?: number): CommandResult {
  const s = ctx.state;
  const n = s.n;
  const rng = ctx.rng;
  const pol = s.disasters;
  let x = px ?? -1, y = py ?? -1;
  let radius = 0;
  let heading = 0;
  let days = 0;
  const given = px !== undefined && py !== undefined;
  switch (kind) {
    case 'fire': {
      if (given) {
        if (!inBounds(n, x, y) || !flammable(s, y * n + x)) return { ok: false, message: 'There is nothing to burn there.' };
        const b = s.buildings.get(s.bldg[y * n + x]);
        if (b) igniteBuilding(ctx, b); else ignite(ctx, y * n + x);
      } else {
        const b = randomBuilding(ctx, (b2) => !b2.plant);
        if (!b) return { ok: false, message: 'There is nothing to burn yet.' };
        igniteBuilding(ctx, b);
        x = b.x; y = b.y;
      }
      days = 999;
      break;
    }
    case 'flood': {
      // A low shore with buildings nearby.
      let best = -1, bx = -1, by = -1;
      const tries = given ? [[x, y]] : Array.from({ length: 300 }, () => [rng.int(0, n - 1), rng.int(0, n - 1)]);
      for (const [tx, ty] of tries) {
        if (!inBounds(n, tx, ty)) continue;
        let shore = isWaterTile(s, tx, ty);
        for (let d = -2; d <= 2 && !shore; d++) for (let e = -2; e <= 2 && !shore; e++) if (inBounds(n, tx + d, ty + e) && isWaterTile(s, tx + d, ty + e)) shore = true;
        if (!shore) continue;
        const score = buildingsWithin(s, tx, ty, 8).length + 1;
        if (score > best) { best = score; bx = tx; by = ty; }
      }
      if (best < 0) return { ok: false, message: given ? 'Floods need water nearby.' : 'There is no shoreline to flood.' };
      x = bx; y = by;
      radius = DZ.flood.radius;
      let flooded = 0;
      for (let ty = y - radius; ty <= y + radius; ty++) for (let tx = x - radius; tx <= x + radius; tx++) {
        if (!inBounds(n, tx, ty) || Math.hypot(tx - x, ty - y) > radius || isWaterTile(s, tx, ty)) continue;
        const c = s.heights;
        const W = n + 1;
        const lo = Math.min(c[ty * W + tx], c[ty * W + tx + 1], c[(ty + 1) * W + tx], c[(ty + 1) * W + tx + 1]);
        if (lo > s.waterLevel + DZ.flood.maxRise) continue;
        ctx.simSetTile('flood', ty * n + tx, DZ.flood.days);
        flooded++;
      }
      if (!flooded) return { ok: false, message: 'The ground there is too high to flood.' };
      s.stats.flooded = flooded; // wakes the daily flood step
      // Water damage.
      for (const b of buildingsWithin(s, x, y, radius)) {
        if (!s.flood[b.y * n + b.x] || b.plant) continue;
        if (rng.chance(DZ.flood.damageChance)) {
          if (b.zone === 'civic' || rng.chance(0.4)) destroyBuilding(ctx, b);
          else { b.abandoned = true; b.occupancy = 0; ctx.simUpdateBuilding(b); }
        }
      }
      days = 999;
      break;
    }
    case 'tornado': {
      if (given) { heading = rng.range(0, Math.PI * 2); } else {
        const side = rng.int(0, 3);
        const k = rng.range(0.2, 0.8) * n;
        [x, y] = side === 0 ? [k, 0] : side === 1 ? [n - 1, k] : side === 2 ? [k, n - 1] : [0, k];
        heading = Math.atan2(n / 2 - y, n / 2 - x) + rng.range(-0.5, 0.5);
      }
      radius = DZ.tornado.radius;
      days = DZ.tornado.days;
      break;
    }
    case 'earthquake': {
      if (!given) {
        const b = randomBuilding(ctx);
        if (b) { x = b.x; y = b.y; } else { x = rng.int(0, n - 1); y = rng.int(0, n - 1); }
      }
      radius = rng.int(DZ.earthquake.minRadius, DZ.earthquake.maxRadius);
      let destroyed = 0;
      for (const b of buildingsWithin(s, x, y, radius)) {
        const d = Math.hypot(b.x + b.size / 2 - x, b.y + b.size / 2 - y) / radius;
        const p = DZ.earthquake.centerDamage * Math.max(0, 1 - d);
        if (rng.chance(p)) {
          destroyBuilding(ctx, b);
          destroyed++;
        } else if (rng.chance(DZ.earthquake.fireChance * (1 - d))) igniteBuilding(ctx, b);
      }
      // Cracked roads, rails and pipes near the epicenter.
      const r2 = radius / 2;
      for (let ty = Math.floor(y - r2); ty <= y + r2; ty++) for (let tx = Math.floor(x - r2); tx <= x + r2; tx++) {
        if (!inBounds(n, tx, ty)) continue;
        const ti = ty * n + tx;
        const p = DZ.earthquake.roadBreak * (1 - Math.hypot(tx - x, ty - y) / r2);
        if (p <= 0) continue;
        if (s.transport[ti] && !isWaterTile(s, tx, ty) && rng.chance(p)) { ctx.simSetTile('transport', ti, 0); ctx.simSetTile('rubble', ti, 1 + rng.int(0, 3)); }
        if (s.pipes[ti] && rng.chance(p)) ctx.simSetTile('pipes', ti, 0);
        if (s.rail[ti] && !isWaterTile(s, tx, ty) && rng.chance(p)) ctx.simSetTile('rail', ti, 0);
        if (s.power[ti] && rng.chance(p)) ctx.simSetTile('power', ti, 0);
      }
      ctx.event({ kind: 'shake', days: DZ.earthquake.shakeDays });
      if (destroyed) ctx.message('warning', `The earthquake destroyed ${destroyed} building${destroyed === 1 ? '' : 's'}.`);
      days = DZ.earthquake.shakeDays;
      break;
    }
    case 'riot': {
      if (!given) {
        const dense = Array.from(s.buildings.values()).filter((b) => (b.zone === 'res' || b.zone === 'com') && b.stage >= 3);
        dense.sort((a, b) => b.capacity - a.capacity);
        const b = dense.length ? dense[rng.int(0, Math.min(dense.length, 10) - 1)] : null;
        if (!b) return { ok: false, message: 'There is nobody here to riot.' };
        x = b.x; y = b.y;
      }
      radius = DZ.riot.radius;
      days = DZ.riot.days;
      break;
    }
    case 'ufo': {
      if (!given) {
        const b = randomBuilding(ctx);
        x = b ? b.x : rng.int(0, n - 1);
        y = b ? b.y : rng.int(0, n - 1);
      }
      heading = rng.range(0, Math.PI * 2);
      radius = DZ.ufo.radius;
      days = DZ.ufo.days;
      break;
    }
  }
  const d: Disaster = { id: pol.nextId++, kind, x, y, heading, day: s.day, daysLeft: days, radius };
  pol.active = [...pol.active, d];
  pol.lastDay = s.day;
  const where = kind === 'tornado' ? 'A tornado is touching down' : kind === 'ufo' ? 'An unidentified flying object is attacking the city' : `${NAMES[kind]}!`;
  ctx.message('warning', `${where}${kind === 'fire' ? ' Fire units can be dispatched from the Emergency menu.' : kind === 'riot' ? ' Rioters are rampaging. Dispatch police from the Emergency menu.' : ''}`);
  ctx.event({ kind: 'disaster', disaster: kind, x: Math.round(x), y: Math.round(y) });
  return { ok: true };
}

// ------------------------------------------------------------------ daily

function unitNear(s: CityState, kind: 'fire' | 'police', x: number, y: number, r: number): boolean {
  return s.disasters.units.some((u) => u.kind === kind && Math.abs(u.x - x) <= r && Math.abs(u.y - y) <= r);
}

/** Burn, spread and put out fires; destroy what burns too long. */
function fireStep(ctx: SimCtx): number {
  const s = ctx.state;
  const n = s.n;
  const F = DZ.fire;
  const cov = ctx.coverage;
  const fund = fundingFactor(s, 'fire');
  const burning: number[] = [];
  for (let i = 0; i < n * n; i++) if (s.fire[i]) burning.push(i);
  if (!burning.length) return 0;
  const ignitions: number[] = [];
  const burntOut = new Set<number>();
  for (const ti of burning) {
    const x = ti % n, y = (ti - x) / n;
    if (!flammable(s, ti)) { ctx.simSetTile('fire', ti, 0); continue; }
    // Firefighters.
    const station = (cov?.fire[ti] ?? 0) * F.stationPutOut * fund;
    const unit = unitNear(s, 'fire', x, y, F.unitRadius) ? F.unitPutOut : 0;
    if (ctx.rng.chance(Math.min(0.95, F.naturalPutOut + station + unit))) { ctx.simSetTile('fire', ti, 0); continue; }
    const days = Math.min(255, s.fire[ti] + 1);
    ctx.simSetTile('fire', ti, days);
    // Spread.
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (!inBounds(n, nx, ny)) continue;
      const nt = ny * n + nx;
      if (s.fire[nt] || !flammable(s, nt)) continue;
      const base = s.bldg[nt] ? F.spreadChance : F.treeSpread;
      if (ctx.rng.chance(base * (1 - 0.7 * (cov?.fire[nt] ?? 0)))) ignitions.push(nt);
    }
    if (days >= (s.bldg[ti] ? F.burnDays : F.burnDays / 2)) burntOut.add(ti);
  }
  for (const ti of ignitions) ignite(ctx, ti);
  for (const ti of burntOut) {
    const id = s.bldg[ti];
    const b = id ? s.buildings.get(id) : undefined;
    if (b) destroyBuilding(ctx, b);
    else { ctx.simSetTile('trees', ti, 0); ctx.simSetTile('fire', ti, 0); }
  }
  return burning.length;
}

function floodStep(ctx: SimCtx): number {
  const s = ctx.state;
  let left = 0;
  for (let i = 0; i < s.flood.length; i++) {
    if (!s.flood[i]) continue;
    ctx.simSetTile('flood', i, s.flood[i] - 1);
    if (s.flood[i]) left++;
  }
  return left;
}

/** Move a drifting disaster one step, keeping it on the map. */
function drift(ctx: SimCtx, d: Disaster, step: number, wobble: number): boolean {
  const n = ctx.state.n;
  d.heading += ctx.rng.range(-wobble, wobble);
  d.x += Math.cos(d.heading) * step;
  d.y += Math.sin(d.heading) * step;
  if (d.kind !== 'tornado') {
    // UFOs and riots stay inside the map: bounce off the edges.
    if (d.x < 2 || d.x > n - 3) { d.heading = Math.PI - d.heading; d.x = Math.max(2, Math.min(n - 3, d.x)); }
    if (d.y < 2 || d.y > n - 3) { d.heading = -d.heading; d.y = Math.max(2, Math.min(n - 3, d.y)); }
    return true;
  }
  return d.x >= -1 && d.y >= -1 && d.x <= n && d.y <= n;
}

/** Daily disaster step (only does work while something is happening). */
export function dailyDisasters(ctx: SimCtx): void {
  const s = ctx.state;
  const pol = s.disasters;
  const burning = s.stats.burning > 0 || pol.active.some((d) => d.kind === 'fire') ? fireStep(ctx) : 0;
  const flooded = s.stats.flooded > 0 ? floodStep(ctx) : 0;
  s.stats.burning = burning;
  s.stats.flooded = flooded;
  if (!pol.active.length) return;
  const keep: Disaster[] = [];
  for (const d of pol.active) {
    let alive = true;
    switch (d.kind) {
      case 'fire': alive = burning > 0; break;
      case 'flood': alive = flooded > 0; break;
      case 'earthquake': alive = --d.daysLeft > 0; break;
      case 'tornado': {
        for (let k = 0; k < DZ.tornado.stepsPerDay && alive; k++) {
          alive = drift(ctx, d, 1, 0.35);
          for (const b of buildingsWithin(s, d.x, d.y, d.radius)) {
            destroyBuilding(ctx, b);
            if (ctx.rng.chance(DZ.tornado.fireChance)) {
              // Sparks from the wreckage catch on the neighbors.
              for (const [dx, dy] of [[b.size, 0], [0, b.size], [-1, 0], [0, -1]]) {
                if (inBounds(s.n, b.x + dx, b.y + dy)) ignite(ctx, (b.y + dy) * s.n + b.x + dx);
              }
            }
          }
          const tx = Math.round(d.x), ty = Math.round(d.y);
          for (let dy = -d.radius; dy <= d.radius; dy++) for (let dx = -d.radius; dx <= d.radius; dx++) {
            if (!inBounds(s.n, tx + dx, ty + dy)) continue;
            const ti = (ty + dy) * s.n + tx + dx;
            if (s.trees[ti]) ctx.simSetTile('trees', ti, 0);
            if (s.power[ti]) ctx.simSetTile('power', ti, 0);
          }
        }
        alive = alive && --d.daysLeft > 0;
        break;
      }
      case 'ufo': {
        // Over open country it heads for the city; over buildings it wanders and zaps.
        if (!buildingsWithin(s, d.x, d.y, d.radius + 2).length) {
          let best: Building | null = null, bestD = Infinity;
          for (const b of s.buildings.values()) {
            const dd = Math.hypot(b.x + b.size / 2 - d.x, b.y + b.size / 2 - d.y);
            if (dd < bestD) { bestD = dd; best = b; }
          }
          if (best) d.heading = Math.atan2(best.y + best.size / 2 - d.y, best.x + best.size / 2 - d.x);
          drift(ctx, d, DZ.ufo.travelSteps, 0.1);
        } else drift(ctx, d, DZ.ufo.stepsPerDay, 0.8);
        for (let z = 0; z < DZ.ufo.zapsPerDay; z++) {
          const targets = buildingsWithin(s, d.x, d.y, d.radius);
          if (!targets.length) break;
          const b = ctx.rng.pick(targets);
          if (ctx.rng.chance(0.5)) destroyBuilding(ctx, b); else igniteBuilding(ctx, b);
        }
        alive = --d.daysLeft > 0;
        break;
      }
      case 'riot': {
        drift(ctx, d, 0.6, 1.2);
        const R = DZ.riot;
        for (const b of buildingsWithin(s, d.x, d.y, d.radius)) {
          if (b.zone === 'civic' || !ctx.rng.chance(R.damageChance)) continue;
          if (ctx.rng.chance(R.fireChance)) igniteBuilding(ctx, b);
          else if (!b.abandoned) { b.abandoned = true; b.occupancy = 0; ctx.simUpdateBuilding(b); }
        }
        // Police calm things down: nearby stations shorten the riot, dispatched units can end it.
        const cov = ctx.coverage?.police[Math.max(0, Math.min(s.n * s.n - 1, Math.round(d.y) * s.n + Math.round(d.x)))] ?? 0;
        d.daysLeft -= 1 + Math.round(cov * 2);
        if (unitNear(s, 'police', d.x, d.y, R.unitRadius) && ctx.rng.chance(R.unitDisperse)) {
          ctx.message('success', 'Police have broken up the riot.');
          d.daysLeft = 0;
        }
        alive = d.daysLeft > 0;
        break;
      }
    }
    if (alive) keep.push(d);
    else if (d.kind !== 'riot' || d.daysLeft <= 0) ctx.message('info', `${NAMES[d.kind]} is over.${s.stats.rubble ? ' Bulldoze the rubble so the city can rebuild.' : ''}`);
  }
  pol.active = keep;
  // Units go home when their work is done.
  const fires = s.stats.burning > 0;
  const riots = keep.some((d) => d.kind === 'riot');
  pol.units = pol.units.filter((u) => (u.kind === 'fire' ? fires : riots));
}

/** Monthly: random disasters (if enabled) and riots that grow out of unrest. */
export function monthlyDisasterCheck(ctx: SimCtx): void {
  const s = ctx.state;
  let rubble = 0;
  for (let i = 0; i < s.rubble.length; i++) if (s.rubble[i]) rubble++;
  s.stats.rubble = rubble;
  if (s.phase !== 'running' || s.disasters.active.length) return;
  const st = s.stats;
  const R = DZ.riot;
  if (st.population >= 3000 && (s.approval < R.approvalMax || st.crime > R.crimeMin) && ctx.rng.chance(1 / 18)) {
    startDisaster(ctx, 'riot');
    return;
  }
  if (!s.settings.disasters || s.meta.difficulty === 'sandbox') return;
  if (st.population < DZ.minPopulation || s.day < DZ.minYears * 360 || s.day - s.disasters.lastDay < 2 * 360) return;
  if (!ctx.rng.chance(DZ.monthlyChance)) return;
  const kinds = (Object.keys(DZ.weights) as DisasterKind[]).filter((k) => k !== 'riot');
  const total = kinds.reduce((a, k) => a + DZ.weights[k], 0);
  let r = ctx.rng.next() * total;
  let kind = kinds[0];
  for (const k of kinds) { r -= DZ.weights[k]; if (r <= 0) { kind = k; break; } }
  const res = startDisaster(ctx, kind);
  if (!res.ok && kind === 'flood') startDisaster(ctx, 'fire');
}

// ------------------------------------------------------------------ response

export function dispatchUnit(ctx: SimCtx, kind: 'fire' | 'police', x: number, y: number): CommandResult {
  const s = ctx.state;
  if (!inBounds(s.n, x, y)) return { ok: false };
  const avail = unitsAvailable(s)[kind];
  const used = s.disasters.units.filter((u) => u.kind === kind).length;
  if (avail === 0) return { ok: false, message: kind === 'fire' ? 'Build a fire station to have fire units to send.' : 'Build a police station to have police units to send.' };
  if (used >= avail) {
    // Move the oldest unit instead.
    const u = s.disasters.units.find((v) => v.kind === kind)!;
    u.x = x; u.y = y;
    return { ok: true, message: `All ${kind} units are out; the first one is moving to the new spot.` };
  }
  s.disasters.units = [...s.disasters.units, { id: s.disasters.nextId++, kind, x, y }];
  return { ok: true };
}

export function recallUnits(ctx: SimCtx): CommandResult {
  ctx.state.disasters.units = [];
  return { ok: true };
}
