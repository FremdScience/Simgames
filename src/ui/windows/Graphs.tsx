/** City graphs: monthly history of population, money and city conditions. */
import { useEffect, useState } from 'preact/hooks';
import { active } from '../../game/game';
import type { MonthlyRecord } from '../../shared/types';
import { dialog, stats } from '../state';

type Metric = { key: keyof MonthlyRecord | 'net'; label: string; color: string; money?: boolean; pct?: boolean };

const GROUPS: { title: string; metrics: Metric[] }[] = [
  { title: 'People', metrics: [{ key: 'population', label: 'Population', color: '#5cc860' }, { key: 'jobs', label: 'Jobs', color: '#508ce6' }] },
  { title: 'Money', metrics: [{ key: 'funds', label: 'Treasury', color: '#ecc440', money: true }, { key: 'net', label: 'Monthly net', color: '#e07a5c', money: true }] },
  { title: 'Mood', metrics: [{ key: 'approval', label: 'Approval', color: '#c886e8', pct: true }, { key: 'health', label: 'Health', color: '#5cc8b8', pct: true }, { key: 'education', label: 'Education', color: '#6aa0ff', pct: true }] },
  { title: 'Problems', metrics: [{ key: 'crime', label: 'Crime', color: '#e05050' }, { key: 'pollution', label: 'Pollution', color: '#a08a60' }, { key: 'traffic', label: 'Traffic', color: '#f0a040' }] },
];

const RANGES = [{ label: '1 year', months: 12 }, { label: '10 years', months: 120 }, { label: 'All', months: Infinity }];

function value(r: MonthlyRecord, m: Metric): number | undefined {
  if (m.key === 'net') return r.income - r.expenses;
  const v = r[m.key];
  return typeof v === 'number' ? v : undefined;
}

function fmt(v: number, m: Metric): string {
  if (m.money) return `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString()}`;
  if (m.pct) return `${Math.round(v)}%`;
  return Math.round(v).toLocaleString();
}

function Chart(props: { data: MonthlyRecord[]; metrics: Metric[]; startYear: number }) {
  const W = 360, H = 150, PAD = 6;
  const { data, metrics } = props;
  if (data.length < 2) return <div class="muted" style={{ height: H, display: 'grid', placeItems: 'center' }}>Not enough history yet: graphs fill in month by month.</div>;
  const series = metrics.map((m) => data.map((r) => value(r, m)));
  // Percent metrics share a 0..100 scale; others scale to their own range (money can go negative).
  const all = series.flat().filter((v): v is number => v !== undefined);
  let lo = Math.min(0, ...all), hi = Math.max(1, ...all);
  if (metrics.every((m) => m.pct)) { lo = 0; hi = 100; }
  const x = (i: number) => PAD + (i / (data.length - 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - lo) / (hi - lo || 1)) * (H - PAD * 2);
  const day0 = data[0].day, day1 = data[data.length - 1].day;
  const y0 = props.startYear + Math.floor(day0 / 360), y1 = props.startYear + Math.floor(day1 / 360);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} class="graph" preserveAspectRatio="none">
        {lo < 0 && <line x1={PAD} x2={W - PAD} y1={y(0)} y2={y(0)} stroke="#ffffff33" stroke-dasharray="3 3" />}
        {series.map((s, si) => {
          const pts = s.map((v, i) => (v === undefined ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(' ');
          return <polyline points={pts} fill="none" stroke={metrics[si].color} stroke-width="2" vector-effect="non-scaling-stroke" />;
        })}
      </svg>
      <div class="graph-axis muted"><span>{y0}</span><span>{y1}</span></div>
      <div class="graph-legend">
        {metrics.map((m, i) => {
          const last = series[i].filter((v): v is number => v !== undefined).pop();
          return <span><i style={{ background: m.color }} />{m.label}{last !== undefined && <b> {fmt(last, m)}</b>}</span>;
        })}
      </div>
    </div>
  );
}

export function GraphsWindow() {
  const s = stats.value;
  const [hist, setHist] = useState<MonthlyRecord[]>([]);
  const [range, setRange] = useState(1);
  const close = () => (dialog.value = null);
  const month = s ? s.year * 12 + s.month : 0;
  useEffect(() => {
    active?.sim.history().then(setHist);
  }, [month]);
  if (!s) return null;
  const months = RANGES[range].months;
  const data = Number.isFinite(months) ? hist.slice(-months) : hist;
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window" style={{ width: 'min(820px, 96vw)' }}>
        <div class="title"><span>Graphs — {s.cityName}</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <div class="seg" style={{ marginBottom: 10 }}>
            {RANGES.map((r, i) => <button class={`btn small ${range === i ? 'active' : ''}`} onClick={() => setRange(i)}>{r.label}</button>)}
          </div>
          <div class="graphs-grid">
            {GROUPS.map((g) => (
              <div class="graph-card">
                <h3>{g.title}</h3>
                <Chart data={data} metrics={g.metrics} startYear={s.startYear} />
              </div>
            ))}
          </div>
          <p class="muted" style={{ fontSize: 12 }}>Crime, pollution and traffic are on a 0–255 scale (higher is worse). Press G to open or close graphs.</p>
        </div>
      </div>
    </div>
  );
}
