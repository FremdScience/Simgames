/**
 * Industrial building generators.
 *  - ind-1 (light industry): warehouses, workshops, truck depots, fenced storage yards.
 *  - ind-2 (factories): sawtooth production halls, brick mills, tank/process plants, silo plants.
 *  - ind-3 (heavy industry): steelworks, refineries, power plants.
 * All geometry is in meters in the footprint-local frame (x, y in [0, S], z up, front = +y).
 */
import { type Rng, hash2 } from '../../../shared/rng';
import { type RGB, PAL, hex, mix, scale } from '../color';
import { brick, lawn, set, shingles, signBoard, solid, windows } from '../materials';
import type { Material, ShadeCtx, ShadeOut, Vec3 } from '../raster';
import type { BoxMats, Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, car, parapet, roofClutter, smallTree, standardWindows } from './kit';

// =================================================================== utilities

const INV = 1 / 4294967296;

const fr = (x: number): number => x - Math.floor(x);
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Per-pixel noise in [0,1). */
function nz(ctx: ShadeCtx, seed = 0): number {
  return hash2(ctx.px, ctx.py, seed + ctx.info.seed) * INV;
}

/** Cell noise in [0,1). */
function hv(a: number, b: number, seed: number): number {
  return hash2(Math.floor(a), Math.floor(b), seed) * INV;
}

function mul(out: ShadeOut, k: number): void {
  out.r *= k; out.g *= k; out.b *= k;
}

// =================================================================== palettes

const CLAD: RGB[] = ['#9aa3a8', '#8c969c', '#b4b8b4', '#c4bea8', '#7d8c98', '#a0ab98', '#bfb398', '#6f8090', '#b0a68e', '#8d9b8c', '#a3988a', '#c8c4b8', '#8a9aa8', '#9c8e80'].map(hex);
const DARKCLAD: RGB[] = ['#5e6468', '#6a645c', '#58606a', '#70665a', '#4e565c', '#746a60', '#665a50', '#5a5e58'].map(hex);
const RUSTY: RGB[] = ['#7a5a48', '#6e5446', '#80604a', '#5e4e44', '#6a5040', '#845e44'].map(hex);
const ROOF: RGB[] = ['#8e989c', '#9ea4a4', '#7c868a', '#aeaca2', '#94a0a8', '#6e7a80', '#857a70', '#a4a098', '#7e8478'].map(hex);
const DOORC: RGB[] = ['#d4d0c4', '#a8aeb0', '#9a4030', '#3c5c7c', '#c89a2c', '#58785a', '#6a6e72', '#2f6f8f', '#b86a2a'].map(hex);
const CONT: RGB[] = ['#b8402e', '#2c5f9e', '#d8862a', '#3a7a4a', '#1f7f86', '#d8b62a', '#8c8c88', '#7a3a5a', '#dcdcd4', '#9a5a32', '#4a4f8a', '#c45a8a'].map(hex);
const TRAILER: RGB[] = ['#e6e6e2', '#dcdcd6', '#c8ccd0', '#b8402e', '#2c5f9e', '#d8b62a', '#3a7a4a', '#e8e4d8', '#e6e6e2'].map(hex);
const CAB: RGB[] = ['#c0392b', '#2a5d9f', '#e8e8e8', '#2a2a2a', '#d4ac0d', '#1e8449', '#d0d4d8', '#a04000', '#5a6a7a'].map(hex);
const PAVE: RGB[] = ['#a8a59e', '#9e9b94', '#b0ada4', '#a4a098', '#999690'].map(hex);
const GRAVEL: RGB[] = ['#a49c8e', '#9a948a', '#aaa294', '#8e8a84', '#a09484'].map(hex);
const BLOCK: RGB[] = ['#b8b4aa', '#a8a49a', '#c4bfb2', '#9c9890', '#c8bca4'].map(hex);
const TANKC: RGB[] = ['#e4e4de', '#d8dcdc', '#c8ccc8', '#e8e0cc', '#b8c0c4', '#dcd8cc', '#d0d4d0'].map(hex);
const GLASS: RGB[] = ['#5f7d95', '#4f6f86', '#6b8aa0', '#577a7e', '#4a6a7a', '#6a8090'].map(hex);
const ACCENT: RGB[] = ['#c0392b', '#2a5d9f', '#d68a1a', '#2e7d4f', '#1f8a8a', '#d8b020', '#7a3a8a', '#3a4a8a'].map(hex);
const SIGN_BG: RGB[] = ['#d33a2c', '#2c6fd3', '#28a060', '#f2b01e', '#e8e8e8', '#30343a', '#ff7a1a', '#1a5a9a'].map(hex);
const YEL: RGB = [226, 184, 40];
const ASPH: RGB = [80, 82, 86];
const STEEL: RGB = [110, 114, 118];
const DARK: RGB = [42, 42, 44];
const WHITE: RGB = [236, 234, 228];
const STACK_RED: RGB = [196, 58, 44];

function signColors(rng: Rng): [RGB, RGB] {
  const bg = rng.pick(SIGN_BG);
  const light = bg[0] + bg[1] + bg[2] > 500;
  const fg: RGB = light ? rng.pick([[200, 40, 30], [30, 60, 140], [30, 30, 30]] as RGB[]) : rng.pick([[250, 250, 240], [255, 220, 90]] as RGB[]);
  return [bg, fg];
}

// =================================================================== materials

/** Ribbed metal cladding (vertical ribs, or horizontal sandwich panels) with an optional concrete plinth. */
function cladding(c: RGB, plinth = 0, horizontal = false): Material {
  const pc: RGB = [158, 154, 146];
  return (ctx, out) => {
    const t = ctx.t;
    if (t < plinth) {
      let k = 0.95 + nz(ctx) * 0.08;
      if (t > plinth - 0.12) k *= 1.12;
      if (fr(ctx.s / 4) * 4 < 0.4 / ctx.res) k *= 0.86;
      set(out, pc, k);
      return;
    }
    let k: number;
    if (horizontal) {
      const p = Math.max(0.9, 2.6 * (16 / 39.19) / ctx.res);
      const f = fr(t / p);
      k = f < 0.14 ? 0.84 : f < 0.3 ? 1.05 : 1;
      if (fr(ctx.s / 7.5) * 7.5 < 0.4 / ctx.res) k *= 0.88;
    } else {
      const p = 1.5 / ctx.res;
      const f = fr(ctx.s / p);
      k = f < 0.34 ? 0.86 : f < 0.67 ? 1 : 1.06;
    }
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

/** Tilt-up concrete panels, optionally with a painted band. */
function concretePanels(c: RGB, band?: RGB, bandT0 = 0, bandT1 = 0): Material {
  return (ctx, out) => {
    const pw = 3.2;
    let k = (1 + (nz(ctx) - 0.5) * 0.06) * (0.97 + hv(ctx.s / pw, 0, 13) * 0.06);
    if (fr(ctx.s / pw) * pw < 0.5 / ctx.res) k *= 0.82;
    if (band && ctx.t > bandT0 && ctx.t < bandT1) { set(out, band, k); return; }
    set(out, c, k);
  };
}

/** Concrete masonry blocks. */
function blockWork(c: RGB): Material {
  return (ctx, out) => {
    const rowH = Math.max(0.2, 0.82 / ctx.res);
    const row = Math.floor(ctx.t / rowH);
    const s = ctx.s + (row & 1) * 0.2;
    const v = hv(s / 0.4, row, 31);
    let k = 0.94 + v * 0.1 + (nz(ctx) - 0.5) * 0.05;
    if (ctx.res >= 1.5 && fr(ctx.t / rowH) < 0.18) k *= 0.88;
    set(out, c, k);
  };
}

/** Dirt splash at the base of walls and rain streaks below the eaves. */
function grime(base: Material, amt = 1): Material {
  return (ctx, out) => {
    base(ctx, out);
    const side = ctx.info.side;
    if (side === 'roof' || side === 'ground' || side === 'other') return;
    let k = 1;
    const t = ctx.t;
    if (t < 0.8) k -= (0.8 - t) * 0.2 * amt;
    const top = ctx.info.height;
    if (top > 2) {
      const col = Math.floor(ctx.s / 0.9);
      const r = hash2(col, 17, ctx.info.seed) * INV;
      if (r < 0.4) {
        const len = 0.8 + r * 8;
        const d = top - t;
        if (d > 0 && d < len) k -= 0.14 * amt * (1 - d / len);
      }
    }
    if (k !== 1) mul(out, k);
  };
}

/** Band of high ribbon windows between t0 and t1 (optionally segmented every `seg` m). */
function ribbon(base: Material, t0: number, t1: number, glass: RGB, seg = 0, lit = 0.3): Material {
  const pane = 1.5;
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s, len = ctx.info.len;
    if (len < 3 || t < t0 - 0.2 || t > t1 + 0.15 || s < 0.9 || s > len - 0.9) { base(ctx, out); return; }
    if (seg > 0 && fr((s - 0.9) / seg) > 0.72) { base(ctx, out); return; }
    if (t < t0 || t > t1) { set(out, [192, 192, 186]); return; }
    if (fr(s / pane) * pane < 0.5 / ctx.res) { set(out, [72, 74, 78]); return; }
    const pi = Math.floor(s / pane);
    const r = hash2(pi, Math.floor(t0 * 10), ctx.info.seed) * INV;
    const vf = (t - t0) / (t1 - t0);
    const k = 0.78 + vf * 0.34 + (r - 0.5) * 0.12;
    set(out, [glass[0] * k + 8, glass[1] * k + 10, glass[2] * k + 14]);
    if (r < lit) { out.er = 235; out.eg = 225; out.eb = 170; }
  };
}

/** Glazing panels (sawtooth / monitor glass) between zBot and the face top. */
function glazing(glass: RGB, frame: RGB, zBot: number, lit = 0.4, pane = 1.3): Material {
  return (ctx, out) => {
    const t = ctx.t, s = ctx.s, top = ctx.info.height;
    if (t - zBot < 0.22 || (top > 0 && top - t < 0.18)) { set(out, frame); return; }
    if (fr(s / pane) * pane < 0.5 / ctx.res) { set(out, frame, 0.9); return; }
    const span = Math.max(1, top - zBot);
    const rows = span > 2.6 ? 2 : 1;
    const rowH = span / rows;
    if (rows > 1 && Math.abs(t - zBot - rowH) < 0.25 / ctx.res) { set(out, frame, 0.9); return; }
    const pi = Math.floor(s / pane);
    const r = hash2(pi, Math.floor((t - zBot) / rowH), ctx.info.seed + 3) * INV;
    const sheen = fr((s * 0.4 + t) / 6) < 0.16 ? 1.14 : 1;
    const k = (0.8 + ((t - zBot) / span) * 0.3 + (r - 0.5) * 0.14) * sheen;
    set(out, [glass[0] * k + 12, glass[1] * k + 16, glass[2] * k + 20]);
    if (r < lit) { out.er = 255; out.eg = 220; out.eb = 150; }
  };
}

/** Sheet-metal roof: ribs running up the slope, optional translucent skylight strips. */
function sheetRoof(c: RGB, skyEvery = 0, gutter = true): Material {
  const sky: RGB = [192, 208, 206];
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    if (skyEvery > 0) {
      const f = fr(s / skyEvery) * skyEvery;
      if (Math.abs(f - skyEvery / 2) < 0.6 && t > 0.9 && fr((t - 0.9) / 7) < 0.82) {
        set(out, sky, 0.94 + nz(ctx, 3) * 0.1);
        return;
      }
    }
    const p = 1.5 / ctx.res;
    let k = fr(s / p) < 0.34 ? 1.07 : 1;
    if (gutter && t < 0.3) k *= 0.8;
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

/** Flat roof membrane with sheet seams and ponding stains. */
function membrane(c: RGB): Material {
  return (ctx, out) => {
    let k = 1 + (nz(ctx, 5) - 0.5) * 0.06;
    if (fr(ctx.s / 2) * 2 < 0.35 / ctx.res) k *= 0.93;
    k *= stainK(ctx.s, ctx.t, 0.25, ctx.info.seed + 3);
    set(out, c, k);
  };
}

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

/** Concrete slab paving with joints and stains. */
function slab(c: RGB, joint = 4, stain = 0.3): Material {
  return (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    let k = (1 + (nz(ctx, 2) - 0.5) * 0.07) * (0.96 + hv(s / joint, t / joint, 5) * 0.08);
    const jw = 0.35 / ctx.res;
    if (fr(s / joint) * joint < jw || fr(t / joint) * joint < jw) k *= 0.88;
    k *= stainK(s, t, stain, ctx.info.seed);
    set(out, c, k);
  };
}

function asphalt(stain = 0.4, c: RGB = ASPH): Material {
  return (ctx, out) => {
    let k = 1 + (nz(ctx, 9) - 0.5) * 0.12;
    k *= 0.96 + hv(ctx.s / 6, ctx.t / 6, 3) * 0.08;
    k *= stainK(ctx.s, ctx.t, stain, ctx.info.seed + 7);
    set(out, c, k);
  };
}

function gravel(c: RGB, stain = 0.3): Material {
  return (ctx, out) => {
    const r = nz(ctx, 4);
    let k = r > 0.9 ? 1.14 : r < 0.12 ? 0.84 : 0.95 + r * 0.1;
    k *= 0.94 + hv(ctx.s / 3, ctx.t / 3, 8) * 0.12;
    k *= stainK(ctx.s, ctx.t, stain, ctx.info.seed + 11);
    set(out, c, k);
  };
}

/** Rough granular bulk material (coal, ore, sand) for piles; uses 3D position noise. */
function bulk(c: RGB, seed: number): Material {
  return (ctx, out) => {
    const p = ctx.pos;
    const a = hash2(Math.floor(p[0] * 40), Math.floor(p[1] * 40) + Math.floor(p[2] * 40) * 977, seed) * INV;
    set(out, c, 0.82 + a * 0.3 + (nz(ctx) - 0.5) * 0.1);
  };
}

/** Diagonal yellow/black hazard stripes. */
function hazard(w = 0.4): Material {
  return (ctx, out) => set(out, fr((ctx.s + ctx.t) / (2 * w)) < 0.5 ? YEL : DARK);
}

/** Horizontal yellow/black bands (for cylinders such as bollards). */
const bollardMat: Material = (ctx, out) => set(out, fr(ctx.t / 0.5) < 0.5 ? YEL : DARK);

/** Emissive lamp. */
const lampMat: Material = (ctx, out) => {
  set(out, [255, 238, 190]);
  out.er = 255; out.eg = 230; out.eb = 160;
};

const redLight: Material = (ctx, out) => {
  set(out, [220, 46, 34]);
  out.er = 255; out.eg = 40; out.eb = 30;
};

/** Chain-link fence: screen-space wire mesh (holes are transparent), solid top rail. */
const chainLink: Material = (ctx, out) => {
  const t = ctx.t, h = ctx.info.height;
  if (t > h - Math.max(0.1, 0.4 / ctx.res)) { set(out, [128, 130, 132]); return; }
  const p = ctx.res >= 1.5 ? 4 : 3;
  const a = (ctx.px + ctx.py) % p, b = (((ctx.px - ctx.py) % p) + p) % p;
  if (a === 0 || b === 0) { set(out, [158, 162, 164], 0.92 + nz(ctx) * 0.12); return; }
  out.a = 0;
};

/** Open steel lattice for box faces spanning z0..z1 (holes transparent). */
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

/** Ring railing for cylinder tops/platforms (transparent between rails and posts, no cap). */
function railing(c: RGB): Material {
  return (ctx, out) => {
    if (ctx.n[2] > 0.9) { out.a = 0; return; }
    const t = ctx.t, top = ctx.info.height;
    const bar = Math.max(0.12, 0.45 / ctx.res);
    if (t > top - bar || Math.abs(t - top * 0.5) < bar * 0.4) { set(out, c); return; }
    const a = ctx.s * ctx.info.len;
    if (fr(a / 1.6) * 1.6 < bar) { set(out, c, 0.9); return; }
    out.a = 0;
  };
}

/** Brick for cylinders (ctx.s = angle, ctx.t = meters above the primitive base). */
function cylBrick(c: RGB, zo: number, sootFrom: number, sootTo: number, band?: RGB): Material {
  const mortar = mix(c, [200, 190, 175], 0.45);
  return (ctx, out) => {
    const t = ctx.t + zo;
    const a = ctx.s * ctx.info.len;
    const rowH = Math.max(0.24, (16 / 39.19) / ctx.res);
    const row = Math.floor(t / rowH);
    const b = Math.floor((a + (row & 1) * 0.25) / 0.5);
    const soot = 1 - 0.6 * clamp01((t - sootFrom) / Math.max(0.1, sootTo - sootFrom));
    if (ctx.res >= 1.5 && fr(t / rowH) < 0.2) { set(out, mortar, 0.9 * soot); return; }
    let cc = c;
    if (band && t > sootFrom - 10 && fr(t / 3.2) < 0.14) cc = band;
    set(out, cc, (0.9 + hv(b, row, 77) * 0.18 + (nz(ctx) - 0.5) * 0.05) * soot);
  };
}

/** Concrete/painted stack shell with optional red/white bands from `from` upward. */
function cylStack(base: RGB, zo: number, from: number, band: number, sootFrom: number, sootTo: number, a: RGB = STACK_RED, b: RGB = WHITE): Material {
  return (ctx, out) => {
    const t = ctx.t + zo;
    let c = base;
    if (t >= from) c = Math.floor((t - from) / band) % 2 === 0 ? a : b;
    let k = 1 + (nz(ctx) - 0.5) * 0.05;
    if (t < from && ctx.res >= 1.5 && fr(t / 2) < 0.06) k *= 0.94;
    const sv = hv(ctx.s * 9, 0, 5);
    if (sv < 0.3) k *= 0.95;
    k *= 1 - 0.55 * clamp01((t - sootFrom) / Math.max(0.1, sootTo - sootFrom));
    set(out, c, k);
  };
}

/** Welded steel tank skin with optional color band and spiral stair. */
function tankSkin(c: RGB, band: RGB | null, stair: boolean): Material {
  return (ctx, out) => {
    const r = ctx.info.len, h = ctx.info.height;
    const t = ctx.t;
    const a = ctx.s * r;
    let k = 1 + (nz(ctx) - 0.5) * 0.04;
    if (stair && h > 4) {
      const th = ((ctx.s + Math.PI) / (Math.PI * 2)) * (h - 0.4);
      const d = t - th;
      if (d > -0.55 && d < 0.55) {
        if (d > 0.4) { set(out, [70, 72, 74]); return; }
        set(out, [118, 120, 122], fr(a / 0.45) < 0.5 ? 0.8 : 1);
        return;
      }
    }
    if (ctx.res >= 1.5 && fr(t / 2.4) < 0.07) k *= 0.92;
    const course = Math.floor(t / 2.4);
    if (ctx.res >= 1.5 && fr((a + course * 1.7) / 6) < 0.03) k *= 0.93;
    if (band && t > h * 0.6 && t < h * 0.6 + Math.min(1.4, h * 0.14)) { set(out, band, k); return; }
    if (t < 0.6) k *= 0.88 + (t / 0.6) * 0.12;
    const sv = hv(ctx.s * 14, 0, 9);
    if (sv < 0.25 && t > h - 3) k *= 0.94 + (h - t) * 0.02;
    set(out, c, k);
  };
}

/** Corrugated steel bin skin (horizontal corrugations). */
function binSkin(c: RGB): Material {
  return (ctx, out) => {
    const p = Math.max(0.3, 1.25 / ctx.res);
    const f = fr(ctx.t / p);
    let k = f < 0.34 ? 0.88 : f < 0.67 ? 1 : 1.07;
    if (ctx.res >= 1.5 && fr(ctx.t / 2.6) < 0.05) k *= 0.85;
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.04));
  };
}

/** Slip-formed concrete silo/tower shell. */
function silocrete(c: RGB, zo = 0): Material {
  return (ctx, out) => {
    const t = ctx.t + zo;
    let k = 1 + (nz(ctx) - 0.5) * 0.06;
    if (ctx.res >= 1.5 && fr(t / 1.5) < 0.06) k *= 0.95;
    const sv = hv(ctx.s * 22, 0, 41);
    if (sv < 0.4) k *= 0.92 + sv * 0.12;
    if (t < 0.8) k *= 0.9;
    set(out, c, k);
  };
}

/** Hyperbolic cooling tower shell: air inlet with diagonal columns at the bottom, streaked concrete above. */
function towerShell(c: RGB, zo: number, H: number): Material {
  return (ctx, out) => {
    const t = ctx.t + zo;
    let k = 1 + (nz(ctx) - 0.5) * 0.05;
    if (t < 2.8) {
      const a = (ctx.s * 22) / Math.PI;
      if (t > 2.4 || fr(a + t * 0.35) < 0.24 || fr(a - t * 0.35) < 0.24) { set(out, c, 0.86 * k); return; }
      set(out, [34, 36, 38]);
      return;
    }
    if (ctx.res >= 1.5 && fr(t / 1.8) < 0.06) k *= 0.95;
    const sv = hv(ctx.s * 34, 0, 21);
    if (sv < 0.4) k *= 0.91 + sv * 0.12;
    k *= 1 - 0.16 * clamp01((t - H * 0.7) / (H * 0.3));
    set(out, c, k);
  };
}

/** Trailer/box body skin with vertical rib lines, bottom rail and an optional stripe. */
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
      if (t > 0.85 && t < 1.1 && (s < 0.5 || s > len - 0.5)) { set(out, [236, 232, 210]); out.er = 255; out.eg = 245; out.eb = 210; return; }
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

/** Shipping container side: deep corrugations and darker top/bottom rails. */
function containerSkin(c: RGB, z0: number): Material {
  return (ctx, out) => {
    const lt = ctx.t - z0;
    if (lt < 0.16 || lt > 2.44) { set(out, c, 0.74); return; }
    const p = 1.5 / ctx.res;
    const f = fr(ctx.s / p);
    let k = f < 0.34 ? 0.84 : f < 0.67 ? 1 : 1.08;
    if (hv(ctx.s / 0.7, 3, 19) < 0.2 && lt > 1.6) k *= 0.9;
    set(out, c, k * (1 + (nz(ctx) - 0.5) * 0.05));
  };
}

/** Shipping container doors end. */
function containerEnd(c: RGB, z0: number): Material {
  return (ctx, out) => {
    const lt = ctx.t - z0, len = ctx.info.len, u = ctx.s / len;
    if (lt < 0.16 || lt > 2.44 || u < 0.05 || u > 0.95) { set(out, c, 0.72); return; }
    if (Math.abs(u - 0.5) < 0.02 || Math.abs(u - 0.2) < 0.025 || Math.abs(u - 0.38) < 0.025 || Math.abs(u - 0.62) < 0.025 || Math.abs(u - 0.8) < 0.025) {
      set(out, c, 0.68);
      return;
    }
    set(out, c, 0.97 + (nz(ctx) - 0.5) * 0.05);
  };
}

/** Wooden crate with a darker frame and diagonal brace. */
function crateMat(z0: number, sz: number): Material {
  const wood: RGB = [168, 132, 88];
  return (ctx, out) => {
    if (ctx.info.side === 'roof') { set(out, wood, fr(ctx.s / 0.3) < 0.2 ? 0.86 : 1.04); return; }
    const lt = ctx.t - z0, len = ctx.info.len, s = ctx.s;
    const e = 0.12;
    if (s < e || s > len - e || lt < e || lt > sz - e || Math.abs(s / len - lt / sz) < 0.08) { set(out, wood, 0.74); return; }
    set(out, wood, (ctx.res >= 1.5 && fr(lt / 0.3) < 0.18 ? 0.88 : 1) * (1 + (nz(ctx) - 0.5) * 0.08));
  };
}

/** Palletized goods: cardboard boxes or shrink-wrap. */
function goodsMat(c: RGB, z0: number, boxes: boolean): Material {
  return (ctx, out) => {
    if (boxes && ctx.info.side !== 'roof') {
      const lt = ctx.t - z0;
      if (fr(ctx.s / 0.55) < 0.08 || fr(lt / 0.4) < 0.1) { set(out, c, 0.82); return; }
    }
    set(out, c, 1 + (nz(ctx) - 0.5) * (boxes ? 0.06 : 0.1));
  };
}

/** Radial roof ribs for cones/domes on tanks (ctx.s is an angle). */
function coneRoof(c: RGB): Material {
  return (ctx, out) => set(out, c, (fr((ctx.s * 16) / Math.PI) < 0.18 ? 0.88 : 1) * (1 + (nz(ctx) - 0.5) * 0.04));
}

/** Turbine ventilator head: vertical fins. */
const ventHead: Material = (ctx, out) => set(out, [176, 180, 182], fr((ctx.s * 6) / Math.PI) < 0.45 ? 0.78 : 1.05);

/** Transformer body with cooling fins. */
function finned(c: RGB): Material {
  return (ctx, out) => set(out, c, fr(ctx.s / (1.0 / ctx.res)) < 0.5 ? 0.8 : 1.04);
}

// =================================================================== openings

type OpeningKind = 'roll' | 'dock' | 'man' | 'open' | 'glass' | 'win';
interface Opening {
  /** Center along the wall in WORLD coordinates (x for front/back walls, y for left/right). */
  c: number;
  w: number;
  h: number;
  z0?: number;
  col?: RGB;
  kind: OpeningKind;
}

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
        if (r < 0.45) { out.er = 240; out.eg = 220; out.eb = 160; }
        return;
      }
      // roll-up / dock doors: horizontal slats, darker at the top, optional window row
      const p = 1.25 / ctx.res;
      let k = fr(tt / p) < 0.34 ? 0.86 : 1;
      k *= 0.9 + v * 0.12;
      if (d.w > 2.6 && v > 0.52 && v < 0.6 && fr(ls / 0.9) < 0.6) { set(out, [62, 72, 82]); return; }
      set(out, col, k);
      return;
    }
    base(ctx, out);
  };
}

interface Sides { front: Material; back: Material; left: Material; right: Material }
interface Doors { front?: Opening[]; back?: Opening[]; left?: Opening[]; right?: Opening[] }

function allSides(m: Material): Sides {
  return { front: m, back: m, left: m, right: m };
}

/** Box with grimy per-side walls and doors/windows at world positions. */
function hallBody(sc: Scene, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, m: Sides, doors: Doors = {}, dirt = 1, top?: Material): void {
  const mk = (base: Material, list: Opening[] | undefined, toS: (c: number) => number): Material =>
    grime(list && list.length ? openings(base, list.map((o) => ({ ...o, c: toS(o.c) }))) : base, dirt);
  sc.box(x0, y0, z0, x1, y1, z1, {
    wall: m.front,
    front: mk(m.front, doors.front, (c) => x1 - c),
    back: mk(m.back, doors.back, (c) => c - x0),
    left: mk(m.left, doors.left, (c) => y1 - c),
    right: mk(m.right, doors.right, (c) => c - y0),
    top,
  });
}

/** A random industrial wall base. */
function wallBase(rng: Rng, dark = false): Material {
  const r = rng.next();
  if (dark) return r < 0.5 ? cladding(rng.pick(DARKCLAD), rng.chance(0.5) ? 1.2 : 0) : r < 0.8 ? cladding(rng.pick(RUSTY), 1.0, rng.chance(0.3)) : concretePanels(rng.pick(PAL.concrete));
  if (r < 0.5) return cladding(rng.pick(CLAD), rng.chance(0.6) ? rng.range(0.8, 1.3) : 0);
  if (r < 0.68) return cladding(rng.pick(CLAD), rng.chance(0.5) ? 1 : 0, true);
  if (r < 0.88) return concretePanels(rng.pick(PAL.concrete), rng.chance(0.5) ? rng.pick(ACCENT) : undefined, 3.6, 4.2);
  return blockWork(rng.pick(BLOCK));
}

// =================================================================== roofs

function turbineVent(sc: Scene, x: number, y: number, z: number): void {
  sc.cylinder(x, y, z, 0.4, 0.28, solid([150, 154, 156]));
  sc.ellipsoid(x, y, z + 0.55, 0.4, 0.4, 0.32, ventHead);
}

function roofGable(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, ridgeX: boolean, rise: number, roofM: Material, end: Material, vents = 0): void {
  sc.gable(x0, y0, x1, y1, z, rise, ridgeX, roofM, end, 0.3);
  const L = ridgeX ? x1 - x0 : y1 - y0;
  for (let i = 0; i < vents; i++) {
    const a = ((i + 0.5) / vents) * L;
    turbineVent(sc, ridgeX ? x0 + a : (x0 + x1) / 2, ridgeX ? (y0 + y1) / 2 : y0 + a, z + rise - 0.15);
  }
}

/** Barrel (arched) roof; the arch spans y if alongX (axis along x). */
function roofBarrel(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, rise: number, roofM: Material, end: Material, alongX = true, segs = 9): void {
  const a0 = alongX ? y0 : x0, a1 = alongX ? y1 : x1;
  const b0 = (alongX ? x0 : y0) - 0.3, b1 = (alongX ? x1 : y1) + 0.3;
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
    sc.poly([P(pa, pz, b0), P(pa, pz, b1), P(qa, qz, b1), P(qa, qz, b0)], roofM, 'roof',
      [[0, acc], [b1 - b0, acc], [b1 - b0, acc + l], [0, acc + l]], o);
    acc += l;
  }
  for (const [b, sg] of [[alongX ? x0 : y0, -1], [alongX ? x1 : y1, 1]] as [number, number][]) {
    sc.poly(arc.map(([a, zz]) => P(a, zz, b)), end, 'side', arc.map(([a, zz]) => [a - a0, zz] as [number, number]), alongX ? [sg, 0, 0] : [0, sg, 0]);
  }
}

/** Flat roof with membrane, parapet, rooflights and mechanical units. */
function roofFlat(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallM: Material, lights = true, clutter = 2): void {
  sc.flat(x0, y0, x1, y1, z, membrane(rng.pick(PAL.flatRoof)), 'roof');
  parapet(sc, x0, y0, x1, y1, z, wallM, 0.6, 0.25);
  if (lights && x1 - x0 > 8 && y1 - y0 > 7) {
    const glassTop = solid([176, 196, 204], 0.08);
    const curb = solid([196, 196, 190]);
    const nx = Math.max(1, Math.floor((x1 - x0 - 3) / 5));
    const ny = Math.max(1, Math.floor((y1 - y0 - 3) / 6));
    const dx = (x1 - x0) / nx, dy = (y1 - y0) / ny;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const cx = x0 + dx * (i + 0.5), cy = y0 + dy * (j + 0.5);
        sc.box(cx - 0.7, cy - 1.4, z, cx + 0.7, cy + 1.4, z + 0.45, { wall: curb, top: glassTop });
      }
    }
  }
  if (clutter > 0) roofClutter(sc, rng, x0 + 0.5, y0 + 0.5, x1 - 0.5, y1 - 0.5, z, clutter);
}

/**
 * Sawtooth roof: repeated shed roofs with glazing on the steep face.
 * alongX: ridges parallel to x and glazing facing +y; else ridges parallel to y, glazing facing +x.
 */
function roofSaw(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, n: number, h: number, alongX: boolean, roofM: Material, glassM: Material, endM: Material): void {
  if (alongX) {
    const d = (y1 - y0) / n, sl = Math.hypot(d, h);
    for (let i = 0; i < n; i++) {
      const ya = y0 + i * d, yb = ya + d;
      sc.poly([[x0, ya, z], [x1, ya, z], [x1, yb, z + h], [x0, yb, z + h]], roofM, 'roof', [[0, 0], [x1 - x0, 0], [x1 - x0, sl], [0, sl]], [0, -h, d]);
      sc.wall(x0, yb, x1, yb, z, z + h, 0, 1, glassM, 'front');
      sc.poly([[x0, ya, z], [x0, yb, z], [x0, yb, z + h]], endM, 'side', [[0, z], [d, z], [d, z + h]], [-1, 0, 0]);
      sc.poly([[x1, ya, z], [x1, yb, z], [x1, yb, z + h]], endM, 'side', [[0, z], [d, z], [d, z + h]], [1, 0, 0]);
      // ridge cap
      sc.box(x0, yb - 0.25, z + h, x1, yb + 0.05, z + h + 0.15, { wall: solid([90, 92, 94]), top: solid([120, 122, 124]) });
    }
  } else {
    const d = (x1 - x0) / n, sl = Math.hypot(d, h);
    for (let i = 0; i < n; i++) {
      const xa = x0 + i * d, xb = xa + d;
      sc.poly([[xa, y0, z], [xa, y1, z], [xb, y1, z + h], [xb, y0, z + h]], roofM, 'roof', [[0, 0], [y1 - y0, 0], [y1 - y0, sl], [0, sl]], [-h, 0, d]);
      sc.wall(xb, y0, xb, y1, z, z + h, 1, 0, glassM, 'side');
      sc.poly([[xa, y0, z], [xb, y0, z], [xb, y0, z + h]], endM, 'back', [[0, z], [d, z], [d, z + h]], [0, -1, 0]);
      sc.poly([[xa, y1, z], [xb, y1, z], [xb, y1, z + h]], endM, 'front', [[0, z], [d, z], [d, z + h]], [0, 1, 0]);
      sc.box(xb - 0.25, y0, z + h, xb + 0.05, y1, z + h + 0.15, { wall: solid([90, 92, 94]), top: solid([120, 122, 124]) });
    }
  }
}

/** Gable roof with a raised glazed monitor (clerestory) along the ridge. */
function roofMonitor(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, ridgeX: boolean, rise: number, roofM: Material, endM: Material, glass: RGB, monH: number): void {
  sc.gable(x0, y0, x1, y1, z, rise, ridgeX, roofM, endM, 0.3);
  const zr = z + rise;
  const glassM = glazing(glass, [70, 72, 76], zr - 0.1, 0.5);
  const side: Material = (ctx, out) => (ctx.t < zr - 0.1 ? endM(ctx, out) : glassM(ctx, out));
  if (ridgeX) {
    const ym = (y0 + y1) / 2, hw = Math.min(3, (y1 - y0) * 0.14);
    const zb = z + rise * (1 - hw / ((y1 - y0) / 2)) - 0.1;
    sc.box(x0 + 1.5, ym - hw, zb, x1 - 1.5, ym + hw, zr + monH, { wall: side, left: endM, right: endM });
    sc.gable(x0 + 1.5, ym - hw, x1 - 1.5, ym + hw, zr + monH, 0.7, true, roofM, endM, 0.3);
  } else {
    const xm = (x0 + x1) / 2, hw = Math.min(3, (x1 - x0) * 0.14);
    const zb = z + rise * (1 - hw / ((x1 - x0) / 2)) - 0.1;
    sc.box(xm - hw, y0 + 1.5, zb, xm + hw, y1 - 1.5, zr + monH, { wall: side, front: endM, back: endM });
    sc.gable(xm - hw, y0 + 1.5, xm + hw, y1 - 1.5, zr + monH, 0.7, false, roofM, endM, 0.3);
  }
}

// =================================================================== geometry helpers

/** Horizontal cylinder approximated by an n-sided prism; axis along x (alongX) or y. */
function hcyl(sc: Scene, alongX: boolean, a0: number, a1: number, c: number, cz: number, r: number, m: Material, endM: Material = m, n = 10): void {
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

/** A box between two points (any horizontal direction, may slope); w wide, h tall. */
function beam(sc: Scene, a: Vec3, b: Vec3, w: number, h: number, side: Material, top: Material): void {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const nx = (-dy / L) * (w / 2), ny = (dx / L) * (w / 2);
  const len = Math.hypot(dx, dy, b[2] - a[2]);
  const A0: Vec3 = [a[0] + nx, a[1] + ny, a[2]], A1: Vec3 = [a[0] - nx, a[1] - ny, a[2]];
  const B0: Vec3 = [b[0] + nx, b[1] + ny, b[2]], B1: Vec3 = [b[0] - nx, b[1] - ny, b[2]];
  const up = (p: Vec3): Vec3 => [p[0], p[1], p[2] + h];
  const st: [number, number][] = [[0, 0], [len, 0], [len, h], [0, h]];
  sc.poly([A0, B0, up(B0), up(A0)], side, 'side', st, [nx, ny, 0]);
  sc.poly([A1, B1, up(B1), up(A1)], side, 'side', st, [-nx, -ny, 0]);
  sc.poly([up(A0), up(B0), up(B1), up(A1)], top, 'roof', [[0, 0], [len, 0], [len, w], [0, w]], [0, 0, 1]);
  if (Math.abs(b[2] - a[2]) > 0.01) sc.poly([A0, B0, B1, A1], side, 'side', [[0, 0], [len, 0], [len, w], [0, w]], [0, 0, -1]);
  const ew: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
  sc.poly([A0, A1, up(A1), up(A0)], side, 'side', ew, [-dx, -dy, 0]);
  sc.poly([B0, B1, up(B1), up(B0)], side, 'side', ew, [dx, dy, 0]);
}

/** Two-sided wall (visible from both sides), for fences and lattices. */
function wall2(sc: Scene, ax: number, ay: number, bx: number, by: number, z0: number, z1: number, m: Material): void {
  const nx = -(by - ay), ny = bx - ax;
  sc.wall(ax, ay, bx, by, z0, z1, nx, ny, m, 'side');
  sc.wall(ax, ay, bx, by, z0, z1, -nx, -ny, m, 'side');
}

/** Open lattice box (truss) visible from all sides. */
function trussBox(sc: Scene, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: RGB, topSolid = true): void {
  const m = truss(c, z0, z1);
  wall2(sc, x0, y0, x1, y0, z0, z1, m);
  wall2(sc, x0, y1, x1, y1, z0, z1, m);
  wall2(sc, x0, y0, x0, y1, z0, z1, m);
  wall2(sc, x1, y0, x1, y1, z0, z1, m);
  if (topSolid) sc.flat(x0, y0, x1, y1, z1, solid(scale(c, 1.05)), 'roof');
}

function post(sc: Scene, x: number, y: number, z0: number, z1: number, w: number, m: Material): void {
  sc.box(x - w / 2, y - w / 2, z0, x + w / 2, y + w / 2, z1, { wall: m, top: m });
}

function paint(sc: Scene, x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  sc.ground(x0, y0, x1, y1, solid(c, 0.1), 0.03);
}

/** Sign mounted flat on a wall facing +y (front) at y, or +x (side) at x. */
function wallSign(sc: Scene, rng: Rng, facing: 'front' | 'right', a0: number, a1: number, at: number, z: number): void {
  const [bg, fg] = signColors(rng);
  const m = signBoard(bg, fg, rng.int(0, 99999));
  if (facing === 'front') sc.wall(a0, at + 0.06, a1, at + 0.06, z, z + 1.2, 0, 1, m, 'front');
  else sc.wall(at + 0.06, a0, at + 0.06, a1, z, z + 1.2, 1, 0, m, 'side');
}

/** Free-standing sign board on two legs, readable from front and back. */
function pylonSign(sc: Scene, rng: Rng, x: number, y: number, w: number, z: number): void {
  const [bg, fg] = signColors(rng);
  const m = signBoard(bg, fg, rng.int(0, 99999));
  const frame = solid([70, 72, 76]);
  post(sc, x - w / 2 + 0.3, y, 0, z, 0.25, frame);
  post(sc, x + w / 2 - 0.3, y, 0, z, 0.25, frame);
  sc.box(x - w / 2, y - 0.15, z, x + w / 2, y + 0.15, z + 1.4, { wall: frame, front: m, back: m, top: frame });
}

// =================================================================== props

function bollard(sc: Scene, x: number, y: number): void {
  sc.cylinder(x, y, 0, 1.0, 0.14, bollardMat, solid(YEL));
}

function lampPost(sc: Scene, x: number, y: number, h: number): void {
  sc.cylinder(x, y, 0, h, 0.13, solid([112, 114, 116]));
  sc.box(x - 0.45, y - 0.25, h, x + 0.45, y + 0.25, h + 0.25, { wall: solid([84, 86, 88]), top: solid([110, 112, 114]) });
  sc.box(x - 0.38, y - 0.2, h - 0.08, x + 0.38, y + 0.2, h, { wall: lampMat, top: lampMat });
}

/** Tall floodlight mast with a lamp head. */
function lightMast(sc: Scene, x: number, y: number, h: number): void {
  sc.cylinder(x, y, 0, h, 0.22, solid([150, 152, 150]));
  sc.box(x - 1.1, y - 0.3, h, x + 1.1, y + 0.3, h + 0.6, { wall: solid([90, 92, 94]), front: lampMat, right: lampMat, top: solid([120, 122, 124]) });
}

function drums(sc: Scene, rng: Rng, x0: number, y0: number, nx: number, ny: number): void {
  const c = rng.pick([[40, 80, 150], [180, 50, 40], [220, 180, 40], [50, 120, 70], [120, 124, 128]] as RGB[]);
  const side: Material = (ctx, out) => set(out, c, Math.abs(ctx.t - 0.3) < 0.05 || Math.abs(ctx.t - 0.6) < 0.05 ? 0.78 : 1);
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      if (rng.chance(0.85)) sc.cylinder(x0 + i * 0.68 + 0.34, y0 + j * 0.68 + 0.34, 0, 0.9, 0.3, side, solid(scale(c, 0.85)));
    }
  }
}

function palletStack(sc: Scene, rng: Rng, x: number, y: number, levels = 1): void {
  let z = 0;
  for (let l = 0; l < levels; l++) {
    sc.box(x - 0.6, y - 0.5, z, x + 0.6, y + 0.5, z + 0.15, { wall: solid([118, 92, 62], 0.15), top: solid([156, 122, 82], 0.12) });
    z += 0.15;
    const kind = rng.int(0, 3);
    const gh = rng.range(0.6, 1.2);
    const gc: RGB = kind === 0 ? [184, 144, 98] : kind === 1 ? [222, 224, 222] : kind === 2 ? rng.pick([[96, 128, 160], [170, 70, 60], [80, 130, 90]] as RGB[]) : [204, 190, 154];
    sc.box(x - 0.55, y - 0.45, z, x + 0.55, y + 0.45, z + gh, { wall: goodsMat(gc, z, kind === 0), top: solid(scale(gc, 1.04), 0.06) });
    z += gh;
  }
}

/** Rows of pallets inside a rectangle. */
function palletArea(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, fill = 0.75, maxLevels = 2): void {
  const nx = Math.floor((x1 - x0) / 1.45), ny = Math.floor((y1 - y0) / 1.25);
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      if (rng.chance(fill)) palletStack(sc, rng, x0 + 0.72 + i * 1.45, y0 + 0.62 + j * 1.25, rng.int(1, maxLevels));
    }
  }
}

function crate(sc: Scene, x: number, y: number, z: number, s: number): void {
  const m = crateMat(z, s);
  sc.box(x - s / 2, y - s / 2, z, x + s / 2, y + s / 2, z + s, { wall: m, top: m });
}

function crates(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number): void {
  const s = rng.range(1.1, 1.5);
  const nx = Math.floor((x1 - x0) / (s + 0.15)), ny = Math.floor((y1 - y0) / (s + 0.15));
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      if (!rng.chance(0.8)) continue;
      const cx = x0 + (i + 0.5) * (s + 0.15), cy = y0 + (j + 0.5) * (s + 0.15);
      crate(sc, cx, cy, 0, s);
      if (rng.chance(0.45)) crate(sc, cx, cy, s, s * 0.92);
    }
  }
}

function container(sc: Scene, x0: number, y0: number, z: number, alongX: boolean, len: number, c: RGB): void {
  const W = 2.44, Hc = 2.6;
  const x1 = alongX ? x0 + len : x0 + W;
  const y1 = alongX ? y0 + W : y0 + len;
  const skin = containerSkin(c, z);
  const end = containerEnd(c, z);
  const top = solid(scale(c, 0.92), 0.08);
  sc.box(x0, y0, z, x1, y1, z + Hc, alongX ? { wall: skin, left: end, right: end, top } : { wall: skin, front: end, back: end, top });
}

/** A row of container stacks starting at (x0, y0), each `len` long along the row axis. */
function containerRow(sc: Scene, rng: Rng, x0: number, y0: number, alongX: boolean, len: number, count: number, maxLevels: number): void {
  for (let i = 0; i < count; i++) {
    const levels = rng.int(1, maxLevels);
    const off = i * (len + 0.25);
    for (let l = 0; l < levels; l++) {
      container(sc, alongX ? x0 + off : x0, alongX ? y0 : y0 + off, l * 2.6, alongX, len, rng.pick(CONT));
    }
  }
}

function forklift(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean, pos: boolean): void {
  const c = rng.pick([YEL, [222, 120, 32], [200, 60, 40], [60, 120, 70]] as RGB[]);
  const body = solid(c, 0.05), dk = solid([50, 50, 52]);
  const d = pos ? 1 : -1;
  const B = (a0: number, a1: number, b0: number, b1: number, z0: number, z1: number, m: BoxMats): void => {
    const p0 = Math.min(a0 * d, a1 * d), p1 = Math.max(a0 * d, a1 * d);
    if (alongX) sc.box(x + p0, y + b0, z0, x + p1, y + b1, z1, m);
    else sc.box(x + b0, y + p0, z0, x + b1, y + p1, z1, m);
  };
  B(-1.1, 0.7, -0.55, 0.55, 0.3, 1.25, { wall: body, top: body });
  B(-1.0, -0.2, -0.6, 0.6, 0, 0.55, { wall: dk, top: dk });
  B(0.2, 0.7, -0.6, 0.6, 0, 0.5, { wall: dk, top: dk });
  B(-0.6, 0.5, -0.55, 0.55, 2.1, 2.2, { wall: dk, top: dk });
  B(-0.6, -0.5, -0.55, -0.45, 1.25, 2.1, { wall: dk });
  B(-0.6, -0.5, 0.45, 0.55, 1.25, 2.1, { wall: dk });
  B(0.4, 0.5, -0.55, -0.45, 1.25, 2.1, { wall: dk });
  B(0.4, 0.5, 0.45, 0.55, 1.25, 2.1, { wall: dk });
  B(0.7, 0.85, -0.45, 0.45, 0.1, 2.5, { wall: solid([70, 70, 72]), top: dk });
  B(0.85, 2.0, -0.4, -0.25, 0.05, 0.15, { wall: dk, top: dk });
  B(0.85, 2.0, 0.25, 0.4, 0.05, 0.15, { wall: dk, top: dk });
}

function skip(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean): void {
  const c = rng.pick([[60, 110, 70], [50, 80, 130], [200, 120, 40], [160, 50, 40], [90, 96, 100]] as RGB[]);
  const hx = alongX ? 1.7 : 0.95, hy = alongX ? 0.95 : 1.7;
  sc.box(x - hx, y - hy, 0, x + hx, y + hy, 1.35, { wall: solid(c, 0.08), top: bulk([96, 86, 74], 13) });
}

function scrapPile(sc: Scene, rng: Rng, x: number, y: number, r: number): void {
  sc.cone(x, y, 0, r * 0.7, r, bulk(rng.pick(RUSTY), 17));
  for (let i = 0; i < 6; i++) {
    const a = rng.range(0, Math.PI * 2), d = rng.range(0, r * 0.6);
    const w = rng.range(0.3, 1.0), l = rng.range(0.6, 2.0);
    const px = x + Math.cos(a) * d, py = y + Math.sin(a) * d;
    const ax = rng.chance(0.5);
    const z = Math.max(0, (1 - d / r) * r * 0.7 - 0.5);
    sc.box(px - (ax ? l : w) / 2, py - (ax ? w : l) / 2, z, px + (ax ? l : w) / 2, py + (ax ? w : l) / 2, z + rng.range(0.2, 0.5), { wall: solid(rng.pick(RUSTY), 0.15), top: solid(rng.pick([...RUSTY, STEEL]), 0.15) });
  }
}

/** A bundle of pipes on timber bearers, axis along x or y. */
function pipeStack(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean, len: number): void {
  const c = rng.pick([[120, 124, 128], [150, 90, 60], [70, 90, 120], [180, 170, 150]] as RGB[]);
  const r = rng.range(0.18, 0.3);
  const bear = solid([110, 86, 60]);
  for (const f of [0.15, 0.85]) {
    const a = (alongX ? x : y) - len / 2 + len * f;
    if (alongX) sc.box(a - 0.15, y - 1.0, 0, a + 0.15, y + 1.0, 0.2, { wall: bear, top: bear });
    else sc.box(x - 1.0, a - 0.15, 0, x + 1.0, a + 0.15, 0.2, { wall: bear, top: bear });
  }
  const m = solid(c, 0.05), end = solid(scale(c, 0.6));
  const rows = rng.int(2, 3);
  for (let row = 0; row < rows; row++) {
    const n = 4 - row;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * r * 2.05;
      const cz = 0.2 + r + row * r * 1.8;
      if (alongX) hcyl(sc, true, x - len / 2, x + len / 2, y + off, cz, r, m, end, 6);
      else hcyl(sc, false, y - len / 2, y + len / 2, x + off, cz, r, m, end, 6);
    }
  }
}

type LorryKind = 'semi' | 'box' | 'tanker' | 'flat' | 'tractor';

/** Truck centered at (x, y), length L along x or y; the cab is at the positive end if cabPos. */
function lorry(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean, cabPos: boolean, kind: LorryKind, L: number): void {
  const hw = 1.25;
  const cabL = kind === 'box' ? 2.3 : 2.5;
  const dir = cabPos ? 1 : -1;
  const range = (a0: number, a1: number): [number, number] => {
    const p0 = -L / 2 + a0, p1 = -L / 2 + a1;
    return dir > 0 ? [p0, p1] : [-p1, -p0];
  };
  const seg = (a0: number, a1: number, z0: number, z1: number, mats: BoxMats, half = hw): void => {
    const [q0, q1] = range(a0, a1);
    if (alongX) sc.box(x + q0, y - half, z0, x + q1, y + half, z1, mats);
    else sc.box(x - half, y + q0, z0, x + half, y + q1, z1, mats);
  };
  const tire: BoxMats = { wall: solid([34, 34, 36]), top: solid([40, 40, 42]) };
  const chassis: BoxMats = { wall: solid([50, 50, 52]), top: solid([60, 60, 62]) };
  const cabC = rng.pick(CAB);
  const bodyC = rng.pick(TRAILER);
  const stripe = rng.chance(0.5) ? rng.pick(ACCENT) : null;
  const cabStart = L - cabL;
  const frontKey: keyof BoxMats = alongX ? (cabPos ? 'right' : 'left') : (cabPos ? 'front' : 'back');
  const cab: BoxMats = { wall: cabSide(cabC), top: solid(scale(cabC, 0.95)) };
  cab[frontKey] = windshield(cabC);
  if (kind === 'tractor') {
    seg(0.1, cabStart, 0.5, 1.15, chassis, hw - 0.3);
    seg(0.2, 1.5, 0, 1.0, tire);
    seg(0.3, 1.6, 1.0, 1.2, { wall: solid([70, 70, 72]), top: solid([84, 84, 86]) }, 0.9);
  } else if (kind === 'box') {
    seg(0, cabStart - 0.15, 0.9, 3.6, { wall: trailerSkin(bodyC, stripe, 0.9), top: solid(scale(bodyC, 0.96)) });
    seg(0.3, cabStart, 0.45, 0.9, chassis, hw - 0.2);
    seg(0.5, 1.9, 0, 0.95, tire);
  } else {
    const tl = cabStart - 0.5;
    if (kind === 'semi') {
      seg(0, tl, 1.2, 4.0, { wall: trailerSkin(bodyC, stripe, 1.2), top: solid(scale(bodyC, 0.96)) });
    } else if (kind === 'tanker') {
      seg(0.2, tl - 0.2, 0.9, 1.35, chassis, hw - 0.35);
      const [q0, q1] = range(0.1, tl);
      const tc = rng.pick([[206, 210, 212], [228, 228, 222], [200, 186, 60], [190, 70, 50]] as RGB[]);
      const tm: Material = (ctx, out) => set(out, tc, Math.abs(ctx.t - 2.45) < 0.08 ? 0.85 : 1);
      if (alongX) hcyl(sc, true, x + q0, x + q1, y, 2.45, 1.2, tm, solid(scale(tc, 0.85)), 10);
      else hcyl(sc, false, y + q0, y + q1, x, 2.45, 1.2, tm, solid(scale(tc, 0.85)), 10);
      seg(tl * 0.45, tl * 0.55, 3.6, 3.85, { wall: solid([90, 92, 94]), top: solid([110, 112, 114]) }, 0.5);
    } else {
      seg(0, tl, 1.15, 1.45, { wall: solid([60, 60, 62]), top: solid([120, 100, 74], 0.1) });
      const cargo = rng.int(0, 2);
      if (cargo === 0) {
        for (let a = 1; a + 1.6 < tl; a += 2.2) {
          const [q0, q1] = range(a, a + 1.5);
          const cc = (q0 + q1) / 2;
          sc.cylinder(alongX ? x + cc : x, alongX ? y : y + cc, 1.45, 1.2, 0.8, solid([150, 154, 158]), solid([96, 98, 102]));
        }
      } else if (cargo === 1) {
        seg(0.5, tl - 0.5, 1.45, 2.6, { wall: crateMat(1.45, 1.15), top: crateMat(1.45, 1.15) }, hw - 0.1);
      } else {
        const [q0, q1] = range(0.3, tl - 0.3);
        for (let i = 0; i < 3; i++) {
          const off = (i - 1) * 0.7;
          if (alongX) hcyl(sc, true, x + q0, x + q1, y + off, 1.8, 0.33, solid([120, 124, 128]), solid([70, 72, 74]), 6);
          else hcyl(sc, false, y + q0, y + q1, x + off, 1.8, 0.33, solid([120, 124, 128]), solid([70, 72, 74]), 6);
        }
      }
    }
    seg(0.4, 3.0, 0, 1.05, tire);
    seg(tl - 3.6, tl - 3.3, 0, 1.2, chassis, hw - 0.4);
    seg(tl - 1.0, cabStart + 0.2, 0.5, 1.2, chassis, hw - 0.3);
    seg(cabStart - 1.5, cabStart - 0.1, 0, 1.0, tire);
  }
  seg(cabStart, L, 0.55, kind === 'box' ? 3.0 : 3.2, cab);
  seg(L - 1.0, L - 0.3, 0, 0.95, tire);
  if (kind !== 'box') seg(cabStart + 0.3, L - 0.6, 3.2, 3.75, { wall: solid(scale(cabC, 0.88)), top: solid(cabC) }, hw - 0.15);
}

/** Portable site cabin. */
function cabin(sc: Scene, rng: Rng, x0: number, y0: number, alongX: boolean, z = 0): void {
  const L = 6, W = 2.5, Hh = 2.7;
  const c = rng.pick([[226, 222, 210], [200, 206, 196], [214, 200, 160], [180, 196, 210], [230, 230, 226]] as RGB[]);
  const base = ribbon(cladding(c, 0, true), z + 1.0, z + 2.0, rng.pick(GLASS), 2.4, 0.5);
  const x1 = alongX ? x0 + L : x0 + W, y1 = alongX ? y0 + W : y0 + L;
  const doorM = openings(base, [{ c: 1.2, w: 0.9, h: 2.0, z0: z + 0.1, col: [90, 96, 104], kind: 'man' }]);
  const mats: BoxMats = { wall: base, top: solid(scale(c, 0.85), 0.05) };
  if (alongX) mats.front = doorM; else mats.right = doorM;
  sc.box(x0, y0, z + 0.15, x1, y1, z + Hh, mats);
  if (z === 0) {
    const dk = solid([60, 60, 62]);
    sc.box(x0 + 0.2, y0 + 0.2, 0, x1 - 0.2, y1 - 0.2, 0.15, { wall: dk });
  }
}

function fenceRun(sc: Scene, ax: number, ay: number, bx: number, by: number, h: number): void {
  if (Math.hypot(bx - ax, by - ay) < 0.5) return;
  wall2(sc, ax, ay, bx, by, 0, h, chainLink);
  const pm = solid([110, 112, 114]);
  const L = Math.hypot(bx - ax, by - ay);
  const n = Math.max(1, Math.round(L / 3));
  for (let i = 0; i <= n; i++) {
    const px = ax + ((bx - ax) * i) / n, py = ay + ((by - ay) * i) / n;
    post(sc, px, py, 0, h + 0.1, 0.16, pm);
  }
}

/** Chain-link fence around the lot with a gap on the front edge between g0 and g1 (x). */
function perimeterFence(sc: Scene, g0: number, g1: number, h = 2.2, back = true): void {
  const S = sc.S, e = 0.4;
  if (back) fenceRun(sc, e, e, S - e, e, h);
  fenceRun(sc, e, e, e, S - e, h);
  fenceRun(sc, S - e, e, S - e, S - e, h);
  fenceRun(sc, e, S - e, g0, S - e, h);
  fenceRun(sc, g1, S - e, S - e, S - e, h);
}

/** Small office/admin block with windows, flat roof and an entrance canopy (front = +y). */
function officeBlock(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, floors: number, sign = true): void {
  const r = rng.next();
  const base: Material = r < 0.4 ? brick(rng.pick(PAL.brick)) : r < 0.75 ? concretePanels(rng.pick(PAL.concrete)) : cladding(rng.pick(CLAD), 0.6, true);
  const spec = standardWindows(rng, floors, { door: rng.pick(PAL.door), margin: 0.7, lit: rng.range(0.3, 0.6) });
  const wall = grime(windows(base, spec), 0.6);
  const zTop = floors * FLOOR + 0.3;
  sc.box(x0, y0, 0, x1, y1, zTop, { wall });
  roofFlat(sc, rng, x0, y0, x1, y1, zTop, base, false, 1);
  const cx = (x0 + x1) / 2;
  sc.box(cx - 1.6, y1, 2.6, cx + 1.6, y1 + 1.4, 2.85, { wall: solid([80, 82, 86]), top: solid([112, 114, 118]) });
  if (sign && x1 - x0 > 7) {
    const [bg, fg] = signColors(rng);
    const sw = Math.min(8, (x1 - x0) * 0.6);
    const m = signBoard(bg, fg, rng.int(0, 99999));
    const fm = solid([70, 72, 76]);
    sc.box(cx - sw / 2, y1 - 1.2, zTop + 0.6, cx + sw / 2, y1 - 0.9, zTop + 1.9, { wall: fm, front: m, top: fm });
    post(sc, cx - sw / 2 + 0.5, y1 - 1.05, zTop, zTop + 0.6, 0.15, fm);
    post(sc, cx + sw / 2 - 0.5, y1 - 1.05, zTop, zTop + 0.6, 0.15, fm);
  }
}

/** Downspout on a wall face (thin box). */
function downspout(sc: Scene, x: number, y: number, h: number): void {
  const m = solid([96, 98, 100]);
  sc.box(x - 0.12, y - 0.12, 0, x + 0.12, y + 0.12, h, { wall: m, top: m });
}

// =================================================================== heavy parts

type StackStyle = 'brick' | 'striped' | 'concrete' | 'steel';

/** Smokestack with base, taper, top ring and a dark opening. */
function stack(sc: Scene, x: number, y: number, z0: number, h: number, r: number, style: StackStyle, c?: RGB): void {
  const ztop = z0 + h;
  if (style === 'steel') {
    const sc0 = c ?? rng0(STEEL);
    const m = cylStack(sc0, 0, 1e9, 1, h * 0.8, h);
    sc.cylinder(x, y, z0, h, r, m);
    for (let z = z0 + 4; z < ztop - 1; z += 5) sc.cylinder(x, y, z, 0.25, r + 0.1, solid(scale(sc0, 0.8)));
    sc.cylinder(x, y, ztop - 0.6, 0.6, r + 0.12, solid([60, 58, 56]), solid([60, 58, 56]));
    sc.cylinder(x, y, ztop, 0.05, r * 0.8, solid([22, 20, 20]));
    return;
  }
  const pedH = style === 'brick' ? Math.min(5, h * 0.12) : Math.min(3, h * 0.06);
  const bc = c ?? (style === 'brick' ? PAL.brick[1] : PAL.concrete[1]);
  const pr = r * 1.3;
  if (style === 'brick') {
    const ped = brick(bc);
    sc.box(x - pr, y - pr, z0, x + pr, y + pr, z0 + pedH, { wall: grime(ped), top: solid(scale(bc, 0.8)) });
    sc.box(x - pr - 0.15, y - pr - 0.15, z0 + pedH - 0.5, x + pr + 0.15, y + pr + 0.15, z0 + pedH, { wall: solid(scale(bc, 0.85)), top: solid(scale(bc, 0.75)) });
  } else {
    sc.cylinder(x, y, z0, pedH, pr, silocrete([170, 166, 158]), solid([150, 146, 140]));
  }
  const segs = 6;
  const taper = style === 'brick' ? 0.3 : 0.22;
  const sh = (h - pedH) / segs;
  const sootFrom = h * 0.82, sootTo = h;
  for (let i = 0; i < segs; i++) {
    const zz = z0 + pedH + i * sh;
    const rr = r * (1 - taper * (i / segs));
    const zo = zz - z0;
    const m = style === 'brick'
      ? cylBrick(bc, zo, sootFrom, sootTo, mix(bc, [230, 210, 180], 0.35))
      : style === 'striped'
        ? cylStack(PAL.concrete[0], zo, h * 0.62, (h * 0.38) / 7, sootFrom, sootTo)
        : cylStack(c ?? [178, 174, 166], zo, 1e9, 1, sootFrom, sootTo);
    sc.cylinder(x, y, zz, sh + 0.02, rr, m);
  }
  const rt = r * (1 - taper * ((segs - 1) / segs));
  if (style === 'striped') {
    for (const f of [0.55, 0.88]) {
      const zz = z0 + h * f;
      const rr = r * (1 - taper * clamp01((h * f - pedH) / (h - pedH))) + 0.7;
      sc.cylinder(x, y, zz, 0.25, rr, solid([70, 72, 74]));
      sc.cylinder(x, y, zz + 0.25, 1.0, rr - 0.05, railing([90, 92, 94]));
    }
    sc.box(x - 0.3, y + rt - 0.1, ztop - 1.6, x + 0.3, y + rt + 0.3, ztop - 1.2, { wall: redLight, top: redLight });
    sc.box(x + rt - 0.1, y - 0.3, ztop - 1.6, x + rt + 0.3, y + 0.3, ztop - 1.2, { wall: redLight, top: redLight });
  }
  sc.cylinder(x, y, ztop - 1.1, 1.1, rt * 1.12, style === 'brick' ? cylBrick(bc, h - 1.1, 0, 1, undefined) : solid([64, 62, 60]), solid([58, 54, 52]));
  sc.cylinder(x, y, ztop, 0.05, rt * 0.8, solid([22, 20, 20]));
}

function rng0(c: RGB): RGB {
  return c;
}

/** Vertical storage tank with roof, spiral stair and top railing. */
function tank(sc: Scene, x: number, y: number, r: number, h: number, c: RGB, roof: 'cone' | 'dome' | 'float' | 'flat', band: RGB | null = null, z0 = 0): void {
  const cap = roof === 'float' ? solid([128, 130, 128], 0.08) : solid(scale(c, 0.92));
  sc.cylinder(x, y, z0, h, r, tankSkin(c, band, r > 1.8), cap);
  if (roof === 'cone') sc.cone(x, y, z0 + h, r * 0.2, r * 1.02, coneRoof(scale(c, 0.96)));
  else if (roof === 'dome') sc.ellipsoid(x, y, z0 + h, r, r, r * 0.3, coneRoof(c));
  else if (roof === 'float') sc.cylinder(x, y, z0 + h - 0.05, 0.12, r * 0.7, solid([110, 112, 110]), solid([118, 120, 118]));
  if (r > 1.8) sc.cylinder(x, y, z0 + h, 0.95, r - 0.05, railing([96, 98, 100]));
}

/** Concrete silo or corrugated steel bin. */
function silo(sc: Scene, x: number, y: number, r: number, h: number, c: RGB, steel: boolean): void {
  if (steel) {
    sc.cylinder(x, y, 0, h, r, binSkin(c), solid(scale(c, 0.9)));
    sc.cone(x, y, h, r * 0.42, r * 1.04, coneRoof(scale(c, 1.02)));
    sc.cylinder(x, y, h + r * 0.38, 0.5, r * 0.18, solid(scale(c, 0.8)), solid(scale(c, 0.7)));
  } else {
    sc.cylinder(x, y, 0, h, r, silocrete(c), solid(scale(c, 0.88), 0.05));
  }
}

/** Hyperbolic cooling tower built from stacked thin cylinders, open top. */
function coolingTower(sc: Scene, x: number, y: number, R: number, H: number): void {
  const c: RGB = [196, 192, 184];
  const zt = H * 0.78, Rt = R * 0.64;
  const b = zt / Math.sqrt((R / Rt) ** 2 - 1);
  const rOf = (z: number): number => Rt * Math.sqrt(1 + ((z - zt) / b) ** 2);
  const n = Math.max(14, Math.round(H / 1.6));
  const dz = H / n;
  for (let i = 0; i < n; i++) {
    const z = i * dz;
    const r = rOf(z + dz * 0.5);
    sc.cylinder(x, y, z, dz + 0.03, r, towerShell(c, z, H), i === n - 1 ? solid(scale(c, 0.9)) : undefined);
  }
  const rTop = rOf(H);
  sc.cylinder(x, y, H, 0.05, rTop - 0.45, solid([46, 48, 50]));
  // support legs ring shadow: low dark plinth
  sc.cylinder(x, y, 0, 0.3, R + 0.3, solid([150, 148, 142]), solid([160, 158, 152]));
}

/** Distillation column with platforms and railings. */
function column(sc: Scene, x: number, y: number, r: number, h: number, c: RGB): void {
  sc.cylinder(x, y, 0, h, r, tankSkin(c, null, false), solid(scale(c, 0.9)));
  sc.ellipsoid(x, y, h, r, r, r * 0.55, coneRoof(c));
  const grate = solid([80, 82, 84]);
  for (let z = 6; z < h - 1.5; z += 6.5) {
    sc.cylinder(x, y, z, 0.2, r + 0.7, grate, grate);
    sc.cylinder(x, y, z + 0.2, 1.0, r + 0.68, railing([200, 170, 40]));
  }
  sc.box(x + r - 0.05, y - 0.3, 0, x + r + 0.35, y + 0.3, h - 0.5, { wall: truss([90, 92, 94], 0, h), top: grate });
}

/** Spherical pressure tank (LPG sphere) on legs. */
function sphereTank(sc: Scene, x: number, y: number, r: number, c: RGB): void {
  const cz = r + 2.2;
  const legM = solid([150, 152, 150]);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    sc.cylinder(x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9, 0, cz, 0.22, legM);
  }
  const sm: Material = (ctx, out) => set(out, c, (Math.abs(ctx.t) < 0.25 ? 0.86 : 1) * (1 + (nz(ctx) - 0.5) * 0.04));
  sc.ellipsoid(x, y, cz, r, r, r, sm);
  sc.cylinder(x, y, cz + r - 0.15, 0.8, r * 0.3, railing([90, 92, 94]));
  // stair tower
  trussBox(sc, x + r + 0.3, y - 0.8, 0, x + r + 1.9, y + 0.8, cz + r * 0.6, [110, 112, 116]);
  beam(sc, [x + r + 0.3, y, cz + r * 0.6], [x + r * 0.35, y, cz + r * 0.92], 0.9, 0.15, solid([90, 92, 94]), solid([110, 112, 114]));
}

/** Pipe rack: posts with crossbeams and a bundle of pipes, running along x or y. */
function pipeRack(sc: Scene, rng: Rng, alongX: boolean, a0: number, a1: number, c: number, z: number, w: number, nPipes: number): void {
  const steel = solid([104, 98, 92]);
  const L = a1 - a0;
  const n = Math.max(1, Math.round(L / 6));
  for (let i = 0; i <= n; i++) {
    const a = a0 + (L * i) / n;
    for (const side of [-1, 1]) {
      const q = c + (side * w) / 2;
      if (alongX) post(sc, a, q, 0, z, 0.3, steel); else post(sc, q, a, 0, z, 0.3, steel);
    }
    if (alongX) sc.box(a - 0.15, c - w / 2 - 0.15, z - 0.35, a + 0.15, c + w / 2 + 0.15, z, { wall: steel, top: steel });
    else sc.box(c - w / 2 - 0.15, a - 0.15, z - 0.35, c + w / 2 + 0.15, a + 0.15, z, { wall: steel, top: steel });
  }
  const cols: RGB[] = [[184, 188, 190], [206, 176, 64], [96, 126, 96], [150, 96, 66], [206, 206, 200], [76, 96, 136], [170, 60, 50]];
  for (let j = 0; j < nPipes; j++) {
    const r = rng.range(0.16, 0.34);
    const off = nPipes === 1 ? 0 : -w / 2 + 0.4 + (j * (w - 0.8)) / (nPipes - 1);
    const pc = rng.pick(cols);
    if (alongX) hcyl(sc, true, a0 - 0.2, a1 + 0.2, c + off, z + r, r, solid(pc, 0.04), solid(scale(pc, 0.7)), 6);
    else hcyl(sc, false, a0 - 0.2, a1 + 0.2, c + off, z + r, r, solid(pc, 0.04), solid(scale(pc, 0.7)), 6);
  }
}

/** Gantry crane spanning x0..x1 at y = yc. */
function gantryCrane(sc: Scene, rng: Rng, x0: number, x1: number, yc: number, h: number, yMin: number, yMax: number): void {
  const c = rng.pick([YEL, [222, 120, 32], [60, 100, 160], [200, 60, 40]] as RGB[]);
  const col = solid(c, 0.04), dk = solid(scale(c, 0.75));
  const rail = solid([60, 60, 62]);
  for (const x of [x0, x1]) {
    sc.box(x - 0.25, yMin, 0, x + 0.25, yMax, 0.15, { wall: rail, top: solid([110, 110, 112]) });
    sc.box(x - 0.45, yc - 3, 0, x + 0.45, yc + 3, 1.0, { wall: dk, top: col });
    for (const dy of [-2.4, 2.4]) sc.box(x - 0.35, yc + dy - 0.35, 1.0, x + 0.35, yc + dy + 0.35, h, { wall: col, top: col });
    sc.box(x - 0.4, yc - 2.8, h - 1.0, x + 0.4, yc + 2.8, h, { wall: col, top: col });
  }
  for (const dy of [-1.2, 0.6]) {
    sc.box(x0 - 0.6, yc + dy, h, x1 + 0.6, yc + dy + 0.6, h + 1.7, { wall: truss(c, h, h + 1.7), front: truss(c, h, h + 1.7), top: col });
  }
  const tx = rng.range(x0 + 4, x1 - 4);
  sc.box(tx - 1.4, yc - 1.4, h + 1.7, tx + 1.4, yc + 1.4, h + 2.9, { wall: col, top: dk });
  sc.box(x0 + 0.6, yc - 1.0, h - 2.6, x0 + 2.4, yc + 1.0, h - 0.2, { wall: openings(col, [{ c: 1.0, w: 1.6, h: 1.0, z0: h - 1.6, kind: 'win' }]), top: col });
  const hz = rng.range(3, h * 0.5);
  sc.box(tx - 0.05, yc - 0.05, hz + 0.6, tx + 0.05, yc + 0.05, h, { wall: solid([40, 40, 40]) });
  sc.box(tx - 0.4, yc - 0.4, hz, tx + 0.4, yc + 0.4, hz + 0.6, { wall: hazard(0.25), top: solid(YEL) });
}

/** Enclosed inclined conveyor gallery from a to b with support trestles. */
function conveyor(sc: Scene, a: Vec3, b: Vec3, c: RGB = [170, 168, 160]): void {
  const side = cladding(c);
  beam(sc, a, b, 1.8, 2.0, side, sheetRoof(scale(c, 0.9), 0, false));
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.floor(L / 9);
  const steel = solid([96, 92, 88]);
  for (let i = 1; i <= n; i++) {
    const f = i / (n + 1);
    const px = a[0] + (b[0] - a[0]) * f, py = a[1] + (b[1] - a[1]) * f, pz = a[2] + (b[2] - a[2]) * f;
    if (pz < 2) continue;
    trussBox(sc, px - 0.7, py - 0.7, 0, px + 0.7, py + 0.7, pz, [100, 96, 92], false);
    void steel;
  }
}

/** Open steel frame structure with grating floors. */
function steelFrame(sc: Scene, x0: number, y0: number, x1: number, y1: number, levels: number, lh: number, c: RGB): void {
  const m = solid(c, 0.05);
  const grate: Material = (ctx, out) => set(out, [92, 94, 96], fr(ctx.s / 0.5) < 0.3 || fr(ctx.t / 0.5) < 0.3 ? 0.8 : 1);
  const nx = Math.max(1, Math.round((x1 - x0) / 4)), ny = Math.max(1, Math.round((y1 - y0) / 4));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      post(sc, x0 + ((x1 - x0) * i) / nx, y0 + ((y1 - y0) * j) / ny, 0, levels * lh, 0.32, m);
    }
  }
  for (let l = 1; l <= levels; l++) {
    const z = l * lh;
    sc.box(x0 - 0.15, y0 - 0.15, z - 0.3, x1 + 0.15, y1 + 0.15, z, { wall: m, top: grate });
  }
  wall2(sc, x0, y1, x1, y1, 0, lh, truss(c, 0, lh));
  wall2(sc, x1, y0, x1, y1, lh, 2 * lh, truss(c, lh, 2 * lh));
}

// =================================================================== ind-1: light industry

/** Tree kept far enough from the lot edge that its crown stays inside the footprint. */
function tree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75): void {
  const m = 3.4 * k + 0.4;
  smallTree(sc, rng, Math.min(sc.S - m, Math.max(m, x)), Math.min(sc.S - m, Math.max(m, y)), k);
}

function greenStrip(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, trees: number): void {
  sc.ground(x0, y0, x1, y1, lawn([104, 146, 64], false), 0.02);
  for (let i = 0; i < trees; i++) {
    const tx = rng.range(x0 + 1, Math.max(x0 + 1.01, x1 - 1)), ty = rng.range(y0 + 1, Math.max(y0 + 1.01, y1 - 1));
    tree(sc, rng, tx, ty, rng.range(0.6, 0.8));
  }
}

/** Warehouse / distribution shed with roll-up doors or a loading dock. */
function warehouse(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 2;
  sc.ground(0, 0, S, S, slab(rng.pick(PAVE), 4, 0.3));
  const h = big ? rng.range(7.5, 9.5) : rng.range(5.6, 7);
  const apron = big ? rng.range(12.5, 14) : rng.range(5.2, 6.2);
  const office = big && rng.chance(0.55);
  const x0 = rng.range(0.9, 1.4);
  const x1 = S - (office ? rng.range(7, 8.5) : rng.range(0.9, 2.2));
  const y0 = rng.range(0.9, 1.4);
  const y1 = S - apron;
  const w = x1 - x0;
  const base = wallBase(rng);
  const doorC = rng.pick(DOORC);
  const front: Opening[] = [];
  const docks: number[] = [];
  let dStart = x1;
  if (big) {
    const sp = rng.range(4.2, 4.8);
    const n = Math.max(2, Math.min(5, Math.floor((w - 9) / sp)));
    dStart = x1 - 1.6 - n * sp;
    for (let i = 0; i < n; i++) {
      const c = dStart + sp * (i + 0.5);
      docks.push(c);
      front.push({ c, w: 3, h: 3.1, z0: 1.25, col: doorC, kind: 'dock' });
    }
    if (dStart - x0 > 7) front.push({ c: dStart - 3, w: 4, h: 4.6, col: doorC, kind: 'roll' });
    front.push({ c: x0 + 1.4, w: 1.0, h: 2.2, col: [90, 96, 104], kind: 'man' });
    front.push({ c: x0 + 2.6, w: 3.4, h: 1.2, z0: 4.4, kind: 'win' });
  } else {
    const n = w > 12.6 ? 2 : 1;
    for (let i = 0; i < n; i++) front.push({ c: x1 - 2.5 - i * 4.8, w: 3.5, h: 4.0, col: doorC, kind: 'roll' });
    front.push({ c: x0 + 1.2, w: 1.0, h: 2.1, col: [90, 96, 104], kind: 'man' });
    if (x1 - 2.5 - (n - 1) * 4.8 - 1.75 > x0 + 4.2) front.push({ c: x0 + 3.0, w: 1.8, h: 1.1, z0: 1.0, kind: 'win' });
  }
  const glass = rng.pick(GLASS);
  const sideM = rng.chance(0.7) ? ribbon(base, h - 2.1, h - 1.1, glass, rng.chance(0.5) ? 6 : 0) : base;
  const doors: Doors = { front };
  if (rng.chance(0.5)) doors.right = [{ c: y0 + 2, w: 1.0, h: 2.1, col: [90, 96, 104], kind: 'man' }];
  hallBody(sc, x0, y0, x1, y1, 0, h, { front: base, back: sideM, left: sideM, right: sideM }, doors);
  const roofC = rng.pick(ROOF);
  const rt = rng.int(0, 2);
  if (rt === 0) roofGable(sc, x0, y0, x1, y1, h, true, (y1 - y0) * rng.range(0.08, 0.13), sheetRoof(roofC, rng.chance(0.6) ? rng.range(4, 6) : 0), base, rng.int(1, big ? 5 : 3));
  else if (rt === 1) roofBarrel(sc, x0, y0, x1, y1, h, (y1 - y0) * rng.range(0.12, 0.17), sheetRoof(roofC, rng.chance(0.5) ? 5 : 0, false), base, true);
  else roofFlat(sc, rng, x0, y0, x1, y1, h, base, true, big ? 3 : 1);
  downspout(sc, x0 + 0.25, y1 + 0.13, h);
  downspout(sc, x1 - 0.25, y1 + 0.13, h);
  // Sign over the office end of the facade.
  if (rng.chance(0.75)) wallSign(sc, rng, 'front', x0 + 0.5, x0 + Math.min(7, w * 0.38), y1, h - 1.7);

  if (big) {
    // Truck court with guide lines and backed-in trucks.
    sc.ground(dStart - 0.4, y1, x1 - 1.2, S - 0.4, asphalt(0.5), 0.02);
    if (rng.chance(0.55)) {
      sc.box(dStart - 0.4, y1, 5.0, x1 - 1.2, y1 + 2.4, 5.3, { wall: solid([196, 196, 192]), top: solid([150, 154, 156]) });
    }
    for (const c of docks) {
      paint(sc, c - 1.75, y1 + 1, c - 1.55, S - 1.5, YEL);
      paint(sc, c + 1.55, y1 + 1, c + 1.75, S - 1.5, YEL);
      sc.box(c - 0.15, y1, 4.5, c + 0.15, y1 + 0.3, 4.75, { wall: lampMat, top: lampMat });
      if (rng.chance(0.65)) {
        const L = Math.min(apron - 1.0, rng.range(12, 14));
        lorry(sc, rng, c, y1 + 0.25 + L / 2, false, true, rng.chance(0.8) ? 'semi' : 'box', L);
      }
    }
    if (dStart - x0 > 7) {
      bollard(sc, dStart - 5.3, y1 + 0.5);
      bollard(sc, dStart - 0.7, y1 + 0.5);
      if (rng.chance(0.6)) forklift(sc, rng, dStart - 3, y1 + 3.5, false, false);
      palletArea(sc, rng, x0 + 0.5, y1 + 4.5, Math.min(dStart - 5.5, x0 + 7), y1 + 8, 0.6);
    }
    if (office) {
      const oy1 = y1 + rng.range(0, 1.5), oy0 = oy1 - rng.range(8, 11);
      officeBlock(sc, rng, x1, oy0, S - 0.9, oy1, 2, false);
      for (let cy = oy1 + 3; cy < S - 2; cy += 2.6) car(sc, rng, (x1 + S) / 2, cy, true);
      tree(sc, rng, S - 1.5, S - 1.5, 0.7);
    } else {
      greenStrip(sc, rng, x1 + 0.3, y0, S - 0.3, S - 0.3, x1 < S - 2 ? 1 : 0);
      lampPost(sc, x0 + 0.6, S - 1, 6);
    }
    skip(sc, rng, x0 + 2.2, S - 2.0, true);
  } else {
    if (rng.chance(0.5)) {
      lorry(sc, rng, rng.range(4.6, S - 4.6), y1 + apron * 0.5 + 0.2, true, rng.chance(0.5), 'box', 7.2);
    } else {
      forklift(sc, rng, x1 - 2.5, y1 + 2.6, false, true);
      palletArea(sc, rng, x0 + 3.5, y1 + 1.0, x1 - 5, y1 + 4.0, 0.7);
      car(sc, rng, x0 + 1.6, S - 2.5, false);
    }
    if (S - x1 > 1.8) greenStrip(sc, rng, x1 + 0.3, 0.3, S - 0.3, S - 0.3, 0);
    if (rng.chance(0.5)) skip(sc, rng, x0 + 2, y0 - 0.0 + 0.1 + 0.95, true);
  }
}

/** Small workshop with a fenced yard of stock and scrap. */
function workshop(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 2;
  sc.ground(0, 0, S, S, gravel(rng.pick(GRAVEL), 0.3));
  const bw = big ? rng.range(15, 19) : rng.range(8.5, 10.5);
  const bd = big ? rng.range(10, 13) : rng.range(7, 8.5);
  const left = rng.chance(0.5);
  const bx0 = left ? rng.range(0.9, 1.3) : S - bw - rng.range(0.9, 1.3);
  const bx1 = bx0 + bw;
  const by1 = S - (big ? rng.range(7.5, 9) : rng.range(4.2, 5));
  const by0 = by1 - bd;
  const h = big ? rng.range(5.5, 7) : rng.range(4.3, 5.2);
  sc.ground(0, by1 - 0.5, S, S, asphalt(0.35), 0.02);
  const style = rng.int(0, 2);
  const bc = rng.pick(PAL.brick);
  const base: Material = style === 0 ? brick(bc) : style === 1 ? blockWork(rng.pick(BLOCK)) : cladding(rng.pick(CLAD), 0.9);
  const doorC = rng.pick(DOORC);
  const front: Opening[] = [];
  const nd = big ? rng.int(2, 3) : 1;
  const dw = big ? 3.8 : 3.2;
  for (let i = 0; i < nd; i++) front.push({ c: (left ? bx1 - 2.6 : bx0 + 2.6) + (left ? -1 : 1) * i * (dw + 1.6), w: dw, h: Math.min(h - 0.9, 4), col: doorC, kind: rng.chance(0.25) ? 'open' : 'roll' });
  const manX = left ? bx0 + 1.2 : bx1 - 1.2;
  front.push({ c: manX, w: 1.0, h: 2.1, col: rng.pick(PAL.door), kind: 'man' });
  const freeW = bw - nd * (dw + 1.6) - 2.6;
  if (freeW > 2.2) front.push({ c: left ? bx0 + 2.4 + freeW / 2 : bx1 - 2.4 - freeW / 2, w: Math.min(freeW, 4), h: 1.2, z0: 1.0, kind: 'win' });
  const sideWin: Opening[] = [];
  for (let yy = by0 + 2; yy < by1 - 1.5; yy += 3) sideWin.push({ c: yy, w: 1.6, h: 1.0, z0: 1.4, kind: 'win' });
  hallBody(sc, bx0, by0, bx1, by1, 0, h, allSides(base), { front, left: sideWin, right: sideWin });
  // Roof
  const rr = rng.next();
  const roofC = rng.pick(ROOF);
  if (rr < 0.35) {
    const n = Math.max(2, Math.round(bd / 3.6));
    roofSaw(sc, bx0, by0, bx1, by1, h, n, rng.range(1.6, 2.2), true, sheetRoof(roofC), glazing(rng.pick(GLASS), [80, 82, 86], h, 0.4), base);
  } else if (rr < 0.75) {
    const roofM = style === 0 && rng.chance(0.5) ? shingles(rng.pick(PAL.shingle)) : sheetRoof(roofC, rng.chance(0.4) ? 4 : 0);
    const ridgeX = rng.chance(0.7);
    roofGable(sc, bx0, by0, bx1, by1, h, ridgeX, (ridgeX ? bd : bw) * rng.range(0.14, 0.22), roofM, base, rng.int(0, 2));
  } else {
    roofFlat(sc, rng, bx0, by0, bx1, by1, h, base, bw > 9, 1);
  }
  if (rng.chance(0.7)) wallSign(sc, rng, 'front', left ? bx0 + 0.4 : bx1 - 0.4 - Math.min(6, bw * 0.45), left ? bx0 + 0.4 + Math.min(6, bw * 0.45) : bx1 - 0.4, by1, h - 1.5);
  if (rng.chance(0.5)) {
    const stx = left ? bx0 + bw * 0.25 : bx1 - bw * 0.25;
    stack(sc, stx, by0 + 1.5, h - 0.5, rng.range(3, 5), 0.25, 'steel', [90, 92, 94]);
  }
  // Yard on the open side.
  const yx0 = left ? bx1 + 0.3 : 0.6, yx1 = left ? S - 0.6 : bx0 - 0.3;
  const yw = yx1 - yx0;
  const yy0 = 0.6, yy1 = by1 - 0.6;
  if (yw > 3.2) {
    // Lean-to office at the front of the yard side.
    if (yw > 5 && rng.chance(0.6)) {
      const ow = Math.min(4.5, yw - 1.2), od = rng.range(4.5, 6);
      const ox0 = left ? bx1 : bx0 - ow, ox1 = left ? bx1 + ow : bx0;
      const oBase = style === 2 ? cladding(rng.pick(CLAD), 0, true) : base;
      hallBody(sc, ox0, by1 - od, ox1, by1, 0, 3.0, allSides(oBase), { front: [{ c: (ox0 + ox1) / 2 + (left ? 0.9 : -0.9), w: 0.95, h: 2.1, col: rng.pick(PAL.door), kind: 'man' }, { c: (ox0 + ox1) / 2 - (left ? 0.9 : -0.9), w: 1.6, h: 1.1, z0: 1.0, kind: 'win' }] });
      roofFlat(sc, rng, ox0, by1 - od, ox1, by1, 3.0, oBase, false, 0);
    }
    const fy1 = by1 - 6.5 > yy0 + 4 ? by1 - 6.5 : yy1;
    fenceRun(sc, left ? bx1 + 0.1 : yx1, fy1, left ? S - 0.4 : 0.4, fy1, 2.0);
    if (left) fenceRun(sc, S - 0.4, 0.4, S - 0.4, fy1, 2.0); else fenceRun(sc, 0.4, 0.4, 0.4, fy1, 2.0);
    fenceRun(sc, yx0 - 0.2, 0.4, yx1 + 0.2, 0.4, 2.0);
    // Yard contents.
    const cx = (yx0 + yx1) / 2;
    if (yw > 4) {
      pipeStack(sc, rng, cx, yy0 + 1.6, true, Math.min(yw - 1.5, 6));
      if (fy1 - yy0 > 6) drums(sc, rng, yx0 + 0.2, yy0 + 3.4, 2, 2);
      if (fy1 - yy0 > 7) scrapPile(sc, rng, cx + Math.min(1.5, yw * 0.2), yy0 + 5.4, 1.6);
    } else {
      drums(sc, rng, yx0 + 0.2, yy0 + 1.0, 2, 3);
      palletArea(sc, rng, yx0, yy0 + 3.3, yx1, fy1 - 0.5, 0.6, 1);
    }
  } else {
    drums(sc, rng, bx0 + 0.3, 0.5, 3, 1);
  }
  if (big) {
    // Open-fronted storage canopy at the back of the yard and vehicles.
    const kx0 = left ? bx1 + 1.0 : 1.0, kx1 = left ? S - 1.0 : bx0 - 1.0;
    if (kx1 - kx0 > 6) {
      const ky0 = 1.0, ky1 = Math.min(7, by1 - 8);
      if (ky1 - ky0 > 4) {
        const pm = solid([100, 100, 104]);
        for (const px of [kx0 + 0.2, (kx0 + kx1) / 2, kx1 - 0.2]) for (const py of [ky0 + 0.2, ky1 - 0.2]) post(sc, px, py, 0, 4.2, 0.3, pm);
        sc.box(kx0, ky0, 4.2, kx1, ky1, 4.4, { wall: solid([150, 154, 156]) });
        sc.shed(kx0, ky0, kx1, ky1, 4.4, 0.8, sheetRoof(rng.pick(ROOF), 0, false), solid([150, 154, 156]));
        crates(sc, rng, kx0 + 0.5, ky0 + 0.5, kx1 - 0.5, ky1 - 0.8);
      }
    }
    lorry(sc, rng, left ? S - 6.5 : 6.5, S - 2.6, true, !left, rng.chance(0.5) ? 'flat' : 'box', 8.5);
    car(sc, rng, left ? bx0 + 2.5 : bx1 - 2.5, S - 3.2, false);
    car(sc, rng, left ? bx0 + 5.2 : bx1 - 5.2, S - 3.2, false);
  } else {
    car(sc, rng, left ? Math.min(S - 2, bx1 + 2) : Math.max(2, bx0 - 2), S - 2.4, false);
    if (rng.chance(0.5)) car(sc, rng, (bx0 + bx1) / 2 + (left ? -2 : 2), S - 1.6, true);
  }
}

/** Truck depot: multi-bay garage, parked trucks, optional fuel island. */
function depot(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 2;
  sc.ground(0, 0, S, S, asphalt(0.45));
  const fuel = big && rng.chance(0.6);
  const gx0 = rng.range(0.9, 1.3);
  const gx1 = S - (fuel ? rng.range(9, 10) : rng.range(0.9, 1.3));
  const gy0 = rng.range(0.9, 1.3);
  const gd = big ? rng.range(10, 12) : rng.range(6.2, 7);
  const gy1 = gy0 + gd;
  const h = big ? rng.range(7.2, 8.5) : rng.range(5.8, 6.6);
  const bayH = Math.min(h - 1.3, 5.0);
  const nb = Math.max(1, Math.floor((gx1 - gx0 - 1.5) / 5.2));
  const sp = (gx1 - gx0 - 1.5) / nb;
  const doorC = rng.pick(DOORC);
  const bays: number[] = [];
  const front: Opening[] = [];
  for (let i = 0; i < nb; i++) {
    const c = gx0 + 0.75 + sp * (i + 0.5);
    bays.push(c);
    front.push({ c, w: 4.2, h: bayH, col: doorC, kind: rng.chance(0.3) ? 'open' : 'roll' });
  }
  const base = wallBase(rng);
  const glass = rng.pick(GLASS);
  const sideM = ribbon(base, h - 2.0, h - 1.1, glass, 4.5);
  hallBody(sc, gx0, gy0, gx1, gy1, 0, h, { front: base, back: sideM, left: sideM, right: sideM }, { front, left: [{ c: gy1 - 1.5, w: 1, h: 2.1, col: [90, 96, 104], kind: 'man' }] });
  const roofC = rng.pick(ROOF);
  const rt = rng.int(0, 2);
  if (rt === 0) roofGable(sc, gx0, gy0, gx1, gy1, h, true, gd * 0.12, sheetRoof(roofC, 5), base, rng.int(1, 3));
  else if (rt === 1) roofBarrel(sc, gx0, gy0, gx1, gy1, h, gd * 0.15, sheetRoof(roofC, 0, false), base, true);
  else roofFlat(sc, rng, gx0, gy0, gx1, gy1, h, base, true, 2);
  if (rng.chance(0.8)) wallSign(sc, rng, 'front', gx0 + 1, gx1 - 1, gy1, h - 1.45);
  const yard = S - gy1;
  for (const c of bays) {
    paint(sc, c + sp / 2 - 0.1, gy1 + 1.5, c + sp / 2 + 0.1, S - 1.5, [220, 220, 210]);
    if (!rng.chance(big ? 0.7 : 0.8)) continue;
    if (big) {
      const kind: LorryKind = rng.pick(['semi', 'semi', 'tanker', 'tractor', 'box'] as LorryKind[]);
      const L = kind === 'tractor' ? 6.2 : kind === 'box' ? 8.5 : Math.min(yard - 1.8, rng.range(13, 15.5));
      lorry(sc, rng, c, gy1 + 0.8 + L / 2, false, true, kind, L);
    } else {
      const L = Math.min(yard - 1.2, 7.2);
      lorry(sc, rng, c, gy1 + 0.6 + L / 2, false, true, rng.chance(0.75) ? 'box' : 'tractor', L);
    }
  }
  if (fuel) {
    const fx0 = gx1 + 1.6, fx1 = S - 1.2, fy0 = gy0 + 4, fy1 = fy0 + 6;
    const pm = solid([200, 200, 196]);
    for (const px of [fx0 + 0.6, fx1 - 0.6]) for (const py of [fy0 + 0.8, fy1 - 0.8]) post(sc, px, py, 0, 4.8, 0.3, pm);
    const ac = rng.pick(ACCENT);
    sc.box(fx0, fy0, 4.8, fx1, fy1, 5.6, { wall: solid(ac, 0.04), top: solid([200, 200, 198]) });
    sc.box(fx0, fy0, 4.7, fx1, fy1, 4.8, { wall: solid([220, 220, 216]) });
    for (const py of [fy0 + 2, fy1 - 2]) {
      const cx = (fx0 + fx1) / 2;
      sc.box(cx - 0.8, py - 0.3, 0, cx + 0.8, py + 0.3, 0.2, { wall: solid([170, 168, 160]), top: solid([186, 184, 176]) });
      sc.box(cx - 0.4, py - 0.25, 0.2, cx + 0.4, py + 0.25, 1.8, { wall: solid([220, 220, 216]), top: solid(ac) });
    }
    hcyl(sc, false, gy0 + 0.2, gy0 + 3.4, (fx0 + fx1) / 2, 1.4, 1.1, solid([210, 206, 196]), solid([180, 176, 168]), 10);
    sc.box((fx0 + fx1) / 2 - 1.2, gy0 + 0.5, 0, (fx0 + fx1) / 2 + 1.2, gy0 + 3.1, 0.35, { wall: solid([150, 148, 142]), top: solid([160, 158, 152]) });
    cabin(sc, rng, S - 7.2, S - 3.4, true);
    perimeterFence(sc, gx0 + 2, S - 8, 2.0, false);
  } else if (big) {
    perimeterFence(sc, rng.range(2, 6), S - rng.range(2, 6), 2.0, false);
    lightMast(sc, S - 1.8, gy1 + yard / 2, 12);
  } else if (rng.chance(0.5)) {
    lampPost(sc, S - 0.8, S - 1.0, 6);
  }
}

/** Fenced storage yard with containers, pallets, crates and a site cabin. */
function storageYard(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 2;
  const grav = rng.chance(0.5);
  sc.ground(0, 0, S, S, grav ? gravel(rng.pick(GRAVEL), 0.35) : slab(rng.pick(PAVE), 4, 0.45));
  const gateW = big ? rng.range(7, 9) : rng.range(4.5, 5.5);
  const gateLeft = rng.chance(0.5);
  const g0 = gateLeft ? rng.range(1.5, 2.5) : S - gateW - rng.range(1.5, 2.5);
  perimeterFence(sc, g0, g0 + gateW, 2.2);
  // Gate posts.
  const gp = solid([150, 40, 30]);
  post(sc, g0, S - 0.4, 0, 2.6, 0.3, gp);
  post(sc, g0 + gateW, S - 0.4, 0, 2.6, 0.3, gp);
  if (grav) sc.ground(g0, S * 0.45, g0 + gateW, S, asphalt(0.3, [92, 92, 94]), 0.02);
  if (!big) {
    const farX = gateLeft ? S - 3.3 : 0.85;
    containerRow(sc, rng, farX, 0.85, false, 6.06, 2, 2);
    const cx0 = gateLeft ? 0.9 : S - 6.9;
    cabin(sc, rng, cx0, 0.9, true);
    const px0 = gateLeft ? 1.0 : 3.6, px1 = gateLeft ? S - 3.8 : S - 1.0;
    if (rng.chance(0.5)) palletArea(sc, rng, px0, 4.4, px1, 9.4, 0.7);
    else crates(sc, rng, px0, 4.4, px1, 9.0);
    forklift(sc, rng, g0 + gateW / 2, S - 4.0, false, true);
    lampPost(sc, gateLeft ? S - 1 : 1, S - 1, 6);
  } else {
    const rows = rng.int(2, 3);
    const len = rng.chance(0.6) ? 12.19 : 6.06;
    const count = Math.floor((S - 2.6) / (len + 0.25));
    for (let r = 0; r < rows; r++) containerRow(sc, rng, 1.0, 0.9 + r * 2.5, true, len, count, 3);
    const yb = 0.9 + rows * 2.5 + 1.2;
    // Site cabins (stacked) near the gate.
    const cx0 = gateLeft ? 1.0 : S - 7.0;
    cabin(sc, rng, cx0, S - 4.2, true);
    if (rng.chance(0.6)) cabin(sc, rng, cx0, S - 4.2, true, 2.7);
    // Canopy shed or pallet rows in the middle.
    const mx0 = gateLeft ? g0 + gateW + 1.5 : 1.5, mx1 = gateLeft ? S - 1.5 : g0 - 1.5;
    if (rng.chance(0.5) && mx1 - mx0 > 8) {
      const ky0 = yb + 0.5, ky1 = Math.min(yb + 9, S - 6);
      const pm = solid([100, 100, 104]);
      const nposts = Math.max(2, Math.round((mx1 - mx0) / 5));
      for (let i = 0; i <= nposts; i++) for (const py of [ky0 + 0.2, ky1 - 0.2]) post(sc, mx0 + 0.2 + ((mx1 - mx0 - 0.4) * i) / nposts, py, 0, 5, 0.3, pm);
      sc.gable(mx0, ky0, mx1, ky1, 5, 1.2, true, sheetRoof(rng.pick(ROOF), 0), solid([150, 150, 150]), 0.3);
      palletArea(sc, rng, mx0 + 0.6, ky0 + 0.6, mx1 - 0.6, ky1 - 0.6, 0.8, 2);
    } else if (mx1 - mx0 > 4) {
      palletArea(sc, rng, mx0, yb + 0.5, mx1, Math.min(yb + 6, S - 6), 0.7);
      crates(sc, rng, mx0, Math.min(yb + 6.5, S - 6), mx1, S - 5.5);
    }
    if (rng.chance(0.5)) {
      // Reach stacker carrying a container.
      const rx = gateLeft ? g0 + gateW / 2 : g0 + gateW / 2;
      const ry = yb + 2.5;
      const c = rng.pick([YEL, [222, 120, 32]] as RGB[]);
      sc.box(rx - 1.4, ry - 3.5, 0.5, rx + 1.4, ry + 3.5, 2.2, { wall: solid(c), top: solid(c) });
      sc.box(rx - 1.4, ry - 3.6, 0, rx + 1.4, ry + 3.6, 1.0, { wall: solid([36, 36, 38]), top: solid([40, 40, 42]) });
      sc.box(rx - 0.8, ry + 1.0, 2.2, rx + 0.8, ry + 2.8, 4.2, { wall: openings(solid(c), [{ c: 0.8, w: 1.2, h: 1.2, z0: 2.8, kind: 'win' }]), top: solid(c) });
      beam(sc, [rx, ry - 3.0, 2.0], [rx, ry + 2.5, 6.0], 0.9, 0.9, solid(scale(c, 0.85)), solid(c));
      container(sc, rx - 1.22, ry - 3.0, 6.3, false, 6.06, rng.pick(CONT));
    } else {
      forklift(sc, rng, g0 + gateW / 2, S - 6, false, true);
    }
    lightMast(sc, gateLeft ? S - 1.8 : 1.8, S - 1.8, 14);
  }
}

// =================================================================== ind-2: factories

/** Production hall with a sawtooth roof, office block and loading docks. */
function sawFactory(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 3;
  sc.ground(0, 0, S, S, slab(rng.pick(PAVE), 4, 0.25));
  const frontD = big ? rng.range(13, 15) : rng.range(11, 12);
  const hx0 = rng.range(0.9, 1.3), hx1 = S - rng.range(0.9, 1.3);
  const hy0 = rng.range(0.9, 1.3), hy1 = S - frontD;
  const h = rng.range(6, 8);
  const toothH = rng.range(2.3, 3.2);
  const alongX = rng.chance(0.65);
  const span = alongX ? hy1 - hy0 : hx1 - hx0;
  const n = Math.max(3, Math.round(span / rng.range(5.5, 7.5)));
  const brickHall = rng.chance(0.4);
  const base: Material = brickHall ? brick(rng.pick(PAL.brick)) : wallBase(rng);
  const glass = rng.pick(GLASS);
  const officeLeft = rng.chance(0.5);
  const ow = big ? rng.range(14, 19) : rng.range(10, 13);
  const od = big ? rng.range(7, 8.5) : rng.range(6, 7);
  const ox0 = officeLeft ? hx0 + 0.5 : hx1 - 0.5 - ow, ox1 = ox0 + ow;
  // Docks on the other half of the hall front.
  const doorC = rng.pick(DOORC);
  const dA = officeLeft ? ox1 + 2 : hx0 + 1.5, dB = officeLeft ? hx1 - 1.5 : ox0 - 2;
  const nd = Math.max(1, Math.min(big ? 5 : 3, Math.floor((dB - dA) / 4.6)));
  const docks: number[] = [];
  const front: Opening[] = [];
  for (let i = 0; i < nd; i++) {
    const c = (dA + dB) / 2 + (i - (nd - 1) / 2) * 4.6;
    docks.push(c);
    front.push({ c, w: 3, h: 3.1, z0: 1.25, col: doorC, kind: 'dock' });
  }
  const sideM = ribbon(base, 2.2, h - 1.0, glass, 6, 0.5);
  hallBody(sc, hx0, hy0, hx1, hy1, 0, h, { front: base, back: sideM, left: sideM, right: sideM }, { front, right: [{ c: hy0 + 4, w: 4, h: 4.2, col: doorC, kind: 'roll' }] });
  const roofC = rng.pick(ROOF);
  const glazeM = glazing(glass, [76, 78, 82], h, 0.5);
  roofSaw(sc, hx0, hy0, hx1, hy1, h, n, toothH, alongX, sheetRoof(roofC), glazeM, base);
  // Exhaust vents on the slopes.
  const nv = rng.int(2, big ? 6 : 4);
  for (let i = 0; i < nv; i++) {
    const k = rng.int(0, n - 1);
    const f = rng.range(0.3, 0.6);
    if (alongX) {
      const d = (hy1 - hy0) / n;
      const vx = rng.range(hx0 + 2, hx1 - 2), vy = hy0 + (k + f) * d;
      sc.cylinder(vx, vy, h + toothH * f - 0.2, 1.4, 0.45, solid([150, 152, 154]), solid([60, 60, 62]));
    } else {
      const d = (hx1 - hx0) / n;
      const vy = rng.range(hy0 + 2, hy1 - 2), vx = hx0 + (k + f) * d;
      sc.cylinder(vx, vy, h + toothH * f - 0.2, 1.4, 0.45, solid([150, 152, 154]), solid([60, 60, 62]));
    }
  }
  // Office block attached to the hall front.
  const floors = big ? rng.int(2, 3) : 2;
  officeBlock(sc, rng, ox0, hy1, ox1, hy1 + od, floors);
  // Car park in front of the office.
  const py0 = hy1 + od + 0.8;
  sc.ground(ox0 - 0.5, py0, ox1 + 0.5, S - 0.3, asphalt(0.2), 0.02);
  const carsY = Math.min(S - 2.4, py0 + 2.3);
  for (let cx = ox0 + 1.4; cx < ox1 - 1; cx += 2.6) {
    paint(sc, cx - 1.3, py0 + 0.3, cx - 1.18, py0 + 4.4 > S - 0.5 ? S - 0.5 : py0 + 4.4, [220, 220, 210]);
    if (rng.chance(0.65) && S - py0 > 4.8) car(sc, rng, cx, carsY, false);
  }
  if (S - py0 <= 4.8) for (let cx = ox0 + 2.5; cx < ox1 - 2; cx += 5) if (rng.chance(0.7)) car(sc, rng, cx, S - 1.6, true);
  // Trucks at the docks.
  sc.ground(dA - 1, hy1, dB + 1, S - 0.3, asphalt(0.5), 0.02);
  for (const c of docks) {
    paint(sc, c - 1.75, hy1 + 1, c - 1.55, S - 1.5, YEL);
    sc.box(c - 0.15, hy1, 4.6, c + 0.15, hy1 + 0.3, 4.85, { wall: lampMat, top: lampMat });
    if (rng.chance(0.6)) {
      const L = Math.min(frontD - 1.2, rng.range(10.5, 13.5));
      lorry(sc, rng, c, hy1 + 0.25 + L / 2, false, true, L > 11 ? 'semi' : 'box', L);
    }
  }
  // Process extras behind/beside the hall: a stack or tanks.
  if (rng.chance(0.6)) stack(sc, officeLeft ? hx1 - 2.5 : hx0 + 2.5, hy0 + 2.5, h + toothH, rng.range(10, 16), rng.range(0.6, 0.9), 'steel', [96, 96, 98]);
  if (rng.chance(0.5)) {
    const tx = officeLeft ? hx0 + 3.2 : hx1 - 3.2;
    tank(sc, tx, hy0 + 3.2, 1.6, rng.range(7, 10), rng.pick(TANKC), 'dome', null, h + toothH * 0.5);
  }
  tree(sc, rng, officeLeft ? ox0 + 0.8 : ox1 - 0.8, S - 1.0, 0.7);
  if (rng.chance(0.6)) pylonSign(sc, rng, officeLeft ? ox1 + 1.6 : ox0 - 1.6, S - 1.2, 3.2, 1.0);
}

/** Old multi-storey brick mill with a tall brick chimney and boiler house. */
function mill(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 3;
  sc.ground(0, 0, S, S, slab(rng.pick([[150, 140, 128], [140, 136, 130], [160, 150, 136]] as RGB[]), 1.0, 0.2));
  const bc = rng.pick(PAL.brick);
  const floors = big ? rng.int(4, 5) : rng.int(3, 4);
  const fh = 3.9;
  const md = big ? rng.range(13, 15) : rng.range(11, 13);
  const chimLeft = rng.chance(0.5);
  const annexW = big ? 12 : 9;
  const mx0 = chimLeft ? annexW + 1 : 1.2, mx1 = chimLeft ? S - 1.2 : S - annexW - 1;
  const my0 = 1.2, my1 = my0 + md;
  const frame = rng.pick([[236, 232, 220], [60, 80, 60], [50, 52, 56], [220, 210, 180]] as RGB[]);
  const spec = {
    floorH: fh, floors, bay: rng.range(2.8, 3.3), winW: rng.range(1.4, 1.7), winH: rng.range(2.0, 2.4), sill: 0.9,
    glass: [70, 86, 96] as RGB, frame, lit: rng.range(0.25, 0.5), margin: 1.2,
  };
  const base = brick(bc);
  const wall = windows(base, spec);
  const zTop = floors * fh;
  const doorC = rng.pick([[90, 50, 40], [60, 70, 60], [70, 70, 74]] as RGB[]);
  hallBody(sc, mx0, my0, mx1, my1, 0, zTop, allSides(wall), {
    front: [{ c: mx0 + 3, w: 3.4, h: 3.4, col: doorC, kind: 'roll' }, { c: mx1 - 3, w: 3.4, h: 3.4, col: doorC, kind: 'roll' }],
  }, 0.8);
  // Brick string courses between floors.
  const sill = solid(mix(bc, [220, 210, 190], 0.4));
  for (let f = 1; f < floors; f++) sc.box(mx0 - 0.08, my1, f * fh - 0.12, mx1 + 0.08, my1 + 0.1, f * fh + 0.05, { wall: sill, top: sill });
  const gableRoof = rng.chance(0.5);
  if (gableRoof) {
    roofMonitor(sc, mx0, my0, mx1, my1, zTop, true, md * 0.18, shingles(rng.pick([[84, 86, 92], [70, 72, 78], [96, 90, 86]] as RGB[])), base, [80, 96, 106], 1.4);
  } else {
    sc.flat(mx0, my0, mx1, my1, zTop, membrane(rng.pick(PAL.flatRoof)), 'roof');
    parapet(sc, mx0, my0, mx1, my1, zTop, base, 1.0, 0.35);
    roofClutter(sc, rng, mx0 + 1, my0 + 1, mx1 - 1, my1 - 1, zTop, 2);
    // Rooftop water tank on a steel frame.
    const tx = rng.range(mx0 + 4, mx1 - 4), ty = my0 + md * 0.4;
    const leg = solid([70, 70, 72]);
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) post(sc, tx + dx * 1.1, ty + dy * 1.1, zTop, zTop + 2.6, 0.2, leg);
    sc.cylinder(tx, ty, zTop + 2.6, 2.6, 1.6, solid([128, 96, 66], 0.12), solid([90, 70, 50]));
    sc.cone(tx, ty, zTop + 5.2, 0.8, 1.7, solid([80, 64, 48]));
  }
  // Stair tower protruding at the front with a pyramid roof.
  const tw = 5;
  const tcx = rng.chance(0.5) ? (mx0 + mx1) / 2 : chimLeft ? mx1 - 4 : mx0 + 4;
  const tzTop = zTop + fh + (gableRoof ? md * 0.18 : 1);
  const twall = windows(base, { ...spec, bay: 2.5, winW: 1.0, winH: 1.8, floors: floors + 1, margin: 1.5 });
  hallBody(sc, tcx - tw / 2, my1 - 3, tcx + tw / 2, my1 + 1.6, 0, tzTop, allSides(twall), { front: [{ c: tcx, w: 2.2, h: 3, col: doorC, kind: 'roll' }] }, 0.6);
  sc.hip(tcx - tw / 2, my1 - 3, tcx + tw / 2, my1 + 1.6, tzTop, 2.6, shingles([76, 80, 86]), 0.3);
  // Boiler/engine house annex and chimney.
  const ax0 = chimLeft ? 1.2 : mx1 + 0.5, ax1 = chimLeft ? mx0 - 0.5 : S - 1.2;
  const ay0 = my0 + 1, ay1 = my0 + 1 + (big ? 12 : 9);
  const ah = rng.range(6, 7.5);
  const awall = windows(base, { ...spec, floorH: ah, floors: 1, winH: 3.2, sill: 1.2, bay: 3, margin: 1.0 });
  hallBody(sc, ax0, ay0, ax1, ay1, 0, ah, allSides(awall), { front: [{ c: (ax0 + ax1) / 2, w: 3.2, h: 3.6, col: doorC, kind: 'roll' }] }, 0.8);
  roofMonitor(sc, ax0, ay0, ax1, ay1, ah, false, (ax1 - ax0) * 0.2, shingles([84, 86, 90]), base, [90, 100, 106], 1.0);
  const chH = big ? rng.range(34, 42) : rng.range(26, 34);
  const chx = (ax0 + ax1) / 2, chy = ay1 + 3.2;
  stack(sc, chx, chy, 0, chH, big ? 2.0 : 1.7, 'brick', mix(bc, [60, 40, 30], 0.15));
  // Coal heap and yard life.
  const yardY0 = my1 + 2;
  if (rng.chance(0.7)) {
    sc.cone(chimLeft ? 4.5 : S - 4.5, Math.min(S - 4, chy + 6), 0, 2.2, 3.4, bulk([46, 44, 44], 23));
  }
  const tY = Math.min(S - 2.2, yardY0 + 6);
  lorry(sc, rng, chimLeft ? S * 0.62 : S * 0.38, tY, true, rng.chance(0.5), rng.chance(0.5) ? 'flat' : 'box', big ? 12 : 9);
  crates(sc, rng, chimLeft ? S - 7 : 2, S - 4.5, chimLeft ? S - 1.5 : 7, S - 1.2);
  if (big) {
    // Warehouse wing toward the street on the open side.
    const wx0 = chimLeft ? S - 14 : 1.2, wx1 = chimLeft ? S - 1.2 : 14;
    const wy0 = my1 + 1, wy1 = S - 8;
    const wwall = windows(base, { ...spec, floors: 2, margin: 1.0 });
    hallBody(sc, wx0, wy0, wx1, wy1, 0, 2 * fh, allSides(wwall), { front: [{ c: (wx0 + wx1) / 2, w: 3.6, h: 3.6, col: doorC, kind: 'roll' }] }, 0.8);
    sc.gable(wx0, wy0, wx1, wy1, 2 * fh, (wx1 - wx0) * 0.2, false, shingles([84, 86, 92]), base, 0.3);
  }
  for (let i = 0; i < (big ? 3 : 2); i++) tree(sc, rng, rng.range(1.5, S - 1.5), S - rng.range(0.9, 1.6), 0.75);
}

/** Process / chemical plant: hall, bunded tank cluster, pipe racks and a loading rack. */
function processPlant(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 3;
  sc.ground(0, 0, S, S, slab(rng.pick(PAVE), 4, 0.35));
  const hallLeft = rng.chance(0.5);
  const hw = S * rng.range(0.42, 0.5);
  const hx0 = hallLeft ? 1.0 : S - 1.0 - hw, hx1 = hx0 + hw;
  const hy0 = 1.0, hy1 = S * rng.range(0.55, 0.65);
  const h = big ? rng.range(10, 13) : rng.range(8, 10);
  const base = wallBase(rng);
  const glass = rng.pick(GLASS);
  const doorC = rng.pick(DOORC);
  const sideM = ribbon(base, h - 2.4, h - 1.2, glass, 7);
  hallBody(sc, hx0, hy0, hx1, hy1, 0, h, { front: sideM, back: sideM, left: sideM, right: sideM }, {
    front: [{ c: hx0 + hw * 0.3, w: 4, h: 4.5, col: doorC, kind: 'roll' }, { c: hx0 + hw * 0.7, w: 4, h: 4.5, col: doorC, kind: 'roll' }, { c: hx0 + hw * 0.5, w: 1, h: 2.1, col: [90, 96, 104], kind: 'man' }],
  });
  if (rng.chance(0.5)) roofFlat(sc, rng, hx0, hy0, hx1, hy1, h, base, true, 3);
  else roofGable(sc, hx0, hy0, hx1, hy1, h, false, hw * 0.1, sheetRoof(rng.pick(ROOF), 5), base, 0);
  if (rng.chance(0.7)) wallSign(sc, rng, 'front', hx0 + 1, hx1 - 1, hy1, h - 1.6);
  // Tank farm in a bund.
  const tx0 = hallLeft ? hx1 + 2.5 : 1.2, tx1 = hallLeft ? S - 1.2 : hx0 - 2.5;
  const ty0 = 1.2, ty1 = S * (big ? 0.6 : 0.62);
  const bundM = concretePanels([170, 166, 158]);
  sc.ground(tx0, ty0, tx1, ty1, slab([150, 146, 140], 3, 0.4), 0.02);
  sc.box(tx0, ty0, 0, tx1, ty0 + 0.3, 0.9, { wall: bundM, top: solid([180, 176, 168]) });
  sc.box(tx0, ty1 - 0.3, 0, tx1, ty1, 0.9, { wall: bundM, top: solid([180, 176, 168]) });
  sc.box(tx0, ty0, 0, tx0 + 0.3, ty1, 0.9, { wall: bundM, top: solid([180, 176, 168]) });
  sc.box(tx1 - 0.3, ty0, 0, tx1, ty1, 0.9, { wall: bundM, top: solid([180, 176, 168]) });
  const cols = Math.max(1, Math.floor((tx1 - tx0 - 1) / (big ? 8 : 6.5)));
  const rows = Math.max(1, Math.floor((ty1 - ty0 - 1) / (big ? 8 : 6.5)));
  const cw = (tx1 - tx0) / cols, rh = (ty1 - ty0) / rows;
  const r = Math.min(cw, rh) / 2 - 0.9;
  const th = rng.range(Math.max(5, r * 2), Math.max(7, r * 3.4));
  const tc = rng.pick(TANKC);
  const band = rng.chance(0.5) ? rng.pick(ACCENT) : null;
  const roofT = rng.pick(['cone', 'dome', 'cone'] as const);
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      tank(sc, tx0 + cw * (i + 0.5), ty0 + rh * (j + 0.5), r, th * rng.range(0.85, 1.1), tc, roofT, band);
    }
  }
  if (cols > 1) beam(sc, [tx0 + cw * 0.5, ty0 + rh * 0.5 - 0.4, th + 0.3], [tx0 + cw * (cols - 0.5), ty0 + rh * 0.5 - 0.4, th + 0.3], 0.8, 0.12, solid([90, 92, 94]), solid([120, 122, 124]));
  // Pipe rack from the tanks to the hall.
  const prY = ty1 + 1.6;
  pipeRack(sc, rng, true, Math.min(tx0, hx0) + 1, Math.max(tx1, hx1) - 1, prY, 4.5, 2.2, rng.int(3, 5));
  // Process structure with vessels and stacks in the front area.
  const fx0 = hallLeft ? hx1 - 6 - (big ? 8 : 5) : hx0 + 6, fy0 = hy1 + 4;
  const fw = big ? 9 : 6, fd = big ? 7 : 5.5;
  if (fy0 + fd < S - 4) {
    steelFrame(sc, fx0, fy0, fx0 + fw, fy0 + fd, big ? 3 : 2, 4.2, [200, 170, 50]);
    for (let i = 0; i < (big ? 3 : 2); i++) {
      const vx = fx0 + 1.6 + i * 2.6, vy = fy0 + fd / 2;
      sc.cylinder(vx, vy, 0, rng.range(9, 15), rng.range(0.7, 1.0), tankSkin(rng.pick(TANKC), null, false), solid([170, 172, 172]));
    }
  }
  const sx = hallLeft ? hx0 + 2.5 : hx1 - 2.5;
  stack(sc, sx, hy1 + 2.5, 0, rng.range(20, 28), rng.range(0.7, 1.0), 'steel', [150, 150, 146]);
  if (big) stack(sc, sx + (hallLeft ? 3 : -3), hy1 + 2.5, 0, rng.range(16, 22), 0.6, 'steel', [120, 120, 118]);
  // Tanker loading rack at the street side.
  const lx = hallLeft ? S - 8 : 8;
  const ly0 = S - 15.5, ly1 = S - 1.2;
  if (ly0 > ty1 + 3.5) {
    const pm = solid([200, 170, 50]);
    for (const py of [ly0 + 2, ly1 - 2]) { post(sc, lx - 2.6, py, 0, 5.5, 0.35, pm); post(sc, lx + 2.6, py, 0, 5.5, 0.35, pm); }
    sc.box(lx - 3, ly0 + 1, 5.5, lx + 3, ly1 - 1, 5.9, { wall: solid([200, 170, 50]), top: solid([170, 174, 176]) });
    trussBox(sc, lx + 2.7, ly0 + 4, 0, lx + 3.6, ly1 - 4, 5.5, [200, 170, 50]);
    lorry(sc, rng, lx, (ly0 + ly1) / 2, false, true, 'tanker', Math.min(13.5, ly1 - ly0 - 0.6));
  }
  cabin(sc, rng, hallLeft ? 1.2 : S - 7.2, S - 3.6, true);
}

/** Grain/cement silo plant: silo battery or steel bins, headhouse, conveyor and bulk trucks. */
function siloPlant(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 3;
  sc.ground(0, 0, S, S, slab(rng.pick(PAVE), 4, 0.3));
  const steel = rng.chance(0.45);
  const right = rng.chance(0.5);
  if (!steel) {
    // Concrete silo battery with headhouse.
    const r = rng.range(2.7, 3.2);
    const nx = big ? rng.int(4, 6) : rng.int(3, 4);
    const ny = big ? 2 : rng.int(1, 2);
    const h = big ? rng.range(26, 32) : rng.range(20, 26);
    const hhW = 5.5;
    const bw = nx * 2 * r;
    const x0 = right ? S - 1.2 - bw - hhW : 1.2 + hhW;
    const y0 = 1.2;
    const c = rng.pick([[200, 196, 186], [186, 182, 174], [210, 204, 190]] as RGB[]);
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) silo(sc, x0 + r + i * 2 * r, y0 + r + j * 2 * r, r, h, c, false);
    const by1 = y0 + ny * 2 * r;
    // Gallery across the top.
    const gal = cladding([176, 178, 176]);
    sc.box(x0 + 0.5, y0 + r - 1.3, h, x0 + bw - 0.5, y0 + r + 1.3, h + 2.6, { wall: ribbon(gal, h + 1.0, h + 1.9, [90, 104, 114], 3), top: solid([150, 152, 152]) });
    // Headhouse.
    const hx0 = right ? x0 + bw : x0 - hhW, hx1 = hx0 + hhW;
    const hh = h + rng.range(8, 12);
    const hm = concretePanels(c);
    const hwin = ribbon(ribbon(hm, hh - 3, hh - 1.8, [90, 104, 114], 2.5), h - 1.5, h - 0.5, [90, 104, 114], 2.5);
    hallBody(sc, hx0, y0, hx1, by1, 0, hh, allSides(hwin), { front: [{ c: (hx0 + hx1) / 2, w: 3.4, h: 4.2, col: rng.pick(DOORC), kind: 'roll' }] });
    roofFlat(sc, rng, hx0, y0, hx1, by1, hh, hm, false, 1);
    wallSign(sc, rng, 'front', hx0 + 0.4, hx1 - 0.4, by1, hh - 5.2);
    // Receiving shed with an inclined conveyor to the gallery.
    const rx0 = right ? 1.5 : S - 1.5 - (big ? 14 : 10), rx1 = rx0 + (big ? 14 : 10);
    const ry0 = by1 + 3, ry1 = ry0 + (big ? 10 : 8);
    if (ry1 < S - 4) {
      const rbase = wallBase(rng);
      hallBody(sc, rx0, ry0, rx1, ry1, 0, 6.5, allSides(rbase), { front: [{ c: (rx0 + rx1) / 2, w: 4.4, h: 5, kind: 'open' }], back: [{ c: (rx0 + rx1) / 2, w: 4.4, h: 5, kind: 'open' }] });
      roofGable(sc, rx0, ry0, rx1, ry1, 6.5, false, (rx1 - rx0) * 0.12, sheetRoof(rng.pick(ROOF)), rbase, 1);
      const ax = right ? rx1 - 1.5 : rx0 + 1.5;
      const bx = right ? x0 + 1.2 : x0 + bw - 1.2;
      conveyor(sc, [ax, (ry0 + ry1) / 2, 6.0], [bx, y0 + r, h + 0.3], [170, 168, 160]);
    }
    // Bulk trucks.
    const tx = right ? S * 0.68 : S * 0.32;
    lorry(sc, rng, tx, S - 2.2, true, rng.chance(0.5), 'tanker', big ? 14 : 12);
    if (big) lorry(sc, rng, right ? S * 0.32 : S * 0.68, S - 2.2, true, rng.chance(0.5), 'semi', 14);
  } else {
    // Corrugated steel grain bins with an elevator leg and spouts.
    const r = big ? rng.range(4, 5) : rng.range(3.2, 3.8);
    const h = r * rng.range(2.4, 3.0);
    const nb = big ? rng.int(4, 6) : rng.int(3, 4);
    const c = rng.pick([[196, 200, 202], [184, 188, 190], [206, 206, 200]] as RGB[]);
    const legX = right ? S - 9 : 9, legY = big ? 19 : 14;
    const legH = h + r * 0.42 + rng.range(8, 12);
    const pos: [number, number][] = [];
    const cand: [number, number][] = [];
    const sp = 2 * r + 1.2;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) cand.push([1.2 + r + i * sp, 1.2 + r + j * sp]);
    for (const [cx, cy] of cand) {
      if (pos.length >= nb) break;
      const x = right ? S - cx : cx;
      if (Math.abs(x - legX) < r + 2 && Math.abs(cy - legY) < r + 2) continue;
      if (cy + r > S * 0.62 || x - r < 0.8 || x + r > S - 0.8) continue;
      pos.push([x, cy]);
    }
    for (const [x, y] of pos) {
      silo(sc, x, y, r, h, c, true);
      beam(sc, [legX, legY, legH - 2], [x, y, h + r * 0.42 + 0.3], 0.35, 0.35, solid([150, 152, 150]), solid([160, 162, 160]));
    }
    trussBox(sc, legX - 1.0, legY - 1.0, 0, legX + 1.0, legY + 1.0, legH, [120, 124, 128]);
    sc.box(legX - 1.4, legY - 1.4, legH, legX + 1.4, legY + 1.4, legH + 2.4, { wall: cladding([200, 200, 196]), top: solid([150, 150, 150]) });
    sc.box(legX - 0.4, legY - 0.4, 0, legX + 0.4, legY + 0.4, legH, { wall: solid([196, 196, 190]), top: solid([170, 170, 166]) });
    // Dryer tower and dump shed.
    const dx = right ? legX - 6 : legX + 6;
    sc.box(dx - 1.5, legY - 1.5, 0, dx + 1.5, legY + 1.5, rng.range(12, 16), { wall: grime(cladding([180, 120, 60], 1)), top: solid([150, 150, 150]) });
    const sx0 = right ? legX - 3 : legX - 3, sy0 = legY + 2.5;
    sc.box(sx0, sy0, 0, sx0 + 6, sy0 + 7, 5.2, { wall: grime(openings(cladding(rng.pick(CLAD)), [{ c: 3, w: 4, h: 4.4, kind: 'open' }])), top: solid([150, 152, 154]) });
    sc.shed(sx0, sy0, sx0 + 6, sy0 + 7, 5.2, 0.8, sheetRoof(rng.pick(ROOF), 0, false), solid([150, 152, 154]));
    // Office and trucks.
    officeBlock(sc, rng, right ? 1.5 : S - 12.5, S - 9.5, right ? 12.5 : S - 1.5, S - 4, 1, true);
    lorry(sc, rng, right ? S - 9 : 9, S - 2.4, true, !right, 'semi', 13);
    if (big) palletArea(sc, rng, S * 0.4, S - 8, S * 0.6, S - 4, 0.6);
  }
  // Weighbridge with booth near the entrance.
  const wbx = right ? 4 : S - 4;
  sc.ground(wbx - 1.6, S - 13, wbx + 1.6, S - 4, solid([120, 122, 124], 0.06), 0.04);
  sc.box(wbx + (right ? 2 : -4.2), S - 8, 0, wbx + (right ? 4.2 : -2), S - 5.6, 2.6, { wall: openings(cladding([220, 220, 214], 0, true), [{ c: 1.1, w: 1.4, h: 1.0, z0: 1.1, kind: 'win' }]), top: solid([170, 170, 170]) });
}

// =================================================================== ind-3: heavy industry

/** Steelworks: blast furnace with hot-blast stoves, monitor-roofed mill halls, striped stacks, stockyard with gantry crane. */
function steelWorks(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 4;
  sc.ground(0, 0, S, S, slab([128, 122, 114], 5, 0.55));
  const k = S / 48;
  // Main mill hall along the back.
  const hd = big ? rng.range(20, 24) : rng.range(16, 19);
  const hx0 = 1.2, hx1 = S - 1.2, hy0 = 1.2, hy1 = hy0 + hd;
  const h = big ? rng.range(17, 21) : rng.range(14, 17);
  const base = wallBase(rng, true);
  const glass: RGB = [86, 96, 100];
  const sideM = ribbon(base, h - 3.2, h - 1.4, glass, 0, 0.6);
  const doorM: Opening[] = [{ c: hx0 + S * 0.2, w: 7, h: 9, kind: 'open' }, { c: hx0 + S * 0.55, w: 6, h: 8, kind: 'open' }, { c: hx1 - 5, w: 4, h: 5, col: [120, 110, 90], kind: 'roll' }];
  hallBody(sc, hx0, hy0, hx1, hy1, 0, h, { front: sideM, back: sideM, left: sideM, right: sideM }, { front: doorM, left: [{ c: (hy0 + hy1) / 2, w: 8, h: 10, kind: 'open' }] }, 1.4);
  roofMonitor(sc, hx0, hy0, hx1, hy1, h, true, hd * 0.12, sheetRoof(rng.pick(RUSTY)), base, glass, 2.6);
  if (big) {
    // Secondary hall at a right angle on one side.
    const sx0 = S - 18, sx1 = S - 1.2, sy0 = hy1 + 1, sy1 = S * 0.62;
    const sb = wallBase(rng, true);
    hallBody(sc, sx0, sy0, sx1, sy1, 0, h * 0.75, allSides(ribbon(sb, h * 0.75 - 2.6, h * 0.75 - 1.2, glass)), { front: [{ c: (sx0 + sx1) / 2, w: 6, h: 7, kind: 'open' }] }, 1.4);
    roofGable(sc, sx0, sy0, sx1, sy1, h * 0.75, false, 2.4, sheetRoof(rng.pick(RUSTY)), sb, 3);
  }
  // Blast furnace and stoves on the left front.
  const fx = 10 * k, fy = hy1 + 10 * k;
  const fr0 = 4.0 * k;
  const fh = rng.range(30, 36) * Math.min(1.15, k);
  const shell: RGB = rng.pick([[96, 88, 82], [84, 80, 78], [110, 96, 86]] as RGB[]);
  const segs = 5;
  for (let i = 0; i < segs; i++) {
    const zz = (fh * i) / segs;
    const rr = fr0 * (i < 2 ? 1 : 1 - (i - 1) * 0.12);
    sc.cylinder(fx, fy, zz, fh / segs + 0.05, rr, tankSkin(shell, null, false), solid(scale(shell, 0.8)));
  }
  sc.cone(fx, fy, fh, 2.5, fr0 * 0.6, solid([80, 76, 72]));
  trussBox(sc, fx - 2, fy - 2, fh + 1.5, fx + 2, fy + 2, fh + 6, [120, 110, 100]);
  for (const a of [0.6, 2.2, 3.8, 5.4]) sc.cylinder(fx + Math.cos(a) * fr0 * 0.45, fy + Math.sin(a) * fr0 * 0.45, fh, 7.5, 0.45, solid([110, 104, 98]), solid([60, 58, 56]));
  // Cast house around the base.
  const cb = wallBase(rng, true);
  hallBody(sc, fx - fr0 - 3, fy - 2, fx + fr0 + 3, fy + fr0 + 4, 0, 9, allSides(cb), { front: [{ c: fx, w: 5, h: 6, kind: 'open' }] }, 1.5);
  roofGable(sc, fx - fr0 - 3, fy - 2, fx + fr0 + 3, fy + fr0 + 4, 9, true, 1.8, sheetRoof(rng.pick(RUSTY), 0), cb, 2);
  // Hot blast stoves.
  const ns = big ? 4 : 3;
  const sr = 2.6 * Math.min(1.1, k);
  const stH = fh * rng.range(0.85, 0.95);
  const stoveC: RGB = rng.pick([[150, 140, 130], [130, 126, 122], [160, 150, 136]] as RGB[]);
  const stX = fx + fr0 + 4.5 * k;
  for (let i = 0; i < ns; i++) {
    const sy = fy - 3 * k + i * (sr * 2 + 0.8);
    sc.cylinder(stX, sy, 0, stH, sr, tankSkin(stoveC, null, false), solid(stoveC));
    sc.ellipsoid(stX, sy, stH, sr, sr, sr * 0.8, coneRoof(stoveC));
  }
  // Hot blast main: horizontal pipe from stoves to furnace.
  hcyl(sc, true, fx, stX, fy - 3 * k + sr, stH * 0.45, 0.9, solid([150, 140, 130]), solid([120, 112, 104]), 8);
  // Downcomer and dust catcher.
  const dcx = fx - fr0 - 4, dcy = fy + 4;
  if (dcx > 3) {
    sc.cylinder(dcx, dcy, 0, 14, 2.4, tankSkin([110, 104, 98], null, false), solid([90, 86, 82]));
    sc.cone(dcx, dcy, 14, 2.2, 2.4, solid([90, 86, 82]));
    beam(sc, [fx - fr0 * 0.4, fy, fh + 3], [dcx, dcy, 16], 1.0, 1.0, solid([110, 104, 98]), solid([120, 114, 108]));
  }
  // Stacks.
  const nStacks = big ? 3 : 2;
  for (let i = 0; i < nStacks; i++) {
    const sx = stX + (4 + i * 6) * k, sy = hy1 + 3 + (i % 2) * 2;
    stack(sc, sx, sy, 0, rng.range(42, 54) * Math.min(1.1, k), 1.9 * Math.min(1.15, k), 'striped');
  }
  // Stockyard with piles under a gantry crane.
  const yx0 = S * 0.5, yx1 = S - 1.5;
  const yy0 = big ? S * 0.66 : hy1 + 9, yy1 = S - 1.5;
  const oreC = rng.pick([[132, 72, 50], [118, 66, 48], [140, 86, 60]] as RGB[]);
  const coal: RGB = [44, 42, 42];
  const ym = (yy0 + yy1) / 2;
  for (let x = yx0 + 3; x < yx1 - 2.5; x += 3.6) {
    sc.cone(x, ym - 3.2 * k, 0, 3.4 * k, 4.2 * k, bulk(oreC, 29));
    sc.cone(x + 1.6, ym + 3.4 * k, 0, 3.0 * k, 3.8 * k, bulk(coal, 31));
  }
  gantryCrane(sc, rng, yx0 + 0.5, yx1 - 0.5, ym, 13 * Math.min(1.1, k), yy0, yy1);
  // Skip conveyor from the stockyard up to the furnace top.
  conveyor(sc, [yx0 + 2, yy0 + 1, 1.5], [fx + fr0 * 0.6, fy + 1, fh + 2], [120, 112, 100]);
  // Pipe rack along the hall front.
  pipeRack(sc, rng, true, fx + fr0 + 2, S - 3, hy1 + 1.4, 6.5, 2, 4);
  // Trucks with coils at the left front.
  if (!big || rng.chance(0.7)) lorry(sc, rng, 9 * k, S - 2.4, true, true, 'flat', 13);
  if (big) {
    lorry(sc, rng, 24, S - 2.4, true, false, 'flat', 13);
    lightMast(sc, S * 0.48, S - 2, 18);
  }
}

/** Oil refinery: tank farm, distillation columns, process frames, pipe racks, flare and LPG spheres. */
function refinery(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 4;
  sc.ground(0, 0, S, S, gravel(rng.pick(GRAVEL), 0.45));
  const farmLeft = rng.chance(0.5);
  const fw = S * 0.48;
  const fx0 = farmLeft ? 1.0 : S - 1.0 - fw, fx1 = fx0 + fw;
  const fy0 = 1.0, fy1 = S - (big ? 16 : 13);
  // Tank farm with bunds.
  const cols = big ? 3 : 2, rows = big ? 3 : 2;
  const cw = (fx1 - fx0) / cols, rh = (fy1 - fy0) / rows;
  const r = Math.min(cw, rh) / 2 - 1.3;
  const tc = rng.pick(TANKC);
  sc.ground(fx0, fy0, fx1, fy1, slab([150, 146, 138], 4, 0.4), 0.02);
  const bundM = concretePanels([168, 164, 156]);
  const bt = solid([180, 176, 168]);
  for (let i = 0; i <= cols; i++) sc.box(fx0 + i * cw - 0.15, fy0, 0, fx0 + i * cw + 0.15, fy1, 1.0, { wall: bundM, top: bt });
  for (let j = 0; j <= rows; j++) sc.box(fx0, fy0 + j * rh - 0.15, 0, fx1, fy0 + j * rh + 0.15, 1.0, { wall: bundM, top: bt });
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const roof = rng.pick(['float', 'cone', 'float', 'dome'] as const);
      const th = rng.range(r * 1.1, r * 1.7);
      tank(sc, fx0 + cw * (i + 0.5), fy0 + rh * (j + 0.5), r * rng.range(0.85, 1), th, rng.chance(0.75) ? tc : rng.pick(TANKC), roof, rng.chance(0.35) ? rng.pick(ACCENT) : null);
    }
  }
  // Main pipe rack between the tank farm and the process area.
  const rackX = farmLeft ? fx1 + 2.2 : fx0 - 2.2;
  pipeRack(sc, rng, false, 2, S - 3, rackX, 6, 3, rng.int(5, 7));
  pipeRack(sc, rng, true, Math.min(rackX, farmLeft ? S - 2 : 2) + 0.2, Math.max(rackX, farmLeft ? S - 2 : 2) - 0.2, S * 0.5, 9, 2.4, 4);
  // Process area.
  const px0 = farmLeft ? fx1 + 5 : 1.5, px1 = farmLeft ? S - 1.5 : fx0 - 5;
  const pw = px1 - px0;
  const ncol = big ? rng.int(3, 4) : rng.int(2, 3);
  const colC: RGB = rng.pick([[200, 200, 196], [176, 180, 184], [210, 206, 196]] as RGB[]);
  for (let i = 0; i < ncol; i++) {
    const cx = px0 + 2.5 + (i * (pw - 5)) / Math.max(1, ncol - 1);
    const cr = rng.range(1.2, 2.0);
    column(sc, cx, 4 + (i % 2) * 2.5, cr, rng.range(24, 36) * (big ? 1.1 : 1), colC);
  }
  // Process frames with vessels, exchangers and a fired heater.
  const sfy0 = 11, sfy1 = S * 0.5 - 2.5;
  if (sfy1 - sfy0 > 6) {
    steelFrame(sc, px0 + 1, sfy0, px0 + pw * 0.55, sfy1, big ? 3 : 2, 4.5, rng.pick([[200, 170, 50], [90, 120, 160], [180, 70, 50]] as RGB[]));
    for (let i = 0; i < 3; i++) {
      const vx = px0 + 2.5 + i * 3, vy = (sfy0 + sfy1) / 2;
      if (vx < px0 + pw * 0.55 - 1) sc.cylinder(vx, vy, 0, rng.range(8, 16), rng.range(0.6, 1.1), tankSkin(colC, null, false), solid(colC));
    }
    const hx0 = px0 + pw * 0.6, hx1 = px1 - 1;
    if (hx1 - hx0 > 4) {
      const hh = rng.range(9, 12);
      const hm = grime(cladding([150, 90, 60], 1.0, true), 1.5);
      sc.box(hx0, sfy0, 0, hx1, sfy1, hh, { wall: hm, top: solid([90, 86, 82]) });
      stack(sc, (hx0 + hx1) / 2, (sfy0 + sfy1) / 2, hh, rng.range(10, 16), 0.9, 'steel', [100, 98, 96]);
    }
  }
  // Horizontal vessels on saddles.
  const hvY = S * 0.5 + 3;
  for (let i = 0; i < (big ? 3 : 2); i++) {
    const vx0 = px0 + 1 + i * 7;
    if (vx0 + 6 > px1) break;
    const sad = solid([150, 146, 140]);
    sc.box(vx0 + 0.8, hvY - 0.9, 0, vx0 + 1.4, hvY + 0.9, 1.4, { wall: sad, top: sad });
    sc.box(vx0 + 4.6, hvY - 0.9, 0, vx0 + 5.2, hvY + 0.9, 1.4, { wall: sad, top: sad });
    hcyl(sc, true, vx0, vx0 + 6, hvY, 2.2, 1.1, solid(colC, 0.03), solid(scale(colC, 0.9)), 12);
  }
  // LPG spheres.
  const ns = big ? rng.int(2, 3) : rng.int(1, 2);
  const sr = big ? rng.range(4.2, 5.2) : rng.range(3.4, 4.2);
  for (let i = 0; i < ns; i++) {
    const sx = (farmLeft ? fx0 + 1.5 : fx1 - 1.5) + (farmLeft ? 1 : -1) * (sr + i * (2 * sr + 4.5));
    sphereTank(sc, sx, S - sr - 4, sr, [232, 232, 226]);
  }
  // Flare stack.
  const flx = farmLeft ? S - 4 : 4, fly = S - 4;
  const flh = big ? rng.range(48, 56) : rng.range(40, 48);
  sc.cylinder(flx, fly, 0, flh, 0.55, cylStack([170, 170, 166], 0, flh * 0.8, flh * 0.04, flh * 0.92, flh), solid([50, 48, 46]));
  sc.cylinder(flx, fly, flh - 0.4, 0.2, 1.4, solid([80, 82, 84]), solid([80, 82, 84]));
  sc.cylinder(flx, fly, flh - 0.2, 1.0, 1.35, railing([90, 92, 94]));
  sc.box(flx - 0.25, fly + 0.5, flh - 3, flx + 0.25, fly + 0.9, flh - 2.6, { wall: redLight, top: redLight });
  for (let z = 10; z < flh - 4; z += 12) sc.cylinder(flx, fly, z, 0.3, 0.9, solid([120, 120, 118]), solid([120, 120, 118]));
  // Control room.
  const cx0 = farmLeft ? S - 16 : 6, cy0 = S - 10;
  officeBlock(sc, rng, cx0, cy0, cx0 + 10, cy0 + 6, 1, false);
  // Tanker trucks at the loading rack by the farm front.
  if (rng.chance(0.7)) lorry(sc, rng, farmLeft ? fx1 - 8 : fx0 + 8, S - 2.4, true, farmLeft, 'tanker', 13);
}

/** Thermal power plant: cooling towers, boiler house, turbine hall, tall stacks, coal yard, switchyard. */
function powerPlant(sc: Scene, rng: Rng, size: number): void {
  const S = sc.S;
  const big = size >= 4;
  sc.ground(0, 0, S, S, slab(rng.pick(PAVE), 5, 0.35));
  const towersLeft = rng.chance(0.5);
  const mirror = (x: number): number => (towersLeft ? x : S - x);
  const R = big ? rng.range(10, 11.5) : rng.range(9, 10.5);
  const H = R * rng.range(2.2, 2.5);
  // Lawn around the towers.
  const lx0 = towersLeft ? 0.3 : S - 2 * R - 3.3, lx1 = towersLeft ? 2 * R + 3.3 : S - 0.3;
  sc.ground(lx0, 0.3, lx1, big ? S * 0.78 : 2 * R + 3.3, lawn([110, 146, 70], false), 0.02);
  const tcx = mirror(R + 1.6);
  coolingTower(sc, tcx, R + 1.6, R, H);
  if (big) coolingTower(sc, tcx, 3 * R + 4.4, R, H * rng.range(0.95, 1.0));
  // Boiler house (tall) and turbine hall (long, in front).
  const bw = big ? 20 : 15, bd = big ? 18 : 14;
  const bx0 = towersLeft ? 2 * R + 6 : S - 2 * R - 6 - bw, bx1 = bx0 + bw;
  const by0 = 1.5, by1 = by0 + bd;
  const bh = big ? rng.range(40, 46) : rng.range(32, 38);
  const clad = rng.pick([[200, 200, 196], [176, 186, 196], [196, 190, 176], [160, 170, 176]] as RGB[]);
  const accent = rng.pick(ACCENT);
  const bm = cladding(clad, 1.2, true);
  const bandM: Material = (ctx, out) => (ctx.t > bh - 4 && ctx.t < bh - 2.8 ? set(out, accent) : bm(ctx, out));
  const bwin = ribbon(bandM, bh * 0.45, bh * 0.45 + 1.2, [80, 96, 110], 0, 0.6);
  hallBody(sc, bx0, by0, bx1, by1, 0, bh, allSides(bwin), {}, 0.8);
  roofFlat(sc, rng, bx0, by0, bx1, by1, bh, bm, false, 3);
  const tx0 = Math.max(towersLeft ? 2 * R + 4 : 1.5, 1.5), tx1 = towersLeft ? S - 1.5 : S - 2 * R - 4;
  const ty0 = by1, ty1 = by1 + (big ? 16 : 13);
  const th = big ? rng.range(20, 24) : rng.range(16, 20);
  const tm = cladding(mix(clad, [255, 255, 255], 0.1), 1.2, true);
  const twin = ribbon(tm, th - 5, th - 1.6, [80, 96, 110], 0, 0.5);
  hallBody(sc, tx0, ty0, tx1, ty1, 0, th, allSides(twin), { front: [{ c: (tx0 + tx1) / 2, w: 6, h: 7, col: rng.pick(DOORC), kind: 'roll' }, { c: tx0 + 3, w: 1, h: 2.2, col: [90, 96, 104], kind: 'man' }] });
  roofBarrel(sc, tx0, ty0, tx1, ty1, th, (ty1 - ty0) * 0.1, sheetRoof([150, 156, 160], 0, false), tm, true);
  wallSign(sc, rng, 'front', tx0 + 3, Math.min(tx1 - 3, tx0 + 16), ty1, th - 3.2);
  // Stacks behind the boiler house.
  const nst = big ? 2 : 1;
  for (let i = 0; i < nst; i++) {
    const sx = towersLeft ? bx1 + 4 + i * 7 : bx0 - 4 - i * 7;
    if (sx < 4 || sx > S - 4) continue;
    stack(sc, sx, 5.5 + i * 2, 0, big ? rng.range(62, 72) : rng.range(52, 62), big ? 3.0 : 2.6, 'striped');
    beam(sc, [towersLeft ? bx1 : bx0, by0 + 4, bh * 0.4], [sx, 5.5 + i * 2, bh * 0.4], 2.2, 2.2, solid([150, 150, 148]), solid([160, 160, 158]));
  }
  // Circulating water pipes from the tower to the turbine hall.
  const pipeY = big ? 2 * R + 3.2 : R + 1.6;
  hcyl(sc, true, Math.min(tcx, tx0) + (towersLeft ? R * 0.5 : 0), Math.max(tcx, tx0) - (towersLeft ? 0 : R * 0.5), pipeY, 1.2, 1.0, solid([90, 110, 130]), solid([70, 90, 110]), 10);
  // Coal yard with piles and conveyor to the boiler house top.
  const cyx0 = towersLeft ? 1.5 : S - 1.5 - (big ? 26 : 18), cyx1 = cyx0 + (big ? 26 : 18);
  const cyy0 = big ? S * 0.8 : 2 * R + 6, cyy1 = S - 1.5;
  if (cyy1 - cyy0 > 8) {
    const cym = (cyy0 + cyy1) / 2;
    for (let x = cyx0 + 4; x < cyx1 - 3; x += 4) sc.cone(x, cym, 0, 4.2, Math.min(5, (cyy1 - cyy0) / 2 - 0.5), bulk([42, 40, 40], 37));
    const ax = towersLeft ? cyx1 - 2 : cyx0 + 2;
    conveyor(sc, [ax, cym, 2], [towersLeft ? bx0 + 3 : bx1 - 3, by1 - 3, bh * 0.75], [150, 146, 140]);
    lorry(sc, rng, (cyx0 + cyx1) / 2, cyy0 - 2.5 > ty1 ? cyy0 - 2.2 : S - 2, true, rng.chance(0.5), 'flat', 10);
  }
  // Switchyard with transformers and gantries, fenced.
  const swx0 = towersLeft ? S - (big ? 26 : 20) : 1.5, swx1 = swx0 + (big ? 24 : 18);
  const swy0 = ty1 + 2.5, swy1 = S - 1.5;
  if (swy1 - swy0 > 6) {
    sc.ground(swx0, swy0, swx1, swy1, gravel([150, 146, 138], 0.1), 0.02);
    fenceRun(sc, swx0, swy0, swx1, swy0, 2.2);
    fenceRun(sc, swx0, swy1, swx1, swy1, 2.2);
    fenceRun(sc, swx0, swy0, swx0, swy1, 2.2);
    fenceRun(sc, swx1, swy0, swx1, swy1, 2.2);
    const nt = Math.floor((swx1 - swx0 - 2) / 5);
    for (let i = 0; i < nt; i++) {
      const cx = swx0 + 3 + i * 5, cy = swy0 + 2.5;
      sc.box(cx - 1.2, cy - 1.0, 0, cx + 1.2, cy + 1.0, 2.8, { wall: finned([110, 118, 112]), top: solid([120, 128, 122]) });
      for (const dx of [-0.6, 0, 0.6]) sc.cylinder(cx + dx, cy, 2.8, 1.2, 0.12, solid([200, 150, 90]), solid([90, 90, 90]));
    }
    if (swy1 - swy0 > 9) {
      const gy = swy1 - 3;
      for (let i = 0; i <= nt; i++) trussBox(sc, swx0 + 0.6 + i * 5, gy - 0.4, 0, swx0 + 1.4 + i * 5, gy + 0.4, 10, [150, 154, 156]);
      trussBox(sc, swx0 + 0.6, gy - 0.4, 10, swx0 + 1.4 + nt * 5, gy + 0.4, 11, [150, 154, 156], false);
    }
  }
  if (!big) lightMast(sc, towersLeft ? 2 * R + 4 : S - 2 * R - 4, S - 2, 16);
}

// =================================================================== registry

type Builder = (sc: Scene, rng: Rng, size: number) => void;
const IND1: Builder[] = [warehouse, workshop, depot, storageYard];
const IND2: Builder[] = [sawFactory, mill, processPlant, siloPlant];
const IND3: Builder[] = [steelWorks, refinery, powerPlant];

export const IND_GENERATORS: BuildingGenerator[] = [
  { kind: 'ind-1', sizes: [1, 2], variants: 16, build: (sc, rng, size, v) => IND1[v % IND1.length](sc, rng, size) },
  { kind: 'ind-2', sizes: [2, 3], variants: 14, build: (sc, rng, size, v) => IND2[v % IND2.length](sc, rng, size) },
  { kind: 'ind-3', sizes: [3, 4], variants: 10, build: (sc, rng, size, v) => IND3[v % IND3.length](sc, rng, size) },
];
