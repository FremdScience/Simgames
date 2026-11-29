// Phase 4: ordinances, petitions, neighbor deals, business deals, news and approval reasons.
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { Engine } from '../src/sim/engine';
import { cityModifiers, ordinanceMoney } from '../src/sim/policy';
import { computeConditions, computeCoverage, monthlyGarbage } from '../src/sim/services';
import { computePower } from '../src/sim/power';
import { serializeState, deserializeState } from '../src/save/serialize';
import { encodeSaveFile, decodeSaveFile } from '../src/save/format';
import { params } from './helpers';

const flat = { mode: 'flat' as const, seed: 1, hills: 0, water: 0, trees: 0 };

function months(e: Engine, m: number) {
  for (let i = 0; i < m * 30; i++) e.tick();
}

/** A working town: road, homes, industry, coal plant, water and a landfill. */
function town(over = {}) {
  const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950, ...over }));
  e.apply({ type: 'foundCity' });
  e.apply({ type: 'road', x0: 0, y0: 30, x1: 63, y1: 30 }); // reaches the west and east edges
  e.apply({ type: 'zone', x0: 6, y0: 26, x1: 30, y1: 29, zone: 'res', density: 1 });
  e.apply({ type: 'zone', x0: 6, y0: 31, x1: 24, y1: 34, zone: 'res', density: 1 });
  e.apply({ type: 'zone', x0: 31, y0: 26, x1: 58, y1: 29, zone: 'ind', density: 1 });
  e.apply({ type: 'zone', x0: 25, y0: 31, x1: 40, y1: 34, zone: 'com', density: 1 });
  e.apply({ type: 'plant', kind: 'coal', x: 50, y: 40 });
  e.apply({ type: 'powerLine', x0: 51, y0: 39, x1: 51, y1: 29 });
  e.apply({ type: 'civic', kind: 'landfill', x: 58, y: 54 });
  return e;
}

describe('ordinances', () => {
  it('cost or pay money every month, scaled by population', () => {
    const e = town();
    months(e, 12);
    const pop = e.state.stats.population;
    expect(pop).toBeGreaterThan(500);
    expect(e.apply({ type: 'ordinance', id: 'volunteer-fire', on: true }).ok).toBe(true);
    const m = ordinanceMoney(e.state, 'volunteer-fire');
    expect(m.cost).toBeCloseTo(1.5 * pop / 1000 + 15, 0);
    months(e, 1);
    expect(e.state.lastReport.ordinances).toBeGreaterThan(14);
    expect(e.apply({ type: 'ordinance', id: 'volunteer-fire', on: false }).ok).toBe(true);
    expect(e.state.policy.ordinances).not.toContain('volunteer-fire');
  });

  it('are locked until the city is big enough (except in sandbox)', () => {
    const e = town();
    expect(e.apply({ type: 'ordinance', id: 'gambling', on: true }).ok).toBe(false);
    const sb = town({ difficulty: 'sandbox' });
    expect(sb.apply({ type: 'ordinance', id: 'gambling', on: true }).ok).toBe(true);
  });

  it('change the city: watch groups cut crime, recycling cuts garbage, sales tax earns money', () => {
    const e = town({ difficulty: 'sandbox' });
    months(e, 18);
    const s = e.state;
    const crime = () => { const out = s.crime.slice(); computeConditions(s, computeCoverage(s), 0, 0, out); return out.reduce((a, v) => a + v, 0); };
    const garbage = () => monthlyGarbage(s, 0).made;
    const c0 = crime(), g0 = garbage();
    e.apply({ type: 'ordinance', id: 'neighborhood-watch', on: true });
    e.apply({ type: 'ordinance', id: 'recycling-program', on: true });
    expect(crime()).toBeLessThan(c0);
    expect(garbage()).toBeLessThan(g0);
    expect(cityModifiers(s).crime).toBeCloseTo(-0.08);
    e.apply({ type: 'ordinance', id: 'sales-tax', on: true });
    months(e, 1);
    expect(s.lastReport.ordinanceIncome).toBeGreaterThan(0);
  });

  it('a nuclear-free zone forbids nuclear plants', () => {
    const e = town({ difficulty: 'sandbox' });
    expect(e.apply({ type: 'ordinance', id: 'nuclear-free', on: true }).ok).toBe(true);
    expect(e.apply({ type: 'plant', kind: 'nuclear', x: 5, y: 45 }).message).toMatch(/Nuclear-Free/);
  });
});

describe('petitions', () => {
  it('arrive about city problems; agreeing changes policy and earns goodwill', () => {
    const e = town();
    e.apply({ type: 'setTax', zone: 'res', rate: 14 });
    let pet;
    for (let m = 0; m < 30 && !pet; m++) {
      months(e, 1);
      pet = e.state.policy.petitions.find((p) => p.ask.type === 'tax');
    }
    expect(pet).toBeTruthy();
    expect(e.apply({ type: 'petition', id: pet!.id, accept: true }).ok).toBe(true);
    expect(e.state.budget.tax.res).toBeLessThanOrEqual((pet!.ask as { max: number }).max);
    expect(e.state.policy.goodwill).toBeGreaterThan(0);
    expect(e.state.policy.petitions.some((p) => p.id === pet!.id)).toBe(false);
  });

  it('broken promises cost approval goodwill; kept ones earn it', () => {
    const e = town();
    months(e, 10);
    const pol = e.state.policy;
    // Hand-made promise to build a fire station.
    pol.petitions = [{ id: 99, from: 'Test', group: 'Testers', text: 'Fire station please', day: e.state.day, status: 'open', deadlineDay: e.state.day + 9999,
      ask: { type: 'build', category: 'fire', label: 'a fire station', baseline: 0 } }];
    expect(e.apply({ type: 'petition', id: 99, accept: true }).ok).toBe(true);
    expect(pol.petitions[0].status).toBe('promised');
    pol.petitions[0].deadlineDay = e.state.day + 5; // run out of time
    pol.goodwill = 0;
    months(e, 1);
    expect(pol.goodwill).toBeLessThan(0);
    // Keep the next one.
    pol.petitions = [{ id: 100, from: 'Test', group: 'Testers', text: 'Park please', day: e.state.day, status: 'promised', deadlineDay: e.state.day + 9999,
      ask: { type: 'build', category: 'park', label: 'a park', baseline: 0 } }];
    pol.goodwill = 0;
    e.apply({ type: 'civic', kind: 'park-small', x: 10, y: 40 });
    months(e, 1);
    expect(pol.goodwill).toBeGreaterThan(0);
    expect(pol.petitions.length).toBe(0);
  });
});

describe('neighbor deals', () => {
  it('neighbors have names, one per map edge, and make offers each January', () => {
    const e = town();
    expect(e.state.policy.neighbors.map((n) => n.side)).toEqual([0, 1, 2, 3]);
    expect(new Set(e.state.policy.neighbors.map((n) => n.name)).size).toBe(4);
    months(e, 13);
    expect(e.state.policy.dealOffers.length).toBeGreaterThan(0);
  });

  it('selling power needs a line to that edge and spare capacity; it pays monthly', () => {
    const e = town();
    months(e, 6);
    const s = e.state;
    // East neighbor (side 1): run a power line from the plant to the east edge.
    s.policy.dealOffers = [{ id: 500, neighbor: 1, type: 'sellPower', amount: 300, price: 90, months: 120, expiresDay: s.day + 999 }];
    expect(e.apply({ type: 'acceptDeal', offerId: 500 }).ok).toBe(true);
    expect(e.apply({ type: 'powerLine', x0: 54, y0: 42, x1: 63, y1: 42 }).ok).toBe(true);
    months(e, 1);
    expect(computePower(s).dealDelivered.get(500)).toBe(true);
    expect(s.lastReport.dealIncome).toBe(90);
    expect(s.policy.deals[0].delivered).toBe(true);
  });

  it('a deal you never connect gets cancelled with a penalty after the grace period', () => {
    const e = town();
    months(e, 6);
    const s = e.state;
    s.policy.dealOffers = [{ id: 501, neighbor: 0, type: 'buyWater', amount: 500, price: 30, months: 120, expiresDay: s.day + 999 }];
    e.apply({ type: 'acceptDeal', offerId: 501 });
    const moodBefore = s.policy.neighbors[0].mood;
    months(e, BALANCE.deals.graceMonths + 3);
    expect(s.policy.deals.length).toBe(0);
    expect(s.policy.neighbors[0].mood).toBeLessThan(moodBefore);
  });

  it('exporting garbage by road clears a backlog; cancelling costs a penalty', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950 }));
    e.apply({ type: 'foundCity' });
    e.apply({ type: 'road', x0: 0, y0: 30, x1: 40, y1: 30 }); // touches the west edge
    e.apply({ type: 'zone', x0: 6, y0: 26, x1: 30, y1: 29, zone: 'res', density: 1 });
    e.apply({ type: 'zone', x0: 6, y0: 31, x1: 30, y1: 34, zone: 'ind', density: 1 });
    e.apply({ type: 'plant', kind: 'coal', x: 20, y: 40 });
    e.apply({ type: 'powerLine', x0: 21, y0: 39, x1: 21, y1: 35 });
    months(e, 12);
    const s = e.state;
    expect(s.stats.garbageBacklog).toBeGreaterThan(0);
    s.policy.dealOffers = [{ id: 502, neighbor: 3, type: 'exportGarbage', amount: 3000, price: 50, months: 120, expiresDay: s.day + 999 }];
    e.apply({ type: 'acceptDeal', offerId: 502 });
    months(e, 2);
    expect(s.stats.garbageBacklog).toBe(0);
    expect(s.lastReport.deals).toBe(50);
    const funds = s.funds;
    expect(e.apply({ type: 'cancelDeal', dealId: 502 }).ok).toBe(true);
    expect(funds - s.funds).toBe(50 * BALANCE.deals.penaltyMonths);
  });
});

describe('business deals', () => {
  it('an accepted offer is placed on the map, pays monthly, and is costly to tear down', () => {
    const e = town();
    months(e, 3);
    const s = e.state;
    s.policy.businessOffer = { kind: 'toxic-dump', expiresDay: s.day + 999 };
    expect(e.apply({ type: 'placeBusiness', kind: 'toxic-dump', x: 5, y: 45 }).ok).toBe(false); // not signed yet
    expect(e.apply({ type: 'business', accept: true }).ok).toBe(true);
    expect(s.policy.businessPending).toContain('toxic-dump');
    expect(e.apply({ type: 'placeBusiness', kind: 'toxic-dump', x: 5, y: 45 }).ok).toBe(true);
    expect(s.policy.businessPending.length).toBe(0);
    months(e, 1);
    expect(s.lastReport.businessIncome).toBe(BALANCE.business['toxic-dump'].income);
    expect(cityModifiers(s, 'business').approval).toBeLessThan(0);
    expect(s.pollution[47 * s.n + 7]).toBeGreaterThan(50);
    expect(e.query(6, 46)!.title).toBe(BALANCE.business['toxic-dump'].name);
    const funds = s.funds;
    e.apply({ type: 'bulldoze', x0: 6, y0: 46, x1: 6, y1: 46 });
    expect(funds - s.funds).toBeGreaterThanOrEqual(BALANCE.business['toxic-dump'].income * BALANCE.businessRules.penaltyMonths);
  });

  it('declined offers go away for years', () => {
    const e = town();
    const s = e.state;
    s.policy.businessOffer = { kind: 'casino', expiresDay: s.day + 999 };
    e.apply({ type: 'business', accept: false });
    expect(s.policy.businessOffer).toBeNull();
    expect(s.policy.businessDeclined.casino).toBe(s.day);
  });
});

describe('news and approval', () => {
  it('reports population milestones and firsts', () => {
    const e = town();
    months(e, 14);
    const news = e.state.messages.filter((m) => m.kind === 'news').map((m) => m.text).join('\n');
    expect(news).toMatch(/passes 500 residents/);
    e.apply({ type: 'civic', kind: 'fire', x: 10, y: 40 });
    months(e, 2);
    expect(e.state.messages.some((m) => m.kind === 'news' && /fire station/.test(m.text))).toBe(true);
  });

  it('explains approval with its biggest reasons', () => {
    const e = town();
    e.apply({ type: 'setTax', zone: 'res', rate: 15 });
    e.apply({ type: 'setTax', zone: 'com', rate: 15 });
    e.apply({ type: 'setTax', zone: 'ind', rate: 15 });
    months(e, 3);
    expect(e.state.policy.approvalWhy.some((t) => t.includes('High taxes'))).toBe(true);
  });
});

describe('saving', () => {
  it('policy state survives save/load and stays deterministic', async () => {
    const a = town({ difficulty: 'sandbox' });
    a.apply({ type: 'ordinance', id: 'recycling-program', on: true });
    months(a, 14);
    const b = new Engine(deserializeState(await decodeSaveFile(await encodeSaveFile(serializeState(a.syncState())))));
    expect(b.state.policy.ordinances).toEqual(['recycling-program']);
    expect(b.state.policy.neighbors).toEqual(a.state.policy.neighbors);
    months(a, 14);
    months(b, 14);
    expect(b.state.stats.population).toBe(a.state.stats.population);
    expect(b.state.policy.petitions.length).toBe(a.state.policy.petitions.length);
    expect(b.state.messages.length).toBe(a.state.messages.length);
  });
});
