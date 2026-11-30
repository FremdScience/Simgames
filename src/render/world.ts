/**
 * WorldRenderer: turns the CityView into Pixi sprites.
 *
 * Layers (bottom to top): map-edge skirt, ground chunks (terrain, water, road decals),
 * object chunks (foundations, trees, building strips), overlay (tool previews).
 * Terrain never occludes terrain behind it (slopes are gentler than the view angle),
 * so ground can be drawn in a separate pass. Objects are depth-sorted by view row
 * (u+v); multi-tile buildings are sliced into 32px vertical strips, each sorted with
 * the frontmost footprint tile in its column, which makes ordering exact.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import { BALANCE } from '../config/balance';
import { HALF_H, HALF_W, STEP_H, isoX, isoY, tileToView, viewToCorner } from '../shared/geom';
import { hash2 } from '../shared/rng';
import { cornerIndex, isWaterTile, tileCorners } from '../shared/terrain';
import { DIR_DX, DIR_DY, dirFromView, dirToView } from '../shared/geom';
import type { DataMapKind } from '../shared/protocol';
import type { Building, Rotation } from '../shared/types';
import type { AtlasEntry } from './atlas';
import type { CityView } from './cityView';
import { SKIRT_BANDS } from './foundry/ground';
import { variantIndex } from './foundry/buildings';
import { TREE_VARIANTS } from './foundry/trees';
import type { SpriteStore } from './spriteStore';
import {
  isHalfWater, layerViewMask, roadViewMask, terrainMatFor, terrainVariant, viewLowMask, viewSlope,
  waterDepth, waterNoFoamMask,
} from './tileStyle';
import { dataMapColor } from './overlays';

const C = 16; // chunk size in tiles
const STAGES = BALANCE.zones.constructionStages;
const ABANDONED_TINT = 0x9a8c7c;
const GROUND_RES_LEVELS = [0.25, 0.5, 1, 2];
const OBJ_MARGIN_TOP = 1400;

type GroundKind = 'terrain' | 'water' | 'decal';

export class WorldRenderer {
  readonly root = new Container();
  readonly overlay = new Container();
  private iconLayer = new Container();
  private bolts = new Map<number, Sprite>();
  private drops = new Map<number, Sprite>();
  /** Underground view: pipes, subway tunnels and water coverage drawn over dimmed ground. */
  private underLayer = new Graphics();
  private dataLayer = new Graphics();
  /** Moving vehicles: ground level (under buildings) and elevated (highways, bridges). */
  readonly vehicleLayer = new Container();
  readonly vehicleTopLayer = new Container();
  /** Disasters: flood water on the ground, effects (flames, smoke, movers, units) over everything. */
  readonly floodLayer = new Graphics();
  readonly fxLayer = new Container();
  underground = false;
  private dataMap: { kind: DataMapKind; values: Uint8Array } | null = null;
  private blink = 0;
  private skirt = new Graphics();
  private groundLayer = new Container();
  private objectLayer = new Container();
  private chunkGround: Container[] = [];
  private chunkObj: Container[] = [];
  private nc = 0;
  private rotation: Rotation = 0;
  private terrainS: (Sprite | null)[] = [];
  private waterS: (Sprite | null)[] = [];
  private decalS: (Sprite | null)[] = [];
  private treeS: (Sprite | null)[] = [];
  private lineS: (Sprite | null)[] = [];
  private bridgeS: (Sprite | null)[] = [];
  private hwS: (Sprite | null)[] = [];
  private rampS: (Sprite | null)[] = [];
  private rubbleS: (Sprite | null)[] = [];
  private bSprites = new Map<number, Sprite[]>();
  private waiting = new Map<string, Set<number>>();
  private waitingB = new Map<string, Set<number>>();
  groundRes = 1;
  private targetGroundRes = 1;
  maxGroundRes = 2;

  constructor(private view: CityView, private store: SpriteStore) {
    this.root.addChild(this.skirt, this.groundLayer, this.floodLayer, this.vehicleLayer, this.objectLayer, this.vehicleTopLayer, this.fxLayer, this.dataLayer, this.underLayer, this.iconLayer, this.overlay);
  }

  get n(): number {
    return this.view.n;
  }

  /** Rebuild everything for a rotation (also used on first load). */
  build(rotation: Rotation): void {
    this.rotation = rotation;
    const n = this.n;
    for (const c of this.chunkGround) c.destroy({ children: true });
    for (const c of this.chunkObj) c.destroy({ children: true });
    this.chunkGround = [];
    this.chunkObj = [];
    this.bSprites.clear();
    for (const b of this.bolts.values()) b.destroy();
    this.bolts.clear();
    for (const b of this.drops.values()) b.destroy();
    this.drops.clear();
    this.waiting.clear();
    this.waitingB.clear();
    this.refreshQueue = [];
    this.nc = Math.ceil(n / C);
    const total = this.nc * this.nc;
    for (let i = 0; i < total; i++) {
      const g = new Container({ isRenderGroup: true });
      g.sortableChildren = true;
      const o = new Container({ isRenderGroup: true });
      o.sortableChildren = true;
      this.chunkGround.push(g);
      this.chunkObj.push(o);
    }
    // Ground order doesn't matter; object chunks must be added back-to-front.
    for (const g of this.chunkGround) this.groundLayer.addChild(g);
    const order = Array.from({ length: total }, (_, i) => i).sort((a, b) => {
      const sa = (a % this.nc) + Math.floor(a / this.nc), sb = (b % this.nc) + Math.floor(b / this.nc);
      return sa - sb || a - b;
    });
    for (const i of order) this.objectLayer.addChild(this.chunkObj[i]);
    this.terrainS = new Array(n * n).fill(null);
    this.waterS = new Array(n * n).fill(null);
    this.decalS = new Array(n * n).fill(null);
    this.treeS = new Array(n * n).fill(null);
    this.lineS = new Array(n * n).fill(null);
    this.bridgeS = new Array(n * n).fill(null);
    this.hwS = new Array(n * n).fill(null);
    this.rampS = new Array(n * n).fill(null);
    this.rubbleS = new Array(n * n).fill(null);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) this.updateTile(x, y);
    for (const b of this.view.buildings.values()) this.addBuilding(b);
    this.drawSkirt();
    this.drawUnderground();
    this.drawDataMap();
  }

  get rot(): Rotation {
    return this.rotation;
  }

  private chunkIndex(u: number, v: number): number {
    return Math.floor(v / C) * this.nc + Math.floor(u / C);
  }

  // ------------------------------------------------------------- textures

  /** Ground entry at the active resolution, or any other resolution as a fallback. */
  private groundEntry(key: string, worldTile: number): AtlasEntry | undefined {
    const res = this.groundRes;
    const e = this.fetch(this.waiting, key, res, worldTile, 1);
    if (e) return e;
    for (const r of GROUND_RES_LEVELS) {
      const alt = this.store.get(key, r);
      if (alt) return alt;
    }
    return undefined;
  }

  /** Get a sprite entry, or register `waiter` to be refreshed when it is generated. */
  private fetch(map: Map<string, Set<number>>, key: string, res: number, waiter: number, priority = 0): AtlasEntry | undefined {
    const e = this.store.get(key, res);
    if (e) return e;
    const id = `${key}@${res}`;
    if (!map.has(id)) this.store.request(key, res, () => this.onReady(key, res), priority);
    this.addWaiting(map, id, waiter);
    return undefined;
  }

  private addWaiting(map: Map<string, Set<number>>, id: string, v: number): void {
    let s = map.get(id);
    if (!s) { s = new Set(); map.set(id, s); }
    s.add(v);
  }

  private onReady(key: string, res: number): void {
    const id = `${key}@${res}`;
    const tiles = this.waiting.get(id);
    if (tiles) {
      this.waiting.delete(id);
      const n = this.n;
      for (const ti of tiles) this.updateTile(ti % n, Math.floor(ti / n));
    }
    const bs = this.waitingB.get(id);
    if (bs) {
      this.waitingB.delete(id);
      for (const bid of bs) {
        const b = this.view.buildings.get(bid);
        if (b) { this.removeBuilding(b); this.addBuilding(b); }
      }
    }
  }

  private placeSprite(arr: (Sprite | null)[], vi: number, e: AtlasEntry | undefined, parent: Container, x: number, y: number, z: number): Sprite | null {
    let s = arr[vi];
    if (!e) {
      if (s) s.visible = false;
      return s;
    }
    if (!s) {
      s = new Sprite(e.texture);
      arr[vi] = s;
      parent.addChild(s);
    } else if (s.texture !== e.texture) {
      s.texture = e.texture;
    }
    if (s.parent !== parent) parent.addChild(s);
    s.visible = true;
    const k = 1 / e.res;
    s.scale.set(k);
    s.position.set(x - e.ox * k, y - e.oy * k);
    s.zIndex = z;
    return s;
  }

  private hide(arr: (Sprite | null)[], vi: number): void {
    const s = arr[vi];
    if (s) { s.destroy(); arr[vi] = null; }
  }

  // ---------------------------------------------------------------- tiles

  groundKeys(x: number, y: number): { kind: GroundKind; key: string }[] {
    const m = this.view;
    const r = this.rotation;
    const out: { kind: GroundKind; key: string }[] = [];
    const water = isWaterTile(m, x, y);
    const { bits } = viewSlope(m, x, y, r);
    if (water) {
      const lm = viewLowMask(m, x, y, r);
      if (isHalfWater(lm)) out.push({ kind: 'terrain', key: `t|${bits}|sand|${terrainVariant(x, y)}` });
      out.push({ kind: 'water', key: `w|${lm}|${waterNoFoamMask(m, x, y, r)}` });
    } else {
      out.push({ kind: 'terrain', key: `t|${bits}|${terrainMatFor(m, x, y)}|${terrainVariant(x, y)}` });
      const ti = y * m.n + x;
      if (m.transport[ti]) {
        const code = m.transport[ti];
        const arrow = code === 4 ? dirToView(m.oneway[ti], r) : -1;
        let rail = 0;
        if (m.rail[ti]) rail = (layerViewMask(m.rail, m, x, y, r) & 0b1010) !== 0 ? 1 : 2;
        out.push({ kind: 'decal', key: `r|${roadViewMask(m, x, y, r)}|${bits}|${code}|${arrow}|${rail}` });
      } else if (m.rail[ti]) out.push({ kind: 'decal', key: `rl|${layerViewMask(m.rail, m, x, y, r)}|${bits}` });
      else if (m.zones[ti] && !m.bldg[ti]) out.push({ kind: 'decal', key: `z|${m.zones[ti]}|${bits}` });
    }
    return out;
  }

  /** Recompute all sprites for world tile (x, y). */
  updateTile(x: number, y: number): void {
    const m = this.view;
    const n = m.n;
    const r = this.rotation;
    const [u, v] = tileToView(x, y, r, n);
    const vi = v * n + u;
    const ti = y * n + x;
    const ci = this.chunkIndex(u, v);
    const g = this.chunkGround[ci];
    const { min } = viewSlope(m, x, y, r);
    const sx = isoX(u, v);
    const keys = this.groundKeys(x, y);
    let hasTerrain = false, hasWater = false, hasDecal = false;
    for (const { kind, key } of keys) {
      const e = this.groundEntry(key, ti);
      if (kind === 'terrain') {
        hasTerrain = true;
        this.placeSprite(this.terrainS, vi, e, g, sx, isoY(u, v, min), (u + v) * 4);
      } else if (kind === 'water') {
        hasWater = true;
        const s = this.placeSprite(this.waterS, vi, e, g, sx, isoY(u, v, m.waterLevel), (u + v) * 4 + 1);
        if (s) {
          const d = waterDepth(m, x, y);
          const k = d <= 1 ? 1 : Math.max(0.62, 1 - (d - 1) * 0.08);
          s.tint = ((255 * k) << 16) | ((255 * (k * 0.5 + 0.5)) << 8) | 255;
        }
      } else {
        hasDecal = true;
        this.placeSprite(this.decalS, vi, e, g, sx, isoY(u, v, min), (u + v) * 4 + 2);
      }
    }
    if (!hasTerrain) this.hide(this.terrainS, vi);
    if (!hasWater) this.hide(this.waterS, vi);
    if (!hasDecal) this.hide(this.decalS, vi);
    this.updateTree(x, y, u, v, vi, min);
    this.updateRubble(x, y, u, v, vi, min);
    this.updateLine(x, y, u, v, vi, min);
    this.updateNetworkObjects(x, y, u, v, vi, min);
  }

  /** Bridges over water, elevated highways and on-ramps. */
  private updateNetworkObjects(x: number, y: number, u: number, v: number, vi: number, min: number): void {
    const m = this.view;
    const n = m.n;
    const r = this.rotation;
    const ti = y * n + x;
    const chunk = this.chunkObj[this.chunkIndex(u, v)];
    const water = isWaterTile(m, x, y);
    // Bridge deck.
    if (water && (m.transport[ti] || m.rail[ti])) {
      const layer = m.transport[ti] ? m.transport : m.rail;
      const axis = (layerViewMask(layer, m, x, y, r) & 0b1010) !== 0 ? 1 : 2;
      const key = `bd|${m.transport[ti] || 9}|${axis}`;
      const e = this.fetch(this.waiting, key, this.store.objRes, ti);
      this.placeSprite(this.bridgeS, vi, e, chunk, isoX(u, v), isoY(u, v, m.waterLevel), (u + v) * 8 + 1);
    } else this.hide(this.bridgeS, vi);
    // Elevated highway.
    if (m.highway[ti]) {
      const mask = layerViewMask(m.highway, m, x, y, r);
      const bits = water ? 0 : viewSlope(m, x, y, r).bits;
      const base = water ? m.waterLevel : min;
      const pillar = !m.transport[ti] && !m.rail[ti];
      const e = this.fetch(this.waiting, `hw|${mask}|${bits}|${pillar ? 1 : 0}`, this.store.objRes, ti);
      this.placeSprite(this.hwS, vi, e, chunk, isoX(u, v), isoY(u, v, base), (u + v) * 8 + 3);
    } else this.hide(this.hwS, vi);
    // On-ramp: climbs toward a neighboring highway tile.
    let rampDir = -1;
    if (m.onramp[ti] && m.transport[ti]) {
      for (let vd = 0; vd < 4 && rampDir < 0; vd++) {
        const d = dirFromView(vd, r);
        const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
        if (nx >= 0 && ny >= 0 && nx < n && ny < n && m.highway[ny * n + nx]) rampDir = vd;
      }
    }
    if (rampDir >= 0) {
      const { bits } = viewSlope(m, x, y, r);
      const e = this.fetch(this.waiting, `or|${rampDir}|${bits}`, this.store.objRes, ti);
      this.placeSprite(this.rampS, vi, e, chunk, isoX(u, v), isoY(u, v, min), (u + v) * 8 + 2);
    } else this.hide(this.rampS, vi);
  }

  /** Power line pylon + wires toward neighboring lines and plants. */
  private updateLine(x: number, y: number, u: number, v: number, vi: number, min: number): void {
    const m = this.view;
    const n = m.n;
    const ti = y * n + x;
    if (!m.power[ti]) { this.hide(this.lineS, vi); return; }
    let mask = 0;
    for (let vd = 0; vd < 4; vd++) {
      const d = dirFromView(vd, this.rotation);
      const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const nt = ny * n + nx;
      if (m.power[nt] || (m.bldg[nt] && m.buildings.get(m.bldg[nt])?.plant)) { mask |= 1 << vd; continue; }
      // Feed into zoned land or a building when the line runs straight into it.
      if (m.zones[nt] || m.bldg[nt]) {
        const od = dirFromView((vd + 2) & 3, this.rotation);
        const ox = x + DIR_DX[od], oy = y + DIR_DY[od];
        if (ox >= 0 && oy >= 0 && ox < n && oy < n && m.power[oy * n + ox]) mask |= 1 << vd;
      }
    }
    const { bits } = viewSlope(m, x, y, this.rotation);
    const key = `pl|${mask}|${bits}|${m.transport[ti] ? 1 : 0}`;
    const e = this.fetch(this.waiting, key, this.store.objRes, ti);
    this.placeSprite(this.lineS, vi, e, this.chunkObj[this.chunkIndex(u, v)], isoX(u, v), isoY(u, v, min), (u + v) * 8 + 1);
  }

  /** Heaps of rubble left by disasters (until bulldozed). */
  private updateRubble(x: number, y: number, u: number, v: number, vi: number, min: number): void {
    const m = this.view;
    const ti = y * m.n + x;
    const r = m.rubble[ti];
    if (!r || m.bldg[ti]) { this.hide(this.rubbleS, vi); return; }
    const e = this.fetch(this.waiting, `fx|rubble|${(r - 1) & 3}`, this.store.objRes, ti);
    this.placeSprite(this.rubbleS, vi, e, this.chunkObj[this.chunkIndex(u, v)], isoX(u, v), isoY(u, v, min), (u + v) * 8 + 1);
  }

  private updateTree(x: number, y: number, u: number, v: number, vi: number, min: number): void {
    const m = this.view;
    const ti = y * m.n + x;
    const d = m.trees[ti];
    if (!d || m.transport[ti] || m.rail[ti] || m.bldg[ti] || isWaterTile(m, x, y)) {
      this.hide(this.treeS, vi);
      return;
    }
    const rel = (min - m.waterLevel) / BALANCE.map.maxHillRange;
    const h = hash2(x, y, 31) / 4294967296;
    const type = rel > 0.45 ? 1 : rel > 0.2 ? (h < 0.5 ? 2 : 1) : h < 0.15 ? 2 : 0;
    const key = `tr|${d}|${type}|${hash2(x, y, 7) % TREE_VARIANTS}`;
    const e = this.fetch(this.waiting, key, this.store.objRes, ti);
    this.placeSprite(this.treeS, vi, e, this.chunkObj[this.chunkIndex(u, v)], isoX(u, v), isoY(u, v, min), (u + v) * 8 + 1);
  }

  // ------------------------------------------------------------ buildings

  addBuilding(b: Building): void {
    const m = this.view;
    const n = m.n;
    const r = this.rotation;
    const s = b.size;
    // View-space footprint: min corner of the rotated rectangle.
    const [ua, va] = tileToView(b.x, b.y, r, n);
    const [ub, vb] = tileToView(b.x + s - 1, b.y + s - 1, r, n);
    const u0 = Math.min(ua, ub), v0 = Math.min(va, vb);
    const k = (b.facing - 2 + r + 8) & 3;
    const building = b.stage >= STAGES || !!b.plant;
    const key = building ? `b|${b.kind}|${s}|${variantIndex(b.kind, b.variant)}|${k}` : `cs|${s}|${b.stage}|${b.density}|${k}`;
    const res = this.store.objRes;
    const e = this.fetch(this.waitingB, key, res, b.id, 2);
    const sprites: Sprite[] = [];
    this.bSprites.set(b.id, sprites);
    // Foundations under sloped footprint tiles.
    for (let du = 0; du < s; du++) {
      for (let dv = 0; dv < s; dv++) {
        const u = u0 + du, v = v0 + dv;
        const depth: number[] = [];
        for (let c = 0; c < 4; c++) {
          const [cu, cv] = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]][c];
          const [cx, cy] = viewToCorner(cu, cv, r, n);
          depth.push(Math.max(0, Math.min(3, b.baseHeight - m.heights[cornerIndex(n, cx, cy)])));
        }
        if (!depth.some((d) => d > 0)) continue;
        const fk = `f|${depth.join('')}`;
        const fe = this.fetch(this.waitingB, fk, res, b.id);
        if (!fe) continue;
        const sp = new Sprite(fe.texture);
        const sc = 1 / fe.res;
        sp.scale.set(sc);
        sp.position.set(isoX(u, v) - fe.ox * sc, isoY(u, v, b.baseHeight) - fe.oy * sc);
        sp.zIndex = (u + v) * 8;
        this.chunkObj[this.chunkIndex(u, v)].addChild(sp);
        sprites.push(sp);
      }
    }
    if (!e) return;
    const strips = this.store.stripsFor(`${key}@${res}`, e, s * 2);
    const sc = 1 / e.res;
    const left = isoX(u0, v0) - e.ox * sc;
    const top = isoY(u0, v0, b.baseHeight) - e.oy * sc;
    for (let j = 0; j < s * 2; j++) {
      // Frontmost footprint tile among relative columns j-s and j-s+1.
      let best = -1, bu = u0, bv = v0;
      for (let du = 0; du < s; du++) {
        for (let dv = 0; dv < s; dv++) {
          const c = du - dv;
          if (c !== j - s && c !== j - s + 1) continue;
          if (du + dv > best) { best = du + dv; bu = u0 + du; bv = v0 + dv; }
        }
      }
      const sp = new Sprite(strips[j]);
      sp.scale.set(sc);
      if (b.abandoned) sp.tint = ABANDONED_TINT;
      sp.position.set(left + j * HALF_W, top);
      sp.zIndex = (bu + bv) * 8 + 2;
      this.chunkObj[this.chunkIndex(bu, bv)].addChild(sp);
      sprites.push(sp);
    }
    this.updateBolt(b, top + 6);
    this.updateDrop(b, top + 6);
  }

  /** Blinking water drop over finished medium/dense buildings without water. */
  private updateDrop(b: Building, topY?: number): void {
    const needs = b.water === false && b.density >= 2 && b.powered && !b.abandoned && b.stage >= STAGES && b.zone !== 'civic';
    const cur = this.drops.get(b.id);
    if (!needs) {
      if (cur) { cur.destroy(); this.drops.delete(b.id); }
      return;
    }
    const e = this.store.request('icon|drop', 2, () => { const bb = this.view.buildings.get(b.id); if (bb) this.updateDrop(bb); });
    if (!e) return;
    const n = this.n;
    const [ua, va] = tileToView(b.x, b.y, this.rotation, n);
    const [ub, vb] = tileToView(b.x + b.size - 1, b.y + b.size - 1, this.rotation, n);
    const u0 = Math.min(ua, ub), v0 = Math.min(va, vb);
    const cx = isoX(u0 + b.size / 2, v0 + b.size / 2);
    const y = topY ?? isoY(u0 + b.size / 2, v0 + b.size / 2, b.baseHeight) - 30;
    const sp = cur ?? new Sprite(e.texture);
    if (!cur) { this.iconLayer.addChild(sp); this.drops.set(b.id, sp); }
    const k = 1 / e.res;
    sp.scale.set(k);
    sp.position.set(cx - e.ox * k, y - e.oy * k);
  }

  /** Flashing bolt over finished buildings that have no power. */
  private updateBolt(b: Building, topY?: number): void {
    const needs = !b.powered && !b.plant && !b.abandoned && b.stage >= STAGES;
    const cur = this.bolts.get(b.id);
    if (!needs) {
      if (cur) { cur.destroy(); this.bolts.delete(b.id); }
      return;
    }
    const e = this.store.request('icon|bolt', 2, () => { const bb = this.view.buildings.get(b.id); if (bb) this.updateBolt(bb); });
    if (!e) return;
    const n = this.n;
    const [ua, va] = tileToView(b.x, b.y, this.rotation, n);
    const [ub, vb] = tileToView(b.x + b.size - 1, b.y + b.size - 1, this.rotation, n);
    const u0 = Math.min(ua, ub), v0 = Math.min(va, vb);
    const cx = isoX(u0 + b.size / 2, v0 + b.size / 2);
    const y = topY ?? isoY(u0 + b.size / 2, v0 + b.size / 2, b.baseHeight) - 30;
    const sp = cur ?? new Sprite(e.texture);
    if (!cur) { this.iconLayer.addChild(sp); this.bolts.set(b.id, sp); }
    const k = 1 / e.res;
    sp.scale.set(k);
    sp.position.set(cx - e.ox * k, y - e.oy * k);
  }

  removeBuilding(b: Building): void {
    const bolt = this.bolts.get(b.id);
    if (bolt) { bolt.destroy(); this.bolts.delete(b.id); }
    const drop = this.drops.get(b.id);
    if (drop) { drop.destroy(); this.drops.delete(b.id); }
    const sprites = this.bSprites.get(b.id);
    if (!sprites) return;
    for (const s of sprites) s.destroy();
    this.bSprites.delete(b.id);
  }

  /** Apply changes from a delta. */
  applyChanges(tiles: Set<number>, added: Building[], removed: Building[], updated: Building[] = [], watered = false): void {
    const n = this.n;
    if (this.underground && (watered || tiles.size || added.length || removed.length)) this.underDirty = true;
    for (const b of removed) this.removeBuilding(b);
    for (const b of updated) { this.removeBuilding(b); this.addBuilding(b); }
    let edge = false;
    for (const ti of tiles) {
      const x = ti % n, y = (ti - x) / n;
      this.updateTile(x, y);
      if (x === 0 || y === 0 || x === n - 1 || y === n - 1) edge = true;
    }
    for (const b of added) this.addBuilding(b);
    if (edge) this.drawSkirt();
  }

  // ------------------------------------------------------ underground view

  private underDirty = false;

  /** Toggle the underground view (pipes, subway, water coverage). */
  setUnderground(on: boolean): void {
    this.underground = on;
    this.objectLayer.visible = !on;
    this.vehicleLayer.visible = !on;
    this.vehicleTopLayer.visible = !on;
    this.fxLayer.visible = !on;
    this.floodLayer.visible = !on;
    this.groundLayer.alpha = on ? 0.35 : 1;
    this.drawUnderground();
  }

  /** Corner-accurate screen polygon for a tile (inset 0..0.5). */
  tilePoly(x: number, y: number, inset = 0): number[] {
    const m = this.view;
    const n = m.n;
    const r = this.rotation;
    const [u, v] = tileToView(x, y, r, n);
    const pts: number[] = [];
    const cs: [number, number][] = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]];
    for (const [cu, cv] of cs) {
      const [cx, cy] = viewToCorner(cu, cv, r, n);
      const h = Math.max(m.waterLevel, m.heights[cornerIndex(n, cx, cy)]);
      const iu = cu + (cu === u ? inset : -inset), iv = cv + (cv === v ? inset : -inset);
      pts.push(isoX(iu, iv), isoY(iu, iv, h));
    }
    return pts;
  }

  /** Screen point at a tile's center (surface height). */
  tileCenter(x: number, y: number, lift = 0): [number, number] {
    const m = this.view;
    const [u, v] = tileToView(x, y, this.rotation, m.n);
    const c = tileCorners(m, x, y);
    const h = Math.max(m.waterLevel, (c[0] + c[1] + c[2] + c[3]) / 4);
    return [isoX(u + 0.5, v + 0.5), isoY(u + 0.5, v + 0.5, h) - lift];
  }

  drawUnderground(): void {
    const g = this.underLayer;
    g.clear();
    this.underDirty = false;
    if (!this.underground) return;
    const m = this.view;
    const n = m.n;
    // Water coverage.
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const ti = y * n + x;
      if (m.watered[ti]) g.poly(this.tilePoly(x, y)).fill({ color: 0x3aa0ff, alpha: 0.18 });
    }
    // Pipes (blue) and subway tunnels (orange): center-to-center segments.
    const drawNet = (layer: Uint8Array, color: number, width: number, lift: number) => {
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const ti = y * n + x;
        if (!layer[ti]) continue;
        const [ax, ay] = this.tileCenter(x, y, lift);
        let any = false;
        for (const [dx, dy] of [[1, 0], [0, 1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= n || ny >= n || !layer[ny * n + nx]) continue;
          const [bx, by] = this.tileCenter(nx, ny, lift);
          g.moveTo(ax, ay).lineTo(bx, by).stroke({ color, width, alpha: 0.95 });
          any = true;
        }
        if (!any || x === 0 || y === 0) g.circle(ax, ay, width * 0.6).fill({ color, alpha: 0.95 });
      }
    };
    drawNet(m.pipes, 0x39b4ff, 3, 0);
    drawNet(m.subway, 0xff8a2a, 5, 2);
    // Facilities that connect below ground.
    for (const b of m.buildings.values()) {
      const k = b.kind;
      const isWater = k === 'water-pump' || k === 'water-tower' || k === 'water-treatment' || k === 'desalination';
      const isSub = k === 'subway-station';
      if (!isWater && !isSub) continue;
      for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) {
        g.poly(this.tilePoly(b.x + dx, b.y + dy, 0.08)).fill({ color: isWater ? 0x1f7fd8 : 0xd8681a, alpha: 0.85 });
      }
    }
  }

  // ---------------------------------------------------------- data maps

  /** Show a data map (values per world tile, 0 = nothing) or hide it with null. */
  setDataMap(kind: DataMapKind | null, values?: Uint8Array): void {
    this.dataMap = kind && values ? { kind, values } : null;
    this.drawDataMap();
  }

  get dataMapKind(): DataMapKind | null {
    return this.dataMap?.kind ?? null;
  }

  private drawDataMap(): void {
    const g = this.dataLayer;
    g.clear();
    const dm = this.dataMap;
    // Buildings fade back so the map reads clearly over them.
    this.objectLayer.alpha = dm ? 0.45 : 1;
    if (!dm) return;
    const m = this.view;
    const n = m.n;
    // Value maps (land value, density) are stretched to the city's own range so differences show.
    let lo = 1, hi = 255;
    if (dm.kind === 'landValue' || dm.kind === 'density') {
      lo = 255; hi = 1;
      for (const v of dm.values) if (v) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi <= lo) { lo = 1; hi = 255; }
    }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const raw = dm.values[y * n + x];
      if (!raw) continue;
      const v = lo === 1 && hi === 255 ? raw : Math.max(1, Math.round(((raw - lo) / (hi - lo)) * 254) + 1);
      const [color, alpha] = dataMapColor(dm.kind, v);
      g.poly(this.tilePoly(x, y)).fill({ color, alpha });
    }
  }

  // ------------------------------------------------------------- map edge

  private drawSkirt(): void {
    const g = this.skirt;
    g.clear();
    const m = this.view;
    const n = m.n;
    const r = this.rotation;
    const WL = m.waterLevel;
    const bottom = -6;
    const hAt = (cu: number, cv: number) => {
      const [cx, cy] = viewToCorner(cu, cv, r, n);
      return m.heights[cornerIndex(n, cx, cy)];
    };
    // Left-front edge (v = n) faces +v (lit); right-front edge (u = n) faces +u (shaded).
    const edges: { lit: boolean; pts: (i: number) => [number, number] }[] = [
      { lit: true, pts: (i) => [i, n] },
      { lit: false, pts: (i) => [n, i] },
    ];
    for (const e of edges) {
      const k = e.lit ? 1 : 0.72;
      for (let i = 0; i < n; i++) {
        const [au, av] = e.pts(i);
        const [bu, bv] = e.pts(i + 1);
        const ha = hAt(au, av), hb = hAt(bu, bv);
        const ax = isoX(au, av), bx = isoX(bu, bv);
        const bands: [number, number, number][] = [
          [Math.min(ha, hb), 2, 0], [2, -1, 1], [-1, -4, 2], [-4, bottom, 3],
        ];
        // Soil band follows the surface.
        const fill = (c: [number, number, number]) => ((c[0] * k) << 16) | ((c[1] * k) << 8) | (c[2] * k);
        g.poly([ax, isoY(au, av, ha), bx, isoY(bu, bv, hb), bx, isoY(bu, bv, 2), ax, isoY(au, av, 2)]).fill(fill(SKIRT_BANDS[0]));
        for (let bi = 1; bi < bands.length; bi++) {
          const [t, b2, ci] = bands[bi];
          g.poly([ax, isoY(au, av, t), bx, isoY(bu, bv, t), bx, isoY(bu, bv, b2), ax, isoY(au, av, b2)]).fill(fill(SKIRT_BANDS[ci]));
        }
        if (ha < WL || hb < WL) {
          g.poly([ax, isoY(au, av, WL), bx, isoY(bu, bv, WL), bx, isoY(bu, bv, Math.min(hb, WL)), ax, isoY(au, av, Math.min(ha, WL))])
            .fill({ color: e.lit ? 0x4a86b4 : 0x3a6e98, alpha: 0.95 });
        }
      }
    }
  }

  // ------------------------------------------------------------- per frame

  /** Choose the ground texture resolution for a zoom level; switch once textures are ready. */
  setZoomForTextures(zoom: number, dpr: number): void {
    const want = zoom * dpr;
    const res = GROUND_RES_LEVELS.find((r) => r >= want - 1e-3) ?? 2;
    const target = Math.min(res, this.maxGroundRes);
    if (target === this.targetGroundRes) return;
    this.targetGroundRes = target;
    if (target === this.groundRes) return;
    // Request every ground key in use at the new resolution; swap when all are ready.
    const n = this.n;
    const keys = new Set<string>();
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (const k of this.groundKeys(x, y)) keys.add(k.key);
    let left = keys.size;
    const done = () => {
      if (this.targetGroundRes !== target) return;
      this.groundRes = target;
      // Swap textures progressively (mixed resolutions look the same, just sharper).
      this.refreshQueue = Array.from({ length: n * n }, (_, i) => i);
    };
    if (left === 0) { done(); return; }
    for (const k of keys) {
      const e = this.store.request(k, target, () => { if (--left === 0) done(); }, 0);
      if (e && --left === 0) done();
    }
  }

  private refreshQueue: number[] = [];

  /** Per-frame work: progressive ground texture refresh after a zoom-level change. */
  tick(dt = 16): void {
    this.blink += dt;
    this.iconLayer.visible = !this.underground && Math.floor(this.blink / 450) % 2 === 0;
    if (this.underDirty) this.drawUnderground();
    if (!this.refreshQueue.length) return;
    const n = this.n;
    const batch = this.refreshQueue.splice(this.refreshQueue.length - 6000, 6000);
    for (const ti of batch) this.updateTile(ti % n, Math.floor(ti / n));
  }

  /** Show only chunks that intersect the visible world rectangle. */
  cull(x0: number, y0: number, x1: number, y1: number): void {
    const maxH = BALANCE.map.maxHeight * STEP_H;
    for (let cv = 0; cv < this.nc; cv++) {
      for (let cu = 0; cu < this.nc; cu++) {
        const i = cv * this.nc + cu;
        const u0 = cu * C, v0 = cv * C, u1 = u0 + C, v1 = v0 + C;
        const left = isoX(u0, v1), right = isoX(u1, v0);
        const top = (u0 + v0) * HALF_H - maxH, bottom = (u1 + v1) * HALF_H + HALF_H;
        const hx = right >= x0 && left <= x1;
        this.chunkGround[i].visible = hx && bottom >= y0 && top <= y1;
        this.chunkObj[i].visible = hx && bottom >= y0 && top - OBJ_MARGIN_TOP <= y1;
      }
    }
  }

  /** World-space bounds of the whole map (for clamping the camera). */
  bounds(): { x0: number; y0: number; x1: number; y1: number } {
    const n = this.n;
    return { x0: isoX(0, n), x1: isoX(n, 0), y0: -BALANCE.map.maxHeight * STEP_H, y1: isoY(n, n, 0) };
  }

  /** Approximate surface height (levels) at a world tile, for camera centering. */
  heightAt(x: number, y: number): number {
    const c = tileCorners(this.view, x, y);
    return (c[0] + c[1] + c[2] + c[3]) / 4;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}
