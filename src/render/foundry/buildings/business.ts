/**
 * Phase 4 "business deal" buildings:
 *  - casino (3x3): neon-trimmed resort casino with a hotel tower or a domed hall, marquee pylon,
 *    porte-cochere with taxis and limos, fountain, palms and parking.
 *  - federal-prison (4x4): double razor-wire fences, guard towers, cell blocks (campus or
 *    telephone-pole plan), admin block, sally port, exercise yard, staff lot and a prison bus.
 *  - toxic-dump (4x4): lined containment cells of sickly liquid, barrel yards, treatment shed,
 *    tanks, monitoring wells, decontamination pad, tanker trucks and a warning-signed fence.
 *  - missile-range (4x4): launch pads with a rocket on a gantry, blockhouse, radar dishes,
 *    radome, control tower, hangars, runway and olive vehicles (variant 1: missile transporter).
 *  - mega-mall (4x4): anchor stores, glass-roofed concourse, food-court canopy and a sea of
 *    parking (variant 1: L-shaped plan with a multi-level garage).
 * All coordinates are meters in the footprint-local frame (x, y in [0, S], z up, front = +y).
 * Signs only ever use pseudo-lettering (glyph blocks) or abstract symbols, never real text.
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix, scale } from '../color';
import {
  concrete, curtainWall, foliage, gravelRoof, lawn, metalRoof, paving, pool, set, solid, stucco, windows,
} from '../materials';
import type { Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, parapet, roofClutter, smallTree, standardWindows } from './kit';

// ------------------------------------------------------------------ small utils

const INV32 = 1 / 4294967296;
const fr = (x: number): number => x - Math.floor(x);
const h01 = (a: number, b: number, seed: number): number => hash2(a, b, seed) * INV32;
const grain = (ctx: ShadeCtx, seed = 0): number => h01(ctx.px, ctx.py, seed + ctx.info.seed);
const glow = (out: ShadeOut, c: RGB, k = 1): void => { out.er = c[0] * k; out.eg = c[1] * k; out.eb = c[2] * k; };
/** Roughly one output pixel, in meters on a wall or flat, at this resolution. */
const pxm = (ctx: ShadeCtx, k = 1): number => (0.45 * k) / ctx.res;
const TAU = Math.PI * 2;

type Pt = [number, number];
type Pred = (x: number, y: number) => boolean;

// ------------------------------------------------------------------ palette

const WHITE: RGB = [238, 238, 232];
const BULB: RGB = [255, 250, 222];
const DARK: RGB = [52, 54, 58];
const STEEL: RGB = [128, 134, 140];
const ASPHALT: RGB = [84, 86, 90];
const SIDEWALK: RGB = [198, 194, 184];
const CONC: RGB = [186, 182, 174];
const GOLD: RGB = [226, 182, 70];
const WARM: RGB = [255, 214, 150];
const YEL: RGB = [236, 188, 32];
const NAVY: RGB = [30, 48, 104];
const RED_L: RGB = [230, 40, 36];
const GLASS: RGB = [70, 100, 124];
const ORANGE: RGB = [232, 118, 34];
const OLIVE: RGB = [94, 102, 60];
const CAMO: RGB[] = [[96, 104, 62], [124, 116, 76], [62, 70, 44], [150, 136, 96]];
const TAXI: RGB = [240, 192, 28];
const SKIN: RGB[] = [[232, 196, 160], [200, 152, 112], [138, 90, 58], [176, 120, 80]];
const FLOWERS: RGB[] = [[220, 60, 70], [240, 200, 60], [236, 236, 240], [200, 90, 180], [250, 140, 60]];
const SIGN_BG: RGB[] = [[204, 44, 40], [32, 92, 176], [36, 140, 72], [232, 160, 24], [124, 44, 140], [20, 140, 150], [236, 236, 230], [40, 40, 44]];

const sm = (c: RGB, sp = 0.05): Material => solid(c, sp);
const grassM = (rng: Rng, c: RGB = [104, 150, 60]): Material => lawn(jitter(c, 0.1, rng.next()));
const lum = (c: RGB): number => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
const inkFor = (bg: RGB): RGB => (lum(bg) > 150 ? [34, 34, 38] : [252, 248, 236]);

/** Full-bright neon pixel (lit by day, glowing at night). */
function neonOut(out: ShadeOut, c: RGB): void {
  set(out, c);
  glow(out, c);
  out.unlit = true;
}
const neon = (c: RGB): Material => (ctx, out) => neonOut(out, c);
const lampMat: Material = (ctx, out) => neonOut(out, [252, 246, 218]);
const redLight: Material = (ctx, out) => neonOut(out, RED_L);

// ------------------------------------------------------------------ ground decals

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
const anyOf = (...ps: Pred[]): Pred => (x, y) => ps.some((p) => p(x, y));

/** Blotchy darkening (oil, soot, chemical stains) on flats. */
function stain(s: number, t: number, dens: number, seed: number): number {
  const cs = 3.5;
  const gx = Math.floor(s / cs), gy = Math.floor(t / cs);
  const h = hash2(gx, gy, seed + 91);
  if ((h & 1023) / 1024 >= dens) return 1;
  const cx = (gx + 0.3 + (((h >>> 10) & 255) / 255) * 0.4) * cs;
  const cy = (gy + 0.3 + (((h >>> 18) & 255) / 255) * 0.4) * cs;
  const rr = 0.6 + (((h >>> 26) & 63) / 63) * 1.1;
  const d2 = ((s - cx) ** 2 + ((t - cy) * 1.3) ** 2) / (rr * rr);
  return d2 < 1 ? 0.78 + d2 * 0.2 : 1;
}

function asphaltBase(base: RGB = ASPHALT, dens = 0.25): Material {
  return (ctx, out) => set(out, base, (0.96 + h01(Math.floor(ctx.s / 5), Math.floor(ctx.t / 5), 3) * 0.08) * stain(ctx.s, ctx.t, dens, 7) * (1 + (grain(ctx, 9) - 0.5) * 0.08));
}

/** Parking stall rows (lines painted on asphalt). alongX: stalls side by side along x. */
interface Stalls { x0: number; y0: number; x1: number; y1: number; w: number; alongX: boolean }
function lotM(rows: Stalls[] = [], base: RGB = ASPHALT, line: RGB = [226, 226, 214]): Material {
  const asph = asphaltBase(base);
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    for (const r of rows) {
      if (x < r.x0 - 0.15 || x > r.x1 + 0.15 || y < r.y0 - 0.15 || y > r.y1 + 0.15) continue;
      const u = r.alongX ? x - r.x0 : y - r.y0;
      const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
      const k = Math.round(u / r.w) * r.w;
      if (k >= -0.01 && k <= lim + 0.01 && Math.abs(u - k) < Math.max(0.1, pxm(ctx) * 0.35)) { set(out, line); return; }
    }
    asph(ctx, out);
  };
}

const dirtM = (c: RGB, dens = 0.2): Material => (ctx, out) => {
  const g = grain(ctx, 5);
  set(out, c, (0.9 + g * 0.18 + (h01(Math.floor(ctx.s / 1.3), Math.floor(ctx.t / 1.3), 17) > 0.8 ? -0.07 : 0)) * stain(ctx.s, ctx.t, dens, 19));
};
const gravelM = (c: RGB): Material => (ctx, out) => {
  const r = grain(ctx, 4);
  set(out, c, (r > 0.9 ? 1.14 : r < 0.12 ? 0.84 : 0.95 + r * 0.1) * (0.94 + h01(Math.floor(ctx.s / 3), Math.floor(ctx.t / 3), 8) * 0.12));
};
/** Concrete slab paving with joints and stains. */
function slabM(c: RGB, joint = 4, dens = 0.15): Material {
  return (ctx, out) => {
    let k = (1 + (grain(ctx, 2) - 0.5) * 0.07) * (0.96 + h01(Math.floor(ctx.s / joint), Math.floor(ctx.t / joint), 5) * 0.08);
    const jw = 0.35 / ctx.res;
    if (fr(ctx.s / joint) * joint < jw || fr(ctx.t / joint) * joint < jw) k *= 0.88;
    set(out, c, k * stain(ctx.s, ctx.t, dens, 13));
  };
}
const sidewalkM = paving(SIDEWALK, 1.2);
/** Diagonal yellow/black hazard stripes (works on walls and flats). */
const hazardM = (w = 0.45, a: RGB = YEL, b: RGB = [34, 34, 36]): Material => (ctx, out) => set(out, fr((ctx.s + ctx.t) / (2 * w)) < 0.5 ? a : b);
/** Painted crosswalk/stripe band: alternating light bars along x. */
const zebraM = (base: Material, alongX: boolean, w = 0.6): Material => (ctx, out) => {
  if (fr((alongX ? ctx.s : ctx.t) / (2 * w)) < 0.5) { set(out, [228, 228, 218]); return; }
  base(ctx, out);
};

// ------------------------------------------------------------------ wall materials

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

/** Narrow vertical cell slits on concrete. */
function slits(base: Material, floorH: number, pitch = 1.8, z0 = 0.8): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const tf = ((t % floorH) + floorH) % floorH;
    const ls = ctx.s % pitch;
    const hw = Math.max(0.16, pxm(ctx) * 0.5);
    if (t > 0 && tf > 0.9 && tf < 2.3 && Math.abs(ls - pitch / 2) < hw && ctx.s > 1 && ctx.s < ctx.info.len - 1) {
      set(out, (ctx.t * 4) % 1 < 0.3 ? [90, 92, 96] : [40, 46, 54]);
      if (h01(Math.floor(ctx.s / pitch), Math.floor(t / floorH), ctx.info.seed) < 0.4) glow(out, WARM, 0.6);
      return;
    }
    base(ctx, out);
  };
}

/** Doors painted on a wall: list of [s-center, width, height, color]; 'open' color null = dark interior. */
function doorsM(base: Material, sides: string[], list: [number, number, number, RGB | null][]): Material {
  return (ctx, out) => {
    if (sides.includes(ctx.info.side)) {
      for (const [c, w, h, col] of list) {
        const ls = Math.abs(ctx.s - c);
        if (ls < w / 2 + 0.2 && ctx.t < h + 0.2) {
          if (ls > w / 2 || ctx.t > h) { set(out, [80, 82, 86]); return; }
          if (!col) { set(out, [34, 34, 36], 0.7 + (ctx.t / h) * 0.4); glow(out, WARM, 0.3); return; }
          set(out, col, (ctx.t / 0.36) % 1 < 0.16 ? 0.84 : 1);
          return;
        }
      }
    }
    base(ctx, out);
  };
}

/** Pseudo-glyph (3x5 cells): lettering-like strokes, never real text. */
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

/** Sign board face with a border and centered pseudo-lettering (any wall face). */
function signMat(bg: RGB, fg: RGB, seed: number, z0: number, z1: number, lit = true, border?: RGB): Material {
  const h = z1 - z0;
  const brd = border ?? scale(bg, 0.65);
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0;
    const bw = Math.min(0.14, Math.min(h, len) * 0.09);
    if (lt < bw || lt > h - bw || ctx.s < bw || ctx.s > len - bw) { set(out, brd); return; }
    const cell = (h * 0.56) / 5, adv = cell * 4;
    const n = Math.max(1, Math.floor((len - h * 0.4) / adv));
    if (glyphText(ctx.s - (len - (n * adv - cell)) / 2, lt - h * 0.22, cell, n, seed)) { set(out, fg); if (lit) { glow(out, fg); out.unlit = true; } return; }
    set(out, bg, 1 + (grain(ctx) - 0.5) * 0.04);
    if (lit) glow(out, bg, 0.35);
  };
}

/** Chain-link mesh: see-through diagonal wires (pixel space). */
function meshMat(c: RGB, gap = 3): Material {
  return (ctx, out) => {
    const a = (ctx.px + ctx.py) % gap, b = (ctx.px - ctx.py + 30000) % gap;
    if (a !== 0 && b !== 0) { out.a = 0; return; }
    set(out, c);
  };
}

/** Razor-wire loops: bright helical strokes and barbs, transparent between. */
const razorM: Material = (ctx, out) => {
  const f = fr(ctx.s / 0.6 + ctx.t * 0.22);
  if (f < Math.min(0.45, pxm(ctx) / 0.6 * 0.7) || (ctx.px * 7 + ctx.py * 3) % 13 === 0) { set(out, [206, 210, 214], 0.9 + grain(ctx) * 0.2); return; }
  out.a = 0;
};

/** Open steel lattice for faces spanning z0..z1 (holes transparent). */
function truss(c: RGB, z0: number, z1: number): Material {
  const hgt = z1 - z0;
  return (ctx, out) => {
    const bar = Math.max(0.16, 0.55 / ctx.res);
    const t = ctx.t - z0, s = ctx.s;
    if (t < bar || t > hgt - bar) { set(out, c); return; }
    const f = fr(s / hgt) * hgt;
    if (f < bar || Math.abs(f - t) < bar * 0.8 || Math.abs(hgt - f - t) < bar * 0.6) { set(out, c, 0.9); return; }
    out.a = 0;
  };
}

/** Railing between z0 and z0 + h: top and mid rails plus posts (transparent between). */
function railM(c: RGB, z0: number, h: number, postEvery = 1.2): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const bar = Math.max(0.07, 0.42 / ctx.res);
    if (t < 0 || t > h - bar || Math.abs(t - h * 0.45) < bar * 0.5 || fr(ctx.s / postEvery) * postEvery < bar) { set(out, c); return; }
    out.a = 0;
  };
}

/** Abstract hazard symbol: three blades around a dot on a yellow plate (no text). */
function hazardSignM(z0: number, z1: number, bg: RGB = YEL): Material {
  return (ctx, out) => {
    const len = ctx.info.len, h = z1 - z0;
    const u = ctx.s - len / 2, w = ctx.t - (z0 + z1) / 2;
    const bw = Math.max(0.05, Math.min(len, h) * 0.07);
    if (Math.abs(u) > len / 2 - bw || Math.abs(w) > h / 2 - bw) { set(out, [30, 30, 32]); return; }
    const r = (Math.min(len, h) / 2 - bw) * 0.9;
    const d = Math.hypot(u, w) / r, a = Math.atan2(w, u);
    const blade = d > 0.3 && d < 0.95 && fr((a + Math.PI / 2 + Math.PI / 6) / (TAU / 3)) < 0.5;
    if (blade || d < 0.18) { set(out, [24, 24, 26]); return; }
    set(out, bg, 0.96 + grain(ctx) * 0.08);
    glow(out, bg, 0.3);
  };
}

/** Military camouflage blotches (volumetric so boxes share the pattern). */
function camoM(cols: RGB[] = CAMO): Material {
  return (ctx, out) => {
    const p = ctx.pos;
    const x = p[0] * 16, y = p[1] * 16, z = p[2] * 16;
    const a = h01(Math.floor(x / 1.1 + z * 0.35), Math.floor(y / 1.1 - z * 0.3), 61);
    const b = h01(Math.floor(x / 0.7 - z * 0.2), Math.floor(y / 0.7 + z / 0.7), 62);
    set(out, a < 0.4 ? cols[0] : a < 0.68 ? cols[1] : b < 0.55 ? cols[2] : cols[3], 0.95 + grain(ctx) * 0.08);
  };
}

/** Ribbed metal cladding with an optional plinth and grime toward the bottom. */
function cladding(c: RGB, plinth = 0, grime = 0): Material {
  return (ctx, out) => {
    if (ctx.t < plinth) { set(out, [158, 154, 146], 0.95 + grain(ctx) * 0.08); return; }
    const f = fr(ctx.s / (1.5 / ctx.res));
    let k = f < 0.34 ? 0.86 : f < 0.67 ? 1 : 1.06;
    if (grime > 0) k *= 1 - grime * Math.max(0, 1 - ctx.t / 3) * (0.6 + h01(Math.floor(ctx.s / 0.8), 3, 5) * 0.4);
    set(out, c, k * (1 + (grain(ctx) - 0.5) * 0.05));
  };
}

// ------------------------------------------------------------------ geometry helpers

function post(sc: Scene, x: number, y: number, z0: number, z1: number, w: number, m: Material): void {
  sc.box(x - w / 2, y - w / 2, z0, x + w / 2, y + w / 2, z1, { wall: m, top: m });
}

/** Mark the most recently added n faces as visible from both sides. */
function twoSided(sc: Scene, n: number): void {
  for (let i = sc.faces.length - n; i < sc.faces.length; i++) sc.faces[i].twoSided = true;
}

/** Two-sided wall (visible from both sides), for fences, glass and cut-out signs. */
function wall2(sc: Scene, ax: number, ay: number, bx: number, by: number, z0: number, z1: number, m: Material): void {
  sc.wall(ax, ay, bx, by, z0, z1, -(by - ay), bx - ax, m, 'side');
  sc.wall(ax, ay, bx, by, z0, z1, by - ay, -(bx - ax), m, 'side');
}

/** Extruded convex polygon (any orientation in plan). */
function prism(sc: Scene, pts: Pt[], z0: number, z1: number, wall: Material, top?: Material | null): void {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    let nx = ey, ny = -ex;
    if (nx * ((a[0] + b[0]) / 2 - cx) + ny * ((a[1] + b[1]) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    sc.wall(a[0], a[1], b[0], b[1], z0, z1, nx, ny, wall, 'side');
  }
  if (top) sc.poly(pts.map((p) => [p[0], p[1], z1] as Vec3), top, 'roof');
}

/** Regular n-gon around (cx, cy). */
function ngon(cx: number, cy: number, r: number, n: number, rot = Math.PI / n): Pt[] {
  return Array.from({ length: n }, (_, i) => [cx + Math.cos(rot + (i / n) * TAU) * r, cy + Math.sin(rot + (i / n) * TAU) * r] as Pt);
}

/** Truncated pyramid (berm, mound, plinth): base rect at z0, top rect inset by `ins` at z1. sides: which of [back,right,front,left] to draw. */
function frustum(sc: Scene, x0: number, y0: number, x1: number, y1: number, z0: number, ins: number, z1: number, side: Material, top?: Material, sides = [true, true, true, true]): void {
  const a: Vec3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]];
  const b: Vec3[] = [[x0 + ins, y0 + ins, z1], [x1 - ins, y0 + ins, z1], [x1 - ins, y1 - ins, z1], [x0 + ins, y1 - ins, z1]];
  const outs: Vec3[] = [[0, -1, 1], [1, 0, 1], [0, 1, 1], [-1, 0, 1]];
  for (let i = 0; i < 4; i++) {
    if (!sides[i]) continue;
    const j = (i + 1) % 4;
    const len = Math.hypot(a[j][0] - a[i][0], a[j][1] - a[i][1]);
    const sl = Math.hypot(ins, z1 - z0);
    const o: Vec3 = ins >= 0 ? outs[i] : [-outs[i][0], -outs[i][1], 1];
    sc.poly([a[i], a[j], b[j], b[i]], side, 'roof', [[0, 0], [len, 0], [len - ins, sl], [ins, sl]], o);
  }
  if (top) sc.flat(x0 + ins, y0 + ins, x1 - ins, y1 - ins, z1, top);
}

/** A box between two points (any horizontal direction, may slope); w wide, h tall. */
function beam(sc: Scene, a: Vec3, b: Vec3, w: number, h: number, side: Material, top: Material = side): void {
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

/** Thin rod between two 3D points (cables, stays, struts, pipes). */
function rod(sc: Scene, a: Vec3, b: Vec3, w: number, m: Material): void {
  beam(sc, [a[0], a[1], a[2] - w / 2], [b[0], b[1], b[2] - w / 2], w, w, m, m);
}

/** Horizontal (optionally tapered) cylinder; axis along x (alongX) or y. r1 = radius at a1. */
function hcyl(sc: Scene, alongX: boolean, a0: number, a1: number, c: number, cz: number, r: number, m: Material, endM: Material | null = m, n = 10, r1 = r): void {
  const L = a1 - a0;
  const P = (a: number, ang: number, rr: number): Vec3 => {
    const q = c + Math.cos(ang) * rr, z = cz + Math.sin(ang) * rr;
    return alongX ? [a, q, z] : [q, a, z];
  };
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * TAU, t1 = ((i + 1) / n) * TAU, tm = (t0 + t1) / 2;
    if (Math.sin(tm) < -0.75) continue;
    const o: Vec3 = alongX ? [0, Math.cos(tm), Math.sin(tm)] : [Math.cos(tm), 0, Math.sin(tm)];
    const z0 = cz + Math.sin(t0) * r, z1 = cz + Math.sin(t1) * r;
    sc.poly([P(a0, t0, r), P(a1, t0, r1), P(a1, t1, r1), P(a0, t1, r)], m, 'side', [[0, z0], [L, z0], [L, z1], [0, z1]], o);
  }
  if (!endM) return;
  for (const [a, sg, rr] of [[a0, -1, r], [a1, 1, r1]] as [number, number, number][]) {
    if (rr < 0.02) continue;
    const pts: Vec3[] = [];
    const st: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * TAU;
      pts.push(P(a, ang, rr));
      st.push([Math.cos(ang) * rr + rr, cz + Math.sin(ang) * rr]);
    }
    sc.poly(pts, endM, 'side', st, alongX ? [sg, 0, 0] : [0, sg, 0]);
  }
}

/** Open lattice box (truss) visible from all sides. */
function trussBox(sc: Scene, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: RGB, top?: Material): void {
  const m = truss(c, z0, z1);
  wall2(sc, x0, y0, x1, y0, z0, z1, m);
  wall2(sc, x0, y1, x1, y1, z0, z1, m);
  wall2(sc, x0, y0, x0, y1, z0, z1, m);
  wall2(sc, x1, y0, x1, y1, z0, z1, m);
  if (top) sc.flat(x0, y0, x1, y1, z1, top, 'roof');
}

/** Barrel (arched) roof; the arch spans y if alongX (axis along x). */
function barrelRoof(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, rise: number, roofM: Material, end: Material, alongX = true, segs = 9, over = 0.3): void {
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

/** Gravel roof inside a parapet with optional rooftop units. */
function flatTop(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallM: Material, units = 0, roofC?: RGB): void {
  sc.flat(x0, y0, x1, y1, z + 0.02, gravelRoof(roofC ?? rng.pick(PAL.flatRoof)), 'roof');
  parapet(sc, x0, y0, x1, y1, z, wallM, 0.6, 0.28);
  if (units > 0 && x1 - x0 > 5 && y1 - y0 > 5) roofClutter(sc, rng, x0 + 0.4, y0 + 0.4, x1 - 0.4, y1 - 0.4, z, units);
}

// ------------------------------------------------------------------ plants and props

/** Tree kept inside the lot. */
function tree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75): void {
  const m = Math.min(4.3, 4.3 * k) + 0.35;
  const S = sc.S;
  smallTree(sc, rng, Math.min(S - m, Math.max(m, x)), Math.min(S - m, Math.max(m, y)), k);
}

function shrub(sc: Scene, rng: Rng, x: number, y: number, r: number, c: RGB = [78, 124, 54]): void {
  sc.ellipsoid(x, y, r * 0.75, r, r, r * 0.8, foliage(jitter(c, 0.2, rng.next()), 3));
}

/** Flower bed: low planter with colored specks. */
function flowerBed(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const a = rng.pick(FLOWERS), b = rng.pick(FLOWERS);
  const fm: Material = (ctx, out) => {
    const g = grain(ctx, 11);
    if (g < 0.5) set(out, g < 0.25 ? a : b, 0.9 + g * 0.3);
    else set(out, [70, 116, 50], 0.85 + g * 0.2);
  };
  sc.box(x0, y0, 0, x1, y1, 0.4, { wall: sm([196, 186, 166]), top: fm });
}

const FROND: RGB[] = [[70, 130, 50], [84, 142, 56], [62, 118, 46], [92, 136, 60]];

/** Palm: ringed, slightly leaning trunk and a crown of drooping fronds. Keep >= 3.4 m from the lot edge. */
function palm(sc: Scene, rng: Rng, x: number, y: number, h = rng.range(7, 9.5)): void {
  const trunk: Material = (ctx, out) => set(out, [152, 124, 88], (fr(ctx.t / 0.42) < 0.28 ? 0.8 : 1) * (0.94 + grain(ctx) * 0.1));
  const lx = rng.range(-0.45, 0.45), ly = rng.range(-0.45, 0.45);
  for (let i = 0; i < 3; i++) sc.cylinder(x + (lx * i) / 3, y + (ly * i) / 3, (h * i) / 3, h / 3 + 0.05, 0.25 - i * 0.03, trunk);
  const tx = x + lx, ty = y + ly, tz = h;
  const c = jitter(rng.pick(FROND), 0.15, rng.next());
  const fa: Material = (ctx, out) => set(out, c, 0.82 + grain(ctx, 3) * 0.3);
  const fb: Material = (ctx, out) => set(out, scale(c, 0.78), 0.85 + grain(ctx, 3) * 0.25);
  const n = 8;
  const L = rng.range(2.3, 2.8);
  const a0 = rng.range(0, Math.PI);
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * TAU + rng.range(-0.15, 0.15);
    const ca = Math.cos(a), sa = Math.sin(a);
    const droop = rng.range(1.0, 1.7);
    const base: Vec3 = [tx, ty, tz + 0.15];
    const mid: Vec3 = [tx + ca * L * 0.5, ty + sa * L * 0.5, tz + 0.55];
    const tip: Vec3 = [tx + ca * L, ty + sa * L, tz + 0.35 - droop];
    const w = 0.45;
    const ml: Vec3 = [mid[0] - sa * w, mid[1] + ca * w, mid[2] - 0.1];
    const mr: Vec3 = [mid[0] + sa * w, mid[1] - ca * w, mid[2] - 0.1];
    for (const tri of [[base, ml, mid], [base, mid, mr], [mid, ml, tip], [mid, tip, mr]] as Vec3[][]) {
      sc.poly(tri, i & 1 ? fa : fb, 'other');
      twoSided(sc, 1);
    }
  }
  sc.ellipsoid(tx, ty, tz, 0.45, 0.45, 0.38, sm([104, 88, 52]));
}

/** Leafless dead tree. */
function deadTree(sc: Scene, rng: Rng, x: number, y: number): void {
  const wood = sm([98, 86, 74], 0.12);
  const h = rng.range(5, 7);
  sc.cylinder(x, y, 0, h, 0.2, wood);
  for (let i = 0; i < 5; i++) {
    const a = rng.range(0, TAU), z = h * rng.range(0.4, 0.92), L = rng.range(1.0, 2.0);
    rod(sc, [x, y, z], [x + Math.cos(a) * L, y + Math.sin(a) * L, z + L * rng.range(0.4, 0.9)], 0.11, wood);
  }
}

function lampPost(sc: Scene, x: number, y: number, h = 4.2, z = 0): void {
  const iron = sm([54, 56, 60]);
  post(sc, x, y, z, z + h, 0.14, iron);
  sc.box(x - 0.22, y - 0.22, z + h, x + 0.22, y + 0.22, z + h + 0.45, { wall: lampMat, top: iron });
}

/** Tall parking-lot light pole with two lamp heads. */
function lotLight(sc: Scene, x: number, y: number, h = 9, alongX = true, z = 0): void {
  const steel = sm([150, 154, 160]);
  post(sc, x, y, z, z + h, 0.22, steel);
  const ax = alongX ? 1.1 : 0, ay = alongX ? 0 : 1.1;
  sc.box(x - ax - 0.08, y - ay - 0.08, z + h - 0.15, x + ax + 0.08, y + ay + 0.08, z + h, { wall: steel });
  for (const sg of [-1, 1]) {
    const hx = x + sg * ax, hy = y + sg * ay;
    sc.box(hx - 0.35, hy - 0.35, z + h - 0.4, hx + 0.35, hy + 0.35, z + h - 0.1, { wall: lampMat, top: steel });
  }
}

/** Floodlight mast (prison yard, launch pad). */
function floodMast(sc: Scene, x: number, y: number, h: number): void {
  const steel = sm([150, 154, 160]);
  post(sc, x, y, 0, h, 0.35, steel);
  sc.box(x - 1.0, y - 0.3, h, x + 1.0, y + 0.3, h + 0.8, { wall: lampMat, top: steel });
}

/** Flagpole with a fictional banner (two bands and a disc emblem). */
function flagpole(sc: Scene, x: number, y: number, h: number, a: RGB, b: RGB): void {
  post(sc, x, y, 0, h, 0.13, sm([214, 214, 218]));
  sc.box(x - 0.18, y - 0.18, h, x + 0.18, y + 0.18, h + 0.3, { wall: sm(GOLD), top: sm(GOLD) });
  const z0 = h - 1.5, z1 = h - 0.15;
  const flag: Material = (ctx, out) => {
    const u = ctx.s - ctx.info.len * 0.5, w = ctx.t - (z0 + z1) / 2;
    if (Math.hypot(u, w) < 0.38) { set(out, GOLD); return; }
    set(out, ctx.t > (z0 + z1) / 2 ? a : b);
  };
  sc.box(x + 0.07, y - 0.04, z0, x + 2.3, y + 0.04, z1, { wall: flag, top: sm(a) });
}

function bench(sc: Scene, x: number, y: number, alongX: boolean): void {
  const wood = sm([150, 108, 66], 0.1);
  const hx = alongX ? 0.85 : 0.25, hy = alongX ? 0.25 : 0.85;
  sc.box(x - hx, y - hy, 0.38, x + hx, y + hy, 0.5, { wall: wood, top: wood });
}

/** Small standing figure; c = clothing color. */
function person(sc: Scene, rng: Rng, x: number, y: number, c: RGB, z = 0): void {
  sc.box(x - 0.22, y - 0.16, z, x + 0.22, y + 0.16, z + 1.45, { wall: sm(c), top: sm(c) });
  sc.ellipsoid(x, y, z + 1.62, 0.17, 0.17, 0.2, sm(rng.pick(SKIN)));
}

/** Circular tiered fountain. */
function fountain(sc: Scene, cx: number, cy: number, r: number, tiers = 2, rimC: RGB = [206, 200, 190]): void {
  const rim = concrete(rimC, 1);
  sc.cylinder(cx, cy, 0, 0.6, r, rim, sm(scale(rimC, 1.03)));
  sc.cylinder(cx, cy, 0, 0.62, r - 0.4, rim, pool());
  sc.cylinder(cx, cy, 0, 1.3, 0.38, rim);
  sc.cylinder(cx, cy, 1.3, 0.25, Math.min(1.5, r * 0.4), rim, pool());
  if (tiers > 1) {
    sc.cylinder(cx, cy, 1.55, 0.9, 0.22, rim);
    sc.cylinder(cx, cy, 2.45, 0.2, 0.7, rim, pool());
  }
  sc.cylinder(cx, cy, 0.5, tiers > 1 ? 3.4 : 2.4, 0.13, sm([226, 240, 248]), sm([244, 250, 252]));
}

/** Chain-link fence along a polyline (see-through) with posts; optional razor coil on top. */
function fence(sc: Scene, pts: Pt[], h = 2.2, c: RGB = [160, 164, 168], every = 3.2, razor = 0): void {
  const postM = sm([110, 114, 118]);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 0.01) continue;
    sc.wall(ax, ay, bx, by, 0.05, h, (by - ay) / l, -(bx - ax) / l, meshMat(c));
    twoSided(sc, 1);
    const n = Math.max(1, Math.round(l / every));
    for (let k = 0; k <= n; k++) post(sc, ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n, 0, h + 0.1, 0.12, postM);
    if (razor > 0) coil(sc, ax, ay, bx, by, h + razor * 0.9, razor);
  }
}

/** Coiled razor wire along an axis-aligned run (a see-through tube of loops). */
function coil(sc: Scene, ax: number, ay: number, bx: number, by: number, z: number, r: number): void {
  const alongX = Math.abs(by - ay) < 1e-6;
  const a0 = alongX ? Math.min(ax, bx) : Math.min(ay, by), a1 = alongX ? Math.max(ax, bx) : Math.max(ay, by);
  const c = alongX ? ay : ax;
  const n = 6;
  const P = (a: number, ang: number): Vec3 => (alongX ? [a, c + Math.cos(ang) * r, z + Math.sin(ang) * r] : [c + Math.cos(ang) * r, a, z + Math.sin(ang) * r]);
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * TAU, t1 = ((i + 1) / n) * TAU, tm = (t0 + t1) / 2;
    if (Math.sin(tm) < -0.6) continue;
    const o: Vec3 = alongX ? [0, Math.cos(tm), Math.sin(tm)] : [Math.cos(tm), 0, Math.sin(tm)];
    sc.poly([P(a0, t0), P(a1, t0), P(a1, t1), P(a0, t1)], razorM, 'other', [[a0, i], [a1, i], [a1, i + 1], [a0, i + 1]], o);
  }
}

/** Parabolic dish with its rim centred at (cx, cy, cz), axis toward azimuth az / elevation el. */
function dish(sc: Scene, cx: number, cy: number, cz: number, R: number, depth: number, az: number, el: number, face: Material, back: Material): void {
  const n: Vec3 = [Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el)];
  const u: Vec3 = [-Math.sin(az), Math.cos(az), 0];
  const w: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const P = (r: number, th: number): Vec3 => {
    const k = depth * (r / R) ** 2 - depth;
    const a = Math.cos(th) * r, b = Math.sin(th) * r;
    return [cx + u[0] * a + w[0] * b + n[0] * k, cy + u[1] * a + w[1] * b + n[1] * k, cz + u[2] * a + w[2] * b + n[2] * k];
  };
  const rings = 3, segs = 14;
  const nb: Vec3 = [-n[0], -n[1], -n[2]];
  const tri = (pts: Vec3[], st: [number, number][]): void => {
    sc.poly(pts, face, 'other', st, n);
    sc.poly(pts, back, 'other', st, nb);
  };
  for (let i = 0; i < rings; i++) {
    const r0 = (R * i) / rings, r1 = (R * (i + 1)) / rings;
    for (let j = 0; j < segs; j++) {
      const t0 = (j / segs) * TAU, t1 = ((j + 1) / segs) * TAU;
      const S = (r: number, t: number): [number, number] => [Math.cos(t) * r, Math.sin(t) * r];
      if (i === 0) tri([P(0, 0), P(r1, t0), P(r1, t1)], [[0, 0], S(r1, t0), S(r1, t1)]);
      else {
        tri([P(r0, t0), P(r1, t0), P(r1, t1)], [S(r0, t0), S(r1, t0), S(r1, t1)]);
        tri([P(r0, t0), P(r1, t1), P(r0, t1)], [S(r0, t0), S(r1, t1), S(r0, t1)]);
      }
    }
  }
  // Feed horn on three struts at the focus.
  const f = (R * R) / (4 * depth);
  const v = P(0, 0);
  const F: Vec3 = [v[0] + n[0] * f, v[1] + n[1] * f, v[2] + n[2] * f];
  const strut = sm([150, 154, 160]);
  for (let k = 0; k < 3; k++) rod(sc, P(R * 0.95, (k / 3) * TAU + 0.4), F, 0.08, strut);
  sc.ellipsoid(F[0], F[1], F[2], 0.25, 0.25, 0.25, sm([220, 220, 216]));
}

/** Dish face: light panels with ring seams (st = local disc coordinates). */
const dishFace: Material = (ctx, out) => {
  const r = Math.hypot(ctx.s, ctx.t);
  set(out, [226, 228, 230], (fr(r / 1.1) < 0.12 ? 0.9 : 1) * (0.97 + grain(ctx) * 0.06));
};
const dishBack: Material = (ctx, out) => {
  const a = Math.atan2(ctx.t, ctx.s);
  set(out, [150, 154, 160], fr((a / TAU) * 12) < 0.2 ? 0.75 : 0.95 + grain(ctx) * 0.06);
};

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

/** Horizontal cylinder in a vehicle's frame: a range along the heading, b offset to the left. */
function vcyl(sc: Scene, x: number, y: number, dir: number, a0: number, a1: number, b: number, cz: number, r: number, m: Material, endM: Material | null = m, r1 = r, n = 10): void {
  const d = dir & 3;
  const alongX = d === 0 || d === 2;
  const sg = d === 0 || d === 1 ? 1 : -1;
  const base = alongX ? x : y;
  const c = d === 0 ? y + b : d === 1 ? x - b : d === 2 ? y - b : x + b;
  const w0 = base + sg * a0, w1 = base + sg * a1;
  if (w0 <= w1) hcyl(sc, alongX, w0, w1, c, cz, r, m, endM, n, r1);
  else hcyl(sc, alongX, w1, w0, c, cz, r1, m, endM, n, r);
}

const tinted = sm([44, 54, 66], 0.03);
const tireM = sm([34, 34, 36]);

function carAt(sc: Scene, rng: Rng, x: number, y: number, dir: number, c: RGB = rng.pick(PAL.car), z = 0): void {
  vehicle(sc, x, y, dir, [
    [-2.1, 2.1, -0.88, 0.88, z + 0.26, z + 0.98, sm(c, 0.04)],
    [-1.1, 0.9, -0.82, 0.82, z + 0.98, z + 1.42, tinted, sm(c)],
  ]);
}

function taxi(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => {
    if (ctx.t > 0.6 && ctx.t < 0.74) { set(out, fr(ctx.s / 0.36) < 0.5 ? [30, 30, 32] : TAXI); return; }
    set(out, TAXI, 1 + (grain(ctx) - 0.5) * 0.04);
  };
  vehicle(sc, x, y, dir, [
    [-2.2, 2.2, -0.9, 0.9, 0.26, 0.98, body, sm(TAXI)],
    [-1.1, 0.9, -0.84, 0.84, 0.98, 1.42, tinted, sm(TAXI)],
    [-0.4, 0.2, -0.42, 0.42, 1.42, 1.68, neon([255, 236, 150])],
  ]);
}

/** Stretch limousine. */
function limo(sc: Scene, x: number, y: number, dir: number, c: RGB): void {
  vehicle(sc, x, y, dir, [
    [-3.5, 3.5, -0.92, 0.92, 0.26, 0.98, sm(c, 0.03)],
    [-2.6, 2.0, -0.86, 0.86, 0.98, 1.4, tinted, sm(c)],
    [2.0, 3.5, -0.86, 0.86, 0.98, 1.02, sm(scale(c, 1.15))],
  ]);
}

/** Box truck (deliveries). */
function boxTruck(sc: Scene, x: number, y: number, dir: number, c: RGB = [232, 232, 228]): void {
  const cab: Material = (ctx, out) => { if (ctx.t > 1.6 && ctx.t < 2.3) set(out, [52, 64, 78]); else set(out, [60, 90, 150], 1 + (grain(ctx) - 0.5) * 0.04); };
  vehicle(sc, x, y, dir, [
    [2.2, 3.8, -1.15, 1.15, 0.45, 2.6, cab, sm([60, 90, 150])],
    [-4.2, 2.1, -1.25, 1.25, 0.45, 3.5, sm(c, 0.03), sm(scale(c, 0.95))],
  ]);
}

/** Tanker truck: cab, chassis and a horizontal tank with a hazard placard. */
function tanker(sc: Scene, x: number, y: number, dir: number, tankC: RGB, cabC: RGB = [200, 60, 50]): void {
  const cab: Material = (ctx, out) => { if (ctx.t > 1.75 && ctx.t < 2.45) set(out, [52, 64, 78]); else set(out, cabC, 1 + (grain(ctx) - 0.5) * 0.04); };
  vehicle(sc, x, y, dir, [
    [2.9, 4.8, -1.2, 1.2, 0.45, 2.8, cab, sm(cabC)],
    [-5.2, 2.9, -1.0, 1.0, 0.2, 0.95, sm(DARK)],
    [-4.6, -3.2, -1.25, 1.25, 0, 1.0, tireM], [-1.6, -0.6, -1.25, 1.25, 0, 1.0, tireM], [3.2, 4.2, -1.2, 1.2, 0, 0.9, tireM],
  ]);
  const L = 7.8;
  const tank: Material = (ctx, out) => {
    const u = Math.abs(ctx.s - L * 0.55), w = Math.abs(ctx.t - 2.0);
    if (u / 0.62 + w / 0.62 < 1) { set(out, u / 0.62 + w / 0.62 < 0.45 ? [30, 30, 30] : ORANGE); return; }
    if (ctx.s < 0.35 || ctx.s > L - 0.35) { set(out, fr((ctx.s + ctx.t) / 0.5) < 0.5 ? YEL : DARK); return; }
    if (ctx.t < 1.12) { set(out, scale(tankC, 0.7)); return; }
    set(out, tankC, (fr(ctx.s / 1.6) < 0.05 ? 0.85 : 1) * (0.97 + grain(ctx) * 0.06));
  };
  vcyl(sc, x, y, dir, -5.0, 2.8, 0, 2.0, 1.1, tank, sm(scale(tankC, 0.9)), 1.1, 10);
}

/** Prison transport bus: white body, dark barred window band, navy stripe. */
function prisonBus(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => {
    const t = ctx.t;
    if (t < 0.75) { set(out, [44, 44, 46]); return; }
    if (t > 1.85 && t < 2.55) { set(out, fr(ctx.s / 0.45) < 0.25 ? [200, 200, 196] : [46, 54, 62]); return; }
    if (t > 1.2 && t < 1.45) { set(out, NAVY); return; }
    set(out, [232, 232, 228], 1 + (grain(ctx) - 0.5) * 0.04);
  };
  vehicle(sc, x, y, dir, [
    [-5.4, 5.4, -1.25, 1.25, 0.5, 3.1, body, sm([226, 226, 222])],
    [4.2, 4.9, -0.7, 0.7, 3.1, 3.3, redLight],
  ]);
}

/** Olive-drab cargo truck with a canvas cover. */
function armyTruck(sc: Scene, x: number, y: number, dir: number): void {
  const cab: Material = (ctx, out) => { if (ctx.t > 1.75 && ctx.t < 2.35) set(out, [46, 54, 60]); else set(out, OLIVE, 0.95 + grain(ctx) * 0.08); };
  const canvas = camoM([[112, 110, 72], [96, 96, 62], [124, 120, 84], [84, 86, 56]]);
  vehicle(sc, x, y, dir, [
    [2.2, 3.8, -1.15, 1.15, 0.6, 2.7, cab, sm(OLIVE)],
    [-3.8, 2.1, -1.2, 1.2, 0.6, 1.3, sm(scale(OLIVE, 0.9))],
    [-3.7, 2.0, -1.2, 1.2, 1.3, 3.1, canvas, sm([118, 116, 78])],
    [-3.3, -2.3, -1.25, 1.25, 0, 1.0, tireM], [-1.6, -0.6, -1.25, 1.25, 0, 1.0, tireM], [2.5, 3.5, -1.2, 1.2, 0, 1.0, tireM],
  ]);
}

/** Small camouflaged utility jeep. */
function jeep(sc: Scene, x: number, y: number, dir: number): void {
  const c = camoM();
  vehicle(sc, x, y, dir, [
    [-1.8, 1.8, -0.85, 0.85, 0.35, 1.1, c, sm(OLIVE)],
    [-1.6, 0.2, -0.8, 0.8, 1.1, 1.75, c, sm([110, 108, 72])],
    [-1.6, -1.0, -0.9, 0.9, 0, 0.7, tireM], [1.0, 1.6, -0.9, 0.9, 0, 0.7, tireM],
  ]);
}

/** Parked cars along a stall row. */
function parkCars(sc: Scene, rng: Rng, r: Stalls, fill: number, z = 0): void {
  const lim = r.alongX ? r.x1 - r.x0 : r.y1 - r.y0;
  const n = Math.floor(lim / r.w + 0.01);
  for (let i = 0; i < n; i++) {
    if (!rng.chance(fill)) continue;
    const u = (i + 0.5) * r.w;
    const x = r.alongX ? r.x0 + u : (r.x0 + r.x1) / 2 + rng.range(-0.2, 0.2);
    const y = r.alongX ? (r.y0 + r.y1) / 2 + rng.range(-0.2, 0.2) : r.y0 + u;
    const dir = r.alongX ? (rng.chance(0.5) ? 1 : 3) : (rng.chance(0.5) ? 0 : 2);
    carAt(sc, rng, x, y, dir, rng.pick(PAL.car), z);
  }
}

// ======================================================================= CASINO

interface NeonPal { panel: RGB; a: RGB; b: RGB; c: RGB }
const NEON_PALS: NeonPal[] = [
  { panel: [78, 26, 104], a: [255, 64, 176], b: [64, 226, 255], c: [255, 214, 72] },
  { panel: [146, 22, 36], a: [255, 214, 72], b: [255, 128, 40], c: [255, 248, 214] },
  { panel: [22, 46, 116], a: [72, 220, 255], b: [255, 84, 200], c: [255, 226, 110] },
  { panel: [18, 88, 82], a: [120, 255, 170], b: [255, 196, 60], c: [255, 96, 128] },
];

/** Flashy casino facade: dark glazing, neon bands, a diamond lattice of lights and a bulb-studded cornice. sMul turns cylinder angles into meters. */
function casinoWall(p: NeonPal, zTop: number, glazeH = 4.2, sMul = 1): Material {
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s * sMul;
    if (t < 0.35) { set(out, [44, 36, 48]); return; }
    if (t < glazeH) {
      if (t > glazeH - 0.3 || fr(s / 2) * 2 < Math.max(0.16, pxm(ctx) * 0.7)) { set(out, GOLD, 0.95 + grain(ctx) * 0.1); return; }
      set(out, [74, 52, 70], 0.85 + (t / glazeH) * 0.35);
      glow(out, WARM, 0.8);
      return;
    }
    const nb = Math.max(0.4, pxm(ctx) * 1.3);
    if (t < glazeH + nb) { neonOut(out, p.a); return; }
    if (t > zTop - 0.6) {
      if (t > zTop - 0.48 && t < zTop - 0.12 && fr(s / 0.6) < 0.5) { neonOut(out, Math.floor(s / 0.6) & 1 ? p.c : BULB); return; }
      set(out, GOLD, 0.9 + grain(ctx) * 0.1);
      return;
    }
    if (t > zTop - 0.6 - nb) { neonOut(out, p.b); return; }
    const u = s / 2.6, w = (t - glazeH) / 2.6;
    const lw = Math.max(0.05, (pxm(ctx) * 0.45) / 2.6);
    if (Math.abs(fr(u + w) - 0.5) < lw || Math.abs(fr(u - w) - 0.5) < lw) { neonOut(out, p.c); return; }
    set(out, p.panel, 0.92 + grain(ctx) * 0.1);
    glow(out, p.panel, 0.5);
  };
}

/** Gold fascia with a chaser row of bulbs and neon edges (canopies, crowns, parapets). */
function fasciaM(p: NeonPal, z0: number, z1: number, sMul = 1): Material {
  return (ctx, out) => {
    const t = ctx.t - z0, h = z1 - z0, s = ctx.s * sMul;
    const e = Math.max(0.1, pxm(ctx) * 0.5);
    if (t < e || t > h - e) { neonOut(out, p.a); return; }
    if (Math.abs(t - h / 2) < Math.max(0.16, h * 0.2) && fr(s / 0.55) < 0.5) { neonOut(out, Math.floor(s / 0.55) & 1 ? p.c : BULB); return; }
    set(out, GOLD, 0.88 + grain(ctx) * 0.12);
  };
}

/** Big marquee board: chaser-bulb border, pseudo-letters with a drop shadow over a sunburst field. */
function marqueeM(p: NeonPal, seed: number, z0: number, z1: number): Material {
  const h = z1 - z0;
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0, s = ctx.s;
    const bw = Math.max(0.55, pxm(ctx) * 2);
    const e = Math.min(lt, h - lt, s, len - s);
    if (e < bw) {
      const along = lt < bw || lt > h - bw ? s : lt;
      if (e > bw * 0.22 && e < bw * 0.78 && fr(along / 0.55) < 0.55) { neonOut(out, Math.floor(along / 0.55) & 1 ? p.c : BULB); return; }
      set(out, GOLD, 0.85 + grain(ctx) * 0.12);
      return;
    }
    const cell = (h * 0.46) / 5, adv = cell * 4;
    const n = Math.max(1, Math.floor((len - 2 * bw - cell) / adv));
    const a = s - (len - (n * adv - cell)) / 2, b = lt - h * 0.27;
    if (glyphText(a, b, cell, n, seed)) { neonOut(out, p.c); return; }
    if (glyphText(a + cell * 0.45, b - cell * 0.45, cell, n, seed)) { neonOut(out, scale(p.a, 0.75)); return; }
    const rays = fr((Math.atan2(lt + h * 0.2, s - len / 2) / TAU) * 22) < 0.5;
    set(out, mix(p.panel, p.a, (lt / h) * 0.55), rays ? 1.1 : 0.9);
    glow(out, p.panel, 0.7);
    out.unlit = true;
  };
}

/** Changeable-letter reader board: back-lit white panel with two lines of dark glyphs. */
function readerM(seed: number, z0: number, z1: number, frame: RGB = GOLD): Material {
  const h = z1 - z0;
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0, s = ctx.s;
    const bw = 0.22;
    if (lt < bw || lt > h - bw || s < bw || s > len - bw) { set(out, frame); return; }
    const lh = (h - 2 * bw) / 2;
    const li = Math.min(1, Math.floor((lt - bw) / lh));
    const cell = Math.max(0.09, (lh * 0.6) / 5);
    const n = Math.floor((len - 2 * bw - 0.4) / (cell * 4));
    if (glyphText(s - bw - 0.25, lt - bw - li * lh - lh * 0.2, cell, n, seed + li * 17)) { set(out, li ? [200, 30, 40] : [30, 30, 34]); return; }
    set(out, [246, 244, 232]);
    glow(out, [255, 250, 230], 0.8);
    out.unlit = true;
  };
}

/** Starburst cut-out (two-sided plane): neon outline, alternating rays and a lettered disc. */
function starM(p: NeonPal, zc: number, R: number, seed: number, spikes = 10): Material {
  return (ctx, out) => {
    const u = ctx.s - ctx.info.len / 2, w = ctx.t - zc;
    const d = Math.hypot(u, w) / R;
    const a = Math.atan2(w, u) / TAU + 1;
    const q = fr(a * spikes);
    const f = Math.abs(q - 0.5) * 2;
    const edge = 0.56 + 0.44 * f * f * f;
    if (d > edge) { out.a = 0; return; }
    if (d > edge - Math.max(0.07, (pxm(ctx) / R) * 1.3)) { neonOut(out, p.c); return; }
    if (d < 0.5) {
      if (d > 0.43) { neonOut(out, fr(a * 24) < 0.5 ? BULB : p.c); return; }
      const cell = R * 0.1;
      if (glyphText(u + cell * 3.5, w + cell * 2.5, cell, 2, seed)) { neonOut(out, p.c); return; }
      set(out, p.panel);
      glow(out, p.panel, 0.7);
      out.unlit = true;
      return;
    }
    neonOut(out, Math.floor(a * spikes + 0.5) & 1 ? p.a : mix(p.a, p.b, 0.6));
  };
}

/** Round cut-out sign disc: bulb ring, sunburst field and a line of glyphs. */
function discM(p: NeonPal, zc: number, R: number, seed: number): Material {
  return (ctx, out) => {
    const u = ctx.s - ctx.info.len / 2, w = ctx.t - zc;
    const d = Math.hypot(u, w) / R;
    if (d > 1) { out.a = 0; return; }
    if (d > 0.86) {
      const a = Math.atan2(w, u) / TAU + 1;
      if (d > 0.9 && d < 0.97 && fr(a * 40) < 0.5) { neonOut(out, Math.floor(a * 40) & 1 ? p.c : BULB); return; }
      set(out, GOLD, 0.88 + grain(ctx) * 0.12);
      return;
    }
    const cell = R * 0.12;
    if (glyphText(u + cell * 7.5, w + cell * 2.5, cell, 4, seed)) { neonOut(out, p.c); return; }
    if (Math.abs(w + R * 0.42) < R * 0.07 && Math.abs(u) < R * 0.55) { neonOut(out, p.b); return; }
    const rays = fr((Math.atan2(w, u) / TAU) * 16 + 1) < 0.5;
    set(out, mix(p.panel, p.a, Math.max(0, w / R) * 0.5), rays ? 1.1 : 0.9);
    glow(out, p.panel, 0.7);
    out.unlit = true;
  };
}

/** Video board: LED pixel rows over a bright gradient ad with a disc and glyphs. */
function ledM(p: NeonPal, seed: number, z0: number, z1: number): Material {
  const h = z1 - z0;
  return (ctx, out) => {
    const len = ctx.info.len, lt = ctx.t - z0, s = ctx.s;
    if (lt < 0.25 || lt > h - 0.25 || s < 0.25 || s > len - 0.25) { set(out, [34, 34, 38]); return; }
    const u = s / len, v = lt / h;
    let c: RGB = mix(p.b, p.panel, u * 0.8 + v * 0.2);
    const dx = (u - 0.27) * len, dy = (v - 0.5) * h;
    if (dx * dx + dy * dy < (h * 0.32) ** 2) c = p.c;
    else if (glyphText(s - len * 0.5, lt - h * 0.38, h * 0.06, Math.floor((len * 0.45) / (h * 0.24)), seed)) c = [255, 255, 255];
    else if (v < 0.18) c = p.a;
    set(out, c, (ctx.py & 1) === 0 ? 1 : 0.86);
    glow(out, c, 0.9);
    out.unlit = true;
  };
}

/** Dome glazing: gold glass panes between ribs (ellipsoid: s is the view angle, t height above the centre). */
function domeM(p: NeonPal): Material {
  return (ctx, out) => {
    const rib = fr(((ctx.s + Math.PI) / TAU) * 16) < 0.09 || fr(ctx.t / 1.6) < 0.1;
    if (rib) { set(out, GOLD, 1.05); return; }
    set(out, [214, 170, 92], 0.85 + Math.min(1, ctx.t / 7) * 0.25 + (grain(ctx) - 0.5) * 0.06);
    glow(out, p.c, 0.35);
  };
}

const waterJet: Material = (ctx, out) => { set(out, [222, 238, 248], 0.92 + grain(ctx) * 0.12); out.unlit = true; };

/** Rooftop pool deck with loungers and umbrellas. */
function poolDeck(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number): void {
  sc.flat(x0, y0, x1, y1, z + 0.05, paving([222, 210, 186], 1.2), 'roof');
  sc.flat(x0 + 2, y0 + 2, x1 - 2, y1 - 2, z + 0.09, pool(), 'roof');
  const um = rng.pick([[236, 72, 96], [250, 250, 244], [64, 180, 200], [250, 190, 60]] as RGB[]);
  for (let y = y0 + 1.2; y < y1 - 1; y += 2.2) {
    for (const x of [x0 + 0.9, x1 - 0.9]) {
      sc.box(x - 0.35, y - 0.9, z + 0.05, x + 0.35, y + 0.9, z + 0.42, { wall: sm([240, 240, 236]), top: sm([250, 250, 246]) });
    }
    if (rng.chance(0.6)) {
      const x = rng.chance(0.5) ? x0 + 0.9 : x1 - 0.9;
      post(sc, x, y + 1.1, z, z + 2.2, 0.06, sm([200, 200, 196]));
      sc.cone(x, y + 1.1, z + 1.8, 0.6, 1.1, sm(um));
    }
  }
}

/** Multi-level parking garage: dark open decks with car silhouettes, an accent-striped top parapet and cars on the roof. */
function garageDeck(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, levels: number, accent: RGB, rowsAlongY: boolean): void {
  const fh = 3.1, H = levels * fh;
  const inner: Material = (ctx, out) => {
    const t = ctx.t, lv = Math.floor(t / fh), lt = t - lv * fh;
    if (lt > 0.3 && lt < 1.45) {
      const f = fr(ctx.s / 2.6);
      const r = h01(Math.floor(ctx.s / 2.6), lv, 31 + ctx.info.seed);
      if (r < 0.65 && f > 0.15 && f < 0.85) { set(out, PAL.car[Math.floor(r * 97) % PAL.car.length], lt > 1.0 ? 0.5 : 0.7); return; }
    }
    if (lt > fh - 0.5 && fr(ctx.s / 3) < 0.25) { set(out, [230, 230, 210]); glow(out, [255, 250, 220], 0.8); return; }
    set(out, [44, 46, 50], 0.8 + lt * 0.08);
  };
  sc.box(x0 + 0.6, y0 + 0.6, 0, x1 - 0.6, y1 - 0.6, H - 0.4, { wall: inner });
  const conc = concrete([206, 202, 194], 1.35);
  const topZ = H - 0.45;
  const accentPar: Material = (ctx, out) => {
    const lt = ctx.t - topZ;
    if (lt > 0.42 && lt < 0.86) { set(out, accent); glow(out, accent, 0.6); return; }
    conc(ctx, out);
  };
  for (let i = 1; i <= levels; i++) parapet(sc, x0, y0, x1, y1, i * fh - 0.45, i === levels ? accentPar : conc, 1.25, 0.4);
  const col = sm([182, 178, 170]);
  const nx = Math.max(1, Math.round((x1 - x0) / 8)), ny = Math.max(1, Math.round((y1 - y0) / 8));
  for (let i = 0; i <= nx; i++) {
    const x = x0 + 0.2 + ((x1 - x0 - 0.4) * i) / nx;
    post(sc, x, y0 + 0.2, 0, topZ, 0.4, col);
    post(sc, x, y1 - 0.2, 0, topZ, 0.4, col);
  }
  for (let i = 1; i < ny; i++) {
    const y = y0 + 0.2 + ((y1 - y0 - 0.4) * i) / ny;
    post(sc, x0 + 0.2, y, 0, topZ, 0.4, col);
    post(sc, x1 - 0.2, y, 0, topZ, 0.4, col);
  }
  // Roof deck stalls (patterned rows and aisles), cars and lamps.
  const rows: Stalls[] = [];
  const A0 = (rowsAlongY ? x0 : y0) + 0.5, A1 = (rowsAlongY ? x1 : y1) - 0.5;
  const B0 = (rowsAlongY ? y0 : x0) + 4.8, B1 = (rowsAlongY ? y1 : x1) - 4.8;
  const pattern = [5, -6, 5, 5, -6];
  for (let a = A0, k = 0; ; k++) {
    const wv = pattern[k % pattern.length], d = Math.abs(wv);
    if (a + d > A1 + 0.01) break;
    if (wv > 0) rows.push(rowsAlongY ? { x0: a, y0: B0, x1: a + d, y1: B1, w: 2.6, alongX: false } : { x0: B0, y0: a, x1: B1, y1: a + d, w: 2.6, alongX: true });
    a += d;
  }
  sc.flat(x0 + 0.4, y0 + 0.4, x1 - 0.4, y1 - 0.4, H - 0.4, lotM(rows, [124, 126, 128]), 'roof');
  for (const r of rows) parkCars(sc, rng, r, 0.62, H - 0.4);
  // Stair/elevator towers on two corners.
  const tw: Material = (ctx, out) => {
    if (ctx.t > 1 && ctx.t < H + 2.2 && Math.abs(ctx.s - ctx.info.len / 2) < 0.8) { set(out, GLASS, 0.85 + (ctx.t / (H + 3)) * 0.3); glow(out, WARM, 0.6); return; }
    if (ctx.t > H + 2.3) { set(out, accent); glow(out, accent, 0.5); return; }
    set(out, [214, 210, 202], 0.95 + grain(ctx) * 0.08);
  };
  for (const [tx, ty] of [[x0 + 0.5, y0 + 0.5], [x1 - 4.1, y1 - 4.1]] as Pt[]) sc.box(tx, ty, 0, tx + 3.6, ty + 3.6, H + 3, { wall: tw, top: sm([150, 150, 146]) });
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  for (const f of [-0.3, 0.3]) lotLight(sc, rowsAlongY ? mx : mx + (x1 - x0) * f, rowsAlongY ? my + (y1 - y0) * f : my, 4.5, true, H - 0.4);
}

function casinoResort(sc: Scene, rng: Rng, p: NeonPal): void {
  const S = sc.S;
  const seed = rng.int(0, 99999);
  const rows: Stalls[] = [
    { x0: 0.8, y0: 1, x1: 5.8, y1: 33.5, w: 2.5, alongX: false },
    { x0: 10, y0: 1, x1: 15, y1: 33.5, w: 2.5, alongX: false },
  ];
  const pavers: Material = (ctx, out) => {
    const a = Math.floor(ctx.s / 1.2), b = Math.floor(ctx.t / 1.2);
    set(out, (a + b) & 1 ? [206, 176, 140] : [190, 150, 116], 0.95 + grain(ctx) * 0.08);
  };
  const carpet: Material = (ctx, out) => set(out, [168, 24, 36], 0.92 + grain(ctx) * 0.1);
  sc.ground(0, 0, S, S, layered(grassM(rng, [96, 152, 62]), [
    { p: inRect(21.6, 41, 25.9, 45.6), m: grassM(rng, [90, 150, 60]) },
    { p: inRect(22.2, 31, 25.8, 33.2), m: carpet },
    { p: inRect(16.5, 31, 31, S), m: pavers },
    { p: inRect(0.6, 0.6, 15.4, 34.2), m: lotM(rows) },
    { p: inRect(32, 32, S - 0.6, S - 0.6), m: paving([222, 210, 186], 1.4) },
    { p: inRect(40.8, 0.6, S - 0.6, 14.6), m: slabM([176, 172, 164], 3) },
    { p: inRect(15.4, 14.4, 46.6, 31.6), m: sidewalkM },
    { p: inRect(15.4, 0.6, 46.6, 14.6), m: sidewalkM },
  ]));
  // Casino hall with a rooftop pool deck.
  const zH = 9.5;
  sc.box(16, 15, 0, 46, 31, zH, { wall: casinoWall(p, zH) });
  sc.flat(16, 15, 46, 31, zH + 0.02, gravelRoof([128, 124, 122]), 'roof');
  parapet(sc, 16, 15, 46, 31, zH, fasciaM(p, zH, zH + 0.7), 0.7, 0.3);
  roofClutter(sc, rng, 17, 16, 33, 30, zH, 4);
  poolDeck(sc, rng, 34.4, 16.4, 45.4, 29.6, zH);
  // Video board on the +x face and a lettered board on the parking side.
  sc.box(46, 18, 3.6, 46.4, 28, 8.4, { wall: sm([34, 34, 38]), right: ledM(p, seed + 3, 3.6, 8.4) });
  sc.box(15.6, 18.5, 5, 16, 27.5, 8.4, { wall: sm(GOLD), left: marqueeM(p, seed + 5, 5, 8.4) });
  // Hotel tower (gold glass slab with lower wings), neon fins and a lettered crown.
  const gold = curtainWall([200, 160, 86], FLOOR, { mullion: 1.5, spandrel: [146, 108, 52], lit: 0.55, bandRatio: 0.2 });
  const fl = rng.int(11, 13);
  const zt = zH + fl * FLOOR;
  const zw = zH + rng.int(5, 7) * FLOOR;
  sc.box(26, 12.5, 0, 38, 15.5, zH, { wall: casinoWall(p, zH) });
  sc.box(23, 3.5, 0, 41, 13, zt, { wall: gold });
  for (const [x0, x1] of [[18.5, 23], [41, 45.5]]) {
    sc.box(x0, 5, 0, x1, 11.5, zw, { wall: gold });
    flatTop(sc, rng, x0, 5, x1, 11.5, zw, fasciaM(p, zw, zw + 0.6), 0, [120, 116, 112]);
  }
  for (const [x, y] of [[23, 13], [41, 13], [23, 3.5], [41, 3.5]] as Pt[]) post(sc, x, y, zH, zt, 0.42, neon(p.a));
  sc.box(22.6, 3.1, zt, 41.4, 13.4, zt + 1.1, { wall: fasciaM(p, zt, zt + 1.1), top: gravelRoof([120, 116, 112]) });
  const sb = p.panel;
  sc.box(25, 12.4, zt + 1.1, 39, 13.0, zt + 4.6, { wall: sm(GOLD), front: signMat(sb, p.c, seed, zt + 1.1, zt + 4.6, true, GOLD), back: signMat(sb, p.c, seed + 1, zt + 1.1, zt + 4.6, true, GOLD) });
  roofClutter(sc, rng, 24, 4.5, 40, 11.5, zt + 1.1, 2);
  post(sc, 32, 7, zt + 1.1, zt + 6, 0.16, sm([200, 200, 196]));
  sc.ellipsoid(32, 7, zt + 6.1, 0.25, 0.25, 0.25, redLight);
  // Porte-cochere with lettered crest, gold columns and the cab rank.
  const cz = 5.2;
  sc.box(17.5, 31, cz, 30.5, 37.8, cz + 0.9, { wall: fasciaM(p, cz, cz + 0.9), top: metalRoof([200, 170, 100]) });
  sc.box(19.5, 37.1, cz + 0.9, 28.5, 37.5, cz + 2.2, { wall: sm(GOLD), front: signMat(p.panel, p.c, seed + 2, cz + 0.9, cz + 2.2, true, GOLD), back: sm(GOLD) });
  for (const x of [18.2, 24, 29.8]) sc.cylinder(x, 37.1, 0, cz, 0.32, sm(GOLD, 0.08));
  taxi(sc, 20.4, 34.3, 0);
  limo(sc, 26.4, 34.3, 0, rng.pick([[24, 24, 26], [240, 240, 236]] as RGB[]));
  taxi(sc, 18.7, 41, 3);
  taxi(sc, 18.7, 45.3, 3);
  limo(sc, 28.8, 42.8, 1, [26, 26, 28]);
  // Fountain pool with a ring of jets and palms on the corners.
  fountain(sc, 40, 40.3, 6, 2);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    sc.cylinder(40 + Math.cos(a) * 4.3, 40.3 + Math.sin(a) * 4.3, 0.55, rng.range(1.2, 2.2), 0.09, waterJet, waterJet);
  }
  for (const [x, y] of [[33.6, 34.4], [44.6, 34.0], [33.6, 44.6], [44.4, 44.6], [23.75, 43.3]] as Pt[]) palm(sc, rng, x, y);
  for (const y of [39.5, 46.2]) lampPost(sc, 31.6, y, 4.4);
  // Marquee pylon: lettered board, reader board and a starburst crown.
  const sy = 42.5;
  const leg: Material = (ctx, out) => set(out, fr(ctx.t / 1.2) < 0.15 ? GOLD : [44, 36, 52], 0.95 + grain(ctx) * 0.08);
  for (const lx of [4.6, 11.4]) sc.box(lx - 0.45, sy - 0.45, 0, lx + 0.45, sy + 0.45, 6.4, { wall: leg, top: sm(DARK) });
  sc.box(3.4, sy - 0.32, 2.5, 12.6, sy + 0.32, 5.4, { wall: sm(GOLD), front: readerM(seed + 7, 2.5, 5.4), back: readerM(seed + 8, 2.5, 5.4) });
  sc.box(2.4, sy - 0.6, 6.4, 13.6, sy + 0.6, 12.8, { wall: fasciaM(p, 6.4, 12.8), front: marqueeM(p, seed + 9, 6.4, 12.8), back: marqueeM(p, seed + 9, 6.4, 12.8), top: sm(GOLD) });
  wall2(sc, 4.6, sy, 11.4, sy, 12.8, 19.4, starM(p, 16.1, 3.3, seed + 11));
  flowerBed(sc, rng, 2.6, 44.6, 13.4, 46.6);
  for (const [x, y] of [[3.8, 37.4], [12.6, 37.4]] as Pt[]) palm(sc, rng, x, y);
  // Parking: cars and lot lights.
  for (const r of rows) parkCars(sc, rng, r, 0.7);
  for (const y of [7, 19, 30]) lotLight(sc, 7.9, y, 8.5, false);
  // Service yard behind the hall.
  boxTruck(sc, 44, 7.6, 1);
  for (const y of [1.4, 3.4]) sc.box(45.9, y, 0, 47.4, y + 1.6, 1.3, { wall: sm([52, 98, 70]), top: sm([44, 84, 60]) });
  for (const x of [17, 20]) shrub(sc, rng, x, 2.2, 1.1);
}

function casinoDome(sc: Scene, rng: Rng, p: NeonPal): void {
  const S = sc.S;
  const seed = rng.int(0, 99999);
  const cx = 20, cy = 20, R = 9.5;
  const pavers: Material = (ctx, out) => {
    const d = Math.hypot(ctx.s - 20, ctx.t - 43.4);
    set(out, Math.floor(d / 1.1) & 1 ? [206, 176, 140] : [190, 152, 118], 0.95 + grain(ctx) * 0.08);
  };
  const stone: Material = (ctx, out) => {
    const a = Math.atan2(ctx.t - cy, ctx.s - cx), d = Math.hypot(ctx.s - cx, ctx.t - cy);
    set(out, (Math.floor(d / 1.4) + Math.floor(((a + Math.PI) / TAU) * 24)) & 1 ? [224, 214, 196] : [208, 196, 176], 0.96 + grain(ctx) * 0.06);
  };
  const stall: Stalls = { x0: 37, y0: 42.2, x1: 47, y1: 47.2, w: 2.5, alongX: true };
  sc.ground(0, 0, S, S, layered(grassM(rng, [96, 152, 62]), [
    { p: inEll(20, 43.4, 3.4, 3.4), m: grassM(rng, [90, 150, 60]) },
    { p: (x, y) => y > 36 && Math.hypot(x - 20, y - 43.4) < 7.6, m: pavers },
    { p: inRect(11, 29, 29, 37), m: pavers },
    { p: inRect(1.4, 17.2, 8.6, 26.8), m: pool() },
    { p: inRect(0.6, 15.6, 10, 28.4), m: paving([222, 210, 186], 1.2) },
    { p: inRect(36.4, 19, S - 0.4, 40.6), m: slabM([170, 168, 162], 4) },
    { p: inRect(36.4, 40.6, S - 0.6, S - 0.6), m: lotM([stall]) },
    { p: inEll(cx, cy, R + 1.6, R + 1.6), m: stone },
    { p: inRect(2.6, 2, 46, 18.6), m: sidewalkM },
  ]));
  // Rotunda: neon drum, bulb cornice, gold-glass dome and lantern.
  sc.cylinder(cx, cy, 0, 8.5, R, casinoWall(p, 8.5, 4.2, R));
  sc.cylinder(cx, cy, 8.5, 0.8, R + 0.35, fasciaM(p, 8.5, 9.3, R + 0.35), sm(GOLD));
  sc.ellipsoid(cx, cy, 9.3, R - 0.7, R - 0.7, 7.4, domeM(p));
  sc.cylinder(cx, cy, 15.8, 2.3, 1.5, (ctx, out) => { if (fr(((ctx.s + Math.PI) / TAU) * 8) < 0.2) set(out, GOLD); else neonOut(out, p.c); }, sm(GOLD));
  sc.cone(cx, cy, 18.1, 2.6, 1.7, sm(GOLD, 0.08));
  sc.ellipsoid(cx, cy, 21, 0.5, 0.5, 0.5, neon(p.a));
  // Casino-floor wing behind and the octagonal mid-rise hotel.
  const zw = 7.2;
  sc.box(3, 3, 0, 33, 14, zw, { wall: casinoWall(p, zw, 3.8) });
  flatTop(sc, rng, 3, 3, 33, 14, zw, fasciaM(p, zw, zw + 0.6), 3, [126, 122, 118]);
  const tc: Pt = [38, 10.5];
  const zT = zw + rng.int(7, 9) * FLOOR;
  const glassC = rng.pick([[120, 92, 150], [86, 120, 160], [196, 150, 140]] as RGB[]);
  prism(sc, ngon(tc[0], tc[1], 7.2, 8), 0, zT, curtainWall(glassC, FLOOR, { mullion: 1.4, spandrel: scale(glassC, 0.6), lit: 0.55, bandRatio: 0.25 }));
  for (const [x, y] of ngon(tc[0], tc[1], 7.25, 8)) post(sc, x, y, zw, zT, 0.36, neon(p.b));
  prism(sc, ngon(tc[0], tc[1], 7.6, 8), zT, zT + 1.2, fasciaM(p, zT, zT + 1.2), gravelRoof([120, 116, 112]));
  prism(sc, ngon(tc[0], tc[1], 4.8, 8), zT + 1.2, zT + 3.0, neon(p.a), sm(scale(p.panel, 1.2)));
  const fy = tc[1] + 7.2 * Math.cos(Math.PI / 8);
  sc.box(34.6, fy + 0.05, zT - 3.6, 41.4, fy + 0.45, zT - 0.3, { wall: sm(GOLD), front: signMat(p.panel, p.c, seed, zT - 3.6, zT - 0.3, true, GOLD) });
  const lx = tc[0] - 7.2 * Math.cos(Math.PI / 8);
  sc.box(lx - 0.45, 7.1, zT - 3.6, lx - 0.05, 13.9, zT - 0.3, { wall: sm(GOLD), left: signMat(p.panel, p.c, seed + 1, zT - 3.6, zT - 0.3, true, GOLD) });
  post(sc, tc[0], tc[1], zT + 3.0, zT + 7, 0.16, sm([200, 200, 196]));
  sc.ellipsoid(tc[0], tc[1], zT + 7.1, 0.25, 0.25, 0.25, redLight);
  // Porte-cochere (stretched hexagon) with crest, columns and arrivals.
  const pc: Pt[] = [[12.5, 29.4], [27.5, 29.4], [27.5, 34], [24, 37.4], [16, 37.4], [12.5, 34]];
  prism(sc, pc, 5, 5.9, fasciaM(p, 5, 5.9), metalRoof([200, 170, 100]));
  sc.box(16.5, 36.9, 5.9, 23.5, 37.3, 7.2, { wall: sm(GOLD), front: signMat(p.panel, p.c, seed + 2, 5.9, 7.2, true, GOLD), back: sm(GOLD) });
  for (const [x, y] of [[16, 36.9], [24, 36.9], [13, 33.8], [27, 33.8]] as Pt[]) sc.cylinder(x, y, 0, 5, 0.3, sm(GOLD, 0.08));
  fountain(sc, 20, 43.4, 2.8, 2);
  limo(sc, 20, 39.6, 0, rng.pick([[24, 24, 26], [240, 240, 236]] as RGB[]));
  taxi(sc, 13.5, 43.5, 3);
  taxi(sc, 26.5, 43.2, 1);
  taxi(sc, 16.6, 33, 0);
  // Mast sign: round lettered disc over a reader board.
  const my = 40.5;
  const mast: Material = (ctx, out) => set(out, fr(ctx.t / 1.5) < 0.12 ? GOLD : [44, 36, 52], 0.95 + grain(ctx) * 0.08);
  sc.cylinder(5, my, 0, 10, 0.45, mast, sm(DARK));
  sc.box(2.2, my - 0.3, 5.6, 7.8, my + 0.3, 8.6, { wall: sm(GOLD), front: readerM(seed + 7, 5.6, 8.6), back: readerM(seed + 8, 5.6, 8.6) });
  wall2(sc, 1.2, my, 8.8, my, 9.6, 17.2, discM(p, 13.4, 3.8, seed + 9));
  sc.ellipsoid(5, my, 17.8, 0.55, 0.55, 0.55, neon(p.c));
  // Pool terrace on the left, palms and beds.
  for (let y = 17.6; y < 26.5; y += 2.2) sc.box(9.0, y, 0, 9.7, y + 1.7, 0.4, { wall: sm([240, 240, 236]), top: sm([250, 250, 246]) });
  for (const [x, y] of [[3.6, 30.8], [9.4, 33.6], [30.8, 33.8], [9.2, 44.4], [30.8, 44.4], [3.6, 12.2]] as Pt[]) palm(sc, rng, x, y);
  flowerBed(sc, rng, 29.5, 38.5, 34.5, 40.5);
  flowerBed(sc, rng, 1.6, 44.8, 6.4, 46.8);
  // Parking garage with a neon stripe, plus a short surface row.
  garageDeck(sc, rng, 36.6, 19.4, 47.6, 40.4, 3, p.a, false);
  parkCars(sc, rng, stall, 0.75);
}

function casino(sc: Scene, rng: Rng, v: number): void {
  const p = rng.pick(NEON_PALS);
  if (v === 0) casinoResort(sc, rng, p);
  else casinoDome(sc, rng, p);
}

// ======================================================================= FEDERAL PRISON

/** Outer/inner fence insets and the front fence lines. */
const PO = 1.2, PIN = 4.6, PYO = 46.5, PYI = 43;

/** Basketball court with lines. */
function courtM(x0: number, y0: number, x1: number, y1: number, base: RGB = [96, 98, 102]): Material {
  const line: RGB = [236, 236, 230];
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const alongX = x1 - x0 >= y1 - y0;
  return (ctx, out) => {
    const x = ctx.s, y = ctx.t;
    const lw = Math.max(0.12, pxm(ctx) * 0.4);
    const edge = Math.abs(x - x0) < lw || Math.abs(x - x1) < lw || Math.abs(y - y0) < lw || Math.abs(y - y1) < lw;
    const mid = alongX ? Math.abs(x - cx) < lw : Math.abs(y - cy) < lw;
    const circ = Math.abs(Math.hypot(x - cx, y - cy) - 1.6) < lw;
    const a = alongX ? Math.min(x - x0, x1 - x) : Math.min(y - y0, y1 - y);
    const b = alongX ? Math.abs(y - cy) : Math.abs(x - cx);
    const key = (Math.abs(a - 4.4) < lw && b < 2) || (Math.abs(b - 2) < lw && a < 4.4);
    if (edge || mid || circ || key) { set(out, line); return; }
    set(out, a < 4.4 && b < 2 ? scale(base, 1.18) : base, 0.96 + grain(ctx) * 0.06);
  };
}

/** Oval running track with lane lines (use with an onRing predicate of the same ellipse). */
function trackM(cx: number, cy: number, rx: number, ry: number, w: number): Material {
  return (ctx, out) => {
    const d = (Math.hypot((ctx.s - cx) / rx, (ctx.t - cy) / ry) - 1) * Math.min(rx, ry);
    if (fr((d + w / 2) / (w / 3)) < Math.max(0.1, (pxm(ctx) * 0.35) / (w / 3))) { set(out, [236, 230, 220]); return; }
    set(out, [178, 92, 68], 0.94 + grain(ctx) * 0.1);
  };
}

function guardTower(sc: Scene, x: number, y: number, h: number): void {
  sc.box(x - 1.0, y - 1.0, 0, x + 1.0, y + 1.0, h, { wall: concrete([192, 188, 180], 3) });
  sc.box(x - 2.1, y - 2.1, h, x + 2.1, y + 2.1, h + 0.35, { wall: sm([170, 168, 162]), top: sm([150, 150, 146]) });
  const rail = railM([66, 68, 72], h + 0.35, 1.0, 0.9);
  const e = 2.05;
  wall2(sc, x - e, y - e, x + e, y - e, h + 0.35, h + 1.35, rail);
  wall2(sc, x - e, y + e, x + e, y + e, h + 0.35, h + 1.35, rail);
  wall2(sc, x - e, y - e, x - e, y + e, h + 0.35, h + 1.35, rail);
  wall2(sc, x + e, y - e, x + e, y + e, h + 0.35, h + 1.35, rail);
  const cab: Material = (ctx, out) => {
    const lt = ctx.t - h;
    if (lt > 1.2 && lt < 2.7 && ctx.s % 1.0 > 0.14) { set(out, [70, 96, 116], 1.1); glow(out, WARM, 0.5); return; }
    set(out, [206, 202, 194], 1 + (grain(ctx) - 0.5) * 0.04);
  };
  sc.box(x - 1.5, y - 1.5, h + 0.35, x + 1.5, y + 1.5, h + 3.2, { wall: cab });
  sc.box(x - 2.4, y - 2.4, h + 3.2, x + 2.4, y + 2.4, h + 3.55, { wall: sm([80, 82, 86]), top: sm([104, 106, 110]) });
  sc.box(x - 0.3, y + 0.8, h + 3.55, x + 0.3, y + 1.4, h + 4.0, { wall: lampMat, top: sm(DARK) });
  post(sc, x - 1.6, y - 1.6, h + 3.55, h + 6, 0.08, sm([180, 182, 186]));
}

/** Concrete cell block with slit windows, a rooftop stair core and units. */
function cellBlock(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, floors: number, c: RGB): void {
  const fh = 3.1, h = floors * fh + 0.6;
  sc.box(x0, y0, 0, x1, y1, h, { wall: slits(concrete(c, fh), fh) });
  flatTop(sc, rng, x0, y0, x1, y1, h, sm(c), Math.round((x1 - x0) * (y1 - y0) / 70));
  const along = x1 - x0 > y1 - y0;
  const sx = along ? x0 + (x1 - x0) * rng.range(0.25, 0.75) : (x0 + x1) / 2;
  const sy = along ? (y0 + y1) / 2 : y0 + (y1 - y0) * rng.range(0.25, 0.75);
  sc.box(sx - 1.4, sy - 1.4, h, sx + 1.4, sy + 1.4, h + 2.6, { wall: concrete(scale(c, 0.95), 3), top: gravelRoof([130, 128, 124]) });
}

const gateM: Material = (ctx, out) => {
  const bar = Math.max(0.1, pxm(ctx) * 0.5);
  const t = ctx.t, s = ctx.s, len = ctx.info.len;
  if (t < 0.25 || t > ctx.info.height - 0.25 || s < 0.25 || s > len - 0.25 || Math.abs(s - len / 2) < 0.15 || Math.abs(t - 2.1) < 0.12 || fr(s / 0.5) * 0.5 < bar) { set(out, [70, 74, 80]); return; }
  out.a = 0;
};

function patrolCar(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => set(out, ctx.t > 0.5 && ctx.t < 0.68 ? [40, 110, 70] : WHITE, 1 + (grain(ctx) - 0.5) * 0.04);
  vehicle(sc, x, y, dir, [
    [-2.3, 2.3, -0.92, 0.92, 0.26, 1.0, body, sm(WHITE)],
    [-1.2, 0.8, -0.85, 0.85, 1.0, 1.42, tinted, sm(WHITE)],
    [-0.5, 0.1, -0.72, 0, 1.42, 1.62, neon(RED_L)],
    [-0.5, 0.1, 0, 0.72, 1.42, 1.62, neon([40, 90, 240])],
  ]);
}

function van(sc: Scene, x: number, y: number, dir: number): void {
  const body: Material = (ctx, out) => {
    if (ctx.t > 1.35 && ctx.t < 1.9) { set(out, fr(ctx.s / 0.4) < 0.3 ? WHITE : [46, 54, 62]); return; }
    set(out, ctx.t > 0.9 && ctx.t < 1.1 ? NAVY : WHITE, 1 + (grain(ctx) - 0.5) * 0.04);
  };
  vehicle(sc, x, y, dir, [[-2.8, 2.8, -1.0, 1.0, 0.3, 2.3, body, sm(WHITE)]]);
}

/** Shared ground: staff lot, sally road, gravel strip between fences; `inner` decals paint the compound. */
function prisonGround(sc: Scene, rng: Rng, inner: Decal[]): Stalls[] {
  const S = sc.S;
  const rows: Stalls[] = [
    { x0: 1.4, y0: 53, x1: 24.8, y1: 58, w: 2.6, alongX: true },
    { x0: 37.4, y0: 53, x1: 45.2, y1: 58, w: 2.6, alongX: true },
    { x0: 55, y0: 53, x1: 62.8, y1: 58, w: 2.6, alongX: true },
  ];
  const gap: Pred = (x, y) => x >= PO - 0.4 && x <= S - PO + 0.4 && y >= PO - 0.4 && y <= PYO + 0.4 && !(x > PIN + 0.3 && x < S - PIN - 0.3 && y > PIN + 0.3 && y < PYI - 0.3);
  const road = asphaltBase([88, 90, 94]);
  sc.ground(0, 0, S, S, layered(grassM(rng, [106, 146, 70]), [
    { p: inRect(45.8, PYI, 54.2, S), m: (ctx, out) => { if (Math.abs(ctx.t - 50.5) < 0.25) set(out, [236, 236, 228]); else road(ctx, out); } },
    { p: inRect(27, 52, 37, S), m: sidewalkM },
    { p: inRect(0.6, 52.4, S - 0.6, S), m: lotM(rows) },
    { p: gap, m: gravelM([176, 170, 156]) },
    ...inner,
    { p: inRect(PIN, PIN, S - PIN, PYI), m: grassM(rng, [118, 140, 82]) },
  ]));
  return rows;
}

/** Shared perimeter: double razor-wire fences, ground coil, towers, sally port, admin block, staff lot and bus. */
function prisonPerimeter(sc: Scene, rng: Rng, rows: Stalls[]): void {
  const S = sc.S;
  const fc: RGB = [170, 174, 178];
  const runs: Pt[][] = [
    [[23, PYO], [PO, PYO], [PO, PO], [S - PO, PO], [S - PO, PYO], [54, PYO]], [[41, PYO], [46, PYO]],
    [[23, PYI], [PIN, PYI], [PIN, PIN], [S - PIN, PIN], [S - PIN, PYI], [54, PYI]], [[41, PYI], [46, PYI]],
  ];
  for (const pts of runs) fence(sc, pts, 3.8, fc, 3.2, 0.38);
  const g = PIN - 0.55;
  coil(sc, g, g, g, PYI - 0.4, 0.42, 0.42);
  coil(sc, S - g, g, S - g, PYI - 0.4, 0.42, 0.42);
  coil(sc, g, g, S - g, g, 0.42, 0.42);
  coil(sc, g, PYI + 0.55, 23, PYI + 0.55, 0.42, 0.42);
  coil(sc, 54, PYI + 0.55, S - g, PYI + 0.55, 0.42, 0.42);
  const tm = (PO + PIN) / 2, ty = (PYI + PYO) / 2;
  for (const [x, y] of [[tm, tm], [S - tm, tm], [tm, ty], [S - tm, ty], [S / 2, tm], [tm, 24], [S - tm, 24]] as Pt[]) guardTower(sc, x, y, 11);
  // Sally port: vehicle trap with two barred gates under a floodlit canopy.
  for (const [x, y] of [[45.7, PYI - 0.3], [54.3, PYI - 0.3], [45.7, PYO + 0.3], [54.3, PYO + 0.3]] as Pt[]) post(sc, x, y, 0, 6.2, 0.4, sm([150, 152, 156]));
  sc.box(45.3, PYI - 0.7, 6.2, 54.7, PYO + 0.7, 6.75, { wall: hazardM(0.5), top: metalRoof([150, 154, 158]) });
  for (const y of [PYI, PYO]) wall2(sc, 46, y, 54, y, 0.05, 4.3, gateM);
  for (const x of [47, 53]) sc.box(x - 0.4, PYO + 0.3, 5.7, x + 0.4, PYO + 0.7, 6.2, { wall: lampMat, top: sm(DARK) });
  const booth: Material = (ctx, out) => {
    if (ctx.t > 1.1 && ctx.t < 2.3 && ctx.s > 0.3 && ctx.s < ctx.info.len - 0.3) { set(out, [70, 96, 116], 1.05); glow(out, WARM, 0.5); return; }
    set(out, [214, 210, 202], 0.96 + grain(ctx) * 0.06);
  };
  sc.box(55, 47.6, 0, 58.4, 50.6, 3, { wall: booth });
  sc.box(54.6, 47.2, 3, 58.8, 51, 3.35, { wall: sm([80, 82, 86]), top: sm([104, 106, 110]) });
  sc.box(54.4, 51.4, 0.9, 55.6, 51.6, 1.1, { wall: hazardM(0.3) });
  // Admin block straddling the fence lines, with portico, sign and flag.
  const seed = rng.int(0, 9999);
  const zA = 2 * FLOOR + 0.6;
  sc.box(23, 39.5, 0, 41, 52, zA, { wall: windows(concrete([216, 212, 204], FLOOR), standardWindows(rng, 2, { glass: [64, 84, 104], frame: [80, 80, 80], door: NAVY })) });
  flatTop(sc, rng, 23, 39.5, 41, 52, zA, sm([206, 202, 194]), 3);
  sc.box(28.5, 52, 3.2, 35.5, 54.4, 3.55, { wall: sm([200, 198, 192]), top: sm([214, 212, 206]) });
  for (const x of [28.9, 35.1]) post(sc, x, 54, 0, 3.2, 0.32, sm(CONC));
  sc.box(29, 52, 4.4, 35, 52.3, 5.7, { wall: sm(NAVY), front: signMat(NAVY, WHITE, seed, 4.4, 5.7) });
  flagpole(sc, 31, 59, 9.5, NAVY, [180, 30, 36]);
  for (const x of [27.8, 36.2]) for (const y of [56, 60]) shrub(sc, rng, x, y, 0.8);
  for (const x of [5, 11, 17, 43]) shrub(sc, rng, x, 49.5, 1.1, [70, 112, 50]);
  // Staff lot and transport.
  for (const r of rows) parkCars(sc, rng, r, 0.72);
  patrolCar(sc, 20, 61, 0);
  prisonBus(sc, 50, 57.6, 3);
  for (const x of [13, 41.5, 59]) lotLight(sc, x, 60.8, 8, true);
}

function federalPrison(sc: Scene, rng: Rng, v: number): void {
  const cellC: RGB = rng.pick([[204, 200, 190], [196, 190, 176], [210, 206, 198], [188, 186, 180]] as RGB[]);
  const inmate: RGB = [236, 112, 30];
  const conc = slabM([180, 176, 168], 3);
  if (v === 0) {
    // Campus: four cell blocks around a central exercise yard.
    const tcx = 32, tcy = 27.25, trx = 12.5, try_ = 7.6;
    const rows = prisonGround(sc, rng, [
      { p: onRing(tcx, tcy, trx, try_, 1.8), m: trackM(tcx, tcy, trx, try_, 1.8) },
      { p: inRect(25, 23.8, 31.6, 30.7), m: courtM(25, 23.8, 31.6, 30.7) },
      { p: inRect(32.4, 23.8, 39, 30.7), m: courtM(32.4, 23.8, 39, 30.7) },
      { p: inEll(tcx, tcy, trx - 0.9, try_ - 0.9), m: grassM(rng, [110, 150, 66]) },
      { p: inRect(17.5, 17.5, 46.5, 37), m: dirtM([164, 146, 116], 0.1) },
      { p: anyOf(onPath([[32, 39.5], [32, 37]], 2.4), onPath([[8, 16.2], [56, 16.2]], 2.2), onPath([[14.5, 27], [17.5, 27]], 2), onPath([[46.5, 27], [49.5, 27]], 2), onPath([[16, 38], [48, 38]], 1.8)), m: conc },
      { p: inRect(41.5, 37.6, 58.8, PYI), m: asphaltBase([88, 90, 94]) },
    ]);
    prisonPerimeter(sc, rng, rows);
    cellBlock(sc, rng, 7, 6.6, 27, 14.2, 3, cellC);
    cellBlock(sc, rng, 37, 6.6, 57, 14.2, 3, cellC);
    cellBlock(sc, rng, 7, 18, 14.5, 37, 3, cellC);
    cellBlock(sc, rng, 49.5, 18, 57, 37, 3, cellC);
    // Kitchen/boiler house with a stack.
    sc.box(29, 6.6, 0, 35, 15, 6.2, { wall: cladding([170, 172, 168], 0.8, 0.2) });
    flatTop(sc, rng, 29, 6.6, 35, 15, 6.2, sm([170, 172, 168]), 1);
    sc.cylinder(33.6, 8.2, 0, 16, 0.7, (ctx, out) => set(out, ctx.t > 14.6 ? [50, 50, 52] : [176, 170, 162], 0.95 + grain(ctx) * 0.08), sm([30, 30, 32]));
    // Programs building (chapel/school) by the front fence.
    sc.box(7, 38.6, 0, 21, 42.2, 4.2, { wall: ribbon(concrete([214, 210, 200], 4.2), [70, 90, 110], 4.2, 1) });
    flatTop(sc, rng, 7, 38.6, 21, 42.2, 4.2, sm([206, 202, 194]), 1);
    // Yard fence, weight shelter, tables, inmates.
    fence(sc, [[32 - 1.2, 37], [17.5, 37], [17.5, 17.5], [46.5, 17.5], [46.5, 37], [33.2, 37]], 3.2, [150, 152, 156], 4);
    for (const [x, y] of [[41.6, 32.6], [45.4, 32.6], [41.6, 36], [45.4, 36]] as Pt[]) post(sc, x, y, 0, 2.6, 0.15, sm(STEEL));
    sc.box(41.2, 32.2, 2.6, 45.8, 36.4, 2.85, { wall: sm([120, 124, 128]), top: metalRoof([150, 154, 158]) });
    for (const [x, y] of [[19.5, 34.5], [22.5, 35], [44, 20], [20, 20]] as Pt[]) bench(sc, x, y, true);
    for (const [x, y] of [[27, 26], [29.5, 28.5], [35, 25], [37.5, 29], [33, 21.2], [24, 33.6], [40.2, 33.2], [43.5, 34.4], [20.5, 24], [30, 33.4], [44.5, 22.5], [26.5, 20.3]] as Pt[]) person(sc, rng, x, y, inmate);
    for (const [x, y] of [[16, 16.4], [48, 16.4], [16.2, 38.2], [47.8, 38.2]] as Pt[]) floodMast(sc, x, y, 13);
    van(sc, 50, 40.4, 0);
  } else {
    // Telephone-pole plan: a long spine corridor with cell wings branching off both sides.
    const wings: [number, number][] = [[6.5, 12.5], [18.5, 24.5], [30.5, 36.5]];
    const rows = prisonGround(sc, rng, [
      { p: inRect(50.8, 7, 57.8, 21), m: courtM(50.8, 7, 57.8, 21) },
      { p: inRect(50.8, 23, 57.8, 37), m: courtM(50.8, 23, 57.8, 37) },
      { p: inRect(50.2, 6, 58.4, 37.4), m: conc },
      { p: anyOf(inRect(6, 13.6, 29.5, 17.4), inRect(6, 25.6, 29.5, 29.4)), m: dirtM([164, 146, 116], 0.1) },
      { p: inRect(41, 37.6, 58.8, PYI), m: asphaltBase([88, 90, 94]) },
      { p: onPath([[34.5, 15.5], [48, 15.5], [48, 27.5], [34.5, 27.5]], 1.6), m: conc },
    ]);
    prisonPerimeter(sc, rng, rows);
    const spineC = concrete([210, 206, 198], FLOOR);
    sc.box(29.5, 6, 0, 34.5, 39.5, 2 * FLOOR + 0.4, { wall: ribbon(spineC, [70, 90, 110], FLOOR, 2, 0, 0.3, 1.4, 0.4) });
    flatTop(sc, rng, 29.5, 6, 34.5, 39.5, 2 * FLOOR + 0.4, sm([206, 202, 194]), 2);
    for (const [y0, y1] of wings) {
      cellBlock(sc, rng, 6.5, y0, 29.5, y1, 3, cellC);
      cellBlock(sc, rng, 34.5, y0, 48, y1, 3, cellC);
    }
    // Control hub with a glazed observation cab over the spine.
    sc.box(28.5, 20.5, 0, 35.5, 26.5, 10, { wall: concrete(scale(cellC, 1.03), 3.3) });
    const cab: Material = (ctx, out) => { if (ctx.s % 1.2 > 0.14) { set(out, [70, 100, 120], 0.9 + (ctx.t - 10) * 0.1); glow(out, WARM, 0.6); return; } set(out, DARK); };
    sc.box(29.5, 21.5, 10, 34.5, 25.5, 12.4, { wall: cab });
    sc.box(29, 21, 12.4, 35, 26, 12.8, { wall: sm([80, 82, 86]), top: sm([104, 106, 110]) });
    post(sc, 32, 23.5, 12.8, 16, 0.1, sm([190, 190, 194]));
    // Gymnasium with a barrel roof by the front fence.
    sc.box(7, 38, 0, 22, 42.2, 5.2, { wall: concrete([206, 200, 188], 2.6) });
    barrelRoof(sc, 7, 38, 22, 42.2, 5.2, 1.3, metalRoof([150, 156, 160]), concrete([206, 200, 188], 2.6), true, 7, 0.2);
    // Rec yard fence, tables and inmates.
    fence(sc, [[50.2, 6], [58.4, 6], [58.4, 37.4], [50.2, 37.4], [50.2, 6]], 3.2, [150, 152, 156], 4);
    fence(sc, [[6, 13.4], [6, 17.6]], 3, [150, 152, 156], 4);
    fence(sc, [[6, 25.4], [6, 29.6]], 3, [150, 152, 156], 4);
    for (const [x, y] of [[12, 15.5], [20, 15.5], [16, 27.5], [24, 27.5]] as Pt[]) bench(sc, x, y, true);
    for (const [x, y] of [[53, 12], [55.5, 15], [52, 18.5], [56, 26], [53.5, 30], [55, 34], [10, 15], [14.5, 16.4], [22, 14.6], [18.5, 28.4], [26, 26.4], [40, 16], [44, 28]] as Pt[]) person(sc, rng, x, y, inmate);
    for (const [x, y] of [[49.2, 16.5], [49.2, 28.5], [24, 38.2], [5.6, 21]] as Pt[]) floodMast(sc, x, y, 13);
    van(sc, 46, 40.4, 0);
    van(sc, 53, 40.4, 2);
  }
}

// ======================================================================= TOXIC DUMP

const BARRELS: RGB[] = [[226, 182, 34], [226, 182, 34], [226, 182, 34], [214, 170, 30], [70, 132, 58], [70, 132, 58], [84, 140, 50], [128, 70, 40], [52, 92, 160], [44, 44, 46]];

/** Sickly toxic liquid: glossy chartreuse with murky swirls, foam streaks and bubbles. */
function toxicM(base: RGB): Material {
  const murk = mix(base, [52, 62, 16], 0.62), hi = mix(base, [240, 250, 150], 0.55);
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const sw = Math.sin(s * 0.55 + Math.sin(t * 0.4) * 2.2) * Math.sin(t * 0.7 - s * 0.25 + 1.3);
    const g = grain(ctx, 6);
    let c: RGB = mix(base, murk, Math.max(0, -sw) * 0.9);
    if (sw > 0.62) c = mix(base, hi, (sw - 0.62) * 2.2);
    const foam = Math.abs(Math.sin(s * 0.3 + t * 0.8 + Math.sin(s * 0.9) * 0.6)) < 0.05;
    if (foam && h01(Math.floor(s / 0.8), Math.floor(t / 0.8), 23) > 0.4) c = [206, 210, 150];
    set(out, c, 1 + (g - 0.5) * 0.06 + (g > 0.99 ? 0.3 : 0));
    glow(out, [120, 220, 30], 0.5);
    out.unlit = true;
  };
}

/** Oily black-green sludge with iridescent sheen blotches. */
const sludgeM: Material = (ctx, out) => {
  const s = ctx.s, t = ctx.t;
  const cx = Math.floor(s / 2.6), cy = Math.floor(t / 2.6);
  const h = h01(cx, cy, 29);
  let c: RGB = [62, 66, 40];
  if (h > 0.8) {
    const ox = (cx + 0.3 + h01(cx, cy, 30) * 0.4) * 2.6, oy = (cy + 0.3 + h01(cx, cy, 31) * 0.4) * 2.6;
    const d = Math.hypot((s - ox) * 0.6, (t - oy) * 1.5) / (0.5 + (h - 0.8) * 4);
    if (d < 1) {
      const band = fr(d * 2.2 + h * 3);
      c = band < 0.33 ? [118, 82, 140] : band < 0.66 ? [70, 140, 132] : [176, 160, 70];
    }
  } else if (Math.sin(s * 0.5 + t * 0.35) > 0.85) c = [84, 88, 52];
  set(out, c, 0.92 + grain(ctx, 3) * 0.14);
};

/** Black HDPE liner with welded seams and wrinkles. */
const linerM: Material = (ctx, out) => {
  const seam = fr(ctx.s / 5) < Math.max(0.03, pxm(ctx) * 0.25 / 5);
  set(out, [46, 48, 52], (seam ? 1.35 : 1) * (0.94 + Math.sin(ctx.s * 2.1 + ctx.t * 1.3) * 0.04 + grain(ctx, 3) * 0.06));
};

/** Barren, blighted ground: dead grass, bare dirt, weed tufts and chemical stains. */
const blightM: Material = (ctx, out) => {
  const s = ctx.s, t = ctx.t;
  const n1 = h01(Math.floor(s / 2.2), Math.floor(t / 2.2), 71), n2 = h01(Math.floor(s / 0.8), Math.floor(t / 0.8), 72);
  let c: RGB = n1 < 0.35 ? [150, 144, 96] : n1 < 0.72 ? [160, 142, 106] : [134, 130, 88];
  if (n2 > 0.94) c = [104, 124, 58];
  const st = stain(s + 40, t, 0.3, 77);
  if (st < 1 && n1 > 0.6) c = mix(c, [168, 176, 60], 0.5);
  set(out, c, (0.9 + grain(ctx) * 0.18) * st);
};

function barrelM(c: RGB, hz: boolean): Material {
  return (ctx, out) => {
    const t = ctx.t;
    if (Math.abs(t - 0.3) < 0.05 || Math.abs(t - 0.62) < 0.05) { set(out, scale(c, 0.68)); return; }
    if (hz && t > 0.38 && t < 0.54) { set(out, fr(ctx.s * 1.6 + t * 4) < 0.5 ? YEL : DARK); return; }
    const rust = h01(Math.floor(ctx.s * 3), Math.floor(t * 6), 41 + ctx.info.seed) > 0.86;
    set(out, rust ? [134, 76, 40] : c, 0.94 + grain(ctx) * 0.1);
  };
}

/** One 4-barrel pallet, optionally double stacked. */
function pallet(sc: Scene, rng: Rng, x: number, y: number, levels: number): void {
  sc.box(x - 0.66, y - 0.66, 0, x + 0.66, y + 0.66, 0.14, { wall: sm([140, 110, 72], 0.12), top: sm([158, 126, 84], 0.12) });
  const c = rng.pick(BARRELS);
  const m = barrelM(c, c[0] > 200 && c[2] < 60);
  const cap = sm(scale(c, 0.82));
  for (let l = 0; l < levels; l++) {
    const z = 0.14 + l * 0.92;
    for (const [dx, dy] of [[-0.32, -0.32], [0.32, -0.32], [-0.32, 0.32], [0.32, 0.32]]) {
      if (l > 0 && rng.chance(0.12)) continue;
      sc.cylinder(x + dx, y + dy, z, 0.9, 0.3, m, cap);
    }
  }
}

/** Rows of pallets: rows run along x (alongX) or y, `deep` pallets thick. */
function barrelRows(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, alongX: boolean, pitch: number, maxLv: number, puddles: Pt[]): void {
  const A0 = alongX ? x0 : y0, A1 = alongX ? x1 : y1;
  const B0 = alongX ? y0 : x0, B1 = alongX ? y1 : x1;
  for (let b = B0 + 0.7; b + 2.1 <= B1 + 0.01; b += pitch) {
    for (let a = A0 + 0.7; a + 0.7 <= A1 + 0.01; a += 1.5) {
      for (const db of [0, 1.42]) {
        if (rng.chance(0.08)) { if (rng.chance(0.4)) puddles.push(alongX ? [a, b + db] : [b + db, a]); continue; }
        const lv = 1 + (rng.chance(0.6) ? 1 : 0) + (maxLv > 2 && rng.chance(0.3) ? 1 : 0);
        pallet(sc, rng, alongX ? a : b + db, alongX ? b + db : a, Math.min(maxLv, lv));
      }
    }
  }
}

/** Fallen barrel lying on its side. */
function tippedBarrel(sc: Scene, rng: Rng, x: number, y: number, z = 0): void {
  const c = rng.pick(BARRELS);
  if (rng.chance(0.5)) hcyl(sc, true, x - 0.45, x + 0.45, y, z + 0.3, 0.3, barrelM(c, false), sm(scale(c, 0.8)), 8);
  else hcyl(sc, false, y - 0.45, y + 0.45, x, z + 0.3, 0.3, barrelM(c, false), sm(scale(c, 0.8)), 8);
}

/** Lined containment cell: outer berm, gravel crest, liner slope and the liquid surface. */
function cellPit(sc: Scene, x0: number, y0: number, x1: number, y1: number, liquid: Material): void {
  const H = 1.8, lz = 0.42;
  frustum(sc, x0, y0, x1, y1, 0, 1.4, H, dirtM([150, 132, 96], 0.15));
  const crest = gravelM([168, 160, 140]);
  sc.flat(x0 + 1.4, y0 + 1.4, x1 - 1.4, y0 + 2.2, H, crest);
  sc.flat(x0 + 1.4, y1 - 2.2, x1 - 1.4, y1 - 1.4, H, crest);
  sc.flat(x0 + 1.4, y0 + 2.2, x0 + 2.2, y1 - 2.2, H, crest);
  sc.flat(x1 - 2.2, y0 + 2.2, x1 - 1.4, y1 - 2.2, H, crest);
  frustum(sc, x0 + 3.6, y0 + 3.6, x1 - 3.6, y1 - 3.6, lz - 0.02, -1.4, H, linerM);
  sc.flat(x0 + 3.5, y0 + 3.5, x1 - 3.5, y1 - 3.5, lz, liquid);
}

function monitorWell(sc: Scene, x: number, y: number): void {
  sc.box(x - 0.7, y - 0.7, 0, x + 0.7, y + 0.7, 0.12, { wall: sm(CONC), top: sm([196, 192, 184]) });
  sc.cylinder(x, y, 0.12, 0.85, 0.17, sm([226, 226, 220]), sm(YEL));
  const bol: Material = (ctx, out) => set(out, fr(ctx.t / 0.25) < 0.5 ? YEL : DARK);
  for (const [dx, dy] of [[-0.55, -0.55], [0.55, -0.55], [-0.55, 0.55], [0.55, 0.55]]) sc.cylinder(x + dx, y + dy, 0, 1.0, 0.07, bol, sm(YEL));
}

/** Warning plate mounted on a fence line (both faces show the hazard symbol). */
function warnPlate(sc: Scene, x: number, y: number, alongX: boolean, w = 1.0, z0 = 1.3): void {
  const m = hazardSignM(z0, z0 + w);
  if (alongX) sc.box(x - w / 2, y - 0.04, z0, x + w / 2, y + 0.04, z0 + w, { wall: sm(YEL), front: m, back: m });
  else sc.box(x - 0.04, y - w / 2, z0, x + 0.04, y + w / 2, z0 + w, { wall: sm(YEL), left: m, right: m });
}

/** High fence with razor coil, hazard plates every ~9 m and a gate gap on the front (gx0..gx1). */
function hazFence(sc: Scene, gx0: number, gx1: number): void {
  const S = sc.S, m = 0.8;
  fence(sc, [[gx0, S - m], [m, S - m], [m, m], [S - m, m], [S - m, S - m], [gx1, S - m]], 3.4, [150, 154, 150], 3.2, 0.3);
  for (let a = 6; a < S - 4; a += 9) {
    warnPlate(sc, a, m - 0.12, true);
    warnPlate(sc, m - 0.12, a, false);
    warnPlate(sc, S - m + 0.12, a, false);
    if (a < gx0 - 1.5 || a > gx1 + 1.5) warnPlate(sc, a, S - m + 0.12, true);
  }
}

/** Vertical chemical tank with a hazard band, ladder stripe and grime. */
function chemTank(sc: Scene, x: number, y: number, r: number, h: number, c: RGB): void {
  const m: Material = (ctx, out) => {
    const t = ctx.t;
    if (t > h * 0.72 && t < h * 0.82) { set(out, fr(ctx.s * r * 0.8 + t * 0.8) < 0.5 ? YEL : DARK); return; }
    if (Math.abs(ctx.s - 0.6) < 0.12) { set(out, [70, 72, 76]); return; }
    const grime = t < 1.4 ? 0.8 + t * 0.14 : 1;
    set(out, t < 1.4 && h01(Math.floor(ctx.s * 6), 1, 9) > 0.6 ? mix(c, [150, 170, 60], 0.5) : c, grime * (0.95 + grain(ctx) * 0.08));
  };
  sc.cylinder(x, y, 0, h, r, m, sm(scale(c, 0.92)));
  sc.cylinder(x, y, h, 0.5, r * 0.3, sm(STEEL), sm([90, 94, 98]));
}

function excavator(sc: Scene, x: number, y: number, dir: number, reach: number, z = 0): void {
  const Y: RGB = [232, 176, 40];
  const cabM: Material = (ctx, out) => { if (ctx.t > z + 2.3) set(out, [60, 76, 92]); else set(out, Y, 0.95 + grain(ctx) * 0.08); };
  vehicle(sc, x, y, dir, [
    [-2.0, 2.0, -1.5, -0.8, z, z + 0.9, tireM], [-2.0, 2.0, 0.8, 1.5, z, z + 0.9, tireM],
    [-1.6, 1.4, -1.25, 1.25, z + 0.9, z + 1.9, sm(Y), sm(scale(Y, 0.9))],
    [-0.2, 1.3, 0.1, 1.2, z + 1.9, z + 3.1, cabM, sm(Y)],
    [-1.9, -1.0, -1.2, 1.2, z + 0.9, z + 2.3, sm(scale(Y, 0.8))],
  ]);
  const d = dir & 3;
  const fx = d === 0 ? 1 : d === 2 ? -1 : 0, fy = d === 1 ? 1 : d === 3 ? -1 : 0;
  const ox = -fy * -0.4, oy = fx * -0.4;
  const P = (a: number, zz: number): Vec3 => [x + fx * a + ox, y + fy * a + oy, zz];
  const ym = sm(Y);
  beam(sc, P(0.9, z + 1.9), P(reach * 0.55, z + 4.8), 0.5, 0.55, ym);
  beam(sc, P(reach * 0.55, z + 4.8), P(reach, z + 1.0), 0.4, 0.45, ym);
  const [bx, by] = [x + fx * reach + ox, y + fy * reach + oy];
  sc.box(bx - 0.5, by - 0.5, z + 0.2, bx + 0.5, by + 0.5, z + 1.0, { wall: sm([70, 70, 72]), top: sm([90, 90, 92]) });
}

/** Personnel decontamination: tent, shower frame, basin and drums. */
function deconTent(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const tent: Material = (ctx, out) => {
    if (ctx.info.side === 'front' && Math.abs(ctx.s - ctx.info.len / 2) < 0.7 && ctx.t < 2.0) { set(out, [40, 44, 48]); return; }
    set(out, ctx.t < 0.5 ? YEL : [238, 236, 226], 0.95 + grain(ctx) * 0.06);
  };
  sc.box(x0, y0, 0, x1, y1, 2.3, { wall: tent });
  sc.gable(x0, y0, x1, y1, 2.3, 1.1, true, solid([236, 234, 224], 0.04), tent, 0.15);
  const pipe = sm([214, 214, 210]);
  const sx = (x0 + x1) / 2, sy = y1 + 2.2;
  for (const [dx, dy] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) post(sc, sx + dx, sy + dy, 0, 2.4, 0.08, pipe);
  sc.box(sx - 0.95, sy - 0.95, 2.35, sx + 0.95, sy + 0.95, 2.45, { wall: pipe });
  sc.cylinder(sx, sy, 0, 0.3, 0.8, sm([230, 120, 40]), toxicM([120, 170, 40]));
  for (let i = 0; i < 4; i++) sc.cylinder(x0 + 0.4 + i * 0.7, y1 + 4.6, 0, 0.9, 0.3, barrelM([52, 92, 160], false), sm([44, 78, 140]));
  void rng;
}

/** Truck wash arch with spray bars spanning x0..x1 at y. */
function washArch(sc: Scene, x0: number, x1: number, y: number): void {
  const fr_ = sm([214, 214, 210]);
  post(sc, x0, y, 0, 4.8, 0.3, fr_);
  post(sc, x1, y, 0, 4.8, 0.3, fr_);
  sc.box(x0 - 0.15, y - 0.15, 4.5, x1 + 0.15, y + 0.15, 4.9, { wall: hazardM(0.4), top: fr_ });
  for (let x = x0 + 0.6; x < x1 - 0.4; x += 0.6) sc.cylinder(x, y, 3.6, 0.9, 0.18, waterJet, waterJet);
}

function officeTrailer(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const w = ribbon(cladding([226, 224, 216]), [70, 92, 110], 3, 1, 0.3, 0.38, 1.2, 0.5);
  sc.box(x0, y0, 0.4, x1, y1, 3.2, { wall: w, top: metalRoof([196, 196, 190]) });
  sc.box(x0 + 0.1, y0 + 0.1, 0, x1 - 0.1, y1 - 0.1, 0.4, { wall: sm([70, 70, 72]) });
  sc.box((x0 + x1) / 2 - 0.7, y1, 0, (x0 + x1) / 2 + 0.7, y1 + 1, 0.4, { wall: sm(STEEL), top: sm([150, 154, 158]) });
  carAt(sc, rng, x1 + 1.6, (y0 + y1) / 2, 1);
}

function toxicDump(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const puddles: Pt[] = [];
  const toxicC: RGB = rng.pick([[158, 196, 22], [176, 200, 30], [140, 190, 40]] as RGB[]);
  const road = asphaltBase([96, 94, 88], 0.4);
  const puddleM = toxicM(toxicC);
  const concM = slabM([170, 166, 154], 3, 0.4);
  const deconM = (x0: number, y0: number, x1: number, y1: number): Decal => ({
    p: inRect(x0, y0, x1, y1),
    m: (ctx, out) => {
      const e = Math.min(ctx.s - x0, x1 - ctx.s, ctx.t - y0, y1 - ctx.t);
      if (e < 0.6) hazardM(0.5)(ctx, out); else slabM([196, 194, 186], 3, 0.1)(ctx, out);
    },
  });
  if (v === 0) {
    // Barrel yard (first, so leak puddles are known for the ground decals).
    const yardSc = { x0: 3.4, y0: 26.4, x1: 24.6, y1: 44.6 };
    const g: Decal[] = [];
    const mkGround = (): void => {
      const pz: Pred = (x, y) => puddles.some(([px, py]) => ((x - px) / 1.3) ** 2 + ((y - py) / 0.9) ** 2 < 1);
      sc.ground(0, 0, S, S, layered(blightM, [
        { p: anyOf(pz, inEll(27, 34, 1.6, 1.0), inEll(36.5, 39.5, 2.2, 1.2), inEll(58, 50, 1.8, 1.1), inEll(10, 49, 2.4, 1.3)), m: puddleM },
        deconM(14, 46, 26.6, 61.6),
        { p: anyOf(onPath([[30, S], [30, 23.4]], 6), onPath([[2.6, 23.6], [61.4, 23.6]], 4.4)), m: road },
        { p: inRect(yardSc.x0, yardSc.y0, yardSc.x1, yardSc.y1), m: concM },
        { p: inRect(38.4, 39.8, 57.8, 47.2), m: slabM([150, 150, 140], 2, 0.5) },
        { p: inRect(36.6, 25.6, 57.4, 38.6), m: concM },
        ...g,
      ]));
    };
    barrelRows(sc, rng, yardSc.x0, yardSc.y0, yardSc.x1, yardSc.y1, true, 4.4, 2, puddles);
    mkGround();
    for (const [x, y] of [[26.2, 33.4], [27.6, 34.8], [10.5, 48.6]] as Pt[]) tippedBarrel(sc, rng, x, y);
    // Containment cells: green liquor with floating drums; oily sludge with an excavator.
    cellPit(sc, 3.4, 3.4, 30.4, 21.2, toxicM(toxicC));
    cellPit(sc, 33.6, 3.4, 60.6, 21.2, sludgeM);
    for (const [x, y] of [[12, 10], [19.5, 14.5], [24, 8.5], [9, 16]] as Pt[]) tippedBarrel(sc, rng, x, y, 0.2);
    sc.box(15, 11, 0.42, 17.6, 13.2, 0.75, { wall: sm([230, 120, 40]), top: sm([214, 214, 210]) });
    sc.ellipsoid(16.3, 12.1, 0.95, 1.1, 1.1, 0.5, (ctx, out) => set(out, [236, 240, 214], 0.9 + grain(ctx) * 0.15));
    sc.box(26.6, 4.6, 1.8, 28.4, 6.6, 3.4, { wall: cladding([200, 200, 192]), top: sm([150, 150, 146]) });
    rod(sc, [27.5, 6.6, 2.2], [24.5, 9.5, 0.5], 0.22, sm([90, 96, 100]));
    excavator(sc, 47, 19.4, 3, 7.5, 1.8);
    // Pipe rack from the shed to the sludge cell, crossing the road.
    for (const y of [22.0, 25.4]) for (const x of [46.4, 48.4]) post(sc, x, y, 0, 2.6, 0.18, sm(STEEL));
    for (const x of [46.8, 48]) rod(sc, [x, 19.6, 2.7], [x, 27, 2.7], 0.3, sm(x < 47 ? [90, 120, 80] : [200, 170, 60]));
    // Treatment shed: grimy cladding, rusty gable roof, open roll door, vent stack.
    const shedW = doorsM(cladding([186, 184, 160], 0.8, 0.5), ['front'], [[5, 4, 4.2, null], [13, 3.2, 3.8, [176, 150, 70]]]);
    sc.box(38, 27, 0, 56, 37.6, 6.4, { wall: shedW });
    sc.gable(38, 27, 56, 37.6, 6.4, 2.0, true, metalRoof([140, 92, 64]), cladding([186, 184, 160]), 0.4);
    sc.cylinder(52.5, 29.5, 0, 13, 0.6, (ctx, out) => set(out, ctx.t > 11 ? [60, 62, 58] : mix([180, 176, 166], [150, 170, 70], Math.max(0, (ctx.t - 6) / 7) * 0.6), 0.95 + grain(ctx) * 0.08), sm([30, 30, 30]));
    // Bunded chemical tanks with a catwalk.
    for (const [x0, y0, x1, y1] of [[38.4, 39.8, 57.8, 40.1], [38.4, 46.9, 57.8, 47.2], [38.4, 39.8, 38.7, 47.2], [57.5, 39.8, 57.8, 47.2]]) sc.box(x0, y0, 0, x1, y1, 1.0, { wall: concrete([176, 172, 164], 1), top: sm([190, 186, 178]) });
    const tc: RGB = rng.pick([[214, 214, 206], [120, 150, 90], [200, 190, 150]] as RGB[]);
    for (const x of [42, 48.1, 54.2]) chemTank(sc, x, 43.5, 2.4, 6.2, tc);
    sc.box(42, 43.1, 6.2, 54.2, 43.9, 6.4, { wall: sm(STEEL), top: sm([150, 154, 158]) });
    wall2(sc, 42, 43.1, 54.2, 43.1, 6.4, 7.3, railM(YEL, 6.4, 0.9, 1.2));
    // Decontamination pad with a wash arch, tanker, tent and shower.
    tanker(sc, 22.6, 53.6, 1, [222, 220, 210]);
    washArch(sc, 20.6, 24.8, 50.4);
    deconTent(sc, rng, 14.6, 46.8, 18.8, 51.4);
    tanker(sc, 47, 51, 0, [226, 182, 34], [60, 90, 150]);
    officeTrailer(sc, rng, 37, 54.4, 45.4, 57.8);
    for (const [x, y] of [[2.6, 24.8], [32, 2.2], [61.4, 24.8], [2.6, 50], [61.4, 52], [32, 23.6], [12, 61.6], [61.4, 38]] as Pt[]) monitorWell(sc, x, y);
    for (const [x, y] of [[59.6, 59], [4.4, 59.4], [59.8, 31.6]] as Pt[]) deadTree(sc, rng, x, y);
  } else {
    // One big lined lagoon, barrel columns and roll-off bins, a shed with tanks and an incinerator stack.
    const by = { x0: 46.6, y0: 3, x1: 61.4, y1: 27 };
    barrelRows(sc, rng, by.x0, by.y0, by.x1, by.y1, false, 4.8, 3, puddles);
    const pz: Pred = (x, y) => puddles.some(([px, py]) => ((x - px) / 0.9) ** 2 + ((y - py) / 1.3) ** 2 < 1);
    sc.ground(0, 0, S, S, layered(blightM, [
      { p: anyOf(pz, inEll(45, 36, 1.8, 1.1), inEll(22, 36.5, 2.6, 1.2), inEll(6, 54, 1.6, 1.0), inEll(55, 44.6, 2, 1.2)), m: puddleM },
      deconM(38, 47.4, 52.6, 61.6),
      { p: anyOf(onPath([[32, S], [32, 36]], 6), onPath([[2.6, 36.4], [61.4, 36.4]], 4.4)), m: road },
      { p: inRect(by.x0, by.y0, by.x1, by.y1), m: concM },
      { p: inRect(46.6, 28.6, 61.4, 34.4), m: concM },
      { p: inRect(3, 39.4, 27, 52.6), m: concM },
    ]));
    cellPit(sc, 3, 3, 44.4, 33.6, toxicM(toxicC));
    for (const [x, y] of [[14, 12], [30, 22], [36, 9], [10, 26], [22, 8]] as Pt[]) tippedBarrel(sc, rng, x, y, 0.2);
    for (const [x, y] of [[17, 18], [31, 13]] as Pt[]) {
      sc.box(x - 1.2, y - 1.2, 0.42, x + 1.2, y + 1.2, 0.72, { wall: sm([230, 120, 40]), top: sm([214, 214, 210]) });
      sc.ellipsoid(x, y, 0.9, 1.4, 1.4, 0.55, (ctx, out) => set(out, [236, 240, 214], 0.9 + grain(ctx) * 0.15));
    }
    rod(sc, [23.6, 35, 1.9], [23.6, 29, 0.5], 0.4, sm([96, 100, 104]));
    for (let i = 0; i < 3; i++) {
      const x0 = 47.4 + i * 4.8;
      const bin: Material = (ctx, out) => set(out, [56, 104, 72], fr(ctx.s / 0.9) < 0.15 ? 0.82 : 0.96 + grain(ctx) * 0.06);
      sc.box(x0, 29, 0, x0 + 4, 34, 1.6, { wall: bin });
      sc.flat(x0 + 0.15, 29.15, x0 + 3.85, 33.85, 1.35, i === 1 ? sludgeM : dirtM([120, 110, 60], 0.4));
    }
    const shedW = doorsM(cladding([170, 176, 168], 0.8, 0.5), ['front'], [[4, 3.4, 3.8, null]]);
    sc.box(3.6, 40, 0, 15.6, 51.6, 5.8, { wall: shedW });
    sc.gable(3.6, 40, 15.6, 51.6, 5.8, 1.6, false, metalRoof([132, 96, 70]), cladding([170, 176, 168]), 0.4);
    const tc: RGB = rng.pick([[214, 214, 206], [120, 150, 90]] as RGB[]);
    for (const y of [42.6, 48.6]) chemTank(sc, 19.4, y, 2.1, 5.4, tc);
    sc.cylinder(24.6, 46, 0, 2.6, 1.8, cladding([150, 150, 146]), sm([90, 92, 96]));
    sc.cylinder(24.6, 46, 2.6, 15, 0.8, (ctx, out) => set(out, ctx.t > 12.5 ? [46, 46, 46] : [176, 170, 160], 0.95 + grain(ctx) * 0.08), sm([24, 24, 24]));
    rod(sc, [19.4, 45.6, 4.4], [24.6, 45.6, 2.2], 0.3, sm([200, 170, 60]));
    tanker(sc, 45.4, 54.6, 1, [222, 220, 210]);
    washArch(sc, 43.4, 47.6, 51.2);
    deconTent(sc, rng, 48.6, 48.2, 52.4, 52.6);
    tanker(sc, 15, 56, 0, [226, 182, 34], [60, 90, 150]);
    officeTrailer(sc, rng, 4, 57, 10.5, 60.6);
    excavator(sc, 40, 35.6, 2, 6.5);
    for (const [x, y] of [[2.6, 36], [46, 1.8], [61.4, 30], [24, 2], [61.4, 50], [2.6, 20], [30, 61.6]] as Pt[]) monitorWell(sc, x, y);
    for (const [x, y] of [[59.4, 59.4], [27.2, 55], [59.8, 40.6]] as Pt[]) deadTree(sc, rng, x, y);
    for (const [x, y] of [[45.2, 36.8], [21, 36], [55.8, 44.2]] as Pt[]) tippedBarrel(sc, rng, x, y);
  }
  const gx0 = v === 0 ? 26 : 28, gx1 = gx0 + 8;
  hazFence(sc, gx0, gx1);
  // Gate: big hazard sign, open sliding panel, barrier arm.
  sc.box(gx1 + 1.2, S - 2.6, 1.2, gx1 + 4.2, S - 2.4, 4.2, { wall: sm(YEL), front: hazardSignM(1.2, 4.2), back: hazardSignM(1.2, 4.2) });
  for (const x of [gx1 + 1.4, gx1 + 4.0]) post(sc, x, S - 2.5, 0, 4.3, 0.14, sm(STEEL));
  wall2(sc, gx1 + 0.2, S - 1.4, gx1 + 8, S - 1.4, 0.05, 3.2, gateM);
  sc.box(gx0 + 0.3, S - 3.2, 0.9, gx1 - 1.2, S - 3.0, 1.15, { wall: hazardM(0.3, [230, 50, 40], WHITE) });
  post(sc, gx0 + 0.3, S - 3.1, 0, 1.2, 0.3, sm([200, 200, 196]));
}

// ======================================================================= MISSILE RANGE

/** Dry scrubland: khaki dirt, dry grass patches and olive bush specks. */
const scrubM: Material = (ctx, out) => {
  const s = ctx.s, t = ctx.t;
  const n1 = h01(Math.floor(s / 3), Math.floor(t / 3), 81);
  let c: RGB = n1 < 0.5 ? [170, 158, 108] : n1 < 0.8 ? [156, 152, 98] : [180, 166, 122];
  if (h01(Math.floor(s / 1.1), Math.floor(t / 1.1), 82) > 0.9) c = [112, 120, 70];
  set(out, c, 0.92 + grain(ctx, 4) * 0.14);
};

/** Runway with edge lines, threshold bars, touchdown marks and centre dashes. */
function runwayM(x0: number, y0: number, x1: number, y1: number, alongX: boolean): Material {
  const hl = (alongX ? x1 - x0 : y1 - y0) / 2, hw = (alongX ? y1 - y0 : x1 - x0) / 2;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return (ctx, out) => {
    const a = alongX ? ctx.s - cx : ctx.t - cy, b = alongX ? ctx.t - cy : ctx.s - cx;
    const A = Math.abs(a), B = Math.abs(b);
    const lw = Math.max(0.2, pxm(ctx) * 0.5);
    const white = (B > hw - 0.6 && B < hw - 0.6 + lw)
      || (A > hl - 5 && A < hl - 1.2 && B < hw - 1.0 && fr(B / 0.9) < 0.5)
      || (B < lw * 0.6 && A < hl - 7 && fr(a / 6) < 0.5)
      || (A > hl - 14 && A < hl - 10 && B > 1.2 && B < 2.4);
    if (white) { set(out, [232, 232, 224]); return; }
    set(out, [112, 112, 108], (0.95 + grain(ctx, 9) * 0.08) * stain(ctx.s, ctx.t, 0.25, 33));
  };
}

/** Blast scorch darkening around a launch point over a base surface. */
function scorchM(cx: number, cy: number, r: number, base: Material): Material {
  return (ctx, out) => {
    base(ctx, out);
    const d = Math.hypot(ctx.s - cx, ctx.t - cy) / (r * (0.85 + h01(Math.floor(Math.atan2(ctx.t - cy, ctx.s - cx) * 4), 1, 5) * 0.3));
    if (d < 1) {
      const k = 0.3 + 0.7 * d * d + (grain(ctx, 8) - 0.5) * 0.1;
      out.r *= k; out.g *= k; out.b *= k;
    }
  };
}
const trenchM: Material = (ctx, out) => set(out, [44, 40, 38], fr(ctx.t / 1.2) < 0.12 ? 1.3 : 0.9 + grain(ctx) * 0.15);

/** Upright test rocket with roll-pattern checks, fins and a nose cone. */
function rocket(sc: Scene, x: number, y: number, z0: number, r: number, h: number, accent: RGB): void {
  const bodyH = h * 0.8, noseH = h - bodyH;
  const m: Material = (ctx, out) => {
    const t = ctx.t / bodyH;
    const q = Math.floor(((ctx.s + Math.PI) / TAU) * 4);
    if (t > 0.08 && t < 0.2) { set(out, q & 1 ? [30, 30, 32] : WHITE); return; }
    if (t > 0.62 && t < 0.72) { set(out, (q + 1) & 1 ? [30, 30, 32] : WHITE); return; }
    if (Math.abs(t - 0.45) < 0.025) { set(out, [40, 40, 44]); return; }
    if (t > 0.84 && t < 0.92) { set(out, accent); return; }
    set(out, WHITE, 0.95 + grain(ctx) * 0.06);
  };
  sc.cylinder(x, y, z0 - 0.6, 0.6, r * 0.7, sm([60, 60, 64]));
  sc.cylinder(x, y, z0, bodyH, r, m, sm(WHITE));
  sc.cone(x, y, z0 + bodyH, noseH, r, (ctx, out) => set(out, ctx.t > noseH * 0.75 ? accent : [236, 236, 230], 0.95 + grain(ctx) * 0.06));
  const fin = sm([40, 40, 44]);
  const f = r * 1.1, fh = r * 2.6;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    sc.poly([[x + dx * r, y + dy * r, z0], [x + dx * (r + f), y + dy * (r + f), z0 - 0.3], [x + dx * (r + f), y + dy * (r + f), z0 + fh * 0.45], [x + dx * r, y + dy * r, z0 + fh]], fin, 'other');
    twoSided(sc, 1);
  }
}

/** Launch service tower: stacked lattice, platforms, roof house, hammerhead boom and swing arms to the rocket. */
function gantry(sc: Scene, x0: number, y0: number, x1: number, y1: number, h: number, c: RGB, rx: number, ry: number, rr: number, armZ: number[]): void {
  const grate = (ctx: ShadeCtx, out: ShadeOut): void => set(out, scale(c, 0.8), (ctx.px + ctx.py) % 2 === 0 ? 0.85 : 1.05);
  for (let z = 0; z < h - 0.01; z += 4) {
    const z1 = Math.min(h, z + 4);
    trussBox(sc, x0, y0, z, x1, y1, z1, c);
    sc.box(x0 - 0.35, y0 - 0.35, z1 - 0.2, x1 + 0.35, y1 + 0.35, z1, { wall: sm(scale(c, 0.85)), top: grate });
  }
  sc.box(x0, y0, h, x1, y1, h + 2.2, { wall: cladding(scale(c, 1.05)), top: sm(scale(c, 0.8)) });
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const L = Math.hypot(cx - rx, cy - ry) || 1;
  const ux = (rx - cx) / L, uy = (ry - cy) / L;
  const half = Math.abs(ux) > Math.abs(uy) ? (x1 - x0) / 2 : (y1 - y0) / 2;
  const cm = sm(c);
  beam(sc, [cx - ux * 1.5, cy - uy * 1.5, h + 2.2], [rx + ux * 1.2, ry + uy * 1.2, h + 2.2], 0.8, 0.9, cm);
  rod(sc, [rx, ry, h + 2.2], [rx, ry, h - 1.5], 0.08, sm(DARK));
  for (const z of armZ) beam(sc, [cx + ux * half, cy + uy * half, z], [rx - ux * rr, ry - uy * rr, z], 1.1, 0.8, cm, sm(scale(c, 0.85)));
  for (const z of [armZ[0] - 2, armZ[armZ.length - 1] - 3]) rod(sc, [cx + ux * half, cy + uy * half + 0.4, z], [rx - ux * rr, ry - uy * rr + 0.3, z - 1.5], 0.12, sm([60, 62, 66]));
  sc.ellipsoid(cx, cy, h + 2.5, 0.3, 0.3, 0.3, redLight);
}

/** Earth-bermed launch blockhouse: sloped berm on three sides, domed roof, blast door, periscopes. */
function blockhouse(sc: Scene, x0: number, y0: number, x1: number, y1: number): void {
  const H = 3.4, Hb = 2.8, b = 2.6;
  const berm = dirtM([158, 150, 100], 0.05);
  sc.poly([[x0 - b, y0 - b, 0], [x1 + b, y0 - b, 0], [x1, y0, Hb], [x0, y0, Hb]], berm, 'roof', undefined, [0, -1, 1]);
  sc.poly([[x0 - b, y0 - b, 0], [x0, y0, Hb], [x0, y1, Hb], [x0 - b, y1, 0]], berm, 'roof', undefined, [-1, 0, 1]);
  sc.poly([[x1 + b, y0 - b, 0], [x1, y0, Hb], [x1, y1, Hb], [x1 + b, y1, 0]], berm, 'roof', undefined, [1, 0, 1]);
  sc.poly([[x0 - b, y1, 0], [x0, y1, Hb], [x0, y1, 0]], concrete([170, 166, 154], 2), 'front', undefined, [0, 1, 0]);
  sc.poly([[x1 + b, y1, 0], [x1, y1, Hb], [x1, y1, 0]], concrete([170, 166, 154], 2), 'front', undefined, [0, 1, 0]);
  const cw = concrete([178, 174, 162], 1.2);
  const front: Material = (ctx, out) => {
    const len = ctx.info.len, ls = Math.abs(ctx.s - len / 2);
    if (ls < 1.1 && ctx.t < 2.4) { set(out, ls > 0.95 || ctx.t > 2.25 ? [60, 62, 60] : [108, 116, 98], fr(ctx.t / 0.4) < 0.1 ? 0.85 : 1); return; }
    if (ctx.t > 2.2 && ctx.t < 2.6 && ls > 1.8 && ls < len / 2 - 0.6 && fr(ls / 1.4) < 0.6) { set(out, [30, 40, 46]); glow(out, WARM, 0.4); return; }
    cw(ctx, out);
  };
  sc.box(x0, y0, 0, x1, y1, H, { wall: cw, front });
  sc.ellipsoid((x0 + x1) / 2, (y0 + y1) / 2, H, (x1 - x0) / 2, (y1 - y0) / 2, 2.0, (ctx, out) => set(out, [182, 178, 166], 0.92 + grain(ctx) * 0.1));
  for (const dx of [-1.6, 1.4]) sc.cylinder((x0 + x1) / 2 + dx, (y0 + y1) / 2 + 1, H + 1, 1.6, 0.22, sm([96, 100, 92]), sm([40, 40, 40]));
  post(sc, x0 + 1.2, y0 + 1.2, H, H + 6, 0.1, sm([190, 190, 186]));
  for (const x of [x0 - 0.3, x1 - 0.5]) sc.box(x, y1, 0, x + 0.8, y1 + 3.2, 1.6, { wall: cw, top: sm([170, 166, 154]) });
}

function radarDish(sc: Scene, x: number, y: number, R: number, az: number, el: number): void {
  sc.cylinder(x, y, 0, 3.0, 0.9, concrete([186, 182, 172], 1));
  sc.cylinder(x, y, 3.0, 0.7, 1.3, sm([170, 172, 170]), sm([150, 152, 150]));
  for (const s of [-1, 1]) post(sc, x - Math.sin(az) * s * 0.9, y + Math.cos(az) * s * 0.9, 3.7, 3.9 + R * Math.cos(el) * 0.7, 0.28, sm([150, 154, 158]));
  dish(sc, x, y, 4.2 + R * Math.cos(el), R, R * 0.28, az, el, dishFace, dishBack);
}

/** Geodesic radome on a lattice tower. */
function radome(sc: Scene, x: number, y: number, h: number, r: number): void {
  trussBox(sc, x - 1.5, y - 1.5, 0, x + 1.5, y + 1.5, h / 2, [150, 154, 160]);
  trussBox(sc, x - 1.5, y - 1.5, h / 2, x + 1.5, y + 1.5, h, [150, 154, 160]);
  sc.box(x - 2.3, y - 2.3, h - 0.3, x + 2.3, y + 2.3, h, { wall: sm([140, 144, 148]), top: sm([170, 172, 176]) });
  const geo: Material = (ctx, out) => {
    const a = (ctx.s + Math.PI) / TAU * 18, b = ctx.t / 1.0;
    const line = fr(a + b * 0.5) < 0.07 || fr(a - b * 0.5) < 0.07 || fr(b) < 0.07;
    set(out, [240, 240, 236], line ? 0.86 : 0.98 + grain(ctx) * 0.04);
  };
  sc.ellipsoid(x, y, h + r * 0.85, r, r, r, geo);
}

/** Phased-array radar: a block with a big tilted face of dark tiles. */
function phasedArray(sc: Scene, x0: number, y0: number, x1: number, y1: number): void {
  const cw = concrete([184, 180, 170], 2);
  sc.box(x0, y0, 0, x1, y1 - 3, 4, { wall: cw, top: gravelRoof([130, 128, 124]) });
  const tiles: Material = (ctx, out) => {
    const g = fr(ctx.s / 0.9) < 0.12 || fr(ctx.t / 0.9) < 0.12;
    set(out, g ? [96, 100, 104] : [52, 58, 70], 0.95 + grain(ctx) * 0.08);
  };
  const zt = 11, yt = y1 - 6.5, L = Math.hypot(6.5, zt - 1);
  sc.poly([[x0, y1, 1], [x1, y1, 1], [x1, yt, zt], [x0, yt, zt]], tiles, 'roof', [[0, 0], [x1 - x0, 0], [x1 - x0, L], [0, L]], [0, 1, 0.7]);
  sc.poly([[x0, y1, 0], [x0, y1, 1], [x0, yt, zt], [x0, yt, 0]], cw, 'side', undefined, [-1, 0, 0]);
  sc.poly([[x1, y1, 0], [x1, y1, 1], [x1, yt, zt], [x1, yt, 0]], cw, 'side', undefined, [1, 0, 0]);
  sc.wall(x0, yt, x1, yt, 0, zt, 0, -1, cw, 'back');
  sc.wall(x0, y1, x1, y1, 0, 1, 0, 1, cw, 'front');
  sc.flat(x0, yt - 0.01, x1, yt + 0.01, zt, sm([150, 150, 146]));
}

/** Military range control tower: block base, shaft, glazed cab, antennas and a radar bar. */
function opsTower(sc: Scene, rng: Rng, x0: number, y0: number, h: number): void {
  const tan = concrete([196, 186, 160], FLOOR);
  sc.box(x0, y0, 0, x0 + 6, y0 + 6, 2 * FLOOR + 0.4, { wall: ribbon(tan, [60, 80, 96], FLOOR, 2) });
  flatTop(sc, rng, x0, y0, x0 + 6, y0 + 6, 2 * FLOOR + 0.4, sm([186, 178, 156]), 0);
  sc.box(x0 + 1.5, y0 + 1.5, 0, x0 + 4.5, y0 + 4.5, h, { wall: tan });
  const cab: Material = (ctx, out) => { if (ctx.t > h + 0.4 && ctx.t < h + 2.6 && ctx.s % 1.3 > 0.12) { set(out, [74, 112, 130], 0.85 + (ctx.t - h) * 0.12); glow(out, [140, 230, 200], 0.5); return; } set(out, [70, 72, 70]); };
  sc.box(x0 + 0.5, y0 + 0.5, h, x0 + 5.5, y0 + 5.5, h + 3, { wall: cab });
  sc.box(x0 + 0.2, y0 + 0.2, h + 3, x0 + 5.8, y0 + 5.8, h + 3.4, { wall: sm([80, 84, 76]), top: sm([104, 108, 100]) });
  post(sc, x0 + 1, y0 + 1, h + 3.4, h + 8, 0.1, sm([200, 200, 196]));
  sc.ellipsoid(x0 + 1, y0 + 1, h + 8.1, 0.2, 0.2, 0.2, redLight);
  post(sc, x0 + 4, y0 + 4, h + 3.4, h + 4.6, 0.25, sm(STEEL));
  sc.box(x0 + 2.6, y0 + 3.8, h + 4.6, x0 + 5.4, y0 + 4.2, h + 5.2, { wall: sm([200, 200, 196]) });
}

function milHangar(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, h: number, barrel: boolean): void {
  const c = rng.pick([[150, 146, 112], [124, 128, 96], [170, 160, 126]] as RGB[]);
  const wall = cladding(c, 0.8);
  const open = rng.chance(0.5);
  const front = doorsM(wall, ['front'], [[(x1 - x0) / 2, x1 - x0 - 2.4, h - 1.4, open ? null : [116, 120, 100]]]);
  sc.box(x0, y0, 0, x1, y1, h, { wall, front });
  const roof = metalRoof(scale(c, 0.85));
  if (barrel) barrelRoof(sc, x0, y0, x1, y1, h, Math.min(4, (x1 - x0) * 0.22), roof, wall, false, 10);
  else sc.gable(x0, y0, x1, y1, h, 2.6, false, roof, wall, 0.4);
}

/** Transporter-erector with a horizontal missile on cradles (along x, cab toward +x). */
function missileTransporter(sc: Scene, x: number, y: number): void {
  const c = camoM();
  sc.box(x - 8, y - 1.3, 0.6, x + 8.2, y + 1.3, 1.5, { wall: c, top: c });
  const cab: Material = (ctx, out) => { if (ctx.t > 2.4 && ctx.t < 3.1 && ctx.info.side !== 'back') set(out, [46, 56, 62]); else c(ctx, out); };
  sc.box(x + 5.4, y - 1.35, 1.5, x + 8.2, y + 1.35, 3.4, { wall: cab, top: c });
  for (const ax of [-6.8, -5.0, -3.2, 1.6, 3.4, 6.8]) sc.box(x + ax - 0.55, y - 1.45, 0, x + ax + 0.55, y + 1.45, 1.15, { wall: tireM, top: tireM });
  for (const ax of [-6, -1.4, 3.2]) sc.box(x + ax - 0.3, y - 0.9, 1.5, x + ax + 0.3, y + 0.9, 2.2, { wall: sm(scale(OLIVE, 0.8)) });
  const mz = 2.9, r = 0.78;
  const body: Material = (ctx, out) => {
    if (fr(ctx.s / 3.6) < 0.05) { set(out, [40, 42, 40]); return; }
    set(out, ctx.s > 7.2 ? [214, 214, 206] : [104, 112, 72], 0.95 + grain(ctx) * 0.06);
  };
  hcyl(sc, true, x - 7.6, x + 2.6, y, mz, r, body, sm([40, 40, 42]), 12);
  hcyl(sc, true, x + 2.6, x + 3.8, y, mz, r, sm([214, 214, 206]), null, 12, r * 0.62);
  hcyl(sc, true, x + 3.8, x + 4.9, y, mz, r * 0.62, sm([214, 214, 206]), sm([220, 60, 40]), 12, r * 0.14);
  const fin = sm([70, 76, 50]);
  sc.box(x - 7.6, y - 0.05, mz + r - 0.1, x - 6.2, y + 0.05, mz + r + 1.0, { wall: fin, top: fin });
  sc.box(x - 7.6, y - r - 1.0, mz - 0.05, x - 6.2, y + r + 1.0, mz + 0.05, { wall: fin, top: fin });
}

function windsock(sc: Scene, x: number, y: number): void {
  post(sc, x, y, 0, 5, 0.1, sm([200, 200, 196]));
  sc.box(x, y - 0.25, 4.3, x + 2.0, y + 0.25, 4.85, { wall: (ctx, out) => set(out, Math.floor(ctx.s / 0.5) % 2 ? [240, 240, 236] : [236, 120, 30]), top: sm([236, 120, 30]) });
}

/** Perimeter fence with a front gate, guard shack and striped boom. */
function rangeFence(sc: Scene, gx0: number, gx1: number): void {
  const S = sc.S, m = 0.6;
  fence(sc, [[gx0, S - m], [m, S - m], [m, m], [S - m, m], [S - m, S - m], [gx1, S - m]], 2.6, [160, 164, 160], 3.4, 0.25);
  const shack: Material = (ctx, out) => {
    if (ctx.t > 1.0 && ctx.t < 2.1 && ctx.s > 0.3 && ctx.s < ctx.info.len - 0.3) { set(out, [70, 92, 106]); glow(out, WARM, 0.5); return; }
    set(out, [190, 180, 150], 0.95 + grain(ctx) * 0.06);
  };
  sc.box(gx1 + 0.6, S - 4.6, 0, gx1 + 3.2, S - 2, 2.8, { wall: shack, top: sm([110, 112, 96]) });
  post(sc, gx0 + 0.4, S - 2, 0, 1.2, 0.3, sm([200, 200, 196]));
  sc.box(gx0 + 0.4, S - 2.1, 0.95, gx1 - 0.4, S - 1.9, 1.2, { wall: hazardM(0.3, [230, 50, 40], WHITE) });
}

function missileRange(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const pad = slabM([184, 180, 170], 4, 0.1);
  const apron = slabM([176, 172, 162], 5, 0.2);
  const road = asphaltBase([96, 96, 92]);
  const gc: RGB = rng.pick([[196, 70, 42], [150, 156, 162], [214, 120, 40]] as RGB[]);
  const accent: RGB = rng.pick([[200, 40, 40], [40, 70, 160], [30, 30, 32]] as RGB[]);
  if (v === 0) {
    sc.ground(0, 0, S, S, layered(scrubM, [
      { p: inRect(46.4, 27.6, 49.6, 35.6), m: trenchM },
      { p: inRect(37, 14, 61, 36), m: scorchM(48, 25, 6.5, pad) },
      { p: inRect(5, 14, 19, 26), m: scorchM(12, 20, 3.5, pad) },
      { p: inRect(2, 2.5, 62, 10.5), m: runwayM(2, 2.5, 62, 10.5, true) },
      { p: inRect(31.5, 10.5, 36.5, 40), m: apron },
      { p: inRect(2, 40, 47, 61), m: apron },
      { p: anyOf(onPath([[56, S], [56, 36]], 5), onPath([[47, 51], [56, 51]], 4), onPath([[24, 40], [24, 30]], 3.5), onPath([[12, 26], [12, 40]], 3.5)), m: road },
    ]));
    // Main pad: rocket on its mount beside the service tower, propellant tanks, lightning masts.
    sc.box(45.6, 22.6, 0, 50.4, 27.4, 1.4, { wall: concrete([150, 148, 140], 1.4), top: sm([70, 70, 72]) });
    rocket(sc, 48, 25, 1.4, 1.25, 22, accent);
    gantry(sc, 51.2, 23, 55.2, 27, 26, gc, 48, 25, 1.25, [9, 14.5, 19.5]);
    for (const [x, y] of [[38.2, 15.2], [59.8, 34.8]] as Pt[]) { post(sc, x, y, 0, 30, 0.3, sm([170, 174, 178])); sc.ellipsoid(x, y, 30.2, 0.2, 0.2, 0.2, redLight); }
    for (const [x, y] of [[58.2, 18.2], [58.2, 24]] as Pt[]) {
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) post(sc, x + dx, y + dy, 0, 2.4, 0.2, sm(STEEL));
      sc.ellipsoid(x, y, 3.6, 2, 2, 2, sm([236, 236, 230], 0.03));
    }
    hcyl(sc, true, 38.6, 44.6, 33.6, 1.5, 1.2, sm([226, 226, 220], 0.03), sm([210, 210, 204]), 10);
    floodMast(sc, 39, 21, 12);
    // Small pad: sounding rocket on a rail tower.
    sc.box(10.6, 18.6, 0, 13.4, 21.4, 1, { wall: concrete([150, 148, 140], 1), top: sm([80, 80, 82]) });
    rocket(sc, 12, 20, 1.2, 0.5, 9, accent);
    trussBox(sc, 12.9, 19.4, 0, 13.9, 20.6, 11, gc, sm(gc));
    // Blockhouse, radar dish, radome.
    blockhouse(sc, 20, 22, 28, 29);
    radarDish(sc, 8, 33, 3.2, Math.atan2(25 - 33, 48 - 8), 0.55);
    radome(sc, 18, 33.6, 8, 3);
    // Hangars, control tower and vehicles on the apron.
    milHangar(sc, rng, 3, 41.5, 17, 52.5, 7, true);
    milHangar(sc, rng, 19, 43, 29, 52.5, 6, false);
    opsTower(sc, rng, 37, 42, 14);
    armyTruck(sc, 8, 57, 0);
    armyTruck(sc, 17, 57.2, 0);
    jeep(sc, 26, 56.5, 0);
    jeep(sc, 31, 58.6, 2);
    armyTruck(sc, 24, 35.5, 3);
    jeep(sc, 56, 44, 3);
    tanker(sc, 41, 29.4, 3, [104, 112, 72], OLIVE);
    windsock(sc, 59.5, 12.5);
    for (const [x, y] of [[4, 37], [29, 37.5], [61, 45], [44, 38.5], [3.5, 28]] as Pt[]) shrub(sc, rng, x, y, 0.9, [108, 116, 66]);
    rangeFence(sc, 53, 59);
  } else {
    sc.ground(0, 0, S, S, layered(scrubM, [
      { p: inRect(40.4, 12, 47.4, 15), m: trenchM },
      { p: inRect(39.4, 3, 61, 25), m: scorchM(50, 13.5, 6.5, pad) },
      { p: inRect(2.5, 2, 10.5, 62), m: runwayM(2.5, 2, 10.5, 62, false) },
      { p: inRect(10.5, 49, 14, 57), m: apron },
      { p: inRect(13, 44, 47, 61), m: apron },
      { p: inRect(14, 3, 26, 14), m: pad },
      { p: anyOf(onPath([[57, S], [57, 25]], 5), onPath([[47, 52], [57, 52]], 4), onPath([[30, 44], [30, 23]], 3.5), onPath([[20, 44], [20, 40]], 6), onPath([[42, 44], [42, 40]], 6)), m: road },
    ]));
    // Main pad: rocket and grey/orange service tower; flame trench to the west.
    sc.box(47.6, 11.1, 0, 52.4, 15.9, 1.4, { wall: concrete([150, 148, 140], 1.4), top: sm([70, 70, 72]) });
    rocket(sc, 50, 13.5, 1.4, 1.2, 21, accent);
    gantry(sc, 53.2, 11.5, 57.2, 15.5, 25, gc, 50, 13.5, 1.2, [8.5, 14, 19]);
    for (const [x, y] of [[40.4, 4], [60.4, 24.4]] as Pt[]) { post(sc, x, y, 0, 28, 0.3, sm([170, 174, 178])); sc.ellipsoid(x, y, 28.2, 0.2, 0.2, 0.2, redLight); }
    hcyl(sc, false, 17, 23, 59.6, 1.5, 1.2, sm([226, 226, 220], 0.03), sm([210, 210, 204]), 10);
    for (const y of [6, 20]) { for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) post(sc, 44 + dx, y + dy, 0, 2.4, 0.2, sm(STEEL)); sc.ellipsoid(44, y, 3.6, 2, 2, 2, sm([236, 236, 230], 0.03)); }
    floodMast(sc, 59.6, 4.2, 12);
    // Radars, blockhouse.
    phasedArray(sc, 15, 4, 25, 13);
    blockhouse(sc, 26, 13, 34, 20);
    radarDish(sc, 31, 30.5, 3.4, Math.atan2(13.5 - 30.5, 50 - 31), 0.6);
    radome(sc, 57.6, 34, 8, 3);
    // Hangars, tower, the transporter with its missile, vehicles.
    milHangar(sc, rng, 14, 28, 27, 40, 7.5, true);
    milHangar(sc, rng, 37, 30, 47, 40, 6, false);
    opsTower(sc, rng, 49.4, 42, 13);
    missileTransporter(sc, 29, 53);
    jeep(sc, 18, 49, 0);
    jeep(sc, 41, 49.4, 2);
    armyTruck(sc, 19, 57.4, 0);
    tanker(sc, 42, 57.4, 2, [104, 112, 72], OLIVE);
    armyTruck(sc, 30, 36, 3);
    windsock(sc, 13, 6);
    for (const [x, y] of [[36, 25], [4, 1.6 + 2], [62, 40], [50, 30], [13.5, 22]] as Pt[]) shrub(sc, rng, x, y, 0.9, [108, 116, 66]);
    rangeFence(sc, 54, 60);
  }
}

// ======================================================================= MEGA MALL

const ANCHOR: [RGB, RGB][] = [
  [[196, 52, 44], [244, 236, 220]], [[36, 96, 168], [236, 236, 228]], [[226, 160, 36], [60, 48, 40]],
  [[36, 132, 96], [240, 236, 222]], [[122, 52, 132], [240, 220, 120]], [[222, 214, 196], [176, 40, 40]],
];

/** Big-box facade: bright field, accent cap and band, pilasters and a dark plinth. */
function anchorWall(c: RGB, accent: RGB): Material {
  return (ctx, out) => {
    const t = ctx.t, top = ctx.info.height;
    if (t > top - 0.9) { set(out, accent, 0.96 + grain(ctx) * 0.06); return; }
    if (t < 0.5) { set(out, scale(c, 0.7)); return; }
    if (Math.abs(t - 4.6) < Math.max(0.25, pxm(ctx) * 0.6)) { set(out, accent); return; }
    set(out, c, (fr(ctx.s / 8) < 0.07 ? 0.86 : 1) * (0.97 + grain(ctx) * 0.05));
  };
}

/** Anchor entrance portal: glass doors, an atrium window and a lit pseudo-letter sign or logo disc. */
function portalM(c: RGB, frame: RGB, bg: RGB, fg: RGB, seed: number, zTop: number, disc: boolean, side: string): Material {
  const zs0 = zTop - 4.0, zs1 = zTop - 0.9;
  const sign = signMat(bg, fg, seed, zs0, zs1, true, frame);
  return (ctx, out) => {
    const len = ctx.info.len, t = ctx.t, s = ctx.s;
    if (ctx.info.side !== side) { set(out, c, 0.97 + grain(ctx) * 0.05); return; }
    const inner = s > 0.7 && s < len - 0.7;
    if (inner && t < 4.2) {
      if (t > 3.9 || fr((s - 0.7) / 1.3) < 0.08) { set(out, frame); return; }
      set(out, [64, 86, 100], 0.85 + t * 0.06);
      glow(out, WARM, 0.9);
      return;
    }
    if (inner && t < 4.6) { set(out, frame); return; }
    if (disc) {
      const u = s - len / 2, w = t - (zs0 + zs1) / 2, r = Math.min(len / 2 - 0.6, (zs1 - zs0) / 2 + 0.3);
      const d = Math.hypot(u, w);
      if (d < r) {
        if (d > r * 0.85) { set(out, frame); return; }
        if (glyphText(u + r * 0.45, w + r * 0.35, r * 0.15, 2, seed)) { neonOut(out, fg); return; }
        set(out, bg); glow(out, bg, 0.6); out.unlit = true;
        return;
      }
    } else if (t > zs0 && t < zs1) { sign(ctx, out); return; }
    if (inner && t > 4.6 && t < zs0 - 0.5) {
      if (fr((s - 0.7) / 1.3) < 0.08 || fr((t - 4.6) / 1.6) < 0.08) { set(out, frame); return; }
      set(out, [80, 112, 132], 0.85 + ((t - 4.6) / (zs0 - 5.1)) * 0.3);
      glow(out, WARM, 0.6);
      return;
    }
    set(out, c, 0.97 + grain(ctx) * 0.05);
  };
}

/** Concourse front: storefront bays with glass, goods and lettered sign panels; blank stucco above. */
function mallFront(seed: number, base: Material): Material {
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t, len = ctx.info.len;
    const w = 7.2, i = Math.floor(s / w), ls = s - i * w;
    if (ctx.info.side !== 'front' || ls < 0.6 || ls > w - 0.6 || s < 1 || s > len - 1) { base(ctx, out); return; }
    const hs = h01(i, 7, seed);
    if (t < 3.6) {
      if (t > 3.35 || fr(ls / 1.6) * 1.6 < pxm(ctx) * 0.7) { set(out, [70, 72, 76]); return; }
      if (t < 1.3 && h01(Math.floor(ls / 0.55), i, seed + 1) > 0.55) { set(out, PAL.sign[Math.floor(h01(Math.floor(ls / 0.55), i, seed + 2) * 7)], 0.8); return; }
      set(out, GLASS, 0.8 + t * 0.08);
      glow(out, WARM, 0.8);
      return;
    }
    if (t > 4.1 && t < 5.5 && hs > 0.12) {
      const bg = SIGN_BG[Math.floor(hs * 97) % SIGN_BG.length], fg = inkFor(bg);
      const lt = t - 4.1, a = ls - 0.9;
      if (a < 0 || a > w - 3) { set(out, scale(bg, 0.7)); return; }
      if (glyphText(a - 0.2, lt - 0.35, 0.14, Math.floor((w - 3.4) / 0.56), seed + i)) { set(out, fg); glow(out, fg); out.unlit = true; return; }
      set(out, bg); glow(out, bg, 0.4);
      return;
    }
    base(ctx, out);
  };
}

const skyGlass: Material = (ctx, out) => {
  const fw = Math.max(0.1, pxm(ctx) * 0.35);
  if (fr(ctx.s / 1.5) * 1.5 < fw || fr(ctx.t / 1.2) * 1.2 < fw) { set(out, [214, 218, 224]); return; }
  set(out, [116, 166, 196], 0.92 + Math.sin(ctx.s * 0.3) * 0.05 + grain(ctx) * 0.08);
  glow(out, [255, 236, 190], 0.5);
};
const clerestoryM: Material = (ctx, out) => {
  if (fr(ctx.s / 1.4) < 0.1) { set(out, [210, 214, 220]); return; }
  set(out, [90, 130, 156], 0.9 + grain(ctx) * 0.08);
  glow(out, WARM, 0.8);
};
const glassDomeM: Material = (ctx, out) => {
  if (fr(((ctx.s + Math.PI) / TAU) * 16) < 0.09 || fr(ctx.t / 1.1) < 0.1) { set(out, [220, 224, 228]); return; }
  set(out, [110, 160, 194], 0.85 + Math.min(1, ctx.t / 3.5) * 0.3);
  glow(out, [255, 236, 190], 0.4);
};
const fabricM: Material = (ctx, out) => set(out, [246, 244, 236], fr(((ctx.s + Math.PI) / TAU) * 8) < 0.06 ? 0.84 : 0.97 + grain(ctx) * 0.05);

/** Concourse block: storefront walls, a glazed clerestory and a glass barrel vault along its spine. */
function concourse(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, alongX: boolean, base: Material): void {
  const h = 8.5;
  const seed = rng.int(0, 99999);
  const front = mallFront(seed, base);
  sc.box(x0, y0, 0, x1, y1, h, { wall: base, front, right: alongX ? base : (ctx, out) => mallFront(seed + 3, base)({ ...ctx, info: { ...ctx.info, side: 'front' } }, out) });
  sc.flat(x0, y0, x1, y1, h + 0.02, gravelRoof([150, 148, 142]), 'roof');
  parapet(sc, x0, y0, x1, y1, h, base, 0.6, 0.3);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const [cx0, cy0, cx1, cy1] = alongX ? [x0 + 0.6, cy - 3, x1 - 0.6, cy + 3] : [cx - 3, y0 + 0.6, cx + 3, y1 - 0.6];
  sc.box(cx0, cy0, h, cx1, cy1, h + 2.1, { wall: clerestoryM });
  barrelRoof(sc, cx0, cy0, cx1, cy1, h + 2.1, 1.9, skyGlass, sm([220, 222, 226]), alongX, 8, 0.1);
  if (alongX) { roofClutter(sc, rng, x0 + 1, y0 + 0.6, x1 - 1, cy0 - 0.4, h, 3); roofClutter(sc, rng, x0 + 1, cy1 + 0.4, x1 - 1, y1 - 0.6, h, 2); }
  else { roofClutter(sc, rng, x0 + 0.6, y0 + 1, cx0 - 0.4, y1 - 1, h, 3); roofClutter(sc, rng, cx1 + 0.4, y0 + 1, x1 - 0.6, y1 - 1, h, 2); }
}

/** Anchor store box with parapet roof, clutter, a front portal and a side sign. portal: [axis start, axis end] on the given face. */
function anchorStore(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, h: number, pal: [RGB, RGB], face: 'front' | 'left' | 'right', p0: number, p1: number, disc: boolean): void {
  const [c, acc] = pal;
  const wall = anchorWall(c, acc);
  const back = doorsM(wall, ['back'], [[(x1 - x0) * 0.3, 3, 3.6, [150, 150, 146]], [(x1 - x0) * 0.55, 3, 3.6, [150, 150, 146]]]);
  sc.box(x0, y0, 0, x1, y1, h, { wall, back });
  flatTop(sc, rng, x0, y0, x1, y1, h, sm(acc), Math.round(((x1 - x0) * (y1 - y0)) / 70), [168, 166, 160]);
  const zt = h + 3;
  const bg = acc, fg = lum(acc) > 150 ? c : WHITE;
  const pm = portalM(c, acc, bg, fg, rng.int(0, 9999), zt, disc, face === 'front' ? 'front' : 'side');
  if (face === 'front') sc.box(p0, y1, 0, p1, y1 + 1.1, zt, { wall: pm, top: sm(acc) });
  else if (face === 'left') sc.box(x0 - 1.1, p0, 0, x0, p1, zt, { wall: sm(c), left: pm, top: sm(acc) });
  else sc.box(x1, p0, 0, x1 + 1.1, p1, zt, { wall: sm(c), right: pm, top: sm(acc) });
}

/** Food-court entrance: glazed pavilion with a sign band and tensile fabric canopies on posts. */
function foodCourt(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, cones: Pt[]): void {
  const glass = curtainWall([96, 136, 160], 3.5, { mullion: 1.4, spandrel: [220, 220, 214], lit: 0.8, bandRatio: 0.12 });
  sc.box(x0, y0, 0, x1, y1, 10.4, { wall: glass, top: sm([210, 210, 204]) });
  const bg = rng.pick(SIGN_BG.slice(0, 6));
  sc.box(x0 + 1, y1, 8.2, x1 - 1, y1 + 0.4, 10, { wall: sm(bg), front: signMat(bg, inkFor(bg), rng.int(0, 9999), 8.2, 10) });
  for (const [x, y] of cones) {
    post(sc, x, y, 0, 4.4, 0.18, sm([236, 236, 232]));
    sc.cone(x, y, 4.2, 1.9, 2.5, fabricM);
  }
}

function megaMall(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const pals = [...ANCHOR];
  const pa = pals.splice(rng.int(0, pals.length - 1), 1)[0], pb = pals[rng.int(0, pals.length - 1)];
  const stuccoC = rng.pick([[222, 210, 188], [214, 206, 194], [230, 222, 206], [206, 196, 178]] as RGB[]);
  const base = stucco(stuccoC);
  const islandM = lawn([96, 146, 60]);
  if (v === 0) {
    const segs: [number, number][] = [[3, 28.4], [35.6, 61]];
    const bands: [number, number][] = [[34.2, 39.2], [40.6, 45.6], [51.4, 56.4], [57.8, 62.8]];
    const rows: Stalls[] = [];
    for (const [a, b] of segs) for (const [c, d] of bands) rows.push({ x0: a, y0: c, x1: b, y1: d, w: 2.6, alongX: true });
    sc.ground(0, 0, S, S, layered(lotM(rows), [
      { p: anyOf(inRect(3, 39.2, 28.4, 40.6), inRect(35.6, 39.2, 61, 40.6), inRect(3, 56.4, 28.4, 57.8), inRect(35.6, 56.4, 61, 57.8), inRect(0.4, 62.9, S - 0.4, S)), m: islandM },
      { p: inRect(29, 30.4, 35, 34.2), m: zebraM(asphaltBase(), true, 0.5) },
      { p: inRect(0.4, 26.8, S - 0.4, 30.4), m: sidewalkM },
    ]));
    concourse(sc, rng, 17, 7, 47, 27, true, base);
    sc.cylinder(32, 17, 8.5, 3.6, 5.2, clerestoryM, sm([210, 210, 206]));
    sc.ellipsoid(32, 17, 12.1, 4.9, 4.9, 3.4, glassDomeM);
    sc.cone(32, 17, 15.3, 1.4, 0.5, sm([220, 222, 226]));
    anchorStore(sc, rng, 1.5, 3.5, 17, 30.5, 11.5, pa, 'front', 5, 13.5, false);
    anchorStore(sc, rng, 47, 3.5, 62.5, 30.5, 11.5, pb, 'front', 50.5, 59, true);
    sc.box(1.1, 10, 7.2, 1.5, 24, 10.2, { wall: sm(pa[1]), left: signMat(pa[1], pa[0], rng.int(0, 9999), 7.2, 10.2) });
    sc.box(62.5, 10, 7.2, 62.9, 24, 10.2, { wall: sm(pb[1]), right: signMat(pb[1], pb[0], rng.int(0, 9999), 7.2, 10.2) });
    foodCourt(sc, rng, 26, 26.6, 38, 30.4, [[27.6, 32.2], [32, 32.6], [36.4, 32.2]]);
    // Service road and docks behind.
    boxTruck(sc, 8, 1.9, 0);
    boxTruck(sc, 56, 1.9, 2);
    for (const x of [21, 24, 40]) sc.box(x, 4.6, 0, x + 2, 6.4, 1.4, { wall: sm([52, 98, 70]), top: sm([44, 84, 60]) });
    sc.box(30, 4.4, 0, 34, 6.8, 2.4, { wall: sm([120, 124, 128]), top: sm([100, 104, 108]) });
    // Sea of parking: cars, light poles, island trees, cart corrals.
    for (const r of rows) parkCars(sc, rng, r, 0.78);
    for (const y of [39.9, 57.1]) {
      for (const x of [9.5, 22, 42, 54.5]) lotLight(sc, x, y, 9, true);
      for (const x of [4.4, 15.8, 27.2, 36.8, 48.2, 59.8]) tree(sc, rng, x, y, 0.42);
    }
    for (const [x, y] of [[14, 46.6], [48, 46.6]] as Pt[]) wall2(sc, x - 1.6, y, x + 1.6, y, 0, 1, railM([170, 174, 178], 0, 1, 0.8));
    for (const [x, y] of [[29.6, 29], [34.2, 28.4], [8, 31.4], [55, 31.6], [20, 29.4], [44, 28.8]] as Pt[]) person(sc, rng, x, y, rng.pick(PAL.car));
    for (const x of [18.5, 45.5]) for (const dx of [0, 3]) shrub(sc, rng, x + (x < 32 ? dx : -dx), 29.2, 0.6);
  } else {
    // L-shaped mall around a domed hub, anchors at both arm ends, garage and skybridge.
    const lotRows: Stalls[] = [
      { x0: 29.6, y0: 30, x1: 34.6, y1: 61.2, w: 2.6, alongX: false },
      { x0: 2, y0: 59, x1: 22.8, y1: 63.4, w: 2.6, alongX: true },
    ];
    sc.ground(0, 0, S, S, layered(lotM(lotRows), [
      { p: inRect(34.6, 30.6, S - 0.4, S - 0.4), m: slabM([170, 168, 162], 4) },
      { p: anyOf(inRect(20, 25.6, 24, 44), inRect(23, 44, 24.6, 58.4)), m: islandM },
      { p: inRect(0.4, 20, 34.6, 30), m: sidewalkM },
      { p: inRect(23, 44, 34.6, 58.6), m: asphaltBase() },
    ]));
    concourse(sc, rng, 20, 3, 50, 20, true, base);
    concourse(sc, rng, 3, 20, 20, 44, false, base);
    sc.box(3, 3, 0, 20, 20, 10, { wall: base });
    sc.flat(3, 3, 20, 20, 10.02, gravelRoof([150, 148, 142]), 'roof');
    parapet(sc, 3, 3, 20, 20, 10, base, 0.6, 0.3);
    sc.cylinder(11.5, 11.5, 10, 3.2, 6, clerestoryM, sm([210, 210, 206]));
    sc.ellipsoid(11.5, 11.5, 13.2, 5.7, 5.7, 3.8, glassDomeM);
    sc.cone(11.5, 11.5, 16.8, 1.6, 0.55, sm([220, 222, 226]));
    anchorStore(sc, rng, 50, 1.5, 62.5, 25, 12, pa, 'front', 52.5, 60, true);
    anchorStore(sc, rng, 1.5, 44, 22.6, 58, 12, pb, 'right', 47, 55, false);
    sc.box(5, 58, 7.6, 19, 58.4, 10.6, { wall: sm(pb[1]), front: signMat(pb[1], pb[0], rng.int(0, 9999), 7.6, 10.6) });
    foodCourt(sc, rng, 20, 20, 28, 25.6, [[21.8, 27.8], [26.2, 27.8]]);
    garageDeck(sc, rng, 35, 31, 62.6, 62.6, 3, pa[0], true);
    // Skybridge from the garage to the back concourse.
    const bridgeM: Material = (ctx, out) => {
      if (ctx.t > 5.9 && ctx.t < 7.6 && fr(ctx.s / 1.4) > 0.1) { set(out, [86, 126, 150], 0.9 + (ctx.t - 5.9) * 0.1); glow(out, WARM, 0.6); return; }
      set(out, [220, 220, 214], 0.96 + grain(ctx) * 0.05);
    };
    sc.box(41.5, 20, 5.4, 45, 31, 8.2, { wall: bridgeM, top: metalRoof([190, 192, 196]) });
    for (const y of [24, 28]) post(sc, 43.25, y, 0, 5.4, 0.5, sm([200, 196, 188]));
    boxTruck(sc, 30, 1.5, 0);
    for (const x of [40, 43]) sc.box(x, 0.6, 0, x + 2, 2.4, 1.4, { wall: sm([52, 98, 70]), top: sm([44, 84, 60]) });
    for (const r of lotRows) parkCars(sc, rng, r, 0.75);
    for (const y of [36, 50]) lotLight(sc, 27.2, y, 9, false);
    for (const y of [28.6, 33, 38, 42.4]) tree(sc, rng, 22, y, 0.4);
    for (const [x, y] of [[29.6, 21.4], [33.6, 21.4], [33.6, 27.4]] as Pt[]) lampPost(sc, x, y, 4.2);
    for (const [x, y] of [[23.6, 26.6], [27.4, 26.2], [31, 22.4], [56, 26.6], [24, 51], [24, 47]] as Pt[]) person(sc, rng, x, y, rng.pick(PAL.car));
    carAt(sc, rng, 28.6, 52, 1);
    carAt(sc, rng, 26, 46, 3);
  }
}

// ======================================================================= REGISTRY

type Builder = (sc: Scene, rng: Rng, v: number) => void;
const KINDS: [string, number, number, Builder][] = [
  ['casino', 3, 2, casino],
  ['federal-prison', 4, 2, federalPrison],
  ['toxic-dump', 4, 2, toxicDump],
  ['missile-range', 4, 2, missileRange],
  ['mega-mall', 4, 2, megaMall],
];

export const BUSINESS_GENERATORS: BuildingGenerator[] = KINDS.map(([kind, size, variants, fn]) => ({
  kind,
  sizes: [size],
  variants,
  build: (sc, rng, _size, v) => fn(sc, rng, v),
}));
