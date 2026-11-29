/**
 * Commuting and traffic (Phase 3). Each month every occupied home sends its workers to
 * the nearest jobs with free slots. Rail and subway riders leave the roads entirely;
 * bus riders still use them but take far less space. Drivers follow the cheapest road
 * route (streets slow, avenues and highways fast, congestion from last month slows
 * things down) and their trips pile up as traffic on each road tile. Shops and
 * factories only fill up as far as workers can reach them.
 */
import { BALANCE, type RoadKind } from '../config/balance';
import { DIR_DX, DIR_DY } from '../shared/geom';
import type { Building } from '../shared/types';
import { cityModifiers } from './policy';
import { civicSpec } from './services';
import type { CityState } from './state';

const TR = BALANCE.transport;
const STAGES = BALANCE.zones.constructionStages;
const MAX_VISITS = 6000;

const CODE_TRAVEL: number[] = [];
const CODE_CAP: number[] = [];
for (const k of Object.keys(TR.roads) as RoadKind[]) {
  const r = TR.roads[k];
  if (k === 'highway') continue;
  CODE_TRAVEL[r.code] = r.travel;
  CODE_CAP[r.code] = r.capacity;
}
const HIGHWAY_TRAVEL = TR.roads.highway.travel;
const HIGHWAY_CAP = TR.roads.highway.capacity;

export function roadCapacity(state: CityState, ti: number, highway: boolean): number {
  return highway ? HIGHWAY_CAP : CODE_CAP[state.transport[ti]] ?? 400;
}

interface StationNet {
  /** Job building ids within walking distance of any station in this network. */
  jobs: number[];
}

type Mode = 'bus' | 'rail' | 'subway';

export class Traffic {
  private n: number;
  private N: number;
  /** Trips per tile this month (index N + ti for highway tiles). */
  private next: Float32Array;
  private dist: Float32Array;
  private prev: Int32Array;
  private stampArr: Int32Array;
  private searchId = 0;
  private heapNodes: Int32Array;
  private heapKeys: Float32Array;
  private heapSize = 0;
  /** Road tile -> job buildings that use it as their access tile. */
  private jobsAt = new Map<number, number[]>();
  private slots = new Map<number, number>();
  private filled = new Map<number, number>();
  private nets = new Map<string, StationNet>();
  /** Building id -> nearest station network key per mode. */
  private stationOf = new Map<number, Partial<Record<Mode, string>>>();
  private commuteSum = 0;
  private commuteN = 0;
  private loadK = 1;
  riders = 0;

  constructor(private state: CityState) {
    this.n = state.n;
    this.N = state.n * state.n;
    this.next = new Float32Array(this.N * 2);
    this.dist = new Float32Array(this.N * 2);
    this.prev = new Int32Array(this.N * 2);
    this.stampArr = new Int32Array(this.N * 2);
    this.heapNodes = new Int32Array(MAX_VISITS * 5);
    this.heapKeys = new Float32Array(MAX_VISITS * 5);
  }

  /** Nearest road tile to a building footprint (within 3 tiles), or -1. */
  accessTile(b: Building): number {
    const { n } = this;
    const s = this.state;
    for (let r = 1; r <= 3; r++) {
      for (let k = -r; k < b.size + r; k++) {
        for (const [x, y] of [[b.x + k, b.y - r], [b.x + k, b.y + b.size - 1 + r], [b.x - r, b.y + k], [b.x + b.size - 1 + r, b.y + k]]) {
          if (x < 0 || y < 0 || x >= n || y >= n) continue;
          const ti = y * n + x;
          if (s.transport[ti]) return ti;
        }
      }
    }
    return -1;
  }

  /** Reset monthly counters and rebuild destination and transit lookups. */
  startMonth(): void {
    const s = this.state;
    this.next.fill(0);
    this.jobsAt.clear();
    this.slots.clear();
    this.filled.clear();
    this.commuteSum = 0;
    this.commuteN = 0;
    this.riders = 0;
    this.loadK = Math.max(0.3, 1 + cityModifiers(s).traffic);
    const jobs: Building[] = [];
    for (const b of s.buildings.values()) {
      if ((b.zone !== 'com' && b.zone !== 'ind') || b.abandoned || b.stage < STAGES) continue;
      jobs.push(b);
      this.slots.set(b.id, b.capacity * 0.97);
      const a = this.accessTile(b);
      if (a < 0) continue;
      const list = this.jobsAt.get(a);
      if (list) list.push(b.id); else this.jobsAt.set(a, [b.id]);
    }
    this.buildTransit(jobs);
  }

  private buildTransit(jobs: Building[]): void {
    const s = this.state;
    const n = this.n;
    this.nets.clear();
    this.stationOf.clear();
    // Rail and subway networks: label connected track.
    const label = (layer: Uint8Array): Int32Array => {
      const comp = new Int32Array(this.N).fill(-1);
      let id = 0;
      const q: number[] = [];
      for (let i = 0; i < this.N; i++) {
        if (!layer[i] || comp[i] >= 0) continue;
        comp[i] = id; q.length = 0; q.push(i);
        while (q.length) {
          const t = q.pop()!;
          const x = t % n, y = (t - x) / n;
          for (let d = 0; d < 4; d++) {
            const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
            if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
            const nt = ny * n + nx;
            if (layer[nt] && comp[nt] < 0) { comp[nt] = id; q.push(nt); }
          }
        }
        id++;
      }
      return comp;
    };
    const railComp = label(s.rail);
    const subComp = label(s.subway);
    const stations: { b: Building; mode: Mode; key: string; r: number }[] = [];
    for (const b of s.buildings.values()) {
      const spec = civicSpec(b);
      if (!spec) continue;
      let mode: Mode | null = null;
      let comp = -1;
      if (spec.category === 'busStop') { mode = 'bus'; comp = 0; }
      else if (spec.category === 'railStation' || spec.category === 'subwayStation') {
        mode = spec.category === 'railStation' ? 'rail' : 'subway';
        const layerComp = mode === 'rail' ? railComp : subComp;
        // Station footprint or ring touching the network.
        for (let dy = -1; dy <= b.size && comp < 0; dy++) for (let dx = -1; dx <= b.size && comp < 0; dx++) {
          const x = b.x + dx, y = b.y + dy;
          if (x < 0 || y < 0 || x >= n || y >= n) continue;
          if (layerComp[y * n + x] >= 0) comp = layerComp[y * n + x];
        }
      }
      if (!mode || comp < 0) continue;
      stations.push({ b, mode, key: `${mode}:${comp}`, r: spec.radius ?? 4 });
    }
    // Networks need at least two stations to be useful.
    const count = new Map<string, number>();
    for (const st of stations) count.set(st.key, (count.get(st.key) ?? 0) + 1);
    const near = (b: Building, st: { b: Building; r: number }) =>
      Math.abs(b.x + b.size / 2 - (st.b.x + st.b.size / 2)) + Math.abs(b.y + b.size / 2 - (st.b.y + st.b.size / 2)) <= st.r + (b.size + st.b.size) / 2;
    for (const st of stations) {
      if ((count.get(st.key) ?? 0) < 2) continue;
      let net = this.nets.get(st.key);
      if (!net) { net = { jobs: [] }; this.nets.set(st.key, net); }
      for (const j of jobs) if (near(j, st) && !net.jobs.includes(j.id)) net.jobs.push(j.id);
    }
    for (const b of s.buildings.values()) {
      if (b.zone !== 'res' || b.stage < STAGES) continue;
      const m: Partial<Record<Mode, string>> = {};
      for (const st of stations) if (this.nets.has(st.key) && !m[st.mode] && near(b, st)) m[st.mode] = st.key;
      if (m.bus || m.rail || m.subway) this.stationOf.set(b.id, m);
    }
  }

  // --------------------------------------------------------------- heap

  private push(node: number, key: number): void {
    if (this.heapSize >= this.heapNodes.length) return;
    let i = this.heapSize++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.heapKeys[p] <= key) break;
      this.heapNodes[i] = this.heapNodes[p];
      this.heapKeys[i] = this.heapKeys[p];
      i = p;
    }
    this.heapNodes[i] = node;
    this.heapKeys[i] = key;
  }

  private pop(): number {
    const top = this.heapNodes[0];
    const lastN = this.heapNodes[--this.heapSize];
    const lastK = this.heapKeys[this.heapSize];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= this.heapSize) break;
      if (c + 1 < this.heapSize && this.heapKeys[c + 1] < this.heapKeys[c]) c++;
      if (this.heapKeys[c] >= lastK) break;
      this.heapNodes[i] = this.heapNodes[c];
      this.heapKeys[i] = this.heapKeys[c];
      i = c;
    }
    this.heapNodes[i] = lastN;
    this.heapKeys[i] = lastK;
    return top;
  }

  // ------------------------------------------------------------ routing

  private stepCost(node: number): number {
    const s = this.state;
    const N = this.N;
    const highway = node >= N;
    const ti = highway ? node - N : node;
    const base = highway ? HIGHWAY_TRAVEL : CODE_TRAVEL[s.transport[ti]] ?? 1;
    const cong = s.traffic[ti] / 128; // 1 = at capacity
    return base * (1 + 1.2 * cong * cong);
  }

  /** Relax edges out of a node into the heap. */
  private expand(u: number, du: number): void {
    const s = this.state;
    const { n, N } = this;
    const highway = u >= N;
    const ti = highway ? u - N : u;
    const x = ti % n, y = (ti - x) / n;
    const relax = (v: number) => {
      const nd = du + this.stepCost(v);
      if (this.stampArr[v] === this.searchId && this.dist[v] <= nd) return;
      this.stampArr[v] = this.searchId;
      this.dist[v] = nd;
      this.prev[v] = u;
      this.push(v, nd);
    };
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const nt = ny * n + nx;
      if (highway) {
        if (s.highway[nt]) relax(N + nt);
        if (s.onramp[nt]) relax(nt);
      } else {
        if (s.transport[nt]) {
          // One-way: leave and enter only along the arrow.
          if (s.transport[ti] === 4 && s.oneway[ti] !== d) { /* blocked */ } else if (s.transport[nt] === 4 && s.oneway[nt] !== d) { /* blocked */ } else relax(nt);
        }
        if (s.onramp[ti] && s.highway[nt]) relax(N + nt);
      }
    }
    if (!highway && s.onramp[ti] && s.highway[ti]) relax(N + ti);
    if (highway && s.onramp[ti]) relax(ti);
  }

  private addPath(end: number, amount: number): void {
    let v = end;
    let guard = 0;
    while (v >= 0 && guard++ < 400) {
      this.next[v] += amount;
      if (this.prev[v] === v) break;
      v = this.prev[v];
    }
  }

  /** Route one home's workers to jobs. Returns workers who found work. */
  private routeHome(b: Building): void {
    const s = this.state;
    const workers = b.capacity * b.occupancy * BALANCE.demand.workforce;
    if (workers < 0.5) { b.commute = 0; return; }
    let left = workers;
    let costSum = 0;
    // Transit first.
    const st = this.stationOf.get(b.id);
    if (st) {
      for (const mode of ['subway', 'rail', 'bus'] as Mode[]) {
        const key = st[mode];
        if (!key) continue;
        const net = this.nets.get(key)!;
        let want = workers * TR.transitShare[mode] * Math.min(1, (s.budget.funding.transit ?? 100) / 100);
        for (const jid of net.jobs) {
          if (want <= 0.5) break;
          const free = this.slots.get(jid) ?? 0;
          if (free <= 0) continue;
          const take = Math.min(free, want);
          this.slots.set(jid, free - take);
          this.filled.set(jid, (this.filled.get(jid) ?? 0) + take);
          want -= take;
          left -= take;
          this.riders += take;
          costSum += take * (mode === 'bus' ? 22 : 14);
        }
      }
    }
    const access = this.accessTile(b);
    if (access >= 0 && left > 0.5) {
      this.searchId++;
      this.heapSize = 0;
      this.stampArr[access] = this.searchId;
      this.dist[access] = 0;
      this.prev[access] = access;
      this.push(access, 0);
      let visits = 0;
      const busShare = st?.bus ? TR.transitShare.bus : 0;
      const load = (1 - busShare + busShare * TR.busLoad) * this.loadK;
      while (this.heapSize > 0 && left > 0.5 && visits++ < MAX_VISITS) {
        const u = this.pop();
        const du = this.dist[u];
        if (du > TR.maxCommute) break;
        if (u < this.N) {
          const here = this.jobsAt.get(u);
          if (here) {
            for (const jid of here) {
              const free = this.slots.get(jid) ?? 0;
              if (free <= 0) continue;
              const take = Math.min(free, left);
              this.slots.set(jid, free - take);
              this.filled.set(jid, (this.filled.get(jid) ?? 0) + take);
              left -= take;
              costSum += take * (this.dist[u] + 3);
              this.addPath(u, take * load);
              if (left <= 0.5) break;
            }
          }
        }
        this.expand(u, du);
      }
    }
    const assigned = workers - Math.max(0, left);
    b.commute = assigned < workers * 0.5 ? 255 : Math.min(254, Math.round(costSum / Math.max(1, assigned)));
    if (b.commute < 255) { this.commuteSum += b.commute; this.commuteN++; }
  }

  /**
   * Run one month of commuting: every home sends its workers out, then congestion, worker
   * shares and stats are published. Done in one batch at month end so the result depends only
   * on the saved city (a loaded game continues exactly like an unsaved one).
   */
  runMonth(): { traffic: number; commute: number; riders: number } {
    this.startMonth();
    for (const b of this.state.buildings.values()) {
      if (b.zone !== 'res' || b.abandoned || b.stage < STAGES) continue;
      this.routeHome(b);
    }
    return this.endMonth();
  }

  /** Publish congestion, worker shares and stats. */
  private endMonth(): { traffic: number; commute: number; riders: number } {
    const s = this.state;
    const { N } = this;
    let sum = 0, cnt = 0;
    for (let ti = 0; ti < N; ti++) {
      const road = s.transport[ti] !== 0, hw = s.highway[ti] !== 0;
      if (!road && !hw) { s.traffic[ti] = 0; continue; }
      let ratio = 0;
      if (road) ratio = Math.max(ratio, this.next[ti] / roadCapacity(s, ti, false));
      if (hw) ratio = Math.max(ratio, this.next[N + ti] / HIGHWAY_CAP);
      const v = Math.min(255, Math.round(ratio * 128));
      s.traffic[ti] = Math.round(s.traffic[ti] * 0.4 + v * 0.6);
      if (s.traffic[ti] > 4) { sum += s.traffic[ti]; cnt++; }
    }
    for (const b of s.buildings.values()) {
      if ((b.zone !== 'com' && b.zone !== 'ind') || b.stage < STAGES || !this.slots.has(b.id)) continue;
      const f = this.filled.get(b.id) ?? 0;
      b.workers = Math.min(1, f / Math.max(1, b.capacity * 0.97));
    }
    return { traffic: cnt ? Math.round(sum / cnt) : 0, commute: this.commuteN ? Math.round(this.commuteSum / this.commuteN) : 0, riders: Math.round(this.riders) };
  }
}
