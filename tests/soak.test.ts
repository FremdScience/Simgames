// "Bot mayor" soak test: a scripted city grows for 15 years. Catches NaNs, money
// overflow, runaway growth/decline, and slow ticks on a mid-size map. The bot plays
// like a sensible beginner: zones what's in demand, builds power and water as needed,
// handles garbage, adds police/fire/schools as the city grows, and adds freight rail
// and an airport when industry and commerce get big.
import { expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { params } from './helpers';

it('a bot-run city grows for 15 years without breaking', () => {
  const e = Engine.newGame(params({ size: 128, terrain: { mode: 'flat', seed: 3, hills: 0, water: 0, trees: 0 }, startYear: 1950, difficulty: 'medium', goal: { type: 'population', target: 10_000_000, deadlineYear: null } }));
  e.apply({ type: 'foundCity' });
  e.apply({ type: 'setDisasters', on: false }); // the bot can't fight fires; balance runs stay comparable
  // Street grid with blocks of each zone; a coal plant wired into the grid.
  for (let k = 8; k <= 120; k += 8) {
    e.apply({ type: 'road', x0: 8, y0: k, x1: 120, y1: k });
    e.apply({ type: 'road', x0: k, y0: 8, x1: k, y1: 120 });
  }
  e.apply({ type: 'plant', kind: 'coal', x: 2, y: 2 });
  e.apply({ type: 'powerLine', x0: 4, y0: 6, x1: 9, y1: 6 });
  e.apply({ type: 'powerLine', x0: 9, y0: 6, x1: 9, y1: 9 });
  // A power line down the west edge feeds the water pumps placed beside it.
  e.apply({ type: 'powerLine', x0: 7, y0: 6, x1: 7, y1: 120 });
  // Every few blocks one is kept for civic buildings, so services sit among the homes.
  const isCivicBlock = (bx: number, by: number) => bx % 4 === 2 && by % 2 === 1;
  const blocks: [number, number][] = [];
  for (let by = 0; by < 14; by++) for (let bx = 0; bx < 14; bx++) if (!isCivicBlock(bx, by)) blocks.push([bx, by]);
  const zoneBlock = (i: number, kind: 'res' | 'com' | 'ind', density: 1 | 2 | 3) => {
    const [bx, by] = blocks[i];
    e.apply({ type: 'zone', x0: bx * 8 + 9, y0: by * 8 + 9, x1: bx * 8 + 15, y1: by * 8 + 15, zone: kind, density });
  };
  // Civic spots: each civic block holds a few buildings; fill them in order of distance from the city start.
  const civicSpots: [number, number][] = [];
  for (let by = 0; by < 14; by++) for (let bx = 0; bx < 14; bx++) {
    if (!isCivicBlock(bx, by)) continue;
    for (const [ox, oy] of [[0, 0], [4, 0], [0, 4], [4, 4]]) civicSpots.push([bx * 8 + 9 + ox, by * 8 + 9 + oy]);
  }
  civicSpots.sort((a, b) => a[0] + a[1] - (b[0] + b[1]));
  const civic = (kind: string) => {
    for (let i = 0; i < civicSpots.length; i++) {
      const [x, y] = civicSpots[i];
      if (e.apply({ type: 'civic', kind, x, y }).ok) { civicSpots.splice(i, 1); return true; }
    }
    return false;
  };
  // One water main down the west edge links every pipe row into a single network.
  e.apply({ type: 'underground', layer: 'pipes', x0: 7, y0: 8, x1: 7, y1: 120 });
  let pumps = 0;
  const addPump = () => {
    const y = 8 + pumps * 8;
    if (y > 120) return;
    if (e.apply({ type: 'civic', kind: 'water-pump', x: 6, y }).ok) {
      e.apply({ type: 'underground', layer: 'pipes', x0: 7, y0: y, x1: 120, y1: y });
      pumps++;
    }
  };
  let zoned = 0;
  const plan: ['res' | 'com' | 'ind', 1 | 2 | 3][] = [['res', 1], ['ind', 1], ['res', 2], ['com', 1], ['res', 1], ['ind', 2], ['com', 2], ['res', 3]];
  const tickTimes: number[] = [];
  let maxPop = 0;
  let built = { landfill: 0, police: 0, fire: 0, school: 0, clinic: 0, freight: false, airport: false };
  for (let year = 0; year < 15; year++) {
    for (let m = 0; m < 12; m++) {
      // The bot answers demand by zoning another block, and builds power when needed.
      const s = e.state;
      const st = s.stats;
      const want = (['res', 'com', 'ind'] as const).reduce((a, z) => (s.demand[z] > s.demand[a] ? z : a), 'res');
      if (s.demand[want] > 0.15 && zoned < blocks.length && s.funds > 2_000) {
        const density = st.population > 8000 ? 2 : (plan[zoned % plan.length][1] as 1 | 2 | 3);
        zoneBlock(zoned, want, Math.min(density, want === 'res' ? 3 : 2) as 1 | 2 | 3);
        zoned++;
      }
      if (st.powerDemand > st.powerSupply * 0.8 && s.funds > 9_000) {
        const x = 2;
        e.apply({ type: 'plant', kind: 'coal', x, y: 12 + Math.floor(st.powerSupply / 2200) * 5 });
        e.apply({ type: 'powerLine', x0: 6, y0: 13 + Math.floor(st.powerSupply / 2200) * 5, x1: 7, y1: 13 + Math.floor(st.powerSupply / 2200) * 5 });
      }
      if ((pumps === 0 && st.population > 200) || (st.waterDemand > st.waterSupply * 0.85 && s.funds > 1_500)) addPump();
      const r = s.lastReport;
      const surplus = r.resTax + r.comTax + r.indTax - (r.roads + r.power + r.loans + r.police + r.fire + r.health + r.education + r.parks + r.utilities + r.transit);
      const canAfford = (upkeep: number) => surplus * 12 > upkeep * 1.5 && s.funds > 3_000;
      if (st.garbageMade > st.garbageCapacity * 0.9 && st.population > 800 && s.funds > 2_000 && built.landfill < 4) { if (civic('landfill')) built.landfill++; }
      if (st.population > 2500 * (built.police + 1) && canAfford(320) && built.police < 5) { if (civic('police')) built.police++; }
      else if (st.population > 3500 * (built.fire + 1) && canAfford(300) && built.fire < 4) { if (civic('fire')) built.fire++; }
      else if (st.population > 3000 * (built.school + 1) && canAfford(380) && built.school < 4) { if (civic('school')) built.school++; }
      else if (st.population > 4000 * (built.clinic + 1) && canAfford(260) && built.clinic < 4) { if (civic('clinic')) built.clinic++; }
      if (!built.freight && st.indJobs > 1800 && s.funds > 5_000) {
        e.apply({ type: 'rail', x0: 9, y0: 122, x1: 60, y1: 122 });
        built.freight = e.apply({ type: 'civic', kind: 'freight-yard', x: 20, y: 123 }).ok;
      }
      if (!built.airport && st.comJobs > 1800 && s.funds > 14_000) built.airport = civic('airport');
      if (s.funds < 0 && s.loans.length < 3) e.apply({ type: 'borrow' });
      const t0 = performance.now();
      for (let d = 0; d < 30; d++) e.tick();
      tickTimes.push((performance.now() - t0) / 30);
    }
    maxPop = Math.max(maxPop, e.state.stats.population);
  }
  const s = e.state;
  tickTimes.sort((a, b) => a - b);
  const p95 = tickTimes[Math.floor(tickTimes.length * 0.95)];
  // Report for balance tuning.
  const st = s.stats;
  console.log(`soak: pop ${st.population} (peak ${maxPop}), funds ${Math.round(s.funds)}, approval ${s.approval}, unemployment ${Math.round(st.unemployment * 100)}%, loans ${s.loans.length}, power ${st.powerDemand}/${st.powerSupply}, water ${st.waterDemand}/${st.waterSupply} dry ${st.dry}, garbage ${st.garbageMade}/${st.garbageCapacity} backlog ${st.garbageBacklog}, crime ${st.crime}, pollution ${st.avgPollution}, lv ${st.avgLandValue}, edu ${st.education}, health ${st.health}, traffic ${st.traffic}, commute ${st.commute}, jobs ${st.comJobs}+${st.indJobs}, p95 tick ${p95.toFixed(2)}ms, zoned blocks ${zoned}, pumps ${pumps}, built ${JSON.stringify(built)}, phase ${s.phase}`);
  console.log(`soak approval: ${JSON.stringify(s.policy.approvalWhy)} goodwill ${s.policy.goodwill} petitions ${s.policy.petitions.length}`);
  console.log(`soak demand: ${JSON.stringify(s.demand)} why ${JSON.stringify(e.demandWhy)}`);
  expect(Number.isFinite(s.funds)).toBe(true);
  expect(s.approval).toBeGreaterThanOrEqual(0);
  expect(s.approval).toBeLessThanOrEqual(100);
  for (const b of s.buildings.values()) {
    expect(Number.isFinite(b.occupancy)).toBe(true);
    expect(b.occupancy).toBeGreaterThanOrEqual(0);
    expect(b.occupancy).toBeLessThanOrEqual(1);
  }
  for (const k of ['crime', 'education', 'health', 'traffic', 'commute', 'garbageBacklog', 'waterSupply'] as const) {
    expect(Number.isFinite(s.stats[k])).toBe(true);
  }
  // The scripted city is chaotic: a one-tile change swings its 15-year population by 20% or more
  // (2,952 to 9,559 across seeds), so this only checks that it clearly grew.
  expect(maxPop).toBeGreaterThan(7_000);
  expect(s.stats.population).toBeGreaterThan(maxPop * 0.6); // no collapse
  expect(s.stats.waterSupply).toBeGreaterThan(0);
  expect(p95).toBeLessThan(25); // ms per day (averaged over a month); cheetah runs 30 days/s
});
