/**
 * Ground-layer sprites: terrain tiles, water tiles, road decals, foundations.
 * All share one layout: a (64*res + 2P) x (40*res + 2P) image whose reference
 * point (ox, oy) is the tile's view-top corner at the tile's minimum height.
 */
import { STEP_H, Z_PX_PER_UNIT } from '../../shared/geom';
import { hash2 } from '../../shared/rng';
import type { RGB } from './color';
import { set } from './materials';
import { type Material, PixelBuffer, type RasterFace, type Vec3, cross, drawFace, normalize, premultiply, shadeFor, sub } from './raster';
import type { SpriteImage } from './scene';

export const GROUND_PAD = 2;
const STEP_Z = STEP_H / Z_PX_PER_UNIT; // one height level in tile units
const H = 1 / 4294967296;

export type TerrainMat = 'grass' | 'lush' | 'dry' | 'dirt' | 'sand' | 'rock' | 'snow' | 'shore';
export const TERRAIN_MATS: TerrainMat[] = ['grass', 'lush', 'dry', 'dirt', 'sand', 'rock', 'snow', 'shore'];
export const TERRAIN_VARIANTS = 3;

function newGroundBuffer(res: number, extraH = 0): PixelBuffer {
  const w = Math.ceil(64 * res) + GROUND_PAD * 2;
  const h = Math.ceil((32 + 8 + extraH) * res) + GROUND_PAD * 2;
  return new PixelBuffer(w, h, res, 32 * res + GROUND_PAD, (8 + extraH) * res + GROUND_PAD);
}

function finish(buf: PixelBuffer): SpriteImage {
  premultiply(buf.data);
  return { w: buf.w, h: buf.h, ox: buf.ox, oy: buf.oy, res: buf.res, pixels: buf.data };
}

/** Corner heights (in levels, 0/1) from slope bits: bit0 top, bit1 right, bit2 bottom, bit3 left. */
function cornerZ(bits: number): [number, number, number, number] {
  return [bits & 1, (bits >> 1) & 1, (bits >> 2) & 1, (bits >> 3) & 1].map((b) => b * STEP_Z) as [number, number, number, number];
}

/** Triangles for a tile surface, choosing the diagonal that matches the slope shape. */
function tileTris(z: [number, number, number, number]): { pts: Vec3[]; st: [number, number][] }[] {
  const T: Vec3 = [0, 0, z[0]], R: Vec3 = [1, 0, z[1]], B: Vec3 = [1, 1, z[2]], L: Vec3 = [0, 1, z[3]];
  const sT: [number, number] = [0, 0], sR: [number, number] = [1, 0], sB: [number, number] = [1, 1], sL: [number, number] = [0, 1];
  if (z[0] === z[2]) {
    return [{ pts: [T, R, B], st: [sT, sR, sB] }, { pts: [T, B, L], st: [sT, sB, sL] }];
  }
  return [{ pts: [T, R, L], st: [sT, sR, sL] }, { pts: [R, B, L], st: [sR, sB, sL] }];
}

const TERRAIN_COLORS: Record<TerrainMat, { base: RGB; dark: RGB; light: RGB }> = {
  grass: { base: [108, 150, 60], dark: [88, 128, 48], light: [132, 170, 76] },
  lush: { base: [100, 146, 58], dark: [82, 126, 47], light: [122, 166, 72] },
  dry: { base: [122, 152, 64], dark: [102, 130, 52], light: [144, 168, 82] },
  dirt: { base: [138, 112, 78], dark: [116, 92, 64], light: [158, 132, 96] },
  sand: { base: [222, 206, 150], dark: [200, 184, 130], light: [238, 226, 176] },
  rock: { base: [138, 132, 120], dark: [110, 104, 96], light: [164, 158, 146] },
  snow: { base: [236, 240, 244], dark: [210, 218, 228], light: [250, 252, 255] },
  shore: { base: [118, 156, 68], dark: [96, 134, 54], light: [146, 176, 88] },
};

function terrainMaterial(mat: TerrainMat, variant: number): Material {
  const c = TERRAIN_COLORS[mat];
  const seed = variant * 1013 + mat.length * 7;
  return (ctx, out) => {
    const r = hash2(ctx.px, ctx.py, seed) * H;
    // Low-frequency mottling from (s,t) cells keeps big tiles from looking flat.
    const m = hash2(Math.floor(ctx.s * 4 + 8), Math.floor(ctx.t * 4 + 8), seed + 1) * H;
    // Two-scale speckle: single dark pixels plus small clumps, for a grassy pixel-art texture.
    const clump = hash2(ctx.px >> 1, ctx.py >> 1, seed + 2) * H;
    let col = c.base;
    if (r < 0.16 || (clump < 0.12 && r < 0.6)) col = c.dark;
    else if (r > 0.9 || clump > 0.94) col = c.light;
    let k = 0.97 + m * 0.06;
    if (mat === 'rock') {
      const strata = Math.sin((ctx.pos[2] * 40 + ctx.s * 2) * 1.7) > 0.7;
      if (strata) k *= 0.88;
    }
    if (mat === 'grass' || mat === 'lush') {
      // Occasional tiny flowers / clover at high zoom.
      if (ctx.res >= 1.5 && r > 0.995) col = [230, 220, 120];
    }
    set(out, col, k);
  };
}

/**
 * Light factor for a tile from its best-fit plane, blended lightly with the
 * triangle's own normal. Using the tile plane avoids stripy banding on diagonal
 * hillsides (alternating corner/three-corner tiles have the same plane).
 */
function tileShade(z: [number, number, number, number], tri: Vec3[]): number {
  // Slopes are gentle (one level per tile), so exaggerate relief for readable hills.
  const RELIEF = 2.1;
  const gu = ((z[1] + z[2] - z[0] - z[3]) / 2) * RELIEF;
  const gv = ((z[3] + z[2] - z[0] - z[1]) / 2) * RELIEF;
  const planeShade = shadeFor(normalize([-gu, -gv, 1]));
  const t = tri.map((p) => [p[0], p[1], p[2] * RELIEF] as Vec3);
  const triShade = shadeFor(normalize(cross(sub(t[1], t[0]), sub(t[2], t[0]))));
  return planeShade + (triShade - planeShade) * 0.2;
}

export function renderTerrainTile(bits: number, mat: TerrainMat, variant: number, res: number): SpriteImage {
  const buf = newGroundBuffer(res);
  const z = cornerZ(bits);
  const material = terrainMaterial(mat, variant);
  for (const tri of tileTris(z)) {
    const f: RasterFace = {
      pts: tri.pts, st: tri.st, material, info: { side: 'ground', len: 1, height: 0, seed: variant }, expand: 1,
      shade: tileShade(z, tri.pts),
    };
    drawFace(buf, f);
  }
  return finish(buf);
}

/** Map edge "skirt" color bands (cross-section of the earth). */
export const SKIRT_BANDS: RGB[] = [[120, 94, 64], [104, 80, 56], [126, 112, 96], [96, 90, 84]];

// ------------------------------------------------------------------- water

export const WATER_FRAMES = 6;

/**
 * Water surface sprite. lowMask: which view corners (bit0 T, bit1 R, bit2 B, bit3 L)
 * are below sea level. A single low corner draws only the triangle around it
 * (diagonal coastline, drawn over a sand terrain tile). Edges whose two corners
 * are both at sea level are shorelines and get foam.
 */
export function renderWaterTile(lowMask: number, frame: number, res: number, noFoamMask = 0): SpriteImage {
  const buf = newGroundBuffer(res, -8);
  const ph = (frame / WATER_FRAMES) * Math.PI * 2;
  const low = (k: number) => (lowMask >> (k & 3)) & 1;
  let shore = 0;
  for (let e = 0; e < 4; e++) if (!low(e) && !low(e + 1) && !((noFoamMask >> e) & 1)) shore |= 1 << e;
  const bitsSet = low(0) + low(1) + low(2) + low(3);
  const half = bitsSet === 1 ? [0, 1, 2, 3].find((k) => low(k))! : -1;
  const material: Material = (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    let d = 9;
    if (shore & 1) d = Math.min(d, t);
    if (shore & 2) d = Math.min(d, 1 - s);
    if (shore & 4) d = Math.min(d, 1 - t);
    if (shore & 8) d = Math.min(d, s);
    if (half === 0) d = Math.min(d, (1 - s - t) * 0.7071);
    else if (half === 1) d = Math.min(d, (s - t) * 0.7071);
    else if (half === 2) d = Math.min(d, (s + t - 1) * 0.7071);
    else if (half === 3) d = Math.min(d, (t - s) * 0.7071);
    // Base water with gentle integer-frequency waves (tile-periodic, loops over frames).
    const w1 = Math.sin(Math.PI * 2 * (2 * s + 1 * t) + ph);
    const w2 = Math.sin(Math.PI * 2 * (-1 * s + 3 * t) - ph * 2);
    const w3 = Math.sin(Math.PI * 2 * (3 * s - 2 * t) + ph);
    const wave = (w1 + w2 * 0.6 + w3 * 0.4) / 2;
    let col: RGB = [64, 128, 176];
    if (wave > 0.62) col = [104, 166, 206];
    else if (wave > 0.42) col = [82, 148, 192];
    else if (wave < -0.7) col = [54, 112, 160];
    const sparkle = hash2(Math.floor(s * 24) + frame * 7, Math.floor(t * 24), 5) * H;
    if (sparkle > 0.992 && res >= 1) col = [210, 230, 245];
    if (d < 0.45) {
      // Shallow water near shore is lighter and greener.
      const k = 1 - d / 0.45;
      col = [col[0] + 36 * k, col[1] + 48 * k, col[2] + 20 * k];
    }
    const foamW = 0.07 + 0.035 * Math.sin(ph + s * 6.28 + t * 6.28);
    if (d < foamW) col = [232, 240, 244];
    else if (d < foamW + 0.05 && hash2(ctx.px, ctx.py, frame) * H > 0.5) col = [200, 222, 232];
    set(out, col);
    out.unlit = true;
  };
  const C: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]];
  const ST: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const idx = half >= 0 ? [(half + 3) & 3, half, (half + 1) & 3] : [0, 1, 2, 3];
  drawFace(buf, {
    pts: idx.map((i) => C[i]), st: idx.map((i) => ST[i]), material,
    info: { side: 'ground', len: 1, height: 0, seed: 0 }, expand: half >= 0 ? 0 : 1,
  });
  return finish(buf);
}

// ------------------------------------------------------------------- roads

const ASPHALT: RGB = [84, 86, 90];
const SIDEWALK: RGB = [184, 180, 168];
const CURB: RGB = [140, 138, 132];
const LINE_Y: RGB = [226, 196, 72];
const LINE_W: RGB = [236, 236, 230];

/**
 * Road decal. mask bits are view directions: 0:(v-1) 1:(u+1) 2:(v+1) 3:(u-1).
 * rampDir: -1 flat, otherwise the view direction that rises one level.
 */
export function renderRoadTile(mask: number, rampDir: number, res: number): SpriteImage {
  const buf = newGroundBuffer(res);
  const A0 = 0.22, A1 = 0.78; // asphalt band
  const S0 = 0.1, S1 = 0.9; // sidewalk band
  const conn = (d: number) => (mask >> d) & 1;
  const count = conn(0) + conn(1) + conn(2) + conn(3);
  const straightU = mask === 0b1010;
  const straightV = mask === 0b0101;
  const within = (s: number, t: number, lo: number, hi: number) => {
    if (s >= lo && s <= hi && t >= lo && t <= hi) return true;
    if (conn(1) && s >= 0.5 && t >= lo && t <= hi) return true;
    if (conn(3) && s <= 0.5 && t >= lo && t <= hi) return true;
    if (conn(0) && t <= 0.5 && s >= lo && s <= hi) return true;
    if (conn(2) && t >= 0.5 && s >= lo && s <= hi) return true;
    return false;
  };
  const material: Material = (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const r = hash2(ctx.px, ctx.py, 21) * H;
    if (within(s, t, A0, A1)) {
      let col = ASPHALT;
      let k = 1 + (r - 0.5) * 0.1;
      const lw = res >= 1.5 ? 0.014 : 0.02;
      if (straightU && Math.abs(t - 0.5) < lw && (s * 2 + 0.25) % 1 < 0.5) col = LINE_W;
      else if (straightV && Math.abs(s - 0.5) < lw && (t * 2 + 0.25) % 1 < 0.5) col = LINE_W;
      else if (count >= 3 && res >= 1) {
        // Stop lines where arms meet the junction.
        if (conn(1) && Math.abs(s - (A1 + 0.04)) < 0.012 && t > 0.5) col = LINE_W;
        if (conn(3) && Math.abs(s - (A0 - 0.04)) < 0.012 && t < 0.5) col = LINE_W;
        if (conn(0) && Math.abs(t - (A0 - 0.04)) < 0.012 && s > 0.5) col = LINE_W;
        if (conn(2) && Math.abs(t - (A1 + 0.04)) < 0.012 && s < 0.5) col = LINE_W;
      }
      void LINE_Y;
      set(out, col, k);
      return;
    }
    if (within(s, t, S0, S1)) {
      // Curb directly next to asphalt, then sidewalk.
      const nearAsphalt = within(s, t, A0 - 0.025, A1 + 0.025);
      set(out, nearAsphalt ? CURB : SIDEWALK, 1 + (r - 0.5) * 0.06);
      return;
    }
    out.a = 0;
  };
  const z = [0, 0, 0, 0];
  if (rampDir >= 0) {
    // Raised corners on the uphill edge (corner order: T, R, B, L).
    const edges = [[0, 1], [1, 2], [2, 3], [3, 0]][rampDir];
    z[edges[0]] = STEP_Z;
    z[edges[1]] = STEP_Z;
  }
  const pts: Vec3[] = [[0, 0, z[0]], [1, 0, z[1]], [1, 1, z[2]], [0, 1, z[3]]];
  drawFace(buf, { pts, st: [[0, 0], [1, 0], [1, 1], [0, 1]], material, info: { side: 'ground', len: 1, height: 0, seed: 0 }, expand: 1 });
  return finish(buf);
}

// ------------------------------------------------------------- foundations

/**
 * Retaining walls under a building on sloped ground. lowBits: which corners
 * (T,R,B,L) sit one level below the building base. Reference point is the top
 * corner at the BASE height.
 */
export function renderFoundation(lowBits: number, res: number): SpriteImage {
  const buf = newGroundBuffer(res);
  // Place base at z = STEP_Z so lowered corners sit at 0.
  const base = STEP_Z;
  const zc = [0, 1, 2, 3].map((i) => ((lowBits >> i) & 1 ? 0 : base));
  const C: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const mat: Material = (ctx, out) => {
    const r = hash2(ctx.px, ctx.py, 3) * H;
    const course = (ctx.t * 6) % 1 < 0.12;
    set(out, [150, 140, 124], (course ? 0.85 : 1) * (1 + (r - 0.5) * 0.08));
  };
  // Front edges: R->B (normal +u) and B->L (normal +v).
  for (const [a, b] of [[1, 2], [2, 3]]) {
    if (zc[a] === base && zc[b] === base) continue;
    const pa = C[a], pb = C[b];
    const pts: Vec3[] = [[pa[0], pa[1], zc[a]], [pb[0], pb[1], zc[b]], [pb[0], pb[1], base], [pa[0], pa[1], base]];
    drawFace(buf, { pts, st: [[0, zc[a]], [1, zc[b]], [1, base], [0, base]], material: mat, info: { side: 'other', len: 1, height: base, seed: 0 }, twoSided: true });
  }
  // Shift so the reference point is the top corner at base height.
  return { ...finish(buf), oy: buf.oy - base * Z_PX_PER_UNIT * res };
}
