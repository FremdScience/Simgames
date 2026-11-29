/**
 * Phase 2 service, utility and park buildings: police, fire, health, education,
 * parks and recreation, water and garbage. All coordinates are meters in the
 * footprint-local frame (x, y in [0, S], z up); the street-facing front is +y.
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix, scale } from '../color';
import {
  brick, concrete, corrugated, curtainWall, foliage, gravelRoof, lawn, metalRoof, paving, pool, set, shingles, solid,
  stucco, tiles, windows,
} from '../materials';
import type { Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, parapet, roofClutter, smallTree, standardWindows } from './kit';

// ------------------------------------------------------------------ small utils

const INV32 = 1 / 4294967296;
const h01 = (a: number, b: number, seed: number): number => hash2(a, b, seed) * INV32;
const grain = (ctx: ShadeCtx, seed = 0): number => h01(ctx.px, ctx.py, seed + ctx.info.seed);
const glow = (out: ShadeOut, c: RGB, k = 1): void => { out.er = c[0] * k; out.eg = c[1] * k; out.eb = c[2] * k; };

type Pt = [number, number];
type Pred = (x: number, y: number) => boolean;

// ------------------------------------------------------------------ palette

const WHITE: RGB = [238, 238, 232];
const NAVY: RGB = [30, 48, 104];
const COP_BLUE: RGB = [40, 82, 172];
const FIRE_RED: RGB = [196, 36, 30];
const GOLD: RGB = [236, 192, 60];
const STEEL: RGB = [128, 134, 140];
const DARK: RGB = [58, 60, 64];
const ASPHALT: RGB = [84, 86, 90];
const SIDEWALK: RGB = [198, 194, 184];
const CONC: RGB = [186, 182, 174];
const DIRT: RGB = [150, 116, 80];
const SAND: RGB = [218, 196, 146];
const GRASS: RGB = [104, 150, 60];
const WATER: RGB = [58, 116, 156];
const GLASS: RGB = [70, 100, 124];
const PATH: RGB = [206, 194, 166];
const STONE: RGB[] = [[216, 208, 188], [206, 198, 178], [224, 218, 202], [198, 188, 168]];
const WARM: RGB = [255, 214, 150];
const RED_L: RGB = [230, 40, 36];
const BLUE_L: RGB = [40, 90, 240];
const FLOWERS: RGB[] = [[220, 60, 70], [240, 200, 60], [236, 236, 240], [200, 90, 180], [250, 140, 60]];

const sm = (c: RGB, sp = 0.05): Material => solid(c, sp);
const grassM = (rng: Rng, c: RGB = GRASS): Material => lawn(jitter(c, 0.1, rng.next()));

// ------------------------------------------------------------------ materials

interface Decal { p: Pred; m: Material }

/** Flat/ground material with decals: the first matching predicate wins (s,t = model x,y on flats). */
function layered(base: Material, ds: Decal[]): Material {
  return (ctx, out) => {
    for (let i = 0; i < ds.length; i++) if (ds[i].p(ctx.s, ctx.t)) { ds[i].m(ctx, out); return; }
    base(ctx, out);
  };
}
const inRect = (x0: number, y0: number, x1: number, y1: number): Pred => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const inEll = (cx: number, cy: number, rx: number, ry: number): Pred => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
function segDist(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}
/** Within w/2 of a polyline. */
const onPath = (pts: Pt[], w: number): Pred => (x, y) => {
  for (let i = 0; i + 1 < pts.length; i++) if (segDist(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) < w / 2) return true;
  return false;
};
/** Elliptical ring of width w. */
const onRing = (cx: number, cy: number, rx: number, ry: number, w: number): Pred => (x, y) => {
  const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
  return Math.abs(d - 1) * Math.min(rx, ry) < w / 2;
};

/** Open water with gentle ripples and glints. */
function waterM(c: RGB = WATER): Material {
  return (ctx, out) => {
    const w = Math.sin(ctx.s * 1.3 + ctx.t * 0.7) * Math.sin(ctx.t * 1.9 - ctx.s * 0.4);
    const g = grain(ctx, 4);
    set(out, c, 1 + w * 0.07 + (g > 0.975 ? 0.35 : 0) + (g - 0.5) * 0.04);
  };
}
const pathM = paving(PATH, 0.9);
const sidewalkM = paving(SIDEWALK, 1.2);
const lampMat: Material = (ctx, out) => { set(out, [246, 242, 216]); glow(out, [255, 238, 190]); };
const lightM = (c: RGB): Material => (ctx, out) => { set(out, c); glow(out, c); out.unlit = true; };

/** Horizontal bands over a wall material: [z0, z1, material]. */
function banded(base: Material, bands: [number, number, Material][]): Material {
  return (ctx, out) => {
    for (const [a, b, mm] of bands) if (ctx.t >= a && ctx.t < b) { mm(ctx, out); return; }
    base(ctx, out);
  };
}

/** Continuous ribbon windows per floor (modern institutional). */
function ribbon(base: Material, glass: RGB, floorH: number, floors: number, z0 = 0, frac = 0.42, mull = 1.6, lit = 0.5): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const f = Math.floor(t / floorH);
    if (f < 0 || f >= floors || ctx.s < 0.6 || ctx.s > ctx.info.len - 0.6) { base(ctx, out); return; }
    const tf = t - f * floorH;
    const g0 = floorH * 0.3, g1 = g0 + floorH * frac;
    if (tf < g0 || tf > g1) { base(ctx, out); return; }
    if ((ctx.s / mull) % 1 < 0.07) { set(out, scale(glass, 0.6)); return; }
    const h = h01(f, Math.floor(ctx.s / mull), ctx.info.seed + 3);
    set(out, glass, 0.85 + ((tf - g0) / (g1 - g0)) * 0.3 + (h - 0.5) * 0.12);
    if (h < lit) glow(out, WARM, 0.8);
  };
}

/** Big roll-up bay doors evenly spread along front walls; `open` indices show a dark interior. */
interface BayOpts { n: number; w: number; h: number; c: RGB; open?: number[]; margin?: number; frame?: RGB; lites?: boolean }
function bayDoors(base: Material, o: BayOpts): Material {
  const frame = o.frame ?? [236, 234, 228];
  return (ctx, out) => {
    if (ctx.info.side === 'front' && ctx.t < o.h + 0.3) {
      const mg = o.margin ?? 0;
      const pitch = (ctx.info.len - 2 * mg) / o.n;
      const i = Math.floor((ctx.s - mg) / pitch);
      if (i >= 0 && i < o.n) {
        const ls = ctx.s - mg - (i + 0.5) * pitch;
        if (Math.abs(ls) < o.w / 2 + 0.25) {
          if (Math.abs(ls) > o.w / 2 || ctx.t > o.h) { set(out, frame); return; }
          if (o.open?.includes(i)) { set(out, [30, 30, 34], 1 + ctx.t * 0.03); glow(out, WARM, 0.35); return; }
          if (o.lites && ctx.t > o.h * 0.58 && ctx.t < o.h * 0.7 && ((ls + o.w / 2) / 0.9) % 1 > 0.18) { set(out, GLASS, 1.1); glow(out, WARM, 0.6); return; }
          set(out, o.c, (ctx.t / 0.34) % 1 < 0.16 ? 0.8 : 1 + (grain(ctx) - 0.5) * 0.04);
          return;
        }
      }
    }
    base(ctx, out);
  };
}
/** World x of bay door i on a front wall spanning [x0, x1] (front walls run from x1 toward x0). */
const bayX = (x0: number, x1: number, n: number, i: number, mg = 0): number => x1 - mg - (i + 0.5) * ((x1 - x0 - 2 * mg) / n);

/** Emblem panel centered on its face: a badge star (police) or a cross (health). */
function emblemMat(kind: 'star' | 'cross' | 'maltese', bg: RGB, fg: RGB, z0: number, z1: number, rim: RGB = scale(bg, 0.7)): Material {
  return (ctx, out) => {
    const len = ctx.info.len, h = z1 - z0;
    const r = Math.min(len, h) / 2;
    const ds = ctx.s - len / 2, dt = ctx.t - (z0 + z1) / 2;
    if (Math.abs(ds) > len / 2 - 0.12 || Math.abs(dt) > h / 2 - 0.12) { set(out, rim); return; }
    const u = ds / r, w = dt / r;
    let on = false;
    if (kind === 'cross') on = (Math.abs(u) < 0.24 && Math.abs(w) < 0.72) || (Math.abs(w) < 0.24 && Math.abs(u) < 0.72);
    else if (kind === 'maltese') {
      const au = Math.abs(u), aw = Math.abs(w);
      on = (aw >= au && aw < 0.8 && au < 0.08 + aw * 0.42) || (au > aw && au < 0.8 && aw < 0.08 + au * 0.42);
      if (Math.hypot(u, w) < 0.2) on = false;
      if (Math.hypot(u, w) < 0.14) on = true;
    } else {
      const d = Math.hypot(u, w);
      const a = Math.atan2(u, w) / ((Math.PI * 2) / 5);
      const f = Math.abs((((a % 1) + 1) % 1) - 0.5) * 2;
      on = d < 0.28 + 0.36 * f * f || (d > 0.74 && d < 0.86);
    }
    if (on) { set(out, fg); glow(out, fg, 0.7); return; }
    set(out, bg, 1 + (grain(ctx) - 0.5) * 0.04);
    glow(out, bg, 0.3);
  };
}

/** Pseudo-glyph (3x5 cells): lettering-like, never real text. */
function glyphOn(seed: number, gi: number, cx: number, cy: number): boolean {
  const g = hash2(gi, 4211, seed);
  if (gi > 0 && (g & 7) === 0) return false;
  const m = (g >>> 3) & 0xff;
  return ((m & 1) !== 0 && cx === 0) || ((m & 2) !== 0 && cx === 2) || ((m & 4) !== 0 && cy === 4)
    || ((m & 8) !== 0 && cy === 2) || ((m & 16) !== 0 && cy === 0) || ((m & 32) !== 0 && cx === 1 && cy > 0 && cy < 4)
    || ((m & 64) !== 0 && cx === 0 && cy >= 2) || ((m & 128) !== 0 && cx === 2 && cy <= 2) || (m === 0 && cy === 2);
}

/** Sign board face (front walls) with a border and centered pseudo-lettering. */
function signMat(bg: RGB, fg: RGB, seed: number, z0: number, z1: number, lit = true): Material {
  const h = z1 - z0;
  const brd = scale(bg, 0.65);
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0;
    const bw = Math.min(0.12, Math.min(h, len) * 0.09);
    if (lt < bw || lt > h - bw || ctx.s < bw || ctx.s > len - bw) { set(out, brd); return; }
    const cell = (h * 0.56) / 5, adv = cell * 4;
    const n = Math.max(1, Math.floor((len - h * 0.4) / adv));
    const a = ctx.s - (len - (n * adv - cell)) / 2, b = lt - h * 0.22;
    let on = false;
    if (a >= 0 && b >= 0 && b < cell * 5) {
      const gi = Math.floor(a / adv);
      const cx = Math.floor((a - gi * adv) / cell);
      on = gi < n && cx < 3 && glyphOn(seed, gi, cx, Math.floor(b / cell));
    }
    if (on) { set(out, fg); if (lit) glow(out, fg); return; }
    set(out, bg, 1 + (grain(ctx) - 0.5) * 0.04);
    if (lit) glow(out, bg, 0.3);
  };
}

/** Clock face centered on its face. */
function clockMat(bg: RGB, z0: number, z1: number, seed: number): Material {
  const hA = h01(seed, 1, 9) * Math.PI * 2, mA = h01(seed, 2, 9) * Math.PI * 2;
  return (ctx, out) => {
    const len = ctx.info.len, h = z1 - z0;
    const r = Math.min(len, h) / 2 - 0.15;
    const u = ctx.s - len / 2, w = ctx.t - (z0 + z1) / 2;
    const d = Math.hypot(u, w);
    if (d > r) { set(out, bg, 1 + (grain(ctx) - 0.5) * 0.05); return; }
    if (d > r * 0.85) { set(out, [40, 40, 44]); return; }
    const hand = (a: number, l: number): boolean => {
      const ex = Math.sin(a) * l * r, ey = Math.cos(a) * l * r;
      return segDist(u, w, 0, 0, ex, ey) < r * 0.09;
    };
    if (hand(hA, 0.5) || hand(mA, 0.78)) { set(out, [30, 30, 34]); return; }
    set(out, [246, 244, 232]);
    glow(out, [255, 240, 200], 0.8);
  };
}

/** Chain-link mesh: see-through diagonal wires (pixel space). */
function meshMat(c: RGB): Material {
  return (ctx, out) => {
    const a = (ctx.px + ctx.py) % 3, b = (ctx.px - ctx.py + 30000) % 3;
    if (a !== 0 && b !== 0) { out.a = 0; return; }
    set(out, c);
  };
}

/** Trash: grey-brown base with bright litter specks. */
const TRASH: RGB[] = [[236, 236, 230], [60, 110, 190], [210, 60, 50], [240, 200, 60], [70, 150, 80], [40, 40, 44], [200, 160, 120]];
const trashM: Material = (ctx, out) => {
  const p = ctx.pos;
  const c = h01(Math.floor(p[0] * 16 / 0.9), Math.floor(p[1] * 16 / 0.9) + Math.floor(p[2] * 16 / 0.9) * 977, 31);
  const g = grain(ctx, 7);
  if (g < 0.09) { set(out, mix(TRASH[Math.floor(g * 1000) % TRASH.length], [130, 120, 104], 0.3)); return; }
  set(out, c < 0.45 ? [128, 116, 98] : c < 0.8 ? [112, 104, 92] : [146, 132, 108], 0.9 + g * 0.16);
};
const dirtM = (c: RGB = DIRT): Material => (ctx, out) => {
  const g = grain(ctx, 5);
  set(out, c, 0.9 + g * 0.18 + (h01(Math.floor(ctx.s / 1.3), Math.floor(ctx.t / 1.3), 17) > 0.8 ? -0.07 : 0));
};

// ------------------------------------------------------------------ geometry helpers

function post(sc: Scene, x: number, y: number, z0: number, z1: number, w: number, m: Material): void {
  sc.box(x - w / 2, y - w / 2, z0, x + w / 2, y + w / 2, z1, { wall: m, top: m });
}

/** Extrude a convex CCW polygon (seen from above). */
function prism(sc: Scene, pts: Pt[], z0: number, z1: number, wall: Material, top?: Material): void {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 1e-6) continue;
    const nx = (by - ay) / l, ny = -(bx - ax) / l;
    sc.wall(ax, ay, bx, by, z0, z1, nx, ny, wall, ny > 0.9 ? 'front' : ny < -0.9 ? 'back' : 'side');
  }
  if (top) sc.poly(pts.map(([x, y]) => [x, y, z1] as Vec3), top, 'roof');
}

/** Truncated pyramid (berm, mound, plinth): base rect at z0, top rect inset by `ins` at z1. */
function frustum(sc: Scene, x0: number, y0: number, x1: number, y1: number, z0: number, ins: number, z1: number, side: Material, top?: Material): void {
  const a: Vec3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]];
  const b: Vec3[] = [[x0 + ins, y0 + ins, z1], [x1 - ins, y0 + ins, z1], [x1 - ins, y1 - ins, z1], [x0 + ins, y1 - ins, z1]];
  const outs: Vec3[] = [[0, -1, 1], [1, 0, 1], [0, 1, 1], [-1, 0, 1]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const len = Math.hypot(a[j][0] - a[i][0], a[j][1] - a[i][1]);
    const sl = Math.hypot(ins, z1 - z0);
    sc.poly([a[i], a[j], b[j], b[i]], side, 'roof', [[0, 0], [len, 0], [len - ins, sl], [ins, sl]], outs[i]);
  }
  if (top) sc.flat(x0 + ins, y0 + ins, x1 - ins, y1 - ins, z1, top);
}

/** Four-sided pyramid roof. */
function pyramid(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, h: number, m: Material): void {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, zt = z + h;
  const tri = (a: Vec3, b: Vec3, o: Vec3): void => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    sc.poly([a, b, [cx, cy, zt]], m, 'roof', [[0, 0], [len, 0], [len / 2, h]], o);
  };
  tri([x0, y1, z], [x1, y1, z], [0, 1, 1]);
  tri([x0, y0, z], [x1, y0, z], [0, -1, 1]);
  tri([x0, y0, z], [x0, y1, z], [-1, 0, 1]);
  tri([x1, y0, z], [x1, y1, z], [1, 0, 1]);
}

/** Gravel roof inside a parapet with optional rooftop units. */
function flatTop(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallM: Material, units = 0, roofC?: RGB): void {
  sc.flat(x0, y0, x1, y1, z + 0.02, gravelRoof(roofC ?? rng.pick(PAL.flatRoof)), 'roof');
  parapet(sc, x0, y0, x1, y1, z, wallM, 0.6, 0.28);
  if (units > 0 && x1 - x0 > 5 && y1 - y0 > 5) roofClutter(sc, rng, x0 + 0.4, y0 + 0.4, x1 - 0.4, y1 - 0.4, z, units);
}

/** Tree kept inside the lot. */
function tree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75, conifer?: boolean): void {
  const m = Math.min(4.3, 4.3 * k) + 0.35;
  const S = sc.S;
  const cx = Math.min(S - m, Math.max(m, x)), cy = Math.min(S - m, Math.max(m, y));
  if (conifer === undefined) smallTree(sc, rng, cx, cy, k);
  else {
    // Deterministic type: reuse smallTree's look via a forced conifer chance.
    if (conifer) { sc.cylinder(cx, cy, 0, 1.6 * k, 0.22 * k, sm([92, 68, 48], 0.1)); sc.cone(cx, cy, 1 * k, 7.5 * k, 2.2 * k, foliage(jitter([52, 96, 58], 0.15, rng.next()), 31)); }
    else smallTree(sc, rng, cx, cy, k);
  }
}

function shrub(sc: Scene, rng: Rng, x: number, y: number, r: number, c: RGB = [78, 124, 54]): void {
  sc.ellipsoid(x, y, r * 0.75, r, r, r * 0.8, foliage(jitter(c, 0.2, rng.next()), 3));
}

/** Flower bed: low hedge-like mound with colored specks. */
function flowerBed(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const a = rng.pick(FLOWERS), b = rng.pick(FLOWERS);
  const fm: Material = (ctx, out) => {
    const g = grain(ctx, 11);
    if (g < 0.5) set(out, g < 0.25 ? a : b, 0.9 + g * 0.3);
    else set(out, [70, 116, 50], 0.85 + g * 0.2);
  };
  sc.box(x0, y0, 0, x1, y1, 0.35, { wall: sm([120, 96, 70]), top: fm });
}

function bench(sc: Scene, x: number, y: number, alongX: boolean): void {
  const wood = sm([150, 108, 66], 0.1), iron = sm([50, 52, 56]);
  const hx = alongX ? 0.85 : 0.25, hy = alongX ? 0.25 : 0.85;
  sc.box(x - hx, y - hy, 0.38, x + hx, y + hy, 0.5, { wall: wood, top: wood });
  if (alongX) sc.box(x - hx, y - hy - 0.05, 0.5, x + hx, y - hy + 0.07, 0.95, { wall: wood, top: wood });
  else sc.box(x - hx - 0.05, y - hy, 0.5, x - hx + 0.07, y + hy, 0.95, { wall: wood, top: wood });
  for (const s of [-1, 1]) {
    const px = alongX ? x + s * (hx - 0.15) : x, py = alongX ? y : y + s * (hy - 0.15);
    sc.box(px - 0.06, py - 0.06, 0, px + 0.06, py + 0.06, 0.38, { wall: iron });
  }
}

function lampPost(sc: Scene, x: number, y: number, h = 4.2): void {
  const iron = sm([54, 56, 60]);
  post(sc, x, y, 0, h, 0.14, iron);
  sc.box(x - 0.22, y - 0.22, h, x + 0.22, y + 0.22, h + 0.45, { wall: lampMat, top: iron });
}

function flagpole(sc: Scene, x: number, y: number, h: number, a: RGB, b: RGB, canton?: RGB): void {
  post(sc, x, y, 0, h, 0.13, sm([214, 214, 218]));
  sc.box(x - 0.18, y - 0.18, h, x + 0.18, y + 0.18, h + 0.3, { wall: sm(GOLD), top: sm(GOLD) });
  const z0 = h - 1.5, z1 = h - 0.15;
  const flag: Material = (ctx, out) => {
    const len = ctx.info.len;
    const fromPole = ctx.info.side === 'front' ? len - ctx.s : ctx.s;
    if (canton && fromPole < len * 0.4 && ctx.t > (z0 + z1) / 2) { set(out, canton); return; }
    set(out, Math.floor((ctx.t - z0) / ((z1 - z0) / 5)) % 2 === 0 ? a : b);
  };
  sc.box(x + 0.07, y - 0.04, z0, x + 2.3, y + 0.04, z1, { wall: flag, top: sm(a) });
}

function fountain(sc: Scene, cx: number, cy: number, r: number, tiers = 2): void {
  const rim = concrete([200, 196, 188], 1);
  sc.cylinder(cx, cy, 0, 0.55, r, rim, sm([206, 202, 194]));
  sc.cylinder(cx, cy, 0, 0.57, r - 0.35, rim, pool());
  sc.cylinder(cx, cy, 0, 1.2, 0.35, rim);
  sc.cylinder(cx, cy, 1.2, 0.25, Math.min(1.3, r * 0.45), rim, pool());
  if (tiers > 1) {
    sc.cylinder(cx, cy, 1.45, 0.8, 0.2, rim);
    sc.cylinder(cx, cy, 2.25, 0.2, 0.6, rim, pool());
  }
  sc.cylinder(cx, cy, 0.5, tiers > 1 ? 2.8 : 2, 0.12, sm([226, 240, 248]), sm([240, 248, 252]));
}

/** Chain-link fence along a polyline (see-through), with posts. */
function fence(sc: Scene, pts: Pt[], h = 2.2, c: RGB = [160, 164, 168], every = 3.2): void {
  const postM = sm([110, 114, 118]);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.01) continue;
    sc.wall(ax, ay, bx, by, 0.05, h, (by - ay) / l, -(bx - ax) / l, meshMat(c));
    sc.faces[sc.faces.length - 1].twoSided = true;
    const n = Math.max(1, Math.round(l / every));
    for (let k = 0; k <= n; k++) post(sc, ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n, 0, h + 0.1, 0.12, postM);
  }
}

/** Antenna mast with crossbars and a red beacon. */
function mast(sc: Scene, x: number, y: number, z: number, h: number): void {
  const steel = sm([180, 182, 188]);
  post(sc, x, y, z, z + h, 0.22, steel);
  for (const f of [0.45, 0.72]) sc.box(x - 0.9, y - 0.05, z + h * f, x + 0.9, y + 0.05, z + h * f + 0.14, { wall: steel });
  post(sc, x, y, z + h, z + h + 0.35, 0.3, lightM([230, 40, 36]));
}

/** Stepped stairs rising toward -y (front edge at yF). */
function steps(sc: Scene, x0: number, x1: number, yB: number, yF: number, z: number, n: number, m: Material): void {
  const tread = (yF - yB) / n;
  for (let k = 1; k <= n; k++) sc.box(x0, yB, 0, x1, yF - (k - 1) * tread, (z * k) / n, { wall: m, top: m });
}

/** Light-colored sports lines on a grass field. */
function fieldMat(rng: Rng, x0: number, y0: number, x1: number, y1: number, alongX: boolean, base: RGB = [86, 150, 62]): Material {
  const line: RGB = [240, 240, 236];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  void rng;
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    const lw = 0.18;
    const onEdge = (Math.abs(x - x0) < lw || Math.abs(x - x1) < lw) && y >= y0 && y <= y1
      || (Math.abs(y - y0) < lw || Math.abs(y - y1) < lw) && x >= x0 && x <= x1;
    const half = alongX ? Math.abs(x - cx) < lw && y >= y0 && y <= y1 : Math.abs(y - cy) < lw && x >= x0 && x <= x1;
    const rr = Math.min(x1 - x0, y1 - y0) * 0.16;
    const circ = Math.abs(Math.hypot(x - cx, y - cy) - rr) < lw;
    const L = alongX ? x1 - x0 : y1 - y0, Wd = alongX ? y1 - y0 : x1 - x0;
    const along = alongX ? x : y, across = alongX ? y - cy : x - cx;
    const a0 = alongX ? x0 : y0, a1 = alongX ? x1 : y1;
    const bd = L * 0.14, bw = Wd * 0.3;
    const box = (Math.abs(Math.abs(across) - bw) < lw && (along < a0 + bd || along > a1 - bd))
      || (Math.abs(across) < bw && (Math.abs(along - (a0 + bd)) < lw || Math.abs(along - (a1 - bd)) < lw));
    if (onEdge || half || circ || box) { set(out, line); return; }
    const stripe = Math.floor((alongX ? x : y) / 3) % 2 === 0 ? 1.06 : 0.97;
    set(out, base, stripe + (grain(ctx, 3) - 0.5) * 0.08);
  };
}

/** Soccer goal (white frame) on a field end. alongX: goal mouth faces along x. */
function goal(sc: Scene, x: number, y: number, alongX: boolean): void {
  const w = sm([246, 246, 246]);
  const hw = 2.4, h = 1.6;
  if (alongX) {
    post(sc, x, y - hw, 0, h, 0.12, w); post(sc, x, y + hw, 0, h, 0.12, w);
    sc.box(x - 0.06, y - hw, h - 0.12, x + 0.06, y + hw, h, { wall: w, top: w });
  } else {
    post(sc, x - hw, y, 0, h, 0.12, w); post(sc, x + hw, y, 0, h, 0.12, w);
    sc.box(x - hw, y - 0.06, h - 0.12, x + hw, y + 0.06, h, { wall: w, top: w });
  }
}

/** Stepped bleachers; rows rise away from the field toward `back` ('-x','+x','-y','+y'). */
function bleachers(sc: Scene, x0: number, y0: number, x1: number, y1: number, rows: number, rise: number, back: '-x' | '+x' | '-y' | '+y', seat: RGB = [196, 198, 204]): void {
  const frame = sm([150, 154, 160]);
  const seatM: Material = (ctx, out) => set(out, seat, 1 + (grain(ctx) - 0.5) * 0.05);
  for (let k = 0; k < rows; k++) {
    const f = k / rows;
    let bx0 = x0, by0 = y0, bx1 = x1, by1 = y1;
    if (back === '-x') bx1 = x1 - (x1 - x0) * f;
    else if (back === '+x') bx0 = x0 + (x1 - x0) * f;
    else if (back === '-y') by1 = y1 - (y1 - y0) * f;
    else by0 = y0 + (y1 - y0) * f;
    sc.box(bx0, by0, k * rise, bx1, by1, (k + 1) * rise, { wall: frame, top: seatM });
  }
}

/** Stadium light pole with a lamp bank. */
function lightPole(sc: Scene, x: number, y: number, h: number): void {
  const steel = sm([150, 154, 160]);
  post(sc, x, y, 0, h, 0.35, steel);
  sc.box(x - 0.8, y - 0.8, h, x + 0.8, y + 0.8, h + 0.9, { wall: lightM([250, 248, 226]), top: steel });
}

// ------------------------------------------------------------------ vehicles

type VBox = [number, number, number, number, number, number, Material, Material?];
/** Vehicle from boxes in its own frame (a forward, b left); dir: 0 +x, 1 +y, 2 -x, 3 -y. */
function vehicle(sc: Scene, x: number, y: number, dir: number, parts: VBox[]): void {
  const xf = (a: number, b: number): Pt => {
    switch (dir & 3) {
      case 0: return [x + a, y + b];
      case 1: return [x - b, y + a];
      case 2: return [x - a, y - b];
      default: return [x + b, y - a];
    }
  };
  for (const [a0, a1, b0, b1, z0, z1, w, t] of parts) {
    const [px, py] = xf(a0, b0), [qx, qy] = xf(a1, b1);
    sc.box(Math.min(px, qx), Math.min(py, qy), z0, Math.max(px, qx), Math.max(py, qy), z1, { wall: w, top: t ?? w });
  }
}

const tinted = sm([44, 54, 66], 0.03);

function carAt(sc: Scene, rng: Rng, x: number, y: number, dir: number, c: RGB = rng.pick(PAL.car)): void {
  vehicle(sc, x, y, dir, [
    [-2.1, 2.1, -0.88, 0.88, 0.26, 0.98, sm(c, 0.04)],
    [-1.1, 0.9, -0.82, 0.82, 0.98, 1.42, tinted, sm(c)],
  ]);
}

function policeCar(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => set(out, ctx.t < 0.64 ? NAVY : WHITE, 1 + (grain(ctx) - 0.5) * 0.04);
  vehicle(sc, x, y, dir, [
    [-2.3, 2.3, -0.92, 0.92, 0.26, 1.0, body, sm(WHITE)],
    [-1.2, 0.8, -0.85, 0.85, 1.0, 1.42, tinted, sm(WHITE)],
    [-0.5, 0.1, -0.72, 0, 1.42, 1.62, lightM(RED_L)],
    [-0.5, 0.1, 0, 0.72, 1.42, 1.62, lightM(BLUE_L)],
  ]);
}

function fireTruck(sc: Scene, x: number, y: number, dir: number, ladder = true): void {
  const body: Material = (ctx, out) => {
    const t = ctx.t;
    if (t < 0.75) { set(out, [40, 40, 44]); return; }
    if (t > 1.45 && t < 1.65) { set(out, WHITE); return; }
    if (t > 0.9 && t < 2.4 && (ctx.s / 1.3) % 1 < 0.07) { set(out, scale(FIRE_RED, 0.7)); return; }
    set(out, FIRE_RED, 1 + (grain(ctx) - 0.5) * 0.04);
  };
  const cab: Material = (ctx, out) => { if (ctx.t > 1.9 && ctx.t < 2.6) set(out, [52, 64, 78]); else body(ctx, out); };
  const chrome = sm([214, 216, 220]);
  const parts: VBox[] = [
    [2.5, 4.4, -1.22, 1.22, 0.45, 2.95, cab, sm(FIRE_RED)],
    [-4.4, 2.5, -1.25, 1.25, 0.45, 2.7, body, sm([170, 40, 34])],
    [3.2, 3.8, -0.95, 0.95, 2.95, 3.15, lightM(RED_L)],
  ];
  if (ladder) {
    parts.push([-4.2, 3.9, -0.62, 0.62, 2.7, 2.82, sm([120, 124, 128])]);
    parts.push([-4.2, 3.9, -0.66, -0.5, 2.82, 3.12, chrome]);
    parts.push([-4.2, 3.9, 0.5, 0.66, 2.82, 3.12, chrome]);
  } else {
    parts.push([-3.6, 1.8, -1.0, 1.0, 2.7, 2.9, chrome]);
  }
  vehicle(sc, x, y, dir, parts);
}

function ambulance(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => {
    if (ctx.t < 0.6) { set(out, [50, 50, 54]); return; }
    if (ctx.t > 1.2 && ctx.t < 1.5) { set(out, [220, 60, 40]); return; }
    set(out, WHITE, 1 + (grain(ctx) - 0.5) * 0.03);
  };
  const cab: Material = (ctx, out) => { if (ctx.t > 1.45 && ctx.t < 2.0) set(out, [52, 64, 78]); else body(ctx, out); };
  vehicle(sc, x, y, dir, [
    [-3.0, 1.4, -1.1, 1.1, 0.4, 2.7, body, sm(WHITE)],
    [1.4, 3.0, -1.05, 1.05, 0.4, 2.1, cab, sm(WHITE)],
    [0.9, 1.4, -0.9, 0.9, 2.7, 2.9, lightM(RED_L)],
  ]);
}

function schoolBus(sc: Scene, x: number, y: number, dir: number): void {
  const Y: RGB = [238, 178, 28];
  const body: Material = (ctx, out) => {
    const t = ctx.t;
    if (t < 0.7) { set(out, [40, 40, 42]); return; }
    if (t > 1.3 && t < 1.42) { set(out, [30, 30, 30]); return; }
    if (t > 1.7 && t < 2.45) { set(out, (ctx.s / 1.1) % 1 < 0.15 ? Y : [56, 66, 76]); return; }
    set(out, Y, 1 + (grain(ctx) - 0.5) * 0.04);
  };
  vehicle(sc, x, y, dir, [
    [-5.2, 4.0, -1.22, 1.22, 0.5, 2.95, body, sm([240, 236, 226])],
    [4.0, 5.1, -1.1, 1.1, 0.5, 1.7, sm(Y), sm(Y)],
  ]);
}

function garbageTruck(sc: Scene, x: number, y: number, dir: number, c: RGB = [56, 120, 70]): void {
  const cab: Material = (ctx, out) => { if (ctx.t > 1.7 && ctx.t < 2.4) set(out, [52, 64, 78]); else set(out, WHITE, 1 + (grain(ctx) - 0.5) * 0.04); };
  vehicle(sc, x, y, dir, [
    [2.4, 4.0, -1.2, 1.2, 0.45, 2.7, cab, sm(WHITE)],
    [-3.6, 2.3, -1.25, 1.25, 0.45, 3.3, sm(c, 0.05), sm(scale(c, 0.85))],
    [-4.2, -3.6, -1.2, 1.2, 0.45, 2.8, sm(scale(c, 0.8))],
  ]);
}

function bulldozer(sc: Scene, x: number, y: number, dir: number): void {
  const Y: RGB = [232, 176, 40];
  const tr = sm([44, 44, 46]);
  vehicle(sc, x, y, dir, [
    [-1.7, 1.5, -1.3, -0.65, 0, 0.85, tr], [-1.7, 1.5, 0.65, 1.3, 0, 0.85, tr],
    [-1.6, 1.1, -0.85, 0.85, 0.5, 1.7, sm(Y)],
    [-1.5, -0.2, -0.75, 0.75, 1.7, 2.8, sm([70, 84, 96]), sm(Y)],
    [1.8, 2.1, -1.6, 1.6, 0.05, 1.2, sm(scale(Y, 0.85))],
  ]);
}

/** Parking stall rows (lines painted on asphalt). alongX: stalls side by side along x. */
interface Stalls { x0: number; y0: number; x1: number; y1: number; w: number; alongX: boolean }
function asphaltM(rows: Stalls[] = [], base: RGB = ASPHALT): Material {
  const line: RGB = [226, 226, 214];
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    for (const r of rows) {
      if (x < r.x0 - 0.15 || x > r.x1 + 0.15 || y < r.y0 - 0.15 || y > r.y1 + 0.15) continue;
      const u = r.alongX ? x - r.x0 : y - r.y0;
      const v = r.alongX ? y - r.y0 : x - r.x0;
      const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
      const dep = r.alongX ? r.y1 - r.y0 : r.x1 - r.x0;
      if (v < 0 || v > dep) continue;
      const k = Math.round(u / r.w) * r.w;
      if (k >= -0.01 && k <= lim + 0.01 && Math.abs(u - k) < 0.12) { set(out, line); return; }
    }
    const stain = h01(Math.floor(x / 1.4), Math.floor(y / 1.4), 51);
    set(out, base, (stain > 0.92 ? 0.88 : 1) + (grain(ctx, 9) - 0.5) * 0.08);
  };
}
function parkCars(sc: Scene, rng: Rng, r: Stalls, fill: number, put?: (x: number, y: number, dir: number) => void): void {
  const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
  const n = Math.floor(lim / r.w + 0.01);
  for (let i = 0; i < n; i++) {
    if (!rng.chance(fill)) continue;
    const u = (i + 0.5) * r.w;
    const x = r.alongX ? r.x0 + u : (r.x0 + r.x1) / 2 + rng.range(-0.2, 0.2);
    const y = r.alongX ? (r.y0 + r.y1) / 2 + rng.range(-0.2, 0.2) : r.y0 + u;
    const dir = r.alongX ? (rng.chance(0.5) ? 1 : 3) : (rng.chance(0.5) ? 0 : 2);
    if (put) put(x, y, dir); else carAt(sc, rng, x, y, dir);
  }
}

// ======================================================================= POLICE

function policeStation(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const wallC: RGB = k === 0 ? rng.pick(PAL.brick) : k === 1 ? [218, 216, 208] : rng.pick(STONE);
  const base = k === 0 ? brick(wallC) : k === 1 ? concrete(wallC, FLOOR) : stucco(wallC);
  const [bx0, by0, bx1, by1] = k === 0 ? [2.5, 3, 19.5, 17] : k === 1 ? [12.5, 3, 29.5, 16.5] : [4, 2.5, 28, 13.5];
  const floors = k === 2 ? 1 : 2;
  const fh = k === 2 ? 4.4 : FLOOR;
  const h = floors * fh + 0.3;
  const ex = (bx0 + bx1) / 2;
  const rows: Stalls[] = k === 0 ? [{ x0: 26.5, y0: 2.5, x1: 31.5, y1: 25.5, w: 2.6, alongX: false }]
    : k === 1 ? [{ x0: 0.5, y0: 2.5, x1: 5.5, y1: 25.5, w: 2.6, alongX: false }]
    : [{ x0: 2.5, y0: 18.5, x1: 13.5, y1: 23.5, w: 2.75, alongX: true }, { x0: 18.5, y0: 18.5, x1: 29.5, y1: 23.5, w: 2.75, alongX: true }];
  const lot = k === 0 ? inRect(21, 2, 31.7, 29.8) : k === 1 ? inRect(0.3, 2, 11, 29.8) : inRect(2, 16.5, 30, 25.5);
  const drive = k === 2 ? inRect(13.6, 16.5, 18.4, 29.8) : () => false;
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 2.2, S, S), m: sidewalkM },
    { p: drive, m: asphaltM() },
    { p: lot, m: asphaltM(rows) },
    { p: inRect(ex - 1.3, by1, ex + 1.3, S), m: paving([214, 210, 200], 1) },
  ]));
  const spec = standardWindows(rng, floors, { floorH: fh, glass: [70, 96, 128], frame: WHITE, winH: k === 2 ? 2.2 : 1.6, door: NAVY });
  const wallM = banded(windows(base, spec), [[fh - 0.25, fh + 0.2, sm(COP_BLUE)], [0, 0.45, sm(scale(wallC, 0.75))]]);
  sc.box(bx0, by0, 0, bx1, by1, h, { wall: wallM });
  const trim = sm(WHITE);
  if (k === 2) {
    sc.box(bx0 - 0.15, by0 - 0.15, h - 0.4, bx1 + 0.15, by1 + 0.15, h, { wall: sm(COP_BLUE), top: trim });
    sc.hip(bx0, by0, bx1, by1, h, 3.4, shingles([66, 74, 92]), 0.5);
    // Cupola with the emblem on all sides.
    sc.box(ex - 1.4, (by0 + by1) / 2 - 1.4, h + 2.6, ex + 1.4, (by0 + by1) / 2 + 1.4, h + 5.4, { wall: emblemMat('star', COP_BLUE, GOLD, h + 2.6, h + 5.4, WHITE) });
    pyramid(sc, ex - 1.7, (by0 + by1) / 2 - 1.7, ex + 1.7, (by0 + by1) / 2 + 1.7, h + 5.4, 1.6, sm([60, 68, 86]));
  } else {
    flatTop(sc, rng, bx0, by0, bx1, by1, h, banded(sm(WHITE), [[h, h + 0.3, sm(COP_BLUE)]]), 2);
    mast(sc, k === 0 ? bx0 + 2.5 : bx1 - 2.5, by0 + 2.5, h, 9);
  }
  if (k === 1) {
    // Blue glass stair/lobby tower.
    sc.box(bx0 - 0.3, by1 - 5, 0, bx0 + 4.2, by1 + 0.6, h + 2.2, { wall: curtainWall([70, 120, 190], FLOOR, { spandrel: [40, 70, 130], lit: 0.6 }), top: sm([60, 90, 150]) });
  }
  // Entrance vestibule with fascia sign and badge.
  const vh = k === 2 ? 3.6 : 3.4;
  const glassFront: Material = (ctx, out) => {
    if (ctx.info.side !== 'front' || ctx.t > vh - 0.6) { set(out, WHITE, 1 + (grain(ctx) - 0.5) * 0.04); return; }
    if ((ctx.s / 1.2) % 1 < 0.1 || ctx.t < 0.15) { set(out, [210, 210, 214]); return; }
    set(out, GLASS, 0.9 + ctx.t * 0.08); glow(out, WARM, 0.7);
  };
  sc.box(ex - 2.8, by1, 0, ex + 2.8, by1 + 2.4, vh, { wall: glassFront, top: sm([200, 200, 196]) });
  sc.box(ex - 3.1, by1, vh - 0.7, ex + 3.1, by1 + 2.7, vh + 0.05, { wall: signMat(NAVY, WHITE, rng.int(0, 9999), vh - 0.7, vh + 0.05), top: sm(NAVY) });
  if (floors > 1) sc.box(ex - 1.2, by1, h - 2.9, ex + 1.2, by1 + 0.3, h - 0.5, { wall: sm(COP_BLUE), front: emblemMat('star', COP_BLUE, GOLD, h - 2.9, h - 0.5, WHITE) });
  // Monument sign and flag.
  const sx = k === 1 ? 20 : k === 0 ? 8 : 24;
  sc.box(sx - 2, S - 3.6, 0, sx + 2, S - 3.0, 1.3, { wall: sm(CONC), front: signMat(COP_BLUE, WHITE, rng.int(0, 9999), 0.2, 1.2), top: sm(CONC) });
  flagpole(sc, ex + 4.2, by1 + 3.4, 9, COP_BLUE, WHITE, NAVY);
  // Patrol cars.
  for (const r of rows) parkCars(sc, rng, r, 0.6, (x, y, d) => (rng.chance(0.75) ? policeCar(sc, x, y, d) : carAt(sc, rng, x, y, d)));
  // Greenery.
  if (k === 0) { tree(sc, rng, 4, 23, 0.7); shrub(sc, rng, 14, 19.5, 0.9); }
  else if (k === 1) { tree(sc, rng, 27, 23, 0.7); shrub(sc, rng, 15, 19.5, 0.9); tree(sc, rng, 8.5, 6, 0.6); }
  else { tree(sc, rng, 2.5, 27, 0.55); tree(sc, rng, 29.5, 27, 0.55); shrub(sc, rng, 9, 15, 0.8); shrub(sc, rng, 23, 15, 0.8); }
}

// ======================================================================= FIRE

function fireStation(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const brickC: RGB = k === 1 ? [196, 168, 132] : rng.pick([[168, 64, 48], [150, 58, 44], [176, 82, 58]] as RGB[]);
  const base = brick(brickC);
  const bays = k === 0 ? 3 : 2;
  const bx0 = k === 2 ? 4 : 2.5, bx1 = k === 2 ? 22 : k === 0 ? 24 : 20;
  const by0 = 4, by1 = 20.5;
  const h = k === 1 ? 6.4 : 7.4;
  const open = [rng.int(0, bays - 1)];
  // Ground: apron in front of the bays.
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 2.2, S, S), m: sidewalkM },
    { p: (x, y) => x >= bx0 && x <= bx1 && y >= by1 && y < S - 2.2 && Math.abs(x - bx0 - 0.6) < 0.15, m: sm([220, 60, 50]) },
    { p: inRect(bx0, by1, bx1, S), m: paving([196, 192, 184], 3.2) },
    { p: inRect(bx1, 6, S - 0.3, S), m: paving([176, 172, 166], 2) },
  ]));
  const signZ = h - 2.0;
  const wallM = banded(bayDoors(base, { n: bays, w: 3.6, h: 4.4, c: FIRE_RED, open, margin: 0.8, lites: true }), [
    [signZ, signZ + 0.15, sm(WHITE)],
  ]);
  const sideM = windows(base, standardWindows(rng, 2, { glass: [70, 96, 120], frame: WHITE }));
  sc.box(bx0, by0, 0, bx1, by1, h, { wall: sideM, front: wallM });
  // Sign band above the doors.
  sc.box(bx0 + 1, by1, signZ + 0.2, bx1 - 1, by1 + 0.25, signZ + 1.3, { wall: sm(WHITE), front: signMat(WHITE, FIRE_RED, rng.int(0, 9999), signZ + 0.2, signZ + 1.3, false) });
  if (k === 2) {
    sc.gable(bx0, by0, bx1, by1, h, 4.2, false, shingles([70, 64, 60]), base, 0.5);
  } else {
    flatTop(sc, rng, bx0, by0, bx1, by1, h, banded(sm(WHITE), [[h + 0.3, h + 0.6, sm(FIRE_RED)]]), 2);
  }
  // Office wing (modern variant).
  if (k === 1) {
    const ow = windows(stucco([222, 216, 204]), standardWindows(rng, 2, { glass: [70, 96, 120], frame: [60, 60, 60], door: FIRE_RED }));
    sc.box(20, 7, 0, 28.5, 19.5, 6.8, { wall: ow });
    flatTop(sc, rng, 20, 7, 28.5, 19.5, 6.8, sm(WHITE), 1);
  }
  // Hose tower.
  const tx = k === 1 ? 2.8 : k === 2 ? 22.5 : 24.5, ty = k === 1 ? 4.5 : 4.5;
  const tw = 4, th = k === 0 ? 15 : 14;
  const slit: Material = (ctx, out) => {
    const f = (ctx.t % 3.3) / 3.3;
    if (Math.abs(ctx.s - ctx.info.len / 2) < 0.35 && f > 0.35 && f < 0.75 && ctx.t > 2) { set(out, [52, 60, 70]); return; }
    base(ctx, out);
  };
  if (k === 1) sc.box(tx - 0.3, ty - 0.5, 0, tx + tw, ty + tw, th, { wall: slit });
  else sc.box(tx, ty, 0, tx + tw, ty + tw, th, { wall: slit });
  const tx0 = k === 1 ? tx - 0.3 : tx, ty0 = k === 1 ? ty - 0.5 : ty;
  sc.box(tx0 - 0.25, ty0 - 0.25, th, tx + tw + 0.25, ty + tw + 0.25, th + 0.4, { wall: sm(WHITE), top: sm(WHITE) });
  const louvre: Material = (ctx, out) => set(out, (ctx.t / 0.3) % 1 < 0.4 ? [60, 60, 64] : [210, 206, 198]);
  sc.box(tx0 + 0.3, ty0 + 0.3, th + 0.4, tx + tw - 0.3, ty + tw - 0.3, th + 2, { wall: louvre });
  pyramid(sc, tx0, ty0, tx + tw, ty + tw, th + 2, 2.2, sm(k === 2 ? [70, 64, 60] : [176, 46, 40]));
  // Trucks: one nosing out of the open bay, one on the apron.
  const ox = bayX(bx0, bx1, bays, open[0], 0.8);
  fireTruck(sc, ox, by1 - 0.8, 1, true);
  if (rng.chance(0.6)) {
    const others = Array.from({ length: bays }, (_, i) => i).filter((i) => i !== open[0]);
    fireTruck(sc, bayX(bx0, bx1, bays, rng.pick(others), 0.8), by1 + 5.2, 1, false);
  }
  // Side lot.
  carAt(sc, rng, S - 3.5, 12, 1);
  if (k !== 1) carAt(sc, rng, S - 3.5, 18, 3);
  flagpole(sc, bx0 + 0.8, S - 3.4, 8, FIRE_RED, WHITE);
  tree(sc, rng, k === 1 ? 29 : 29.5, 3.5, 0.6);
  // Hydrant.
  sc.cylinder(bx1 + 1.5, S - 2.6, 0, 0.8, 0.22, sm([220, 50, 40]), sm([240, 210, 60]));
}

function fireHQ(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const brickC: RGB = k === 0 ? [166, 66, 50] : [204, 186, 158];
  const base = k === 0 ? brick(brickC) : concrete(brickC, FLOOR);
  const bays = 5;
  const bx0 = 2.5, bx1 = 33, by0 = 6, by1 = 30;
  const h = 10.6;
  const open = [1, 3];
  sc.ground(0, 0, S, S, layered(paving([182, 178, 170], 2.5), [
    { p: inRect(0, S - 2.2, S, S), m: sidewalkM },
    { p: inRect(bx0, by1, bx1, S - 2.2), m: paving([200, 196, 188], 3.2) },
    { p: inRect(36, 30, S - 0.5, S - 2.2), m: asphaltM([{ x0: 36.5, y0: 31, x1: 47, y1: 36, w: 2.6, alongX: true }]) },
  ]));
  const front = banded(bayDoors(base, { n: bays, w: 4, h: 4.8, c: FIRE_RED, open, margin: 1, lites: true }), [[6.2, 6.5, sm(WHITE)]]);
  const upper = windows(base, standardWindows(rng, 3, { glass: [72, 98, 124], frame: WHITE }));
  const frontM: Material = (ctx, out) => (ctx.t < 6.2 ? front(ctx, out) : upper(ctx, out));
  sc.box(bx0, by0, 0, bx1, by1, h, { wall: upper, front: frontM });
  sc.box(bx0 + 3, by1, 6.6, bx1 - 3, by1 + 0.3, 7.8, { wall: sm(WHITE), front: signMat(WHITE, FIRE_RED, rng.int(0, 9999), 6.6, 7.8, false) });
  flatTop(sc, rng, bx0, by0, bx1, by1, h, banded(sm(WHITE), [[h + 0.3, h + 0.6, sm(FIRE_RED)]]), 3);
  // Big emblem: white cross-shaped badge on red panel at the parapet.
  sc.box((bx0 + bx1) / 2 - 1.5, by1, h - 1.4, (bx0 + bx1) / 2 + 1.5, by1 + 0.3, h + 1.6, { wall: sm(FIRE_RED), front: emblemMat('maltese', FIRE_RED, WHITE, h - 1.4, h + 1.6, GOLD) });
  // Training/hose tower with balconies.
  const tx = 36, ty = 4, tw = 7, th = 22;
  const twr = windows(base, standardWindows(rng, 6, { floorH: 3.4, bay: 2.3, winW: 1.2, winH: 1.4, glass: [60, 70, 80], frame: WHITE }));
  sc.box(tx, ty, 0, tx + tw, ty + tw, th, { wall: twr });
  for (let z = 6; z < th - 2; z += 6.8) sc.box(tx - 0.8, ty + tw, z, tx + tw + 0.3, ty + tw + 0.9, z + 0.25, { wall: sm(STEEL), top: sm([150, 150, 154]) });
  sc.box(tx - 0.3, ty - 0.3, th, tx + tw + 0.3, ty + tw + 0.3, th + 0.5, { wall: sm(WHITE), top: sm([170, 170, 166]) });
  pyramid(sc, tx - 0.3, ty - 0.3, tx + tw + 0.3, ty + tw + 0.3, th + 0.5, 3, sm([170, 44, 38]));
  mast(sc, tx + tw / 2, ty + tw / 2, th + 3.5, 4);
  // Fleet.
  for (const i of open) fireTruck(sc, bayX(bx0, bx1, bays, i, 1), by1 - 0.5, 1, i === 1);
  fireTruck(sc, bayX(bx0, bx1, bays, 4, 1), by1 + 6.5, 1, true);
  ambulance(sc, bayX(bx0, bx1, bays, 0, 1), by1 + 5, 1);
  // Chief cars and greenery.
  carAt(sc, rng, 38, 33.5, 1, FIRE_RED); carAt(sc, rng, 43.5, 33.5, 3);
  flagpole(sc, 40, 41, 10, FIRE_RED, WHITE);
  tree(sc, rng, 45, 42, 0.6); tree(sc, rng, 45, 15, 0.7);
  if (k === 1) for (let x = 37; x < 47; x += 3.2) shrub(sc, rng, x, 27.5, 0.8);
  sc.cylinder(35, S - 2.8, 0, 0.8, 0.22, sm([220, 50, 40]), sm([240, 210, 60]));
}

// ======================================================================= HEALTH

function helipadMat(cx: number, cy: number, r: number, bg: RGB = [96, 98, 100]): Material {
  return (ctx, out) => {
    const dx = ctx.s - cx, dy = ctx.t - cy;
    const d = Math.hypot(dx, dy);
    if (d > r) { set(out, bg, 1 + (grain(ctx) - 0.5) * 0.06); return; }
    if (d > r * 0.8 && d < r * 0.92) { set(out, [236, 200, 64]); return; }
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if ((ay < r * 0.42 && ax > r * 0.18 && ax < r * 0.32) || (ax < r * 0.32 && ay < r * 0.07)) { set(out, [244, 244, 240]); return; }
    set(out, [66, 70, 74], 1 + (grain(ctx) - 0.5) * 0.05);
  };
}

function hospital(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const wallC: RGB = rng.pick([[232, 230, 222], [226, 222, 210], [236, 232, 226]] as RGB[]);
  const wall = concrete(wallC, 3.6);
  const glass: RGB = rng.pick([[80, 130, 150], [70, 110, 140], [90, 130, 130]] as RGB[]);
  const green: RGB = [40, 150, 96];
  if (k === 0) {
    const rows: Stalls[] = [{ x0: 2, y0: 33, x1: 30, y1: 38, w: 2.6, alongX: true }, { x0: 2, y0: 40.5, x1: 30, y1: 45.5, w: 2.6, alongX: true }];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
      { p: inRect(1.5, 32, 31, 46.2), m: asphaltM(rows) },
      { p: inRect(31, 26, 46, S), m: asphaltM([]) },
      { p: inRect(14, 27, 20, 32), m: paving([214, 210, 200], 1) },
    ]));
    // Podium wing with ribbon windows.
    sc.box(3, 5, 0, 44, 27, 8, { wall: ribbon(wall, glass, 4, 2, 0, 0.42), front: ribbon(wall, glass, 4, 2, 0, 0.42) });
    flatTop(sc, rng, 3, 5, 44, 27, 8, sm(wallC), 4);
    // Tower.
    const fl = 6, fh = 3.6, tz = 8 + fl * fh;
    sc.box(7, 8, 8, 29, 22, tz, { wall: ribbon(wall, glass, fh, fl, 8, 0.45) });
    sc.box(29, 11, 8, 32, 19, tz + 3, { wall: concrete([210, 208, 200], 3.6), top: sm([170, 170, 166]) });
    sc.flat(7, 8, 29, 22, tz + 0.02, helipadMat(18, 15, 5.5, [150, 150, 146]));
    parapet(sc, 7, 8, 29, 22, tz, sm(wallC), 0.5, 0.25);
    // Emblem blocks: on the tower front near the top and over the entrance.
    sc.box(15.5, 22, tz - 4.8, 20.5, 22.4, tz - 0.4, { wall: sm(WHITE), front: emblemMat('cross', green, WHITE, tz - 4.8, tz - 0.4, WHITE) });
    // Main entrance canopy.
    sc.box(12.5, 27, 3.2, 21.5, 31.5, 3.8, { wall: signMat(WHITE, green, rng.int(0, 9999), 3.2, 3.8), top: sm([200, 200, 196]) });
    for (const x of [13, 21]) post(sc, x, 31, 0, 3.2, 0.3, sm(WHITE));
    // Emergency bay on the right with ambulances.
    sc.box(33, 22, 4.2, 46, 34, 4.9, { wall: banded(sm(WHITE), [[4.2, 4.9, sm([200, 44, 40])]]), top: sm([196, 196, 192]) });
    for (const [x, y] of [[33.4, 33.6], [45.6, 33.6]]) post(sc, x, y, 0, 4.2, 0.35, sm(WHITE));
    ambulance(sc, 36.5, 28, 3); ambulance(sc, 41.5, 29, 3);
    if (rng.chance(0.6)) ambulance(sc, 40, 41, 1);
    for (const r of rows) parkCars(sc, rng, r, 0.65);
    for (const x of [36, 44]) tree(sc, rng, x, 44, 0.6);
    tree(sc, rng, 2.5, 29, 0.5);
  } else {
    // L-shaped campus with a ground helipad at the back right.
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
      { p: inEll(38, 11, 7.5, 7.5), m: helipadMat(38, 11, 7.2, [110, 112, 112]) },
      { p: inRect(30, 24, 47, S), m: asphaltM([{ x0: 31, y0: 38.5, x1: 47, y1: 43.5, w: 2.6, alongX: true }]) },
      { p: inRect(10, 34, 15, S), m: paving([214, 210, 200], 1) },
    ]));
    const fl = 5, fh = 3.6, h = fl * fh;
    const wM = ribbon(wall, glass, fh, fl, 0, 0.45);
    sc.box(3, 4, 0, 27, 20, h, { wall: wM });
    flatTop(sc, rng, 3, 4, 27, 20, h, sm(wallC), 3);
    sc.box(3, 20, 0, 22, 34, h - fh * 2, { wall: ribbon(wall, glass, fh, fl - 2, 0, 0.45) });
    flatTop(sc, rng, 3, 20, 22, 34, h - fh * 2, sm(wallC), 2);
    // Emblem cube on the roof.
    sc.box(12, 9, h + 0.6, 17, 14, h + 5.6, { wall: emblemMat('cross', green, WHITE, h + 0.6, h + 5.6, WHITE), top: sm(WHITE) });
    // Entrance with canopy.
    sc.box(8, 34, 3.2, 17, 37.5, 3.8, { wall: signMat(WHITE, green, rng.int(0, 9999), 3.2, 3.8), top: sm([200, 200, 196]) });
    for (const x of [8.4, 16.6]) post(sc, x, 37.1, 0, 3.2, 0.3, sm(WHITE));
    // Emergency drive-through on the side.
    sc.box(22, 24, 4, 31, 33, 4.7, { wall: banded(sm(WHITE), [[4, 4.7, sm([200, 44, 40])]]), top: sm([196, 196, 192]) });
    for (const y of [24.4, 32.6]) post(sc, 30.6, y, 0, 4, 0.35, sm(WHITE));
    ambulance(sc, 26.5, 28.5, 1); ambulance(sc, 34, 30, 3);
    parkCars(sc, rng, { x0: 31, y0: 38.5, x1: 47, y1: 43.5, w: 2.6, alongX: true }, 0.7);
    // Windsock by the pad.
    post(sc, 45.5, 3, 0, 4, 0.12, sm(STEEL));
    sc.box(45.5, 2.85, 3.3, 47, 3.15, 3.8, { wall: sm([250, 120, 40]) });
    tree(sc, rng, 30, 22, 0.55); tree(sc, rng, 4, 44, 0.6); tree(sc, rng, 22, 44, 0.6);
    shrub(sc, rng, 26, 37, 0.9);
  }
}

// ======================================================================= EDUCATION

/** Playground kit: climbing frame with a slide. */
function climbingFrame(sc: Scene, rng: Rng, x: number, y: number): void {
  const c = rng.pick([[220, 60, 50], [40, 120, 200], [240, 190, 40], [60, 160, 80]] as RGB[]);
  const pm = sm(c), deck = sm([180, 130, 80]);
  for (const [dx, dy] of [[0, 0], [2, 0], [0, 2], [2, 2]]) post(sc, x + dx, y + dy, 0, 3, 0.16, pm);
  sc.box(x, y, 1.4, x + 2, y + 2, 1.6, { wall: deck, top: deck });
  pyramid(sc, x - 0.1, y - 0.1, x + 2.1, y + 2.1, 3, 1, sm(rng.pick([[220, 60, 50], [40, 120, 200], [240, 190, 40]] as RGB[])));
  // Slide toward +x.
  const sl = sm([240, 200, 50]);
  sc.poly([[x + 2, y + 0.5, 1.5], [x + 2, y + 1.5, 1.5], [x + 4.4, y + 1.5, 0.2], [x + 4.4, y + 0.5, 0.2]], sl, 'roof', undefined, [0.5, 0, 1]);
  sc.box(x + 2, y + 0.4, 0.2, x + 4.4, y + 0.5, 0.5, { wall: sl });
  sc.box(x + 2, y + 1.5, 0.2, x + 4.4, y + 1.6, 0.5, { wall: sl });
}

function swingSet(sc: Scene, x: number, y: number, alongX: boolean): void {
  const pm = sm([60, 110, 180]);
  const L = 4;
  if (alongX) {
    for (const dx of [0, L]) { post(sc, x + dx, y - 0.6, 0, 2.4, 0.14, pm); post(sc, x + dx, y + 0.6, 0, 2.4, 0.14, pm); }
    sc.box(x, y - 0.08, 2.3, x + L, y + 0.08, 2.5, { wall: pm, top: pm });
    for (const sx of [1.2, 2.8]) { sc.box(x + sx - 0.3, y - 0.12, 0.5, x + sx + 0.3, y + 0.12, 0.6, { wall: sm([40, 40, 40]) }); post(sc, x + sx, y, 0.6, 2.3, 0.04, sm([90, 90, 90])); }
  } else {
    for (const dy of [0, L]) { post(sc, x - 0.6, y + dy, 0, 2.4, 0.14, pm); post(sc, x + 0.6, y + dy, 0, 2.4, 0.14, pm); }
    sc.box(x - 0.08, y, 2.3, x + 0.08, y + L, 2.5, { wall: pm, top: pm });
    for (const sy of [1.2, 2.8]) { sc.box(x - 0.12, y + sy - 0.3, 0.5, x + 0.12, y + sy + 0.3, 0.6, { wall: sm([40, 40, 40]) }); post(sc, x, y + sy, 0.6, 2.3, 0.04, sm([90, 90, 90])); }
  }
}

/** Basketball court lines on blacktop. */
function courtMat(x0: number, y0: number, x1: number, y1: number, base: RGB = [70, 74, 80], line: RGB = [236, 236, 230]): Material {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const alongX = x1 - x0 >= y1 - y0;
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t, lw = 0.14;
    const edge = (Math.abs(x - x0) < lw || Math.abs(x - x1) < lw) || (Math.abs(y - y0) < lw || Math.abs(y - y1) < lw);
    const mid = alongX ? Math.abs(x - cx) < lw : Math.abs(y - cy) < lw;
    const ends = alongX ? [x0, x1].some((e) => Math.abs(Math.hypot(x - e, y - cy) - 4.2) < lw) : [y0, y1].some((e) => Math.abs(Math.hypot(x - cx, y - e) - 4.2) < lw);
    if (edge || mid || ends) { set(out, line); return; }
    set(out, base, 1 + (grain(ctx, 2) - 0.5) * 0.08);
  };
}

function schoolHouse(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const brickC: RGB = k === 2 ? [196, 160, 120] : rng.pick([[164, 74, 54], [150, 70, 52], [178, 92, 64]] as RGB[]);
  const base = brick(brickC);
  const trim = sm(WHITE);
  const spec = (fl: number): ReturnType<typeof standardWindows> => standardWindows(rng, fl, { glass: [76, 104, 130], frame: WHITE, winW: 1.6, winH: 1.7, bay: 2.6, door: [40, 70, 120] });
  const flagX = k === 1 ? 12 : 13, flagY = k === 1 ? 29 : 27.5;
  if (k === 0) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(22.5, 2, 31.5, 21), m: fieldMat(rng, 23.5, 3, 30.5, 20, false) },
      { p: inRect(10.5, 13, 21.5, 23), m: dirtM(SAND) },
      { p: inRect(0.5, 26, 31.5, 29.6), m: asphaltM() },
      { p: inRect(4.5, 23.5, 7, 26), m: paving([214, 210, 200], 1) },
    ]));
    sc.box(2, 3, 0, 22, 11.5, 2 * FLOOR + 0.4, { wall: windows(base, spec(2)) });
    sc.hip(2, 3, 22, 11.5, 2 * FLOOR + 0.4, 2.6, shingles([84, 70, 62]), 0.5);
    sc.box(2, 11.5, 0, 9.5, 23.5, FLOOR + 0.6, { wall: windows(base, spec(1)) });
    flatTop(sc, rng, 2, 11.5, 9.5, 23.5, FLOOR + 0.6, trim, 1);
    climbingFrame(sc, rng, 12, 15);
    swingSet(sc, 18, 15, false);
    goal(sc, 27, 3.4, false); goal(sc, 27, 19.6, false);
    schoolBus(sc, 18, 27.8, 2);
    tree(sc, rng, 13, 5.5, 0.6);
  } else if (k === 1) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(2, 2, 15, 13), m: courtMat(3, 3, 14, 12) },
      { p: inRect(17.5, 2, 30, 13), m: dirtM(SAND) },
      { p: inRect(14.5, 26, 17.5, 30), m: paving([214, 210, 200], 1) },
    ]));
    const h = 2 * FLOOR + 0.4;
    sc.box(2.5, 16, 0, 29.5, 26, h, { wall: windows(base, spec(2)) });
    sc.gable(2.5, 16, 29.5, 26, h, 3, true, shingles([90, 74, 64]), base, 0.5);
    // Entrance pavilion with a bell cupola.
    sc.box(13, 24, 0, 19, 27.5, h + 0.8, { wall: windows(base, { ...spec(2), bay: 3 }) });
    sc.gable(13, 24, 19, 27.5, h + 0.8, 2.2, false, shingles([90, 74, 64]), sm(WHITE), 0.3);
    sc.box(14.9, 19.9, h + 2.4, 17.1, 22.1, h + 4.6, { wall: (ctx, out) => set(out, Math.abs(ctx.s - 1.1) < 0.5 && ctx.t > h + 3 && ctx.t < h + 4.2 ? [50, 44, 40] : WHITE) });
    pyramid(sc, 14.6, 19.6, 17.4, 22.4, h + 4.6, 2.2, sm([70, 110, 90]));
    for (const x of [8, 11]) post(sc, x, 3, 0, 3, 0.14, sm(STEEL));
    sc.box(7.3, 2.9, 2.6, 8.7, 3.1, 3.5, { wall: sm(WHITE) });
    climbingFrame(sc, rng, 19, 4);
    swingSet(sc, 25.5, 4.5, false);
    schoolBus(sc, 26, 29, 0);
    tree(sc, rng, 4, 29, 0.55);
  } else {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(2, 2, 18, 11), m: fieldMat(rng, 3, 3, 17, 10, true) },
      { p: inRect(20, 2, 30, 11), m: dirtM([200, 90, 70]) },
      { p: inRect(22, 25, 31.5, 29.8), m: asphaltM([{ x0: 22.5, y0: 25, x1: 31.5, y1: 29.8, w: 2.8, alongX: true }]) },
    ]));
    const h = FLOOR + 0.9;
    const wM = windows(base, spec(1));
    sc.box(2, 13, 0, 30, 21, h, { wall: wM });
    sc.box(2, 21, 0, 12, 27, h, { wall: wM });
    sc.box(20, 21, 0, 30, 24, h, { wall: wM });
    flatTop(sc, rng, 2, 13, 30, 21, h, trim, 3);
    flatTop(sc, rng, 2, 21, 12, 27, h, trim, 0);
    flatTop(sc, rng, 20, 21, 30, 24, h, trim, 0);
    sc.box(12, 21, 3, 20, 24, 3.4, { wall: sm(WHITE), top: sm([190, 190, 186]) });
    goal(sc, 3.4, 6.5, true); goal(sc, 16.6, 6.5, true);
    climbingFrame(sc, rng, 21, 4);
    swingSet(sc, 27, 3.5, false);
    parkCars(sc, rng, { x0: 22.5, y0: 25, x1: 31.5, y1: 29.8, w: 2.8, alongX: true }, 0.6);
    schoolBus(sc, 9, 29, 0);
  }
  flagpole(sc, flagX, flagY, 8.5, [200, 50, 50], WHITE, [40, 60, 130]);
}

// ======================================================================= PARKS

function parkLarge(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const placed: Pt[] = [];
  const free = (x: number, y: number, r: number): boolean => placed.every(([px, py]) => Math.hypot(px - x, py - y) > r);
  if (k === 0) {
    const pond = inEll(15, 15, 10, 7);
    const loop: Pt[] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      loop.push([25 + Math.cos(a) * 17 + Math.sin(a * 3) * 1.5, 24 + Math.sin(a) * 16 + Math.cos(a * 2) * 1.2]);
    }
    const paths = [onPath(loop, 2), onPath([[25, 48], [26, 40]], 2.2), onPath([[48, 30], [42, 28]], 2)];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: pond, m: waterM() },
      { p: inEll(15, 15, 10.6, 7.6), m: dirtM([176, 160, 120]) },
      ...paths.map((p) => ({ p, m: pathM })),
      { p: inEll(31, 30, 4.4, 4.4), m: paving([214, 206, 186], 1) },
    ]));
    // Bandstand (octagonal gazebo) on the plaza.
    const oc: Pt[] = [];
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; oc.push([31 + Math.cos(a) * 3.2, 30 + Math.sin(a) * 3.2]); }
    prism(sc, oc, 0, 0.6, sm([230, 226, 214]), sm([200, 180, 150]));
    for (const [x, y] of oc) post(sc, x * 0.92 + 31 * 0.08, y * 0.92 + 30 * 0.08, 0.6, 3.4, 0.18, sm(WHITE));
    sc.cone(31, 30, 3.4, 2.4, 4, sm([170, 60, 50]));
    placed.push([31, 30], [15, 15]);
    // Ducks and a little island in the pond.
    sc.ellipsoid(12, 14, 0, 2.2, 1.6, 0.6, foliage([90, 140, 60], 3));
    for (let i = 0; i < 4; i++) sc.ellipsoid(rng.range(8, 22), rng.range(10, 19), 0.15, 0.25, 0.18, 0.18, sm(rng.chance(0.5) ? WHITE : [120, 90, 60]));
    fountain(sc, 25, 44, 2, 1);
    placed.push([25, 44]);
    for (const [x, y, ax] of [[20, 36, true], [34, 18, false], [40, 36, true], [9, 28, true]] as [number, number, boolean][]) bench(sc, x, y, ax);
    for (const [x, y] of [[23, 40], [27, 40], [36, 40], [14, 40]] as Pt[]) lampPost(sc, x, y);
    flowerBed(sc, rng, 34, 25, 38, 26.2);
  } else {
    // Formal garden: allees, central fountain, hedges.
    const c = S / 2;
    sc.ground(0, 0, S, S, layered(grassM(rng, [96, 150, 58]), [
      { p: (x, y) => Math.abs(x - c) < 1.6 || Math.abs(y - c) < 1.6, m: pathM },
      { p: inEll(c, c, 7.5, 7.5), m: paving([214, 206, 186], 1.2) },
      { p: (x, y) => Math.abs(Math.abs(x - c) - Math.abs(y - c)) < 1 && Math.hypot(x - c, y - c) < 22, m: pathM },
      { p: (x, y) => x < 1.5 || y < 1.5 || x > S - 1.5 || y > S - 1.5, m: pathM },
    ]));
    fountain(sc, c, c, 4, 2);
    placed.push([c, c]);
    // Hedge parterres in the quadrants.
    const hedge = foliage([62, 108, 48], 5);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const qx = c + sx * 12, qy = c + sy * 12;
      sc.box(qx - 5, qy - 0.4, 0, qx + 5, qy + 0.4, 0.9, { wall: hedge, top: hedge });
      sc.box(qx - 0.4, qy - 5, 0, qx + 0.4, qy + 5, 0.9, { wall: hedge, top: hedge });
      flowerBed(sc, rng, qx - 4, qy - 4, qx - 1.2, qy - 1.2);
      flowerBed(sc, rng, qx + 1.2, qy + 1.2, qx + 4, qy + 4);
      placed.push([qx, qy]);
    }
    for (const [x, y, ax] of [[c - 5, c + 8.6, true], [c + 5, c - 8.6, true], [c + 8.6, c + 5, false], [c - 8.6, c - 5, false]] as [number, number, boolean][]) bench(sc, x, y, ax);
    for (const d of [-9, 9]) { lampPost(sc, c + d, c + 2.4); lampPost(sc, c - 2.4, c + d); }
    // Tree-lined allees.
    for (let t = 4; t < S - 3; t += 6.5) {
      if (Math.abs(t - c) < 9) continue;
      tree(sc, rng, c - 3.4, t, 0.6, false); tree(sc, rng, c + 3.4, t, 0.6, false);
      placed.push([c - 3.4, t], [c + 3.4, t]);
    }
  }
  // Scatter trees on the remaining lawn.
  const n = k === 0 ? 16 : 6;
  for (let i = 0, tries = 0; i < n && tries < 160; tries++) {
    const x = rng.range(3.5, S - 3.5), y = rng.range(3.5, S - 3.5);
    if (k === 0 && (inEll(15, 15, 12, 9)(x, y) || onPath([[25, 48], [26, 40]], 5)(x, y))) continue;
    if (k === 1 && (Math.abs(x - S / 2) < 6 || Math.abs(y - S / 2) < 6)) continue;
    if (!free(x, y, k === 0 ? 5.5 : 7)) continue;
    placed.push([x, y]);
    tree(sc, rng, x, y, rng.range(0.6, 0.85), rng.chance(0.25));
    i++;
  }
}

// ======================================================================= LANDFILL

function landfill(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const fill = Math.max(0, Math.min(3, v));
  const grass = grassM(rng, [116, 146, 70]);
  // Pit/berm footprint.
  const px0 = 3, py0 = 3, px1 = 45, py1 = 34;
  const linerM: Material = (ctx, out) => {
    const seam = (ctx.s / 6) % 1 < 0.04;
    set(out, [52, 54, 58], (seam ? 1.25 : 1) + (grain(ctx, 3) - 0.5) * 0.06);
  };
  sc.ground(0, 0, S, S, layered(grass, [
    { p: inRect(0, S - 1.5, S, S), m: sidewalkM },
    { p: inRect(19, 34, 25, S), m: asphaltM([], [96, 92, 86]) },
    { p: inRect(19.5, 39, 24.5, 43), m: (ctx, out) => set(out, (ctx.t / 0.5) % 1 < 0.2 ? [60, 62, 64] : [120, 122, 124]) },
    { p: inRect(px0 + 3.2, py0 + 3.2, px1 - 3.2, py1 - 3.2), m: fill === 0 ? linerM : dirtM([120, 104, 86]) },
    { p: inRect(px0, py0, px1, py1), m: dirtM([140, 118, 86]) },
  ]));
  const bermSide = fill === 3 ? lawn([110, 146, 66]) : dirtM([152, 126, 90]);
  if (fill < 3) {
    // Berm ring around the cell: outer slope, crest, inner slope.
    const H = 2.6;
    const ring = (o0: number, z0: number, o1: number, z1: number, m: Material, outward: boolean): void => {
      const A: Vec3[] = [[px0 + o0, py0 + o0, z0], [px1 - o0, py0 + o0, z0], [px1 - o0, py1 - o0, z0], [px0 + o0, py1 - o0, z0]];
      const B: Vec3[] = [[px0 + o1, py0 + o1, z1], [px1 - o1, py0 + o1, z1], [px1 - o1, py1 - o1, z1], [px0 + o1, py1 - o1, z1]];
      const outs: Vec3[] = [[0, -1, 1], [1, 0, 1], [0, 1, 1], [-1, 0, 1]];
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        const o = outward ? outs[i] : [-outs[i][0], -outs[i][1], 1] as Vec3;
        sc.poly([A[i], A[j], B[j], B[i]], m, 'roof', undefined, o);
      }
    };
    ring(0, 0, 1.3, H, bermSide, true);
    sc.poly([[px0 + 1.3, py0 + 1.3, H], [px1 - 1.3, py0 + 1.3, H], [px1 - 2, py0 + 2, H], [px0 + 2, py0 + 2, H]], dirtM([164, 138, 100]), 'roof');
    sc.poly([[px1 - 1.3, py0 + 1.3, H], [px1 - 1.3, py1 - 1.3, H], [px1 - 2, py1 - 2, H], [px1 - 2, py0 + 2, H]], dirtM([164, 138, 100]), 'roof');
    sc.poly([[px0 + 1.3, py1 - 1.3, H], [px1 - 1.3, py1 - 1.3, H], [px1 - 2, py1 - 2, H], [px0 + 2, py1 - 2, H]], dirtM([164, 138, 100]), 'roof');
    sc.poly([[px0 + 1.3, py0 + 1.3, H], [px0 + 1.3, py1 - 1.3, H], [px0 + 2, py1 - 2, H], [px0 + 2, py0 + 2, H]], dirtM([164, 138, 100]), 'roof');
    ring(2, H, 3.2, 0, dirtM([130, 108, 80]), false);
    // Haul ramp over the front berm.
    const road = asphaltM([], [104, 98, 90]);
    sc.poly([[19.5, py1, 0.05], [24.5, py1, 0.05], [24.5, py1 - 1.3, H + 0.05], [19.5, py1 - 1.3, H + 0.05]], road, 'roof', undefined, [0, 1, 1]);
    sc.flat(19.5, py1 - 2, 24.5, py1 - 1.3, H + 0.05, road);
    sc.poly([[19.5, py1 - 2, H + 0.05], [24.5, py1 - 2, H + 0.05], [24.5, py1 - 6, 0.05], [19.5, py1 - 6, 0.05]], road, 'roof', undefined, [0, -1, 1]);
  }
  const heap = (x: number, y: number, r: number, h: number): void => sc.ellipsoid(x, y, 0, r, r * rng.range(0.7, 1), h, trashM);
  if (fill === 0) {
    bulldozer(sc, 14, 16, 0);
    // Drainage sump and survey stakes.
    sc.cylinder(38, 9, 0, 0.9, 1, concrete([170, 168, 162], 1), sm([40, 40, 44]));
    for (const [x, y] of [[10, 9], [30, 24], [36, 18]] as Pt[]) post(sc, x, y, 0, 1, 0.1, sm([240, 120, 40]));
  } else if (fill === 1) {
    frustum(sc, px0 + 3.4, py0 + 3.4, 24, 18, 0, 1.6, 1.6, trashM, trashM);
    heap(10, 10, 3.2, 2.8); heap(17, 8.5, 2.6, 2.4); heap(14, 14, 2.4, 2.6); heap(21, 12, 2, 2);
    bulldozer(sc, 18, 15, 2);
    garbageTruck(sc, 28, 20, 2);
  } else if (fill === 2) {
    frustum(sc, px0 + 3.2, py0 + 3.2, px1 - 3.2, py1 - 3.2, 0, 2.6, 4.2, trashM, layered(trashM, [{ p: (x, y) => x > 30 || y < 12, m: dirtM([136, 110, 80]) }]));
    heap(15, 13, 3.5, 2.6); heap(22, 18, 2.8, 2.2); heap(12, 21, 2.6, 2); heap(26, 11, 2.5, 1.8);
    bulldozer(sc, 31, 18, 2);
    garbageTruck(sc, 20, 25, 0);
  } else {
    // Capped, terraced mound under grass with gas vents.
    const gm = lawn([108, 146, 64]);
    frustum(sc, px0, py0, px1, py1, 0, 4.5, 4.6, gm);
    frustum(sc, px0 + 6.5, py0 + 6.5, px1 - 6.5, py1 - 6.5, 4.6, 4.5, 8.6, gm, gm);
    sc.flat(px0 + 4.5, py0 + 4.5, px1 - 4.5, py1 - 4.5, 4.6, layered(gm, [{ p: (x, y) => x > px0 + 4.8 && x < px1 - 4.8 && y > py0 + 4.8 && y < py1 - 4.8 && (x < px0 + 6.6 || x > px1 - 6.6 || y < py0 + 6.6 || y > py1 - 6.6), m: dirtM([150, 132, 100]) }]));
    for (let x = px0 + 13.5; x < px1 - 11; x += 6) for (let y = py0 + 13; y < py1 - 10.5; y += 5) {
      sc.cylinder(x, y, 8.6, 1.3, 0.16, sm([200, 200, 196]), sm([60, 60, 64]));
      sc.box(x - 0.3, y - 0.3, 9.7, x + 0.3, y + 0.3, 9.9, { wall: sm([200, 200, 196]) });
    }
    for (const [x, y] of [[6, 38], [42, 39], [46, 20]] as Pt[]) tree(sc, rng, x, y, 0.55);
    sc.cylinder(px1 - 2, py1 + 2.5, 0, 2.5, 0.9, sm([210, 210, 206]), sm([150, 150, 150]));
  }
  // Scale house and gate.
  const off = windows(stucco([214, 206, 186]), standardWindows(rng, 1, { glass: [70, 90, 110], frame: WHITE, door: [80, 60, 50] }));
  sc.box(10, 38.5, 0, 16.5, 43.5, 3.2, { wall: off });
  flatTop(sc, rng, 10, 38.5, 16.5, 43.5, 3.2, sm([190, 186, 176]), 0);
  sc.box(26.5, 40, 0, 29, 42, 2.6, { wall: windows(sm([226, 222, 210]), standardWindows(rng, 1, { glass: [70, 90, 110], frame: WHITE, bay: 1.6, winW: 1 })), top: sm([180, 60, 50]) });
  sc.box(18.5, 44.5, 0.9, 25.5, 44.7, 1.1, { wall: (ctx, out) => set(out, Math.floor(ctx.s / 0.8) % 2 ? [230, 50, 40] : WHITE) });
  carAt(sc, rng, 13, 46, 0);
  // Perimeter fence with a gate gap at the road.
  const m = 0.6;
  fence(sc, [[19, S - m], [m, S - m], [m, m], [S - m, m], [S - m, S - m], [25, S - m]], 2, [150, 152, 150], 4);
  if (fill > 0 && fill < 3) garbageTruck(sc, 22, 39, 3, [60, 110, 160]);
}

// ======================================================================= POLICE HQ & JAIL

function helicopter(sc: Scene, x: number, y: number, z: number, body: RGB): void {
  const bm = sm(body);
  sc.ellipsoid(x, y, z + 1.1, 1.9, 0.95, 0.85, bm);
  sc.ellipsoid(x + 1.05, y, z + 1.2, 0.85, 0.72, 0.6, tinted);
  sc.box(x - 5, y - 0.18, z + 1.15, x - 1.5, y + 0.18, z + 1.5, { wall: bm });
  sc.box(x - 5.1, y - 0.06, z + 1.3, x - 4.6, y + 0.06, z + 2.5, { wall: bm });
  post(sc, x, y, z + 1.8, z + 2.25, 0.22, sm(DARK));
  sc.box(x - 4, y - 0.14, z + 2.25, x + 4, y + 0.14, z + 2.35, { wall: sm(DARK) });
  sc.box(x - 0.14, y - 4, z + 2.25, x + 0.14, y + 4, z + 2.35, { wall: sm(DARK) });
  for (const s of [-1, 1]) sc.box(x - 1.5, y + s * 0.85 - 0.06, z, x + 1.5, y + s * 0.85 + 0.06, z + 0.15, { wall: sm(DARK) });
}

/** Tapering see-through lattice tower. */
function lattice(sc: Scene, x: number, y: number, h: number, w0: number, w1: number, c: RGB = [200, 60, 50]): void {
  const segs = 4;
  for (let i = 0; i < segs; i++) {
    const w = w0 + (w1 - w0) * (i / segs);
    const n0 = sc.faces.length;
    sc.box(x - w / 2, y - w / 2, (h * i) / segs, x + w / 2, y + w / 2, (h * (i + 1)) / segs, { wall: meshMat(i % 2 ? c : [230, 230, 230]) });
    for (let f = n0; f < sc.faces.length; f++) sc.faces[f].twoSided = true;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) post(sc, x + (dx * w) / 2, y + (dy * w) / 2, (h * i) / segs, (h * (i + 1)) / segs, 0.14, sm([90, 90, 94]));
  }
  post(sc, x, y, h, h + 0.4, 0.3, lightM(RED_L));
}

function policeVan(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => set(out, ctx.t > 1.1 && ctx.t < 1.35 ? COP_BLUE : WHITE, 1 + (grain(ctx) - 0.5) * 0.04);
  vehicle(sc, x, y, dir, [
    [-2.8, 1.6, -1.0, 1.0, 0.35, 2.4, body, sm(WHITE)],
    [1.6, 2.8, -0.95, 0.95, 0.35, 1.8, tinted, sm(WHITE)],
    [0.9, 1.5, -0.8, 0.8, 2.4, 2.58, lightM(BLUE_L)],
  ]);
}

function policeHQ(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const stoneC = rng.pick(STONE);
  const glassB: RGB = [64, 108, 176];
  if (k === 0) {
    const rows: Stalls[] = [{ x0: 35.5, y0: 2.5, x1: 40.5, y1: 33, w: 2.7, alongX: false }, { x0: 42.5, y0: 2.5, x1: 47.5, y1: 33, w: 2.7, alongX: false }];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(35, 2, 47.8, 33.5), m: asphaltM(rows) },
      { p: inRect(40.5, 33.5, 45, S), m: asphaltM() },
      { p: inRect(5, 33.5, 31, S - 2), m: paving([206, 200, 188], 1.5) },
    ]));
    const fh = 3.6, fl = 4, h = fl * fh + 0.4;
    const wallM = banded(windows(stucco(stoneC), standardWindows(rng, fl, { floorH: fh, glass: [70, 96, 130], frame: WHITE, winH: 1.9 })), [
      [0, 0.9, sm(scale(stoneC, 0.78))], [fh - 0.2, fh + 0.15, sm(COP_BLUE)],
    ]);
    sc.box(3, 5, 0, 32, 30, h, { wall: wallM });
    flatTop(sc, rng, 3, 5, 32, 30, h, banded(sm(WHITE), [[h, h + 0.3, sm(COP_BLUE)]]), 3);
    sc.flat(20, 7.5, 30.5, 19.5, h + 0.06, helipadMat(25.25, 13.5, 5.2));
    helicopter(sc, 25.5, 13.5, h + 0.06, NAVY);
    // Blue glass entrance tower.
    const th = 21.5;
    sc.box(12, 26, 0, 22, 33, th, { wall: curtainWall(glassB, fh, { spandrel: [40, 70, 130], lit: 0.6 }), top: sm([50, 80, 140]) });
    parapet(sc, 12, 26, 22, 33, th, sm(WHITE), 0.5, 0.25);
    sc.box(14.5, 33, th - 5.6, 19.5, 33.35, th - 0.6, { wall: sm(COP_BLUE), front: emblemMat('star', COP_BLUE, GOLD, th - 5.6, th - 0.6, WHITE) });
    mast(sc, 14, 28, th, 8);
    sc.box(11.5, 33, 3.4, 22.5, 36.5, 4.0, { wall: signMat(NAVY, WHITE, rng.int(0, 9999), 3.4, 4.0), top: sm(NAVY) });
    for (const x of [12, 22]) post(sc, x, 36, 0, 3.4, 0.3, sm(WHITE));
    for (const x of [24, 27, 30]) flagpole(sc, x, 37.5, 10, x === 27 ? COP_BLUE : WHITE, x === 27 ? WHITE : COP_BLUE, NAVY);
    for (const x of [7, 10]) { shrub(sc, rng, x, 38, 1.1); }
    tree(sc, rng, 7, 43, 0.6);
    for (const r of rows) parkCars(sc, rng, r, 0.75, (x, y, d) => (rng.chance(0.8) ? policeCar(sc, x, y, d) : carAt(sc, rng, x, y, d)));
    policeVan(sc, 42.7, 39, 1);
  } else {
    const rows: Stalls[] = [{ x0: 26, y0: 21, x1: 47.5, y1: 26, w: 2.7, alongX: true }, { x0: 26, y0: 32, x1: 47.5, y1: 37, w: 2.7, alongX: true }];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(25.5, 19, 47.8, 38), m: asphaltM(rows) },
      { p: inRect(36, 38, 40.5, S), m: asphaltM() },
      { p: inRect(3, 29, 24, 40), m: paving([210, 206, 196], 1.2) },
      { p: inRect(11, 40, 15, S), m: paving([210, 206, 196], 1.2) },
    ]));
    const fh = 3.5, wc: RGB = [234, 234, 230];
    const base = concrete(wc, fh);
    const bandM = (fl: number): Material => banded(ribbon(base, glassB, fh, fl, 0, 0.5), [[fl * fh, fl * fh + 0.5, sm(COP_BLUE)]]);
    sc.box(3, 4, 0, 24, 28, 5 * fh + 0.6, { wall: bandM(5) });
    flatTop(sc, rng, 3, 4, 24, 28, 5 * fh + 0.6, sm(wc), 3);
    sc.box(24, 4, 0, 46, 17, 3 * fh + 0.6, { wall: bandM(3) });
    flatTop(sc, rng, 24, 4, 46, 17, 3 * fh + 0.6, sm(wc), 3);
    const h = 5 * fh + 0.6;
    sc.box(10.5, 28, h - 6.2, 16.5, 28.35, h - 0.4, { wall: sm(COP_BLUE), front: emblemMat('star', COP_BLUE, GOLD, h - 6.2, h - 0.4, WHITE) });
    sc.box(8, 28, 3.2, 19, 31, 3.8, { wall: signMat(COP_BLUE, WHITE, rng.int(0, 9999), 3.2, 3.8), top: sm(COP_BLUE) });
    lattice(sc, 41, 10.5, 16, 2.6, 1.0);
    sc.box(39.5, 9, 3 * fh + 0.6, 42.5, 12, 3 * fh + 0.62, { wall: sm(CONC) });
    for (const x of [5, 7.5]) flagpole(sc, x, 33, 9.5, x === 5 ? COP_BLUE : WHITE, x === 5 ? WHITE : COP_BLUE, NAVY);
    fountain(sc, 19, 34.5, 2.2, 1);
    for (const r of rows) parkCars(sc, rng, r, 0.7, (x, y, d) => (rng.chance(0.75) ? policeCar(sc, x, y, d) : carAt(sc, rng, x, y, d)));
    policeVan(sc, 31, 29, 0);
    tree(sc, rng, 4, 44, 0.6); tree(sc, rng, 21, 44, 0.6); tree(sc, rng, 44, 43, 0.6);
  }
}

/** Narrow vertical cell slits on concrete. */
function slits(base: Material, floorH: number, pitch = 1.8, z0 = 0.8): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const tf = ((t % floorH) + floorH) % floorH;
    const ls = ctx.s % pitch;
    if (t > 0 && tf > 0.9 && tf < 2.3 && ls > pitch / 2 - 0.16 && ls < pitch / 2 + 0.16 && ctx.s > 1 && ctx.s < ctx.info.len - 1) {
      set(out, (ctx.t * 4) % 1 < 0.3 ? [90, 92, 96] : [40, 46, 54]);
      if (h01(Math.floor(ctx.s / pitch), Math.floor(t / floorH), ctx.info.seed) < 0.4) glow(out, WARM, 0.6);
      return;
    }
    base(ctx, out);
  };
}

function guardTower(sc: Scene, x: number, y: number, h: number): void {
  const c = concrete([196, 192, 184], 3);
  sc.box(x - 1.2, y - 1.2, 0, x + 1.2, y + 1.2, h, { wall: c });
  const cab: Material = (ctx, out) => {
    if (ctx.t > h + 0.9 && ctx.t < h + 2.2 && (ctx.s % 1.1) > 0.12) { set(out, [70, 96, 116], 1.1); glow(out, WARM, 0.5); return; }
    set(out, [206, 202, 194], 1 + (grain(ctx) - 0.5) * 0.04);
  };
  sc.box(x - 1.9, y - 1.9, h, x + 1.9, y + 1.9, h + 2.6, { wall: cab });
  sc.box(x - 2.3, y - 2.3, h + 2.6, x + 2.3, y + 2.3, h + 2.95, { wall: sm([90, 92, 96]), top: sm([110, 112, 116]) });
  sc.box(x - 0.4, y - 0.4, h + 2.95, x + 0.4, y + 0.4, h + 3.5, { wall: lampMat, top: sm(DARK) });
}

function jail(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const m0 = 1.5, wt = 0.7, wh = 5.6;
  const yard = k === 0 ? inRect(10, 17, 38, 24.5) : inRect(26, 26, 42, 40);
  const cr: [number, number, number, number] = k === 0 ? [25, 18, 36, 23.5] : [28, 28, 40, 34];
  const court = inRect(...cr);
  sc.ground(0, 0, S, S, layered(grassM(rng, [110, 140, 76]), [
    { p: (x, y) => x < m0 + wt || y < m0 + wt || x > S - m0 - wt || (y > S - m0 - wt), m: paving([170, 168, 162], 2) },
    { p: court, m: courtMat(...cr, [96, 98, 102]) },
    { p: yard, m: paving([178, 174, 166], 2.5) },
    { p: inRect(20, 34, 28, S - m0), m: asphaltM() },
    { p: inRect(m0 + 2.5, m0 + 2.5, S - m0 - 2.5, S - m0 - 2.5), m: grassM(rng, [116, 146, 78]) },
  ]));
  // Perimeter wall with wire on top and a gatehouse.
  const wallC = concrete([200, 196, 188], 2.8);
  const wire = meshMat([70, 72, 76]);
  const runs: [number, number, number, number][] = [[m0, m0, S - m0, m0 + wt], [m0, S - m0 - wt, 19, S - m0], [29, S - m0 - wt, S - m0, S - m0], [m0, m0, m0 + wt, S - m0], [S - m0 - wt, m0, S - m0, S - m0]];
  for (const [x0, y0, x1, y1] of runs) {
    sc.box(x0, y0, 0, x1, y1, wh, { wall: wallC, top: sm([180, 178, 172]) });
    const n0 = sc.faces.length;
    sc.box(x0 + 0.1, y0 + 0.1, wh, x1 - 0.1, y1 - 0.1, wh + 0.7, { wall: wire });
    for (let f = n0; f < sc.faces.length; f++) sc.faces[f].twoSided = true;
  }
  const gate: Material = (ctx, out) => {
    if (ctx.info.side === 'front' && Math.abs(ctx.s - ctx.info.len / 2) < 2.2 && ctx.t < 4.2) { set(out, (ctx.s % 0.5) < 0.12 ? [50, 52, 56] : [96, 100, 106]); return; }
    if (ctx.t > 5 && ctx.t < 6.2 && (ctx.s % 1.6) > 0.5) { set(out, [60, 80, 100]); glow(out, WARM, 0.5); return; }
    wallC(ctx, out);
  };
  sc.box(19, S - m0 - 4, 0, 29, S - m0 + 0.6, 7.2, { wall: gate });
  flatTop(sc, rng, 19, S - m0 - 4, 29, S - m0 + 0.6, 7.2, sm([206, 202, 194]), 0);
  sc.box(21, S - m0 + 0.6, 4.6, 27, S - m0 + 0.9, 5.6, { wall: sm(NAVY), front: signMat(NAVY, WHITE, rng.int(0, 9999), 4.6, 5.6) });
  for (const [x, y] of [[m0 + 1.4, m0 + 1.4], [S - m0 - 1.4, m0 + 1.4], [m0 + 1.4, S - m0 - 1.4], [S - m0 - 1.4, S - m0 - 1.4]] as Pt[]) guardTower(sc, x, y, 8.5);
  const cellC: RGB = rng.pick([[204, 200, 190], [196, 190, 176], [210, 206, 198]] as RGB[]);
  const cells = slits(concrete(cellC, 3.1), 3.1);
  const fh = 3.1;
  if (k === 0) {
    sc.box(6, 5, 0, 42, 14.5, 3 * fh + 0.6, { wall: cells });
    flatTop(sc, rng, 6, 5, 42, 14.5, 3 * fh + 0.6, sm(cellC), 3);
    sc.box(6, 26.5, 0, 30, 33, 2 * fh + 0.6, { wall: cells });
    flatTop(sc, rng, 6, 26.5, 30, 33, 2 * fh + 0.6, sm(cellC), 2);
    sc.box(6, 14.5, 0, 9.5, 26.5, 2 * fh + 0.6, { wall: cells });
    flatTop(sc, rng, 6, 14.5, 9.5, 26.5, 2 * fh + 0.6, sm(cellC), 0);
    // Admin block by the gate.
    sc.box(31, 27, 0, 42, 36, 2 * FLOOR + 0.4, { wall: windows(concrete([214, 210, 202], FLOOR), standardWindows(rng, 2, { glass: [64, 84, 104], frame: [80, 80, 80], door: NAVY })) });
    flatTop(sc, rng, 31, 27, 42, 36, 2 * FLOOR + 0.4, sm([206, 202, 194]), 1);
    for (const x of [26, 35]) for (const y of [18, 23.5]) post(sc, x + (x === 26 ? -0.6 : 1), y, 0, 3, 0.15, sm(STEEL));
    fence(sc, [[10, 16.5], [38, 16.5], [38, 25], [10, 25], [10, 16.5]], 3.2, [150, 152, 156], 4);
  } else {
    // Radial (cross-plan) cell block around a hub.
    const cx = 18, cy = 18;
    const oc: Pt[] = [];
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; oc.push([cx + Math.cos(a) * 5.4, cy + Math.sin(a) * 5.4]); }
    prism(sc, oc, 0, 4 * fh + 0.6, concrete(cellC, fh), gravelRoof([140, 138, 134]));
    sc.box(cx - 1.6, cy - 1.6, 4 * fh + 0.6, cx + 1.6, cy + 1.6, 4 * fh + 2.2, { wall: cab3(), top: sm([90, 92, 96]) });
    const wing = (x0: number, y0: number, x1: number, y1: number): void => {
      sc.box(x0, y0, 0, x1, y1, 3 * fh + 0.6, { wall: cells });
      flatTop(sc, rng, x0, y0, x1, y1, 3 * fh + 0.6, sm(cellC), 1);
    };
    wing(cx + 4.8, cy - 3.5, 44, cy + 3.5);
    wing(cx - 3.5, cy + 4.8, cx + 3.5, 41);
    wing(4, cy - 3.5, cx - 4.8, cy + 3.5);
    wing(cx - 3.5, 4, cx + 3.5, cy - 4.8);
    fence(sc, [[26, 25.5], [42.5, 25.5], [42.5, 40.5], [26, 40.5], [26, 25.5]], 3.2, [150, 152, 156], 4);
    for (const x of [28, 40]) post(sc, x, 31, 0, 3, 0.15, sm(STEEL));
    sc.box(30, 42, 0, 38, 43, 0.4, { wall: sm(CONC) });
  }
  // Prison bus inside the gate.
  vehicle(sc, 24, 37, 1, [
    [-5, 4.4, -1.2, 1.2, 0.5, 2.9, banded(sm([226, 226, 222]), [[1.6, 2.3, sm([60, 66, 72])], [1.1, 1.3, sm(NAVY)]]), sm([226, 226, 222])],
  ]);
}
function cab3(): Material {
  return (ctx, out) => {
    if ((ctx.s % 1) > 0.15) { set(out, [70, 96, 116], 1.1); glow(out, WARM, 0.5); return; }
    set(out, [200, 198, 192]);
  };
}

// ======================================================================= CLINIC

function clinic(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const green: RGB = rng.pick([[36, 150, 96], [30, 140, 120], [40, 120, 190]] as RGB[]);
  if (k === 0) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inRect(10.5, 0.8, S - 0.4, S - 1.6), m: asphaltM([{ x0: 10.6, y0: 1, x1: 15.6, y1: 6.4, w: 2.7, alongX: false }]) },
      { p: inRect(4, 10, 6.5, S), m: paving([214, 210, 200], 1) },
    ]));
    const wc: RGB = [238, 236, 228];
    sc.box(1.2, 1.5, 0, 10, 10, 4.2, { wall: banded(windows(stucco(wc), standardWindows(rng, 1, { floorH: 4, glass: [80, 120, 140], frame: WHITE, winW: 1.6, winH: 1.6, door: [60, 90, 110] })), [[3.4, 3.7, sm(green)]]) });
    flatTop(sc, rng, 1.2, 1.5, 10, 10, 4.2, sm(wc), 1);
    sc.box(2.5, 10, 2.8, 8, 12, 3.2, { wall: sm(WHITE), top: sm([200, 200, 196]) });
    sc.box(6.6, 10, 3.4, 9.4, 10.3, 6.0, { wall: sm(WHITE), front: emblemMat('cross', green, WHITE, 3.4, 6.0, WHITE) });
    ambulance(sc, 13.1, 9.8, 1);
    carAt(sc, rng, 13.1, 3.7, 0);
    shrub(sc, rng, 2, 12.5, 0.8); shrub(sc, rng, 8.6, 13, 0.7);
  } else if (k === 1) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inRect(7, 11, 9, S), m: paving([214, 210, 200], 1) },
      { p: inRect(11, 1, S - 0.4, 14.4), m: asphaltM() },
    ]));
    const bc = rng.pick(PAL.brick);
    const base = brick(bc);
    sc.box(2, 2, 0, 11, 11, 2 * FLOOR + 0.2, { wall: windows(base, standardWindows(rng, 2, { glass: [76, 104, 124], frame: WHITE, bay: 2.2, winW: 1.1, door: green })) });
    sc.gable(2, 2, 11, 11, 2 * FLOOR + 0.2, 2.8, false, shingles([84, 80, 76]), base, 0.4);
    sc.box(5, 11, 4.0, 8, 11.3, 6.4, { wall: sm(WHITE), front: emblemMat('cross', green, WHITE, 4.0, 6.4, WHITE) });
    sc.box(5.5, 11, 2.6, 10.5, 12.8, 2.9, { wall: sm(green), top: sm(green) });
    sc.box(10.6, 9.4, 3.4, 12.2, 9.7, 5.0, { wall: emblemMat('cross', green, WHITE, 3.4, 5.0, WHITE) });
    carAt(sc, rng, 13.5, 4, 1); carAt(sc, rng, 13.5, 10, 3);
    tree(sc, rng, 3, 13.5, 0.45);
  } else {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inRect(0.6, 9.5, 8, S - 1.6), m: asphaltM([{ x0: 0.8, y0: 10, x1: 8, y1: 14.4, w: 2.4, alongX: true }]) },
      { p: inRect(9, 11, 14, S), m: paving([220, 216, 206], 1) },
    ]));
    sc.box(2, 1.5, 0, 14.5, 9, 4.4, { wall: curtainWall([96, 150, 170], 4.4, { spandrel: [236, 236, 230], bandRatio: 0.25, lit: 0.7 }) });
    flatTop(sc, rng, 2, 1.5, 14.5, 9, 4.4, sm(WHITE), 1);
    sc.box(8.5, 9, 3.2, 14.8, 11.5, 3.6, { wall: sm(WHITE), top: sm([206, 206, 202]) });
    sc.box(4, 3.5, 4.4, 6.6, 6.1, 7, { wall: emblemMat('cross', green, WHITE, 4.4, 7, WHITE), top: sm(WHITE) });
    // Pylon sign by the street.
    sc.box(13.2, 12.4, 0, 14.6, 12.8, 4.2, { wall: sm(WHITE), front: emblemMat('cross', green, WHITE, 2.6, 4.0, WHITE) });
    parkCars(sc, rng, { x0: 0.8, y0: 10, x1: 8, y1: 14.4, w: 2.4, alongX: true }, 0.7);
  }
}

// ======================================================================= EDUCATION 2

/** Running track around a field: stadium-shaped centerline with lanes. */
function trackPred(cx: number, cy: number, half: number, r: number, alongX: boolean): (x: number, y: number) => number {
  return (x, y) => {
    const a = alongX ? x - cx : y - cy, b = alongX ? y - cy : x - cx;
    return Math.hypot(Math.max(0, Math.abs(a) - half), b) / r;
  };
}
function trackMat(d: (x: number, y: number) => number, r: number, w: number, field: Material): Material {
  const red: RGB = [176, 74, 56];
  return (ctx, out) => {
    const dd = d(ctx.s, ctx.t) * r;
    if (dd < r - w) { field(ctx, out); return; }
    const lane = (dd - (r - w)) / (w / 4);
    if (lane % 1 < 0.1) { set(out, [236, 230, 222]); return; }
    set(out, red, 1 + (grain(ctx, 6) - 0.5) * 0.08);
  };
}

function highSchool(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const bc: RGB = rng.pick([[164, 74, 54], [150, 70, 52], [178, 100, 70], [140, 80, 60]] as RGB[]);
  const base = brick(bc);
  const spec = (fl: number): ReturnType<typeof standardWindows> => standardWindows(rng, fl, { glass: [76, 104, 130], frame: WHITE, winW: 1.7, winH: 1.8, bay: 2.8, door: [40, 70, 120] });
  const gymM = banded(brick(scale(bc, 0.92)), [[6.5, 7.6, ribbon(sm(WHITE), [80, 110, 130], 8, 1, 0, 0.9, 2.4, 0.4)]]);
  if (k === 0) {
    const cx = 24, cy = 13.5, half = 10, r = 9.2;
    const d = trackPred(cx, cy, half, r, true);
    const field = fieldMat(rng, cx - half - 3.5, cy - 4.4, cx + half + 3.5, cy + 4.4, true);
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: (x, y) => d(x, y) < 1, m: trackMat(d, r, 2.4, field) },
      { p: inRect(0.5, 43, S - 0.5, S - 2), m: asphaltM() },
      { p: inRect(14, 41, 18, 43), m: paving([214, 210, 200], 1) },
    ]));
    bleachers(sc, 15, 23.2, 33, 27.4, 5, 0.6, '+y');
    sc.box(22, 26.8, 0, 26, 28, 3.6, { wall: sm([60, 70, 90]), top: sm([60, 70, 90]) });
    const h = 3 * FLOOR + 0.5;
    sc.box(3, 29.5, 0, 29.5, 41, h, { wall: windows(base, spec(3)) });
    flatTop(sc, rng, 3, 29.5, 29.5, 41, h, sm(WHITE), 3);
    sc.box(13, 39, 0, 19, 42.6, h + 1.4, { wall: windows(base, { ...spec(3), bay: 3 }) });
    sc.gable(13, 39, 19, 42.6, h + 1.4, 2.4, false, shingles([80, 70, 66]), sm(WHITE), 0.3);
    sc.box(30.5, 29, 0, 46, 41.5, 9.6, { wall: gymM });
    sc.gable(30.5, 29, 46, 41.5, 9.6, 1.8, true, metalRoof([130, 140, 150]), gymM, 0.3);
    goal(sc, cx - half - 3.2, cy, true); goal(sc, cx + half + 3.2, cy, true);
    for (const [x, y] of [[4, 4], [44, 4], [4, 23], [44, 23]] as Pt[]) lightPole(sc, x, y, 14);
    schoolBus(sc, 8, 44.6, 0); schoolBus(sc, 21, 44.6, 0); if (rng.chance(0.6)) schoolBus(sc, 34, 44.6, 0);
    flagpole(sc, 11, 42.6, 9, [200, 50, 50], WHITE, [40, 60, 130]);
  } else {
    const cx = 10.5, cy = 23, half = 9, r = 8.6;
    const d = trackPred(cx, cy, half, r, false);
    const field = fieldMat(rng, cx - 4, cy - half - 3, cx + 4, cy + half + 3, false);
    const rows: Stalls[] = [{ x0: 31, y0: 34, x1: 47.5, y1: 39, w: 2.7, alongX: true }, { x0: 31, y0: 41, x1: 47.5, y1: 46, w: 2.7, alongX: true }];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
      { p: (x, y) => d(x, y) < 1, m: trackMat(d, r, 2.3, field) },
      { p: inRect(30.5, 32.5, 47.8, 46.2), m: asphaltM(rows) },
      { p: inRect(23, 3, 31, 13), m: courtMat(23.5, 3.5, 30.5, 12.5, [64, 110, 90]) },
      { p: inRect(32, 25, 46, 32.5), m: paving([210, 206, 196], 1.2) },
    ]));
    bleachers(sc, 19.6, 15, 23.6, 31, 5, 0.6, '+x');
    const h = 2 * FLOOR + 0.5;
    const wM = windows(base, spec(2));
    sc.box(33, 3, 0, 46, 25, h, { wall: wM });
    sc.box(24, 15, 0, 33, 25, h, { wall: wM });
    flatTop(sc, rng, 33, 3, 46, 25, h, sm(WHITE), 3);
    flatTop(sc, rng, 24, 15, 33, 25, h, sm(WHITE), 2);
    sc.box(23.5, 25, 0, 31.5, 33, 9.4, { wall: gymM });
    sc.gable(23.5, 25, 31.5, 33, 9.4, 1.6, false, metalRoof([130, 140, 150]), gymM, 0.3);
    sc.box(36, 25, 3.2, 43, 28, 3.7, { wall: sm(WHITE), top: sm([200, 200, 196]) });
    for (const x of [36.4, 42.6]) post(sc, x, 27.6, 0, 3.2, 0.3, sm(WHITE));
    for (const [x, y] of [[3, 3], [18, 3], [3, 43], [18, 43]] as Pt[]) lightPole(sc, x, y, 13);
    for (const r of rows) parkCars(sc, rng, r, 0.6);
    schoolBus(sc, 26, 40, 1);
    flagpole(sc, 39.5, 31, 9, [200, 50, 50], WHITE, [40, 60, 130]);
    tree(sc, rng, 26.5, 44, 0.55);
  }
}

/** Brick academic hall with stone trim and a pitched roof. */
function hall(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, fl: number, bc: RGB, roof: Material, hipped = false): number {
  const base = brick(bc);
  const stone: RGB = [222, 214, 196];
  const h = fl * FLOOR + 0.6;
  const wM = banded(windows(base, standardWindows(rng, fl, { glass: [70, 96, 120], frame: [240, 236, 224], winW: 1.2, winH: 2, bay: 2.4, door: [70, 50, 40] })), [
    [0, 0.6, sm(stone)], [h - 0.45, h, sm(stone)],
  ]);
  sc.box(x0, y0, 0, x1, y1, h, { wall: wM });
  const ridgeX = x1 - x0 >= y1 - y0;
  const rh = Math.min(x1 - x0, y1 - y0) * 0.32;
  if (hipped) sc.hip(x0, y0, x1, y1, h, rh, roof, 0.4);
  else sc.gable(x0, y0, x1, y1, h, rh, ridgeX, roof, base, 0.4);
  return h;
}

function clockTower(sc: Scene, rng: Rng, x: number, y: number, w: number, h: number, bc: RGB, spire: RGB): void {
  const base = brick(bc);
  const stone: RGB = [226, 218, 200];
  const x0 = x - w / 2, y0 = y - w / 2, x1 = x + w / 2, y1 = y + w / 2;
  const shaft = banded(base, [[0, 0.8, sm(stone)]]);
  sc.box(x0, y0, 0, x1, y1, h * 0.62, { wall: shaft });
  const cz0 = h * 0.62, cz1 = h * 0.62 + w * 0.95;
  sc.box(x0 - 0.2, y0 - 0.2, cz0, x1 + 0.2, y1 + 0.2, cz1, { wall: clockMat(stone, cz0, cz1, rng.int(0, 999)) });
  const bz1 = cz1 + w * 0.9;
  const belfry: Material = (ctx, out) => {
    const ls = ctx.s % (w / 2);
    if (ctx.t > cz1 + 0.5 && ctx.t < bz1 - 0.5 && ls > 0.5 && ls < w / 2 - 0.5) { set(out, [40, 36, 34]); return; }
    set(out, stone, 1 + (grain(ctx) - 0.5) * 0.05);
  };
  sc.box(x0, y0, cz1, x1, y1, bz1, { wall: belfry });
  sc.box(x0 - 0.3, y0 - 0.3, bz1, x1 + 0.3, y1 + 0.3, bz1 + 0.5, { wall: sm(stone), top: sm(stone) });
  pyramid(sc, x0, y0, x1, y1, bz1 + 0.5, h - bz1, sm(spire));
  post(sc, x, y, h, h + 1.2, 0.12, sm(GOLD));
}

function statue(sc: Scene, x: number, y: number, c: RGB = [120, 150, 130]): void {
  sc.box(x - 0.9, y - 0.9, 0, x + 0.9, y + 0.9, 1.8, { wall: sm([214, 208, 196]), top: sm([200, 196, 186]) });
  sc.cylinder(x, y, 1.8, 1.4, 0.35, sm(c));
  sc.ellipsoid(x, y, 3.45, 0.3, 0.3, 0.32, sm(c));
}

function college(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const bc: RGB = rng.pick([[160, 76, 56], [150, 84, 62], [172, 96, 70]] as RGB[]);
  const slate = shingles([72, 76, 84]);
  const green: RGB = [96, 150, 120];
  const cx = S / 2;
  if (k === 0) {
    const q = { x0: 16, y0: 18, x1: 48, y1: 52 };
    const qc = (q.y0 + q.y1) / 2;
    sc.ground(0, 0, S, S, layered(grassM(rng, [100, 152, 62]), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: (x, y) => Math.abs(x - cx) < 1.6 && y > 14, m: pathM },
      { p: (x, y) => Math.abs(y - qc) < 1.4 && x > 13 && x < 51, m: pathM },
      { p: (x, y) => x > q.x0 && x < q.x1 && y > q.y0 && y < q.y1 && Math.abs(Math.abs(x - cx) * ((q.y1 - q.y0) / (q.x1 - q.x0)) - Math.abs(y - qc)) < 1.1, m: pathM },
      { p: onRing(cx, qc, 4.5, 4.5, 2.2), m: pathM },
      { p: (x, y) => y > 14.5 && y < 17 && x > 12 && x < 52, m: pathM },
    ]));
    hall(sc, rng, 7, 3, 57, 14.5, 3, bc, slate);
    clockTower(sc, rng, cx, 14.5, 6, 34, bc, green);
    sc.box(cx - 3.5, 14.5, 0, cx + 3.5, 17.5, 1, { wall: sm([214, 208, 196]), top: sm([214, 208, 196]) });
    hall(sc, rng, 3, 19, 13, 54, 2, bc, slate);
    hall(sc, rng, 51, 19, 61, 54, 2, bc, slate);
    statue(sc, cx, qc);
    for (const [x, y] of [[21, 23], [43, 23], [21, 47], [43, 47], [24, 58], [40, 58], [8, 58], [56, 58]] as Pt[]) tree(sc, rng, x, y, 0.75);
    for (const [x, y, ax] of [[27, 31, true], [37, 39, true], [27, 39, true], [37, 31, true]] as [number, number, boolean][]) bench(sc, x, y, ax);
    for (const x of [cx - 3, cx + 3]) { sc.box(x - 0.6, S - 3.6, 0, x + 0.6, S - 2.4, 2.6, { wall: brick(bc), top: sm([220, 214, 200]) }); lampPost(sc, x, S - 3, 3.2); }
  } else {
    sc.ground(0, 0, S, S, layered(grassM(rng, [100, 152, 62]), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(2, 46, 18, S - 2), m: asphaltM([{ x0: 2.5, y0: 47, x1: 17.5, y1: 52, w: 2.5, alongX: true }, { x0: 2.5, y0: 55, x1: 17.5, y1: 60, w: 2.5, alongX: true }]) },
      { p: (x, y) => Math.abs(x - cx) < 1.8 && y > 22, m: pathM },
      { p: (x, y) => Math.abs(y - 38) < 1.4 && x > 16 && x < 52, m: pathM },
      { p: inRect(18, 18, 46, 23.5), m: paving([214, 206, 188], 1.2) },
    ]));
    // Domed main hall with portico.
    const stoneC: RGB = [226, 218, 200];
    const st = stucco(stoneC);
    const h = 12;
    sc.box(16, 3, 0, 48, 18, h, { wall: windows(st, standardWindows(rng, 2, { floorH: 5.5, glass: [70, 96, 120], frame: WHITE, winH: 2.6, winW: 1.3, bay: 3 })) });
    flatTop(sc, rng, 16, 3, 48, 18, h, st, 0, [150, 146, 138]);
    sc.box(25, 18, 0, 39, 23, 1, { wall: st, top: sm(stoneC) });
    for (let i = 0; i < 6; i++) sc.cylinder(26 + i * 2.4, 22.2, 1, h - 2, 0.42, sm([240, 236, 226]), sm([230, 226, 216]));
    sc.box(25, 18, h - 1, 39, 23, h, { wall: sm(stoneC), top: sm(stoneC) });
    sc.gable(25, 18, 39, 23, h, 2.6, false, sm([150, 146, 138]), sm(stoneC), 0.2);
    sc.cylinder(cx, 10.5, h, 4.5, 5.2, windows(st, standardWindows(rng, 1, { floorH: 4.5, winW: 0.8, winH: 2, bay: 1.6, glass: [60, 80, 100], frame: WHITE })));
    sc.ellipsoid(cx, 10.5, h + 4.5, 5.4, 5.4, 5, sm(green, 0.04));
    sc.cylinder(cx, 10.5, h + 9.2, 1.6, 0.8, sm(WHITE), sm(green));
    clockTower(sc, rng, 50, 45, 5, 26, bc, green);
    // Modern glass science building and brick dorms.
    sc.box(3, 20, 0, 15, 42, 14, { wall: curtainWall([90, 130, 150], 3.5, { spandrel: [210, 214, 216], lit: 0.5 }) });
    flatTop(sc, rng, 3, 20, 15, 42, 14, sm([210, 214, 216]), 3);
    hall(sc, rng, 51, 18, 61, 40, 3, bc, slate, true);
    for (const r of [{ x0: 2.5, y0: 47, x1: 17.5, y1: 52, w: 2.5, alongX: true }, { x0: 2.5, y0: 55, x1: 17.5, y1: 60, w: 2.5, alongX: true }]) parkCars(sc, rng, r, 0.65);
    fountain(sc, cx, 38, 2.6, 2);
    for (const [x, y] of [[22, 30], [42, 30], [22, 46], [42, 46], [26, 58], [38, 58], [57, 56]] as Pt[]) tree(sc, rng, x, y, 0.75);
  }
}

// ======================================================================= LIBRARY & MUSEUM

function colonnade(sc: Scene, x0: number, x1: number, y: number, z0: number, z1: number, n: number, r: number): void {
  const col = sm([242, 238, 228], 0.03);
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1);
    sc.cylinder(x, y, z0, 0.35, r * 1.3, sm([226, 222, 212]));
    sc.cylinder(x, y, z0 + 0.35, z1 - z0 - 0.7, r, col);
    sc.box(x - r * 1.35, y - r * 1.35, z1 - 0.35, x + r * 1.35, y + r * 1.35, z1, { wall: sm([230, 226, 216]) });
  }
}

/** Classical temple front: podium slab, columns, entablature, pediment and steps. */
function portico(sc: Scene, x0: number, x1: number, y0: number, y1: number, zb: number, zc: number, n: number, r: number, stoneC: RGB, roofM: Material, pediment = true): number {
  const st = sm(stoneC, 0.04);
  sc.box(x0 - 0.5, y0, 0, x1 + 0.5, y1 + 0.3, zb, { wall: st, top: sm(scale(stoneC, 0.96)) });
  colonnade(sc, x0 + r * 1.6, x1 - r * 1.6, y1 - r * 1.6, zb, zc, n, r);
  sc.box(x0, y0, zc, x1, y1, zc + 1.2, { wall: banded(st, [[zc + 0.9, zc + 1.2, sm(scale(stoneC, 1.06))]]), top: st });
  if (pediment) sc.gable(x0, y0, x1, y1, zc + 1.2, (x1 - x0) * 0.16, false, roofM, st, 0.25);
  steps(sc, x0 + 0.5, x1 - 0.5, y1, y1 + zb * 2.2, zb, Math.max(2, Math.round(zb / 0.3)), sm(scale(stoneC, 0.94)));
  return zc + 1.2;
}

function library(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const stoneC = rng.pick(STONE);
  const st = stucco(stoneC);
  const slate = metalRoof([110, 140, 128]);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 2, S, S), m: sidewalkM },
    { p: inRect(8, 22, 24, S - 2), m: paving([214, 208, 194], 1.2) },
  ]));
  const tall = (z0: number, z1: number): Material => windows(st, { floorH: z1 - z0, floors: 1, z0, bay: 3, winW: 1.3, winH: (z1 - z0) * 0.55, sill: (z1 - z0) * 0.22, glass: [60, 84, 104], frame: [236, 232, 220], lit: 0.5 });
  if (k === 0) {
    sc.box(3.5, 3.5, 0, 28.5, 19, 1.2, { wall: sm(scale(stoneC, 0.86)), top: sm(stoneC) });
    sc.box(4.5, 4.5, 1.2, 27.5, 18.5, 9.2, { wall: tall(1.2, 9.2) });
    sc.box(4.2, 4.2, 8.8, 27.8, 18.8, 9.6, { wall: sm(scale(stoneC, 1.05)), top: sm(stoneC) });
    sc.hip(4.5, 4.5, 27.5, 18.5, 9.6, 2.4, slate, 0.3);
    portico(sc, 10, 22, 18.5, 22, 1.2, 8.4, 6, 0.42, stoneC, slate);
  } else {
    sc.box(2.5, 3.5, 0, 29.5, 18, 1.2, { wall: sm(scale(stoneC, 0.86)), top: sm(stoneC) });
    sc.box(3, 4, 1.2, 29, 17.5, 8.4, { wall: tall(1.2, 8.4) });
    flatTop(sc, rng, 3, 4, 29, 17.5, 8.4, sm(scale(stoneC, 1.04)), 0, [150, 146, 140]);
    sc.cylinder(16, 10.8, 8.4, 3.2, 4.2, sm(stoneC));
    sc.ellipsoid(16, 10.8, 11.6, 4.3, 4.3, 3.6, sm([104, 150, 130], 0.04));
    sc.cylinder(16, 10.8, 15, 1.2, 0.6, sm(WHITE), sm([104, 150, 130]));
    sc.box(4, 17.5, 0, 28, 21.5, 1.2, { wall: sm(scale(stoneC, 0.86)), top: sm(stoneC) });
    colonnade(sc, 5, 27, 20.8, 1.2, 7.6, 9, 0.36);
    sc.box(4, 17.5, 7.6, 28, 21.5, 8.6, { wall: sm(scale(stoneC, 1.05)), top: sm(stoneC) });
    steps(sc, 6, 26, 21.5, 24, 1.2, 4, sm(scale(stoneC, 0.94)));
  }
  // Lamps, lions, benches, trees.
  for (const x of [9.2, 22.8]) { lampPost(sc, x, 26, 3.6); }
  for (const x of [8.2, 23.8]) { sc.box(x - 0.6, 23.2, 0, x + 0.6, 24.6, 1, { wall: sm(stoneC), top: sm(stoneC) }); sc.ellipsoid(x, 23.9, 1.45, 0.4, 0.55, 0.45, sm(scale(stoneC, 0.9))); }
  bench(sc, 5, 27, true); bench(sc, 27, 27, true);
  tree(sc, rng, 3.5, 25, 0.55); tree(sc, rng, 28.5, 25, 0.55);
  shrub(sc, rng, 2, 10, 0.9); shrub(sc, rng, 30, 10, 0.9);
}

function banner(c: RGB): Material {
  return (ctx, out) => set(out, ctx.t % 6 < 0.4 ? GOLD : c, 1 + (grain(ctx) - 0.5) * 0.04);
}

function museum(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const stoneC: RGB = k === 0 ? [226, 218, 198] : [214, 206, 190];
  const st = stucco(stoneC);
  const domeC: RGB = k === 0 ? [100, 150, 128] : [170, 172, 176];
  const roofM = metalRoof(k === 0 ? [104, 140, 124] : [120, 124, 130]);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 2, S, S), m: sidewalkM },
    { p: inRect(6, 34, 42, S - 2), m: paving([216, 210, 196], 1.6) },
  ]));
  const tall = (z0: number, z1: number, bay = 3.2): Material => windows(st, { floorH: z1 - z0, floors: 1, z0, bay, winW: 1.4, winH: (z1 - z0) * 0.5, sill: (z1 - z0) * 0.25, glass: [60, 80, 100], frame: [236, 232, 220], lit: 0.4 });
  sc.box(1.5, 6, 0, 46.5, 31, 1.5, { wall: sm(scale(stoneC, 0.86)), top: sm(stoneC) });
  // Wings with banners.
  const banners = (x0: number, x1: number): Material => {
    const bm = banner(rng.pick([[170, 40, 40], [40, 70, 140], [130, 40, 110], [30, 110, 90]] as RGB[]));
    const base = tall(1.5, 10.5);
    return (ctx, out) => {
      const ls = ctx.s % 3.2;
      if (ctx.info.side === 'front' && ls > 1.2 && ls < 2.0 && ctx.t > 5.5 && ctx.t < 9.5 && x1 - x0 > 0) { bm(ctx, out); return; }
      base(ctx, out);
    };
  };
  for (const [x0, x1] of [[2, 14], [34, 46]]) {
    sc.box(x0, 8, 1.5, x1, 29, 10.5, { wall: tall(1.5, 10.5), front: banners(x0, x1) });
    flatTop(sc, rng, x0, 8, x1, 29, 10.5, banded(sm(scale(stoneC, 1.04)), [[10.5, 11.1, sm(stoneC)]]), 0, [150, 146, 140]);
  }
  sc.box(14, 7, 1.5, 34, 30, 14.5, { wall: tall(1.5, 14.5, 4) });
  flatTop(sc, rng, 14, 7, 34, 30, 14.5, sm(scale(stoneC, 1.04)), 0, [150, 146, 140]);
  if (k === 0) {
    portico(sc, 16, 32, 30, 35, 1.5, 12.5, 8, 0.5, stoneC, roofM);
    // Drum and dome.
    sc.cylinder(24, 17, 14.5, 5.2, 6.4, windows(st, standardWindows(rng, 1, { floorH: 5.2, winW: 0.9, winH: 2.4, bay: 2, glass: [60, 80, 100], frame: WHITE })));
    sc.cylinder(24, 17, 19.7, 0.6, 6.8, sm(stoneC), sm(stoneC));
    sc.ellipsoid(24, 17, 20.3, 6.4, 6.4, 6.8, sm(domeC, 0.04));
    sc.cylinder(24, 17, 26.6, 2.2, 1.1, sm(WHITE), sm(domeC));
    sc.cone(24, 17, 28.8, 1.6, 1.2, sm(domeC));
  } else {
    // Full-width colonnade and a stepped attic with a flat dome.
    sc.box(4, 29, 0, 44, 35.5, 1.5, { wall: sm(scale(stoneC, 0.86)), top: sm(stoneC) });
    colonnade(sc, 5.5, 42.5, 34.6, 1.5, 11.5, 13, 0.45);
    sc.box(4, 29, 11.5, 44, 35.5, 12.9, { wall: banded(sm(stoneC), [[12.5, 12.9, sm(scale(stoneC, 1.06))]]), top: sm(stoneC) });
    steps(sc, 10, 38, 35.5, 39.5, 1.5, 5, sm(scale(stoneC, 0.94)));
    sc.box(18, 11, 14.5, 30, 26, 17.5, { wall: sm(stoneC), top: sm(stoneC) });
    sc.cylinder(24, 18.5, 17.5, 2.5, 5.4, sm(scale(stoneC, 1.03)));
    sc.ellipsoid(24, 18.5, 20, 5.6, 5.6, 3.8, sm(domeC, 0.04));
  }
  fountain(sc, k === 0 ? 24 : 12, 41.5, 2.6, 2);
  if (k === 1) { fountain(sc, 36, 41.5, 2.6, 2); }
  for (const x of [8, 40]) { tree(sc, rng, x, 42, 0.6); }
  for (const x of [15, 33]) lampPost(sc, x, 40, 4);
  for (const [x, y] of [[3, 3], [45, 3]] as Pt[]) tree(sc, rng, x, y, 0.55);
}

// ======================================================================= SMALL PARKS

function gazebo(sc: Scene, cx: number, cy: number, r: number, roof: RGB): void {
  const oc: Pt[] = [];
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; oc.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  prism(sc, oc, 0, 0.5, sm([230, 226, 214]), sm([196, 170, 130]));
  for (const [x, y] of oc) post(sc, x * 0.9 + cx * 0.1, y * 0.9 + cy * 0.1, 0.5, 2.9, 0.16, sm(WHITE));
  sc.cone(cx, cy, 2.9, r * 0.75, r * 1.2, sm(roof));
  post(sc, cx, cy, 2.9 + r * 0.75, 3.3 + r * 0.75, 0.12, sm(GOLD));
}

function parkSmall(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 4;
  if (k === 0) {
    const path: Pt[] = [[S + 1, S - 4], [9, 9], [-1, 4]];
    sc.ground(0, 0, S, S, layered(grassM(rng), [{ p: onPath(path, 1.8), m: pathM }]));
    tree(sc, rng, 4, 11, 0.6); tree(sc, rng, 11.5, 4, 0.65);
    bench(sc, 10.5, 11.2, true); lampPost(sc, 7.5, 10.3, 3.4);
    flowerBed(sc, rng, 11, 13, 14, 14.4);
    shrub(sc, rng, 3, 3.5, 0.9);
  } else if (k === 1) {
    const c = S / 2;
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inEll(c, c, 3.4, 3.4), m: paving([214, 206, 186], 0.8) },
      { p: (x, y) => Math.abs(x - c) < 0.9 || Math.abs(y - c) < 0.9, m: pathM },
    ]));
    fountain(sc, c, c, 1.9, 1);
    for (const [x, y] of [[3.4, 3.4], [12.6, 3.4], [3.4, 12.6], [12.6, 12.6]] as Pt[]) tree(sc, rng, x, y, 0.5);
    bench(sc, c + 2.6, c - 3.0, true); bench(sc, c - 2.6, c + 3.0, true);
  } else if (k === 2) {
    const path: Pt[] = [[10, S + 1], [10.5, 12], [9, 9], [6.5, 6.5]];
    sc.ground(0, 0, S, S, layered(grassM(rng), [{ p: onPath(path, 1.6), m: pathM }]));
    gazebo(sc, 5.6, 5.6, 2.5, rng.pick([[176, 60, 50], [70, 100, 80], [80, 84, 96]] as RGB[]));
    tree(sc, rng, 12.5, 4, 0.6); tree(sc, rng, 4, 12.5, 0.55);
    bench(sc, 12.3, 10.5, false); flowerBed(sc, rng, 1.2, 9.5, 3.4, 10.6);
    lampPost(sc, 8.5, 12, 3.4);
  } else {
    const pond = inEll(7, 7, 4.6, 3.4);
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: pond, m: waterM([66, 124, 150]) },
      { p: inEll(7, 7, 5.1, 3.9), m: dirtM([170, 156, 120]) },
      { p: onPath([[S + 1, 12.5], [11, 11], [S - 3.5, -1]], 1.4), m: pathM },
    ]));
    for (const [x, y] of [[3, 9.5], [10.8, 5], [5, 3.4]] as Pt[]) sc.ellipsoid(x, y, 0, 0.7, 0.55, 0.45, sm([150, 146, 140], 0.15));
    for (let i = 0; i < 6; i++) { const a = rng.range(0, Math.PI * 2); sc.cylinder(7 + Math.cos(a) * 4.4, 7 + Math.sin(a) * 3.2, 0, 0.9, 0.12, sm([96, 132, 60])); }
    for (let i = 0; i < 3; i++) sc.ellipsoid(rng.range(5, 9), rng.range(6, 8), 0.12, 0.22, 0.16, 0.16, sm(rng.chance(0.5) ? WHITE : [130, 100, 60]));
    tree(sc, rng, 12.5, 3.5, 0.6); tree(sc, rng, 3.5, 13, 0.55);
    bench(sc, 12.5, 9.2, false);
  }
}

function planterTree(sc: Scene, rng: Rng, x: number, y: number, r = 1.1): void {
  sc.box(x - r, y - r, 0, x + r, y + r, 0.6, { wall: concrete([186, 182, 174], 1), top: dirtM([110, 84, 60]) });
  tree(sc, rng, x, y, 0.5);
}

function plaza(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const a: RGB = rng.pick([[206, 196, 176], [196, 188, 178], [214, 204, 190]] as RGB[]);
  const b: RGB = k === 1 ? [170, 110, 90] : scale(a, 0.85);
  const c = S / 2;
  const pave: Material = (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    let alt: boolean;
    if (k === 0) alt = Math.floor(Math.hypot(x - c, y - c) / 1.2) % 2 === 0;
    else if (k === 1) alt = Math.abs(Math.abs(x - c) - Math.abs(y - c)) < 0.6 || Math.abs(Math.hypot(x - c, y - c) - 4.5) < 0.4;
    else alt = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0;
    const joint = (x / 1) % 1 < 0.05 || (y / 1) % 1 < 0.05;
    set(out, alt ? b : a, (joint && ctx.res >= 1.5 ? 0.92 : 1) + (grain(ctx, 2) - 0.5) * 0.05);
  };
  sc.ground(0, 0, S, S, pave);
  if (k === 0) {
    fountain(sc, c, c, 2.8, 2);
    for (const [x, y] of [[2.6, 2.6], [13.4, 2.6], [2.6, 13.4], [13.4, 13.4]] as Pt[]) planterTree(sc, rng, x, y);
    bench(sc, c, 3, true); bench(sc, c, 13, true); bench(sc, 3, c, false); bench(sc, 13, c, false);
    for (const [x, y] of [[5.2, 5.2], [10.8, 10.8]] as Pt[]) lampPost(sc, x, y, 3.6);
  } else if (k === 1) {
    // Obelisk or statue on a stepped plinth.
    sc.box(c - 1.8, c - 1.8, 0, c + 1.8, c + 1.8, 0.4, { wall: sm([200, 196, 188]), top: sm([210, 206, 198]) });
    sc.box(c - 1.2, c - 1.2, 0.4, c + 1.2, c + 1.2, 1.2, { wall: sm([210, 206, 198]), top: sm([214, 210, 202]) });
    if (rng.chance(0.5)) {
      sc.box(c - 0.55, c - 0.55, 1.2, c + 0.55, c + 0.55, 8.5, { wall: sm([226, 220, 206]) });
      pyramid(sc, c - 0.55, c - 0.55, c + 0.55, c + 0.55, 8.5, 1, sm([226, 220, 206]));
    } else {
      sc.box(c - 0.7, c - 0.7, 1.2, c + 0.7, c + 0.7, 2.6, { wall: sm([200, 196, 188]) });
      sc.cylinder(c, c, 2.6, 1.5, 0.35, sm([110, 140, 120]));
      sc.ellipsoid(c, c, 4.4, 0.32, 0.32, 0.34, sm([110, 140, 120]));
    }
    for (const [x, y] of [[1, 1], [11.5, 1], [1, 11.5], [11.5, 11.5]] as Pt[]) flowerBed(sc, rng, x, y, x + 3.5, y + 3.5);
    bench(sc, c, 2.2, true); bench(sc, c, 13.8, true);
    for (const [x, y] of [[2.2, c], [13.8, c]] as Pt[]) lampPost(sc, x, y, 3.6);
  } else {
    for (const [x, y] of [[4, 4], [12, 4], [4, 12], [12, 12]] as Pt[]) planterTree(sc, rng, x, y, 1.2);
    // Cafe tables with umbrellas and a kiosk.
    for (const [x, y] of [[8, 8], [8, 13], [13, 8]] as Pt[]) {
      sc.cylinder(x, y, 0, 0.75, 0.45, sm([230, 230, 226]), sm([236, 236, 232]));
      post(sc, x, y, 0.75, 2.4, 0.06, sm(DARK));
      sc.cone(x, y, 2.0, 0.6, 1.4, sm(rng.pick(PAL.awning)));
    }
    sc.box(1.2, 7, 0, 3.4, 9.6, 2.6, { wall: sm([60, 100, 80]), top: sm([200, 200, 196]) });
    bench(sc, 8, 2.2, true); bench(sc, 2.2, 13, false);
  }
}

function playground(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const rubber: RGB = rng.pick([[176, 84, 64], [70, 120, 160], [196, 120, 70]] as RGB[]);
  const bright = (): RGB => rng.pick([[220, 60, 50], [40, 120, 200], [240, 190, 40], [60, 160, 80], [230, 120, 40]] as RGB[]);
  if (k === 0) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(1.5, 1.5, 14.5, 9.8), m: dirtM(rubber) },
      { p: inRect(2.4, 10.6, 7.2, 14.2), m: dirtM(SAND) },
    ]));
    climbingFrame(sc, rng, 2.6, 3);
    swingSet(sc, 10.5, 2.6, false);
    sc.box(2.2, 10.4, 0, 7.4, 14.4, 0.35, { wall: sm([150, 110, 70]) });
    sc.flat(2.4, 10.6, 7.2, 14.2, 0.2, dirtM(SAND));
    // Seesaw.
    sc.box(10.6, 11.6, 0, 11, 12.4, 0.5, { wall: sm(DARK) });
    sc.box(8.6, 11.8, 0.45, 13, 12.2, 0.6, { wall: sm(bright()), top: sm(bright()) });
    bench(sc, 11, 14.4, true);
    tree(sc, rng, 13.2, 7.5, 0.45);
  } else if (k === 1) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [{ p: inRect(1.2, 1.2, 14.8, 14.8), m: dirtM(SAND) }]));
    // Climbing dome.
    sc.ellipsoid(5.5, 5.5, 0, 3, 3, 2.7, meshMat(bright()));
    // Merry-go-round.
    sc.cylinder(11, 11, 0, 0.45, 1.7, sm(bright()), (ctx, out) => set(out, Math.floor((ctx.s + Math.PI) / (Math.PI / 3)) % 2 ? [220, 60, 50] : [240, 200, 60]));
    post(sc, 11, 11, 0.45, 1.3, 0.12, sm(STEEL));
    // Spring riders.
    for (const [x, y] of [[11, 3.5], [13.3, 5.5]] as Pt[]) { post(sc, x, y, 0, 0.5, 0.08, sm(DARK)); sc.ellipsoid(x, y, 0.75, 0.45, 0.2, 0.28, sm(bright())); }
    swingSet(sc, 3, 11.5, true);
    bench(sc, 13.6, 14.2, true);
    tree(sc, rng, 13, 8, 0.45);
  } else {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inEll(5.5, 5.5, 4.6, 4.2), m: dirtM(rubber) },
      { p: inEll(9.5, 12, 4.4, 2.6), m: dirtM(rubber) },
    ]));
    climbingFrame(sc, rng, 2, 2.5);
    const pm = sm(bright());
    for (const [dx, dy] of [[0, 0], [2, 0], [0, 2], [2, 2]]) post(sc, 2 + dx, 6.8 + dy, 0, 3.4, 0.16, pm);
    sc.box(2, 6.8, 1.9, 4, 8.8, 2.1, { wall: sm([180, 130, 80]), top: sm([180, 130, 80]) });
    sc.box(2.6, 4.5, 1.6, 3.4, 6.8, 1.75, { wall: sm([180, 130, 80]), top: sm([180, 130, 80]) });
    pyramid(sc, 1.9, 6.7, 4.1, 8.9, 3.4, 1.1, sm(bright()));
    swingSet(sc, 7, 12, true);
    sc.cylinder(12.5, 4.5, 0, 0.4, 1.4, sm(bright()), sm([240, 200, 60]));
    bench(sc, 13.8, 9, false);
    tree(sc, rng, 13, 13, 0.45);
  }
  fence(sc, [[0.6, 0.6], [S - 0.6, 0.6], [S - 0.6, S - 0.6], [S / 2 + 1, S - 0.6]], 1.0, [220, 220, 214], 2.5);
  fence(sc, [[S / 2 - 1, S - 0.6], [0.6, S - 0.6], [0.6, 0.6]], 1.0, [220, 220, 214], 2.5);
}

// ======================================================================= BALLFIELD

function ballfield(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const hx = S - 7.5, hy = S - 7.5, d = 11.5, R = 24;
  const mound: Pt = [hx - d / 2, hy - d / 2];
  const clay: RGB = k === 0 ? [176, 132, 92] : [190, 100, 70];
  const lineC: RGB = [244, 244, 240];
  const field: Material = (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    const dh = Math.hypot(x - hx, y - hy);
    const fair = x <= hx + 0.1 && y <= hy + 0.1;
    if ((Math.abs(x - hx) < 0.12 && y <= hy && dh < R) || (Math.abs(y - hy) < 0.12 && x <= hx && dh < R)) { set(out, lineC); return; }
    if (dh < 2.2 || Math.hypot(x - mound[0], y - mound[1]) < 1.4) { set(out, clay, 1 + (grain(ctx, 5) - 0.5) * 0.1); return; }
    const inGrass = x > hx - d + 1.3 && x < hx - 1.3 && y > hy - d + 1.3 && y < hy - 1.3;
    if (fair && dh < d * 1.5 && !inGrass) { set(out, clay, 1 + (grain(ctx, 5) - 0.5) * 0.1); return; }
    if (fair && dh > R - 1.6 && dh < R) { set(out, scale(clay, 0.92), 1 + (grain(ctx, 5) - 0.5) * 0.1); return; }
    const stripe = (Math.floor((x + y) / 2.5) + Math.floor((x - y + 100) / 2.5)) % 2 === 0 ? 1.06 : 0.96;
    set(out, fair && dh < R ? [88, 156, 64] : [100, 146, 66], stripe + (grain(ctx, 3) - 0.5) * 0.06);
  };
  sc.ground(0, 0, S, S, layered(field, [
    { p: inRect(hx + 1.5, hy + 1.5, S, S), m: paving([196, 192, 182], 1.5) },
  ]));
  // Bases and plate.
  for (const [x, y] of [[hx, hy - d], [hx - d, hy - d], [hx - d, hy]] as Pt[]) sc.box(x - 0.3, y - 0.3, 0, x + 0.3, y + 0.3, 0.12, { wall: sm(WHITE) });
  sc.box(hx - 0.3, hy - 0.3, 0, hx + 0.3, hy + 0.3, 0.05, { wall: sm(WHITE), top: sm(WHITE) });
  sc.cylinder(mound[0], mound[1], 0, 0.25, 1.2, sm(clay), sm(scale(clay, 1.05)));
  // Outfield fence arc and backstop.
  const arc: Pt[] = [];
  for (let i = 0; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2);
    arc.push([Math.max(0.6, hx - R * Math.cos(a)), Math.max(0.6, hy - R * Math.sin(a))]);
  }
  fence(sc, arc, 2.4, [60, 100, 70], 3);
  const bs: Pt[] = [];
  for (let i = 0; i <= 4; i++) { const a = Math.PI + (i / 4) * (Math.PI / 2); bs.push([hx - 4.2 * Math.cos(a), hy - 4.2 * Math.sin(a)]); }
  fence(sc, bs, 4.2, [150, 154, 158], 2);
  // Dugouts.
  for (const [x0, y0, x1, y1] of [[hx - 8, hy + 1.6, hx - 3.5, hy + 3], [hx + 1.6, hy - 8, hx + 3, hy - 3.5]]) {
    sc.box(x0, y0, 0, x1, y1, 2.1, { wall: concrete([170, 168, 160], 1), top: sm(k === 0 ? [40, 70, 130] : [150, 40, 40]) });
  }
  // Bleachers along the lines.
  const seat: RGB = k === 0 ? [190, 194, 200] : [60, 90, 150];
  if (k === 0) {
    bleachers(sc, 3, hy + 3.5, hx - 9, S - 0.6, 5, 0.65, '+y', seat);
    bleachers(sc, hx + 3.5, 3, S - 0.6, hy - 9, 5, 0.65, '+x', seat);
  } else {
    // Covered grandstand behind the plate plus side stands.
    bleachers(sc, 8, hy + 3.5, hx - 9, S - 0.8, 6, 0.7, '+y', seat);
    sc.shed(8, hy + 3.5, hx - 9, S - 0.8, 4.6, 0.8, metalRoof([196, 198, 200]), sm([150, 154, 160]));
    for (const x of [8.2, (8 + hx - 9) / 2, hx - 9.2]) post(sc, x, S - 1, 0, 4.6, 0.2, sm(STEEL));
    bleachers(sc, hx + 3.5, 6, S - 0.6, hy - 9, 4, 0.6, '+x', seat);
    // Concession stand.
    sc.box(2, hy + 3.2, 0, 6.5, S - 0.8, 2.8, { wall: banded(stucco([226, 220, 206]), [[1, 2, sm([60, 70, 80])]]), top: sm([200, 60, 50]) });
  }
  // Scoreboard beyond the outfield and light poles.
  const scoreM: Material = (ctx, out) => {
    const ls = ctx.s, lt = ctx.t - 3.2;
    if (lt > 0.3 && lt < 3.2 && ls > 0.3 && ls < ctx.info.len - 0.3) {
      const on = h01(Math.floor(ls / 0.35), Math.floor(lt / 0.35), 7) > 0.72;
      set(out, on ? [250, 200, 80] : [30, 40, 34]);
      if (on) glow(out, [255, 200, 80]);
      return;
    }
    set(out, k === 0 ? [30, 70, 50] : [40, 50, 110]);
  };
  for (const x of [2.8, 8.2]) post(sc, x, 2.4, 0, 3.4, 0.3, sm(STEEL));
  sc.box(2, 2.2, 3.2, 9, 2.7, 7.2, { wall: sm([40, 46, 50]), front: scoreM, top: sm([60, 60, 60]) });
  for (const [x, y] of [[1.4, hy + 2.5], [hx + 2.5, 1.4], [5.5, 5.5]] as Pt[]) lightPole(sc, x, y, 15);
  void rng;
}

// ======================================================================= MARINA

/** A moored boat in its own frame (bow toward +a); dir as for vehicles. */
function boat(sc: Scene, rng: Rng, x: number, y: number, dir: number, L: number, sail: boolean, z = 0): void {
  const W = L * 0.36;
  const hull: RGB = rng.pick([WHITE, WHITE, WHITE, [34, 52, 92], [190, 60, 50], [236, 232, 214]] as RGB[]);
  const acc: RGB = rng.pick([[30, 60, 130], [200, 50, 40], [30, 120, 110], [230, 180, 40]] as RGB[]);
  const xf = (a: number, b: number): Pt => {
    switch (dir & 3) {
      case 0: return [x + a, y + b];
      case 1: return [x - b, y + a];
      case 2: return [x - a, y - b];
      default: return [x + b, y - a];
    }
  };
  const hullM: Material = (ctx, out) => set(out, ctx.t > z + 0.55 && ctx.t < z + 0.7 ? acc : hull, 1 + (grain(ctx) - 0.5) * 0.04);
  const pts: Pt[] = [[-L / 2, -W / 2], [L * 0.28, -W / 2], [L / 2, 0], [L * 0.28, W / 2], [-L / 2, W / 2]].map(([a, b]) => xf(a, b));
  prism(sc, pts, z + 0.05, z + 0.85, hullM, sm(sail ? [200, 170, 120] : [236, 236, 230]));
  vehicle(sc, ...xf(0, 0), dir, [
    [-L * 0.3, L * 0.08, -W * 0.32, W * 0.32, z + 0.85, z + (sail ? 1.45 : 1.75), banded(sm(WHITE), [[z + 1.05, z + 1.35, tinted]]), sm(WHITE)],
  ]);
  if (sail) {
    const [mxp, myp] = xf(L * 0.12, 0);
    post(sc, mxp, myp, z + 0.85, z + L * 1.35, 0.12, sm([220, 220, 224]));
    vehicle(sc, ...xf(0, 0), dir, [[-L * 0.38, L * 0.12, -0.07, 0.07, z + 2.0, z + 2.25, sm([60, 70, 110])]]);
  } else {
    vehicle(sc, ...xf(0, 0), dir, [[L * 0.08, L * 0.12, -W * 0.3, W * 0.3, z + 0.85, z + 1.4, tinted]]);
  }
}

function marina(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const qy = 20;
  const wood = sm([156, 124, 86], 0.08);
  const piers = k === 0 ? [24] : [12, 34];
  const wake = (x: number, y: number): Pred => (px, py) => py > y && py < y + 9 && Math.abs(px - x) < (py - y) * 0.35 + 0.4 && Math.abs(px - x) > (py - y) * 0.35 - 0.6;
  const boatX = k === 0 ? 40 : 23, boatY = 4;
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 2, S, S), m: sidewalkM },
    { p: inRect(40, 12, 45, qy + 4), m: (ctx, out) => set(out, [180, 176, 168], (ctx.t / 0.6) % 1 < 0.2 ? 0.9 : 1) },
    { p: wake(boatX, boatY), m: waterM([150, 196, 214]) },
    { p: inRect(0, 0, S, qy), m: waterM() },
    { p: inRect(0, qy, S, qy + 4), m: paving([200, 194, 182], 1.5) },
    { p: inRect(k === 0 ? 20 : 15.5, 29, k === 0 ? 46 : 28.5, S - 2), m: asphaltM([{ x0: k === 0 ? 20.5 : 16, y0: 39.5, x1: k === 0 ? 46 : 28.5, y1: 44.5, w: 2.6, alongX: true }]) },
  ]));
  // Quay edge.
  sc.box(0.3, qy - 0.3, 0, S - 0.3, qy + 0.3, 0.5, { wall: concrete([170, 166, 158], 1), top: sm([206, 202, 194]) });
  // Piers with finger docks and boats in the slips.
  for (const px of piers) {
    sc.box(px - 1.2, 1.5, 0, px + 1.2, qy, 0.5, { wall: wood, top: wood });
    for (let y = 2; y < qy - 2; y += 5.5) {
      const xl = Math.max(0.5, px - 10), xr = Math.min(S - 0.5, px + 10);
      sc.box(xl, y - 0.45, 0, px - 1.2, y + 0.45, 0.42, { wall: wood, top: wood });
      sc.box(px + 1.2, y - 0.45, 0, xr, y + 0.45, 0.42, { wall: wood, top: wood });
      for (let p = Math.ceil(xl + 1); p < px - 1.5; p += 3) post(sc, p, y - 0.55, 0, 1, 0.22, sm([110, 90, 70]));
      for (let p = px + 3; p < xr - 0.5; p += 3) post(sc, p, y - 0.55, 0, 1, 0.22, sm([110, 90, 70]));
      const by = y + 2.75;
      if (by > qy - 2.2) continue;
      if (rng.chance(0.8)) boat(sc, rng, px - 5.6, by, 0, rng.range(6.5, 8), rng.chance(0.5));
      if (rng.chance(0.8)) boat(sc, rng, px + 5.6, by, 2, rng.range(6.5, 8), rng.chance(0.5));
    }
  }
  boat(sc, rng, boatX, boatY - 0.2, 3, 7, false);
  if (k === 0) {
    // Clubhouse with a deck facing the water.
    const sid = windows(stucco([240, 238, 230]), standardWindows(rng, 1, { floorH: 4, glass: [70, 110, 140], frame: WHITE, winW: 1.6, winH: 1.8, door: [40, 70, 120] }));
    sc.box(3, 26, 0, 17, 37, 4.2, { wall: sid });
    sc.gable(3, 26, 17, 37, 4.2, 3, true, metalRoof([60, 90, 140]), stucco([240, 238, 230]), 0.5);
    sc.box(3, 21.5, 0, 17, 26, 0.5, { wall: wood, top: wood });
    for (const x of [6, 11]) { post(sc, x, 23.5, 0.5, 2.6, 0.08, sm(WHITE)); sc.cone(x, 23.5, 2.2, 0.6, 1.5, sm(rng.pick(PAL.awning))); }
    flagpole(sc, 18.5, 23, 7, [30, 60, 130], WHITE, [200, 50, 40]);
    parkCars(sc, rng, { x0: 20.5, y0: 39.5, x1: 46, y1: 44.5, w: 2.6, alongX: true }, 0.6);
    // Boats on trailers.
    for (const x of [26, 32]) { sc.box(x - 1, 27, 0.3, x + 1, 35, 0.55, { wall: sm(DARK) }); boat(sc, rng, x, 31, 1, 7, false, 0.55); }
    for (const x of [22, 30, 38, 46]) lampPost(sc, x, qy + 2.2, 3.8);
    tree(sc, rng, 5, 42, 0.6); tree(sc, rng, 13, 43, 0.55);
  } else {
    // Breakwater with a little lighthouse.
    sc.box(4, 0.5, 0, 46, 2.2, 1.0, { wall: sm([130, 128, 122], 0.18), top: sm([150, 146, 138], 0.2) });
    for (let x = 5; x < 45; x += 2.2) sc.ellipsoid(x + rng.range(-0.4, 0.4), 2.1, 0.3, 0.9, 0.6, 0.6, sm([140, 136, 128], 0.2));
    const lh: Material = (ctx, out) => set(out, Math.floor(ctx.t / 1.6) % 2 ? [200, 50, 40] : WHITE);
    sc.cylinder(44, 1.4, 1, 6.5, 0.9, lh);
    sc.cylinder(44, 1.4, 7.5, 1, 0.75, lampMat);
    sc.cone(44, 1.4, 8.5, 1.1, 1, sm([200, 50, 40]));
    // Two-storey clubhouse and dry-stack boat shed.
    const wc = windows(stucco([236, 230, 214]), standardWindows(rng, 2, { glass: [70, 110, 140], frame: WHITE, door: [120, 50, 40] }));
    sc.box(2.5, 26, 0, 13.5, 38, 2 * FLOOR + 0.3, { wall: wc });
    sc.hip(2.5, 26, 13.5, 38, 2 * FLOOR + 0.3, 2.6, tiles([170, 80, 56]), 0.5);
    const shed: Material = (ctx, out) => {
      if (ctx.info.side === 'front' && ctx.s > 1.5 && ctx.s < ctx.info.len - 1.5 && ctx.t < 7) {
        const shelf = (ctx.t % 2.3) < 0.25;
        set(out, shelf ? [120, 120, 124] : ((ctx.s % 3) < 2.4 && (ctx.t % 2.3) > 0.9 ? [230, 230, 226] : [40, 40, 44]));
        return;
      }
      corrugated([180, 186, 190])(ctx, out);
    };
    sc.box(30, 24.5, 0, 46.5, 34, 8.5, { wall: shed });
    sc.gable(30, 24.5, 46.5, 34, 8.5, 1.2, true, metalRoof([150, 156, 160]), corrugated([180, 186, 190]), 0.2);
    parkCars(sc, rng, { x0: 16, y0: 39.5, x1: 28.5, y1: 44.5, w: 2.6, alongX: true }, 0.65);
    for (const x of [4, 20, 26]) lampPost(sc, x, qy + 2.2, 3.8);
    tree(sc, rng, 38, 41, 0.6); tree(sc, rng, 45, 42, 0.55); tree(sc, rng, 7, 43, 0.55);
  }
}

// ======================================================================= ZOO

type Ell = ['e', number, number, number, number, number, number, Material];
type Bx = ['b', number, number, number, number, number, number, Material];
/** Small model in its own frame (a forward, b left): ellipsoids and boxes. */
function critter(sc: Scene, x: number, y: number, alongX: boolean, flip: boolean, parts: (Ell | Bx)[]): void {
  const s = flip ? -1 : 1;
  for (const p of parts) {
    if (p[0] === 'e') {
      const [, a, b, z, ra, rb, rz, m] = p;
      const px = alongX ? x + a * s : x - b, py = alongX ? y + b : y + a * s;
      sc.ellipsoid(px, py, z, alongX ? ra : rb, alongX ? rb : ra, rz, m);
    } else {
      const [, a0, a1, b0, b1, z0, z1, m] = p;
      const ax0 = Math.min(a0 * s, a1 * s), ax1 = Math.max(a0 * s, a1 * s);
      if (alongX) sc.box(x + ax0, y + b0, z0, x + ax1, y + b1, z1, { wall: m, top: m });
      else sc.box(x - b1, y + ax0, z0, x - b0, y + ax1, z1, { wall: m, top: m });
    }
  }
}
const legs = (da: number, db: number, w: number, h: number, m: Material): Bx[] =>
  [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([i, j]) => ['b', i * da - w / 2, i * da + w / 2, j * db - w / 2, j * db + w / 2, 0, h, m] as Bx);

function animal(sc: Scene, rng: Rng, kind: string, x: number, y: number): void {
  const ax = rng.chance(0.5), fl = rng.chance(0.5);
  if (kind === 'elephant') {
    const g = sm([132, 128, 124], 0.08);
    critter(sc, x, y, ax, fl, [...legs(0.85, 0.5, 0.5, 1.4, g), ['e', 0, 0, 2.0, 1.6, 0.95, 1.05, g], ['e', 1.7, 0, 2.5, 0.7, 0.62, 0.7, g], ['e', 1.4, 0, 2.6, 0.25, 0.95, 0.55, g], ['b', 2.15, 2.45, -0.14, 0.14, 0.4, 2.3, g]]);
  } else if (kind === 'giraffe') {
    const spots: Material = (ctx, out) => {
      const p = ctx.pos;
      const c = h01(Math.floor(p[0] * 16 / 0.35), Math.floor(p[1] * 16 / 0.35) + Math.floor(p[2] * 16 / 0.35) * 31, 5);
      set(out, c < 0.4 ? [140, 90, 50] : [224, 184, 110]);
    };
    critter(sc, x, y, ax, fl, [...legs(0.55, 0.22, 0.16, 2.1, sm([210, 176, 110])), ['e', 0, 0, 2.4, 0.95, 0.42, 0.48, spots], ['b', 0.55, 0.9, -0.14, 0.14, 2.4, 4.5, spots], ['e', 1.0, 0, 4.6, 0.42, 0.18, 0.2, spots]]);
  } else if (kind === 'zebra') {
    const str: Material = (ctx, out) => set(out, Math.floor((ctx.pos[0] - ctx.pos[1] + ctx.pos[2] * 0.5) * 16 / 0.22) % 2 ? [30, 30, 30] : [240, 240, 236]);
    critter(sc, x, y, ax, fl, [...legs(0.48, 0.18, 0.13, 0.9, sm([220, 220, 216])), ['e', 0, 0, 1.12, 0.8, 0.33, 0.38, str], ['e', 0.85, 0, 1.45, 0.4, 0.15, 0.22, str]]);
  } else if (kind === 'lion') {
    const t = sm([206, 160, 90]);
    critter(sc, x, y, ax, fl, [...legs(0.48, 0.18, 0.15, 0.55, t), ['e', 0, 0, 0.75, 0.85, 0.33, 0.33, t], ['e', 0.78, 0, 0.98, 0.42, 0.42, 0.42, sm([140, 90, 50])], ['e', 1.08, 0, 0.95, 0.24, 0.2, 0.2, t]]);
  } else if (kind === 'bear') {
    const b = sm([96, 66, 44], 0.1);
    critter(sc, x, y, ax, fl, [...legs(0.55, 0.3, 0.3, 0.6, b), ['e', 0, 0, 0.9, 1.0, 0.55, 0.6, b], ['e', 1.0, 0, 1.05, 0.38, 0.35, 0.35, b]]);
  } else if (kind === 'penguin') {
    sc.ellipsoid(x, y, 0.36, 0.18, 0.18, 0.36, sm([30, 30, 34]));
    sc.ellipsoid(x + 0.07, y + 0.07, 0.34, 0.12, 0.12, 0.26, sm([240, 240, 236]));
  } else if (kind === 'flamingo') {
    const p = sm([240, 130, 150]);
    critter(sc, x, y, ax, fl, [['b', -0.03, 0.03, -0.03, 0.03, 0, 0.85, sm([220, 110, 130])], ['e', 0, 0, 0.98, 0.32, 0.15, 0.17, p], ['b', 0.24, 0.3, -0.03, 0.03, 0.98, 1.5, p], ['e', 0.32, 0, 1.52, 0.1, 0.07, 0.07, p]]);
  } else if (kind === 'monkey') {
    const b = sm([110, 76, 50]);
    sc.ellipsoid(x, y, 0.35, 0.3, 0.25, 0.3, b);
    sc.ellipsoid(x + 0.2, y + 0.2, 0.68, 0.17, 0.17, 0.17, b);
  } else {
    // Bird.
    sc.ellipsoid(x, y, 0.3, 0.18, 0.12, 0.12, sm(rng.pick([[220, 60, 50], [40, 120, 200], [240, 200, 40], [60, 170, 90]] as RGB[])));
  }
}

function acacia(sc: Scene, rng: Rng, x: number, y: number): void {
  sc.cylinder(x, y, 0, 3.2, 0.22, sm([96, 72, 52], 0.1));
  sc.ellipsoid(x, y, 3.8, 2.8, 2.5, 0.75, foliage(jitter([104, 130, 56], 0.12, rng.next()), 4));
}

function rock(sc: Scene, rng: Rng, x: number, y: number, r: number): void {
  sc.ellipsoid(x, y, 0, r, r * rng.range(0.7, 1), r * rng.range(0.6, 0.9), sm([150, 144, 134], 0.16));
}

function zoo(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const mx = (x: number): number => (k ? S - x : x);
  const rect = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number] => (k ? [S - x1, y0, S - x0, y1] : [x0, y0, x1, y1]);
  const rp = (r: [number, number, number, number]): Pred => inRect(...r);
  const ring: Pt = [32, 31];
  const sav = rect(1.5, 1.5, 27, 16.5), big = rect(37, 1.5, 62.5, 16.5), peng = rect(1.5, 20, 14, 44), cats = rect(50, 20, 62.5, 44);
  const moat = rect(2, 49.5, 26, 61.5), cafe = rect(41, 50.5, 58, 58.5);
  const poolR = rect(3.5, 25, 12, 38);
  const centerLake = inEll(32, 31, 9.5, 7.5);
  sc.ground(0, 0, S, S, layered(grassM(rng, [100, 148, 62]), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: inEll(mx(8), 10, 3.2, 2.2), m: waterM([80, 120, 120]) },
    { p: inEll(mx(55), 7, 4.5, 3), m: waterM([80, 120, 120]) },
    { p: rp(sav), m: dirtM(SAND) },
    { p: rp(big), m: dirtM([158, 128, 92]) },
    { p: rp(poolR), m: pool() },
    { p: rp(peng), m: paving([216, 216, 212], 1.4) },
    { p: inEll(mx(14), 55.5, 7, 3.8), m: grassM(rng, [90, 140, 60]) },
    { p: rp(moat), m: waterM([70, 120, 130]) },
    { p: (x, y) => k === 1 && centerLake(x, y), m: waterM([74, 130, 150]) },
    { p: onRing(ring[0], ring[1], 16, 13.5, 3), m: pathM },
    { p: (x, y) => Math.abs(x - 32) < 1.8 && y > 44, m: pathM },
    { p: (x, y) => Math.abs(y - 47) < 1.6 && x > 1.5 && x < 62.5, m: pathM },
    { p: (x, y) => Math.abs(y - 31) < 1.4 && (x < 16.5 || x > 47.5) && x > 13.5 && x < 50.5, m: pathM },
    { p: inRect(24, 56, 40, S - 1.6), m: paving([210, 200, 180], 1.2) },
  ]));
  const fenceR = (r: [number, number, number, number], h: number, c: RGB = [120, 110, 90]): void => {
    const [x0, y0, x1, y1] = r;
    fence(sc, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], h, c, 4);
  };
  // Savanna: giraffes, zebras and acacias.
  fenceR(sav, 2.2);
  acacia(sc, rng, mx(18), 6); acacia(sc, rng, mx(23), 12);
  animal(sc, rng, 'giraffe', mx(14), 6); animal(sc, rng, 'giraffe', mx(20), 11);
  for (const [x, y] of [[5, 14], [9, 13.5], [12, 11], [25, 4]] as Pt[]) animal(sc, rng, 'zebra', mx(x), y);
  // Elephants or bears.
  fenceR(big, 2.4);
  for (const [x, y, r] of [[43, 5, 1.6], [60, 13.5, 1.3], [40, 13, 1.1]] as [number, number, number][]) rock(sc, rng, mx(x), y, r);
  if (k === 0) { animal(sc, rng, 'elephant', 46, 10); animal(sc, rng, 'elephant', 52, 12.5); animal(sc, rng, 'elephant', 57, 4); }
  else { for (const [x, y] of [[46, 10], [53, 12.5], [42, 7]] as Pt[]) animal(sc, rng, 'bear', mx(x), y); }
  tree(sc, rng, mx(59), 4, 0.6);
  // Penguin pool with a low glass wall.
  const [px0, py0, px1, py1] = peng;
  const glassW: Material = (ctx, out) => { set(out, [170, 210, 220]); out.a = 150; };
  for (const [x0, y0, x1, y1] of [[px0, py0, px1, py0 + 0.2], [px0, py1 - 0.2, px1, py1], [px0, py0, px0 + 0.2, py1], [px1 - 0.2, py0, px1, py1]]) sc.box(x0, y0, 0, x1, y1, 1.1, { wall: glassW, top: sm([200, 210, 214]) });
  for (let i = 0; i < 10; i++) {
    const x = rng.range(px0 + 1, px1 - 1), y = rng.range(py0 + 1, py1 - 1);
    if (inRect(...poolR)(x, y)) continue;
    animal(sc, rng, 'penguin', x, y);
  }
  rock(sc, rng, mx(7.5), 40.5, 1.4);
  // Big cats.
  fenceR(cats, 3.4, [90, 90, 90]);
  rock(sc, rng, mx(56), 26, 2); rock(sc, rng, mx(58), 38, 1.5);
  for (const [x, y] of [[54, 31], [59, 33], [55.5, 40]] as Pt[]) animal(sc, rng, 'lion', mx(x), y);
  tree(sc, rng, mx(53), 23.5, 0.55);
  // Center: aviary dome or flamingo lake.
  if (k === 0) {
    tree(sc, rng, 30, 29, 0.6); tree(sc, rng, 35, 33, 0.55);
    for (let i = 0; i < 7; i++) animal(sc, rng, 'bird', rng.range(27, 37), rng.range(26, 36));
    sc.ellipsoid(32, 31, 0, 8.5, 8.5, 7.5, meshMat([226, 228, 230]));
    sc.cylinder(32, 31, 7.3, 0.6, 0.6, sm(WHITE), sm(WHITE));
  } else {
    sc.ellipsoid(34, 31, 0, 2.6, 1.8, 0.7, foliage([90, 140, 60], 3));
    for (let i = 0; i < 12; i++) {
      const a = rng.range(0, Math.PI * 2), r = rng.range(0.3, 0.85);
      animal(sc, rng, 'flamingo', 32 + Math.cos(a) * 9 * r, 31 + Math.sin(a) * 7 * r);
    }
  }
  // Monkey island in a moat.
  for (const [x, y] of [[11, 55], [17, 56.5]] as Pt[]) tree(sc, rng, mx(x), y, 0.55);
  for (let i = 0; i < 5; i++) animal(sc, rng, 'monkey', mx(rng.range(9, 19)), rng.range(53.5, 57.5));
  for (const x of [8.5, 19.5]) post(sc, mx(x), 55.5, 0, 3.4, 0.16, sm([140, 110, 80]));
  sc.box(Math.min(mx(8.5), mx(19.5)), 55.45, 3.2, Math.max(mx(8.5), mx(19.5)), 55.55, 3.3, { wall: sm([140, 110, 80]) });
  // Cafe / gift shop.
  const [c0, c1, c2, c3] = cafe;
  sc.box(c0, c1, 0, c2, c3, 4, { wall: windows(stucco([230, 214, 180]), standardWindows(rng, 1, { floorH: 4, glass: [70, 100, 110], frame: [90, 60, 40], door: [90, 60, 40] })) });
  sc.gable(c0, c1, c2, c3, 4, 2.4, true, metalRoof([70, 120, 80]), stucco([230, 214, 180]), 0.5);
  for (const x of [c0 + 3, c0 + 8, c0 + 13]) { post(sc, x, c3 + 2.2, 0, 2.3, 0.07, sm(DARK)); sc.cone(x, c3 + 2.2, 1.9, 0.6, 1.4, sm(rng.pick(PAL.awning))); }
  // Entrance gate with an arched sign.
  for (const x0 of [24.5, 36]) sc.box(x0, 58.5, 0, x0 + 3.5, 62, 3.4, { wall: windows(stucco([226, 210, 170]), standardWindows(rng, 1, { floorH: 3.4, bay: 1.8, winW: 1, glass: [70, 90, 100], frame: [90, 60, 40] })), top: sm([120, 80, 50]) });
  sc.box(24.5, 59.6, 3.4, 39.5, 60.6, 5.4, { wall: sm([110, 80, 50]), front: signMat([40, 100, 60], [250, 230, 120], rng.int(0, 9999), 3.4, 5.4) });
  // Trees along the paths.
  for (const [x, y] of [[20, 45], [44, 45], [7, 47], [57, 47], [15, 20], [49, 20], [30, 50.5], [34, 54]] as Pt[]) tree(sc, rng, mx(x), y, 0.6);
  for (const [x, y] of [[23, 52], [26, 46.5]] as Pt[]) bench(sc, mx(x), y, true);
}

// ======================================================================= STADIUM

const CROWD: RGB[] = [[220, 60, 50], [240, 240, 236], [40, 80, 170], [236, 196, 52], [60, 60, 64], [220, 170, 130], [140, 100, 70], [80, 150, 90]];

function stadium(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const cx = S / 2, cy = S / 2;
  const ax = 18.5, ay = 12.5, N = 40, n = 4;
  const team: RGB[] = k === 0 ? [[196, 40, 40], [236, 236, 232]] : [[36, 80, 168], [236, 196, 52]];
  const P = (i: number, off: number): Pt => {
    const th = (i / N) * Math.PI * 2;
    const c = Math.cos(th), s = Math.sin(th);
    return [cx + (ax + off) * Math.sign(c) * Math.abs(c) ** (2 / n), cy + (ay + off) * Math.sign(s) * Math.abs(s) ** (2 / n)];
  };
  const inside = (x: number, y: number, off: number): boolean => (Math.abs(x - cx) / (ax + off)) ** n + (Math.abs(y - cy) / (ay + off)) ** n <= 1;
  const pitch = fieldMat(rng, cx - 15.5, cy - 9.5, cx + 15.5, cy + 9.5, true, [76, 150, 58]);
  sc.ground(0, 0, S, S, layered(paving([196, 192, 184], 3), [
    { p: (x, y) => inside(x, y, -2.4), m: pitch },
    { p: (x, y) => inside(x, y, 0.5), m: k === 0 ? lawn([70, 130, 54]) : dirtM([170, 84, 66]) },
  ]));
  goal(sc, cx - 15.3, cy, true); goal(sc, cx + 15.3, cy, true);
  const seatM = (dark: number): Material => (ctx, out) => {
    if ((ctx.t / 0.85) % 1 < 0.22) { set(out, [140, 140, 136], dark); return; }
    if (ctx.s % 7.5 < 0.5) { set(out, [176, 176, 170], dark); return; }
    const g = grain(ctx, 12);
    if (g < 0.38) { set(out, CROWD[Math.floor(g * 997) % CROWD.length], dark); return; }
    set(out, Math.floor(ctx.s / 7.5) % 2 ? team[0] : team[1], dark);
  };
  const lowerM = seatM(1), upperM = seatM(0.94);
  const conc = concrete([200, 196, 188], 2);
  const facade: Material = (ctx, out) => {
    const t = ctx.t;
    if (t > 11.2) { set(out, team[0]); return; }
    const ls = ctx.s % 4;
    if (ls < 0.6) { set(out, [214, 210, 202]); return; }
    if (t > 1 && t < 3.4) { set(out, [50, 54, 60]); glow(out, WARM, 0.5); return; }
    if (t > 6 && t < 9.5) { set(out, ls > 1 && ls < 3.6 ? [64, 80, 96] : [196, 192, 184]); if (ls > 1 && ls < 3.6) glow(out, WARM, 0.5); return; }
    conc(ctx, out);
  };
  const strip = (i: number, o0: number, z0: number, o1: number, z1: number, m: Material, s0: number, s1: number): void => {
    const a = P(i, o0), b = P(i + 1, o0), c = P(i + 1, o1), d = P(i, o1);
    const mxm = (a[0] + b[0]) / 2, mym = (a[1] + b[1]) / 2;
    const out: Vec3 = [cx - mxm, cy - mym, Math.hypot(cx - mxm, cy - mym)];
    const L = Math.hypot(o1 - o0, z1 - z0);
    sc.poly([[a[0], a[1], z0], [b[0], b[1], z0], [c[0], c[1], z1]], m, 'roof', [[s0, 0], [s1, 0], [s1, L]], out);
    sc.poly([[a[0], a[1], z0], [c[0], c[1], z1], [d[0], d[1], z1]], m, 'roof', [[s0, 0], [s1, L], [s0, L]], out);
  };
  let s = 0;
  for (let i = 0; i < N; i++) {
    const a6 = P(i, 6), b6 = P(i + 1, 6);
    const seg = Math.hypot(b6[0] - a6[0], b6[1] - a6[1]);
    strip(i, 0, 1.2, 6, 5.2, lowerM, s, s + seg);
    strip(i, 6.3, 6.4, 12, 10.8, upperM, s, s + seg);
    const wallIn = (o: number, z0: number, z1: number, m: Material): void => {
      const a = P(i, o), b = P(i + 1, o);
      sc.wall(a[0], a[1], b[0], b[1], z0, z1, cx - (a[0] + b[0]) / 2, cy - (a[1] + b[1]) / 2, m);
    };
    wallIn(0, 0, 1.2, sm(team[0]));
    wallIn(6, 5.2, 6.4, (ctx, out) => { set(out, (ctx.s % 6) < 1.4 ? [30, 30, 34] : [180, 176, 168]); });
    {
      const a = P(i, 6), b = P(i + 1, 6), c = P(i + 1, 6.3), d = P(i, 6.3);
      sc.poly([[a[0], a[1], 6.4], [b[0], b[1], 6.4], [c[0], c[1], 6.4], [d[0], d[1], 6.4]], sm([170, 168, 160]), 'roof');
    }
    wallIn(12, 10.8, 12.4, sm([190, 186, 178]));
    const a = P(i, 12), b = P(i + 1, 12);
    sc.wall(a[0], a[1], b[0], b[1], 0, 12.4, (a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy, facade);
    s += seg;
    // Roof canopy over the long sides.
    if (k === 1) {
      const th = ((i + 0.5) / N) * Math.PI * 2;
      if (Math.abs(Math.sin(th)) > 0.62) {
        const p0 = P(i, 7.5), p1 = P(i + 1, 7.5), q1 = P(i + 1, 13), q0 = P(i, 13);
        sc.poly([[p0[0], p0[1], 16.2], [p1[0], p1[1], 16.2], [q1[0], q1[1], 16.9], [q0[0], q0[1], 16.9]], metalRoof([226, 228, 230]), 'roof');
        sc.wall(q0[0], q0[1], q1[0], q1[1], 15.9, 16.9, q0[0] - cx, q0[1] - cy, sm(team[0]));
        if (i % 2 === 0) { const sp = P(i, 12.6); post(sc, sp[0], sp[1], 12.4, 16.6, 0.35, sm([210, 212, 216])); }
      }
    }
  }
  if (k === 0) {
    // Video scoreboard above the west end.
    for (const y of [cy - 4, cy + 4]) post(sc, 2.6, y, 10, 13, 0.4, sm(STEEL));
    const screen: Material = (ctx, out) => {
      if (ctx.t > 13.4 && ctx.t < 17.6 && ctx.s > 0.4 && ctx.s < ctx.info.len - 0.4) {
        const c = h01(Math.floor(ctx.s / 0.8), Math.floor(ctx.t / 0.8), 21);
        const col: RGB = c < 0.3 ? team[0] : c < 0.55 ? team[1] : [40, 70, 120];
        set(out, col); glow(out, col); return;
      }
      set(out, [40, 42, 46]);
    };
    sc.box(2, cy - 5.5, 13, 3.2, cy + 5.5, 18, { wall: sm([40, 42, 46]), right: screen, top: sm([60, 60, 64]) });
  }
  for (const [x, y] of [[3, 3], [S - 3, 3], [3, S - 3], [S - 3, S - 3]] as Pt[]) lightPole(sc, x, y, 30);
  for (const [x, y] of [[9, S - 3], [S - 9, S - 3], [9, 3.5], [S - 9, 3.5]] as Pt[]) tree(sc, rng, x, y, 0.5);
}

// ======================================================================= WATER

const PIPE_BLUE: RGB = [60, 110, 180];
function pipeX(sc: Scene, x0: number, x1: number, y: number, z: number, r: number, m: Material): void {
  sc.box(x0, y - r, z - r, x1, y + r, z + r, { wall: m, top: m });
}
function pipeY(sc: Scene, x: number, y0: number, y1: number, z: number, r: number, m: Material): void {
  sc.box(x - r, y0, z - r, x + r, y1, z + r, { wall: m, top: m });
}
function valve(sc: Scene, x: number, y: number, z: number): void {
  post(sc, x, y, z, z + 0.5, 0.1, sm(DARK));
  sc.cylinder(x, y, z + 0.5, 0.08, 0.42, sm([200, 50, 40]), sm([210, 60, 46]));
}
/** Vertical riser with a handwheel, entering the ground. */
function riser(sc: Scene, x: number, y: number, h: number, r: number, m: Material): void {
  sc.cylinder(x, y, 0, h, r, m, m);
  valve(sc, x, y, h);
}

function waterPump(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const pm = sm(PIPE_BLUE, 0.04);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(1.2, 1.2, S - 1.2, S - 1.2), m: (ctx, out) => set(out, [168, 164, 156], 0.92 + grain(ctx, 8) * 0.16) },
  ]));
  if (k === 0) {
    const bc = rng.pick(PAL.brick);
    const base = brick(bc);
    const wM = withDoor(windows(base, standardWindows(rng, 1, { floorH: 3.8, glass: [70, 90, 110], frame: WHITE, winW: 1, bay: 2.4 })), [70, 90, 110], 1.4, 2.4);
    sc.box(2.5, 2.5, 0, 10, 9.5, 3.8, { wall: wM });
    sc.gable(2.5, 2.5, 10, 9.5, 3.8, 2.2, true, shingles([70, 74, 80]), base, 0.35);
    sc.box(5.6, 4.8, 5, 6.9, 6.1, 6.6, { wall: base, top: sm([90, 90, 90]) });
    pipeX(sc, 10, 13.5, 6, 0.9, 0.35, pm);
    riser(sc, 13.5, 6, 2.2, 0.38, pm);
    pipeY(sc, 13.5, 6, 12.5, 0.5, 0.32, pm);
    sc.cylinder(6, 12.6, 0, 0.7, 1.4, concrete([180, 176, 168], 1), sm([110, 116, 122]));
    pipeX(sc, 7.4, 13.5, 12.6, 0.5, 0.32, pm);
    valve(sc, 10, 12.6, 0.82);
  } else {
    const cc: RGB = [206, 204, 196];
    const wM = withDoor(concrete(cc, 1.8), [80, 100, 120], 1.6, 2.3);
    sc.box(2, 2, 0, 9, 8, 3.6, { wall: wM });
    flatTop(sc, rng, 2, 2, 9, 8, 3.6, sm(cc), 1);
    sc.cylinder(12, 5, 0, 6, 2.1, sm([90, 140, 196], 0.04), sm([150, 156, 162]));
    sc.ellipsoid(12, 5, 6, 2.05, 2.05, 0.6, sm([150, 156, 162]));
    for (const x of [4, 7.5, 11]) { riser(sc, x, 11.5, 1.5, 0.3, pm); }
    pipeX(sc, 4, 11, 11.5, 0.9, 0.3, pm);
    pipeY(sc, 12, 7.1, 11.5, 0.9, 0.3, pm);
    pipeY(sc, 5.5, 8, 11.5, 0.6, 0.25, pm);
    sc.box(2.5, 12.8, 0, 4.5, 14.3, 1.6, { wall: corrugated([150, 154, 150]), top: sm([130, 134, 130]) });
  }
  fence(sc, [[0.7, 0.7], [S - 0.7, 0.7], [S - 0.7, S - 0.7], [9.5, S - 0.7]], 2, [160, 164, 168], 3);
  fence(sc, [[6.5, S - 0.7], [0.7, S - 0.7], [0.7, 0.7]], 2, [160, 164, 168], 3);
}

/** Single centered door on front walls. */
function withDoor(base: Material, c: RGB, w: number, h: number): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'front' && ctx.t < h && Math.abs(ctx.s - ctx.info.len / 2) < w / 2) {
      set(out, Math.abs(ctx.s - ctx.info.len / 2) > w / 2 - 0.12 || ctx.t > h - 0.12 ? [220, 220, 216] : c);
      return;
    }
    base(ctx, out);
  };
}

function waterTower(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 3;
  const c = S / 2;
  const paint: RGB = rng.pick([[196, 218, 232], [234, 236, 232], [176, 204, 222]] as RGB[]);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inEll(c, c, 5.6, 5.6), m: (ctx, out) => set(out, [170, 166, 158], 0.92 + grain(ctx, 8) * 0.16) },
    { p: inRect(c - 0.8, c, c + 0.8, S), m: (ctx, out) => set(out, [170, 166, 158], 0.92 + grain(ctx, 8) * 0.16) },
  ]));
  const steel = sm(scale(paint, 0.82), 0.04);
  if (k === 0 || k === 2) {
    const nLeg = k === 0 ? 4 : 6;
    const lr = k === 0 ? 4.2 : 3.9;
    const top = k === 0 ? 15.5 : 15;
    const pts: Pt[] = [];
    for (let i = 0; i < nLeg; i++) { const a = (i / nLeg) * Math.PI * 2 + (k === 0 ? Math.PI / 4 : 0); pts.push([c + Math.cos(a) * lr, c + Math.sin(a) * lr]); }
    for (const [x, y] of pts) { post(sc, x, y, 0, top, 0.42, steel); sc.box(x - 0.45, y - 0.45, 0, x + 0.45, y + 0.45, 0.5, { wall: sm(CONC), top: sm(CONC) }); }
    // Horizontal struts and X-bracing between neighbouring legs.
    for (let i = 0; i < nLeg; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % nLeg];
      for (const z of [5.2, 10.4]) {
        const n0 = sc.faces.length;
        sc.wall(ax, ay, bx, by, z, z + 0.25, (ax + bx) / 2 - c, (ay + by) / 2 - c, steel);
        sc.faces[n0].twoSided = true;
      }
      for (const [z0, z1] of [[0.6, 5.2], [5.2, 10.4], [10.4, top]]) {
        for (const flip of [false, true]) {
          const [p, q] = flip ? [[bx, by], [ax, ay]] : [[ax, ay], [bx, by]];
          const n0 = sc.faces.length;
          sc.poly([[p[0], p[1], z0], [p[0], p[1], z0 + 0.22], [q[0], q[1], z1], [q[0], q[1], z1 - 0.22]], steel, 'side', undefined, [(ax + bx) / 2 - c, (ay + by) / 2 - c, 0]);
          sc.faces[n0].twoSided = true;
        }
      }
    }
    sc.cylinder(c, c, 0, top, 0.55, steel);
    if (k === 0) {
      const band = (ctx: ShadeCtx, out: ShadeOut): void => set(out, ctx.t > 2.2 && ctx.t < 3.2 ? [40, 70, 140] : paint, 1 + (grain(ctx) - 0.5) * 0.03);
      sc.cylinder(c, c, top, 0.25, 4.7, sm([90, 94, 100]), sm([110, 114, 120]));
      sc.cylinder(c, c, top + 0.25, 5.4, 4.3, band);
      sc.cone(c, c, top + 5.65, 2.4, 4.55, sm(scale(paint, 0.9)));
      post(sc, c, c, top + 7.9, top + 8.6, 0.16, sm([90, 94, 100]));
    } else {
      const check = (ctx: ShadeCtx, out: ShadeOut): void => {
        const on = (Math.floor((ctx.s + Math.PI) / (Math.PI / 6)) + Math.floor(ctx.t / 1.6)) % 2 === 0;
        set(out, on ? [210, 56, 44] : [240, 240, 236]);
      };
      sc.ellipsoid(c, c, top + 0.6, 4.6, 4.6, 2.4, sm(paint));
      sc.cylinder(c, c, top + 0.6, 4.2, 4.6, check);
      sc.cone(c, c, top + 4.8, 2.2, 4.8, sm([210, 56, 44]));
      sc.cylinder(c, c, top + 4.6, 0.25, 4.85, sm([90, 94, 100]));
    }
  } else {
    // Spheroid on a fluted pedestal.
    const flute: Material = (ctx, out) => set(out, [206, 202, 194], (Math.floor((ctx.s + Math.PI) / (Math.PI / 10)) % 2 ? 0.94 : 1.03) + (grain(ctx) - 0.5) * 0.04);
    sc.cylinder(c, c, 0, 1.2, 2.6, concrete([190, 186, 178], 1.2));
    sc.cylinder(c, c, 1.2, 12.5, 1.6, flute);
    sc.cylinder(c, c, 12.2, 1.4, 2.0, sm(scale(paint, 0.9)));
    sc.ellipsoid(c, c, 18.6, 5.8, 5.8, 5.3, sm(paint, 0.03));
    sc.cylinder(c, c, 23.6, 0.6, 0.9, sm([90, 94, 100]), sm([110, 114, 120]));
  }
  sc.box(1.2, 11, 0, 4.4, 14.4, 2.6, { wall: withDoor(concrete([200, 198, 190], 1.3), [80, 100, 120], 1, 2), top: sm([150, 150, 146]) });
  fence(sc, [[0.7, 0.7], [S - 0.7, 0.7], [S - 0.7, S - 0.7], [c + 1.2, S - 0.7]], 2, [160, 164, 168], 3);
  fence(sc, [[c - 1.2, S - 0.7], [0.7, S - 0.7], [0.7, 0.7]], 2, [160, 164, 168], 3);
}

const clarWater: Material = (ctx, out) => {
  const g = grain(ctx, 13);
  set(out, [86, 124, 116], 0.94 + g * 0.1 + (g > 0.97 ? 0.25 : 0));
};
const aerated: Material = (ctx, out) => {
  const g = grain(ctx, 14);
  set(out, g > 0.6 ? [196, 204, 190] : [104, 120, 96], 0.92 + g * 0.12);
};

function clarifier(sc: Scene, x: number, y: number, r: number, alongX: boolean): void {
  const rim = concrete([198, 194, 186], 1.2);
  sc.cylinder(x, y, 0, 2.2, r, rim, sm([210, 206, 198]));
  sc.cylinder(x, y, 0, 2.22, r - 0.45, rim, clarWater);
  sc.cylinder(x, y, 0, 3.1, 1.0, sm([206, 204, 198]), sm([170, 170, 166]));
  const bm = sm([90, 130, 170]);
  if (alongX) {
    sc.box(x, y - 0.45, 2.7, x + r, y + 0.45, 3.0, { wall: bm, top: sm([150, 156, 160]) });
    for (const s of [-1, 1]) sc.box(x, y + s * 0.45 - 0.04, 3.0, x + r, y + s * 0.45 + 0.04, 3.7, { wall: sm([230, 200, 60]) });
  } else {
    sc.box(x - 0.45, y, 2.7, x + 0.45, y + r, 3.0, { wall: bm, top: sm([150, 156, 160]) });
    for (const s of [-1, 1]) sc.box(x + s * 0.45 - 0.04, y, 3.0, x + s * 0.45 + 0.04, y + r, 3.7, { wall: sm([230, 200, 60]) });
  }
}

function waterTreatment(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const pm = sm(PIPE_BLUE);
  sc.ground(0, 0, S, S, layered(grassM(rng, [110, 146, 70]), [
    { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
    { p: inRect(1, 1, S - 1, S - 1.8), m: (ctx, out) => set(out, [176, 172, 164], 0.93 + grain(ctx, 8) * 0.14) },
  ]));
  const off = (x0: number, y0: number, x1: number, y1: number, fl: number): void => {
    const h = fl * FLOOR + 0.4;
    sc.box(x0, y0, 0, x1, y1, h, { wall: windows(concrete([214, 212, 204], FLOOR), standardWindows(rng, fl, { glass: [70, 100, 130], frame: WHITE, door: [40, 70, 120] })) });
    flatTop(sc, rng, x0, y0, x1, y1, h, sm([214, 212, 204]), 2);
    sc.box(x0 + 2, y1, h - 1.5, x0 + 8, y1 + 0.25, h - 0.3, { wall: sm(PIPE_BLUE), front: signMat(PIPE_BLUE, WHITE, rng.int(0, 9999), h - 1.5, h - 0.3) });
  };
  if (k === 0) {
    clarifier(sc, 10.5, 10.5, 7.5, true);
    clarifier(sc, 28, 10.5, 7.5, false);
    clarifier(sc, 10.5, 28, 7.5, false);
    // Aeration basins in three lanes.
    const bx0 = 20, by0 = 20, bx1 = 46, by1 = 35;
    sc.box(bx0, by0, 0, bx1, by1, 2.2, { wall: concrete([196, 192, 184], 1.1) });
    for (let i = 0; i < 3; i++) {
      const y0 = by0 + 0.4 + i * ((by1 - by0 - 0.4) / 3), y1 = y0 + (by1 - by0 - 0.4) / 3 - 0.4;
      sc.flat(bx0 + 0.4, y0, bx1 - 0.4, y1, 2.0, aerated);
    }
    for (let i = 0; i <= 3; i++) { const y = by0 + i * ((by1 - by0 - 0.4) / 3); sc.box(bx0, y, 2.0, bx1, y + 0.4, 2.3, { wall: sm([200, 196, 188]), top: sm([206, 202, 194]) }); }
    sc.box(bx0, by0, 2.0, bx0 + 0.4, by1, 2.3, { wall: sm([200, 196, 188]), top: sm([206, 202, 194]) });
    sc.box(bx1 - 0.4, by0, 2.0, bx1, by1, 2.3, { wall: sm([200, 196, 188]), top: sm([206, 202, 194]) });
    sc.box(bx0, (by0 + by1) / 2 - 0.5, 2.3, bx1, (by0 + by1) / 2 + 0.5, 2.5, { wall: sm([230, 200, 60]), top: sm([150, 156, 160]) });
    off(3, 38, 18, 45.5, 2);
    for (const y of [4, 9, 14]) sc.cylinder(42, y, 0, 4.5, 1.6, sm([236, 236, 230]), sm([200, 200, 196]));
    pipeX(sc, 18, 20, 28, 0.8, 0.4, pm);
    pipeY(sc, 19, 10.5, 20, 0.8, 0.4, pm);
    pipeX(sc, 38, 42, 9, 0.6, 0.3, pm);
    carAt(sc, rng, 24, 41, 0); carAt(sc, rng, 30, 41, 2);
  } else {
    clarifier(sc, 11, 11, 8.5, true);
    clarifier(sc, 11, 31, 8.5, false);
    // Filter beds.
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
      const x0 = 22 + i * 7.6, y0 = 3 + j * 8;
      sc.box(x0, y0, 0, x0 + 7, y0 + 7.4, 1.8, { wall: concrete([196, 192, 184], 1), top: sm([204, 200, 192]) });
      sc.flat(x0 + 0.4, y0 + 0.4, x0 + 6.6, y0 + 7, 1.82, j === 0 && i === 1 ? dirtM(SAND) : clarWater);
    }
    // Egg-shaped digesters with a catwalk.
    for (const x of [27, 37]) {
      sc.cylinder(x, 26, 0, 1.6, 2.8, concrete([190, 186, 178], 1));
      sc.ellipsoid(x, 26, 7.2, 3.4, 3.4, 6.2, (ctx, out) => set(out, [196, 200, 206], (Math.floor((ctx.s + Math.PI) / (Math.PI / 8)) % 2 ? 0.96 : 1.03)));
      sc.cylinder(x, 26, 13.2, 0.9, 1, sm([150, 154, 160]), sm([120, 124, 130]));
    }
    sc.box(27, 25.5, 13.4, 37, 26.5, 13.7, { wall: sm([230, 200, 60]), top: sm([150, 156, 160]) });
    lattice(sc, 44, 26, 13.4, 1.6, 1.2, [230, 200, 60]);
    off(22, 35, 40, 45.5, 2);
    pipeX(sc, 19.5, 22, 7, 0.8, 0.4, pm);
    pipeX(sc, 19.5, 24, 26, 0.8, 0.4, pm);
    carAt(sc, rng, 44, 40, 1);
  }
  fence(sc, [[0.7, 0.7], [S - 0.7, 0.7], [S - 0.7, S - 2.2], [0.7, S - 2.2], [0.7, 0.7]], 2, [160, 164, 168], 4);
}

function desalination(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const mx = (x: number): number => (k ? S - x : x);
  const bx = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mats: { wall: Material; top?: Material; front?: Material }): void => {
    sc.box(Math.min(mx(x0), mx(x1)), y0, z0, Math.max(mx(x0), mx(x1)), y1, z1, mats);
  };
  sc.ground(0, 0, S, S, layered(paving([182, 180, 172], 2.5), [
    { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
    { p: inRect(0, 0, S, 4.2), m: waterM([56, 112, 150]) },
  ]));
  sc.box(0.3, 4, 0, S - 0.3, 4.6, 0.6, { wall: concrete([170, 166, 158], 1), top: sm([200, 196, 188]) });
  // Intake structure on the water side.
  bx(20, 1.2, 0, 27, 6, 3.4, { wall: concrete([186, 182, 174], 1.7), top: sm([160, 160, 156]) });
  // Membrane hall.
  const hallC: RGB = [226, 230, 234];
  const hallM = banded(corrugated(hallC), [[6.2, 7.2, sm([50, 110, 170])]]);
  bx(3, 7.5, 0, 30, 22, 9, { wall: hallM });
  sc.gable(Math.min(mx(3), mx(30)), 7.5, Math.max(mx(3), mx(30)), 22, 9, 1.4, true, metalRoof([170, 176, 182]), hallM, 0.3);
  for (let x = 6; x < 29; x += 5) sc.box(Math.min(mx(x), mx(x + 2)), 10, 10.1, Math.max(mx(x), mx(x + 2)), 12, 11, { wall: sm([180, 184, 188]), top: sm([150, 154, 158]) });
  // Product and brine tanks.
  sc.cylinder(mx(39), 12, 0, 9, 6.8, sm([236, 236, 230], 0.03), sm([200, 202, 204]));
  sc.ellipsoid(mx(39), 12, 9, 6.7, 6.7, 1.4, sm([210, 212, 214]));
  for (const x of [26, 34]) { sc.cylinder(mx(x), 38, 0, 7, 3.6, sm([90, 140, 196], 0.03), sm([150, 156, 162])); sc.ellipsoid(mx(x), 38, 7, 3.55, 3.55, 0.8, sm([150, 156, 162])); }
  // Evaporator / pressure columns with a platform.
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) sc.cylinder(mx(4.5 + i * 3.2), 29 + j * 3.6, 0, 13 + (i % 2), 1.2, sm([206, 208, 212]), sm([170, 172, 176]));
  bx(3, 27.3, 8, 16, 35, 8.3, { wall: sm([230, 200, 60]), top: sm([150, 156, 160]) });
  // Pipe rack.
  for (let x = 4; x <= 46; x += 6) post(sc, mx(x), 24.8, 0, 4, 0.3, sm(STEEL));
  bx(3, 24, 4, 47, 25.6, 4.25, { wall: sm(STEEL), top: sm([120, 126, 130]) });
  const cols: RGB[] = [PIPE_BLUE, [60, 150, 100], [200, 200, 196], [70, 170, 200]];
  cols.forEach((c, i) => pipeX(sc, Math.min(mx(3), mx(47)), Math.max(mx(3), mx(47)), 24.3 + i * 0.4, 4.45, 0.18, sm(c)));
  pipeY(sc, mx(23.5), 6, 24, 0.7, 0.45, sm(PIPE_BLUE));
  pipeY(sc, mx(39), 18.8, 24, 3.4, 0.35, sm(PIPE_BLUE));
  // Office and parking.
  const ow = windows(concrete([216, 214, 206], FLOOR), standardWindows(rng, 2, { glass: [70, 110, 140], frame: WHITE, door: [40, 70, 120] }));
  bx(3, 37, 0, 18, 45.5, 2 * FLOOR + 0.4, { wall: ow });
  flatTop(sc, rng, Math.min(mx(3), mx(18)), 37, Math.max(mx(3), mx(18)), 45.5, 2 * FLOOR + 0.4, sm([216, 214, 206]), 2);
  carAt(sc, rng, mx(42), 41, 1); carAt(sc, rng, mx(45), 41, 3);
  sc.box(Math.min(mx(40), mx(46)), 28, 0, Math.max(mx(40), mx(46)), 33, 2.4, { wall: corrugated([150, 154, 150]), top: sm([120, 124, 120]) });
}

// ======================================================================= GARBAGE

function stack(sc: Scene, x: number, y: number, h: number, r: number, banded: boolean, base: RGB = [186, 180, 170]): void {
  const m: Material = banded
    ? (ctx, out) => set(out, ctx.t > h * 0.75 && Math.floor((ctx.t - h * 0.75) / 2.2) % 2 === 0 ? [204, 60, 50] : base, 1 + (grain(ctx) - 0.5) * 0.05)
    : solid(base, 0.06);
  sc.cylinder(x, y, 0, h, r, m, sm([40, 40, 40]));
  sc.cylinder(x, y, h - 0.6, 0.6, r + 0.25, sm([90, 90, 92]));
  sc.cylinder(x, y, 0, 1.2, r + 0.6, concrete([180, 176, 168], 1.2));
}

function incinerator(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  sc.ground(0, 0, S, S, layered(paving([172, 170, 164], 2.5), [
    { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
    { p: inRect(19, 24, S, S - 1.8), m: asphaltM([], [96, 96, 98]) },
  ]));
  const lower = concrete([190, 186, 178], 2.5);
  const hallBase = k === 0 ? corrugated([118, 132, 126]) : brick([140, 76, 58]);
  const hallM = banded(hallBase, [[0, 4.8, lower]]);
  sc.box(3, 4, 0, 19, 23, 13, { wall: hallM });
  if (k === 0) flatTop(sc, rng, 3, 4, 19, 23, 13, sm([170, 168, 160]), 2);
  else sc.gable(3, 4, 19, 23, 13, 2.6, false, metalRoof([110, 112, 116]), hallM, 0.3);
  const tipM = bayDoors(corrugated([170, 174, 170]), { n: 2, w: 3.6, h: 4.6, c: [200, 160, 40], open: [0], margin: 0.8 });
  sc.box(19, 9, 0, 30.5, 24, 8, { wall: tipM });
  flatTop(sc, rng, 19, 9, 30.5, 24, 8, sm([160, 160, 156]), 1);
  if (k === 0) {
    stack(sc, 9, 8, 34, 1.3, true);
  } else {
    stack(sc, 7.5, 8, 30, 1.1, false, [170, 100, 80]);
    stack(sc, 13, 8, 30, 1.1, false, [170, 100, 80]);
  }
  for (const x of [23, 27.5]) sc.cylinder(x, 4.5, 0, 9, 1.7, sm([206, 208, 210]), sm([170, 172, 174]));
  sc.box(21, 3, 9, 29.5, 6, 9.4, { wall: sm(STEEL), top: sm([120, 124, 128]) });
  pipeX(sc, 15, 23, 6, 7.5, 0.5, sm([150, 154, 158]));
  // Office.
  const ow = windows(stucco([214, 206, 188]), standardWindows(rng, 1, { glass: [70, 90, 110], frame: WHITE, door: [70, 70, 80] }));
  sc.box(3, 24.5, 0, 12, 29.5, 3.6, { wall: ow });
  flatTop(sc, rng, 3, 24.5, 12, 29.5, 3.6, sm([200, 196, 186]), 0);
  garbageTruck(sc, bayX(19, 30.5, 2, 0, 0.8), 26.5, 3);
  sc.box(13.5, 25, 0, 17.5, 29, 1.6, { wall: sm([90, 92, 96]), top: trashM });
}

function wte(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const mx = (x: number): number => (k ? S - x : x);
  const bx = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mats: { wall: Material; top?: Material; front?: Material }): void => {
    sc.box(Math.min(mx(x0), mx(x1)), y0, z0, Math.max(mx(x0), mx(x1)), y1, z1, mats);
  };
  sc.ground(0, 0, S, S, layered(paving([176, 174, 168], 3), [
    { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
    { p: inRect(Math.min(mx(3), mx(22)), 40, Math.max(mx(3), mx(22)), S - 1.8), m: asphaltM([], [96, 96, 98]) },
  ]));
  const c1: RGB = k === 0 ? [60, 140, 130] : [70, 110, 160];
  const c2: RGB = k === 0 ? [140, 190, 100] : [120, 170, 200];
  const clad: Material = (ctx, out) => {
    const col = Math.floor(ctx.s / 1.5);
    const f = Math.min(1, Math.max(0, ctx.t / 24 + (h01(col, 3, 41) - 0.5) * 0.25));
    set(out, mix(c1, c2, f), (ctx.s % 1.5) < 0.08 ? 0.85 : 1 + (grain(ctx) - 0.5) * 0.03);
  };
  bx(4, 6, 0, 26, 30, 24, { wall: banded(clad, [[0, 1.2, concrete([180, 176, 168], 1.2)], [17, 18.6, ribbon(sm([60, 66, 72]), [96, 130, 150], 1.6, 1, 0, 0.98, 1.5, 0.5)], [22.6, 24, sm(scale(c1, 0.8))]]) });
  flatTop(sc, rng, Math.min(mx(4), mx(26)), 6, Math.max(mx(4), mx(26)), 30, 24, sm(scale(c2, 0.9)), 3);
  const turb = banded(corrugated([214, 216, 214]), [[8.5, 10, ribbon(sm([214, 216, 214]), [80, 110, 130], 10, 1, 0, 0.95, 2.2, 0.5)]]);
  bx(26, 11, 0, 40, 28, 12, { wall: turb });
  sc.gable(Math.min(mx(26), mx(40)), 11, Math.max(mx(26), mx(40)), 28, 12, 1.3, false, metalRoof([150, 156, 160]), turb, 0.3);
  stack(sc, mx(34), 5.5, 46, 2, false, [200, 200, 196]);
  sc.cylinder(mx(34), 5.5, 40, 1.4, 2.1, sm(c1));
  // Air-cooled condenser on legs.
  const ax0 = Math.min(mx(27), mx(46)), ax1 = Math.max(mx(27), mx(46));
  for (const x of [27.5, 32, 36.5, 41, 45.5]) for (const y of [31.5, 40.5]) post(sc, mx(x), y, 0, 8, 0.4, sm(STEEL));
  const fans: Material = (ctx, out) => {
    const fx = ((ctx.s - ax0) / ((ax1 - ax0) / 3)) % 1, fy = ((ctx.t - 31) / 5) % 1;
    const d = Math.hypot(fx - 0.5, (fy - 0.5) * 0.6 * 1.27);
    if (d < 0.36) { const a = Math.atan2(fy - 0.5, fx - 0.5); set(out, Math.floor((a + Math.PI) / (Math.PI / 3)) % 2 ? [60, 62, 66] : [96, 98, 102]); return; }
    set(out, [170, 174, 178], 1 + (grain(ctx) - 0.5) * 0.05);
  };
  sc.box(ax0, 31, 8, ax1, 41, 10.6, { wall: (ctx, out) => set(out, (ctx.t / 0.3) % 1 < 0.35 ? [110, 114, 118] : [180, 184, 188]), top: fans });
  pipeX(sc, Math.min(mx(26), mx(30)), Math.max(mx(26), mx(30)), 29, 9.5, 0.7, sm([180, 182, 186]));
  // Tipping hall with trucks.
  const tip = bayDoors(corrugated([190, 194, 190]), { n: 3, w: 3.6, h: 4.6, c: [200, 160, 40], open: [1], margin: 0.8 });
  bx(4, 30, 0, 22, 40, 9, { wall: tip });
  flatTop(sc, rng, Math.min(mx(4), mx(22)), 30, Math.max(mx(4), mx(22)), 40, 9, sm([170, 170, 166]), 0);
  garbageTruck(sc, mx(9), 43.3, 3);
  garbageTruck(sc, mx(17), 44.5, 0, [200, 120, 40]);
  // Transformer yard.
  const ty0 = 41, ty1 = 46;
  for (const x of [30, 35, 40]) {
    sc.box(Math.min(mx(x), mx(x + 3)), ty0 + 0.5, 0, Math.max(mx(x), mx(x + 3)), ty1 - 0.5, 2.6, { wall: (ctx, out) => set(out, (ctx.s % 0.4) < 0.15 ? [100, 104, 108] : [140, 146, 150]), top: sm([130, 134, 138]) });
    post(sc, mx(x + 1.5), (ty0 + ty1) / 2, 2.6, 4, 0.25, sm([200, 120, 60]));
  }
  const fx0 = Math.min(mx(28.5), mx(46.5)), fx1 = Math.max(mx(28.5), mx(46.5));
  fence(sc, [[fx0, ty0], [fx1, ty0], [fx1, ty1], [fx0, ty1], [fx0, ty0]], 2, [160, 164, 168], 3);
}

function bales(sc: Scene, rng: Rng, x0: number, y0: number, nx: number, ny: number, maxH: number, c: RGB): void {
  const s = 1.25;
  const m: Material = (ctx, out) => {
    const strap = (ctx.t % 0.42) < 0.06 || (ctx.s % 0.62) < 0.05;
    const g = grain(ctx, 19);
    set(out, g < 0.12 ? TRASH[Math.floor(g * 997) % TRASH.length] : c, strap ? 0.72 : 0.9 + g * 0.18);
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const h = rng.int(1, maxH);
    sc.box(x0 + i * s, y0 + j * s, 0, x0 + (i + 1) * s - 0.06, y0 + (j + 1) * s - 0.06, h * s, { wall: m, top: m });
  }
}

function binBox(sc: Scene, x0: number, y0: number, x1: number, y1: number, c: RGB, load: RGB): void {
  const fill: Material = (ctx, out) => { const g = grain(ctx, 23); set(out, load, 0.8 + g * 0.35); };
  sc.box(x0, y0, 0, x1, y1, 1.9, { wall: (ctx, out) => set(out, c, (ctx.s % 0.9) < 0.12 ? 0.85 : 1 + (grain(ctx) - 0.5) * 0.04), top: fill });
}

function frontLoader(sc: Scene, x: number, y: number, dir: number): void {
  const Y: RGB = [232, 176, 40];
  vehicle(sc, x, y, dir, [
    [-1.8, 1.0, -0.95, 0.95, 0.3, 1.6, sm(Y)],
    [-1.4, -0.1, -0.8, 0.8, 1.6, 2.8, sm([60, 74, 86]), sm(Y)],
    [-1.6, 1.2, -1.1, -0.85, 0, 1.0, sm([40, 40, 42])], [-1.6, 1.2, 0.85, 1.1, 0, 1.0, sm([40, 40, 42])],
    [1.5, 2.2, -1.2, 1.2, 0.1, 1.0, sm(scale(Y, 0.85))],
  ]);
}

function recycling(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const k = v % 2;
  const mx = (x: number): number => (k ? S - x : x);
  const xs = (a: number, b: number): [number, number] => [Math.min(mx(a), mx(b)), Math.max(mx(a), mx(b))];
  sc.ground(0, 0, S, S, layered(paving([180, 178, 170], 2.5), [
    { p: inRect(0, S - 1.8, S, S), m: sidewalkM },
  ]));
  const hallC: RGB = k === 0 ? [70, 132, 92] : [60, 110, 160];
  const hallM = banded(bayDoors(corrugated(hallC), { n: 2, w: 4, h: 5, c: [220, 220, 214], open: [0, 1], margin: 1.5 }), [[6.2, 6.5, sm(WHITE)]]);
  const [hx0, hx1] = xs(2, 20);
  sc.box(hx0, 3, 0, hx1, 17.5, 8.5, { wall: hallM });
  sc.gable(hx0, 3, hx1, 17.5, 8.5, 1.4, true, metalRoof([170, 176, 180]), corrugated(hallC), 0.3);
  sc.box(hx0 + 3, 17.5, 6.7, hx1 - 3, 17.8, 8.1, { wall: sm(WHITE), front: signMat(WHITE, hallC, rng.int(0, 9999), 6.7, 8.1, false) });
  // Inclined conveyor into the hall.
  const [cx0, cx1] = xs(16.5, 18);
  const belt: Material = (ctx, out) => set(out, (ctx.t % 0.6) < 0.12 ? [60, 60, 62] : [96, 96, 100]);
  sc.poly([[cx0, 25, 1.0], [cx1, 25, 1.0], [cx1, 17.6, 6.2], [cx0, 17.6, 6.2]], belt, 'roof', undefined, [0, 1, 1]);
  for (const y of [19.5, 22.5]) post(sc, (cx0 + cx1) / 2, y, 0, 1 + ((25 - y) / 7.4) * 5.2, 0.25, sm(STEEL));
  sc.box(cx0 - 0.8, 24.5, 0, cx1 + 0.8, 27, 1.8, { wall: sm([90, 96, 104]), top: trashM });
  // Sorted bales.
  const baleC: RGB[] = [[90, 120, 180], [170, 130, 90], [196, 200, 206], [80, 150, 90], [230, 228, 220]];
  const [bx0] = xs(22, 30.5);
  if (k === 0) {
    bales(sc, rng, mx(22), 3, 3, 3, 3, baleC[0]); bales(sc, rng, mx(26.2), 3, 3, 3, 2, baleC[1]);
    bales(sc, rng, mx(22), 8, 3, 3, 2, baleC[2]); bales(sc, rng, mx(26.2), 8, 3, 3, 3, baleC[3]);
    bales(sc, rng, mx(22), 13, 3, 2, 2, baleC[4]);
  } else {
    bales(sc, rng, bx0, 3, 3, 3, 3, baleC[0]); bales(sc, rng, bx0 + 4.4, 3, 3, 3, 2, baleC[1]);
    // Bunkers with loose heaps.
    const heaps: RGB[] = [[90, 160, 100], [170, 172, 176], [232, 228, 214]];
    heaps.forEach((c, i) => {
      const y0 = 8 + i * 3.4;
      sc.box(bx0, y0, 0, bx0 + 8.6, y0 + 0.3, 2, { wall: concrete([186, 182, 174], 1) });
      sc.ellipsoid(bx0 + 4.3, y0 + 1.8, 0, 3.6, 1.4, 1.6, (ctx, out) => { const g = grain(ctx, 31 + i); set(out, c, 0.8 + g * 0.35); });
    });
  }
  // Roll-off bins for drop-off.
  const binC: [RGB, RGB][] = [[[40, 90, 170], [230, 230, 222]], [[50, 140, 70], [90, 170, 110]], [[230, 180, 40], [196, 196, 200]], [[120, 120, 126], [160, 120, 80]]];
  binC.forEach(([c, l], i) => {
    const [x0, x1] = xs(2 + i * 4.3, 5.8 + i * 4.3);
    binBox(sc, x0, 20.5, x1, 26.5, c, l);
  });
  frontLoader(sc, mx(24), 21.5, k === 0 ? 2 : 0);
  garbageTruck(sc, mx(26), 27.8, k === 0 ? 0 : 2, [60, 120, 170]);
}

// ======================================================================= REGISTRY

type Builder = (sc: Scene, rng: Rng, v: number) => void;
const KINDS: [string, number, number, Builder][] = [
  ['police', 2, 3, policeStation],
  ['police-hq', 3, 2, policeHQ],
  ['jail', 3, 2, jail],
  ['fire', 2, 3, fireStation],
  ['fire-hq', 3, 2, fireHQ],
  ['clinic', 1, 3, clinic],
  ['hospital', 3, 2, hospital],
  ['school', 2, 3, schoolHouse],
  ['high-school', 3, 2, highSchool],
  ['college', 4, 2, college],
  ['library', 2, 2, library],
  ['museum', 3, 2, museum],
  ['park-small', 1, 4, parkSmall],
  ['plaza', 1, 3, plaza],
  ['playground', 1, 3, playground],
  ['park-large', 3, 2, parkLarge],
  ['ballfield', 2, 2, ballfield],
  ['marina', 3, 2, marina],
  ['zoo', 4, 2, zoo],
  ['stadium', 4, 2, stadium],
  ['water-pump', 1, 2, waterPump],
  ['water-tower', 1, 3, waterTower],
  ['water-treatment', 3, 2, waterTreatment],
  ['desalination', 3, 2, desalination],
  ['incinerator', 2, 2, incinerator],
  ['wte', 3, 2, wte],
  ['recycling', 2, 2, recycling],
  // Landfill: the variant index is the fill level (0 empty pit .. 3 capped mound).
  ['landfill', 3, 4, landfill],
];

export const SERVICE_GENERATORS: BuildingGenerator[] = KINDS.map(([kind, size, variants, fn]) => ({
  kind,
  sizes: [size],
  variants,
  build: (sc, rng, _size, v) => fn(sc, rng, v),
}));
