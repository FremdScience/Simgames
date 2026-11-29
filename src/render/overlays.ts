/**
 * Data-map overlay colors. Each map has a meaning ("good" coverage vs. "bad" problems)
 * and a color ramp; values are 0..255 per tile from the simulation.
 */
import type { DataMapKind } from '../shared/protocol';

export interface DataMapInfo {
  kind: DataMapKind;
  label: string;
  /** Short legend: what low and high values mean. */
  low: string;
  high: string;
  ramp: 'bad' | 'good' | 'value' | 'binary';
}

export const DATA_MAPS: DataMapInfo[] = [
  { kind: 'landValue', label: 'Land value', low: 'Cheap', high: 'Expensive', ramp: 'value' },
  { kind: 'pollution', label: 'Pollution', low: 'Clean', high: 'Smoggy', ramp: 'bad' },
  { kind: 'crime', label: 'Crime', low: 'Safe', high: 'Dangerous', ramp: 'bad' },
  { kind: 'traffic', label: 'Traffic', low: 'Free-flowing', high: 'Jammed', ramp: 'bad' },
  { kind: 'police', label: 'Police coverage', low: 'None', high: 'Full', ramp: 'good' },
  { kind: 'fire', label: 'Fire coverage', low: 'None', high: 'Full', ramp: 'good' },
  { kind: 'fireRisk', label: 'Fire risk', low: 'Low', high: 'High', ramp: 'bad' },
  { kind: 'health', label: 'Health', low: 'Poor', high: 'Excellent', ramp: 'good' },
  { kind: 'education', label: 'Education coverage', low: 'None', high: 'Full', ramp: 'good' },
  { kind: 'parks', label: 'Parks', low: 'None', high: 'Lots', ramp: 'good' },
  { kind: 'water', label: 'Water service', low: 'Dry', high: 'Served', ramp: 'binary' },
  { kind: 'power', label: 'Power', low: 'Unpowered', high: 'Powered', ramp: 'binary' },
  { kind: 'density', label: 'Population density', low: 'Sparse', high: 'Dense', ramp: 'value' },
  { kind: 'garbage', label: 'Garbage made', low: 'Little', high: 'Lots', ramp: 'bad' },
];

function lerp3(a: number[], b: number[], t: number): number {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return (c[0] << 16) | (c[1] << 8) | c[2];
}

function ramp(stops: number[][], t: number): number {
  const x = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return lerp3(stops[i], stops[i + 1], x - i);
}

const BAD = [[60, 170, 80], [240, 210, 60], [230, 110, 40], [190, 30, 40]];
const GOOD = [[40, 60, 140], [40, 120, 210], [70, 200, 230]];
const VALUE = [[90, 60, 140], [60, 130, 200], [80, 190, 120], [240, 220, 80]];

/** Fill color and alpha for one tile of a data map. */
export function dataMapColor(kind: DataMapKind, v: number): [number, number] {
  const info = DATA_MAPS.find((d) => d.kind === kind);
  const t = v / 255;
  switch (info?.ramp) {
    case 'bad': return [ramp(BAD, kind === 'traffic' ? t * 1.6 : t * 1.4), 0.6];
    case 'good': return [ramp(GOOD, t), 0.25 + t * 0.45];
    case 'binary': return [v >= 128 ? 0x3aa0ff : 0xe04040, v >= 128 ? 0.45 : 0.55];
    default: return [ramp(VALUE, t), 0.55];
  }
}
