/** Census, RCI demand, budget, loans and approval. */
import { BALANCE } from '../config/balance';
import type { ZoneKind } from '../shared/types';
import type { SimCtx } from './ctx';
import { plantOutput } from './power';
import type { CityState } from './state';

const STAGES = BALANCE.zones.constructionStages;

export interface Census {
  population: number;
  comJobs: number;
  indJobs: number;
  /** Totals including buildings under construction (what's coming). */
  resPotential: number;
  comPotential: number;
  indPotential: number;
}

export function census(state: CityState): Census {
  const c: Census = { population: 0, comJobs: 0, indJobs: 0, resPotential: 0, comPotential: 0, indPotential: 0 };
  for (const b of state.buildings.values()) {
    if (b.zone === 'civic' || b.abandoned) continue;
    const done = b.stage >= STAGES;
    const filled = done ? b.capacity * b.occupancy : 0;
    // Potential: occupied part plus room that's being built or could fill quickly.
    const potential = done ? b.capacity * Math.max(b.occupancy, 0.6) : b.capacity * 0.6;
    if (b.zone === 'res') { c.population += filled; c.resPotential += potential; }
    else if (b.zone === 'com') { c.comJobs += filled; c.comPotential += potential; }
    else { c.indJobs += filled; c.indPotential += potential; }
  }
  c.population = Math.round(c.population);
  c.comJobs = Math.round(c.comJobs);
  c.indJobs = Math.round(c.indJobs);
  return c;
}

/** Update stats, demand and the human-readable reasons behind demand. */
export function updateDemand(ctx: SimCtx, c: Census): void {
  const s = ctx.state;
  const D = BALANCE.demand;
  const diff = BALANCE.difficulty[s.meta.difficulty];
  const pop = c.population;
  const workforce = c.resPotential * D.workforce;
  const jobs = c.comPotential + c.indPotential;
  const why: Record<ZoneKind, [number, string][]> = { res: [], com: [], ind: [] };
  const add = (z: ZoneKind, v: number, text: string) => { if (Math.abs(v) >= 0.03) why[z].push([v, text]); };

  // Residential: newcomers arrive while the city is young; jobs pull more people in.
  const rExt = D.externalRes / (1 + pop / 3000);
  const jobsPull = Math.max(-1, Math.min(1, (jobs - workforce) / Math.max(600, workforce)));
  add('res', rExt, 'Newcomers want to move to a young city');
  add('res', jobsPull, jobsPull > 0 ? 'Jobs are waiting for workers' : 'Not enough jobs for residents');

  // Commercial: shops follow residents.
  const cWant = c.resPotential * D.comPerResident;
  const cGap = Math.max(-1, Math.min(1, (cWant - c.comPotential) / Math.max(80, cWant))) * 0.9;
  add('com', D.externalCom, 'Visitors and through-traffic');
  add('com', cGap, cGap > 0 ? 'Residents want more shops and offices' : 'More shops than customers');

  // Industrial: outside markets plus the local workforce.
  const iExt = D.externalInd / (1 + pop / 25000) + 0.08;
  const iWant = c.resPotential * D.indPerResident;
  const iGap = Math.max(-1, Math.min(1, (iWant - c.indPotential) / Math.max(80, iWant))) * 0.6;
  add('ind', iExt, 'Outside markets want goods');
  add('ind', iGap, iGap > 0 ? 'Workers are looking for factory jobs' : 'Too many factories for the workforce');

  const next = { res: rExt + jobsPull, com: D.externalCom + cGap, ind: iExt + iGap };
  for (const z of ['res', 'com', 'ind'] as ZoneKind[]) {
    const tax = s.budget.tax[z];
    const t = (D.neutralTax - tax) * D.taxSensitivity;
    add(z, t, t > 0 ? `Low ${z === 'res' ? 'residential' : z === 'com' ? 'commercial' : 'industrial'} taxes (${tax}%)` : `High ${z === 'res' ? 'residential' : z === 'com' ? 'commercial' : 'industrial'} taxes (${tax}%)`);
    next[z] += t + diff.demandBonus;
    if (s.goal.boostMonths > 0) { next[z] += BALANCE.goals.boostAmount; add(z, BALANCE.goals.boostAmount, 'Growth campaign (milestone reward)'); }
  }
  // Pollution scares residents away.
  const pp = s.stats.avgPollution / 255;
  if (pp > 0.05) { next.res -= pp * 0.8; add('res', -pp * 0.8, 'Pollution near homes'); }
  // Blackouts hurt everyone.
  const total = s.buildings.size || 1;
  const dark = s.stats.unpowered / total;
  if (dark > 0.02) {
    for (const z of ['res', 'com', 'ind'] as ZoneKind[]) { next[z] -= dark * 0.8; add(z, -dark * 0.8, 'Power shortages'); }
  }
  for (const z of ['res', 'com', 'ind'] as ZoneKind[]) {
    const v = Math.max(-1, Math.min(1, next[z]));
    s.demand[z] = Math.round((s.demand[z] * 0.4 + v * 0.6) * 1000) / 1000;
    ctx.demandWhy[z] = why[z].sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).slice(0, 3).map(([v2, t]) => `${v2 > 0 ? '+' : '−'} ${t}`);
  }

  s.stats.population = pop;
  s.stats.comJobs = c.comJobs;
  s.stats.indJobs = c.indJobs;
  s.stats.workforce = Math.round(pop * D.workforce);
  const filled = Math.min(s.stats.workforce, c.comJobs + c.indJobs);
  s.stats.unemployment = s.stats.workforce > 0 ? Math.max(0, (s.stats.workforce - filled) / s.stats.workforce) : 0;
}

/** Monthly taxes, upkeep and loan payments. */
export function monthlyBudget(ctx: SimCtx, roadCount: number): void {
  const s = ctx.state;
  const T = BALANCE.taxes;
  const r = s.report;
  const sandbox = s.meta.difficulty === 'sandbox';
  const n = s.n;
  for (const b of s.buildings.values()) {
    if (b.zone === 'civic' || b.abandoned || b.stage < STAGES) continue;
    const lv = s.landValue[b.y * n + b.x] / 255;
    const mult = 0.5 + lv;
    const amount = b.capacity * b.occupancy * mult / 12;
    if (b.zone === 'res') r.resTax += amount * s.budget.tax.res * T.perResident;
    else if (b.zone === 'com') r.comTax += amount * s.budget.tax.com * T.perComJob;
    else r.indTax += amount * s.budget.tax.ind * T.perIndJob;
  }
  r.roads += (roadCount * BALANCE.maintenance.roadPerTilePerYear / 12) * (s.budget.funding.roads / 100);
  for (const b of s.buildings.values()) {
    if (b.plant) r.power += (BALANCE.power.plants[b.plant].upkeep / 12) * (s.budget.funding.power / 100);
  }
  // Loans.
  for (const loan of s.loans) {
    const interest = loan.remaining * loan.rate / 12;
    const pay = Math.min(loan.payment, loan.remaining + interest);
    loan.remaining = Math.max(0, loan.remaining - (pay - interest));
    loan.monthsLeft--;
    r.loans += pay;
  }
  const paidOff = s.loans.filter((l) => l.monthsLeft <= 0 || l.remaining < 0.5);
  if (paidOff.length) {
    s.loans = s.loans.filter((l) => !paidOff.includes(l));
    ctx.message('success', paidOff.length === 1 ? 'A city loan has been paid off.' : `${paidOff.length} city loans have been paid off.`);
  }
  const income = r.resTax + r.comTax + r.indTax;
  const upkeep = r.roads + r.power + r.loans;
  if (!sandbox) s.funds += income - upkeep;
  s.funds = Math.round(s.funds * 100) / 100;
  s.month.income += income;
  s.month.expenses += upkeep;
  for (const k of Object.keys(r) as (keyof typeof r)[]) r[k] = Math.round(r[k]);
  s.lastReport = { ...r };
  s.report = { resTax: 0, comTax: 0, indTax: 0, roads: 0, power: 0, loans: 0, construction: 0 };
}

export function loanPayment(principal: number, rate: number, months: number): number {
  const i = rate / 12;
  return i === 0 ? principal / months : (principal * i) / (1 - Math.pow(1 + i, -months));
}

export function maxLoans(state: CityState): number {
  return BALANCE.difficulty[state.meta.difficulty].maxLoans;
}

export function loansMaxed(state: CityState): boolean {
  const regular = state.loans.filter((l) => !l.emergency).length;
  return state.loans.some((l) => l.emergency) || regular >= maxLoans(state);
}

export function canEmergencyLoan(state: CityState): boolean {
  if (state.meta.difficulty === 'sandbox' || maxLoans(state) === 0) return false;
  if (state.loans.some((l) => l.emergency)) return false;
  const regular = state.loans.filter((l) => !l.emergency).length;
  const lastDay = state.goal.emergencyLoanDay;
  const cooldown = 10 * 360;
  return regular >= maxLoans(state) && state.funds < 0 && (lastDay === null || state.day - lastDay > cooldown);
}

/** Monthly approval rating update. */
export function updateApproval(ctx: SimCtx, popYearAgo: number): void {
  const s = ctx.state;
  const A = BALANCE.approval;
  const tax = (s.budget.tax.res + s.budget.tax.com + s.budget.tax.ind) / 3;
  let target = A.start + (BALANCE.demand.neutralTax - tax) * A.taxWeight;
  target -= s.stats.unemployment * A.unemploymentWeight;
  target -= s.stats.avgPollution * A.pollutionWeight;
  const total = Math.max(1, s.buildings.size);
  target -= (s.stats.unpowered / total) * A.blackoutWeight;
  const ml = Math.max(1, maxLoans(s));
  target -= (s.loans.length / ml) * A.debtWeight;
  if (s.funds < 0) target -= 10;
  if (s.stats.population > popYearAgo * 1.02 && s.stats.population > 200) target += A.growthBonus;
  if (s.budget.funding.roads < 80) target -= (80 - s.budget.funding.roads) * 0.15;
  target = Math.max(0, Math.min(100, target));
  s.approval = Math.round((s.approval + (target - s.approval) * A.smoothing) * 10) / 10;
}

/** Total power output of all plants (for HUD). */
export function totalSupply(state: CityState): number {
  let t = 0;
  for (const b of state.buildings.values()) if (b.plant) t += plantOutput(state, b);
  return Math.round(t);
}
