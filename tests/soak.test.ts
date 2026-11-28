// "Bot mayor" soak test: a scripted city grows for 15 years. Catches NaNs, money
// overflow, runaway growth/decline, and slow ticks on a mid-size map.
import { expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { params } from './helpers';

it('a bot-run city grows for 15 years without breaking', () => {
  const e = Engine.newGame(params({ size: 128, terrain: { mode: 'flat', seed: 3, hills: 0, water: 0, trees: 0 }, startYear: 1950, difficulty: 'medium', goal: { type: 'population', target: 10_000_000, deadlineYear: null } }));
  e.apply({ type: 'foundCity' });
  // Street grid with blocks of each zone; a coal plant wired into the grid.
  for (let k = 8; k <= 120; k += 8) {
    e.apply({ type: 'road', x0: 8, y0: k, x1: 120, y1: k });
    e.apply({ type: 'road', x0: k, y0: 8, x1: k, y1: 120 });
  }
  e.apply({ type: 'plant', kind: 'coal', x: 2, y: 2 });
  e.apply({ type: 'powerLine', x0: 4, y0: 6, x1: 9, y1: 6 });
  e.apply({ type: 'powerLine', x0: 9, y0: 6, x1: 9, y1: 9 });
  const zoneBlock = (bx: number, by: number, kind: 'res' | 'com' | 'ind', density: 1 | 2 | 3) =>
    e.apply({ type: 'zone', x0: bx * 8 + 9, y0: by * 8 + 9, x1: bx * 8 + 15, y1: by * 8 + 15, zone: kind, density });
  let zoned = 0;
  const plan: ['res' | 'com' | 'ind', 1 | 2 | 3][] = [['res', 1], ['ind', 1], ['res', 2], ['com', 1], ['res', 1], ['ind', 2], ['com', 2], ['res', 3]];
  const tickTimes: number[] = [];
  let maxPop = 0;
  for (let year = 0; year < 15; year++) {
    for (let m = 0; m < 12; m++) {
      // The bot answers demand by zoning another block, and builds power when needed.
      const s = e.state;
      const want = (['res', 'com', 'ind'] as const).reduce((a, z) => (s.demand[z] > s.demand[a] ? z : a), 'res');
      if (s.demand[want] > 0.15 && zoned < 160 && s.funds > 2_000) {
        const density = s.stats.population > 8000 ? 2 : (plan[zoned % plan.length][1] as 1 | 2 | 3);
        zoneBlock(zoned % 14, Math.floor(zoned / 14), want, Math.min(density, want === 'res' ? 3 : 2) as 1 | 2 | 3);
        zoned++;
      }
      if (s.stats.powerDemand > s.stats.powerSupply * 0.8 && s.funds > 9_000) {
        const x = 2 + (Math.floor(s.stats.powerSupply / 2200) % 3) * 0 ;
        e.apply({ type: 'plant', kind: 'coal', x, y: 12 + Math.floor(s.stats.powerSupply / 2200) * 5 });
        e.apply({ type: 'powerLine', x0: 6, y0: 13 + Math.floor(s.stats.powerSupply / 2200) * 5, x1: 9, y1: 13 + Math.floor(s.stats.powerSupply / 2200) * 5 });
      }
      if (s.funds < 0 && s.loans.length < 3) e.apply({ type: 'borrow' });
      const t0 = performance.now();
      for (let d = 0; d < 30; d++) e.tick();
      tickTimes.push((performance.now() - t0) / 30);
    }
    maxPop = Math.max(maxPop, e.state.stats.population);
  }
  const s = e.state;
  expect(Number.isFinite(s.funds)).toBe(true);
  expect(s.approval).toBeGreaterThanOrEqual(0);
  expect(s.approval).toBeLessThanOrEqual(100);
  for (const b of s.buildings.values()) {
    expect(Number.isFinite(b.occupancy)).toBe(true);
    expect(b.occupancy).toBeGreaterThanOrEqual(0);
    expect(b.occupancy).toBeLessThanOrEqual(1);
  }
  expect(maxPop).toBeGreaterThan(8_000);
  expect(s.stats.population).toBeGreaterThan(maxPop * 0.6); // no collapse
  tickTimes.sort((a, b) => a - b);
  const p95 = tickTimes[Math.floor(tickTimes.length * 0.95)];
  expect(p95).toBeLessThan(25); // ms per day; cheetah runs 30 days/s
  // Report for balance tuning.
  console.log(`soak: pop ${s.stats.population} (peak ${maxPop}), funds ${Math.round(s.funds)}, approval ${s.approval}, unemployment ${Math.round(s.stats.unemployment * 100)}%, loans ${s.loans.length}, power ${s.stats.powerDemand}/${s.stats.powerSupply}, p95 tick ${p95.toFixed(2)}ms, zoned blocks ${zoned}, phase ${s.phase}`);
});
