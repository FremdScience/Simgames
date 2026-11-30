/**
 * Goals, milestones, victory and defeat. Victory requires a healthy city: the target
 * must be met while income covers running costs, there are no blackouts and approval
 * is reasonable, for BALANCE.goals.healthyMonths months in a row.
 */
import { BALANCE } from '../config/balance';
import type { CitySummary } from '../shared/protocol';
import type { GoalHealth, LoseReason } from '../shared/types';
import type { SimCtx } from './ctx';
import { loansMaxed } from './economy';
import { landmarkProgress } from './rewards';
import { type CityState, dateOf, reportIncome, reportUpkeep } from './state';

const G = BALANCE.goals;

export function goalProgress(state: CityState): number {
  const g = state.meta.goal;
  switch (g.type) {
    case 'population': return state.stats.population / Math.max(1, g.target);
    case 'treasury': {
      const debt = state.loans.reduce((a, l) => a + l.remaining, 0);
      return (state.funds - debt) / Math.max(1, g.target);
    }
    case 'approval': return state.goal.approvalMonths / (G.approvalYears * 12);
    case 'landmark': return landmarkProgress(state, g.landmark);
    default: return 0;
  }
}

function incomeCoversCosts(state: CityState): boolean {
  const r = state.lastReport;
  return reportIncome(r) >= reportUpkeep(r);
}

/** Water counts once the city is big enough to need it: no more than 3% of buildings dry. */
function waterOk(state: CityState): boolean {
  if (state.goal.waterGraceMonths > 0) return true;
  return state.stats.dry <= Math.max(1, state.buildings.size * 0.03);
}

function powerOk(state: CityState): boolean {
  return state.stats.unpowered === 0 && state.stats.powerSupply >= state.stats.powerDemand;
}

export function goalHealth(state: CityState): GoalHealth | null {
  const g = state.meta.goal;
  if (g.type === 'none' || state.meta.difficulty === 'sandbox' || state.goal.keepPlaying) return null;
  const progress = goalProgress(state);
  const popOk = g.type !== 'treasury' || state.stats.population >= G.treasuryMinPopulation;
  return {
    income: incomeCoversCosts(state),
    power: powerOk(state),
    water: waterOk(state),
    approval: state.approval >= (g.type === 'approval' ? g.target : G.minApproval),
    target: progress >= 1 && popOk,
    progress: Math.max(0, Math.min(1, progress)),
    streak: g.type === 'approval' ? state.goal.approvalMonths : state.goal.healthyStreak,
    needed: g.type === 'approval' ? G.approvalYears * 12 : G.healthyMonths,
  };
}

export function summary(state: CityState): CitySummary {
  const d = dateOf(state);
  return {
    cityName: state.meta.cityName,
    mayorName: state.meta.mayorName,
    goal: state.meta.goal,
    population: state.stats.population,
    funds: Math.round(state.funds),
    approval: Math.round(state.approval),
    years: Math.floor(state.day / 360),
    year: d.year,
    history: state.history.map((h) => ({ day: h.day, population: h.population, funds: h.funds })),
  };
}

function lose(ctx: SimCtx, reason: LoseReason): void {
  const s = ctx.state;
  s.phase = 'lost';
  s.goal.lostReason = reason;
  ctx.event({ kind: 'lost', reason, summary: summary(s) });
}

function win(ctx: SimCtx): void {
  const s = ctx.state;
  s.phase = 'won';
  s.goal.wonDay = s.day;
  ctx.event({ kind: 'won', summary: summary(s) });
}

/** Monthly goal, milestone and defeat checks. */
export function monthlyGoals(ctx: SimCtx): void {
  const s = ctx.state;
  const sandbox = s.meta.difficulty === 'sandbox';
  const g = s.meta.goal;
  if (s.goal.boostMonths > 0) s.goal.boostMonths--;
  const goalActive = !sandbox && !s.goal.keepPlaying && g.type !== 'none';
  if (goalActive) {
    const incomeOk = incomeCoversCosts(s);
    const pOk = powerOk(s);
    if (g.type === 'approval') {
      const ok = s.approval >= g.target && incomeOk && pOk && s.stats.population >= G.approvalMinPopulation;
      s.goal.approvalMonths = ok ? s.goal.approvalMonths + 1 : 0;
    }
    const progress = goalProgress(s);
    G.milestones.forEach((m, i) => {
      if (progress >= m && !(s.goal.milestones & (1 << i))) {
        s.goal.milestones |= 1 << i;
        if (s.goal.pendingReward !== null) applyReward(ctx, 'grant'); // never stack offers
        s.goal.pendingReward = i;
        ctx.event({ kind: 'milestone', fraction: m });
        ctx.message('success', `Milestone: ${Math.round(m * 100)}% of the way to your goal! Pick a reward in the goal panel.`);
      }
    });
    if (g.type === 'approval') {
      if (s.goal.approvalMonths >= G.approvalYears * 12) { win(ctx); return; }
    } else {
      const popOk = g.type !== 'treasury' || s.stats.population >= G.treasuryMinPopulation;
      const healthy = progress >= 1 && incomeOk && pOk && waterOk(s) && popOk && s.approval >= G.minApproval;
      const was = s.goal.healthyStreak;
      s.goal.healthyStreak = healthy ? was + 1 : 0;
      if (healthy && was === 0) ctx.message('info', `Goal reached! Keep the city healthy for ${G.healthyMonths} months to win.`);
      if (!healthy && was >= 3) ctx.message('warning', 'The city slipped below the health requirements, so the goal countdown restarted.');
      if (s.goal.healthyStreak >= G.healthyMonths) { win(ctx); return; }
    }
    const d = dateOf(s);
    if (g.deadlineYear && d.year >= g.deadlineYear) { lose(ctx, 'deadline'); return; }
    if (g.deadlineYear && d.month === 0 && g.deadlineYear - d.year <= 2) {
      const left = g.deadlineYear - d.year;
      ctx.message('warning', `${left} year${left === 1 ? '' : 's'} left to reach your goal.`);
    }
  }
  if (sandbox || (s.goal.keepPlaying && !s.goal.canLoseAfterWin)) return;

  // Bankruptcy: in the red with every loan taken.
  if (s.funds < 0 && loansMaxed(s)) {
    s.goal.bankruptMonths++;
    const m = s.goal.bankruptMonths;
    const left = BALANCE.lose.bankruptMonths - m;
    if (m === 1) ctx.message('warning', 'Finance: we are in the red and out of credit. Raise taxes, cut costs, or take the emergency loan.');
    else if (m === 3 || m === 6 || m === 9) ctx.message('warning', `Finance: still bankrupt. ${left} months until the state takes over the city.`);
    else if (m === BALANCE.lose.bankruptMonths - 1) ctx.message('warning', 'Finance: final warning! One month left to balance the books.');
    if (m >= BALANCE.lose.bankruptMonths) { lose(ctx, 'bankrupt'); return; }
  } else {
    if (s.goal.bankruptMonths > 0) ctx.message('success', 'Finance: the city is solvent again.');
    s.goal.bankruptMonths = 0;
    if (s.funds < 0 && dateOf(s).month % 3 === 0) ctx.message('warning', 'Finance: the treasury is negative. Consider a loan or higher taxes.');
  }

  // Ousted: approval critically low for two straight years.
  if (s.approval < BALANCE.lose.ousterApproval) {
    s.goal.lowApprovalMonths++;
    const m = s.goal.lowApprovalMonths;
    if (m === 1) ctx.message('warning', 'Citizens are protesting outside City Hall. Approval is critically low.');
    else if (m === 6) ctx.message('warning', 'Unrest grows and riots break out downtown. Lower taxes and fix the city problems.');
    else if (m === 12) ctx.message('warning', 'A recall petition is circulating. One year to win back the voters.');
    else if (m === 18) ctx.message('warning', 'The recall vote is scheduled in six months.');
    else if (m === BALANCE.lose.ousterMonths - 2) ctx.message('warning', 'Final warning: two months until the recall vote!');
    if (m >= BALANCE.lose.ousterMonths) { lose(ctx, 'ousted'); return; }
  } else {
    s.goal.lowApprovalMonths = 0;
    if (s.approval < 25 && dateOf(s).month === 6) ctx.message('warning', 'Approval is low. Citizens complain about taxes, jobs and pollution.');
  }
}

export function grantAmount(state: CityState): number {
  return Math.round(Math.max(G.grantMin, Math.min(G.grantMax, state.stats.population * G.grantPerCitizen)));
}

export function applyReward(ctx: SimCtx, choice: 'grant' | 'boost'): boolean {
  const s = ctx.state;
  if (s.goal.pendingReward === null) return false;
  s.goal.pendingReward = null;
  if (choice === 'grant') {
    const amt = grantAmount(s);
    if (s.meta.difficulty !== 'sandbox') s.funds += amt;
    ctx.message('success', `The state awards ${s.meta.cityName} a $${amt.toLocaleString()} development grant.`);
  } else {
    s.goal.boostMonths = G.boostMonths;
    ctx.message('success', `Growth campaign launched: demand is boosted for ${G.boostMonths} months.`);
  }
  return true;
}

// ------------------------------------------------------------------ tips

function hasPlant(s: CityState): boolean {
  for (const b of s.buildings.values()) if (b.plant) return true;
  return false;
}

function hasZones(s: CityState): boolean {
  for (let i = 0; i < s.zones.length; i++) if (s.zones[i]) return true;
  return false;
}

const TIPS: { id: number; when: (s: CityState, roads: number) => boolean; text: string }[] = [
  { id: 0, when: (_s, roads) => roads === 0, text: 'Tip: start with a road (R). Buildings need a road within 3 tiles.' },
  { id: 1, when: (s, roads) => roads > 0 && !hasZones(s), text: 'Tip: zone residential and some industrial land next to your road (Zones button).' },
  { id: 2, when: (s) => hasZones(s) && !hasPlant(s), text: 'Tip: zones need electricity. Build a power plant (Power button) and connect it with power lines.' },
  { id: 3, when: (s) => hasPlant(s) && hasZones(s) && s.stats.population === 0 && s.stats.unpowered === 0 && s.buildings.size <= 2, text: 'Tip: power travels through zones, buildings and power lines. Run a line from your plant to the zones.' },
  { id: 4, when: (s) => s.demand.com > 0.35 && s.stats.population > 300, text: 'Tip: commercial demand is high (C bar). Zone some commercial land near homes.' },
  { id: 5, when: (s) => s.stats.powerSupply > 0 && s.stats.powerDemand > s.stats.powerSupply * 0.85, text: 'Tip: your power plants are nearly maxed out. Build another before blackouts start.' },
  { id: 6, when: (s) => s.stats.population > 1500 && !incomeCoversCosts(s), text: 'Tip: you are spending more than you earn each month. Check the Budget window.' },
  { id: 7, when: (s) => s.stats.population > 600 && s.stats.waterSupply === 0, text: 'Tip: medium and dense zones need water. Build a water pump (Water button) and run pipes under the city (U shows underground).' },
  { id: 8, when: (s) => s.stats.garbageBacklog > 400, text: 'Tip: garbage is piling up. Build a landfill or incinerator (Garbage button), away from homes.' },
  { id: 9, when: (s) => s.stats.population > 2000 && s.stats.crime > 60, text: 'Tip: crime is rising. Police stations cover the area around them (Services button).' },
  { id: 10, when: (s) => s.stats.population > 3000 && s.stats.education < 30, text: 'Tip: schools raise education, which attracts offices and cleaner industry.' },
  { id: 11, when: (s) => s.stats.traffic > 90, text: 'Tip: roads are congested. Avenues, one-way roads, highways and transit move more people (Transport button).' },
  { id: 12, when: (s) => s.stats.indJobs > BALANCE.transport.portThreshold * 0.8 && !s.stats.hasSeaport, text: 'Tip: industry will soon need a seaport (on the shore) or a freight rail yard to keep growing.' },
  { id: 13, when: (s) => s.stats.comJobs > BALANCE.transport.airportThreshold * 0.8 && s.stats.airport === 0, text: 'Tip: commerce will soon need an airport to keep growing.' },
];

export function monthlyTips(ctx: SimCtx, roads: number): void {
  const s = ctx.state;
  for (const t of TIPS) {
    if (s.tipsShown & (1 << t.id)) continue;
    if (t.when(s, roads)) {
      s.tipsShown |= 1 << t.id;
      ctx.message('info', t.text);
      return; // one tip at a time
    }
  }
}
