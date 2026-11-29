/**
 * News ticker stories (Phase 4). At most one story a month: population milestones and
 * "firsts" come first, then stories about what's going on in the city (each topic at most
 * once a year), then light local color so the ticker never goes completely quiet.
 */
import { BALANCE } from '../config/balance';
import type { SimCtx } from './ctx';
import { personName } from './names';

const MILESTONES = [500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];

/** "Firsts": a bit per kind of building, reported once. */
const FIRSTS: { bit: number; kinds: string[]; text: (city: string) => string }[] = [
  { bit: 0, kinds: ['police', 'police-hq'], text: (c) => `${c} swears in its first police officers. "We're here to help," says the new chief.` },
  { bit: 1, kinds: ['fire', 'fire-hq'], text: (c) => `Shiny new fire engines roll into ${c}'s first fire station.` },
  { bit: 2, kinds: ['clinic', 'hospital'], text: (c) => `${c} opens its first medical center. Doctors report a quiet first day.` },
  { bit: 3, kinds: ['school', 'high-school'], text: (c) => `School bells ring for the first time in ${c}. Children are cautiously excited.` },
  { bit: 4, kinds: ['college'], text: (c) => `${c} College welcomes its first class. Tuition is "reasonable," officials insist.` },
  { bit: 5, kinds: ['stadium'], text: (c) => `Fans pack the new stadium. ${c}'s team loses its opener but wins hearts.` },
  { bit: 6, kinds: ['airport', 'airport-large'], text: (c) => `First flight lands at ${c}'s airport. Passengers applaud the pilot.` },
  { bit: 7, kinds: ['seaport'], text: (c) => `A cargo ship docks in ${c} for the first time. Gulls approve.` },
  { bit: 8, kinds: ['zoo'], text: (c) => `${c} Zoo opens; the penguins are the early favorite.` },
  { bit: 9, kinds: ['museum'], text: (c) => `${c}'s first museum opens with a show of local quilts and fossils.` },
  { bit: 10, kinds: ['rail-station'], text: (c) => `All aboard! Trains start running from ${c}'s first station.` },
  { bit: 11, kinds: ['subway-station'], text: (c) => `${c}'s subway opens. Riders marvel at the clean tiles.` },
  { bit: 12, kinds: ['library'], text: (c) => `${c} Public Library opens. The first book borrowed: a gardening guide.` },
];

const FILLER: ((c: string, n: string, who: string) => string)[] = [
  (c) => `Light rain expected over ${c} this weekend. Umbrella sales brace for a boom.`,
  (c) => `A sunny week ahead for ${c}; ice cream vendors are cautiously optimistic.`,
  (_c, _n, who) => `Local baker ${who} wins a regional pie contest with a rhubarb entry.`,
  (c, n) => `${c} beats ${n} 3-2 in a nail-biting soccer final.`,
  (c, n) => `${n} edges ${c} in the annual tug-of-war. A rematch is promised.`,
  (_c, _n, who) => `${who} turns 100 and credits daily walks and "minding my own business."`,
  (c) => `Lost dog found safe after a three-day tour of ${c}'s parks.`,
  (c) => `${c} Garden Club reports a record tomato harvest.`,
  (_c, n) => `Officials in ${n} admire our skyline: "We're taking notes."`,
  (c) => `Fog delays the morning commute in ${c}. Motorists urged to use headlights.`,
  (_c, _n, who) => `Street musician ${who} draws crowds downtown with a one-person band.`,
  (c) => `${c} Chess Club holds a 24-hour marathon. Several naps reported.`,
  (c) => `A rare migratory bird spotted near ${c}; birdwatchers flock in.`,
  (c) => `The ${c} farmers' market adds a second day due to popular demand.`,
];

function cooldownOk(ctx: SimCtx, topic: string, months = 12): boolean {
  const cd = ctx.state.policy.news.cooldown;
  const last = cd[topic];
  if (last !== undefined && ctx.state.day - last < months * BALANCE.time.daysPerMonth) return false;
  cd[topic] = ctx.state.day;
  return true;
}

export function monthlyNews(ctx: SimCtx): void {
  const s = ctx.state;
  const news = s.policy.news;
  const city = s.meta.cityName;
  const st = s.stats;
  // 1. Population milestones.
  const next = MILESTONES.find((m) => m > news.milestone);
  if (next && st.population >= next) {
    news.milestone = next;
    ctx.message('news', `${city} passes ${next.toLocaleString()} residents! The mayor cuts a celebratory cake.`);
    return;
  }
  // 2. Firsts.
  for (const f of FIRSTS) {
    if (news.flags & (1 << f.bit)) continue;
    let found = false;
    for (const b of s.buildings.values()) if (f.kinds.includes(b.kind)) { found = true; break; }
    if (found) {
      news.flags |= 1 << f.bit;
      ctx.message('news', f.text(city));
      return;
    }
  }
  // 3. What's happening in the city.
  const stories: [boolean, string, string][] = [
    [st.traffic > 100, 'traffic', `Gridlock on ${city}'s main roads: commuters report hour-long crawls.`],
    [st.crime > 80, 'crime', `Crime wave in ${city}: residents call for more police patrols.`],
    [st.unpowered > Math.max(5, s.buildings.size * 0.05), 'blackout', `Blackouts across parts of ${city}. Candle shops sell out.`],
    [st.dry > 5, 'water', `Taps run dry in parts of ${city} as water demand outpaces supply.`],
    [st.garbageBacklog > 1000, 'garbage', `Trash bags pile up on ${city}'s curbs. Neighbors hold their noses.`],
    [st.avgPollution > 90, 'smog', `A brown haze hangs over ${city}. Doctors advise staying indoors.`],
    [st.unemployment > 0.15, 'jobs', `Job seekers line up around the block at a new hiring fair in ${city}.`],
    [s.approval > 75, 'approval', `Mayor ${s.meta.mayorName}'s approval soars; locals call it "the best of times."`],
    [s.approval < 25 && st.population > 500, 'unrest', `Protesters gather outside City Hall demanding change.`],
    [s.funds < 0, 'broke', `${city}'s treasury is in the red. Analysts urge belt-tightening.`],
    [st.education > 70, 'education', `${city}'s students top the regional test rankings.`],
    [st.health > 75, 'health', `A new survey names ${city} one of the healthiest towns around.`],
  ];
  for (const [cond, topic, text] of stories) {
    if (cond && cooldownOk(ctx, topic)) { ctx.message('news', text); return; }
  }
  // 4. Local color, now and then.
  if (st.population > 100 && ctx.rng.chance(0.35)) {
    const nb = s.policy.neighbors.length ? ctx.rng.pick(s.policy.neighbors).name : 'a neighboring town';
    ctx.message('news', ctx.rng.pick(FILLER)(city, nb, personName(ctx.rng)));
  }
}
