/**
 * Phase 4 city management: ordinances, business deals, petitions and the city-wide
 * modifiers they produce. Everything random goes through ctx.rng so saves stay deterministic.
 */
import { BALANCE, type CivicCategory, type Dept, type Modifiers } from '../config/balance';
import type { CommandResult } from '../shared/protocol';
import type { Building, Petition, PetitionAsk, ZoneKind } from '../shared/types';
import type { SimCtx } from './ctx';
import { personName } from './names';
import type { CityState } from './state';

const DPM = BALANCE.time.daysPerMonth;
const P = BALANCE.petitions;

export function emptyModifiers(): Modifiers {
  return {
    crime: 0, fireRisk: 0, health: 0, education: 0, indPollution: 0, pollution: 0, garbage: 0, water: 0, power: 0,
    traffic: 0, landValue: 0, demandRes: 0, demandCom: 0, demandInd: 0, approval: 0,
  };
}

export function businessSpec(b: Building) {
  return b.zone === 'civic' ? BALANCE.business[b.kind] : undefined;
}

/** Sum of every active ordinance's and placed business deal's effects. */
export function cityModifiers(state: CityState, which: 'all' | 'ordinances' | 'business' | 'rewards' = 'all'): Modifiers {
  const m = emptyModifiers();
  const add = (e: Partial<Modifiers>) => {
    for (const k of Object.keys(e) as (keyof Modifiers)[]) m[k] += e[k] ?? 0;
  };
  if (which === 'all' || which === 'ordinances') for (const id of state.policy?.ordinances ?? []) { const o = BALANCE.ordinances[id]; if (o) add(o.effects); }
  if (which === 'all' || which === 'business') for (const b of state.buildings.values()) { const spec = businessSpec(b); if (spec) add(spec.effects); }
  if (which === 'all' || which === 'rewards') {
    for (const b of state.buildings.values()) { const rs = b.zone === 'civic' ? BALANCE.rewards[b.kind] : undefined; if (rs) add(rs.effects); }
  }
  return m;
}

/** Monthly cost and income of an ordinance at the current population. */
export function ordinanceMoney(state: CityState, id: string): { cost: number; income: number } {
  const o = BALANCE.ordinances[id];
  if (!o) return { cost: 0, income: 0 };
  const k = state.stats.population / 1000;
  return { cost: (o.costPer1000 ?? 0) * k + (o.costFlat ?? 0), income: (o.incomePer1000 ?? 0) * k };
}

export function ordinanceAvailable(state: CityState, id: string): boolean {
  const o = BALANCE.ordinances[id];
  return !!o && (state.meta.difficulty === 'sandbox' || state.stats.population >= o.minPop);
}

export function setOrdinance(ctx: SimCtx, id: string, on: boolean, quiet = false): CommandResult {
  const s = ctx.state;
  const o = BALANCE.ordinances[id];
  if (!o) return { ok: false, message: 'Unknown ordinance.' };
  const active = s.policy.ordinances.includes(id);
  if (on === active) return { ok: true };
  if (on) {
    if (!ordinanceAvailable(s, id)) return { ok: false, message: `${o.name} becomes available at ${o.minPop.toLocaleString()} residents.` };
    if (id === 'nuclear-free' && Array.from(s.buildings.values()).some((b) => b.plant === 'nuclear')) {
      return { ok: false, message: 'Shut down (bulldoze) the nuclear plant before declaring a nuclear-free zone.' };
    }
    s.policy.ordinances = [...s.policy.ordinances, id];
    if (!quiet) ctx.message('news', `City council passes the ${o.name} ordinance.`);
  } else {
    s.policy.ordinances = s.policy.ordinances.filter((x) => x !== id);
    if (!quiet) ctx.message('news', `The ${o.name} ordinance is repealed.`);
  }
  return { ok: true };
}

// ------------------------------------------------------------------ business deals

function businessOnMap(state: CityState, kind: string): boolean {
  for (const b of state.buildings.values()) if (b.kind === kind) return true;
  return false;
}

/** Monthly: expire old offers and sometimes make a new one. */
function monthlyBusiness(ctx: SimCtx): void {
  const s = ctx.state;
  const pol = s.policy;
  const R = BALANCE.businessRules;
  if (pol.businessOffer && s.day > pol.businessOffer.expiresDay) {
    const spec = BALANCE.business[pol.businessOffer.kind];
    pol.businessDeclined[pol.businessOffer.kind] = s.day;
    ctx.message('info', `The ${spec?.name ?? 'business'} offer has expired.`);
    pol.businessOffer = null;
  }
  if (pol.businessOffer || s.meta.difficulty === 'sandbox') return;
  const cooldown = R.declineCooldownYears * 360;
  const kinds = Object.keys(BALANCE.business).filter((k) => {
    const spec = BALANCE.business[k];
    const declined = pol.businessDeclined[k];
    return s.stats.population >= spec.minPop && !businessOnMap(s, k) && !pol.businessPending.includes(k)
      && (declined === undefined || s.day - declined > cooldown);
  });
  if (!kinds.length || !ctx.rng.chance(R.offerChance)) return;
  const kind = ctx.rng.pick(kinds);
  pol.businessOffer = { kind, expiresDay: s.day + R.offerMonths * DPM };
  ctx.message('info', `Business offer: ${BALANCE.business[kind].pitch} Answer in City Hall → Deals.`);
}

export function answerBusiness(ctx: SimCtx, accept: boolean): CommandResult {
  const s = ctx.state;
  const pol = s.policy;
  const offer = pol.businessOffer;
  if (!offer) return { ok: false, message: 'There is no business offer right now.' };
  const spec = BALANCE.business[offer.kind];
  pol.businessOffer = null;
  if (accept) {
    pol.businessPending = [...pol.businessPending, offer.kind];
    ctx.message('success', `Deal signed: choose a site for the ${spec.name} (City Hall → Deals → Place it).`);
  } else {
    pol.businessDeclined[offer.kind] = s.day;
    ctx.message('info', `You turned down the ${spec.name}.`);
  }
  return { ok: true };
}

// ------------------------------------------------------------------ petitions

export function countCategories(state: CityState, cats: readonly CivicCategory[]): number {
  let n = 0;
  for (const b of state.buildings.values()) {
    const spec = b.zone === 'civic' ? BALANCE.civic[b.kind] : undefined;
    if (spec && cats.includes(spec.category)) n++;
  }
  return n;
}

const BUILD_CATS: Record<string, CivicCategory[]> = {
  police: ['police'], fire: ['fire'], health: ['health'], school: ['school'], park: ['park'], garbage: ['landfill', 'incinerator'],
  water: ['water', 'waterTreatment'],
};

function buildCats(ask: Extract<PetitionAsk, { type: 'build' }>): CivicCategory[] {
  return BUILD_CATS[ask.category] ?? [ask.category];
}

interface Candidate {
  weight: number;
  key: string;
  group: string;
  text: string;
  ask: PetitionAsk;
}

const AREAS = ['the east side', 'the west side', 'downtown', 'the north end', 'the old town', 'the riverside', 'the hills', 'the south end'];

function candidates(ctx: SimCtx): Candidate[] {
  const s = ctx.state;
  const st = s.stats;
  const pop = st.population;
  const out: Candidate[] = [];
  const area = ctx.rng.pick(AREAS);
  const has = (id: string) => s.policy.ordinances.includes(id);
  const avail = (id: string) => ordinanceAvailable(s, id) && !has(id);
  const tax = s.budget.tax;
  const zoneGroup: Record<ZoneKind, [string, string]> = {
    res: ['The Homeowners Association', 'residential'], com: ['The Chamber of Commerce', 'commercial'], ind: ['The Manufacturers Guild', 'industrial'],
  };
  for (const z of ['res', 'com', 'ind'] as ZoneKind[]) {
    if (tax[z] > 8) {
      const max = Math.max(BALANCE.demand.neutralTax, tax[z] - 2);
      out.push({ weight: 2 + (tax[z] - 8), key: `tax-${z}`, group: zoneGroup[z][0], ask: { type: 'tax', zone: z, max },
        text: `${zoneGroup[z][1][0].toUpperCase() + zoneGroup[z][1].slice(1)} taxes are hurting us. Please lower them to ${max}%.` });
    }
  }
  const build = (cat: string, label: string, weight: number, group: string, text: string) => {
    out.push({ weight, key: `build-${cat}`, group, text, ask: { type: 'build', category: cat as CivicCategory, label, baseline: countCategories(s, BUILD_CATS[cat] ?? [cat as CivicCategory]) } });
  };
  if (pop > 1500 && st.crime > 45) build('police', 'a police station', 3, `Residents of ${area}`, `We're afraid to walk at night. Please build a police station near ${area}.`);
  if (pop > 1200 && countCategories(s, ['fire']) === 0) build('fire', 'a fire station', 2, 'Concerned homeowners', 'There is no fire station anywhere in town. Please build one before something burns down.');
  if (pop > 2000 && st.health < 45) build('health', 'a clinic or hospital', 2, 'Local doctors', 'Patients travel too far for care. Please build a clinic or a hospital.');
  if (pop > 1500 && st.education < 35) build('school', 'a school', 2.5, 'The Parents Association', 'Our children need schools! Please build one in our neighborhood.');
  if (pop > 800 && st.garbageBacklog > 300) build('garbage', 'a landfill or incinerator', 3, `Residents of ${area}`, 'Trash is piling up on the curbs. Please build a landfill or an incinerator.');
  if (pop > 1000 && countCategories(s, ['park']) < Math.ceil(pop / 4000)) build('park', 'a park', 1.5, 'The Garden Club', 'The city needs more green space. Please build a park.');
  if (pop > 600 && st.dry > 3) build('water', 'more water supply', 2.5, `Residents of ${area}`, 'Our taps are dry! Please build more water pumps or towers.');
  const ord = (id: string, enact: boolean, weight: number, group: string, text: string) => {
    if (enact ? !avail(id) : !has(id)) return;
    out.push({ weight, key: `ord-${id}-${enact}`, group, text, ask: { type: 'ordinance', id, enact } });
  };
  if (st.avgPollution > 55) ord('clean-air', true, 2, 'Clean Skies Coalition', 'The air is getting hard to breathe. Please pass the Clean Air Act.');
  if (st.traffic > 85) ord('carpool', true, 1.5, 'Weary commuters', 'Traffic is terrible. Please start carpool incentives.');
  if (st.crime > 40) ord('neighborhood-watch', true, 1.2, `Residents of ${area}`, 'Let us organize a neighborhood watch. Will the city fund it?');
  if (st.crime > 50) ord('youth-curfew', true, 0.8, 'Worried parents', 'Too many teens out late. Please enact a youth curfew.');
  if (st.education < 50) ord('reading-campaign', true, 1, 'The Library Friends', 'Please fund a citywide reading campaign.');
  if (st.health < 55) ord('smoking-ban', true, 0.8, 'Health advocates', 'Please ban smoking in restaurants and offices.');
  if (st.unemployment > 0.12) ord('industry-promotion', true, 1.5, 'Out-of-work residents', 'We need jobs. Please promote the city to new industry.');
  if (st.garbageBacklog > 0 || st.garbageMade > 1500) ord('recycling-program', true, 1, 'Green neighbors', 'Please start curbside recycling.');
  ord('sales-tax', false, 1.5, 'Shop owners', 'The sales tax is driving customers away. Please repeal it.');
  ord('gambling', false, 1, 'A coalition of church groups', 'Gambling is ruining families. Please ban it.');
  ord('youth-curfew', false, 0.8, 'Local teenagers', 'The curfew is unfair! Please repeal it.');
  ord('beautification', true, 0.6, 'The Downtown Merchants', 'A little paint and some flower beds would do wonders. Please fund city beautification.');
  const fund = (dept: Dept, weight: number, group: string, text: string) => {
    if ((s.budget.funding[dept] ?? 100) >= 90) return;
    out.push({ weight, key: `fund-${dept}`, group, text, ask: { type: 'funding', dept, min: 100 } });
  };
  if (countCategories(s, ['police']) > 0) fund('police', 2, 'The Police Union', 'Officers are stretched thin. Please restore police funding to 100%.');
  if (countCategories(s, ['school']) > 0) fund('education', 2, 'The Teachers Union', 'Classrooms are overcrowded. Please restore education funding to 100%.');
  if (countCategories(s, ['fire']) > 0) fund('fire', 2, 'The Firefighters Union', 'We can’t cover the city on this budget. Please restore fire funding to 100%.');
  return out;
}

function petitionKey(p: Petition): string {
  const a = p.ask;
  return a.type === 'tax' ? `tax-${a.zone}` : a.type === 'build' ? `build-${a.category}` : a.type === 'ordinance' ? `ord-${a.id}-${a.enact}` : `fund-${a.dept}`;
}

function needMet(state: CityState, p: Petition): boolean {
  const a = p.ask;
  switch (a.type) {
    case 'tax': return state.budget.tax[a.zone] <= a.max;
    case 'ordinance': return state.policy.ordinances.includes(a.id) === a.enact;
    case 'funding': return (state.budget.funding[a.dept] ?? 100) >= a.min;
    case 'build': return countCategories(state, buildCats(a)) > a.baseline;
  }
}

function addGoodwill(state: CityState, v: number): void {
  state.policy.goodwill = Math.max(-25, Math.min(25, state.policy.goodwill + v));
}

/** Monthly: lapse, keep or break promises, and maybe start a new petition. */
function monthlyPetitions(ctx: SimCtx): void {
  const s = ctx.state;
  const pol = s.policy;
  pol.goodwill = Math.round(pol.goodwill * (1 - P.fade) * 10) / 10;
  const keep: Petition[] = [];
  for (const p of pol.petitions) {
    if (needMet(s, p)) {
      addGoodwill(s, p.status === 'promised' ? P.kept : P.kept / 2);
      ctx.message('success', `${p.group} thank you: ${p.ask.type === 'build' ? `the new ${p.ask.label.replace(/^an? /, '')} is just what we asked for.` : 'you listened to us.'}`);
      continue;
    }
    if (s.day > p.deadlineDay) {
      if (p.status === 'promised') {
        addGoodwill(s, P.broken);
        ctx.message('warning', `${p.group} are angry: you promised ${p.ask.type === 'build' ? p.ask.label : 'action'} and didn't deliver.`);
      } else {
        addGoodwill(s, P.lapsed);
        ctx.message('info', `${p.group} gave up waiting for an answer.`);
      }
      continue;
    }
    keep.push(p);
  }
  pol.petitions = keep;
  if (s.day < pol.nextPetitionDay || s.meta.difficulty === 'sandbox' || s.stats.population < 300) return;
  pol.nextPetitionDay = s.day + ctx.rng.int(P.minGapMonths, P.maxGapMonths) * DPM;
  if (pol.petitions.length >= P.maxOpen) return;
  const open = new Set(pol.petitions.map(petitionKey));
  const cands = candidates(ctx).filter((c) => !open.has(c.key));
  if (!cands.length) return;
  const total = cands.reduce((a, c) => a + c.weight, 0);
  let r = ctx.rng.next() * total;
  let pick = cands[0];
  for (const c of cands) { r -= c.weight; if (r <= 0) { pick = c; break; } }
  const pet: Petition = {
    id: pol.nextPetitionId++, from: personName(ctx.rng), group: pick.group, text: pick.text, ask: pick.ask,
    day: s.day, status: 'open', deadlineDay: s.day + P.answerMonths * DPM,
  };
  pol.petitions = [...pol.petitions, pet];
  ctx.message('info', `New petition from ${pet.group}: “${pet.text}” (City Hall → Petitions)`);
}

export function answerPetition(ctx: SimCtx, id: number, accept: boolean): CommandResult {
  const s = ctx.state;
  const pol = s.policy;
  const p = pol.petitions.find((x) => x.id === id);
  if (!p) return { ok: false, message: 'That petition is gone.' };
  if (!accept) {
    pol.petitions = pol.petitions.filter((x) => x !== p);
    addGoodwill(s, P.declined);
    ctx.message('info', `You turned down ${p.group}.`);
    return { ok: true };
  }
  const a = p.ask;
  switch (a.type) {
    case 'tax': s.budget.tax[a.zone] = Math.min(s.budget.tax[a.zone], a.max); break;
    case 'funding': s.budget.funding[a.dept] = Math.max(s.budget.funding[a.dept] ?? 100, a.min); break;
    case 'ordinance': {
      const r = setOrdinance(ctx, a.id, a.enact);
      if (!r.ok) return r;
      break;
    }
    case 'build':
      p.status = 'promised';
      p.deadlineDay = s.day + P.promiseMonths * DPM;
      ctx.message('info', `You promised ${p.group} ${a.label} within ${P.promiseMonths} months.`);
      return { ok: true };
  }
  pol.petitions = pol.petitions.filter((x) => x !== p);
  addGoodwill(s, P.kept);
  ctx.message('success', `${p.group} are delighted you agreed.`);
  return { ok: true };
}

// ------------------------------------------------------------------ monthly

/** Monthly policy step: ordinance and business money into the report, offers, petitions. */
export function monthlyPolicy(ctx: SimCtx): void {
  const s = ctx.state;
  const r = s.report;
  for (const id of s.policy.ordinances) {
    const m = ordinanceMoney(s, id);
    r.ordinances += m.cost;
    r.ordinanceIncome += m.income;
  }
  for (const b of s.buildings.values()) {
    const spec = businessSpec(b);
    if (spec) r.businessIncome += spec.income;
  }
  monthlyBusiness(ctx);
  monthlyPetitions(ctx);
}
