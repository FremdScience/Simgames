/**
 * Decides how each tile looks (terrain material, variants, road masks, water shore masks).
 * Pure functions over map layers so the renderer and preview tools agree.
 */
import { BALANCE } from '../config/balance';
import { dirFromView, DIR_DX, DIR_DY, viewToTile } from '../shared/geom';
import { hash2 } from '../shared/rng';
import { type MapLayers, isWaterTile, tileCorners } from '../shared/terrain';
import type { Rotation } from '../shared/types';
import type { TerrainMat } from './foundry/ground';

export function terrainMatFor(m: MapLayers, x: number, y: number): TerrainMat {
  const WL = m.waterLevel;
  const c = tileCorners(m, x, y);
  const lo = Math.min(c[0], c[1], c[2], c[3]);
  if (lo <= WL) {
    // Beaches: sea-level land next to water.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= m.n || ny >= m.n) continue;
        if (isWaterTile(m, nx, ny)) return 'sand';
      }
    }
    return 'shore';
  }
  const rel = (lo - WL) / BALANCE.map.maxHillRange;
  const h = patchNoise(x, y); // smooth, blobby patches
  const fine = hash2(x, y, 5) / 4294967296;
  if (rel > 0.78) return fine < 0.25 ? 'rock' : 'snow';
  if (rel > 0.58) return fine < 0.3 ? 'dry' : 'rock';
  if (rel > 0.4) return h < 0.45 ? 'dry' : fine < 0.12 ? 'rock' : 'grass';
  if (h < 0.3) return 'lush';
  return h > 0.7 ? 'dry' : 'grass';
}

/** Smooth value noise in [0,1) with ~7-tile features, for natural-looking grass patches. */
export function patchNoise(x: number, y: number): number {
  const oct = (sx: number, sy: number, cell: number, seed: number) => {
    const fx = sx / cell, fy = sy / cell;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const sm = (t: number) => t * t * (3 - 2 * t);
    const a = hash2(ix, iy, seed) / 4294967296, b = hash2(ix + 1, iy, seed) / 4294967296;
    const c = hash2(ix, iy + 1, seed) / 4294967296, d = hash2(ix + 1, iy + 1, seed) / 4294967296;
    const u = sm(tx), v = sm(ty);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  return oct(x, y, 9, 17) * 0.7 + oct(x, y, 3.5, 23) * 0.3;
}

export function terrainVariant(x: number, y: number): number {
  return hash2(x, y, 99) % 3;
}

/** Slope bits in VIEW space (bit0 top, bit1 right, bit2 bottom, bit3 left) and min height. */
export function viewSlope(m: MapLayers, x: number, y: number, r: Rotation): { bits: number; min: number } {
  const c = tileCorners(m, x, y); // world order c0 (x,y), c1 (x+1,y), c2 (x+1,y+1), c3 (x,y+1)
  const lo = Math.min(c[0], c[1], c[2], c[3]);
  // The view-top corner is world corner index (4 - r) & 3, then clockwise.
  let bits = 0;
  for (let k = 0; k < 4; k++) {
    const wc = (k - r + 4) & 3;
    if (c[wc] > lo) bits |= 1 << k;
  }
  return { bits, min: lo };
}

/** Road connection mask in view space. Ramps only connect along their slope axis. */
export function roadViewMask(m: MapLayers, x: number, y: number, r: Rotation): number {
  const n = m.n;
  let mask = 0;
  for (let vd = 0; vd < 4; vd++) {
    const d = dirFromView(vd, r);
    const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
    if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
    // Neighboring tiles share an edge, so their road surfaces always meet.
    if (m.transport[ny * n + nx] !== 0) mask |= 1 << vd;
  }
  return mask;
}

/** Connection mask in view space for any network layer (rail, highway, pipes...). */
export function layerViewMask(layer: Uint8Array, m: MapLayers, x: number, y: number, r: Rotation): number {
  const n = m.n;
  let mask = 0;
  for (let vd = 0; vd < 4; vd++) {
    const d = dirFromView(vd, r);
    const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
    if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
    if (layer[ny * n + nx] !== 0) mask |= 1 << vd;
  }
  return mask;
}

/** For a ramp road tile: the view direction that goes uphill, or -1 if flat. */
export function roadRampDir(m: MapLayers, x: number, y: number, r: Rotation): number {
  const { bits } = viewSlope(m, x, y, r);
  // Two adjacent raised corners: T+R -> dir 0, R+B -> 1, B+L -> 2, L+T -> 3.
  switch (bits) {
    case 0b0011: return 0;
    case 0b0110: return 1;
    case 0b1100: return 2;
    case 0b1001: return 3;
    default: return -1;
  }
}

/** Which view corners (bit0 T, bit1 R, bit2 B, bit3 L) lie below sea level. */
export function viewLowMask(m: MapLayers, x: number, y: number, r: Rotation): number {
  const c = tileCorners(m, x, y);
  let bits = 0;
  for (let k = 0; k < 4; k++) if (c[(k - r + 4) & 3] < m.waterLevel) bits |= 1 << k;
  return bits;
}

/** A water tile with a single low corner shows land on the other half. */
export function isHalfWater(lowMask: number): boolean {
  return lowMask === 1 || lowMask === 2 || lowMask === 4 || lowMask === 8;
}

/**
 * Edges (view dirs) where foam should be suppressed: the neighbor across is a
 * full water tile, so the water is continuous even if the edge sits at sea level.
 */
export function waterNoFoamMask(m: MapLayers, x: number, y: number, r: Rotation): number {
  const n = m.n;
  let mask = 0;
  for (let vd = 0; vd < 4; vd++) {
    const d = dirFromView(vd, r);
    const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
    if (nx < 0 || ny < 0 || nx >= n || ny >= n) { mask |= 1 << vd; continue; }
    if (isWaterTile(m, nx, ny) && !isHalfWater(viewLowMask(m, nx, ny, 0))) mask |= 1 << vd;
  }
  return mask;
}

/** Shore mask in view space: which view-edge neighbors are land. */
export function waterShoreMask(m: MapLayers, x: number, y: number, r: Rotation): number {
  const n = m.n;
  let mask = 0;
  for (let vd = 0; vd < 4; vd++) {
    const d = dirFromView(vd, r);
    const nx = x + DIR_DX[d], ny = y + DIR_DY[d];
    if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
    if (!isWaterTile(m, nx, ny)) mask |= 1 << vd;
  }
  return mask;
}

export function waterDepth(m: MapLayers, x: number, y: number): number {
  const c = tileCorners(m, x, y);
  return m.waterLevel - (c[0] + c[1] + c[2] + c[3]) / 4;
}

/** Iterate view tiles back-to-front (by u+v). */
export function* backToFront(n: number, r: Rotation): Generator<[number, number, number, number]> {
  for (let sum = 0; sum <= 2 * (n - 1); sum++) {
    const u0 = Math.max(0, sum - (n - 1));
    const u1 = Math.min(n - 1, sum);
    for (let u = u0; u <= u1; u++) {
      const v = sum - u;
      const [x, y] = viewToTile(u, v, r, n);
      yield [u, v, x, y];
    }
  }
}
