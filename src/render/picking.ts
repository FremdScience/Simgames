/** Screen/world point -> map tile and nearest corner, accounting for terrain height. */
import { BALANCE } from '../config/balance';
import { HALF_H, HALF_W, STEP_H, viewToCorner, viewToTile } from '../shared/geom';
import { cornerIndex, type MapLayers } from '../shared/terrain';
import type { Rotation } from '../shared/types';

export interface Pick {
  x: number;
  y: number;
  /** Nearest corner in world corner coords. */
  cx: number;
  cy: number;
  /** Surface height (levels) at the pick point. */
  h: number;
}

/** Height (levels) of the terrain surface at fractional view position (u, v). */
export function surfaceHeight(m: MapLayers, u: number, v: number, r: Rotation): number {
  const n = m.n;
  const tu = Math.floor(u), tv = Math.floor(v);
  const fu = u - tu, fv = v - tv;
  const h = (cu: number, cv: number) => {
    const [cx, cy] = viewToCorner(cu, cv, r, n);
    return m.heights[cornerIndex(n, cx, cy)];
  };
  const T = h(tu, tv), R = h(tu + 1, tv), B = h(tu + 1, tv + 1), L = h(tu, tv + 1);
  // Same triangulation as the terrain sprites.
  if (T === B) {
    return fu >= fv ? T + (R - T) * (fu - fv) + (B - R) * fv : T + (L - T) * (fv - fu) + (B - L) * fu;
  }
  return fu + fv <= 1 ? T + (R - T) * fu + (L - T) * fv : B + (L - B) * (1 - fu) + (R - B) * (1 - fv);
}

export function pickTile(m: MapLayers, wx: number, wy: number, r: Rotation): Pick | null {
  const n = m.n;
  const a = wx / HALF_W;
  let best: Pick | null = null;
  // March from high (front) to low (back); the first surface hit is visible.
  const maxH = BALANCE.map.maxHeight;
  for (let h = maxH; h >= 0; h -= 0.25) {
    const b = (wy + h * STEP_H) / HALF_H;
    const u = (a + b) / 2, v = (b - a) / 2;
    if (u < 0 || v < 0 || u >= n || v >= n) continue;
    const sh = Math.max(surfaceHeight(m, u, v, r), m.waterLevel);
    if (sh >= h - 0.01) {
      const tu = Math.floor(u), tv = Math.floor(v);
      const [x, y] = viewToTile(tu, tv, r, n);
      const [cx, cy] = viewToCorner(Math.round(u), Math.round(v), r, n);
      best = { x, y, cx, cy, h: sh };
      break;
    }
  }
  if (best) return best;
  // Fallback: flat projection at height 0 clamped into the map.
  const b = wy / HALF_H;
  const u = Math.max(0, Math.min(n - 1e-3, (a + b) / 2)), v = Math.max(0, Math.min(n - 1e-3, (b - a) / 2));
  const [x, y] = viewToTile(Math.floor(u), Math.floor(v), r, n);
  const [cx, cy] = viewToCorner(Math.round(u), Math.round(v), r, n);
  return { x, y, cx, cy, h: 0 };
}
