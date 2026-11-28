/**
 * Commercial building generators.
 *  - com-1 (1x1): main-street shops, twin storefronts, diners, gas stations, mini marts,
 *    burger joints and small offices.
 *  - com-2 (2x2): strip malls, mid-rise office blocks, hotels and department stores.
 *  - com-3 (2x2..4x4): downtown skyscrapers with podiums, setbacks and varied crowns.
 * All coordinates are meters in the footprint-local frame (x, y in [0, S], z up);
 * the street-facing front of the lot is the +y edge.
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix, scale } from '../color';
import {
  brick, concrete, curtainWall, foliage, gravelRoof, lawn, metalRoof, paving, pool, set, solid, stripes, stucco, windows,
} from '../materials';
import type { FaceInfo, Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, lotGrass, lotPaved, parapet, smallTree, standardWindows, waterTank } from './kit';

// ------------------------------------------------------------------ small utils

const INV32 = 1 / 4294967296;
const h01 = (a: number, b: number, seed: number): number => hash2(a, b, seed) * INV32;
/** Per-pixel noise in [0,1). */
const grain = (ctx: ShadeCtx, seed = 0): number => h01(ctx.px, ctx.py, seed + ctx.info.seed);
const dim = (out: ShadeOut, k: number): void => { out.r *= k; out.g *= k; out.b *= k; };
const glow = (out: ShadeOut, c: RGB, k = 1): void => { out.er = c[0] * k; out.eg = c[1] * k; out.eb = c[2] * k; };
const WARM: RGB = [255, 212, 140];
const COOL: RGB = [228, 232, 210];

type Side = FaceInfo['side'];
type Pt = [number, number];
interface Rect { x0: number; y0: number; x1: number; y1: number }
const R = (x0: number, y0: number, x1: number, y1: number): Rect => ({ x0, y0, x1, y1 });
const grow = (r: Rect, o: number): Rect => R(r.x0 - o, r.y0 - o, r.x1 + o, r.y1 + o);
/** Inset each side: left (-x), back (-y), right (+x), front (+y). */
const inset = (r: Rect, l: number, b: number, rr: number, f: number): Rect => R(r.x0 + l, r.y0 + b, r.x1 - rr, r.y1 - f);
const W = (r: Rect): number => r.x1 - r.x0;
const D = (r: Rect): number => r.y1 - r.y0;
const cxOf = (r: Rect): number => (r.x0 + r.x1) / 2;
const cyOf = (r: Rect): number => (r.y0 + r.y1) / 2;
const sideOf = (nx: number, ny: number): Side => (ny > 0.9 ? 'front' : ny < -0.9 ? 'back' : 'side');
const lum = (c: RGB): number => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;

// ------------------------------------------------------------------ palettes

const SHOP_GLASS: RGB[] = [[58, 84, 100], [50, 72, 90], [66, 92, 108], [54, 80, 86], [72, 88, 104]];
const TRIM: RGB[] = [[236, 232, 220], [52, 50, 48], [40, 58, 68], [96, 44, 36], [44, 70, 54], [212, 204, 186]];
const SIGN_LIGHT: RGB[] = [[252, 248, 236], [255, 228, 96], [250, 250, 250]];
const SIGN_DARK: RGB[] = [[36, 36, 40], [168, 32, 30], [28, 58, 140]];
const BRAND: RGB[] = [[204, 44, 40], [32, 92, 176], [36, 140, 72], [232, 160, 24], [124, 44, 140], [20, 140, 150]];
const GOODS: RGB[] = [[204, 72, 60], [232, 192, 72], [72, 132, 192], [92, 164, 92], [224, 224, 214], [196, 112, 172], [232, 142, 60]];
const SIDEWALK: RGB = [198, 194, 184];
const LOT_GREY: RGB = [170, 167, 160];
const ASPHALT: RGB = [84, 86, 90];
const STONE: RGB[] = [[214, 204, 180], [200, 190, 168], [188, 176, 150], [222, 214, 196], [176, 170, 160], [196, 172, 140]];
const GRANITE: RGB[] = [[170, 120, 110], [150, 104, 92], [128, 120, 116], [118, 128, 120], [182, 150, 128]];
const METAL: RGB[] = [[150, 156, 162], [120, 126, 134], [172, 176, 180], [96, 100, 108]];

function signColors(rng: Rng): [RGB, RGB] {
  const bg = jitter(rng.pick(PAL.sign), 0.1, rng.next());
  return [bg, lum(bg) > 150 ? rng.pick(SIGN_DARK) : rng.pick(SIGN_LIGHT)];
}

// ------------------------------------------------------------------ materials

/** Pseudo-glyph (3x5 cells) built from random strokes: lettering-like, never real text. */
function glyphOn(seed: number, gi: number, cx: number, cy: number): boolean {
  const g = hash2(gi, 4211, seed);
  if (gi > 0 && (g & 7) === 0) return false; // word space
  const m = (g >>> 3) & 0xff;
  return ((m & 1) !== 0 && cx === 0) || ((m & 2) !== 0 && cx === 2) || ((m & 4) !== 0 && cy === 4)
    || ((m & 8) !== 0 && cy === 2) || ((m & 16) !== 0 && cy === 0) || ((m & 32) !== 0 && cx === 1 && cy > 0 && cy < 4)
    || ((m & 64) !== 0 && cx === 0 && cy >= 2) || ((m & 128) !== 0 && cx === 2 && cy <= 2) || m === 0 && cy === 2;
}

/** A line of glyphs: a = along the text from its start, b = across from its bottom, cell size in meters. */
function glyphText(a: number, b: number, cell: number, n: number, seed: number): boolean {
  if (a < 0 || b < 0 || b >= cell * 5) return false;
  const adv = cell * 4;
  const gi = Math.floor(a / adv);
  if (gi >= n) return false;
  const cx = Math.floor((a - gi * adv) / cell);
  return cx < 3 && glyphOn(seed, gi, cx, Math.floor(b / cell));
}

interface SignOpts { z0: number; z1: number; border?: RGB; vertical?: boolean; glow?: boolean }

/** Sign face with a border and centered pseudo-lettering scaled to the board size. */
function glyphSign(bg: RGB, fg: RGB, seed: number, o: SignOpts): Material {
  const h = o.z1 - o.z0;
  const brd = o.border ?? scale(bg, 0.62);
  const lit = o.glow !== false;
  return (ctx, out) => {
    const len = ctx.info.len;
    const lt = ctx.t - o.z0;
    const bw = Math.min(0.14, Math.min(h, len) * 0.09);
    if (lt < bw || lt > h - bw || ctx.s < bw || ctx.s > len - bw) { set(out, brd); return; }
    let on = false;
    if (!o.vertical) {
      const cell = (h * 0.56) / 5, adv = cell * 4;
      const n = Math.max(1, Math.floor((len - h * 0.4) / adv));
      on = glyphText(ctx.s - (len - (n * adv - cell)) / 2, lt - h * 0.22, cell, n, seed);
    } else {
      const cell = (len * 0.6) / 3, adv = cell * 6;
      const n = Math.max(1, Math.floor((h - len * 0.4) / adv));
      const a = h - lt - (h - (n * adv - cell)) / 2;
      const gi = Math.floor(a / adv);
      if (a >= 0 && gi < n) {
        const ry = Math.floor((a - gi * adv) / cell);
        const cx = Math.floor((ctx.s - len * 0.2) / cell);
        on = ry < 5 && cx >= 0 && cx < 3 && glyphOn(seed, gi, cx, 4 - ry);
      }
    }
    if (on) { set(out, fg); if (lit) glow(out, fg); return; }
    set(out, bg, 1 + (grain(ctx) - 0.5) * 0.05);
    if (lit) glow(out, bg, 0.35);
  };
}

/** Billboard poster: colored field, a big disc and a line of glyphs. */
function poster(rng: Rng, z0: number, z1: number): Material {
  const bg = rng.pick(PAL.sign), acc = rng.pick(PAL.sign.filter((c) => c !== bg));
  const fg = lum(bg) > 150 ? rng.pick(SIGN_DARK) : rng.pick(SIGN_LIGHT);
  const seed = rng.int(0, 99999);
  const h = z1 - z0;
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0;
    if (lt < 0.15 || lt > h - 0.15 || ctx.s < 0.15 || ctx.s > len - 0.15) { set(out, [238, 236, 230]); return; }
    const dx = ctx.s - len * 0.76, dy = lt - h * 0.52;
    if (dx * dx + dy * dy < (h * 0.34) ** 2) { set(out, acc); glow(out, acc, 0.5); return; }
    const cell = h * 0.11;
    if (glyphText(ctx.s - len * 0.08, lt - h * 0.38, cell, Math.floor((len * 0.5) / (cell * 4)), seed)) { set(out, fg); glow(out, fg, 0.6); return; }
    set(out, bg, 1 + (grain(ctx) - 0.5) * 0.04);
    glow(out, bg, 0.3);
  };
}

/** Storefront glass pixel with reflections, display goods and night glow. */
function shopGlass(ctx: ShadeCtx, out: ShadeOut, g: RGB, vf: number, ls: number, seed: number, goods: boolean): void {
  if (goods && vf < 0.42) {
    const r = h01(Math.floor(ls / 0.6), Math.floor(vf * 5), seed);
    if (r < 0.5) { set(out, mix(g, GOODS[Math.floor(r * 97) % GOODS.length], 0.6)); glow(out, WARM, 0.85); return; }
  }
  const streak = (((ls * 0.8 + vf * 2.4) % 3.1) + 3.1) % 3.1 < 0.45;
  set(out, g, 0.78 + vf * 0.34 + (streak ? 0.24 : 0) + (grain(ctx) - 0.5) * 0.04);
  glow(out, WARM, 0.7 + vf * 0.3);
}

interface ShopOpts {
  sides?: Side[];
  /** Storefront height above z0. */
  h?: number;
  z0?: number;
  glass?: RGB;
  frame?: RGB;
  /** Mullion spacing. */
  mull?: number;
  door?: 'center' | 'many' | 'none';
  goods?: boolean;
}

/** Ground-floor storefront glazing on the chosen sides; `upper` everywhere else. */
function shopWall(upper: Material, o: ShopOpts = {}): Material {
  const sides = o.sides ?? ['front'];
  const h = o.h ?? 3;
  const z0 = o.z0 ?? 0;
  const g = o.glass ?? SHOP_GLASS[0];
  const frame = o.frame ?? [60, 60, 62];
  const kick = scale(frame, 0.8);
  const mull = o.mull ?? 2;
  const door = o.door ?? 'center';
  const goods = o.goods ?? true;
  return (ctx, out) => {
    const lt = ctx.t - z0;
    const len = ctx.info.len;
    if (lt < 0 || lt >= h || !sides.includes(ctx.info.side) || ctx.s < 0.3 || ctx.s > len - 0.3) { upper(ctx, out); return; }
    if (lt < 0.35) { set(out, kick, 1 + (grain(ctx) - 0.5) * 0.05); return; }
    if (lt > h - 0.3) { set(out, frame); return; }
    const span = len - 0.6;
    const bays = Math.max(1, Math.round(span / mull));
    const bw = span / bays;
    const ls = ctx.s - 0.3;
    const bi = Math.min(bays - 1, Math.floor(ls / bw));
    const f = ls - bi * bw;
    if (f < 0.12 || f > bw - 0.12) { set(out, frame); return; }
    const isDoor = door === 'center' ? bi === Math.floor(bays / 2) : door === 'many' ? bi % 3 === 1 : false;
    const vf = (lt - 0.35) / (h - 0.65);
    if (isDoor && lt < 2.3) {
      if (Math.abs(f - bw / 2) < 0.07 || lt > 2.2) { set(out, frame); return; }
      shopGlass(ctx, out, scale(g, 0.8), vf, ls, ctx.info.seed, false);
      return;
    }
    if (h > 2.9 && Math.abs(lt - 2.35) < 0.07) { set(out, frame); return; }
    shopGlass(ctx, out, g, vf, ls, ctx.info.seed + bi, goods && !isDoor);
  };
}

interface RibbonOpts { band: Material; glass: RGB; glassFrac?: number; mull?: number; z0?: number; z1?: number; lit?: number; mullC?: RGB }

/** Horizontal ribbon windows between solid spandrel bands. */
function ribbonWall(o: RibbonOpts): Material {
  const gf = o.glassFrac ?? 0.55, mull = o.mull ?? 1.5;
  const z0 = o.z0 ?? 0, z1 = o.z1 ?? 1e9, lit = o.lit ?? 0.4;
  const mc = o.mullC ?? scale(o.glass, 0.5);
  const g0 = (1 - gf) * 0.55, g1 = g0 + gf;
  return (ctx, out) => {
    const t = ctx.t - z0;
    if (t < 0 || ctx.t > z1 || ctx.s < 0.35 || ctx.s > ctx.info.len - 0.35) { o.band(ctx, out); return; }
    const fl = Math.floor(t / FLOOR);
    const tf = t / FLOOR - fl;
    if (tf < g0 || tf > g1) { o.band(ctx, out); return; }
    const col = Math.floor(ctx.s / mull);
    if ((ctx.s / mull) % 1 < 0.1) { set(out, mc); return; }
    const vf = (tf - g0) / gf;
    const hv = h01(fl, col, ctx.info.seed + 13);
    set(out, o.glass, 0.8 + vf * 0.3 + (hv - 0.5) * 0.12);
    if (vf > 0.84) dim(out, 0.78);
    if (hv < lit) glow(out, WARM, 0.7 + hv * 0.5);
  };
}

interface PierOpts { stone: Material; glass: RGB; spandrel: RGB; bay: number; pier: number; z0?: number; z1?: number; lit?: number; sf?: number }

/** Vertical stone piers with recessed window columns and dark spandrels (art-deco / postmodern). */
function pierWall(o: PierOpts): Material {
  const z0 = o.z0 ?? 0, z1 = o.z1 ?? 1e9, lit = o.lit ?? 0.35, sf = o.sf ?? 0.3;
  return (ctx, out) => {
    const t = ctx.t - z0;
    if (t < 0 || ctx.t > z1) { o.stone(ctx, out); return; }
    const len = ctx.info.len;
    const nb = Math.max(1, Math.round(len / o.bay));
    const bw = len / nb;
    const bi = Math.floor(ctx.s / bw);
    const f = ctx.s - bi * bw;
    const half = o.pier / 2;
    if (f < half || f > bw - half) { o.stone(ctx, out); return; }
    const fl = Math.floor(t / FLOOR), tf = t / FLOOR - fl;
    if (tf < sf) { set(out, o.spandrel, 0.95 + grain(ctx) * 0.08); return; }
    if (bw - o.pier > 1.7 && Math.abs(f - bw / 2) < 0.08) { set(out, o.spandrel, 0.85); return; }
    const vf = (tf - sf) / (1 - sf);
    const hv = h01(fl, bi, ctx.info.seed + 29);
    set(out, o.glass, 0.8 + vf * 0.3 + (hv - 0.5) * 0.14);
    if (vf > 0.86) dim(out, 0.75);
    if (hv < lit) glow(out, WARM, 0.7 + hv * 0.5);
  };
}

/** Horizontal louvers for mechanical penthouses. */
function louver(c: RGB): Material {
  return (ctx, out) => set(out, c, ((ctx.t / 0.4) % 1 < 0.3 ? 0.78 : 1) + (grain(ctx) - 0.5) * 0.04);
}

/** Asphalt parking with stall divider lines. alongX: stalls side by side along x. */
interface Stalls { x0: number; y0: number; x1: number; y1: number; w: number; alongX: boolean }
function lotMat(rows: Stalls[], base: RGB = ASPHALT, line: RGB = [224, 224, 212]): Material {
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    for (const r of rows) {
      if (x < r.x0 - 0.15 || x > r.x1 + 0.15 || y < r.y0 || y > r.y1) continue;
      const u = r.alongX ? x - r.x0 : y - r.y0;
      const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
      const k = Math.round(u / r.w) * r.w;
      if (k >= -0.01 && k <= lim + 0.01 && Math.abs(u - k) < 0.13) { set(out, line); return; }
    }
    const stain = h01(Math.floor(x / 1.4), Math.floor(y / 1.4), 51);
    set(out, base, (stain > 0.92 ? 0.86 : 1) + (grain(ctx, 9) - 0.5) * 0.08);
  };
}

/** Rooftop helipad: dark pad, painted ring and an abstract landing mark. */
function helipadMat(cx: number, cy: number, r: number): Material {
  return (ctx, out) => {
    const dx = ctx.s - cx, dy = ctx.t - cy;
    const d = Math.hypot(dx, dy);
    if (d > r) { set(out, [96, 98, 100], 1 + (grain(ctx) - 0.5) * 0.06); return; }
    if (d > r * 0.78 && d < r * 0.9) { set(out, [236, 200, 64]); return; }
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if ((ay < r * 0.42 && ax > r * 0.18 && ax < r * 0.32) || (ax < r * 0.32 && ay < r * 0.07)) { set(out, [240, 240, 236]); return; }
    set(out, [66, 70, 74], 1 + (grain(ctx) - 0.5) * 0.05);
  };
}

/** Stainless diner skin: fluting, colored stripes and a ribbon of windows. */
function dinerSkin(metal: RGB, stripe: RGB, glass: RGB, h: number): Material {
  return (ctx, out) => {
    const t = ctx.t;
    if (t < 0.3) { set(out, scale(stripe, 0.55)); return; }
    if ((t > 0.55 && t < 0.85) || (t > h - 0.5 && t < h - 0.2)) { set(out, stripe); return; }
    if (t > 1.05 && t < 2.4) {
      if ((ctx.s / 1.2) % 1 < 0.12) { set(out, metal, 1.1); return; }
      set(out, glass, 0.82 + ((t - 1.05) / 1.35) * 0.34);
      glow(out, WARM);
      return;
    }
    set(out, metal, ((ctx.s / 0.2) % 1 < 0.4 ? 1.07 : 0.95) + (grain(ctx) - 0.5) * 0.04);
  };
}

/** Wrap a planar wall material onto a cylinder (s = arc length, t = absolute z). */
function arc(m: Material, rad: number, z0: number, z1: number): Material {
  const circ = Math.PI * 2 * rad;
  return (ctx, out) => {
    ctx.s = (ctx.s + Math.PI) * rad + 0.5;
    ctx.t += z0;
    ctx.info.len = circ + 1;
    ctx.info.height = z1;
    m(ctx, out);
  };
}

const lampMat: Material = (ctx, out) => { set(out, [244, 240, 214]); glow(out, [255, 238, 190]); };
const beaconMat: Material = (ctx, out) => { set(out, [220, 40, 36]); glow(out, [255, 60, 40]); out.unlit = true; };
const hedgeTop = foliage([74, 118, 54], 5);

// ------------------------------------------------------------------ geometry helpers

/** Extrude a convex CCW polygon (seen from above). */
function prism(sc: Scene, pts: Pt[], z0: number, z1: number, wall: Material, top?: Material): void {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 1e-6) continue;
    const nx = (by - ay) / l, ny = -(bx - ax) / l;
    sc.wall(ax, ay, bx, by, z0, z1, nx, ny, wall, sideOf(nx, ny));
  }
  if (top) sc.poly(pts.map(([x, y]) => [x, y, z1] as Vec3), top, 'roof');
}

/** Chamfered rectangle (octagon), CCW. */
function octo(r: Rect, c: number): Pt[] {
  return [[r.x0 + c, r.y0], [r.x1 - c, r.y0], [r.x1, r.y0 + c], [r.x1, r.y1 - c], [r.x1 - c, r.y1], [r.x0 + c, r.y1], [r.x0, r.y1 - c], [r.x0, r.y0 + c]];
}

type Shape = 'rect' | 'cham' | 'round';

/** A tower volume of the given plan shape. */
function mass(sc: Scene, r: Rect, z0: number, z1: number, shape: Shape, wall: Material, top?: Material, ch = 3): void {
  if (shape === 'rect') sc.box(r.x0, r.y0, z0, r.x1, r.y1, z1, { wall, top });
  else if (shape === 'cham') prism(sc, octo(r, Math.min(ch, W(r) * 0.3, D(r) * 0.3)), z0, z1, wall, top);
  else {
    const rad = Math.min(W(r), D(r)) / 2;
    sc.cylinder(cxOf(r), cyOf(r), z0, z1 - z0, rad, arc(wall, rad, z0, z1), top);
  }
}

/** Projecting band (cornice / belt course) following a mass outline. */
function band(sc: Scene, r: Rect, z: number, h: number, o: number, shape: Shape, m: Material, ch = 3): void {
  mass(sc, grow(r, o), z, z + h, shape, m, m, ch + o * 0.42);
}

/** Four-sided pyramid roof from explicit triangles (robust for square plans). */
function pyramid(sc: Scene, r: Rect, z: number, h: number, m: Material, o = 0.1): void {
  const x0 = r.x0 - o, y0 = r.y0 - o, x1 = r.x1 + o, y1 = r.y1 + o;
  const cx = cxOf(r), cy = cyOf(r), zt = z + h;
  const tri = (a: Vec3, b: Vec3, out: Vec3): void => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sl = Math.hypot(Math.hypot(cx - (a[0] + b[0]) / 2, cy - (a[1] + b[1]) / 2), h);
    sc.poly([a, b, [cx, cy, zt]], m, 'roof', [[0, 0], [len, 0], [len / 2, sl]], out);
  };
  tri([x0, y1, z], [x1, y1, z], [0, 1, 1]);
  tri([x0, y0, z], [x1, y0, z], [0, -1, 1]);
  tri([x0, y0, z], [x0, y1, z], [-1, 0, 1]);
  tri([x1, y0, z], [x1, y1, z], [1, 0, 1]);
}

/** Sloped awning on a wall edge (a->b, outward normal n). z = top attachment height. */
function awning(sc: Scene, ax: number, ay: number, bx: number, by: number, nx: number, ny: number,
  z: number, depth: number, drop: number, m: Material, cap: Material, valance = 0.3): void {
  const ox = nx * depth, oy = ny * depth;
  const len = Math.hypot(bx - ax, by - ay);
  const sl = Math.hypot(depth, drop);
  sc.poly([[ax, ay, z], [bx, by, z], [bx + ox, by + oy, z - drop], [ax + ox, ay + oy, z - drop]], m, 'roof',
    [[0, 0], [len, 0], [len, sl], [0, sl]], [nx, ny, 1.5]);
  sc.wall(ax + ox, ay + oy, bx + ox, by + oy, z - drop - valance, z - drop, nx, ny, m, sideOf(nx, ny));
  const ex = (bx - ax) / len, ey = (by - ay) / len;
  for (const [px, py, s] of [[ax, ay, -1], [bx, by, 1]] as [number, number, number][]) {
    sc.poly([[px, py, z], [px + ox, py + oy, z - drop], [px + ox, py + oy, z - drop - valance], [px, py, z - drop - valance * 0.5]],
      cap, 'side', undefined, [ex * s, ey * s, 0]);
  }
}

/** Flat projecting canopy slab with a fascia. */
function canopy(sc: Scene, r: Rect, z: number, th: number, fascia: Material, top: Material): void {
  sc.box(r.x0, r.y0, z, r.x1, r.y1, z + th, { wall: fascia, top });
}

function signPanel(sc: Scene, r: Rect, z0: number, z1: number, bg: RGB, fg: RGB, seed: number, vertical = false): void {
  sc.box(r.x0, r.y0, z0, r.x1, r.y1, z1, { wall: glyphSign(bg, fg, seed, { z0, z1, vertical }), top: solid(scale(bg, 0.7)) });
}

function post(sc: Scene, x: number, y: number, z0: number, z1: number, w: number, m: Material): void {
  sc.box(x - w / 2, y - w / 2, z0, x + w / 2, y + w / 2, z1, { wall: m, top: m });
}

/** Parking-lot light pole. */
function lamp(sc: Scene, x: number, y: number, h = 6, alongX = true): void {
  const steel = solid([92, 96, 100]);
  post(sc, x, y, 0, h, 0.18, steel);
  const hx = alongX ? 0.7 : 0.22, hy = alongX ? 0.22 : 0.7;
  sc.box(x - hx, y - hy, h - 0.2, x + hx, y + hy, h, { wall: lampMat, top: steel });
}

/** Car with optional base height (roof decks). */
function carAt(sc: Scene, rng: Rng, x: number, y: number, z: number, alongX: boolean): void {
  const c = rng.pick(PAL.car);
  const L = 4.2, Wd = 1.8;
  const hx = alongX ? L / 2 : Wd / 2, hy = alongX ? Wd / 2 : L / 2;
  const body = solid(c, 0.04);
  sc.box(x - hx, y - hy, z + 0.25, x + hx, y + hy, z + 1.0, { wall: body, top: body });
  const cab = solid(mix(c, [40, 50, 60], 0.55), 0.04);
  const cx = alongX ? hx * 0.5 : hx - 0.05, cy = alongX ? hy - 0.05 : hy * 0.5;
  sc.box(x - cx, y - cy, z + 1.0, x + cx, y + cy, z + 1.45, { wall: cab, top: solid(c) });
}

/** Fill a stall row with parked cars. */
function parkCars(sc: Scene, rng: Rng, r: Stalls, fill: number, z = 0): void {
  const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
  const n = Math.floor(lim / r.w + 0.01);
  for (let i = 0; i < n; i++) {
    if (!rng.chance(fill)) continue;
    const u = (i + 0.5) * r.w;
    if (r.alongX) carAt(sc, rng, r.x0 + u, (r.y0 + r.y1) / 2 + rng.range(-0.25, 0.25), z, false);
    else carAt(sc, rng, (r.x0 + r.x1) / 2 + rng.range(-0.25, 0.25), r.y0 + u, z, true);
  }
}

function dumpster(sc: Scene, rng: Rng, x: number, y: number, alongX = true): void {
  const c = rng.pick([[52, 104, 66], [44, 72, 132], [96, 78, 56], [120, 120, 120]] as RGB[]);
  const hx = alongX ? 0.95 : 0.6, hy = alongX ? 0.6 : 0.95;
  sc.box(x - hx, y - hy, 0, x + hx, y + hy, 1.25, { wall: solid(c, 0.08), top: solid(scale(c, 0.7)) });
}

function crates(sc: Scene, rng: Rng, x: number, y: number): void {
  const wood = solid([150, 118, 80], 0.1);
  const n = rng.int(1, 3);
  for (let i = 0; i < n; i++) {
    const dx = rng.range(-0.8, 0.8), dy = rng.range(-0.6, 0.6), s = rng.range(0.45, 0.6);
    sc.box(x + dx - s, y + dy - s, 0, x + dx + s, y + dy + s, s * 1.4, { wall: wood, top: solid([168, 136, 96], 0.1) });
  }
}

/** Concrete planter with a hedge on top. */
function planter(sc: Scene, r: Rect, h = 0.55): void {
  sc.box(r.x0, r.y0, 0, r.x1, r.y1, h, { wall: concrete([178, 174, 166], 1), top: hedgeTop });
  if (W(r) > 0.9 && D(r) > 0.9) sc.box(r.x0 + 0.15, r.y0 + 0.15, h, r.x1 - 0.15, r.y1 - 0.15, h + 0.35, { wall: hedgeTop, top: hedgeTop });
}

/** Tree kept safely inside the lot (crowns can spread ~4.2x the scale factor from the trunk). */
function tree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75): void {
  const m = Math.min(4.3, 4.3 * k) + 0.35;
  const S = sc.S;
  smallTree(sc, rng, Math.min(S - m, Math.max(m, x)), Math.min(S - m, Math.max(m, y)), k);
}

function flagpole(sc: Scene, rng: Rng, x: number, y: number, h: number): void {
  post(sc, x, y, 0, h, 0.12, solid([210, 210, 214]));
  const c = rng.pick([...PAL.sign, ...PAL.awning]);
  sc.box(x + 0.06, y - 0.04, h - 1.3, x + 1.7, y + 0.04, h - 0.25, { wall: stripes(c, scale(c, 0.75), 0.6), top: solid(c) });
}

function fountain(sc: Scene, cx: number, cy: number, r: number): void {
  const rim = concrete([196, 192, 184], 1);
  sc.cylinder(cx, cy, 0, 0.55, r, rim, solid([200, 196, 188]));
  sc.cylinder(cx, cy, 0, 0.57, r - 0.35, rim, pool());
  sc.cylinder(cx, cy, 0, 1.3, 0.5, rim, pool());
  sc.cylinder(cx, cy, 0, 1.8, 0.18, rim, solid([220, 236, 244]));
}

function sidewalk(sc: Scene, y0: number, x0 = 0, x1 = sc.S): void {
  sc.ground(x0, y0, x1, sc.S, paving(SIDEWALK, 1.2), 0.03);
}

/** HVAC unit with a fan grille on top. */
function hvac(sc: Scene, rng: Rng, x: number, y: number, z: number, w: number, d: number): void {
  const h = rng.range(0.7, 1.3);
  const c: RGB = rng.pick([[190, 192, 190], [176, 178, 172], [204, 204, 198]]);
  const cx = x + w / 2, cy = y + d / 2, rr = Math.min(w, d) * 0.33;
  const top: Material = (ctx, out) => {
    const dd = Math.hypot(ctx.s - cx, ctx.t - cy);
    if (dd < rr) { set(out, [64, 66, 70], dd < rr * 0.3 ? 1.4 : 1); return; }
    set(out, c, 1.04 + (grain(ctx) - 0.5) * 0.04);
  };
  sc.box(x, y, z, x + w, y + d, z + h, { wall: louver(c), top });
}

const skyGlass: Material = (ctx, out) => { set(out, [120, 156, 180], 0.9 + (grain(ctx) - 0.5) * 0.1); glow(out, WARM, 0.6); };

/** Rooftop mechanical clutter: HVAC units, skylights, vents and access hatches, loosely non-overlapping. */
function roofClutter(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, amount = 3): void {
  const placed: Rect[] = [];
  for (let i = 0, tries = 0; i < amount && tries < amount * 6; tries++) {
    const kind = rng.next();
    const w = kind < 0.55 ? rng.range(1.2, 2.4) : kind < 0.75 ? rng.range(1.2, 3.2) : rng.range(0.9, 1.6);
    const d = kind < 0.55 ? rng.range(1.2, 2.2) : kind < 0.75 ? rng.range(0.9, 1.4) : rng.range(0.9, 1.6);
    if (x1 - x0 < w + 1 || y1 - y0 < d + 1) continue;
    const x = rng.range(x0 + 0.5, x1 - w - 0.5), y = rng.range(y0 + 0.5, y1 - d - 0.5);
    const r = R(x - 0.3, y - 0.3, x + w + 0.3, y + d + 0.3);
    if (placed.some((p) => p.x0 < r.x1 && r.x0 < p.x1 && p.y0 < r.y1 && r.y0 < p.y1)) continue;
    placed.push(r);
    i++;
    if (kind < 0.55) hvac(sc, rng, x, y, z, w, d);
    else if (kind < 0.75) sc.box(x, y, z, x + w, y + d, z + 0.35, { wall: solid([210, 210, 204]), top: skyGlass });
    else if (kind < 0.88) {
      for (let k = 0; k < 3; k++) sc.cylinder(x + rng.range(0.2, w - 0.2), y + rng.range(0.2, d - 0.2), z, rng.range(0.4, 0.9), 0.14, solid([150, 152, 154]), solid([60, 60, 62]));
    } else sc.box(x, y, z, x + w, y + d, z + 2.2, { wall: stucco([186, 182, 174]), top: solid([150, 148, 144]) });
  }
}

const ROOFS: RGB[] = [...PAL.flatRoof, [70, 70, 72], [196, 196, 190], [152, 142, 128], [116, 112, 106]];

/** Gravel roof inside a parapet, optionally with an overhanging cornice band. */
function flatRoof(sc: Scene, rng: Rng, r: Rect, z: number, wallM: Material, o: { cornice?: Material; parapetH?: number } = {}): void {
  if (o.cornice) band(sc, r, z - 0.4, 0.4, 0.22, 'rect', o.cornice);
  const ph = o.parapetH ?? 0.6;
  sc.flat(r.x0 + 0.25, r.y0 + 0.25, r.x1 - 0.25, r.y1 - 0.25, z + 0.02, gravelRoof(rng.pick(ROOFS)), 'roof');
  if (ph > 0) parapet(sc, r.x0, r.y0, r.x1, r.y1, z, wallM, ph, 0.28);
}

/** Louvered mechanical penthouse with a few units on top. */
function mech(sc: Scene, rng: Rng, r: Rect, z: number, h: number, c: RGB = [176, 176, 172]): void {
  sc.box(r.x0, r.y0, z, r.x1, r.y1, z + h, { wall: louver(c), top: gravelRoof([140, 140, 136]) });
  if (W(r) > 4 && D(r) > 4 && rng.chance(0.7)) roofClutter(sc, rng, r.x0, r.y0, r.x1, r.y1, z + h, rng.int(1, 2));
}

/** Antenna mast with cross arms and a red beacon. */
function mast(sc: Scene, x: number, y: number, z: number, h: number, w = 0.4): void {
  const steel = solid([176, 178, 184]);
  post(sc, x, y, z, z + h, w, steel);
  for (const f of [0.42, 0.68]) sc.box(x - 1.1, y - 0.07, z + h * f, x + 1.1, y + 0.07, z + h * f + 0.18, { wall: steel });
  post(sc, x, y, z + h, z + h + 0.5, w + 0.2, beaconMat);
}

/** Rooftop billboard on two posts, facing the street. */
function billboard(sc: Scene, rng: Rng, x0: number, x1: number, y: number, z: number): void {
  const steel = solid([90, 92, 96]);
  const z0 = z + 1.2, z1 = z0 + Math.min(3.2, (x1 - x0) * 0.42);
  post(sc, x0 + 0.8, y - 0.3, z, z0 + 0.3, 0.22, steel);
  post(sc, x1 - 0.8, y - 0.3, z, z0 + 0.3, 0.22, steel);
  sc.box(x0, y, z0, x1, y + 0.2, z1, { wall: poster(rng, z0, z1), top: steel });
}

/** Rooftop shrubs (roof gardens) as small foliage blobs at height z. */
function shrub(sc: Scene, rng: Rng, x: number, y: number, z: number, r: number): void {
  sc.ellipsoid(x, y, z + r * 0.7, r, r, r * 0.8, foliage(jitter([78, 124, 54], 0.2, rng.next()), 3));
}

function shopBase(rng: Rng): { base: Material; c: RGB; isBrick: boolean } {
  const isBrick = rng.chance(0.45);
  const c = isBrick ? rng.pick(PAL.brick) : rng.pick([...PAL.stucco, ...PAL.siding.slice(0, 6), [196, 214, 200], [228, 196, 170]] as RGB[]);
  return { base: isBrick ? brick(c) : stucco(c), c, isBrick };
}

// ======================================================================= com-1

/** Small-town shop at the sidewalk: storefront, awning, sign, maybe a corner display and side lot. */
function cornerShop(sc: Scene, rng: Rng): void {
  const S = sc.S;
  if (rng.chance(0.5)) lotPaved(sc, LOT_GREY); else lotGrass(sc, rng);
  sidewalk(sc, S - 3);
  const floors = rng.chance(0.55) ? 2 : 1;
  const w = rng.range(9, 12), d = rng.range(7.5, 10);
  const left = rng.chance(0.5);
  const x0 = left ? 0.6 : S - 0.6 - w, x1 = x0 + w;
  const y1 = S - 3, y0 = y1 - d;
  const { base } = shopBase(rng);
  const trimC = rng.pick(TRIM);
  const trimM = solid(trimC);
  const upper = windows(base, standardWindows(rng, floors, { margin: 0.8, frame: trimC }));
  const glass = rng.pick(SHOP_GLASS);
  const front = shopWall(upper, { glass, frame: trimC, door: 'center' });
  const corner = rng.chance(0.55);
  const sideShop = shopWall(upper, { glass, frame: trimC, door: 'none', sides: ['side'] });
  const zTop = floors === 1 ? 4.6 : floors * FLOOR + 0.5;
  sc.box(x0, y0, 0, x1, y1, zTop, { wall: upper, front, left: corner && !left ? sideShop : upper, right: corner && left ? sideShop : upper });
  if (floors > 1) band(sc, R(x0, y0, x1, y1), FLOOR + 0.85, 0.18, 0.1, 'rect', trimM);
  flatRoof(sc, rng, R(x0, y0, x1, y1), zTop, base, { cornice: rng.chance(0.7) ? trimM : undefined, parapetH: 0.5 });
  if (floors === 1 && rng.chance(0.7)) {
    // Stepped false-front parapet with a coping.
    const xc = (x0 + x1) / 2, cap = solid(scale(trimC, 0.95));
    const fh = rng.range(0.7, 1.1);
    sc.box(x0, y1 - 0.35, zTop, x1, y1, zTop + fh, { wall: base, top: cap });
    const sw = w * rng.range(0.25, 0.4);
    sc.box(xc - sw, y1 - 0.35, zTop + fh, xc + sw, y1, zTop + fh + rng.range(0.6, 0.9), { wall: base, top: cap });
    sc.box(x0 - 0.05, y1 - 0.4, zTop + fh - 0.12, x1 + 0.05, y1 + 0.05, zTop + fh, { wall: cap, top: cap });
  }

  // Awning(s) and sign.
  const ac = rng.pick(PAL.awning);
  const awM = stripes(ac, [238, 234, 222], 0.5);
  const style = rng.int(0, 3);
  if (style <= 1) awning(sc, x0 + 0.3, y1, x1 - 0.3, y1, 0, 1, 3.15, 1.4, 0.65, awM, solid(ac));
  else if (style === 2) {
    const n = Math.max(2, Math.round(w / 3.6));
    const bw = (w - 0.6) / n;
    for (let i = 0; i < n; i++) awning(sc, x0 + 0.3 + i * bw + 0.2, y1, x0 + 0.3 + (i + 1) * bw - 0.2, y1, 0, 1, 3.1, 1.1, 0.7, awM, solid(ac), 0.25);
  } else canopy(sc, R(x0 + 0.3, y1, x1 - 0.3, y1 + 1.3), 2.85, 0.28, solid(ac), metalRoof([170, 172, 176]));
  if (corner) {
    const ex = left ? x1 : x0, nx = left ? 1 : -1;
    awning(sc, ex, y1 - 0.3, ex, y0 + 0.4 + d * 0.35, nx, 0, 3.1, 1.1, 0.6, awM, solid(ac));
  }
  const [sbg, sfg] = signColors(rng);
  signPanel(sc, R(x0 + 1, y1, x1 - 1, y1 + 0.18), 3.3, 4.15, sbg, sfg, rng.int(0, 9999));
  if (floors > 1 && rng.chance(0.5)) {
    const bx = left ? x1 - 0.7 : x0 + 0.7;
    signPanel(sc, R(bx - 0.08, y1 + 0.1, bx + 0.08, y1 + 1.1), 4.5, 6.3, sfg, sbg, rng.int(0, 9999), true);
  }

  // Roof.
  roofClutter(sc, rng, x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 2, zTop, rng.int(1, 2));
  if (floors > 1 && rng.chance(0.3)) waterTank(sc, left ? x0 + 2.2 : x1 - 2.2, y0 + 2.2, zTop);
  else if (floors === 1 && rng.chance(0.3)) billboard(sc, rng, x0 + 1, x1 - 1, y0 + 1.5, zTop);

  // Open side: small lot or service alley.
  const ox0 = left ? x1 + 0.4 : 0.4, ox1 = left ? S - 0.4 : x0 - 0.4;
  if (ox1 - ox0 > 4.6) {
    const n = Math.floor((ox1 - ox0 - 0.4) / 2.7);
    const sx0 = left ? ox0 + 0.2 : ox1 - 0.2 - n * 2.7;
    const row: Stalls = { x0: sx0, y0: y1 - 5.6, x1: sx0 + n * 2.7, y1: y1 - 0.3, w: 2.7, alongX: true };
    sc.ground(ox0, 0.4, ox1, S - 3, lotMat([row]), 0.02);
    parkCars(sc, rng, row, 0.7);
    if (rng.chance(0.6)) dumpster(sc, rng, (ox0 + ox1) / 2, 1.6);
  } else if (ox1 - ox0 > 1.5) {
    sc.ground(ox0, 0.4, ox1, S - 3, paving([150, 148, 142], 1.5), 0.02);
    const ax = (ox0 + ox1) / 2;
    if (ox1 - ox0 > 2.2) dumpster(sc, rng, ax, y0 + 1.5, false);
    if (ox1 - ox0 > 2.8) crates(sc, rng, ax, y0 + 4.5);
  }
  if (y0 > 2.6) {
    dumpster(sc, rng, x0 + w * rng.range(0.25, 0.75), y0 - 1.1);
    if (rng.chance(0.5)) tree(sc, rng, left ? x0 + 1.5 : x1 - 1.5, 1.5, 0.55);
  }
  if (ox1 - ox0 > 2.5 && rng.chance(0.7)) tree(sc, rng, (ox0 + ox1) / 2, S - 1.4, 0.45);
  if (rng.chance(0.5)) lamp(sc, left ? S - 1.2 : 1.2, S - 1.2, 5, false);
}

/** Two attached main-street storefront buildings with cornices. */
function mainStreet(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotPaved(sc, [158, 156, 150]);
  sidewalk(sc, S - 2.8);
  const y1 = S - 2.8;
  const d = rng.range(9, 11);
  const y0 = y1 - d;
  const split = rng.range(0.42, 0.58);
  const xs = [0.6, 0.6 + (S - 1.2) * split, S - 0.6];
  const tallest = { z: 0, x0: 0, x1: 0 };
  for (let i = 0; i < 2; i++) {
    const x0 = xs[i], x1 = xs[i + 1];
    const floors = rng.int(2, 3);
    const { base } = shopBase(rng);
    const trimC = rng.pick(TRIM);
    const trimM = solid(trimC);
    const upper = windows(base, standardWindows(rng, floors, { margin: 0.6, bay: rng.pick([2, 2.3]), winW: 1.1, winH: 1.7, frame: trimC }));
    const front = shopWall(upper, { glass: rng.pick(SHOP_GLASS), frame: trimC, door: 'center', mull: 1.8 });
    const zTop = floors * FLOOR + rng.range(0.4, 1);
    sc.box(x0, y0, 0, x1, y1, zTop, { wall: upper, front });
    band(sc, R(x0, y0, x1, y1), FLOOR - 0.1, 0.25, 0.12, 'rect', trimM);
    flatRoof(sc, rng, R(x0, y0, x1, y1), zTop, base, { cornice: trimM, parapetH: 0.45 });
    if (zTop > tallest.z) Object.assign(tallest, { z: zTop, x0, x1 });
    if (rng.chance(0.65)) {
      const ac = rng.pick(PAL.awning);
      awning(sc, x0 + 0.4, y1, x1 - 0.4, y1, 0, 1, 2.95, 1.3, 0.6, stripes(ac, [238, 234, 222], 0.45), solid(ac));
    }
    const [bg, fg] = signColors(rng);
    signPanel(sc, R(x0 + 0.8, y1, x1 - 0.8, y1 + 0.15), 3.05, 3.85, bg, fg, rng.int(0, 9999));
    roofClutter(sc, rng, x0 + 0.4, y0 + 0.4, x1 - 0.4, y1 - 1.5, zTop, 1);
  }
  if (rng.chance(0.5)) waterTank(sc, (tallest.x0 + tallest.x1) / 2, y0 + 2.4, tallest.z);
  // Back lot.
  if (y0 > 3) {
    const row: Stalls = { x0: 1.2, y0: 0.5, x1: 1.2 + 2.7 * Math.floor((S - 5) / 2.7), y1: y0 - 0.3, w: 2.7, alongX: true };
    if (y0 > 5.5) {
      sc.ground(0.3, 0.3, S - 0.3, y0, lotMat([row]), 0.02);
      parkCars(sc, rng, row, 0.5);
    }
    dumpster(sc, rng, S - 2, Math.max(1.3, y0 - 1.2));
  }
  tree(sc, rng, rng.chance(0.5) ? 2 : S - 2, S - 1.3, 0.45);
  lamp(sc, rng.chance(0.5) ? 1 : S - 1, S - 1.1, 5, false);
}

/** Streamliner diner with rounded ends, pole sign and parking. */
function diner(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const metal: RGB = rng.pick([[200, 206, 212], [214, 214, 206], [190, 198, 206]]);
  const stripe: RGB = rng.pick([[196, 40, 40], [24, 136, 140], [36, 80, 168], [220, 150, 30], [40, 40, 44]]);
  const glass: RGB = rng.pick(SHOP_GLASS);
  const L = rng.range(10.5, 12), Wd = 5.2, rad = Wd / 2;
  const x0 = rng.range(1.2, S - L - 1.6), x1 = x0 + L;
  const y0 = rng.range(2.8, 3.6), y1 = y0 + Wd, yc = (y0 + y1) / 2;
  const hb = 3.4;
  // Parking lot.
  const row: Stalls = { x0: 0.9, y0: y1 + 2.2, x1: 0.9 + 2.7 * 5, y1: S - 0.7, w: 2.7, alongX: true };
  sc.ground(0.4, y1 - 0.5, S - 0.4, S - 0.4, lotMat([row]), 0.02);
  sc.ground(x0 - 0.6, y0 - 0.6, x1 + 0.6, y1 + 0.2, paving(SIDEWALK, 1.2), 0.03);
  parkCars(sc, rng, row, 0.55);
  const skin = dinerSkin(metal, stripe, glass, hb);
  const roof = gravelRoof([150, 150, 148]);
  sc.box(x0 + rad, y0, 0, x1 - rad, y1, hb, { wall: skin, top: roof });
  for (const cx of [x0 + rad, x1 - rad]) sc.cylinder(cx, yc, 0, hb, rad, arc(skin, rad, 0, hb), roof);
  // Roof overhang band.
  const bandM = solid(stripe);
  sc.box(x0 + rad, y0 - 0.3, hb, x1 - rad, y1 + 0.3, hb + 0.35, { wall: bandM, top: metalRoof([186, 188, 190]) });
  for (const cx of [x0 + rad, x1 - rad]) sc.cylinder(cx, yc, hb, 0.35, rad + 0.3, bandM, metalRoof([186, 188, 190]));
  // Vestibule.
  const vx = (x0 + x1) / 2 + rng.range(-1.5, 1.5);
  const vC: RGB = rng.pick([[176, 64, 52], [220, 216, 200], [150, 160, 170]]);
  const vWall: Material = (ctx, out) => {
    if (ctx.info.side === 'front' && Math.abs(ctx.s - ctx.info.len / 2) < 0.55 && ctx.t < 2.2) { shopGlass(ctx, out, glass, ctx.t / 2.2, ctx.s, 3, false); return; }
    set(out, vC, 1 + (grain(ctx) - 0.5) * 0.06);
  };
  sc.box(vx - 1.3, y1, 0, vx + 1.3, y1 + 1.5, 2.9, { wall: vWall, top: solid(scale(vC, 0.8)) });
  sc.box(vx - 1.5, y1, 2.9, vx + 1.5, y1 + 1.7, 3.1, { wall: bandM, top: solid(metal) });
  // Neon roof sign.
  const [bg, fg] = signColors(rng);
  signPanel(sc, R(vx - 2.4, yc - 0.15, vx + 2.4, yc + 0.15), hb + 0.5, hb + 1.7, bg, fg, rng.int(0, 9999));
  post(sc, vx - 1.8, yc, hb + 0.35, hb + 0.5, 0.15, solid([80, 80, 80]));
  post(sc, vx + 1.8, yc, hb + 0.35, hb + 0.5, 0.15, solid([80, 80, 80]));
  // Pole sign at the roadside.
  const px = rng.chance(0.5) ? S - 1.7 : 1.7;
  post(sc, px, S - 1.2, 0, 6.4, 0.3, solid([170, 172, 176]));
  const [pb, pf] = signColors(rng);
  signPanel(sc, R(px - 1.3, S - 1.4, px + 1.3, S - 1.0), 5.2, 6.9, pb, pf, rng.int(0, 9999));
  signPanel(sc, R(px - 0.9, S - 1.35, px + 0.9, S - 1.05), 4.2, 5.0, [30, 30, 34], rng.pick(SIGN_LIGHT), rng.int(0, 9999));
  // Back yard.
  dumpster(sc, rng, x1 - 1.5, 1.2);
  if (rng.chance(0.7)) tree(sc, rng, x0 < S - x1 ? S - 2.4 : 2.4, 2.6, 0.6);
  for (let x = 0.8; x + 1.3 < S - 0.4; x += 1.6) if (Math.abs(x + 0.65 - px) > 1.4) sc.box(x, S - 0.7, 0, x + 1.3, S - 0.4, 0.6, { wall: hedgeTop, top: hedgeTop });
}

/** Gas station: canopy over pump islands, kiosk shop, price sign and cars. */
function gasStation(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, lawn(jitter(PAL.grass, 0.1, rng.next())));
  sc.ground(0.6, 0.6, S - 0.6, S, paving([186, 184, 178], 3), 0.02);
  const brandC = rng.pick(BRAND);
  const second: RGB = rng.chance(0.5) ? [244, 244, 240] : rng.pick([[250, 210, 40], [40, 40, 44]] as RGB[]);
  // Kiosk.
  const kw = rng.range(6.5, 8.5), kd = rng.range(5, 6);
  const kLeft = rng.chance(0.5);
  const kx0 = kLeft ? 1.2 : S - 1.2 - kw, kx1 = kx0 + kw;
  const ky0 = 1.0, ky1 = ky0 + kd;
  const { base } = shopBase(rng);
  const kh = 3.7;
  const kioskWall = shopWall(base, { glass: rng.pick(SHOP_GLASS), frame: [60, 60, 64], door: 'center', h: 2.9 });
  sc.box(kx0, ky0, 0, kx1, ky1, kh, { wall: kioskWall });
  const fasciaM: Material = (ctx, out) => set(out, ctx.t > kh + 0.35 ? second : brandC, 1 + (grain(ctx) - 0.5) * 0.04);
  sc.box(kx0 - 0.2, ky0 - 0.2, kh - 0.7, kx1 + 0.2, ky1 + 0.6, kh + 0.5, { wall: fasciaM, top: gravelRoof([150, 150, 146]) });
  signPanel(sc, R(kx0 + 1.2, ky1 + 0.6, kx1 - 1.2, ky1 + 0.75), kh - 0.6, kh + 0.4, second, brandC, rng.int(0, 9999));
  roofClutter(sc, rng, kx0, ky0, kx1, ky1 - 1, kh + 0.5, 1);
  // Ice chest + trash by the door.
  const sideX = kLeft ? kx1 + 0.9 : kx0 - 0.9;
  sc.box(sideX - 0.5, ky1 - 1.6, 0, sideX + 0.5, ky1 - 0.8, 1.1, { wall: solid([236, 240, 244]), top: solid([90, 140, 200]) });
  if (rng.chance(0.6)) dumpster(sc, rng, sideX, ky0 + 1.2, false);
  // Canopy and pumps.
  const cx0 = rng.range(1.6, 2.6), cx1 = S - rng.range(1.6, 2.6);
  const cy0 = ky1 + rng.range(2.4, 3.0), cy1 = Math.min(S - 1.6, cy0 + 6.2);
  const cz = 4.5, ch = 0.85;
  const fascia: Material = (ctx, out) => {
    const lt = ctx.t - cz;
    set(out, lt > ch * 0.3 && lt < ch * 0.62 ? brandC : second, 1 + (grain(ctx) - 0.5) * 0.03);
    glow(out, COOL, 0.4);
  };
  canopy(sc, R(cx0, cy0, cx1, cy1), cz, ch, fascia, metalRoof([214, 214, 210]));
  const [sb, sf] = [brandC, second];
  signPanel(sc, R((cx0 + cx1) / 2 - 2, cy1, (cx0 + cx1) / 2 + 2, cy1 + 0.12), cz + 0.05, cz + ch + 0.25, sb, sf, rng.int(0, 9999));
  const islands = cx1 - cx0 > 11 ? 3 : 2;
  const cyc = (cy0 + cy1) / 2;
  const pumpC = mix(brandC, [240, 240, 240], 0.35);
  for (let i = 0; i < islands; i++) {
    const ix = cx0 + ((i + 0.5) * (cx1 - cx0)) / islands;
    sc.box(ix - 0.55, cyc - 2, 0, ix + 0.55, cyc + 2, 0.2, { wall: solid([230, 196, 60]), top: solid([200, 198, 192]) });
    post(sc, ix, cyc, 0.2, cz, 0.36, solid([228, 228, 224]));
    for (const dy of [-1.25, 1.25]) {
      sc.box(ix - 0.35, cyc + dy - 0.45, 0.2, ix + 0.35, cyc + dy + 0.45, 1.75, { wall: solid(pumpC), top: solid([236, 236, 232]) });
      sc.box(ix - 0.38, cyc + dy - 0.3, 1.2, ix + 0.38, cyc + dy + 0.3, 1.6, { wall: solid([40, 44, 48]) });
    }
    for (const side of [-1, 1]) if (rng.chance(0.45)) carAt(sc, rng, ix + side * 1.85, cyc + rng.range(-0.4, 0.4), 0, false);
  }
  // Price sign pylon.
  const px = kLeft ? S - 1.3 : 1.3, py = S - 1.3;
  post(sc, px, py, 0, 4.6, 0.3, solid([170, 170, 174]));
  signPanel(sc, R(px - 1, py - 0.2, px + 1, py + 0.2), 6.0, 7.4, sb, sf, rng.int(0, 9999));
  signPanel(sc, R(px - 1, py - 0.2, px + 1, py + 0.2), 4.6, 6.0, [28, 30, 34], rng.pick([[255, 214, 60], [240, 80, 60], [120, 230, 120]] as RGB[]), rng.int(0, 9999));
  // Air pump and a tree in the back corner.
  post(sc, kLeft ? S - 1.5 : 1.5, 2.2, 0, 1.3, 0.45, solid([200, 60, 50]));
  if (rng.chance(0.7)) tree(sc, rng, kLeft ? S - 2.6 : 2.6, 3.4, 0.6);
}

/** Convenience store set back behind a small front parking lot. */
function miniMart(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const w = rng.range(11, 14), d = rng.range(6.5, 7.5);
  const x0 = (S - w) / 2 + rng.range(-0.8, 0.8), x1 = x0 + w;
  const y0 = 1.2, y1 = y0 + d;
  const { base } = shopBase(rng);
  const h = rng.range(3.8, 4.4);
  const trimC = rng.pick(TRIM);
  sc.box(x0, y0, 0, x1, y1, h, { wall: shopWall(base, { glass: rng.pick(SHOP_GLASS), frame: trimC, door: 'center', mull: 1.8 }) });
  flatRoof(sc, rng, R(x0, y0, x1, y1), h, base, { parapetH: 0.5 });
  // Continuous canopy on posts with sign fascia.
  const [bg, fg] = signColors(rng);
  const cd = 1.9;
  canopy(sc, R(x0 - 0.2, y1, x1 + 0.2, y1 + cd), 2.9, 0.5, solid(bg), metalRoof([180, 182, 184]));
  signPanel(sc, R(x0 + w * 0.2, y1 + cd, x1 - w * 0.2, y1 + cd + 0.1), 2.85, 3.5, bg, fg, rng.int(0, 9999));
  for (const px of [x0 + 0.3, (x0 + x1) / 2 - w * 0.25, (x0 + x1) / 2 + w * 0.25, x1 - 0.3]) post(sc, px, y1 + cd - 0.25, 0, 2.9, 0.22, solid(trimC));
  sc.ground(x0 - 0.2, y1, x1 + 0.2, y1 + cd, paving(SIDEWALK, 1), 0.03);
  // Lot.
  const n = Math.floor((S - 1.4) / 2.7);
  const sx0 = (S - n * 2.7) / 2;
  const row: Stalls = { x0: sx0, y0: y1 + cd + 0.2, x1: sx0 + n * 2.7, y1: y1 + cd + 5.4, w: 2.7, alongX: true };
  sc.ground(0.4, y1 + cd, S - 0.4, S - 0.4, lotMat([row]), 0.02);
  parkCars(sc, rng, row, 0.65);
  roofClutter(sc, rng, x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5, h, 2);
  if (rng.chance(0.5)) billboard(sc, rng, x0 + 2, x1 - 2, y0 + 1.6, h);
  // Ice chest, newspaper boxes.
  sc.box(x1 - 2.2, y1 + 0.3, 0, x1 - 1.1, y1 + 1.0, 1.1, { wall: solid([238, 240, 244]), top: solid([60, 120, 200]) });
  const sideX = x0 > S - x1 ? x0 / 2 : (x1 + S) / 2;
  if (Math.min(x0, S - x1) > 1.4) dumpster(sc, rng, sideX, 2.2, false);
}

/** Burger joint: mansard-roofed box, drive-thru lane, pole sign. */
function burgerJoint(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const w = rng.range(7.5, 8.5), d = rng.range(6.5, 7.5);
  const left = rng.chance(0.5);
  const x0 = left ? 3.4 : S - 3.4 - w, x1 = x0 + w;
  const y0 = 1.8, y1 = y0 + d;
  // Drive-thru loop.
  sc.ground(0.4, 0.4, S - 0.4, S - 0.4, lotMat([]), 0.02);
  const lane = left ? R(x1 + 0.4, 0.4, S - 0.4, S - 0.4) : R(0.4, 0.4, x0 - 0.4, S - 0.4);
  sc.ground(lane.x0, lane.y0, lane.x1, lane.y1, paving([96, 98, 102], 2.5), 0.025);
  sc.ground(x0 - 0.5, y0 - 0.5, x1 + 0.5, y1 + 0.8, paving(SIDEWALK, 1), 0.03);
  const wallC: RGB = rng.pick([[176, 84, 60], [212, 196, 170], [150, 76, 56], [226, 220, 206]]);
  const base = rng.chance(0.5) ? brick(wallC) : stucco(wallC);
  const h = 3.2;
  const wall = shopWall(base, { sides: ['front', 'side'], glass: rng.pick(SHOP_GLASS), frame: [60, 56, 52], door: 'center', h: 2.8, mull: 1.6, goods: false });
  sc.box(x0, y0, 0, x1, y1, h, { wall });
  // Mansard.
  const roofC = rng.pick([[186, 44, 38], [208, 128, 34], [150, 64, 40], [40, 120, 76], [196, 160, 40]] as RGB[]);
  const rm = metalRoof(roofC);
  const o = 0.5, mh = 1.7, ins = 1.1;
  const a0 = [x0 - o, y0 - o], a1 = [x1 + o, y1 + o];
  const b0 = [x0 - o + ins, y0 - o + ins], b1 = [x1 + o - ins, y1 + o - ins];
  const zt = h + mh;
  sc.poly([[a0[0], a1[1], h], [a1[0], a1[1], h], [b1[0], b1[1], zt], [b0[0], b1[1], zt]], rm, 'roof', [[0, 0], [a1[0] - a0[0], 0], [a1[0] - a0[0], 2], [0, 2]], [0, 1, 1]);
  sc.poly([[a0[0], a0[1], h], [a1[0], a0[1], h], [b1[0], b0[1], zt], [b0[0], b0[1], zt]], rm, 'roof', [[0, 0], [a1[0] - a0[0], 0], [a1[0] - a0[0], 2], [0, 2]], [0, -1, 1]);
  sc.poly([[a0[0], a0[1], h], [a0[0], a1[1], h], [b0[0], b1[1], zt], [b0[0], b0[1], zt]], rm, 'roof', [[0, 0], [a1[1] - a0[1], 0], [a1[1] - a0[1], 2], [0, 2]], [-1, 0, 1]);
  sc.poly([[a1[0], a0[1], h], [a1[0], a1[1], h], [b1[0], b1[1], zt], [b1[0], b0[1], zt]], rm, 'roof', [[0, 0], [a1[1] - a0[1], 0], [a1[1] - a0[1], 2], [0, 2]], [1, 0, 1]);
  sc.flat(b0[0], b0[1], b1[0], b1[1], zt, gravelRoof([140, 140, 136]));
  roofClutter(sc, rng, b0[0], b0[1], b1[0], b1[1], zt, 1);
  const [bg, fg] = signColors(rng);
  signPanel(sc, R((x0 + x1) / 2 - 2.2, y1 + 0.2, (x0 + x1) / 2 + 2.2, y1 + 0.4), h + 0.2, h + 1.2, bg, fg, rng.int(0, 9999));
  // Patio with umbrella tables beside the building (away from the drive-thru lane).
  const ux = left ? 1.75 : S - 1.75;
  sc.ground(left ? 0.5 : x1, y0, left ? x0 : S - 0.5, y1, paving([206, 196, 178], 0.8), 0.03);
  for (let i = 0; i < 2; i++) {
    const uy = y0 + 1.5 + i * 3;
    post(sc, ux, uy, 0, 2.2, 0.08, solid([200, 200, 200]));
    sc.box(ux - 0.5, uy - 0.5, 0.7, ux + 0.5, uy + 0.5, 0.78, { wall: solid([230, 230, 226]), top: solid([236, 236, 232]) });
    sc.cone(ux, uy, 1.75, 0.6, 1.2, stripes(roofC, [240, 236, 224], 0.6));
  }
  // Drive-thru window + menu board.
  const dx = left ? x1 : x0;
  sc.box(left ? dx : dx - 0.6, y0 + 1.5, 2.2, left ? dx + 0.6 : dx, y0 + 3.5, 2.5, { wall: solid(roofC), top: solid(roofC) });
  signPanel(sc, R((lane.x0 + lane.x1) / 2 - 0.1, y1 + 1.5, (lane.x0 + lane.x1) / 2 + 0.1, y1 + 3.3), 0.5, 2.2, [40, 40, 44], rng.pick(SIGN_LIGHT), rng.int(0, 999));
  // Parking stalls along the front.
  const sx0 = left ? 0.8 : x0 - 0.2;
  const n = Math.floor((left ? x1 + 0.2 - sx0 : x1 + 0.2 - sx0) / 2.6);
  const row: Stalls = { x0: sx0, y0: S - 5.2, x1: sx0 + n * 2.6, y1: S - 0.6, w: 2.6, alongX: true };
  sc.ground(row.x0 - 0.2, row.y0, row.x1 + 0.2, row.y1, lotMat([row]), 0.028);
  parkCars(sc, rng, row, 0.6);
  // Tall pole sign.
  const px = left ? S - 1.2 : 1.2;
  post(sc, px, 1.4, 0, 8, 0.35, solid([180, 180, 184]));
  signPanel(sc, R(px - 0.25, 0.4, px + 0.25, 2.4), 6.4, 8.4, bg, fg, rng.int(0, 9999));
  for (let x = 0.8; x + 1.3 < S - 0.4; x += 1.6) if (left ? x < x1 : x > x0) sc.box(x, 0.4, 0, x + 1.3, 0.8, 0.6, { wall: hedgeTop, top: hedgeTop });
  if (rng.chance(0.6)) tree(sc, rng, left ? 1.4 : S - 1.4, 1.6, 0.5);
}

/** Small two-floor office with a lot, hedges and a monument sign. */
function smallOffice(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.chance(0.8) ? 2 : 1;
  const w = rng.range(9, 11.5), d = rng.range(7, 8.5);
  const left = rng.chance(0.5);
  const x0 = left ? 1 : S - 1 - w, x1 = x0 + w;
  const y0 = rng.range(1.5, 2.5), y1 = y0 + d;
  const zTop = floors * FLOOR + 0.3;
  const style = rng.int(0, 2);
  const glass = rng.pick(PAL.glassDay);
  let wall: Material;
  let roofM: Material = solid([150, 150, 150]);
  if (style === 0) {
    const c = rng.pick(PAL.brick);
    wall = windows(brick(c), standardWindows(rng, floors, { door: rng.pick(PAL.door), margin: 0.8, frame: [236, 232, 220] }));
    roofM = brick(c);
  } else if (style === 1) {
    const c = rng.pick(PAL.concrete);
    wall = ribbonWall({ band: concrete(c, FLOOR), glass, glassFrac: rng.range(0.45, 0.6), lit: 0.4 });
    roofM = concrete(c);
  } else {
    wall = curtainWall(jitter(rng.pick(PAL.curtain), 0.1, rng.next()), FLOOR, { spandrel: rng.pick([[60, 64, 70], [200, 196, 188]] as RGB[]), lit: 0.4 });
    roofM = solid([210, 208, 202]);
  }
  sc.box(x0, y0, 0, x1, y1, zTop, { wall });
  if (style === 0 && rng.chance(0.6)) sc.hip(x0, y0, x1, y1, zTop, 2.2, metalRoof(rng.pick([[70, 74, 80], [90, 60, 50], [60, 80, 70]] as RGB[])), 0.5);
  else {
    flatRoof(sc, rng, R(x0, y0, x1, y1), zTop, roofM, { parapetH: 0.4 });
    roofClutter(sc, rng, x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5, zTop, rng.int(1, 2));
  }
  // Entry canopy.
  const ex = (x0 + x1) / 2;
  canopy(sc, R(ex - 1.8, y1, ex + 1.8, y1 + 1.8), 2.7, 0.25, solid([70, 72, 76]), solid([120, 122, 126]));
  post(sc, ex - 1.6, y1 + 1.6, 0, 2.7, 0.16, solid([70, 72, 76]));
  post(sc, ex + 1.6, y1 + 1.6, 0, 2.7, 0.16, solid([70, 72, 76]));
  sc.ground(ex - 1, y1, ex + 1, S, paving(SIDEWALK, 1), 0.03);
  // Hedges along the facade.
  for (const [a, b] of [[x0 + 0.3, ex - 2.2], [ex + 2.2, x1 - 0.3]]) if (b - a > 1) sc.box(a, y1 + 0.2, 0, b, y1 + 0.9, 0.8, { wall: hedgeTop, top: hedgeTop });
  // Side parking lot.
  const ox0 = left ? x1 + 0.6 : 0.5, ox1 = left ? S - 0.5 : x0 - 0.6;
  if (ox1 - ox0 > 5.2) {
    const rx0 = left ? ox1 - 5.3 : ox0 + 0.1;
    const row: Stalls = { x0: rx0, y0: 1, x1: rx0 + 5.2, y1: 1 + 2.7 * Math.floor((S - 4.5) / 2.7), w: 2.7, alongX: false };
    sc.ground(ox0, 0.5, ox1, S, lotMat([row]), 0.02);
    parkCars(sc, rng, row, 0.55);
  } else if (ox1 - ox0 > 2.5) {
    sc.ground(ox0, 0.5, ox1, S, paving([150, 148, 142], 1.5), 0.02);
    if (ox1 - ox0 > 2.6) carAt(sc, rng, (ox0 + ox1) / 2, rng.range(4, 9), 0, false);
  }
  // Monument sign + trees.
  const [bg, fg] = signColors(rng);
  const mx = left ? x0 + 2 : x1 - 2;
  sc.box(mx - 1.4, S - 1.6, 0, mx + 1.4, S - 1.1, 0.4, { wall: solid([170, 166, 158]), top: solid([170, 166, 158]) });
  signPanel(sc, R(mx - 1.2, S - 1.5, mx + 1.2, S - 1.2), 0.4, 1.4, bg, fg, rng.int(0, 9999));
  tree(sc, rng, left ? x0 + 0.5 : x1 - 0.5, S - 2.2, 0.6);
  if (rng.chance(0.6)) tree(sc, rng, left ? x1 - 1 : x0 + 1, 1.2, 0.6);
}

const COM1_TYPES = [cornerShop, gasStation, diner, smallOffice, mainStreet, miniMart, burgerJoint, cornerShop, gasStation, mainStreet];

// ======================================================================= com-2

/** Strip mall: a row of shops with per-tenant signs fronting a striped parking lot. */
function stripMall(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const lShape = rng.chance(0.4);
  const y0 = 1.0, d = rng.range(10.5, 12), y1 = y0 + d;
  const x0 = 1, x1 = S - 1;
  const h = 4.6;
  const wallC = rng.pick([...PAL.stucco, [214, 206, 192], [196, 180, 160]] as RGB[]);
  const base = rng.chance(0.3) ? brick(rng.pick(PAL.brick)) : stucco(wallC);
  const trimC = rng.pick(TRIM);
  const glass = rng.pick(SHOP_GLASS);
  const shop = shopWall(base, { glass, frame: trimC, door: 'many', mull: 2, h: 3.2 });
  const shopSide = shopWall(base, { glass, frame: trimC, door: 'center', mull: 2, h: 3.2, sides: ['side'] });
  const wingW = 10;
  const wingY1 = lShape ? rng.range(21, 24) : y1;
  const wingLeft = rng.chance(0.5);
  sc.box(x0, y0, 0, x1, y1, h, { wall: shop });
  flatRoof(sc, rng, R(x0, y0, x1, y1), h, base, { parapetH: 0.5 });
  const wx0 = wingLeft ? x0 : x1 - wingW, wx1 = wx0 + wingW;
  if (lShape) {
    sc.box(wx0, y1, 0, wx1, wingY1, h, { wall: base, left: wingLeft ? base : shopSide, right: wingLeft ? shopSide : base, front: shop });
    flatRoof(sc, rng, R(wx0, y1 - 0.3, wx1, wingY1), h, base, { parapetH: 0.5 });
  }
  roofClutter(sc, rng, x0 + 1, y0 + 1, x1 - 1, y1 - 1, h, rng.int(3, 5));
  // Tenants along the main front (skip the wing's width when L-shaped).
  const fx0 = lShape && wingLeft ? wx1 : x0, fx1 = lShape && !wingLeft ? wx0 : x1;
  const n = Math.max(3, Math.round((fx1 - fx0) / rng.range(5.5, 7)));
  const uw = (fx1 - fx0) / n;
  const cd = 2.4;
  const arcade = rng.chance(0.6);
  const awnC = rng.pick(PAL.awning);
  for (let i = 0; i < n; i++) {
    const ux0 = fx0 + i * uw, ux1 = ux0 + uw;
    const [bg, fg] = signColors(rng);
    if (!arcade) awning(sc, ux0 + 0.4, y1, ux1 - 0.4, y1, 0, 1, 3.3, 1.5, 0.7, stripes(rng.chance(0.5) ? awnC : rng.pick(PAL.awning), [238, 236, 226], 0.5), solid(awnC));
    signPanel(sc, R(ux0 + uw * 0.15, y1 + (arcade ? cd : 0), ux1 - uw * 0.15, y1 + (arcade ? cd + 0.15 : 0.15)), 3.45, 4.35, bg, fg, rng.int(0, 99999));
  }
  // Raised entry tower over the middle tenant.
  if (rng.chance(0.6)) {
    const tx = fx0 + uw * Math.floor(n / 2) + uw / 2;
    const tw = Math.min(uw, 6.5);
    sc.box(tx - tw / 2, y1 - 2.5, 0, tx + tw / 2, y1 + (arcade ? cd : 0.3), h + 2, { wall: base, front: shopWall(base, { glass, frame: trimC, h: 3.2 }) });
    const rc = rng.pick([[176, 64, 48], [70, 90, 110], [60, 110, 80], [180, 120, 60]] as RGB[]);
    if (rng.chance(0.5)) sc.hip(tx - tw / 2, y1 - 2.5, tx + tw / 2, y1 + (arcade ? cd : 0.3), h + 2, 2.2, metalRoof(rc), 0.3);
    else sc.gable(tx - tw / 2, y1 - 2.5, tx + tw / 2, y1 + (arcade ? cd : 0.3), h + 2, 2.4, false, metalRoof(rc), base, 0.3);
  }
  if (arcade) {
    canopy(sc, R(fx0, y1, fx1, y1 + cd), 3.3, 0.35, solid(trimC), metalRoof([178, 180, 182]));
    for (let x = fx0 + 0.3; x <= fx1 - 0.2; x += uw) post(sc, Math.min(x, fx1 - 0.3), y1 + cd - 0.25, 0, 3.3, 0.3, solid(scale(trimC, 0.9)));
    post(sc, fx1 - 0.3, y1 + cd - 0.25, 0, 3.3, 0.3, solid(scale(trimC, 0.9)));
  }
  sc.ground(fx0, y1, fx1, y1 + cd, paving(SIDEWALK, 1.2), 0.03);
  if (lShape) sc.ground(wingLeft ? wx1 : wx0 - cd, y1, wingLeft ? wx1 + cd : wx0, wingY1, paving(SIDEWALK, 1.2), 0.03);
  // Parking lot.
  const lx0 = lShape && wingLeft ? wx1 + cd + 0.3 : 1.2;
  const lx1 = lShape && !wingLeft ? wx0 - cd - 0.3 : S - 1.2;
  const pw = 2.7;
  const ns = Math.floor((lx1 - lx0 - 3) / pw);
  const sx0 = lx0 + (lx1 - lx0 - ns * pw) / 2;
  const ya = y1 + cd + 0.2;
  const rowA: Stalls = { x0: sx0, y0: ya, x1: sx0 + ns * pw, y1: ya + 5.2, w: pw, alongX: true };
  const rowB: Stalls = { x0: sx0, y0: S - 5.4, x1: sx0 + ns * pw, y1: S - 0.6, w: pw, alongX: true };
  const rows = rowB.y0 - rowA.y1 > 5 ? [rowA, rowB] : [rowA];
  sc.ground(lx0 - 0.4, y1 + cd, lx1 + 0.4, S - 0.3, lotMat(rows), 0.02);
  for (const r of rows) parkCars(sc, rng, r, rng.range(0.45, 0.8));
  // End islands with trees, lamps, pylon sign.
  for (const r of rows) {
    for (const ex of [lx0 + 0.2, lx1 - 0.2]) {
      const a = Math.min(ex, ex === lx0 + 0.2 ? sx0 - 0.2 : ex), b = ex === lx0 + 0.2 ? sx0 - 0.2 : ex;
      const ix0 = ex === lx0 + 0.2 ? lx0 - 0.2 : sx0 + ns * pw + 0.2, ix1 = ex === lx0 + 0.2 ? sx0 - 0.2 : lx1 + 0.2;
      void a; void b;
      if (ix1 - ix0 > 0.8) {
        sc.box(ix0, r.y0 + 0.3, 0, ix1, r.y1 - 0.3, 0.2, { wall: solid([190, 188, 180]), top: lawn(PAL.grass, false) });
        if (ix1 - ix0 > 1.2) tree(sc, rng, (ix0 + ix1) / 2, (r.y0 + r.y1) / 2, 0.55);
      }
    }
  }
  if (rows.length > 1) for (const lx of [S * 0.3, S * 0.7]) lamp(sc, lx, (rowA.y1 + rowB.y0) / 2, 7);
  const px = lShape ? (wingLeft ? S - 1.7 : 1.7) : rng.chance(0.5) ? 1.7 : S - 1.7;
  post(sc, px - 0.9, S - 1.0, 0, 8.4, 0.3, solid([150, 150, 154]));
  post(sc, px + 0.9, S - 1.0, 0, 8.4, 0.3, solid([150, 150, 154]));
  const pBg = rng.pick(PAL.sign);
  signPanel(sc, R(px - 1.1, S - 1.25, px + 1.1, S - 0.75), 7.2, 8.8, pBg, lum(pBg) > 150 ? SIGN_DARK[0] : SIGN_LIGHT[0], rng.int(0, 9999));
  for (let k = 0; k < 3; k++) {
    const [bg, fg] = signColors(rng);
    signPanel(sc, R(px - 0.9, S - 1.15, px + 0.9, S - 0.85), 3.8 + k * 1.1, 4.7 + k * 1.1, bg, fg, rng.int(0, 9999));
  }
  // Service trucks behind.
  if (rng.chance(0.4)) dumpster(sc, rng, rng.range(4, S - 4), 0.4 + 0.7);
}

/** Mid-rise office block: banded, glass or precast grid; arcade lobby; side parking. */
function officeBlock(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.int(4, 10);
  const w = rng.range(17, 22), d = rng.range(13, 17);
  const left = rng.chance(0.5);
  const x0 = left ? 1.5 : S - 1.5 - w, x1 = x0 + w;
  const y0 = rng.range(1.5, 3), y1 = y0 + d;
  const zTop = floors * FLOOR + 0.6;
  const style = rng.int(0, 3);
  const c = rng.pick([...PAL.concrete, [214, 208, 196], [190, 180, 168]] as RGB[]);
  const glass = rng.pick(PAL.glassDay);
  let wall: Material;
  let trim: Material = concrete(c);
  if (style === 0) wall = ribbonWall({ band: concrete(c, FLOOR), glass, glassFrac: rng.range(0.42, 0.58), z0: FLOOR, mull: rng.pick([1.2, 1.6, 2]) });
  else if (style === 1) {
    const cc = jitter(rng.pick(PAL.curtain), 0.1, rng.next());
    wall = curtainWall(cc, FLOOR, { spandrel: rng.chance(0.6) ? scale(cc, 0.65) : rng.pick([[200, 200, 196], [60, 64, 70]] as RGB[]), lit: 0.45, mullion: rng.pick([1.3, 1.6]), bandRatio: rng.range(0.2, 0.3) });
    trim = solid([200, 202, 204]);
  } else if (style === 2) wall = pierWall({ stone: concrete(c, FLOOR), glass, spandrel: scale(c, 0.72), bay: rng.pick([2.2, 2.6, 3]), pier: 0.7, z0: FLOOR });
  else {
    const bc = rng.pick(PAL.brick);
    wall = windows(brick(bc), standardWindows(rng, floors, { z0: 0, margin: 1, winW: 1.5, frame: [230, 226, 214] }));
    trim = solid([220, 214, 200]);
  }
  // Recessed arcade lobby along the front.
  const lob = shopWall(solid([60, 64, 68]), { sides: ['front', 'side', 'back'], h: FLOOR, glass: rng.pick(SHOP_GLASS), frame: [70, 72, 76], door: 'center', mull: 1.6, goods: false });
  const arcade = rng.chance(0.6);
  if (arcade) {
    sc.box(x0 + 0.6, y0 + 0.6, 0, x1 - 0.6, y1 - 2, FLOOR, { wall: lob });
    sc.box(x0, y0, FLOOR, x1, y1, zTop, { wall });
    for (let x = x0 + 0.3; x < x1; x += (w - 0.6) / Math.round(w / 4)) post(sc, Math.min(x, x1 - 0.3), y1 - 0.3, 0, FLOOR, 0.55, trim);
    post(sc, x1 - 0.3, y1 - 0.3, 0, FLOOR, 0.55, trim);
  } else {
    sc.box(x0, y0, 0, x1, y1, FLOOR, { wall: lob });
    sc.box(x0, y0, FLOOR, x1, y1, zTop, { wall });
    canopy(sc, R(cxOf(R(x0, 0, x1, 0)) - 3, y1, cxOf(R(x0, 0, x1, 0)) + 3, y1 + 2.4), FLOOR - 0.4, 0.3, solid([60, 62, 66]), solid([140, 142, 146]));
  }
  band(sc, R(x0, y0, x1, y1), FLOOR - 0.15, 0.3, 0.15, 'rect', trim);
  flatRoof(sc, rng, R(x0, y0, x1, y1), zTop, trim, { parapetH: 0.8 });
  mech(sc, rng, inset(R(x0, y0, x1, y1), w * 0.3, d * 0.25, w * 0.3, d * 0.35), zTop, rng.range(2.5, 3.5));
  roofClutter(sc, rng, x0 + 1, y0 + 1, x1 - 1, y1 - 1, zTop, 2);
  // Company sign near the top.
  if (rng.chance(0.6)) {
    const [bg, fg] = signColors(rng);
    signPanel(sc, R(x0 + w * 0.25, y1, x1 - w * 0.25, y1 + 0.15), zTop - 1.6, zTop - 0.3, rng.chance(0.5) ? bg : [40, 42, 46], fg, rng.int(0, 9999));
  }
  // Optional low wing.
  const side = left ? R(x1 + 0.5, 1, S - 1, 1 + rng.range(9, 13)) : R(1, 1, x0 - 0.5, 1 + rng.range(9, 13));
  if (W(side) > 5 && rng.chance(0.45)) {
    const wf = rng.int(2, 3);
    sc.box(side.x0, side.y0, 0, side.x1, side.y1, wf * FLOOR + 0.4, { wall: style === 3 ? wall : ribbonWall({ band: concrete(c, FLOOR), glass, glassFrac: 0.5 }) });
    flatRoof(sc, rng, side, wf * FLOOR + 0.4, trim, { parapetH: 0.5 });
    roofClutter(sc, rng, side.x0, side.y0, side.x1, side.y1, wf * FLOOR + 0.4, 2);
    side.y0 = side.y1 + 0.5;
  }
  // Parking on the free side.
  if (W(side) > 4.5) {
    const row: Stalls = { x0: side.x0 + 0.3, y0: side.y0 + 0.3, x1: side.x1 - 0.3, y1: side.y0 + 0.3 + 2.7 * Math.floor((S - 0.8 - side.y0) / 2.7), w: 2.7, alongX: false };
    const rows: Stalls[] = [];
    if (W(side) > 10) {
      rows.push({ ...row, x1: row.x0 + 5.2 }, { ...row, x0: row.x1 - 5.2 });
    } else rows.push({ ...row, x1: row.x0 + Math.min(5.4, W(side) - 0.6) });
    sc.ground(side.x0, side.y0, side.x1, S - 0.3, lotMat(rows), 0.02);
    for (const r of rows) parkCars(sc, rng, r, 0.6);
  }
  // Front landscaping.
  sc.ground(x0 - 0.2, y1, x1 + 0.2, S - 0.3, paving(SIDEWALK, 1.5), 0.02);
  const nt = Math.floor(w / 5.5);
  for (let i = 0; i < nt; i++) {
    const tx = x0 + (i + 0.5) * (w / nt);
    planter(sc, R(tx - 0.9, S - 2.6, tx + 0.9, S - 0.8), 0.45);
    tree(sc, rng, tx, S - 1.7, 0.6);
  }
}

/** Old downtown hotel: brick block at the sidewalk, heavy cornice, vertical blade sign and marquee. */
function oldHotel(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotPaved(sc, [150, 148, 142]);
  sidewalk(sc, S - 3);
  const floors = rng.int(7, 11);
  const w = rng.range(20, 26), d = rng.range(13, 17);
  const x0 = (S - w) / 2 + rng.range(-2, 2), x1 = x0 + w;
  const y1 = S - 3, y0 = y1 - d;
  const rect = R(x0, y0, x1, y1);
  const stoneTrim: RGB = rng.pick([[226, 218, 200], [210, 204, 190], [196, 186, 166]]);
  const trimM = concrete(stoneTrim, 1.1);
  const isBrick = rng.chance(0.7);
  const base = isBrick ? brick(rng.pick(PAL.brick)) : stucco(rng.pick(STONE));
  const groundH = 4.4;
  const upper = windows(base, { floorH: FLOOR, floors: floors - 1, bay: rng.pick([2.2, 2.5]), winW: 1.1, winH: 1.8, sill: 0.8, glass: rng.pick(PAL.glassDay), frame: stoneTrim, lit: rng.range(0.35, 0.6), z0: groundH, margin: 1 });
  const frame = scale(stoneTrim, 0.55);
  const wall = shopWall(upper, { sides: ['front', 'side'], h: groundH, glass: rng.pick(SHOP_GLASS), frame, door: 'center', mull: 2.4, goods: false });
  const zTop = groundH + (floors - 1) * FLOOR + 0.8;
  sc.box(x0, y0, 0, x1, y1, zTop, { wall });
  band(sc, rect, groundH - 0.3, 0.5, 0.18, 'rect', trimM);
  band(sc, rect, zTop - FLOOR - 0.1, 0.25, 0.1, 'rect', trimM);
  band(sc, rect, zTop - 0.9, 0.5, 0.45, 'rect', trimM);
  flatRoof(sc, rng, rect, zTop, base, { cornice: trimM, parapetH: 0.8 });
  // Quoins on the front corners.
  for (const qx of [x0, x1 - 1.1]) sc.box(qx - 0.1, y1 - 1, groundH, qx + 1.2, y1 + 0.1, zTop - 0.9, { wall: trimM });
  // Marquee and awnings.
  const [bg, fg] = signColors(rng);
  const cx = cxOf(rect) + rng.range(-2, 2);
  canopy(sc, R(cx - 3.2, y1, cx + 3.2, y1 + 2.4), groundH - 1.1, 0.7, glyphSign(bg, fg, rng.int(0, 9999), { z0: groundH - 1.1, z1: groundH - 0.4 }), metalRoof([180, 176, 168]));
  const ac = rng.pick(PAL.awning);
  for (const [a, b] of [[x0 + 0.5, cx - 3.6], [cx + 3.6, x1 - 0.5]]) {
    const n = Math.floor((b - a) / 3);
    for (let i = 0; i < n; i++) awning(sc, a + i * 3 + 0.3, y1, a + (i + 1) * 3 - 0.3, y1, 0, 1, groundH - 0.5, 1.1, 0.7, stripes(ac, [236, 232, 220], 0.45), solid(ac), 0.22);
  }
  // Vertical blade sign on a front corner.
  const left = rng.chance(0.5);
  const bx = left ? x0 + 1.5 : x1 - 1.5;
  const bz0 = groundH + 1.2, bz1 = Math.min(zTop - 1.5, bz0 + rng.range(8, 12));
  signPanel(sc, R(bx - 0.18, y1 + 0.15, bx + 0.18, y1 + 1.9), bz0, bz1, bg, fg, rng.int(0, 9999), true);
  for (const z of [bz0 + 0.6, bz1 - 0.6]) sc.box(bx - 0.06, y1, z, bx + 0.06, y1 + 0.2, z + 0.15, { wall: solid([60, 60, 60]) });
  // Roof: water tank, penthouse, clutter.
  waterTank(sc, left ? x1 - 3 : x0 + 3, y0 + 3, zTop);
  sc.box(cx - 3, y0 + 2, zTop, cx + 3, y0 + 6, zTop + 3, { wall: windows(base, { floorH: 3, floors: 1, bay: 2, winW: 1, winH: 1.4, sill: 0.9, glass: rng.pick(PAL.glassDay), frame: stoneTrim, lit: 0.5 }), top: gravelRoof([130, 128, 124]) });
  roofClutter(sc, rng, x0 + 1, y0 + 1, x1 - 1, y1 - 2, zTop, 3);
  // Rear service lot.
  if (y0 > 6) {
    const row: Stalls = { x0: 1, y0: 0.6, x1: 1 + 2.7 * Math.floor((S - 6) / 2.7), y1: Math.min(y0 - 0.6, 5.8), w: 2.7, alongX: true };
    sc.ground(0.4, 0.4, S - 0.4, y0 - 0.2, lotMat([row]), 0.02);
    parkCars(sc, rng, row, 0.6);
    dumpster(sc, rng, S - 2.2, Math.min(y0 - 1.2, 3));
  }
  for (const tx of [x0 + 2, x1 - 2]) if (Math.abs(tx - cx) > 4.5) tree(sc, rng, tx, S - 1.4, 0.55);
  carAt(sc, rng, cx + rng.range(-1, 1), S - 1.6, 0, true);
}

/** Hotel slab with porte-cochere, rooftop sign, pool and parking. */
function hotel(sc: Scene, rng: Rng): void {
  const S = sc.S;
  if (rng.chance(0.45)) { oldHotel(sc, rng); return; }
  lotGrass(sc, rng);
  const floors = rng.int(8, 14);
  const w = rng.range(21, 26), d = rng.range(9.5, 11.5);
  const x0 = (S - w) / 2 + rng.range(-1.5, 1.5), x1 = x0 + w;
  const y0 = rng.range(4, 6), y1 = y0 + d;
  const c = rng.pick([...PAL.stucco, [226, 220, 208], [208, 196, 182], [196, 206, 210]] as RGB[]);
  const base = stucco(c);
  const accent = rng.pick([...PAL.brick, [120, 140, 160], [180, 120, 90]] as RGB[]);
  const podH = FLOOR + 1.2;
  const zTop = podH + (floors - 1) * FLOOR;
  const spec = standardWindows(rng, floors, { z0: podH - FLOOR, bay: rng.pick([2.2, 2.5]), winW: 1.4, winH: 1.5, margin: 0.8, glass: rng.pick(PAL.glassDay) });
  const wall = windows(base, spec);
  // Podium/lobby.
  const pod = R(x0 - 2, y0 - 1, x1 + 2, y1 + 3);
  const podBase = stucco(scale(c, 0.92));
  sc.box(pod.x0, pod.y0, 0, pod.x1, pod.y1, podH, { wall: shopWall(podBase, { sides: ['front', 'side', 'back'], h: podH - 0.6, glass: rng.pick(SHOP_GLASS), frame: [70, 66, 60], door: 'center', mull: 2, goods: false }) });
  flatRoof(sc, rng, pod, podH, podBase, { parapetH: 0.6 });
  // Slab, with a contrasting core strip.
  sc.box(x0, y0, podH, x1, y1, zTop, { wall });
  const coreW = rng.range(3, 4.5);
  const ccx = cxOf(R(x0, 0, x1, 0)) + rng.range(-2, 2);
  const core = (ctx: ShadeCtx, out: ShadeOut): void => {
    if (ctx.info.side !== 'side' && Math.abs(ctx.s - ctx.info.len / 2) < 0.5 && (ctx.t / FLOOR) % 1 > 0.25) { set(out, [120, 150, 170], 0.9 + (ctx.t / zTop) * 0.2); glow(out, COOL, 0.3); return; }
    set(out, accent, 1 + (grain(ctx) - 0.5) * 0.06);
  };
  sc.box(ccx - coreW / 2, y1 - 0.2, podH, ccx + coreW / 2, y1 + 0.8, zTop + 2, { wall: core, top: solid(scale(accent, 0.85)) });
  sc.box(ccx - coreW / 2, y0 - 0.8, podH, ccx + coreW / 2, y0 + 0.2, zTop + 2, { wall: core, top: solid(scale(accent, 0.85)) });
  // Balcony stripes on part of the slab.
  if (rng.chance(0.5)) {
    const bal = solid([236, 234, 228]);
    for (let f = 1; f < floors; f++) {
      const z = podH + f * FLOOR - FLOOR - 0.1;
      if (z <= podH) continue;
      sc.box(x0 + 0.5, y1, z, ccx - coreW / 2 - 0.3, y1 + 0.9, z + 0.2, { wall: bal, top: bal });
      sc.box(ccx + coreW / 2 + 0.3, y1, z, x1 - 0.5, y1 + 0.9, z + 0.2, { wall: bal, top: bal });
    }
  }
  band(sc, R(x0, y0, x1, y1), zTop - 0.3, 0.6, 0.25, 'rect', solid(scale(accent, 0.9)));
  flatRoof(sc, rng, R(x0, y0, x1, y1), zTop + 0.3, base, { parapetH: 0.5 });
  // Rooftop sign on a frame.
  const [bg, fg] = signColors(rng);
  const sw = Math.min(w * 0.6, 15);
  const sz0 = zTop + 1.5, sz1 = sz0 + rng.range(2.8, 3.6);
  const sx = rng.chance(0.5) ? x0 + 1 + sw / 2 : x1 - 1 - sw / 2;
  for (const px of [sx - sw / 2 + 0.8, sx, sx + sw / 2 - 0.8]) post(sc, px, y1 - 1.6, zTop + 0.3, sz0 + 0.2, 0.25, solid([80, 82, 86]));
  signPanel(sc, R(sx - sw / 2, y1 - 1.5, sx + sw / 2, y1 - 1.2), sz0, sz1, bg, fg, rng.int(0, 99999));
  mech(sc, rng, R(x1 - 1 - 5 < sx + sw / 2 ? x0 + 1.2 : x1 - 6.2, y0 + 1, x1 - 1 - 5 < sx + sw / 2 ? x0 + 6.2 : x1 - 1.2, y0 + 5), zTop + 0.3, 2.6);
  // Porte-cochere.
  const pcx = ccx;
  canopy(sc, R(pcx - 4, pod.y1, pcx + 4, pod.y1 + 5.5), 3.6, 0.6, solid(accent), metalRoof([190, 190, 192]));
  for (const dx of [-3.6, 3.6]) post(sc, pcx + dx, pod.y1 + 5.1, 0, 3.6, 0.35, solid([226, 222, 210]));
  sc.ground(pcx - 7, pod.y1, pcx + 7, S - 0.3, paving([110, 112, 116], 3), 0.02);
  signPanel(sc, R(pcx - 2.8, pod.y1 + 5.5, pcx + 2.8, pod.y1 + 5.6), 3.65, 4.15, bg, fg, rng.int(0, 99999));
  carAt(sc, rng, pcx + rng.range(-1.5, 1.5), pod.y1 + 2.8, 0, true);
  // Pool on one side, parking on the other.
  const poolLeft = rng.chance(0.5);
  const px0 = poolLeft ? 1 : pcx + 7.5, px1 = poolLeft ? pcx - 7.5 : S - 1;
  const qx0 = poolLeft ? pcx + 7.5 : 1, qx1 = poolLeft ? S - 1 : pcx - 7.5;
  if (px1 - px0 > 6) {
    sc.ground(px0, pod.y1 + 0.5, px1, S - 0.8, paving([214, 210, 198], 0.8), 0.02);
    sc.ground(px0 + 1, pod.y1 + 1.5, px1 - 1, S - 1.8, pool(), 0.04);
    for (let x = px0 + 0.8; x < px1 - 1; x += 2) sc.box(x, S - 1.6, 0, x + 0.7, S - 0.9, 0.35, { wall: solid([240, 240, 236]), top: solid([236, 120, 90]) });
  } else if (px1 - px0 > 2.5) tree(sc, rng, (px0 + px1) / 2, S - 3, 0.6);
  if (qx1 - qx0 > 5.5) {
    const row: Stalls = { x0: qx0 + 0.2, y0: pod.y1 + 0.5, x1: qx0 + 0.2 + 5.2, y1: pod.y1 + 0.5 + 2.7 * Math.floor((S - 1 - pod.y1) / 2.7), w: 2.7, alongX: false };
    sc.ground(qx0, pod.y1 + 0.3, qx1, S - 0.3, lotMat([row]), 0.02);
    parkCars(sc, rng, row, 0.7);
  }
  // Back trees.
  for (let i = 0; i < 3; i++) tree(sc, rng, rng.range(2, S - 2), rng.range(1, Math.max(1.2, pod.y0 - 0.5)), 0.6);
  flagpole(sc, rng, pcx - 6, pod.y1 + 1, 7.5);
  flagpole(sc, rng, pcx + 6, pod.y1 + 1, 7.5);
}

/** Department store: big masonry block, display windows with awnings, corner rotunda, rooftop parking. */
function deptStore(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotPaved(sc, LOT_GREY);
  const floors = rng.int(3, 4);
  const fh = 4.4;
  const w = rng.range(22, 26), d = rng.range(18, 22);
  const left = rng.chance(0.5);
  const x0 = left ? 1.2 : S - 1.2 - w, x1 = x0 + w;
  const y0 = 1.2, y1 = y0 + d;
  const zTop = floors * fh + 0.8;
  const stoneC = rng.pick(STONE);
  const stone = concrete(stoneC, fh);
  const glass = rng.pick(SHOP_GLASS);
  const trimC = scale(stoneC, 0.75);
  const upperStyle = rng.int(0, 2);
  let upper: Material;
  if (upperStyle === 0) upper = pierWall({ stone, glass: scale(stoneC, 0.84), spandrel: scale(stoneC, 0.74), bay: 3.6, pier: 1.5, z0: fh, lit: 0, sf: 0.5 });
  else if (upperStyle === 1) upper = windows(stone, { floorH: fh, floors, bay: 3.6, winW: 1.6, winH: 2.4, sill: 1.2, glass: rng.pick(PAL.glassDay), frame: trimC, lit: 0.4, z0: 0, margin: 1.2 });
  else upper = ribbonWall({ band: stone, glass: rng.pick(PAL.glassDay), glassFrac: 0.22, z0: fh, lit: 0.3 });
  const wall = shopWall(upper, { sides: ['front', 'side', 'back'], h: fh, glass, frame: trimC, door: 'many', mull: 3 });
  sc.box(x0, y0, 0, x1, y1, zTop, { wall });
  band(sc, R(x0, y0, x1, y1), fh, 0.35, 0.2, 'rect', solid(trimC));
  // Roof: parking deck or mechanical.
  const deck = rng.chance(0.45);
  if (deck) {
    const pw = 2.7;
    const nr = Math.floor((w - 2) / pw);
    const rowA: Stalls = { x0: x0 + 1, y0: y0 + 1, x1: x0 + 1 + nr * pw, y1: y0 + 6.2, w: pw, alongX: true };
    const rowB: Stalls = { x0: x0 + 1, y0: y1 - 6.2, x1: x0 + 1 + nr * pw, y1: y1 - 1, w: pw, alongX: true };
    sc.flat(x0 + 0.25, y0 + 0.25, x1 - 0.25, y1 - 0.25, zTop + 0.02, lotMat([rowA, rowB], [110, 112, 114]), 'roof');
    parapet(sc, x0, y0, x1, y1, zTop, stone, 1.0, 0.3);
    parkCars(sc, rng, rowA, 0.5, zTop);
    parkCars(sc, rng, rowB, 0.5, zTop);
    sc.box(x0 + w * 0.42, y0 + d * 0.42, zTop, x0 + w * 0.58, y0 + d * 0.58, zTop + 3, { wall: stone, top: solid(trimC) });
  } else {
    flatRoof(sc, rng, R(x0, y0, x1, y1), zTop, stone, { cornice: solid(trimC), parapetH: 0.7 });
    mech(sc, rng, inset(R(x0, y0, x1, y1), w * 0.25, d * 0.3, w * 0.35, d * 0.3), zTop, 3);
    roofClutter(sc, rng, x0 + 1, y0 + 1, x1 - 1, y1 - 1, zTop, 3);
  }
  // Big facade sign.
  const [bg, fg] = signColors(rng);
  const sz1 = zTop - 0.8, sz0 = sz1 - 2.4;
  signPanel(sc, R(x0 + w * 0.22, y1, x1 - w * 0.22, y1 + 0.25), sz0, sz1, bg, fg, rng.int(0, 99999));
  // Awnings over display bays (front and street side).
  const ac = rng.pick(PAL.awning);
  const awM = stripes(ac, [236, 232, 220], 0.5);
  const nb = Math.round(w / 3);
  const bw = w / nb;
  for (let i = 0; i < nb; i++) {
    if (i === Math.floor(nb / 2)) continue;
    awning(sc, x0 + i * bw + 0.25, y1, x0 + (i + 1) * bw - 0.25, y1, 0, 1, fh - 0.35, 1.2, 0.8, awM, solid(ac), 0.25);
  }
  const ex = cxOf(R(x0, 0, x1, 0));
  canopy(sc, R(ex - bw * 0.7, y1, ex + bw * 0.7, y1 + 2.4), fh - 0.6, 0.45, solid(trimC), metalRoof([170, 170, 172]));
  // Corner rotunda.
  if (rng.chance(0.6)) {
    const rx = left ? x1 : x0, ry = y1;
    const rr = rng.range(3.4, 4.2);
    const rot = windows(stone, { floorH: fh, floors, bay: 2.4, winW: 1.2, winH: 2.4, sill: 1.1, glass: rng.pick(PAL.glassDay), frame: trimC, lit: 0.5, margin: 0.3 });
    sc.cylinder(rx, ry - rr * 0.1, 0, zTop + 1.5, rr, arc(rot, rr, 0, zTop + 1.5), solid(trimC));
    sc.cylinder(rx, ry - rr * 0.1, zTop + 1.5, 0.5, rr + 0.3, solid(trimC), solid(trimC));
    sc.ellipsoid(rx, ry - rr * 0.1, zTop + 2, rr * 0.92, rr * 0.92, rr * 0.8, solid(rng.pick([[96, 150, 130], [70, 80, 96], [170, 120, 70]] as RGB[]), 0.05));
    sc.cone(rx, ry - rr * 0.1, zTop + 2 + rr * 0.7, 2.2, 0.3, solid([200, 180, 110]));
  }
  // Side parking lot.
  const fx0 = left ? x1 + 0.6 : 0.6, fx1 = left ? S - 0.6 : x0 - 0.6;
  if (fx1 - fx0 > 4.5) {
    const row: Stalls = { x0: fx0 + 0.2, y0: 1.2, x1: fx0 + 5.4, y1: 1.2 + 2.7 * Math.floor((S - 2.4) / 2.7), w: 2.7, alongX: false };
    sc.ground(fx0, 0.4, fx1, S - 0.4, lotMat([row]), 0.02);
    parkCars(sc, rng, row, 0.6);
  }
  // Street trees in front.
  sc.ground(0.3, y1, S - 0.3, S - 0.3, paving(SIDEWALK, 1.2), 0.03);
  for (let i = 0; i < 4; i++) {
    const tx = x0 + (i + 0.5) * (w / 4);
    if (Math.abs(tx - ex) < bw * 0.9) continue;
    tree(sc, rng, tx, S - 1.2, 0.55);
  }
}

const COM2_TYPES = [stripMall, officeBlock, hotel, deptStore, officeBlock, stripMall, hotel, officeBlock];

// ======================================================================= com-3

interface Skin { wall: Material; trim: Material; trimC: RGB; top: Material; glassy: boolean }

function glassSkin(rng: Rng, dark = false): Skin {
  const c = dark ? rng.pick([[40, 56, 70], [52, 60, 66], [34, 48, 58], [60, 54, 48]] as RGB[]) : jitter(rng.pick(PAL.curtain), 0.12, rng.next());
  const mode = rng.int(0, 2);
  const spand = mode === 0 ? scale(c, 0.62) : mode === 1 ? rng.pick([[196, 196, 192], [150, 154, 160], [60, 64, 70], [120, 110, 96]] as RGB[]) : scale(c, 0.8);
  const trimC = rng.pick(METAL);
  return {
    wall: curtainWall(c, FLOOR, { mullion: rng.pick([1.25, 1.5, 2]), spandrel: spand, lit: rng.range(0.3, 0.55), bandRatio: mode === 2 ? 0.12 : rng.range(0.18, 0.32) }),
    trim: solid(trimC), trimC, top: gravelRoof(rng.pick(PAL.flatRoof)), glassy: true,
  };
}

function stoneSkin(rng: Rng, palette: RGB[] = STONE, z0 = 0): Skin {
  const sc = rng.pick(palette);
  const stone = concrete(sc, FLOOR);
  const glass = rng.pick(PAL.glassDay);
  const kind = rng.int(0, 2);
  const trimC = scale(sc, 0.82);
  const wall = kind === 0
    ? pierWall({ stone, glass, spandrel: scale(sc, rng.chance(0.5) ? 0.5 : 0.7), bay: rng.pick([1.8, 2.2, 2.6]), pier: rng.pick([0.5, 0.7, 0.9]), z0, lit: 0.4 })
    : kind === 1
      ? ribbonWall({ band: stone, glass, glassFrac: rng.range(0.45, 0.6), z0, mull: 1.4 })
      : windows(stucco(sc), { floorH: FLOOR, floors: 999, bay: 2.2, winW: 1.3, winH: 1.8, sill: 0.8, glass, frame: trimC, lit: 0.4, z0, margin: 0.6 });
  return { wall, trim: solid(trimC), trimC, top: gravelRoof(rng.pick(PAL.flatRoof)), glassy: false };
}

/** Podium with storefronts on every side; returns its roof height. */
function podium(sc: Scene, rng: Rng, r: Rect, floors: number, glassy: boolean): number {
  const groundH = 4.6;
  const zTop = groundH + (floors - 1) * FLOOR + 0.4;
  const stoneC = rng.pick(glassy ? [[190, 192, 194], [170, 174, 178], [210, 206, 198]] as RGB[] : STONE);
  const stone = concrete(stoneC, FLOOR);
  const glass = rng.pick(PAL.glassDay);
  const upper = glassy
    ? curtainWall(jitter(rng.pick(PAL.curtain), 0.1, rng.next()), FLOOR, { spandrel: stoneC, lit: 0.45 })
    : windows(stucco(stoneC), { floorH: FLOOR, floors: floors - 1, bay: 2.6, winW: 1.6, winH: 1.8, sill: 0.8, glass, frame: scale(stoneC, 0.7), lit: 0.4, z0: groundH, margin: 0.8 });
  const wall = shopWall(upper, { sides: ['front', 'side', 'back'], h: groundH, glass: rng.pick(SHOP_GLASS), frame: rng.pick([[60, 62, 66], [120, 100, 70], [40, 44, 50]] as RGB[]), door: 'many', mull: 2.4 });
  sc.box(r.x0, r.y0, 0, r.x1, r.y1, zTop, { wall });
  band(sc, r, groundH - 0.1, 0.4, 0.3, 'rect', solid(scale(stoneC, 0.8)));
  const garden = rng.chance(0.35);
  if (garden) {
    sc.flat(r.x0 + 0.3, r.y0 + 0.3, r.x1 - 0.3, r.y1 - 0.3, zTop + 0.02, lawn(jitter(PAL.grass, 0.1, rng.next())), 'roof');
    parapet(sc, r.x0, r.y0, r.x1, r.y1, zTop, stone, 0.8, 0.3);
    const n = Math.round((W(r) + D(r)) / 5);
    for (let i = 0; i < n; i++) {
      const edge = rng.int(0, 3);
      const u = rng.next();
      const x = edge < 2 ? r.x0 + 1.2 + u * (W(r) - 2.4) : edge === 2 ? r.x0 + 1.2 : r.x1 - 1.2;
      const y = edge >= 2 ? r.y0 + 1.2 + u * (D(r) - 2.4) : edge === 0 ? r.y0 + 1.2 : r.y1 - 1.2;
      shrub(sc, rng, x, y, zTop, rng.range(0.7, 1.1));
    }
  } else flatRoof(sc, rng, r, zTop, stone, { parapetH: 0.7 });
  // Entrance canopies on the front.
  const ec = solid([56, 58, 62]);
  const cx = cxOf(r);
  canopy(sc, R(cx - 4, r.y1, cx + 4, r.y1 + 2.2), groundH - 0.8, 0.35, ec, metalRoof([150, 152, 156]));
  return zTop;
}

/** Plaza: paving, planters with trees, fountain, flags, lamps around a keep-out footprint. */
function plaza(sc: Scene, rng: Rng, keep: Rect): void {
  const S = sc.S;
  const pc = rng.pick([[196, 190, 178], [182, 178, 172], [204, 196, 184], [176, 168, 160]] as RGB[]);
  sc.ground(0, 0, S, S, paving(pc, rng.pick([1.5, 2, 3])), 0);
  sc.ground(0, S - 1.6, S, S, paving(SIDEWALK, 1.2), 0.02);
  const front = S - keep.y1;
  // Trees in planters along the front, between the keep-out and the street.
  if (front > 4) {
    const n = Math.max(2, Math.floor(S / 7));
    const ty = S - 2.6;
    for (let i = 0; i < n; i++) {
      const tx = ((i + 0.5) * S) / n;
      if (Math.abs(tx - S / 2) < 3.5 && front > 9) continue;
      planter(sc, R(tx - 1, ty - 1, tx + 1, ty + 1), 0.5);
      tree(sc, rng, tx, ty, 0.65);
    }
  }
  if (front > 9) {
    const fy = keep.y1 + front * 0.45;
    if (rng.chance(0.6)) fountain(sc, S / 2, fy, Math.min(3.2, front * 0.25));
    else {
      planter(sc, R(S / 2 - 3, fy - 1.2, S / 2 + 3, fy + 1.2), 0.6);
      tree(sc, rng, S / 2 - 1.6, fy, 0.6);
      tree(sc, rng, S / 2 + 1.6, fy, 0.6);
    }
    for (const dx of [-4.5, -3, -1.5]) flagpole(sc, rng, S / 2 + dx - 2, keep.y1 + 1.2, 8);
  }
  // Side strips.
  for (const [x0, x1] of [[0, keep.x0], [keep.x1, S]]) {
    if (x1 - x0 < 3.5) continue;
    const cx = (x0 + x1) / 2;
    for (let y = keep.y0 + 2.5; y < keep.y1 - 1; y += 6.5) {
      tree(sc, rng, cx, y, 0.6);
    }
    lamp(sc, cx, keep.y1 + 1, 6, false);
  }
}

/** Crowns -------------------------------------------------------------- */

function crownMech(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin, shape: Shape): void {
  if (shape === 'round') {
    const rad = Math.min(W(r), D(r)) / 2;
    sc.cylinder(cxOf(r), cyOf(r), z, 0.9, rad, arc(skin.trim, rad, z, z + 0.9), skin.top);
  } else {
    mass(sc, r, z, z + 0.9, shape, skin.trim);
    const ir = grow(r, -0.35);
    if (shape === 'rect') sc.flat(ir.x0, ir.y0, ir.x1, ir.y1, z + 0.6, skin.top, 'roof');
    else prism(sc, octo(ir, 2.6), z + 0.6, z + 0.6, skin.trim, skin.top);
  }
  const mw = W(r) * rng.range(0.35, 0.55), md = D(r) * rng.range(0.35, 0.55);
  const mx = cxOf(r) + rng.range(-1, 1) * (W(r) - mw) * 0.25, my = cyOf(r) + rng.range(-1, 1) * (D(r) - md) * 0.25;
  mech(sc, rng, R(mx - mw / 2, my - md / 2, mx + mw / 2, my + md / 2), z + 0.6, rng.range(3, 5));
  if (rng.chance(0.5)) mast(sc, mx + mw * 0.25, my, z + 4.5, rng.range(8, 16));
}

function crownSpire(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin, h: number, shape: Shape): void {
  let cur = r, zc = z;
  const tiers = rng.int(2, 3);
  for (let i = 0; i < tiers; i++) {
    const k = Math.min(W(cur), D(cur)) * 0.14;
    band(sc, cur, zc, 0.5, 0.25, shape === 'round' ? 'round' : 'rect', skin.trim);
    zc += 0.5;
    cur = grow(cur, -k);
    const th = FLOOR * rng.int(1, 2);
    mass(sc, cur, zc, zc + th, shape === 'round' ? 'round' : shape, skin.wall, skin.top);
    zc += th;
  }
  const rr = Math.max(0.8, Math.min(W(cur), D(cur)) * 0.18);
  sc.box(cxOf(cur) - rr, cyOf(cur) - rr, zc, cxOf(cur) + rr, cyOf(cur) + rr, zc + 2, { wall: skin.trim, top: skin.trim });
  sc.cone(cxOf(cur), cyOf(cur), zc + 2, h, rr * 0.9, solid(rng.pick([[206, 208, 212], [200, 176, 110], [170, 174, 180]] as RGB[]), 0.05));
}

function crownPyramid(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin): void {
  band(sc, r, z, 0.6, 0.3, 'rect', skin.trim);
  const sq = Math.min(W(r), D(r));
  const pr = R(cxOf(r) - sq / 2, cyOf(r) - sq / 2, cxOf(r) + sq / 2, cyOf(r) + sq / 2);
  const roofC = rng.pick([[96, 150, 132], [60, 66, 76], [120, 130, 140], [150, 110, 80], [80, 110, 140]] as RGB[]);
  const h = sq * rng.range(0.55, 0.9);
  pyramid(sc, pr, z + 0.45, h + 0.15, metalRoof(roofC), 0.1);
  if (W(r) - sq > 1) sc.box(r.x0, r.y0, z + 0.6, r.x1, r.y1, z + 0.62, { wall: skin.trim, top: skin.top });
  sc.cone(cxOf(r), cyOf(r), z + 0.6 + h - 0.5, rng.range(6, 14), 0.5, solid([210, 196, 140]));
}

/** Pediment top: gable with its triangular faces toward the street (ridge along y) and corner finials. */
function crownGable(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin, pedM: Material): void {
  band(sc, r, z, 0.6, 0.35, 'rect', skin.trim);
  const roofC = rng.pick([[70, 74, 82], [110, 64, 54], [70, 120, 104], [96, 100, 108]] as RGB[]);
  const h = W(r) * rng.range(0.3, 0.42);
  sc.gable(r.x0, r.y0, r.x1, r.y1, z + 0.6, h, false, metalRoof(roofC), pedM, 0.3);
  const fin = solid(scale(skin.trimC, 1.1));
  for (const [fx, fy] of [[r.x0 + 0.6, r.y0 + 0.6], [r.x1 - 0.6, r.y0 + 0.6], [r.x0 + 0.6, r.y1 - 0.6], [r.x1 - 0.6, r.y1 - 0.6]]) {
    post(sc, fx, fy, z + 0.6, z + 1.6, 0.9, skin.trim);
    sc.cone(fx, fy, z + 1.6, 1.6, 0.45, fin);
  }
}

function crownSlope(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin): void {
  const h = D(r) * rng.range(0.45, 0.75);
  const gc = rng.pick([[96, 128, 150], [80, 112, 134], [110, 134, 150]] as RGB[]);
  const gl: Material = (ctx, out) => {
    const a = (ctx.s / 1.6) % 1, b = (ctx.t / 1.4) % 1;
    if (a < 0.1 || b < 0.12) { set(out, scale(gc, 0.6)); return; }
    set(out, gc, 0.92 + Math.sin(ctx.s * 0.25 + ctx.t * 0.15) * 0.06 + (grain(ctx) - 0.5) * 0.06);
    glow(out, COOL, 0.55);
  };
  sc.shed(r.x0, r.y0, r.x1, r.y1, z, h, gl, skin.wall);
  mast(sc, cxOf(r), r.y0 + 1.2, z + h, rng.range(6, 12));
}

function crownHelipad(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin): void {
  band(sc, r, z, 0.8, 0.15, 'rect', skin.trim);
  const ir = grow(r, -0.3);
  sc.flat(ir.x0, ir.y0, ir.x1, ir.y1, z + 0.82, skin.top, 'roof');
  const pad = Math.min(W(r), D(r)) * 0.7;
  const pcx = cxOf(r) + (W(r) - pad) * 0.25 * (rng.chance(0.5) ? 1 : -1), pcy = cyOf(r);
  const pz = z + 0.8 + rng.range(2.5, 4);
  // Pad on a deck with legs.
  const steel = solid([70, 72, 76]);
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) post(sc, pcx + dx * pad * 0.32, pcy + dy * pad * 0.32, z + 0.8, pz, 0.4, steel);
  sc.box(pcx - pad / 2, pcy - pad / 2, pz, pcx + pad / 2, pcy + pad / 2, pz + 0.4, { wall: solid([200, 60, 50]), top: helipadMat(pcx, pcy, pad * 0.48) });
  for (const [dx, dy] of [[-1, -1], [1, 1]]) post(sc, pcx + dx * pad * 0.48, pcy + dy * pad * 0.48, pz + 0.4, pz + 0.7, 0.25, beaconMat);
  const mx = pcx > cxOf(r) ? r.x0 + 2.5 : r.x1 - 2.5;
  mech(sc, rng, R(mx - 1.8, r.y0 + 1.2, mx + 1.8, r.y1 - 1.2), z + 0.8, 3);
}

function crownLantern(sc: Scene, rng: Rng, r: Rect, z: number, skin: Skin, shape: Shape): void {
  const lit: Material = (ctx, out) => {
    const f = (ctx.s / 1.2) % 1;
    if (f < 0.15) { set(out, skin.trimC); return; }
    set(out, [190, 214, 226], 0.9 + ((ctx.t % 3) / 3) * 0.2);
    glow(out, [240, 244, 226]);
  };
  band(sc, r, z, 0.5, 0.25, shape, skin.trim);
  const lr = grow(r, -Math.min(W(r), D(r)) * 0.12);
  mass(sc, lr, z + 0.5, z + 0.5 + FLOOR * 2, shape, lit, skin.top);
  band(sc, lr, z + 0.5 + FLOOR * 2, 0.6, 0.3, shape, skin.trim);
  mast(sc, cxOf(r), cyOf(r), z + 1.1 + FLOOR * 2, rng.range(10, 20), 0.5);
}

/** Fins along the facade of a rectangular mass for vertical texture. */
function fins(sc: Scene, r: Rect, z0: number, z1: number, spacing: number, m: Material): void {
  const depth = 0.55, t = 0.3;
  const nx = Math.max(2, Math.round(W(r) / spacing)), ny = Math.max(2, Math.round(D(r) / spacing));
  for (let i = 1; i < nx; i++) {
    const x = r.x0 + (i * W(r)) / nx;
    sc.box(x - t / 2, r.y1, z0, x + t / 2, r.y1 + depth, z1, { wall: m, top: m });
    sc.box(x - t / 2, r.y0 - depth, z0, x + t / 2, r.y0, z1, { wall: m, top: m });
  }
  for (let i = 1; i < ny; i++) {
    const y = r.y0 + (i * D(r)) / ny;
    sc.box(r.x1, y - t / 2, z0, r.x1 + depth, y + t / 2, z1, { wall: m, top: m });
    sc.box(r.x0 - depth, y - t / 2, z0, r.x0, y + t / 2, z1, { wall: m, top: m });
  }
}

/** Tower styles ---------------------------------------------------------- */

type Ctx3 = { sc: Scene; rng: Rng; size: number; floors: number; S: number };

/** Central tower rectangle, biased toward the back of the lot. */
function towerRect(c: Ctx3, fw: number, fd: number): Rect {
  const w = c.S * fw, d = c.S * fd;
  const x0 = (c.S - w) / 2 + c.rng.range(-0.06, 0.06) * c.S;
  const y0 = Math.max(c.S * 0.08, (c.S - d) / 2 - c.S * c.rng.range(0.02, 0.1));
  return R(x0, y0, x0 + w, y0 + d);
}

function podiumRect(c: Ctx3, t: Rect): Rect {
  const m = c.rng.range(1.5, 3);
  return R(Math.max(1.2, t.x0 - m - c.S * 0.08), Math.max(1.2, t.y0 - m), Math.min(c.S - 1.2, t.x1 + m + c.S * 0.08), Math.min(c.S - c.size * 2.2, t.y1 + m + c.S * 0.06));
}

function styleGlass(c: Ctx3): void {
  const { sc, rng } = c;
  const skin = glassSkin(rng, rng.chance(0.25));
  const t = towerRect(c, rng.range(0.5, 0.62), rng.range(0.44, 0.56));
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(1, 3), true);
  const shape: Shape = rng.chance(0.4) ? 'cham' : 'rect';
  const zTop = c.floors * FLOOR;
  mass(sc, t, pz, zTop, shape, skin.wall);
  if (rng.chance(0.5)) {
    // Crown band of darker glass on the top floors.
    band(sc, t, zTop - FLOOR * 2, FLOOR * 2 + 1.2, 0.3, shape, rng.chance(0.5) ? louver(skin.trimC) : skin.trim);
    crownMech(sc, rng, grow(t, -1.2), zTop + 1.2, skin, shape);
  } else crownMech(sc, rng, t, zTop, skin, shape);
}

const DECO_BRICK: RGB[] = [[150, 86, 66], [128, 74, 58], [170, 128, 96], [112, 96, 84]];

function styleDeco(c: Ctx3, alt = false): void {
  const { sc, rng } = c;
  const pal = alt ? DECO_BRICK : STONE;
  const skin = stoneSkin(rng, pal);
  const pc = rng.pick(pal);
  const pierSkin: Skin = { ...skin, trim: solid(alt ? [214, 204, 180] : scale(pc, 0.82)), trimC: alt ? [214, 204, 180] : scale(pc, 0.82), wall: pierWall({ stone: alt ? brick(pc, [150, 130, 110]) : concrete(pc, FLOOR), glass: rng.pick(PAL.glassDay), spandrel: rng.pick([[92, 80, 64], [70, 74, 80], [110, 90, 70]] as RGB[]), bay: rng.pick([1.8, 2.1, 2.4]), pier: rng.pick([0.6, 0.8]), lit: 0.4 }) };
  const sk = alt || rng.chance(0.7) ? pierSkin : skin;
  let t = towerRect(c, rng.range(0.6, 0.72), rng.range(0.52, 0.62));
  const baseFloors = rng.int(4, 7);
  plaza(sc, rng, t);
  // Wide base block.
  let z = baseFloors * FLOOR;
  sc.box(t.x0, t.y0, 0, t.x1, t.y1, z, { wall: shopWall(sk.wall, { sides: ['front', 'side', 'back'], h: 4.4, glass: rng.pick(SHOP_GLASS), frame: [96, 80, 56], door: 'many', mull: 2.4 }) });
  band(sc, t, z - 0.2, 0.6, 0.35, 'rect', sk.trim);
  const steps = rng.int(3, 4);
  const shaftTop = c.floors * FLOOR * rng.range(0.62, 0.72);
  const tiers: number[] = [shaftTop];
  for (let i = 1; i < steps; i++) tiers.push(tiers[i - 1] + (c.floors * FLOOR - shaftTop) / (steps - 1));
  for (let i = 0; i < tiers.length; i++) {
    const k = i === 0 ? Math.min(W(t), D(t)) * 0.1 : Math.min(W(t), D(t)) * 0.13;
    t = grow(t, -k);
    const zt = Math.round(tiers[i] / FLOOR) * FLOOR;
    if (zt <= z + FLOOR) continue;
    sc.box(t.x0, t.y0, z + 0.4, t.x1, t.y1, zt, { wall: sk.wall, top: sk.top });
    // Corner piers rising slightly above each tier.
    const pw = Math.min(1.6, W(t) * 0.1);
    for (const [px, py] of [[t.x0, t.y0], [t.x1 - pw, t.y0], [t.x0, t.y1 - pw], [t.x1 - pw, t.y1 - pw]]) {
      sc.box(px - 0.15, py - 0.15, z + 0.4, px + pw + 0.15, py + pw + 0.15, zt + 1.6, { wall: sk.trim, top: sk.trim });
    }
    band(sc, t, zt - 0.4, 0.4, 0.2, 'rect', sk.trim);
    z = zt;
  }
  if (alt) crownSpire(sc, rng, t, z, sk, rng.range(16, 30) * (c.size / 3 + 0.4), 'cham');
  else if (rng.chance(0.55)) crownSpire(sc, rng, t, z, sk, rng.range(10, 24) * (c.size / 3 + 0.4), 'rect');
  else crownPyramid(sc, rng, grow(t, -0.5), z, sk);
}

/** Bundled tube: a grid of square shafts topping out at different heights. */
function styleBundled(c: Ctx3): void {
  const { sc, rng, S } = c;
  const skin = glassSkin(rng, rng.chance(0.65));
  const n = c.size >= 3 ? 3 : 2;
  const side = S * rng.range(0.54, 0.62);
  const x0 = (S - side) / 2 + rng.range(-1, 1), y0 = S * 0.42 - side / 2;
  const t = R(x0, y0, x0 + side, y0 + side);
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(1, 2), true);
  const cell = side / n;
  const total = c.floors * FLOOR;
  const fr = n === 3 ? [0.9, 0.78, 0.66, 0.54, 0.44] : [0.8, 0.64, 0.5];
  const hs: number[] = [];
  for (let i = 0; i < n * n; i++) hs.push(rng.pick(fr));
  const top = rng.int(0, n * n - 1);
  hs[top] = 1;
  if (n === 3) hs[(top + 4) % 9] = Math.max(hs[(top + 4) % 9], 0.9);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const r = R(x0 + i * cell, y0 + j * cell, x0 + (i + 1) * cell, y0 + (j + 1) * cell);
      const h = Math.max(pz + FLOOR * 6, Math.round((total * hs[j * n + i]) / FLOOR) * FLOOR);
      sc.box(r.x0, r.y0, pz, r.x1, r.y1, h, { wall: skin.wall });
      band(sc, r, h - 0.4, 1.4, 0.06, 'rect', louver(skin.trimC));
      if (j * n + i === top) {
        mast(sc, r.x0 + cell * 0.3, cyOf(r), h + 1, rng.range(14, 24), 0.6);
        mast(sc, r.x1 - cell * 0.3, cyOf(r), h + 1, rng.range(10, 20), 0.6);
      } else if (rng.chance(0.4)) roofClutter(sc, rng, r.x0, r.y0, r.x1, r.y1, h + 1, 2);
    }
  }
}

/** Modernist slab on pilotis with blank stone end walls and a domed assembly drum. */
function styleSlab(c: Ctx3): void {
  const { sc, rng, S } = c;
  const alongX = rng.chance(0.5);
  const long = S * rng.range(0.66, 0.76), thin = S * rng.range(0.2, 0.25);
  const cx = S / 2 + rng.range(-1, 1) * S * 0.04, cy = S * 0.4;
  const t = alongX ? R(cx - long / 2, cy - thin / 2, cx + long / 2, cy + thin / 2) : R(cx - thin / 2, cy - long / 2, cx + thin / 2, cy + long / 2);
  plaza(sc, rng, grow(t, 2));
  const skin = glassSkin(rng);
  const endC = rng.pick(STONE);
  const endM = concrete(endC, 6);
  const zTop = Math.round(c.floors * 0.82) * FLOOR;
  const lift = FLOOR * 2;
  sc.box(t.x0 + 1.6, t.y0 + 1.6, 0, t.x1 - 1.6, t.y1 - 1.6, lift, { wall: shopWall(solid([60, 62, 66]), { sides: ['front', 'side', 'back'], h: lift, glass: rng.pick(SHOP_GLASS), frame: [70, 72, 76], door: 'many', mull: 2, goods: false }) });
  const colM = concrete(endC, 3);
  const nc = Math.max(3, Math.round((alongX ? W(t) : D(t)) / 5));
  for (let i = 0; i <= nc; i++) {
    const u = 0.5 + (i * ((alongX ? W(t) : D(t)) - 1)) / nc;
    if (alongX) { post(sc, t.x0 + u, t.y0 + 0.5, 0, lift, 0.9, colM); post(sc, t.x0 + u, t.y1 - 0.5, 0, lift, 0.9, colM); }
    else { post(sc, t.x0 + 0.5, t.y0 + u, 0, lift, 0.9, colM); post(sc, t.x1 - 0.5, t.y0 + u, 0, lift, 0.9, colM); }
  }
  sc.box(t.x0, t.y0, lift, t.x1, t.y1, zTop, alongX ? { wall: skin.wall, left: endM, right: endM } : { wall: skin.wall, front: endM, back: endM });
  band(sc, t, zTop - FLOOR, FLOOR + 0.6, 0.2, 'rect', louver(skin.trimC));
  sc.flat(t.x0 + 0.2, t.y0 + 0.2, t.x1 - 0.2, t.y1 - 0.2, zTop + 0.62, skin.top, 'roof');
  roofClutter(sc, rng, t.x0 + 0.5, t.y0 + 0.5, t.x1 - 0.5, t.y1 - 0.5, zTop + 0.6, 3);
  // Domed assembly drum on the free side.
  const dr = S * rng.range(0.1, 0.13);
  const dx = alongX ? cx + rng.range(-0.25, 0.25) * long : (cx < S / 2 ? t.x1 + (S - t.x1) / 2 : t.x0 / 2);
  const dy = alongX ? t.y1 + (S - 2 - t.y1) / 2 : cy + rng.range(-0.2, 0.2) * long;
  if ((alongX ? S - 2 - t.y1 : Math.max(S - t.x1, t.x0)) > dr * 2 + 2) {
    const drumH = FLOOR * 3;
    const drumM = ribbonWall({ band: concrete(endC, FLOOR), glass: rng.pick(PAL.glassDay), glassFrac: 0.3, z0: FLOOR });
    sc.cylinder(dx, dy, 0, drumH, dr, arc(drumM, dr, 0, drumH), solid(scale(endC, 0.85)));
    sc.ellipsoid(dx, dy, drumH, dr * 0.85, dr * 0.85, dr * 0.45, solid(rng.pick([[200, 200, 196], [96, 150, 130], [150, 156, 162]] as RGB[]), 0.04));
  }
}

function styleStepped(c: Ctx3): void {
  const { sc, rng } = c;
  const skin = glassSkin(rng);
  let t = towerRect(c, rng.range(0.58, 0.7), rng.range(0.5, 0.62));
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  let z = podium(sc, rng, pr, rng.int(2, 4), rng.chance(0.6));
  const tiers = rng.int(3, 4);
  const total = c.floors * FLOOR;
  let zt = z;
  const shape: Shape = rng.chance(0.3) ? 'cham' : 'rect';
  for (let i = 0; i < tiers; i++) {
    const frac = i === tiers - 1 ? 1 : zt / total + (1 - zt / total) * rng.range(0.4, 0.6);
    zt = Math.max(z + FLOOR * 3, Math.round((total * Math.min(1, frac)) / FLOOR) * FLOOR);
    if (i === tiers - 1) zt = Math.max(zt, Math.round(total / FLOOR) * FLOOR);
    const tierSkin = i % 2 === 1 && rng.chance(0.4) ? glassSkin(rng) : skin;
    mass(sc, t, z, zt, shape, tierSkin.wall, tierSkin.top);
    band(sc, t, zt - 0.3, 0.6, 0.2, shape, skin.trim);
    z = zt;
    if (i < tiers - 1) {
      // Asymmetric setback: two or three sides step in.
      const s = Math.min(W(t), D(t)) * rng.range(0.12, 0.2);
      const pick = rng.int(0, 3);
      t = inset(t, pick !== 0 ? s : 0.6, pick !== 1 ? s : 0.6, pick !== 2 ? s : 0.6, pick !== 3 ? s : 0.6);
    }
  }
  if (rng.chance(0.5)) crownLantern(sc, rng, t, z + 0.3, skin, shape);
  else {
    crownMech(sc, rng, t, z + 0.3, skin, shape);
    if (rng.chance(0.6)) mast(sc, t.x0 + 1.5, t.y0 + 1.5, z + 0.3, rng.range(10, 22));
  }
}

function styleRound(c: Ctx3): void {
  const { sc, rng } = c;
  const skin = glassSkin(rng);
  const rad = c.S * rng.range(0.24, 0.3);
  const cx = c.S / 2 + rng.range(-1, 1), cy = c.S * 0.46;
  const t = R(cx - rad, cy - rad, cx + rad, cy + rad);
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(2, 3), rng.chance(0.5));
  const zTop = c.floors * FLOOR;
  mass(sc, t, pz, zTop, 'round', skin.wall, skin.top);
  // Mechanical rings every ~12 floors.
  const ringM = louver(skin.trimC);
  for (let z = pz + FLOOR * 12; z < zTop - FLOOR * 4; z += FLOOR * 12) sc.cylinder(cx, cy, z, FLOOR * 0.7, rad + 0.25, arc(ringM, rad + 0.25, z, z + FLOOR * 0.7), skin.trim);
  sc.cylinder(cx, cy, zTop, 1, rad + 0.3, arc(skin.trim, rad + 0.3, zTop, zTop + 1), skin.top);
  const kind = rng.int(0, 2);
  if (kind === 0) crownLantern(sc, rng, grow(t, -rad * 0.2), zTop + 1, skin, 'round');
  else if (kind === 1) {
    const r2 = rad * 0.6;
    sc.cylinder(cx, cy, zTop + 1, FLOOR * 2, r2, arc(skin.wall, r2, zTop + 1, zTop + 1 + FLOOR * 2), skin.trim);
    sc.cone(cx, cy, zTop + 1 + FLOOR * 2, rad * rng.range(1.2, 2), r2 * 0.95, solid(rng.pick(METAL), 0.04));
  } else {
    mech(sc, rng, R(cx - rad * 0.45, cy - rad * 0.45, cx + rad * 0.45, cy + rad * 0.45), zTop + 1, 3.5);
    mast(sc, cx + rad * 0.5, cy, zTop + 1, rng.range(12, 24), 0.5);
  }
}

function stylePyramid(c: Ctx3): void {
  const { sc, rng } = c;
  const glassy = rng.chance(0.5);
  const skin = glassy ? glassSkin(rng) : stoneSkin(rng, GRANITE);
  const sq = c.S * rng.range(0.48, 0.58);
  const cx = c.S / 2 + rng.range(-1, 1), cy = c.S * 0.45;
  let t = R(cx - sq / 2, cy - sq / 2, cx + sq / 2, cy + sq / 2);
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(1, 3), glassy);
  const zTop = Math.round((c.floors * FLOOR * 0.9) / FLOOR) * FLOOR;
  // Corner piers in contrasting material.
  sc.box(t.x0, t.y0, pz, t.x1, t.y1, zTop, { wall: skin.wall, top: skin.top });
  const pw = sq * 0.14;
  const pierM = glassy ? concrete(rng.pick(STONE), FLOOR) : skin.trim;
  for (const [px, py] of [[t.x0, t.y0], [t.x1 - pw, t.y0], [t.x0, t.y1 - pw], [t.x1 - pw, t.y1 - pw]]) {
    sc.box(px - 0.4, py - 0.4, pz, px + pw + 0.4, py + pw + 0.4, zTop + 1.5, { wall: pierM, top: pierM });
  }
  t = grow(t, -sq * 0.08);
  const z2 = zTop + FLOOR * 3;
  sc.box(t.x0, t.y0, zTop, t.x1, t.y1, z2, { wall: skin.wall });
  crownPyramid(sc, rng, t, z2, skin);
}

function styleTwin(c: Ctx3): void {
  const { sc, rng, S } = c;
  const glassy = rng.chance(0.6);
  const skinA = glassy ? glassSkin(rng) : stoneSkin(rng);
  const skinB = rng.chance(0.5) ? skinA : glassy ? glassSkin(rng) : stoneSkin(rng);
  const tw = S * rng.range(0.3, 0.36);
  const a = R(S * 0.1, S * 0.1, S * 0.1 + tw, S * 0.1 + tw);
  const b = R(S * 0.9 - tw, S * 0.3, S * 0.9, S * 0.3 + tw);
  if (rng.chance(0.5)) { const ax0 = a.x0; a.x0 = S - a.x1; a.x1 = S - ax0; const bx0 = b.x0; b.x0 = S - b.x1; b.x1 = S - bx0; }
  const pr = R(S * 0.07, S * 0.07, S * 0.93, Math.min(S - c.size * 2.4, S * 0.3 + tw + S * 0.04));
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(2, 3), glassy);
  const hA = c.floors * FLOOR;
  const hB = Math.round((c.floors * rng.range(0.62, 0.82))) * FLOOR;
  const shapeA: Shape = rng.chance(0.35) ? 'cham' : 'rect';
  mass(sc, a, pz, hA, shapeA, skinA.wall);
  mass(sc, b, pz, hB, 'rect', skinB.wall);
  if (rng.chance(0.5)) crownSpire(sc, rng, a, hA, skinA, rng.range(8, 18), shapeA);
  else crownLantern(sc, rng, a, hA, skinA, shapeA);
  if (rng.chance(0.5)) crownMech(sc, rng, b, hB, skinB, 'rect');
  else crownHelipad(sc, rng, b, hB, skinB);
  // Sky bridge where the towers overlap in y.
  const oy0 = Math.max(a.y0, b.y0) + 1, oy1 = Math.min(a.y1, b.y1) - 1;
  if (oy1 - oy0 > 3 && rng.chance(0.7)) {
    const bz = Math.round((hB * 0.55) / FLOOR) * FLOOR;
    const bx0 = Math.min(a.x1, b.x1) === a.x1 ? a.x1 : b.x1, bx1 = Math.min(a.x1, b.x1) === a.x1 ? b.x0 : a.x0;
    const yc = (oy0 + oy1) / 2;
    sc.box(Math.min(bx0, bx1), yc - 2, bz, Math.max(bx0, bx1), yc + 2, bz + FLOOR * 2, { wall: curtainWall([150, 180, 200], FLOOR, { spandrel: skinA.trimC, lit: 0.7 }), top: skinA.trim });
  }
}

function styleHelipad(c: Ctx3): void {
  const { sc, rng } = c;
  const dark = rng.chance(0.6);
  const skin = dark ? glassSkin(rng, true) : stoneSkin(rng, STONE);
  const t = towerRect(c, rng.range(0.5, 0.6), rng.range(0.46, 0.56));
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(1, 2), dark);
  const zTop = c.floors * FLOOR;
  sc.box(t.x0, t.y0, pz, t.x1, t.y1, zTop, { wall: skin.wall });
  if (rng.chance(0.7)) fins(sc, t, pz, zTop + 0.8, rng.pick([3, 4, 5]), solid(rng.pick(METAL), 0.03));
  crownHelipad(sc, rng, t, zTop, skin);
}

function stylePostmodern(c: Ctx3): void {
  const { sc, rng } = c;
  const g = rng.pick(GRANITE);
  const stone = concrete(g, FLOOR);
  const wall = pierWall({ stone, glass: rng.pick(PAL.glassDay), spandrel: scale(g, 0.55), bay: rng.pick([2.4, 3]), pier: 1, lit: 0.4 });
  const skin: Skin = { wall, trim: solid(scale(g, 0.8)), trimC: scale(g, 0.8), top: gravelRoof([130, 128, 124]), glassy: false };
  const t = towerRect(c, rng.range(0.56, 0.66), rng.range(0.42, 0.5));
  plaza(sc, rng, grow(t, 1.5));
  const zTop = Math.round((c.floors * FLOOR * 0.92) / FLOOR) * FLOOR;
  // Two-storey arcade base.
  const arcH = FLOOR * 2 + 1;
  sc.box(t.x0 + 1.6, t.y0 + 1.6, 0, t.x1 - 1.6, t.y1 - 1.6, arcH, { wall: shopWall(solid([60, 56, 52]), { sides: ['front', 'side', 'back'], h: arcH, glass: rng.pick(SHOP_GLASS), frame: [80, 70, 60], door: 'many', mull: 2.4 }) });
  const cols = Math.round(W(t) / 4);
  for (let i = 0; i <= cols; i++) {
    const x = t.x0 + 0.5 + (i * (W(t) - 1)) / cols;
    post(sc, x, t.y1 - 0.5, 0, arcH, 1, stone);
    post(sc, x, t.y0 + 0.5, 0, arcH, 1, stone);
  }
  sc.box(t.x0, t.y0, arcH, t.x1, t.y1, zTop, { wall: skin.wall });
  band(sc, t, arcH, 0.6, 0.3, 'rect', skin.trim);
  // Central glass bay projecting on front and back.
  const bw = W(t) * 0.3, bx = cxOf(t);
  const bayM = curtainWall(rng.pick(PAL.curtain), FLOOR, { spandrel: scale(g, 0.6), lit: 0.5 });
  const ped = concrete(scale(g, 1.12), 1.2);
  if (rng.chance(0.55)) {
    // Glass bay rising above a corniced roof, capped with a pediment.
    const bz = zTop + FLOOR * 3;
    sc.box(bx - bw / 2, t.y0 - 1.2, arcH + 0.6, bx + bw / 2, t.y1 + 1.2, bz, { wall: bayM, top: skin.top });
    flatRoof(sc, rng, t, zTop, stone, { cornice: skin.trim, parapetH: 1 });
    crownGable(sc, rng, R(bx - bw / 2, t.y0 - 1.2, bx + bw / 2, t.y1 + 1.2), bz, skin, ped);
    roofClutter(sc, rng, t.x0 + 0.5, t.y0 + 0.5, bx - bw / 2 - 0.5, t.y1 - 0.5, zTop, 2);
  } else {
    // Bay stops short; the whole tower wears a broad pediment.
    sc.box(bx - bw / 2, t.y0 - 1.2, arcH + 0.6, bx + bw / 2, t.y1 + 1.2, zTop - FLOOR * 2, { wall: bayM, top: skin.trim });
    crownGable(sc, rng, t, zTop, skin, ped);
  }
}

function styleSlope(c: Ctx3): void {
  const { sc, rng } = c;
  const skin = rng.chance(0.7) ? glassSkin(rng) : stoneSkin(rng);
  const t = towerRect(c, rng.range(0.52, 0.62), rng.range(0.5, 0.6));
  const pr = podiumRect(c, t);
  plaza(sc, rng, pr);
  const pz = podium(sc, rng, pr, rng.int(2, 3), skin.glassy);
  const zTop = Math.round((c.floors * FLOOR * 0.88) / FLOOR) * FLOOR;
  sc.box(t.x0, t.y0, pz, t.x1, t.y1, zTop, { wall: skin.wall });
  // Notched corner column of different glass for vertical emphasis.
  const nw = W(t) * 0.22;
  const notch = glassSkin(rng);
  sc.box(t.x1 - nw, t.y1 - nw, pz, t.x1 + 0.6, t.y1 + 0.6, zTop + FLOOR, { wall: notch.wall, top: notch.trim });
  crownSlope(sc, rng, t, zTop, skin);
}

const SKY_STYLES: ((c: Ctx3) => void)[] = [styleGlass, styleDeco, styleRound, styleStepped, stylePyramid, styleTwin,
  styleHelipad, stylePostmodern, (c) => styleDeco(c, true), styleSlope, styleBundled, styleSlab];

function skyscraper(sc: Scene, rng: Rng, size: number, variant: number): void {
  const floors = size === 2 ? rng.int(20, 30) : size === 3 ? rng.int(28, 42) : rng.int(38, 55);
  SKY_STYLES[variant % SKY_STYLES.length]({ sc, rng, size, floors, S: sc.S });
}

// ======================================================================= registry

export const COM_GENERATORS: BuildingGenerator[] = [
  { kind: 'com-1', sizes: [1], variants: 20, build: (sc, rng, _size, v) => COM1_TYPES[v % COM1_TYPES.length](sc, rng) },
  { kind: 'com-2', sizes: [2], variants: 16, build: (sc, rng, _size, v) => COM2_TYPES[v % COM2_TYPES.length](sc, rng) },
  { kind: 'com-3', sizes: [2, 3, 4], variants: 12, build: (sc, rng, size, v) => skyscraper(sc, rng, size, v) },
];
