/**
 * Scene builder for building/tree models. Generators describe geometry in meters
 * in a footprint-local frame (x, y in [0, size*16], z up, the front faces +y).
 * The scene rotates the model into view space and renders it through raster.ts.
 */
import { METERS_PER_TILE } from '../../shared/geom';
import {
  type FaceInfo, type Implicit, type Material, PixelBuffer, type RasterFace, type Vec3,
  cross, drawFace, drawImplicit, normalize, outline, premultiply, sub,
} from './raster';

const M = METERS_PER_TILE;

export interface SpriteImage {
  w: number;
  h: number;
  /** Pixel position of the footprint's view-top corner at base height. */
  ox: number;
  oy: number;
  res: number;
  /** Premultiplied RGBA. */
  pixels: Uint8ClampedArray;
  lights?: Uint8ClampedArray;
}

interface SceneFace { pts: Vec3[]; st: [number, number][]; material: Material; info: FaceInfo; twoSided?: boolean }

export type BoxMats = {
  /** Default wall material. */
  wall: Material;
  /** Optional per-side overrides; 'front' is +y. */
  front?: Material;
  back?: Material;
  left?: Material; // -x
  right?: Material; // +x
  top?: Material;
};

export class Scene {
  faces: SceneFace[] = [];
  prims: Implicit[] = [];
  constructor(public sizeTiles: number, public seed = 0) {}

  get S(): number {
    return this.sizeTiles * M;
  }

  info(side: FaceInfo['side'], len = 0, height = 0): FaceInfo {
    return { side, len, height, seed: this.seed };
  }

  /** A vertical wall from a to b (meters), bottom z0 to top z1; `out` is a point direction outward. */
  wall(ax: number, ay: number, bx: number, by: number, z0: number, z1: number, outX: number, outY: number, m: Material, side: FaceInfo['side'] = 'side'): void {
    // Ensure (b-a) x up points outward; otherwise swap ends.
    const dx = bx - ax, dy = by - ay;
    // normal of (dx,dy,0) x (0,0,1) = (dy, -dx, 0)
    if (dy * outX - dx * outY < 0) { [ax, bx] = [bx, ax]; [ay, by] = [by, ay]; }
    const len = Math.hypot(bx - ax, by - ay);
    this.faces.push({
      pts: [[ax, ay, z0], [bx, by, z0], [bx, by, z1], [ax, ay, z1]],
      st: [[0, z0], [len, z0], [len, z1], [0, z1]],
      material: m,
      info: this.info(side, len, z1),
    });
  }

  /** Axis-aligned box. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mats: BoxMats): void {
    const w = mats.wall;
    this.wall(x0, y1, x1, y1, z0, z1, 0, 1, mats.front ?? w, 'front');
    this.wall(x0, y0, x1, y0, z0, z1, 0, -1, mats.back ?? w, 'back');
    this.wall(x0, y0, x0, y1, z0, z1, -1, 0, mats.left ?? w, 'side');
    this.wall(x1, y0, x1, y1, z0, z1, 1, 0, mats.right ?? w, 'side');
    if (mats.top) this.flat(x0, y0, x1, y1, z1, mats.top, 'roof');
  }

  /** Horizontal rectangle at height z (facing up). */
  flat(x0: number, y0: number, x1: number, y1: number, z: number, m: Material, side: FaceInfo['side'] = 'roof'): void {
    this.faces.push({
      pts: [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]],
      st: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
      material: m,
      info: this.info(side, x1 - x0, y1 - y0),
    });
  }

  /** Arbitrary planar polygon; st defaults to (x, y) of each point. Auto-orients to face upward/outward of `out`. */
  poly(pts: Vec3[], m: Material, side: FaceInfo['side'] = 'roof', st?: [number, number][], out?: Vec3): void {
    let p = pts;
    let s = st ?? pts.map((q) => [q[0], q[1]] as [number, number]);
    const n = cross(sub(p[1], p[0]), sub(p[p.length - 1], p[0]));
    const o = out ?? [0, 0, 1];
    if (n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0) { p = [...p].reverse(); s = [...s].reverse(); }
    this.faces.push({ pts: p, st: s, material: m, info: this.info(side) });
  }

  /** Gable roof over rectangle; ridge runs along x if ridgeX, else along y. */
  gable(x0: number, y0: number, x1: number, y1: number, z: number, h: number, ridgeX: boolean, roof: Material, gableWall: Material, overhang = 0.4): void {
    const o = overhang;
    if (ridgeX) {
      const ym = (y0 + y1) / 2;
      const zr = z + h;
      const slopeLen = Math.hypot(ym - y0 + o, h);
      this.poly([[x0 - o, y0 - o, z - 0.15], [x1 + o, y0 - o, z - 0.15], [x1 + o, ym, zr], [x0 - o, ym, zr]], roof, 'roof',
        [[0, 0], [x1 - x0 + 2 * o, 0], [x1 - x0 + 2 * o, slopeLen], [0, slopeLen]], [0, -1, 1]);
      this.poly([[x0 - o, y1 + o, z - 0.15], [x1 + o, y1 + o, z - 0.15], [x1 + o, ym, zr], [x0 - o, ym, zr]], roof, 'roof',
        [[0, 0], [x1 - x0 + 2 * o, 0], [x1 - x0 + 2 * o, slopeLen], [0, slopeLen]], [0, 1, 1]);
      this.poly([[x0, y0, z], [x0, y1, z], [x0, ym, zr]], gableWall, 'side', [[0, z], [y1 - y0, z], [(y1 - y0) / 2, zr]], [-1, 0, 0]);
      this.poly([[x1, y0, z], [x1, y1, z], [x1, ym, zr]], gableWall, 'side', [[0, z], [y1 - y0, z], [(y1 - y0) / 2, zr]], [1, 0, 0]);
    } else {
      const xm = (x0 + x1) / 2;
      const zr = z + h;
      const slopeLen = Math.hypot(xm - x0 + o, h);
      this.poly([[x0 - o, y0 - o, z - 0.15], [x0 - o, y1 + o, z - 0.15], [xm, y1 + o, zr], [xm, y0 - o, zr]], roof, 'roof',
        [[0, 0], [y1 - y0 + 2 * o, 0], [y1 - y0 + 2 * o, slopeLen], [0, slopeLen]], [-1, 0, 1]);
      this.poly([[x1 + o, y0 - o, z - 0.15], [x1 + o, y1 + o, z - 0.15], [xm, y1 + o, zr], [xm, y0 - o, zr]], roof, 'roof',
        [[0, 0], [y1 - y0 + 2 * o, 0], [y1 - y0 + 2 * o, slopeLen], [0, slopeLen]], [1, 0, 1]);
      this.poly([[x0, y0, z], [x1, y0, z], [xm, y0, zr]], gableWall, 'side', [[0, z], [x1 - x0, z], [(x1 - x0) / 2, zr]], [0, -1, 0]);
      this.poly([[x0, y1, z], [x1, y1, z], [xm, y1, zr]], gableWall, 'front', [[0, z], [x1 - x0, z], [(x1 - x0) / 2, zr]], [0, 1, 0]);
    }
  }

  /** Hip roof: four slopes meeting at a ridge (or a point for square plans). */
  hip(x0: number, y0: number, x1: number, y1: number, z: number, h: number, roof: Material, overhang = 0.4): void {
    const o = overhang;
    const ax0 = x0 - o, ay0 = y0 - o, ax1 = x1 + o, ay1 = y1 + o;
    const w = ax1 - ax0, d = ay1 - ay0;
    const zr = z + h;
    const zb = z - 0.15;
    if (w >= d) {
      const inset = d / 2;
      const rx0 = ax0 + inset, rx1 = ax1 - inset, ym = (ay0 + ay1) / 2;
      const sl = Math.hypot(inset, h);
      this.poly([[ax0, ay0, zb], [ax1, ay0, zb], [rx1, ym, zr], [rx0, ym, zr]], roof, 'roof', [[0, 0], [w, 0], [w - inset, sl], [inset, sl]], [0, -1, 1]);
      this.poly([[ax0, ay1, zb], [ax1, ay1, zb], [rx1, ym, zr], [rx0, ym, zr]], roof, 'roof', [[0, 0], [w, 0], [w - inset, sl], [inset, sl]], [0, 1, 1]);
      this.poly([[ax0, ay0, zb], [ax0, ay1, zb], [rx0, ym, zr]], roof, 'roof', [[0, 0], [d, 0], [d / 2, sl]], [-1, 0, 1]);
      this.poly([[ax1, ay0, zb], [ax1, ay1, zb], [rx1, ym, zr]], roof, 'roof', [[0, 0], [d, 0], [d / 2, sl]], [1, 0, 1]);
    } else {
      const inset = w / 2;
      const ry0 = ay0 + inset, ry1 = ay1 - inset, xm = (ax0 + ax1) / 2;
      const sl = Math.hypot(inset, h);
      this.poly([[ax0, ay0, zb], [ax0, ay1, zb], [xm, ry1, zr], [xm, ry0, zr]], roof, 'roof', [[0, 0], [d, 0], [d - inset, sl], [inset, sl]], [-1, 0, 1]);
      this.poly([[ax1, ay0, zb], [ax1, ay1, zb], [xm, ry1, zr], [xm, ry0, zr]], roof, 'roof', [[0, 0], [d, 0], [d - inset, sl], [inset, sl]], [1, 0, 1]);
      this.poly([[ax0, ay0, zb], [ax1, ay0, zb], [xm, ry0, zr]], roof, 'roof', [[0, 0], [w, 0], [w / 2, sl]], [0, -1, 1]);
      this.poly([[ax0, ay1, zb], [ax1, ay1, zb], [xm, ry1, zr]], roof, 'roof', [[0, 0], [w, 0], [w / 2, sl]], [0, 1, 1]);
    }
  }

  /** Shed (single-slope) roof rising toward -y. */
  shed(x0: number, y0: number, x1: number, y1: number, z: number, h: number, roof: Material, sideWall: Material): void {
    this.poly([[x0, y1, z], [x1, y1, z], [x1, y0, z + h], [x0, y0, z + h]], roof, 'roof',
      [[0, 0], [x1 - x0, 0], [x1 - x0, Math.hypot(y1 - y0, h)], [0, Math.hypot(y1 - y0, h)]], [0, 1, 1]);
    this.wall(x0, y0, x1, y0, z, z + h, 0, -1, sideWall, 'back');
    this.poly([[x0, y0, z], [x0, y1, z], [x0, y0, z + h]], sideWall, 'side', [[0, z], [y1 - y0, z], [0, z + h]], [-1, 0, 0]);
    this.poly([[x1, y0, z], [x1, y1, z], [x1, y0, z + h]], sideWall, 'side', [[0, z], [y1 - y0, z], [0, z + h]], [1, 0, 0]);
  }

  cylinder(cx: number, cy: number, z0: number, h: number, r: number, m: Material, cap?: Material): void {
    this.prims.push({ kind: 'cylinder', c: [cx, cy, z0], r, h, material: m, capMaterial: cap, info: this.info('other', r, h) });
  }

  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, m: Material): void {
    this.prims.push({ kind: 'ellipsoid', c: [cx, cy, cz], r: [rx, ry, rz], material: m, info: this.info('other', rx, rz) });
  }

  cone(cx: number, cy: number, z0: number, h: number, r: number, m: Material): void {
    this.prims.push({ kind: 'cone', c: [cx, cy, z0], r, h, material: m, info: this.info('other', r, h) });
  }

  /** Ground-level lot surface. */
  ground(x0: number, y0: number, x1: number, y1: number, m: Material, z = 0): void {
    this.flat(x0, y0, x1, y1, z, m, 'ground');
  }

  /** Max height of the model in meters. */
  maxZ(): number {
    let z = 0;
    for (const f of this.faces) for (const p of f.pts) z = Math.max(z, p[2]);
    for (const p of this.prims) {
      if (p.kind === 'ellipsoid') z = Math.max(z, p.c[2] + p.r[2]);
      else z = Math.max(z, p.c[2] + p.h);
    }
    return z;
  }
}

/** Rotate a local-frame point by k quarter turns inside a square of side S (meters). */
function rot(x: number, y: number, k: number, S: number): [number, number] {
  switch (k & 3) {
    case 0: return [x, y];
    case 1: return [S - y, x];
    case 2: return [S - x, S - y];
    default: return [y, S - x];
  }
}

export interface RenderOpts {
  /** Quarter turns from model frame to view frame. */
  k: number;
  res: number;
  lights?: boolean;
  outline?: boolean;
  /** Extra transparent margin in pixels. */
  margin?: number;
}

/** Render a scene to a sprite image (footprint size x size tiles). */
export function renderScene(scene: Scene, opts: RenderOpts): SpriteImage {
  const S = scene.S;
  const n = scene.sizeTiles;
  const res = opts.res;
  const margin = opts.margin ?? 2;
  const zMax = scene.maxZ() / M; // tile units
  const w = Math.ceil(n * 64 * res);
  const top = Math.ceil(zMax * 39.19 * res) + margin;
  const h = Math.ceil(n * 32 * res) + top + margin;
  const buf = new PixelBuffer(w, h, res, n * 32 * res, top, !!opts.lights);
  const toView = (p: Vec3): Vec3 => {
    const [x, y] = rot(p[0], p[1], opts.k, S);
    return [x / M, y / M, p[2] / M];
  };
  for (const f of scene.faces) {
    const rf: RasterFace = { pts: f.pts.map(toView), st: f.st, material: f.material, info: f.info, twoSided: f.twoSided };
    drawFace(buf, rf);
  }
  for (const p of scene.prims) {
    const [x, y] = rot(p.c[0], p.c[1], opts.k, S);
    const c: Vec3 = [x / M, y / M, p.c[2] / M];
    if (p.kind === 'ellipsoid') {
      const swap = (opts.k & 1) === 1;
      const r: Vec3 = swap ? [p.r[1] / M, p.r[0] / M, p.r[2] / M] : [p.r[0] / M, p.r[1] / M, p.r[2] / M];
      drawImplicit(buf, { ...p, c, r });
    } else {
      drawImplicit(buf, { ...p, c, r: p.r / M, h: p.h / M });
    }
  }
  if (opts.outline !== false) outline(buf);
  premultiply(buf.data);
  return { w, h, ox: buf.ox, oy: buf.oy, res, pixels: buf.data, lights: buf.emit ?? undefined };
}

export { normalize };
