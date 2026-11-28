/**
 * Residential building generators: detached houses (res-1), row houses, walk-ups and
 * apartment blocks (res-2), and high-rise towers (res-3).
 *
 * Coordinates are meters in the footprint-local frame (x, y in [0, S], z up); the street
 * side of the lot is +y. Larger massings are unions of axis-aligned rectangles, so that
 * facades, balconies and parapets follow the real outline of L, U, cross and stepped plans.
 */
import { hash2f } from '../../../shared/rng';
import type { Rng } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix } from '../color';
import {
  brick, concrete, foliage, gravelRoof, lawn, metalRoof, pool, set, shingles, siding, solid, stucco, tiles,
} from '../materials';
import type { Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { BoxMats, Scene } from '../scene';
import type { BuildingGenerator } from './index';
import {
  FLOOR, car, fence, lotGrass, paving, smallTree, standardWindows, waterTank, windows,
} from './kit';

// ------------------------------------------------------------------ palettes

const STONE: RGB[] = [[218, 210, 192], [204, 196, 176], [228, 222, 206], [192, 186, 172], [214, 200, 176]];
const BROWNSTONE: RGB[] = [[122, 82, 64], [134, 94, 72], [112, 76, 60], [142, 102, 80], [128, 88, 70]];
const PAINTED: RGB[] = [[198, 166, 148], [172, 188, 168], [208, 198, 162], [186, 178, 198], [216, 192, 162], [162, 182, 192], [222, 214, 196]];
const CORNICE: RGB[] = [[72, 58, 48], [54, 60, 56], [230, 226, 216], [150, 144, 136], [98, 72, 52], [60, 56, 64]];
const MODERN: RGB[] = [[234, 232, 226], [216, 212, 202], [196, 200, 204], [226, 216, 198], [204, 190, 174], [186, 190, 184]];
const ACCENT: RGB[] = [[196, 118, 78], [86, 128, 162], [204, 168, 86], [118, 150, 108], [168, 88, 78], [84, 94, 116], [150, 110, 140]];
const CURTAIN: RGB[] = [[234, 228, 208], [216, 206, 182], [242, 240, 232], [198, 204, 208], [210, 182, 152], [184, 198, 178]];
const LEAF: RGB[] = [[74, 122, 50], [88, 136, 56], [64, 110, 44], [100, 142, 60]];
const FLOWERS: RGB[] = [[222, 84, 80], [240, 202, 72], [232, 142, 192], [250, 250, 240], [164, 112, 204]];
const IRON: RGB = [44, 46, 50];
const HEDGE: RGB = [62, 104, 46];

function nz(ctx: ShadeCtx, seed = 0): number {
  return hash2f(ctx.px, ctx.py, seed + ctx.info.seed);
}

function darken(out: ShadeOut, k: number): void {
  out.r *= k; out.g *= k; out.b *= k;
}

// ------------------------------------------------------------------ plan geometry

type Rect = [number, number, number, number];

/** A boundary edge of a plan; s runs a -> b (left to right seen from outside), n points out. */
interface Edge {
  ax: number; ay: number; bx: number; by: number;
  nx: number; ny: number; tx: number; ty: number;
  len: number; side: 'front' | 'back' | 'side';
}

type WallSpec = Material | { per: (e: Edge) => Material };

const q3 = (v: number): number => Math.round(v * 1000) / 1000;

function inside(rects: readonly Rect[], x: number, y: number): boolean {
  for (const r of rects) if (x > r[0] && x < r[2] && y > r[1] && y < r[3]) return true;
  return false;
}

function mkEdge(ax: number, ay: number, bx: number, by: number, nx: number, ny: number): Edge {
  // Same orientation rule as Scene.wall, so s on the face equals s along the edge.
  if ((by - ay) * nx - (bx - ax) * ny < 0) { [ax, bx] = [bx, ax]; [ay, by] = [by, ay]; }
  const len = Math.hypot(bx - ax, by - ay) || 1e-6;
  return { ax, ay, bx, by, nx, ny, tx: (bx - ax) / len, ty: (by - ay) / len, len, side: ny > 0.5 ? 'front' : ny < -0.5 ? 'back' : 'side' };
}

function frontEdge(r: Rect): Edge {
  return mkEdge(r[0], r[3], r[2], r[3], 0, 1);
}

interface Grid { xs: number[]; ys: number[]; nx: number; ny: number; at: (i: number, j: number) => boolean }

function grid(rects: readonly Rect[]): Grid {
  const rs = rects.map((r) => r.map(q3) as Rect);
  const xs = [...new Set(rs.flatMap((r) => [r[0], r[2]]))].sort((a, b) => a - b);
  const ys = [...new Set(rs.flatMap((r) => [r[1], r[3]]))].sort((a, b) => a - b);
  const nx = xs.length - 1, ny = ys.length - 1;
  const fill = new Uint8Array(Math.max(1, nx * ny));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) fill[j * nx + i] = inside(rs, (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2) ? 1 : 0;
  }
  return { xs, ys, nx, ny, at: (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && fill[j * nx + i] === 1 };
}

/** Outline of a union of rectangles as merged, outward-facing edges. */
function unionEdges(rects: readonly Rect[]): Edge[] {
  const g = grid(rects);
  const out: Edge[] = [];
  for (let j = 0; j <= g.ny; j++) {
    let d0 = 0, a = 0;
    for (let i = 0; i <= g.nx; i++) {
      const d = i < g.nx ? (g.at(i, j - 1) ? 1 : 0) - (g.at(i, j) ? 1 : 0) : 0;
      if (d === d0) continue;
      if (d0 !== 0) out.push(mkEdge(g.xs[a], g.ys[j], g.xs[i], g.ys[j], 0, d0));
      d0 = d; a = i;
    }
  }
  for (let i = 0; i <= g.nx; i++) {
    let d0 = 0, a = 0;
    for (let j = 0; j <= g.ny; j++) {
      const d = j < g.ny ? (g.at(i - 1, j) ? 1 : 0) - (g.at(i, j) ? 1 : 0) : 0;
      if (d === d0) continue;
      if (d0 !== 0) out.push(mkEdge(g.xs[i], g.ys[a], g.xs[i], g.ys[j], d0, 0));
      d0 = d; a = j;
    }
  }
  return out;
}

/** Disjoint rectangles covering a union (grid cells merged along x). */
function unionCells(rects: readonly Rect[]): Rect[] {
  const g = grid(rects);
  const out: Rect[] = [];
  for (let j = 0; j < g.ny; j++) {
    let a = -1;
    for (let i = 0; i <= g.nx; i++) {
      const f = i < g.nx && g.at(i, j);
      if (f && a < 0) a = i;
      if (!f && a >= 0) { out.push([g.xs[a], g.ys[j], g.xs[i], g.ys[j + 1]]); a = -1; }
    }
  }
  return out;
}

function ePt(e: Edge, s: number, o: number): [number, number] {
  return [e.ax + e.tx * s + e.nx * o, e.ay + e.ty * s + e.ny * o];
}

function eP3(e: Edge, s: number, o: number, z: number): Vec3 {
  const [x, y] = ePt(e, s, o);
  return [x, y, z];
}

/** Box in edge coordinates: s along the edge, o outward from the wall. */
function eBox(sc: Scene, e: Edge, s0: number, s1: number, o0: number, o1: number, z0: number, z1: number, mats: BoxMats): void {
  const [ax, ay] = ePt(e, s0, o0), [bx, by] = ePt(e, s1, o1);
  sc.box(Math.min(ax, bx), Math.min(ay, by), z0, Math.max(ax, bx), Math.max(ay, by), z1, mats);
}

function grow(rects: readonly Rect[], d: number, S: number): Rect[] {
  return rects.map((r) => [Math.max(0.3, r[0] - d), Math.max(0.3, r[1] - d), Math.min(S - 0.3, r[2] + d), Math.min(S - 0.3, r[3] + d)] as Rect);
}

function shrink(r: Rect, d: number): Rect {
  return [r[0] + d, r[1] + d, r[2] - d, r[3] - d];
}

function bounds(rects: readonly Rect[]): Rect {
  return [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];
}

/** Extrude a union of rectangles: one wall per outline edge, optional flat top. */
function prism(sc: Scene, rects: readonly Rect[], z0: number, z1: number, wall: WallSpec, top?: Material): Edge[] {
  const edges = unionEdges(rects);
  for (const e of edges) sc.wall(e.ax, e.ay, e.bx, e.by, z0, z1, e.nx, e.ny, typeof wall === 'function' ? wall : wall.per(e), e.side);
  if (top) for (const c of unionCells(rects)) sc.flat(c[0], c[1], c[2], c[3], z1, top, 'roof');
  return edges;
}

/** Flat roof surface over a union. */
function roofSurface(sc: Scene, rects: readonly Rect[], z: number, m: Material): void {
  for (const c of unionCells(rects)) sc.flat(c[0], c[1], c[2], c[3], z, m, 'roof');
}

/** Parapet walls along the outline of a union, skipping stretches covered by `exclude`. */
function parapetRing(sc: Scene, rects: readonly Rect[], z: number, h: number, t: number, m: Material, top: Material, exclude: readonly Rect[] = []): void {
  for (const e of unionEdges(rects)) {
    const cuts = [0, e.len];
    for (const r of exclude) {
      for (const [x, y] of [[r[0], r[1]], [r[2], r[3]]]) {
        const s = eS(e, x, y);
        if (s > 0.01 && s < e.len - 0.01) cuts.push(s);
      }
    }
    cuts.sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i++) {
      let a = cuts[i], b = cuts[i + 1];
      if (b - a < 0.05) continue;
      const [mx, my] = ePt(e, (a + b) / 2, -t / 2);
      if (inside(exclude, mx, my)) continue;
      // Extend into reflex corners so the ring closes.
      if (a === 0) { const [qx, qy] = ePt(e, -0.05, -t / 2); if (inside(rects, qx, qy)) a = -t; }
      if (b === e.len) { const [qx, qy] = ePt(e, e.len + 0.05, -t / 2); if (inside(rects, qx, qy)) b = e.len + t; }
      eBox(sc, e, a, b, -t, 0, z, z + h, { wall: m, top });
    }
  }
}

function eS(e: Edge, x: number, y: number): number {
  return (x - e.ax) * e.tx + (y - e.ay) * e.ty;
}

/** Window bays along a wall: count and start offset (shared by facades and balconies). */
function bayLayout(len: number, bay: number, margin: number): { nb: number; m: number } {
  const nb = Math.max(0, Math.floor((len - 2 * margin) / bay + 1e-6));
  return { nb, m: (len - nb * bay) / 2 };
}

/** Extrude a convex polygon (world x,y) into vertical walls plus an optional top. */
function extrudeConvex(sc: Scene, pts: [number, number][], z0: number, z1: number, wall: Material, top?: Material, skip = -1): void {
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  for (let i = 0; i < pts.length; i++) {
    if (i === skip) continue;
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
    let nx = by - ay, ny = ax - bx;
    if (nx * ((ax + bx) / 2 - cx) + ny * ((ay + by) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
    const l = Math.hypot(nx, ny) || 1;
    sc.wall(ax, ay, bx, by, z0, z1, nx, ny, wall, ny / l > 0.7 ? 'front' : ny / l < -0.7 ? 'back' : 'side');
  }
  if (top) sc.poly(pts.map(([x, y]) => [x, y, z1] as Vec3), top, 'roof');
}

/** A two-sided planar quad (stairs, ladders). */
function quad2(sc: Scene, pts: Vec3[], m: Material): void {
  sc.faces.push({ pts, st: pts.map((p) => [p[0] + p[1], p[2]] as [number, number]), material: m, info: sc.info('side', 1, 1), twoSided: true });
}

/** A slab whose cross-section (o, z) is a convex polygon, extruded along an edge from s0 to s1. */
function sideSlab(sc: Scene, e: Edge, s0: number, s1: number, sec: [number, number][], m: Material): void {
  const co = sec.reduce((a, p) => a + p[0], 0) / sec.length, cz = sec.reduce((a, p) => a + p[1], 0) / sec.length;
  const C = eP3(e, (s0 + s1) / 2, co, cz);
  const face = (pts: Vec3[]): void => {
    const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    sc.poly(pts, m, 'side', pts.map((p) => [p[0] + p[1], p[2]] as [number, number]), [c[0] - C[0], c[1] - C[1], c[2] - C[2]]);
  };
  face(sec.map(([o, z]) => eP3(e, s0, o, z)));
  face(sec.map(([o, z]) => eP3(e, s1, o, z)));
  for (let i = 0; i < sec.length; i++) {
    const [oa, za] = sec[i], [ob, zb] = sec[(i + 1) % sec.length];
    if (za === 0 && zb === 0) continue;
    face([eP3(e, s0, oa, za), eP3(e, s1, oa, za), eP3(e, s1, ob, zb), eP3(e, s0, ob, zb)]);
  }
}

// ------------------------------------------------------------------ facade materials

interface Facade {
  base: Material;
  floors: number;
  /** Height (m) where window floor 0 starts. */
  z0: number;
  floorH: number;
  bay: number;
  winW: number;
  winH: number;
  sill: number;
  glass: RGB;
  frame: RGB;
  lit: number;
  margin: number;
  kind: 'punched' | 'pair' | 'ribbon';
  lintel?: RGB;
  sillC?: RGB;
  shutters?: RGB;
  /** Horizontal band course at the base of selected floors. */
  band?: RGB;
  bandAt?: (fl: number) => boolean;
  /** Wall material below groundTop (default: the whole ground floor). */
  ground?: Material;
  groundTop?: number;
  /** Small windows below z0 (garden level), as an absolute t range. */
  under?: [number, number];
  /** Fully glazed lobby on floor 0. */
  lobby?: boolean;
  doors?: number[];
  doorW?: number;
  doorH?: number;
  doorZ?: number;
  doorC?: RGB;
  /** Arched passage (s centers) through the ground floor. */
  arch?: number[];
  /** Recessed loggia in this bay/floor. */
  recess?: (bay: number, fl: number, nb: number) => boolean;
  /** Full-height balcony door instead of a window. */
  french?: (bay: number, fl: number, nb: number) => boolean;
  quoin?: RGB;
  spandrel?: RGB;
  accent?: RGB;
  accentAt?: (bay: number, nb: number) => boolean;
  fixedLen?: number;
}

function fspec(rng: Rng, o: Partial<Facade> & { base: Material; floors: number }): Facade {
  return {
    z0: 0, floorH: FLOOR, bay: rng.pick([2.5, 2.75, 3]), winW: rng.pick([1.1, 1.25, 1.4]), winH: rng.pick([1.5, 1.6, 1.8]), sill: 0.9,
    glass: rng.pick(PAL.glassDay), frame: rng.pick(PAL.trim), lit: rng.range(0.25, 0.6), margin: 0.8, kind: 'punched', ...o,
  };
}

function glassPx(ctx: ShadeCtx, out: ShadeOut, f: { glass: RGB; lit: number }, fl: number, bi: number, vf: number, bright: number, curtains = true): void {
  const key = Math.round(ctx.info.len * 8) + (ctx.info.side === 'front' ? 7 : 0);
  const h1 = hash2f(fl * 61 + bi, key, ctx.info.seed);
  const h2 = hash2f(fl * 61 + bi, key, ctx.info.seed + 17);
  const h3 = hash2f(fl * 61 + bi, key, ctx.info.seed + 29);
  const g = f.glass;
  const blind = curtains && h2 < 0.6 ? 0.12 + h2 * 0.55 : 0;
  if (1 - vf < blind) {
    set(out, CURTAIN[Math.floor(h3 * CURTAIN.length)], 0.84 + (1 - vf) * 0.12);
  } else {
    const k = (0.8 + (1 - vf) * 0.34 + (h3 - 0.5) * 0.16) * bright;
    set(out, [g[0] * k + 8, g[1] * k + 10, g[2] * k + 14]);
  }
  if (vf > 0.86 && ctx.res >= 1.5) darken(out, 0.72);
  if (h1 < f.lit) {
    const w = 0.7 + h3 * 0.5;
    out.er = 255; out.eg = 196 * w + 20; out.eb = 110 * w;
  }
}

/** Rich window-grid facade (doors, bands, lintels, loggias, balcony doors, lobby). */
function facade(f: Facade): Material {
  const hw = f.winW / 2;
  const doorW = f.doorW ?? 1.2, doorH = f.doorH ?? 2.3, doorZ = f.doorZ ?? f.z0;
  const top = f.sill + f.winH;
  const groundTop = f.groundTop ?? f.z0 + f.floorH;
  const doorC = f.doorC ?? [96, 66, 46];
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const len = f.fixedLen ?? ctx.info.len;
    const wallM = f.ground && t < groundTop ? f.ground : f.base;
    if (f.quoin && t > 0.2) {
      const row = Math.floor(t / 0.42);
      const qw = row & 1 ? 0.62 : 0.38;
      if (s < qw || len - s < qw) { set(out, f.quoin, (t / 0.42) % 1 < 0.12 ? 0.86 : 1); return; }
    }
    if (f.doors) {
      for (const d of f.doors) {
        const dx = Math.abs(s - d), dt = t - doorZ;
        if (dt >= 0 && dx < doorW / 2 + 0.14 && dt < doorH + 0.18) {
          if (dx > doorW / 2 || dt > doorH) { set(out, f.lintel ?? f.frame); return; }
          if (dt > doorH - 0.5) { glassPx(ctx, out, f, -1, Math.round(d), (dt - doorH + 0.5) / 0.5, 0.8, false); return; }
          set(out, doorC, (doorW > 1.3 && dx < 0.05) || dt < 0.08 ? 0.7 : 1 + (nz(ctx) - 0.5) * 0.05);
          return;
        }
      }
    }
    if (f.arch) {
      for (const a of f.arch) {
        const dx = Math.abs(s - a);
        if (dx < 1.9 && t < 3.4) {
          const r = Math.sqrt(Math.max(0, 1.6 * 1.6 - Math.min(dx, 1.6) ** 2));
          const inner = dx < 1.6 && t < 2.2 + r;
          if (inner) { set(out, [40, 38, 36], 1 + t * 0.06); return; }
          if (t < 2.45 + Math.sqrt(Math.max(0, 1.9 * 1.9 - dx * dx))) { set(out, f.lintel ?? f.frame); return; }
        }
      }
    }
    const tr = t - f.z0;
    const fl = Math.floor(tr / f.floorH);
    const tf = tr - fl * f.floorH;
    if (f.band && f.bandAt && tf < 0.24 && f.bandAt(fl)) { set(out, f.band, 1 + (nz(ctx, 3) - 0.5) * 0.05); return; }
    if (f.lobby && fl === 0) {
      if (tf > 0.3 && tf < f.floorH - 0.55 && s > 0.6 && s < len - 0.6) {
        if ((s / 1.8) % 1 < 0.07 || Math.abs(tf - 2.3) < 0.05) { set(out, f.frame); return; }
        glassPx(ctx, out, { glass: f.glass, lit: 0.9 }, 0, Math.floor(s / 1.8), (tf - 0.3) / (f.floorH - 0.85), 0.92, false);
        return;
      }
      wallM(ctx, out);
      return;
    }
    const { nb, m } = bayLayout(len, f.bay, f.margin);
    const bi = Math.floor((s - m) / f.bay);
    if (nb <= 0 || bi < 0 || bi >= nb) { wallM(ctx, out); return; }
    const ls = s - m - (bi + 0.5) * f.bay;
    const als = Math.abs(ls);
    const nearDoor = (): boolean => {
      if (!f.doors && !f.arch) return false;
      const bc = m + (bi + 0.5) * f.bay;
      if (f.doors) for (const d of f.doors) if (Math.abs(bc - d) < doorW / 2 + hw + 0.2) return true;
      if (f.arch) for (const a of f.arch) if (Math.abs(bc - a) < 1.9 + hw + 0.1) return true;
      return false;
    };
    if (fl < 0) {
      if (f.under && t > f.under[0] && t < f.under[1] && als < hw && !nearDoor()) {
        glassPx(ctx, out, f, -2, bi, (t - f.under[0]) / (f.under[1] - f.under[0]), 0.85);
        return;
      }
      wallM(ctx, out);
      return;
    }
    if (fl >= f.floors) { wallM(ctx, out); return; }
    if (fl === 0 && nearDoor()) { wallM(ctx, out); return; }
    if (f.recess && f.recess(bi, fl, nb)) {
      const rw = f.bay / 2 - 0.22;
      if (als < rw && tf > 0.02 && tf < f.floorH - 0.32) {
        if (als < 0.55 && tf < 2.4) { glassPx(ctx, out, f, fl, bi, tf / 2.4, 0.8); return; }
        wallM(ctx, out);
        darken(out, tf > f.floorH - 0.85 ? 0.42 : 0.6);
        return;
      }
    }
    const wallHere: Material = f.accent && f.accentAt?.(bi, nb) && als < f.bay / 2 - 0.08 ? (c, o) => set(o, f.accent!, 1 + (nz(c, 5) - 0.5) * 0.05) : wallM;
    if (f.french?.(bi, fl, nb)) {
      if (als < 0.6 && tf > 0.06 && tf < 2.45) {
        if (als < 0.04) { set(out, f.frame); return; }
        glassPx(ctx, out, f, fl, bi, (tf - 0.06) / 2.39, 1);
        return;
      }
      if (f.lintel && als < 0.72 && tf >= 2.45 && tf < 2.65) { set(out, f.lintel); return; }
      wallHere(ctx, out);
      return;
    }
    if (f.kind === 'ribbon') {
      if (tf >= f.sill && tf <= top) {
        if (als > f.bay / 2 - 0.07) { set(out, f.frame); return; }
        glassPx(ctx, out, f, fl, bi, (tf - f.sill) / f.winH, 1);
        return;
      }
      if (f.spandrel) { set(out, f.spandrel, 1 + (nz(ctx, 4) - 0.5) * 0.05); return; }
      wallHere(ctx, out);
      return;
    }
    if (tf >= f.sill && tf <= top) {
      if (als < hw) {
        if (f.kind === 'pair' && als < 0.07) { set(out, f.frame); return; }
        glassPx(ctx, out, f, fl, bi, (tf - f.sill) / f.winH, 1);
        return;
      }
      if (f.shutters && als < hw + 0.36) { set(out, f.shutters, (tf * 4) % 1 < 0.2 ? 0.86 : 1); return; }
    }
    if (f.lintel && tf > top && tf < top + 0.22 && als < hw + 0.12) { set(out, f.lintel); return; }
    if (tf < f.sill && tf > f.sill - 0.13 && als < hw + 0.1) { set(out, f.sillC ?? f.frame); return; }
    wallHere(ctx, out);
  };
}

/** Facade for a cylinder (s = angle, t = meters above the cylinder base). */
function roundFacade(f: Facade, r: number, zBase: number): Material {
  const circ = 2 * Math.PI * r;
  const n = Math.max(3, Math.round(circ / f.bay));
  const inner = facade({ ...f, bay: circ / n, margin: 0, fixedLen: circ, doors: undefined, recess: undefined, quoin: undefined });
  return (ctx, out) => {
    ctx.s = (ctx.s + Math.PI) * r;
    ctx.t += zBase;
    inner(ctx, out);
  };
}

/** Rusticated stone (horizontal grooves). */
function rustic(c: RGB): Material {
  return (ctx, out) => set(out, c, ((ctx.t / 0.45) % 1 < 0.13 ? 0.84 : 1) * (1 + (nz(ctx) - 0.5) * 0.06));
}

/** Projecting cornice with a top molding and bracket shadows. */
function corniceMat(c: RGB): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'roof') { set(out, c, 1.06); return; }
    const dt = ctx.info.height - ctx.t;
    if (dt < 0.14) { set(out, c, 1.14); return; }
    if (dt < 0.3) { set(out, c, 0.96); return; }
    set(out, c, (ctx.s / 0.6) % 1 < 0.32 ? 1.04 : 0.74);
  };
}

/** See-through iron railing (every other pixel column) with a solid top rail. */
function meshMat(c: RGB): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'roof' || ctx.info.height - ctx.t < 0.09) { set(out, c, 1.15); return; }
    if ((ctx.px & 1) === 0) { set(out, c); return; }
    out.a = 0;
  };
}

/** Opaque balcony railing panel with a light top rail. */
function railMat(c: RGB, topC: RGB = [226, 226, 222]): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'roof' || ctx.info.height - ctx.t < 0.1) { set(out, topC); return; }
    set(out, c, 0.9 + Math.min(1, ctx.info.height - ctx.t) * 0.12 + (nz(ctx, 2) - 0.5) * 0.04);
  };
}

function louver(c: RGB): Material {
  return (ctx, out) => set(out, c, (ctx.t / 0.28) % 1 < 0.35 ? 0.8 : 1.04);
}

function deckMat(c: RGB): Material {
  return (ctx, out) => set(out, c, ((ctx.s / 0.22) % 1 < 0.15 ? 0.84 : 1) * (1 + (nz(ctx, 6) - 0.5) * 0.08));
}

function flowerBed(): Material {
  return (ctx, out) => {
    const r = nz(ctx, 11);
    if (r > 0.82) { set(out, FLOWERS[Math.floor(((r - 0.82) / 0.18) * FLOWERS.length) % FLOWERS.length]); return; }
    set(out, r < 0.3 ? [96, 74, 54] : [72, 112, 50], 0.9 + r * 0.2);
  };
}

/** Parking asphalt with stall lines every `stall` m from xa (lines constant in x), in t bands. */
function stallsMat(xa: number, rows: [number, number][], stall = 2.6, alongY = false): Material {
  const asphalt: RGB = [84, 86, 90], line: RGB = [224, 224, 212];
  return (ctx, out) => {
    const a = alongY ? ctx.t : ctx.s, b = alongY ? ctx.s : ctx.t;
    for (const [r0, r1] of rows) {
      if (b >= r0 && b <= r1 && a >= xa - 0.06) {
        const f = (((a - xa) / stall) % 1 + 1) % 1;
        if (f < 0.045 || f > 0.985) { set(out, line); return; }
      }
    }
    set(out, asphalt, 1 + (nz(ctx, 9) - 0.5) * 0.08);
  };
}

function glassTop(c: RGB = [120, 150, 176]): Material {
  return (ctx, out) => set(out, c, 0.9 + ((ctx.s + ctx.t) % 1.2) * 0.15);
}

// ------------------------------------------------------------------ small parts

function shrub(sc: Scene, x: number, y: number, z: number, r: number, c: RGB, seed = 5): void {
  sc.ellipsoid(x, y, z + r * 0.72, r, r, r * 0.8, foliage(c, seed));
}

function roofTree(sc: Scene, rng: Rng, x: number, y: number, z: number, k = 0.6): void {
  const h = rng.range(4.8, 6.5) * k, r = rng.range(1.5, 2.1) * k;
  sc.cylinder(x, y, z, h * 0.5, 0.12 + 0.1 * k, solid([92, 68, 48], 0.1));
  sc.ellipsoid(x, y, z + h - r * 0.85, r, r, r * 0.9, foliage(jitter(rng.pick(LEAF), 0.15, rng.next()), 7));
}

function hedge(sc: Scene, x0: number, y0: number, x1: number, y1: number, h = 1.0): void {
  sc.box(x0, y0, 0, x1, y1, h, { wall: foliage(HEDGE, 3), top: foliage(mix(HEDGE, [130, 170, 80], 0.25), 4) });
}

function acUnit(sc: Scene, x: number, y: number, z: number, big = false): void {
  const w = big ? 1.7 : 1.05, d = big ? 1.3 : 0.85, h = big ? 1.1 : 0.7;
  const cx = x + w / 2, cy = y + d / 2, r = Math.min(w, d) * 0.33;
  const top: Material = (ctx, out) => {
    const dd = Math.hypot(ctx.s - cx, ctx.t - cy);
    if (dd < r) set(out, [74, 76, 80], dd < r * 0.3 ? 1.5 : 1);
    else set(out, [182, 184, 182], 1 + (nz(ctx) - 0.5) * 0.05);
  };
  sc.box(x, y, z, x + w, y + d, z + h, { wall: louver([190, 192, 190]), top });
}

function bulkhead(sc: Scene, r: Rect, z: number, h: number, wall: Material, capC: RGB = [176, 172, 166]): void {
  const doorWall: Material = (ctx, out) => {
    const dx = Math.abs(ctx.s - ctx.info.len / 2);
    if (dx < 0.5 && ctx.t < z + 2.15) { set(out, dx > 0.42 || ctx.t > z + 2.05 ? [66, 66, 70] : [104, 90, 74]); return; }
    wall(ctx, out);
  };
  sc.box(r[0], r[1], z, r[2], r[3], z + h, { wall, front: doorWall, back: doorWall });
  sc.box(r[0] - 0.1, r[1] - 0.1, z + h, r[2] + 0.1, r[3] + 0.1, z + h + 0.2, { wall: solid(capC), top: gravelRoof([132, 130, 126]) });
}

function chimney(sc: Scene, x: number, y: number, z0: number, z1: number, m: Material, w = 0.7, d = 0.9): void {
  sc.box(x, y, z0, x + w, y + d, z1, { wall: m, top: solid([58, 50, 46]) });
  sc.box(x - 0.06, y - 0.06, z1 - 0.18, x + w + 0.06, y + d + 0.06, z1, { wall: solid([150, 146, 140]), top: solid([60, 54, 50]) });
}

function skylight(sc: Scene, x: number, y: number, w: number, d: number, z: number): void {
  sc.box(x, y, z, x + w, y + d, z + 0.4, { wall: solid([178, 178, 174]), top: glassTop() });
}

function vent(sc: Scene, x: number, y: number, z: number): void {
  sc.cylinder(x, y, z, 0.7, 0.16, solid([156, 158, 160]), solid([80, 80, 84]));
}

function solarArray(sc: Scene, r: Rect, z: number): void {
  const panel: Material = (ctx, out) => {
    const edge = (ctx.s / 0.55) % 1 < 0.08 || (ctx.t / 0.55) % 1 < 0.1;
    set(out, edge ? [150, 160, 176] : [44, 62, 104], edge ? 1 : 0.95 + (ctx.t % 0.55) * 0.3);
  };
  const frame = solid([150, 152, 156]);
  for (let y = r[1]; y + 1.1 <= r[3]; y += 1.7) sc.shed(r[0], y, r[2], y + 1.1, z + 0.12, 0.55, panel, frame);
}

function umbrella(sc: Scene, x: number, y: number, z: number, c: RGB): void {
  sc.cylinder(x, y, z, 2.1, 0.05, solid([210, 210, 206]));
  sc.cone(x, y, z + 1.75, 0.55, 1.2, solid(c));
}

function lamp(sc: Scene, x: number, y: number): void {
  sc.cylinder(x, y, 0, 3.9, 0.07, solid([60, 62, 66]));
  sc.ellipsoid(x, y, 3.95, 0.22, 0.22, 0.14, (ctx, out) => { set(out, [250, 240, 200]); out.er = 255; out.eg = 230; out.eb = 170; });
}

function bench(sc: Scene, x: number, y: number, alongX: boolean): void {
  const w = alongX ? 1.5 : 0.5, d = alongX ? 0.5 : 1.5;
  sc.box(x - w / 2, y - d / 2, 0.15, x + w / 2, y + d / 2, 0.45, { wall: solid([120, 90, 60]), top: deckMat([150, 112, 76]) });
}

function antenna(sc: Scene, x: number, y: number, z: number, h: number): void {
  sc.cylinder(x, y, z, h, 0.12, solid([132, 132, 136]));
  sc.cylinder(x, y, z + h * 0.55, 0.12, 0.45, solid([150, 150, 154]));
  sc.ellipsoid(x, y, z + h, 0.2, 0.2, 0.2, (ctx, out) => { set(out, [220, 50, 40]); out.er = 255; out.eg = 40; out.eb = 30; });
}

function roofGarden(sc: Scene, rng: Rng, r: Rect, z: number): void {
  const [x0, y0, x1, y1] = r;
  sc.flat(x0, y0, x1, y1, z + 0.05, deckMat([164, 124, 86]), 'roof');
  const g = shrink(r, 0.5);
  sc.flat(g[0], g[1], g[2], g[3], z + 0.08, lawn([104, 146, 64], false), 'roof');
  const planter = { wall: concrete([170, 166, 158]), top: foliage([80, 124, 54], 3) };
  for (const [px, py] of [[x0 + 0.1, y0 + 0.1], [x1 - 1.0, y0 + 0.1], [x0 + 0.1, y1 - 1.0], [x1 - 1.0, y1 - 1.0]]) {
    sc.box(px, py, z, px + 0.9, py + 0.9, z + 0.55, planter);
    shrub(sc, px + 0.45, py + 0.45, z + 0.5, 0.42, rng.pick(LEAF));
  }
  if (x1 - x0 > 5 && y1 - y0 > 4) roofTree(sc, rng, (x0 + x1) / 2 + rng.range(-1, 1), (y0 + y1) / 2, z, 0.55);
  if (rng.chance(0.6)) umbrella(sc, x0 + 1.8, y1 - 1.8, z, rng.pick(PAL.awning));
}

/** Places non-overlapping roof furniture inside a set of roof rectangles. */
class Planner {
  used: Rect[] = [];
  constructor(private rects: readonly Rect[], private margin = 0.6) {}
  place(rng: Rng, w: number, d: number, tries = 14): Rect | null {
    for (let k = 0; k < tries; k++) {
      const r = this.rects[Math.floor(rng.next() * this.rects.length)];
      const ww = r[2] - r[0] - 2 * this.margin - w, dd = r[3] - r[1] - 2 * this.margin - d;
      if (ww < 0 || dd < 0) continue;
      const x = r[0] + this.margin + rng.next() * ww, y = r[1] + this.margin + rng.next() * dd;
      const c: Rect = [x, y, x + w, y + d];
      if (this.used.some((u) => c[0] < u[2] + 0.4 && c[2] > u[0] - 0.4 && c[1] < u[3] + 0.4 && c[3] > u[1] - 0.4)) continue;
      this.used.push(c);
      return c;
    }
    return null;
  }
}

interface RoofOpts {
  stairs?: number;
  ac?: number;
  tank?: boolean;
  skylights?: number;
  vents?: number;
  solar?: boolean;
  garden?: boolean;
  housing?: Material;
}

function roofDetails(sc: Scene, rng: Rng, P: Planner, z: number, o: RoofOpts): void {
  const housing = o.housing ?? stucco([198, 194, 186]);
  for (let i = 0; i < (o.stairs ?? 0); i++) {
    const r = P.place(rng, rng.range(2.6, 3.4), rng.range(3.0, 4.2));
    if (r) bulkhead(sc, r, z, rng.range(2.6, 3.1), housing);
  }
  if (o.garden) { const r = P.place(rng, rng.range(5, 8), rng.range(4, 6)); if (r) roofGarden(sc, rng, r, z); }
  if (o.tank) { const r = P.place(rng, 3, 3); if (r) waterTank(sc, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2, z); }
  if (o.solar) { const r = P.place(rng, rng.range(4.5, 7), rng.range(3.4, 5)); if (r) solarArray(sc, r, z); }
  for (let i = 0; i < (o.ac ?? 0); i++) {
    const big = rng.chance(0.3);
    const r = P.place(rng, big ? 1.7 : 1.05, big ? 1.3 : 0.85);
    if (r) acUnit(sc, r[0], r[1], z, big);
  }
  for (let i = 0; i < (o.skylights ?? 0); i++) { const r = P.place(rng, 1.2, 1.6); if (r) skylight(sc, r[0], r[1], 1.2, 1.6, z); }
  for (let i = 0; i < (o.vents ?? 0); i++) { const r = P.place(rng, 0.4, 0.4); if (r) vent(sc, r[0] + 0.2, r[1] + 0.2, z); }
}

/** Flat roof with gravel, parapet and optional details. */
function flatRoof(sc: Scene, rng: Rng, rects: readonly Rect[], z: number, parM: Material, parH = 0.6): void {
  roofSurface(sc, rects, z + 0.02, gravelRoof(rng.pick(PAL.flatRoof)));
  parapetRing(sc, rects, z, parH, 0.28, parM, solid([196, 192, 184], 0.04));
}

/** Projecting cornice band around a union (its top lies under the roof surface). */
function cornice(sc: Scene, rects: readonly Rect[], z: number, h: number, d: number, c: RGB, S: number): void {
  prism(sc, grow(rects, d, S), z - h, z, corniceMat(c), solid(c));
}

/** Front stoop: steps outward from the wall up to height h, with optional cheek walls. */
function stoop(sc: Scene, e: Edge, sc0: number, w: number, h: number, landing: number, m: Material, top: Material, cheek?: Material): void {
  const n = Math.max(2, Math.round(h / 0.19));
  const rise = h / n, run = 0.3;
  for (let k = 0; k < n; k++) eBox(sc, e, sc0 - w / 2, sc0 + w / 2, 0, landing + (n - 1 - k) * run, k * rise, (k + 1) * rise, { wall: m, top });
  if (!cheek) return;
  const oMax = landing + (n - 1) * run + 0.1;
  for (const sd of [-1, 1]) {
    const a = sc0 + sd * (w / 2), b = a + sd * 0.22;
    sideSlab(sc, e, Math.min(a, b), Math.max(a, b), [[0, 0], [oMax, 0], [oMax, 0.7], [landing, h + 0.8], [0, h + 0.8]], cheek);
  }
}

/** Zig-zag iron fire escape on a wall between s0 and s1. */
function fireEscape(sc: Scene, e: Edge, s0: number, s1: number, floors: number): void {
  const iron = solid(IRON, 0.05), grate = solid([74, 76, 80], 0.2), mesh = meshMat(IRON);
  const stair: Material = (ctx, out) => set(out, IRON, (ctx.t * 5) % 1 < 0.35 ? 1.6 : 1);
  const dep = 1.05, L = s1 - s0;
  for (let f = 1; f < floors; f++) {
    const z = f * FLOOR + 0.05;
    eBox(sc, e, s0, s1, 0, dep, z - 0.08, z, { wall: iron, top: grate });
    eBox(sc, e, s0, s1, dep - 0.05, dep, z, z + 0.95, { wall: mesh, top: iron });
    eBox(sc, e, s0, s0 + 0.05, 0.05, dep, z, z + 0.95, { wall: mesh, top: iron });
    eBox(sc, e, s1 - 0.05, s1, 0.05, dep, z, z + 0.95, { wall: mesh, top: iron });
    if (f < floors - 1) {
      const run = Math.min(2.6, L - 0.6);
      const dir = f % 2 === 0;
      const sa = dir ? s0 + 0.3 : s1 - 0.3, sb = dir ? sa + run : sa - run;
      quad2(sc, [eP3(e, sa, 0.3, z), eP3(e, sa, 0.8, z), eP3(e, sb, 0.8, z + FLOOR), eP3(e, sb, 0.3, z + FLOOR)], stair);
    }
  }
  // Counterweighted drop ladder below the first platform.
  const sl = s0 + 0.5;
  quad2(sc, [eP3(e, sl, 0.85, 1.6), eP3(e, sl + 0.45, 0.85, 1.6), eP3(e, sl + 0.45, 0.85, FLOOR), eP3(e, sl, 0.85, FLOOR)], meshMat(IRON));
}

/** Projecting (optionally canted) bay window on a wall, from z0 to z1. */
function bayWindow(sc: Scene, e: Edge, s0: number, s1: number, dep: number, z0: number, z1: number, wall: Material, capC: RGB, canted: boolean): void {
  const c = canted ? Math.min(dep * 0.75, (s1 - s0) * 0.3) : 0;
  const pts = (d: number, g: number): [number, number][] => [ePt(e, s0 - g, 0), ePt(e, s0 + c - g * 0.4, d), ePt(e, s1 - c + g * 0.4, d), ePt(e, s1 + g, 0)];
  extrudeConvex(sc, pts(dep, 0), z0, z1, wall, undefined, 3);
  extrudeConvex(sc, pts(dep + 0.14, 0.1), z1, z1 + 0.32, corniceMat(capC), solid(capC), 3);
}

function garageDoorMat(base: Material, s0: number, s1: number, h: number, c: RGB = [226, 222, 212]): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'front' && ctx.t < h + 0.12 && ctx.s > s0 - 0.12 && ctx.s < s1 + 0.12) {
      if (ctx.t > h || ctx.s < s0 || ctx.s > s1) { set(out, [236, 234, 228]); return; }
      set(out, c, (ctx.t / 0.42) % 1 < 0.14 ? 0.84 : 1);
      return;
    }
    base(ctx, out);
  };
}

/** Parking lot with stalls along x (cars nose-in along y); fills some stalls with cars. */
function parkingRow(sc: Scene, rng: Rng, x0: number, x1: number, ya: number, yb: number, fill = 0.6, z = 0.03): void {
  const n = Math.floor((x1 - x0) / 2.6);
  const xa = x0 + (x1 - x0 - n * 2.6) / 2;
  sc.ground(x0, Math.min(ya, yb), x1, Math.max(ya, yb), stallsMat(xa, [[Math.min(ya, yb), Math.min(ya, yb) + 5], [Math.max(ya, yb) - 5, Math.max(ya, yb)]]), z);
  for (let i = 0; i < n; i++) {
    if (rng.chance(fill)) car(sc, rng, xa + (i + 0.5) * 2.6, Math.min(ya, yb) + 2.6, false);
  }
}

// ------------------------------------------------------------------ res-1: houses

/** Detached suburban house on a 1x1 lot. */
function house(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.chance(0.55) ? 2 : 1;
  const wallC = rng.chance(0.3) ? rng.pick(PAL.brick) : rng.pick(PAL.siding);
  const isBrick = PAL.brick.includes(wallC);
  const base: Material = isBrick ? brick(wallC) : rng.chance(0.25) ? stucco(rng.pick(PAL.stucco)) : siding(wallC);
  const spec = standardWindows(rng, floors, {
    door: rng.pick(PAL.door),
    shutters: rng.chance(0.35) ? rng.pick([[60, 70, 60], [40, 60, 90], [90, 50, 40], [30, 30, 30]]) : undefined,
    margin: 0.8,
  });
  const wall = windows(base, spec);
  const roofC = rng.pick(PAL.shingle);
  const roof = rng.chance(0.15) ? tiles(rng.pick(PAL.terracotta)) : shingles(roofC);

  // Main block, set back from the street.
  const w = rng.range(8, 10.5);
  const d = rng.range(6.5, 8.5);
  const x0 = rng.range(1.5, S - w - 1.5);
  const y0 = rng.range(1.8, S - d - 4.2);
  const x1 = x0 + w, y1 = y0 + d;
  const zTop = floors * FLOOR;
  sc.box(x0, y0, 0, x1, y1, zTop, { wall });
  const pitch = rng.range(0.45, 0.75);
  if (rng.chance(0.55)) sc.gable(x0, y0, x1, y1, zTop, (d / 2) * pitch, true, roof, base);
  else sc.hip(x0, y0, x1, y1, zTop, (Math.min(w, d) / 2) * pitch, roof);

  // Optional wing / garage.
  if (rng.chance(0.55)) {
    const gw = rng.range(3.5, 4.5);
    const left = x0 > S - x1;
    const gx0 = left ? x0 - gw : x1;
    const gx1 = left ? x0 : x1 + gw;
    if (gx0 > 0.4 && gx1 < S - 0.4) {
      const gd = rng.range(5, Math.min(6.5, d));
      const gy1 = y1 + rng.range(-0.5, 0.8);
      const gy0 = gy1 - gd;
      const garageWall: Material = (ctx, out) => {
        if (ctx.info.side === 'front' && ctx.t < 2.3 && ctx.s > 0.5 && ctx.s < ctx.info.len - 0.5) {
          const slat = (ctx.t / 0.4) % 1 < 0.12;
          out.r = 214 * (slat ? 0.85 : 1); out.g = 210 * (slat ? 0.85 : 1); out.b = 200 * (slat ? 0.85 : 1);
          return;
        }
        base(ctx, out);
      };
      sc.box(gx0, gy0, 0, gx1, gy1, 2.9, { wall: garageWall });
      sc.gable(gx0, gy0, gx1, gy1, 2.9, 1.4, false, roof, base, 0.3);
      // Driveway to the street.
      sc.ground(gx0 + 0.3, gy1, gx1 - 0.3, S, paving([168, 164, 156], 2), 0.02);
      if (rng.chance(0.6)) car(sc, rng, (gx0 + gx1) / 2, Math.min(S - 2.4, gy1 + 2.6), false);
    }
  } else {
    // Front walk.
    const cx = (x0 + x1) / 2;
    sc.ground(cx - 0.6, y1, cx + 0.6, S, paving([190, 186, 176], 0.8), 0.02);
  }

  // Porch roof over the door.
  if (rng.chance(0.5)) {
    const cx = (x0 + x1) / 2;
    const post = solid([236, 232, 222]);
    sc.box(cx - 1.6, y1, 2.5, cx + 1.6, y1 + 1.6, 2.7, { wall: post, top: solid(roofC) });
    sc.box(cx - 1.5, y1 + 1.4, 0, cx - 1.3, y1 + 1.6, 2.5, { wall: post });
    sc.box(cx + 1.3, y1 + 1.4, 0, cx + 1.5, y1 + 1.6, 2.5, { wall: post });
  }

  // Chimney.
  if (rng.chance(0.5)) {
    const cx = rng.chance(0.5) ? x0 + 1.2 : x1 - 1.9;
    const chim = brick(jitter(PAL.brick[0], 0.2, rng.next()));
    sc.box(cx, y0 + d * 0.3, zTop - 0.5, cx + 0.8, y0 + d * 0.3 + 0.8, zTop + (d / 2) * pitch + 0.8, { wall: chim, top: solid([60, 50, 45]) });
  }

  // Backyard pool for some houses.
  if (rng.chance(0.18) && y0 > 4.5) {
    const px0 = rng.range(1.5, S - 6);
    sc.ground(px0 - 0.5, 0.9, px0 + 4.5, 3.9, paving([210, 206, 196], 0.6), 0.02);
    sc.ground(px0, 1.3, px0 + 4, 3.5, pool(), 0.04);
  }

  if (rng.chance(0.7)) fence(sc, rng);
  // Yard trees.
  const nt = rng.int(0, 2);
  for (let i = 0; i < nt; i++) {
    const tx = rng.chance(0.5) ? rng.range(1.5, Math.max(1.6, x0 - 1.5)) : rng.range(Math.min(S - 1.6, x1 + 1.5), S - 1.5);
    const ty = rng.range(2, S - 2);
    if (tx > 1 && tx < S - 1) smallTree(sc, rng, tx, ty, rng.range(0.6, 0.85));
  }
}

/** Material for a small dormer front: siding with one centered window. */
function dormerFront(base: Material, zb: number, glass: RGB, frame: RGB): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'front') {
      const dx = Math.abs(ctx.s - ctx.info.len / 2), dt = ctx.t - zb;
      if (dx < 0.55 && dt > 0.25 && dt < 1.45) {
        if (dx > 0.45 || dt < 0.33 || dt > 1.37) { set(out, frame); return; }
        glassPx(ctx, out, { glass, lit: 0.4 }, 9, Math.round(ctx.s), (dt - 0.33) / 1.04, 1);
        return;
      }
    }
    base(ctx, out);
  };
}

/** Gabled dormer on the front slope of a ridge-along-x gable roof. */
function dormer(sc: Scene, cx: number, yEave: number, ym: number, zEave: number, h: number, o: number, base: Material, roof: Material, glass: RGB, frame: RGB): void {
  const yf = yEave - 0.25;
  const zRoof = (y: number): number => zEave - 0.15 + ((yEave + o - y) / (yEave + o - ym)) * (h + 0.15);
  const zb = zRoof(yf) - 0.05;
  const zt = zb + 1.65;
  const yb = Math.max(ym - 0.2, yf - 3);
  sc.box(cx - 0.8, yb, zb - 0.6, cx + 0.8, yf, zt, { wall: base, front: dormerFront(base, zb, glass, frame) });
  sc.gable(cx - 0.8, yb, cx + 0.8, yf, zt, 0.75, false, roof, base, 0.15);
}

/** One-storey bungalow with a deep columned porch. */
function bungalow(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const craft: RGB[] = [[150, 160, 120], [120, 140, 150], [176, 146, 112], [206, 194, 160], [146, 124, 102], [184, 174, 142], [112, 132, 112], [196, 176, 150]];
  const wallC = rng.pick(craft);
  const base: Material = rng.chance(0.22) ? stucco(rng.pick(PAL.stucco)) : siding(wallC);
  const trimC: RGB = rng.pick([[240, 236, 226], [228, 220, 200], [96, 74, 58], [62, 70, 62]]);
  const trim = solid(trimC);
  const stone = rng.chance(0.5) ? rustic([150, 140, 126]) : brick(rng.pick(PAL.brick));
  const left = rng.chance(0.5);
  const w0 = rng.range(9.5, 11);
  const x0 = left ? rng.range(1.0, 1.5) : 0;
  const w = Math.min(w0, S - 4.4 - (left ? x0 : 1.0));
  const X0 = left ? x0 : S - rng.range(1.0, 1.5) - w;
  const X1 = X0 + w;
  const d = rng.range(7.5, 8.8);
  const pd = rng.range(2.0, 2.5);
  const y1 = S - pd - rng.range(2.6, 3.4);
  const y0 = Math.max(1.2, y1 - d);
  const fz = 0.45;
  const spec = standardWindows(rng, 1, { door: rng.pick(PAL.door), margin: 0.8, z0: fz, frame: trimC, winH: 1.5 });
  sc.box(X0 - 0.1, y0 - 0.1, 0, X1 + 0.1, y1 + 0.1, fz, { wall: stone });
  const zE = fz + 2.9;
  sc.box(X0, y0, fz, X1, y1, zE, { wall: windows(base, spec) });
  const roofC = rng.pick(PAL.shingle);
  const roof = shingles(roofC);
  const style = rng.int(0, 2);
  let ridge = zE;
  if (style === 0) { const h = (Math.min(w, y1 - y0) / 2) * 0.45; sc.hip(X0, y0, X1, y1, zE, h, roof, 0.7); ridge = zE + h; }
  else if (style === 1) { const h = ((y1 - y0) / 2) * 0.55; sc.gable(X0, y0, X1, y1, zE, h, true, roof, base, 0.6); ridge = zE + h; }
  else { const h = (w / 2) * 0.42; sc.gable(X0, y0, X1, y1, zE, h, false, roof, base, 0.6); ridge = zE + h; }
  if (style === 1 && rng.chance(0.6)) {
    const g = rng.pick(PAL.glassDay);
    dormer(sc, (X0 + X1) / 2, y1, (y0 + y1) / 2, zE, ((y1 - y0) / 2) * 0.55, 0.6, base, roof, g, trimC);
  }

  // Porch across the front.
  const cx = (X0 + X1) / 2;
  const pw = rng.chance(0.5) ? w : Math.max(4.5, w * rng.range(0.55, 0.7));
  const px0 = pw >= w ? X0 : cx - pw / 2, px1 = pw >= w ? X1 : cx + pw / 2;
  const py1 = y1 + pd;
  sc.box(px0, y1, 0, px1, py1, fz, { wall: stone, top: deckMat(rng.pick([[170, 140, 104], [150, 150, 146], [136, 104, 80]])) });
  const ncol = pw > 7 ? 4 : 3;
  for (let i = 0; i < ncol; i++) {
    const x = px0 + 0.35 + ((px1 - px0 - 0.7) * i) / (ncol - 1);
    sc.box(x - 0.24, py1 - 0.55, fz, x + 0.24, py1 - 0.07, fz + 0.95, { wall: stone, top: solid([170, 164, 154]) });
    sc.box(x - 0.13, py1 - 0.44, fz + 0.95, x + 0.13, py1 - 0.18, zE - 0.25, { wall: trim });
  }
  // Railings between columns (not at the steps).
  for (let i = 0; i + 1 < ncol; i++) {
    const xa = px0 + 0.35 + ((px1 - px0 - 0.7) * i) / (ncol - 1) + 0.24;
    const xb = px0 + 0.35 + ((px1 - px0 - 0.7) * (i + 1)) / (ncol - 1) - 0.24;
    if (cx > xa && cx < xb) continue;
    sc.box(xa, py1 - 0.34, fz, xb, py1 - 0.28, fz + 0.85, { wall: meshMat(trimC), top: trim });
  }
  if (style === 2 || rng.chance(0.4)) sc.gable(px0 - 0.2, y1 - 0.3, px1 + 0.2, py1 + 0.25, zE - 0.25, Math.min(1.6, (pw / 2) * 0.45), false, roof, siding(trimC), 0.25);
  else sc.shed(px0 - 0.25, y1, px1 + 0.25, py1 + 0.3, zE - 0.4, 0.55, roof, trim);
  for (let k = 0; k < 2; k++) sc.box(cx - 1.0, py1, 0, cx + 1.0, py1 + 0.35 * (2 - k), (k + 1) * 0.15, { wall: solid([170, 166, 158]), top: solid([186, 182, 174]) });
  sc.ground(cx - 0.6, py1 + 0.7, cx + 0.6, S, paving([192, 188, 178], 0.8), 0.02);

  // Exterior chimney on one gable end.
  const chim = rng.chance(0.5) ? brick(jitter(PAL.brick[1], 0.2, rng.next())) : rustic([160, 150, 136]);
  const chx = left ? X0 - 0.65 : X1 + 0.05;
  if (chx > 0.35 && chx + 0.6 < S - 0.35 && rng.chance(0.7)) chimney(sc, chx, (y0 + y1) / 2 - 0.5, 0, ridge + 0.6, chim, 0.6, 1.0);

  // Driveway and garage on the open side.
  const dx0 = left ? X1 + 0.6 : 0.5, dx1 = left ? S - 0.5 : X0 - 0.6;
  if (dx1 - dx0 > 2.8) {
    sc.ground(dx0 + 0.2, 1.4, dx1 - 0.2, S, paving([170, 166, 158], 2), 0.02);
    if (rng.chance(0.6)) {
      const gy0 = 0.9, gy1 = 6.9;
      sc.box(dx0, gy0, 0, dx1, gy1, 2.7, { wall: garageDoorMat(base, 0.4, dx1 - dx0 - 0.4, 2.2) });
      sc.gable(dx0, gy0, dx1, gy1, 2.7, 1.2, false, roof, base, 0.25);
      if (rng.chance(0.7)) car(sc, rng, (dx0 + dx1) / 2, gy1 + 3.2, false);
    } else if (rng.chance(0.8)) car(sc, rng, (dx0 + dx1) / 2, y0 + 3, false);
  }

  // Foundation planting and yard.
  for (let x = X0 + 0.6; x < X1 - 0.4; x += rng.range(1.2, 1.8)) if (x < px0 - 0.4 || x > px1 + 0.4) shrub(sc, x, y1 + 0.55, 0, 0.5, rng.pick(LEAF));
  if (rng.chance(0.6)) sc.ground(px0, py1 + 0.1, cx - 0.9, py1 + 1.0, flowerBed(), 0.03);
  if (rng.chance(0.65)) fence(sc, rng);
  if (rng.chance(0.8)) smallTree(sc, rng, left ? X0 + rng.range(1, 2) : X1 - rng.range(1, 2), S - rng.range(1.4, 2.0), rng.range(0.65, 0.85));
  if (rng.chance(0.6) && y0 > 4) smallTree(sc, rng, rng.range(X0 + 1, X1 - 1), rng.range(1.5, y0 - 1.5), rng.range(0.7, 0.9));
}

/** Symmetric colonial or Cape Cod with a columned portico. */
function colonial(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const cape = rng.chance(0.35);
  const floors = cape ? 1 : 2;
  const brickHouse = !cape && rng.chance(0.35);
  const light: RGB[] = [[240, 238, 230], [232, 226, 206], [206, 214, 222], [236, 222, 176], [214, 206, 190], [196, 206, 196]];
  const wc = brickHouse ? rng.pick(PAL.brick) : rng.pick(light);
  const base: Material = brickHouse ? brick(wc) : siding(wc);
  const white: RGB = [244, 242, 236];
  const shutterC = rng.pick([[40, 44, 40], [44, 66, 52], [42, 58, 88], [110, 42, 38], [70, 70, 74]] as RGB[]);
  const wing = rng.chance(0.55);
  const ww = wing ? rng.range(3.6, 4.4) : 0;
  const w = Math.min(rng.range(10, 12), S - 2.4 - ww);
  const d = cape ? rng.range(7, 7.8) : rng.range(7.2, 8.2);
  const wingLeft = rng.chance(0.5);
  const X0 = (S - w - ww) / 2 + (wingLeft ? ww : 0);
  const X1 = X0 + w;
  const y1 = S - rng.range(4.4, 5.4);
  const y0 = y1 - d;
  const nbay = w >= 11 ? 5 : 3;
  const bay = (w - 1.8) / nbay - 0.01;
  const spec = standardWindows(rng, floors, {
    door: rng.pick([[40, 44, 40], [110, 36, 32], [30, 50, 80], [240, 240, 236]] as RGB[]), shutters: shutterC, margin: 0.9, bay,
    winW: nbay === 5 ? 0.95 : 1.15, winH: 1.6, frame: white,
  });
  const zE = floors * FLOOR;
  sc.box(X0, y0, 0, X1, y1, zE, { wall: windows(base, spec) });
  const roofC = rng.pick(PAL.shingle);
  const roof = shingles(roofC);
  const h = (d / 2) * (cape ? 0.95 : rng.range(0.6, 0.75));
  sc.gable(X0, y0, X1, y1, zE, h, true, roof, base, 0.3);
  // White eave trim.
  sc.box(X0 - 0.05, y1, zE - 0.28, X1 + 0.05, y1 + 0.12, zE - 0.1, { wall: solid(white), top: solid(white) });
  if (cape || rng.chance(0.25)) {
    const g = rng.pick(PAL.glassDay);
    const m = (w - nbay * bay) / 2;
    const idx = nbay === 5 ? [0, 2, 4] : [0, 2];
    for (const i of idx) dormer(sc, X1 - (m + (i + 0.5) * bay), y1, (y0 + y1) / 2, zE, h, 0.3, siding(white), roof, g, white);
  }
  // Portico with pediment.
  const cx = (X0 + X1) / 2;
  const pw = rng.chance(0.5) ? 2.8 : 3.6;
  const pd = 1.6;
  const ptop = Math.min(zE - 0.15, 3.0);
  sc.box(cx - pw / 2 - 0.2, y1, 0, cx + pw / 2 + 0.2, y1 + pd + 0.2, 0.3, { wall: solid([200, 196, 188]), top: solid([214, 210, 202]) });
  for (const sx of pw > 3 ? [-1, -0.33, 0.33, 1] : [-1, 1]) {
    const x = cx + sx * (pw / 2 - 0.2);
    sc.cylinder(x, y1 + pd - 0.2, 0.3, ptop - 0.55, 0.15, solid(white));
  }
  sc.box(cx - pw / 2, y1, ptop - 0.3, cx + pw / 2, y1 + pd, ptop, { wall: solid(white), top: solid(white) });
  sc.gable(cx - pw / 2, y1 - 0.2, cx + pw / 2, y1 + pd, ptop, 0.85, false, roof, solid(white), 0.12);
  for (let k = 0; k < 2; k++) sc.box(cx - 1.0, y1 + pd + 0.2, 0, cx + 1.0, y1 + pd + 0.2 + 0.3 * (2 - k), 0.1 + k * 0.1, { wall: solid([196, 192, 184]), top: solid([210, 206, 198]) });
  sc.ground(cx - 0.7, y1 + pd + 0.6, cx + 0.7, S, paving([196, 190, 178], 0.7), 0.02);
  // Chimneys at the gable ends.
  const chim = brick(jitter(PAL.brick[0], 0.15, rng.next()));
  const ym = (y0 + y1) / 2;
  chimney(sc, X0 + 0.5, ym - 0.45, zE, zE + h + 0.9, chim, 0.8, 0.9);
  if (rng.chance(0.5)) chimney(sc, X1 - 1.3, ym - 0.45, zE, zE + h + 0.9, chim, 0.8, 0.9);
  // Side wing: garage or sunroom.
  if (wing) {
    const gx0 = wingLeft ? X0 - ww : X1, gx1 = wingLeft ? X0 : X1 + ww;
    const gy1 = y1 - rng.range(0.3, 1.2), gy0 = Math.max(y0 + 0.5, gy1 - 6.5);
    const garage = rng.chance(0.6);
    const wingWall = garage ? garageDoorMat(base, 0.45, ww - 0.45, 2.2) : windows(base, { ...spec, floors: 1, door: undefined, shutters: undefined, bay: 1.6, winW: 1.2, winH: 1.7, margin: 0.4 });
    sc.box(gx0, gy0, 0, gx1, gy1, 3.0, { wall: wingWall });
    sc.gable(gx0, gy0, gx1, gy1, 3.0, (gy1 - gy0) * 0.3, true, roof, base, 0.25);
    if (garage) {
      sc.ground(gx0 + 0.3, gy1, gx1 - 0.3, S, paving([172, 168, 160], 2), 0.02);
      if (rng.chance(0.6)) car(sc, rng, (gx0 + gx1) / 2, Math.min(S - 2.4, gy1 + 2.8), false);
    }
  }
  // Symmetric planting.
  for (const sd of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const x = cx + sd * (pw / 2 + 0.9 + k * 1.2);
      if (x > X0 + 0.4 && x < X1 - 0.4) shrub(sc, x, y1 + 0.5, 0, 0.45 + (k === 0 ? 0.1 : 0), rng.pick(LEAF));
    }
  }
  if (rng.chance(0.5)) hedge(sc, 0.4, S - 0.9, cx - 1.0, S - 0.4, 0.8);
  if (rng.chance(0.5)) hedge(sc, cx + 1.0, S - 0.9, S - 0.4, S - 0.4, 0.8);
  if (rng.chance(0.6)) fence(sc, rng);
  if (rng.chance(0.85)) smallTree(sc, rng, rng.chance(0.5) ? rng.range(1.5, 3) : rng.range(S - 3, S - 1.5), S - rng.range(1.6, 2.6), rng.range(0.7, 0.9));
  if (y0 > 4 && rng.chance(0.7)) smallTree(sc, rng, rng.range(2, S - 2), rng.range(1.6, y0 - 1.4), rng.range(0.75, 0.95));
}

// ------------------------------------------------------------------ res-2: row houses & walk-ups

/** A row of attached brownstones / row houses with stoops, bay windows and cornices. */
function rowHouses(sc: Scene, rng: Rng, X0: number, X1: number, yF: number, depth: number, units: number): void {
  const S = sc.S;
  const uw = (X1 - X0) / units;
  const style = rng.pick(['brown', 'brown', 'mixed', 'painted', 'brick'] as const);
  const baseFl = rng.int(3, 4);
  const gh = rng.range(1.1, 1.4);
  const y0 = yF - depth;
  const glass = rng.pick(PAL.glassDay);
  const lit = rng.range(0.25, 0.55);
  const nbay = uw >= 4.4 ? 3 : 2;
  const bays = nbay === 3 && rng.chance(0.55);
  const canted = rng.chance(0.6);
  const ironFence = rng.chance(0.7);
  const fenceM = meshMat(IRON);
  for (let i = 0; i < units; i++) {
    const ux0 = X0 + i * uw, ux1 = ux0 + uw;
    const fl = Math.max(2, Math.min(5, baseFl + (rng.chance(0.3) ? rng.pick([-1, 1]) : 0)));
    const kind = style === 'mixed' ? rng.pick(['brown', 'painted', 'brick'] as const) : style;
    const c: RGB = kind === 'brown' ? jitter(rng.pick(BROWNSTONE), 0.1, rng.next()) : kind === 'painted' ? rng.pick(PAINTED) : jitter(rng.pick(PAL.brick), 0.1, rng.next());
    const base = kind === 'brick' ? brick(c) : stucco(c);
    const trim: RGB = kind === 'brown' ? mix(c, [236, 220, 196], 0.25) : kind === 'painted' ? mix(c, [255, 255, 250], 0.55) : rng.pick(STONE);
    const corC = kind === 'painted' ? rng.pick(CORNICE) : rng.pick([CORNICE[0], CORNICE[1], CORNICE[4], CORNICE[5], CORNICE[2]]);
    const mirror = i % 2 === 1;
    const margin = 0.32;
    const bay = (uw - 2 * margin) / nbay - 0.002;
    const { m } = bayLayout(uw, bay, margin);
    const doorBay = mirror ? nbay - 1 : 0;
    const doorS = m + (doorBay + 0.5) * bay;
    const zW = gh + fl * FLOOR + 0.5;
    const spec: Facade = {
      base, floors: fl, z0: gh, floorH: FLOOR, bay, winW: Math.min(1.12, bay - 0.42), winH: rng.pick([1.9, 2.0]), sill: 0.62,
      glass, frame: kind === 'painted' ? [250, 248, 240] : rng.pick(PAL.trim), lit, margin, kind: 'punched',
      lintel: trim, sillC: trim, ground: rustic(mix(c, [70, 60, 52], 0.18)), groundTop: gh, under: [0.3, gh - 0.2],
    };
    const fe = mkEdge(ux0, yF, ux1, yF, 0, 1);
    const front = facade({ ...spec, doors: [doorS], doorW: 1.15, doorH: 2.45, doorZ: gh, doorC: rng.pick(PAL.door) });
    const back = facade(spec);
    const endWin = rng.chance(0.35);
    sc.box(ux0, y0, 0, ux1, yF, zW, { wall: back, front, left: i === 0 && endWin ? back : base, right: i === units - 1 && endWin ? back : base });
    // Cornice, roof and party-wall parapets.
    eBox(sc, fe, 0, uw, 0, 0.42, zW - 0.6, zW + 0.1, { wall: corniceMat(corC), top: solid(corC) });
    sc.flat(ux0, y0, ux1, yF, zW + 0.02, gravelRoof(mix(rng.pick(PAL.flatRoof), [60, 60, 60], 0.2)), 'roof');
    const par = solid(mix(c, [90, 80, 74], 0.2));
    sc.box(ux0, y0, zW, ux1, y0 + 0.25, zW + 0.35, { wall: par, top: solid([180, 176, 170]) });
    sc.box(ux0, y0, zW, ux0 + 0.22, yF, zW + 0.4, { wall: par, top: solid([180, 176, 170]) });
    if (i === units - 1) sc.box(ux1 - 0.22, y0, zW, ux1, yF, zW + 0.4, { wall: par, top: solid([180, 176, 170]) });
    // Roof furniture.
    const P = new Planner([[ux0 + 0.3, y0 + 0.3, ux1 - 0.3, yF - 0.6]], 0.2);
    if (rng.chance(0.75)) {
      const chx = mirror ? ux1 - 0.95 : ux0 + 0.25;
      const chy = y0 + depth * rng.range(0.25, 0.6);
      chimney(sc, chx, chy, zW, zW + rng.range(1.0, 1.6), brick(mix(c, [120, 80, 60], 0.4)), 0.7, 1.0);
      P.used.push([chx, chy, chx + 0.7, chy + 1.0]);
    }
    if (rng.chance(0.15)) {
      const r = P.place(rng, uw - 1.4, 3.5);
      if (r) {
        sc.flat(r[0], r[1], r[2], r[3], zW + 0.08, deckMat([168, 128, 90]), 'roof');
        umbrella(sc, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2, zW, rng.pick(PAL.awning));
      }
    }
    roofDetails(sc, rng, P, zW, { skylights: rng.int(0, 1), ac: rng.int(0, 1), vents: rng.int(0, 2) });
    // Bay window over garden level and the parlor floors.
    if (bays) {
      const sA = m + (doorBay === 0 ? 1 : 0) * bay + 0.12, sB = sA + 2 * bay - 0.24;
      const bz = gh + Math.min(fl, rng.chance(0.5) ? fl : 2) * FLOOR - 0.15;
      const bf = facade({ ...spec, bay: 0.78, winW: 0.56, margin: 0.1, under: undefined });
      bayWindow(sc, fe, sA, sB, 0.85, 0, bz, bf, corC, canted);
    }
    // Stoop with cheek walls and a door hood.
    const stoneM = kind === 'brick' ? stucco(mix(trim, [150, 140, 128], 0.3)) : stucco(mix(c, [60, 50, 44], 0.1));
    const stoneTop = solid(kind === 'brick' ? mix(trim, [170, 160, 150], 0.3) : mix(c, [200, 190, 180], 0.15));
    stoop(sc, fe, doorS, 1.5, gh, 1.0, stoneM, stoneTop, stoneM);
    eBox(sc, fe, doorS - 0.85, doorS + 0.85, 0, 0.32, gh + 2.62, gh + 2.88, { wall: solid(trim), top: solid(trim) });
    // Areaway: planting bed and iron fence along the sidewalk.
    const sx = ux1 - doorS;
    const fx0 = mirror ? ux0 + 0.15 : ux0 + 0.15, fx1 = mirror ? sx - 1.1 : ux1 - 0.15;
    const gx0 = mirror ? ux0 + 0.15 : sx + 1.1, gx1 = mirror ? sx - 1.1 : ux1 - 0.15;
    if (gx1 - gx0 > 0.8) {
      sc.ground(gx0, yF + 1.1, gx1, S - 0.75, rng.chance(0.5) ? flowerBed() : lawn([92, 132, 58]), 0.03);
      if (rng.chance(0.6)) shrub(sc, rng.range(gx0 + 0.5, gx1 - 0.5), yF + 1.6, 0, 0.45, rng.pick(LEAF));
      if (ironFence) sc.box(mirror ? fx0 : gx0, S - 0.62, 0, mirror ? fx1 : gx1, S - 0.56, 1.0, { wall: fenceM, top: solid(IRON) });
    }
    // Rear yard.
    sc.box(ux0 - 0.04, 0.4, 0, ux0 + 0.04, y0, 1.6, { wall: solid([142, 112, 84], 0.1), top: solid([150, 120, 90]) });
    if (rng.chance(0.4) && y0 > 4) smallTree(sc, rng, (ux0 + ux1) / 2 + rng.range(-0.8, 0.8), rng.range(1.8, y0 - 1.6), rng.range(0.55, 0.7));
    else if (rng.chance(0.5)) sc.ground(ux0 + 0.3, y0 - 2.4, ux1 - 0.3, y0, paving([176, 168, 156], 0.6), 0.02);
  }
  sc.box(X1 - 0.04, 0.4, 0, X1 + 0.04, y0, 1.6, { wall: solid([142, 112, 84], 0.1), top: solid([150, 120, 90]) });
  sc.box(X0, 0.36, 0, X1, 0.44, 1.6, { wall: solid([142, 112, 84], 0.1), top: solid([150, 120, 90]) });
  // Street trees in pits along the curb.
  const nt = rng.int(0, 2);
  for (let k = 0; k < nt; k++) {
    const tx = X0 + ((k + 0.5) / nt) * (X1 - X0) + rng.range(-0.5, 0.5);
    sc.ground(tx - 0.6, S - 1.4, tx + 0.6, S - 0.3, solid([96, 78, 60], 0.2), 0.03);
    smallTree(sc, rng, tx, S - 0.85, rng.range(0.6, 0.75));
  }
}

/** Pre-war walk-up apartment building with cornice, portal, fire escape and roof tank. */
function walkUp(sc: Scene, rng: Rng, r: Rect, floors: number, openL = true, openR = true): void {
  const S = sc.S;
  const [x0, y0, x1, y1] = r;
  const w = x1 - x0;
  const isBrick = rng.chance(0.68);
  const c: RGB = isBrick ? jitter(rng.pick(PAL.brick), 0.12, rng.next()) : rng.pick([...PAL.stucco, ...STONE, ...PAINTED]);
  const base = isBrick ? brick(c) : stucco(c);
  const trim: RGB = isBrick ? rng.pick(STONE) : mix(c, [255, 255, 250], 0.45);
  const corC = rng.pick(CORNICE);
  const pair = rng.chance(0.3);
  const doorZ = 0.5;
  const allBands = rng.chance(0.35);
  const spec = fspec(rng, {
    base, floors, bay: pair ? rng.range(3.0, 3.4) : rng.pick([2.3, 2.5, 2.7]), winW: pair ? 1.9 : rng.pick([1.0, 1.1, 1.2]),
    winH: rng.pick([1.6, 1.8]), sill: 0.85, margin: 0.7, kind: pair ? 'pair' : 'punched', lintel: trim, sillC: trim,
    band: trim, bandAt: allBands ? (f) => f >= 1 : (f) => f === 1 || f === floors - 1,
    ground: rng.chance(0.6) ? rustic(mix(trim, [120, 112, 104], 0.3)) : undefined, quoin: rng.chance(0.35) ? trim : undefined,
    doorW: 1.5, doorH: 2.45, doorZ, doorC: rng.pick(PAL.door),
  });
  const zW = floors * FLOOR + 0.6;
  const fe = frontEdge(r);
  const sideF = facade(spec);
  sc.box(x0, y0, 0, x1, y1, zW, { wall: sideF, front: facade({ ...spec, doors: [w / 2] }), left: openL ? sideF : base, right: openR ? sideF : base });
  // Entrance portal with pilasters, entablature and steps.
  const pc = w / 2;
  const trimM = solid(trim), trimTop = solid(mix(trim, [255, 255, 255], 0.2));
  eBox(sc, fe, pc - 1.25, pc - 0.92, 0, 0.24, doorZ, doorZ + 2.75, { wall: trimM, top: trimTop });
  eBox(sc, fe, pc + 0.92, pc + 1.25, 0, 0.24, doorZ, doorZ + 2.75, { wall: trimM, top: trimTop });
  eBox(sc, fe, pc - 1.45, pc + 1.45, 0, 0.42, doorZ + 2.75, doorZ + 3.1, { wall: corniceMat(trim), top: trimTop });
  for (let k = 0; k < 3; k++) eBox(sc, fe, pc - 1.15 - (2 - k) * 0.12, pc + 1.15 + (2 - k) * 0.12, 0, 0.35 + (2 - k) * 0.32, k * 0.167, (k + 1) * 0.167, { wall: solid([170, 166, 158]), top: solid([188, 184, 176]) });
  // Cornice wrapping the exposed sides.
  const cr: Rect = [Math.max(0.3, x0 - (openL ? 0.45 : 0)), Math.max(0.3, y0 - 0.2), Math.min(S - 0.3, x1 + (openR ? 0.45 : 0)), Math.min(S - 0.3, y1 + 0.5)];
  sc.box(cr[0], cr[1], zW - 0.75, cr[2], cr[3], zW + 0.08, { wall: corniceMat(corC), top: solid(corC) });
  roofSurface(sc, [r], zW + 0.1, gravelRoof(rng.pick(PAL.flatRoof)));
  parapetRing(sc, [r], zW + 0.08, 0.45, 0.25, base, solid([186, 180, 172]));
  // Fire escape on the front (clear of the portal) or on an exposed side.
  if (floors >= 4 && rng.chance(0.6)) {
    const { nb, m } = bayLayout(w, spec.bay, spec.margin);
    let k = 0;
    while (k < nb && m + (k + 1) * spec.bay < pc - 1.6) k++;
    k = Math.min(k, 2);
    const leftSide = rng.chance(0.5);
    if (k * spec.bay >= 2.2) {
      const a = m + 0.15, b = m + k * spec.bay - 0.15;
      fireEscape(sc, fe, leftSide ? a : w - b, leftSide ? b : w - a, floors);
    } else if (openR || openL) {
      const se = openR ? mkEdge(x1, y0, x1, y1, 1, 0) : mkEdge(x0, y0, x0, y1, -1, 0);
      const sl = bayLayout(se.len, spec.bay, spec.margin);
      const kk = Math.min(2, sl.nb);
      const s0 = sl.m + Math.floor((sl.nb - kk) / 2) * spec.bay + 0.15;
      if (kk * spec.bay >= 2.2 && (openR ? x1 + 1.1 < S - 0.3 : x0 - 1.1 > 0.3)) fireEscape(sc, se, s0, s0 + kk * spec.bay - 0.3, floors);
    }
  }
  // Roof: stair bulkhead, water tank, chimneys and clutter.
  const zr = zW + 0.1;
  const P = new Planner([shrink(r, 0.3)], 0.3);
  const chim = brick(mix(c, [110, 70, 56], 0.3));
  const nch = rng.int(1, 3);
  for (let i = 0; i < nch; i++) {
    const cx = rng.chance(0.5) ? x0 + 0.35 : x1 - 1.1;
    const cy = rng.range(y0 + 0.8, y1 - 2);
    if (P.used.some((u) => cx < u[2] + 0.3 && cx + 0.75 > u[0] - 0.3 && cy < u[3] + 0.3 && cy + 1.1 > u[1] - 0.3)) continue;
    chimney(sc, cx, cy, zr, zr + rng.range(1.0, 1.8), chim, 0.75, 1.1);
    P.used.push([cx, cy, cx + 0.75, cy + 1.1]);
  }
  roofDetails(sc, rng, P, zr, { stairs: 1, housing: isBrick ? base : stucco(mix(c, [150, 150, 150], 0.3)), tank: rng.chance(0.6), ac: rng.int(1, 3), skylights: rng.int(0, 1), vents: rng.int(1, 3) });
  // Trash cans by the steps.
  if (rng.chance(0.5)) {
    const tx = x0 + pc + (rng.chance(0.5) ? 2.0 : -2.6);
    for (let k = 0; k < 2; k++) sc.cylinder(tx + k * 0.6, y1 + 0.5, 0, 0.9, 0.27, solid(rng.pick([[70, 74, 78], [60, 90, 70], [90, 92, 94]] as RGB[])), solid([50, 52, 54]));
  }
}

function walkUpLot(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const w = rng.range(12.2, 14.4), d = rng.range(10.5, 12.2);
  const x0 = Math.max(0.8, Math.min(S - w - 0.8, (S - w) / 2 + rng.range(-0.5, 0.5)));
  const y1 = S - rng.range(1.7, 2.4), y0 = Math.max(1.2, y1 - d);
  sc.ground(0.3, y1, S - 0.3, S - 0.3, paving([184, 180, 172], 1.2), 0.02);
  const side = rng.chance(0.5);
  sc.ground(side ? 0.3 : x0 + w, 0.3, side ? x0 : S - 0.3, y1, paving([164, 160, 152], 1.4), 0.02);
  walkUp(sc, rng, [x0, y0, x0 + w, y1], rng.int(4, 5));
  if (y0 > 3 && rng.chance(0.7)) smallTree(sc, rng, rng.range(3, S - 3), rng.range(1.3, y0 - 1.0), rng.range(0.6, 0.75));
  if (rng.chance(0.5)) {
    const tx = rng.chance(0.5) ? rng.range(1.2, 2.5) : rng.range(S - 2.5, S - 1.2);
    sc.ground(tx - 0.6, S - 1.4, tx + 0.6, S - 0.3, solid([96, 78, 60], 0.2), 0.03);
    smallTree(sc, rng, tx, S - 0.85, 0.65);
  }
}

/** Small 3-4 storey garden apartment with balconies and a side parking strip. */
function gardenApts(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const parkLeft = rng.chance(0.5);
  const w = rng.range(9.6, 10.4), d = rng.range(10, 11.5);
  const x0 = parkLeft ? S - 0.7 - w : 0.7, x1 = x0 + w;
  const y1 = S - rng.range(2.6, 3.4), y0 = Math.max(1.0, y1 - d);
  const floors = rng.int(3, 4);
  const c = rng.pick([...MODERN, ...PAL.stucco, ...PAINTED]);
  const brickBase = rng.chance(0.3);
  const base = brickBase ? brick(rng.pick(PAL.brick)) : rng.chance(0.4) ? siding(c) : stucco(c);
  const trim: RGB = rng.pick([[240, 238, 232], [90, 84, 78], [200, 196, 188]]);
  const balc = (bi: number, fl: number, nb: number): boolean => fl >= 1 && (bi === 0 || bi === nb - 1);
  const spec = fspec(rng, { base, floors, bay: rng.pick([2.4, 2.6]), margin: 0.6, lintel: brickBase ? rng.pick(STONE) : undefined, sillC: trim, french: balc });
  const fe = frontEdge([x0, y0, x1, y1]);
  const zW = floors * FLOOR;
  sc.box(x0, y0, 0, x1, y1, zW, { wall: facade({ ...spec, french: undefined }), front: facade({ ...spec, doors: [w / 2], doorW: 1.4, doorH: 2.4 }) });
  const hipRoof = rng.chance(0.6);
  const roofC = rng.pick(PAL.shingle);
  if (hipRoof) {
    sc.hip(x0, y0, x1, y1, zW, (Math.min(w, y1 - y0) / 2) * 0.5, rng.chance(0.3) ? tiles(rng.pick(PAL.terracotta)) : shingles(roofC), 0.5);
  } else {
    cornice(sc, [[x0, y0, x1, y1]], zW, 0.45, 0.3, rng.pick(CORNICE), S);
    flatRoof(sc, rng, [[x0, y0, x1, y1]], zW, base, 0.5);
    roofDetails(sc, rng, new Planner([[x0, y0, x1, y1]], 0.8), zW, { stairs: 1, ac: rng.int(1, 3), vents: 2 });
  }
  // Balconies at the front corner bays.
  const { nb, m } = bayLayout(w, spec.bay, spec.margin);
  const slab = solid([206, 204, 198]), rail = rng.chance(0.5) ? meshMat(IRON) : railMat(rng.pick([[226, 224, 216], [120, 140, 150], [180, 120, 90]] as RGB[]));
  for (let fl = 1; fl < floors; fl++) {
    for (const bi of [0, nb - 1]) {
      const s0 = m + bi * spec.bay + 0.1, s1 = s0 + spec.bay - 0.2, z = fl * FLOOR;
      eBox(sc, fe, s0, s1, 0, 1.15, z - 0.18, z + 0.04, { wall: slab, top: slab });
      eBox(sc, fe, s0, s1, 1.08, 1.15, z + 0.04, z + 1.0, { wall: rail, top: solid(IRON) });
      eBox(sc, fe, s0, s0 + 0.07, 0, 1.1, z + 0.04, z + 1.0, { wall: rail, top: solid(IRON) });
      eBox(sc, fe, s1 - 0.07, s1, 0, 1.1, z + 0.04, z + 1.0, { wall: rail, top: solid(IRON) });
    }
  }
  // Entrance canopy and path.
  const cx = (x0 + x1) / 2;
  sc.box(cx - 1.4, y1, 2.6, cx + 1.4, y1 + 1.5, 2.82, { wall: solid([90, 90, 94]), top: solid([120, 120, 124]) });
  sc.ground(cx - 0.8, y1, cx + 0.8, S - 0.3, paving([194, 190, 180], 0.8), 0.02);
  // Ground-floor patios at the back.
  sc.ground(x0 + 0.5, y0 - 1.6, x0 + 3.4, y0, paving([200, 194, 182], 0.6), 0.02);
  sc.ground(x1 - 3.4, y0 - 1.6, x1 - 0.5, y0, paving([200, 194, 182], 0.6), 0.02);
  // Parking strip on the side, cars along x.
  const px0 = parkLeft ? 0.4 : x1 + 0.5, px1 = parkLeft ? x0 - 0.5 : S - 0.4;
  sc.ground(px0, 0.6, px1, S - 0.3, stallsMat(1.2, [[px0, px1]], 2.6, true), 0.03);
  for (let k = 0; k < 4; k++) if (rng.chance(0.65)) car(sc, rng, (px0 + px1) / 2, 1.2 + (k + 0.5) * 2.6, true);
  // Landscaping.
  for (let x = x0 + 0.5; x < x1 - 0.3; x += rng.range(1.0, 1.4)) if (Math.abs(x - cx) > 1.3) shrub(sc, x, y1 + 0.5, 0, 0.42, rng.pick(LEAF));
  hedge(sc, x0, S - 0.9, cx - 1.0, S - 0.4, 0.8);
  hedge(sc, cx + 1.0, S - 0.9, x1, S - 0.4, 0.8);
  if (rng.chance(0.8)) smallTree(sc, rng, parkLeft ? x1 - 1.2 : x0 + 1.2, y1 + 1.8, rng.range(0.6, 0.75));
}

/** Row of pitched-roof townhouses, some with garages. */
function townRow(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const units = rng.pick([3, 3, 4]);
  const floors = rng.int(2, 3);
  const d = rng.range(8.5, 10);
  const garage = rng.chance(0.5);
  const yF = S - (garage ? rng.range(5.4, 6) : rng.range(3.2, 4));
  const y0 = yF - d;
  const X0 = 0.4, uw = (S - 0.8) / units;
  const frontGables = rng.chance(0.55);
  const roofC = rng.pick(PAL.shingle);
  const roof = shingles(roofC);
  const pal = rng.chance(0.5) ? PAL.siding : [...PAL.brick, ...PAINTED];
  const glass = rng.pick(PAL.glassDay);
  const zW = floors * FLOOR;
  const bases: Material[] = [];
  for (let i = 0; i < units; i++) {
    const ux0 = X0 + i * uw, ux1 = ux0 + uw;
    const c = rng.pick(pal);
    const base = PAL.brick.includes(c) ? brick(c) : PAL.siding.includes(c) ? siding(c) : stucco(c);
    bases.push(base);
    const mirror = i % 2 === 1;
    const doorS = mirror ? uw - 1.0 : 1.0;
    const spec = fspec(rng, { base, floors, bay: uw / 2 - 0.01, margin: 0.2, winW: 1.2, glass, frame: [244, 242, 236], lintel: [236, 232, 222] });
    const gS0 = mirror ? 0.5 : uw - 3.1, gS1 = gS0 + 2.6;
    const frontF = facade({ ...spec, doors: [doorS], doorW: 1.0, doorH: 2.25 });
    sc.box(ux0, y0, 0, ux1, yF, zW, { wall: facade(spec), front: garage ? garageDoorMat(frontF, gS0, gS1, 2.2) : frontF, left: base, right: base });
    if (frontGables) sc.gable(ux0, y0, ux1, yF, zW, (uw / 2) * rng.range(0.8, 1.0), false, roof, base, 0.15);
    // Door canopy and step.
    const fe = mkEdge(ux0, yF, ux1, yF, 0, 1);
    eBox(sc, fe, doorS - 0.75, doorS + 0.75, 0, 0.9, 2.4, 2.55, { wall: solid([240, 238, 232]), top: solid(roofC) });
    eBox(sc, fe, doorS - 0.7, doorS + 0.7, 0, 0.7, 0, 0.16, { wall: solid([180, 176, 168]), top: solid([196, 192, 184]) });
    const dx = ux1 - doorS;
    sc.ground(dx - 0.5, yF + 0.7, dx + 0.5, S - 0.3, paving([194, 190, 180], 0.7), 0.02);
    if (garage) {
      const gx = ux1 - (gS0 + gS1) / 2;
      sc.ground(gx - 1.5, yF, gx + 1.5, S - 0.3, paving([170, 166, 158], 2), 0.02);
      if (rng.chance(0.55)) car(sc, rng, gx, yF + 2.7, false);
    } else {
      if (rng.chance(0.6)) shrub(sc, mirror ? ux0 + 1.2 : ux1 - 1.2, yF + 0.7, 0, 0.5, rng.pick(LEAF));
      if (rng.chance(0.4)) sc.ground(mirror ? ux0 + 0.3 : dx + 0.8, yF + 0.2, mirror ? dx - 0.8 : ux1 - 0.3, yF + 1.0, flowerBed(), 0.03);
    }
    if (i > 0) sc.box(ux0 - 0.04, 0.4, 0, ux0 + 0.04, y0, 1.5, { wall: solid([150, 120, 90], 0.1), top: solid([160, 128, 96]) });
    if (rng.chance(0.4) && y0 > 4) smallTree(sc, rng, (ux0 + ux1) / 2, rng.range(1.6, y0 - 1.4), rng.range(0.55, 0.7));
  }
  if (!frontGables) {
    const h = (d / 2) * rng.range(0.6, 0.8);
    sc.gable(X0, y0, S - X0, yF, zW, h, true, roof, bases[0], 0.3);
    const g = rng.pick(PAL.glassDay);
    for (let i = 0; i < units; i++) {
      if (rng.chance(0.7)) dormer(sc, X0 + (i + 0.5) * uw, yF, (y0 + yF) / 2, zW, h, 0.3, bases[i], roof, g, [240, 238, 232]);
      if (rng.chance(0.5)) chimney(sc, X0 + i * uw - 0.35, (y0 + yF) / 2 - 1.2, zW, zW + h + 0.5, brick(PAL.brick[1]), 0.7, 0.8);
    }
  }
  sc.box(X0, 0.36, 0, S - X0, 0.44, 1.5, { wall: solid([150, 120, 90], 0.1), top: solid([160, 128, 96]) });
}

function rowHouseLot(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const units = rng.pick([3, 3, 4, 2]);
  const yF = S - rng.range(3.5, 4.0);
  const depth = Math.min(rng.range(10, 12), yF - 2.0);
  rowHouses(sc, rng, 0.4, S - 0.4, yF, depth, units);
}

// ------------------------------------------------------------------ res-2: large apartment blocks

/** Pick a mid-rise wall look: brick, stucco or modern render. */
function midLook(rng: Rng): { base: Material; c: RGB; trim: RGB; isBrick: boolean } {
  const isBrick = rng.chance(0.45);
  const c: RGB = isBrick ? jitter(rng.pick(PAL.brick), 0.1, rng.next()) : rng.pick([...PAL.stucco, ...PAINTED, ...MODERN]);
  return { base: isBrick ? brick(c) : stucco(c), c, trim: isBrick ? rng.pick(STONE) : mix(c, [255, 255, 250], 0.45), isBrick };
}

/** Projecting balconies on the given bays of an edge, floors 1..floors-1. */
function edgeBalconies(sc: Scene, e: Edge, f: Facade, pred: (bi: number, fl: number, nb: number) => boolean, dep: number, slab: Material, rail: Material, railTop: Material): void {
  const { nb, m } = bayLayout(e.len, f.bay, f.margin);
  for (let fl = 1; fl < f.floors; fl++) {
    const z = f.z0 + fl * f.floorH;
    for (let bi = 0; bi < nb; bi++) {
      if (!pred(bi, fl, nb)) continue;
      // Merge runs of adjacent balcony bays into one balcony.
      let bj = bi;
      while (bj + 1 < nb && pred(bj + 1, fl, nb)) bj++;
      const s0 = m + bi * f.bay + 0.12, s1 = m + (bj + 1) * f.bay - 0.12;
      eBox(sc, e, s0, s1, 0, dep, z - 0.16, z + 0.04, { wall: slab, top: slab });
      eBox(sc, e, s0, s1, dep - 0.07, dep, z + 0.04, z + 1.0, { wall: rail, top: railTop });
      eBox(sc, e, s0, s0 + 0.07, 0, dep - 0.07, z + 0.04, z + 1.0, { wall: rail, top: railTop });
      eBox(sc, e, s1 - 0.07, s1, 0, dep - 0.07, z + 0.04, z + 1.0, { wall: rail, top: railTop });
      bi = bj;
    }
  }
}

/** Parapets for recessed loggias (flush with the facade). */
function loggiaParapets(sc: Scene, e: Edge, f: Facade, pred: (bi: number, fl: number, nb: number) => boolean, m0: Material, top: Material): void {
  const { nb, m } = bayLayout(e.len, f.bay, f.margin);
  for (let fl = 1; fl < f.floors; fl++) {
    const z = f.z0 + fl * f.floorH;
    for (let bi = 0; bi < nb; bi++) {
      if (!pred(bi, fl, nb)) continue;
      const s0 = m + bi * f.bay + 0.2, s1 = m + (bi + 1) * f.bay - 0.2;
      eBox(sc, e, s0, s1, -0.04, 0.1, z, z + 1.05, { wall: m0, top });
    }
  }
}

/** Garden apartments around a U- or O-shaped courtyard. */
function courtyard(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.int(4, 6);
  const mg = rng.range(0.9, 1.4);
  const x0 = mg, x1 = S - mg, y0 = mg, y1 = S - rng.range(2.2, 3.0);
  const wd = rng.range(8.6, 9.6);
  const closed = rng.chance(0.4);
  const rects: Rect[] = [[x0, y0, x1, y0 + wd], [x0, y0, x0 + wd, y1], [x1 - wd, y0, x1, y1]];
  if (closed) rects.push([x0, y1 - wd, x1, y1]);
  const court: Rect = [x0 + wd, y0 + wd, x1 - wd, closed ? y1 - wd : y1];
  const pitched = rng.chance(0.4);
  const L = midLook(rng);
  const spec = fspec(rng, {
    base: L.base, floors, margin: 0.9, lintel: L.trim, sillC: L.trim, band: L.trim, bandAt: (f) => f === 1 || (!pitched && f === floors - 1),
    ground: rng.chance(0.5) ? rustic(mix(L.trim, [130, 120, 110], 0.3)) : undefined, kind: rng.chance(0.3) ? 'pair' : 'punched',
    bay: rng.pick([2.6, 2.8, 3.0]),
  });
  if (spec.kind === 'pair') spec.winW = 1.7;
  const isCourt = (e: Edge): boolean => { const [px, py] = ePt(e, e.len / 2, 0.5); return inside([court], px, py); };
  const balcPred = (bi: number, fl: number, nb: number): boolean => fl >= 1 && bi % 2 === 1 && bi < nb - 1;
  const zW = floors * FLOOR + (pitched ? 0 : 0.5);
  const edges = prism(sc, rects, 0, zW, {
    per: (e) => {
      const inner = isCourt(e);
      const gate = closed && !inner && e.side === 'front' && e.len > 20;
      const gateIn = closed && inner && e.side === 'back' && e.ay > y1 - wd - 0.5;
      return facade({
        ...spec,
        doors: inner && e.len > 6 && !gateIn ? [e.len / 2] : undefined, doorW: 1.4, doorH: 2.4,
        arch: gate || gateIn ? [e.len / 2] : undefined,
        french: inner ? balcPred : undefined,
      });
    },
  });
  // Balconies and entrance canopies on the courtyard side.
  const slab = solid([206, 204, 198]);
  const rail = rng.chance(0.5) ? meshMat(IRON) : railMat(L.isBrick ? L.trim : mix(L.c, [80, 80, 80], 0.3));
  for (const e of edges) {
    if (!isCourt(e)) continue;
    edgeBalconies(sc, e, spec, balcPred, 1.1, slab, rail, solid(IRON));
    if (e.len > 6 && !(closed && e.side === 'back' && e.ay > y1 - wd - 0.5)) {
      eBox(sc, e, e.len / 2 - 1.3, e.len / 2 + 1.3, 0, 1.4, 2.6, 2.8, { wall: solid([84, 86, 90]), top: solid([116, 118, 122]) });
    }
  }
  if (pitched) {
    const roof = rng.chance(0.35) ? tiles(rng.pick(PAL.terracotta)) : shingles(rng.pick(PAL.shingle));
    const h = (wd / 2) * rng.range(0.5, 0.65);
    for (const r of rects) sc.hip(r[0], r[1], r[2], r[3], zW, h, roof, 0.35);
    const chim = brick(jitter(PAL.brick[3], 0.15, rng.next()));
    for (const r of rects) {
      const n = rng.int(1, 2);
      for (let k = 0; k < n; k++) {
        const along = r[2] - r[0] > r[3] - r[1];
        const cx = along ? rng.range(r[0] + wd, r[2] - wd) : (r[0] + r[2]) / 2 + rng.range(-1.5, 1);
        const cy = along ? (r[1] + r[3]) / 2 + rng.range(-1.5, 1) : rng.range(r[1] + wd, r[3] - wd);
        chimney(sc, cx, cy, zW, zW + h + 0.4, chim, 0.7, 0.9);
      }
    }
  } else {
    cornice(sc, rects, zW, 0.6, 0.35, rng.pick(CORNICE), S);
    flatRoof(sc, rng, rects, zW, L.base, 0.5);
    const P = new Planner(rects, 1.0);
    roofDetails(sc, rng, P, zW, { stairs: rects.length, ac: rng.int(2, 5), vents: rng.int(2, 4), solar: rng.chance(0.3), garden: rng.chance(0.25), housing: L.base });
  }
  // Courtyard landscaping.
  const [cx0, cy0, cx1, cy1] = court;
  const ccx = (cx0 + cx1) / 2, ccy = (cy0 + cy1) / 2;
  const pathM = paving([198, 192, 180], 0.8);
  sc.ground(ccx - 0.9, cy0, ccx + 0.9, closed ? cy1 : S - 0.3, pathM, 0.02);
  sc.ground(cx0, ccy - 0.8, cx1, ccy + 0.8, pathM, 0.02);
  const feature = rng.int(0, 2);
  if (feature === 0) {
    sc.ground(ccx - 2.2, ccy - 2.2, ccx + 2.2, ccy + 2.2, pathM, 0.025);
    sc.cylinder(ccx, ccy, 0, 0.5, 1.7, stucco([200, 196, 188]), pool());
    sc.cylinder(ccx, ccy, 0.5, 0.9, 0.25, stucco([210, 206, 198]), solid([120, 170, 210]));
  } else if (feature === 1) {
    sc.ground(ccx + 1.2, ccy + 1.2, cx1 - 0.8, cy1 - 0.8, solid([226, 210, 160], 0.12), 0.03);
    sc.box(ccx + 2, ccy + 2, 0, ccx + 2.6, ccy + 3.6, 1.6, { wall: solid([220, 80, 60]), top: solid([240, 200, 70]) });
    sc.box(ccx + 3.2, ccy + 1.8, 0, ccx + 3.35, ccy + 1.95, 2.2, { wall: solid([80, 120, 200]) });
    smallTree(sc, rng, ccx, ccy, 0.85);
  } else {
    smallTree(sc, rng, ccx, ccy, 1.0);
  }
  for (const [qx, qy] of [[cx0 + 2.2, cy0 + 2.2], [cx1 - 2.2, cy0 + 2.2], [cx0 + 2.2, cy1 - 2.2], [cx1 - 2.2, cy1 - 2.2]]) {
    if (rng.chance(0.7)) smallTree(sc, rng, qx, qy, rng.range(0.6, 0.75));
    else shrub(sc, qx, qy, 0, 0.7, rng.pick(LEAF));
  }
  bench(sc, ccx - 2.6, ccy - 1.3, true);
  bench(sc, ccx + 2.6, ccy + 1.3, true);
  // Street side.
  if (!closed) {
    sc.box(cx0 + 0.2, y1 - 0.1, 0, ccx - 1.0, y1, 1.1, { wall: meshMat(IRON), top: solid(IRON) });
    sc.box(ccx + 1.0, y1 - 0.1, 0, cx1 - 0.2, y1, 1.1, { wall: meshMat(IRON), top: solid(IRON) });
  } else {
    sc.ground(ccx - 1.4, y1, ccx + 1.4, S - 0.3, pathM, 0.02);
  }
  hedge(sc, x0, S - 1.0, ccx - 1.6, S - 0.4, 0.8);
  hedge(sc, ccx + 1.6, S - 1.0, x1, S - 0.4, 0.8);
  for (const tx of [x0 + 2.5, x1 - 2.5]) if (rng.chance(0.6)) smallTree(sc, rng, tx, S - 1.8, 0.6);
}

/** Modern slab or L-block, 5-8 floors, with balconies or loggias and a parking lot. */
function slabBlock(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.int(5, 8);
  const lshape = rng.chance(0.45);
  const d = rng.range(11, 12.5);
  const x0 = rng.range(1.4, 2.2), x1 = S - rng.range(1.4, 2.2), y0 = rng.range(1.4, 2.2);
  const lLeft = rng.chance(0.5);
  const legW = rng.range(11, 12.5), legY = Math.min(S - 2.5, y0 + rng.range(22, 26));
  const rects: Rect[] = [[x0, y0, x1, y0 + d]];
  if (lshape) rects.push(lLeft ? [x0, y0, x0 + legW, legY] : [x1 - legW, y0, x1, legY]);
  const c = rng.pick([...MODERN, ...PAL.concrete, ...PAINTED]);
  const panel = rng.chance(0.35);
  const base = panel ? concrete(c) : stucco(c);
  const ribbon = rng.chance(0.35);
  const accent = rng.chance(0.4) ? rng.pick(ACCENT) : undefined;
  const balc = rng.pick(['proj', 'proj', 'recess', 'strip'] as const);
  const pred = rng.chance(0.5) ? (bi: number, fl: number) => fl >= 1 && bi % 2 === 0 : (bi: number, fl: number) => fl >= 1 && (bi + fl) % 2 === 0;
  const spec = fspec(rng, {
    base, floors, margin: 1.0, kind: ribbon ? 'ribbon' : 'punched', bay: ribbon ? rng.pick([2.4, 3.0]) : rng.pick([2.6, 2.8, 3.0]),
    winH: ribbon ? 1.4 : rng.pick([1.5, 1.6]), sill: ribbon ? 0.95 : 0.9, spandrel: ribbon ? mix(c, [60, 60, 60], 0.12) : undefined,
    accent, accentAt: accent ? (bi, nb) => bi % 3 === 1 && bi < nb - 1 : undefined, frame: rng.pick([[240, 240, 236], [70, 72, 76], [150, 150, 150]] as RGB[]),
    ground: rng.chance(0.5) ? stucco(mix(c, [80, 80, 84], 0.35)) : undefined,
  });
  const zW = floors * FLOOR;
  const isFront = (e: Edge): boolean => e.side === 'front' || (lshape && e.side === 'side' && e.len > 8 && inside(rects, ...ePt(e, e.len / 2, -0.5)) && !inside(rects, ...ePt(e, e.len / 2, 2)) && ePt(e, 0, 0)[1] > y0 + d - 0.5);
  const edges = prism(sc, rects, 0, zW, {
    per: (e) => facade({
      ...spec,
      doors: e.side === 'front' && e.len > 10 ? [e.len / 2] : undefined, doorW: 2.0, doorH: 2.5,
      french: isFront(e) && balc === 'proj' ? pred : undefined,
      recess: isFront(e) && balc === 'recess' ? pred : undefined,
    }),
  });
  const slab = solid([214, 212, 206]);
  const railC = rng.pick([[226, 226, 220], [104, 130, 150], [70, 72, 76], mix(c, [40, 40, 40], 0.3)] as RGB[]);
  const rail = railMat(railC), railTop = solid([232, 232, 228]);
  for (const e of edges) {
    if (!isFront(e)) continue;
    if (balc === 'proj') edgeBalconies(sc, e, spec, pred, 1.3, slab, rail, railTop);
    else if (balc === 'recess') loggiaParapets(sc, e, spec, pred, railMat(railC), railTop);
    else if (e.len > 8) {
      for (let fl = 1; fl < floors; fl++) {
        const z = fl * FLOOR;
        eBox(sc, e, 0.6, e.len - 0.6, 0, 1.1, z - 0.15, z + 0.04, { wall: slab, top: slab });
        eBox(sc, e, 0.6, e.len - 0.6, 1.03, 1.1, z + 0.04, z + 1.0, { wall: rail, top: railTop });
      }
    }
    // Entrance canopy.
    if (e.side === 'front' && e.len > 10) eBox(sc, e, e.len / 2 - 2.2, e.len / 2 + 2.2, 0, 2.0, 2.7, 2.95, { wall: solid([70, 72, 76]), top: solid([110, 112, 116]) });
  }
  // Glazed stair cores rising above the roof.
  const core: Material = (ctx, out) => {
    const w = ctx.info.len;
    if (Math.abs(ctx.s - w / 2) < 0.55 && ctx.t > 1 && ctx.t < zW + 1.5 && ctx.info.side !== 'roof') { glassPx(ctx, out, { glass: [96, 130, 150], lit: 0.7 }, 0, 0, (ctx.t % FLOOR) / FLOOR, 0.95, false); return; }
    base(ctx, out);
  };
  const coreX = rects[0][0] + (rects[0][2] - rects[0][0]) * (lLeft && lshape ? 0.68 : 0.32);
  sc.box(coreX - 1.6, y0 - 1.0, 0, coreX + 1.6, y0 + 3, zW + 2.8, { wall: core, top: gravelRoof([140, 138, 134]) });
  cornice(sc, rects, zW, 0.35, 0.25, mix(c, [255, 255, 255], 0.3), S);
  flatRoof(sc, rng, rects, zW, base, 0.6);
  const P = new Planner(rects, 1.0);
  P.used.push([coreX - 1.6, y0 - 1, coreX + 1.6, y0 + 3]);
  roofDetails(sc, rng, P, zW, { stairs: lshape ? 1 : 0, ac: rng.int(3, 6), vents: rng.int(2, 4), solar: rng.chance(0.4), garden: rng.chance(0.3) });
  // Parking and landscaping in the open part of the lot.
  const yb = y0 + d;
  if (!lshape) {
    const pa = yb + 2.2, pb = S - 1.0;
    if (pb - pa > 10.5) parkingRow(sc, rng, 2.0, S - 2.0, pa, pb, 0.6);
    else sc.ground(2.0, pa, S - 2.0, pb, stallsMat(2.0 + ((S - 4) % 2.6) / 2, [[pb - 5, pb]]), 0.03);
    sc.ground(S / 2 - 1.0, yb, S / 2 + 1.0, pa, paving([194, 190, 180], 0.8), 0.02);
    for (let x = 3; x < S - 2; x += rng.range(5, 7)) smallTree(sc, rng, x, yb + 1.1, 0.6);
  } else {
    const qx0 = lLeft ? x0 + legW + 1.8 : 1.4, qx1 = lLeft ? S - 1.4 : x1 - legW - 1.8;
    const pa = yb + 2.0, pb = S - 1.0;
    parkingRow(sc, rng, qx0, qx1, pa, pb, 0.6);
    sc.ground(lLeft ? x0 + legW : qx0, yb + 0.2, lLeft ? qx1 : x1 - legW, pa - 0.2, paving([194, 190, 180], 0.8), 0.02);
    for (let y = yb + 2; y < legY; y += rng.range(5, 7)) smallTree(sc, rng, lLeft ? x0 + legW + 1.0 : x1 - legW - 1.0, y, 0.6);
    sc.ground(lLeft ? x0 + 3 : x1 - 9, legY, lLeft ? x0 + 9 : x1 - 3, S - 0.3, paving([194, 190, 180], 0.8), 0.02);
  }
  for (const e of edges) {
    if (e.side !== 'back') continue;
    for (let s = 2; s < e.len - 2; s += rng.range(2.5, 4)) shrub(sc, ...ePt(e, s, 0.7), 0, 0.55, rng.pick(LEAF));
  }
}

/** Terraced block stepping back from the street, with planted terraces. */
function terraced(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const N = rng.int(5, 7);
  const per = N >= 6 && rng.chance(0.5) ? 2 : 1;
  const tiers = Math.ceil(N / per);
  const x0 = rng.range(1.4, 2.4), x1 = S - rng.range(1.4, 2.4), y0 = rng.range(1.2, 2.0);
  const y1 = S - rng.range(3.0, 3.8);
  const step = Math.min(3.4, (y1 - y0 - 9) / Math.max(1, tiers - 1));
  const sideStep = rng.chance(0.35) ? Math.min(2.0, step * 0.6) : 0;
  const c = rng.pick([...MODERN, ...PAL.stucco, [214, 180, 150], [196, 170, 140]] as RGB[]);
  const base = stucco(c);
  const wood = rng.chance(0.4);
  const accent = wood ? ([150, 106, 70] as RGB) : rng.chance(0.4) ? rng.pick(ACCENT) : undefined;
  const french = (_bi: number, fl: number): boolean => fl % per === 0;
  const spec = fspec(rng, {
    base, floors: N, margin: 0.8, bay: rng.pick([2.6, 3.0]), frame: rng.pick([[240, 240, 236], [80, 80, 84]] as RGB[]),
    accent, accentAt: accent ? (bi) => bi % 2 === 1 : undefined, ground: stucco(mix(c, [90, 90, 90], 0.3)),
  });
  const deck = rng.chance(0.5) ? deckMat([170, 130, 92]) : paving([206, 200, 188], 0.7);
  const rail = rng.chance(0.5) ? railMat([150, 180, 196], [236, 236, 232]) : railMat(mix(c, [255, 255, 255], 0.3));
  const plant = { wall: concrete([178, 174, 166]), top: foliage([82, 128, 56], 3) };
  for (let k = 0; k < tiers; k++) {
    const rx0 = x0 + k * sideStep;
    const r: Rect = [rx0, y0, x1, y1 - k * step];
    const zA = k * per * FLOOR, zB = Math.min(N, (k + 1) * per) * FLOOR;
    prism(sc, [r], zA, zB, {
      per: (e) => facade({ ...spec, french: e.side === 'front' ? french : undefined, doors: k === 0 && e.side === 'front' ? [e.len / 2] : undefined, doorW: 1.8 }),
    });
    if (k < tiers - 1) {
      // Terrace on top of this tier.
      sc.flat(r[0], r[1], r[2], r[3], zB + 0.02, deck, 'roof');
      const ty1 = r[3], ty0 = y1 - (k + 1) * step;
      const fe = frontEdge(r);
      eBox(sc, fe, 0.1, fe.len - 0.1, -0.7, 0, zB, zB + 0.55, plant);
      eBox(sc, fe, 0.1, fe.len - 0.1, -0.08, 0, zB + 0.55, zB + 1.1, { wall: rail, top: solid([236, 236, 232]) });
      for (let s = 1.2; s < fe.len - 0.8; s += rng.range(1.6, 2.6)) shrub(sc, ...ePt(fe, s, -0.35), zB + 0.5, 0.38, rng.pick(LEAF));
      // Unit dividers and furniture.
      const nU = Math.max(2, Math.round((r[2] - r[0]) / 7));
      for (let u = 1; u < nU; u++) {
        const x = r[0] + ((r[2] - r[0]) * u) / nU;
        sc.box(x - 0.08, ty0, zB, x + 0.08, ty1 - 0.7, zB + 1.4, { wall: solid(mix(c, [120, 120, 120], 0.2)), top: solid([210, 208, 204]) });
      }
      for (let u = 0; u < nU; u++) {
        const ux = r[0] + ((r[2] - r[0]) * (u + 0.5)) / nU;
        if (rng.chance(0.4)) umbrella(sc, ux + rng.range(-1.5, 1.5), (ty0 + ty1) / 2 - 0.3, zB, rng.pick(PAL.awning));
        else if (rng.chance(0.4)) roofTree(sc, rng, ux + rng.range(-1.5, 1.5), ty0 + 0.9, zB, 0.45);
      }
      if (sideStep > 0) {
        const le = mkEdge(r[0], r[1], r[0], ty0, -1, 0);
        eBox(sc, le, 0.1, le.len, -0.6, 0, zB, zB + 0.55, plant);
      }
    } else {
      sc.flat(r[0], r[1], r[2], r[3], zB + 0.02, lawn([108, 146, 70], false), 'roof');
      parapetRing(sc, [r], zB, 0.6, 0.25, base, solid([210, 208, 204]));
      const P = new Planner([r], 0.8);
      roofDetails(sc, rng, P, zB, { stairs: 1, solar: rng.chance(0.6), ac: rng.int(1, 3) });
    }
  }
  // Front garden.
  const cx = (x0 + x1) / 2;
  sc.box(cx - 2.2, y1, 2.7, cx + 2.2, y1 + 1.8, 2.92, { wall: solid([76, 78, 82]), top: solid([112, 114, 118]) });
  sc.ground(cx - 1.0, y1, cx + 1.0, S - 0.3, paving([196, 192, 182], 0.8), 0.02);
  for (let x = x0 + 0.6; x < x1 - 0.4; x += rng.range(1.0, 1.5)) if (Math.abs(x - cx) > 2.4) shrub(sc, x, y1 + 0.6, 0, 0.45, rng.pick(LEAF));
  for (const tx of [x0 + 2.2, x1 - 2.2]) smallTree(sc, rng, tx, S - 1.6, rng.range(0.65, 0.8));
  if (rng.chance(0.6)) sc.ground(x0 + 4, y1 + 1.4, cx - 2, S - 1.2, flowerBed(), 0.03);
}

/** Two or three pre-war walk-ups side by side, with a rear parking yard. */
function tenements(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const n = rng.pick([2, 3, 3]);
  const X0 = 0.4, X1 = S - 0.4;
  const wts = Array.from({ length: n }, () => rng.range(0.8, 1.2));
  const tw = wts.reduce((a, b) => a + b, 0);
  const y1 = S - rng.range(1.7, 2.3);
  sc.ground(0.3, y1, S - 0.3, S - 0.3, paving([184, 180, 172], 1.2), 0.02);
  let xa = X0;
  let minY0 = y1;
  for (let i = 0; i < n; i++) {
    const xb = i === n - 1 ? X1 : xa + ((X1 - X0) * wts[i]) / tw;
    const d = rng.range(12, 15);
    minY0 = Math.min(minY0, y1 - d);
    walkUp(sc, rng, [xa, y1 - d, xb, y1], rng.int(4, 7), i === 0, i === n - 1);
    xa = xb;
  }
  // Rear yard: parking along the back fence plus a couple of trees.
  const pb = minY0 - 1.0;
  if (pb > 7) {
    sc.ground(0.4, 0.4, S - 0.4, pb, paving([150, 148, 144], 2), 0.02);
    sc.ground(1.0, 0.6, S - 1.0, 5.6, stallsMat(1.0 + ((S - 2) % 2.6) / 2, [[0.6, 5.6]]), 0.03);
    const ns = Math.floor((S - 2) / 2.6);
    for (let k = 0; k < ns; k++) if (rng.chance(0.55)) car(sc, rng, 1.0 + ((S - 2) % 2.6) / 2 + (k + 0.5) * 2.6, 3.1, false);
  }
  sc.box(0.3, 0.3, 0, S - 0.3, 0.4, 1.8, { wall: solid([140, 112, 86], 0.1), top: solid([150, 120, 92]) });
  for (let k = 0; k < 2; k++) if (rng.chance(0.6) && pb > 8) smallTree(sc, rng, rng.range(3, S - 3), rng.range(6.5, pb - 0.5), 0.65);
  for (let k = 0; k < 3; k++) {
    if (!rng.chance(0.5)) continue;
    const tx = rng.range(2, S - 2);
    sc.ground(tx - 0.6, S - 1.4, tx + 0.6, S - 0.3, solid([96, 78, 60], 0.2), 0.03);
    smallTree(sc, rng, tx, S - 0.85, 0.65);
  }
}

/** Suburban garden-apartment complex: pitched-roof blocks, shared green and parking. */
function gardenComplex(sc: Scene, rng: Rng): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const floors = rng.int(3, 4);
  const L = midLook(rng);
  const roofC = rng.pick(PAL.shingle);
  const roof = rng.chance(0.3) ? tiles(rng.pick(PAL.terracotta)) : shingles(roofC);
  const spec = fspec(rng, { base: L.base, floors, margin: 0.7, bay: rng.pick([2.5, 2.7]), lintel: L.isBrick ? L.trim : undefined, sillC: L.trim });
  const balc = (bi: number, fl: number): boolean => fl >= 1 && bi % 3 === 1;
  const slab = solid([206, 204, 198]), rail = meshMat(rng.pick([IRON, [236, 236, 230] as RGB])), railTop = solid([226, 226, 222]);
  const layout = rng.int(0, 1);
  const blocks: { r: Rect; ridgeX: boolean }[] = layout === 0
    ? [{ r: [1.2, 1.2, S - 1.2, 11.2], ridgeX: true }, { r: [1.2, 13.4, 11.4, S - 7.5], ridgeX: false }]
    : [{ r: [1.2, 1.2, 12.2, S - 8.5], ridgeX: false }, { r: [S - 12.2, 1.2, S - 1.2, S - 8.5], ridgeX: false }];
  for (const b of blocks) {
    const [bx0, by0, bx1, by1] = b.r;
    const zW = floors * FLOOR;
    const edges = prism(sc, [b.r], 0, zW, {
      per: (e) => facade({ ...spec, french: e.len > 15 ? balc : undefined, doors: e.len > 15 && (e.side === 'front' || e.nx > 0.5 || (layout === 1 && e.nx < -0.5)) ? [e.len / 2] : undefined, doorW: 1.4, doorH: 2.4 }),
    });
    for (const e of edges) {
      if (e.len <= 15) continue;
      edgeBalconies(sc, e, spec, balc, 1.15, slab, rail, railTop);
      if (e.side === 'front' || e.nx > 0.5 || (layout === 1 && e.nx < -0.5)) {
        eBox(sc, e, e.len / 2 - 1.3, e.len / 2 + 1.3, 0, 1.3, 2.55, 2.75, { wall: solid([90, 92, 96]), top: solid([118, 118, 122]) });
        const [px, py] = ePt(e, e.len / 2, 0);
        if (e.side === 'front') sc.ground(px - 0.8, py, px + 0.8, S - 0.3, paving([196, 192, 182], 0.8), 0.02);
      }
    }
    const h = (Math.min(bx1 - bx0, by1 - by0) / 2) * rng.range(0.5, 0.65);
    if (rng.chance(0.5)) sc.hip(bx0, by0, bx1, by1, zW, h, roof, 0.45);
    else sc.gable(bx0, by0, bx1, by1, zW, h, b.ridgeX, roof, L.base, 0.45);
    for (let k = 0; k < 2; k++) {
      const t = 0.3 + k * 0.4;
      const cx = b.ridgeX ? bx0 + (bx1 - bx0) * t : (bx0 + bx1) / 2 - 0.35;
      const cy = b.ridgeX ? (by0 + by1) / 2 - 0.45 : by0 + (by1 - by0) * t;
      chimney(sc, cx, cy, zW, zW + h + 0.5, brick(PAL.brick[3]), 0.7, 0.9);
    }
    for (const e of edges) {
      for (let s = 1.2; s < e.len - 1; s += rng.range(1.4, 2.4)) {
        const [px, py] = ePt(e, s, 0.6);
        if (px > 0.8 && px < S - 0.8 && py > 0.8 && py < S - 0.8 && Math.abs(s - e.len / 2) > 1.6) shrub(sc, px, py, 0, 0.45, rng.pick(LEAF));
      }
    }
  }
  // Parking at the front, a playground and trees on the green.
  parkingRow(sc, rng, layout === 0 ? 13.6 : 1.4, S - 1.4, S - 6.8, S - 1.0, 0.6);
  if (layout === 1) sc.ground(13.2, 2, S - 13.2, S - 6.8, paving([196, 192, 182], 0.8), 0.02);
  const gx = layout === 0 ? 22 : S / 2, gy = layout === 0 ? 17.5 : 9;
  sc.ground(gx - 2.4, gy - 2.0, gx + 2.4, gy + 2.0, solid([226, 210, 160], 0.12), 0.03);
  sc.box(gx - 1.6, gy - 0.4, 0, gx - 1.45, gy - 0.25, 2.2, { wall: solid([200, 70, 50]) });
  sc.box(gx + 1.45, gy - 0.4, 0, gx + 1.6, gy - 0.25, 2.2, { wall: solid([200, 70, 50]) });
  sc.box(gx - 1.6, gy - 0.4, 2.1, gx + 1.6, gy - 0.25, 2.25, { wall: solid([200, 70, 50]), top: solid([220, 90, 60]) });
  sc.box(gx - 0.5, gy + 0.6, 0, gx + 0.7, gy + 1.6, 1.2, { wall: solid([60, 120, 200]), top: solid([240, 200, 60]) });
  for (let k = 0; k < 4; k++) {
    const tx = layout === 0 ? rng.range(14, S - 2) : rng.range(14, S - 14);
    const ty = layout === 0 ? rng.range(13, S - 8.5) : rng.range(2.5, S - 9.5);
    if (Math.hypot(tx - gx, ty - gy) > 3.5) smallTree(sc, rng, tx, ty, rng.range(0.65, 0.85));
  }
  bench(sc, gx, gy + 2.8, true);
}

// ------------------------------------------------------------------ res-3: towers

interface TowerLook {
  spec: Facade;
  base: Material;
  wallC: RGB;
  balc: 'stripe' | 'bays' | 'corner' | 'recess' | 'none';
  pattern: (bi: number, fl: number, nb: number) => boolean;
  slab: Material;
  rail: Material;
  railTop: Material;
  crownC: RGB;
  brickish: boolean;
}

function towerLook(rng: Rng): TowerLook {
  const style = rng.pick(['concrete', 'brick', 'modern', 'stucco', 'accent'] as const);
  const brickish = style === 'brick';
  const wallC: RGB = brickish ? jitter(rng.pick(PAL.brick), 0.1, rng.next())
    : style === 'concrete' ? rng.pick(PAL.concrete) : style === 'modern' ? rng.pick(MODERN) : rng.pick([...PAL.stucco, [196, 186, 170], [170, 180, 190]] as RGB[]);
  const base = brickish ? brick(wallC) : style === 'concrete' ? concrete(wallC) : stucco(wallC);
  const ribbon = style === 'modern' && rng.chance(0.6);
  const trim: RGB = brickish ? rng.pick(STONE) : mix(wallC, [255, 255, 255], 0.35);
  const accent = style === 'accent' ? rng.pick(ACCENT) : undefined;
  const spec = fspec(rng, {
    base, floors: 1, margin: 0.8, winW: rng.pick([1.3, 1.5, 1.7]), bay: ribbon ? 2.0 : rng.pick([2.5, 2.7, 3.0]), kind: ribbon ? 'ribbon' : brickish && rng.chance(0.5) ? 'pair' : 'punched',
    winH: ribbon ? 1.5 : rng.pick([1.5, 1.7]), sill: ribbon ? 0.9 : 0.85, spandrel: ribbon ? mix(wallC, [70, 76, 84], 0.2) : undefined,
    lintel: brickish ? trim : undefined, sillC: trim, band: brickish ? trim : undefined, bandAt: brickish ? (f) => f % 4 === 0 : undefined,
    accent, accentAt: accent ? (bi, nb) => (bi === 0 || bi === nb - 1) : undefined, frame: rng.pick([[236, 236, 232], [74, 76, 80], [180, 180, 176]] as RGB[]),
  });
  if (spec.kind === 'pair') spec.winW = 1.9;
  const balc = rng.pick(brickish ? ['none', 'recess', 'bays', 'corner'] as const : ['stripe', 'stripe', 'bays', 'corner', 'recess', 'none'] as const);
  const pattern = rng.pick([
    (bi: number, fl: number) => fl >= 1 && bi % 2 === 0,
    (bi: number, fl: number) => fl >= 1 && (bi + fl) % 2 === 0,
    (bi: number, fl: number, nb: number) => fl >= 1 && (bi === 1 || bi === nb - 2),
    (bi: number, fl: number) => fl >= 1 && bi % 3 === 1,
  ]);
  const railC: RGB = rng.pick([[228, 228, 222], [120, 150, 170], [80, 84, 90], mix(wallC, [255, 255, 255], 0.4)] as RGB[]);
  return {
    spec, base, wallC, balc, pattern, slab: solid([216, 214, 208]), rail: railMat(railC), railTop: solid([236, 236, 232]),
    crownC: rng.pick([mix(wallC, [255, 255, 255], 0.4), mix(wallC, [40, 40, 40], 0.4), [220, 216, 206], [70, 74, 80]] as RGB[]), brickish,
  };
}

/** A tower shaft (union of rects) from zA to zB with balconies; floors counted from z0. */
function towerShaft(sc: Scene, lk: TowerLook, rects: readonly Rect[], zA: number, zB: number, f: Facade): Edge[] {
  const edges = prism(sc, rects, zA, zB, { per: (e) => facade({ ...f, french: lk.balc === 'bays' && e.len > 7 ? lk.pattern : undefined, recess: lk.balc === 'recess' && e.len > 7 ? lk.pattern : undefined }) });
  const flA = Math.max(1, Math.round((zA - f.z0) / FLOOR)), flB = Math.round((zB - f.z0) / FLOOR);
  const sub: Facade = { ...f };
  for (const e of edges) {
    if (e.len < 5) continue;
    if (lk.balc === 'bays' || lk.balc === 'recess') {
      if (e.len <= 7) continue;
      const pred = (bi: number, fl: number, nb: number): boolean => fl >= flA && fl < flB && lk.pattern(bi, fl, nb);
      if (lk.balc === 'bays') edgeBalconies(sc, e, { ...sub, floors: flB }, pred, 1.2, lk.slab, lk.rail, lk.railTop);
      else loggiaParapets(sc, e, { ...sub, floors: flB }, pred, lk.rail, lk.railTop);
    } else if (lk.balc === 'stripe' || lk.balc === 'corner') {
      const conv0 = !inside(rects, ...ePt(e, -0.05, -0.2)), conv1 = !inside(rects, ...ePt(e, e.len + 0.05, -0.2));
      const dep = 1.1;
      const segs: [number, number][] = lk.balc === 'stripe' ? [[conv0 ? -dep : 0.2, conv1 ? e.len + dep : e.len - 0.2]] : [];
      if (lk.balc === 'corner') {
        if (conv0) segs.push([-dep, Math.min(3.2, e.len / 2 - 0.3)]);
        if (conv1) segs.push([Math.max(e.len - 3.2, e.len / 2 + 0.3), e.len + dep]);
      }
      for (let fl = flA; fl < flB; fl++) {
        const z = f.z0 + fl * FLOOR;
        for (const [a, b] of segs) {
          eBox(sc, e, a, b, 0, dep, z - 0.14, z + 0.06, { wall: lk.slab, top: lk.slab });
          eBox(sc, e, a, b, dep - 0.07, dep, z + 0.06, z + 1.0, { wall: lk.rail, top: lk.railTop });
        }
      }
    }
  }
  return edges;
}

/** Crown on top of a tower shaft: band, mechanical penthouse, roof furniture. */
function towerCrown(sc: Scene, rng: Rng, lk: TowerLook, rects: readonly Rect[], z: number, S: number, allowPyramid: boolean): void {
  const crownM = corniceMat(lk.crownC);
  parapetRing(sc, grow(rects, 0.3, S), z - 0.45, 1.3, 0.6, crownM, solid(lk.crownC));
  roofSurface(sc, rects, z + 0.03, gravelRoof(rng.pick(PAL.flatRoof)));
  const bb = bounds(rects);
  const w = bb[2] - bb[0], d = bb[3] - bb[1];
  const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
  const kind = rng.int(0, allowPyramid && rects.length === 1 ? 3 : 2);
  const P = new Planner(rects, 1.0);
  if (kind === 3) {
    // Pyramid cap (copper or slate).
    const roofM = metalRoof(rng.pick([[96, 150, 128], [70, 76, 84], [120, 90, 70]] as RGB[]));
    sc.hip(bb[0] + 0.6, bb[1] + 0.6, bb[2] - 0.6, bb[3] - 0.6, z + 0.6, Math.min(w, d) * 0.42, roofM, 0.2);
    if (w < d * 1.3 && d < w * 1.3) antenna(sc, cx, cy, z + 0.6 + Math.min(w, d) * 0.42 - 0.3, rng.range(3, 6));
    return;
  }
  // Mechanical penthouse.
  const pw = Math.min(w - 3, rng.range(0.35, 0.55) * w), pd = Math.min(d - 3, rng.range(0.35, 0.55) * d);
  const pr: Rect = [cx - pw / 2 + rng.range(-1, 1), cy - pd / 2 + rng.range(-1, 1), 0, 0];
  pr[2] = pr[0] + pw; pr[3] = pr[1] + pd;
  if (inside(rects, pr[0] + 0.1, pr[1] + 0.1) && inside(rects, pr[2] - 0.1, pr[3] - 0.1)) {
    const ph = rng.range(3.2, 4.5);
    sc.box(pr[0], pr[1], z, pr[2], pr[3], z + ph, { wall: kind === 1 ? louver(mix(lk.wallC, [150, 150, 150], 0.5)) : lk.base, top: gravelRoof([130, 128, 124]) });
    sc.box(pr[0] - 0.15, pr[1] - 0.15, z + ph, pr[2] + 0.15, pr[3] + 0.15, z + ph + 0.3, { wall: solid(lk.crownC), top: gravelRoof([126, 124, 120]) });
    P.used.push(pr);
    if (rng.chance(0.5)) antenna(sc, pr[0] + 1, pr[1] + 1, z + ph + 0.3, rng.range(4, 9));
    if (lk.brickish && rng.chance(0.6)) waterTank(sc, (pr[0] + pr[2]) / 2, (pr[1] + pr[3]) / 2, z + ph + 0.3);
  }
  roofDetails(sc, rng, P, z, { ac: rng.int(3, 7), vents: rng.int(2, 4), garden: kind === 2 && rng.chance(0.7), stairs: 1 });
}

/** Podium roof amenities: pool deck or garden, trees, loungers. */
function podiumRoof(sc: Scene, rng: Rng, pod: Rect, shafts: readonly Rect[], z: number): void {
  sc.flat(pod[0], pod[1], pod[2], pod[3], z + 0.02, paving([200, 196, 186], 1.0), 'roof');
  parapetRing(sc, [pod], z, 1.0, 0.25, railMat([210, 208, 202], [230, 230, 226]), solid([230, 230, 226]));
  const sb = bounds(shafts);
  // Largest free strip in front of or beside the shaft.
  const strips: Rect[] = [
    [pod[0] + 0.8, sb[3] + 0.8, pod[2] - 0.8, pod[3] - 0.8],
    [pod[0] + 0.8, pod[1] + 0.8, sb[0] - 0.8, pod[3] - 0.8],
    [sb[2] + 0.8, pod[1] + 0.8, pod[2] - 0.8, pod[3] - 0.8],
    [pod[0] + 0.8, pod[1] + 0.8, pod[2] - 0.8, sb[1] - 0.8],
  ].filter((r) => r[2] - r[0] > 3.5 && r[3] - r[1] > 3.5) as Rect[];
  strips.sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]));
  for (let i = 0; i < strips.length; i++) {
    const r = strips[i];
    const w = r[2] - r[0], d = r[3] - r[1];
    if (i === 0 && rng.chance(0.65) && w > 7 && d > 4.5) {
      const pw = Math.min(w - 2, rng.range(8, 14)), pdp = Math.min(d - 2, rng.range(3.5, 5));
      const px = r[0] + (w - pw) / 2, py = r[1] + (d - pdp) / 2;
      sc.flat(px - 0.6, py - 0.6, px + pw + 0.6, py + pdp + 0.6, z + 0.04, paving([228, 224, 214], 0.6), 'roof');
      sc.flat(px, py, px + pw, py + pdp, z + 0.06, pool(), 'roof');
      for (let x = px + 0.6; x < px + pw - 0.6; x += 1.6) sc.box(x, py + pdp + 0.8, z, x + 0.7, py + pdp + 2.4, z + 0.35, { wall: solid([240, 240, 236]), top: solid([250, 250, 246]) });
      if (rng.chance(0.7)) umbrella(sc, px - 0.2 + rng.range(0, pw), Math.min(r[3] - 0.5, py + pdp + 1.6), z, rng.pick(PAL.awning));
    } else {
      sc.flat(r[0], r[1], r[2], r[3], z + 0.05, lawn([104, 146, 64], false), 'roof');
      const n = Math.min(4, Math.floor((w * d) / 25));
      for (let k = 0; k < n; k++) roofTree(sc, rng, rng.range(r[0] + 1.2, r[2] - 1.2), rng.range(r[1] + 1.2, r[3] - 1.2), z, rng.range(0.5, 0.65));
      for (let k = 0; k < n + 1; k++) shrub(sc, rng.range(r[0] + 0.6, r[2] - 0.6), rng.range(r[1] + 0.6, r[3] - 0.6), z, 0.5, rng.pick(LEAF));
    }
  }
}

/** High-rise residential tower (2x2 or 3x3). */
function tower(sc: Scene, rng: Rng, size: number, variant: number): void {
  const S = sc.S;
  lotGrass(sc, rng);
  const types = ['slab', 'setback', 'round', 'twin', 'cross', 'stagger'] as const;
  const type = types[variant % types.length];
  const floors = size === 2 ? rng.int(12, 22) : rng.int(18, 35);
  const lk = towerLook(rng);
  const podFl = type === 'twin' || rng.chance(0.8) ? rng.int(1, size === 3 ? 3 : 2) : 0;
  const zPod = podFl * FLOOR;
  const pm = rng.range(1.0, 1.8);
  const plaza = rng.range(4.2, 6);
  const pod: Rect = [pm, pm, S - pm, S - plaza];
  const W = pod[2] - pod[0], D = pod[3] - pod[1];
  const cx = (pod[0] + pod[2]) / 2, cy = (pod[1] + pod[3]) / 2;
  const spec: Facade = { ...lk.spec, z0: zPod, floors: floors - podFl };
  const zTop = floors * FLOOR;
  const cyl = solid([216, 214, 208]);
  const shafts: Rect[] = [];

  const box = (r: Rect, zB: number, crown = true, pyramid = true): void => {
    towerShaft(sc, lk, [r], zPod, zB, spec);
    shafts.push(r);
    if (crown) towerCrown(sc, rng, lk, [r], zB, S, pyramid);
  };

  if (type === 'slab') {
    const alongX = rng.chance(0.6);
    const w = (alongX ? W * rng.range(0.6, 0.76) : W * rng.range(0.38, 0.48));
    const d = (alongX ? D * rng.range(0.38, 0.48) : D * rng.range(0.6, 0.76));
    box([cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2], zTop);
  } else if (type === 'setback') {
    const t0: Rect = [cx - W * 0.36, cy - D * 0.36, cx + W * 0.36, cy + D * 0.36];
    const nt = rng.int(2, 3);
    let r = t0;
    let zA = zPod;
    const parts = nt === 2 ? [0.62, 1] : [0.5, 0.78, 1];
    for (let k = 0; k < nt; k++) {
      const zB = zPod + Math.round((floors - podFl) * parts[k]) * FLOOR;
      const last = k === nt - 1;
      towerShaft(sc, lk, [r], zA, zB, spec);
      if (k === 0) shafts.push(r);
      if (last) towerCrown(sc, rng, lk, [r], zB, S, true);
      else {
        const sides = [rng.range(1.8, 3.2), rng.range(0, 3), rng.range(1.8, 3.2), rng.range(1.8, 3.2)];
        const nr: Rect = [r[0] + sides[0], r[1] + sides[1], r[2] - sides[2], r[3] - sides[3]];
        cornice(sc, [r], zB, 0.6, 0.3, lk.crownC, S);
        roofSurface(sc, [r], zB + 0.03, rng.chance(0.5) ? lawn([104, 146, 64], false) : paving([196, 192, 184], 0.8));
        parapetRing(sc, [r], zB, 1.0, 0.25, railMat(lk.crownC), solid([230, 230, 226]), [nr]);
        // Terrace planting on the setback.
        const P = new Planner([[r[0], r[1], r[2], nr[1]], [r[0], nr[3], r[2], r[3]], [r[0], nr[1], nr[0], nr[3]], [nr[2], nr[1], r[2], nr[3]]], 0.4);
        for (let q = 0; q < 4; q++) { const p = P.place(rng, 0.9, 0.9); if (p) shrub(sc, p[0] + 0.45, p[1] + 0.45, zB, 0.45, rng.pick(LEAF)); }
        for (let q = 0; q < 2; q++) { const p = P.place(rng, 1.4, 1.4); if (p) umbrella(sc, p[0] + 0.7, p[1] + 0.7, zB, rng.pick(PAL.awning)); }
        r = nr;
        zA = zB;
      }
    }
  } else if (type === 'round') {
    const r = Math.min(W, D) * rng.range(0.27, 0.33);
    const stadium = rng.chance(0.4);
    const half = stadium ? Math.min(W * 0.36 - r, r * rng.range(0.6, 1.0)) : 0;
    const h = zTop - zPod;
    const rf = roundFacade({ ...spec, kind: spec.kind === 'pair' ? 'punched' : spec.kind, accent: undefined }, r, zPod);
    const roofM = gravelRoof(rng.pick(PAL.flatRoof));
    const centers = stadium ? [cx - half, cx + half] : [cx];
    for (const x of centers) sc.cylinder(x, cy, zPod, h, r, rf, roofM);
    if (stadium) {
      towerShaft(sc, { ...lk, balc: 'none' }, [[cx - half, cy - r, cx + half, cy + r]], zPod, zTop, { ...spec, margin: 0.3 });
      roofSurface(sc, [[cx - half, cy - r, cx + half, cy + r]], zTop, roofM);
    }
    // Ring balconies every floor (open-topped railing tubes).
    const every = rng.chance(0.6) ? 1 : 2;
    const ringRail: Material = (ctx, out) => set(out, [228, 228, 222], 0.9 + Math.min(1, ctx.t) * 0.1);
    const clear: Material = (_ctx, out) => { out.a = 0; };
    for (let fl = 1; fl < floors - podFl; fl += every) {
      const z = zPod + fl * FLOOR;
      for (const x of centers) {
        sc.cylinder(x, cy, z - 0.16, 0.2, r + 1.05, cyl, cyl);
        sc.cylinder(x, cy, z + 0.04, 0.95, r + 1.05, ringRail, clear);
      }
      if (stadium) {
        for (const sgn of [-1, 1]) {
          const yy = cy + sgn * r;
          sc.box(cx - half, Math.min(yy, yy + sgn * 1.05), z - 0.16, cx + half, Math.max(yy, yy + sgn * 1.05), z + 0.04, { wall: cyl, top: cyl });
          sc.box(cx - half, sgn > 0 ? yy + 0.98 : yy - 1.05, z + 0.04, cx + half, sgn > 0 ? yy + 1.05 : yy - 0.98, z + 0.99, { wall: lk.rail, top: lk.railTop });
        }
      }
    }
    // Crown: ring cornice, penthouse drum and mast.
    const crownM = solid(lk.crownC);
    for (const x of centers) {
      sc.cylinder(x, cy, zTop - 0.4, 1.2, r + 0.35, crownM, (_c, out) => { out.a = 0; });
      sc.cylinder(x, cy, zTop, 0.04, r - 0.05, roofM, roofM);
    }
    sc.cylinder(cx, cy, zTop, rng.range(3, 4.5), r * 0.45, louver(mix(lk.wallC, [150, 150, 150], 0.5)), gravelRoof([130, 128, 124]));
    antenna(sc, cx, cy, zTop + 4.5, rng.range(5, 10));
    for (let k = 0; k < 4; k++) acUnit(sc, cx + Math.cos(k * 1.57 + 0.4) * r * 0.7 - 0.5, cy + Math.sin(k * 1.57 + 0.4) * r * 0.7 - 0.4, zTop, false);
    shafts.push([cx - half - r, cy - r, cx + half + r, cy + r]);
  } else if (type === 'twin') {
    const diag = rng.chance(0.6);
    const fl2 = Math.max(podFl + 8, Math.round(floors * rng.range(0.65, 0.88)));
    let a: Rect, b: Rect;
    if (diag) {
      const w = W * rng.range(0.36, 0.42), d = D * rng.range(0.38, 0.46);
      a = [pod[0] + 2.2, pod[1] + 2.2, pod[0] + 2.2 + w, pod[1] + 2.2 + d];
      b = [pod[2] - 2.2 - w, pod[3] - 2.2 - d, pod[2] - 2.2, pod[3] - 2.2];
    } else {
      const w = W * rng.range(0.32, 0.38), d = D * rng.range(0.55, 0.68);
      a = [pod[0] + 2.2, cy - d / 2, pod[0] + 2.2 + w, cy + d / 2];
      b = [pod[2] - 2.2 - w, cy - d / 2, pod[2] - 2.2, cy + d / 2];
    }
    const flip = rng.chance(0.5);
    box(flip ? b : a, zTop);
    box(flip ? a : b, fl2 * FLOOR);
    if (!diag && rng.chance(0.6)) {
      // Sky bridge between the slabs.
      const zb = zPod + Math.round((fl2 - podFl) * rng.range(0.4, 0.8)) * FLOOR;
      const g = { ...spec, kind: 'ribbon' as const, spandrel: mix(lk.wallC, [60, 60, 60], 0.2) };
      sc.box(a[2], cy - 1.6, zb, b[0], cy + 1.6, zb + FLOOR, { wall: facade(g), top: solid(lk.crownC) });
    }
  } else if (type === 'cross') {
    const a = Math.min(W, D) * rng.range(0.34, 0.4), b = a * rng.range(0.38, 0.5);
    const rects: Rect[] = [[cx - a, cy - b, cx + a, cy + b], [cx - b, cy - a, cx + b, cy + a]];
    towerShaft(sc, lk, rects, zPod, zTop, spec);
    towerCrown(sc, rng, lk, rects, zTop, S, false);
    // Stepped core rising above the crown.
    sc.box(cx - b + 0.6, cy - b + 0.6, zTop, cx + b - 0.6, cy + b - 0.6, zTop + 4, { wall: lk.base, top: gravelRoof([130, 128, 124]) });
    shafts.push(...rects);
  } else {
    // Staggered cluster of slabs at different heights.
    const A: Rect = [cx - W * 0.37, cy - D * 0.37, cx + W * 0.06, cy + D * 0.1];
    const B: Rect = [cx - W * 0.08, cy - D * 0.12, cx + W * 0.37, cy + D * 0.37];
    const hA = zTop, hB = zPod + Math.round((floors - podFl) * rng.range(0.6, 0.82)) * FLOOR;
    const tallA = rng.chance(0.5);
    box(A, tallA ? hA : hB, true, false);
    box(B, tallA ? hB : hA, true, false);
  }

  // Podium with lobby, or a landscaped base for towers without one.
  if (podFl > 0) {
    const pc: RGB = lk.brickish ? rng.pick(STONE) : rng.pick([[200, 196, 186], [170, 166, 160], mix(lk.wallC, [90, 90, 90], 0.25)] as RGB[]);
    const podBase = rng.chance(0.4) ? rustic(pc) : stucco(pc);
    const podSpec: Facade = { ...lk.spec, base: podBase, z0: 0, floors: podFl, bay: 3.2, winW: 2.2, winH: 1.9, sill: 0.6, kind: 'punched', band: mix(pc, [255, 255, 255], 0.3), bandAt: (f) => f >= 1, accent: undefined, lintel: undefined };
    prism(sc, [pod], 0, zPod, { per: (e) => facade({ ...podSpec, lobby: e.side === 'front' }) });
    podiumRoof(sc, rng, pod, shafts, zPod);
    // Entrance canopy with columns.
    const fe = frontEdge(pod);
    const ec = fe.len / 2 + rng.range(-4, 4);
    eBox(sc, fe, ec - 3.2, ec + 3.2, 0, 3.4, 3.0, 3.35, { wall: solid([70, 72, 76]), top: solid([150, 152, 156]) });
    for (const sx of [-2.9, 2.9]) eBox(sc, fe, ec + sx - 0.15, ec + sx + 0.15, 3.0, 3.3, 0, 3.0, { wall: solid([200, 200, 196]) });
  } else {
    const ring = grow(shafts, 2.5, S);
    for (const r of ring) sc.ground(r[0], r[1], r[2], r[3], paving([196, 192, 182], 1.0), 0.02);
    for (let k = 0; k < 6; k++) {
      const tx = rng.range(1.5, S - 1.5), ty = rng.range(1.5, S - plaza);
      if (!inside(grow(shafts, 3.5, S), tx, ty)) smallTree(sc, rng, tx, ty, rng.range(0.7, 0.9));
    }
  }
  // Front plaza: drop-off drive, planters, lamps and trees.
  const py0 = pod[3];
  sc.ground(0.3, py0, S - 0.3, S - 0.3, paving([186, 182, 174], 1.2), 0.02);
  const dw = Math.min(16, S * 0.45);
  const dx = S / 2 + rng.range(-3, 3);
  sc.ground(dx - dw / 2, py0 + 0.8, dx + dw / 2, S - 0.3, solid([92, 94, 98], 0.06), 0.03);
  if (plaza > 5) {
    sc.ground(dx - dw / 2 + 3.4, py0 + 2.4, dx + dw / 2 - 3.4, S - 1.9, lawn([100, 142, 62]), 0.05);
    smallTree(sc, rng, dx, (py0 + S) / 2, 0.7);
  }
  for (let k = 0; k < rng.int(1, 2); k++) car(sc, rng, dx - dw / 2 + 2 + k * 5.5, py0 + 1.5, true);
  for (const lx of [dx - dw / 2 - 1.2, dx + dw / 2 + 1.2]) if (lx > 1 && lx < S - 1) lamp(sc, lx, S - 1.2);
  for (let x = 2; x < S - 1.5; x += rng.range(5.5, 8)) {
    if (Math.abs(x - dx) < dw / 2 + 1.5) continue;
    sc.box(x - 0.9, S - 2.2, 0, x + 0.9, S - 0.6, 0.55, { wall: concrete([186, 182, 174]), top: foliage([84, 128, 56], 3) });
    smallTree(sc, rng, x, S - 1.4, rng.range(0.6, 0.75));
  }
}

// ------------------------------------------------------------------ registry

function midSmall(sc: Scene, rng: Rng, variant: number): void {
  const t = variant % 4;
  if (t === 0) rowHouseLot(sc, rng);
  else if (t === 1) walkUpLot(sc, rng);
  else if (t === 2) gardenApts(sc, rng);
  else townRow(sc, rng);
}

function midLarge(sc: Scene, rng: Rng, variant: number): void {
  const t = variant % 5;
  if (t === 0) courtyard(sc, rng);
  else if (t === 1) slabBlock(sc, rng);
  else if (t === 2) tenements(sc, rng);
  else if (t === 3) terraced(sc, rng);
  else gardenComplex(sc, rng);
}

function detached(sc: Scene, rng: Rng, variant: number): void {
  const t = variant % 4;
  if (t === 1) bungalow(sc, rng);
  else if (t === 3) colonial(sc, rng);
  else house(sc, rng);
}

export const RES_GENERATORS: BuildingGenerator[] = [
  { kind: 'res-1', sizes: [1], variants: 24, build: (sc, rng, _size, variant) => detached(sc, rng, variant) },
  { kind: 'res-2', sizes: [1, 2], variants: 16, build: (sc, rng, size, variant) => (size === 1 ? midSmall(sc, rng, variant) : midLarge(sc, rng, variant)) },
  { kind: 'res-3', sizes: [2, 3], variants: 12, build: (sc, rng, size, variant) => tower(sc, rng, size, variant) },
];
