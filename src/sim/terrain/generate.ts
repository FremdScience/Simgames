/**
 * Procedural terrain generation. Pure function of (size, params), so the new-game
 * screen can preview exactly the map the game will create.
 */
import { BALANCE } from '../../config/balance';
import { Perlin, clamp, lerp, smoothstep } from '../../shared/noise';
import { Rng } from '../../shared/rng';
import type { TerrainParams } from '../../shared/types';

export interface GeneratedTerrain {
  heights: Uint8Array; // (n+1)^2
  trees: Uint8Array; // n^2, density 0..4
}

export const MAX_TREE_DENSITY = 4;

export function generateTerrain(n: number, params: TerrainParams): GeneratedTerrain {
  const W = n + 1;
  const WL = BALANCE.map.waterLevel;
  const heights = new Uint8Array(W * W);
  const trees = new Uint8Array(n * n);

  if (params.mode === 'flat') {
    heights.fill(WL + 2);
    return { heights, trees };
  }

  const rng = new Rng(params.seed >>> 0);
  const base = new Perlin(rng);
  const warp = new Perlin(rng);
  const mount = new Perlin(rng);
  const treeNoise = new Perlin(rng);

  const hills = clamp(params.hills, 0, 1);
  const water = clamp(params.water, 0, 1);
  const scale = 3.2 / 128; // features per tile independent of map size -> bigger maps have more features
  const coastSide = rng.int(0, 3);
  const hasCoast = water > 0.12 && rng.chance(0.7);
  const coastDepth = lerp(0.18, 0.45, water);

  const e = new Float32Array(W * W);
  let emin = Infinity;
  let emax = -Infinity;
  for (let cy = 0; cy < W; cy++) {
    for (let cx = 0; cx < W; cx++) {
      const x = cx * scale;
      const y = cy * scale;
      const wx = x + warp.fbm(x * 0.8, y * 0.8, 3) * 0.9;
      const wy = y + warp.fbm(x * 0.8 + 50, y * 0.8 + 50, 3) * 0.9;
      let v = base.fbm(wx, wy, 6, 2, 0.5);
      const ridge = mount.ridged(wx * 0.7, wy * 0.7, 5);
      v += (ridge - 0.45) * lerp(0.1, 0.9, hills) * smoothstep(-0.2, 0.4, v);
      if (hasCoast) {
        const t = coastSide === 0 ? cy / n : coastSide === 1 ? 1 - cx / n : coastSide === 2 ? 1 - cy / n : cx / n;
        v -= (1 - smoothstep(0, coastDepth, t)) * 1.2;
      }
      e[cy * W + cx] = v;
      if (v < emin) emin = v;
      if (v > emax) emax = v;
    }
  }

  // Normalize and pick the sea threshold so the requested share of the map is water.
  const span = emax - emin || 1;
  for (let i = 0; i < e.length; i++) e[i] = clamp((e[i] - emin) / span, 0, 1); // clamp: float32 rounding
  const waterFraction = water * 0.5;
  let threshold = -1;
  if (waterFraction > 0.005) {
    const sorted = Float32Array.from(e).sort();
    threshold = sorted[Math.floor(waterFraction * (sorted.length - 1))];
  }

  const hillRange = lerp(BALANCE.map.minHillRange, BALANCE.map.maxHillRange, hills);
  const maxH = BALANCE.map.maxHeight;
  for (let i = 0; i < e.length; i++) {
    const v = e[i];
    let h: number;
    if (v < threshold) {
      const depth = (threshold - v) / Math.max(threshold, 1e-6);
      h = WL - 1 - Math.floor(depth * 7);
    } else {
      const t = clamp(threshold < 0 ? v : (v - threshold) / (1 - threshold), 0, 1);
      // Flat-ish lowlands, steeper highlands.
      h = WL + Math.floor(Math.pow(t, 1.6) * hillRange) + (threshold < 0 ? 1 : 0);
    }
    heights[i] = clamp(h, 0, maxH);
  }

  // Rivers: a meandering channel from one edge to the opposite edge.
  if (water > 0.25 && rng.chance(0.55 + water * 0.3)) carveRiver(n, heights, rng, WL);

  enforceSlopeInvariant(n, heights);

  // Trees: forests from noise, thinner at high altitude and none on beaches.
  const treeAmount = clamp(params.trees, 0, 1);
  if (treeAmount > 0) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * W + x;
        const hmin = Math.min(heights[i], heights[i + 1], heights[i + W], heights[i + W + 1]);
        if (hmin <= WL) continue; // water or beach
        const f = treeNoise.fbm(x * 0.06, y * 0.06, 4) * 0.5 + 0.5;
        const alt = (hmin - WL) / Math.max(1, hillRange);
        const altFactor = alt > 0.85 ? 0.3 : 1;
        const d = (f - (1 - treeAmount) * 0.7 - 0.12) * 10 * altFactor;
        let density = Math.floor(clamp(d, 0, MAX_TREE_DENSITY));
        if (density === 0 && rng.chance(treeAmount * 0.03)) density = 1; // scattered lone trees
        trees[y * n + x] = density;
      }
    }
  }

  return { heights, trees };
}

function carveRiver(n: number, heights: Uint8Array, rng: Rng, WL: number): void {
  const W = n + 1;
  const vertical = rng.chance(0.5);
  let pos = rng.range(n * 0.25, n * 0.75);
  let dir = 0;
  const width = rng.int(2, 4);
  for (let t = 0; t <= n; t++) {
    dir += rng.range(-0.15, 0.15);
    dir = clamp(dir, -0.8, 0.8);
    pos = clamp(pos + dir, width + 2, n - width - 2);
    if (pos <= width + 2 || pos >= n - width - 2) dir *= -0.5;
    for (let k = -width; k <= width; k++) {
      const a = Math.round(pos + k);
      const cx = vertical ? a : t;
      const cy = vertical ? t : a;
      if (cx < 0 || cy < 0 || cx > n || cy > n) continue;
      const i = cy * W + cx;
      const depth = Math.abs(k) < width - 1 ? 2 : 1;
      heights[i] = Math.min(heights[i], WL - depth);
    }
  }
}

/**
 * Make every pair of touching corners differ by at most 1 by lowering peaks.
 * This is an exact chessboard distance transform (two raster passes).
 */
export function enforceSlopeInvariant(n: number, h: Uint8Array): void {
  const W = n + 1;
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let v = h[i];
      if (x > 0) v = Math.min(v, h[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, h[i - W] + 1);
        if (x > 0) v = Math.min(v, h[i - W - 1] + 1);
        if (x < W - 1) v = Math.min(v, h[i - W + 1] + 1);
      }
      h[i] = v;
    }
  }
  for (let y = W - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let v = h[i];
      if (x < W - 1) v = Math.min(v, h[i + 1] + 1);
      if (y < W - 1) {
        v = Math.min(v, h[i + W] + 1);
        if (x < W - 1) v = Math.min(v, h[i + W + 1] + 1);
        if (x > 0) v = Math.min(v, h[i + W - 1] + 1);
      }
      h[i] = v;
    }
  }
}
