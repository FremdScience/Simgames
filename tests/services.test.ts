// Phase 2: water, garbage, city services, parks, budgets and data maps.
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { Engine } from '../src/sim/engine';
import { computeConditions, computeCoverage } from '../src/sim/services';
import { params } from './helpers';

const flat = { mode: 'flat' as const, seed: 1, hills: 0, water: 0, trees: 0 };

function months(e: Engine, m: number) {
  for (let i = 0; i < m * 30; i++) e.tick();
}

/** Founded flat city with a coal plant and a road; power runs along a line at y=20. */
function base(over = {}) {
  const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950, ...over }));
  e.apply({ type: 'foundCity' });
  expect(e.apply({ type: 'plant', kind: 'coal', x: 2, y: 2 }).ok).toBe(true);
  expect(e.apply({ type: 'powerLine', x0: 4, y0: 6, x1: 4, y1: 20 }).ok).toBe(true);
  expect(e.apply({ type: 'powerLine', x0: 4, y0: 20, x1: 60, y1: 20 }).ok).toBe(true);
  expect(e.apply({ type: 'road', x0: 2, y0: 30, x1: 62, y1: 30 }).ok).toBe(true);
  return e;
}

describe('water', () => {
  it('a powered pump waters tiles near its pipes', () => {
    const e = base();
    const n = e.state.n;
    expect(e.apply({ type: 'civic', kind: 'water-pump', x: 10, y: 21 }).ok).toBe(true); // touches the power line
    expect(e.apply({ type: 'underground', layer: 'pipes', x0: 10, y0: 22, x1: 40, y1: 22 }).ok).toBe(true);
    months(e, 1);
    expect(e.state.stats.waterSupply).toBeGreaterThan(0);
    expect(e.state.watered[26 * n + 30]).toBe(1); // 4 tiles from the pipe
    expect(e.state.watered[28 * n + 30]).toBe(0); // 6 tiles away
    expect(e.state.watered[22 * n + 50]).toBe(0); // past the end of the pipe
  });

  it('pumps need electricity', () => {
    const e = base();
    expect(e.apply({ type: 'civic', kind: 'water-pump', x: 30, y: 40 }).ok).toBe(true); // nowhere near power
    e.apply({ type: 'underground', layer: 'pipes', x0: 30, y0: 41, x1: 40, y1: 41 });
    months(e, 1);
    expect(e.state.stats.waterSupply).toBe(0);
    const q = e.query(30, 40)!;
    expect(q.problems.some((p) => p.text.includes('No power'))).toBe(true);
  });

  it('medium zones grow only light buildings until water arrives', () => {
    const dryTown = base();
    dryTown.apply({ type: 'zone', x0: 6, y0: 26, x1: 40, y1: 29, zone: 'res', density: 2 });
    dryTown.apply({ type: 'zone', x0: 41, y0: 26, x1: 60, y1: 29, zone: 'ind', density: 1 });
    dryTown.apply({ type: 'powerLine', x0: 20, y0: 21, x1: 20, y1: 25 });
    months(dryTown, 18);
    const homes = Array.from(dryTown.state.buildings.values()).filter((b) => b.zone === 'res');
    expect(homes.length).toBeGreaterThan(5);
    expect(homes.every((b) => b.density === 1)).toBe(true);

    const wet = base();
    wet.apply({ type: 'zone', x0: 6, y0: 26, x1: 40, y1: 29, zone: 'res', density: 2 });
    wet.apply({ type: 'zone', x0: 41, y0: 26, x1: 60, y1: 29, zone: 'ind', density: 1 });
    wet.apply({ type: 'powerLine', x0: 20, y0: 21, x1: 20, y1: 25 });
    wet.apply({ type: 'civic', kind: 'water-pump', x: 10, y: 21 });
    wet.apply({ type: 'civic', kind: 'water-pump', x: 12, y: 21 });
    wet.apply({ type: 'underground', layer: 'pipes', x0: 6, y0: 24, x1: 40, y1: 24 });
    wet.apply({ type: 'underground', layer: 'pipes', x0: 10, y0: 22, x1: 10, y1: 24 });
    wet.apply({ type: 'underground', layer: 'pipes', x0: 12, y0: 22, x1: 12, y1: 24 });
    months(wet, 18);
    expect(Array.from(wet.state.buildings.values()).some((b) => b.zone === 'res' && b.density === 2)).toBe(true);
    expect(wet.state.stats.population).toBeGreaterThan(dryTown.state.stats.population);
  });

  it('underground bulldozing removes pipes but leaves the surface alone', () => {
    const e = base();
    e.apply({ type: 'underground', layer: 'pipes', x0: 10, y0: 30, x1: 20, y1: 30 });
    const n = e.state.n;
    expect(e.state.pipes[30 * n + 15]).toBe(1);
    e.apply({ type: 'bulldoze', x0: 10, y0: 30, x1: 20, y1: 30, layer: 'underground' });
    expect(e.state.pipes[30 * n + 15]).toBe(0);
    expect(e.state.transport[30 * n + 15]).not.toBe(0);
    expect(e.apply({ type: 'undo' }).ok).toBe(true);
    expect(e.state.pipes[30 * n + 15]).toBe(1);
  });
});

describe('garbage', () => {
  it('piles up without a dump, and landfills fill up in stages', () => {
    const e = base();
    e.apply({ type: 'zone', x0: 6, y0: 26, x1: 40, y1: 29, zone: 'res', density: 1 });
    e.apply({ type: 'zone', x0: 41, y0: 26, x1: 60, y1: 29, zone: 'ind', density: 1 });
    e.apply({ type: 'powerLine', x0: 20, y0: 21, x1: 20, y1: 25 });
    months(e, 12);
    expect(e.state.stats.garbageMade).toBeGreaterThan(0);
    expect(e.state.stats.garbageBacklog).toBeGreaterThan(0);
    expect(e.apply({ type: 'civic', kind: 'landfill', x: 50, y: 50 }).ok).toBe(true);
    const lf = Array.from(e.state.buildings.values()).find((b) => b.kind === 'landfill')!;
    expect(lf.variant).toBe(0);
    months(e, 2);
    expect(e.state.stats.garbageBacklog).toBe(0);
    expect(lf.fill!).toBeGreaterThan(0);
    lf.fill = (BALANCE.civic.landfill.capacity ?? 0) * 0.4999; // just below the halfway stage
    months(e, 3);
    expect(lf.variant).toBe(2); // crossed into the third fill stage
  });
});

describe('services', () => {
  it('police coverage fades with distance and needs funding and power', () => {
    const e = base();
    expect(e.apply({ type: 'civic', kind: 'police', x: 30, y: 21 }).ok).toBe(true);
    months(e, 1);
    const n = e.state.n;
    const cov = computeCoverage(e.state);
    expect(cov.police[22 * n + 31]).toBeGreaterThan(0.8);
    expect(cov.police[22 * n + 39]).toBeGreaterThan(0);
    expect(cov.police[22 * n + 39]).toBeLessThan(cov.police[22 * n + 31]);
    expect(cov.police[60 * n + 60]).toBe(0);
    e.apply({ type: 'setFunding', dept: 'police', pct: 0 });
    expect(computeCoverage(e.state).police[22 * n + 31]).toBe(0);
  });

  it('policing lowers crime', () => {
    const e = base();
    e.apply({ type: 'zone', x0: 6, y0: 26, x1: 60, y1: 29, zone: 'com', density: 1 });
    e.apply({ type: 'zone', x0: 6, y0: 31, x1: 60, y1: 34, zone: 'res', density: 1 });
    e.apply({ type: 'powerLine', x0: 20, y0: 21, x1: 20, y1: 25 });
    months(e, 12);
    const s = e.state;
    expect(e.apply({ type: 'civic', kind: 'police', x: 30, y: 21 }).ok).toBe(true); // touches the power line
    months(e, 1);
    const total = (police: boolean) => {
      const out = s.crime.slice();
      const buildings = new Map(Array.from(s.buildings).filter(([, b]) => police || b.kind !== 'police'));
      computeConditions(s, computeCoverage({ ...s, buildings }), 0, 0, out);
      return out.reduce((a, v) => a + v, 0);
    };
    expect(total(true)).toBeLessThan(total(false) * 0.97);
  });

  it('department upkeep shows up in the monthly report', () => {
    const e = base();
    e.apply({ type: 'civic', kind: 'fire', x: 30, y: 21 });
    e.apply({ type: 'civic', kind: 'park-small', x: 40, y: 32 });
    months(e, 1);
    expect(e.state.lastReport.fire).toBeCloseTo(BALANCE.civic.fire.upkeep / 12, 0);
    expect(e.state.lastReport.parks).toBeGreaterThan(0);
  });

  it('parks raise nearby land value', () => {
    const e = base();
    const n = e.state.n;
    months(e, 1);
    const before = e.state.landValue[40 * n + 40];
    e.apply({ type: 'civic', kind: 'park-large', x: 39, y: 39 });
    months(e, 1);
    expect(e.state.landValue[38 * n + 38]).toBeGreaterThan(before);
  });

  it('placement rules: unlock years, water and rail', () => {
    const e = base({ startYear: 1890 });
    expect(e.apply({ type: 'civic', kind: 'college', x: 30, y: 40 }).ok).toBe(false);
    expect(e.apply({ type: 'civic', kind: 'marina', x: 30, y: 40 }).message).toMatch(/water/);
    expect(e.apply({ type: 'civic', kind: 'rail-station', x: 30, y: 40 }).message).toMatch(/rail/);
    expect(e.apply({ type: 'rail', x0: 28, y0: 50, x1: 40, y1: 50 }).ok).toBe(true);
    expect(e.apply({ type: 'civic', kind: 'rail-station', x: 30, y: 48 }).ok).toBe(true);
  });

  it('service buildings level hillsides, and undo puts the hill back', () => {
    const e = Engine.newGame(params({ size: 64, terrain: { mode: 'flat', seed: 1, hills: 0, water: 0, trees: 0 }, startYear: 1950 }));
    for (let i = 0; i < 4; i++) e.apply({ type: 'terraform', op: 'raise', cx: 34, cy: 34, radius: 3 });
    e.apply({ type: 'foundCity' });
    const before = e.state.heights.slice();
    const f = e.state.funds;
    const r = e.apply({ type: 'civic', kind: 'high-school', x: 30, y: 31 });
    expect(r.ok).toBe(true);
    expect(f - e.state.funds).toBeGreaterThan(BALANCE.civic['high-school'].cost); // includes leveling
    expect(Buffer.from(e.state.heights).equals(Buffer.from(before))).toBe(false);
    expect(e.apply({ type: 'undo' }).ok).toBe(true);
    expect(Buffer.from(e.state.heights).equals(Buffer.from(before))).toBe(true);
    expect(e.state.funds).toBe(f);
  });

  it('civic buildings can be undone, queried and shown on data maps', () => {
    const e = base();
    const f = e.state.funds;
    expect(e.apply({ type: 'civic', kind: 'school', x: 30, y: 21 }).ok).toBe(true);
    expect(e.state.funds).toBe(f - BALANCE.civic.school.cost);
    const q = e.query(30, 21)!;
    expect(q.title).toBe('Elementary School');
    months(e, 1);
    const map = e.dataMap('education');
    expect(map.length).toBe(e.state.n * e.state.n);
    expect(map[22 * e.state.n + 31]).toBeGreaterThan(0);
    const e2 = base();
    e2.apply({ type: 'civic', kind: 'school', x: 30, y: 21 });
    expect(e2.apply({ type: 'undo' }).ok).toBe(true);
    expect(Array.from(e2.state.buildings.values()).some((b) => b.kind === 'school')).toBe(false);
  });
});
