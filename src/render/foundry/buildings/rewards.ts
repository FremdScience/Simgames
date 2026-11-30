/**
 * Phase 5 reward buildings, landmarks and arcologies:
 *  - rewards (gifts from citizens): mayor-house, town-hall, statue, courthouse, science-center,
 *    city-hall, opera-house. Dignified civic architecture with gardens, plazas and fountains.
 *  - landmarks: needle-tower, grand-arch, clock-tower, pyramid, capitol-dome, lighthouse,
 *    great-wheel, pagoda. Each evokes a type of landmark, never a specific real structure.
 *  - arcologies (4x4): arco-terrace, arco-forest, arco-spire, arco-orbital. Very tall
 *    self-contained mega-structures full of windows, terraces, greenery and lights.
 * All coordinates are meters in the footprint-local frame (x, y in [0, S], z up, front = +y).
 * Signs and plaques only ever use pseudo-lettering or abstract emblems, never real text.
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix, scale } from '../color';
import {
  brick, concrete, foliage, gravelRoof, lawn, metalRoof, paving, pool, set, shingles, solid, stucco, tiles,
  windows,
} from '../materials';
import { type Material, type ShadeCtx, type ShadeOut, type Vec3, cross, normalize, sub } from '../raster';
import type { Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { parapet, smallTree, standardWindows } from './kit';

// ------------------------------------------------------------------ small utils

const INV32 = 1 / 4294967296;
const TAU = Math.PI * 2;
const fr = (x: number): number => x - Math.floor(x);
const h01 = (a: number, b: number, seed: number): number => hash2(a, b, seed) * INV32;
const grain = (ctx: ShadeCtx, seed = 0): number => h01(ctx.px, ctx.py, seed + ctx.info.seed);
const glow = (out: ShadeOut, c: RGB, k = 1): void => { out.er = c[0] * k; out.eg = c[1] * k; out.eb = c[2] * k; };

type Pt = [number, number];
type Pred = (x: number, y: number) => boolean;

// ------------------------------------------------------------------ palette

const WHITE: RGB = [238, 238, 232];
const MARBLE: RGB = [240, 236, 226];
const LIME: RGB = [226, 218, 200];
const GRANITE: RGB = [170, 166, 162];
const BRONZE: RGB = [88, 142, 120];
const COPPER: RGB = [100, 152, 132];
const GOLD: RGB = [234, 190, 66];
const DARK: RGB = [52, 54, 58];
const STEEL: RGB = [150, 156, 162];
const SIDEWALK: RGB = [198, 194, 184];
const PATH: RGB = [206, 194, 166];
const GRASS: RGB = [100, 150, 60];
const WATER: RGB = [58, 116, 156];
const GLASS: RGB = [70, 100, 124];
const WARM: RGB = [255, 214, 150];
const RED_L: RGB = [230, 40, 36];
const SLATE: RGB = [78, 82, 92];
const HEDGE: RGB = [60, 108, 48];
const FLOWERS: RGB[] = [[220, 60, 70], [240, 200, 60], [236, 236, 240], [200, 90, 180], [250, 140, 60], [150, 90, 210]];
const FLAG_COLS: RGB[] = [[40, 70, 150], [180, 40, 44], [30, 120, 80], [230, 180, 40], [120, 50, 130], [236, 236, 230], [20, 130, 150]];
const SKIN: RGB[] = [[232, 196, 160], [200, 152, 112], [138, 90, 58], [176, 120, 80]];
const CLOTHES: RGB[] = [[200, 60, 50], [50, 80, 150], [236, 236, 230], [60, 60, 64], [230, 180, 60], [70, 130, 90], [150, 90, 150]];

const sm = (c: RGB, sp = 0.05): Material => solid(c, sp);
const grassM = (rng: Rng, c: RGB = GRASS): Material => lawn(jitter(c, 0.1, rng.next()));
const pathM = paving(PATH, 0.9);
const sidewalkM = paving(SIDEWALK, 1.2);

/** Full-bright emissive pixel (lit by day, glowing at night). */
function litOut(out: ShadeOut, c: RGB): void {
  set(out, c);
  glow(out, c);
  out.unlit = true;
}
const neon = (c: RGB): Material => (_ctx, out) => litOut(out, c);
const lampMat = neon([252, 246, 218]);
const redLight = neon(RED_L);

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

/** Open water with gentle ripples and glints. */
function waterM(c: RGB = WATER): Material {
  return (ctx, out) => {
    const w = Math.sin(ctx.s * 1.3 + ctx.t * 0.7) * Math.sin(ctx.t * 1.9 - ctx.s * 0.4);
    const g = grain(ctx, 4);
    set(out, c, 1 + w * 0.07 + (g > 0.975 ? 0.35 : 0) + (g - 0.5) * 0.04);
  };
}
const gravelM = (c: RGB): Material => (ctx, out) => {
  const g = grain(ctx, 6);
  set(out, c, g > 0.9 ? 1.1 : g < 0.12 ? 0.86 : 0.96 + g * 0.06);
};
/** Paving with concentric rings around (cx, cy) (plazas). */
function ringPave(a: RGB, b: RGB, cx: number, cy: number, w = 1.2): Material {
  return (ctx, out) => {
    const d = Math.hypot(ctx.s - cx, ctx.t - cy);
    const ring = Math.floor(d / w) % 2 === 0;
    const ang = Math.atan2(ctx.t - cy, ctx.s - cx);
    const joint = ctx.res >= 1.5 && (fr(d / w) < 0.07 || fr((ang / TAU) * Math.max(8, Math.floor(d * 2.2))) < 0.04);
    set(out, ring ? a : b, (joint ? 0.92 : 1) + (grain(ctx, 2) - 0.5) * 0.05);
  };
}
/** Checker / grid paving. */
function gridPave(a: RGB, b: RGB, cell = 2, joint = 1): Material {
  return (ctx, out) => {
    const alt = (Math.floor(ctx.s / cell) + Math.floor(ctx.t / cell)) % 2 === 0;
    const j = ctx.res >= 1.5 && (fr(ctx.s / joint) < 0.05 || fr(ctx.t / joint) < 0.05);
    set(out, alt ? a : b, (j ? 0.92 : 1) + (grain(ctx, 2) - 0.5) * 0.05);
  };
}
/** Raked gravel: parallel ripple lines along x, circles around stones. */
function rakedM(c: RGB, rings: [number, number, number][]): Material {
  return (ctx, out) => {
    let d = fr(ctx.t / 0.55);
    for (const [x, y, r] of rings) {
      const q = Math.hypot(ctx.s - x, ctx.t - y);
      if (q < r * 2.2) { d = fr((q - r) / 0.55); break; }
    }
    set(out, c, (d < 0.3 ? 0.9 : 1.02) + (grain(ctx, 8) - 0.5) * 0.06);
  };
}

// ------------------------------------------------------------------ wall materials

/** Horizontal bands over a wall material: [z0, z1, material]. */
function banded(base: Material, bands: [number, number, Material][]): Material {
  return (ctx, out) => {
    for (const [a, b, mm] of bands) if (ctx.t >= a && ctx.t < b) { mm(ctx, out); return; }
    base(ctx, out);
  };
}

/** Dressed stone blocks with staggered joints. */
function ashlar(c: RGB, rowH = 0.6, blockW = 1.4): Material {
  return (ctx, out) => {
    const row = Math.floor(ctx.t / rowH);
    const s = ctx.s + (row & 1) * blockW * 0.5;
    const joint = ctx.res >= 1.5 && (fr(ctx.t / rowH) < 0.08 || fr(s / blockW) < 0.035);
    const v = h01(Math.floor(s / blockW), row, 41);
    set(out, c, (joint ? 0.88 : 0.96 + v * 0.07) + (grain(ctx) - 0.5) * 0.04);
  };
}

/** Rusticated base: deep horizontal grooves. */
function rustic(c: RGB, rowH = 0.7): Material {
  return (ctx, out) => {
    const f = fr(ctx.t / rowH);
    set(out, c, (f < 0.16 ? 0.74 : f < 0.3 ? 0.9 : 1) + (grain(ctx) - 0.5) * 0.05);
  };
}

interface TallWin {
  z0: number; z1: number; bay: number; w: number; glass: RGB; frame: RGB;
  arch?: 'round' | 'pointed' | 'flat'; lit?: number; margin?: number; mull?: boolean;
}

/** Tall classical windows (round, pointed or flat heads) evenly spread along each wall. */
function tallWindows(base: Material, o: TallWin): Material {
  const hw = o.w / 2;
  const arch = o.arch ?? 'round';
  const spring = o.z1 - (arch === 'pointed' ? o.w * 0.866 : arch === 'round' ? hw : 0);
  const lit = o.lit ?? 0.45;
  const inside = (ls: number, t: number, e: number): boolean => {
    const h2 = hw + e;
    if (Math.abs(ls) > h2 || t < o.z0 - e) return false;
    if (t <= spring) return true;
    if (arch === 'flat') return t <= o.z1 + e;
    if (arch === 'round') return Math.hypot(ls, t - spring) < h2;
    const R = o.w + e;
    return Math.hypot(ls + hw, t - spring) < R && Math.hypot(ls - hw, t - spring) < R;
  };
  return (ctx, out) => {
    const len = ctx.info.len;
    if (len <= 0 || ctx.t < o.z0 - 0.4 || ctx.t > o.z1 + 0.3) { base(ctx, out); return; }
    const mg = o.margin ?? 0.8;
    const nb = Math.max(1, Math.floor((len - 2 * mg) / o.bay));
    const m = (len - nb * o.bay) / 2;
    const bi = Math.floor((ctx.s - m) / o.bay);
    if (bi < 0 || bi >= nb) { base(ctx, out); return; }
    const ls = ctx.s - m - (bi + 0.5) * o.bay;
    const t = ctx.t;
    const fw = Math.max(0.1, 0.32 / ctx.res);
    if (inside(ls, t, 0)) {
      const vf = (t - o.z0) / (o.z1 - o.z0);
      if (o.mull !== false && ctx.res >= 1.5 && Math.abs(ls) < fw * 0.4) { set(out, o.frame); return; }
      const hsd = h01(bi, Math.floor(o.z0 * 3), ctx.info.seed + (ctx.info.side === 'front' ? 1 : 2));
      set(out, o.glass, 0.8 + (1 - vf) * 0.3 + (hsd - 0.5) * 0.14);
      if (hsd < lit) glow(out, WARM, 0.55 + hsd * 0.6);
      return;
    }
    if (inside(ls, t, fw)) { set(out, o.frame); return; }
    if (t > o.z0 - fw * 1.6 && t < o.z0 - fw * 0.3 && Math.abs(ls) < hw + fw * 2) { set(out, o.frame, 0.92); return; }
    base(ctx, out);
  };
}

/** Continuous ribbon windows per floor (modern institutional). */
function ribbon(base: Material, glass: RGB, floorH: number, floors: number, z0 = 0, frac = 0.45, mull = 1.6, lit = 0.5): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const f = Math.floor(t / floorH);
    if (f < 0 || f >= floors || ctx.s < 0.5 || ctx.s > ctx.info.len - 0.5) { base(ctx, out); return; }
    const tf = t - f * floorH;
    const g0 = floorH * 0.28, g1 = g0 + floorH * frac;
    if (tf < g0 || tf > g1) { base(ctx, out); return; }
    if (fr(ctx.s / mull) < 0.07) { set(out, scale(glass, 0.6)); return; }
    const h = h01(f, Math.floor(ctx.s / mull), ctx.info.seed + 3);
    set(out, glass, 0.85 + ((tf - g0) / (g1 - g0)) * 0.3 + (h - 0.5) * 0.12);
    if (h < lit) glow(out, WARM, 0.8);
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

/** Sign face with a border and centered pseudo-lettering spanning z0..z1. */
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
    if (lit) glow(out, bg, 0.25);
  };
}

/** Round clock dial centered on its face between z0 and z1 (hands set by seed). */
function clockMat(bg: Material, z0: number, z1: number, seed: number, rim: RGB = GOLD, faceC: RGB = [246, 244, 232]): Material {
  const hA = h01(seed, 1, 9) * TAU, mA = h01(seed, 2, 9) * TAU;
  return (ctx, out) => {
    const len = ctx.info.len, h = z1 - z0;
    const r = Math.min(len, h) / 2 - 0.2;
    const u = ctx.s - len / 2, w = ctx.t - (z0 + z1) / 2;
    const d = Math.hypot(u, w);
    if (d > r) { bg(ctx, out); return; }
    if (d > r * 0.86) { set(out, rim, 0.9 + grain(ctx) * 0.15); return; }
    const a = Math.atan2(u, w);
    if (d > r * 0.7 && fr((a / TAU) * 12 + 0.03) < 0.06) { set(out, [40, 40, 44]); return; }
    const hand = (ang: number, l: number): boolean => segDist(u, w, 0, 0, Math.sin(ang) * l * r, Math.cos(ang) * l * r) < Math.max(r * 0.08, 0.3 / ctx.res);
    if (hand(hA, 0.5) || hand(mA, 0.8)) { set(out, [30, 30, 34]); return; }
    set(out, faceC);
    glow(out, [255, 240, 200], 0.8);
  };
}

/** Glass curtain wall with mullions, optional spandrels and lit panels (independent of face height). */
function glazing(c: RGB, floorH: number, o: { mullion?: number; lit?: number; spandrel?: RGB; bandRatio?: number } = {}): Material {
  const mull = o.mullion ?? 1.6, lit = o.lit ?? 0.5, band = o.bandRatio ?? 0.22;
  return (ctx, out) => {
    const floor = Math.floor(ctx.t / floorH), tf = fr(ctx.t / floorH);
    const col = Math.floor(ctx.s / mull), cf = fr(ctx.s / mull);
    const h = h01(floor, col, ctx.info.seed + 7);
    if (o.spandrel && tf < band) { set(out, o.spandrel, 0.95 + h * 0.08); return; }
    if (cf < Math.max(0.06, 0.25 / ctx.res / mull)) { set(out, scale(c, 0.62)); return; }
    set(out, c, 0.9 + 0.1 * Math.sin(ctx.t * 0.045 + ctx.s * 0.15) + tf * 0.14 + (h - 0.5) * 0.12);
    if (h < lit) { const w = 0.8 + h * 0.4; out.er = 230 * w; out.eg = 225 * w; out.eb = 190 * w; }
  };
}

/** Patinated bronze. */
function bronzeM(c: RGB = BRONZE): Material {
  return (ctx, out) => {
    const g = grain(ctx, 13);
    const streak = h01(Math.floor(ctx.pos[0] * 60), Math.floor(ctx.pos[1] * 60), 3);
    set(out, streak > 0.85 ? mix(c, [60, 80, 60], 0.35) : c, 0.88 + g * 0.2);
  };
}

/** Brushed stainless steel with panel seams and soft sky reflections. */
function stainlessM(c: RGB = [208, 214, 220], seamEvery = 3.6): Material {
  return (ctx, out) => {
    const seam = ctx.res >= 1.5 && fr(ctx.t / seamEvery) < 0.035;
    const refl = 0.95 + 0.07 * Math.sin(ctx.t * 0.23 + ctx.s * 0.5) + ctx.n[2] * 0.08;
    set(out, c, (seam ? 0.86 : refl) + (grain(ctx) - 0.5) * 0.03);
  };
}

/** Glass with a diamond steel lattice (pyramids, domes, atria). */
function latticeGlass(glass: RGB, frame: RGB, cell: number, lit = 0.25): Material {
  return (ctx, out) => {
    const a = (ctx.s + ctx.t) / cell, b = (ctx.s - ctx.t) / cell;
    const bar = Math.max(0.05, 0.28 / ctx.res) / cell;
    if (fr(a) < bar || fr(b) < bar) { set(out, frame); return; }
    const h = h01(Math.floor(a), Math.floor(b), 7 + ctx.info.seed);
    set(out, glass, 0.86 + Math.min(0.25, Math.max(0, ctx.t) * 0.01) + (h - 0.5) * 0.14);
    if (h < lit) glow(out, WARM, 0.5);
  };
}

/** Ribbed dome (ellipsoid prims: s = view angle, t = height above center). */
function domeM(c: RGB, ribs = 16, rib: RGB = scale(c, 1.12)): Material {
  return (ctx, out) => {
    if (fr((ctx.s / TAU) * ribs) < 0.08) { set(out, rib); return; }
    set(out, c, 0.97 + grain(ctx) * 0.06);
  };
}

/** Geodesic-looking shell (ellipsoid prims): three families of plane cuts through the surface. */
function geodesicM(glass: RGB, frame: RGB, cell: number, lit = 0.3): Material {
  return (ctx, out) => {
    const x = ctx.pos[0] * 16, y = ctx.pos[1] * 16, z = ctx.pos[2] * 16;
    const a = (x * 0.94 + z * 0.34) / cell, b = (y * 0.94 + z * 0.34) / cell, c = ((x - y) * 0.66 - z * 0.34) / cell, d = z / (cell * 0.9);
    const bar = Math.max(0.05, 0.22 / ctx.res / cell);
    if (fr(a) < bar || fr(b) < bar || fr(c) < bar * 1.2 || fr(d) < bar) { set(out, frame); return; }
    const h = h01(Math.floor(a) * 7 + Math.floor(c), Math.floor(b) * 5 + Math.floor(d), 19);
    set(out, glass, 0.88 + (h - 0.5) * 0.18);
    if (h < lit) glow(out, [200, 230, 255], 0.5);
  };
}

/** Flowers + leaves speckle (flower bed tops). */
function flowerM(a: RGB, b: RGB): Material {
  return (ctx, out) => {
    const g = grain(ctx, 11);
    if (g < 0.5) set(out, g < 0.25 ? a : b, 0.9 + g * 0.3);
    else set(out, [70, 116, 50], 0.85 + g * 0.2);
  };
}

/** Iron railing between z0 and z0 + h (see-through). */
function ironRail(c: RGB, z0: number, h: number): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const bar = Math.max(0.06, 0.38 / ctx.res);
    const pitch = Math.max(0.24, bar * 2.6);
    if (t < 0 || t > h) { out.a = 0; return; }
    if (t > h - bar || Math.abs(t - 0.25) < bar * 0.5 || fr(ctx.s / pitch) * pitch < bar) { set(out, c); return; }
    out.a = 0;
  };
}

/** Rails + posts (balconies, galleries), see-through between. */
function railM(c: RGB, z0: number, h: number, postEvery = 1.2): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const bar = Math.max(0.07, 0.42 / ctx.res);
    if (t < 0 || t > h) { out.a = 0; return; }
    if (t > h - bar || Math.abs(t - h * 0.45) < bar * 0.5 || fr(ctx.s / postEvery) * postEvery < bar) { set(out, c); return; }
    out.a = 0;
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
    if (f < bar || Math.abs(f - t) < bar * 0.8 || Math.abs(hgt - f - t) < bar * 0.6) { set(out, c, 0.9); return; }
    out.a = 0;
  };
}

/** Dense apartment windows with balconies and lit rooms (arcologies). */
function habWall(c: RGB, glass: RGB, floorH = 3.5, lit = 0.55, bay = 2.2): Material {
  return (ctx, out) => {
    const f = Math.floor(ctx.t / floorH);
    const tf = ctx.t - f * floorH;
    const bi = Math.floor(ctx.s / bay);
    const ls = ctx.s - bi * bay;
    if (tf < 0.45) { set(out, scale(c, 0.9), 1 + (grain(ctx) - 0.5) * 0.04); return; }
    if (tf > 0.8 && tf < floorH - 0.35 && ls > 0.25 && ls < bay - 0.25) {
      const h = h01(f, bi, ctx.info.seed + 11);
      set(out, glass, 0.82 + ((tf - 0.8) / (floorH - 1.15)) * 0.28 + (h - 0.5) * 0.16);
      if (h < lit) glow(out, h < lit * 0.3 ? [200, 220, 255] : WARM, 0.6 + h * 0.5);
      return;
    }
    set(out, c, 1 + (grain(ctx) - 0.5) * 0.04);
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

/** Truncated pyramid: base rect at z0, top rect inset by `ins` at z1 (mansards, plinths, terraces). */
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

/** Four-sided pyramid roof (st: along the base edge, up the slope). */
function pyramidRoof(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, h: number, m: Material): void {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, zt = z + h;
  const tri = (a: Vec3, b: Vec3, o: Vec3): void => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sl = Math.hypot(h, Math.min(x1 - x0, y1 - y0) / 2);
    sc.poly([a, b, [cx, cy, zt]], m, 'roof', [[0, 0], [len, 0], [len / 2, sl]], o);
  };
  tri([x0, y1, z], [x1, y1, z], [0, 1, 1]);
  tri([x0, y0, z], [x1, y0, z], [0, -1, 1]);
  tri([x0, y0, z], [x0, y1, z], [-1, 0, 1]);
  tri([x1, y0, z], [x1, y1, z], [1, 0, 1]);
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

/** Square-section strut between two arbitrary 3D points (spokes, legs, cables); d2 = second side. */
function strut(sc: Scene, a: Vec3, b: Vec3, w: number, m: Material, d2 = w): void {
  const d = normalize(sub(b, a));
  const u = normalize(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const v = cross(d, u);
  const off = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([p, q]) => [u[0] * p * w / 2 + v[0] * q * d2 / 2, u[1] * p * w / 2 + v[1] * q * d2 / 2, u[2] * p * w / 2 + v[2] * q * d2 / 2] as Vec3);
  const A = off.map((o) => [a[0] + o[0], a[1] + o[1], a[2] + o[2]] as Vec3);
  const B = off.map((o) => [b[0] + o[0], b[1] + o[1], b[2] + o[2]] as Vec3);
  for (let k = 0; k < 4; k++) {
    const k1 = (k + 1) % 4;
    const o: Vec3 = [off[k][0] + off[k1][0], off[k][1] + off[k1][1], off[k][2] + off[k1][2]];
    sc.poly([A[k], A[k1], B[k1], B[k]], m, 'side', [[0, A[k][2]], [w, A[k1][2]], [w, B[k1][2]], [0, B[k][2]]], o);
  }
  sc.poly(B, m, 'side', B.map((p) => [p[0], p[1]] as Pt), d);
}

/** Thin rod between two 3D points. */
function rod(sc: Scene, a: Vec3, b: Vec3, w: number, m: Material): void {
  strut(sc, a, b, w, m);
}

/** Horizontal cylinder; axis along x (alongX) or y. */
function hcyl(sc: Scene, alongX: boolean, a0: number, a1: number, c: number, cz: number, r: number, m: Material, endM: Material | null = m, n = 10): void {
  const L = a1 - a0;
  const P = (a: number, ang: number): Vec3 => {
    const q = c + Math.cos(ang) * r, z = cz + Math.sin(ang) * r;
    return alongX ? [a, q, z] : [q, a, z];
  };
  for (let i = 0; i < n; i++) {
    const t0 = (i / n) * TAU, t1 = ((i + 1) / n) * TAU, tm = (t0 + t1) / 2;
    if (Math.sin(tm) < -0.75) continue;
    const o: Vec3 = alongX ? [0, Math.cos(tm), Math.sin(tm)] : [Math.cos(tm), 0, Math.sin(tm)];
    const z0 = cz + Math.sin(t0) * r, z1 = cz + Math.sin(t1) * r;
    sc.poly([P(a0, t0), P(a1, t0), P(a1, t1), P(a0, t1)], m, 'side', [[0, z0], [L, z0], [L, z1], [0, z1]], o);
  }
  if (!endM) return;
  for (const [a, sg] of [[a0, -1], [a1, 1]] as [number, number][]) {
    const pts: Vec3[] = [];
    const st: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * TAU;
      pts.push(P(a, ang));
      st.push([Math.cos(ang) * r + r, cz + Math.sin(ang) * r]);
    }
    sc.poly(pts, endM, 'side', st, alongX ? [sg, 0, 0] : [0, sg, 0]);
  }
}

/** Stairs from zA to zB over a rectangle; `up` is the ascent direction (0 +x, 1 +y, 2 -x, 3 -y). */
function stairs(sc: Scene, x0: number, y0: number, x1: number, y1: number, zA: number, zB: number, n: number, up: number, m: Material): void {
  for (let k = 1; k <= n; k++) {
    const f = (k - 1) / n;
    let a0 = x0, b0 = y0, a1 = x1, b1 = y1;
    if (up === 0) a0 = x0 + (x1 - x0) * f;
    else if (up === 2) a1 = x1 - (x1 - x0) * f;
    else if (up === 1) b0 = y0 + (y1 - y0) * f;
    else b1 = y1 - (y1 - y0) * f;
    sc.box(a0, b0, zA, a1, b1, zA + ((zB - zA) * k) / n, { wall: m, top: m });
  }
}

/**
 * Surface of revolution around (cx, cy). prof = [r, z] points ordered along the outside from
 * bottom to top (closed profiles allowed, e.g. rings). Faces get st = (arc length, z).
 */
function lathe(sc: Scene, cx: number, cy: number, prof: Pt[], n: number, m: Material, rot = 0): void {
  const step = TAU / n;
  for (let j = 0; j + 1 < prof.length; j++) {
    const [r0, z0] = prof[j], [r1, z1] = prof[j + 1];
    if (r0 < 1e-4 && r1 < 1e-4) continue;
    const dr = r1 - r0, dz = z1 - z0;
    if (Math.abs(dr) < 1e-6 && Math.abs(dz) < 1e-6) continue;
    const rm = (r0 + r1) / 2;
    for (let i = 0; i < n; i++) {
      const a0 = rot + i * step, a1 = a0 + step, am = a0 + step / 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const sA = i * step * rm, sB = (i + 1) * step * rm;
      const pts: Vec3[] = [];
      const st: Pt[] = [];
      if (r0 > 1e-4) { pts.push([cx + c0 * r0, cy + s0 * r0, z0], [cx + c1 * r0, cy + s1 * r0, z0]); st.push([sA, z0], [sB, z0]); }
      else { pts.push([cx, cy, z0]); st.push([(sA + sB) / 2, z0]); }
      if (r1 > 1e-4) { pts.push([cx + c1 * r1, cy + s1 * r1, z1], [cx + c0 * r1, cy + s0 * r1, z1]); st.push([sB, z1], [sA, z1]); }
      else { pts.push([cx, cy, z1]); st.push([(sA + sB) / 2, z1]); }
      sc.poly(pts, m, 'side', st, [Math.cos(am) * dz, Math.sin(am) * dz, -dr]);
    }
  }
}

/**
 * Sweep a rectangular section along a path in a vertical plane (arches, wheel rims).
 * alongX: the plane is x-z at y = c (else y-z at x = c). path = [a, z] samples; hw = half-width
 * in the plane (perpendicular to the path), hd = half-depth across the plane.
 */
function sweep(sc: Scene, alongX: boolean, c: number, path: Pt[], hw: (i: number) => number, hd: (i: number) => number, m: Material, faceM: Material = m, closed = false): void {
  const n = path.length;
  const tan = (i: number): Pt => {
    const p = closed ? path[(i - 1 + n) % n] : path[Math.max(0, i - 1)];
    const q = closed ? path[(i + 1) % n] : path[Math.min(n - 1, i + 1)];
    const da = q[0] - p[0], dz = q[1] - p[1];
    const l = Math.hypot(da, dz) || 1;
    return [da / l, dz / l];
  };
  const P = (a: number, z: number, d: number): Vec3 => (alongX ? [a, c + d, z] : [c + d, a, z]);
  const V = (na: number, nz: number, nd: number): Vec3 => (alongX ? [na, nd, nz] : [nd, na, nz]);
  const segs = closed ? n : n - 1;
  let acc = 0;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const [ai, zi] = path[i], [aj, zj] = path[j];
    const ti = tan(i), tj = tan(j);
    const ni: Pt = [ti[1], -ti[0]], nj: Pt = [tj[1], -tj[0]];
    const wi = hw(i), wj = hw(j), di = hd(i), dj = hd(j);
    const Ai: Pt = [ai + ni[0] * wi, zi + ni[1] * wi], Bi: Pt = [ai - ni[0] * wi, zi - ni[1] * wi];
    const Aj: Pt = [aj + nj[0] * wj, zj + nj[1] * wj], Bj: Pt = [aj - nj[0] * wj, zj - nj[1] * wj];
    const nm0 = ni[0] + nj[0], nm1 = ni[1] + nj[1];
    const L = Math.hypot(aj - ai, zj - zi);
    const t0 = acc, t1 = acc + L;
    acc = t1;
    sc.poly([P(Ai[0], Ai[1], -di), P(Aj[0], Aj[1], -dj), P(Aj[0], Aj[1], dj), P(Ai[0], Ai[1], di)], m, 'side', [[-di, t0], [-dj, t1], [dj, t1], [di, t0]], V(nm0, nm1, 0));
    sc.poly([P(Bi[0], Bi[1], -di), P(Bj[0], Bj[1], -dj), P(Bj[0], Bj[1], dj), P(Bi[0], Bi[1], di)], m, 'side', [[-di, t0], [-dj, t1], [dj, t1], [di, t0]], V(-nm0, -nm1, 0));
    sc.poly([P(Ai[0], Ai[1], di), P(Aj[0], Aj[1], dj), P(Bj[0], Bj[1], dj), P(Bi[0], Bi[1], di)], faceM, 'side', [[t0, wi], [t1, wj], [t1, -wj], [t0, -wi]], V(0, 0, 1));
    sc.poly([P(Ai[0], Ai[1], -di), P(Aj[0], Aj[1], -dj), P(Bj[0], Bj[1], -dj), P(Bi[0], Bi[1], -di)], faceM, 'side', [[t0, wi], [t1, wj], [t1, -wj], [t0, -wi]], V(0, 0, -1));
  }
}

/** Gravel roof inside a parapet. */
function flatTop(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallM: Material, roofC?: RGB): void {
  sc.flat(x0, y0, x1, y1, z + 0.02, gravelRoof(roofC ?? rng.pick(PAL.flatRoof)), 'roof');
  parapet(sc, x0, y0, x1, y1, z, wallM, 0.6, 0.28);
}

/** Balustrade (a low railing with a solid cap) around a flat roof. */
function balustrade(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, c: RGB, h = 0.9): void {
  const rail: Material = (ctx, out) => {
    const t = ctx.t - z;
    if (t < 0.18 || t > h - 0.16) { set(out, c, 0.98 + grain(ctx) * 0.04); return; }
    if (fr(ctx.s / 0.45) < 0.55) { set(out, scale(c, 0.95)); return; }
    out.a = 0;
  };
  const cap = sm(c, 0.03);
  for (const [ax, ay, bx, by] of [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]] as [number, number, number, number][]) {
    wall2(sc, ax, ay, bx, by, z, z + h, rail);
    const t = 0.12;
    sc.box(Math.min(ax, bx) - t, Math.min(ay, by) - t, z + h - 0.12, Math.max(ax, bx) + t, Math.max(ay, by) + t, z + h, { wall: cap, top: cap });
  }
}

// ------------------------------------------------------------------ plants and props

/** Tree kept inside the lot. */
function tree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75): void {
  const m = Math.min(4.3, 4.3 * k) + 0.35;
  const S = sc.S;
  smallTree(sc, rng, Math.min(S - m, Math.max(m, x)), Math.min(S - m, Math.max(m, y)), k);
}

/** Round-crowned tree of a given color (maples, blossoms, terrace trees). */
function roundTree(sc: Scene, x: number, y: number, z: number, h: number, r: number, c: RGB, seed = 7): void {
  sc.cylinder(x, y, z, h - r * 1.2, Math.max(0.12, r * 0.12), sm([92, 68, 48], 0.1));
  sc.ellipsoid(x, y, z + h - r * 0.9, r, r, r * 0.9, foliage(c, seed));
}

/** Slim conifer / cypress. */
function pine(sc: Scene, rng: Rng, x: number, y: number, h: number, r: number, z = 0): void {
  const c = jitter([52, 96, 58], 0.15, rng.next());
  sc.cylinder(x, y, z, h * 0.2, Math.max(0.12, r * 0.12), sm([92, 68, 48], 0.1));
  sc.cone(x, y, z + h * 0.12, h * 0.88, r, foliage(c, 31));
}

/** Clipped cone topiary on a small pot/base. */
function topiary(sc: Scene, x: number, y: number, h: number, r: number, z = 0, c: RGB = [62, 112, 52]): void {
  sc.cylinder(x, y, z, 0.3, r * 0.5, sm([160, 150, 136]));
  sc.cone(x, y, z + 0.25, h, r, foliage(c, 5));
}

function shrub(sc: Scene, rng: Rng, x: number, y: number, r: number, c: RGB = [78, 124, 54], z = 0): void {
  sc.ellipsoid(x, y, z + r * 0.75, r, r, r * 0.8, foliage(jitter(c, 0.2, rng.next()), 3));
}

/** Clipped hedge block. */
function hedge(sc: Scene, x0: number, y0: number, x1: number, y1: number, h: number, z = 0, c: RGB = HEDGE): void {
  const m = foliage(c, 17);
  sc.box(x0, y0, z, x1, y1, z + h, { wall: m, top: foliage(scale(c, 1.08), 18) });
}

/** Flower bed: low planter with colored specks. */
function flowerBed(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z = 0, rim: RGB = [196, 186, 166]): void {
  sc.box(x0, y0, z, x1, y1, z + 0.4, { wall: sm(rim), top: flowerM(rng.pick(FLOWERS), rng.pick(FLOWERS)) });
}

/** Round flower bed. */
function flowerRound(sc: Scene, rng: Rng, x: number, y: number, r: number, z = 0): void {
  sc.cylinder(x, y, z, 0.4, r, sm([196, 186, 166]), flowerM(rng.pick(FLOWERS), rng.pick(FLOWERS)));
}

/** Park bench; `face` is the direction the sitter looks (0 +x, 1 +y, 2 -x, 3 -y). */
function bench(sc: Scene, x: number, y: number, face: number): void {
  const wood = sm([150, 108, 66], 0.1), iron = sm([50, 52, 56]);
  const alongX = face === 1 || face === 3;
  const hx = alongX ? 0.85 : 0.25, hy = alongX ? 0.25 : 0.85;
  sc.box(x - hx, y - hy, 0.38, x + hx, y + hy, 0.5, { wall: wood, top: wood });
  const bx = face === 0 ? x - hx : face === 2 ? x + hx - 0.12 : x - hx;
  const by = face === 1 ? y - hy : face === 3 ? y + hy - 0.12 : y - hy;
  if (alongX) sc.box(bx, by, 0.5, bx + 2 * hx, by + 0.12, 0.95, { wall: wood, top: wood });
  else sc.box(bx, by, 0.5, bx + 0.12, by + 2 * hy, 0.95, { wall: wood, top: wood });
  for (const s of [-1, 1]) {
    const px = alongX ? x + s * (hx - 0.15) : x, py = alongX ? y : y + s * (hy - 0.15);
    sc.box(px - 0.06, py - 0.06, 0, px + 0.06, py + 0.06, 0.38, { wall: iron });
  }
}

function lampPost(sc: Scene, x: number, y: number, h = 4.2, z = 0): void {
  const iron = sm([54, 56, 60]);
  post(sc, x, y, z, z + h, 0.14, iron);
  sc.box(x - 0.22, y - 0.22, z + h, x + 0.22, y + 0.22, z + h + 0.45, { wall: lampMat, top: iron });
}

/** Ornate double lamp standard (civic plazas). */
function lampStandard(sc: Scene, x: number, y: number, h = 4.6, z = 0): void {
  const iron = sm([40, 44, 48]);
  sc.cylinder(x, y, z, 0.5, 0.28, iron);
  post(sc, x, y, z, z + h, 0.16, iron);
  sc.box(x - 0.8, y - 0.05, z + h - 0.3, x + 0.8, y + 0.05, z + h - 0.2, { wall: iron });
  for (const dx of [-0.8, 0.8]) sc.ellipsoid(x + dx, y, z + h - 0.05, 0.22, 0.22, 0.26, lampMat);
  sc.ellipsoid(x, y, z + h + 0.25, 0.24, 0.24, 0.3, lampMat);
}

/** Flagpole with a fictional banner (bands and a disc emblem). */
function flagpole(sc: Scene, x: number, y: number, h: number, a: RGB, b: RGB, z = 0): void {
  post(sc, x, y, z, z + h, 0.13, sm([214, 214, 218]));
  sc.box(x - 0.18, y - 0.18, z + h, x + 0.18, y + 0.18, z + h + 0.3, { wall: sm(GOLD), top: sm(GOLD) });
  const z0 = z + h - 1.5, z1 = z + h - 0.15;
  const flag: Material = (ctx, out) => {
    const u = ctx.s - ctx.info.len * 0.62, w = ctx.t - (z0 + z1) / 2;
    if (Math.hypot(u, w) < 0.36) { set(out, GOLD); return; }
    set(out, Math.abs(w) < 0.22 ? b : a);
  };
  sc.box(x + 0.07, y - 0.04, z0, x + 2.3, y + 0.04, z1, { wall: flag, top: sm(a) });
}

/** Small standing figure; c = clothing color. */
function person(sc: Scene, rng: Rng, x: number, y: number, c: RGB, z = 0): void {
  sc.box(x - 0.22, y - 0.16, z, x + 0.22, y + 0.16, z + 1.45, { wall: sm(c), top: sm(c) });
  sc.ellipsoid(x, y, z + 1.62, 0.17, 0.17, 0.2, sm(rng.pick(SKIN)));
}

function crowd(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, n: number, z = 0): void {
  for (let i = 0; i < n; i++) person(sc, rng, rng.range(x0, x1), rng.range(y0, y1), rng.pick(CLOTHES), z);
}

/** Circular tiered fountain. */
function fountain(sc: Scene, cx: number, cy: number, r: number, tiers = 2, rimC: RGB = [212, 206, 194], z = 0): void {
  const rim = concrete(rimC, 1);
  sc.cylinder(cx, cy, z, 0.6, r, rim, sm(scale(rimC, 1.03)));
  sc.cylinder(cx, cy, z, 0.62, r - 0.4, rim, pool());
  sc.cylinder(cx, cy, z, 1.3, 0.38, rim);
  sc.cylinder(cx, cy, z + 1.3, 0.25, Math.min(1.5, r * 0.4), rim, pool());
  if (tiers > 1) {
    sc.cylinder(cx, cy, z + 1.55, 0.9, 0.22, rim);
    sc.cylinder(cx, cy, z + 2.45, 0.2, 0.7, rim, pool());
  }
  sc.cylinder(cx, cy, z + 0.5, tiers > 1 ? 3.4 : 2.4, 0.13, sm([226, 240, 248]), sm([244, 250, 252]));
}

/** Water jet (a thin bright column). */
function jet(sc: Scene, x: number, y: number, z: number, h: number, r = 0.12): void {
  sc.cylinder(x, y, z, h, r, sm([226, 240, 248], 0.08), sm([244, 250, 252]));
}

/** Rectangular pool with a stone rim. */
function poolRect(sc: Scene, x0: number, y0: number, x1: number, y1: number, rimC: RGB = [214, 208, 196], z = 0, rimW = 0.5, h = 0.45): void {
  const rim = sm(rimC, 0.04);
  sc.box(x0, y0, z, x1, y0 + rimW, z + h, { wall: rim, top: rim });
  sc.box(x0, y1 - rimW, z, x1, y1, z + h, { wall: rim, top: rim });
  sc.box(x0, y0 + rimW, z, x0 + rimW, y1 - rimW, z + h, { wall: rim, top: rim });
  sc.box(x1 - rimW, y0 + rimW, z, x1, y1 - rimW, z + h, { wall: rim, top: rim });
  sc.flat(x0 + rimW, y0 + rimW, x1 - rimW, y1 - rimW, z + h - 0.12, waterM([70, 140, 176]), 'roof');
}

/** Stone pier with a cap and ball finial (gates, fences). */
function pier(sc: Scene, x: number, y: number, w: number, h: number, c: RGB, lamp = false): void {
  const st = ashlar(c, 0.4, 0.7);
  sc.box(x - w / 2, y - w / 2, 0, x + w / 2, y + w / 2, h, { wall: st, top: sm(c) });
  sc.box(x - w / 2 - 0.08, y - w / 2 - 0.08, h, x + w / 2 + 0.08, y + w / 2 + 0.08, h + 0.18, { wall: sm(scale(c, 1.05)), top: sm(c) });
  if (lamp) {
    post(sc, x, y, h + 0.18, h + 0.6, 0.12, sm(DARK));
    sc.box(x - 0.22, y - 0.22, h + 0.6, x + 0.22, y + 0.22, h + 1.15, { wall: lampMat, top: sm(DARK) });
  } else sc.ellipsoid(x, y, h + 0.45, 0.26, 0.26, 0.27, sm(c));
}

/** Iron fence run with piers every ~4 m (pier at both ends). */
function ironFence(sc: Scene, ax: number, ay: number, bx: number, by: number, h: number, pierC: RGB): void {
  const L = Math.hypot(bx - ax, by - ay);
  const n = Math.max(1, Math.round(L / 4));
  wall2(sc, ax, ay, bx, by, 0, h, ironRail([36, 38, 42], 0.1, h - 0.1));
  for (let k = 0; k <= n; k++) pier(sc, ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n, 0.5, h + 0.2, pierC);
}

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

function limo(sc: Scene, x: number, y: number, dir: number, c: RGB): void {
  vehicle(sc, x, y, dir, [
    [-3.2, 3.2, -0.9, 0.9, 0.26, 0.98, sm(c, 0.03)],
    [-2.2, 1.4, -0.84, 0.84, 0.98, 1.4, tinted, sm(c)],
  ]);
}

function bus(sc: Scene, x: number, y: number, dir: number, c: RGB): void {
  const body: Material = (ctx, out) => {
    if (ctx.t < 0.6) { set(out, [40, 40, 42]); return; }
    if (ctx.t > 1.5 && ctx.t < 2.4) { set(out, fr(ctx.s / 1.2) < 0.12 ? c : [56, 68, 80]); return; }
    set(out, c, 1 + (grain(ctx) - 0.5) * 0.04);
  };
  vehicle(sc, x, y, dir, [[-5.5, 5.5, -1.25, 1.25, 0.4, 3.0, body, sm([230, 230, 226])]]);
}

// ------------------------------------------------------------------ classical parts

/** Row of columns along x at y (bases, shafts, capitals). */
function colonnade(sc: Scene, x0: number, x1: number, y: number, z0: number, z1: number, n: number, r: number, c: RGB = MARBLE): void {
  const col = sm(c, 0.03);
  const base = sm(scale(c, 0.94));
  for (let i = 0; i < n; i++) {
    const x = n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1);
    sc.cylinder(x, y, z0, 0.35, r * 1.3, base);
    sc.cylinder(x, y, z0 + 0.35, z1 - z0 - 0.7, r, col);
    sc.box(x - r * 1.35, y - r * 1.35, z1 - 0.35, x + r * 1.35, y + r * 1.35, z1, { wall: base, top: base });
  }
}

/** Ring of columns (peristyle) around (cx, cy). */
function colRing(sc: Scene, cx: number, cy: number, R: number, z0: number, z1: number, n: number, r: number, c: RGB = MARBLE): void {
  const col = sm(c, 0.03);
  const base = sm(scale(c, 0.94));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
    sc.cylinder(x, y, z0, z1 - z0 - 0.3, r, col);
    sc.cylinder(x, y, z1 - 0.3, 0.3, r * 1.3, base, base);
  }
}

/**
 * Temple front: podium slab, columns, entablature, pediment (tympanum material pedM) and steps
 * descending toward +y. Returns the entablature top.
 */
function portico(sc: Scene, x0: number, x1: number, y0: number, y1: number, zb: number, zc: number, n: number, r: number, stoneC: RGB, roofM: Material, pedM?: Material, pediment = true, stepsOut = zb * 2.2): number {
  const st = sm(stoneC, 0.04);
  if (zb > 0) sc.box(x0 - 0.5, y0, 0, x1 + 0.5, y1 + 0.3, zb, { wall: st, top: sm(scale(stoneC, 0.96)) });
  colonnade(sc, x0 + r * 1.6, x1 - r * 1.6, y1 - r * 1.6, zb, zc, n, r, mix(stoneC, MARBLE, 0.6));
  sc.box(x0, y0, zc, x1, y1, zc + 1.2, { wall: banded(st, [[zc + 0.9, zc + 1.2, sm(scale(stoneC, 1.06))], [zc + 0.35, zc + 0.45, sm(scale(stoneC, 0.9))]]), top: st });
  if (pediment) sc.gable(x0, y0, x1, y1, zc + 1.2, (x1 - x0) * 0.16, false, roofM, pedM ?? st, 0.25);
  if (zb > 0 && stepsOut > 0) stairs(sc, x0 + 0.5, y1, x1 - 0.5, y1 + stepsOut, 0, zb, Math.max(2, Math.round(zb / 0.3)), 3, sm(scale(stoneC, 0.94)));
  return zc + 1.2;
}

/** Tympanum with an abstract balance emblem (courthouses): beam, post and two pans in gold. */
function scalesPed(stone: RGB, width: number, zBase: number, h: number): Material {
  const ink = GOLD;
  return (ctx, out) => {
    const u = ctx.s - width / 2, w = ctx.t - zBase;
    const k = h / 3;
    const lw = Math.max(0.16 * k, 0.32 / ctx.res);
    const disc = Math.hypot(u, (w - h * 0.42) * 1.1) < h * 0.4;
    let on = false;
    if (Math.abs(u) < lw && w > h * 0.12 && w < h * 0.78) on = true;
    if (Math.abs(w - h * 0.66) < lw * 0.8 && Math.abs(u) < h * 0.62) on = true;
    if (Math.abs(w - h * 0.14) < lw && Math.abs(u) < h * 0.22) on = true;
    for (const sg of [-1, 1]) {
      const pu = u - sg * h * 0.55;
      if (Math.abs(pu) < lw * 0.6 && w < h * 0.66 && w > h * 0.4) on = true;
      if (w < h * 0.42 && w > h * 0.22 && Math.hypot(pu * 0.9, w - h * 0.42) < h * 0.2) on = true;
    }
    if (on) { set(out, ink, 0.95 + grain(ctx) * 0.1); return; }
    set(out, disc ? scale(stone, 0.86) : stone, 0.97 + grain(ctx) * 0.05);
  };
}

/** Tympanum with a round clock (town halls). */
function clockPed(stone: RGB, width: number, zBase: number, h: number, seed: number): Material {
  const bg = sm(stone, 0.04);
  const r = h * 0.36;
  const cz = zBase + h * 0.42;
  const dial = clockMat(bg, cz - r, cz + r, seed);
  return (ctx, out) => {
    const u = ctx.s - width / 2;
    if (Math.abs(u) < r + 0.1) {
      const fake = { ...ctx, s: u + r, info: { ...ctx.info, len: 2 * r } };
      dial(fake, out);
      return;
    }
    bg(ctx, out);
  };
}

/** Stylized standing statue figure (bronze) with one arm raised; facing +y. */
function figure(sc: Scene, x: number, y: number, z: number, hgt: number, m: Material): void {
  const k = hgt / 2.6;
  // Coat/legs as a tapering lathe, torso, head, arms.
  lathe(sc, x, y, [[0.42 * k, z], [0.36 * k, z + 1.2 * k], [0.34 * k, z + 1.3 * k]], 8, m);
  sc.box(x - 0.36 * k, y - 0.22 * k, z + 1.25 * k, x + 0.36 * k, y + 0.22 * k, z + 2.05 * k, { wall: m, top: m });
  sc.ellipsoid(x, y, z + 2.3 * k, 0.2 * k, 0.21 * k, 0.25 * k, m);
  rod(sc, [x - 0.36 * k, y, z + 1.95 * k], [x - 0.48 * k, y + 0.12 * k, z + 1.2 * k], 0.16 * k, m);
  rod(sc, [x + 0.36 * k, y, z + 1.95 * k], [x + 0.62 * k, y + 0.38 * k, z + 2.75 * k], 0.16 * k, m);
  sc.cylinder(x + 0.66 * k, y + 0.42 * k, z + 2.75 * k, 0.22 * k, 0.2 * k, m, m);
}

/** Equestrian statue facing +y (k scales the group). */
function equestrian(sc: Scene, x0: number, y0: number, z0: number, m: Material, k = 1): void {
  const P = (dx: number, dy: number, dz: number): Vec3 => [x0 + dx * k, y0 + dy * k, z0 + dz * k];
  const E = (dx: number, dy: number, dz: number, rx: number, ry: number, rz: number): void => { const p = P(dx, dy, dz); sc.ellipsoid(p[0], p[1], p[2], rx * k, ry * k, rz * k, m); };
  const R = (a: Vec3, b: Vec3, w: number): void => rod(sc, P(a[0], a[1], a[2]), P(b[0], b[1], b[2]), w * k, m);
  const x = 0, y = 0, z = 0;
  E(x, y, z + 1.45, 0.42, 1.0, 0.48);
  for (const [dx, dy, lift] of [[-0.24, 0.62, 0.35], [0.24, 0.66, 0], [-0.24, -0.62, 0], [0.24, -0.6, 0]] as [number, number, number][]) {
    R([x + dx, y + dy, z + 1.3], [x + dx, y + dy + lift * 0.6, z + lift], 0.15);
  }
  R([x, y + 0.75, z + 1.6], [x, y + 1.15, z + 2.3], 0.28);
  E(x, y + 1.32, z + 2.3, 0.16, 0.36, 0.17);
  R([x, y - 0.95, z + 1.6], [x, y - 1.25, z + 0.9], 0.14);
  // Rider.
  const a = P(-0.25, -0.2, 1.85), b = P(0.25, 0.15, 2.6);
  sc.box(a[0], a[1], a[2], b[0], b[1], b[2], { wall: m, top: m });
  E(x, y, z + 2.82, 0.16, 0.17, 0.2);
  R([x + 0.25, y, z + 2.5], [x + 0.45, y + 0.4, z + 3.2], 0.13);
  for (const sg of [-1, 1]) R([x + sg * 0.27, y, z + 1.95], [x + sg * 0.32, y + 0.25, z + 1.35], 0.13);
}

// ======================================================================= MAYOR'S RESIDENCE

function mayorHouse(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const slate = shingles(rng.pick([[70, 74, 84], [84, 80, 76], [62, 70, 80]] as RGB[]));
  const trimC: RGB = [244, 242, 234];
  const trim = sm(trimC, 0.03);
  const gravel: RGB = [210, 198, 172];
  const pierC: RGB = [214, 206, 190];
  if (v === 0) {
    // Georgian manor: brick main block, two-storey portico, wings, circular drive and gate.
    const brickC: RGB = rng.pick([[168, 72, 54], [150, 66, 50], [176, 92, 66]] as RGB[]);
    const cx = 16, dcy = 23.6;
    sc.ground(0, 0, S, S, layered(grassM(rng, [96, 150, 62]), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inEll(cx, dcy, 2.1, 1.5), m: paving([214, 208, 196], 0.6) },
      { p: anyOf(inRect(14.3, 26.5, 17.7, S - 1.6), onRing(cx, dcy, 4.6, 3.7, 2.6), inRect(10.8, 18.8, 21.2, 20.6)), m: gravelM(gravel) },
      { p: onPath([[3.2, 18], [3.2, 3.2], [28.8, 3.2], [28.8, 18]], 1.1), m: pathM },
    ]));
    const h = 0.7 + 2 * 3.6 + 0.4;
    const wallM = banded(windows(brick(brickC), standardWindows(rng, 2, {
      floorH: 3.6, z0: 0.7, bay: 2.6, winW: 1.2, winH: 2.0, glass: [64, 88, 110], frame: trimC, door: [40, 52, 44], shutters: [44, 70, 52],
    })), [[0, 0.7, sm(pierC)], [h - 0.45, h, trim], [4.2, 4.42, trim]]);
    sc.box(8, 5, 0, 24, 15.5, h, { wall: wallM });
    sc.box(7.8, 4.8, h - 0.3, 24.2, 15.7, h, { wall: trim });
    sc.hip(8, 5, 24, 15.5, h, 3.8, slate, 0.5);
    // Dormers and chimneys.
    for (const x of [11.2, 20.8]) {
      const dm = windows(sm(trimC), { floorH: 1.8, floors: 1, z0: h + 0.2, bay: 1.6, winW: 0.8, winH: 1.0, sill: 0.3, glass: [64, 88, 110], frame: trimC, lit: 0.5 });
      sc.box(x - 0.85, 13.2, h, x + 0.85, 15.2, h + 1.9, { wall: dm });
      sc.gable(x - 0.85, 13.2, x + 0.85, 15.2, h + 1.9, 0.8, false, slate, sm(trimC), 0.15);
    }
    for (const x of [9.6, 22.4]) {
      sc.box(x - 0.7, 8.8, h, x + 0.7, 11.6, h + 5.2, { wall: brick(brickC), top: sm([60, 56, 52]) });
      sc.box(x - 0.85, 8.65, h + 4.9, x + 0.85, 11.75, h + 5.25, { wall: trim });
    }
    // Wings with balustraded flat roofs.
    for (const [x0, x1] of [[3.4, 8], [24, 28.6]]) {
      const wm = banded(windows(brick(brickC), standardWindows(rng, 1, { floorH: 4.0, z0: 0.7, bay: 2.4, winW: 1.2, winH: 2.2, glass: [64, 88, 110], frame: trimC, shutters: [44, 70, 52] })), [[0, 0.7, sm(pierC)], [4.5, 5.0, trim]]);
      sc.box(x0, 6.5, 0, x1, 14, 5.0, { wall: wm });
      sc.flat(x0, 6.5, x1, 14, 5.0, gravelRoof([140, 136, 130]), 'roof');
      balustrade(sc, x0 + 0.15, 6.65, x1 - 0.15, 13.85, 5.0, trimC, 0.8);
    }
    // Portico with pediment and steps.
    portico(sc, 12.4, 19.6, 15.5, 18.4, 0.7, h - 1.3, 4, 0.36, trimC, slate, undefined, true, 1.4);
    sc.box(15.3, 15.45, 0.7, 16.7, 15.6, 3.2, { wall: sm([40, 52, 44]) });
    // Fountain in the drive loop, gate and front fence.
    fountain(sc, cx, dcy, 1.7, 2, [222, 216, 204]);
    ironFence(sc, 0.6, S - 2.2, 13.4, S - 2.2, 1.5, pierC);
    ironFence(sc, 18.6, S - 2.2, 31.4, S - 2.2, 1.5, pierC);
    pier(sc, 13.6, S - 2.2, 0.9, 2.4, pierC, true);
    pier(sc, 18.4, S - 2.2, 0.9, 2.4, pierC, true);
    const gate = ironRail([36, 38, 42], 0.05, 1.9);
    wall2(sc, 14.05, S - 2.2, 14.6, S - 4.1, 0, 2.0, gate);
    wall2(sc, 17.95, S - 2.2, 17.4, S - 4.1, 0, 2.0, gate);
    limo(sc, 20.5, 23.6, 3, [26, 26, 30]);
    // Gardens.
    for (const x of [9.2, 22.8]) flowerBed(sc, rng, x - 2.6, 15.9, x + 2.6, 17.1);
    for (const x of [11.8, 20.2]) topiary(sc, x, 19.4, 1.8, 0.55);
    for (const [x, y] of [[4.2, 22.5], [27.8, 22.5], [7.6, 27.5], [24.4, 27.5]] as Pt[]) topiary(sc, x, y, 2.2, 0.7);
    hedge(sc, 0.6, 5, 1.4, 28.5, 1.2);
    hedge(sc, 30.6, 5, 31.4, 28.5, 1.2);
    tree(sc, rng, 3.8, 3.8, 0.7); tree(sc, rng, 28.2, 3.8, 0.7);
    tree(sc, rng, 4.8, 17.2, 0.6); tree(sc, rng, 27.2, 17.2, 0.6);
    bench(sc, 3.2, 10.5, 0); bench(sc, 28.8, 10.5, 2);
  } else {
    // White mansion with a full-width two-storey veranda, cupola, parterre garden and carriage house.
    const wallC: RGB = [242, 240, 232];
    sc.ground(0, 0, S, S, layered(grassM(rng, [100, 154, 64]), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inRect(25.6, 3, 30.2, S - 1.6), m: gravelM(gravel) },
      { p: anyOf(onRing(13, 25.4, 3.6, 3.0, 1.1), inRect(12.4, 19.5, 13.6, S - 1.6), inRect(3, 24.9, 23, 25.9)), m: gravelM(gravel) },
      { p: inRect(3, 19.5, 23.5, 21), m: gravelM(gravel) },
    ]));
    const fh = 3.8, h = 0.8 + 2 * fh + 0.4;
    const wm = banded(windows(stucco(wallC), standardWindows(rng, 2, {
      floorH: fh, z0: 0.8, bay: 2.5, winW: 1.15, winH: 2.3, glass: [64, 88, 110], frame: [250, 250, 246], door: [30, 32, 36], shutters: [40, 80, 60],
    })), [[0, 0.8, sm([200, 196, 188])]]);
    sc.box(4, 4.5, 0, 24, 15.5, h, { wall: wm });
    sc.box(3.8, 4.3, h - 0.5, 24.2, 19.4, h, { wall: trim, top: trim });
    sc.hip(3.8, 4.3, 24.2, 19.4, h, 4.2, slate, 0.5);
    // Veranda: floor, gallery deck with railing, columns.
    sc.box(3.8, 15.5, 0, 24.2, 19.4, 0.8, { wall: sm([210, 206, 198]), top: paving([200, 190, 176], 0.8) });
    sc.box(4, 15.5, 0.8 + fh - 0.3, 24, 18.6, 0.8 + fh, { wall: trim, top: sm([170, 140, 110]) });
    wall2(sc, 4.2, 18.5, 23.8, 18.5, 0.8 + fh, 0.8 + fh + 1.0, railM(trimC, 0.8 + fh, 1.0, 0.4));
    colonnade(sc, 4.5, 23.5, 18.9, 0.8, h - 0.5, 8, 0.3, trimC);
    stairs(sc, 10.6, 19.4, 15.4, 20.8, 0, 0.8, 3, 3, sm([214, 210, 202]));
    // Cupola / belvedere.
    const bz = h + 3.2;
    sc.box(12.4, 9.2, h + 1.5, 15.6, 12.4, bz + 1.8, { wall: windows(sm(trimC), { floorH: 2, floors: 1, z0: bz - 0.2, bay: 1.0, winW: 0.6, winH: 1.4, sill: 0.2, glass: [64, 88, 110], frame: trimC, lit: 0.6 }) });
    pyramidRoof(sc, 12.1, 8.9, 15.9, 12.7, bz + 1.8, 1.4, metalRoof([70, 110, 90]));
    post(sc, 14, 10.8, bz + 3.2, bz + 4.2, 0.12, sm(GOLD));
    for (const x of [6.2, 21.8]) {
      sc.box(x - 0.6, 6.5, h, x + 0.6, 8.5, h + 4.6, { wall: brick([164, 82, 62]), top: sm([60, 56, 52]) });
    }
    // Carriage house on the drive.
    const ch = withDoorM(stucco(wallC), [76, 60, 44], 2.6, 2.6);
    sc.box(25.3, 3, 0, 30.6, 9.5, 4.2, { wall: ch, left: sm(wallC), back: sm(wallC) });
    sc.gable(25.3, 3, 30.6, 9.5, 4.2, 2.2, false, slate, stucco(wallC), 0.35);
    carAt(sc, rng, 27.9, 13, 1, [40, 40, 46]);
    // Parterre garden with fountain.
    fountain(sc, 13, 25.4, 1.7, 2);
    for (const [x0, y0, x1, y1] of [[3.4, 21.6, 9.2, 24.4], [16.8, 21.6, 22.6, 24.4], [3.4, 26.4, 9.2, 29.2], [16.8, 26.4, 22.6, 29.2]] as [number, number, number, number][]) {
      hedge(sc, x0, y0, x1, y0 + 0.5, 0.6);
      hedge(sc, x0, y1 - 0.5, x1, y1, 0.6);
      hedge(sc, x0, y0 + 0.5, x0 + 0.5, y1 - 0.5, 0.6);
      hedge(sc, x1 - 0.5, y0 + 0.5, x1, y1 - 0.5, 0.6);
      flowerBed(sc, rng, x0 + 0.9, y0 + 0.9, x1 - 0.9, y1 - 0.9);
    }
    for (const [x, y] of [[10.2, 21.2], [15.8, 21.2], [10.2, 29.6], [15.8, 29.6]] as Pt[]) topiary(sc, x, y, 1.6, 0.5);
    pier(sc, 25.2, S - 2, 0.8, 2.2, pierC, true);
    pier(sc, 30.6, S - 2, 0.8, 2.2, pierC, true);
    pier(sc, 12, S - 2, 0.7, 1.8, pierC);
    pier(sc, 14, S - 2, 0.7, 1.8, pierC);
    const picket = ironRail([244, 244, 240], 0, 1.1);
    wall2(sc, 0.6, S - 2, 11.6, S - 2, 0, 1.1, picket);
    wall2(sc, 14.4, S - 2, 24.8, S - 2, 0, 1.1, picket);
    hedge(sc, 0.6, 2, 1.4, 29, 1.3);
    hedge(sc, 30.8, 10.5, 31.5, 29, 1.3);
    tree(sc, rng, 3.5, 2.8, 0.75); tree(sc, rng, 20, 2.6, 0.6);
    pine(sc, rng, 29.4, 3.6, 7, 1.6);
    shrub(sc, rng, 3.2, 17.2, 1.0); shrub(sc, rng, 24.6, 17.6, 0.9);
  }
}

/** Garage/carriage door centered on front walls. */
function withDoorM(base: Material, c: RGB, w: number, hgt: number): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'front' && ctx.t < hgt && Math.abs(ctx.s - ctx.info.len / 2) < w / 2) {
      set(out, c, fr(ctx.t / 0.4) < 0.14 ? 0.82 : fr(ctx.s / 0.65) < 0.1 ? 0.9 : 1);
      return;
    }
    base(ctx, out);
  };
}

// ======================================================================= TOWN HALL

/** Arched/flat entrance door centered on front walls. */
function doorM(base: Material, w: number, hgt: number, c: RGB = [70, 48, 36], frame: RGB = WHITE, arch = true): Material {
  return (ctx, out) => {
    if (ctx.info.side === 'front') {
      const u = Math.abs(ctx.s - ctx.info.len / 2);
      const spring = arch ? hgt - w / 2 : hgt;
      const inDoor = (e: number): boolean => u < w / 2 + e && ctx.t < (arch ? spring : hgt + e) || (arch && ctx.t >= spring && Math.hypot(u, ctx.t - spring) < w / 2 + e);
      if (inDoor(0)) {
        if (arch && ctx.t > spring - 0.1) { set(out, GLASS, 1.1); glow(out, WARM, 0.8); return; }
        set(out, c, u < 0.06 ? 0.75 : fr(ctx.t / 0.9) < 0.1 ? 0.85 : 1);
        return;
      }
      if (inDoor(0.22)) { set(out, frame); return; }
    }
    base(ctx, out);
  };
}

/** Art-deco vertical window strips with dark spandrels between floors. */
function decoM(base: Material, glass: RGB, spandrel: RGB, bay: number, w: number, z0: number, z1: number, floorH: number, lit = 0.5): Material {
  return (ctx, out) => {
    const len = ctx.info.len;
    if (ctx.t < z0 || ctx.t > z1 || len < bay) { base(ctx, out); return; }
    const nb = Math.max(1, Math.floor((len - 1) / bay));
    const m = (len - nb * bay) / 2;
    const bi = Math.floor((ctx.s - m) / bay);
    if (bi < 0 || bi >= nb) { base(ctx, out); return; }
    const ls = Math.abs(ctx.s - m - (bi + 0.5) * bay);
    if (ls > w / 2) { base(ctx, out); return; }
    const f = Math.floor((ctx.t - z0) / floorH), tf = (ctx.t - z0) - f * floorH;
    if (tf < floorH * 0.28) { set(out, spandrel, 0.95 + grain(ctx) * 0.08); return; }
    const h = h01(f, bi, ctx.info.seed + 5);
    set(out, glass, 0.84 + (tf / floorH) * 0.25 + (h - 0.5) * 0.12);
    if (h < lit) glow(out, WARM, 0.7);
  };
}

function townHall(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const glassC: RGB = [62, 86, 108];
  if (v === 0) {
    const brickC: RGB = rng.pick([[166, 70, 52], [152, 64, 48], [174, 88, 62]] as RGB[]);
    const stoneC = LIME;
    const fcy = 36.5;
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inEll(24, fcy, 9.5, 9.5), m: ringPave([216, 208, 192], [200, 188, 170], 24, fcy, 1.3) },
      { p: inRect(5, 25, 43, S - 2), m: gridPave([212, 204, 190], [204, 196, 182], 2.4, 1.2) },
      { p: inRect(3, 22, 45, 25), m: paving([206, 200, 188], 1) },
      { p: onPath([[2.5, 23], [2.5, 3.5], [45.5, 3.5], [45.5, 23]], 1.2), m: pathM },
    ]));
    const fl = 4.2, z0 = 0.9, h = z0 + 2 * fl + 0.6;
    const wallM = banded(tallWindows(tallWindows(brick(brickC), {
      z0: z0 + 0.9, z1: z0 + fl - 0.5, bay: 3, w: 1.3, glass: glassC, frame: WHITE, arch: 'flat',
    }), { z0: z0 + fl + 0.7, z1: z0 + 2 * fl - 0.4, bay: 3, w: 1.3, glass: glassC, frame: WHITE, arch: 'round' }), [
      [0, z0, rustic(stoneC)], [z0 + fl - 0.15, z0 + fl + 0.15, sm(stoneC)], [h - 0.6, h, sm(stoneC)],
    ]);
    sc.box(7, 6, 0, 41, 22, h, { wall: wallM });
    sc.box(6.8, 5.8, h - 0.35, 41.2, 22.2, h, { wall: sm(stoneC) });
    sc.hip(7, 6, 41, 22, h, 4.6, shingles(SLATE), 0.5);
    // Projecting stone pavilion: giant columns, pediment, arched door, steps.
    const pav = doorM(tallWindows(ashlar(stoneC), { z0: z0 + fl + 0.7, z1: z0 + 2 * fl - 0.4, bay: 3, w: 1.3, glass: glassC, frame: WHITE, arch: 'round' }), 2.2, 4.4);
    sc.box(18, 21.5, 0, 30, 24.5, h + 0.9, { wall: pav, top: sm(stoneC) });
    sc.gable(18, 21.5, 30, 24.5, h + 0.9, 2.4, false, shingles(SLATE), clockPed(stoneC, 12, h + 0.9, 2.4, rng.int(0, 999)), 0.35);
    colonnade(sc, 18.8, 29.2, 25.1, z0, h + 0.5, 4, 0.42, MARBLE);
    sc.box(18, 24.5, h + 0.2, 30, 25.7, h + 0.9, { wall: sm(stoneC), top: sm(stoneC) });
    stairs(sc, 17, 25.7, 31, 28, 0, z0, 3, 3, sm([214, 208, 196]));
    sc.box(17, 24.5, 0, 31, 25.7, z0, { wall: sm([214, 208, 196]), top: sm([214, 208, 196]) });
    // Clock tower: brick shaft, clock stage, belfry, octagonal cupola and spire.
    const tx = 24, ty = 13;
    const zc0 = h + 4.5, zc1 = zc0 + 6.2, zb1 = zc1 + 4.6;
    sc.box(tx - 3, ty - 3, h - 1, tx + 3, ty + 3, zc0, { wall: banded(brick(brickC), [[zc0 - 0.5, zc0, sm(stoneC)]]) });
    sc.box(tx - 3.3, ty - 3.3, zc0, tx + 3.3, ty + 3.3, zc1, { wall: clockMat(ashlar(stoneC, 0.5, 1.1), zc0, zc1, rng.int(0, 999)) });
    sc.box(tx - 3, ty - 3, zc1, tx + 3, ty + 3, zb1, { wall: tallWindows(ashlar(stoneC, 0.5, 1.1), { z0: zc1 + 0.6, z1: zb1 - 0.5, bay: 2.4, w: 1.3, glass: [38, 34, 32], frame: stoneC, arch: 'round', lit: 0, margin: 0.4 }) });
    sc.box(tx - 3.4, ty - 3.4, zb1, tx + 3.4, ty + 3.4, zb1 + 0.5, { wall: sm(stoneC), top: sm(stoneC) });
    balustrade(sc, tx - 3.2, ty - 3.2, tx + 3.2, ty + 3.2, zb1 + 0.5, stoneC, 0.8);
    prism(sc, ngon(tx, ty, 2.3, 8), zb1 + 0.5, zb1 + 3.2, tallWindows(sm(WHITE), { z0: zb1 + 1.1, z1: zb1 + 2.8, bay: 1.7, w: 0.8, glass: glassC, frame: WHITE, arch: 'round', margin: 0.2 }), sm(WHITE));
    sc.ellipsoid(tx, ty, zb1 + 3.2, 2.35, 2.35, 2.5, domeM(COPPER, 8));
    sc.cylinder(tx, ty, zb1 + 5.4, 1.2, 0.6, sm(WHITE), sm(COPPER));
    sc.cone(tx, ty, zb1 + 6.6, 3.2, 0.62, sm(COPPER));
    sc.ellipsoid(tx, ty, zb1 + 9.9, 0.22, 0.22, 0.22, sm(GOLD));
    post(sc, tx, ty, zb1 + 9.9, zb1 + 11.2, 0.08, sm(GOLD));
    // Plaza: fountain, flags, benches, lamps, planters.
    fountain(sc, 24, fcy, 3.0, 2);
    for (const [x, y, f] of [[24, fcy - 5, 1], [24, fcy + 5, 3], [18.6, fcy, 0], [29.4, fcy, 2]] as [number, number, number][]) bench(sc, x, y, f);
    flagpole(sc, 13.5, 27, 10, rng.pick(FLAG_COLS), WHITE);
    flagpole(sc, 32.5, 27, 10, rng.pick(FLAG_COLS), GOLD);
    for (const [x, y] of [[9, 28.5], [39, 28.5], [9, 42.5], [39, 42.5]] as Pt[]) {
      sc.box(x - 1.3, y - 1.3, 0, x + 1.3, y + 1.3, 0.6, { wall: sm([196, 190, 178]), top: sm([92, 70, 50]) });
      tree(sc, rng, x, y, 0.55);
    }
    for (const [x, y] of [[16, 32], [32, 32], [16, 42], [32, 42]] as Pt[]) lampStandard(sc, x, y);
    flowerBed(sc, rng, 8, 22.5, 16.5, 23.6);
    flowerBed(sc, rng, 31.5, 22.5, 40, 23.6);
    crowd(sc, rng, 12, 30, 36, 44, 7);
    tree(sc, rng, 4, 4, 0.7); tree(sc, rng, 44, 4, 0.7);
    tree(sc, rng, 3.5, 14, 0.6); tree(sc, rng, 44.5, 14, 0.6);
  } else {
    // Limestone civic block with an Art-deco clock tower and a reflecting pool.
    const stoneC: RGB = rng.pick([[222, 212, 190], [214, 206, 192], [226, 216, 196]] as RGB[]);
    const st = ashlar(stoneC, 0.7, 1.6);
    const span: RGB = [96, 102, 96];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(4, 21, 44, S - 2), m: gridPave([214, 206, 192], [198, 188, 172], 2, 1) },
      { p: onPath([[2.2, 22], [2.2, 3.2], [45.8, 3.2], [45.8, 22]], 1.1), m: pathM },
    ]));
    const h = 13;
    const wing = banded(decoM(st, glassC, span, 2.6, 1.3, 1.2, h - 1.2, 3.6), [[0, 1.2, sm(scale(stoneC, 0.8))], [h - 0.5, h, sm(scale(stoneC, 1.05))]]);
    sc.box(4, 6, 0, 44, 20, h, { wall: wing });
    flatTop(sc, rng, 4, 6, 44, 20, h, sm(scale(stoneC, 1.04)));
    for (const [x0, x1] of [[4, 9], [39, 44]]) {
      sc.box(x0, 5.5, 0, x1, 20.5, h + 1.6, { wall: wing });
      flatTop(sc, rng, x0, 5.5, x1, 20.5, h + 1.6, sm(scale(stoneC, 1.04)));
    }
    // Tower with setbacks, clock faces and a stepped crown.
    const tw = decoM(st, glassC, span, 2.2, 1.0, 1.5, 33, 3.6, 0.6);
    sc.box(19, 7, 0, 29, 19, 26, { wall: tw });
    sc.flat(19, 7, 29, 19, 26, sm(scale(stoneC, 0.95)), 'roof');
    sc.box(20.5, 9.5, 26, 27.5, 16.5, 34, { wall: tw });
    sc.flat(20, 9, 28, 17, 34, sm(scale(stoneC, 0.95)), 'roof');
    sc.box(21, 10, 34, 27, 16, 40, { wall: clockMat(st, 34, 40, rng.int(0, 999), GOLD) });
    sc.box(20.7, 9.7, 40, 27.3, 16.3, 40.6, { wall: sm(GOLD), top: sm(stoneC) });
    sc.box(21.8, 10.8, 40.6, 26.2, 15.2, 43, { wall: decoM(st, glassC, span, 1.4, 0.5, 40.8, 42.6, 1.8, 0.8) });
    sc.box(22.7, 11.7, 43, 25.3, 14.3, 45, { wall: sm(stoneC), top: sm(stoneC) });
    sc.cone(24, 13, 45, 4, 0.9, sm(GOLD));
    post(sc, 24, 13, 48, 51, 0.2, sm([200, 200, 204]));
    sc.ellipsoid(24, 13, 51.2, 0.25, 0.25, 0.25, redLight);
    // Entrance canopy on square pillars, doors, steps.
    const ent = doorM(st, 3, 4.6, [50, 46, 40], GOLD, false);
    sc.box(19, 19, 0, 29, 20.2, 9, { wall: ent });
    sc.box(17, 20, 9.2, 31, 24, 10.2, { wall: sm(scale(stoneC, 1.05)), top: sm(scale(stoneC, 0.92)) });
    sc.box(17, 23.2, 9.2, 31, 24.05, 10.2, { wall: sm(scale(stoneC, 1.05)), front: signMat(scale(stoneC, 1.05), [150, 120, 50], rng.int(0, 9999), 9.3, 10.1, false) });
    for (let i = 0; i < 6; i++) post(sc, 17.6 + i * 2.56, 23.3, 0.6, 9.2, 0.7, sm(scale(stoneC, 1.03)));
    stairs(sc, 16.5, 24, 31.5, 26.4, 0, 0.6, 2, 3, sm([210, 204, 192]));
    sc.box(16.5, 20, 0, 31.5, 24, 0.6, { wall: sm([210, 204, 192]), top: sm([210, 204, 192]) });
    // Reflecting pool with jets, flags, benches.
    poolRect(sc, 15, 29, 33, 38, [206, 200, 188]);
    for (let i = 0; i < 5; i++) jet(sc, 17.5 + i * 3.25, 33.5, 0.3, 1.6 + (i % 2) * 0.8, 0.1);
    for (let i = 0; i < 5; i++) flagpole(sc, 13 + i * 5, 41.5, 9, FLAG_COLS[(i + v) % FLAG_COLS.length], WHITE);
    for (const [x, y, f] of [[11.5, 33.5, 0], [36.5, 33.5, 2]] as [number, number, number][]) bench(sc, x, y, f);
    for (const [x, y] of [[13, 27], [35, 27], [13, 44], [35, 44]] as Pt[]) lampStandard(sc, x, y, 4.2);
    for (const x of [7, 41]) { for (const y of [25, 31, 37, 43]) pine(sc, rng, x, y, 6.5, 1.4); }
    crowd(sc, rng, 14, 25, 34, 28.5, 5);
    tree(sc, rng, 4, 3.5, 0.6); tree(sc, rng, 44, 3.5, 0.6);
  }
}

// ======================================================================= STATUE

function statuePlaza(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const c = S / 2;
  const gran: RGB = rng.pick([[176, 170, 164], [196, 188, 176], [150, 146, 144]] as RGB[]);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inEll(c, c, 7.4, 7.4), m: ringPave([214, 206, 190], [196, 184, 166], c, c, 1.1) },
    { p: inRect(6.6, c, 9.4, S), m: paving([210, 202, 186], 0.9) },
  ]));
  const bz = bronzeM();
  flowerRound(sc, rng, c, c, v === 0 ? 2.9 : 3.0);
  if (v === 0) {
    sc.box(c - 2.1, c - 2.1, 0, c + 2.1, c + 2.1, 0.75, { wall: sm(scale(gran, 0.95)), top: sm(gran) });
    sc.box(c - 1.55, c - 1.55, 0.75, c + 1.55, c + 1.55, 1.1, { wall: sm(gran), top: sm(gran) });
    const plaque: Material = (ctx, out) => {
      const u = Math.abs(ctx.s - ctx.info.len / 2), w = ctx.t - 2.0;
      if (ctx.info.side === 'front' && u < 0.75 && Math.abs(w) < 0.42) { signMat(scale(BRONZE, 0.8), [210, 200, 150], 77, 1.58, 2.42, false)({ ...ctx, s: ctx.s - ctx.info.len / 2 + 0.75, info: { ...ctx.info, len: 1.5 } }, out); return; }
      set(out, gran, 0.97 + grain(ctx) * 0.05);
    };
    sc.box(c - 1.1, c - 1.1, 1.1, c + 1.1, c + 1.1, 3.0, { wall: plaque });
    sc.box(c - 1.3, c - 1.3, 3.0, c + 1.3, c + 1.3, 3.3, { wall: sm(scale(gran, 1.05)), top: sm(gran) });
    figure(sc, c, c, 3.3, 3.5, bz);
  } else {
    sc.cylinder(c, c, 0, 0.4, 2.3, sm(scale(gran, 0.95)), sm(gran));
    sc.cylinder(c, c, 0.4, 0.4, 1.95, sm(gran), sm(gran));
    sc.box(c - 0.95, c - 1.85, 0.8, c + 0.95, c + 1.85, 2.7, { wall: sm(gran), top: sm(gran) });
    sc.box(c - 1.1, c - 2.0, 2.7, c + 1.1, c + 2.0, 2.95, { wall: sm(scale(gran, 1.05)), top: sm(gran) });
    equestrian(sc, c, c, 2.95, bz, 1.3);
  }
  for (const [x, y, f] of [[4.4, 3.4, 1], [11.6, 3.4, 1], [3.4, 11.6, 0], [12.6, 11.6, 2]] as [number, number, number][]) bench(sc, x, y, f);
  for (const [x, y] of [[c, 1.6], [1.6, c], [S - 1.6, c]] as Pt[]) lampPost(sc, x, y, 3.4);
  for (const [x, y] of [[1.3, 1.3], [14.7, 1.3], [1.3, 14.7], [14.7, 14.7]] as Pt[]) shrub(sc, rng, x, y, 0.85);
  person(sc, rng, c + 1.6, c + 4.6, rng.pick(CLOTHES));
}

// ======================================================================= COURTHOUSE

function courthouse(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const glassC: RGB = [60, 84, 104];
  if (v === 0) {
    const stoneC = rng.pick([LIME, [232, 226, 212], [218, 210, 194]] as RGB[]);
    const roofM = metalRoof([150, 150, 146]);
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: inRect(4, 28, 28, S - 1.6), m: paving([212, 206, 194], 1.2) },
    ]));
    sc.box(4, 3, 0, 28, 20, 1.6, { wall: rustic(GRANITE, 0.5), top: sm(scale(stoneC, 0.95)) });
    const cella = tallWindows(ashlar(stoneC), { z0: 3.2, z1: 9.4, bay: 3.2, w: 1.3, glass: glassC, frame: [236, 232, 220], arch: 'flat' });
    sc.box(5.2, 4, 1.6, 26.8, 19.2, 11.2, { wall: doorM(cella, 2.4, 5.4, [60, 44, 34], GOLD, false) });
    sc.box(5, 3.8, 11.2, 27, 19.4, 12.4, { wall: banded(sm(stoneC, 0.04), [[11.55, 11.65, sm(scale(stoneC, 0.88))], [12.1, 12.4, sm(scale(stoneC, 1.05))]]), top: sm(stoneC) });
    sc.gable(5, 3.8, 27, 19.2, 12.4, 2.9, false, roofM, scalesPed(stoneC, 22, 12.4, 2.9), 0.3);
    portico(sc, 6, 26, 19.2, 24.6, 1.6, 11.2, 6, 0.55, stoneC, roofM, scalesPed(stoneC, 20, 12.4, 3.2), true, 0);
    stairs(sc, 4.6, 24.9, 27.4, 28.4, 0, 1.6, 5, 3, sm(scale(stoneC, 0.94)));
    for (const x of [3.6, 28.4]) {
      sc.box(x - 0.9, 24.6, 0, x + 0.9, 28.4, 1.8, { wall: sm(GRANITE), top: sm(scale(GRANITE, 1.08)) });
      lampStandard(sc, x, 27.2, 3.2, 1.8);
    }
    flagpole(sc, 1.6, 30, 9, rng.pick(FLAG_COLS), WHITE);
    flagpole(sc, 27.4, 30, 9, rng.pick(FLAG_COLS), WHITE);
    hedge(sc, 2.6, 3, 3.6, 22.5, 1.1);
    hedge(sc, 28.4, 3, 29.4, 22.5, 1.1);
    tree(sc, rng, 1.5, 4, 0.5); tree(sc, rng, 30.5, 4, 0.5);
    tree(sc, rng, 1.5, 14, 0.5); tree(sc, rng, 30.5, 14, 0.5);
    bench(sc, 8, 29.6, 3); bench(sc, 24, 29.6, 3);
    crowd(sc, rng, 9, 28.6, 23, 29.6, 3);
  } else {
    // Red-brick county courthouse on a square: portico, hip roof and a domed cupola.
    const brickC: RGB = rng.pick([[160, 72, 54], [146, 66, 52], [170, 86, 62]] as RGB[]);
    const stoneC: RGB = [230, 224, 210];
    const slate = shingles([70, 74, 82]);
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
      { p: anyOf(onPath([[1, 31], [10, 22]], 1.4), onPath([[31, 31], [22, 22]], 1.4), inRect(14.6, 22, 17.4, S - 1.6)), m: pathM },
      { p: inRect(5, 20.5, 27, 23.5), m: paving([210, 204, 192], 1) },
    ]));
    const fl = 4.4, z0 = 1.2, h = z0 + 2 * fl + 0.6;
    const wm = banded(tallWindows(tallWindows(brick(brickC), { z0: z0 + 0.8, z1: z0 + fl - 0.5, bay: 2.8, w: 1.2, glass: glassC, frame: stoneC, arch: 'flat' }),
      { z0: z0 + fl + 0.7, z1: z0 + 2 * fl - 0.3, bay: 2.8, w: 1.2, glass: glassC, frame: stoneC, arch: 'round' }), [
      [0, z0, rustic(stoneC, 0.4)], [z0 + fl - 0.12, z0 + fl + 0.12, sm(stoneC)], [h - 0.6, h, sm(stoneC)],
    ]);
    sc.box(6, 5, 0, 26, 19, h, { wall: doorM(wm, 2, 3.6, [60, 44, 34], stoneC) });
    sc.box(5.8, 4.8, h - 0.4, 26.2, 19.2, h, { wall: sm(stoneC) });
    sc.hip(6, 5, 26, 19, h, 3.8, slate, 0.5);
    portico(sc, 11, 21, 19, 23.4, z0, h - 1.2, 4, 0.42, stoneC, slate, scalesPed(stoneC, 10, h, 1.6), true, 2.4);
    // Cupola.
    const cz = h + 2.2;
    sc.box(13.6, 9.6, h + 1, 18.4, 14.4, cz + 2.6, { wall: tallWindows(sm(WHITE), { z0: cz, z1: cz + 2.2, bay: 1.6, w: 0.8, glass: [44, 50, 56], frame: WHITE, arch: 'round', margin: 0.3, lit: 0.2 }) });
    sc.box(13.3, 9.3, cz + 2.6, 18.7, 14.7, cz + 3.0, { wall: sm(WHITE), top: sm(WHITE) });
    balustrade(sc, 13.5, 9.5, 18.5, 14.5, cz + 3.0, WHITE, 0.7);
    prism(sc, ngon(16, 12, 1.9, 8), cz + 3.0, cz + 5.2, tallWindows(sm(WHITE), { z0: cz + 3.4, z1: cz + 4.9, bay: 1.4, w: 0.6, glass: glassC, frame: WHITE, arch: 'round', margin: 0.1 }), sm(WHITE));
    sc.ellipsoid(16, 12, cz + 5.2, 1.95, 1.95, 2.3, domeM(rng.chance(0.5) ? COPPER : [190, 194, 198], 8));
    sc.ellipsoid(16, 12, cz + 7.7, 0.25, 0.25, 0.25, sm(GOLD));
    post(sc, 16, 12, cz + 7.7, cz + 9.0, 0.08, sm(GOLD));
    // The square: trees, benches, memorial obelisk, lamps.
    for (const [x, y] of [[3, 3.5], [29, 3.5], [3, 13], [29, 13], [3.5, 26], [28.5, 26]] as Pt[]) tree(sc, rng, x, y, 0.55);
    sc.box(6.6, 26.8, 0, 9.0, 29.2, 0.5, { wall: sm(GRANITE), top: sm(GRANITE) });
    sc.box(7.3, 27.5, 0.5, 8.3, 28.5, 5.8, { wall: sm([220, 216, 206]) });
    pyramidRoof(sc, 7.3, 27.5, 8.3, 28.5, 5.8, 0.8, sm([220, 216, 206]));
    for (const [x, y, f] of [[11.5, 26.6, 3], [20.5, 26.6, 3]] as [number, number, number][]) bench(sc, x, y, f);
    for (const x of [13.5, 18.5]) lampPost(sc, x, 28.5, 3.6);
    flagpole(sc, 23.5, 28, 8, rng.pick(FLAG_COLS), WHITE);
    flowerBed(sc, rng, 6.5, 19.4, 10.5, 20.4);
    flowerBed(sc, rng, 21.5, 19.4, 25.5, 20.4);
  }
}

// ======================================================================= SCIENCE CENTER

/** Windows around a cylinder (prims: s = view angle, t = height above base). */
function cylWin(base: Material, r: number, z0: number, z1: number, n: number, w: number, glass: RGB, frame: RGB, lit = 0.5, arch = false): Material {
  return (ctx, out) => {
    if (ctx.t < z0 - 0.2 || ctx.t > z1 + 0.2) { base(ctx, out); return; }
    const a = ((ctx.s + Math.PI) / TAU) * n;
    const i = Math.floor(a);
    const u = Math.abs(fr(a) - 0.5) * (TAU * r / n);
    const spring = arch ? z1 - w / 2 : z1;
    const inW = (e: number): boolean => u < w / 2 + e && ctx.t > z0 - e && (ctx.t < spring || (arch ? Math.hypot(u, ctx.t - spring) < w / 2 + e : ctx.t < z1 + e));
    if (inW(0)) {
      const h = h01(i, Math.floor(z0), 23);
      set(out, glass, 0.84 + ((ctx.t - z0) / (z1 - z0)) * 0.25 + (h - 0.5) * 0.12);
      if (h < lit) glow(out, WARM, 0.7);
      return;
    }
    if (inW(0.18)) { set(out, frame); return; }
    base(ctx, out);
  };
}

/** Continuous glass band around a cylinder with mullions. */
function cylGlass(base: Material, r: number, z0: number, z1: number, glass: RGB, mull = 1.6, lit = 0.6): Material {
  return (ctx, out) => {
    if (ctx.t < z0 || ctx.t > z1) { base(ctx, out); return; }
    const a = ((ctx.s + Math.PI) / TAU) * (TAU * r / mull);
    if (fr(a) < 0.1) { set(out, [210, 214, 218]); return; }
    const h = h01(Math.floor(a), Math.floor(ctx.t / 3.5), 29);
    set(out, glass, 0.85 + ((ctx.t - z0) / (z1 - z0)) * 0.25 + (h - 0.5) * 0.12);
    if (h < lit) glow(out, WARM, 0.7);
  };
}

/** Test rocket with roll-pattern checks, fins and a nose cone. */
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
  sc.cone(x, y, z0 + bodyH, noseH, r, (ctx, out) => set(out, ctx.t > noseH * 0.7 ? accent : [236, 236, 230], 0.95 + grain(ctx) * 0.06));
  const fin = sm(accent);
  const f = r * 1.1, fh = r * 2.6;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    sc.poly([[x + dx * r, y + dy * r, z0], [x + dx * (r + f), y + dy * (r + f), z0 - 0.3], [x + dx * (r + f), y + dy * (r + f), z0 + fh * 0.45], [x + dx * r, y + dy * r, z0 + fh]], fin, 'other');
    twoSided(sc, 1);
  }
}

/** Horizontal sundial disc with hour marks and a triangular gnomon. */
function sundial(sc: Scene, cx: number, cy: number, r: number): void {
  const dial: Material = (ctx, out) => {
    const dx = ctx.s - cx, dy = ctx.t - cy;
    const d = Math.hypot(dx, dy);
    const a = Math.atan2(dy, dx);
    if (d > r * 0.86) { set(out, [176, 150, 96], 0.95 + grain(ctx) * 0.1); return; }
    if (d > r * 0.6 && dy < 0.2 && fr((a / Math.PI) * 12 + 0.5) < 0.12) { set(out, [60, 52, 40]); return; }
    set(out, [224, 216, 196], 0.97 + grain(ctx) * 0.05);
  };
  prism(sc, ngon(cx, cy, r, 16), 0, 0.5, sm([196, 188, 172]), dial);
  sc.poly([[cx, cy + r * 0.7, 0.5], [cx, cy - r * 0.55, 0.5], [cx, cy - r * 0.55, 0.5 + r * 0.8]], sm([170, 128, 70]), 'other');
  twoSided(sc, 1);
}

function scienceCenter(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const accent: RGB = rng.pick([[232, 118, 34], [30, 150, 160], [200, 50, 70], [90, 170, 60]] as RGB[]);
  const panel = concrete([236, 236, 232], 3.3);
  const glassC: RGB = [74, 112, 138];
  if (v === 0) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(42.5, 26, 47.5, S - 2), m: paving([96, 98, 102], 2) },
      { p: anyOf(inRect(3, 26, 42.5, S - 2), inRect(14, 20, 34, 26)), m: gridPave([222, 220, 214], [206, 204, 198], 3, 1.5) },
    ]));
    // Main hall with ribbon windows and an accent band.
    const hall = banded(ribbon(panel, glassC, 6.6, 2, 0, 0.42, 1.8, 0.55), [[12.2, 13.2, sm(accent)]]);
    sc.box(3, 4, 0, 27, 21, 13.2, { wall: hall });
    flatTop(sc, rng, 3, 4, 27, 21, 13.2, sm([236, 236, 232]), [150, 150, 150]);
    for (let i = 0; i < 4; i++) sc.box(6 + i * 5, 7, 13.2, 9 + i * 5, 17, 13.8, { wall: sm([40, 60, 110]), top: gridPave([46, 70, 130], [56, 84, 150], 1, 1) });
    // Planetarium drum and dome.
    sc.cylinder(36.5, 13.5, 0, 5, 8.4, cylGlass(panel, 8.4, 0.6, 4.2, glassC), sm([210, 210, 206]));
    sc.cylinder(36.5, 13.5, 5, 0.7, 8.8, sm(accent), sm(accent));
    sc.ellipsoid(36.5, 13.5, 5.7, 8.5, 8.5, 7.6, (ctx, out) => {
      const band = fr(ctx.t / 1.6) < 0.08 || fr((ctx.s / TAU) * 24) < 0.05;
      set(out, [226, 230, 234], (band ? 0.9 : 1) * (0.97 + grain(ctx) * 0.05));
    });
    sc.cylinder(36.5, 13.5, 13, 0.6, 1.3, sm([200, 204, 208]), sm(accent));
    // Glass atrium with sloped roof and sign.
    sc.box(15, 20, 0, 33, 27, 9, { wall: glazing([96, 140, 166], 4.5, { mullion: 1.8, lit: 0.6 }) });
    sc.shed(15, 20, 33, 27, 9, 3, latticeGlass([110, 150, 176], [220, 224, 228], 2.2, 0.4), glazing([96, 140, 166], 4.5, { mullion: 1.8, lit: 0.6 }));
    sc.box(16, 26.9, 7.4, 32, 27.4, 8.9, { wall: sm(accent), front: signMat(accent, WHITE, rng.int(0, 9999), 7.4, 8.9) });
    // Outdoor exhibits: rocket, sundial, wind sculpture, globe.
    sc.box(38.5, 30.5, 0, 43.5, 35.5, 0.5, { wall: concrete([170, 170, 166], 1), top: paving([150, 150, 148], 1) });
    rocket(sc, 41, 33, 1.6, 0.95, 14, [200, 40, 40]);
    sundial(sc, 10, 36, 2.6);
    const mastM = sm([210, 214, 220]);
    sc.cylinder(24, 37.5, 0, 0.6, 1.2, sm([190, 190, 186]), sm([200, 200, 196]));
    post(sc, 24, 37.5, 0, 13, 0.45, mastM);
    for (const [z, a, c] of [[12.8, 0.3, [230, 60, 50]], [10.4, 2.4, [240, 190, 40]], [8.0, 4.4, [40, 120, 200]]] as [number, number, RGB][]) {
      const ex = 24 + Math.cos(a) * 3.4, ey = 37.5 + Math.sin(a) * 3.4;
      const bx = 24 - Math.cos(a) * 2.0, by = 37.5 - Math.sin(a) * 2.0;
      rod(sc, [bx, by, z], [ex, ey, z + 0.8], 0.2, mastM);
      sc.ellipsoid(ex, ey, z + 0.8, 0.85, 0.85, 0.6, sm(c));
      sc.ellipsoid(bx, by, z, 0.45, 0.45, 0.45, sm(scale(c, 0.8)));
    }
    sc.cylinder(31, 42, 0, 1.2, 0.8, sm([200, 196, 188]), sm([200, 196, 188]));
    sc.ellipsoid(31, 42, 2.7, 1.5, 1.5, 1.5, (ctx, out) => {
      const p = ctx.pos;
      const land = h01(Math.floor(p[0] * 40 + p[2] * 13), Math.floor(p[1] * 40 - p[2] * 9), 5) > 0.62;
      set(out, land ? [80, 150, 70] : [50, 100, 180], 0.95 + grain(ctx) * 0.08);
    });
    bus(sc, 45, 36, 1, [238, 178, 28]);
    for (const [x, y] of [[5, 29], [19, 30.5], [5, 44], [36.5, 44]] as Pt[]) {
      sc.box(x - 1.2, y - 1.2, 0, x + 1.2, y + 1.2, 0.6, { wall: sm([190, 190, 186]), top: sm([92, 70, 50]) });
      tree(sc, rng, x, y, 0.5);
    }
    for (const [x, y, f] of [[14, 41, 3], [20, 44, 3]] as [number, number, number][]) bench(sc, x, y, f);
    for (const [x, y] of [[13, 29.5], [35, 29.5]] as Pt[]) lampPost(sc, x, y, 4);
    crowd(sc, rng, 8, 28, 40, 45, 10);
    tree(sc, rng, 3.5, 2.5, 0.6); tree(sc, rng, 45, 3, 0.65); tree(sc, rng, 45, 24, 0.6);
  } else {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: anyOf(inEll(37, 36, 5, 5), inEll(13, 37, 6.5, 6.5)), m: ringPave([224, 220, 212], [208, 204, 196], 0, 0, 1.6) },
      { p: anyOf(inRect(3, 26, 45, 30), inRect(22, 26, 30, S - 2), inRect(4, 30, 44, S - 2)), m: gridPave([222, 220, 214], [208, 206, 200], 2.5, 1.25) },
    ]));
    // Geodesic sphere on a stand.
    sc.cylinder(14, 14.5, 0, 3.4, 5, cylGlass(panel, 5, 0.5, 3, glassC), sm([210, 210, 206]));
    sc.ellipsoid(14, 14.5, 11.5, 10, 10, 10, geodesicM([180, 200, 214], [236, 240, 244], 1.7, 0.35));
    // Lab wing with ribbons and solar roof.
    const lab = banded(ribbon(panel, glassC, 5.2, 2, 0.4, 0.45, 1.6), [[0, 0.4, sm([170, 170, 166])], [10.4, 11.2, sm(accent)]]);
    sc.box(27, 4, 0, 45, 22, 11.2, { wall: lab });
    flatTop(sc, rng, 27, 4, 45, 22, 11.2, sm([236, 236, 232]), [150, 150, 150]);
    for (let i = 0; i < 3; i++) frustum(sc, 29, 6 + i * 5.2, 43, 9.6 + i * 5.2, 11.2, 0, 12.2, gridPave([46, 70, 130], [56, 84, 150], 1, 1));
    // Glass rotunda link with a coloured roof disc and sign.
    sc.cylinder(27, 22, 0, 9.5, 5, cylGlass(sm([220, 220, 216]), 5, 0.2, 9, [96, 140, 166], 1.4, 0.65), sm(accent));
    sc.cylinder(27, 22, 9.5, 0.6, 5.6, sm([236, 236, 232]), sm([236, 236, 232]));
    sc.box(22, 27.6, 0, 32, 28.1, 2.4, { wall: sm(accent), front: signMat(accent, WHITE, rng.int(0, 9999), 0.6, 2.2) });
    // DNA helix sculpture.
    const hx = 39, hy = 35;
    sc.cylinder(hx, hy, 0, 0.5, 2.2, sm([200, 196, 188]), sm([214, 210, 202]));
    for (let i = 0; i < 22; i++) {
      const a = i * 0.6, z = 1.3 + i * 0.62;
      const ax = hx + Math.cos(a) * 1.7, ay = hy + Math.sin(a) * 1.7;
      const bx = hx - Math.cos(a) * 1.7, by = hy - Math.sin(a) * 1.7;
      sc.ellipsoid(ax, ay, z, 0.42, 0.42, 0.42, sm([220, 60, 60]));
      sc.ellipsoid(bx, by, z, 0.42, 0.42, 0.42, sm([50, 100, 210]));
      if (i % 2 === 0) rod(sc, [ax, ay, z], [bx, by, z], 0.18, sm([236, 236, 230]));
    }
    // Orrery: sun on a post, planets on rings.
    const ox = 13, oy = 37;
    post(sc, ox, oy, 0, 2.6, 0.3, sm(DARK));
    sc.ellipsoid(ox, oy, 3.4, 1.0, 1.0, 1.0, neon([255, 200, 80]));
    for (const [r, n, c] of [[2.4, 1, [190, 150, 120]], [3.7, 1, [80, 130, 200]], [5.0, 2, [210, 120, 70]]] as [number, number, RGB][]) {
      lathe(sc, ox, oy, [[r - 0.12, 2.5], [r + 0.12, 2.5], [r + 0.12, 2.68], [r - 0.12, 2.68], [r - 0.12, 2.5]], 20, sm([186, 160, 96]));
      for (let k = 0; k < n; k++) {
        const a = r * 1.7 + k * 2.6;
        sc.ellipsoid(ox + Math.cos(a) * r, oy + Math.sin(a) * r, 3.1, 0.42, 0.42, 0.42, sm(c));
      }
      post(sc, ox + r, oy, 0, 2.5, 0.12, sm(DARK));
    }
    sc.box(3.5, 41, 0, 8.5, 46, 0.5, { wall: concrete([170, 170, 166], 1), top: paving([150, 150, 148], 1) });
    rocket(sc, 6, 43.5, 1.6, 0.85, 12, accent);
    for (const [x, y] of [[4.5, 28.5], [43.5, 28.5], [24, 44.5]] as Pt[]) lampPost(sc, x, y, 4);
    for (const [x, y, f] of [[21, 34, 0], [31, 34, 2]] as [number, number, number][]) bench(sc, x, y, f);
    crowd(sc, rng, 6, 28, 44, 45, 10);
    for (const [x, y] of [[3, 3], [3.5, 25], [45, 25]] as Pt[]) tree(sc, rng, x, y, 0.6);
  }
}

// ======================================================================= GRAND CITY HALL

function cityHall(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const glassC: RGB = [60, 82, 102];
  if (v === 0) {
    // Beaux-arts palace: rusticated base, colonnaded wings, mansard pavilions, copper dome, formal gardens.
    const stoneC: RGB = rng.pick([[220, 206, 178], [214, 204, 186], [226, 214, 190]] as RGB[]);
    const st = ashlar(stoneC, 0.7, 1.6);
    const roofC: RGB = [96, 146, 126];
    sc.ground(0, 0, S, S, layered(grassM(rng, [96, 152, 60]), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(4, 39, 60, 45), m: gridPave([216, 208, 192], [204, 196, 180], 2.4, 1.2) },
      { p: anyOf(inRect(25.5, 45, 38.5, S - 2), onPath([[5, 45], [5, 60]], 1.6), onPath([[59, 45], [59, 60]], 1.6),
        onPath([[6, 52.5], [24.5, 52.5]], 1.4), onPath([[39.5, 52.5], [58, 52.5]], 1.4), onPath([[15.5, 46], [15.5, 59.5]], 1.4), onPath([[48.5, 46], [48.5, 59.5]], 1.4)), m: pathM },
      { p: anyOf(onRing(15.5, 52.5, 4.4, 4.4, 1.2), onRing(48.5, 52.5, 4.4, 4.4, 1.2)), m: pathM },
    ]));
    const z0 = 2.5, fl = 6.2;
    const winsUp = (b: Material): Material => tallWindows(tallWindows(b, { z0: z0 + 0.8, z1: z0 + fl - 0.8, bay: 3.2, w: 1.5, glass: glassC, frame: [240, 236, 224], arch: 'flat' }),
      { z0: z0 + fl + 0.8, z1: z0 + 2 * fl - 0.6, bay: 3.2, w: 1.5, glass: glassC, frame: [240, 236, 224], arch: 'round' });
    const facade = (h: number): Material => banded(winsUp(st), [[0, z0, rustic(scale(stoneC, 0.92))], [z0 + fl - 0.2, z0 + fl + 0.15, sm(scale(stoneC, 1.06))], [h - 0.8, h, sm(scale(stoneC, 1.05))]]);
    // Wings with front loggias.
    for (const [x0, x1] of [[4, 22], [42, 60]]) {
      const h = 17;
      sc.box(x0, 11, 0, x1, 30, h, { wall: facade(h) });
      sc.flat(x0, 11, x1, 30, h, gravelRoof([150, 146, 140]), 'roof');
      balustrade(sc, x0 + 0.2, 11.2, x1 - 0.2, 32.8, h, stoneC, 0.9);
      sc.box(x0, 30, 0, x1, 33, z0, { wall: rustic(scale(stoneC, 0.92)), top: sm(stoneC) });
      colonnade(sc, x0 + 1, x1 - 1, 32.2, z0, h - 1.4, 7, 0.45, mix(stoneC, MARBLE, 0.5));
      sc.box(x0, 30, h - 1.4, x1, 33, h, { wall: banded(sm(stoneC), [[h - 0.4, h, sm(scale(stoneC, 1.06))]]), top: sm(scale(stoneC, 0.95)) });
    }
    // End pavilions with mansard roofs.
    for (const [x0, x1] of [[3.4, 10.4], [53.6, 60.6]]) {
      const h = 19.5;
      sc.box(x0, 10, 0, x1, 33.6, h, { wall: facade(h) });
      frustum(sc, x0 - 0.2, 9.8, x1 + 0.2, 33.8, h, 1.6, h + 4.5, metalRoof(roofC), gravelRoof([120, 130, 126]));
      for (const y of [16, 22, 28]) {
        sc.box(x0 + 0.6, y - 0.8, h + 0.6, x0 + 1.4, y + 0.8, h + 2.8, { wall: windows(sm(stoneC), { floorH: 2.2, floors: 1, z0: h + 0.6, bay: 1.6, winW: 0.8, winH: 1.2, sill: 0.4, glass: glassC, frame: WHITE, lit: 0.5 }) });
      }
      flagpole(sc, (x0 + x1) / 2, 21, 4, rng.pick(FLAG_COLS), GOLD, h + 4.5);
    }
    // Central block, portico, steps.
    const hc = 21;
    sc.box(22, 8, 0, 42, 34, hc, { wall: facade(hc) });
    sc.flat(22, 8, 42, 34, hc, gravelRoof([150, 146, 140]), 'roof');
    balustrade(sc, 22.2, 8.2, 41.8, 33.8, hc, stoneC, 1);
    const pedH = 16 * 0.16;
    portico(sc, 24, 40, 34, 39, z0, hc - 2.6, 8, 0.6, stoneC, metalRoof(roofC), clockPed(stoneC, 16, hc - 1.4, pedH, rng.int(0, 999)), true, 4.2);
    // Dome on an attic and windowed drum with engaged columns.
    const dx = 32, dy = 21;
    sc.box(25, 14, hc, 39, 28, hc + 3, { wall: banded(sm(stoneC), [[hc + 2.6, hc + 3, sm(scale(stoneC, 1.06))]]), top: sm(stoneC) });
    const dz0 = hc + 3, dz1 = dz0 + 7.5;
    sc.cylinder(dx, dy, dz0, dz1 - dz0, 7.2, cylWin(st, 7.2, 1.0, 6.2, 16, 1.1, glassC, [240, 236, 224], 0.5, true));
    colRing(sc, dx, dy, 7.45, dz0, dz1, 16, 0.32, mix(stoneC, MARBLE, 0.5));
    lathe(sc, dx, dy, [[6.8, dz1], [8.0, dz1], [8.0, dz1 + 0.9], [6.8, dz1 + 0.9]], 24, sm(scale(stoneC, 1.05)));
    sc.ellipsoid(dx, dy, dz1 + 0.9, 7.3, 7.3, 8.6, domeM(roofC, 16, GOLD));
    const lz = dz1 + 9.2;
    sc.cylinder(dx, dy, lz, 2.6, 1.5, cylWin(sm(stoneC), 1.5, 0.5, 2.1, 8, 0.4, glassC, WHITE, 0.8, true));
    colRing(sc, dx, dy, 1.65, lz, lz + 2.6, 8, 0.12, stoneC);
    sc.ellipsoid(dx, dy, lz + 2.6, 1.7, 1.7, 1.5, domeM(roofC, 8, GOLD));
    sc.ellipsoid(dx, dy, lz + 4.3, 0.3, 0.3, 0.3, sm(GOLD));
    post(sc, dx, dy, lz + 4.3, lz + 6.2, 0.12, sm(GOLD));
    // Formal gardens and reflecting pool.
    poolRect(sc, 27, 45.5, 37, 59.5, [222, 216, 204], 0, 0.6, 0.5);
    for (let i = 0; i < 4; i++) jet(sc, 32, 48 + i * 3.3, 0.3, 1.5 + (i % 2), 0.12);
    for (const gx of [15.5, 48.5]) {
      fountain(sc, gx, 52.5, 2.2, 1);
      for (const [x0, y0, x1, y1] of [[7, 46, 13.6, 50.8], [17.4, 46, 24, 50.8], [7, 54.2, 13.6, 59], [17.4, 54.2, 24, 59]] as [number, number, number, number][]) {
        const ox = gx - 15.5;
        hedge(sc, x0 + ox, y0, x1 + ox, y0 + 0.5, 0.6);
        hedge(sc, x0 + ox, y1 - 0.5, x1 + ox, y1, 0.6);
        hedge(sc, x0 + ox, y0 + 0.5, x0 + ox + 0.5, y1 - 0.5, 0.6);
        hedge(sc, x1 + ox - 0.5, y0 + 0.5, x1 + ox, y1 - 0.5, 0.6);
        flowerBed(sc, rng, x0 + ox + 1, y0 + 1, x1 + ox - 1, y1 - 1);
      }
    }
    for (let y = 46; y <= 59; y += 4.3) { topiary(sc, 26, y, 2.4, 0.6); topiary(sc, 38, y, 2.4, 0.6); }
    for (const y of [47, 53, 59]) { pine(sc, rng, 2.6, y, 7.5, 1.5); pine(sc, rng, 61.4, y, 7.5, 1.5); }
    for (const x of [8, 20, 44, 56]) lampStandard(sc, x, 42, 4.8);
    for (const x of [26, 38]) lampStandard(sc, x, 44, 4.8);
    crowd(sc, rng, 10, 40, 54, 44.5, 9);
    for (const [x, y] of [[3.5, 4], [16, 4], [48, 4], [60.5, 4]] as Pt[]) tree(sc, rng, x, y, 0.7);
  } else {
    // U-plan palace around a court of honor, tall clock-and-dome pavilion, reflecting pool and gates.
    const stoneC: RGB = rng.pick([[196, 192, 186], [206, 200, 190], [188, 186, 182]] as RGB[]);
    const st = ashlar(stoneC, 0.7, 1.8);
    const roofC: RGB = rng.pick([[74, 88, 104], [92, 140, 122]] as RGB[]);
    sc.ground(0, 0, S, S, layered(grassM(rng, [96, 152, 60]), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(18, 19, 46, 43), m: gridPave([214, 208, 196], [198, 192, 180], 3, 1.5) },
      { p: anyOf(inRect(27, 43, 37, S - 2), inRect(16, 43, 48, 44.5), inRect(16, 56, 48, 58)), m: pathM },
    ]));
    const z0 = 2, fl = 6, h = z0 + 2 * fl + 1.2;
    const fac = banded(tallWindows(tallWindows(st, { z0: z0 + 0.8, z1: z0 + fl - 0.8, bay: 3, w: 1.4, glass: glassC, frame: WHITE, arch: 'round' }),
      { z0: z0 + fl + 0.8, z1: z0 + 2 * fl - 0.6, bay: 3, w: 1.4, glass: glassC, frame: WHITE, arch: 'flat' }), [
      [0, z0, rustic(scale(stoneC, 0.9))], [z0 + fl - 0.2, z0 + fl + 0.15, sm(scale(stoneC, 1.06))], [h - 0.7, h, sm(scale(stoneC, 1.06))],
    ]);
    const mans = metalRoof(roofC);
    const dormers = (x0: number, x1: number, y0: number, y1: number, alongX: boolean): void => {
      const n = Math.floor(((alongX ? x1 - x0 : y1 - y0) - 4) / 4.5);
      for (let i = 0; i <= n; i++) {
        const t = (alongX ? x0 : y0) + 2 + i * 4.5 + 0.5;
        const dm = windows(sm(WHITE), { floorH: 2.2, floors: 1, z0: h + 0.8, bay: 1.4, winW: 0.8, winH: 1.3, sill: 0.3, glass: glassC, frame: WHITE, lit: 0.5 });
        if (alongX) { sc.box(t - 0.7, y1 - 1.6, h + 0.6, t + 0.7, y1 - 0.9, h + 2.8, { wall: dm }); }
        else { sc.box(x1 - 1.6, t - 0.7, h + 0.6, x1 - 0.9, t + 0.7, h + 2.8, { wall: dm }); sc.box(x0 + 0.9, t - 0.7, h + 0.6, x0 + 1.6, t + 0.7, h + 2.8, { wall: dm }); }
      }
    };
    sc.box(6, 5, 0, 58, 19, h, { wall: fac });
    frustum(sc, 5.8, 4.8, 58.2, 19.2, h, 2.2, h + 5, mans, gravelRoof([120, 124, 128]));
    dormers(8, 56, 5, 19, true);
    for (const [x0, x1] of [[6, 18], [46, 58]]) {
      sc.box(x0, 19, 0, x1, 41, h, { wall: fac });
      frustum(sc, x0 - 0.2, 17, x1 + 0.2, 41.2, h, 2.2, h + 5, mans, gravelRoof([120, 124, 128]));
      dormers(x0, x1, 21, 39, false);
      // End pavilion with a pediment on the court-facing front.
      sc.box(x0 - 0.6, 36.5, 0, x1 + 0.6, 42, h + 1.2, { wall: fac });
      sc.gable(x0 - 0.6, 36.5, x1 + 0.6, 42, h + 1.2, 3.2, false, mans, sm(stoneC), 0.4);
    }
    // Central pavilion: arcade entrance, clock stage, tall ribbed dome.
    const arc: Material = (ctx, out) => {
      if (ctx.info.side === 'front' && ctx.t < 7.5) {
        const p = ctx.info.len / 3, i = Math.floor(ctx.s / p), u = Math.abs(ctx.s - (i + 0.5) * p);
        const spring = 5.6;
        if (u < 1.9 && (ctx.t < spring || Math.hypot(u, ctx.t - spring) < 1.9)) { set(out, [52, 46, 40], ctx.t > spring - 0.2 ? 1.6 : 1); glow(out, WARM, 0.6); return; }
        if (u < 2.2 && (ctx.t < spring || Math.hypot(u, ctx.t - spring) < 2.2)) { set(out, WHITE); return; }
      }
      fac(ctx, out);
    };
    sc.box(25, 4, 0, 39, 22, h + 2, { wall: arc });
    sc.box(24.6, 3.6, h + 1.4, 39.4, 22.4, h + 2.2, { wall: sm(scale(stoneC, 1.06)), top: sm(stoneC) });
    balustrade(sc, 24.8, 3.8, 39.2, 22.2, h + 2.2, stoneC, 0.9);
    stairs(sc, 26, 22, 38, 24.4, 0, 0.8, 3, 3, sm(scale(stoneC, 0.95)));
    const cx = 32, cy = 13;
    const cz0 = h + 2.2, cz1 = cz0 + 7;
    sc.box(cx - 5, cy - 5, cz0, cx + 5, cy + 5, cz1, { wall: clockMat(st, cz0 + 0.3, cz1 - 0.3, rng.int(0, 999)) });
    sc.box(cx - 5.4, cy - 5.4, cz1, cx + 5.4, cy + 5.4, cz1 + 0.6, { wall: sm(scale(stoneC, 1.06)), top: sm(stoneC) });
    prism(sc, ngon(cx, cy, 4.4, 8), cz1 + 0.6, cz1 + 5, tallWindows(st, { z0: cz1 + 1.2, z1: cz1 + 4.5, bay: 2.4, w: 1.1, glass: glassC, frame: WHITE, arch: 'round', margin: 0.3 }), sm(stoneC));
    sc.ellipsoid(cx, cy, cz1 + 5, 4.5, 4.5, 7.2, domeM(roofC, 12, GOLD));
    sc.cylinder(cx, cy, cz1 + 11.8, 2.2, 0.9, cylWin(sm(WHITE), 0.9, 0.4, 1.8, 6, 0.4, glassC, WHITE, 0.9, true), sm(roofC));
    sc.cone(cx, cy, cz1 + 14, 4, 0.95, sm(roofC));
    flagpole(sc, cx, cy, 3, rng.pick(FLAG_COLS), WHITE, cz1 + 17.5);
    // Court of honor and reflecting pool.
    fountain(sc, 32, 31, 3.6, 2);
    for (const [x, y] of [[22.5, 25], [41.5, 25], [22.5, 37], [41.5, 37]] as Pt[]) flowerRound(sc, rng, x, y, 2.2);
    for (const [x, y] of [[27, 26], [37, 26], [27, 36], [37, 36]] as Pt[]) lampStandard(sc, x, y, 4.4);
    poolRect(sc, 17, 45.5, 47, 54.5, [214, 210, 202], 0, 0.6, 0.5);
    for (let i = 0; i < 7; i++) jet(sc, 20 + i * 4, 50, 0.3, 1.4 + (i % 3) * 0.6, 0.12);
    for (const y of [46, 51, 56]) { tree(sc, rng, 9, y, 0.7); tree(sc, rng, 55, y, 0.7); }
    ironFence(sc, 0.8, 60.6, 26.4, 60.6, 1.8, stoneC);
    ironFence(sc, 37.6, 60.6, 63.2, 60.6, 1.8, stoneC);
    pier(sc, 26.6, 60.6, 1.0, 3, stoneC, true);
    pier(sc, 37.4, 60.6, 1.0, 3, stoneC, true);
    crowd(sc, rng, 20, 21, 44, 42, 10);
    carAt(sc, rng, 28.5, 39.5, 0, [30, 30, 34]);
  }
}

// ======================================================================= OPERA HOUSE

/** Champagne-bronze standing-seam metal for sweeping roofs (seams run down the slope). */
const shellM: Material = (ctx, out) => {
  const seam = fr(ctx.s / 1.5) < Math.max(0.06, 0.3 / ctx.res / 1.5);
  set(out, [196, 164, 122], (seam ? 0.86 : 1) + Math.sin(ctx.t * 0.25) * 0.03 + (grain(ctx) - 0.5) * 0.04);
};

/**
 * Sweeping wave roof over x0..x1 that rises from the podium at the back (y0) to a lip at the front
 * (y1); H(x) gives the crest height profile. Glass fills the front under the lip, side walls close it.
 */
function waveRoof(sc: Scene, x0: number, x1: number, y0: number, y1: number, z0: number, H: (x: number) => number, glassM: Material, sideM: Material): void {
  const nx = 16, nu = 9;
  const X = (i: number): number => x0 + ((x1 - x0) * i) / nx;
  const P = (i: number, u: number): Vec3 => {
    const x = X(i);
    const y = y0 + (y1 - y0) * u;
    return [x, y, z0 + H(x) * Math.pow(Math.sin((u * Math.PI) / 2), 0.85)];
  };
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nu; j++) {
      const u0 = j / nu, u1 = (j + 1) / nu;
      const a = P(i, u0), b = P(i + 1, u0), c = P(i + 1, u1), d = P(i, u1);
      const st: Pt[] = [[a[0], j * 2.8], [b[0], j * 2.8], [c[0], (j + 1) * 2.8], [d[0], (j + 1) * 2.8]];
      sc.poly([a, b, c], shellM, 'roof', [st[0], st[1], st[2]], [0, 0, 1]);
      sc.poly([a, c, d], shellM, 'roof', [st[0], st[2], st[3]], [0, 0, 1]);
    }
    // Lip fascia and glazed front strip under it (set back from the lip).
    const a = P(i, 1), b = P(i + 1, 1);
    sc.poly([[a[0], y1, a[2] - 0.6], [b[0], y1, b[2] - 0.6], [b[0], y1, b[2]], [a[0], y1, a[2]]], sm([226, 224, 216]), 'front', [[a[0], a[2] - 0.6], [b[0], b[2] - 0.6], [b[0], b[2]], [a[0], a[2]]], [0, 1, 0]);
    const gy = y1 - 2.2;
    const za = z0 + H(a[0]) * Math.pow(Math.sin((((gy - y0) / (y1 - y0)) * Math.PI) / 2), 0.85), zb = z0 + H(b[0]) * Math.pow(Math.sin((((gy - y0) / (y1 - y0)) * Math.PI) / 2), 0.85);
    sc.poly([[a[0], gy, z0], [b[0], gy, z0], [b[0], gy, zb], [a[0], gy, za]], glassM, 'front', [[a[0] - x0, z0], [b[0] - x0, z0], [b[0] - x0, zb], [a[0] - x0, za]], [0, 1, 0]);
  }
  for (const [i, sg] of [[0, -1], [nx, 1]] as [number, number][]) {
    const pts: Vec3[] = [];
    const sst: Pt[] = [];
    for (let j = 0; j <= nu; j++) { const p = P(i, j / nu); if (p[1] > y1 - 2.2) break; pts.push([p[0] - sg * 0.2, p[1], p[2] - 0.2]); sst.push([p[1], p[2]]); }
    const gy = y1 - 2.2;
    const zg = z0 + H(X(i)) * Math.pow(Math.sin((((gy - y0) / (y1 - y0)) * Math.PI) / 2), 0.85);
    pts.push([X(i) - sg * 0.2, gy, zg - 0.2], [X(i) - sg * 0.2, gy, z0]);
    sst.push([gy, zg], [gy, z0]);
    sc.poly(pts, sideM, 'side', sst, [sg, 0, 0]);
  }
}

function operaHouse(sc: Scene, rng: Rng, v: number): void {
  const S = sc.S;
  const stoneC: RGB = [206, 196, 180];
  const glassM = glazing([88, 120, 146], 4, { mullion: 1.5, lit: 0.75, spandrel: [200, 196, 188], bandRatio: 0.06 });
  if (v === 0) {
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inEll(24, 40.5, 6, 4.6), m: ringPave([220, 214, 202], [204, 196, 182], 24, 40.5, 1) },
      { p: inRect(3, 34, 45, S - 2), m: gridPave([214, 206, 192], [200, 192, 178], 2.5, 1.25) },
    ]));
    const zp = 1.6;
    sc.box(3, 3, 0, 45, 31.5, zp, { wall: rustic(GRANITE, 0.55), top: gridPave([206, 200, 190], [196, 190, 180], 2, 1) });
    stairs(sc, 9, 31.5, 39, 35, 0, zp, 5, 3, sm([200, 194, 184]));
    // Base volumes under the shells (foyer/backstage), then three sweeping shells.
    const crest = rng.chance(0.5);
    const H = (x: number): number => {
      const xa = crest ? 30 : 18, xb = crest ? 13 : 35;
      return 9 + 17 * Math.exp(-(((x - xa) / 7.5) ** 2)) + 6 * Math.exp(-(((x - xb) / 5.5) ** 2));
    };
    waveRoof(sc, 5, 43, 4, 29.5, zp, H, glassM, ribbon(sm([232, 230, 222]), [70, 96, 120], 3.6, 3, zp, 0.45));
    // Plaza: fountain, banner poles, lamps, trees, patrons.
    fountain(sc, 24, 40.5, 3.6, 2);
    for (const x of [7, 41]) {
      post(sc, x, 37.5, 0, 8, 0.2, sm(DARK));
      sc.box(x - 0.05, 37.0, 3, x + 0.05, 38.0, 7.6, { wall: signMat(rng.pick(FLAG_COLS), WHITE, rng.int(0, 9999), 3, 7.6, false) });
    }
    for (const [x, y] of [[13, 37], [35, 37], [13, 44.5], [35, 44.5]] as Pt[]) lampStandard(sc, x, y, 4.4);
    for (const y of [37, 43]) { tree(sc, rng, 3.5, y, 0.55); tree(sc, rng, 44.5, y, 0.55); }
    for (const [x, y] of [[4, 4], [44, 4]] as Pt[]) tree(sc, rng, x, y, 0.55);
    crowd(sc, rng, 9, 33, 39, 46, 10);
    crowd(sc, rng, 10, 28.5, 38, 31, 5, zp);
  } else {
    // Stone auditorium drum, tall fly tower, glass foyer behind a slender colonnade.
    const st = ashlar(stoneC, 0.6, 1.5);
    const copper: RGB = [96, 150, 128];
    sc.ground(0, 0, S, S, layered(grassM(rng), [
      { p: inRect(0, S - 2, S, S), m: sidewalkM },
      { p: inRect(2, 30, 46, S - 2), m: gridPave([216, 208, 194], [202, 194, 180], 2.5, 1.25) },
    ]));
    // Fly tower with copper ribs and a gilded crown.
    const ribs: Material = (ctx, out) => set(out, copper, (fr(ctx.s / 1.1) < 0.15 ? 1.12 : 0.98) * (0.97 + grain(ctx) * 0.05));
    sc.box(15, 3, 0, 33, 11, 31, { wall: banded(ribs, [[0, 8, st], [30.2, 31, sm(GOLD)]]) });
    sc.flat(15, 3, 33, 11, 31, gravelRoof([120, 126, 124]), 'roof');
    sc.box(22.5, 5.5, 31, 25.5, 8.5, 32.5, { wall: sm(GOLD), top: sm(GOLD) });
    sc.ellipsoid(24, 7, 34, 1.4, 1.4, 1.5, sm(GOLD));
    // Auditorium drum with a copper dome, foyer ring.
    sc.cylinder(24, 17.5, 0, 16, 11.5, cylWin(st, 11.5, 8.5, 14.2, 20, 1.2, [60, 82, 102], WHITE, 0.6, true), sm(stoneC));
    sc.cylinder(24, 17.5, 16, 0.8, 12, sm(scale(stoneC, 1.06)), sm(stoneC));
    sc.ellipsoid(24, 17.5, 16.8, 11.6, 11.6, 4.8, domeM(copper, 20, [120, 170, 150]));
    sc.cylinder(24, 17.5, 0, 7.5, 13.2, cylGlass(sm(stoneC), 13.2, 0.4, 7, [90, 120, 146], 1.5, 0.7), sm([196, 190, 180]));
    // Glass foyer, canopy on slender columns, banners.
    sc.box(6, 22, 0, 42, 30, 12, { wall: glassM });
    sc.flat(6, 22, 42, 30, 12, gravelRoof([140, 140, 136]), 'roof');
    sc.box(5, 22, 12, 43, 33.5, 13.2, { wall: sm(WHITE), top: sm([210, 210, 206]) });
    for (let i = 0; i < 12; i++) sc.cylinder(6.2 + i * (35.6 / 11), 32.6, 0, 12, 0.28, sm(WHITE), sm(WHITE));
    for (let i = 0; i < 4; i++) {
      const bx = 12 + i * 8;
      sc.box(bx - 0.9, 30.05, 4.5, bx + 0.9, 30.25, 11, { wall: signMat(FLAG_COLS[(i + 1) % FLAG_COLS.length], WHITE, rng.int(0, 9999), 4.5, 11, false) });
    }
    // Plaza: long pool with jets, lamps, trees, taxis.
    poolRect(sc, 12, 36.5, 36, 42.5, [214, 208, 196]);
    for (let i = 0; i < 6; i++) jet(sc, 14.5 + i * 3.8, 39.5, 0.3, 1.4 + (i % 2) * 1.2, 0.12);
    for (const [x, y] of [[8, 39.5], [40, 39.5]] as Pt[]) lampStandard(sc, x, y, 4.6);
    for (const y of [35, 41, 45.5]) { tree(sc, rng, 3.5, y, 0.55); tree(sc, rng, 44.5, y, 0.55); }
    for (const [x, y] of [[4, 5], [44, 5], [4, 16], [44, 16]] as Pt[]) tree(sc, rng, x, y, 0.6);
    carAt(sc, rng, 18, 44.3, 0, [240, 192, 28]);
    limo(sc, 30, 44.3, 0, [24, 24, 28]);
    crowd(sc, rng, 8, 31, 40, 35.5, 10);
  }
}

// ======================================================================= NEEDLE TOWER

/** Vertical glass strip on a tapered shaft at angle a (elevator runs), with lit cabins. */
function elevatorStrip(sc: Scene, cx: number, cy: number, a: number, r0: number, z0: number, r1: number, z1: number, w: number): void {
  const ca = Math.cos(a), sa = Math.sin(a), tx = -sa * w / 2, ty = ca * w / 2;
  const m: Material = (ctx, out) => {
    if (fr(ctx.s / w) < 0.12) { set(out, [210, 214, 218]); return; }
    const cab = fr((ctx.t + a * 13) / 37) < 0.05;
    set(out, cab ? [250, 236, 190] : [90, 130, 160], 0.85 + fr(ctx.t / 3.5) * 0.25);
    if (cab) glow(out, WARM);
  };
  const e = 0.18;
  sc.poly([[cx + ca * (r0 + e) + tx, cy + sa * (r0 + e) + ty, z0], [cx + ca * (r0 + e) - tx, cy + sa * (r0 + e) - ty, z0],
    [cx + ca * (r1 + e) - tx, cy + sa * (r1 + e) - ty, z1], [cx + ca * (r1 + e) + tx, cy + sa * (r1 + e) + ty, z1]], m, 'side',
  [[0, z0], [w, z0], [w, z1], [0, z1]], [ca, sa, (r0 - r1) / (z1 - z0)]);
}

function needleTower(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  const conc: RGB = [214, 212, 206];
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: inEll(c, c, 14.8, 14.8), m: ringPave([218, 214, 206], [204, 200, 192], c, c, 1.5) },
  ]));
  // Base pavilion ring with glass walls and three entrance canopies.
  const glassM = glazing([90, 128, 156], 5, { mullion: 1.6, lit: 0.7 });
  lathe(sc, c, c, [[11, 0], [11, 5]], 28, glassM);
  lathe(sc, c, c, [[11, 5], [11.4, 5], [11.4, 5.8], [3.2, 5.8]], 28, sm([236, 236, 232]));
  for (let k = 0; k < 3; k++) {
    const a = Math.PI / 2 + (k * TAU) / 3;
    const ex = c + Math.cos(a) * 12.4, ey = c + Math.sin(a) * 12.4;
    sc.box(ex - 1.6, ey - 1.6, 3.6, ex + 1.6, ey + 1.6, 4.0, { wall: sm([236, 236, 232]), top: sm([226, 226, 222]) });
    for (const [dx, dy] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) post(sc, ex + dx, ey + dy, 0, 3.6, 0.16, sm(STEEL));
  }
  // Flared legs and the tapered shaft with elevator strips.
  const legM = concrete(conc, 4);
  for (let k = 0; k < 3; k++) {
    const a = -Math.PI / 6 + (k * TAU) / 3;
    strut(sc, [c + Math.cos(a) * 10.2, c + Math.sin(a) * 10.2, 0], [c + Math.cos(a) * 3.0, c + Math.sin(a) * 3.0, 26], 1.3, legM, 1.0);
  }
  const shaft: Pt[] = [[4.2, 0], [3.4, 6], [2.8, 24], [2.35, 60], [2.05, 94]];
  lathe(sc, c, c, shaft, 16, concrete(conc, 5));
  for (let k = 0; k < 3; k++) elevatorStrip(sc, c, c, Math.PI / 2 + (k * TAU) / 3, 3.4, 6, 2.05, 94, 1.1);
  // Saucer: ribbed underside, glazed revolving-restaurant band, upper deck, roof.
  const under: Material = (ctx, out) => set(out, [196, 196, 192], (fr(ctx.s / 1.4) < 0.12 ? 0.86 : 1) * (0.97 + grain(ctx) * 0.05));
  lathe(sc, c, c, [[2.05, 93], [4.6, 98.6], [9.4, 102.2], [11.3, 103.6]], 24, under);
  lathe(sc, c, c, [[11.3, 103.6], [11.5, 104.3]], 24, sm([236, 236, 232]));
  const band: Material = (ctx, out) => {
    if (fr(ctx.s / 1.5) < 0.1) { set(out, [220, 222, 226]); return; }
    const h = h01(Math.floor(ctx.s / 1.5), 3, 77);
    set(out, [100, 140, 170], 0.85 + (ctx.t - 104.3) * 0.08 + (h - 0.5) * 0.1);
    glow(out, h < 0.75 ? WARM : [200, 220, 255], 0.75);
  };
  lathe(sc, c, c, [[11.5, 104.3], [12.0, 108.3]], 24, band);
  lathe(sc, c, c, [[12.0, 108.3], [12.2, 109], [8.3, 110.4]], 24, sm([236, 236, 232]));
  lathe(sc, c, c, [[8.3, 110.4], [8.3, 113]], 24, band);
  lathe(sc, c, c, [[8.3, 113], [8.6, 113.4], [4.2, 114.6], [1.4, 115.4]], 24, sm([226, 228, 230]));
  // Antenna mast with beacons.
  sc.cylinder(c, c, 115, 8, 1.1, sm([214, 214, 210]), sm([200, 200, 196]));
  sc.cylinder(c, c, 123, 9, 0.62, sm([226, 226, 222]), sm([200, 200, 196]));
  sc.cylinder(c, c, 132, 10, 0.3, sm([236, 236, 232]), sm([200, 200, 196]));
  for (const z of [123.2, 132.2]) sc.box(c - 1.3, c - 0.08, z, c + 1.3, c + 0.08, z + 0.2, { wall: sm(STEEL) });
  sc.ellipsoid(c, c, 142.3, 0.38, 0.38, 0.38, redLight);
  sc.ellipsoid(c, c, 116, 0.3, 0.3, 0.3, redLight);
  // Plaza dressing.
  for (const [x, y] of [[2.6, 2.6], [29.4, 2.6], [2.6, 29.4], [29.4, 29.4]] as Pt[]) tree(sc, rng, x, y, 0.5);
  for (const [x, y, f] of [[c, 1.4, 1], [1.4, c, 0], [S - 1.4, c, 2]] as [number, number, number][]) bench(sc, x, y, f);
  for (const [x, y] of [[5.5, 3.6], [26.5, 3.6], [3.6, 26.5], [28.4, 26.5]] as Pt[]) lampPost(sc, x, y, 4);
  crowd(sc, rng, 4, 24, 28, 29, 8);
}

// ======================================================================= GRAND ARCH

function grandArch(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: anyOf(inRect(0.5, 7, S - 0.5, 25), inRect(12, 0.5, 20, S)), m: ringPave([222, 218, 210], [206, 202, 194], c, c, 1.6) },
  ]));
  // Parabolic stainless arch with a tapering square section.
  const a = 11.8, H = 54;
  const n = 40;
  const path: Pt[] = [];
  const us: number[] = [];
  for (let i = 0; i <= n; i++) {
    const u = Math.sin(-Math.PI / 2 + (Math.PI * i) / n);
    us.push(u);
    path.push([c + a * u, H * (1 - u * u) - 0.4]);
  }
  const hw = (i: number): number => 1.0 + 1.3 * Math.pow(Math.abs(us[i]), 1.6);
  const hd = (i: number): number => 0.55 + 0.6 * Math.pow(Math.abs(us[i]), 1.6);
  sweep(sc, true, c, path, hw, hd, stainlessM(), stainlessM([198, 206, 214]));
  for (const x of [c - a, c + a]) {
    sc.box(x - 2.6, c - 2.6, 0, x + 2.6, c + 2.6, 0.6, { wall: sm(GRANITE), top: sm(scale(GRANITE, 1.1)) });
  }
  // Reflecting basin under the arch, lamps, benches, tree rows.
  const basin: Material = (ctx, out) => waterM([70, 140, 176])(ctx, out);
  prism(sc, ngon(c, c, 4.2, 16), 0, 0.45, sm([214, 208, 196]), sm([214, 208, 196]));
  prism(sc, ngon(c, c, 3.7, 16), 0.45, 0.46, sm([214, 208, 196]), basin);
  for (let k = 0; k < 6; k++) { const t = (k / 6) * TAU; jet(sc, c + Math.cos(t) * 2.2, c + Math.sin(t) * 2.2, 0.4, 1.2, 0.1); }
  jet(sc, c, c, 0.4, 2.6, 0.16);
  for (const x of [3, 9, 23, 29]) { tree(sc, rng, x, 3.2, 0.55); tree(sc, rng, x, 28.6, 0.55); }
  for (const [x, y, f] of [[6, 9, 1], [26, 9, 1], [6, 23, 3], [26, 23, 3]] as [number, number, number][]) bench(sc, x, y, f);
  for (const [x, y] of [[c - 5.5, 8.5], [c + 5.5, 8.5], [c - 5.5, 23.5], [c + 5.5, 23.5]] as Pt[]) lampStandard(sc, x, y, 4.2);
  crowd(sc, rng, 5, 10, 27, 22, 9);
}

// ======================================================================= CLOCK TOWER

function clockTowerLandmark(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  const stoneC: RGB = rng.pick([[214, 196, 160], [206, 192, 168], [196, 180, 150]] as RGB[]);
  const st = ashlar(stoneC, 0.5, 1.0);
  const spireC: RGB = [70, 92, 96];
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: anyOf(inRect(2.2, 2.2, 13.8, 13.8), inRect(6.6, 13.8, 9.4, S)), m: gridPave([212, 204, 190], [200, 192, 178], 1.6, 0.8) },
  ]));
  const x0 = c - 3.2, x1 = c + 3.2;
  sc.box(x0 - 0.5, x0 - 0.5, 0, x1 + 0.5, x1 + 0.5, 1.4, { wall: rustic(GRANITE, 0.45), top: sm(GRANITE) });
  stairs(sc, c - 1.6, x1 + 0.5, c + 1.6, x1 + 1.6, 0, 1.4, 4, 3, sm(GRANITE));
  const lancets = (b: Material): Material => {
    let m = b;
    for (const z of [6, 13.5, 21]) m = tallWindows(m, { z0: z, z1: z + 4.6, bay: 2.1, w: 0.75, glass: [52, 62, 74], frame: scale(stoneC, 1.08), arch: 'pointed', lit: 0.3, margin: 0.6 });
    return m;
  };
  sc.box(x0, x0, 1.4, x1, x1, 31, { wall: doorM(lancets(st), 1.5, 3.4, [70, 46, 34], scale(stoneC, 1.08)) });
  for (const z of [11.5, 19, 26.5]) sc.box(x0 - 0.12, x0 - 0.12, z, x1 + 0.12, x1 + 0.12, z + 0.3, { wall: sm(scale(stoneC, 1.06)) });
  // Corner buttresses with pinnacles.
  for (const [bx, by] of [[x0, x0], [x1, x0], [x0, x1], [x1, x1]] as Pt[]) {
    sc.box(bx - 0.55, by - 0.55, 0, bx + 0.55, by + 0.55, 30.4, { wall: st, top: sm(stoneC) });
    pyramidRoof(sc, bx - 0.55, by - 0.55, bx + 0.55, by + 0.55, 30.4, 2.4, sm(scale(stoneC, 0.95)));
  }
  // Clock stage, gallery, belfry with pinnacles, tall spire.
  const cz0 = 31, cz1 = 38.4;
  sc.box(x0 - 0.35, x0 - 0.35, cz0, x1 + 0.35, x1 + 0.35, cz1, { wall: clockMat(st, cz0 + 0.2, cz1 - 0.2, rng.int(0, 999), GOLD, [244, 240, 226]) });
  sc.box(x0 - 0.6, x0 - 0.6, cz1, x1 + 0.6, x1 + 0.6, cz1 + 0.5, { wall: sm(scale(stoneC, 1.06)), top: sm(stoneC) });
  balustrade(sc, x0 - 0.45, x0 - 0.45, x1 + 0.45, x1 + 0.45, cz1 + 0.5, scale(stoneC, 1.04), 0.8);
  const bz0 = cz1 + 0.5, bz1 = bz0 + 5;
  sc.box(x0 + 0.3, x0 + 0.3, bz0, x1 - 0.3, x1 - 0.3, bz1, { wall: tallWindows(st, { z0: bz0 + 0.6, z1: bz1 - 0.4, bay: 1.9, w: 0.9, glass: [34, 32, 32], frame: scale(stoneC, 1.08), arch: 'pointed', lit: 0, margin: 0.4 }) });
  for (const [bx, by] of [[x0, x0], [x1, x0], [x0, x1], [x1, x1]] as Pt[]) {
    sc.box(bx - 0.35, by - 0.35, bz0, bx + 0.35, by + 0.35, bz1 + 1, { wall: st });
    pyramidRoof(sc, bx - 0.35, by - 0.35, bx + 0.35, by + 0.35, bz1 + 1, 2.2, sm(spireC));
    sc.ellipsoid(bx, by, bz1 + 3.3, 0.14, 0.14, 0.16, sm(GOLD));
  }
  sc.box(x0 + 0.1, x0 + 0.1, bz1, x1 - 0.1, x1 - 0.1, bz1 + 0.5, { wall: sm(scale(stoneC, 1.06)), top: sm(stoneC) });
  const spire: Material = (ctx, out) => {
    const t = ctx.t;
    if (fr(t / 3.2) < 0.08) { set(out, GOLD); return; }
    set(out, spireC, (fr(ctx.s / 0.5) < 0.12 ? 0.85 : 1) * (0.96 + grain(ctx) * 0.06));
  };
  pyramidRoof(sc, x0 + 0.1, x0 + 0.1, x1 - 0.1, x1 - 0.1, bz1 + 0.5, 14.5, spire);
  for (const [dx, dy] of [[0, 1], [1, 0]] as Pt[]) {
    const lx = c + dx * 1.9, ly = c + dy * 1.9;
    sc.box(lx - (dy ? 0.55 : 0.4), ly - (dx ? 0.55 : 0.4), bz1 + 2.2, lx + (dy ? 0.55 : 0.4), ly + (dx ? 0.55 : 0.4), bz1 + 3.6, { wall: tallWindows(sm(spireC), { z0: bz1 + 2.4, z1: bz1 + 3.4, bay: 1.1, w: 0.5, glass: [34, 32, 32], frame: GOLD, arch: 'pointed', lit: 0, margin: 0.1 }) });
  }
  post(sc, c, c, bz1 + 14.5, bz1 + 17.5, 0.18, sm(GOLD));
  sc.ellipsoid(c, c, bz1 + 15.2, 0.3, 0.3, 0.3, sm(GOLD));
  // Plaza: flower beds, benches, lamps.
  for (const [x, y] of [[1.2, 1.2], [12.6, 1.2], [1.2, 12.6], [12.6, 12.6]] as Pt[]) flowerBed(sc, rng, x, y, x + 2.2, y + 2.2);
  bench(sc, c, 2.6, 1); bench(sc, 2.6, c, 0); bench(sc, S - 2.6, c, 2);
  for (const [x, y] of [[5.4, 14.6], [10.6, 14.6]] as Pt[]) lampPost(sc, x, y, 3.4);
  person(sc, rng, 11.6, 13.2, rng.pick(CLOTHES));
}

// ======================================================================= GLASS PYRAMID

function glassPyramid(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  const h0 = 5, h1 = S - 5, zf = -3.2;
  const top = layered(gridPave([226, 222, 214], [214, 210, 202], 2, 1), [{ p: inRect(0, S - 1.6, S, S), m: sidewalkM }]);
  // Ground ring around the sunken court.
  sc.ground(0, 0, S, h0, top);
  sc.ground(0, h1, S, S, top);
  sc.ground(0, h0, h0, h1, top);
  sc.ground(h1, h0, S, h1, top);
  sc.ground(h0, h0, h1, h1, ringPave([214, 206, 192], [198, 190, 176], c, c, 1.4), zf);
  const ret = ashlar(GRANITE, 0.6, 1.4);
  sc.wall(h0, h0, h1, h0, zf, 0, 0, 1, ret);
  sc.wall(h0, h1, h1, h1, zf, 0, 0, -1, ret);
  sc.wall(h0, h0, h0, h1, zf, 0, 1, 0, ret);
  sc.wall(h1, h0, h1, h1, zf, 0, -1, 0, ret);
  const rail = ironRail([150, 156, 162], 0, 1.1);
  wall2(sc, h0, h0, h1, h0, 0, 1.1, rail);
  wall2(sc, h0, h0, h0, h1, 0, 1.1, rail);
  wall2(sc, h1, h0, h1, h1, 0, 1.1, rail);
  wall2(sc, h0, h1, c - 3.2, h1, 0, 1.1, rail);
  wall2(sc, c + 3.2, h1, h1, h1, 0, 1.1, rail);
  stairs(sc, c - 3.2, h1 - 3.4, c + 3.2, h1, zf, 0, 9, 1, sm([206, 200, 190]));
  // Main glass pyramid rising out of the court, with steel hip ribs.
  const b0 = 9, b1 = S - 9, ph = 15.4;
  pyramidRoof(sc, b0, b0, b1, b1, zf, ph, latticeGlass([120, 160, 186], [214, 220, 226], 1.7, 0.45));
  const steel = sm([200, 206, 212]);
  for (const [x, y] of [[b0, b0], [b1, b0], [b0, b1], [b1, b1]] as Pt[]) strut(sc, [x, y, zf], [c, c, zf + ph], 0.22, steel);
  sc.box(b0 - 0.3, b0 - 0.3, zf, b1 + 0.3, b1 + 0.3, zf + 0.35, { wall: sm(GRANITE), top: sm(GRANITE) });
  // Court fountains and visitors.
  for (const [x, y] of [[6.8, 6.8], [25.2, 6.8], [6.8, 25.2]] as Pt[]) {
    sc.cylinder(x, y, zf, 0.45, 1.3, sm([206, 200, 190]), pool());
    jet(sc, x, y, zf + 0.3, 1.6, 0.1);
  }
  crowd(sc, rng, 6, 6, 9, 26, 3, zf);
  crowd(sc, rng, 23, 6, 26, 26, 3, zf);
  // Small pyramids and diamond fountain pools on the upper ring.
  for (const [x, y] of [[2.5, c], [S - 2.5, c], [c, 2.5]] as Pt[]) {
    sc.box(x - 1.9, y - 1.9, 0, x + 1.9, y + 1.9, 0.3, { wall: sm(GRANITE), top: sm(GRANITE) });
    pyramidRoof(sc, x - 1.7, y - 1.7, x + 1.7, y + 1.7, 0.3, 2.4, latticeGlass([120, 160, 186], [214, 220, 226], 0.9, 0.5));
  }
  for (const [x, y] of [[2.6, 2.6], [S - 2.6, 2.6], [2.6, 28.4], [S - 2.6, 28.4]] as Pt[]) fountain(sc, x, y, 2.0, 1);
  for (const [x, y] of [[9, 29.2], [23, 29.2]] as Pt[]) lampStandard(sc, x, y, 4);
  crowd(sc, rng, 6, 27.4, 26, 30, 4);
}

// ======================================================================= DOMED CAPITOL

function capitolDome(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const st = ashlar(MARBLE, 0.6, 1.5);
  const glassC: RGB = [60, 82, 102];
  sc.ground(0, 0, S, S, layered(grassM(rng, [96, 156, 62]), [
    { p: inRect(0, S - 2, S, S), m: sidewalkM },
    { p: anyOf(inRect(21, 33, 27, S - 2), onPath([[4, 39.5], [44, 39.5]], 1.6), onRing(24, 39.5, 4, 3.2, 1.4)), m: pathM },
    { p: inRect(2, 26, 46, 33), m: paving([222, 218, 208], 1.2) },
  ]));
  const z0 = 1.6, fl = 6;
  const fac = (h: number): Material => banded(tallWindows(tallWindows(st, { z0: z0 + 0.8, z1: z0 + fl - 1, bay: 3, w: 1.3, glass: glassC, frame: WHITE, arch: 'flat' }),
    { z0: z0 + fl + 0.6, z1: z0 + 2 * fl - 0.6, bay: 3, w: 1.3, glass: glassC, frame: WHITE, arch: 'round' }), [
    [0, z0, rustic([224, 220, 210])], [h - 0.9, h, sm([246, 244, 238])],
  ]);
  // Wings with small porticoes.
  for (const [x0, x1] of [[3, 16.5], [31.5, 45]]) {
    const h = 15;
    sc.box(x0, 8, 0, x1, 22, h, { wall: fac(h) });
    sc.flat(x0, 8, x1, 22, h, gravelRoof([170, 168, 164]), 'roof');
    balustrade(sc, x0 + 0.15, 8.15, x1 - 0.15, 21.85, h, MARBLE, 0.8);
    const xm = (x0 + x1) / 2;
    portico(sc, xm - 4.2, xm + 4.2, 22, 25, z0, h - 1.8, 4, 0.4, MARBLE, metalRoof([200, 200, 196]), undefined, true, 2.6);
  }
  // Central block with grand portico and steps.
  const hc = 18;
  sc.box(16, 6, 0, 32, 24, hc, { wall: fac(hc) });
  sc.flat(16, 6, 32, 24, hc, gravelRoof([170, 168, 164]), 'roof');
  balustrade(sc, 16.15, 6.15, 31.85, 23.85, hc, MARBLE, 0.9);
  portico(sc, 17, 31, 24, 29, z0, hc - 2.4, 8, 0.5, MARBLE, metalRoof([200, 200, 196]), undefined, true, 0);
  stairs(sc, 15.5, 29, 32.5, 33.4, 0, z0, 6, 3, sm([232, 228, 220]));
  for (const x of [14.8, 33.2]) sc.box(x - 0.7, 28.6, 0, x + 0.7, 33.4, z0 + 0.6, { wall: sm(MARBLE), top: sm(MARBLE) });
  // Great dome: attic, drum, peristyle, balustrade, upper drum, ribbed dome, lantern, figure.
  const dx = 24, dy = 15;
  sc.box(18, 9, hc, 30, 21, hc + 2.2, { wall: banded(sm(MARBLE), [[hc + 1.8, hc + 2.2, sm(WHITE)]]), top: sm(MARBLE) });
  const d0 = hc + 2.2;
  sc.cylinder(dx, dy, d0, 3, 6.6, st, sm(MARBLE));
  const p0 = d0 + 3, p1 = p0 + 7.5;
  sc.cylinder(dx, dy, p0, p1 - p0, 6.2, cylWin(st, 6.2, 1, 6.2, 16, 1, glassC, WHITE, 0.6, true));
  colRing(sc, dx, dy, 7.2, p0, p1, 20, 0.3, MARBLE);
  lathe(sc, dx, dy, [[6.6, p1], [7.8, p1], [7.8, p1 + 1], [6.6, p1 + 1]], 28, sm(WHITE));
  sc.cylinder(dx, dy, p1 + 1, 2.4, 6.3, cylWin(st, 6.3, 0.5, 1.9, 24, 0.5, glassC, WHITE, 0.6), sm(MARBLE));
  const dz = p1 + 3.4;
  sc.ellipsoid(dx, dy, dz, 6.3, 6.3, 8, domeM([244, 242, 236], 20, [214, 212, 206]));
  const lz = dz + 7.6;
  sc.cylinder(dx, dy, lz, 2.8, 1.3, cylWin(sm(WHITE), 1.3, 0.4, 2.3, 8, 0.4, glassC, WHITE, 0.9, true), sm(WHITE));
  colRing(sc, dx, dy, 1.45, lz, lz + 2.8, 8, 0.1, WHITE);
  sc.ellipsoid(dx, dy, lz + 2.8, 1.4, 1.4, 1.2, sm(WHITE));
  figure(sc, dx, dy, lz + 3.8, 2.4, bronzeM());
  // Lawn: trees, flags, lamps.
  for (const y of [35, 41, 45]) { tree(sc, rng, 4, y, 0.6); tree(sc, rng, 44, y, 0.6); }
  for (const x of [12, 36]) { tree(sc, rng, x, 36, 0.55); tree(sc, rng, x, 44, 0.55); }
  flagpole(sc, 17, 31.5, 10, rng.pick(FLAG_COLS), WHITE);
  flagpole(sc, 29, 31.5, 10, rng.pick(FLAG_COLS), WHITE);
  for (const x of [19.5, 28.5]) lampStandard(sc, x, 36.5, 4.2);
  for (const [x, y] of [[4, 4], [44, 4], [24, 2.6]] as Pt[]) tree(sc, rng, x, y, 0.6);
  crowd(sc, rng, 8, 27, 40, 32.5, 8);
}

// ======================================================================= LIGHTHOUSE

function lighthouse(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const rockC: RGB = [128, 124, 118];
  const lx = 5.6, ly = 5.8;
  sc.ground(0, 0, S, S, layered(grassM(rng, [110, 150, 70]), [
    { p: (x, y) => x + y < 9.5, m: gravelM([214, 196, 150]) },
    { p: anyOf(inRect(10.6, 13.6, 12.0, S), onPath([[6.5, 9.5], [9.2, 11.5]], 1.0)), m: gravelM([206, 196, 176]) },
    { p: inEll(lx, ly, 4.2, 4.2), m: gravelM([160, 154, 146]) },
  ]));
  // Rocks along the shore side.
  const rockM = (k: number): Material => (ctx, out) => set(out, rockC, (0.82 + k * 0.2) * (0.92 + grain(ctx) * 0.14) + (ctx.n[2] > 0.6 ? 0.08 : 0));
  for (const [x, y, r] of [[1.6, 2.0, 1.2], [2.6, 1.0, 0.7], [1.2, 5.0, 0.8], [4.6, 1.0, 0.75], [1.2, 8.6, 0.9], [8.6, 1.2, 0.85], [1.0, 12.4, 0.7], [12.2, 1.0, 0.7], [9.4, 3.6, 0.6]] as [number, number, number][]) {
    sc.ellipsoid(x, y, 0.1, r, r * 0.9, r * 0.75, rockM(h01(Math.floor(x * 10), Math.floor(y * 10), 3)));
  }
  // Tower: stone base, striped tapered shaft, gallery, lantern, cap.
  prism(sc, ngon(lx, ly, 2.9, 8), 0, 1.6, ashlar([196, 190, 180], 0.4, 0.8), sm([200, 194, 184]));
  const zt = 21;
  const stripes: Material = (ctx, out) => {
    const red = fr((ctx.t - 1.6) / 6.6) < 0.5;
    const win = Math.abs(fr(ctx.s / 9) - 0.2) < 0.03 && [6, 11, 16].some((z) => ctx.t > z && ctx.t < z + 1.1);
    if (win) { set(out, [40, 46, 56]); glow(out, WARM, 0.5); return; }
    set(out, red ? [196, 40, 36] : [244, 242, 236], 0.96 + grain(ctx) * 0.06);
  };
  lathe(sc, lx, ly, [[2.25, 1.6], [1.55, zt]], 16, stripes);
  lathe(sc, lx, ly, [[1.5, zt], [2.5, zt], [2.5, zt + 0.45], [1.4, zt + 0.45]], 16, sm([40, 42, 46]));
  sc.cylinder(lx, ly, zt + 0.45, 0.7, 1.45, sm([40, 42, 46]));
  const lamp: Material = (ctx, out) => {
    if (fr(((ctx.s + Math.PI) / TAU) * 8) < 0.1 || ctx.t < 0.15) { set(out, [40, 42, 46]); return; }
    set(out, [255, 240, 170]);
    glow(out, [255, 236, 160]);
    out.unlit = true;
  };
  sc.cylinder(lx, ly, zt + 1.15, 2.3, 1.15, lamp);
  lathe(sc, lx, ly, [[2.4, zt + 0.45], [2.4, zt + 1.4]], 20, railM([40, 42, 46], zt + 0.45, 0.95, 0.5));
  sc.cone(lx, ly, zt + 3.4, 1.6, 1.55, sm([180, 36, 32]));
  sc.ellipsoid(lx, ly, zt + 5.15, 0.3, 0.3, 0.3, sm([40, 42, 46]));
  post(sc, lx, ly, zt + 5.3, zt + 6.4, 0.08, sm([40, 42, 46]));
  // Keeper's cottage with porch, chimney and picket fence.
  const cw = windows(stucco([244, 242, 234]), standardWindows(rng, 1, { floorH: 3, bay: 2.2, winW: 1.0, winH: 1.3, glass: [60, 80, 100], frame: WHITE, door: [40, 70, 110], shutters: [40, 70, 110] }));
  sc.box(8.4, 9.0, 0, 14.6, 13.2, 3.0, { wall: cw });
  sc.gable(8.4, 9.0, 14.6, 13.2, 3.0, 2.0, true, shingles([170, 44, 40]), stucco([244, 242, 234]), 0.35);
  sc.box(12.6, 10.0, 3.0, 13.4, 10.8, 5.6, { wall: brick([150, 80, 64]), top: sm([60, 56, 52]) });
  sc.box(10.2, 13.2, 0, 12.4, 14.4, 0.3, { wall: sm([200, 196, 188]), top: sm([170, 140, 110]) });
  for (const x of [10.35, 12.25]) post(sc, x, 14.25, 0.3, 2.5, 0.12, sm(WHITE));
  sc.box(10.0, 13.0, 2.5, 12.6, 14.6, 2.65, { wall: sm(WHITE), top: sm([170, 44, 40]) });
  const picket = ironRail([244, 244, 240], 0, 1.0);
  wall2(sc, 7.6, 15.2, 10.4, 15.2, 0, 1.0, picket);
  wall2(sc, 12.2, 15.2, 15.6, 15.2, 0, 1.0, picket);
  wall2(sc, 15.6, 8.4, 15.6, 15.2, 0, 1.0, picket);
  flowerBed(sc, rng, 8.6, 13.6, 10.0, 14.6, 0, [244, 244, 240]);
  // Upturned rowboat, lobster pots, bench.
  vehicle(sc, 3.4, 11.8, 1, [[-1.6, 1.6, -0.6, 0.6, 0, 0.5, sm([200, 60, 50]), sm([196, 58, 48])], [-1.2, 1.2, -0.45, 0.45, 0.5, 0.65, sm([196, 58, 48])]]);
  sc.box(5.4, 13.2, 0, 6.2, 14.0, 0.6, { wall: sm([150, 116, 70]) });
  bench(sc, 9.6, 6.4, 3);
  shrub(sc, rng, 14.6, 6.5, 0.8);
}

// ======================================================================= GREAT WHEEL

function greatWheel(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const hx = 16, hy = 15, hz = 17.6, R = 13.2;
  const white = sm([240, 240, 236]);
  sc.ground(0, 0, S, S, layered(grassM(rng), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: anyOf(inRect(2, 6, 30, 30.4), inRect(9, 2, 23, 8)), m: gridPave([222, 214, 200], [208, 198, 182], 2, 1) },
  ]));
  // Supports: A-frame legs on both sides of the wheel.
  const legM = sm([226, 228, 230]);
  for (const sg of [-1, 1]) {
    const ys = hy + sg * 3.6, yh = hy + sg * 2.0;
    for (const dx of [-7.8, 7.8]) strut(sc, [hx + dx, ys, 0], [hx, yh, hz], 0.75, legM);
    strut(sc, [hx - 5.0, ys - sg * 0.55, 6.4], [hx + 5.0, ys - sg * 0.55, 6.4], 0.4, legM);
    for (const dx of [-7.8, 7.8]) sc.box(hx + dx - 1, ys - 1, 0, hx + dx + 1, ys + 1, 0.5, { wall: sm(GRANITE), top: sm(GRANITE) });
  }
  hcyl(sc, false, hy - 2.4, hy + 2.4, hx, hz, 0.5, sm([170, 174, 180]), sm([170, 174, 180]), 10);
  hcyl(sc, false, hy - 1.7, hy + 1.7, hx, hz, 1.1, sm([206, 210, 216]), sm([226, 228, 232]), 12);
  // Twin rims (swept rings) with bulbs, inner rings, cross rungs, spokes.
  const n = 48;
  const ring = (r: number): Pt[] => Array.from({ length: n }, (_, i) => [hx + Math.cos((i / n) * TAU) * r, hz + Math.sin((i / n) * TAU) * r] as Pt);
  const bulbs: Material = (ctx, out) => {
    if (fr(ctx.s / 1.1) < 0.3) { litOut(out, [255, 240, 190]); return; }
    set(out, [236, 236, 232], 0.97 + grain(ctx) * 0.05);
  };
  for (const y of [hy - 1.5, hy + 1.5]) {
    sweep(sc, true, y, ring(R), () => 0.32, () => 0.2, white, bulbs, true);
    sweep(sc, true, y, ring(R - 1.7), () => 0.16, () => 0.12, white, white, true);
  }
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU, ca = Math.cos(a), sa = Math.sin(a);
    if (i % 2 === 0) strut(sc, [hx + ca * R, hy - 1.5, hz + sa * R], [hx + ca * R, hy + 1.5, hz + sa * R], 0.14, white);
    const a2 = ((i + 0.5) / n) * TAU;
    for (const y of [hy - 1.5, hy + 1.5]) strut(sc, [hx + ca * (R - 1.7), y, hz + sa * (R - 1.7)], [hx + Math.cos(a2) * R, y, hz + Math.sin(a2) * R], 0.1, white);
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU + (i % 2) * 0.06;
    for (const sg of [-1, 1]) strut(sc, [hx, hy + sg * 1.6, hz], [hx + Math.cos(a) * (R - 1.7), hy + sg * 1.5, hz + Math.sin(a) * (R - 1.7)], 0.1, sm([200, 204, 210]));
  }
  // Gondolas hanging from the rim.
  const ng = 16;
  for (let k = 0; k < ng; k++) {
    const a = (k / ng) * TAU + 0.1;
    const gx = hx + Math.cos(a) * R, gz = hz + Math.sin(a) * R;
    const col = FLAG_COLS[k % FLAG_COLS.length];
    const cab: Material = (ctx, out) => {
      const t = ctx.t - (gz - 2.3);
      if (t > 0.65 && t < 1.45) { set(out, [70, 110, 140], 1.1); glow(out, WARM, 0.5); return; }
      set(out, col, 0.96 + grain(ctx) * 0.06);
    };
    strut(sc, [gx, hy, gz], [gx, hy, gz - 0.5], 0.12, sm(DARK));
    sc.box(gx - 0.9, hy - 1.15, gz - 2.3, gx + 0.9, hy + 1.15, gz - 0.5, { wall: cab, top: sm(scale(col, 0.85)) });
  }
  // Boarding platform, ticket kiosk, queue rails, lights, trees.
  sc.box(10.5, 11.4, 0, 21.5, 18.6, 1.0, { wall: sm([180, 176, 168]), top: paving([150, 120, 90], 0.6) });
  stairs(sc, 13.5, 18.6, 18.5, 20.6, 0, 1.0, 4, 3, sm([200, 196, 188]));
  for (const [x, y] of [[10.8, 11.7], [21.2, 11.7], [10.8, 18.3], [21.2, 18.3]] as Pt[]) post(sc, x, y, 1.0, 3.2, 0.18, sm(DARK));
  sc.box(10.4, 11.3, 3.2, 21.6, 12.4, 3.4, { wall: sm([200, 60, 50]), top: sm([210, 70, 56]) });
  sc.box(10.4, 17.6, 3.2, 21.6, 18.7, 3.4, { wall: sm([200, 60, 50]), top: sm([210, 70, 56]) });
  const kiosk = signMat([40, 90, 160], [255, 230, 120], rng.int(0, 9999), 2.0, 2.8);
  sc.box(23, 22, 0, 28, 25.5, 2.9, { wall: windows(stucco([240, 232, 210]), { floorH: 2.9, floors: 1, bay: 1.6, winW: 1.0, winH: 1.0, sill: 0.9, glass: [60, 80, 100], frame: WHITE, lit: 0.8 }), front: kiosk });
  sc.gable(23, 22, 28, 25.5, 2.9, 1.2, true, shingles([200, 60, 50]), stucco([240, 232, 210]), 0.3);
  for (const x of [11, 12.6]) wall2(sc, x, 20.8, x, 27, 0, 1.0, railM([200, 170, 60], 0, 1.0, 1.0));
  for (const [x, y] of [[4, 8], [28, 8], [4, 28], [28, 28.6]] as Pt[]) tree(sc, rng, x, y, 0.55);
  for (const [x, y] of [[6, 21], [26, 18]] as Pt[]) lampStandard(sc, x, y, 4);
  crowd(sc, rng, 11, 21, 21, 29, 9);
  crowd(sc, rng, 12, 13, 20, 17, 3, 1.0);
}

// ======================================================================= PAGODA GARDEN

/**
 * Square roof with concave slopes and upturned eave corners, from the inner square (half-size ri at
 * zt) to the eaves (half-size re at ze, corners lifted by lift), plus an eave fascia.
 */
function curvedRoof(sc: Scene, cx: number, cy: number, ri: number, re: number, zt: number, ze: number, lift: number, roofM: Material, fasciaM: Material): void {
  const rings = [0, 0.45, 1];
  const ring = (f: number): Vec3[] => {
    const h = ri + (re - ri) * f;
    const z = ze + (zt - ze) * (1 - f) * (1 - f);
    const cl = lift * f * f * f;
    const pts: Vec3[] = [];
    for (const [px, py] of [[1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]]) {
      const corner = px !== 0 && py !== 0;
      const k = corner ? 1 + 0.06 * f : 1;
      pts.push([cx + px * h * k, cy + py * h * k, z + (corner ? cl : 0)]);
    }
    return pts;
  };
  const R = rings.map(ring);
  for (let r = 0; r + 1 < R.length; r++) {
    const A = R[r], B = R[r + 1];
    for (let k = 0; k < 8; k++) {
      const k1 = (k + 1) % 8;
      const mx = (A[k][0] + A[k1][0] + B[k][0] + B[k1][0]) / 4 - cx, my = (A[k][1] + A[k1][1] + B[k][1] + B[k1][1]) / 4 - cy;
      const o: Vec3 = [Math.abs(mx) > Math.abs(my) ? Math.sign(mx) : 0, Math.abs(my) >= Math.abs(mx) ? Math.sign(my) : 0, 1.2];
      const sl = (p: Vec3): Pt => [Math.abs(o[0]) > 0 ? p[1] : p[0], p[2] * 2];
      sc.poly([A[k], A[k1], B[k1]], roofM, 'roof', [sl(A[k]), sl(A[k1]), sl(B[k1])], o);
      sc.poly([A[k], B[k1], B[k]], roofM, 'roof', [sl(A[k]), sl(B[k1]), sl(B[k])], o);
    }
  }
  const E = R[R.length - 1];
  for (let k = 0; k < 8; k++) {
    const k1 = (k + 1) % 8;
    const a = E[k], b = E[k1];
    const mx = (a[0] + b[0]) / 2 - cx, my = (a[1] + b[1]) / 2 - cy;
    const o: Vec3 = [Math.abs(mx) > Math.abs(my) ? Math.sign(mx) : 0, Math.abs(my) >= Math.abs(mx) ? Math.sign(my) : 0, 0];
    sc.poly([[a[0], a[1], a[2] - 0.35], [b[0], b[1], b[2] - 0.35], b, a], fasciaM, 'side', [[0, a[2] - 0.35], [1, b[2] - 0.35], [1, b[2]], [0, a[2]]], o);
  }
}

/** Stone lantern: base, post, lit firebox, pyramid cap. */
function stoneLantern(sc: Scene, x: number, y: number, k = 1): void {
  const st = sm([168, 164, 156], 0.1);
  sc.box(x - 0.45 * k, y - 0.45 * k, 0, x + 0.45 * k, y + 0.45 * k, 0.3 * k, { wall: st, top: st });
  sc.cylinder(x, y, 0.3 * k, 0.8 * k, 0.16 * k, st);
  sc.box(x - 0.38 * k, y - 0.38 * k, 1.1 * k, x + 0.38 * k, y + 0.38 * k, 1.2 * k, { wall: st, top: st });
  const fire: Material = (ctx, out) => {
    if (Math.abs(ctx.s - ctx.info.len / 2) < 0.12 * k) { set(out, [255, 220, 140]); glow(out, [255, 200, 120]); out.unlit = true; return; }
    st(ctx, out);
  };
  sc.box(x - 0.28 * k, y - 0.28 * k, 1.2 * k, x + 0.28 * k, y + 0.28 * k, 1.65 * k, { wall: fire });
  pyramidRoof(sc, x - 0.55 * k, y - 0.55 * k, x + 0.55 * k, y + 0.55 * k, 1.65 * k, 0.5 * k, st);
  sc.ellipsoid(x, y, 2.2 * k, 0.1 * k, 0.1 * k, 0.12 * k, st);
}

function pagodaGarden(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const px = 12, py = 12.5;
  const pond = anyOf(inEll(23.5, 22.5, 6.2, 4.2), inEll(19.5, 26.5, 4.2, 2.8), inEll(27.5, 18.5, 3, 3));
  const pondEdge = anyOf(inEll(23.5, 22.5, 6.9, 4.9), inEll(19.5, 26.5, 4.9, 3.5), inEll(27.5, 18.5, 3.7, 3.7));
  const stones: Pt[] = [[13, 30.5], [12.4, 28.6], [13.3, 26.8], [12.6, 25], [13.2, 23.2], [12.5, 21.4], [13, 19.6]];
  const rocks: [number, number, number][] = [[5, 21, 1], [19.5, 7.5, 0.8], [3.8, 4.5, 0.7]];
  sc.ground(0, 0, S, S, layered(grassM(rng, [96, 140, 64]), [
    { p: (x, y) => stones.some(([sx, sy]) => Math.hypot(x - sx, (y - sy) * 1.2) < 0.75), m: sm([176, 172, 164], 0.12) },
    { p: pond, m: waterM([60, 112, 120]) },
    { p: pondEdge, m: gravelM([150, 144, 132]) },
    { p: anyOf(inRect(2.2, 2.2, 21.8, 22.6), inRect(11.6, 22.6, 14, S)), m: rakedM([214, 208, 192], rocks) },
  ]));
  // Stone platform and five tiers.
  sc.box(px - 6.2, py - 6.2, 0, px + 6.2, py + 6.2, 0.5, { wall: ashlar([180, 176, 168], 0.25, 0.8), top: sm([190, 186, 178]) });
  sc.box(px - 5.4, py - 5.4, 0.5, px + 5.4, py + 5.4, 1.1, { wall: ashlar([180, 176, 168], 0.3, 0.8), top: gridPave([196, 192, 184], [186, 182, 174], 1, 1) });
  stairs(sc, px - 1.2, py + 5.4, px + 1.2, py + 6.9, 0, 1.1, 3, 3, sm([186, 182, 174]));
  const roofM = tiles([64, 70, 74]);
  const fascia = sm([150, 46, 36]);
  const postC: RGB = [168, 46, 34], panelC: RGB = [236, 226, 200];
  const wallM = (h: number, z0: number): Material => (ctx, out) => {
    const len = ctx.info.len;
    const t = ctx.t - z0;
    const pw = Math.max(0.22, 0.5 / ctx.res);
    if (ctx.s < pw || ctx.s > len - pw || Math.abs(ctx.s - len / 3) < pw * 0.6 || Math.abs(ctx.s - (2 * len) / 3) < pw * 0.6 || t > h - 0.35) { set(out, postC, 0.95 + grain(ctx) * 0.08); return; }
    if (Math.abs(ctx.s - len / 2) < len / 6 - pw && t > 0.25 && t < h - 0.6) {
      const lat = fr(ctx.s / 0.3) < 0.3 || fr(t / 0.3) < 0.3;
      set(out, lat ? [90, 40, 30] : [255, 214, 150], lat ? 1 : 0.9);
      if (!lat) glow(out, WARM, 0.6);
      return;
    }
    set(out, panelC, 0.96 + grain(ctx) * 0.06);
  };
  let zb = 1.1;
  for (let i = 0; i < 5; i++) {
    const a = 3.9 - 0.45 * i;
    const h = i === 0 ? 3.6 : 2.5;
    sc.box(px - a, py - a, zb, px + a, py + a, zb + h, { wall: wallM(h, zb) });
    const re = a + 2.5 - 0.12 * i;
    const ze = zb + h - 0.05;
    const last = i === 4;
    const ri = last ? 0.35 : 3.9 - 0.45 * (i + 1) + 0.15;
    const zt = ze + (last ? 3.0 : 1.5);
    curvedRoof(sc, px, py, ri, re, zt, ze, 1.3, roofM, fascia);
    if (!last) sc.box(px - ri, py - ri, ze, px + ri, py + ri, zt + 0.05, { wall: sm(postC), top: sm(postC) });
    zb = zt - 0.1;
  }
  // Finial: base, ringed pole, jewel.
  sc.cylinder(px, py, zb, 0.6, 0.5, sm([110, 100, 80]), sm([110, 100, 80]));
  sc.cylinder(px, py, zb + 0.6, 6.4, 0.15, sm([150, 130, 80]));
  for (let k = 0; k < 7; k++) sc.cylinder(px, py, zb + 1.2 + k * 0.62, 0.14, 0.5 - k * 0.03, sm([170, 146, 84]), sm([190, 164, 96]));
  sc.ellipsoid(px, py, zb + 7.2, 0.32, 0.32, 0.42, sm(GOLD));
  // Arched vermilion bridge over the pond.
  const red = sm([196, 52, 38]);
  const bp: Pt[] = [];
  for (let i = 0; i <= 12; i++) { const x = 16.5 + (i / 12) * 14; bp.push([x, 0.15 + 1.5 * (1 - ((x - 23.5) / 7) ** 2)]); }
  sweep(sc, true, 22.5, bp, () => 0.16, () => 1.0, sm([150, 110, 70]), red);
  for (const yy of [21.55, 23.45]) {
    sweep(sc, true, yy, bp.map(([x, z]) => [x, z + 0.95] as Pt), () => 0.07, () => 0.07, red);
    for (let i = 1; i < 12; i += 2) post(sc, bp[i][0], yy, bp[i][1], bp[i][1] + 0.95, 0.12, red);
  }
  // Lanterns, rocks, trees, wall and gate.
  for (const [x, y] of [[4.5, 21.5], [20.3, 4.4], [16.4, 28.6], [28.6, 12.5]] as Pt[]) stoneLantern(sc, x, y, 1.1);
  for (const [x, y, r] of rocks) sc.ellipsoid(x, y, 0.1, r, r * 0.85, r * 0.7, sm([140, 136, 128], 0.14));
  for (const [x, y, r] of [[17.5, 19.2, 0.6], [29.5, 23, 0.5], [16, 24.8, 0.45]] as [number, number, number][]) sc.ellipsoid(x, y, 0.05, r, r * 0.9, r * 0.6, sm([140, 136, 128], 0.14));
  roundTree(sc, 27.5, 4.5, 0, 6.5, 2.4, [196, 70, 40], 7);
  roundTree(sc, 4.2, 28, 0, 5.8, 2.2, [226, 150, 170], 8);
  roundTree(sc, 28.4, 28.6, 0, 6, 2.2, [210, 110, 40], 9);
  pine(sc, rng, 25, 9.5, 8, 2.2);
  pine(sc, rng, 7, 26.5, 6.5, 1.8);
  pine(sc, rng, 2.8, 13, 7, 1.7);
  for (const [x, y] of [[20.5, 14.5], [8.5, 23.5], [29, 8.5]] as Pt[]) shrub(sc, rng, x, y, 0.9, [70, 120, 60]);
  const wallW: Material = banded(stucco([236, 230, 216]), [[1.2, 1.6, sm([60, 64, 68])]]);
  sc.box(0.4, 0.4, 0, S - 0.4, 0.9, 1.6, { wall: wallW, top: sm([60, 64, 68]) });
  sc.box(0.4, 0.9, 0, 0.9, S - 2.2, 1.6, { wall: wallW, top: sm([60, 64, 68]) });
  for (const x of [11.4, 14.6]) post(sc, x, 30.6, 0, 3.2, 0.32, sm([150, 46, 36]));
  sc.box(10.8, 30.2, 3.0, 15.2, 31.0, 3.3, { wall: sm([150, 46, 36]) });
  sc.gable(10.6, 30.0, 15.4, 31.2, 3.3, 0.8, true, roofM, sm([150, 46, 36]), 0.3);
}

// ======================================================================= ARCOLOGIES

/** Open steel lattice box visible from all sides. */
function trussBox(sc: Scene, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: RGB): void {
  const m = truss(c, z0, z1);
  wall2(sc, x0, y0, x1, y0, z0, z1, m);
  wall2(sc, x0, y1, x1, y1, z0, z1, m);
  wall2(sc, x0, y0, x0, y1, z0, z1, m);
  wall2(sc, x1, y0, x1, y1, z0, z1, m);
}

/** Greenery spilling over the top of a wall band (terrace edges). */
function vines(base: Material, zTop: number, depth: number, c: RGB = [70, 124, 56]): Material {
  return (ctx, out) => {
    const d = zTop - ctx.t;
    if (d >= 0 && d < depth) {
      const col = Math.floor(ctx.s / 0.7);
      const reach = depth * (0.35 + 0.65 * h01(col, Math.floor(zTop), 61));
      if (d < reach) { set(out, c, 0.8 + grain(ctx, 3) * 0.35); return; }
    }
    base(ctx, out);
  };
}

/** Planted terrace deck: lawn with a paved walk along the edge. */
function terraceM(rng: Rng): Material {
  const g = jitter([96, 146, 62], 0.1, rng.next());
  return (ctx, out) => {
    const r = grain(ctx, 3);
    set(out, g, 0.9 + r * 0.2);
  };
}

/** Horizontal-axis wind turbine on a mast; rotor faces +y. */
function turbine(sc: Scene, x: number, y: number, z: number, h: number, L: number, phase: number): void {
  const white = sm([240, 240, 238]);
  lathe(sc, x, y, [[L * 0.06, z], [L * 0.035, z + h]], 8, white);
  sc.box(x - L * 0.08, y - L * 0.22, z + h - L * 0.05, x + L * 0.08, y + L * 0.12, z + h + L * 0.11, { wall: white, top: white });
  const hub: Vec3 = [x, y + L * 0.14, z + h + L * 0.03];
  for (let k = 0; k < 3; k++) {
    const a = phase + (k * TAU) / 3;
    strut(sc, hub, [hub[0] + Math.cos(a) * L, hub[1], hub[2] + Math.sin(a) * L], L * 0.05, white, L * 0.02);
  }
  sc.ellipsoid(hub[0], hub[1] + 0.1, hub[2], L * 0.06, L * 0.06, L * 0.06, white);
  sc.ellipsoid(x, y, z + h + L * 0.13, 0.15, 0.15, 0.15, redLight);
}

function arcoTerrace(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const tiers = 12, th = 10.5, b = 4, step = 2.1;
  sc.ground(0, 0, S, S, layered(gridPave([214, 210, 200], [202, 198, 188], 2.5, 1.25), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: anyOf(inRect(1.2, 1.2, 2.8, S - 4), inRect(S - 2.8, 1.2, S - 1.2, S - 4), inRect(1.2, 1.2, S - 1.2, 2.8)), m: waterM([70, 140, 176]) },
  ]));
  const wallC: RGB[] = [[232, 224, 206], [222, 216, 204], [236, 230, 218]];
  const glassC: RGB = [70, 104, 130];
  for (let i = 0; i < tiers; i++) {
    const x0 = b + step * i, x1 = S - b - step * i;
    const z0 = i * th, z1 = z0 + th;
    const hab = habWall(wallC[i % 3], glassC, 3.5, 0.55, 2.3);
    const office = glazing([96, 136, 160], 3.5, { mullion: 1.5, lit: 0.55, spandrel: [210, 214, 216], bandRatio: 0.2 });
    const core = glazing([110, 150, 176], 3.5, { mullion: 1.2, lit: 0.7 });
    const base = i % 4 === 3 ? office : hab;
    let wm: Material = (ctx, out) => (Math.abs(ctx.s - ctx.info.len / 2) < 3.4 ? core(ctx, out) : base(ctx, out));
    if (i === 0) {
      const inner = wm;
      wm = (ctx, out) => {
        if (Math.abs(ctx.s - ctx.info.len / 2) < 6.5 && ctx.t < 7.5) {
          if (fr(ctx.s / 1.6) < 0.08 || ctx.t > 7.2) { set(out, [220, 220, 216]); return; }
          set(out, [96, 130, 156], 0.9 + ctx.t * 0.03); glow(out, WARM, 0.8); return;
        }
        inner(ctx, out);
      };
    }
    sc.box(x0, x0, z0, x1, x1, z1, { wall: vines(wm, z1, 1.6) });
    if (i === tiers - 1) break;
    sc.flat(x0, x0, x1, x1, z1, terraceM(rng), 'roof');
    // Planter hedges along the terrace edge and small trees.
    const e = 0.15, hw = 0.65, hz = 0.9;
    hedge(sc, x0 + e, x0 + e, x1 - e, x0 + e + hw, hz, z1, [64, 116, 50]);
    hedge(sc, x0 + e, x1 - e - hw, x1 - e, x1 - e, hz, z1, [64, 116, 50]);
    hedge(sc, x0 + e, x0 + e + hw, x0 + e + hw, x1 - e - hw, hz, z1, [64, 116, 50]);
    hedge(sc, x1 - e - hw, x0 + e + hw, x1 - e, x1 - e - hw, hz, z1, [64, 116, 50]);
    const len = x1 - x0;
    const n = Math.max(2, Math.floor(len / 7.5));
    const tc = (k: number): RGB => (h01(i, k, 5) > 0.85 ? [200, 120, 150] : jitter([80, 132, 58], 0.2, h01(k, i, 9)));
    for (let k = 0; k < n; k++) {
      const f = x0 + 2.2 + ((len - 4.4) * (k + 0.5)) / n;
      const m = x0 + step * 0.55;
      const M = x1 - step * 0.55;
      roundTree(sc, f, m, z1, 3.2, 1.05, tc(k), 7);
      roundTree(sc, f, M, z1, 3.2, 1.05, tc(k + 50), 7);
      roundTree(sc, m, f, z1, 3.2, 1.05, tc(k + 100), 7);
      roundTree(sc, M, f, z1, 3.2, 1.05, tc(k + 150), 7);
    }
  }
  // Crown: garden roof, glass dome, solar wings, mast.
  const zt = tiers * th, x0 = b + step * (tiers - 1), x1 = S - x0;
  sc.flat(x0, x0, x1, x1, zt, terraceM(rng), 'roof');
  sc.ellipsoid(S / 2, S / 2, zt, 3.6, 3.6, 3.4, latticeGlass([130, 170, 196], [226, 230, 234], 0.9, 0.5));
  for (const [ax, ay] of [[x0 + 1.1, x0 + 1.1], [x1 - 1.1, x0 + 1.1], [x0 + 1.1, x1 - 1.1], [x1 - 1.1, x1 - 1.1]] as Pt[]) shrub(sc, rng, ax, ay, 0.9, [70, 124, 56], zt);
  sc.cylinder(S / 2, S / 2, zt + 3.2, 6, 0.7, sm([226, 226, 222]));
  sc.cylinder(S / 2, S / 2, zt + 9.2, 18, 0.35, sm([236, 236, 232]));
  lathe(sc, S / 2, S / 2, [[0.6, zt + 12], [2.6, zt + 12], [2.6, zt + 12.6], [0.6, zt + 12.6]], 12, neon([200, 230, 255]));
  sc.ellipsoid(S / 2, S / 2, zt + 27.4, 0.4, 0.4, 0.4, redLight);
  // Plaza: trees, lamps, crowds, cascade fountains at the entrances.
  for (const [x, y] of [[S / 2, S - 2.8], [2.6, S / 2], [S - 2.6, S / 2]] as Pt[]) fountain(sc, x, y, 1.0, 1);
  for (const [x, y] of [[3.4, S - 3.4], [S - 3.4, S - 3.4]] as Pt[]) tree(sc, rng, x, y, 0.55);
  for (const x of [12, 20, 44, 52]) lampPost(sc, x, S - 2.6, 4);
  crowd(sc, rng, 8, S - 3.4, S - 8, S - 1.8, 10);
}

function arcoForest(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  sc.ground(0, 0, S, S, layered(grassM(rng, [92, 146, 60]), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: inEll(55, 55, 6, 4.5), m: waterM([64, 126, 140]) },
    { p: anyOf(onPath([[c, S], [c, c]], 3), onRing(c, c, 29.5, 29.5, 2.2), onPath([[0, 8], [8, 8], [12, 12]], 2)), m: pathM },
  ]));
  // Organic podium with a planted roof.
  const podM = (ctx: ShadeCtx, out: ShadeOut): void => {
    const f = Math.floor(ctx.t / 3.6), tf = ctx.t - f * 3.6;
    if (tf < 0.9) { set(out, [80, 132, 58], 0.8 + grain(ctx, 3) * 0.35); return; }
    const h = h01(Math.floor(ctx.s / 1.6), f, 33);
    set(out, [90, 128, 150], 0.88 + (tf / 3.6) * 0.2 + (h - 0.5) * 0.1);
    if (h < 0.6) glow(out, WARM, 0.7);
  };
  lathe(sc, c, c, [[27, 0], [27.6, 3.6], [26.6, 7.2], [24.6, 9]], 28, podM);
  lathe(sc, c, c, [[24.6, 9], [0, 9]], 28, terraceM(rng));
  // Three organic towers wrapped in planted balconies.
  const towers: [number, number, number, number][] = [[28, 30, 9.5, 172], [40.5, 37.5, 7.4, 132], [37, 21.5, 6.4, 100]];
  const towerM = (ctx: ShadeCtx, out: ShadeOut): void => {
    const f = Math.floor(ctx.t / 3.6), tf = ctx.t - f * 3.6;
    const col = Math.floor(ctx.s / 2.4);
    const green = h01(col, Math.floor(f / 3), 71) < 0.3;
    if (tf < 0.8 || (green && tf < 2.6)) { set(out, [74, 128, 56], 0.78 + grain(ctx, 5) * 0.4); return; }
    const h = h01(col, f, 37);
    set(out, [96, 132, 150], 0.86 + (tf / 3.6) * 0.22 + (h - 0.5) * 0.12);
    if (h < 0.5) glow(out, h < 0.12 ? [200, 220, 255] : WARM, 0.7);
  };
  const rAt = (R: number, H: number, z: number): number => R * (1 + 0.1 * Math.sin((z / H) * Math.PI * 3)) * (1 - 0.32 * (z / H) ** 2);
  for (const [tx, ty, R, H] of towers) {
    const prof: Pt[] = [];
    for (let k = 0; k <= 10; k++) { const z = 9 + ((H - 9) * k) / 10; prof.push([rAt(R, H, z), z]); }
    const rt = rAt(R, H, H);
    prof.push([rt * 0.85, H + 2.4], [rt * 0.45, H + 4.2], [0, H + 4.8]);
    lathe(sc, tx, ty, prof, 16, towerM);
    // Balcony foliage clumps spiralling up the tower.
    for (let z = 15; z < H - 4; z += 6) {
      const r = rAt(R, H, z) + 0.5;
      const n = Math.max(4, Math.round((TAU * r) / 5.6));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * TAU + z * 0.29;
        const rr = 1.5 + h01(k, Math.floor(z), 3) * 0.8;
        const col = jitter([72, 128, 54], 0.25, h01(Math.floor(z), k, 7));
        sc.ellipsoid(tx + Math.cos(a) * r, ty + Math.sin(a) * r, z, rr, rr, rr * 0.75, foliage(col, 3));
      }
    }
    // Sky-garden discs.
    for (const f of [0.38, 0.66]) {
      const z = H * f, r = rAt(R, H, z) + 2.6;
      sc.cylinder(tx, ty, z - 0.6, 0.6, r, sm([226, 226, 220]), foliage([88, 140, 60], 9));
    }
    turbine(sc, tx, ty, H + 4.6, 9, R * 0.75, H * 0.1);
  }
  // Planted sky bridges between the towers.
  const bridge = (a: Vec3, b2: Vec3): void => {
    strut(sc, a, b2, 3.2, glazing([110, 150, 170], 3.5, { lit: 0.6 }), 3.0);
    for (let k = 1; k < 4; k++) {
      const f = k / 4;
      shrub(sc, rng, a[0] + (b2[0] - a[0]) * f, a[1] + (b2[1] - a[1]) * f, 1.0, [76, 130, 56], a[2] + 1.4);
    }
  };
  bridge([28, 30, 64], [40.5, 37.5, 64]);
  bridge([28, 30, 92], [40.5, 37.5, 92]);
  bridge([28, 30, 48], [37, 21.5, 48]);
  bridge([40.5, 37.5, 78], [37, 21.5, 78]);
  // Podium-roof trees and turbines; park trees around.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + 0.4;
    const x = c + Math.cos(a) * 21.5, y = c + Math.sin(a) * 21.5;
    if (k % 3 === 0) turbine(sc, x, y, 9, 8, 3.4, k);
    else roundTree(sc, x, y, 9, 4.6, 1.6, jitter([82, 134, 58], 0.2, h01(k, 1, 2)), 7);
  }
  for (const [x, y] of [[3.6, 3.6], [3.6, 20], [3.6, 44], [3.6, 60], [60, 3.6], [60, 22], [44, 60.2], [20, 60.2], [12, 3.4], [48, 3.4]] as Pt[]) tree(sc, rng, x, y, 0.7);
  crowd(sc, rng, 28, 52, 36, 62, 8);
}

function arcoSpire(sc: Scene, rng: Rng): void {
  const S = sc.S, c = S / 2;
  sc.ground(0, 0, S, S, layered(gridPave([218, 216, 212], [204, 202, 198], 3, 1.5), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: anyOf(inRect(2, 2, 10, 10), inRect(S - 10, 2, S - 2, 10), inRect(2, S - 10, 10, S - 3), inRect(S - 10, S - 10, S - 2, S - 3)), m: waterM([70, 140, 176]) },
  ]));
  const glass = glazing([120, 160, 190], 3.6, { mullion: 1.4, lit: 0.6, spandrel: [200, 210, 220], bandRatio: 0.14 });
  const glass2 = glazing([90, 130, 170], 3.6, { mullion: 1.6, lit: 0.55 });
  const white = sm([236, 238, 240]);
  // Stepped octagonal podium.
  prism(sc, ngon(c, c, 28, 8), 0, 9, glass2, gravelRoof([170, 174, 178]));
  prism(sc, ngon(c, c, 23.5, 8), 9, 16, glass, white);
  // Central spire with setback tiers and lit balcony rings.
  const segs: [number, number, number, number][] = [[18, 16, 16.2, 42], [14.4, 42, 13.4, 72], [11.6, 72, 10.5, 102], [8.8, 102, 7.6, 130], [6, 130, 4.8, 154], [3.4, 154, 1.9, 172]];
  for (let k = 0; k < segs.length; k++) {
    const [r0, z0, r1, z1] = segs[k];
    lathe(sc, c, c, [[r0, z0], [r1, z1]], 16, glass);
    const rn = k + 1 < segs.length ? segs[k + 1][0] : 0.6;
    lathe(sc, c, c, [[r1, z1], [r1 + 1.4, z1 - 0.2], [r1 + 1.4, z1 + 0.6], [rn, z1 + 0.6]], 16, (ctx, out) => {
      if (ctx.t < z1 + 0.35 && ctx.t > z1 - 0.1) { litOut(out, [210, 236, 255]); return; }
      set(out, [232, 236, 240], 0.97 + grain(ctx) * 0.05);
    });
  }
  sc.cylinder(c, c, 172.6, 8, 0.9, white);
  sc.cylinder(c, c, 180.6, 24, 0.4, white);
  for (const z of [186, 194]) sc.cylinder(c, c, z, 0.4, 0.9, neon([210, 236, 255]), neon([210, 236, 255]));
  sc.ellipsoid(c, c, 205, 0.5, 0.5, 0.5, redLight);
  // Satellite towers on the axes, joined to the spire by sky bridges.
  const sats: [number, number, number][] = [[c + 21, c, 96], [c - 21, c, 84], [c, c + 21, 72], [c, c - 21, 112]];
  for (const [sx, sy, H] of sats) {
    lathe(sc, sx, sy, [[5.6, 0], [5.2, H * 0.6], [4.4, H]], 12, glass2);
    lathe(sc, sx, sy, [[4.4, H], [5.0, H], [5.0, H + 0.8], [3.6, H + 0.8], [0.5, H + 9]], 12, white);
    sc.cylinder(sx, sy, H + 9, 6, 0.2, white);
    sc.ellipsoid(sx, sy, H + 15.2, 0.3, 0.3, 0.3, redLight);
    for (const z of [44, 68, 92]) {
      if (z + 6 > H) continue;
      const alongX = sy === c;
      const rS = segs.find(([, z0, , z1]) => z >= z0 && z <= z1);
      const rc = rS ? rS[0] + ((rS[2] - rS[0]) * (z - rS[1])) / (rS[3] - rS[1]) : 10;
      const bridgeM = glazing([150, 190, 220], 4, { mullion: 1.2, lit: 0.8 });
      if (alongX) {
        const a0 = sx > c ? c + rc - 0.6 : sx + 4.8, a1 = sx > c ? sx - 4.8 : c - rc + 0.6;
        sc.box(a0, sy - 1.6, z, a1, sy + 1.6, z + 4, { wall: bridgeM, top: white });
      } else {
        const a0 = sy > c ? c + rc - 0.6 : sy + 4.8, a1 = sy > c ? sy - 4.8 : c - rc + 0.6;
        sc.box(sx - 1.6, a0, z, sx + 1.6, a1, z + 4, { wall: bridgeM, top: white });
      }
    }
  }
  // Plaza dressing.
  for (const [x, y] of [[6, 6], [S - 6, 6], [6, S - 6.5], [S - 6, S - 6.5]] as Pt[]) jet(sc, x, y, 0, 3.2, 0.25);
  for (const x of [14, 50]) { tree(sc, rng, x, S - 3.4, 0.5); lampPost(sc, x + 4, S - 2.6, 4); }
  crowd(sc, rng, 12, S - 4, 52, S - 2, 8);
}

function arcoOrbital(sc: Scene, rng: Rng): void {
  const S = sc.S;
  const padC: RGB = [176, 174, 170];
  sc.ground(0, 0, S, S, layered(gridPave([200, 202, 204], [190, 192, 194], 4, 2), [
    { p: inRect(0, S - 1.6, S, S), m: sidewalkM },
    { p: inRect(40, 40, S - 0.6, S - 1.6), m: (ctx, out) => {
      const edge = Math.min(ctx.s - 40, ctx.t - 40, S - 0.6 - ctx.s, S - 1.6 - ctx.t);
      if (edge < 1) { set(out, fr((ctx.s + ctx.t) / 1.6) < 0.5 ? [236, 188, 32] : [40, 40, 42]); return; }
      if (Math.abs(ctx.s - 51) < 2 && ctx.t > 40 && ctx.t < 49) { set(out, [52, 48, 46], 0.9 + grain(ctx) * 0.1); return; }
      set(out, padC, 0.95 + grain(ctx) * 0.08);
    } },
    { p: inRect(3, 3, 27, 21), m: grassM(rng) },
    { p: onRing(12, 52, 5, 5, 0.6), m: sm([236, 236, 230]) },
  ]));
  // Biodome.
  sc.cylinder(19, 42, 0, 1.2, 14.6, concrete([200, 200, 196], 1.2), sm([190, 190, 186]));
  sc.ellipsoid(19, 42, 1.2, 14.2, 14.2, 12.5, geodesicM([150, 196, 176], [232, 238, 236], 1.8, 0.4));
  // Command tower with an orbital ring habitat and mast.
  const tx = 43, ty = 22;
  const towerM = (ctx: ShadeCtx, out: ShadeOut): void => {
    const f = Math.floor(ctx.t / 3.6), tf = ctx.t - f * 3.6;
    if (tf > 1.0 && tf < 2.8 && fr(ctx.s / 1.5) > 0.12) {
      const h = h01(Math.floor(ctx.s / 1.5), f, 41);
      set(out, [70, 110, 150], 0.9 + (h - 0.5) * 0.14);
      if (h < 0.55) glow(out, h < 0.15 ? [200, 230, 255] : WARM, 0.7);
      return;
    }
    set(out, [238, 240, 242], (fr(ctx.t / 18) < 0.04 ? 0.85 : 1) * (0.97 + grain(ctx) * 0.04));
  };
  lathe(sc, tx, ty, [[9, 0], [8.6, 24], [7.6, 64], [6.6, 104], [5.8, 140], [5, 152], [2.6, 158], [1.0, 162]], 16, towerM);
  const ringM = (z0: number, z1: number): Material => (ctx, out) => {
    if (ctx.t > z0 + 1.4 && ctx.t < z1 - 1.2 && fr(ctx.s / 1.4) > 0.15) { set(out, [80, 120, 160]); glow(out, WARM, 0.8); return; }
    if (Math.abs(ctx.t - z0 - 0.6) < 0.25) { litOut(out, [160, 220, 255]); return; }
    set(out, [236, 238, 242], 0.97 + grain(ctx) * 0.04);
  };
  lathe(sc, tx, ty, [[12.8, 128], [16.2, 128], [16.4, 130.5], [16.2, 133], [12.8, 133], [12.6, 130.5], [12.8, 128]], 32, ringM(128, 133));
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * TAU) / 4;
    strut(sc, [tx + Math.cos(a) * 5.5, ty + Math.sin(a) * 5.5, 130.5], [tx + Math.cos(a) * 13, ty + Math.sin(a) * 13, 130.5], 1.4, sm([220, 224, 228]));
  }
  lathe(sc, tx, ty, [[7, 81.5], [10.5, 81.5], [10.5, 85], [7, 85]], 24, ringM(81.5, 85.4));
  sc.cylinder(tx, ty, 162, 26, 0.45, sm([226, 228, 232]));
  for (const z of [170, 178]) sc.box(tx - 1.6, ty - 0.1, z, tx + 1.6, ty + 0.1, z + 0.25, { wall: sm(STEEL) });
  sc.ellipsoid(tx, ty, 188.3, 0.45, 0.45, 0.45, redLight);
  sc.ellipsoid(tx, ty, 158.5, 1.6, 1.6, 1.2, sm([240, 240, 240]));
  // Glazed link tube from the dome to the tower.
  strut(sc, [29.5, 33.5, 3.8], [36.5, 27.5, 3.8], 3.2, glazing([120, 160, 186], 3, { lit: 0.7 }), 3.2);
  // Launch pad: mount, rocket with boosters, gantry with swing arms, tanks.
  const rx = 51, ry = 53;
  sc.box(rx - 4, ry - 4, 0, rx + 4, ry + 4, 3, { wall: concrete([150, 150, 146], 1.5), top: sm([60, 60, 62]) });
  rocket(sc, rx, ry, 3.6, 2.1, 46, [40, 90, 200]);
  for (const dx of [-3.0, 3.0]) {
    sc.cylinder(rx + dx, ry, 3.4, 22, 0.95, sm([240, 240, 236]), sm(WHITE));
    sc.cone(rx + dx, ry, 25.4, 3, 0.95, sm([236, 236, 230]));
  }
  const gx0 = 55.6, gx1 = 59.6, gy0 = 49.5, gy1 = 53.5;
  for (let z = 0; z < 52; z += 4) {
    trussBox(sc, gx0, gy0, z, gx1, gy1, z + 4, [200, 60, 40]);
    sc.box(gx0 - 0.3, gy0 - 0.3, z + 3.8, gx1 + 0.3, gy1 + 0.3, z + 4, { wall: sm([170, 52, 36]), top: sm([150, 150, 150]) });
  }
  sc.box(gx0, gy0, 52, gx1, gy1, 54.5, { wall: sm([226, 226, 222]), top: sm([170, 170, 166]) });
  for (const z of [18, 32, 44]) beam(sc, [gx0, ry, z], [rx + 2.3, ry, z], 1.1, 0.8, sm([200, 60, 40]));
  sc.ellipsoid((gx0 + gx1) / 2, (gy0 + gy1) / 2, 55, 0.35, 0.35, 0.35, redLight);
  for (const [x, y] of [[44, 44], [44, 60]] as Pt[]) {
    sc.ellipsoid(x, y, 3.4, 2.6, 2.6, 2.6, sm([236, 236, 232]));
    for (const [dx, dy] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) post(sc, x + dx, y + dy, 0, 2.4, 0.25, sm(STEEL));
  }
  // Mission control with a radome, solar arrays, landing pad.
  sc.box(50, 3, 0, 61, 13, 8, { wall: ribbon(sm([232, 234, 236]), [70, 110, 150], 4, 2, 0, 0.45) });
  flatTop(sc, rng, 50, 3, 61, 13, 8, sm([232, 234, 236]), [160, 162, 164]);
  sc.ellipsoid(55.5, 8, 9.6, 3, 3, 3, (ctx, out) => set(out, [240, 240, 238], (fr(ctx.t / 1.2) < 0.08 || fr((ctx.s / TAU) * 16) < 0.06 ? 0.9 : 1) * (0.97 + grain(ctx) * 0.04)));
  for (let r = 0; r < 4; r++) {
    const y = 5 + r * 4;
    for (let x = 5; x < 25; x += 4.2) {
      post(sc, x + 1.8, y + 1, 0, 1.2, 0.15, sm(STEEL));
      sc.poly([[x, y, 1.0], [x + 3.8, y, 1.0], [x + 3.8, y + 2.2, 2.0], [x, y + 2.2, 2.0]], gridPave([40, 66, 130], [52, 80, 150], 0.7, 0.7), 'roof', undefined, [0, -1, 2]);
    }
  }
  sc.ellipsoid(12, 52, 0.25, 0.4, 0.4, 0.3, redLight);
  for (const [x, y] of [[33, 60], [36, 46], [4, 30], [30, 4]] as Pt[]) tree(sc, rng, x, y, 0.55);
  crowd(sc, rng, 20, 58, 36, 62, 6);
}

// ======================================================================= REGISTRY

type Builder = (sc: Scene, rng: Rng, v: number) => void;
const KINDS: [string, number, number, Builder][] = [
  ['mayor-house', 2, 2, mayorHouse],
  ['town-hall', 3, 2, townHall],
  ['statue', 1, 2, statuePlaza],
  ['courthouse', 2, 2, courthouse],
  ['science-center', 3, 2, scienceCenter],
  ['city-hall', 4, 2, cityHall],
  ['opera-house', 3, 2, operaHouse],
  ['needle-tower', 2, 1, needleTower],
  ['grand-arch', 2, 1, grandArch],
  ['clock-tower', 1, 1, clockTowerLandmark],
  ['pyramid', 2, 1, glassPyramid],
  ['capitol-dome', 3, 1, capitolDome],
  ['lighthouse', 1, 1, lighthouse],
  ['great-wheel', 2, 1, greatWheel],
  ['pagoda', 2, 1, pagodaGarden],
  ['arco-terrace', 4, 1, arcoTerrace],
  ['arco-forest', 4, 1, arcoForest],
  ['arco-spire', 4, 1, arcoSpire],
  ['arco-orbital', 4, 1, arcoOrbital],
];

export const REWARD_GENERATORS: BuildingGenerator[] = KINDS.map(([kind, size, variants, fn]) => ({
  kind,
  sizes: [size],
  variants,
  build: (sc, rng, _size, v) => fn(sc, rng, v),
}));
