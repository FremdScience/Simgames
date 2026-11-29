/**
 * Neighbor deals (Phase 4). Each map edge borders a neighbor town. You can sell or buy
 * power and water, and take in or send out garbage. Power needs a power line (or powered
 * zone/building) touching that edge, water needs a pipe there, garbage needs a road there.
 * Missing a delivery twice in a row, or cancelling, costs a penalty.
 */
import { BALANCE, type DealType } from '../config/balance';
import type { CommandResult } from '../shared/protocol';
import type { Deal, DealOffer } from '../shared/types';
import type { SimCtx } from './ctx';
import type { CityState } from './state';

const D = BALANCE.deals;
const DPM = BALANCE.time.daysPerMonth;

export const DEAL_INFO: Record<DealType, { verb: string; unit: string; resource: 'power' | 'water' | 'garbage'; income: boolean }> = {
  sellPower: { verb: 'Sell power to', unit: 'MW', resource: 'power', income: true },
  buyPower: { verb: 'Buy power from', unit: 'MW', resource: 'power', income: false },
  sellWater: { verb: 'Sell water to', unit: 'units', resource: 'water', income: true },
  buyWater: { verb: 'Buy water from', unit: 'units', resource: 'water', income: false },
  importGarbage: { verb: 'Take garbage from', unit: 't', resource: 'garbage', income: true },
  exportGarbage: { verb: 'Send garbage to', unit: 't', resource: 'garbage', income: false },
};

/** World direction of an edge tile: 0 north (y=0), 1 east, 2 south, 3 west; -1 if not on an edge. */
export function edgeSides(n: number, x: number, y: number): number[] {
  const out: number[] = [];
  if (y === 0) out.push(0);
  if (x === n - 1) out.push(1);
  if (y === n - 1) out.push(2);
  if (x === 0) out.push(3);
  return out;
}

export function edgeTiles(n: number, side: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const [x, y] = side === 0 ? [k, 0] : side === 1 ? [n - 1, k] : side === 2 ? [k, n - 1] : [0, k];
    out.push(y * n + x);
  }
  return out;
}

/** Which kinds of connection exist on each edge (for the UI and garbage deals). */
export function edgeConnections(state: CityState): { power: boolean; water: boolean; road: boolean }[] {
  const n = state.n;
  return [0, 1, 2, 3].map((side) => {
    let power = false, water = false, road = false;
    for (const ti of edgeTiles(n, side)) {
      if (state.power[ti] || state.zones[ti] || state.bldg[ti]) power = true;
      if (state.pipes[ti]) water = true;
      if (state.transport[ti] || state.highway[ti]) road = true;
    }
    return { power, water, road };
  });
}

/** Power, water and garbage amounts moving through deals (for computePower / computeWater / garbage). */
export function dealsOf(state: CityState, type: DealType): Deal[] {
  return (state.policy?.deals ?? []).filter((d) => d.type === type);
}

function round(v: number, step: number): number {
  return Math.max(step, Math.round(v / step) * step);
}

/** January: a fresh set of offers from the neighbors. */
export function generateOffers(ctx: SimCtx): void {
  const s = ctx.state;
  const pol = s.policy;
  const st = s.stats;
  pol.dealOffers = pol.dealOffers.filter((o) => o.expiresDay > s.day);
  if (s.meta.difficulty === 'sandbox' || st.population < 500) return;
  const types: DealType[] = ['sellPower', 'buyPower', 'sellWater', 'buyWater', 'importGarbage', 'exportGarbage'];
  // Lean toward what makes sense right now, but keep some variety.
  const weight = (t: DealType): number => {
    switch (t) {
      case 'sellPower': return st.powerSupply - st.powerDemand > 200 ? 3 : 0.6;
      case 'buyPower': return st.powerDemand > st.powerSupply * 0.85 ? 3 : 0.6;
      case 'sellWater': return st.waterSupply - st.waterDemand > 600 ? 2.5 : 0.5;
      case 'buyWater': return st.waterDemand > st.waterSupply * 0.9 ? 2.5 : 0.5;
      case 'importGarbage': return st.garbageCapacity > st.garbageMade * 1.3 ? 2 : 0.5;
      case 'exportGarbage': return st.garbageBacklog > 0 ? 3 : 0.5;
    }
  };
  for (let i = 0; i < D.offersPerYear; i++) {
    const total = types.reduce((a, t) => a + weight(t), 0);
    let r = ctx.rng.next() * total;
    let type = types[0];
    for (const t of types) { r -= weight(t); if (r <= 0) { type = t; break; } }
    const nb = ctx.rng.int(0, pol.neighbors.length - 1);
    const amount = offerAmount(s.stats, type, ctx.rng.range(0.7, 1.3));
    const mood = pol.neighbors[nb].mood / 100;
    const good = DEAL_INFO[type].income ? 0.85 + mood * 0.3 : 1.15 - mood * 0.3;
    const offer: DealOffer = {
      id: pol.nextDealId++, neighbor: nb, type, amount,
      price: Math.round(amount * D.price[type] * good),
      months: D.termMonths, expiresDay: s.day + 12 * DPM,
    };
    pol.dealOffers = [...pol.dealOffers, offer];
  }
  ctx.message('info', `Neighbors have ${pol.dealOffers.length} deal offer${pol.dealOffers.length === 1 ? '' : 's'} for you (City Hall → Deals).`);
}

function offerAmount(st: CityState['stats'], type: DealType, k: number): number {
  switch (type) {
    case 'sellPower': return round(Math.min(2000, Math.max(100, (st.powerSupply - st.powerDemand) * 0.5, st.powerSupply * 0.15)) * k, 50);
    case 'buyPower': return round(Math.min(1500, Math.max(100, st.powerDemand * 0.3)) * k, 50);
    case 'sellWater': return round(Math.min(5000, Math.max(300, (st.waterSupply - st.waterDemand) * 0.5)) * k, 100);
    case 'buyWater': return round(Math.min(5000, Math.max(300, st.waterDemand * 0.3)) * k, 100);
    case 'importGarbage': return round(Math.min(3000, Math.max(300, st.garbageMade * 0.6)) * k, 100);
    case 'exportGarbage': return round(Math.min(3000, Math.max(200, st.garbageMade * 0.5)) * k, 100);
  }
}

export function acceptOffer(ctx: SimCtx, offerId: number): CommandResult {
  const s = ctx.state;
  const pol = s.policy;
  const o = pol.dealOffers.find((x) => x.id === offerId);
  if (!o) return { ok: false, message: 'That offer is no longer available.' };
  pol.dealOffers = pol.dealOffers.filter((x) => x !== o);
  // Not delivered until the first month-end check confirms the connection.
  const deal: Deal = { ...o, signedDay: s.day, monthsLeft: o.months, missed: 0, delivered: false };
  pol.deals = [...pol.deals, deal];
  const info = DEAL_INFO[o.type];
  const nb = pol.neighbors[o.neighbor];
  const need = info.resource === 'power' ? 'a power line' : info.resource === 'water' ? 'a water pipe' : 'a road';
  ctx.message('success', `Deal signed: ${info.verb.toLowerCase()} ${nb.name}, ${o.amount.toLocaleString()} ${info.unit}/month for $${o.price.toLocaleString()}/month. Connect ${need} to the ${['north', 'east', 'south', 'west'][nb.side]} edge of the map within ${D.graceMonths} months.`);
  return { ok: true };
}

export function dealPenalty(d: Deal): number {
  return d.price * D.penaltyMonths;
}

function chargeNow(s: CityState, amount: number): void {
  if (s.meta.difficulty === 'sandbox') return;
  s.funds -= amount;
  s.month.expenses += amount;
  s.report.construction += amount;
}

export function cancelDeal(ctx: SimCtx, dealId: number): CommandResult {
  const s = ctx.state;
  const pol = s.policy;
  const d = pol.deals.find((x) => x.id === dealId);
  if (!d) return { ok: false, message: 'No such deal.' };
  const pen = dealPenalty(d);
  chargeNow(s, pen);
  pol.deals = pol.deals.filter((x) => x !== d);
  const nb = pol.neighbors[d.neighbor];
  nb.mood = Math.max(0, nb.mood - 25);
  ctx.message('warning', `You broke the deal with ${nb.name} and paid a $${pen.toLocaleString()} penalty. They won't forget it.`);
  return { ok: true, cost: pen };
}

/**
 * Month end: pay or get paid for each deal, count missed deliveries, cancel after two misses,
 * and close finished contracts. `delivered` says which power/water deals got through this month.
 */
export function monthlyDeals(ctx: SimCtx, delivered: Map<number, boolean>): void {
  const s = ctx.state;
  const pol = s.policy;
  const r = s.report;
  const conn = edgeConnections(s);
  const keep: Deal[] = [];
  for (const d of pol.deals) {
    const info = DEAL_INFO[d.type];
    const nb = pol.neighbors[d.neighbor];
    const ok = info.resource === 'garbage' ? conn[nb.side].road : delivered.get(d.id) ?? false;
    d.delivered = ok;
    const inGrace = s.day - d.signedDay < D.graceMonths * DPM;
    if (ok) {
      d.missed = 0;
      if (info.income) r.dealIncome += d.price; else r.deals += d.price;
    } else if (!inGrace) {
      d.missed++;
      if (d.missed >= 2) {
        const pen = dealPenalty(d);
        chargeNow(s, pen);
        nb.mood = Math.max(0, nb.mood - 20);
        ctx.message('warning', `${nb.name} cancelled your deal after two missed months and charged a $${pen.toLocaleString()} penalty.`);
        continue;
      }
      const why = info.resource === 'power' ? (info.income ? 'not enough spare power, or no power line at that edge' : 'no power line at that edge')
        : info.resource === 'water' ? (info.income ? 'not enough spare water, or no pipe at that edge' : 'no pipe at that edge') : 'no road at that edge';
      ctx.message('warning', `Deal with ${nb.name} missed this month (${why}). Fix it next month or pay a penalty.`);
    }
    d.monthsLeft--;
    if (d.monthsLeft <= 0) {
      nb.mood = Math.min(100, nb.mood + 10);
      ctx.message('success', `Your ${info.resource} deal with ${nb.name} has been completed. Relations improve.`);
      continue;
    }
    keep.push(d);
  }
  pol.deals = keep;
}
