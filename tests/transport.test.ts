// Phase 3: road kinds, bridges, highways, rail, subways, transit, traffic and ports.
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { Engine } from '../src/sim/engine';
import { census, updateDemand } from '../src/sim/economy';
import { params } from './helpers';

const flat = { mode: 'flat' as const, seed: 1, hills: 0, water: 0, trees: 0 };
const R = BALANCE.transport.roads;

function months(e: Engine, m: number) {
  for (let i = 0; i < m * 30; i++) e.tick();
}

function founded(over = {}) {
  const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950, ...over }));
  e.apply({ type: 'foundCity' });
  return e;
}

describe('road kinds', () => {
  it('streets, avenues and one-way roads cost what they should and store their kind', () => {
    const e = founded();
    const n = e.state.n;
    let f = e.state.funds;
    expect(e.apply({ type: 'road', x0: 2, y0: 10, x1: 11, y1: 10, kind: 'street' }).ok).toBe(true);
    expect(f - e.state.funds).toBe(10 * R.street.cost);
    expect(e.state.transport[10 * n + 5]).toBe(R.street.code);
    // Dragging an avenue along the street upgrades it.
    f = e.state.funds;
    expect(e.apply({ type: 'road', x0: 2, y0: 10, x1: 11, y1: 10, kind: 'avenue' }).ok).toBe(true);
    expect(f - e.state.funds).toBe(10 * R.avenue.cost);
    expect(e.state.transport[10 * n + 5]).toBe(R.avenue.code);
    // One-way roads remember the drag direction (+x = world dir 1, -x = 3).
    e.apply({ type: 'road', x0: 2, y0: 20, x1: 10, y1: 20, kind: 'oneway' });
    expect(e.state.oneway[20 * n + 5]).toBe(1);
    e.apply({ type: 'road', x0: 10, y0: 20, x1: 2, y1: 20, kind: 'oneway' });
    expect(e.state.oneway[20 * n + 5]).toBe(3);
    // Crossing an existing road doesn't change it.
    e.apply({ type: 'road', x0: 5, y0: 5, x1: 5, y1: 15, kind: 'street' });
    expect(e.state.transport[10 * n + 5]).toBe(R.avenue.code);
  });

  it('roads and rail bridge straight across water, at a premium', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950 }));
    // Dig a river 3 tiles wide.
    for (let y = 0; y < 64; y += 2) e.apply({ type: 'terraform', op: 'water', cx: 31, cy: y, radius: 1 });
    e.apply({ type: 'foundCity' });
    const n = e.state.n;
    const f = e.state.funds;
    const r = e.apply({ type: 'road', x0: 20, y0: 30, x1: 42, y1: 30 });
    expect(r.ok).toBe(true);
    expect(f - e.state.funds).toBeGreaterThan(23 * R.road.cost);
    expect(e.state.transport[30 * n + 31]).toBe(R.road.code);
    // Can't start a bridge in the middle of the river, or turn on it.
    expect(e.apply({ type: 'road', x0: 31, y0: 40, x1: 40, y1: 40 }).ok).toBe(false);
    expect(e.apply({ type: 'road', x0: 25, y0: 44, x1: 31, y1: 50 }).ok).toBe(false);
    expect(e.apply({ type: 'rail', x0: 20, y0: 36, x1: 42, y1: 36 }).ok).toBe(true);
  });
});

describe('highways', () => {
  it('are locked until 1930, pass over roads, avoid zones, and need on-ramps', () => {
    const early = founded({ startYear: 1900 });
    expect(early.apply({ type: 'road', x0: 2, y0: 10, x1: 30, y1: 10, kind: 'highway' }).ok).toBe(false);
    const e = founded();
    const n = e.state.n;
    e.apply({ type: 'road', x0: 15, y0: 2, x1: 15, y1: 40 });
    expect(e.apply({ type: 'road', x0: 2, y0: 10, x1: 30, y1: 10, kind: 'highway' }).ok).toBe(true);
    expect(e.state.highway[10 * n + 15]).toBe(1);
    expect(e.state.transport[10 * n + 15]).not.toBe(0); // the road still runs underneath
    e.apply({ type: 'zone', x0: 40, y0: 20, x1: 44, y1: 24, zone: 'res', density: 1 });
    expect(e.apply({ type: 'road', x0: 38, y0: 22, x1: 50, y1: 22, kind: 'highway' }).ok).toBe(false);
    expect(e.apply({ type: 'onramp', x: 15, y: 30 }).ok).toBe(false); // far from the highway
    expect(e.apply({ type: 'onramp', x: 15, y: 11 }).ok).toBe(true);
    expect(e.state.onramp[11 * n + 15]).toBe(1);
  });
});

describe('rail', () => {
  it('crosses roads only at right angles', () => {
    const e = founded();
    e.apply({ type: 'road', x0: 2, y0: 10, x1: 40, y1: 10 });
    expect(e.apply({ type: 'rail', x0: 20, y0: 2, x1: 20, y1: 20 }).ok).toBe(true);
    expect(e.apply({ type: 'rail', x0: 2, y0: 10, x1: 12, y1: 10 }).ok).toBe(false);
  });
});

/** A two-sided town: homes on the west, jobs on the east, one road between, powered and watered. */
function commuterTown() {
  const e = founded({ size: 96 });
  e.apply({ type: 'plant', kind: 'coal', x: 2, y: 2 });
  e.apply({ type: 'powerLine', x0: 4, y0: 6, x1: 4, y1: 39 });
  e.apply({ type: 'road', x0: 2, y0: 40, x1: 92, y1: 40 });
  e.apply({ type: 'zone', x0: 5, y0: 36, x1: 30, y1: 39, zone: 'res', density: 1 });
  e.apply({ type: 'zone', x0: 5, y0: 41, x1: 30, y1: 44, zone: 'res', density: 1 });
  e.apply({ type: 'zone', x0: 60, y0: 36, x1: 90, y1: 39, zone: 'ind', density: 1 });
  e.apply({ type: 'zone', x0: 60, y0: 41, x1: 90, y1: 44, zone: 'com', density: 1 });
  e.apply({ type: 'powerLine', x0: 31, y0: 38, x1: 59, y1: 38 });
  return e;
}

describe('traffic', () => {
  it('commuters drive to jobs, filling roads and setting commute times', () => {
    const e = commuterTown();
    months(e, 14);
    const s = e.state;
    const n = s.n;
    expect(s.stats.population).toBeGreaterThan(200);
    expect(s.traffic[40 * n + 45]).toBeGreaterThan(0); // the road between homes and jobs
    expect(s.stats.commute).toBeGreaterThan(0);
    const home = Array.from(s.buildings.values()).find((b) => b.zone === 'res' && b.stage >= 3)!;
    expect(home.commute).toBeDefined();
    expect(home.commute).toBeLessThan(255);
    const job = Array.from(s.buildings.values()).find((b) => b.zone === 'ind' && b.stage >= 3)!;
    expect(job.workers).toBeGreaterThan(0);
    const q = e.query(45, 40)!;
    expect(q.lines.some((l) => l.startsWith('Traffic:'))).toBe(true);
    expect(e.dataMap('traffic')[40 * n + 45]).toBeGreaterThan(0);
  });

  it('cutting the road leaves homes without reachable jobs', () => {
    const e = commuterTown();
    months(e, 14);
    e.apply({ type: 'bulldoze', x0: 45, y0: 40, x1: 46, y1: 40 });
    months(e, 2);
    const homes = Array.from(e.state.buildings.values()).filter((b) => b.zone === 'res' && b.stage >= 3 && b.occupancy > 0.1);
    expect(homes.some((b) => b.commute === 255)).toBe(true);
  });

  it('rail stations at both ends carry riders', () => {
    const e = commuterTown();
    e.apply({ type: 'rail', x0: 2, y0: 50, x1: 92, y1: 50 });
    expect(e.apply({ type: 'civic', kind: 'rail-station', x: 15, y: 48 }).ok).toBe(true);
    expect(e.apply({ type: 'civic', kind: 'rail-station', x: 70, y: 48 }).ok).toBe(true);
    months(e, 14);
    expect(e.state.stats.transitRiders).toBeGreaterThan(0);
  });
});

describe('ports and airports', () => {
  it('big industry without a seaport or freight yard loses demand', () => {
    const e = founded();
    const c = { ...census(e.state), indJobs: BALANCE.transport.portThreshold + 100, comJobs: 10, population: 9000, resPotential: 9000 };
    updateDemand(e, c);
    expect(e.demandWhy.ind.some((t) => t.includes('seaport'))).toBe(true);
    e.state.stats.hasSeaport = true;
    updateDemand(e, c);
    expect(e.demandWhy.ind.some((t) => t.includes('seaport'))).toBe(false);
  });
});
