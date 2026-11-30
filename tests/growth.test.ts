import { describe, expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { computePower } from '../src/sim/power';
import { serializeState, deserializeState } from '../src/save/serialize';
import { encodeSaveFile, decodeSaveFile } from '../src/save/format';
import { BALANCE } from '../src/config/balance';
import { params } from './helpers';

const flat = { mode: 'flat' as const, seed: 1, hills: 0, water: 0, trees: 0 };

/** A small starter town: a road spine, residential and industrial zones, a coal plant wired in. */
function starterTown(over = {}) {
  const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950, ...over }));
  e.apply({ type: 'foundCity' });
  expect(e.apply({ type: 'road', x0: 4, y0: 30, x1: 60, y1: 30 }).ok).toBe(true);
  expect(e.apply({ type: 'zone', x0: 6, y0: 26, x1: 30, y1: 29, zone: 'res', density: 1 }).ok).toBe(true);
  expect(e.apply({ type: 'zone', x0: 6, y0: 31, x1: 24, y1: 34, zone: 'res', density: 2 }).ok).toBe(true);
  expect(e.apply({ type: 'zone', x0: 31, y0: 26, x1: 58, y1: 29, zone: 'ind', density: 1 }).ok).toBe(true);
  expect(e.apply({ type: 'zone', x0: 25, y0: 31, x1: 40, y1: 34, zone: 'com', density: 1 }).ok).toBe(true);
  expect(e.apply({ type: 'plant', kind: 'coal', x: 50, y: 40 }).ok).toBe(true);
  // Line from the plant across the road into the industrial zone.
  expect(e.apply({ type: 'powerLine', x0: 51, y0: 39, x1: 51, y1: 29 }).ok).toBe(true);
  // Water for the medium-density homes: a pump powered through the zone beside it, and a pipe.
  expect(e.apply({ type: 'civic', kind: 'water-pump', x: 12, y: 35 }).ok).toBe(true);
  expect(e.apply({ type: 'underground', layer: 'pipes', x0: 6, y0: 36, x1: 24, y1: 36 }).ok).toBe(true);
  // And somewhere for the garbage to go, downwind of everything.
  expect(e.apply({ type: 'civic', kind: 'landfill', x: 58, y: 54 }).ok).toBe(true);
  return e;
}

function months(e: Engine, m: number) {
  for (let i = 0; i < m * 30; i++) e.tick();
}

describe('zoning and power', () => {
  it('zones cost money and need a founded city', () => {
    const e = Engine.newGame(params({ size: 32, terrain: flat }));
    expect(e.apply({ type: 'zone', x0: 1, y0: 1, x1: 4, y1: 4, zone: 'res', density: 1 }).ok).toBe(false);
    e.apply({ type: 'foundCity' });
    const f = e.state.funds;
    expect(e.apply({ type: 'zone', x0: 1, y0: 1, x1: 4, y1: 4, zone: 'res', density: 2 }).ok).toBe(true);
    expect(e.state.funds).toBe(f - 16 * BALANCE.costs.zone[2]);
    expect(e.apply({ type: 'undo' }).ok).toBe(true);
    expect(e.state.zones.every((z) => z === 0)).toBe(true);
  });

  it('power flows from a plant through lines and zones', () => {
    const e = starterTown();
    const r = computePower(e.state);
    const n = e.state.n;
    expect(r.supply).toBeGreaterThan(0);
    expect(r.powered[28 * n + 50]).toBe(1); // industrial zone next to the line
    expect(r.powered[32 * n + 10]).toBe(1); // across the road (developed land on both sides bridges it)
    expect(r.powered[2 * n + 2]).toBe(0); // open land stays unpowered
  });

  it('power lines pass through zoned land without de-zoning it', () => {
    const e = Engine.newGame(params({ size: 32, terrain: flat }));
    e.apply({ type: 'foundCity' });
    e.apply({ type: 'zone', x0: 10, y0: 10, x1: 14, y1: 14, zone: 'com', density: 2 });
    const n = e.state.n;
    const before = e.state.zones.slice();
    const f = e.state.funds;
    expect(e.apply({ type: 'powerLine', x0: 5, y0: 12, x1: 20, y1: 12 }).ok).toBe(true);
    expect(Buffer.from(e.state.zones).equals(Buffer.from(before))).toBe(true);
    expect(e.state.power[12 * n + 12]).toBe(0); // skipped: the zone carries power itself
    expect(e.state.power[12 * n + 7]).toBe(1);
    expect(e.state.power[12 * n + 18]).toBe(1);
    expect(f - e.state.funds).toBe(11 * BALANCE.costs.powerLine); // only the 11 open tiles are paid for
  });

  it('clicking a plant or pump shows how much of its capacity is used and spare', () => {
    const e = starterTown();
    months(e, 12);
    const plant = e.query(50, 40)!;
    const use = plant.lines.find((l) => l.startsWith('In use:'))!;
    expect(use).toMatch(/In use: [\d,]+ of [\d,]+ MW \(\d+%\) · [\d,]+ MW spare/);
    const pct = Number(/\((\d+)%\)/.exec(use)![1]);
    const st = e.state.stats;
    expect(pct).toBe(Math.round(Math.min(1, st.powerDemand / st.powerSupply) * 100));
    const pump = e.query(12, 35)!;
    expect(pump.lines.some((l) => /In use: [\d,]+ of [\d,]+ units \(\d+%\)/.test(l))).toBe(true);
  });

  it('zoning over a power line replaces the line and keeps the land beyond it powered', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950 }));
    e.apply({ type: 'foundCity' });
    const n = e.state.n;
    e.apply({ type: 'plant', kind: 'coal', x: 50, y: 40 });
    expect(e.apply({ type: 'powerLine', x0: 49, y0: 41, x1: 10, y1: 41 }).ok).toBe(true);
    e.apply({ type: 'zone', x0: 6, y0: 40, x1: 9, y1: 42, zone: 'res', density: 1 }); // at the far end
    expect(computePower(e.state).powered[41 * n + 7]).toBe(1);
    // Zone a block right across the middle of the line.
    expect(e.apply({ type: 'zone', x0: 20, y0: 38, x1: 30, y1: 44, zone: 'com', density: 1 }).ok).toBe(true);
    expect(e.state.power[41 * n + 25]).toBe(0);
    expect(e.state.zones[41 * n + 25]).not.toBe(0);
    expect(e.state.power[41 * n + 31]).toBe(1); // the rest of the line stays up
    const r = computePower(e.state);
    expect(r.powered[41 * n + 25]).toBe(1);
    expect(r.powered[41 * n + 7]).toBe(1); // still connected through the zone
    // Undo brings the line back.
    e.apply({ type: 'undo' });
    expect(e.state.power[41 * n + 25]).toBe(1);
    expect(e.state.zones[41 * n + 25]).toBe(0);
  });

  it('plants are locked by year unless sandbox', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1900 }));
    e.apply({ type: 'foundCity' });
    expect(e.apply({ type: 'plant', kind: 'nuclear', x: 10, y: 10 }).ok).toBe(false);
    expect(e.apply({ type: 'plant', kind: 'coal', x: 10, y: 10 }).ok).toBe(true);
    const sb = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1900, difficulty: 'sandbox' }));
    sb.apply({ type: 'foundCity' });
    expect(sb.apply({ type: 'plant', kind: 'fusion', x: 10, y: 10 }).ok).toBe(true);
  });

  it('hydro dams must touch water', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat }));
    e.apply({ type: 'terraform', op: 'water', cx: 20, cy: 20, radius: 3 });
    e.apply({ type: 'foundCity' });
    expect(e.apply({ type: 'plant', kind: 'hydro', x: 40, y: 40 }).ok).toBe(false);
    let ok = false;
    for (let y = 12; y < 28 && !ok; y++) for (let x = 12; x < 28 && !ok; x++) ok = e.apply({ type: 'plant', kind: 'hydro', x, y }).ok;
    expect(ok).toBe(true);
  });
});

describe('growth', () => {
  it('a powered, connected town grows, pays taxes and stays healthy', () => {
    const e = starterTown();
    months(e, 36);
    const s = e.state;
    const done = Array.from(s.buildings.values()).filter((b) => !b.plant && b.stage >= BALANCE.zones.constructionStages);
    expect(done.length).toBeGreaterThan(20);
    expect(s.stats.population).toBeGreaterThan(300);
    expect(s.stats.indJobs).toBeGreaterThan(30);
    expect(s.lastReport.resTax).toBeGreaterThan(0);
    expect(s.stats.powerSupply).toBeGreaterThan(s.stats.powerDemand);
    expect(s.approval).toBeGreaterThan(30);
  });

  it('nothing grows without power', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat }));
    e.apply({ type: 'foundCity' });
    e.apply({ type: 'road', x0: 4, y0: 30, x1: 60, y1: 30 });
    e.apply({ type: 'zone', x0: 6, y0: 26, x1: 40, y1: 29, zone: 'res', density: 1 });
    months(e, 12);
    expect(e.state.buildings.size).toBe(0);
    const q = e.query(10, 27)!;
    expect(q.problems.some((p) => p.text.includes('No power'))).toBe(true);
  });

  it('nothing grows far from roads', () => {
    const e = starterTown();
    e.apply({ type: 'zone', x0: 6, y0: 2, x1: 20, y1: 10, zone: 'res', density: 1 });
    e.apply({ type: 'powerLine', x0: 5, y0: 2, x1: 5, y1: 26 });
    months(e, 24);
    for (const b of e.state.buildings.values()) if (!b.plant) expect(b.y).toBeGreaterThan(20);
  });

  it('a blackout leaves the far side of the grid dark and buildings empty out', () => {
    const e = starterTown();
    months(e, 30);
    // Replace the coal plant with a tiny wind turbine.
    const plant = Array.from(e.state.buildings.values()).find((b) => b.plant)!;
    e.apply({ type: 'bulldoze', x0: plant.x, y0: plant.y, x1: plant.x, y1: plant.y });
    e.state.funds += 10_000;
    e.state.meta.startYear = 1990;
    expect(e.apply({ type: 'plant', kind: 'wind', x: 52, y: 38 }).ok).toBe(true);
    months(e, 2);
    expect(e.state.stats.unpowered).toBeGreaterThan(0);
    const q = Array.from(e.state.buildings.values()).find((b) => !b.plant && !b.powered && b.stage >= 3);
    expect(q).toBeTruthy();
  });

  it('buildings explain their problems in queries', () => {
    const e = starterTown();
    months(e, 18);
    e.apply({ type: 'setTax', zone: 'res', rate: 15 });
    const b = Array.from(e.state.buildings.values()).find((x) => x.zone === 'res')!;
    const q = e.query(b.x, b.y)!;
    expect(q.title).toMatch(/Residential/);
    expect(q.problems.some((p) => p.text.includes('Taxes are high'))).toBe(true);
  });

  it('high taxes depress demand', () => {
    const a = starterTown();
    const b = starterTown();
    b.apply({ type: 'setTax', zone: 'res', rate: 18 });
    months(a, 6);
    months(b, 6);
    expect(b.state.demand.res).toBeLessThan(a.state.demand.res);
    expect(b.demandWhy.res.some((t) => t.includes('High residential taxes'))).toBe(true);
  });

  it('growth survives save/load and stays deterministic', async () => {
    const a = starterTown();
    months(a, 14);
    const b = new Engine(deserializeState(await decodeSaveFile(await encodeSaveFile(serializeState(a.syncState())))));
    months(a, 12);
    months(b, 12);
    expect(b.state.stats.population).toBe(a.state.stats.population);
    expect(b.state.buildings.size).toBe(a.state.buildings.size);
    expect(Math.round(b.state.funds)).toBe(Math.round(a.state.funds));
  });
});

describe('money', () => {
  it('loans add funds, cost monthly payments and can be repaid', () => {
    const e = starterTown();
    const f = e.state.funds;
    expect(e.apply({ type: 'borrow' }).ok).toBe(true);
    expect(e.state.funds).toBe(f + BALANCE.loans.amount);
    months(e, 1);
    expect(e.state.lastReport.loans).toBeGreaterThan(0);
    const loan = e.state.loans[0];
    expect(loan.remaining).toBeLessThan(BALANCE.loans.amount);
    expect(e.apply({ type: 'repay', loanId: loan.id }).ok).toBe(true);
    expect(e.state.loans.length).toBe(0);
  });

  it('caps loans by difficulty and offers one emergency loan when broke', () => {
    const e = starterTown({ difficulty: 'hard' });
    for (let i = 0; i < BALANCE.difficulty.hard.maxLoans; i++) expect(e.apply({ type: 'borrow' }).ok).toBe(true);
    expect(e.apply({ type: 'borrow' }).ok).toBe(false);
    expect(e.apply({ type: 'borrow', emergency: true }).ok).toBe(false); // not broke yet
    e.state.funds = -500;
    expect(e.apply({ type: 'borrow', emergency: true }).ok).toBe(true);
    expect(e.state.loans.some((l) => l.emergency)).toBe(true);
    expect(e.apply({ type: 'borrow', emergency: true }).ok).toBe(false);
  });
});

describe('goals', () => {
  it('a treasury goal is won only after a healthy streak, net of debt', () => {
    const e = starterTown({ goal: { type: 'treasury', target: 200_000, deadlineYear: null } });
    months(e, 18);
    expect(e.state.phase).toBe('running');
    // Borrowed money does not count: cash plus a 10k loan, minus the debt, is still short of the goal.
    e.state.funds = 185_000; // (milestone grants may add ~$11k)
    e.apply({ type: 'borrow' });
    months(e, 2);
    expect(e.stats('medium').goalHealth!.target).toBe(false);
    e.state.funds = 300_000;
    let won = false;
    for (let m = 0; m < 30 && !won; m++) {
      months(e, 1);
      won = e.state.phase === 'won';
      if (m < BALANCE.goals.healthyMonths - 1) expect(won).toBe(false);
    }
    expect(won).toBe(true);
    const ev = e.takeEvents();
    expect(ev.some((x) => x.kind === 'won')).toBe(true);
    expect(ev.some((x) => x.kind === 'milestone')).toBe(true);
    // Keep playing: economy continues, goal off.
    expect(e.apply({ type: 'keepPlaying', canLose: false }).ok).toBe(true);
    const day = e.state.day;
    months(e, 2);
    expect(e.state.day).toBe(day + 60);
    expect(e.stats('medium').goalHealth).toBeNull();
  });

  it('milestone rewards: grant or boost', () => {
    const e = starterTown({ goal: { type: 'treasury', target: 1_000_000, deadlineYear: null } });
    e.state.funds = 300_000;
    months(e, 1);
    expect(e.stats('medium').pendingReward).toBe(0.25);
    const f = e.state.funds;
    expect(e.apply({ type: 'chooseReward', choice: 'grant' }).ok).toBe(true);
    expect(e.state.funds).toBeGreaterThan(f);
    expect(e.apply({ type: 'chooseReward', choice: 'boost' }).ok).toBe(false);
  });

  it('bankruptcy loses after 12 months broke with maxed loans, with warnings', () => {
    const e = starterTown({ difficulty: 'hard' });
    for (let i = 0; i < 3; i++) e.apply({ type: 'borrow' });
    e.state.funds = -1_000_000;
    months(e, 11);
    expect(e.state.phase).toBe('running');
    const warnings = e.takeMessages().filter((m) => m.text.startsWith('Finance'));
    expect(warnings.length).toBeGreaterThanOrEqual(4);
    months(e, 2);
    expect(e.state.phase).toBe('lost');
    expect(e.state.goal.lostReason).toBe('bankrupt');
  });

  it('missing a deadline loses the game', () => {
    const e = starterTown({ goal: { type: 'population', target: 1_000_000, deadlineYear: 1952 } });
    months(e, 30);
    expect(e.state.phase).toBe('lost');
    expect(e.state.goal.lostReason).toBe('deadline');
  });

  it('sandbox never loses', () => {
    const e = starterTown({ difficulty: 'sandbox' });
    e.state.funds = -1e9;
    e.state.approval = 0;
    months(e, 30);
    expect(e.state.phase).toBe('running');
  });
});
