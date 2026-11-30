/**
 * Advisors (Phase 4): seven original characters who read the city's numbers and give
 * context-aware advice, each with an optional "show me" action. Pure functions of HudStats,
 * so the UI can call them every time stats change.
 */
import { BALANCE } from '../config/balance';
import type { DataMapKind, HudStats } from './protocol';

export type AdvisorId = 'finance' | 'utilities' | 'safety' | 'healthEdu' | 'transport' | 'environment' | 'planning';

export type AdviceAction =
  | { kind: 'budget' }
  | { kind: 'tab'; tab: 'ordinances' | 'deals' | 'petitions' }
  | { kind: 'dataMap'; map: DataMapKind }
  | { kind: 'find'; what: 'power' | 'water' }
  | { kind: 'build'; civic: string };

export interface Advice {
  /** 0 = good news / fine, 1 = concern, 2 = urgent. */
  level: 0 | 1 | 2;
  text: string;
  action?: AdviceAction;
  actionLabel?: string;
}

export interface AdvisorInfo {
  id: AdvisorId;
  name: string;
  title: string;
  /** Portrait colors and features (procedural face). */
  color: string;
  skin: string;
  hair: string;
  hairStyle: 0 | 1 | 2 | 3;
  glasses: boolean;
}

export const ADVISORS: AdvisorInfo[] = [
  { id: 'finance', name: 'Harriet Penny', title: 'Finance', color: '#3f8f5a', skin: '#f1c9a5', hair: '#6b4a2b', hairStyle: 1, glasses: true },
  { id: 'utilities', name: 'Owen Watts', title: 'Utilities', color: '#d39b2a', skin: '#c58c5c', hair: '#222222', hairStyle: 0, glasses: false },
  { id: 'safety', name: 'Rosa Garrido', title: 'Public Safety', color: '#3b5fb0', skin: '#e0ac7e', hair: '#2b1b14', hairStyle: 2, glasses: false },
  { id: 'healthEdu', name: 'Dr. Amara Okafor', title: 'Health & Education', color: '#b0473b', skin: '#8d5a3b', hair: '#1a1210', hairStyle: 3, glasses: true },
  { id: 'transport', name: 'Felix Lindqvist', title: 'Transportation', color: '#6d6d78', skin: '#f3d3b5', hair: '#d9b46b', hairStyle: 0, glasses: false },
  { id: 'environment', name: 'Juniper Hale', title: 'Environment', color: '#4c9a3c', skin: '#f5d0b0', hair: '#a8452a', hairStyle: 2, glasses: false },
  { id: 'planning', name: 'Theo Marchetti', title: 'City Planning', color: '#7a4fa0', skin: '#d9a77c', hair: '#4b3a33', hairStyle: 1, glasses: true },
];

function money(v: number): string {
  return `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString()}`;
}

function has(s: HudStats, id: string): boolean {
  return s.policy.ordinances.includes(id);
}

function available(s: HudStats, id: string): boolean {
  const o = BALANCE.ordinances[id];
  return !!o && !has(s, id) && (s.difficulty === 'sandbox' || s.population >= o.minPop);
}

/** What one advisor has to say right now (most urgent first). */
export function adviseFor(id: AdvisorId, s: HudStats): Advice[] {
  const c = s.city;
  const r = s.report;
  const out: Advice[] = [];
  const pop = s.population;
  const income = r.resTax + r.comTax + r.indTax + r.ordinanceIncome + r.dealIncome + r.businessIncome;
  const costs = r.roads + r.power + r.loans + r.police + r.fire + r.health + r.education + r.parks + r.utilities + r.transit + r.ordinances + r.deals;
  const net = income - costs;
  const tax = s.budget.tax;
  switch (id) {
    case 'finance': {
      if (s.difficulty === 'sandbox') { out.push({ level: 0, text: 'Sandbox mode: money is no object. Enjoy it while it lasts!' }); break; }
      if (s.funds < 0) out.push({ level: 2, text: `We're overdrawn (${money(s.funds)}). Raise taxes a point or two, cut funding, or take a loan.`, action: { kind: 'budget' }, actionLabel: 'Open budget' });
      if (net < 0 && pop > 300) out.push({ level: s.funds < 5000 ? 2 : 1, text: `We lose ${money(-net)} a month. The biggest drain is worth a look in the budget.`, action: { kind: 'budget' }, actionLabel: 'Open budget' });
      if (s.bankruptMonths > 0) out.push({ level: 2, text: `Bankrupt for ${s.bankruptMonths} month(s). In ${BALANCE.lose.bankruptMonths - s.bankruptMonths} more the state takes over!` });
      for (const z of ['res', 'com', 'ind'] as const) {
        if (tax[z] >= 11) out.push({ level: 1, text: `${z === 'res' ? 'Residential' : z === 'com' ? 'Commercial' : 'Industrial'} taxes at ${tax[z]}% are scaring off growth.`, action: { kind: 'budget' }, actionLabel: 'Adjust taxes' });
      }
      if (net < 0 && available(s, 'sales-tax')) out.push({ level: 1, text: 'A local sales tax would raise money without touching property taxes.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      if (s.policy.dealOffers.some((o) => o.type === 'sellPower' || o.type === 'importGarbage')) out.push({ level: 0, text: 'A neighbor is offering to pay us. Deals can be a nice income.', action: { kind: 'tab', tab: 'deals' }, actionLabel: 'See deals' });
      if (net > 0 && s.funds > 20_000 && !out.length) out.push({ level: 0, text: `Healthy books: ${money(net)} surplus a month. We can afford to invest.` });
      break;
    }
    case 'utilities': {
      if (c.unpowered > 0) out.push({ level: c.unpowered > 5 ? 2 : 1, text: `${c.unpowered} building(s) have no power.`, action: { kind: 'find', what: 'power' }, actionLabel: 'Show me' });
      if (c.powerSupply > 0 && c.powerDemand > c.powerSupply * 0.85) out.push({ level: c.powerDemand > c.powerSupply ? 2 : 1, text: `The grid is at ${Math.round((c.powerDemand / c.powerSupply) * 100)}% capacity. Build another plant before blackouts start.` });
      if (pop > 0 && c.powerSupply === 0) out.push({ level: 2, text: 'We have no power plant. Nothing will grow without electricity.' });
      if (c.dry > 0) out.push({ level: 2, text: `${c.dry} building(s) are out of water.`, action: { kind: 'find', what: 'water' }, actionLabel: 'Show me' });
      if (pop > 600 && c.waterSupply === 0) out.push({ level: 1, text: 'Medium and dense zones need water. Build a pump next to fresh water and lay pipes (U).', action: { kind: 'build', civic: 'water-pump' }, actionLabel: 'Water pump' });
      if (c.waterSupply > 0 && c.waterDemand > c.waterSupply * 0.9) out.push({ level: 1, text: 'Water use is close to supply. Another pump or tower would help.', action: { kind: 'build', civic: 'water-pump' }, actionLabel: 'Water pump' });
      if (c.garbageBacklog > 0) out.push({ level: c.garbageBacklog > 1000 ? 2 : 1, text: `${c.garbageBacklog.toLocaleString()} tons of garbage are piling up.`, action: { kind: 'build', civic: 'landfill' }, actionLabel: 'Landfill' });
      if (c.powerSupply - c.powerDemand > 800) out.push({ level: 0, text: 'We have lots of spare power. A neighbor might pay for it.', action: { kind: 'tab', tab: 'deals' }, actionLabel: 'See deals' });
      break;
    }
    case 'safety': {
      const fires = s.disasters.active.some((d) => d.kind === 'fire') || c.burning > 0;
      if (fires && s.unitsAvailable.fire > 0 && !s.disasters.units.some((u) => u.kind === 'fire')) out.push({ level: 2, text: `${c.burning} tile${c.burning === 1 ? ' is' : 's are'} burning! Send a fire engine from the Emergency menu.` });
      else if (fires && s.unitsAvailable.fire === 0) out.push({ level: 2, text: 'Fire is spreading and we have no fire station to fight it.', action: { kind: 'build', civic: 'fire' }, actionLabel: 'Fire station' });
      if (s.disasters.active.some((d) => d.kind === 'riot')) out.push({ level: 2, text: s.unitsAvailable.police ? 'Rioters are on the streets. Send police from the Emergency menu.' : 'Rioters are on the streets and we have no police to send.' });
      if (c.rubble > 0) out.push({ level: 1, text: `${c.rubble} tile${c.rubble === 1 ? '' : 's'} of rubble block rebuilding. Bulldoze them so the city can grow back.` });
      if (c.crime > 70) out.push({ level: 2, text: `Crime is high (${c.crime}). More police stations, please.`, action: { kind: 'dataMap', map: 'police' }, actionLabel: 'Police coverage' });
      else if (c.crime > 45) out.push({ level: 1, text: `Crime is creeping up (${c.crime}). Check where police can't reach.`, action: { kind: 'dataMap', map: 'crime' }, actionLabel: 'Crime map' });
      if (c.inmates > c.jailCapacity && c.inmates > 60) out.push({ level: 1, text: `Our cells are full (${c.inmates}/${c.jailCapacity}). A jail lets the police keep criminals off the street.`, action: { kind: 'build', civic: 'jail' }, actionLabel: 'Jail' });
      if (c.fireRisk > 110) out.push({ level: 1, text: 'Fire risk is high in parts of the city.', action: { kind: 'dataMap', map: 'fireRisk' }, actionLabel: 'Fire risk map' });
      if (c.crime > 40 && available(s, 'neighborhood-watch')) out.push({ level: 1, text: 'A neighborhood watch is a cheap way to cut crime.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      if (available(s, 'smoke-detectors') && pop > 1500) out.push({ level: 0, text: 'Free smoke detectors would cut fire risk for very little money.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      break;
    }
    case 'healthEdu': {
      if (pop > 1500 && c.health < 40) out.push({ level: 2, text: `Health is poor (${c.health}%). Clinics and hospitals would help.`, action: { kind: 'build', civic: 'clinic' }, actionLabel: 'Clinic' });
      else if (pop > 1500 && c.health < 55) out.push({ level: 1, text: `Health is middling (${c.health}%). See where care is missing.`, action: { kind: 'dataMap', map: 'health' }, actionLabel: 'Health map' });
      if (pop > 1500 && c.education < 30) out.push({ level: 2, text: `Education is low (${Math.round(c.education)}%). Schools raise it, and educated cities attract offices and clean industry.`, action: { kind: 'build', civic: 'school' }, actionLabel: 'School' });
      else if (pop > 3000 && c.education < 50) out.push({ level: 1, text: `Education is ${Math.round(c.education)}%. A high school, library or college would push it higher.`, action: { kind: 'dataMap', map: 'education' }, actionLabel: 'Education map' });
      if (available(s, 'reading-campaign') && c.education < 60) out.push({ level: 0, text: 'A reading campaign is a cheap education boost.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      if (c.lifeExpectancy >= 75) out.push({ level: 0, text: `People live to ${c.lifeExpectancy} on average. Well done!` });
      break;
    }
    case 'transport': {
      if (c.traffic > 100) out.push({ level: 2, text: 'Roads are jammed. Avenues, highways, rail or subways would move more people.', action: { kind: 'dataMap', map: 'traffic' }, actionLabel: 'Traffic map' });
      else if (c.traffic > 70) out.push({ level: 1, text: 'Traffic is getting heavy on some roads.', action: { kind: 'dataMap', map: 'traffic' }, actionLabel: 'Traffic map' });
      if (c.commute > BALANCE.services.effects.commuteOk) out.push({ level: 1, text: `Commutes are long (${c.commute}). Bring jobs closer to homes, or add transit.` });
      if (c.indJobs > BALANCE.transport.portThreshold * 0.8 && !c.hasSeaport) out.push({ level: c.indJobs > BALANCE.transport.portThreshold ? 2 : 1, text: 'Industry needs a seaport or a freight rail yard to keep growing.', action: { kind: 'build', civic: 'freight-yard' }, actionLabel: 'Freight yard' });
      if (c.comJobs > BALANCE.transport.airportThreshold * 0.8 && c.airport === 0) out.push({ level: c.comJobs > BALANCE.transport.airportThreshold ? 2 : 1, text: 'Business needs an airport to keep growing.', action: { kind: 'build', civic: 'airport' }, actionLabel: 'Airport' });
      if (pop > 8000 && c.transitRiders === 0) out.push({ level: 0, text: 'A bus, rail or subway line would take cars off the road.' });
      if (c.traffic > 80 && available(s, 'carpool')) out.push({ level: 1, text: 'Carpool incentives would ease rush hour.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      break;
    }
    case 'environment': {
      if (c.avgPollution > 80) out.push({ level: 2, text: `The air in neighborhoods is dirty (${c.avgPollution}). Keep homes away from factories and coal plants.`, action: { kind: 'dataMap', map: 'pollution' }, actionLabel: 'Pollution map' });
      else if (c.avgPollution > 45) out.push({ level: 1, text: `Pollution near homes is ${c.avgPollution}. Trees and parks make good buffers.`, action: { kind: 'dataMap', map: 'pollution' }, actionLabel: 'Pollution map' });
      if (c.avgPollution > 50 && available(s, 'clean-air')) out.push({ level: 1, text: 'The Clean Air Act cuts factory smoke (a few factories will leave).', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      if (c.garbageMade > 1000 && available(s, 'recycling-program')) out.push({ level: 0, text: 'Curbside recycling would keep the landfill from filling so fast.', action: { kind: 'tab', tab: 'ordinances' }, actionLabel: 'Ordinances' });
      if (c.education > 60) out.push({ level: 0, text: 'Our educated workforce draws cleaner, high-tech industry.' });
      break;
    }
    case 'planning': {
      const d = s.demand;
      const top = (['res', 'com', 'ind'] as const).reduce((a, z) => (d[z] > d[a] ? z : a), 'res');
      if (d[top] > 0.4) out.push({ level: 1, text: `Strong ${top === 'res' ? 'residential' : top === 'com' ? 'commercial' : 'industrial'} demand: zone more ${top === 'res' ? 'housing' : top === 'com' ? 'shops and offices' : 'industry'}.` });
      if (c.unemployment > 0.12) out.push({ level: 1, text: `${Math.round(c.unemployment * 100)}% unemployment. Zone more industry or commerce.` });
      if (s.policy.petitions.some((p) => p.status === 'open')) out.push({ level: 1, text: 'Citizens are waiting on a petition.', action: { kind: 'tab', tab: 'petitions' }, actionLabel: 'Petitions' });
      if (s.policy.businessOffer) out.push({ level: 0, text: 'A business wants to make a deal with the city.', action: { kind: 'tab', tab: 'deals' }, actionLabel: 'See offer' });
      if (s.policy.businessPending.length) out.push({ level: 1, text: 'A signed business deal still needs a site.', action: { kind: 'tab', tab: 'deals' }, actionLabel: 'Place it' });
      if (c.avgLandValue < 50 && pop > 1000) out.push({ level: 0, text: 'Land values are low. Parks, water views and less pollution raise them.', action: { kind: 'dataMap', map: 'landValue' }, actionLabel: 'Land value' });
      break;
    }
  }
  return out.sort((a, b) => b.level - a.level);
}

export function advisorMood(advice: Advice[]): 0 | 1 | 2 {
  return advice.reduce((m, a) => (a.level > m ? a.level : m), 0 as 0 | 1 | 2);
}

export const CALM: Record<AdvisorId, string> = {
  finance: 'The books balance. Nothing to report.',
  utilities: 'Power and water are flowing nicely.',
  safety: 'All quiet on the streets.',
  healthEdu: 'Schools and clinics are keeping up.',
  transport: 'Traffic is moving.',
  environment: 'The air is clean and the trees are happy.',
  planning: 'The city is growing in good shape.',
};
