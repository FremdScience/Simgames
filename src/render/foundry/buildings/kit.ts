/**
 * Reusable building parts for generators. All coordinates in meters, footprint-local,
 * front of the lot is the +y edge (y = S).
 */
import { Rng } from '../../../shared/rng';
import { type RGB, PAL, jitter, mix } from '../color';
import {
  type WindowSpec, concrete, corrugated, gravelRoof, lawn, metalRoof, paving, solid, windows,
} from '../materials';
import type { Material } from '../raster';
import type { Scene } from '../scene';
import { addTree } from '../trees';

export const FLOOR = 3.3;

export function lotGrass(sc: Scene, rng: Rng, c?: RGB): void {
  const g = c ?? jitter(PAL.grass, 0.12, rng.next());
  sc.ground(0, 0, sc.S, sc.S, lawn(g));
}

export function lotPaved(sc: Scene, c: RGB = PAL.pavement): void {
  sc.ground(0, 0, sc.S, sc.S, paving(c, 1.5));
}

/** Low fence/hedge along the lot edges except the front. */
export function fence(sc: Scene, rng: Rng, hedge = rng.chance(0.5)): void {
  const S = sc.S;
  const h = hedge ? 1.1 : 1.0;
  const m: Material = hedge ? solid([62, 104, 46], 0.2) : solid(rng.pick([[230, 226, 214], [150, 120, 90], [120, 120, 120]] as RGB[]), 0.05);
  const t = hedge ? 0.6 : 0.12;
  const top = hedge ? solid([72, 118, 52], 0.25) : m;
  sc.box(0.2, 0.2, 0, S - 0.2, 0.2 + t, h, { wall: m, top });
  sc.box(0.2, 0.2, 0, 0.2 + t, S - 0.6, h, { wall: m, top });
  sc.box(S - 0.2 - t, 0.2, 0, S - 0.2, S - 0.6, h, { wall: m, top });
}

/** A small parked car (x,y = center), oriented along x if alongX. */
export function car(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean): void {
  const c = rng.pick(PAL.car);
  const L = 4.2, W = 1.8;
  const hx = alongX ? L / 2 : W / 2, hy = alongX ? W / 2 : L / 2;
  const body = solid(c, 0.04);
  sc.box(x - hx, y - hy, 0.25, x + hx, y + hy, 1.0, { wall: body, top: body });
  const cab = solid(mix(c, [40, 50, 60], 0.55), 0.04);
  const cx = alongX ? hx * 0.5 : hx, cy = alongX ? hy : hy * 0.5;
  sc.box(x - cx, y - cy, 1.0, x + cx, y + cy, 1.45, { wall: cab, top: solid(c) });
}

export function truck(sc: Scene, rng: Rng, x: number, y: number, alongX: boolean): void {
  const L = 9, W = 2.4;
  const hx = alongX ? L / 2 : W / 2, hy = alongX ? W / 2 : L / 2;
  const box = solid(rng.pick([[230, 230, 228], [200, 60, 50], [60, 90, 150], [240, 200, 60]] as RGB[]), 0.03);
  if (alongX) {
    sc.box(x - hx, y - hy, 0.4, x + hx - 2.2, y + hy, 3.6, { wall: box, top: box });
    sc.box(x + hx - 2.1, y - hy, 0.4, x + hx, y + hy, 2.6, { wall: solid([60, 70, 80]), top: solid([90, 100, 110]) });
  } else {
    sc.box(x - hx, y - hy + 2.2, 0.4, x + hx, y + hy, 3.6, { wall: box, top: box });
    sc.box(x - hx, y - hy, 0.4, x + hx, y - hy + 2.1, 2.6, { wall: solid([60, 70, 80]), top: solid([90, 100, 110]) });
  }
}

/** Rooftop mechanical clutter on a flat roof rectangle at height z. */
export function roofClutter(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, amount = 3): void {
  const unit = solid([170, 172, 170], 0.05);
  const unitTop = solid([150, 152, 150], 0.08);
  for (let i = 0; i < amount; i++) {
    const w = rng.range(1.2, 2.6), d = rng.range(1.2, 2.2), h = rng.range(0.8, 1.6);
    const x = rng.range(x0 + 0.8, Math.max(x0 + 0.9, x1 - w - 0.8));
    const y = rng.range(y0 + 0.8, Math.max(y0 + 0.9, y1 - d - 0.8));
    sc.box(x, y, z, x + w, y + d, z + h, { wall: unit, top: unitTop });
  }
}

/** Parapet ring on a flat roof. */
export function parapet(sc: Scene, x0: number, y0: number, x1: number, y1: number, z: number, m: Material, h = 0.7, t = 0.3): void {
  const top = solid([200, 196, 188], 0.04);
  sc.box(x0, y0, z, x1, y0 + t, z + h, { wall: m, top });
  sc.box(x0, y1 - t, z, x1, y1, z + h, { wall: m, top });
  sc.box(x0, y0 + t, z, x0 + t, y1 - t, z + h, { wall: m, top });
  sc.box(x1 - t, y0 + t, z, x1, y1 - t, z + h, { wall: m, top });
}

export function flatRoofTop(sc: Scene, rng: Rng, x0: number, y0: number, x1: number, y1: number, z: number, wallMat: Material): void {
  sc.flat(x0, y0, x1, y1, z, gravelRoof(rng.pick(PAL.flatRoof)), 'roof');
  parapet(sc, x0, y0, x1, y1, z, wallMat);
}

/** Water tank on legs (classic city rooftop). */
export function waterTank(sc: Scene, x: number, y: number, z: number): void {
  const wood = solid([128, 96, 66], 0.12);
  const leg = solid([70, 70, 72]);
  for (const [dx, dy] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) sc.box(x + dx - 0.12, y + dy - 0.12, z, x + dx + 0.12, y + dy + 0.12, z + 2, { wall: leg });
  sc.cylinder(x, y, z + 2, 2.4, 1.3, wood, solid([90, 70, 50]));
  sc.cone(x, y, z + 4.4, 0.7, 1.4, solid([80, 64, 48]));
}

export function smallTree(sc: Scene, rng: Rng, x: number, y: number, k = 0.75): void {
  addTree(sc, rng, x, y, rng.chance(0.2), k);
}

export function standardWindows(rng: Rng, floors: number, opts: Partial<WindowSpec> = {}): WindowSpec {
  return {
    floorH: FLOOR,
    floors,
    bay: rng.pick([2.5, 2.75, 3]),
    winW: rng.pick([1.1, 1.25, 1.4]),
    winH: rng.pick([1.4, 1.6, 1.8]),
    sill: 0.9,
    glass: rng.pick(PAL.glassDay),
    frame: rng.pick(PAL.trim),
    lit: rng.range(0.25, 0.6),
    ...opts,
  };
}

export { concrete, corrugated, metalRoof, windows, paving };
