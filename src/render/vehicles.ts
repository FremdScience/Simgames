/**
 * Moving vehicles (render only): cars, trucks and buses wander the road network in
 * numbers that follow the simulated congestion, and trains run on rail lines that have
 * a station. They never affect the simulation, so they can be random and frame-rate based.
 */
import { Container, Sprite } from 'pixi.js';
import { DIR_DX, DIR_DY, METERS_PER_TILE, STEP_H, Z_PX_PER_UNIT, dirToView } from '../shared/geom';
import { isWaterTile } from '../shared/terrain';
import type { CityView } from './cityView';
import { CAR_COLORS, HIGHWAY_DECK_M } from './foundry/network';
import type { SpriteStore } from './spriteStore';
import type { WorldRenderer } from './world';

const MAX_CARS = 260;
const MAX_TRAINS = 8;
const DECK_PX = (HIGHWAY_DECK_M / METERS_PER_TILE) * Z_PX_PER_UNIT;

interface Mover {
  /** Recent tiles (world index), oldest first; the head moves from path[len-2] to path[len-1]. */
  path: number[];
  t: number;
  speed: number; // tiles per second
  net: 'road' | 'highway' | 'rail';
  kinds: number[]; // vehicle kind per car (trains have several)
  color: number;
  sprites: Sprite[];
  life: number;
}

export class Vehicles {
  private movers: Mover[] = [];
  private targetCars = 0;
  private retarget = 0;
  private trainsWanted = 0;

  constructor(private view: CityView, private world: WorldRenderer, private store: SpriteStore) {
    world.vehicleLayer.sortableChildren = true;
    world.vehicleTopLayer.sortableChildren = true;
  }

  /** Advance and draw. simSpeed: game days per second (0 = paused). */
  update(dtMs: number, simSpeed: number): void {
    const dt = Math.min(0.1, dtMs / 1000);
    this.retarget -= dt;
    if (this.retarget <= 0) { this.recount(); this.retarget = 2; }
    const moving = simSpeed > 0;
    // Spawn a few per frame toward the target counts.
    if (moving) {
      const cars = this.movers.filter((m) => m.net !== 'rail').length;
      for (let i = 0; i < 3 && cars + i < this.targetCars; i++) this.spawnCar();
      const trains = this.movers.length - cars;
      if (trains < this.trainsWanted) this.spawnTrain();
    }
    const pace = moving ? Math.min(2.2, 0.6 + simSpeed / 6) : 0;
    for (let i = this.movers.length - 1; i >= 0; i--) {
      const m = this.movers[i];
      if (pace > 0) {
        m.t += m.speed * pace * dt;
        m.life -= dt * pace;
        while (m.t >= 1) {
          m.t -= 1;
          const next = this.nextTile(m);
          if (next < 0 || (m.net !== 'rail' && m.life <= 0)) { this.kill(i); break; }
          m.path.push(next);
          if (m.path.length > 8) m.path.shift();
        }
        if (!this.movers[i] || this.movers[i] !== m) continue;
      }
      this.draw(m);
    }
  }

  clear(): void {
    for (let i = this.movers.length - 1; i >= 0; i--) this.kill(i);
  }

  private recount(): void {
    const m = this.view;
    const N = m.n * m.n;
    let roads = 0, load = 0, rail = 0, stations = 0;
    for (let i = 0; i < N; i++) {
      if (m.transport[i] || m.highway[i]) { roads++; load += m.traffic[i]; }
      if (m.rail[i]) rail++;
    }
    for (const b of m.buildings.values()) if (b.kind === 'rail-station' || b.kind === 'freight-yard') stations++;
    this.targetCars = Math.min(MAX_CARS, Math.round(roads * 0.02 + (load / 128) * 0.5));
    this.trainsWanted = stations > 0 ? Math.min(MAX_TRAINS, Math.max(1, Math.floor(rail / 60))) : 0;
    // Remove vehicles stranded by bulldozing.
    for (let i = this.movers.length - 1; i >= 0; i--) {
      const mv = this.movers[i];
      const head = mv.path[mv.path.length - 1];
      if (!this.onNet(mv.net, head)) this.kill(i);
    }
  }

  private onNet(net: Mover['net'], ti: number): boolean {
    const m = this.view;
    return net === 'road' ? m.transport[ti] !== 0 : net === 'highway' ? m.highway[ti] !== 0 : m.rail[ti] !== 0;
  }

  /** Random road tile, weighted toward congested ones. */
  private pickTile(net: Mover['net']): number {
    const m = this.view;
    const N = m.n * m.n;
    for (let tries = 0; tries < 200; tries++) {
      const ti = Math.floor(Math.random() * N);
      if (!this.onNet(net, ti)) continue;
      if (net === 'rail' || Math.random() * 160 < 24 + m.traffic[ti]) return ti;
    }
    return -1;
  }

  private neighbors(net: Mover['net'], ti: number): number[] {
    const m = this.view;
    const n = m.n;
    const x = ti % n, y = (ti - x) / n;
    const out: number[] = [];
    for (let d = 0; d < 4; d++) {
      const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const nt = ny * n + nx;
      if (!this.onNet(net, nt)) continue;
      if (net === 'road') {
        // Respect one-way arrows.
        if (m.transport[ti] === 4 && m.oneway[ti] !== d) continue;
        if (m.transport[nt] === 4 && m.oneway[nt] !== d) continue;
      }
      out.push(nt);
    }
    return out;
  }

  private nextTile(mv: Mover): number {
    const head = mv.path[mv.path.length - 1];
    const prev = mv.path.length > 1 ? mv.path[mv.path.length - 2] : -1;
    if (!this.onNet(mv.net, head)) return -1;
    const opts = this.neighbors(mv.net, head);
    const forward = opts.filter((t) => t !== prev);
    if (forward.length) {
      // Prefer going straight.
      const n = this.view.n;
      if (prev >= 0) {
        const straight = head + (head - prev);
        if (forward.includes(straight) && Math.random() < 0.7) return straight;
      }
      void n;
      return forward[Math.floor(Math.random() * forward.length)];
    }
    return mv.net === 'rail' && prev >= 0 ? prev : opts.length && mv.net !== 'road' ? opts[0] : -1;
  }

  private spawnCar(): void {
    const highway = Math.random() < 0.25 && this.anyHighway();
    const net: Mover['net'] = highway ? 'highway' : 'road';
    const ti = this.pickTile(net);
    if (ti < 0) return;
    const opts = this.neighbors(net, ti);
    if (!opts.length) return;
    const r = Math.random();
    const kind = r < 0.08 ? 2 : r < 0.12 ? 1 : 0;
    this.movers.push({
      path: [ti, opts[Math.floor(Math.random() * opts.length)]],
      t: Math.random(),
      speed: (highway ? 2.2 : 1.1) * (kind === 0 ? 1 : 0.75) * (0.8 + Math.random() * 0.4),
      net, kinds: [kind], color: Math.floor(Math.random() * CAR_COLORS.length), sprites: [],
      life: 20 + Math.random() * 40,
    });
  }

  private hwCache = { at: -1, any: false };
  private anyHighway(): boolean {
    const now = Math.floor(performance.now() / 2000);
    if (this.hwCache.at !== now) {
      this.hwCache.at = now;
      this.hwCache.any = this.view.highway.some((v) => v !== 0);
    }
    return this.hwCache.any;
  }

  private spawnTrain(): void {
    const ti = this.pickTile('rail');
    if (ti < 0) return;
    const opts = this.neighbors('rail', ti);
    if (!opts.length) return;
    const cars = 2 + Math.floor(Math.random() * 3);
    this.movers.push({
      path: [ti, opts[0]], t: 0, speed: 1.6, net: 'rail',
      kinds: [3, ...Array.from({ length: cars }, () => (Math.random() < 0.5 ? 4 : 5))],
      color: 0, sprites: [], life: Infinity,
    });
  }

  private kill(i: number): void {
    for (const s of this.movers[i].sprites) s.destroy();
    this.movers.splice(i, 1);
  }

  /** Screen position of a point `back` tiles behind the head along the mover's path. */
  private pointAt(mv: Mover, back: number): { x: number; y: number; axisU: boolean; dir: number; top: boolean } | null {
    const m = this.view;
    const n = m.n;
    const p = mv.path;
    let pos = p.length - 2 + mv.t - back; // segment index + fraction
    if (pos < 0) pos = 0;
    const i = Math.min(p.length - 2, Math.floor(pos));
    const f = pos - i;
    const a = p[i], b = p[i + 1];
    const ax = a % n, ay = (a - ax) / n, bx = b % n, by = (b - bx) / n;
    let d = 0;
    for (let k = 0; k < 4; k++) if (ax + DIR_DX[k] === bx && ay + DIR_DY[k] === by) d = k;
    const vd = dirToView(d, this.world.rot);
    const lift = (ti: number, tx: number, ty: number) => {
      if (mv.net === 'highway') return DECK_PX;
      if (isWaterTile(m, tx, ty)) return STEP_H;
      void ti;
      return 0;
    };
    const [x0, y0] = this.world.tileCenter(ax, ay, lift(a, ax, ay));
    const [x1, y1] = this.world.tileCenter(bx, by, lift(b, bx, by));
    // Drive on the right: offset perpendicular to travel.
    const lane = mv.net === 'rail' ? 0 : mv.net === 'highway' ? 0.2 : 0.14;
    const off = [[lane, 0], [0, lane], [-lane, 0], [0, -lane]][vd]; // view (du, dv) to the right of travel
    const ox = (off[0] - off[1]) * 32, oy = (off[0] + off[1]) * 16;
    const top = mv.net === 'highway' || isWaterTile(m, ax, ay) || isWaterTile(m, bx, by);
    return { x: x0 + (x1 - x0) * f + ox, y: y0 + (y1 - y0) * f + oy, axisU: vd === 1 || vd === 3, dir: vd, top };
  }

  private draw(mv: Mover): void {
    const res = this.store.objRes;
    const spacing = 0.95;
    for (let c = 0; c < mv.kinds.length; c++) {
      const pt = this.pointAt(mv, c * spacing);
      let sp = mv.sprites[c];
      if (!pt) { if (sp) sp.visible = false; continue; }
      const key = `veh|${mv.kinds[c]}|${mv.color + c}|${pt.axisU ? 1 : 2}`;
      const e = this.store.request(key, res);
      if (!e) { if (sp) sp.visible = false; continue; }
      if (!sp) { sp = new Sprite(e.texture); mv.sprites[c] = sp; }
      const layer: Container = pt.top ? this.world.vehicleTopLayer : this.world.vehicleLayer;
      if (sp.parent !== layer) layer.addChild(sp);
      if (sp.texture !== e.texture) sp.texture = e.texture;
      const k = 1 / e.res;
      sp.scale.set(k);
      sp.visible = true;
      sp.position.set(pt.x - e.ox * k, pt.y - 16 - e.oy * k);
      sp.zIndex = pt.y;
    }
  }
}
