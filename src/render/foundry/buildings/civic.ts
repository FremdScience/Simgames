/** Power plants and other civic buildings. */
import type { Rng } from '../../../shared/rng';
import { type RGB, PAL } from '../color';
import {
  brick, concrete, corrugated, gravelRoof, metalRoof, paving, solid, stripes, windows,
} from '../materials';
import type { Material } from '../raster';
import type { Scene } from '../scene';
import type { BuildingGenerator } from './index';
import { FLOOR, lotPaved, parapet, roofClutter, smallTree, standardWindows, truck } from './kit';

const STEEL: RGB = [120, 126, 130];
const DARK: RGB = [70, 72, 76];

/** Smokestack with optional red/white bands. */
function stack(sc: Scene, x: number, y: number, h: number, r: number, banded: boolean, base: RGB = [176, 170, 160]): void {
  const m: Material = banded
    ? (ctx, out) => {
        const band = ctx.t > h * 0.72 && Math.floor((ctx.t - h * 0.72) / 2.4) % 2 === 0;
        const c = band ? [200, 60, 50] : base;
        out.r = c[0]; out.g = c[1]; out.b = c[2];
      }
    : solid(base, 0.06);
  sc.cylinder(x, y, 0, h, r, m, solid([40, 40, 40]));
  sc.cylinder(x, y, h - 0.6, 0.6, r + 0.25, solid([90, 90, 92]));
}

function tank(sc: Scene, x: number, y: number, r: number, h: number, c: RGB = [220, 218, 210]): void {
  sc.cylinder(x, y, 0, h, r, solid(c, 0.04), solid([180, 180, 176]));
  sc.ellipsoid(x, y, h, r * 0.98, r * 0.98, r * 0.25, solid([200, 200, 196], 0.04));
}

/** Hyperboloid-ish cooling tower from stacked cylinders. */
function coolingTower(sc: Scene, x: number, y: number, h: number, r: number): void {
  const m = concrete([196, 192, 184], 6);
  const steps = 7;
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const rr = r * (1 - 0.32 * Math.sin(Math.PI * Math.min(1, t * 1.15)));
    sc.cylinder(x, y, (h / steps) * i, h / steps + 0.05, rr, m, i === steps - 1 ? solid([60, 60, 62]) : undefined);
  }
}

function coal(sc: Scene, rng: Rng): void {
  lotPaved(sc, [130, 128, 122]);
  const wall = brick(rng.pick([[140, 70, 52], [120, 80, 64]] as RGB[]));
  // Boiler/turbine hall.
  sc.box(6, 8, 0, 44, 40, 18, { wall: windows(wall, standardWindows(rng, 4, { floorH: 4.5, winW: 1.4, winH: 2.6, glass: [80, 96, 110] })), top: gravelRoof([96, 94, 90]) });
  sc.box(44, 14, 0, 58, 36, 12, { wall: corrugated([150, 146, 136]), top: metalRoof([110, 112, 114]) });
  parapet(sc, 6, 8, 44, 40, 18, wall);
  roofClutter(sc, rng, 8, 10, 42, 38, 18, 4);
  stack(sc, 14, 24, 54, 2.4, true);
  stack(sc, 26, 24, 54, 2.4, true);
  // Coal piles and conveyor.
  sc.ellipsoid(18, 52, 0, 9, 6, 4.5, solid([36, 36, 38], 0.25));
  sc.ellipsoid(40, 54, 0, 8, 5, 4, solid([40, 40, 42], 0.25));
  sc.box(30, 40, 6, 32, 52, 7, { wall: solid(STEEL), top: solid(STEEL) });
  for (let y = 42; y < 52; y += 4) sc.box(30.6, y, 0, 31.4, y + 0.6, 6, { wall: solid(DARK) });
  truck(sc, rng, 54, 54, false);
}

function oil(sc: Scene, rng: Rng): void {
  lotPaved(sc, [140, 138, 132]);
  sc.box(6, 6, 0, 36, 30, 14, { wall: windows(concrete([186, 182, 172]), standardWindows(rng, 3, { floorH: 4.5 })), top: gravelRoof([110, 108, 104]) });
  parapet(sc, 6, 6, 36, 30, 14, concrete([186, 182, 172]));
  stack(sc, 14, 18, 46, 2, true);
  stack(sc, 26, 18, 46, 2, true);
  for (const [x, y] of [[46, 12], [54, 24], [44, 38], [54, 50], [20, 48], [32, 52]]) tank(sc, x, y, 5, 8, rng.pick([[226, 222, 212], [210, 200, 170]] as RGB[]));
  sc.box(36, 20, 4, 50, 21, 5, { wall: solid([200, 180, 60]), top: solid([200, 180, 60]) });
}

function gas(sc: Scene, rng: Rng): void {
  lotPaved(sc, [150, 148, 142]);
  sc.box(5, 8, 0, 34, 30, 12, { wall: corrugated([180, 186, 192]), top: metalRoof([140, 146, 152]) });
  sc.box(5, 30, 0, 20, 40, 7, { wall: windows(concrete([200, 196, 188]), standardWindows(rng, 2)), top: gravelRoof([120, 118, 114]) });
  stack(sc, 38, 14, 30, 1.6, false, [200, 200, 196]);
  stack(sc, 42, 22, 30, 1.6, false, [200, 200, 196]);
  tank(sc, 38, 38, 5, 6, [230, 230, 226]);
  roofClutter(sc, rng, 7, 10, 32, 28, 12, 3);
  smallTree(sc, rng, 44, 44, 0.8);
}

function nuclear(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, paving([168, 166, 160], 3));
  coolingTower(sc, 16, 16, 34, 11);
  coolingTower(sc, 44, 18, 30, 9);
  // Reactor dome and turbine hall.
  sc.cylinder(18, 44, 0, 14, 9, concrete([220, 218, 212], 4));
  sc.ellipsoid(18, 44, 14, 9, 9, 7, solid([226, 224, 220], 0.03));
  sc.box(32, 36, 0, 58, 58, 13, { wall: windows(stripes([210, 214, 218], [196, 200, 206], 4), standardWindows(rng, 2, { floorH: 5 })), top: metalRoof([150, 156, 162]) });
  void rng;
}

function hydro(sc: Scene, rng: Rng): void {
  const S = sc.S;
  // Small dam/powerhouse with a spillway on the water side (-y faces the water usually).
  sc.ground(0, 0, S, S, paving([150, 148, 140], 2));
  sc.box(1, 2, 0, S - 1, 9, 9, { wall: concrete([180, 176, 166], 3), top: paving([196, 192, 182], 1) });
  sc.box(3, 9, 0, S - 3, 15, 6, { wall: windows(concrete([196, 192, 184]), standardWindows(rng, 1, { floorH: 5, winH: 2 })), top: gravelRoof([110, 108, 104]) });
  for (let x = 3; x < S - 2; x += 3) sc.box(x, 0.4, 0, x + 1.6, 2, 6, { wall: solid([210, 230, 240]), top: solid([230, 240, 245]) });
  sc.box(2, 4, 9, S - 2, 6, 11, { wall: solid([90, 96, 100]), top: solid([90, 96, 100]) });
}

function wind(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, (ctx, out) => { out.r = 108; out.g = 150; out.b = 62; });
  const cx = S / 2, cy = S / 2;
  sc.cylinder(cx, cy, 0, 1, 2.2, concrete([180, 178, 172], 1));
  sc.cone(cx, cy, 0, 28, 1.1, solid([236, 238, 240], 0.03));
  sc.box(cx - 0.9, cy - 2.2, 24.5, cx + 0.9, cy + 1.6, 26.3, { wall: solid([230, 232, 234]), top: solid([240, 240, 242]) });
  // Three blades in the plane facing +y (kept inside the tile).
  const hubY = cy + 1.8, hubZ = 25.4;
  sc.ellipsoid(cx, hubY, hubZ, 0.9, 0.9, 0.9, solid([220, 222, 224]));
  for (let i = 0; i < 3; i++) {
    const a = rng.range(0, 0.3) + (i * Math.PI * 2) / 3;
    const L = 7;
    const ex = Math.cos(a) * L, ez = Math.sin(a) * L;
    const px = -Math.sin(a) * 0.45, pz = Math.cos(a) * 0.45;
    const m = solid([238, 240, 242], 0.02);
    sc.poly([[cx + px, hubY, hubZ + pz], [cx + ex + px * 0.3, hubY, hubZ + ez + pz * 0.3], [cx + ex - px * 0.3, hubY, hubZ + ez - pz * 0.3], [cx - px, hubY, hubZ - pz]], m, 'other', undefined, [0, 1, 0]);
  }
}

function solar(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, (ctx, out) => { const k = (Math.floor(ctx.s / 2) + Math.floor(ctx.t / 2)) % 2 ? 1 : 0.96; out.r = 150 * k; out.g = 160 * k; out.b = 110 * k; });
  const panel: Material = (ctx, out) => {
    const grid = (ctx.s / 1.1) % 1 < 0.1 || (ctx.t / 1.1) % 1 < 0.1;
    const c = grid ? [190, 196, 204] : [40, 64, 110];
    out.r = c[0]; out.g = c[1]; out.b = c[2];
  };
  for (let row = 0; row < 7; row++) {
    const y0 = 3 + row * 6;
    // Tilted panel rows facing +y.
    sc.poly([[3, y0, 2.6], [S - 3, y0, 2.6], [S - 3, y0 + 3.6, 0.9], [3, y0 + 3.6, 0.9]], panel, 'roof', [[0, 0], [S - 6, 0], [S - 6, 4], [0, 4]], [0, 1, 1]);
    for (let x = 4; x < S - 3; x += 6) sc.box(x, y0 + 1.6, 0, x + 0.3, y0 + 1.9, 1.8, { wall: solid(STEEL) });
  }
  sc.box(S - 9, S - 7, 0, S - 2, S - 2, 3.4, { wall: windows(concrete([200, 198, 190]), standardWindows(rng, 1)), top: gravelRoof([120, 118, 114]) });
}

function microwave(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, paving([176, 176, 172], 4));
  // Giant receiving dish on a pedestal.
  sc.cylinder(28, 28, 0, 10, 4, concrete([190, 190, 186], 3));
  sc.ellipsoid(28, 28, 16, 20, 20, 7, (ctx, out) => {
    const ring = Math.floor(Math.hypot(ctx.pos[0] * 16 - 28, ctx.pos[1] * 16 - 28) / 3) % 2;
    const c = ring ? [214, 220, 228] : [196, 204, 214];
    out.r = c[0]; out.g = c[1]; out.b = c[2];
  });
  sc.cylinder(28, 28, 18, 14, 0.6, solid(STEEL));
  sc.ellipsoid(28, 28, 33, 1.8, 1.8, 1.8, solid([240, 80, 60]));
  sc.box(44, 44, 0, 60, 60, 8, { wall: windows(concrete([206, 204, 198]), standardWindows(rng, 2)), top: metalRoof([150, 156, 162]) });
}

function fusion(sc: Scene, rng: Rng): void {
  const S = sc.S;
  sc.ground(0, 0, S, S, paving([190, 194, 200], 4));
  // Torus approximated by a ring of spheres around a central dome.
  const cx = 28, cy = 28;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    sc.ellipsoid(cx + Math.cos(a) * 15, cy + Math.sin(a) * 15, 6, 5, 5, 5, solid([150, 170, 200], 0.04));
  }
  sc.cylinder(cx, cy, 0, 10, 9, solid([200, 210, 226], 0.03));
  sc.ellipsoid(cx, cy, 10, 9, 9, 9, (ctx, out) => {
    const glow = 0.8 + 0.2 * Math.sin(ctx.pos[2] * 40);
    out.r = 120 * glow; out.g = 200 * glow; out.b = 255 * glow;
    out.er = 80; out.eg = 200; out.eb = 255;
  });
  sc.box(46, 4, 0, 60, 24, 10, { wall: windows(solid([220, 224, 230], 0.02), standardWindows(rng, 2, { glass: [60, 120, 160] })), top: metalRoof([170, 176, 184]) });
}

const PLANT_BUILDERS: Record<string, (sc: Scene, rng: Rng) => void> = { coal, oil, gas, nuclear, hydro, wind, solar, microwave, fusion };
const PLANT_SIZES: Record<string, number> = { coal: 4, oil: 4, gas: 3, nuclear: 4, hydro: 1, wind: 1, solar: 3, microwave: 4, fusion: 4 };

export const CIVIC_GENERATORS: BuildingGenerator[] = Object.entries(PLANT_BUILDERS).map(([k, fn]) => ({
  kind: `power-${k}`,
  sizes: [PLANT_SIZES[k]],
  variants: k === 'wind' ? 3 : 1,
  build: (sc, rng) => fn(sc, rng),
}));

void FLOOR; void PAL;
