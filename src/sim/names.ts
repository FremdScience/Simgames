/**
 * Original name generators for neighbor towns, petitioners and filler news.
 * Pure functions of a seed so migrations and new games agree.
 */
import { Rng } from '../shared/rng';

const TOWN_A = ['Ash', 'Bright', 'Cedar', 'Clear', 'Copper', 'Elder', 'Fair', 'Fern', 'Glen', 'Gold', 'Green', 'Hazel', 'High', 'Iron',
  'Lark', 'Maple', 'Mill', 'North', 'Oak', 'Pine', 'Red', 'River', 'Rock', 'Silver', 'Stone', 'Sun', 'West', 'Willow', 'Wolf', 'Wren'];
const TOWN_B = ['brook', 'bury', 'dale', 'field', 'ford', 'gate', 'haven', 'hill', 'hollow', 'mead', 'mont', 'moor', 'port', 'ridge',
  'ton', 'vale', 'view', 'wick', 'wood', 'worth'];

/** A town name like "Cedarford". */
export function townName(rng: Rng): string {
  return rng.pick(TOWN_A) + rng.pick(TOWN_B);
}

const FIRST = ['Ada', 'Amir', 'Bea', 'Carlos', 'Dana', 'Eli', 'Fatima', 'Gus', 'Hana', 'Ivan', 'June', 'Kofi', 'Lena', 'Marco', 'Nia',
  'Omar', 'Priya', 'Quinn', 'Rosa', 'Sam', 'Tomas', 'Uma', 'Vera', 'Wes', 'Yuki', 'Zane', 'Ruth', 'Leo', 'Mabel', 'Otis'];
const LAST = ['Abara', 'Becker', 'Castillo', 'Dubois', 'Eklund', 'Fontaine', 'Garza', 'Holm', 'Ito', 'Jansen', 'Kowalski', 'Lindgren',
  'Moreau', 'Novak', 'Okafor', 'Petrov', 'Quist', 'Rossi', 'Sato', 'Tanaka', 'Underwood', 'Varga', 'Whitlow', 'Yilmaz', 'Zimmer'];

export function personName(rng: Rng): string {
  return `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
}

/** Four neighbor towns, one per map edge (world directions N, E, S, W). */
export function generateNeighbors(seed: number, cityName: string): { name: string; side: number; mood: number }[] {
  const rng = new Rng((seed ^ 0x6e65_6967) >>> 0);
  const used = new Set<string>([cityName]);
  const out: { name: string; side: number; mood: number }[] = [];
  for (let side = 0; side < 4; side++) {
    let name = townName(rng);
    for (let tries = 0; used.has(name) && tries < 20; tries++) name = townName(rng);
    used.add(name);
    out.push({ name, side, mood: 50 + rng.int(-10, 10) });
  }
  return out;
}
