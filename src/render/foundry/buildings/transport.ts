/**
 * Transport facility generators.
 *  - bus-stop (1x1): shelter, bench and sign pole on a paved corner, sometimes a bus in a lay-by.
 *  - subway-station (1x1): street entrances with real stairwells going down, lit sign blocks.
 *  - rail-station (2x2): station hall, platform canopy and a parked passenger train.
 *  - freight-yard (3x3): parallel sidings with freight cars, gantry crane, containers, transload shed.
 *  - seaport (4x4): quay on the -y (water) side with a moored ship, ship-to-shore cranes, container yard.
 *  - airport (4x4) / airport-large (6x6): runway with markings, taxiways, terminals, towers, hangars, planes.
 * All coordinates are meters in the footprint-local frame (x, y in [0, S], z up, front = +y).
 * Odd variants of the bigger layouts are drawn through a mirroring scene adapter for variety.
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, hex, jitter, mix, scale } from '../color';
import {
  bark, brick, concrete, curtainWall, foliage, lawn, metalRoof, paving, set, solid, stripes, stucco, windows,
} from '../materials';
import type { FaceInfo, Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { BoxMats, Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, standardWindows } from './kit';

// =================================================================== scene adapter

type Side = FaceInfo['side'];
type Pt = [number, number];
type SC = Pick<Scene, 'S' | 'box' | 'wall' | 'flat' | 'poly' | 'gable' | 'hip' | 'cylinder' | 'ellipsoid' | 'cone' | 'ground'>;

/** Scene adapter that mirrors all geometry across x = S/2 (cheap layout variety). */
class Mirror implements SC {
  constructor(private sc: Scene) {}
  get S(): number { return this.sc.S; }
  private m(x: number): number { return this.sc.S - x; }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mats: BoxMats): void {
    this.sc.box(this.m(x1), y0, z0, this.m(x0), y1, z1, { ...mats, left: mats.right, right: mats.left });
  }
  wall(ax: number, ay: number, bx: number, by: number, z0: number, z1: number, outX: number, outY: number, m: Material, side?: Side): void {
    this.sc.wall(this.m(ax), ay, this.m(bx), by, z0, z1, -outX, outY, m, side);
  }
  flat(x0: number, y0: number, x1: number, y1: number, z: number, m: Material, side?: Side): void {
    this.sc.flat(this.m(x1), y0, this.m(x0), y1, z, m, side);
  }
  ground(x0: number, y0: number, x1: number, y1: number, m: Material, z?: number): void {
    this.sc.ground(this.m(x1), y0, this.m(x0), y1, m, z);
  }
  poly(pts: Vec3[], m: Material, side?: Side, st?: [number, number][], out?: Vec3): void {
    this.sc.poly(pts.map((p) => [this.m(p[0]), p[1], p[2]] as Vec3), m, side, st, out ? [-out[0], out[1], out[2]] : undefined);
  }
  gable(x0: number, y0: number, x1: number, y1: number, z: number, h: number, ridgeX: boolean, roof: Material, gableWall: Material, overhang?: number): void {
    this.sc.gable(this.m(x1), y0, this.m(x0), y1, z, h, ridgeX, roof, gableWall, overhang);
  }
  hip(x0: number, y0: number, x1: number, y1: number, z: number, h: number, roof: Material, overhang?: number): void {
    this.sc.hip(this.m(x1), y0, this.m(x0), y1, z, h, roof, overhang);
  }
  cylinder(cx: number, cy: number, z0: number, h: number, r: number, m: Material, cap?: Material): void {
    this.sc.cylinder(this.m(cx), cy, z0, h, r, m, cap);
  }
  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, m: Material): void {
    this.sc.ellipsoid(this.m(cx), cy, cz, rx, ry, rz, m);
  }
  cone(cx: number, cy: number, z0: number, h: number, r: number, m: Material): void {
    this.sc.cone(this.m(cx), cy, z0, h, r, m);
  }
}

const view = (sc: Scene, mirror: boolean): SC => (mirror ? new Mirror(sc) : sc);

// =================================================================== utilities

const INV = 1 / 4294967296;
const fr = (x: number): number => x - Math.floor(x);
/** Per-pixel noise in [0,1). */
const nz = (ctx: ShadeCtx, seed = 0): number => hash2(ctx.px, ctx.py, seed + ctx.info.seed) * INV;
/** Cell noise in [0,1). */
const hv = (a: number, b: number, seed: number): number => hash2(Math.floor(a), Math.floor(b), seed) * INV;
const glow = (out: ShadeOut, c: RGB, k = 1): void => { out.er = c[0] * k; out.eg = c[1] * k; out.eb = c[2] * k; };
const lum = (c: RGB): number => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;

// =================================================================== palettes

const ASPH: RGB = [80, 82, 86];
const DARK: RGB = [42, 42, 44];
const YEL: RGB = [226, 184, 40];
const SIDEWALK: RGB = [198, 194, 184];
const WARM: RGB = [255, 214, 150];
const GLASS: RGB[] = ['#5f7d95', '#4f6f86', '#6b8aa0', '#577a7e', '#4a6a7a', '#6a8090'].map(hex);
const CONT: RGB[] = ['#b8402e', '#2c5f9e', '#d8862a', '#3a7a4a', '#1f7f86', '#d8b62a', '#8c8c88', '#7a3a5a', '#dcdcd4', '#9a5a32', '#4a4f8a', '#c45a8a', '#e0602a', '#2a8ad0'].map(hex);
const CLAD: RGB[] = ['#9aa3a8', '#8c969c', '#b4b8b4', '#c4bea8', '#7d8c98', '#a0ab98', '#bfb398', '#c8c4b8', '#8a9aa8'].map(hex);
const ROOFC: RGB[] = ['#8e989c', '#9ea4a4', '#7c868a', '#aeaca2', '#94a0a8', '#6e7a80'].map(hex);
const DOORC: RGB[] = ['#d4d0c4', '#a8aeb0', '#9a4030', '#3c5c7c', '#c89a2c', '#58785a', '#2f6f8f'].map(hex);
const TRAILER: RGB[] = ['#e6e6e2', '#dcdcd6', '#c8ccd0', '#b8402e', '#2c5f9e', '#d8b62a', '#3a7a4a'].map(hex);
const CAB: RGB[] = ['#c0392b', '#2a5d9f', '#e8e8e8', '#2a2a2a', '#d4ac0d', '#1e8449', '#d0d4d8', '#a04000'].map(hex);
const SIGN_BG: RGB[] = ['#d33a2c', '#2c6fd3', '#28a060', '#f2b01e', '#e8e8e8', '#30343a', '#ff7a1a', '#1a5a9a'].map(hex);
const INK_LIGHT: RGB[] = [[252, 248, 236], [255, 228, 96], [250, 250, 250]];
const INK_DARK: RGB[] = [[36, 36, 40], [168, 32, 30], [28, 58, 140]];
const SHIRT: RGB[] = ['#c0392b', '#2a5d9f', '#e8e8e8', '#2e7d4f', '#d68a1a', '#7a3a8a', '#3c3a38', '#e0c040', '#5a8ab0'].map(hex);
const PANTS: RGB[] = ['#2a3040', '#3c3a38', '#4a5a7a', '#6a5a48', '#222222'].map(hex);
const SKIN: RGB[] = ['#e8c4a0', '#c89870', '#8a5a3a', '#f0d0b0', '#a87048'].map(hex);

function signColors(rng: Rng): [RGB, RGB] {
  const bg = rng.pick(SIGN_BG);
  return [bg, lum(bg) > 150 ? rng.pick(INK_DARK) : rng.pick(INK_LIGHT)];
}

// =================================================================== materials

/** Darkening factor for oil/water stains on a ground-like surface. */
function stainK(s: number, t: number, dens: number, seed: number): number {
  const cs = 4;
  const gx = Math.floor(s / cs), gy = Math.floor(t / cs);
  const h = hash2(gx, gy, seed + 91);
  if ((h & 1023) / 1024 >= dens) return 1;
  const cx = (gx + 0.3 + (((h >>> 10) & 255) / 255) * 0.4) * cs;
  const cy = (gy + 0.3 + (((h >>> 18) & 255) / 255) * 0.4) * cs;
  const rr = 0.45 + (((h >>> 26) & 63) / 63) * 0.75;
  const dx = s - cx, dy = (t - cy) * 1.4;
  const d2 = (dx * dx + dy * dy) / (rr * rr);
  return d2 < 1 ? 0.8 + d2 * 0.18 : 1;
}

function asphaltM(c: RGB = ASPH, stain = 0.3): Material {
  return (ctx, out) => {
    let k = 1 + (nz(ctx, 9) - 0.5) * 0.1;
    k *= 0.96 + hv(ctx.s / 6, ctx.t / 6, 3) * 0.08;
    k *= stainK(ctx.s, ctx.t, stain, ctx.info.seed + 7);
    set(out, c, k);
  };
}

function gravelM(c: RGB, stain = 0.2): Material {
  return (ctx, out) => {
    const r = nz(ctx, 4);
    let k = r > 0.9 ? 1.14 : r < 0.12 ? 0.84 : 0.95 + r * 0.1;
    k *= 0.94 + hv(ctx.s / 3, ctx.t / 3, 8) * 0.12;
    k *= stainK(ctx.s, ctx.t, stain, ctx.info.seed + 11);
    set(out, c, k);
  };
}

/** Concrete slab paving with joints and stains. */
function slabM(c: RGB, joint = 4, stain = 0.2): Material {
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    let k = (1 + (nz(ctx, 2) - 0.5) * 0.07) * (0.96 + hv(s / joint, t / joint, 5) * 0.08);
    const jw = 0.35 / ctx.res;
    if (fr(s / joint) * joint < jw || fr(t / joint) * joint < jw) k *= 0.88;
    k *= stainK(s, t, stain, ctx.info.seed);
    set(out, c, k);
  };
}

/** Harbour water matching the terrain water tiles (unlit, gentle waves). */
function waterM(): Material {
  return (ctx, out) => {
    const s = ctx.s / 16, t = ctx.t / 16;
    const w1 = Math.sin(Math.PI * 2 * (2 * s + t));
    const w2 = Math.sin(Math.PI * 2 * (-s + 3 * t));
    const w3 = Math.sin(Math.PI * 2 * (3 * s - 2 * t));
    const wave = (w1 + w2 * 0.6 + w3 * 0.4) / 2;
    let col: RGB = [64, 128, 176];
    if (wave > 0.62) col = [104, 166, 206];
    else if (wave > 0.42) col = [82, 148, 192];
    else if (wave < -0.7) col = [54, 112, 160];
    if (hash2(Math.floor(s * 24), Math.floor(t * 24), 5) * INV > 0.992) col = [210, 230, 245];
    set(out, col);
    out.unlit = true;
  };
}

/** Ribbed metal cladding (vertical ribs, or horizontal sandwich panels) with an optional concrete plinth. */
function cladding(c: RGB, plinth = 0, horizontal = false): Material {
  const pc: RGB = [158, 154, 146];
  return (ctx, out) => {
    const t = ctx.t;
    if (t < plinth) {
      let k = 0.95 + nz(ctx) * 0.08;
      if (t > plinth - 0.12) k *= 1.12;
      set(out, pc, k);
      return;
    }
    let k: number;
    if (horizontal) {
      const p = Math.max(0.9, 1.06 / ctx.res);
      const f = fr(t / p);
      k = f < 0.14 ? 0.84 : f < 0.3 ? 1.05 : 1;
    } else {
      const f = fr(ctx.s / (1.5 / ctx.res));
      k = f < 0.34 ? 0.86 : f < 0.67 ? 1 : 1.06;
    }
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

/** Band of ribbon windows between t0 and t1. */
function ribbon(base: Material, t0: number, t1: number, glass: RGB, lit = 0.35, pane = 1.5): Material {
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s, len = ctx.info.len;
    if (len < 2.5 || t < t0 - 0.18 || t > t1 + 0.12 || s < 0.6 || s > len - 0.6) { base(ctx, out); return; }
    if (t < t0 || t > t1) { set(out, [196, 196, 190]); return; }
    if (fr(s / pane) * pane < 0.45 / ctx.res) { set(out, [72, 74, 78]); return; }
    const r = hash2(Math.floor(s / pane), Math.floor(t0 * 10), ctx.info.seed) * INV;
    const k = 0.78 + ((t - t0) / (t1 - t0)) * 0.34 + (r - 0.5) * 0.12;
    set(out, [glass[0] * k + 8, glass[1] * k + 10, glass[2] * k + 14]);
    if (r < lit) glow(out, [240, 226, 170]);
  };
}

/** Several ribbon window bands, one per floor. */
function floors(base: Material, n: number, fh: number, glass: RGB, z0 = 0, lit = 0.4): Material {
  let m = base;
  for (let i = 0; i < n; i++) m = ribbon(m, z0 + i * fh + 0.9, z0 + i * fh + fh - 0.7, glass, lit);
  return m;
}

/** Sheet-metal roof: ribs running up the slope, optional skylight strips. */
function sheetRoof(c: RGB, skyEvery = 0): Material {
  const sky: RGB = [192, 208, 206];
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    if (skyEvery > 0) {
      const f = fr(s / skyEvery) * skyEvery;
      if (Math.abs(f - skyEvery / 2) < 0.6 && t > 0.9 && fr((t - 0.9) / 7) < 0.82) { set(out, sky, 0.94 + nz(ctx, 3) * 0.1); return; }
    }
    const k = fr(s / (1.5 / ctx.res)) < 0.34 ? 1.07 : 1;
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

/** Flat roof membrane with seams and stains. */
function membrane(c: RGB): Material {
  return (ctx, out) => {
    let k = 1 + (nz(ctx, 5) - 0.5) * 0.06;
    if (fr(ctx.s / 2) * 2 < 0.35 / ctx.res) k *= 0.93;
    k *= stainK(ctx.s, ctx.t, 0.25, ctx.info.seed + 3);
    set(out, c, k);
  };
}

/** Open steel lattice for faces spanning z0..z1 (holes transparent). */
function truss(c: RGB, z0: number, z1: number): Material {
  const hgt = z1 - z0;
  return (ctx, out) => {
    const bar = Math.max(0.16, 0.55 / ctx.res);
    const t = ctx.t - z0, s = ctx.s;
    if (t < bar || t > hgt - bar) { set(out, c); return; }
    const f = fr(s / hgt) * hgt;
    if (f < bar || Math.abs(f - t) < bar * 0.8) { set(out, c, 0.9); return; }
    out.a = 0;
  };
}

/** Railing between z0 and z0 + h: top and mid rails plus posts (transparent between). */
function railM(c: RGB, z0: number, h: number, postEvery = 1.2, dense = false): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const bar = Math.max(0.07, 0.42 / ctx.res);
    if (t < 0 || t > h - bar || (Math.abs(t - h * 0.45) < bar * 0.5 && !dense) || fr(ctx.s / postEvery) * postEvery < bar) { set(out, c); return; }
    if (dense && ctx.res >= 1.5 && (ctx.px & 1) === 0 && t < h - bar) { set(out, c, 0.9); return; }
    out.a = 0;
  };
}

/** Screen-door glass panel with a frame (z0..top of the wall). */
function glassScreen(tint: RGB, frame: RGB, z0: number): Material {
  return (ctx, out) => {
    const len = ctx.info.len, top = ctx.info.height, t = ctx.t;
    const fw = 0.45 / ctx.res;
    if (ctx.s < fw || ctx.s > len - fw || t > top - fw || t < z0 + fw) { set(out, frame); return; }
    if (((ctx.px + ctx.py) & 1) === 0) { out.a = 0; return; }
    set(out, tint, 0.95 + nz(ctx) * 0.1);
  };
}

const hazard = (w = 0.4): Material => (ctx, out) => set(out, fr((ctx.s + ctx.t) / (2 * w)) < 0.5 ? YEL : DARK);
const lampMat: Material = (ctx, out) => { set(out, [255, 238, 190]); glow(out, [255, 230, 160]); };
const redLight: Material = (ctx, out) => { set(out, [220, 46, 34]); glow(out, [255, 40, 30]); };

// ------------------------------------------------------------- pseudo-lettering

/** Pseudo-glyph (3x5 cells) built from random strokes: lettering-like, never real text. */
function glyphOn(seed: number, gi: number, cx: number, cy: number): boolean {
  const g = hash2(gi, 4211, seed);
  if (gi > 0 && (g & 7) === 0) return false;
  const m = (g >>> 3) & 0xff;
  return ((m & 1) !== 0 && cx === 0) || ((m & 2) !== 0 && cx === 2) || ((m & 4) !== 0 && cy === 4)
    || ((m & 8) !== 0 && cy === 2) || ((m & 16) !== 0 && cy === 0) || ((m & 32) !== 0 && cx === 1 && cy > 0 && cy < 4)
    || ((m & 64) !== 0 && cx === 0 && cy >= 2) || ((m & 128) !== 0 && cx === 2 && cy <= 2) || (m === 0 && cy === 2);
}

/** A line of glyphs: a = along the text from its start, b = up from its bottom. */
function glyphText(a: number, b: number, cell: number, n: number, seed: number): boolean {
  if (a < 0 || b < 0 || b >= cell * 5) return false;
  const adv = cell * 4;
  const gi = Math.floor(a / adv);
  if (gi >= n) return false;
  const cx = Math.floor((a - gi * adv) / cell);
  return cx < 3 && glyphOn(seed, gi, cx, Math.floor(b / cell));
}

/** Sign face (wall-based faces only) with a border and centered pseudo-lettering. */
function glyphSign(bg: RGB, fg: RGB, seed: number, z0: number, z1: number, lit = true, border?: RGB): Material {
  const h = z1 - z0;
  const brd = border ?? scale(bg, 0.62);
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0;
    const bw = Math.min(0.14, Math.min(h, len) * 0.09);
    if (lt < bw || lt > h - bw || ctx.s < bw || ctx.s > len - bw) { set(out, brd); return; }
    const cell = (h * 0.56) / 5, adv = cell * 4;
    const n = Math.max(1, Math.floor((len - h * 0.4) / adv));
    if (glyphText(ctx.s - (len - (n * adv - cell)) / 2, lt - h * 0.22, cell, n, seed)) { set(out, fg); if (lit) glow(out, fg); return; }
    set(out, bg, 1 + (nz(ctx) - 0.5) * 0.05);
    if (lit) glow(out, bg, 0.35);
  };
}

/** Square badge: ring plus one big pseudo-glyph, lit (transit totems). */
function badgeM(bg: RGB, fg: RGB, seed: number, z0: number, size: number): Material {
  return (ctx, out) => {
    const len = ctx.info.len;
    const u = ctx.s / len - 0.5, v = (ctx.t - z0) / size - 0.5;
    const d = Math.hypot(u, v);
    let on = d > 0.34 && d < 0.44;
    if (!on && Math.abs(u) < 0.18 && Math.abs(v) < 0.25) {
      const cx = Math.min(2, Math.floor((u + 0.18) / 0.12)), cy = Math.min(4, Math.floor((v + 0.25) / 0.1));
      on = glyphOn(seed, 0, cx, cy);
    }
    set(out, on ? fg : bg);
    glow(out, on ? fg : bg, on ? 1 : 0.5);
  };
}

/** Clock face on a wall (white disc with hands) centered at height zc. */
function clockM(base: Material, zc: number, r: number): Material {
  return (ctx, out) => {
    const len = ctx.info.len;
    const u = ctx.s - len / 2, v = ctx.t - zc;
    const d = Math.hypot(u, v);
    if (d > r) { base(ctx, out); return; }
    if (d > r * 0.84) { set(out, [52, 50, 48]); return; }
    const hand = (ang: number, l: number, w: number): boolean => {
      const ax = Math.sin(ang), ay = Math.cos(ang);
      const along = u * ax + v * ay, across = Math.abs(-u * ay + v * ax);
      return along > -0.05 * r && along < l * r && across < w;
    };
    const w = Math.max(0.05 * r, 0.3 / ctx.res);
    if (hand(2.2, 0.5, w) || hand(-0.45, 0.75, w * 0.8)) { set(out, [30, 30, 32]); return; }
    set(out, [244, 240, 226]);
    glow(out, [255, 240, 200], 0.6);
  };
}

/** Billboard / ad panel: colored field, a disc and a line of glyphs (lit). */
function posterM(rng: Rng, z0: number, z1: number): Material {
  const bg = rng.pick(PAL.sign), acc = rng.pick(PAL.sign.filter((c) => c !== bg));
  const fg = lum(bg) > 150 ? rng.pick(INK_DARK) : rng.pick(INK_LIGHT);
  const seed = rng.int(0, 99999);
  const h = z1 - z0;
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0;
    if (lt < 0.1 || lt > h - 0.1 || ctx.s < 0.1 || ctx.s > len - 0.1) { set(out, [210, 210, 206]); return; }
    const dx = ctx.s - len * 0.5, dy = lt - h * 0.62;
    if (dx * dx + dy * dy < (Math.min(len, h) * 0.26) ** 2) { set(out, acc); glow(out, acc, 0.6); return; }
    const cell = Math.max(0.06, h * 0.05);
    if (glyphText(ctx.s - len * 0.15, lt - h * 0.18, cell, Math.max(1, Math.floor((len * 0.7) / (cell * 4))), seed)) { set(out, fg); glow(out, fg, 0.7); return; }
    set(out, bg);
    glow(out, bg, 0.4);
  };
}

// ------------------------------------------------------------- doors and windows

type OpeningKind = 'roll' | 'dock' | 'man' | 'open' | 'glass' | 'win';
interface Opening { c: number; w: number; h: number; z0?: number; col?: RGB; kind: OpeningKind }

/** Doors and windows painted onto a wall material; `list` uses wall-local s. */
function openings(base: Material, list: Opening[]): Material {
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const z0 = d.z0 ?? 0;
      const ls = Math.abs(s - d.c);
      const hw = d.w / 2;
      const kind = d.kind;
      const fw = kind === 'dock' ? 0.4 : kind === 'win' ? 0.14 : 0.18;
      if (ls > hw + fw) continue;
      if (kind === 'dock' && t < z0) {
        if (t > 0.3 && t > z0 - 0.8 && Math.abs(ls - (hw - 0.3)) < 0.22) { set(out, [30, 30, 32]); return; }
        if (ls < hw - 0.6 && t > z0 - 0.3) { set(out, [78, 80, 82]); return; }
        continue;
      }
      if (t < z0 - (kind === 'win' ? fw : 0) || t > z0 + d.h + fw) continue;
      if (ls > hw || t > z0 + d.h || t < z0) {
        set(out, kind === 'dock' ? [36, 36, 38] : kind === 'win' ? [186, 186, 180] : [96, 98, 100], 1 + (nz(ctx) - 0.5) * 0.06);
        return;
      }
      const tt = t - z0, v = tt / d.h;
      const col = d.col ?? [200, 200, 196];
      if (kind === 'man') {
        if (v > 0.55 && v < 0.85 && ls < hw * 0.6) { set(out, [70, 90, 108]); return; }
        set(out, col, 1 + (nz(ctx) - 0.5) * 0.04);
        return;
      }
      if (kind === 'open') { set(out, [44, 42, 40], 0.55 + (1 - v) * 0.35 + (nz(ctx) - 0.5) * 0.06); return; }
      if (kind === 'glass' || kind === 'win') {
        const pane = kind === 'glass' ? 1.1 : 1.4;
        if (fr((s - d.c + hw) / pane) * pane < 0.45 / ctx.res && ls < hw - 0.2) { set(out, [80, 82, 86]); return; }
        const r = hash2(Math.floor((s - d.c) / pane), Math.floor(z0), ctx.info.seed + 5) * INV;
        const k = 0.78 + v * 0.34 + (r - 0.5) * 0.1;
        set(out, [68 * k + 10, 90 * k + 12, 110 * k + 16]);
        if (r < 0.5 || kind === 'glass') glow(out, [240, 220, 160]);
        return;
      }
      let k = fr(tt / (1.25 / ctx.res)) < 0.34 ? 0.86 : 1;
      k *= 0.9 + v * 0.12;
      if (d.w > 2.6 && v > 0.52 && v < 0.6 && fr(ls / 0.9) < 0.6) { set(out, [62, 72, 82]); return; }
      set(out, col, k);
      return;
    }
    base(ctx, out);
  };
}

interface Doors { front?: Opening[]; back?: Opening[]; left?: Opening[]; right?: Opening[] }

/** Box whose doors/windows are given at world positions (x for front/back, y for left/right). */
function hall(sc: SC, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, wall: Material, doors: Doors = {}, top?: Material): void {
  const mir = sc instanceof Mirror;
  const mk = (list: Opening[] | undefined, toS: (c: number) => number): Material =>
    list && list.length ? openings(wall, list.map((o) => ({ ...o, c: toS(o.c) }))) : wall;
  sc.box(x0, y0, z0, x1, y1, z1, {
    wall,
    front: mk(doors.front, mir ? (c) => c - x0 : (c) => x1 - c),
    back: mk(doors.back, mir ? (c) => x1 - c : (c) => c - x0),
    left: mk(doors.left, mir ? (c) => c - y0 : (c) => y1 - c),
    right: mk(doors.right, mir ? (c) => y1 - c : (c) => c - y0),
    top,
  });
}

// =================================================================== geometry helpers

function post(sc: SC, x: number, y: number, z0: number, z1: number, w: number, m: Material): void {
  sc.box(x - w / 2, y - w / 2, z0, x + w / 2, y + w / 2, z1, { wall: m, top: m });
}

/** A box between two points (any horizontal direction, may slope); w wide, h tall. */
function beam(sc: SC, a: Vec3, b: Vec3, w: number, h: number, side: Material, top: Material = side): void {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const nx = (-dy / L) * (w / 2), ny = (dx / L) * (w / 2);
  const len = Math.hypot(dx, dy, b[2] - a[2]);
  const A0: Vec3 = [a[0] + nx, a[1] + ny, a[2]], A1: Vec3 = [a[0] - nx, a[1] - ny, a[2]];
  const B0: Vec3 = [b[0] + nx, b[1] + ny, b[2]], B1: Vec3 = [b[0] - nx, b[1] - ny, b[2]];
  const up = (p: Vec3): Vec3 => [p[0], p[1], p[2] + h];
  const st: [number, number][] = [[0, a[2]], [len, b[2]], [len, b[2] + h], [0, a[2] + h]];
  sc.poly([A0, B0, up(B0), up(A0)], side, 'side', st, [nx, ny, 0]);
  sc.poly([A1, B1, up(B1), up(A1)], side, 'side', st, [-nx, -ny, 0]);
  sc.poly([up(A0), up(B0), up(B1), up(A1)], top, 'roof', [[0, 0], [len, 0], [len, w], [0, w]], [0, 0, 1]);
  if (Math.abs(b[2] - a[2]) > 0.01) sc.poly([A0, B0, B1, A1], side, 'side', [[0, 0], [len, 0], [len, w], [0, w]], [0, 0, -1]);
  const ew: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  sc.poly([A0, A1, up(A1), up(A0)], side, 'side', ew, [-dx, -dy, 0]);
  sc.poly([B0, B1, up(B1), up(B0)], side, 'side', ew, [dx, dy, 0]);
}

/** Thin rod between two 3D points (cables, stays, struts). */
function rod(sc: SC, a: Vec3, b: Vec3, w: number, m: Material): void {
  beam(sc, [a[0], a[1], a[2] - w / 2], [b[0], b[1], b[2] - w / 2], w, w, m, m);
}

/** Horizontal cylinder approximated by an n-sided prism; axis along x (alongX) or y. */
function hcyl(sc: SC, alongX: boolean, a0: number, a1: number, c: number, cz: number, r: number, m: Material, endM: Material = m, n = 10): void {
  const L = a1 - a0;
  const P = (a: number, ang: number): Vec3 => {
    const q = c + Math.cos(ang) * r, z = cz + Math.sin(ang) * r;
    return alongX ? [a, q, z] : [q, a, z];
  };
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * Math.PI * 2, t1 = ((i + 1) / n) * Math.PI * 2, tm = (t0 + t1) / 2;
    if (Math.sin(tm) < -0.75) continue;
    const o: Vec3 = alongX ? [0, Math.cos(tm), Math.sin(tm)] : [Math.cos(tm), 0, Math.sin(tm)];
    const z0 = cz + Math.sin(t0) * r, z1 = cz + Math.sin(t1) * r;
    sc.poly([P(a0, t0), P(a1, t0), P(a1, t1), P(a0, t1)], m, 'side', [[0, z0], [L, z0], [L, z1], [0, z1]], o);
  }
  for (const [a, sg] of [[a0, -1], [a1, 1]] as [number, number][]) {
    const pts: Vec3[] = [];
    const st: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      pts.push(P(a, ang));
      st.push([Math.cos(ang) * r + r, cz + Math.sin(ang) * r]);
    }
    sc.poly(pts, endM, 'side', st, alongX ? [sg, 0, 0] : [0, sg, 0]);
  }
}

/** Two-sided wall (visible from both sides), for fences, glass and lattices. */
function wall2(sc: SC, ax: number, ay: number, bx: number, by: number, z0: number, z1: number, m: Material): void {
  const nx = -(by - ay), ny = bx - ax;
  sc.wall(ax, ay, bx, by, z0, z1, nx, ny, m, 'side');
  sc.wall(ax, ay, bx, by, z0, z1, -nx, -ny, m, 'side');
}

/** Open lattice box (truss) visible from all sides. */
function trussBox(sc: SC, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: RGB, topSolid = true): void {
  const m = truss(c, z0, z1);
  wall2(sc, x0, y0, x1, y0, z0, z1, m);
  wall2(sc, x0, y1, x1, y1, z0, z1, m);
  wall2(sc, x0, y0, x0, y1, z0, z1, m);
  wall2(sc, x1, y0, x1, y1, z0, z1, m);
  if (topSolid) sc.flat(x0, y0, x1, y1, z1, solid(scale(c, 1.05)), 'roof');
}

/** Extruded convex polygon (any orientation in plan). */
function prism(sc: SC, pts: Pt[], z0: number, z1: number, wall: Material, top: Material | null, side: Side = 'side'): void {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    let nx = ey, ny = -ex;
    if (nx * ((a[0] + b[0]) / 2 - cx) + ny * ((a[1] + b[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const len = Math.hypot(ex, ey);
    sc.poly([[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]], wall, side, [[acc, z0], [acc + len, z0], [acc + len, z1], [acc, z1]], [nx, ny, 0]);
    acc += len;
  }
  if (top) sc.poly(pts.map((p) => [p[0], p[1], z1] as Vec3), top, 'roof');
}

/** Barrel (arched) roof; the arch spans y if alongX (axis along x). */
function barrelRoof(sc: SC, x0: number, y0: number, x1: number, y1: number, z: number, rise: number, roofM: Material, end: Material, alongX = true, segs = 9, over = 0.3): void {
  const a0 = alongX ? y0 : x0, a1 = alongX ? y1 : x1;
  const b0 = (alongX ? x0 : y0) - over, b1 = (alongX ? x1 : y1) + over;
  const span = a1 - a0;
  const R = (span * span) / 4 / (2 * rise) + rise / 2;
  const ac = (a0 + a1) / 2, zc = z + rise - R;
  const th = Math.asin(Math.min(1, span / 2 / R));
  const P = (a: number, zz: number, b: number): Vec3 => (alongX ? [b, a, zz] : [a, b, zz]);
  const arc: [number, number][] = [];
  for (let i = 0; i <= segs; i++) {
    const ang = -th + (2 * th * i) / segs;
    arc.push([ac + R * Math.sin(ang), zc + R * Math.cos(ang)]);
  }
  let acc = 0;
  for (let i = 0; i < segs; i++) {
    const [pa, pz] = arc[i], [qa, qz] = arc[i + 1];
    const l = Math.hypot(qa - pa, qz - pz);
    const am = -th + (2 * th * (i + 0.5)) / segs;
    const o: Vec3 = alongX ? [0, Math.sin(am), Math.cos(am)] : [Math.sin(am), 0, Math.cos(am)];
    sc.poly([P(pa, pz, b0), P(pa, pz, b1), P(qa, qz, b1), P(qa, qz, b0)], roofM, 'roof', [[0, acc], [b1 - b0, acc], [b1 - b0, acc + l], [0, acc + l]], o);
    acc += l;
  }
  for (const [b, sg] of [[alongX ? x0 : y0, -1], [alongX ? x1 : y1, 1]] as [number, number][]) {
    sc.poly(arc.map(([a, zz]) => P(a, zz, b)), end, 'side', arc.map(([a, zz]) => [a - a0, zz] as [number, number]), alongX ? [sg, 0, 0] : [0, sg, 0]);
  }
}

function parapetR(sc: SC, x0: number, y0: number, x1: number, y1: number, z: number, m: Material, h = 0.7, t = 0.3): void {
  const top = solid([200, 196, 188], 0.04);
  sc.box(x0, y0, z, x1, y0 + t, z + h, { wall: m, top });
  sc.box(x0, y1 - t, z, x1, y1, z + h, { wall: m, top });
  sc.box(x0, y0 + t, z, x0 + t, y1 - t, z + h, { wall: m, top });
  sc.box(x1 - t, y0 + t, z, x1, y1 - t, z + h, { wall: m, top });
}

/** Flat roof with membrane, parapet and a few mechanical units. */
function roofFlat(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallM: Material, units = 2): void {
  sc.flat(x0, y0, x1, y1, z, membrane(rng.pick(PAL.flatRoof)), 'roof');
  parapetR(sc, x0, y0, x1, y1, z, wallM, 0.6, 0.25);
  const unit = solid([172, 174, 172], 0.05), unitTop = solid([150, 152, 150], 0.08);
  for (let i = 0; i < units; i++) {
    const w = rng.range(1.2, 2.4), d = rng.range(1.2, 2.0), h = rng.range(0.7, 1.4);
    const x = rng.range(x0 + 0.8, Math.max(x0 + 0.9, x1 - w - 0.8));
    const y = rng.range(y0 + 0.8, Math.max(y0 + 0.9, y1 - d - 0.8));
    sc.box(x, y, z, x + w, y + d, z + h, { wall: unit, top: unitTop });
  }
}

// =================================================================== props

function lampPost(sc: SC, x: number, y: number, h = 5, z = 0): void {
  sc.cylinder(x, y, z, h, 0.1, solid([96, 100, 104]));
  sc.box(x - 0.4, y - 0.2, z + h, x + 0.4, y + 0.2, z + h + 0.18, { wall: lampMat, top: solid([90, 94, 98]) });
}

function globeLamp(sc: SC, x: number, y: number, h = 3.6, z = 0, c: RGB = [40, 70, 56]): void {
  sc.cylinder(x, y, z, 0.5, 0.2, solid(c));
  sc.cylinder(x, y, z, h, 0.08, solid(c));
  sc.ellipsoid(x, y, z + h + 0.25, 0.3, 0.3, 0.3, lampMat);
}

/** Tall floodlight mast with a lamp head. */
function lightMast(sc: SC, x: number, y: number, h: number): void {
  sc.cylinder(x, y, 0, h, 0.2, solid([150, 152, 150]));
  sc.box(x - 1.0, y - 0.3, h, x + 1.0, y + 0.3, h + 0.55, { wall: solid([90, 92, 94]), front: lampMat, right: lampMat, top: solid([120, 122, 124]) });
}

function bench(sc: SC, x: number, y: number, alongX: boolean, z = 0, c: RGB = [128, 92, 60]): void {
  const L = 1.7, hl = L / 2;
  const wood = solid(c, 0.08), iron = solid([54, 56, 58]);
  if (alongX) {
    sc.box(x - hl, y - 0.22, z + 0.42, x + hl, y + 0.22, z + 0.5, { wall: wood, top: wood });
    sc.box(x - hl, y - 0.26, z + 0.5, x + hl, y - 0.18, z + 0.9, { wall: wood, top: wood });
    for (const dx of [-hl + 0.15, hl - 0.15]) sc.box(x + dx - 0.05, y - 0.22, z, x + dx + 0.05, y + 0.22, z + 0.42, { wall: iron });
  } else {
    sc.box(x - 0.22, y - hl, z + 0.42, x + 0.22, y + hl, z + 0.5, { wall: wood, top: wood });
    sc.box(x - 0.26, y - hl, z + 0.5, x - 0.18, y + hl, z + 0.9, { wall: wood, top: wood });
    for (const dy of [-hl + 0.15, hl - 0.15]) sc.box(x - 0.22, y + dy - 0.05, z, x + 0.22, y + dy + 0.05, z + 0.42, { wall: iron });
  }
}

function bin(sc: SC, x: number, y: number, z = 0, c: RGB = [52, 84, 64]): void {
  sc.cylinder(x, y, z, 0.9, 0.26, solid(c, 0.06), solid([40, 40, 42]));
}

function bollard(sc: SC, x: number, y: number, z = 0): void {
  sc.cylinder(x, y, z, 0.9, 0.11, solid([70, 72, 76]), solid([200, 200, 196]));
}

/** Mooring bollard on a quay. */
function mooringBollard(sc: SC, x: number, y: number, z = 0): void {
  sc.cylinder(x, y, z, 0.55, 0.26, solid([50, 52, 56]), solid([66, 68, 72]));
  sc.cylinder(x, y, z + 0.5, 0.14, 0.36, solid([50, 52, 56]), solid([70, 72, 76]));
}

function person(sc: SC, rng: Rng, x: number, y: number, z = 0): void {
  const p = solid(rng.pick(PANTS)), sh = solid(rng.pick(SHIRT));
  sc.box(x - 0.15, y - 0.11, z, x + 0.15, y + 0.11, z + 0.82, { wall: p, top: p });
  sc.box(x - 0.2, y - 0.13, z + 0.82, x + 0.2, y + 0.13, z + 1.42, { wall: sh, top: sh });
  sc.ellipsoid(x, y, z + 1.57, 0.13, 0.13, 0.15, solid(rng.pick(SKIN)));
}

/** Tree kept inside the lot. */
function tree(sc: SC, rng: Rng, x: number, y: number, k = 0.75, conifer = rng.chance(0.2)): void {
  const S = sc.S;
  const m = 4.2 * k + 0.35;
  x = Math.min(S - m, Math.max(m, x));
  y = Math.min(S - m, Math.max(m, y));
  const LEAF: RGB[] = [[78, 128, 52], [92, 140, 58], [66, 114, 44], [104, 148, 62], [84, 120, 48]];
  if (conifer) {
    const h = rng.range(8, 12) * k;
    const r = Math.min(3.2, h * rng.range(0.28, 0.34));
    const c = jitter(rng.pick([[48, 92, 56], [58, 102, 60], [42, 82, 52]] as RGB[]), 0.15, rng.next());
    sc.cylinder(x, y, 0, h * 0.2, 0.26 * k, bark());
    for (let i = 0; i < 3; i++) sc.cone(x, y, h * (0.1 + i * 0.22), h * 0.45, r * (1 - i * 0.22), foliage(c, 31 + i));
  } else {
    const r = Math.min(3.2, rng.range(2.5, 3.3) * k);
    const h = r * rng.range(2.3, 2.8);
    const c = jitter(rng.pick(LEAF), 0.18, rng.next());
    sc.cylinder(x, y, 0, h - r * 1.4, 0.3 * k, bark());
    sc.ellipsoid(x, y, h - r * 0.95, r, r, r * 0.95, foliage(c, 7));
    if (rng.chance(0.6)) {
      const a = rng.range(0, Math.PI * 2);
      sc.ellipsoid(x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, h - r * 1.1, r * 0.68, r * 0.68, r * 0.62, foliage(jitter(c, 0.1, rng.next()), 9));
    }
  }
}

function shrub(sc: SC, rng: Rng, x: number, y: number, r: number, z = 0): void {
  sc.ellipsoid(x, y, z + r * 0.55, r, r, r * 0.75, foliage(jitter([74, 120, 50], 0.2, rng.next()), 5));
}

/** Concrete planter with a hedge on top. */
function planter(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const hedge = foliage(jitter([70, 116, 48], 0.15, rng.next()), 3);
  sc.box(x0, y0, 0, x1, y1, 0.5, { wall: concrete([178, 174, 166], 1), top: solid([92, 70, 50]) });
  sc.box(x0 + 0.15, y0 + 0.15, 0.5, x1 - 0.15, y1 - 0.15, 0.95, { wall: hedge, top: hedge });
}

function bikeRack(sc: SC, rng: Rng, x: number, y: number, n: number): void {
  const steel = solid([150, 154, 158]);
  for (let i = 0; i < n; i++) {
    const bx = x + i * 0.7;
    sc.box(bx - 0.03, y - 0.4, 0, bx + 0.03, y + 0.4, 0.75, { wall: steel, top: steel });
    if (rng.chance(0.65)) {
      const c = solid(rng.pick(SHIRT));
      sc.box(bx + 0.12, y - 0.85, 0.35, bx + 0.18, y + 0.85, 0.65, { wall: c, top: c });
      sc.box(bx + 0.1, y - 0.85, 0, bx + 0.2, y - 0.5, 0.65, { wall: solid(DARK) });
      sc.box(bx + 0.1, y + 0.5, 0, bx + 0.2, y + 0.85, 0.65, { wall: solid(DARK) });
    }
  }
}

/** Car with optional base height. */
function carAt(sc: SC, rng: Rng, x: number, y: number, z: number, alongX: boolean, color?: RGB): void {
  const c = color ?? rng.pick(PAL.car);
  const L = 4.2, Wd = 1.8;
  const hx = alongX ? L / 2 : Wd / 2, hy = alongX ? Wd / 2 : L / 2;
  const body = solid(c, 0.04);
  sc.box(x - hx, y - hy, z + 0.25, x + hx, y + hy, z + 1.0, { wall: body, top: body });
  const cab = solid(mix(c, [40, 50, 60], 0.55), 0.04);
  const cx = alongX ? hx * 0.5 : hx - 0.05, cy = alongX ? hy - 0.05 : hy * 0.5;
  sc.box(x - cx, y - cy, z + 1.0, x + cx, y + cy, z + 1.45, { wall: cab, top: solid(c) });
}

function taxi(sc: SC, rng: Rng, x: number, y: number, alongX: boolean): void {
  carAt(sc, rng, x, y, 0, alongX, [232, 188, 36]);
  sc.box(x - 0.25, y - 0.25, 1.45, x + 0.25, y + 0.25, 1.65, { wall: lampMat, top: solid([240, 240, 230]) });
}

/** Rows of parked cars: stalls of width w along x (alongX) or y. */
function parkRow(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, alongX: boolean, fill: number, z = 0, w = 2.6): void {
  const lim = alongX ? x1 - x0 : y1 - y0;
  const n = Math.floor(lim / w + 0.01);
  for (let i = 0; i < n; i++) {
    if (!rng.chance(fill)) continue;
    const u = (i + 0.5) * w;
    if (alongX) carAt(sc, rng, x0 + u, (y0 + y1) / 2 + rng.range(-0.2, 0.2), z, false);
    else carAt(sc, rng, (x0 + x1) / 2 + rng.range(-0.2, 0.2), y0 + u, z, true);
  }
}

/** Parking lot surface with stall lines; rows: [y0, y1] bands of stalls along x (or x bands along y). */
function lotM(rows: { a0: number; a1: number; b0: number; b1: number }[], alongX: boolean, w = 2.6, base: RGB = [84, 86, 90]): Material {
  return (ctx, out) => {
    const a = alongX ? ctx.s : ctx.t, b = alongX ? ctx.t : ctx.s;
    for (const r of rows) {
      if (a < r.a0 - 0.1 || a > r.a1 + 0.1 || b < r.b0 || b > r.b1) continue;
      const u = a - r.a0, k = Math.round(u / w) * w;
      if (k >= -0.01 && k <= r.a1 - r.a0 + 0.01 && Math.abs(u - k) < Math.max(0.09, 0.28 / ctx.res)) { set(out, [224, 224, 212]); return; }
    }
    set(out, base, (stainK(ctx.s, ctx.t, 0.2, 3) < 1 ? 0.92 : 1) + (nz(ctx, 9) - 0.5) * 0.08);
  };
}

// ------------------------------------------------------------- containers and trucks

function containerSkin(c: RGB, z0: number): Material {
  return (ctx, out) => {
    const lt = ctx.t - z0;
    if (lt < 0.16 || lt > 2.44) { set(out, c, 0.74); return; }
    const f = fr(ctx.s / (1.5 / ctx.res));
    let k = f < 0.34 ? 0.84 : f < 0.67 ? 1 : 1.08;
    if (hv(ctx.s / 0.7, 3, 19) < 0.2 && lt > 1.6) k *= 0.9;
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

function containerEnd(c: RGB, z0: number): Material {
  return (ctx, out) => {
    const lt = ctx.t - z0, len = ctx.info.len, u = ctx.s / len;
    if (lt < 0.16 || lt > 2.44 || u < 0.05 || u > 0.95) { set(out, c, 0.72); return; }
    if (Math.abs(u - 0.5) < 0.02 || Math.abs(u - 0.22) < 0.025 || Math.abs(u - 0.78) < 0.025) { set(out, c, 0.68); return; }
    set(out, c, 0.97 + (nz(ctx) - 0.5) * 0.05);
  };
}

const CW = 2.44, CH = 2.6;

function container(sc: SC, x0: number, y0: number, z: number, alongX: boolean, len: number, c: RGB): void {
  const x1 = alongX ? x0 + len : x0 + CW;
  const y1 = alongX ? y0 + CW : y0 + len;
  const skin = containerSkin(c, z), end = containerEnd(c, z);
  const top = solid(scale(c, 0.92), 0.08);
  sc.box(x0, y0, z, x1, y1, z + CH, alongX ? { wall: skin, left: end, right: end, top } : { wall: skin, front: end, back: end, top });
}

/** Block of container stacks: `rows` rows across, stacks of len along x (alongX) or y. */
function containerBlock(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, alongX: boolean, maxLevels: number, fill = 0.85, z = 0): void {
  const along = alongX ? x1 - x0 : y1 - y0, across = alongX ? y1 - y0 : x1 - x0;
  const len = along > 30 ? 12.2 : 6.1;
  const n = Math.floor((along + 0.3) / (len + 0.3)), rows = Math.floor((across + 0.15) / (CW + 0.15));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < rows; j++) {
      if (!rng.chance(fill)) continue;
      const levels = rng.int(1, maxLevels);
      const a = i * (len + 0.3), b = j * (CW + 0.15);
      for (let l = 0; l < levels; l++) {
        container(sc, alongX ? x0 + a : x0 + b, alongX ? y0 + b : y0 + a, z + l * CH, alongX, len, rng.pick(CONT));
      }
    }
  }
}

function trailerSkin(c: RGB, stripe: RGB | null, z0: number): Material {
  return (ctx, out) => {
    const t = ctx.t, top = ctx.info.height;
    let k = 1 + (nz(ctx) - 0.5) * 0.03;
    if (fr(ctx.s / 1.2) * 1.2 < 0.4 / ctx.res) k *= 0.93;
    if (t < z0 + 0.2) k *= 0.72;
    if (stripe && ctx.info.len > 4 && t > top - 1.25 && t < top - 0.65) { set(out, stripe, k); return; }
    set(out, c, k);
  };
}

function windshield(c: RGB): Material {
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s, len = ctx.info.len;
    if (t > 1.9 && t < 2.9 && s > 0.15 && s < len - 0.15) {
      const k = 0.75 + (t - 1.9) * 0.35;
      set(out, [60 * k + 24, 80 * k + 28, 98 * k + 34]);
      return;
    }
    if (t < 1.25) {
      if (t > 0.85 && t < 1.1 && (s < 0.5 || s > len - 0.5)) { set(out, [236, 232, 210]); glow(out, [255, 245, 210]); return; }
      set(out, [56, 56, 58]);
      return;
    }
    set(out, c, 1 + (nz(ctx) - 0.5) * 0.04);
  };
}

function cabSide(c: RGB): Material {
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s, len = ctx.info.len;
    if (t > 1.95 && t < 2.8 && s > len * 0.25 && s < len * 0.75) { set(out, [70, 88, 104]); return; }
    set(out, c, (t < 1.1 ? 0.8 : 1) * (1 + (nz(ctx) - 0.5) * 0.04));
  };
}

type LorryKind = 'box' | 'container' | 'tanker' | 'flat';

/** Truck centered at (x, y), length L along x or y; the cab is at the positive end if cabPos. */
function lorry(sc: SC, rng: Rng, x: number, y: number, alongX: boolean, cabPos: boolean, kind: LorryKind, L = 12): void {
  const hw = 1.25, cabL = 2.5;
  const dir = cabPos ? 1 : -1;
  const seg = (a0: number, a1: number, z0: number, z1: number, mats: BoxMats, half = hw): void => {
    const p0 = -L / 2 + a0, p1 = -L / 2 + a1;
    const [q0, q1] = dir > 0 ? [p0, p1] : [-p1, -p0];
    if (alongX) sc.box(x + q0, y - half, z0, x + q1, y + half, z1, mats);
    else sc.box(x - half, y + q0, z0, x + half, y + q1, z1, mats);
  };
  const tire: BoxMats = { wall: solid([34, 34, 36]), top: solid([40, 40, 42]) };
  const chassis: BoxMats = { wall: solid([50, 50, 52]), top: solid([60, 60, 62]) };
  const cabC = rng.pick(CAB);
  const cabStart = L - cabL, tl = cabStart - 0.5;
  const frontKey: keyof BoxMats = alongX ? (cabPos ? 'right' : 'left') : (cabPos ? 'front' : 'back');
  const cab: BoxMats = { wall: cabSide(cabC), top: solid(scale(cabC, 0.95)) };
  cab[frontKey] = windshield(cabC);
  if (kind === 'container') {
    seg(0.1, tl, 1.1, 1.4, chassis);
    const c = rng.pick(CONT);
    const cl = tl > 11 ? 12.2 : 6.1;
    const [q0, q1] = dir > 0 ? [-L / 2 + 0.1, -L / 2 + 0.1 + cl] : [L / 2 - 0.1 - cl, L / 2 - 0.1];
    if (alongX) container(sc, x + Math.min(q0, q1), y - CW / 2, 1.4, true, cl, c);
    else container(sc, x - CW / 2, y + Math.min(q0, q1), 1.4, false, cl, c);
  } else if (kind === 'box') {
    const bodyC = rng.pick(TRAILER);
    seg(0, tl, 1.2, 4.0, { wall: trailerSkin(bodyC, rng.chance(0.5) ? rng.pick(PAL.awning) : null, 1.2), top: solid(scale(bodyC, 0.96)) });
  } else if (kind === 'tanker') {
    seg(0.2, tl - 0.2, 0.9, 1.35, chassis, hw - 0.35);
    const tc = rng.pick([[206, 210, 212], [228, 228, 222], [200, 186, 60]] as RGB[]);
    const p0 = -L / 2 + 0.1, p1 = -L / 2 + tl;
    const [q0, q1] = dir > 0 ? [p0, p1] : [-p1, -p0];
    if (alongX) hcyl(sc, true, x + q0, x + q1, y, 2.45, 1.2, solid(tc, 0.04), solid(scale(tc, 0.85)), 10);
    else hcyl(sc, false, y + q0, y + q1, x, 2.45, 1.2, solid(tc, 0.04), solid(scale(tc, 0.85)), 10);
  } else {
    seg(0, tl, 1.15, 1.45, { wall: solid([60, 60, 62]), top: solid([120, 100, 74], 0.1) });
  }
  seg(0.4, 3.0, 0, 1.05, tire);
  seg(tl - 1.0, cabStart + 0.2, 0.5, 1.2, chassis, hw - 0.3);
  seg(cabStart - 1.5, cabStart - 0.1, 0, 1.0, tire);
  seg(cabStart, L, 0.55, 3.2, cab);
  seg(L - 1.0, L - 0.3, 0, 0.95, tire);
}

// =================================================================== rail

const GAUGE = 1.435;
/** Top of ballast/ties; wheels sit here. */
const RAIL_Z = 0.32;

/** Ballasted track along x centred on y = yc. */
function track(sc: SC, x0: number, x1: number, yc: number, ties: RGB = [98, 82, 66]): void {
  const ballast: RGB = [150, 144, 134];
  const top: Material = (ctx, out) => {
    const dy = ctx.t - yc, ady = Math.abs(dy);
    const pw = Math.max(0.1, 0.28 / ctx.res);
    const rd = ady - GAUGE / 2;
    if (Math.abs(rd) < pw * 0.5) { set(out, [200, 196, 190]); return; }
    const sh = dy > 0 ? rd : -rd;
    if (sh >= pw * 0.5 && sh < pw * 1.4) { set(out, [74, 66, 58]); return; }
    if (ady < 1.3 && fr(ctx.s / 0.65) < 0.42) { set(out, ties, 0.9 + nz(ctx) * 0.14); return; }
    const r = nz(ctx, 4);
    set(out, ballast, (r > 0.9 ? 1.12 : r < 0.12 ? 0.84 : 0.95 + r * 0.1) * (ady > 1.5 ? 0.92 : 1));
  };
  sc.box(x0, yc - 1.8, 0, x1, yc + 1.8, RAIL_Z, { wall: gravelM(scale(ballast, 0.9)), top });
}

/** Buffer stop at the end of a track (facing +x if pos). */
function bufferStop(sc: SC, x: number, yc: number, pos: boolean): void {
  const d = pos ? 1 : -1;
  const steel = solid([70, 72, 76]);
  sc.box(Math.min(x, x + d * 0.8), yc - 1.0, RAIL_Z, Math.max(x, x + d * 0.8), yc + 1.0, RAIL_Z + 0.6, { wall: steel, top: steel });
  sc.box(Math.min(x, x + d * 0.3), yc - 1.4, RAIL_Z + 0.6, Math.max(x, x + d * 0.3), yc + 1.4, RAIL_Z + 1.15, { wall: stripes([210, 50, 40], [236, 234, 228], 0.45), top: solid([210, 50, 40]) });
}

function bogie(sc: SC, xc: number, yc: number): void {
  sc.box(xc - 1.3, yc - 1.12, RAIL_Z, xc + 1.3, yc + 1.12, RAIL_Z + 0.78, { wall: solid([40, 40, 42]), top: solid([52, 52, 54]) });
}

interface TrainLivery { body: RGB; band: RGB; roof: RGB; skirt: RGB; glass: RGB }

const TRAIN_LIV: TrainLivery[] = [
  { body: [40, 86, 64], band: [222, 206, 160], roof: [92, 94, 96], skirt: [36, 38, 40], glass: [58, 72, 86] },
  { body: [128, 36, 40], band: [226, 196, 120], roof: [88, 88, 90], skirt: [40, 36, 36], glass: [58, 72, 86] },
  { body: [232, 234, 236], band: [36, 94, 176], roof: [150, 154, 158], skirt: [60, 64, 70], glass: [48, 62, 78] },
  { body: [226, 228, 224], band: [206, 50, 44], roof: [140, 144, 148], skirt: [56, 58, 62], glass: [48, 62, 78] },
  { body: [196, 200, 204], band: [236, 168, 40], roof: [120, 124, 128], skirt: [60, 62, 66], glass: [48, 62, 78] },
];

function coachSide(l: TrainLivery, zb: number): Material {
  return (ctx, out) => {
    const s = ctx.s, len = ctx.info.len, t = ctx.t - zb;
    if (t < 0.42) { set(out, l.skirt, 1 + (nz(ctx) - 0.5) * 0.05); return; }
    for (const d of [1.8, len - 1.8]) {
      const u = Math.abs(s - d);
      if (u < 0.68 && t < 2.62) {
        if (u > 0.56 || t > 2.5) { set(out, scale(l.body, 0.68)); return; }
        if (t > 1.25 && t < 2.3 && u < 0.4) { set(out, l.glass, 0.95); glow(out, WARM, 0.7); return; }
        set(out, scale(l.body, 0.86));
        return;
      }
    }
    if (t > 1.2 && t < 2.22 && s > 2.7 && s < len - 2.7) {
      const pane = 1.55;
      if (fr((s - 2.7) / pane) * pane < Math.max(0.28, 0.5 / ctx.res)) { set(out, l.body); return; }
      const k = 0.8 + ((t - 1.2) / 1.02) * 0.32;
      set(out, l.glass, k);
      if (hv(s / pane, 7, ctx.info.seed) < 0.75) glow(out, WARM, 0.85);
      return;
    }
    if (t > 0.78 && t < 1.02) { set(out, l.band); return; }
    if (t > 2.4 && t < 2.56) { set(out, l.band, 0.92); return; }
    set(out, l.body, 1 + (nz(ctx) - 0.5) * 0.04);
  };
}

function coachEnd(l: TrainLivery, zb: number, cab: boolean, warn: boolean): Material {
  return (ctx, out) => {
    const s = ctx.s, len = ctx.info.len, t = ctx.t - zb;
    const u = Math.abs(s - len / 2);
    if (cab) {
      if (t > 1.6 && t < 2.55 && u < len / 2 - 0.25 && u > 0.07) { set(out, l.glass, 0.75 + (t - 1.6) * 0.3); return; }
      if (t > 0.55 && t < 0.85 && u > len / 2 - 0.7 && u < len / 2 - 0.25) { set(out, [250, 246, 220]); glow(out, [255, 250, 220]); return; }
      if (warn && t < 1.45) { set(out, YEL, fr((s + t) / 0.6) < 0.5 || t > 0.5 ? 1 : 0.9); return; }
    } else if (u < 0.55 && t < 2.6 && t > 0.15) { set(out, [46, 46, 48]); return; }
    if (t < 0.42) { set(out, l.skirt); return; }
    set(out, l.body);
  };
}

function locoSide(l: TrainLivery, zb: number): Material {
  return (ctx, out) => {
    const s = ctx.s, len = ctx.info.len, t = ctx.t - zb;
    if (t < 0.42) { set(out, l.skirt); return; }
    const ce = Math.min(s, len - s);
    if (ce > 0.5 && ce < 1.7 && t > 1.65 && t < 2.5) { set(out, l.glass, 0.85 + (t - 1.65) * 0.3); return; }
    if (ce > 2.6 && t > 1.45 && t < 2.45 && fr(s / 0.32) < 0.45) { set(out, l.body, 0.72); return; }
    if (t > 0.8 && t < 1.1) { set(out, l.band); return; }
    set(out, l.body, 1 + (nz(ctx) - 0.5) * 0.04);
  };
}

type CarKind = 'coach' | 'cabL' | 'cabR' | 'loco';

/** Passenger coach, EMU end car (sloped nose at the left/right end) or locomotive along x. */
function railCar(sc: SC, x0: number, x1: number, yc: number, l: TrainLivery, kind: CarKind): void {
  const zb = RAIL_Z + 0.78, zt = zb + 3.1, hw = 1.45;
  const noseL = 2.4;
  const bx0 = kind === 'cabL' ? x0 + noseL : x0, bx1 = kind === 'cabR' ? x1 - noseL : x1;
  const side = kind === 'loco' ? locoSide(l, zb) : coachSide(l, zb);
  const roofM = solid(l.roof, 0.05);
  const endPlain = coachEnd(l, zb, false, false);
  const endCab = coachEnd(l, zb, true, kind === 'loco');
  sc.box(bx0, yc - hw, zb, bx1, yc + hw, zt, {
    wall: side,
    left: kind === 'loco' ? endCab : kind === 'cabL' ? roofM : endPlain,
    right: kind === 'loco' ? endCab : kind === 'cabR' ? roofM : endPlain,
    top: roofM,
  });
  sc.box(x0 + 0.1, yc - 1.25, zb - 0.22, x1 - 0.1, yc + 1.25, zb, { wall: solid([44, 44, 46]) });
  bogie(sc, x0 + 2.6, yc);
  bogie(sc, x1 - 2.6, yc);
  if (kind === 'cabL' || kind === 'cabR') {
    const tip = kind === 'cabL' ? x0 : x1, base = kind === 'cabL' ? bx0 : bx1, d = kind === 'cabL' ? -1 : 1;
    const zn = zb + 1.35;
    const sideM: Material = (ctx, out) => {
      const t = ctx.t - zb;
      if (t < 0.42) { set(out, l.skirt); return; }
      if (t > 0.78 && t < 1.02) { set(out, l.band); return; }
      set(out, l.body);
    };
    for (const sy of [-1, 1]) {
      const y = yc + sy * hw;
      sc.poly([[tip, y, zb], [base, y, zb], [base, y, zt], [tip, y, zn]], sideM, 'side', [[0, zb], [noseL, zb], [noseL, zt], [0, zn]], [0, sy, 0]);
    }
    const sl = Math.hypot(noseL, zt - zn);
    const windM: Material = (ctx, out) => {
      if (ctx.t < sl * 0.3 || ctx.s < 0.25 || ctx.s > hw * 2 - 0.25) { set(out, l.body); return; }
      set(out, l.glass, 0.7 + (ctx.t / sl) * 0.4);
    };
    sc.poly([[tip, yc - hw, zn], [tip, yc + hw, zn], [base, yc + hw, zt], [base, yc - hw, zt]], windM, 'side',
      [[0, 0], [hw * 2, 0], [hw * 2, sl], [0, sl]], [d * (zt - zn), 0, noseL]);
    const frontM: Material = (ctx, out) => {
      const u = Math.abs(ctx.s - hw);
      if (ctx.t > zb + 0.6 && ctx.t < zb + 0.9 && u > hw - 0.7 && u < hw - 0.25) { set(out, [250, 246, 220]); glow(out, [255, 250, 220]); return; }
      set(out, ctx.t < zb + 0.42 ? l.skirt : l.band);
    };
    sc.poly([[tip, yc - hw, zb], [tip, yc + hw, zb], [tip, yc + hw, zn], [tip, yc - hw, zn]], frontM, 'side',
      [[0, zb], [hw * 2, zb], [hw * 2, zn], [0, zn]], [d, 0, 0]);
  }
  if (kind === 'loco') {
    const fan = solid([60, 62, 66]);
    for (let x = x0 + 4; x < x1 - 4; x += 2.6) sc.cylinder(x, yc, zt, 0.25, 0.7, solid(l.roof), fan);
    // pantograph
    const pm = solid([70, 72, 74]);
    const px = x0 + 3;
    rod(sc, [px - 1.2, yc, zt + 0.1], [px, yc, zt + 1.3], 0.12, pm);
    rod(sc, [px + 1.2, yc, zt + 0.1], [px, yc, zt + 1.3], 0.12, pm);
    sc.box(px - 0.15, yc - 0.9, zt + 1.3, px + 0.15, yc + 0.9, zt + 1.4, { wall: pm, top: pm });
  } else {
    sc.box(x0 + (x1 - x0) * 0.3, yc - 0.8, zt, x0 + (x1 - x0) * 0.3 + 2.4, yc + 0.8, zt + 0.32, { wall: solid(scale(l.roof, 1.1)), top: solid(scale(l.roof, 1.2)) });
  }
}

type FreightKind = 'box' | 'tank' | 'hopper' | 'flat' | 'gondola';
const FREIGHT: RGB[] = ['#7a3a2a', '#8a4a30', '#5a6a7a', '#3a5a4a', '#9a7a3a', '#6a3a3a', '#4a4a50', '#2c5f9e'].map(hex);

function freightCar(sc: SC, rng: Rng, x0: number, x1: number, yc: number, kind: FreightKind): void {
  const zb = RAIL_Z + 0.78, hw = 1.45;
  const c = rng.pick(FREIGHT);
  sc.box(x0 + 0.1, yc - 1.25, zb - 0.22, x1 - 0.1, yc + 1.25, zb + 0.05, { wall: solid([44, 44, 46]), top: solid([60, 60, 62]) });
  bogie(sc, x0 + 1.9, yc);
  bogie(sc, x1 - 1.9, yc);
  if (kind === 'box') {
    const len = x1 - x0;
    const side: Material = (ctx, out) => {
      const s = ctx.s, t = ctx.t - zb;
      if (Math.abs(s - len / 2) < 1.5 && t < 2.7 && ctx.info.len > 5) {
        set(out, c, Math.abs(s - len / 2) > 1.38 ? 0.6 : fr(s / 0.5) < 0.2 ? 0.85 : 0.94);
        return;
      }
      set(out, c, (fr(s / 0.9) * 0.9 < 0.4 / ctx.res ? 0.82 : 1) * (t < 0.2 || t > 2.85 ? 0.8 : 1) * (1 + (nz(ctx) - 0.5) * 0.06));
    };
    sc.box(x0 + 0.2, yc - hw, zb, x1 - 0.2, yc + hw, zb + 3.0, { wall: side, top: solid(scale(c, 0.9), 0.06) });
    sc.box(x0 + 0.6, yc - 0.3, zb + 3.0, x1 - 0.6, yc + 0.3, zb + 3.08, { wall: solid([70, 64, 56]), top: solid([110, 100, 86]) });
  } else if (kind === 'tank') {
    const tc = rng.pick([[30, 30, 32], [210, 212, 210], [190, 180, 160], [60, 70, 90], [200, 120, 40]] as RGB[]);
    const tm: Material = (ctx, out) => set(out, tc, (Math.abs(ctx.t - (zb + 1.35)) < 0.08 ? 0.82 : 1) * (1 + (nz(ctx) - 0.5) * 0.04));
    hcyl(sc, true, x0 + 0.5, x1 - 0.5, yc, zb + 1.35, 1.35, tm, solid(scale(tc, 0.85)), 10);
    const xm = (x0 + x1) / 2;
    sc.cylinder(xm, yc, zb + 2.5, 0.45, 0.55, solid(tc), solid(scale(tc, 0.8)));
    sc.box(xm - 1.2, yc - 1.4, zb + 2.25, xm + 1.2, yc + 1.4, zb + 2.32, { wall: solid([70, 70, 72]), top: solid([90, 90, 92]) });
  } else if (kind === 'hopper' || kind === 'gondola') {
    const h = kind === 'hopper' ? 2.7 : 1.7;
    const load = rng.pick([[34, 34, 36], [196, 160, 80], [150, 140, 128], [120, 84, 60]] as RGB[]);
    const side: Material = (ctx, out) => set(out, c, (fr(ctx.s / 1.4) * 1.4 < 0.45 / ctx.res ? 0.78 : 1) * (1 + (nz(ctx) - 0.5) * 0.06));
    const xa = x0 + 0.2, xb = x1 - 0.2;
    const top: Material = (ctx, out) => {
      const x = ctx.s, y = ctx.t;
      if (Math.abs(y - yc) > hw - 0.16 || Math.abs(x - xa) < 0.16 || Math.abs(x - xb) < 0.16) { set(out, c, 0.85); return; }
      const p = ctx.pos;
      set(out, load, 0.82 + hash2(Math.floor(p[0] * 40), Math.floor(p[1] * 40), 17) * INV * 0.3);
    };
    sc.box(xa, yc - hw, zb, xb, yc + hw, zb + h, { wall: side, top });
    if (kind === 'hopper') for (const x of [x0 + 3.2, x1 - 3.2]) sc.box(x - 0.8, yc - 1.0, zb - 0.6, x + 0.8, yc + 1.0, zb, { wall: solid(scale(c, 0.8)) });
  } else {
    sc.box(x0 + 0.2, yc - hw, zb, x1 - 0.2, yc + hw, zb + 0.35, { wall: solid([60, 60, 62]), top: solid([110, 92, 70], 0.1) });
    const len = x1 - x0 - 0.6;
    if (len > 12.4 && rng.chance(0.5)) container(sc, x0 + 0.3, yc - CW / 2, zb + 0.35, true, 12.2, rng.pick(CONT));
    else {
      container(sc, x0 + 0.3, yc - CW / 2, zb + 0.35, true, 6.1, rng.pick(CONT));
      if (len > 12.4 || rng.chance(0.6)) container(sc, x0 + 0.3 + 6.3, yc - CW / 2, zb + 0.35, true, 6.1, rng.pick(CONT));
    }
  }
}

/** Fill a track with a string of freight cars (random kinds, occasional gaps). */
function freightString(sc: SC, rng: Rng, x0: number, x1: number, yc: number, kinds: FreightKind[], gap = 0.2): void {
  let x = x0 + rng.range(0, 3);
  while (x < x1 - 9) {
    if (rng.chance(gap)) { x += rng.range(6, 14); continue; }
    const kind = rng.pick(kinds);
    const L = kind === 'flat' ? 13.4 : kind === 'tank' ? rng.range(11, 13) : rng.range(12, 14.5);
    if (x + L > x1) break;
    freightCar(sc, rng, x, x + L, yc, kind);
    x += L + 0.7;
  }
}

/** Rail-mounted gantry crane spanning y0..y1 (rails along x), at x = xc. */
function railGantry(sc: SC, rng: Rng, xc: number, y0: number, y1: number, h: number, c: RGB, rx0: number, rx1: number, load: boolean): void {
  const col = solid(c, 0.04), dk = solid(scale(c, 0.72));
  const rail: BoxMats = { wall: solid([60, 60, 62]), top: solid([130, 130, 132]) };
  for (const y of [y0, y1]) {
    sc.box(rx0, y - 0.18, 0, rx1, y + 0.18, 0.14, rail);
    sc.box(xc - 4.0, y - 0.5, 0, xc + 4.0, y + 0.5, 1.1, { wall: dk, top: col });
    for (const sx of [-1, 1]) post(sc, xc + sx * 2.9, y, 1.1, h, 0.75, col);
    sc.box(xc - 3.4, y - 0.5, h - 1.2, xc + 3.4, y + 0.5, h, { wall: col, top: col });
    rod(sc, [xc - 2.9, y, 1.6], [xc + 2.9, y, h - 1.4], 0.22, dk);
  }
  for (const sx of [-1, 1]) {
    sc.box(xc + sx * 1.25 - 0.35, y0 - 3, h, xc + sx * 1.25 + 0.35, y1 + 3, h + 1.5, { wall: col, top: dk });
  }
  sc.box(xc - 2.0, y0 - 3, h + 1.5, xc + 2.0, y0 - 1.4, h + 3.0, { wall: solid([220, 220, 214]), top: solid([200, 200, 196]) });
  const ty = rng.range(y0 + 4, y1 - 4);
  sc.box(xc - 1.9, ty - 1.4, h + 1.5, xc + 1.9, ty + 1.4, h + 2.6, { wall: col, top: dk });
  sc.box(xc + 1.6, ty - 1.0, h - 2.2, xc + 3.0, ty + 1.0, h - 0.2, { wall: openings(solid([226, 226, 220]), [{ c: 1.0, w: 1.4, h: 1.0, z0: h - 1.6, kind: 'win' }]), top: col });
  const zs = load ? rng.range(5.5, h - 5) : rng.range(4, h - 3);
  for (const sx of [-1, 1]) sc.box(xc + sx * 0.8 - 0.04, ty - 0.04, zs + 0.4, xc + sx * 0.8 + 0.04, ty + 0.04, h, { wall: solid([40, 40, 40]) });
  sc.box(xc - 3.1, ty - 1.3, zs, xc + 3.1, ty + 1.3, zs + 0.4, { wall: hazard(0.3), top: solid(YEL) });
  if (load) container(sc, xc - 3.05, ty - CW / 2, zs - CH, true, 6.1, rng.pick(CONT));
}

// =================================================================== buses and shelters

const BUS_LIV: [RGB, RGB][] = [
  [[226, 186, 40], [40, 40, 44]], [[200, 52, 44], [236, 234, 228]], [[232, 234, 236], [36, 104, 184]],
  [[64, 140, 92], [236, 234, 228]], [[40, 92, 168], [236, 200, 60]], [[236, 236, 232], [214, 96, 40]],
];

function busSide(c: RGB, stripe: RGB, z0: number): Material {
  return (ctx, out) => {
    const s = ctx.s, len = ctx.info.len, t = ctx.t - z0;
    if (t < 0.3) { set(out, scale(c, 0.55)); return; }
    for (const d of [1.9, len * 0.56]) {
      const u = Math.abs(s - d);
      if (u < 0.6 && t < 2.45) {
        if (u > 0.5) { set(out, scale(c, 0.7)); return; }
        set(out, [64, 82, 98], t > 0.5 ? 0.9 + (t / 2.45) * 0.25 : 0.7);
        return;
      }
    }
    if (t > 1.1 && t < 2.35 && s > 0.35 && s < len - 0.35) {
      if (fr(s / 1.55) * 1.55 < Math.max(0.2, 0.5 / ctx.res)) { set(out, scale(c, 0.85)); return; }
      set(out, [70, 88, 104], 0.82 + ((t - 1.1) / 1.25) * 0.3);
      glow(out, [240, 236, 210], 0.7);
      return;
    }
    if (t > 0.72 && t < 0.98) { set(out, stripe); return; }
    set(out, c, 1 + (nz(ctx) - 0.5) * 0.04);
  };
}

function busEnd(c: RGB, front: boolean, z0: number, seed: number): Material {
  return (ctx, out) => {
    const s = ctx.s, len = ctx.info.len, t = ctx.t - z0;
    const u = Math.abs(s - len / 2);
    if (front) {
      if (t > 2.38 && t < 2.62 && u < len / 2 - 0.25) {
        const on = hash2(Math.floor(s / 0.18), 1, seed) * INV > 0.45 && Math.abs(t - 2.5) < 0.07;
        set(out, on ? [255, 190, 60] : [30, 28, 26]);
        if (on) glow(out, [255, 180, 60]);
        return;
      }
      if (t > 0.95 && t < 2.3 && u < len / 2 - 0.12) { set(out, [62, 80, 98], 0.8 + ((t - 0.95) / 1.35) * 0.35); return; }
      if (t > 0.45 && t < 0.7 && u > len / 2 - 0.5) { set(out, [250, 246, 220]); glow(out, [255, 250, 220]); return; }
    } else {
      if (t > 1.5 && t < 2.3 && u < len / 2 - 0.35) { set(out, [62, 80, 98], 0.85); return; }
      if (t > 0.5 && t < 0.9 && u > len / 2 - 0.4) { set(out, [210, 40, 30]); glow(out, [255, 40, 30]); return; }
    }
    if (t < 0.3) { set(out, scale(c, 0.55)); return; }
    set(out, c);
  };
}

/** City bus along x starting at x0, centered on y = yc. */
function bus(sc: SC, rng: Rng, x0: number, yc: number, L: number, frontPlusX: boolean): void {
  const [c, stripe] = rng.pick(BUS_LIV);
  const hw = 1.27, z0 = 0.32, z1 = 3.05;
  const seed = rng.int(0, 9999);
  const fEnd = busEnd(c, true, z0, seed), rEnd = busEnd(c, false, z0, seed);
  sc.box(x0, yc - hw, z0, x0 + L, yc + hw, z1, {
    wall: busSide(c, stripe, z0), left: frontPlusX ? rEnd : fEnd, right: frontPlusX ? fEnd : rEnd, top: solid(scale(c, 0.94)),
  });
  const tire: BoxMats = { wall: solid([30, 30, 32]), top: solid([40, 40, 42]) };
  for (const a of [2.5, L - 3.1]) {
    const x = frontPlusX ? x0 + L - a : x0 + a;
    sc.box(x - 0.55, yc - hw - 0.06, 0, x + 0.55, yc + hw + 0.06, 0.95, tire);
  }
  const ax = x0 + L * 0.3;
  sc.box(ax, yc - 0.8, z1, ax + 3.4, yc + 0.8, z1 + 0.35, { wall: solid([200, 202, 204]), top: solid([214, 216, 218]) });
}

/** Bus stop sign: pole, flag plate and timetable box. */
function busSign(sc: SC, x: number, y: number, c: RGB): void {
  post(sc, x, y, 0, 2.9, 0.1, solid([150, 154, 158]));
  const plate: Material = (ctx, out) => {
    const len = ctx.info.len, u = ctx.s / len, v = (ctx.t - 2.3) / 0.62;
    if (u < 0.08 || u > 0.92 || v < 0.08 || v > 0.92) { set(out, [240, 240, 236]); return; }
    const bus = u > 0.25 && u < 0.75 && v > 0.32 && v < 0.62 && !(v > 0.48 && fr(u * 8) < 0.35);
    const wheel = v > 0.24 && v < 0.34 && (Math.abs(u - 0.34) < 0.06 || Math.abs(u - 0.66) < 0.06);
    set(out, bus || wheel ? [240, 240, 236] : c);
    glow(out, c, 0.3);
  };
  sc.box(x - 0.34, y - 0.04, 2.3, x + 0.34, y + 0.04, 2.92, { wall: plate, top: solid(c) });
  sc.box(x - 0.2, y - 0.07, 1.25, x + 0.2, y + 0.07, 1.85, { wall: solid([236, 220, 80]), top: solid([200, 190, 70]) });
}

/** Shelter open toward +y: 0 glass/steel, 1 classic green with curved roof, 2 timber with shed roof. */
function shelter(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, style: number): void {
  const h = 2.5;
  const frameC: RGB = style === 1 ? [44, 94, 70] : style === 2 ? [104, 74, 50] : [96, 100, 108];
  const fm = solid(frameC, 0.04);
  if (style === 2) {
    const wood: Material = (ctx, out) => set(out, [150, 108, 70], (fr(ctx.t / 0.22) < 0.18 ? 0.82 : 1) * (0.94 + hv(ctx.s / 1.3, ctx.t / 0.22, 5) * 0.1));
    sc.box(x0, y0, 0, x1, y0 + 0.18, h, { wall: wood, top: wood });
    sc.box(x0, y0 + 0.18, 0, x0 + 0.18, y1 - 0.5, h, { wall: wood, top: wood });
    sc.box(x1 - 0.18, y0 + 0.18, 0, x1, y1 - 0.5, h, { wall: wood, top: wood });
    for (const x of [x0 + 0.1, x1 - 0.1]) post(sc, x, y1 - 0.1, 0, h, 0.16, fm);
    const roofC: RGB = rng.pick([[120, 64, 50], [70, 80, 90], [90, 70, 60]] as RGB[]);
    sc.poly([[x0 - 0.35, y1 + 0.45, h + 0.05], [x1 + 0.35, y1 + 0.45, h + 0.05], [x1 + 0.35, y0 - 0.35, h + 0.75], [x0 - 0.35, y0 - 0.35, h + 0.75]],
      metalRoof(roofC), 'roof', undefined, [0, 1, 2]);
    sc.box(x0 - 0.35, y1 + 0.3, h - 0.15, x1 + 0.35, y1 + 0.45, h + 0.05, { wall: solid(scale(roofC, 0.8)) });
  } else {
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as Pt[]) post(sc, x, y, 0, h, 0.11, fm);
    const gl = glassScreen([196, 220, 228], frameC, 0.25);
    wall2(sc, x0, y0 + 0.06, x1, y0 + 0.06, 0.25, h - 0.12, gl);
    wall2(sc, x0 + 0.05, y0 + 0.06, x0 + 0.05, y1 - 0.45, 0.25, h - 0.12, gl);
    const ad = posterM(rng, 0.35, h - 0.25);
    sc.box(x1 - 0.12, y0 + 0.12, 0.08, x1 + 0.04, y1 - 0.3, h - 0.12, { wall: fm, left: ad, right: ad, top: fm });
    if (style === 1) {
      barrelRoof(sc, x0 - 0.3, y0 - 0.3, x1 + 0.3, y1 + 0.45, h, 0.45, solid([200, 216, 210], 0.04), fm, true, 5, 0);
    } else {
      const acc = rng.pick(PAL.awning);
      sc.box(x0 - 0.3, y0 - 0.25, h, x1 + 0.3, y1 + 0.4, h + 0.14, { wall: solid(acc), top: solid([210, 214, 218], 0.03) });
    }
  }
  bench(sc, (x0 + x1) / 2 - 0.5, y0 + 0.5, true, 0, style === 0 ? [150, 154, 160] : [128, 92, 60]);
}

// =================================================================== bus stop (1x1)

function busStop(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const g = view(sc, v === 1);
  sc.ground(0, 0, S, S, lawn(jitter(PAL.grass, 0.12, rng.next())));
  const bay = v !== 1;
  const walkY = bay ? 8.7 : 10.2;
  const curbY = bay ? 12.2 : S - 0.35;
  g.ground(0, walkY, S, curbY, paving(SIDEWALK, 1.2), 0.02);
  const curb: BoxMats = { wall: solid([150, 148, 142]), top: solid([190, 186, 178]) };
  if (bay) {
    const bayM: Material = (ctx, out) => {
      const x = ctx.s, y = ctx.t;
      const lw = Math.max(0.16, 0.5 / ctx.res);
      const inBox = x > 1.2 && x < S - 1.2 && y > curbY + 0.55 && y < S - 0.45;
      const edge = inBox && (x < 1.2 + lw || x > S - 1.2 - lw || y < curbY + 0.55 + lw || y > S - 0.45 - lw);
      if (edge || (y > S - 0.3 && fr(x / 2) < 0.5)) { set(out, YEL); return; }
      set(out, ASPH, 1 + (nz(ctx, 9) - 0.5) * 0.1);
    };
    g.ground(0, curbY + 0.2, S, S, bayM, 0.02);
    g.box(0.3, curbY, 0, S - 0.3, curbY + 0.2, 0.15, curb);
  } else {
    g.ground(S - 3.0, 0, S, walkY, paving(SIDEWALK, 1.2), 0.02);
    g.box(0.3, S - 0.6, 0, S - 0.3, S - 0.3, 0.15, curb);
    g.box(S - 0.6, 0.3, 0, S - 0.3, S - 0.6, 0.15, curb);
  }
  const sx0 = bay ? 4.4 : 1.6, sx1 = sx0 + 5.0;
  const sy0 = walkY + 0.2, sy1 = sy0 + 1.7;
  shelter(g, rng, sx0, sy0, sx1, sy1, v);
  const signC: RGB = rng.pick([[40, 110, 60], [36, 84, 170], [200, 60, 40]] as RGB[]);
  busSign(g, bay ? 12.6 : 9.2, bay ? curbY - 0.45 : S - 1.0, signC);
  bin(g, sx0 - 0.6, sy0 + 0.5);
  // People waiting.
  const np = rng.int(1, 3);
  for (let i = 0; i < np; i++) person(g, rng, rng.range(sx0 + 0.6, sx1 + 2.5), rng.range(sy1 + 0.3, (bay ? curbY : S - 0.6) - 0.5));
  // Greenery behind the stop.
  tree(g, rng, rng.range(3, 5), rng.range(3.2, 4.5), 0.72);
  if (rng.chance(0.7)) tree(g, rng, rng.range(10, 12.5), rng.range(3, 4.5), 0.6);
  shrub(g, rng, bay ? 1.4 : 7.6, walkY - 1.0, 0.8);
  shrub(g, rng, bay ? 2.6 : 8.6, walkY - 0.9, 0.6);
  if (bay) {
    bus(g, rng, 2.0, 14.15, 12, rng.chance(0.5));
  } else {
    bikeRack(g, rng, 8.6, 11.3, 3);
    bench(g, 12.0, 4.2, false);
    g.box(10.4, 11.9, 0, 10.9, 12.3, 1.1, { wall: solid([196, 60, 40]), top: solid([170, 50, 34]) });
  }
}

// =================================================================== subway station (1x1)

/** Stairwell going down toward -y from the street edge y1 to a lit tunnel door at y0. */
function stairPit(sc: SC, x0: number, y0: number, x1: number, y1: number, steps: number, tile: RGB): void {
  const rise = 0.3, run = 0.36;
  const D = steps * rise;
  const dk = (z: number): number => 0.22 + 0.78 * Math.max(0, 1 + z / (D + 0.2)) ** 1.6;
  const wallM: Material = (ctx, out) => {
    const t = ctx.t;
    const band = t < -D + 1.4 && t > -D + 1.15;
    const k = dk(t) * ((fr(ctx.s / 0.3) < 0.1 || fr(t / 0.3) < 0.1) && ctx.res >= 1.5 ? 0.92 : 1);
    set(out, band ? [60, 120, 170] : tile, k);
  };
  const backM: Material = (ctx, out) => {
    const len = ctx.info.len, t = ctx.t;
    if (Math.abs(ctx.s - len / 2) < 0.95 && t < -D + 2.3) { set(out, [250, 232, 186]); glow(out, [255, 226, 170]); out.unlit = true; return; }
    wallM(ctx, out);
  };
  const riserM: Material = (ctx, out) => set(out, [150, 146, 140], dk(ctx.t) * 0.85);
  const treadM = (z: number): Material => (ctx, out) => set(out, [150, 146, 140], dk(z) * (1 + (nz(ctx) - 0.5) * 0.06) * (fr((y1 - ctx.t) / run) > 0.8 ? 1.3 : 0.9));
  for (let i = 0; i < steps; i++) {
    const ya = y1 - i * run, yb = y1 - (i + 1) * run;
    const za = -i * rise, zb = -(i + 1) * rise;
    sc.wall(x0, ya, x1, ya, zb, za, 0, -1, riserM, 'back');
    sc.flat(x0, yb, x1, ya, zb, treadM(zb), 'ground');
  }
  sc.flat(x0, y0, x1, y1 - steps * run, -D, treadM(-D), 'ground');
  sc.wall(x0, y0, x0, y1, -D - 0.05, 0, 1, 0, wallM);
  sc.wall(x1, y0, x1, y1, -D - 0.05, 0, -1, 0, wallM);
  sc.wall(x0, y0, x1, y0, -D - 0.05, 0, 0, 1, backM, 'front');
}

/** Lit transit totem: pole with a sign cube. */
function totem(sc: SC, rng: Rng, x: number, y: number, h: number, bg: RGB): void {
  post(sc, x, y, 0, h, 0.18, solid([70, 72, 76]));
  const m = badgeM(bg, [250, 250, 246], rng.int(0, 9999), h, 1.0);
  sc.box(x - 0.5, y - 0.5, h, x + 0.5, y + 0.5, h + 1.0, { wall: m, top: solid(scale(bg, 0.8)) });
}

function newsKiosk(sc: SC, rng: Rng, x0: number, y0: number): void {
  const c = rng.pick([[44, 94, 70], [120, 40, 36], [50, 70, 110]] as RGB[]);
  const goods: Material = (ctx, out) => {
    const t = ctx.t;
    if (t > 0.9 && t < 1.9 && ctx.info.side === 'front') {
      const r = hv(ctx.s / 0.32, t / 0.42, 9);
      set(out,r < 0.2 ? [230, 220, 200] : r < 0.4 ? [200, 60, 50] : r < 0.6 ? [60, 110, 180] : r < 0.8 ? [230, 190, 60] : [80, 150, 90]);
      return;
    }
    set(out, c, 1 + (nz(ctx) - 0.5) * 0.05);
  };
  sc.box(x0, y0, 0, x0 + 2.4, y0 + 1.7, 2.3, { wall: goods, top: solid(scale(c, 0.8)) });
  sc.poly([[x0 - 0.2, y0 + 2.4, 2.1], [x0 + 2.6, y0 + 2.4, 2.1], [x0 + 2.6, y0 + 1.6, 2.5], [x0 - 0.2, y0 + 1.6, 2.5]], stripes(c, [236, 232, 220], 0.4), 'roof', [[0, 0], [2.8, 0], [2.8, 0.9], [0, 0.9]], [0, 1, 2]);
  sc.box(x0 - 0.1, y0 - 0.1, 2.3, x0 + 2.5, y0 + 1.8, 2.5, { wall: solid(scale(c, 0.7)), top: solid([200, 196, 188]) });
}

function subway(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const g = view(sc, v === 1);
  const plazaC = rng.pick([[200, 194, 182], [190, 186, 178], [206, 198, 186], [184, 178, 170]] as RGB[]);
  const pave = paving(plazaC, rng.pick([0.8, 1.0, 1.2]));
  const brand = rng.pick([[30, 84, 170], [36, 130, 70], [200, 50, 40], [40, 40, 44]] as RGB[]);
  if (v === 2) {
    // Enclosed headhouse with a glass front.
    sc.ground(0, 0, S, S, pave);
    g.ground(0, S - 2.2, S, S, paving(SIDEWALK, 1.2), 0.02);
    const x0 = 3.2, x1 = 12.8, y0 = 2.6, y1 = 10.2, h = 4.6;
    const stone = rng.chance(0.5) ? brick(rng.pick(PAL.brick)) : concrete(rng.pick(PAL.stucco), 1.2);
    const front: Material = (ctx, out) => {
      const s = ctx.s, len = ctx.info.len, t = ctx.t;
      if (t > 3.3 && t < 4.2 && s > 0.5 && s < len - 0.5) { glyphSign(brand, [250, 250, 244], 77, 3.3, 4.2)(ctx, out); return; }
      if (t < 2.9 && s > 1.4 && s < len - 1.4) {
        if (fr((s - 1.4) / 1.35) * 1.35 < 0.4 / ctx.res + 0.06 || t > 2.75 || Math.abs(t - 2.25) < 0.06) { set(out, [70, 72, 76]); return; }
        if (t > 2.25) { set(out, [92, 116, 136], 0.9 + (t - 2.25) * 0.4); return; }
        set(out, [214, 192, 146], 0.8 + (t / 2.25) * 0.2);
        glow(out, [255, 226, 170]);
        return;
      }
      stone(ctx, out);
    };
    const sideWin = openings(stone, [{ c: (y1 - y0) / 2, w: 3.2, h: 1.5, z0: 1.4, kind: 'win' }]);
    const backWin = openings(stone, [{ c: 2.8, w: 2, h: 1.5, z0: 1.4, kind: 'win' }, { c: x1 - x0 - 2.8, w: 2, h: 1.5, z0: 1.4, kind: 'win' }]);
    g.box(x0, y0, 0, x1, y1, h, { wall: sideWin, back: backWin, front, top: solid([150, 146, 140]) });
    if (rng.chance(0.5)) sc.hip(x0, y0, x1, y1, h, 1.8, metalRoof([76, 96, 92]), 0.35);
    else {
      sc.flat(x0, y0, x1, y1, h, membrane([120, 118, 114]), 'roof');
      parapetR(g, x0, y0, x1, y1, h, stone, 0.5, 0.25);
      sc.box(6.5, 4.5, h, 9.5, 7, h + 1.0, { wall: solid([170, 172, 170]), top: solid([150, 152, 150]) });
    }
    sc.box(x0 + 0.8, y1, 2.9, x1 - 0.8, y1 + 1.6, 3.1, { wall: solid(scale(brand, 0.8)), top: solid([210, 212, 214]) });
    totem(g, rng, 1.6, 12.2, 2.8, brand);
    // Ventilation grate in the plaza.
    const grate: Material = (ctx, out) => set(out, fr(ctx.s / 0.3) < 0.5 ? [60, 62, 64] : [110, 112, 112]);
    g.ground(9.5, 11.6, 13.5, 13.2, grate, 0.03);
    for (let x = 2.5; x < 14; x += 2.2) if (x < 9 || x > 13.6) bollard(g, x, S - 2.6);
    tree(g, rng, 14, 6.5, 0.6);
    bench(g, 5.6, 12.3, true);
    bikeRack(g, rng, 1.0, 14.3, 0);
    person(g, rng, rng.range(5, 8), rng.range(11, 12.6));
    person(g, rng, rng.range(8, 11), rng.range(13.6, 14.6));
    return;
  }
  // Open stairwell with real steps going down.
  const hx0 = 6.6, hx1 = 9.9, hy0 = 4.2, hy1 = 10.8;
  g.ground(0, 0, S, hy0, pave);
  g.ground(0, hy1, S, S, pave);
  g.ground(0, hy0, hx0, hy1, pave);
  g.ground(hx1, hy0, S, hy1, pave);
  g.ground(0, S - 2.0, S, S, paving(SIDEWALK, 1.2), 0.02);
  stairPit(g, hx0, hy0, hx1, hy1, 10, rng.pick([[176, 180, 170], [170, 176, 180], [184, 176, 160]] as RGB[]));
  if (v === 0) {
    // Glass-and-steel pavilion over the stairs, lit totem.
    const granite = solid([120, 118, 116], 0.05);
    const top = solid([150, 148, 146]);
    sc.box(hx0 - 0.3, hy0 - 0.3, 0, hx0, hy1, 0.9, { wall: granite, top });
    sc.box(hx1, hy0 - 0.3, 0, hx1 + 0.3, hy1, 0.9, { wall: granite, top });
    sc.box(hx0, hy0 - 0.3, 0, hx1, hy0, 0.9, { wall: granite, top });
    const frame = solid([80, 84, 90]);
    const zr = 3.1;
    for (const [x, y] of [[hx0 - 0.15, hy0 - 0.15], [hx1 + 0.15, hy0 - 0.15], [hx0 - 0.15, hy1], [hx1 + 0.15, hy1]] as Pt[]) post(sc, x, y, 0, zr, 0.14, frame);
    const gl = glassScreen([190, 214, 226], [80, 84, 90], 0.9);
    wall2(sc, hx0 - 0.15, hy0, hx0 - 0.15, hy1, 0.9, zr, gl);
    wall2(sc, hx1 + 0.15, hy0, hx1 + 0.15, hy1, 0.9, zr, gl);
    wall2(sc, hx0, hy0 - 0.15, hx1, hy0 - 0.15, 0.9, zr, gl);
    const roofGlass: Material = (ctx, out) => {
      if (fr(ctx.s / 1.1) * 1.1 < 0.45 / ctx.res || fr(ctx.t / 1.0) < 0.4 / ctx.res) { set(out, [86, 90, 96]); return; }
      set(out, [178, 208, 222], 0.9 + fr(ctx.s / 1.1) * 0.12);
    };
    barrelRoof(g, hx0 - 0.5, hy0 - 0.5, hx1 + 0.5, hy1 + 0.9, zr, 0.6, roofGlass, frame, false, 6, 0);
    sc.box(hx0 - 0.5, hy1 + 0.6, zr - 0.45, hx1 + 0.5, hy1 + 0.9, zr, { wall: glyphSign(brand, [250, 250, 244], rng.int(0, 999), zr - 0.45, zr), top: frame });
    totem(sc, rng, hx0 - 1.4, hy1 + 1.2, 2.6, brand);
    planter(g, rng, 1.2, 1.2, 4.6, 2.6);
    planter(g, rng, 11.5, 1.2, 14.8, 2.6);
    tree(g, rng, 3.0, 7.0, 0.62);
    tree(g, rng, 13.2, 7.6, 0.62);
    bench(g, 12.6, 12.4, true);
    bikeRack(g, rng, 1.2, 12.3, 3);
  } else {
    // Classic entrance: iron railing, globe lamps and an arched sign.
    const iron: RGB = [36, 70, 54];
    const rail = railM(iron, 0, 1.0, 0.5);
    wall2(g, hx0 - 0.1, hy0 - 0.1, hx0 - 0.1, hy1, 0, 1.1, rail);
    wall2(g, hx1 + 0.1, hy0 - 0.1, hx1 + 0.1, hy1, 0, 1.1, rail);
    wall2(g, hx0 - 0.1, hy0 - 0.1, hx1 + 0.1, hy0 - 0.1, 0, 1.1, rail);
    const stone = solid([176, 168, 150]);
    for (const [x, y] of [[hx0 - 0.1, hy0 - 0.1], [hx1 + 0.1, hy0 - 0.1]] as Pt[]) post(g, x, y, 0, 1.3, 0.4, stone);
    for (const x of [hx0 - 0.25, hx1 + 0.25]) {
      post(g, x, hy1 - 0.1, 0, 1.3, 0.45, stone);
      globeLamp(g, x, hy1 - 0.1, 3.0, 1.3, iron);
    }
    g.box(hx0 - 0.25, hy1 - 0.18, 2.9, hx1 + 0.25, hy1 - 0.02, 3.75, { wall: glyphSign([236, 230, 210], [36, 70, 54], rng.int(0, 999), 2.9, 3.75, true, iron), top: solid(iron) });
    newsKiosk(g, rng, 1.4, 6.0);
    tree(g, rng, 13.4, 4.4, 0.62);
    tree(g, rng, 2.6, 2.8, 0.55);
    bench(g, 12.8, 9.4, false);
    bin(g, 11.4, 12.4);
    for (let i = 0; i < 2; i++) person(g, rng, rng.range(3.5, 13), rng.range(11.5, 13.2));
  }
}

// =================================================================== rail station (2x2)

/** Canopy valance: board with a sawtooth lower edge (teeth transparent). */
function valance(c: RGB, z0: number, h: number): Material {
  return (ctx, out) => {
    const lt = ctx.t - z0;
    const tooth = Math.abs(fr(ctx.s / 0.45) - 0.5) * 2;
    if (lt < h * 0.55 * (1 - tooth)) { out.a = 0; return; }
    set(out, c, lt > h - 0.08 ? 0.85 : 1);
  };
}

function railStation(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const g = view(sc, v === 1);
  const modern = v === 1;
  sc.ground(0, 0, S, S, paving(rng.pick([[196, 190, 178], [186, 182, 174], [200, 196, 186]] as RGB[]), 1.5));
  g.ground(0, 0, S, 5.6, gravelM([140, 134, 124]), 0.01);
  g.ground(0, 27.6, S, 30.2, asphaltM(ASPH, 0.2), 0.02);
  g.ground(0, 30.2, S, S, paving(SIDEWALK, 1.2), 0.02);
  const yc = 3.3;
  track(g, 0.3, S - 0.3, yc);
  // Platform.
  const pz = 0.95, py0 = 5.4, py1 = 12.2;
  const pave = paving([184, 180, 172], 1.0);
  const platTop: Material = (ctx, out) => {
    const y = ctx.t;
    if (y < py0 + 0.3) { set(out, [228, 226, 218]); return; }
    if (y > py0 + 0.55 && y < py0 + 0.85) { set(out, YEL, fr(ctx.s / 0.3) < 0.5 ? 1 : 0.9); return; }
    pave(ctx, out);
  };
  g.box(0.3, py0, 0, S - 0.3, py1, pz, { wall: concrete([170, 166, 158], 1), top: platTop });
  // Canopy.
  const cz = pz + 3.5;
  const colX = [3, 8.2, 13.4, 18.6, 23.8, 29];
  if (!modern) {
    const iron: RGB = rng.pick([[40, 80, 60], [90, 40, 36], [44, 60, 90]] as RGB[]);
    for (const x of colX) {
      g.cylinder(x, 8.9, pz, cz - pz, 0.14, solid(iron));
      g.box(x - 0.08, 6.0, cz - 0.35, x + 0.08, 11.8, cz, { wall: solid(iron), top: solid(iron) });
    }
    g.gable(2, 5.8, 30, 12.2, cz, 1.0, true, metalRoof(rng.pick([[120, 126, 130], [96, 70, 60], [80, 96, 92]] as RGB[])), solid(iron), 0.35);
    wall2(g, 1.65, 5.47, 30.35, 5.47, cz - 0.62, cz - 0.15, valance([226, 220, 200], cz - 0.62, 0.47));
    // Clock hanging from the canopy.
    const cm = clockM(solid([60, 60, 62]), cz - 0.95, 0.42);
    g.box(15.6, 8.84, cz - 1.45, 16.6, 8.96, cz - 0.45, { wall: solid([60, 60, 62]), front: cm, back: cm, top: solid([60, 60, 62]) });
    post(g, 16.1, 8.9, cz - 0.45, cz, 0.06, solid([60, 60, 62]));
  } else {
    const white = solid([226, 228, 230]);
    for (const x of colX) post(g, x, 8.9, pz, cz, 0.28, white);
    const roofM = sheetRoof([186, 192, 198], 0);
    g.poly([[2, 5.5, cz + 0.55], [30, 5.5, cz + 0.55], [30, 8.9, cz], [2, 8.9, cz]], roofM, 'roof', [[0, 0], [28, 0], [28, 3.4], [0, 3.4]], [0, 0.15, 1]);
    g.poly([[2, 8.9, cz], [30, 8.9, cz], [30, 12.2, cz + 0.5], [2, 12.2, cz + 0.5]], roofM, 'roof', [[0, 0], [28, 0], [28, 3.3], [0, 3.3]], [0, -0.15, 1]);
    g.box(2, 5.3, cz + 0.25, 30, 5.5, cz + 0.65, { wall: solid([200, 204, 208]), top: solid([210, 214, 218]) });
    g.box(2, 8.75, cz - 0.3, 30, 9.05, cz, { wall: solid([196, 200, 204]), top: solid([196, 200, 204]) });
    totemClock(g, 16.2, 10.6, pz);
  }
  // Platform furniture.
  for (const x of [6.0, 21.2]) bench(g, x, 10.7, true, pz);
  for (const x of [10.8, 26.4]) bin(g, x, 10.9, pz, [60, 64, 70]);
  const [sbg, sfg] = rng.chance(0.5) ? [[30, 70, 150] as RGB, [250, 250, 244] as RGB] : [[236, 234, 228] as RGB, [30, 40, 60] as RGB];
  for (const x of [1.4, 30.6]) {
    for (const dx of [-0.75, 0.75]) post(g, x + dx, 9.2, pz, pz + 2.6, 0.1, solid([80, 84, 90]));
    const sm = glyphSign(sbg, sfg, 31, pz + 2.0, pz + 2.6);
    g.box(x - 1.0, 9.15, pz + 2.0, x + 1.0, 9.25, pz + 2.6, { wall: solid(scale(sbg, 0.7)), front: sm, back: sm, top: solid(scale(sbg, 0.7)) });
    lampPost(g, x, 7.0, 3.2, pz);
  }
  const np = rng.int(3, 6);
  for (let i = 0; i < np; i++) person(g, rng, rng.range(3, 29), rng.range(7.0, 10.2), pz);
  // Station building.
  if (!modern) {
    const bc = rng.pick(PAL.brick);
    const base = brick(bc);
    const win = windows(base, standardWindows(rng, 2, { floorH: 3.8, winW: 1.2, winH: 2.2, bay: 2.8, sill: 0.8, glass: rng.pick(GLASS) }));
    hall(g, 5, 12.2, 27, 24, 0, 7.6, win, { back: [{ c: 10, w: 2, h: 2.4, z0: pz, kind: 'glass' }, { c: 22, w: 2, h: 2.4, z0: pz, kind: 'glass' }] });
    const slate = metalRoof(rng.pick([[70, 74, 80], [96, 70, 60], [80, 90, 96]] as RGB[]));
    g.hip(5, 12.2, 27, 24, 7.6, 3.2, slate, 0.45);
    // Clock tower on the front.
    const tower = clockM(openings(brick(scale(bc, 0.95)), [{ c: 2.5, w: 2.2, h: 3.0, kind: 'glass' }]), 11.4, 1.25);
    g.box(13.5, 20.6, 0, 18.5, 25.3, 13.8, { wall: clockM(brick(scale(bc, 0.95)), 11.4, 1.25), front: tower, top: solid([120, 116, 110]) });
    g.hip(13.5, 20.6, 18.5, 25.3, 13.8, 3.6, slate, 0.35);
    g.box(13.2, 25.3, 3.4, 18.8, 27.0, 3.65, { wall: solid([60, 62, 66]), top: solid([90, 94, 98]) });
    for (const x of [13.4, 18.6]) post(g, x, 26.85, 0, 3.4, 0.14, solid([60, 62, 66]));
    g.box(13.8, 25.3, 4.0, 18.2, 25.45, 4.9, { wall: glyphSign([236, 230, 210], [40, 40, 44], 7, 4.0, 4.9, false), top: solid([200, 196, 188]) });
    // Chimneys.
    for (const x of [8, 24]) g.box(x - 0.4, 17.5, 8.5, x + 0.4, 18.3, 11.2, { wall: brick(scale(bc, 0.9)), top: solid([60, 56, 52]) });
  } else {
    const glass = rng.pick(PAL.curtain);
    const cw = curtainWall(glass, 4.25, { mullion: 1.5, lit: 0.55 });
    hall(g, 6, 12.2, 26, 23.6, 0, 8.5, cw, { front: [{ c: 16, w: 4.4, h: 2.8, kind: 'glass' }], back: [{ c: 11, w: 2.2, h: 2.4, z0: pz, kind: 'glass' }, { c: 21, w: 2.2, h: 2.4, z0: pz, kind: 'glass' }] });
    barrelRoof(g, 6, 12.2, 26, 23.6, 8.5, 2.6, sheetRoof([176, 182, 188], 3), solid([196, 200, 204]), true, 9, 0.5);
    const [bg, fg] = signColors(rng);
    g.box(9, 23.6, 6.4, 23, 23.85, 7.6, { wall: glyphSign(bg, fg, rng.int(0, 999), 6.4, 7.6), top: solid(scale(bg, 0.7)) });
    g.box(10, 23.6, 3.6, 22, 26.2, 3.85, { wall: solid([200, 204, 208]), top: solid([214, 218, 222]) });
    for (const x of [10.3, 21.7]) post(g, x, 26.0, 0, 3.6, 0.18, solid([200, 204, 208]));
    const off = concrete(rng.pick(PAL.concrete));
    hall(g, 26, 13.2, 31, 22.6, 0, 6.6, floors(off, 2, FLOOR, rng.pick(GLASS)));
    roofFlat(g, rng, 26, 13.2, 31, 22.6, 6.6, off, 1);
  }
  // Forecourt: taxis, cars, trees, lamps.
  const taxiXs = [4.5, 9.4, 22.6, 27.5];
  for (const x of taxiXs) {
    if (!rng.chance(0.7)) continue;
    if (rng.chance(0.65)) taxi(g, rng, x, 28.9, true);
    else carAt(g, rng, x, 28.9, 0, true);
  }
  planter(g, rng, 1.0, 24.8, 4.2, 26.6);
  planter(g, rng, 27.8, 24.8, 31.0, 26.6);
  tree(g, rng, 2.6, 25.7, 0.55);
  tree(g, rng, 29.4, 25.7, 0.55);
  lampPost(g, 6.5, 26.8, 4.6);
  lampPost(g, 25.5, 26.8, 4.6);
  bikeRack(g, rng, 1.2, 31.0, 0);
  for (let i = 0; i < 3; i++) person(g, rng, rng.range(4, 28), rng.range(24.6, 27.2));
  // Train at the platform.
  if (!modern) {
    const l = TRAIN_LIV[rng.int(0, 1)];
    railCar(g, 0.5, 15.0, yc, l, 'loco');
    railCar(g, 15.5, 31.5, yc, l, 'coach');
  } else {
    const l = TRAIN_LIV[rng.int(2, 4)];
    railCar(g, 0.5, 15.7, yc, l, 'cabL');
    railCar(g, 16.3, 31.5, yc, l, 'cabR');
  }
}

/** Free-standing platform clock on a post. */
function totemClock(sc: SC, x: number, y: number, z: number): void {
  post(sc, x, y, z, z + 2.6, 0.14, solid([70, 72, 76]));
  const cm = clockM(solid([70, 72, 76]), z + 3.05, 0.4);
  sc.box(x - 0.5, y - 0.12, z + 2.6, x + 0.5, y + 0.12, z + 3.5, { wall: solid([70, 72, 76]), front: cm, back: cm, top: solid([90, 92, 96]) });
}

// =================================================================== freight yard (3x3)

function bulkM(c: RGB, seed: number): Material {
  return (ctx, out) => {
    const p = ctx.pos;
    const a = hash2(Math.floor(p[0] * 40), Math.floor(p[1] * 40) + Math.floor(p[2] * 40) * 977, seed) * INV;
    set(out, c, 0.82 + a * 0.3 + (nz(ctx) - 0.5) * 0.1);
  };
}

function freightYard(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const g = view(sc, v === 1);
  sc.ground(0, 0, S, S, asphaltM([86, 88, 90], 0.35));
  g.ground(0, 0, S, 19.2, gravelM([146, 140, 128]), 0.01);
  g.ground(20.2, 19.8, S, 31.0, slabM([170, 166, 158], 6, 0.3), 0.01);
  const ys = [2.6, 7.1, 11.9, 16.4];
  ys.forEach((y, i) => track(g, 0.3, i === 3 ? S - 5 : S - 0.3, y));
  bufferStop(g, S - 5.2, ys[3], true);
  const kinds: FreightKind[] = v === 0 ? ['box', 'box', 'tank', 'hopper', 'flat', 'gondola'] : ['tank', 'tank', 'hopper', 'hopper', 'box', 'gondola'];
  freightString(g, rng, 0.4, S - 0.4, ys[0], kinds, 0.12);
  freightString(g, rng, 0.4, S - 0.4, ys[1], kinds, 0.2);
  freightString(g, rng, 0.4, 28, ys[2], kinds, 0.25);
  freightString(g, rng, 30, S - 0.4, ys[2], ['flat'], 0.15);
  freightString(g, rng, 0.4, S - 6, ys[3], ['flat', 'flat', 'box'], 0.3);
  // Gantry crane over the two inner sidings and the container stacks.
  const craneC = rng.pick([[222, 120, 32], [60, 100, 160], [200, 60, 40], YEL] as RGB[]);
  railGantry(g, rng, 34, 9.5, 31.3, 13, craneC, 20.5, S - 0.3, rng.chance(0.6));
  containerBlock(g, rng, 20.8, 20.2, 29.6, 30.6, true, v === 0 ? 3 : 2, 0.85);
  if (v === 0) containerBlock(g, rng, 38.6, 20.2, 47.6, 30.6, true, 3, 0.8);
  else {
    const wallC = concrete([170, 166, 156], 1);
    for (let i = 0; i < 2; i++) {
      const x0 = 38.6 + i * 4.3;
      g.box(x0, 20.4, 0, x0 + 0.3, 30.4, 2.2, { wall: wallC, top: solid([180, 176, 168]) });
      g.cone(x0 + 2.3, 25.4, 0, 3.4, 2.2, bulkM(rng.pick([[40, 40, 42], [150, 140, 128], [176, 150, 110]] as RGB[]), 13 + i));
    }
    g.box(47.2, 20.4, 0, 47.5, 30.4, 2.2, { wall: wallC, top: solid([180, 176, 168]) });
  }
  lorry(g, rng, 34, 25.2, false, rng.chance(0.5), 'container', 10);
  // Transload warehouse with truck docks on the street side.
  const wc = rng.pick(CLAD);
  const wm = v === 0 ? cladding(wc, 1.2) : brick(rng.pick(PAL.brick));
  const doorC = rng.pick(DOORC);
  const docks = [4.5, 10.5, 16.5];
  hall(g, 1.5, 21, 19.5, 34.5, 0, 8.5, wm, {
    front: docks.map((c) => ({ c, w: 3, h: 3.2, z0: 1.2, col: doorC, kind: 'dock' as OpeningKind })),
    back: [{ c: 6, w: 4, h: 4.2, col: doorC, kind: 'roll' }, { c: 14, w: 4, h: 4.2, col: doorC, kind: 'roll' }],
  });
  g.gable(1.5, 21, 19.5, 34.5, 8.5, 2.2, true, sheetRoof(rng.pick(ROOFC), 4.5), wm, 0.35);
  g.box(1.5, 34.5, 3.2, 19.5, 36.2, 3.45, { wall: solid([90, 92, 96]), top: solid([120, 122, 126]) });
  const [bg, fg] = signColors(rng);
  g.box(5.5, 34.5, 5.2, 15.5, 34.7, 6.4, { wall: glyphSign(bg, fg, rng.int(0, 999), 5.5, 6.4), top: solid(bg) });
  for (const c of docks) if (rng.chance(0.75)) lorry(g, rng, c, 41.1, false, true, rng.pick(['box', 'container', 'box'] as LorryKind[]), 12);
  // Yard office and staff parking.
  const oc = concrete(rng.pick(PAL.concrete));
  hall(g, 23.5, 37.5, 35.5, 45.5, 0, 6.6, floors(oc, 2, FLOOR, rng.pick(GLASS)), { front: [{ c: 29.5, w: 1.8, h: 2.3, kind: 'glass' }] });
  roofFlat(g, rng, 23.5, 37.5, 35.5, 45.5, 6.6, oc, 2);
  g.ground(37.5, 36, S - 0.3, S - 0.3, lotM([{ a0: 36.4, a1: 47.2, b0: 37.5, b1: 42.0 }, { a0: 36.4, a1: 47.2, b0: 42.6, b1: 47.4 }], false), 0.02);
  parkRow(g, rng, 37.5, 36.4, 42.0, 47.2, false, 0.7);
  parkRow(g, rng, 42.6, 36.4, 47.4, 47.2, false, 0.6);
  lightMast(g, 21.6, 19.6, 16);
  lightMast(g, 46.6, 33.8, 16);
  tree(g, rng, 25, 46.5, 0.5);
}

// =================================================================== seaport (4x4)

function cargoShip(sc: SC, rng: Rng, x0: number, x1: number, y0: number, y1: number, zw: number, kind: 'container' | 'bulk'): void {
  const yc = (y0 + y1) / 2, hw = (y1 - y0) / 2;
  const zd = zw + 4.6, bow = 8;
  const hullC = rng.pick([[40, 52, 74], [34, 38, 44], [120, 38, 34], [44, 84, 62], [52, 74, 116]] as RGB[]);
  const white: RGB = [232, 232, 226];
  const hullM = (top: number): Material => (ctx, out) => {
    const t = ctx.t;
    if (t < zw + 0.8) { set(out, [150, 46, 40], 1 + (nz(ctx) - 0.5) * 0.05); return; }
    if (t > top - 0.3) { set(out, white); return; }
    set(out, hullC, (1 + (nz(ctx) - 0.5) * 0.05) * (hv(ctx.s / 0.9, 1, 3) < 0.15 && t < top - 1 ? 0.92 : 1));
  };
  const deckC: RGB = kind === 'container' ? [84, 100, 84] : [128, 66, 52];
  const plan: Pt[] = [[x0, y0 + 0.5], [x1 - bow, y0], [x1 - bow * 0.35, y0 + hw * 0.45], [x1, yc], [x1 - bow * 0.35, y1 - hw * 0.45], [x1 - bow, y1], [x0, y1 - 0.5]];
  prism(sc, plan, zw, zd, hullM(zd), solid(deckC, 0.06));
  const fx = x1 - bow - 2.5;
  prism(sc, [[fx, y0 + 0.1], [x1 - bow, y0], [x1 - bow * 0.35, y0 + hw * 0.45], [x1, yc], [x1 - bow * 0.35, y1 - hw * 0.45], [x1 - bow, y1], [fx, y1 - 0.1]], zd, zd + 1.4, hullM(zd + 1.4), solid(deckC, 0.06));
  post(sc, x1 - 4, yc, zd + 1.4, zd + 6, 0.2, solid(white));
  // Superstructure, bridge, funnel.
  const sx0 = x0 + 1.2, sx1 = x0 + 8.6;
  const acc = stucco(white);
  sc.box(sx0, y0 + 1.1, zd, sx1, y1 - 1.1, zd + 7.8, { wall: floors(acc, 3, 2.6, [50, 64, 80], zd, 0.55), top: solid([200, 200, 196]) });
  sc.box(sx1 - 3.0, y0 + 0.15, zd + 7.8, sx1, y1 - 0.15, zd + 10.0, { wall: ribbon(acc, zd + 8.4, zd + 9.5, [40, 54, 70], 0.5, 1.0), top: solid([200, 200, 196]) });
  post(sc, sx1 - 1.5, yc, zd + 10, zd + 13.5, 0.2, solid(white));
  sc.box(sx1 - 1.6, yc - 1.2, zd + 12.6, sx1 - 1.4, yc + 1.2, zd + 12.8, { wall: solid([60, 60, 62]), top: solid([80, 80, 82]) });
  const fc = rng.pick([[200, 50, 40], [40, 90, 170], [230, 180, 40], [40, 120, 80]] as RGB[]);
  const funM: Material = (ctx, out) => { const t = ctx.t; set(out, t > zd + 11.7 ? DARK : t > zd + 9.6 && t < zd + 10.9 ? fc : white); };
  sc.box(x0 + 2.0, yc - 1.5, zd + 7.8, x0 + 4.8, yc + 1.5, zd + 12.2, { wall: funM, top: solid([30, 30, 32]) });
  if (kind === 'container') {
    const xa = sx1 + 1.0, xb = x1 - bow - 3.0;
    const rows = Math.floor((2 * hw - 1.2) / (CW + 0.1));
    const yr0 = yc - (rows * (CW + 0.1)) / 2;
    const hatch: BoxMats = { wall: solid([66, 86, 72]), top: solid([84, 104, 88]) };
    for (let x = xa; x + 6.1 <= xb; x += 6.4) {
      sc.box(x - 0.05, yr0, zd, x + 6.15, yr0 + rows * (CW + 0.1), zd + 0.5, hatch);
      const base = rng.int(1, 4);
      for (let j = 0; j < rows; j++) {
        const levels = Math.max(0, Math.min(4, base + rng.int(-1, 1)));
        for (let l = 0; l < levels; l++) container(sc, x, yr0 + j * (CW + 0.1), zd + 0.5 + l * CH, true, 6.1, rng.pick(CONT));
      }
    }
  } else {
    const hc = rng.pick([[60, 90, 70], [150, 70, 50], [70, 80, 100]] as RGB[]);
    let i = 0;
    for (let x = sx1 + 2.4; x + 6 < x1 - bow - 2; x += 8, i++) {
      sc.box(x, y0 + 1.6, zd, x + 6, y1 - 1.6, zd + 1.0, { wall: solid(scale(hc, 0.8)), top: solid(hc) });
      sc.gable(x, y0 + 1.6, x + 6, y1 - 1.6, zd + 1.0, 0.55, true, metalRoof(hc), solid(scale(hc, 0.8)), 0.05);
      if (i % 2 === 1) {
        const cxr = x - 1.0;
        sc.cylinder(cxr, yc + hw - 1.6, zd, 3.2, 0.7, solid([220, 190, 50]), solid([200, 170, 40]));
        sc.box(cxr - 0.8, yc + hw - 2.4, zd + 3.2, cxr + 0.8, yc + hw - 0.8, zd + 4.6, { wall: solid([230, 200, 60]), top: solid([210, 180, 50]) });
        rod(sc, [cxr, yc + hw - 1.6, zd + 4.2], [cxr + 4.5, yc - 1.0, zd + 10], 0.45, solid([230, 200, 60]));
      }
    }
  }
}

function tug(sc: SC, rng: Rng, xc: number, y0: number, y1: number, zw: number): void {
  const hc = rng.pick([[170, 40, 34], [30, 34, 40], [40, 70, 120]] as RGB[]);
  const zd = zw + 1.7;
  const plan: Pt[] = [[xc - 1.7, y1], [xc + 1.7, y1], [xc + 1.7, y0 + 3], [xc + 0.9, y0 + 0.8], [xc, y0], [xc - 0.9, y0 + 0.8], [xc - 1.7, y0 + 3]];
  prism(sc, plan, zw, zd, (ctx, out) => set(out, ctx.t > zd - 0.4 ? [34, 34, 36] : hc), solid([120, 110, 96]));
  const white = stucco([236, 234, 228]);
  sc.box(xc - 1.2, y0 + 3.2, zd, xc + 1.2, y0 + 6.6, zd + 1.8, { wall: white, top: solid([200, 200, 196]) });
  const wh: Material = (ctx, out) => (ctx.t > zd + 2.1 && ctx.t < zd + 2.75 && fr(ctx.s / 0.8) > 0.15 ? set(out, [44, 58, 74]) : white(ctx, out));
  sc.box(xc - 1.0, y0 + 3.4, zd + 1.8, xc + 1.0, y0 + 5.4, zd + 3.0, { wall: wh, top: solid([200, 200, 196]) });
  sc.box(xc - 0.45, y0 + 5.8, zd + 1.8, xc + 0.45, y0 + 6.6, zd + 3.6, { wall: (ctx, out) => set(out, ctx.t > zd + 3.2 ? DARK : hc), top: solid(DARK) });
  post(sc, xc, y0 + 4.4, zd + 3.0, zd + 5.0, 0.12, solid([220, 220, 216]));
}

/** Ship-to-shore container crane: legs on rails at yw/yl, boom from yBack out over the water to yTip. */
function stsCrane(sc: SC, rng: Rng, xc: number, yw: number, yl: number, yTip: number, yBack: number, c: RGB, ty: number, zs: number, load: boolean): void {
  const col = solid(c, 0.04), dk = solid(scale(c, 0.72));
  const zp = 13.5, zb = 26, hx = 4.4;
  for (const y of [yw, yl]) for (const sx of [-1, 1]) {
    const x = xc + sx * hx;
    sc.box(x - 1.5, y - 0.55, 0.1, x + 1.5, y + 0.55, 1.2, { wall: dk, top: col });
    post(sc, x, y, 1.2, zp, 0.95, col);
  }
  for (const sx of [-1, 1]) sc.box(xc + sx * hx - 0.55, yw - 0.55, zp, xc + sx * hx + 0.55, yl + 0.55, zp + 1.5, { wall: col, top: col });
  for (const y of [yw, yl]) sc.box(xc - hx + 0.55, y - 0.5, zp + 0.2, xc + hx - 0.55, y + 0.5, zp + 1.3, { wall: col, top: col });
  for (const sx of [-1, 1]) rod(sc, [xc + sx * hx, yw + 0.6, 2], [xc + sx * hx, yl - 0.6, zp - 0.4], 0.3, dk);
  for (const sx of [-1, 1]) post(sc, xc + sx * hx, yw, zp + 1.5, zb, 0.8, col);
  const ya = yw + (yl - yw) * 0.5, za = zb + 10;
  for (const sx of [-1, 1]) {
    const x = xc + sx * hx * 0.8;
    rod(sc, [xc + sx * hx, yw + 0.2, zb], [x, ya, za], 0.6, col);
    rod(sc, [xc + sx * hx, yl, zp + 1.5], [x, ya, za], 0.6, col);
  }
  sc.box(xc - hx * 0.8 - 0.4, ya - 0.5, za - 0.6, xc + hx * 0.8 + 0.4, ya + 0.5, za + 0.4, { wall: col, top: col });
  for (const sx of [-1, 1]) trussBox(sc, xc + sx * 2.5 - 0.45, yTip, zb, xc + sx * 2.5 + 0.45, yBack, zb + 1.8, c);
  for (let y = yTip + 1; y < yBack - 1; y += 5) sc.box(xc - 2.05, y, zb + 1.4, xc + 2.05, y + 0.4, zb + 1.8, { wall: dk, top: col });
  const stay = solid([64, 64, 66]);
  for (const sx of [-1, 1]) {
    const ap: Vec3 = [xc + sx * hx * 0.8, ya, za];
    rod(sc, ap, [xc + sx * 2.5, yTip + 1.5, zb + 1.8], 0.2, stay);
    rod(sc, ap, [xc + sx * 2.5, yTip + 10, zb + 1.8], 0.2, stay);
    rod(sc, ap, [xc + sx * 2.5, yBack - 1, zb + 1.8], 0.2, stay);
  }
  sc.box(xc - 3.2, yBack - 7.5, zb + 1.8, xc + 3.2, yBack - 0.6, zb + 4.6, { wall: stucco([234, 234, 230]), top: solid([210, 210, 206]) });
  sc.box(xc - 2.4, ty - 1.5, zb - 1.0, xc + 2.4, ty + 1.5, zb + 0.2, { wall: dk, top: col });
  const cabM: Material = (ctx, out) => (ctx.t > zb - 2.6 && ctx.t < zb - 1.4 ? set(out, [44, 60, 78], 0.9 + (ctx.t - zb + 2.6) * 0.2) : set(out, [228, 228, 224]));
  sc.box(xc + 0.4, ty - 1.1, zb - 3.2, xc + 2.4, ty + 1.1, zb - 1.0, { wall: cabM, top: col });
  for (const sx of [-1, 1]) sc.box(xc + sx * 1.0 - 0.04, ty - 0.04, zs + 0.4, xc + sx * 1.0 + 0.04, ty + 0.04, zb - 1.0, { wall: solid([40, 40, 40]) });
  sc.box(xc - 3.1, ty - 1.25, zs, xc + 3.1, ty + 1.25, zs + 0.4, { wall: hazard(0.3), top: solid(YEL) });
  if (load) container(sc, xc - 3.05, ty - CW / 2, zs - CH, true, 6.1, rng.pick(CONT));
}

function seaport(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const g = view(sc, v === 1);
  const zw = -0.4, yq = 13;
  sc.ground(0, 0, S, yq, waterM(), zw);
  g.ground(0, yq, S, S, slabM([170, 166, 158], 5, 0.25));
  g.ground(0, yq + 0.6, S, 31.0, asphaltM([92, 94, 96], 0.3), 0.01);
  // Quay edge: wall, coping, fenders, bollards, crane rails.
  const quay: Material = (ctx, out) => set(out, [150, 146, 136], (ctx.t < zw + 0.25 ? 0.7 : 1) * (1 + (nz(ctx) - 0.5) * 0.08));
  g.wall(0.3, yq, S - 0.3, yq, zw, 0, 0, -1, quay, 'back');
  g.box(0.3, yq, 0, S - 0.3, yq + 0.6, 0.25, { wall: quay, top: solid([206, 202, 194], 0.05) });
  for (let x = 3; x < S - 1; x += 6) g.box(x, yq - 0.3, zw, x + 0.9, yq, 0.2, { wall: solid([30, 30, 32]), top: solid([40, 40, 42]) });
  for (let x = 5; x < S - 1; x += 8) mooringBollard(g, x, yq + 0.32, 0.25);
  const rail: BoxMats = { wall: solid([60, 60, 62]), top: solid([136, 136, 136]) };
  for (const y of [15.8, 27.6]) g.box(0.3, y - 0.12, 0, S - 0.3, y + 0.12, 0.1, rail);
  // Pier with a tug alongside.
  const plank: Material = (ctx, out) => set(out, [132, 104, 76], (fr(ctx.t / 0.3) < 0.15 ? 0.82 : 1) * (1 + (nz(ctx) - 0.5) * 0.08));
  g.box(56.5, 1.2, 0, 60.5, yq, 0.25, { wall: solid([90, 72, 56]), top: plank });
  for (let y = 1.6; y < yq; y += 2.8) for (const x of [56.8, 60.2]) g.box(x - 0.2, y - 0.2, zw, x + 0.2, y + 0.2, 0, { wall: solid([70, 58, 46]) });
  lampPost(g, 58.5, 1.8, 3.5, 0.25);
  mooringBollard(g, 57, 4, 0.25);
  mooringBollard(g, 57, 9, 0.25);
  tug(g, rng, 54.0, 2.2, 11.6, zw);
  // Moored ship.
  const kind = v === 0 ? 'container' : 'bulk';
  cargoShip(g, rng, 2.5, v === 0 ? 50.5 : 48, 2.0, 11.6, zw, kind);
  const line = solid([200, 196, 180]);
  rod(g, [3.5, 11.0, zw + 4.6], [5, yq + 0.32, 0.7], 0.1, line);
  rod(g, [44, 11.0, zw + 6.0], [45, yq + 0.32, 0.7], 0.1, line);
  // Ship-to-shore cranes.
  const craneC = rng.pick([[200, 54, 40], [60, 120, 190], [230, 140, 40], [226, 226, 222]] as RGB[]);
  const cranes = v === 0 ? [12, 26.5, 41] : [16, 34];
  for (const xc of cranes) {
    const load = rng.chance(0.6);
    stsCrane(g, rng, xc, 15.8, 27.6, 0.8, 31.6, craneC, rng.range(3.8, 9.4), load ? rng.range(12.5, 18) : rng.range(14, 20), load);
  }
  // Terminal tractors under the cranes.
  for (const xc of cranes) if (rng.chance(0.7)) lorry(g, rng, xc + rng.range(-1, 1), rng.pick([19.5, 23.5]), true, rng.chance(0.5), 'container', 12);
  // Container yard.
  containerBlock(g, rng, 2, 32.6, 30.5, 45.6, true, v === 0 ? 4 : 3, 0.88);
  if (v === 0) containerBlock(g, rng, 33.5, 32.6, 62, 45.6, true, 4, 0.85);
  else {
    for (let i = 0; i < 3; i++) g.cone(38 + i * 8.5, 39, 0, 4.5, 4.4, bulkM(rng.pick([[40, 40, 42], [176, 150, 110], [150, 120, 90]] as RGB[]), 21 + i));
    g.box(33.5, 33.6, 0, 62, 34.0, 2.4, { wall: concrete([170, 166, 156], 1), top: solid([180, 176, 168]) });
  }
  for (const [x, y] of [[1.6, 31.4], [32, 31.4], [62.4, 31.4], [32, 47.2]] as Pt[]) lightMast(g, x, y, 18);
  // Landside: sheds, office, gate.
  const doorC = rng.pick(DOORC);
  if (v === 0) {
    const wm = cladding(rng.pick(CLAD), 1.0);
    hall(g, 2, 49.5, 30, 62, 0, 8, wm, {
      front: [6, 12, 18, 24].map((c) => ({ c, w: 4, h: 4.5, col: doorC, kind: 'roll' as OpeningKind })),
      back: [8, 16, 24].map((c) => ({ c, w: 4.5, h: 5, col: doorC, kind: 'roll' as OpeningKind })),
    });
    g.gable(2, 49.5, 30, 62, 8, 2.2, true, sheetRoof(rng.pick(ROOFC), 5), wm, 0.35);
    const oc = concrete(rng.pick(PAL.concrete));
    hall(g, 33.5, 52, 44, 62, 0, 9.9, floors(oc, 3, FLOOR, rng.pick(GLASS)), { front: [{ c: 38.75, w: 2, h: 2.4, kind: 'glass' }] });
    roofFlat(g, rng, 33.5, 52, 44, 62, 9.9, oc, 1);
    g.box(36, 54.5, 9.9, 41.5, 59.5, 12.6, { wall: ribbon(solid([220, 220, 214]), 10.5, 12.1, [44, 60, 78], 0.6, 1.2), top: solid([180, 180, 176]) });
    // Gate with canopy and booths.
    g.box(47.5, 55.5, 5.2, 63.4, 60.5, 5.7, { wall: solid([200, 60, 44]), top: solid([220, 222, 224]) });
    for (const x of [47.8, 55.5, 63.1]) for (const y of [55.8, 60.2]) post(g, x, y, 0, 5.2, 0.3, solid([200, 200, 196]));
    g.box(54.6, 57, 0, 56.4, 59, 2.6, { wall: ribbon(solid([226, 226, 220]), 1.1, 2.2, [44, 60, 78], 0.7, 0.8), top: solid([200, 60, 44]) });
    lorry(g, rng, 51.5, 56.3, false, true, 'container', 12);
    if (rng.chance(0.7)) lorry(g, rng, 59.5, 56.3, false, true, rng.pick(['box', 'container'] as LorryKind[]), 12);
  } else {
    for (const x0 of [2, 24]) {
      const wm = rng.chance(0.5) ? brick(rng.pick(PAL.brick)) : cladding(rng.pick(CLAD), 1.0);
      hall(g, x0, 50, x0 + 20, 62, 0, 7.5, wm, {
        front: [x0 + 5, x0 + 15].map((c) => ({ c, w: 4, h: 4.2, col: doorC, kind: 'roll' as OpeningKind })),
        back: [x0 + 4, x0 + 10, x0 + 16].map((c) => ({ c, w: 3.4, h: 4.2, col: doorC, kind: 'roll' as OpeningKind })),
      });
      g.gable(x0, 50, x0 + 20, 62, 7.5, 2.4, true, sheetRoof(rng.pick(ROOFC), 0), wm, 0.35);
    }
    const sil = concrete([196, 192, 182], 4);
    for (let i = 0; i < 3; i++) g.cylinder(49.5 + i * 5.2, 56, 0, 17, 2.5, sil, solid([150, 148, 142]));
    g.box(47, 54.5, 17, 62.5, 57.5, 20, { wall: cladding(rng.pick(CLAD)), top: solid([150, 152, 154]) });
    for (let i = 0; i < 2; i++) lorry(g, rng, 46 + i * 6, 47.5, true, rng.chance(0.5), rng.pick(['tanker', 'flat', 'box'] as LorryKind[]), 11);
  }
}

// =================================================================== airports

/** A painted strip in a rotated frame: a along (ux, uy), b across. */
interface Strip { cx: number; cy: number; ux: number; uy: number; hl: number; hw: number }

interface Field {
  S: number;
  mirror: boolean;
  grass: RGB;
  runway: Strip;
  taxis: Strip[];
  apron: (x: number, y: number) => boolean;
  /** Apron paint (stand lines etc.) in design coordinates; pw is about one pixel in meters. */
  mark?: (x: number, y: number, pw: number) => RGB | null;
}

const RW_WHITE: RGB = [234, 234, 228];

function stripAB(st: Strip, x: number, y: number): [number, number] {
  const dx = x - st.cx, dy = y - st.cy;
  return [dx * st.ux + dy * st.uy, -dx * st.uy + dy * st.ux];
}

function runwayPx(ctx: ShadeCtx, out: ShadeOut, a: number, b: number, hl: number, hw: number): void {
  const A = Math.abs(a), B = Math.abs(b);
  const pw = 0.55 / ctx.res;
  if (B > hw - 0.3 && fr(a / 4) * 4 < Math.max(0.3, pw)) { set(out, [255, 244, 200]); glow(out, [255, 240, 190]); return; }
  if (A > hl - 0.35 && fr(b / 1.5) * 1.5 < Math.max(0.3, pw)) { set(out, [120, 230, 120]); glow(out, [90, 255, 110]); return; }
  let white = false;
  if (B > hw - 0.55 - Math.max(0.22, pw) && B < hw - 0.55) white = true;
  else if (A > hl - 4.6 && A < hl - 1.2 && B > 0.5 && B < hw - 1.0 && fr((B - 0.5) / 0.85) < 0.55) white = true;
  else if (A > hl - 1.0 && A < hl - 0.95 + Math.max(0.2, pw)) white = true;
  else if (A > hl - 9.0 && A < hl - 5.5) {
    // Pseudo designation glyphs (two per end).
    const lb = b * Math.sign(a) + 2.2;
    const gi = lb < 1.8 ? 0 : lb > 2.4 && lb < 4.2 ? 1 : -1;
    if (gi >= 0) {
      const cx = Math.floor((lb - gi * 2.4) / 0.6), cy = Math.floor((hl - 5.5 - A) / 0.7);
      white = cx >= 0 && cx < 3 && cy >= 0 && cy < 5 && glyphOn(a > 0 ? 3 : 5, gi, cx, 4 - cy);
    }
  } else if (A > hl - 12.5 && A < hl - 10 && B > 1.3 && B < 2.5) white = true;
  else if (A > hl - 16.5 && A < hl - 14.5 && B > 1.3 && B < 2.3) white = true;
  else if (A > hl - 23 && A < hl - 18 && B > 1.5 && B < 3.0) white = true;
  else if (B < Math.max(0.15, pw * 0.5) && A < hl - 24 && fr(a / 4.5) < 0.55) white = true;
  if (white) { set(out, RW_WHITE, 0.97 + nz(ctx) * 0.06); return; }
  let k = 1 + (nz(ctx, 9) - 0.5) * 0.08;
  k *= 0.97 + hv(a / 7, b / 3, 41) * 0.06;
  if (A > hl - 26 && A < hl - 5 && B < 2.4 && hv(a / 1.8, b / 0.45, 77) < 0.45) k *= 0.84;
  set(out, [72, 74, 78], k);
}

function taxiPx(ctx: ShadeCtx, out: ShadeOut, a: number, b: number, hw: number): void {
  const B = Math.abs(b), pw = 0.55 / ctx.res;
  if (B > hw - 0.25 && fr(a / 3.5) * 3.5 < Math.max(0.3, pw)) { set(out, [90, 130, 255]); glow(out, [60, 110, 255]); return; }
  if (B < Math.max(0.12, pw * 0.5)) { set(out, YEL); return; }
  if (B > hw - 0.55 && B < hw - 0.55 + Math.max(0.15, pw * 0.6)) { set(out, YEL, 0.92); return; }
  set(out, [88, 90, 94], 1 + (nz(ctx, 9) - 0.5) * 0.08);
}

/** One ground material for the whole airfield: grass, runway, taxiways and aprons with markings. */
function fieldM(f: Field): Material {
  const apronM = slabM([182, 180, 172], 5, 0.25);
  const rw = f.runway;
  return (ctx, out) => {
    const x = f.mirror ? f.S - ctx.s : ctx.s, y = ctx.t;
    const [a, b] = stripAB(rw, x, y);
    if (Math.abs(a) <= rw.hl && Math.abs(b) <= rw.hw) { runwayPx(ctx, out, a, b, rw.hl, rw.hw); return; }
    for (const t of f.taxis) {
      const [ta, tb] = stripAB(t, x, y);
      if (Math.abs(ta) <= t.hl && Math.abs(tb) <= t.hw) { taxiPx(ctx, out, ta, tb, t.hw); return; }
    }
    if (Math.abs(a) <= rw.hl + 1.0 && Math.abs(b) <= rw.hw + 1.0) { set(out, [160, 158, 148], 1 + (nz(ctx) - 0.5) * 0.08); return; }
    if (f.apron(x, y)) {
      const m = f.mark ? f.mark(x, y, 0.55 / ctx.res) : null;
      if (m) { set(out, m); return; }
      apronM(ctx, out);
      return;
    }
    set(out, f.grass, ((Math.floor(b / 4) & 1) === 1 ? 1.05 : 0.97) * (1 + (nz(ctx, 3) - 0.5) * 0.14));
  };
}

// ------------------------------------------------------------- aircraft

interface Livery { body: RGB; tail: RGB; stripe: RGB; belly: RGB; accent: RGB }

const LIVERIES: Livery[] = [
  { body: [240, 240, 238], tail: [196, 40, 40], stripe: [196, 40, 40], belly: [184, 188, 194], accent: [240, 200, 60] },
  { body: [236, 238, 242], tail: [32, 72, 150], stripe: [32, 72, 150], belly: [170, 176, 186], accent: [110, 170, 220] },
  { body: [242, 242, 240], tail: [30, 130, 90], stripe: [240, 170, 40], belly: [196, 196, 196], accent: [240, 170, 40] },
  { body: [228, 232, 238], tail: [240, 140, 30], stripe: [60, 60, 70], belly: [128, 134, 144], accent: [250, 214, 90] },
  { body: [244, 244, 242], tail: [110, 50, 140], stripe: [110, 50, 140], belly: [190, 190, 200], accent: [230, 70, 130] },
  { body: [240, 240, 238], tail: [24, 40, 80], stripe: [200, 60, 50], belly: [176, 180, 186], accent: [220, 220, 216] },
];

type PlaneKind = 'jet' | 'regional' | 'light';

/** Lofted body along the heading: rings at distance a with radius r centred at height z. */
function loft(sc: SC, rings: { a: number; r: number; z: number }[], W: (a: number, b: number, z: number) => Vec3, hx: number, hy: number, n: number, m: Material, front: Material, back: Material): void {
  const bx = -hy, by = hx;
  const ang = (j: number): number => (j / n) * Math.PI * 2;
  const P = (i: number, j: number): Vec3 => W(rings[i].a, Math.cos(ang(j)) * rings[i].r, rings[i].z + Math.sin(ang(j)) * rings[i].r);
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let j = 0; j < n; j++) {
      const am = ang(j + 0.5);
      if (Math.sin(am) < -0.8) continue;
      const s0 = Math.sin(ang(j)), s1 = Math.sin(ang(j + 1));
      sc.poly([P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)], m, 'other',
        [[rings[i].a, s0], [rings[i + 1].a, s0], [rings[i + 1].a, s1], [rings[i].a, s1]], [bx * Math.cos(am), by * Math.cos(am), Math.sin(am)]);
    }
  }
  const cap = (i: number, cm: Material, sg: number): void => {
    const pts: Vec3[] = [];
    for (let j = 0; j < n; j++) pts.push(P(i, j));
    sc.poly(pts, cm, 'other', pts.map((_, j) => [Math.cos(ang(j)), Math.sin(ang(j))] as [number, number]), [hx * sg, hy * sg, 0]);
  };
  cap(0, back, -1);
  cap(rings.length - 1, front, 1);
}

function fuselageM(liv: Livery, L: number, light: boolean): Material {
  return (ctx, out) => {
    const f = ctx.s / L, t = ctx.t;
    if (!light && f > 0.405 && f < 0.455 && t > 0.12 && t < 0.62) { set(out, [40, 52, 66]); return; }
    if (light && f > 0.1 && f < 0.3 && t > 0.3) { set(out, [52, 66, 82], 0.9 + t * 0.2); return; }
    if (t < -0.42) { set(out, liv.belly, 1 + (nz(ctx) - 0.5) * 0.04); return; }
    if (t > -0.24 && t < -0.04 && f > -0.44 && f < 0.47) { set(out, liv.stripe); return; }
    if (!light && t > 0.06 && t < 0.3 && f > -0.36 && f < 0.37 && fr(ctx.s / 1.1) > 0.3) { set(out, [52, 64, 78]); glow(out, WARM, 0.8); return; }
    set(out, liv.body, 1 + (nz(ctx) - 0.5) * 0.03);
  };
}


/** Two-blade propeller at hub p, blades across (bx, by) and vertical. */
function propeller(sc: SC, p: Vec3, bx: number, by: number, pr: number): void {
  const pm = solid([46, 46, 50]);
  rod(sc, [p[0] - bx * pr, p[1] - by * pr, p[2]], [p[0] + bx * pr, p[1] + by * pr, p[2]], 0.14, pm);
  post(sc, p[0], p[1], p[2] - pr, p[2] + pr, 0.12, pm);
  sc.ellipsoid(p[0], p[1], p[2], 0.18, 0.18, 0.18, solid([70, 70, 74]));
}

/** Parked aircraft centred at (cx, cy), nose toward (hx, hy) (unit vector), length L. */
function plane(sc: SC, cx: number, cy: number, hx: number, hy: number, L: number, kind: PlaneKind, liv: Livery): void {
  const bx = -hy, by = hx;
  const W = (a: number, b: number, z: number): Vec3 => [cx + hx * a + bx * b, cy + hy * a + by * b, z];
  const P2 = (a: number, b: number): Pt => [cx + hx * a + bx * b, cy + hy * a + by * b];
  const light = kind === 'light', jet = kind === 'jet';
  const r = L * (light ? 0.07 : 0.058);
  const gear = light ? 0.55 : jet ? r * 0.85 : r * 0.7;
  const zc = gear + r;
  const prof: [number, number, number][] = light
    ? [[-0.5, 0.18, 0.4], [-0.25, 0.5, 0.25], [0.0, 1, 0.1], [0.22, 1, 0], [0.4, 0.85, -0.05], [0.5, 0.45, -0.1]]
    : [[-0.5, 0.12, 0.62], [-0.42, 0.42, 0.42], [-0.3, 0.82, 0.12], [-0.18, 1, 0], [0.3, 1, 0], [0.4, 0.88, -0.05], [0.46, 0.6, -0.12], [0.5, 0.16, -0.2]];
  loft(sc, prof.map(([f, rr, zo]) => ({ a: f * L, r: rr * r, z: zc + zo * r })), W, hx, hy, 10, fuselageM(liv, L, light), solid(light ? [60, 60, 62] : liv.body), solid(liv.body));
  // Wings.
  const wc = mix(liv.body, [176, 182, 190], 0.45);
  const wingM = solid(wc, 0.03), edgeM = solid(scale(wc, 0.8));
  const zw = jet ? zc - 0.55 * r : zc + 0.85 * r;
  const span = jet ? 0.47 * L : light ? 0.55 * L : 0.52 * L;
  const [rLE, rTE, tLE, tTE] = jet ? [0.1, -0.14, -0.13, -0.22] : light ? [0.08, -0.06, 0.06, -0.04] : [0.07, -0.08, 0.04, -0.03];
  for (const sg of [-1, 1]) {
    prism(sc, [P2(rLE * L, 0), P2(tLE * L, sg * span), P2(tTE * L, sg * span), P2(rTE * L, 0)], zw - 0.12, zw + 0.12, edgeM, wingM);
    if (jet) {
      const re = 0.033 * L, b = sg * 0.17 * L, ez = zw - 0.12 - re, len = 0.16 * L, a0 = 0.11 * L;
      const eng = (a: number, bb: number, z: number): Vec3 => W(a, b + bb, z);
      loft(sc, [{ a: a0 - len, r: re * 0.6, z: ez }, { a: a0 - len * 0.8, r: re * 0.95, z: ez }, { a: a0 - len * 0.2, r: re, z: ez }, { a: a0, r: re * 0.88, z: ez }],
        eng, hx, hy, 8, solid([206, 208, 212], 0.03), solid([44, 46, 50]), solid([96, 98, 102]));
    } else if (!light) {
      const re = 0.03 * L, b = sg * 0.17 * L, ez = zw - 0.1, a0 = 0.16 * L;
      const eng = (a: number, bb: number, z: number): Vec3 => W(a, b + bb, z);
      loft(sc, [{ a: -0.07 * L, r: re * 0.5, z: ez }, { a: 0, r: re, z: ez }, { a: a0 - 0.6, r: re, z: ez }, { a: a0, r: re * 0.55, z: ez }],
        eng, hx, hy, 8, solid(liv.body, 0.03), solid([50, 50, 54]), solid(liv.body));
      propeller(sc, eng(a0 + 0.1, 0, ez), bx, by, 0.1 * L);
    }
  }
  if (light) propeller(sc, W(0.5 * L + 0.1, 0, zc - 0.1 * r), bx, by, 0.1 * L);
  // Tail fin and stabilizers.
  const zr = zc + 0.45 * r, finH = (jet ? 0.19 : light ? 0.16 : 0.17) * L, zt = zr + finH;
  const fin: [number, number][] = [[-0.47 * L, zr], [-0.3 * L, zr], [-0.43 * L, zt], [-0.5 * L, zt]];
  const finM: Material = (ctx, out) => {
    const u = (ctx.t - zr) / finH, w = ctx.s / L + 0.5;
    set(out, Math.abs(u - (0.25 + w * 3)) < 0.12 && u > 0.08 ? liv.accent : liv.tail, 1 + (nz(ctx) - 0.5) * 0.03);
  };
  const th = light ? 0.08 : 0.12;
  for (const sg of [-1, 1]) sc.poly(fin.map(([a, z]) => W(a, sg * th, z)), finM, 'other', fin.map(([a, z]) => [a, z] as [number, number]), [bx * sg, by * sg, 0]);
  sc.poly([W(-0.5 * L, -th, zt), W(-0.43 * L, -th, zt), W(-0.43 * L, th, zt), W(-0.5 * L, th, zt)], solid(liv.tail), 'other');
  sc.poly([W(-0.3 * L, -th, zr), W(-0.3 * L, th, zr), W(-0.43 * L, th, zt), W(-0.43 * L, -th, zt)], solid(scale(liv.tail, 0.85)), 'other', undefined, [hx * finH, hy * finH, 0.13 * L]);
  const tz = kind === 'regional' ? zt - 0.06 : zc + 0.3 * r;
  const ts = (kind === 'regional' ? 0.14 : 0.17) * L;
  const [sr0, sr1, st0, st1] = kind === 'regional' ? [-0.5, -0.43, -0.5, -0.465] : [-0.48, -0.38, -0.5, -0.455];
  for (const sg of [-1, 1]) prism(sc, [P2(sr1 * L, 0), P2(st1 * L, sg * ts), P2(st0 * L, sg * ts), P2(sr0 * L, 0)], tz - 0.08, tz + 0.08, edgeM, solid(kind === 'regional' ? liv.tail : wc, 0.03));
  // Landing gear.
  const tire: BoxMats = { wall: solid([36, 36, 38]), top: solid([46, 46, 48]) };
  const strut = solid([170, 170, 172]);
  const ng = W(0.36 * L, 0, 0);
  post(sc, ng[0], ng[1], 0.3, zc - r * 0.7, 0.14, strut);
  sc.box(ng[0] - 0.22, ng[1] - 0.22, 0, ng[0] + 0.22, ng[1] + 0.22, 0.55, tire);
  for (const sg of [-1, 1]) {
    const mg = W(-0.06 * L, sg * (jet ? 0.11 * L : light ? 0.22 * L : r * 1.1), 0);
    post(sc, mg[0], mg[1], 0.4, jet ? zw : light ? zc : zw - 0.3, 0.16, strut);
    const ws = light ? 0.25 : 0.45;
    sc.box(mg[0] - ws, mg[1] - ws, 0, mg[0] + ws, mg[1] + ws, light ? 0.5 : 0.9, tire);
  }
}

// ------------------------------------------------------------- airport buildings and vehicles

function controlTower(sc: SC, x: number, y: number, h: number, r: number, style: number): void {
  const shaftC: RGB = style === 0 ? [206, 202, 194] : [226, 228, 230];
  const shaft: Material = (ctx, out) => {
    const k = fr((ctx.s + Math.PI) / (Math.PI * 2) * 4);
    if (style === 0 && k < 0.07 && ctx.t > 2.5) { set(out, [60, 76, 92]); return; }
    if (style === 1 && fr(ctx.t / 3.3) < 0.12) { set(out, [170, 60, 50]); return; }
    set(out, shaftC, (ctx.t < 0.6 ? 0.85 : 1) * (1 + (nz(ctx) - 0.5) * 0.05));
  };
  sc.cylinder(x, y, 0, h, r, shaft, solid([180, 180, 176]));
  const cr = r * 1.8;
  sc.cylinder(x, y, h, 1.4, cr * 0.9, solid([196, 196, 192]), solid([150, 150, 146]));
  const glassM: Material = (ctx, out) => {
    const t = ctx.t;
    if (t < 0.25 || t > 2.75 || fr((ctx.s * 8) / Math.PI) < 0.12) { set(out, [70, 74, 80]); return; }
    set(out, [72, 118, 136], 0.85 + (t / 3) * 0.3);
    glow(out, [120, 230, 200], 0.6);
  };
  sc.cylinder(x, y, h + 1.4, 3.0, cr, glassM, solid([90, 92, 96]));
  sc.cylinder(x, y, h + 4.4, 0.55, cr * 1.1, solid([86, 88, 92]), solid([110, 112, 116]));
  post(sc, x + cr * 0.3, y, h + 4.95, h + 8.5, 0.14, solid([200, 200, 196]));
  sc.ellipsoid(x + cr * 0.3, y, h + 8.6, 0.2, 0.2, 0.2, redLight);
  sc.box(x - cr * 0.5 - 0.15, y - 1.1, h + 5.4, x - cr * 0.5 + 0.15, y + 1.1, h + 5.8, { wall: solid([70, 70, 74]), top: solid([90, 90, 94]) });
  post(sc, x - cr * 0.5, y, h + 4.95, h + 5.4, 0.12, solid([90, 90, 94]));
}

function hangar(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, h: number, doorSide: 'front' | 'left', barrel: boolean): void {
  const c = rng.pick(CLAD);
  const wall = cladding(c, 1.0);
  const doorC = rng.pick([[200, 200, 196], [150, 156, 160], [176, 166, 140]] as RGB[]);
  const along = doorSide === 'front' ? x1 - x0 : y1 - y0;
  const mid = doorSide === 'front' ? (x0 + x1) / 2 : (y0 + y1) / 2;
  const half = (along - 2) / 2;
  const open = rng.chance(0.6);
  const list: Opening[] = open
    ? [{ c: mid - half / 2, w: half, h: h - 1.2, kind: 'open' }, { c: mid + half / 2, w: half, h: h - 1.2, col: doorC, kind: 'roll' }]
    : [{ c: mid, w: along - 2, h: h - 1.2, col: doorC, kind: 'roll' }];
  hall(sc, x0, y0, x1, y1, 0, h, wall, doorSide === 'front' ? { front: list } : { left: list, back: [{ c: x0 + 2, w: 1, h: 2.2, col: [90, 96, 104], kind: 'man' }] });
  const roofM = sheetRoof(rng.pick(ROOFC), 0);
  const alongX = doorSide === 'left';
  if (barrel) barrelRoof(sc, x0, y0, x1, y1, h, Math.min(5, (alongX ? y1 - y0 : x1 - x0) * 0.2), roofM, wall, alongX, 10);
  else sc.gable(x0, y0, x1, y1, h, Math.min(3.5, (alongX ? y1 - y0 : x1 - x0) * 0.14), alongX, roofM, wall, 0.4);
}

function bridgeSide(z: number): Material {
  return (ctx, out) => {
    const t = ctx.t - z;
    if (t > 1.2 && t < 2.0 && fr(ctx.s / 1.4) > 0.12) { set(out, [62, 80, 98], 0.9 + (t - 1.2) * 0.3); glow(out, WARM, 0.6); return; }
    set(out, [198, 200, 204], (fr(t / 0.5) < 0.12 ? 0.9 : 1) * (1 + (nz(ctx) - 0.5) * 0.04));
  };
}

/** Passenger boarding bridge from a rotunda at (x0, y0) to a cab at (x1, y1); floor at z. */
function jetBridge(sc: SC, x0: number, y0: number, x1: number, y1: number, z: number): void {
  sc.cylinder(x0, y0, 0, z, 0.45, solid([150, 150, 152]));
  sc.cylinder(x0, y0, z, 2.9, 1.6, cladding([196, 198, 202], 0, true), solid([170, 172, 176]));
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1;
  const ex = x1 - (dx / L) * 1.5, ey = y1 - (dy / L) * 1.5;
  beam(sc, [x0 + (dx / L) * 1.2, y0 + (dy / L) * 1.2, z + 0.1], [ex, ey, z + 0.1], 2.3, 2.6, bridgeSide(z + 0.1), solid([176, 178, 182]));
  const lx = x0 + dx * 0.72, ly = y0 + dy * 0.72;
  post(sc, lx, ly, 0.6, z + 0.1, 0.35, solid([120, 122, 126]));
  sc.box(lx - 1.1, ly - 0.45, 0, lx + 1.1, ly + 0.45, 0.65, { wall: solid([50, 50, 52]), top: solid([70, 70, 72]) });
  sc.box(x1 - 1.5, y1 - 1.5, z, x1 + 1.5, y1 + 1.5, z + 2.9, { wall: cladding([186, 188, 192], 0, true), top: solid([150, 152, 156]) });
}

/** Baggage tug pulling a short train of carts along x or y. */
function baggageTrain(sc: SC, rng: Rng, x: number, y: number, alongX: boolean, n: number): void {
  const tugC = rng.pick([YEL, [230, 230, 226], [220, 120, 30]] as RGB[]);
  const B = (a0: number, a1: number, z0: number, z1: number, m: BoxMats, hw = 0.7): void => {
    if (alongX) sc.box(x + a0, y - hw, z0, x + a1, y + hw, z1, m);
    else sc.box(x - hw, y + a0, z0, x + hw, y + a1, z1, m);
  };
  B(0, 2.2, 0.2, 1.2, { wall: solid(tugC), top: solid(scale(tugC, 0.9)) });
  B(0.3, 1.0, 1.2, 1.8, { wall: solid([60, 70, 80]), top: solid(tugC) }, 0.6);
  for (let i = 0; i < n; i++) {
    const a = -1.0 - i * 2.4;
    B(a - 1.9, a, 0.3, 0.5, { wall: solid([70, 72, 76]), top: solid([90, 92, 96]) });
    B(a - 1.8, a - 0.1, 0.5, 1.4, { wall: solid(rng.pick([[60, 90, 140], [180, 60, 50], [90, 90, 96], [200, 170, 70]] as RGB[])), top: solid([150, 150, 150]) }, 0.62);
  }
}

/** Multi-level parking garage with dark open decks and cars on the roof. */
function garage(sc: SC, rng: Rng, x0: number, y0: number, x1: number, y1: number, levels: number): void {
  const fh = 3.0, H = levels * fh;
  const inner: Material = (ctx, out) => {
    const t = ctx.t, lv = Math.floor(t / fh), lt = t - lv * fh;
    if (lt > 0.3 && lt < 1.45) {
      const f = fr(ctx.s / 2.6);
      const r = hv(ctx.s / 2.6, lv, 31);
      if (r < 0.65 && f > 0.15 && f < 0.85) { set(out, PAL.car[Math.floor(r * 97) % PAL.car.length], lt > 1.0 ? 0.5 : 0.7); return; }
    }
    if (lt > fh - 0.5 && fr(ctx.s / 3) < 0.25) { set(out, [230, 230, 210]); glow(out, [255, 250, 220], 0.8); return; }
    set(out, [44, 46, 50], 0.8 + lt * 0.08);
  };
  sc.box(x0 + 0.6, y0 + 0.6, 0, x1 - 0.6, y1 - 0.6, H - 0.4, { wall: inner });
  const conc = concrete([200, 196, 188], 1.35);
  for (let i = 1; i <= levels; i++) parapetR(sc, x0, y0, x1, y1, i * fh - 0.45, conc, 1.4, 0.4);
  const col = solid([180, 176, 168]);
  for (let x = x0 + 0.2; x <= x1 - 0.2 + 0.01; x += (x1 - x0 - 0.4) / Math.max(1, Math.round((x1 - x0) / 8))) {
    post(sc, x, y0 + 0.2, 0, H - 0.45, 0.4, col);
    post(sc, x, y1 - 0.2, 0, H - 0.45, 0.4, col);
  }
  for (let y = y0 + 0.2; y <= y1 - 0.2 + 0.01; y += (y1 - y0 - 0.4) / Math.max(1, Math.round((y1 - y0) / 8))) {
    post(sc, x0 + 0.2, y, 0, H - 0.45, 0.4, col);
    post(sc, x1 - 0.2, y, 0, H - 0.45, 0.4, col);
  }
  const mx = (x0 + x1) / 2;
  const rows = [{ a0: y0 + 1, a1: y1 - 1, b0: x0 + 0.4, b1: mx - 3 }, { a0: y0 + 1, a1: y1 - 1, b0: mx + 3, b1: x1 - 0.4 }];
  sc.flat(x0 + 0.4, y0 + 0.4, x1 - 0.4, y1 - 0.4, H - 0.4, lotM(rows, false, 2.6, [120, 122, 124]), 'roof');
  parkRow(sc, rng, x0 + 0.5, y0 + 1, mx - 3, y1 - 1, false, 0.7, H - 0.4);
  parkRow(sc, rng, mx + 3, y0 + 1, x1 - 0.5, y1 - 1, false, 0.6, H - 0.4);
  sc.box(x1 - 4.5, y1 - 4.5, 0, x1 - 0.5, y1 - 0.5, H + 3, { wall: ribbon(concrete([186, 182, 174], 3), 0.8, H + 2.2, [70, 100, 120], 0.6, 1.2), top: solid([150, 150, 146]) });
  for (const y of [y0 + 6, (y0 + y1) / 2, y1 - 8]) lampPost(sc, mx, y, 4, H - 0.4);
}

function windsock(sc: SC, x: number, y: number): void {
  post(sc, x, y, 0, 5, 0.1, solid([200, 200, 196]));
  sc.box(x, y - 0.25, 4.3, x + 2.0, y + 0.25, 4.85, { wall: stripes([236, 120, 30], [240, 240, 236], 0.5), top: solid([236, 120, 30]) });
}

// ------------------------------------------------------------- airport (4x4)

function airport(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const mir = v === 1;
  const g = view(sc, mir);
  const k = Math.SQRT1_2;
  // Runway along the diagonal from the left corner to the back corner.
  const rw: Strip = { cx: 26, cy: 26, ux: k, uy: -k, hl: 30, hw: 5.5 };
  const along = (a: number, b: number): Pt => [rw.cx + rw.ux * a - rw.uy * b, rw.cy + rw.uy * a + rw.ux * b];
  const [tx, ty] = along(0, 12);
  const [c1x, c1y] = along(20, 6), [c2x, c2y] = along(-20, 6), [c3x, c3y] = along(0, -9);
  const taxis: Strip[] = [
    { cx: tx, cy: ty, ux: k, uy: -k, hl: 22.5, hw: 2.6 },
    { cx: c1x, cy: c1y, ux: k, uy: k, hl: 6.4, hw: 2.4 },
    { cx: c2x, cy: c2y, ux: k, uy: k, hl: 6.4, hw: 2.4 },
    { cx: c3x, cy: c3y, ux: k, uy: k, hl: 4.0, hw: 2.4 },
  ];
  const term = { x0: 42, y0: 45, x1: 62, y1: 56 };
  const p1: Pt = [31.5, 51], p2: Pt = [50.5, 36];
  sc.ground(0, 0, S, S, fieldM({
    S, mirror: mir, grass: jitter(PAL.grass, 0.08, rng.next()), runway: rw, taxis,
    apron: (x, y) => (x + y > 72.7 && y < 57.4) || (x > 2.5 && x < 21.5 && y > 2 && y < 23) || (x > 24 && x < 37 && y > 1.5 && y < 9.5) || (x > 1.5 && x < 11 && y > 25 && y < 35),
    mark: (x, y, pw) => {
      const lw = Math.max(0.18, pw * 0.5);
      if (Math.abs(y - p1[1]) < lw && x > 22 && x < 41) return YEL;
      if (Math.abs(x - 40.7) < lw * 1.6 && Math.abs(y - p1[1]) < 1.3) return YEL;
      if (Math.abs(x - p2[0]) < lw && y > 30 && y < 44.5) return YEL;
      if (Math.abs(x - 12) < lw && y > 14.5 && y < 23) return YEL;
      if (Math.abs(x + y - 76.2) < lw * 1.4 && fr(x / 2) < 0.5 && y < 57) return [220, 60, 50];
      return null;
    },
  }));
  // Parking lot in front of the terminal.
  g.ground(38, 57.4, S, S, lotM([{ a0: 39, a1: S - 0.6, b0: 58.2, b1: 63.4 }], true), 0.02);
  parkRow(g, rng, 39, 58.2, S - 0.6, 63.4, true, 0.6);
  for (let x = 2; x < 36; x += 7) tree(g, rng, x + 1.5, 61, 0.55);
  // Terminal.
  const { x0, y0, x1, y1 } = term;
  if (v === 0) {
    const glass = rng.pick(PAL.curtain);
    const cw = curtainWall(glass, 4, { mullion: 1.6, spandrel: [206, 206, 200], lit: 0.5 });
    hall(g, x0, y0, x1, y1, 0, 8, cw, { front: [{ c: 52, w: 4.5, h: 2.8, kind: 'glass' }], left: [{ c: 51, w: 3, h: 2.8, kind: 'glass' }] });
    roofFlat(g, rng, x0, y0, x1, y1, 8, solid([206, 206, 200]), 3);
    g.box(x0 + 3, y1, 3.6, x1 - 3, y1 + 2.2, 3.85, { wall: solid([200, 204, 208]), top: solid([214, 218, 222]) });
    const [bg, fg] = signColors(rng);
    g.box(x0 + 5, y1, 5.4, x1 - 5, y1 + 0.25, 6.6, { wall: glyphSign(bg, fg, rng.int(0, 999), 5.4, 6.6), top: solid(scale(bg, 0.7)) });
  } else {
    const wallM = stucco(rng.pick(PAL.stucco));
    const win = windows(wallM, standardWindows(rng, 2, { floorH: 3.6, winH: 1.8, glass: rng.pick(GLASS) }));
    hall(g, x0, y0, x1, y1, 0, 7.2, win, { front: [{ c: 52, w: 4, h: 2.8, kind: 'glass' }], left: [{ c: 51, w: 3, h: 2.8, kind: 'glass' }] });
    g.hip(x0, y0, x1, y1, 7.2, 2.8, metalRoof(rng.pick([[120, 64, 50], [70, 90, 100], [96, 100, 104]] as RGB[])), 0.5);
    g.box(49.5, 50, 9.0, 54.5, 53, 11.5, { wall: ribbon(wallM, 9.6, 11.0, [60, 90, 110], 0.6, 1.0), top: solid([90, 94, 98]) });
    const [bg, fg] = signColors(rng);
    g.box(46, y1, 3.4, 58, y1 + 0.25, 4.5, { wall: glyphSign(bg, fg, rng.int(0, 999), 3.4, 4.5), top: solid(scale(bg, 0.7)) });
  }
  // Back side: control tower, hangar, fuel farm, windsock.
  hall(g, 25, 2.5, 36, 9, 0, 6.6, floors(concrete(rng.pick(PAL.concrete)), 2, FLOOR, rng.pick(GLASS)));
  roofFlat(g, rng, 25, 2.5, 36, 9, 6.6, solid([200, 196, 188]), 0);
  controlTower(g, 30.5, 5.8, 17, 1.6, v);
  hangar(g, rng, 3, 2.5, 21, 14.5, 7, 'front', v === 0);
  for (const y of [27.5, 31]) hcyl(g, true, 2.5, 9.5, y, 1.6, 1.4, solid([226, 226, 220], 0.03), solid([200, 200, 196]), 10);
  windsock(g, 4, 38);
  // Aircraft.
  plane(g, p1[0], p1[1], 1, 0, v === 0 ? 18 : 20, v === 0 ? 'regional' : 'jet', LIVERIES[rng.int(0, LIVERIES.length - 1)]);
  plane(g, p2[0], p2[1], 0, -1, 9, 'light', LIVERIES[rng.int(0, LIVERIES.length - 1)]);
  plane(g, 12, 19.5, 0, 1, 8.5, 'light', LIVERIES[rng.int(0, LIVERIES.length - 1)]);
  lorry(g, rng, 34.5, 39.4, true, true, 'tanker', 9);
  baggageTrain(g, rng, 39.5, 57.0 - 2, true, 2);
  lightMast(g, 40, 43.5, 12);
}

// ------------------------------------------------------------- international airport (6x6)

function airportLarge(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const mir = v === 1;
  const g = view(sc, mir);
  const rw: Strip = { cx: 48, cy: 9, ux: 1, uy: 0, hl: 45, hw: 6 };
  const taxis: Strip[] = [
    { cx: 44, cy: 21.5, ux: 1, uy: 0, hl: 38, hw: 2.6 },
    { cx: 8, cy: 18, ux: 0, uy: 1, hl: 4.5, hw: 2.4 },
    { cx: 44, cy: 18, ux: 0, uy: 1, hl: 4.5, hw: 2.4 },
    { cx: 80, cy: 18, ux: 0, uy: 1, hl: 4.5, hw: 2.4 },
  ];
  const stands = [13, 36, 59];
  const termY = 59;
  sc.ground(0, 0, S, S, fieldM({
    S, mirror: mir, grass: jitter(PAL.grass, 0.08, rng.next()), runway: rw, taxis,
    apron: (x, y) => y > 24.2 && y < termY + 0.5 && x > 1 && x < 95,
    mark: (x, y, pw) => {
      const lw = Math.max(0.18, pw * 0.5);
      for (const s of stands) {
        if (Math.abs(x - s) < lw && y > 26 && y < 57) return YEL;
        if (Math.abs(y - 56.4) < lw * 1.6 && Math.abs(x - s) < 1.6) return YEL;
        if (Math.abs(Math.abs(x - s) - 11.5) < lw && y > 30 && y < 58) return [220, 60, 50];
      }
      if (Math.abs(y - 25.0) < lw && x < 78) return YEL;
      if (Math.abs(y - 58.0) < lw && fr(x / 2) < 0.5) return [236, 236, 230];
      return null;
    },
  }));
  // Terminal.
  const tx0 = 2, tx1 = 72, ty1 = 76, th = 12;
  const glass = rng.pick(PAL.curtain);
  const cw = curtainWall(glass, 4, { mullion: 1.8, spandrel: v === 0 ? [214, 214, 208] : undefined, lit: 0.55 });
  hall(g, tx0, termY, tx1, ty1, 0, th, cw, { front: [16, 37, 58].map((c) => ({ c, w: 5, h: 3, kind: 'glass' as OpeningKind })) });
  if (v === 0) {
    barrelRoof(g, tx0, termY, tx1, ty1, th, 3.2, sheetRoof([196, 202, 208], 6), solid([206, 210, 214]), true, 10, 0.8);
  } else {
    roofFlat(g, rng, tx0, termY, tx1, ty1, th, solid([210, 210, 206]), 4);
    g.box(26, 62, th, 48, 73, th + 5, { wall: curtainWall(glass, 2.5, { mullion: 1.2, lit: 0.6 }), top: solid([190, 194, 198]) });
    for (let x = 27; x < 47; x += 4) g.box(x, 63, th + 5, x + 2, 72, th + 5.6, { wall: solid([170, 174, 178]), top: solid([200, 214, 220]) });
  }
  g.box(tx0 + 4, ty1, 5.2, tx1 - 4, ty1 + 3.6, 5.5, { wall: solid([196, 200, 204]), top: solid([214, 218, 222]) });
  for (let x = tx0 + 6; x < tx1 - 4; x += 8) post(g, x, ty1 + 3.3, 0, 5.2, 0.3, solid([196, 200, 204]));
  const [bg, fg] = signColors(rng);
  g.box(24, ty1, 7.2, 50, ty1 + 0.3, 9.2, { wall: glyphSign(bg, fg, rng.int(0, 999), 7.2, 9.2), top: solid(scale(bg, 0.7)) });
  // Curbside road and surface parking.
  const curbM: Material = (ctx, out) => {
    const y = ctx.t;
    if (Math.abs(y - 82.3) < Math.max(0.1, 0.28 / ctx.res) && fr(ctx.s / 3) < 0.5) { set(out, [236, 236, 230]); return; }
    set(out, ASPH, 1 + (nz(ctx, 9) - 0.5) * 0.1);
  };
  g.ground(0, 79.6, 78, 85.2, curbM, 0.02);
  g.box(0.3, 85.2, 0, 78, 85.6, 0.15, { wall: solid([150, 148, 142]), top: solid([190, 186, 178]) });
  bus(g, rng, 8, 81, 12, true);
  for (const x of [26, 31, 44, 49, 62]) if (rng.chance(0.7)) taxi(g, rng, x, 83.6, true);
  const lot = [{ a0: 2, a1: 76, b0: 86.2, b1: 90.6 }, { a0: 2, a1: 76, b0: 91, b1: 95.4 }];
  g.ground(0.3, 85.6, 78, S - 0.3, lotM(lot, true), 0.02);
  parkRow(g, rng, 2, 86.2, 76, 90.6, true, 0.65);
  parkRow(g, rng, 2, 91, 76, 95.4, true, 0.55);
  // Parking garage, control tower and hangar on the right.
  garage(g, rng, 79.5, 60, 95.4, 95.4, 4);
  hall(g, 81, 25.5, 94.5, 34, 0, 6.6, floors(concrete(rng.pick(PAL.concrete)), 2, FLOOR, rng.pick(GLASS)));
  roofFlat(g, rng, 81, 25.5, 94.5, 34, 6.6, solid([200, 196, 188]), 1);
  controlTower(g, 87.5, 29.8, v === 0 ? 38 : 34, 2.2, v);
  hangar(g, rng, 80, 37, 95.1, 56, 13, 'left', v === 0);
  // Jets at the stands with boarding bridges.
  const L = 24;
  const free = v === 1 ? rng.int(0, 2) : -1;
  stands.forEach((s, i) => {
    const cy = 56 - L / 2;
    if (i !== free) {
      plane(g, s, cy, 0, 1, L, 'jet', LIVERIES[rng.int(0, LIVERIES.length - 1)]);
      jetBridge(g, s - 7.5, termY - 1.8, s - 4.4, cy + 0.36 * L, 2.6);
      if (rng.chance(0.7)) baggageTrain(g, rng, s + 4.2, cy + 4, false, rng.int(1, 3));
      if (rng.chance(0.5)) lorry(g, rng, s + 8.5, cy - 9.5, false, true, 'tanker', 9);
    } else {
      jetBridge(g, s - 7.5, termY - 1.8, s - 6.5, termY - 7.5, 2.6);
      baggageTrain(g, rng, s + 2, 40, false, 3);
    }
  });
  // A smaller jet taxiing toward the runway.
  plane(g, v === 0 ? 30 : 58, 21.5, v === 0 ? -1 : 1, 0, 19, rng.chance(0.5) ? 'jet' : 'regional', LIVERIES[rng.int(0, LIVERIES.length - 1)]);
  for (const x of [24.5, 47.5, 70.5]) lightMast(g, x, 58.6, 16);
  for (const x of [8, 70]) tree(g, rng, x, 78.4, 0.5);
}

// =================================================================== registry

export const TRANSPORT_GENERATORS: BuildingGenerator[] = [
  { kind: 'bus-stop', sizes: [1], variants: 3, build: (sc, rng, _size, v) => busStop(sc, rng, v % 3) },
  { kind: 'subway-station', sizes: [1], variants: 3, build: (sc, rng, _size, v) => subway(sc, rng, v % 3) },
  { kind: 'rail-station', sizes: [2], variants: 2, build: (sc, rng, _size, v) => railStation(sc, rng, v % 2) },
  { kind: 'freight-yard', sizes: [3], variants: 2, build: (sc, rng, _size, v) => freightYard(sc, rng, v % 2) },
  { kind: 'seaport', sizes: [4], variants: 2, build: (sc, rng, _size, v) => seaport(sc, rng, v % 2) },
  { kind: 'airport', sizes: [4], variants: 2, build: (sc, rng, _size, v) => airport(sc, rng, v % 2) },
  { kind: 'airport-large', sizes: [6], variants: 2, build: (sc, rng, _size, v) => airportLarge(sc, rng, v % 2) },
];
