/**
 * Disaster and emergency-response sprites (Phase 5). Every function returns a 1-tile
 * scene-style sprite whose (ox, oy) is the tile's view-top corner at its base height,
 * exactly like building sprites of size 1 (see renderScene). Frames animate in a loop.
 *
 * Everything is built from scene primitives in meters (x, y in [0, 16], z up) and
 * deterministic randomness, so a (kind, variant, frame) key always yields the same image.
 */
import { METERS_PER_TILE } from '../../shared/geom';
import { Rng, hash2 } from '../../shared/rng';
import { type RGB, mix, scale } from './color';
import { set, solid } from './materials';
import type { Material, ShadeOut, Vec3 } from './raster';
import { Scene, type SpriteImage, renderScene } from './scene';

/** Number of animation frames for each animated effect. */
export const FIRE_FRAMES = 4;
export const TORNADO_FRAMES = 6;
export const UFO_FRAMES = 4;
export const CROWD_FRAMES = 4;
export const SMOKE_FRAMES = 4;

// ------------------------------------------------------------------ small utils

const M = METERS_PER_TILE;
const TAU = Math.PI * 2;
const INV32 = 1 / 4294967296;
/** Geometry stays inside [LO, HI] meters on x and y. */
const LO = 0.3;
const HI = 15.7;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const fr = (x: number): number => x - Math.floor(x);
const wrap = (f: number, n: number): number => (((Math.round(f) % n) + n) % n);
const h01 = (a: number, b: number, seed: number): number => hash2(a, b, seed) * INV32;

/** Smooth 2D value noise in [0, 1). */
function vnoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = h01(xi, yi, seed), b = h01(xi + 1, yi, seed);
  const c = h01(xi, yi + 1, seed), d = h01(xi + 1, yi + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Like facing(), but only around the vertical axis: smooth across stacked primitives. */
function facingH(n: Vec3): number {
  const h = Math.hypot(n[0], n[1]);
  if (h < 0.2) return 1;
  return clamp01(((n[0] + n[1]) * 0.7071) / h);
}

/** How directly a view-space normal faces the camera (0 at the silhouette, 1 head-on). */
function facing(n: Vec3): number {
  const d = n[0] * 0.612 + n[1] * 0.612 + n[2] * 0.5;
  return d < 0 ? 0 : d > 1 ? 1 : d;
}

/** Emissive color (night-light buffer) plus unlit surface: reads as glowing. */
function emit(out: ShadeOut, c: RGB, k = 1): void {
  set(out, c);
  out.er = Math.min(255, c[0] * k); out.eg = Math.min(255, c[1] * k); out.eb = Math.min(255, c[2] * k);
  out.unlit = true;
}

/** Keep a primitive's center so that center +- r stays inside the tile. */
function inside(c: number, r: number): number {
  const rr = Math.min(r, (HI - LO) / 2);
  return Math.min(HI - rr, Math.max(LO + rr, c));
}

function ell(sc: Scene, x: number, y: number, z: number, rx: number, ry: number, rz: number, m: Material): void {
  const mx = (HI - LO) / 2;
  rx = Math.min(rx, mx); ry = Math.min(ry, mx);
  sc.ellipsoid(inside(x, rx), inside(y, ry), z, rx, ry, rz, m);
}

/** Box clamped into the tile. */
function bx(sc: Scene, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, wall: Material, top: Material = wall): void {
  sc.box(Math.max(LO, x0), Math.max(LO, y0), z0, Math.min(HI, x1), Math.min(HI, y1), z1, { wall, top });
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Oriented box: center c and three orthogonal half-extent vectors. */
function obox(sc: Scene, c: Vec3, a: Vec3, b: Vec3, h: Vec3, m: Material, top: Material = m): void {
  const P = (i: number, j: number, k: number): Vec3 => add(add(add(c, mul(a, i)), mul(b, j)), mul(h, k));
  const quads: [Vec3[], Vec3, Material][] = [
    [[P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1)], a, m],
    [[P(-1, -1, -1), P(-1, 1, -1), P(-1, 1, 1), P(-1, -1, 1)], mul(a, -1), m],
    [[P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1)], b, m],
    [[P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1)], mul(b, -1), m],
    [[P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)], h, top],
    [[P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1)], mul(h, -1), m],
  ];
  for (const [pts, o, mat] of quads) {
    const s0 = pts[0];
    // Face-local st in meters so patterned materials work on any orientation.
    const e1 = unit([pts[1][0] - s0[0], pts[1][1] - s0[1], pts[1][2] - s0[2]]);
    const e2 = unit([pts[3][0] - s0[0], pts[3][1] - s0[1], pts[3][2] - s0[2]]);
    const st = pts.map((p) => {
      const d: Vec3 = [p[0] - s0[0], p[1] - s0[1], p[2] - s0[2]];
      return [d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2], d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2]] as [number, number];
    });
    sc.poly(pts, mat, 'other', st, o);
  }
}

/** A beam (square section, half-width w) from p to q. */
function beam(sc: Scene, p: Vec3, q: Vec3, w: number, m: Material, roll = 0): void {
  const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-3) return;
  const dir = unit(d);
  const ref: Vec3 = Math.abs(dir[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  let u = unit(crossV(dir, ref));
  let v = unit(crossV(dir, u));
  if (roll) {
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const u2 = add(mul(u, cr), mul(v, sr));
    v = add(mul(v, cr), mul(u, -sr));
    u = u2;
  }
  obox(sc, add(p, mul(d, 0.5)), mul(d, 0.5), mul(u, w), mul(v, w), m);
}

/** Flat convex polygon (circle) decal on the ground. */
function disc(sc: Scene, cx: number, cy: number, r: number, z: number, m: Material, n = 20): void {
  const pts: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    pts.push([Math.min(15.9, Math.max(0.1, cx + Math.cos(a) * r)), Math.min(15.9, Math.max(0.1, cy + Math.sin(a) * r)), z]);
  }
  sc.poly(pts, m, 'ground');
}

/** Discard the parts of a primitive below the ground plane. */
function aboveGround(m: Material): Material {
  return (ctx, out) => {
    if (ctx.pos[2] < 0) { out.a = 0; return; }
    m(ctx, out);
  };
}

// --------------------------------------------------------------------- fire

const FIRE_RAMP: [number, RGB][] = [
  [0, [118, 22, 10]],
  [0.22, [196, 46, 16]],
  [0.42, [236, 98, 22]],
  [0.6, [252, 152, 34]],
  [0.78, [255, 206, 74]],
  [0.92, [255, 238, 150]],
  [1.0, [255, 252, 226]],
];

function fireColor(h: number): RGB {
  const x = clamp01(h);
  for (let i = 1; i < FIRE_RAMP.length; i++) {
    const [b, cb] = FIRE_RAMP[i];
    if (x <= b) {
      const [a, ca] = FIRE_RAMP[i - 1];
      return mix(ca, cb, (x - a) / (b - a));
    }
  }
  return FIRE_RAMP[FIRE_RAMP.length - 1][1];
}

/** Flame tongue surface: hot core, red tips and rims, ragged flickering edges. */
function flameMat(z0: number, H: number, seed: number, ph: number, hot = 1): Material {
  return (ctx, out) => {
    const zm = ctx.pos[2] * M;
    const f = clamp01((zm - z0) / H);
    const edge = 1 - facingH(ctx.n);
    const n = vnoise((ctx.pos[0] - ctx.pos[1]) * M * 1.1 + seed * 0.31, zm * 0.7 - ph, seed);
    if (edge > 0.55 && n < (edge - 0.55) * 2 + f * 0.4 - 0.12) { out.a = 0; return; }
    const heat = (1.1 - f * 0.8 - edge * edge * 0.6 + (n - 0.5) * 0.34) * hot;
    emit(out, fireColor(heat), 1);
  };
}

/** A wavering flame tongue: a chain of shrinking ellipsoids whose tip sways. */
function tongue(sc: Scene, x: number, y: number, z0: number, H: number, r0: number, swayX: number, swayY: number, ph: number, seed: number, hot = 1): void {
  const m = flameMat(z0, H, seed, ph, hot);
  const n = Math.max(3, Math.min(8, Math.round(H / Math.max(0.35, r0 * 0.9))));
  const step = H / n;
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n;
    const r = Math.max(0.12, r0 * Math.pow(1 - f * 0.94, 1.05));
    const w = Math.pow(f, 1.3);
    const ox = swayX * w * Math.sin(ph + f * 2.6);
    const oy = swayY * w * Math.cos(ph * 0.8 + f * 2.2);
    const rz = i === 0 ? Math.max(step * 0.75, r * 0.9) : step * 0.85;
    const zc = i === 0 ? z0 + rz * 0.85 : z0 + f * H;
    ell(sc, x + ox, y + oy, zc, r, r, rz, m);
  }
}

/** Ember: a tiny glowing spark. */
const emberMat = (c: RGB): Material => (ctx, out) => emit(out, c);

/** Flames on a burning tile. intensity 1 (starting) .. 3 (raging). */
export function renderFlames(intensity: number, frame: number, res: number): SpriteImage {
  const I = Math.max(1, Math.min(3, Math.round(intensity)));
  const f = wrap(frame, FIRE_FRAMES);
  const sc = new Scene(1, 4100 + I * 16 + f);
  const layout = new Rng(9101 + I * 7);
  const flick = new Rng(9301 + I * 31 + f * 977);
  const ph = (f / FIRE_FRAMES) * TAU;
  const maxH = [0, 4.2, 8.5, 14][I];
  const nClusters = [0, 3, 6, 10][I];
  const spread = [0, 4.2, 5.2, 5.8][I];
  // Cluster centers: deterministic, spaced, biggest blaze near the middle.
  const centers: [number, number, number][] = [];
  for (let tries = 0; centers.length < nClusters && tries < 400; tries++) {
    const a = layout.next() * TAU, d = Math.sqrt(layout.next()) * spread;
    const x = 8 + Math.cos(a) * d, y = 8 + Math.sin(a) * d * 0.95;
    const minD = I === 3 ? 2.6 : 2.4;
    if (centers.some((c) => Math.hypot(c[0] - x, c[1] - y) < minD)) continue;
    centers.push([x, y, 1 - (d / spread) * 0.45]);
  }
  let seed = 1;
  for (const [cx, cy, centrality] of centers) {
    const Hc = maxH * (0.62 + 0.38 * centrality) * (0.85 + layout.next() * 0.2) * (0.86 + flick.next() * 0.26);
    const r0 = 0.4 + Hc * 0.14;
    const sway = Hc * 0.12;
    const lp = layout.next() * TAU;
    tongue(sc, cx, cy, 0, Hc, r0, sway, sway * 0.6, ph + lp, seed++, 1.05);
    // A flicker of flame breaking off the tip.
    if (flick.chance(0.6)) {
      const tz = Hc * flick.range(1.0, 1.12), tr = 0.18 + Hc * 0.022;
      const tx = cx + sway * Math.sin(ph + lp + 2.6) * 1.1, ty = cy + sway * 0.6 * Math.cos((ph + lp) * 0.8 + 2.2);
      ell(sc, tx, ty, tz, tr, tr * 0.8, tr * 1.8, flameMat(tz - Hc * 1.4, Hc * 1.6, seed++, ph, 1.1));
    }
    // Satellite tongues around the main one.
    const nSat = I === 1 ? 2 : 3 + layout.int(0, 1);
    for (let s = 0; s < nSat; s++) {
      const a = lp + (s / nSat) * TAU + layout.range(-0.4, 0.4);
      const d = r0 * layout.range(0.7, 1.15);
      const hs = Hc * layout.range(0.38, 0.7) * (0.8 + flick.next() * 0.35);
      const sp = ph * (s % 2 === 0 ? 1 : -1) + layout.next() * TAU;
      tongue(sc, cx + Math.cos(a) * d, cy + Math.sin(a) * d, 0, hs, 0.28 + hs * 0.15, hs * 0.16, hs * 0.1, sp, seed++, 0.95);
    }
  }
  // Low licking bed between the clusters for the bigger fires.
  if (I >= 2) {
    const nBed = I === 2 ? 5 : 12;
    for (let i = 0; i < nBed; i++) {
      const a = layout.next() * TAU, d = Math.sqrt(layout.next()) * (spread + 0.6);
      const hb = maxH * layout.range(0.16, 0.3) * (0.8 + flick.next() * 0.4);
      tongue(sc, 8 + Math.cos(a) * d, 8 + Math.sin(a) * d, 0, hb, 0.35 + hb * 0.22, hb * 0.18, hb * 0.12, ph + i, seed++, 0.9);
    }
  }
  // Embers drifting up out of the fire.
  const nEmbers = [0, 4, 9, 16][I];
  for (let i = 0; i < nEmbers; i++) {
    const c = centers[i % centers.length];
    const x = c[0] + flick.range(-2.2, 2.2), y = c[1] + flick.range(-2.2, 2.2);
    const z = maxH * flick.range(0.45, 1.35);
    const r = flick.range(0.16, 0.28);
    ell(sc, x, y, z, r, r, r, emberMat(flick.chance(0.5) ? [255, 214, 96] : [255, 150, 50]));
  }
  return renderScene(sc, { k: 0, res });
}

// -------------------------------------------------------------------- smoke

const SMOKE_LO: RGB = [58, 56, 56];
const SMOKE_HI: RGB = [142, 140, 138];

function smokeMat(seed: number, z0: number, zTop: number): Material {
  return (ctx, out) => {
    const zm = ctx.pos[2] * M;
    const f = clamp01((zm - z0) / (zTop - z0));
    const sx = (ctx.pos[0] - ctx.pos[1]) * M;
    const n = vnoise(sx * 0.7, zm * 0.7, seed);
    const n2 = vnoise(sx * 2.2 + 5, zm * 2.2, seed + 7);
    const fc = facing(ctx.n);
    // Wispy, broken silhouette; the top of the plume thins out.
    if (fc < 0.34 && n2 < (0.34 - fc) * 2.8) { out.a = 0; return; }
    if (f > 0.78 && fc < 0.6 && n2 * 0.7 + n * 0.3 < (f - 0.78) * 1.5) { out.a = 0; return; }
    set(out, mix(SMOKE_LO, SMOKE_HI, f * 0.85 + (n - 0.5) * 0.3), 0.86 + n * 0.2 + (n2 - 0.5) * 0.1);
  };
}

/** A rising smoke plume (drawn above burning or just-burned tiles). */
export function renderSmoke(frame: number, res: number): SpriteImage {
  const f = wrap(frame, SMOKE_FRAMES);
  const sc = new Scene(1, 5200 + f);
  const z0 = 5, z1 = 26.5;
  const N = 7;
  const streams = 3;
  const m = smokeMat(31, z0, z1 + 3);
  for (let s = 0; s < streams; s++) {
    for (let k = -1; k <= N; k++) {
      // Everything is a function of the rise phase p, so the loop wraps seamlessly.
      const p = (k + f / SMOKE_FRAMES + s / streams) / N;
      if (p < 0 || p > 1) continue;
      const z = z0 + (z1 - z0) * p;
      const fade = p > 0.8 ? 1 - ((p - 0.8) / 0.2) * 0.5 : 1;
      const R = (1.0 + 4.0 * Math.pow(p, 0.85)) * fade;
      const bend = Math.pow(p, 1.7);
      const cx = 8 + bend * 3.2 + Math.sin(p * 6.5) * 0.4 * p;
      const cy = 8 - bend * 2.0;
      // Billows: each stream circles around the center line as it rises.
      const a = s * (TAU / streams) + p * 8.5;
      const d = R * (0.35 + 0.15 * Math.sin(p * 11 + s));
      const r = R * (0.72 + 0.2 * Math.sin(p * 13 + s * 2.3));
      ell(sc, cx + Math.cos(a) * d, cy + Math.sin(a) * d, z, r, r * 0.95, r * 0.8, m);
    }
  }
  return renderScene(sc, { k: 0, res });
}

// ------------------------------------------------------------------- rubble

/** Debris surface: base color with soot blotches that wrap around every face. */
function charMat(c: RGB, seed: number, soot = 0.5): Material {
  return (ctx, out) => {
    const p = ctx.pos;
    const a = (p[0] - p[1]) * M, b = (p[0] + p[1]) * M * 0.5 - p[2] * M;
    const n = vnoise(a * 1.1, b * 1.1, seed);
    const g = h01(ctx.px, ctx.py, seed + 3);
    let k = 0.92 + (g - 0.5) * 0.14;
    if (n < soot) k *= 0.45 + (n / soot) * 0.5;
    set(out, c, k);
  };
}

const brickChar = (seed: number, x0: number): Material => (ctx, out) => {
  const s = ctx.pos[0] * M - x0 + ctx.pos[1] * M;
  const t = ctx.pos[2] * M;
  const row = Math.floor(t / 0.24);
  const sb = Math.floor((s + (row & 1) * 0.25) / 0.5);
  const mortar = fr(t / 0.24) < 0.18;
  const n = vnoise(s * 0.9, t * 1.3, seed);
  const soot = clamp01(0.15 + t * 0.17 + (n - 0.5) * 0.9);
  const base: RGB = mortar ? [150, 140, 128] : mix([156, 78, 56], [122, 66, 50], h01(sb, row, seed));
  set(out, mix(base, [36, 32, 30], soot * 0.85), 1 + (h01(ctx.px, ctx.py, seed) - 0.5) * 0.08);
};

function scorchMat(r: number, seed: number): Material {
  return (ctx, out) => {
    const x = ctx.pos[0] * M - 8, y = ctx.pos[1] * M - 8;
    const d = Math.hypot(x, y);
    const a = Math.atan2(y, x);
    const edge = r * (0.82 + 0.22 * vnoise(a * 2.2 + 10, 3, seed) + 0.1 * Math.sin(a * 5 + seed));
    const n = vnoise(x * 0.9, y * 0.9, seed + 1);
    if (d > edge) {
      // Speckled soot beyond the edge thinning out.
      if (d > edge + 1.4 || h01(ctx.px, ctx.py, seed) > 0.45 - (d - edge) * 0.3) { out.a = 0; return; }
    }
    const ash = vnoise(x * 2.4, y * 2.4, seed + 2);
    const c: RGB = ash > 0.72 ? [112, 108, 102] : mix([34, 31, 30], [74, 68, 62], n);
    set(out, c, 0.92 + h01(ctx.px, ctx.py, seed + 9) * 0.16);
  };
}

/** A chunk of debris (yawed, tilted box) resting at height z. */
function chunk(sc: Scene, rng: Rng, x: number, y: number, z: number, s: number, m: Material, flat = 0.5): void {
  const yaw = rng.next() * TAU, tilt = rng.range(-0.45, 0.45);
  const ca = Math.cos(yaw), sa = Math.sin(yaw);
  const la = s * rng.range(0.8, 1.6), lb = s * rng.range(0.6, 1.1);
  const ax: Vec3 = [ca * la, sa * la, tilt * la];
  const by: Vec3 = [-sa * lb, ca * lb, rng.range(-0.3, 0.3) * lb];
  const hz = unit(crossV(ax, by));
  const hh = s * rng.range(flat * 0.6, flat * 1.3);
  const r = Math.max(la, lb) + 0.1;
  obox(sc, [inside(x, r), inside(y, r), z], ax, by, mul(hz[2] < 0 ? mul(hz, -1) : hz, hh), m);
}

/** Charred rubble left where a building was destroyed (4 variants). */
export function renderRubble(variant: number, res: number): SpriteImage {
  const v = wrap(variant, 4);
  const sc = new Scene(1, 6400 + v);
  const rng = new Rng(7001 + v * 97);
  disc(sc, 8, 8, 7.6, 0, scorchMat(6.4, 20 + v), 28);

  const concrete = [charMat([176, 172, 164], 11 + v, 0.4), charMat([150, 146, 140], 12 + v, 0.45), charMat([128, 124, 118], 13 + v, 0.35)];
  const brickM = charMat([150, 80, 60], 16 + v, 0.4);
  const charred = charMat([60, 52, 46], 14 + v, 0.3);
  const plank = charMat([104, 78, 56], 17 + v, 0.55);
  const steel = charMat([104, 70, 54], 15 + v, 0.3);
  const ashPile: Material = aboveGround((ctx, out) => {
    const sx = (ctx.pos[0] - ctx.pos[1]) * M;
    const n = vnoise(sx * 1.4, ctx.pos[2] * M * 2.4 + sx * 0.3, 40 + v);
    const g = h01(ctx.px, ctx.py, 41 + v);
    const c: RGB = n > 0.68 ? [116, 110, 102] : n < 0.3 ? [38, 34, 32] : [70, 64, 58];
    set(out, c, 0.9 + g * 0.18);
  });

  // A low heap of ash and crushed material in the middle.
  const hx = 8 + rng.range(-1, 1), hy = 8 + rng.range(-1, 1);
  ell(sc, hx, hy, -0.5, rng.range(4.2, 5.0), rng.range(3.8, 4.6), 2.0, ashPile);
  for (let i = 0; i < 3; i++) {
    const a = rng.next() * TAU, d = rng.range(2.0, 4.0);
    ell(sc, hx + Math.cos(a) * d, hy + Math.sin(a) * d, -0.4, rng.range(1.6, 2.6), rng.range(1.4, 2.4), rng.range(0.9, 1.4), ashPile);
  }
  const heapZ = (x: number, y: number): number => {
    const d = Math.hypot((x - hx) / 4.6, (y - hy) / 4.2);
    return d >= 1 ? 0 : 1.5 * Math.sqrt(1 - d * d) - 0.2;
  };

  // Signature piece per variant.
  if (v === 0) {
    // A lone broken brick wall with a burnt-out window, and a stub of the side wall.
    const y0 = 3.6, x0 = 3.2;
    const tops = [2.2, 3.4, 3.9, 3.6, 2.4, 2.9, 1.8, 1.0];
    const bm = brickChar(51, x0);
    const wall: Material = (ctx, out) => {
      const x = ctx.pos[0] * M, z = ctx.pos[2] * M;
      if (ctx.n[1] > 0.5 && z > 1.0 && z < 2.5 && x > 5.2 && x < 6.5) { set(out, [24, 22, 22]); return; }
      bm(ctx, out);
    };
    const cap = charMat([120, 74, 58], 52, 0.4);
    for (let i = 0; i < tops.length; i++) sc.box(x0 + i * 0.8, y0, 0, x0 + (i + 1) * 0.8, y0 + 0.4, tops[i], { wall, top: cap });
    sc.box(x0, y0 + 0.4, 0, x0 + 0.4, y0 + 1.6, 2.0, { wall: bm, top: cap });
    sc.box(x0, y0 + 1.6, 0, x0 + 0.4, y0 + 2.4, 1.1, { wall: bm, top: cap });
  } else if (v === 1) {
    // Twisted steel frame: bent columns and a sagging girder.
    const cols: [number, number, number][] = [[4.2, 4.8, 3.8], [10.4, 4.4, 3.0], [4.4, 10.8, 2.4]];
    for (const [x, y, h] of cols) {
      const lean: Vec3 = [rng.range(-0.9, 0.9), rng.range(-0.9, 0.9), 0];
      const mid: Vec3 = [x + lean[0] * 0.3, y + lean[1] * 0.3, h * 0.55];
      beam(sc, [x, y, 0], mid, 0.18, steel);
      beam(sc, mid, [x + lean[0], y + lean[1], h], 0.16, steel);
    }
    beam(sc, [4.4, 4.8, 3.5], [7.2, 4.6, 2.3], 0.16, steel);
    beam(sc, [7.2, 4.6, 2.3], [10.2, 4.5, 2.8], 0.16, steel);
    beam(sc, [5.6, 7.4, 0.3], [11.6, 9.6, 1.6], 0.17, steel, 0.4);
    beam(sc, [11.0, 6.2, 0.2], [9.0, 11.2, 1.0], 0.15, steel, 0.8);
  } else if (v === 2) {
    // A big cracked floor slab tipped onto the heap, rebar poking out.
    obox(sc, [8.6, 7.4, 1.5], [2.6, 0.4, 0.75], [-0.3, 2.0, 0], [0.08, 0.12, -0.4], concrete[1], concrete[0]);
    obox(sc, [5.2, 10.4, 0.6], [1.2, -0.6, 0.3], [0.5, 1.1, 0], [-0.06, 0.03, 0.3], concrete[2], concrete[0]);
    for (let i = 0; i < 4; i++) {
      const x = 6.2 + i * 1.4, y = 5.7 + i * 0.25;
      beam(sc, [x, y, 1.0 + i * 0.3], [x - 0.3 + rng.range(-0.4, 0.4), y - 1.1, 1.6 + i * 0.4 + rng.range(0, 0.4)], 0.07, steel);
    }
  } else {
    // Collapsed roof: dark tilted roof planes and a chimney stack.
    const roofM: Material = (ctx, out) => {
      const p = ctx.pos;
      const row = fr(((p[0] + p[1]) * M) / 0.45);
      charred(ctx, out);
      if (row < 0.25) { out.r *= 0.75; out.g *= 0.75; out.b *= 0.75; }
    };
    obox(sc, [6.8, 7.0, 1.4], [2.6, 0, -0.7], [0, 2.4, 0.5], [0.09, -0.07, 0.2], roofM);
    obox(sc, [10.0, 9.4, 1.0], [1.6, 0.4, 0.6], [-0.5, 2.0, 0], [-0.12, 0.08, 0.16], roofM);
    sc.box(10.6, 4.2, 0, 11.7, 5.3, 3.8, { wall: brickChar(62, 10.6), top: solid([30, 28, 26]) });
  }

  // Concrete chunks, bricks and charred timbers heaped over the pile.
  const nChunks = 30 + rng.int(0, 6);
  for (let i = 0; i < nChunks; i++) {
    const a = rng.next() * TAU, d = Math.pow(rng.next(), 0.7) * 6.2;
    const x = 8 + Math.cos(a) * d, y = 8 + Math.sin(a) * d;
    const s = rng.range(0.3, 0.85) * (1.1 - d / 9);
    const r = rng.next();
    const m = r < 0.5 ? rng.pick(concrete) : r < 0.68 ? brickM : r < 0.86 ? charred : plank;
    chunk(sc, rng, x, y, heapZ(x, y) + s * 0.3, s, m, m === plank ? 0.25 : 0.55);
  }
  const nTimbers = 7 + rng.int(0, 3);
  for (let i = 0; i < nTimbers; i++) {
    const a = rng.next() * TAU, d = Math.sqrt(rng.next()) * 4.6;
    const x = 8 + Math.cos(a) * d, y = 8 + Math.sin(a) * d;
    const yaw = rng.next() * TAU, len = rng.range(1.8, 3.6);
    const dx = Math.cos(yaw) * len / 2, dy = Math.sin(yaw) * len / 2;
    const za = heapZ(x - dx, y - dy) + 0.15, zb = heapZ(x + dx, y + dy) + rng.range(0.15, 1.4);
    beam(sc, [x - dx, y - dy, za], [x + dx, y + dy, zb], rng.range(0.11, 0.18), rng.chance(0.7) ? charred : plank, rng.next());
  }
  return renderScene(sc, { k: 0, res });
}

// ------------------------------------------------------------------ tornado

/** Horizontal light direction for cylindrical shading (matches raster LIGHT). */
const LH: [number, number] = [-0.447, 0.894];

/** Swirling funnel surface, shaded as a smooth vertical column (no seams between slices). */
function funnelMat(phase: number, H: number): Material {
  return (ctx, out) => {
    const zm = ctx.pos[2] * M;
    const f = clamp01(zm / H);
    const nh = Math.hypot(ctx.n[0], ctx.n[1]) || 1;
    const lam = Math.max(0, (ctx.n[0] * LH[0] + ctx.n[1] * LH[1]) / nh);
    const fc = facingH(ctx.n);
    const band = Math.sin(ctx.s * 3 + zm * 0.3 - phase);
    const band2 = Math.sin(ctx.s * 7 - zm * 0.62 - phase * 2);
    const n = vnoise(ctx.s * 1.6 + zm * 0.1, zm * 0.5 - phase * 0.5, 77);
    // Ragged, dusty edges, more so near the thin bottom.
    if (fc < 0.3 && n < (0.3 - fc) * (2.2 + (1 - f) * 1.5)) { out.a = 0; return; }
    const base = f < 0.35 ? mix([150, 126, 96], [124, 112, 100], f / 0.35) : mix([124, 112, 100], [98, 98, 104], (f - 0.35) / 0.65);
    set(out, base, 0.7 + lam * 0.34 + fc * 0.08 + band * 0.1 + band2 * 0.05 + (n - 0.5) * 0.26);
    out.unlit = true;
  };
}

const cloudMat = (phase: number): Material => (ctx, out) => {
  const sx = (ctx.pos[0] - ctx.pos[1]) * M;
  const n = vnoise(sx * 0.45 + phase, ctx.pos[2] * M * 0.6, 91);
  const n2 = vnoise(sx * 1.8, ctx.pos[2] * M * 1.8, 92);
  if (facing(ctx.n) < 0.3 && n2 < (0.3 - facing(ctx.n)) * 2.5) { out.a = 0; return; }
  const sw = Math.sin(ctx.s * 2 - phase);
  set(out, [94, 94, 100], 0.8 + n * 0.3 + sw * 0.05 + (n2 - 0.5) * 0.08);
};

/** A tornado funnel (centered on the tile). */
export function renderTornado(frame: number, res: number): SpriteImage {
  const f = wrap(frame, TORNADO_FRAMES);
  const sc = new Scene(1, 7300 + f);
  const ph = (f / TORNADO_FRAMES) * TAU;
  const H = 45;
  const fm = funnelMat(ph * 2, H);
  // Snaking center line: anchored at the ground, wobbling more with height.
  const center = (z: number): [number, number] => {
    const t = z / H;
    return [8 + 1.2 * t * Math.sin(ph + t * 3.4), 8 + 0.9 * t * Math.cos(ph + t * 2.7)];
  };
  const radius = (z: number): number => 0.9 + 4.6 * (z / H) * (z / H) + 0.2 * Math.sin(z * 0.6 + ph * 2);
  for (let z = 0.5; z < H; ) {
    const r = radius(z);
    const rz = Math.max(0.8, r * 0.5);
    const [x, y] = center(z);
    ell(sc, x, y, z, r, r, rz, fm);
    z += rz * 0.8;
  }
  // Funnel cloud: a broad dark lowering cloud above.
  const cm = cloudMat(ph);
  const [tx, ty] = center(H);
  ell(sc, tx, ty, H + 0.4, 7.4, 7.2, 1.9, cm);
  for (let i = 0; i < 8; i++) {
    const a = ph * 0.5 + (i / 8) * TAU;
    const d = i % 2 === 0 ? 4.6 : 3.4;
    ell(sc, tx + Math.cos(a) * d, ty + Math.sin(a) * d, H + 1.2 + (i % 3) * 0.4, 2.9, 2.9, 1.5, cm);
  }
  ell(sc, tx, ty, H + 2.0, 4.2, 4.2, 1.8, cm);
  // Dust skirt churning around the base.
  const dust = aboveGround((ctx, out) => {
    const sx = (ctx.pos[0] - ctx.pos[1]) * M;
    const n = vnoise(sx * 0.9 + ph, ctx.pos[2] * M * 1.2, 55);
    const n2 = vnoise(sx * 2.4, ctx.pos[2] * M * 2.4 - ph, 56);
    const fc = facing(ctx.n);
    if (fc < 0.5 && n2 < (0.5 - fc) * 1.8) { out.a = 0; return; }
    set(out, [176, 154, 120], 0.78 + fc * 0.16 + n * 0.16);
    out.unlit = true;
  });
  for (let i = 0; i < 11; i++) {
    const a = ph + (i / 11) * TAU;
    const d = 1.6 + (i % 3) * 1.1;
    const r = 1.3 + (i % 2) * 0.6 + (i % 3) * 0.25;
    ell(sc, 8 + Math.cos(a) * d, 8 + Math.sin(a) * d, 0.1 + (i % 3) * 0.4, r, r, r * 0.8, dust);
  }
  // Flying debris orbiting the base.
  const rng = new Rng(7311);
  const debris = [solid([70, 58, 46]), solid([150, 140, 124]), solid([150, 74, 50]), solid([60, 60, 64]), solid([180, 170, 120])];
  for (let i = 0; i < 20; i++) {
    const a0 = rng.next() * TAU, z = rng.range(0.8, 13), d = 2.2 + z * 0.32 + rng.range(0, 1.2);
    const a = a0 + ph;
    const x = 8 + Math.cos(a) * d, y = 8 + Math.sin(a) * d;
    const s = rng.range(0.2, 0.42);
    const yaw = a0 * 3 + ph * 2;
    obox(sc, [inside(x, s * 2), inside(y, s * 2), z], [Math.cos(yaw) * s * 1.6, Math.sin(yaw) * s * 1.6, s * 0.6], [-Math.sin(yaw) * s, Math.cos(yaw) * s, 0], [0, 0, s * 0.5], debris[i % debris.length]);
  }
  return renderScene(sc, { k: 0, res });
}

// ---------------------------------------------------------------------- UFO

const hullMat: Material = (ctx, out) => {
  const r = Math.hypot(ctx.pos[0] * M - 8, ctx.pos[1] * M - 8);
  const ring = fr(r / 1.1) < 0.12;
  const n = facing(ctx.n);
  const spec = Math.pow(clamp01(ctx.n[2] * 0.7 + ctx.n[1] * 0.4 - ctx.n[0] * 0.2), 6);
  set(out, [168, 176, 186], (ring ? 0.82 : 1) * (0.92 + n * 0.12) + spec * 0.35);
};

const underMat: Material = (ctx, out) => {
  const r = Math.hypot(ctx.pos[0] * M - 8, ctx.pos[1] * M - 8);
  if (r < 1.6) { emit(out, mix([170, 255, 190], [240, 255, 240], 1 - r / 1.6)); return; }
  set(out, [96, 102, 112], fr(r / 0.8) < 0.15 ? 0.8 : 1);
};

const domeMat: Material = (ctx, out) => {
  const n = ctx.n;
  const spec = Math.pow(clamp01(n[0] * -0.35 + n[1] * 0.45 + n[2] * 0.82), 18);
  const g = 0.75 + facing(n) * 0.35;
  set(out, [120 * g + spec * 140, 190 * g + spec * 65, 200 * g + spec * 55]);
  out.er = 90; out.eg = 200; out.eb = 190;
  out.unlit = true;
};

function beamMat(phase: number, H: number, dense: number): Material {
  return (ctx, out) => {
    const zm = ctx.pos[2] * M;
    const streak = fr((ctx.s / TAU) * 22 + phase * 0.25);
    const ring = fr(zm / 2.4 + phase);
    const sparkle = h01(Math.floor(ctx.s * 30), Math.floor(zm * 2), 5) < 0.12;
    const on = streak < dense || ring < 0.1 || sparkle;
    if (!on) { out.a = 0; return; }
    const k = 0.85 + 0.15 * (zm / H);
    emit(out, scale(mix([150, 250, 170], [226, 255, 228], streak < dense * 0.5 ? 0.8 : 0.3), k));
  };
}

/** A hovering flying saucer with a beam (centered on the tile). */
export function renderUfo(frame: number, res: number): SpriteImage {
  const f = wrap(frame, UFO_FRAMES);
  const sc = new Scene(1, 8300 + f);
  const zc = 25;
  // Glow on the ground where the beam lands.
  disc(sc, 8, 8, 4.4, 0.02, (ctx, out) => {
    const r = Math.hypot(ctx.pos[0] * M - 8, ctx.pos[1] * M - 8);
    const ringR = 3.4 + (f / UFO_FRAMES) * 1.0;
    if (Math.abs(r - ringR) < 0.22 || r > 4.15) { emit(out, [190, 255, 200]); return; }
    if (h01(ctx.px, ctx.py, 3) < 0.5 - r * 0.08) { emit(out, [160, 240, 176]); return; }
    out.a = 0;
  }, 32);
  // Saucer: rim disc, upper and lower hull, glass dome.
  ell(sc, 8, 8, zc, 6.4, 6.4, 1.0, hullMat);
  ell(sc, 8, 8, zc + 0.5, 4.2, 4.2, 1.3, hullMat);
  ell(sc, 8, 8, zc - 0.55, 3.8, 3.8, 1.0, underMat);
  ell(sc, 8, 8, zc + 1.6, 2.3, 2.3, 1.9, domeMat);
  // Ring of chasing lights around the rim.
  const colors: RGB[] = [[255, 70, 60], [255, 220, 60], [80, 255, 120], [80, 180, 255]];
  const NL = 12;
  for (let i = 0; i < NL; i++) {
    const a = (i / NL) * TAU + 0.15;
    const c = colors[i % colors.length];
    const st = (i + f) % 4;
    const lm: Material = st === 0
      ? (ctx, out) => emit(out, mix(c, [255, 255, 255], 0.35))
      : st === 1 ? (ctx, out) => emit(out, scale(c, 0.75), 0.5)
        : (ctx, out) => set(out, scale(c, 0.42));
    const r = st === 0 ? 0.62 : 0.48;
    ell(sc, 8 + Math.cos(a) * 6.3, 8 + Math.sin(a) * 6.3, zc - 0.05, r, r, r * 0.8, lm);
  }
  // Streaky beam (two nested cones) down to the ground; drawn last so it blends behind the hull.
  sc.cone(8, 8, 0, zc - 1.2, 4.0, beamMat(f / UFO_FRAMES, zc, 0.26));
  sc.cone(8, 8, 0, zc - 1.2, 2.0, beamMat(f / UFO_FRAMES + 0.5, zc, 0.36));
  return renderScene(sc, { k: 0, res });
}

// -------------------------------------------------------------------- crowd

const SKIN: RGB[] = [[238, 204, 172], [214, 170, 130], [176, 124, 86], [124, 84, 58], [92, 62, 44], [228, 186, 146]];
const SHIRTS: RGB[] = [[184, 52, 46], [54, 88, 156], [62, 124, 74], [218, 184, 62], [228, 228, 222], [44, 44, 48], [212, 112, 42], [112, 72, 134], [132, 134, 136], [38, 120, 128]];
const PANTS: RGB[] = [[58, 70, 104], [44, 44, 50], [94, 74, 54], [150, 134, 100], [72, 76, 82]];
const HAIR: RGB[] = [[40, 30, 24], [70, 48, 30], [20, 18, 18], [150, 110, 60], [110, 110, 110]];

interface FigureOpts {
  shirt: RGB;
  pants: RGB;
  skin: RGB;
  hair?: RGB;
  helmet?: RGB;
  /** Arm states: 0 down, 1 raised. */
  armL: number;
  armR: number;
  /** Body faces along y (arms on the x sides) when true. */
  alongY?: boolean;
  /** Optional reflective band on the torso. */
  band?: RGB;
}

/** A tiny ~1.8 m person built from boxes and an ellipsoid head. */
function figure(sc: Scene, x: number, y: number, o: FigureOpts): void {
  const shirt = solid(o.shirt, 0.05);
  const pants = solid(o.pants, 0.05);
  const skin = solid(o.skin, 0.04);
  const torso: Material = o.band
    ? (ctx, out) => { const t = ctx.t; if (t > 1.02 && t < 1.12) set(out, o.band as RGB); else shirt(ctx, out); }
    : shirt;
  const ay = o.alongY !== false;
  // Half extents in the body frame: w across the shoulders, d front-to-back.
  const B = (cw: number, cd: number, w: number, d: number, z0: number, z1: number, m: Material): void => {
    if (ay) sc.box(x + cw - w, y + cd - d, z0, x + cw + w, y + cd + d, z1, { wall: m, top: m });
    else sc.box(x + cd - d, y + cw - w, z0, x + cd + d, y + cw + w, z1, { wall: m, top: m });
  };
  B(-0.11, 0, 0.1, 0.12, 0, 0.84, pants);
  B(0.11, 0, 0.1, 0.12, 0, 0.84, pants);
  B(0, 0, 0.26, 0.16, 0.82, 1.48, torso);
  for (const [side, st] of [[-1, o.armL], [1, o.armR]] as [number, number][]) {
    const cw = side * 0.335;
    if (st === 1) { B(cw, 0, 0.075, 0.075, 1.32, 2.06, shirt); B(cw, 0, 0.075, 0.075, 2.06, 2.2, skin); } else { B(cw, 0, 0.075, 0.08, 0.9, 1.44, shirt); B(cw, 0, 0.075, 0.075, 0.78, 0.9, skin); }
  }
  sc.ellipsoid(x, y, 1.66, 0.18, 0.18, 0.2, skin);
  if (o.helmet) sc.ellipsoid(x, y, 1.77, 0.23, 0.23, 0.13, solid(o.helmet, 0.03));
  else if (o.hair) sc.ellipsoid(x - 0.03, y - 0.03, 1.74, 0.18, 0.18, 0.12, solid(o.hair, 0.05));
}

function placardMat(bg: RGB, fg: RGB, z0: number, seed: number): Material {
  return (ctx, out) => {
    const t = ctx.t - z0;
    const len = ctx.info.len;
    const row = t > 0.16 && t < 0.32 ? 0 : t > 0.44 && t < 0.6 ? 1 : -1;
    if (len > 0.5 && row >= 0 && ctx.s > 0.1 && ctx.s < len - 0.1) {
      const g = Math.floor(ctx.s / 0.13);
      if (fr(ctx.s / 0.13) < 0.72 && h01(g, row, seed) < 0.68) { set(out, fg); return; }
    }
    set(out, bg, t < 0.05 || t > 0.72 ? 0.85 : 1);
  };
}

const torchFlame = (sc: Scene, x: number, y: number, z: number, ph: number, seed: number): void => {
  tongue(sc, x, y, z, 1.0, 0.28, 0.14, 0.08, ph, seed, 1.1);
};

/** A rioting crowd (centered on the tile). */
export function renderCrowd(frame: number, res: number): SpriteImage {
  const f = wrap(frame, CROWD_FRAMES);
  const sc = new Scene(1, 9400 + f);
  const rng = new Rng(6101);
  const ph = (f / CROWD_FRAMES) * TAU;
  // Base layout: 14 people loosely packed around the center.
  const people: { x: number; y: number; phase: number; prop: number; shirt: RGB; pants: RGB; skin: RGB; hair: RGB; alongY: boolean }[] = [];
  for (let tries = 0; people.length < 16 && tries < 800; tries++) {
    const a = rng.next() * TAU, d = Math.sqrt(rng.next()) * 4.8;
    const x = 8 + Math.cos(a) * d * 1.05, y = 8 + Math.sin(a) * d * 0.95;
    if (people.some((p) => Math.hypot(p.x - x, p.y - y) < 1.3)) continue;
    people.push({
      x, y,
      phase: rng.next() * TAU,
      prop: 0,
      shirt: rng.pick(SHIRTS), pants: rng.pick(PANTS), skin: rng.pick(SKIN), hair: rng.pick(HAIR),
      alongY: rng.chance(0.5),
    });
  }
  // Props: 1 = placard, 2 = torch.
  [1, 4, 7, 11].forEach((i) => { if (people[i]) people[i].prop = 1; });
  [2, 9, 14].forEach((i) => { if (people[i]) people[i].prop = 2; });
  const signs: [RGB, RGB][] = [[[236, 232, 220], [40, 40, 46]], [[240, 210, 70], [30, 30, 30]], [[214, 64, 50], [250, 246, 236]], [[200, 176, 130], [60, 36, 26]]];
  people.forEach((p, i) => {
    // Shuffle smoothly on a loop: small circular sway plus fist pumping.
    const s = Math.sin(ph + p.phase), c = Math.cos(ph + p.phase);
    const x = p.x + c * 0.28, y = p.y + s * 0.22;
    const pump = Math.sin(ph * 2 + p.phase) > 0.1 ? 1 : 0;
    const bob = Math.max(0, Math.sin(ph + p.phase)) * 0.18;
    const armL = p.prop ? 0 : (i % 3 === 0 ? pump : 0);
    const armR = p.prop ? 1 : (i % 2 === 0 ? pump : 1 - pump);
    figure(sc, x, y, { shirt: p.shirt, pants: p.pants, skin: p.skin, hair: p.hair, armL, armR, alongY: p.alongY });
    if (!p.prop) return;
    // Hand position of the raised right arm.
    const hx = p.alongY ? x + 0.335 : x, hy = p.alongY ? y : y + 0.335;
    const wood = solid([120, 90, 60], 0.06);
    if (p.prop === 1) {
      const [bg, fg] = signs[i % signs.length];
      const z0 = 2.4 + bob;
      sc.box(hx - 0.05, hy - 0.05, 1.95, hx + 0.05, hy + 0.05, z0 + 0.1, { wall: wood, top: wood });
      const pm = placardMat(bg, fg, z0, 300 + i);
      const edge = solid(scale(bg, 0.8));
      if (p.alongY) sc.box(hx - 0.65, hy + 0.06, z0, hx + 0.65, hy + 0.13, z0 + 0.78, { wall: edge, front: pm, back: pm, top: edge });
      else sc.box(hx + 0.06, hy - 0.65, z0, hx + 0.13, hy + 0.65, z0 + 0.78, { wall: edge, right: pm, left: pm, top: edge });
    } else {
      sc.box(hx - 0.06, hy - 0.06, 1.85, hx + 0.06, hy + 0.06, 2.55, { wall: wood, top: wood });
      torchFlame(sc, hx, hy, 2.5, ph * 2 + i, 500 + i);
    }
  });
  return renderScene(sc, { k: 0, res });
}

// ---------------------------------------------------------- emergency units

/** Round wheel on a side face: discards outside the disc, hub in the middle. */
function wheelMat(r: number): Material {
  return (ctx, out) => {
    const len = ctx.info.len;
    const ds = ctx.s - len / 2, dt = ctx.t - r;
    const d = Math.hypot(ds, dt);
    if (len > 0.5 && d > r) { out.a = 0; return; }
    set(out, d < r * 0.42 ? [150, 152, 156] : [30, 30, 32]);
  };
}

function wheels(sc: Scene, xs: number[], y0: number, y1: number, r: number, w = 0.34): void {
  const m = wheelMat(r);
  for (const x of xs) {
    sc.box(x - r, y0, 0, x + r, y0 + w, r * 2, { wall: m });
    sc.box(x - r, y1 - w, 0, x + r, y1, r * 2, { wall: m });
  }
}

const lightOn = (c: RGB): Material => (ctx, out) => emit(out, mix(c, [255, 255, 255], 0.25));
const lightOff = (c: RGB): Material => (ctx, out) => set(out, scale(c, 0.55));

/** A dispatched emergency unit: fire engine or police car with flashing lights. frame 0/1 alternates the lights. */
export function renderUnit(kind: 'fire' | 'police', frame: number, res: number): SpriteImage {
  const f = wrap(frame, 2);
  const sc = new Scene(1, kind === 'fire' ? 9700 + f : 9800 + f);
  if (kind === 'fire') fireEngine(sc, f);
  else policeCar(sc, f);
  return renderScene(sc, { k: 0, res });
}

function fireEngine(sc: Scene, f: number): void {
  const RED: RGB = [198, 34, 30];
  const x0 = 4, x1 = 12, y0 = 6.75, y1 = 9.25;
  const cabX = 9.9;
  const glass: RGB = [48, 62, 78];
  const body: Material = (ctx, out) => {
    const x = ctx.pos[0] * M, z = ctx.pos[2] * M;
    if (z > 0.95 && z < 1.12) { set(out, [236, 226, 120]); return; }
    // Equipment compartments with roll-up doors.
    if (z > 1.25 && z < 2.35 && x > x0 + 0.25 && x < cabX - 0.3 && ctx.info.side !== 'other') {
      const bay = fr((x - x0 - 0.25) / 1.35);
      if (bay > 0.07) { set(out, [176, 180, 186], fr(z / 0.16) < 0.22 ? 0.82 : 1); return; }
    }
    set(out, RED, 1 + (h01(ctx.px, ctx.py, 7) - 0.5) * 0.04);
  };
  const cab: Material = (ctx, out) => {
    const x = ctx.pos[0] * M, y = ctx.pos[1] * M, z = ctx.pos[2] * M;
    const front = x > x1 - 0.01;
    if (front) {
      if (z > 1.75 && z < 2.7 && y > y0 + 0.15 && y < y1 - 0.15) { set(out, glass, 0.9 + (z - 1.75) * 0.25); return; }
      if (z > 0.95 && z < 1.3 && (y < y0 + 0.55 || y > y1 - 0.55)) { emit(out, [255, 246, 214], 0.8); return; }
      if (z > 0.7 && z < 1.4 && y > y0 + 0.8 && y < y1 - 0.8 && fr(z / 0.14) < 0.4) { set(out, [70, 70, 74]); return; }
    } else if (z > 1.8 && z < 2.65 && x > cabX + 0.25 && x < x1 - 0.2) { set(out, glass, 0.95); return; }
    if (z > 0.95 && z < 1.12) { set(out, [236, 226, 120]); return; }
    set(out, RED);
  };
  // Chassis shadow, wheels, body, cab.
  bx(sc, x0 + 0.4, y0 + 0.3, 0.35, x1 - 0.4, y1 - 0.3, 0.7, solid([36, 36, 38]));
  wheels(sc, [5.1, 6.5, 10.9], y0 + 0.02, y1 - 0.02, 0.55);
  sc.box(x0, y0, 0.6, cabX - 0.1, y1, 2.6, { wall: body, top: solid([150, 150, 154]) });
  sc.box(cabX, y0, 0.6, x1, y1, 2.95, { wall: cab, top: solid(RED) });
  // Ladder on a turntable, running forward over the cab.
  sc.cylinder(5.6, 8, 2.6, 0.35, 0.8, solid([120, 122, 128]), solid([150, 152, 158]));
  const rail = solid([214, 216, 220], 0.04);
  const lz = 3.05;
  bx(sc, x0 + 0.3, 7.45, lz, x1 - 0.1, 7.6, lz + 0.22, rail);
  bx(sc, x0 + 0.3, 8.4, lz, x1 - 0.1, 8.55, lz + 0.22, rail);
  for (let x = x0 + 0.6; x < x1 - 0.2; x += 0.55) bx(sc, x, 7.6, lz + 0.06, x + 0.12, 8.4, lz + 0.16, rail);
  bx(sc, 5.4, 7.7, 2.9, 5.8, 8.3, lz, solid([90, 92, 98]));
  bx(sc, 11.2, 7.8, 2.95, 11.5, 8.2, lz, solid([90, 92, 98]));
  // Light bar (red/white alternate) on the cab, beacons at the rear.
  const R: RGB = [255, 40, 34], Wt: RGB = [255, 255, 248];
  const redOn = f === 0;
  bx(sc, 10.4, y0 + 0.25, 2.95, 10.9, 8.0, 3.25, redOn ? lightOn(R) : lightOff(R));
  bx(sc, 10.4, 8.0, 2.95, 10.9, y1 - 0.25, 3.25, redOn ? lightOff([200, 200, 196]) : lightOn(Wt));
  bx(sc, x0 + 0.05, y0 + 0.1, 2.6, x0 + 0.35, y0 + 0.45, 2.85, redOn ? lightOff(R) : lightOn(R));
  bx(sc, x0 + 0.05, y1 - 0.45, 2.6, x0 + 0.35, y1 - 0.1, 2.85, redOn ? lightOn(R) : lightOff(R));
  // Crew in turnout gear beside the truck.
  const coat: RGB = [196, 164, 92], helmet: RGB = [250, 214, 40], band: RGB = [240, 244, 170];
  figure(sc, 6.6, 12.0, { shirt: coat, pants: [60, 54, 44], skin: SKIN[1], helmet, armL: 0, armR: f, band, alongY: true });
  figure(sc, 10.2, 12.5, { shirt: coat, pants: [60, 54, 44], skin: SKIN[3], helmet, armL: 1 - f, armR: 0, band, alongY: false });
}

function policeCar(sc: Scene, f: number): void {
  const L = 4.6, W = 1.9;
  const x0 = 8 - L / 2, x1 = 8 + L / 2, y0 = 8 - W / 2, y1 = 8 + W / 2;
  const WHITE: RGB = [238, 238, 234], DARK: RGB = [30, 34, 46];
  const lower: Material = (ctx, out) => {
    const x = ctx.pos[0] * M, z = ctx.pos[2] * M;
    if (x > x1 - 0.01) {
      // Nose: headlights and grille.
      const y = ctx.pos[1] * M;
      if (z > 0.62 && z < 0.82 && (y < y0 + 0.4 || y > y1 - 0.4)) { emit(out, [255, 248, 220], 0.8); return; }
      set(out, DARK); return;
    }
    if (x < x0 + 0.01) {
      const y = ctx.pos[1] * M;
      if (z > 0.62 && z < 0.82 && (y < y0 + 0.35 || y > y1 - 0.35)) { set(out, [200, 30, 30]); return; }
      set(out, DARK); return;
    }
    const doors = x > x0 + 1.15 && x < x1 - 1.15;
    if (doors && ctx.info.side !== 'other' && z > 0.5 && z < 0.62) { set(out, [40, 70, 150]); return; }
    set(out, doors ? WHITE : DARK);
  };
  const cabin: Material = (ctx, out) => {
    const x = ctx.pos[0] * M;
    const pillar = Math.abs(x - 8.1) < 0.08 || x < x0 + 1.0 || x > x1 - 1.25;
    if (pillar) { set(out, WHITE); return; }
    set(out, [44, 56, 70], 0.95 + (ctx.pos[2] * M - 1) * 0.3);
  };
  wheels(sc, [x0 + 0.85, x1 - 0.85], y0 - 0.02, y1 + 0.02, 0.36, 0.26);
  sc.box(x0, y0, 0.32, x1, y1, 1.02, { wall: lower, top: (ctx, out) => {
    const x = ctx.pos[0] * M;
    set(out, x > x0 + 1.1 && x < x1 - 1.15 ? WHITE : DARK);
  } });
  sc.box(x0 + 1.0, y0 + 0.12, 1.02, x1 - 1.25, y1 - 0.12, 1.5, { wall: cabin, top: solid(WHITE) });
  // Light bar: red half and blue half alternate.
  const R: RGB = [255, 44, 40], B: RGB = [50, 110, 255];
  const redOn = f === 0;
  sc.box(7.72, y0 + 0.2, 1.5, 8.28, 8, 1.78, { wall: redOn ? lightOn(R) : lightOff(R), top: redOn ? lightOn(R) : lightOff(R) });
  sc.box(7.72, 8, 1.5, 8.28, y1 - 0.2, 1.78, { wall: redOn ? lightOff(B) : lightOn(B), top: redOn ? lightOff(B) : lightOn(B) });
}
