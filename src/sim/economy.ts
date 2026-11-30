/** Census, RCI demand, budget, loans and approval. */
import { BALANCE } from '../config/balance';
import type { ZoneKind } from '../shared/types';
import type { SimCtx } from './ctx';
import { plantOutput } from './power';
import { cityModifiers } from './policy';
import { arcologyPeople } from './rewards';
import { civicUpkeep } from './services';
import { type CityState, emptyReport, reportIncome, reportUpkeep } from './state';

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
    if (b.zone === 'civic') {
      const a = arcologyPeople(b);
      if (a.residents) { c.population += a.residents; c.resPotential += a.residents; c.comJobs += a.jobs; c.comPotential += a.jobs; }
      continue;
    }
    if (b.abandoned) continue;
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
  // City services and problems (Phase 2/3).
  const E = BALANCE.services.effects;
  const TR = BALANCE.transport;
  const st = s.stats;
  const crimeF = Math.min(1.5, st.crime / 128);
  if (crimeF > 0.1) {
    next.res -= crimeF * E.demandCrime; add('res', -crimeF * E.demandCrime, 'Crime');
    next.com -= crimeF * E.demandCrime * 0.5; add('com', -crimeF * E.demandCrime * 0.5, 'Crime scares shoppers away');
  }
  const garbageF = garbageProblem(s);
  if (garbageF > 0.05) { next.res -= garbageF * E.demandGarbage; add('res', -garbageF * E.demandGarbage, 'Garbage piling up'); }
  if (st.commute > E.commuteOk) {
    const cf = Math.min(1, (st.commute - E.commuteOk) / 50);
    next.res -= cf * E.demandCommute; add('res', -cf * E.demandCommute, 'Long commutes (traffic)');
  }
  const dryF = Math.min(1, st.dry / Math.max(1, s.buildings.size) * 3);
  if (dryF > 0.02) {
    for (const z of ['res', 'com', 'ind'] as ZoneKind[]) { next[z] -= dryF * E.demandDry; add(z, -dryF * E.demandDry, 'Water shortage'); }
  }
  const edu = (st.education / 100) * E.demandEducationCom;
  next.com += edu; add('com', edu, 'Educated workers attract offices');
  if (c.indJobs > TR.portThreshold && !st.hasSeaport) { next.ind += E.demandNoPort; add('ind', E.demandNoPort, 'Big industry needs a seaport or freight rail yard'); }
  if (c.comJobs > TR.airportThreshold && st.airport < 1) { next.com += E.demandNoPort; add('com', E.demandNoPort, 'Big business needs an airport'); }
  else if (c.comJobs > TR.largeAirportThreshold && st.airport < 2) { next.com += E.demandNoPort; add('com', E.demandNoPort, 'Business needs an international airport'); }
  // Ordinances and business deals.
  for (const [src, label] of [['ordinances', 'Ordinances'], ['business', 'Business deals']] as const) {
    const m = cityModifiers(s, src);
    next.res += m.demandRes; add('res', m.demandRes, label);
    next.com += m.demandCom; add('com', m.demandCom, label);
    next.ind += m.demandInd; add('ind', m.demandInd, label);
  }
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

/** How badly uncollected garbage bothers people (0..1), growing with city size. */
export function garbageProblem(s: CityState): number {
  const st = s.stats;
  if (st.garbageMade <= 0) return 0;
  return Math.min(1, st.garbageBacklog / (st.garbageMade * 3)) * Math.min(1, st.population / BALANCE.services.effects.garbageFullPop);
}

/** Yearly upkeep of networks (roads and highways; rail and subway; water pipes). */
export interface InfraUpkeep {
  roads: number;
  transit: number;
  utilities: number;
}

/** Monthly taxes, upkeep and loan payments. */
export function monthlyBudget(ctx: SimCtx, infra: InfraUpkeep): void {
  const s = ctx.state;
  const T = BALANCE.taxes;
  const r = s.report;
  const sandbox = s.meta.difficulty === 'sandbox';
  const n = s.n;
  for (const b of s.buildings.values()) {
    if (b.zone === 'civic') {
      // Arcology residents and businesses pay taxes like everyone else.
      const a = arcologyPeople(b);
      if (a.residents) {
        r.resTax += (a.residents / 12) * s.budget.tax.res * T.perResident;
        r.comTax += (a.jobs / 12) * s.budget.tax.com * T.perComJob;
      }
      continue;
    }
    if (b.abandoned || b.stage < STAGES) continue;
    const lv = s.landValue[b.y * n + b.x] / 255;
    const mult = 0.5 + lv;
    const amount = b.capacity * b.occupancy * mult / 12;
    if (b.zone === 'res') r.resTax += amount * s.budget.tax.res * T.perResident;
    else if (b.zone === 'com') r.comTax += amount * s.budget.tax.com * T.perComJob;
    else r.indTax += amount * s.budget.tax.ind * T.perIndJob;
  }
  const f = s.budget.funding;
  r.roads += (infra.roads / 12) * (f.roads / 100);
  r.transit += (infra.transit / 12) * (f.transit / 100);
  r.utilities += (infra.utilities / 12) * (f.utilities / 100);
  for (const b of s.buildings.values()) {
    if (b.plant) r.power += (BALANCE.power.plants[b.plant].upkeep / 12) * (f.power / 100);
  }
  const civ = civicUpkeep(s);
  for (const d of Object.keys(civ) as (keyof typeof civ)[]) r[d] += civ[d];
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
  const income = reportIncome(r);
  const upkeep = reportUpkeep(r);
  if (!sandbox) s.funds += income - upkeep;
  s.funds = Math.round(s.funds * 100) / 100;
  s.month.income += income;
  s.month.expenses += upkeep;
  for (const k of Object.keys(r) as (keyof typeof r)[]) r[k] = Math.round(r[k]);
  s.lastReport = { ...r };
  s.report = emptyReport();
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
/** Share of residents living outside a service's coverage (0..1). */
function uncovered(state: CityState, field: Float32Array | undefined, min = 0.12): number {
  if (!field) return 0;
  let people = 0, out = 0;
  for (const b of state.buildings.values()) {
    if (b.zone !== 'res' || b.abandoned || b.stage < STAGES) continue;
    const p = b.capacity * b.occupancy;
    people += p;
    if (field[(b.y + (b.size >> 1)) * state.n + b.x + (b.size >> 1)] < min) out += p;
  }
  return people > 0 ? out / people : 0;
}

/** Monthly approval rating update, with the reasons behind it. */
export function updateApproval(ctx: SimCtx, popYearAgo: number): void {
  const s = ctx.state;
  const A = BALANCE.approval;
  const factors: [number, string][] = [];
  const f = (v: number, label: string) => { if (Math.abs(v) >= 0.5) factors.push([v, label]); };
  const tax = (s.budget.tax.res + s.budget.tax.com + s.budget.tax.ind) / 3;
  f((BALANCE.demand.neutralTax - tax) * A.taxWeight, tax > BALANCE.demand.neutralTax ? 'High taxes' : 'Low taxes');
  f(-s.stats.unemployment * A.unemploymentWeight, 'Unemployment');
  f(-Math.min(A.maxPollutionPenalty, s.stats.avgPollution * A.pollutionWeight), 'Pollution');
  const total = Math.max(1, s.buildings.size);
  f(-(s.stats.unpowered / total) * A.blackoutWeight, 'Blackouts');
  const ml = Math.max(1, maxLoans(s));
  f(-(s.loans.length / ml) * A.debtWeight, 'City debt');
  if (s.funds < 0) f(-10, 'The city is broke');
  // Growth cheers people up: the full bonus at 3%+ a year, scaling down smoothly to nothing.
  if (s.stats.population > 200 && popYearAgo > 0) {
    const growth = s.stats.population / popYearAgo - 1;
    f(A.growthBonus * Math.max(0, Math.min(1, growth / 0.03)), 'The city is growing');
  } else if (s.stats.population > 200) f(A.growthBonus, 'The city is growing');
  if (s.budget.funding.roads < 80) f(-(80 - s.budget.funding.roads) * 0.15, 'Potholes (low road funding)');
  // Services and city problems.
  const E = BALANCE.services.effects;
  const st = s.stats;
  if (st.population > 0) {
    f(-Math.min(1.5, st.crime / 128) * E.approvalCrime, 'Crime');
    f(-garbageProblem(s) * E.approvalGarbage, 'Garbage piling up');
    if (st.commute > E.commuteOk) f(-Math.min(1, (st.commute - E.commuteOk) / 50) * E.approvalCommute, 'Long commutes');
    f(-Math.min(1, (st.dry / Math.max(1, s.buildings.size)) * 3) * E.approvalDry, 'Water shortages');
    f(((st.health - 50) / 50) * E.approvalHealth, st.health >= 50 ? 'Good health' : 'Poor health');
    f(ctx.coverage?.approvalBonus ?? 0, 'Parks, museums and stadiums');
    // Bigger cities expect basic services everywhere (phased in from 3,000 to 8,000 residents).
    if (st.population > 3000) {
      const cov = ctx.coverage;
      const k = Math.min(1, (st.population - 3000) / 5000);
      f(-uncovered(s, cov?.police) * 4 * k, 'Neighborhoods without police');
      f(-uncovered(s, cov?.fire) * 3 * k, 'Neighborhoods without fire stations');
      f(-uncovered(s, cov?.health) * 2 * k, 'Neighborhoods without health care');
      f(-uncovered(s, cov?.education) * 2 * k, 'Neighborhoods without schools');
    }
  }
  f(cityModifiers(s, 'ordinances').approval, 'Ordinances');
  f(cityModifiers(s, 'business').approval, 'Business deals');
  f(cityModifiers(s, 'rewards').approval, 'Landmarks and rewards');
  if (s.disasters.active.length) f(-BALANCE.disasters.approvalHit, 'Disaster under way');
  if (s.stats.rubble > 0) f(-Math.min(5, s.stats.rubble / 30), 'Rubble in the streets');
  f(s.policy.goodwill, s.policy.goodwill >= 0 ? 'Listening to petitions' : 'Ignoring petitions');
  let target: number = A.start;
  for (const [v] of factors) target += v;
  target = Math.max(0, Math.min(100, target));
  s.approval = Math.round((s.approval + (target - s.approval) * A.smoothing) * 10) / 10;
  s.policy.approvalWhy = factors
    .sort((a, b) => Math.abs(b[0]) - Math.abs(a[0]))
    .slice(0, 8)
    .map(([v, t]) => `${v > 0 ? '+' : '−'}${Math.abs(Math.round(v))} ${t}`);
}

/** Total power output of all plants (for HUD). */
export function totalSupply(state: CityState): number {
  let t = 0;
  for (const b of state.buildings.values()) if (b.plant) t += plantOutput(state, b);
  return Math.round(t);
}
