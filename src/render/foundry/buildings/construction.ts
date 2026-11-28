/** Construction sites for growing buildings: dig, frame, then cladding with scaffolding. */
import { Rng } from '../../../shared/rng';
import { solid } from '../materials';
import type { Material } from '../raster';
import { Scene, type SpriteImage, renderScene } from '../scene';
import { FLOOR, truck } from './kit';

const DIRT: Material = (ctx, out) => {
  const r = ((ctx.px * 7919 + ctx.py * 104729) % 97) / 97;
  const k = 0.9 + r * 0.2;
  out.r = 150 * k; out.g = 118 * k; out.b = 80 * k;
};

const FRAME = solid([150, 140, 128], 0.05);
const SLAB = solid([188, 184, 176], 0.05);
const SCAFF: Material = (ctx, out) => {
  const grid = (ctx.s / 1.2) % 1 < 0.18 || (ctx.t / 1.6) % 1 < 0.14;
  if (!grid) { out.a = 0; return; }
  out.r = 196; out.g = 150; out.b = 60;
};

function crane(sc: Scene, x: number, y: number, h: number, jib: number, alongX: boolean): void {
  const mast = solid([230, 190, 40], 0.05);
  sc.box(x - 0.6, y - 0.6, 0, x + 0.6, y + 0.6, h, { wall: mast, top: mast });
  if (alongX) sc.box(x - 2, y - 0.4, h, x + jib, y + 0.4, h + 0.9, { wall: mast, top: mast });
  else sc.box(x - 0.4, y - 2, h, x + 0.4, y + jib, h + 0.9, { wall: mast, top: mast });
  sc.box(x - 1.4, y - 1.4, h + 0.9, x + 1.4, y + 1.4, h + 2, { wall: solid([60, 60, 64]), top: solid([80, 80, 84]) });
}

export function renderConstruction(size: number, stage: number, density: number, k: number, res: number): SpriteImage {
  const sc = new Scene(size, size * 31 + stage * 7 + density);
  const rng = new Rng(size * 1000 + stage * 10 + density);
  const S = sc.S;
  sc.ground(0, 0, S, S, DIRT);
  const m = size === 1 ? 2 : 4;
  const floors = density === 1 ? 2 : density === 2 ? 4 + size : 8 + size * 3;
  const x0 = m, y0 = m, x1 = S - m, y1 = S - m - (size === 1 ? 2 : 3);
  if (stage === 0) {
    // Excavation and survey stakes.
    sc.ground(x0, y0, x1, y1, solid([118, 92, 62], 0.15), 0.03);
    sc.ellipsoid(x1 - 2, S - 2.5, 0, 2, 1.5, 1.2, solid([140, 108, 72], 0.2));
    for (const [px, py] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) sc.box(px - 0.15, py - 0.15, 0, px + 0.15, py + 0.15, 1.2, { wall: solid([220, 90, 40]) });
    if (size > 1) truck(sc, rng, S / 2, S - 2.5, true);
    else sc.box(x0 + 1, S - 3.5, 0, x0 + 3.5, S - 1.5, 1.6, { wall: solid([230, 180, 40]), top: solid([230, 180, 40]) });
    return renderScene(sc, { k, res });
  }
  const builtFloors = stage === 1 ? Math.max(1, Math.ceil(floors * 0.35)) : Math.max(2, Math.ceil(floors * 0.8));
  const top = builtFloors * FLOOR;
  sc.box(x0, y0, 0, x1, y1, 0.6, { wall: SLAB, top: SLAB });
  // Column grid and floor slabs.
  const step = 4;
  for (let x = x0; x <= x1 + 0.01; x += (x1 - x0) / Math.max(1, Math.round((x1 - x0) / step))) {
    for (let y = y0; y <= y1 + 0.01; y += (y1 - y0) / Math.max(1, Math.round((y1 - y0) / step))) {
      sc.box(x - 0.25, y - 0.25, 0, x + 0.25, y + 0.25, top, { wall: FRAME });
    }
  }
  for (let f = 1; f <= builtFloors; f++) sc.box(x0, y0, f * FLOOR - 0.3, x1, y1, f * FLOOR, { wall: SLAB, top: SLAB });
  if (stage >= 2) {
    // Lower floors clad, scaffolding wraps the rest.
    const clad = Math.floor(builtFloors * 0.5) * FLOOR;
    if (clad > 0) sc.box(x0 + 0.1, y0 + 0.1, 0, x1 - 0.1, y1 - 0.1, clad, { wall: solid([196, 186, 172], 0.06) });
    sc.box(x0 - 0.6, y0 - 0.6, clad, x1 + 0.6, y1 + 0.6, top + 1, { wall: SCAFF });
  }
  if (size >= 2 || density >= 2) crane(sc, x1 - 1, y0 + 1.5, top + FLOOR * 3, Math.min(S - x1 + 8, S * 0.6), false);
  return renderScene(sc, { k, res });
}
