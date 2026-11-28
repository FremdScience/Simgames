/**
 * Procedural surface materials. Each returns a Material closure that colors one
 * pixel given face-local coordinates in meters (s along, t up/along slope).
 */
import { hash2 } from '../../shared/rng';
import type { RGB } from './color';
import type { Material, ShadeCtx, ShadeOut } from './raster';

const H = 1 / 4294967296;

function px(ctx: ShadeCtx, seed = 0): number {
  return hash2(ctx.px, ctx.py, seed + ctx.info.seed) * H;
}

function cell(a: number, b: number, seed: number): number {
  return hash2(Math.floor(a), Math.floor(b), seed) * H;
}

export function set(out: ShadeOut, c: RGB, k = 1): void {
  out.r = c[0] * k;
  out.g = c[1] * k;
  out.b = c[2] * k;
}

/** Flat color with per-pixel speckle. */
export function solid(c: RGB, speckle = 0.06): Material {
  return (ctx, out) => set(out, c, 1 + (px(ctx) - 0.5) * speckle);
}

/** Horizontal lap siding. */
export function siding(c: RGB): Material {
  return (ctx, out) => {
    const row = ctx.t / 0.3;
    const f = row - Math.floor(row);
    const k = f < 0.22 && ctx.res >= 1.5 ? 0.86 : 1 + (px(ctx) - 0.5) * 0.04;
    set(out, c, k);
  };
}

/** Brick with courses and per-brick color variation. */
export function brick(c: RGB, mortar: RGB = [190, 180, 165]): Material {
  return (ctx, out) => {
    const row = Math.floor(ctx.t / 0.24);
    const s = ctx.s + (row & 1) * 0.25;
    const bx = Math.floor(s / 0.5);
    const v = cell(bx, row, 77 + ctx.info.seed);
    if (ctx.res >= 1.5 && (ctx.t / 0.24) % 1 < 0.22) { set(out, mortar, 0.92); return; }
    set(out, c, 0.9 + v * 0.18 + (px(ctx) - 0.5) * 0.05);
  };
}

/** Smooth stucco/plaster. */
export function stucco(c: RGB): Material {
  return (ctx, out) => set(out, c, 1 + (px(ctx) - 0.5) * 0.07);
}

/** Concrete with panel joints every floor. */
export function concrete(c: RGB, panel = 3.3): Material {
  return (ctx, out) => {
    const f = (ctx.t / panel) % 1;
    const g = (ctx.s / 4) % 1;
    let k = 1 + (px(ctx) - 0.5) * 0.08;
    if (ctx.res >= 1.5 && (f < 0.05 || g < 0.03)) k *= 0.88;
    set(out, c, k);
  };
}

/** Corrugated metal siding (vertical ribs). */
export function corrugated(c: RGB): Material {
  return (ctx, out) => {
    const rib = (ctx.s / 0.5) % 1;
    const k = rib < 0.35 ? 0.88 : rib < 0.5 ? 1.08 : 1;
    set(out, c, k * (1 + (px(ctx) - 0.5) * 0.04));
  };
}

/** Pitched roof shingles; t runs up the slope. */
export function shingles(c: RGB): Material {
  return (ctx, out) => {
    const row = ctx.t / 0.32;
    const f = row - Math.floor(row);
    const tab = cell((ctx.s + Math.floor(row) * 0.37) / 0.45, row, 11);
    let k = 0.94 + tab * 0.12;
    if (f < 0.25 && ctx.res >= 1.5) k *= 0.82;
    set(out, c, k * (1 + (px(ctx) - 0.5) * 0.06));
  };
}

/** Terracotta tile roof with waves. */
export function tiles(c: RGB): Material {
  return (ctx, out) => {
    const wave = Math.sin((ctx.s / 0.3) * Math.PI * 2) * 0.5 + 0.5;
    const row = (ctx.t / 0.35) % 1;
    let k = 0.88 + wave * 0.18;
    if (row < 0.2) k *= 0.85;
    set(out, c, k * (1 + (px(ctx) - 0.5) * 0.05));
  };
}

/** Standing-seam metal roof. */
export function metalRoof(c: RGB): Material {
  return (ctx, out) => {
    const seam = (ctx.s / 0.6) % 1;
    set(out, c, (seam < 0.12 ? 1.1 : 1) * (1 + (px(ctx) - 0.5) * 0.03));
  };
}

/** Flat tar-and-gravel roof. */
export function gravelRoof(c: RGB): Material {
  return (ctx, out) => {
    const r = px(ctx, 5);
    set(out, c, r > 0.93 ? 1.12 : r < 0.07 ? 0.88 : 1 + (r - 0.5) * 0.06);
  };
}

/** Grass lawn with subtle mowing stripes. */
export function lawn(c: RGB, stripes = true): Material {
  return (ctx, out) => {
    const r = px(ctx, 3);
    let k = 1 + (r - 0.5) * 0.16;
    if (stripes && Math.floor(ctx.s / 1.5) % 2 === 0) k *= 1.05;
    set(out, c, k);
  };
}

/** Asphalt parking with stall lines along s every `stall` meters (lines from t0..t1). */
export function parking(stall = 2.6, t0 = -1, t1 = -1): Material {
  const asphalt: RGB = [78, 80, 84];
  const line: RGB = [215, 215, 205];
  return (ctx, out) => {
    const inBand = t0 < 0 || (ctx.t >= t0 && ctx.t <= t1);
    if (inBand && ctx.res >= 1 && (ctx.s / stall) % 1 < 0.06) { set(out, line); return; }
    set(out, asphalt, 1 + (px(ctx, 9) - 0.5) * 0.1);
  };
}

export function paving(c: RGB, tile = 1): Material {
  return (ctx, out) => {
    let k = 1 + (px(ctx, 2) - 0.5) * 0.06;
    if (ctx.res >= 1.5 && ((ctx.s / tile) % 1 < 0.08 || (ctx.t / tile) % 1 < 0.08)) k *= 0.9;
    set(out, c, k);
  };
}

/** Pool water. */
export function pool(): Material {
  return (ctx, out) => {
    const w = Math.sin(ctx.s * 3 + ctx.t * 2) * 0.5 + 0.5;
    set(out, [70 + w * 40, 170 + w * 30, 210 + w * 20]);
    out.unlit = true;
  };
}

/** Foliage with leafy clumps (3D cell noise on the surface position). */
export function foliage(c: RGB, seed = 0): Material {
  return (ctx, out) => {
    const k = 20;
    const a = hash2(Math.floor(ctx.pos[0] * k * 1.3), Math.floor(ctx.pos[1] * k * 1.3) + Math.floor(ctx.pos[2] * k) * 131, seed) * H;
    const b = px(ctx, seed + 1);
    let m = 0.85 + a * 0.3 + (b - 0.5) * 0.1;
    if (ctx.n[2] < -0.2) m *= 0.8;
    set(out, c, m);
  };
}

export function bark(): Material {
  return solid([92, 68, 48], 0.1);
}

export interface WindowSpec {
  floorH: number;
  floors: number;
  bay: number;
  winW: number;
  winH: number;
  sill: number;
  glass: RGB;
  frame: RGB;
  /** Fraction of windows lit at night. */
  lit: number;
  /** z (m) where floor 0 starts. */
  z0?: number;
  /** Draw a storefront on the ground floor of front walls. */
  shop?: boolean;
  /** Draw a door centered on the front wall. */
  door?: RGB;
  /** Minimum margin at wall ends. */
  margin?: number;
  /** Shutters color on each side of windows. */
  shutters?: RGB;
}

/** Wrap a wall material with a regular window grid (plus storefront/door). */
export function windows(base: Material, spec: WindowSpec): Material {
  const z0 = spec.z0 ?? 0;
  const margin = spec.margin ?? 0.6;
  return (ctx, out) => {
    const t = ctx.t - z0;
    const len = ctx.info.len;
    const floor = Math.floor(t / spec.floorH);
    const tf = t - floor * spec.floorH;
    const isFront = ctx.info.side === 'front';
    // Storefront on ground floor.
    if (spec.shop && isFront && floor === 0 && t >= 0) {
      if (tf < 0.35) { base(ctx, out); out.r *= 0.8; out.g *= 0.8; out.b *= 0.8; return; }
      if (tf < spec.floorH - 0.7 && ctx.s > 0.5 && ctx.s < len - 0.5) {
        const mull = (ctx.s / 2.2) % 1 < 0.06;
        if (mull) { set(out, spec.frame); return; }
        glass(ctx, out, spec, floor, Math.floor(ctx.s / 2.2), tf / (spec.floorH - 0.7), 0.9);
        return;
      }
    }
    // Door.
    if (spec.door && isFront && floor === 0 && !spec.shop) {
      const dc = len / 2;
      if (Math.abs(ctx.s - dc) < 0.55 && tf < 2.2) {
        set(out, Math.abs(ctx.s - dc) > 0.42 || tf > 2.08 ? spec.frame : spec.door);
        return;
      }
    }
    if (floor < 0 || floor >= spec.floors) { base(ctx, out); return; }
    const usable = len - margin * 2;
    const nb = Math.max(1, Math.floor(usable / spec.bay));
    const m = (len - nb * spec.bay) / 2;
    const bi = Math.floor((ctx.s - m) / spec.bay);
    if (bi < 0 || bi >= nb) { base(ctx, out); return; }
    const ls = ctx.s - m - bi * spec.bay - spec.bay / 2;
    if (spec.door && isFront && floor === 0 && Math.abs(ctx.s - len / 2) < 1.1) { base(ctx, out); return; }
    const hw = spec.winW / 2;
    if (tf >= spec.sill && tf <= spec.sill + spec.winH) {
      if (Math.abs(ls) < hw) {
        glass(ctx, out, spec, floor, bi, (tf - spec.sill) / spec.winH, 1);
        return;
      }
      if (spec.shutters && Math.abs(ls) < hw + 0.4) { set(out, spec.shutters); return; }
    }
    if (tf >= spec.sill - 0.18 && tf < spec.sill && Math.abs(ls) < hw + 0.12) { set(out, spec.frame); return; }
    base(ctx, out);
  };
}

function glass(ctx: ShadeCtx, out: ShadeOut, spec: WindowSpec, floor: number, bay: number, vf: number, bright: number): void {
  const hseed = hash2(floor * 31 + bay, ctx.info.side === 'front' ? 1 : 2, ctx.info.seed) * H;
  const g = spec.glass;
  // Sky reflection: lighter at the top of the pane, slight per-window variation.
  const k = (0.82 + (1 - vf) * 0.35 + (hseed - 0.5) * 0.18) * bright;
  set(out, [g[0] * k + 10, g[1] * k + 12, g[2] * k + 16]);
  if (vf > 0.82 && ctx.res >= 1.5) { out.r *= 0.75; out.g *= 0.75; out.b *= 0.75; }
  if (hseed < spec.lit) {
    const warm = 0.7 + hseed * 0.6;
    out.er = 255; out.eg = 200 * warm + 20; out.eb = 110 * warm;
  }
}

/** Glass curtain wall with mullions and spandrels. */
export function curtainWall(c: RGB, floorH: number, opts: { mullion?: number; spandrel?: RGB; lit?: number; bandRatio?: number } = {}): Material {
  const mull = opts.mullion ?? 1.6;
  const spandrel = opts.spandrel;
  const lit = opts.lit ?? 0.5;
  const band = opts.bandRatio ?? 0.22;
  return (ctx, out) => {
    const floor = Math.floor(ctx.t / floorH);
    const tf = (ctx.t / floorH) % 1;
    const col = Math.floor(ctx.s / mull);
    const cf = (ctx.s / mull) % 1;
    const h = hash2(floor, col, ctx.info.seed + 7) * H;
    if (spandrel && tf < band) { set(out, spandrel, 0.95 + h * 0.08); return; }
    if (ctx.res >= 1.5 && cf < 0.08) { set(out, [c[0] * 0.55, c[1] * 0.55, c[2] * 0.6]); return; }
    // Reflection gradient across the facade plus per-panel variance.
    const height = Math.max(1, ctx.info.height);
    const sky = 0.85 + (ctx.t / height) * 0.3 + Math.sin(ctx.s * 0.35 + ctx.t * 0.05) * 0.06;
    set(out, c, sky + (h - 0.5) * 0.12);
    if (h < lit) {
      const w = 0.8 + h * 0.4;
      out.er = 230 * w; out.eg = 225 * w; out.eb = 190 * w;
    }
  };
}

/** Striped awning fabric. */
export function stripes(a: RGB, b: RGB, width = 0.5): Material {
  return (ctx, out) => set(out, Math.floor(ctx.s / width) % 2 === 0 ? a : b, 1 + (px(ctx) - 0.5) * 0.05);
}

/** Sign board with blocky pseudo-lettering (no real text). */
export function signBoard(bg: RGB, fg: RGB, seed: number): Material {
  return (ctx, out) => {
    const h = ctx.info.height;
    const t = ctx.t - (h - 1.2);
    const glyph = Math.floor(ctx.s / 0.45);
    const on = hash2(glyph, Math.floor(t / 0.25), seed) * H > 0.45;
    const inner = t > 0.3 && t < 0.9 && (ctx.s / 0.45) % 1 < 0.75 && ctx.s > 0.3 && ctx.s < ctx.info.len - 0.3;
    set(out, inner && on ? fg : bg);
    if (inner && on) { out.er = fg[0]; out.eg = fg[1]; out.eb = fg[2]; }
  };
}

/** Mix of two materials by a predicate on (s,t). */
export function choose(pred: (ctx: ShadeCtx) => boolean, a: Material, b: Material): Material {
  return (ctx, out) => (pred(ctx) ? a(ctx, out) : b(ctx, out));
}

/** Large garage/loading door panels on front walls. */
export function withDoors(base: Material, doorColor: RGB, doorW: number, doorH: number, spacing: number, sides: string[] = ['front']): Material {
  return (ctx, out) => {
    if (sides.includes(ctx.info.side) && ctx.t < doorH) {
      const len = ctx.info.len;
      const n = Math.max(1, Math.floor((len - 1) / spacing));
      const m = (len - n * spacing) / 2;
      const i = Math.floor((ctx.s - m) / spacing);
      const ls = ctx.s - m - i * spacing - spacing / 2;
      if (i >= 0 && i < n && Math.abs(ls) < doorW / 2) {
        const slat = (ctx.t / 0.35) % 1 < 0.15;
        set(out, doorColor, slat ? 0.85 : 1);
        return;
      }
    }
    base(ctx, out);
  };
}
