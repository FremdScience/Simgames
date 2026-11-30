/**
 * Disaster effects (render only, Phase 5): flames and smoke on burning tiles, flood water,
 * and the moving disasters (tornado, UFO, rioting crowd) and dispatched emergency units,
 * drawn from the latest HUD stats. Rubble is static and drawn by the WorldRenderer.
 * Everything here is cosmetic and frame-rate based; it never affects the simulation.
 */
import { Sprite, Texture } from 'pixi.js';
import { cornerToView, isoX, isoY } from '../shared/geom';
import { hash2 } from '../shared/rng';
import { tileCorners } from '../shared/terrain';
import type { DisasterState } from '../shared/types';
import type { CityView } from './cityView';
import type { SpriteStore } from './spriteStore';
import type { WorldRenderer } from './world';
import { FX_FRAMES } from './fxFrames';


const FPS = 8;
const SCAN_MS = 350;

interface FireSprites { flame: Sprite; smoke: Sprite | null; phase: number }
interface MoverSprites { sprites: Sprite[]; x: number; y: number; kind: string }

export class DisasterFx {
  private fires = new Map<number, FireSprites>();
  private movers = new Map<number, MoverSprites>();
  private units = new Map<number, Sprite>();
  private clock = 0;
  private scanTimer = SCAN_MS;
  private floodSig = -1;

  constructor(private view: CityView, private world: WorldRenderer, private store: SpriteStore) {
    world.fxLayer.sortableChildren = true;
  }

  /** Advance animations and sync with the simulation's disaster state. */
  update(dtMs: number, state: DisasterState | undefined, simRunning: boolean): void {
    if (simRunning) this.clock += dtMs;
    this.scanTimer += dtMs;
    if (this.scanTimer >= SCAN_MS) {
      this.scanTimer = 0;
      this.scanFires();
      this.scanFlood();
    }
    const frame = Math.floor((this.clock / 1000) * FPS);
    for (const [ti, f] of this.fires) this.drawFire(ti, f, frame);
    this.syncMovers(state, dtMs, frame);
    this.syncUnits(state, frame);
  }

  /** Rebuild every sprite position (after a rotation). */
  rebuild(): void {
    this.clear();
    this.floodSig = -1;
    this.scanTimer = SCAN_MS;
  }

  clear(): void {
    for (const f of this.fires.values()) { f.flame.destroy(); f.smoke?.destroy(); }
    this.fires.clear();
    for (const m of this.movers.values()) for (const s of m.sprites) s.destroy();
    this.movers.clear();
    for (const s of this.units.values()) s.destroy();
    this.units.clear();
    this.world.floodLayer.clear();
  }

  // ------------------------------------------------------------------ fire

  private scanFires(): void {
    const fire = this.view.fire;
    const seen = new Set<number>();
    for (let i = 0; i < fire.length; i++) {
      if (!fire[i]) continue;
      seen.add(i);
      if (this.fires.has(i)) continue;
      const x = i % this.view.n, y = (i - x) / this.view.n;
      const h = hash2(x, y, 913);
      const flame = new Sprite();
      flame.visible = false;
      this.world.fxLayer.addChild(flame);
      let smoke: Sprite | null = null;
      // A smoke plume on about a third of burning tiles keeps big fires readable.
      if (h % 3 === 0) {
        smoke = new Sprite();
        smoke.visible = false;
        this.world.fxLayer.addChild(smoke);
      }
      this.fires.set(i, { flame, smoke, phase: h % 16 });
    }
    for (const [i, f] of this.fires) {
      if (seen.has(i)) continue;
      f.flame.destroy();
      f.smoke?.destroy();
      this.fires.delete(i);
    }
  }

  private drawFire(ti: number, f: FireSprites, frame: number): void {
    const days = this.view.fire[ti];
    const intensity = days < 3 ? 1 : days < 8 ? 2 : 3;
    const x = ti % this.view.n, y = (ti - x) / this.view.n;
    this.place(f.flame, `fx|flames|${intensity}|${(frame + f.phase) % FX_FRAMES.flames}`, x, y, 0.6);
    if (f.smoke) this.place(f.smoke, `fx|smoke|${(Math.floor(frame / 2) + f.phase) % FX_FRAMES.smoke}`, x, y, 0.7);
  }

  // ----------------------------------------------------------------- flood

  private scanFlood(): void {
    const flood = this.view.flood;
    let sig = 0;
    for (let i = 0; i < flood.length; i++) if (flood[i]) sig = (sig * 31 + i * 7 + flood[i]) | 0;
    if (sig === this.floodSig) return;
    this.floodSig = sig;
    const g = this.world.floodLayer;
    g.clear();
    const n = this.view.n;
    for (let i = 0; i < flood.length; i++) {
      const d = flood[i];
      if (!d) continue;
      const x = i % n, y = (i - x) / n;
      // Murky floodwater, thinning out as it recedes.
      const alpha = 0.35 + 0.35 * Math.min(1, d / 8);
      g.poly(this.world.tilePoly(x, y)).fill({ color: 0x5a7f96, alpha });
    }
  }

  // ---------------------------------------------------------------- movers

  private syncMovers(state: DisasterState | undefined, dtMs: number, frame: number): void {
    const live = new Set<number>();
    for (const d of state?.active ?? []) {
      if (d.kind !== 'tornado' && d.kind !== 'ufo' && d.kind !== 'riot') continue;
      live.add(d.id);
      let m = this.movers.get(d.id);
      if (!m) {
        const count = d.kind === 'riot' ? 3 : 1;
        const sprites = Array.from({ length: count }, () => {
          const s = new Sprite();
          s.visible = false;
          this.world.fxLayer.addChild(s);
          return s;
        });
        m = { sprites, x: d.x, y: d.y, kind: d.kind };
        this.movers.set(d.id, m);
      }
      // Glide toward the simulated position (it moves in daily steps).
      const k = Math.min(1, dtMs / 250);
      m.x += (d.x - m.x) * k;
      m.y += (d.y - m.y) * k;
      if (d.kind === 'riot') {
        const offs = [[0, 0], [1.1, 0.4], [-0.5, 1.0]];
        m.sprites.forEach((s, j) => this.placeAt(s, `fx|crowd|${(frame + j * 2) % FX_FRAMES.crowd}`, m!.x + offs[j][0], m!.y + offs[j][1], 0.8));
      } else if (d.kind === 'tornado') {
        this.placeAt(m.sprites[0], `fx|tornado|${frame % FX_FRAMES.tornado}`, m.x, m.y, 0.9);
      } else {
        this.placeAt(m.sprites[0], `fx|ufo|${Math.floor(frame / 2) % FX_FRAMES.ufo}`, m.x, m.y, 0.9);
      }
    }
    for (const [id, m] of this.movers) {
      if (live.has(id)) continue;
      for (const s of m.sprites) s.destroy();
      this.movers.delete(id);
    }
  }

  private syncUnits(state: DisasterState | undefined, frame: number): void {
    const live = new Set<number>();
    for (const u of state?.units ?? []) {
      live.add(u.id);
      let s = this.units.get(u.id);
      if (!s) {
        s = new Sprite();
        s.visible = false;
        this.world.fxLayer.addChild(s);
        this.units.set(u.id, s);
      }
      // Lights flash about three times a second.
      this.place(s, `fx|unit|${u.kind}|${Math.floor(frame / 3) % FX_FRAMES.unit}`, u.x, u.y, 0.85);
    }
    for (const [id, s] of this.units) {
      if (live.has(id)) continue;
      s.destroy();
      this.units.delete(id);
    }
  }

  // --------------------------------------------------------------- helpers

  /** Put a 1-tile effect sprite on world tile (x, y). */
  private place(s: Sprite, key: string, x: number, y: number, zBias: number): void {
    this.placeAt(s, key, x + 0.5, y + 0.5, zBias);
  }

  /** Put a 1-tile effect sprite centered on world point (px, py) in tile units. */
  private placeAt(s: Sprite, key: string, px: number, py: number, zBias: number): void {
    const res = this.store.objRes;
    const e = this.store.get(key, res) ?? this.store.request(key, res, undefined, 1);
    if (!e) { if (s.texture === Texture.EMPTY) s.visible = false; return; } // keep the last frame until the next is painted
    const m = this.view;
    const n = m.n;
    const r = this.world.rot;
    const [pu, pv] = cornerToView(px, py, r, n);
    const tx = Math.max(0, Math.min(n - 1, Math.floor(px))), ty = Math.max(0, Math.min(n - 1, Math.floor(py)));
    const c = tileCorners(m, tx, ty);
    const h = Math.max(m.waterLevel, Math.min(c[0], c[1], c[2], c[3]));
    const u = pu - 0.5, v = pv - 0.5;
    if (s.texture !== e.texture) s.texture = e.texture;
    const k = 1 / e.res;
    s.scale.set(k);
    s.position.set(isoX(u, v) - e.ox * k, isoY(u, v, h) - e.oy * k);
    s.zIndex = (u + v) * 2 + zBias;
    s.visible = true;
  }
}

