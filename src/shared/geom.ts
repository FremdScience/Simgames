import type { Rotation } from './types';

/** World-space size of one tile at 100% zoom (screen pixels). */
export const TILE_W = 64;
export const TILE_H = 32;
export const HALF_W = 32;
export const HALF_H = 16;
/** Screen pixels per terrain height level at 100% zoom. */
export const STEP_H = 8;
/** Meters per tile side (used by the building foundry). */
export const METERS_PER_TILE = 16;
/** Screen pixels per tile-unit of vertical height (true 2:1 dimetric). */
export const Z_PX_PER_UNIT = 39.19;
/** Meters per terrain height step. */
export const METERS_PER_STEP = (STEP_H / Z_PX_PER_UNIT) * METERS_PER_TILE;

/** World direction deltas: 0:-y 1:+x 2:+y 3:-x */
export const DIR_DX = [0, 1, 0, -1] as const;
export const DIR_DY = [-1, 0, 1, 0] as const;

/** Tile (x,y) in world -> view coordinates for rotation r on an n x n grid. */
export function tileToView(x: number, y: number, r: Rotation, n: number): [number, number] {
  switch (r) {
    case 0: return [x, y];
    case 1: return [n - 1 - y, x];
    case 2: return [n - 1 - x, n - 1 - y];
    default: return [y, n - 1 - x];
  }
}

export function viewToTile(u: number, v: number, r: Rotation, n: number): [number, number] {
  switch (r) {
    case 0: return [u, v];
    case 1: return [v, n - 1 - u];
    case 2: return [n - 1 - u, n - 1 - v];
    default: return [n - 1 - v, u];
  }
}

/** Corner coordinates (0..n inclusive) world -> view. */
export function cornerToView(cx: number, cy: number, r: Rotation, n: number): [number, number] {
  return tileToView(cx, cy, r, n + 1);
}

export function viewToCorner(cu: number, cv: number, r: Rotation, n: number): [number, number] {
  return viewToTile(cu, cv, r, n + 1);
}

/** Rotate a world direction (0..3) into view direction for rotation r. */
export function dirToView(d: number, r: Rotation): number {
  return (d + r) & 3;
}

export function dirFromView(vd: number, r: Rotation): number {
  return (vd - r + 4) & 3;
}

/** Screen position (100% zoom) of a view-space corner at height level h. */
export function isoX(u: number, v: number): number {
  return (u - v) * HALF_W;
}

export function isoY(u: number, v: number, h: number): number {
  return (u + v) * HALF_H - h * STEP_H;
}
