/**
 * A tiny software renderer that turns 3D scenes into isometric pixel art.
 *
 * View space: u (screen right-down), v (screen left-down), z (up), all in tile units.
 * Projection (2:1 dimetric): X = ox + (u - v) * 32 * res, Y = oy + (u + v) * 16 * res - z * Z * res.
 * A z-buffer resolves overlaps, so scenes can be built from primitives in any order.
 */
import { Z_PX_PER_UNIT } from '../../shared/geom';

export type Vec3 = [number, number, number];

/** Direction from the scene toward the camera (unnormalized depth axis). */
const DEPTH_U = 0.612;
const DEPTH_Z = 0.5;
/** Moving one unit up in z at a fixed screen point moves this much in u and v. */
const RAY_UV = Z_PX_PER_UNIT / 32;

/** Light: toward-light vector in view space (from screen-left, above). */
export const LIGHT: Vec3 = normalize([-0.3, 0.6, 0.75]);
export const AMBIENT = 0.6;
export const DIFFUSE = 0.52;
const FLAT_SHADE = AMBIENT + DIFFUSE * LIGHT[2];

export function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** Lambert shade for a view-space normal, normalized so flat ground = 1. */
export function shadeFor(n: Vec3): number {
  const d = n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2];
  return (AMBIENT + DIFFUSE * Math.max(0, d)) / FLAT_SHADE;
}

/** Output of a material evaluation (reused object to avoid allocations). */
export interface ShadeOut {
  r: number;
  g: number;
  b: number;
  a: number;
  /** Emissive (night lights) color, 0 = none. */
  er: number;
  eg: number;
  eb: number;
  /** Skip lighting (already shaded / emissive surfaces). */
  unlit: boolean;
}

export interface ShadeCtx {
  /** Face-local coordinates in meters (walls: s along wall, t = height above lot). */
  s: number;
  t: number;
  /** View-space normal. */
  n: Vec3;
  /** Pixel coordinates in the output image. */
  px: number;
  py: number;
  res: number;
  /** 3D view position (tile units) for volumetric textures. */
  pos: Vec3;
  /** Face metadata supplied by the scene. */
  info: FaceInfo;
}

export interface FaceInfo {
  /** Length of a wall in meters, height of a wall, etc. Free-form per material. */
  len: number;
  height: number;
  side: 'front' | 'back' | 'side' | 'roof' | 'ground' | 'other';
  seed: number;
}

export type Material = (ctx: ShadeCtx, out: ShadeOut) => void;

export class PixelBuffer {
  data: Uint8ClampedArray;
  depth: Float32Array;
  face: Int32Array;
  emit: Uint8ClampedArray | null;

  constructor(public w: number, public h: number, public res: number, public ox: number, public oy: number, lights = false) {
    this.data = new Uint8ClampedArray(w * h * 4);
    this.depth = new Float32Array(w * h).fill(-Infinity);
    this.face = new Int32Array(w * h).fill(-1);
    this.emit = lights ? new Uint8ClampedArray(w * h * 4) : null;
  }

  projX(u: number, v: number): number {
    return this.ox + (u - v) * 32 * this.res;
  }

  projY(u: number, v: number, z: number): number {
    return this.oy + (u + v) * 16 * this.res - z * Z_PX_PER_UNIT * this.res;
  }

  /** The 3D point at height z that projects to pixel center (px+0.5, py+0.5). */
  unproject(px: number, py: number, z: number): Vec3 {
    const a = (px + 0.5 - this.ox) / (32 * this.res);
    const b = (py + 0.5 - this.oy + z * Z_PX_PER_UNIT * this.res) / (16 * this.res);
    return [(a + b) / 2, (b - a) / 2, z];
  }
}

export function depthOf(u: number, v: number, z: number): number {
  return (u + v) * DEPTH_U + z * DEPTH_Z;
}

const out: ShadeOut = { r: 0, g: 0, b: 0, a: 255, er: 0, eg: 0, eb: 0, unlit: false };

function resetOut(): void {
  out.r = 0; out.g = 0; out.b = 0; out.a = 255; out.er = 0; out.eg = 0; out.eb = 0; out.unlit = false;
}

function writePixel(buf: PixelBuffer, idx: number, d: number, faceId: number, shade: number): void {
  if (out.a <= 0) return;
  const k = out.unlit ? 1 : shade;
  const p = idx * 4;
  const data = buf.data;
  if (out.a >= 255) {
    data[p] = out.r * k; data[p + 1] = out.g * k; data[p + 2] = out.b * k; data[p + 3] = 255;
    buf.depth[idx] = d;
    buf.face[idx] = faceId;
  } else {
    // Translucent: blend over what's there (no depth write).
    const a = out.a / 255;
    data[p] = data[p] * (1 - a) + out.r * k * a;
    data[p + 1] = data[p + 1] * (1 - a) + out.g * k * a;
    data[p + 2] = data[p + 2] * (1 - a) + out.b * k * a;
    data[p + 3] = Math.max(data[p + 3], out.a);
  }
  if (buf.emit && (out.er || out.eg || out.eb)) {
    buf.emit[p] = out.er; buf.emit[p + 1] = out.eg; buf.emit[p + 2] = out.eb; buf.emit[p + 3] = 255;
  } else if (buf.emit && out.a >= 255) {
    buf.emit[p + 3] = 0;
  }
}

export interface RasterFace {
  /** View-space vertices (tile units), convex planar polygon, CCW seen from outside. */
  pts: Vec3[];
  /** Face-local coords (meters) per vertex. */
  st: [number, number][];
  material: Material;
  info: FaceInfo;
  /** Optional: expand the projected polygon by this many pixels (seam-free terrain). */
  expand?: number;
  /** Skip back-face culling (for decals). */
  twoSided?: boolean;
  /** Use this light factor instead of the face normal's (smooth terrain shading). */
  shade?: number;
}

let faceCounter = 0;

/** Rasterize a planar convex polygon with z-buffer, per-pixel material and flat lighting. */
export function drawFace(buf: PixelBuffer, f: RasterFace): void {
  const p = f.pts;
  if (p.length < 3) return;
  let nrm = normalize(cross(sub(p[1], p[0]), sub(p[p.length - 1], p[0])));
  const facing = nrm[0] * DEPTH_U + nrm[1] * DEPTH_U + nrm[2] * DEPTH_Z;
  if (facing <= 1e-6) {
    if (!f.twoSided) return;
    nrm = [-nrm[0], -nrm[1], -nrm[2]];
  }
  const shade = f.shade ?? shadeFor(nrm);
  const faceId = faceCounter++;
  const sx = p.map((q) => buf.projX(q[0], q[1]));
  const sy = p.map((q) => buf.projY(q[0], q[1], q[2]));
  if (f.expand) {
    let cx = 0, cy = 0;
    for (let i = 0; i < sx.length; i++) { cx += sx[i]; cy += sy[i]; }
    cx /= sx.length; cy /= sy.length;
    for (let i = 0; i < sx.length; i++) {
      const dx = sx[i] - cx, dy = sy[i] - cy;
      const l = Math.hypot(dx, dy) || 1;
      sx[i] += (dx / l) * f.expand * 2;
      sy[i] += (dy / l) * f.expand;
    }
  }
  const ctx: ShadeCtx = { s: 0, t: 0, n: nrm, px: 0, py: 0, res: buf.res, pos: [0, 0, 0], info: f.info };
  // Fan triangulation.
  for (let i = 1; i + 1 < p.length; i++) {
    rasterTri(buf, f, ctx, shade, faceId, [0, i, i + 1], sx, sy);
  }
}

function rasterTri(
  buf: PixelBuffer, f: RasterFace, ctx: ShadeCtx, shade: number, faceId: number,
  idx: [number, number, number], sx: number[], sy: number[],
): void {
  const [i0, i1, i2] = idx;
  const x0 = sx[i0], y0 = sy[i0], x1 = sx[i1], y1 = sy[i1], x2 = sx[i2], y2 = sy[i2];
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-9) return;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(buf.w - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(buf.h - 1, Math.ceil(Math.max(y0, y1, y2)));
  const P = f.pts, ST = f.st;
  const inv = 1 / area;
  const eps = -1e-7;
  for (let py = minY; py <= maxY; py++) {
    const cy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const cx = px + 0.5;
      const w0 = ((x1 - cx) * (y2 - cy) - (x2 - cx) * (y1 - cy)) * inv;
      const w1 = ((x2 - cx) * (y0 - cy) - (x0 - cx) * (y2 - cy)) * inv;
      const w2 = 1 - w0 - w1;
      if (w0 < eps || w1 < eps || w2 < eps) continue;
      const u = w0 * P[i0][0] + w1 * P[i1][0] + w2 * P[i2][0];
      const v = w0 * P[i0][1] + w1 * P[i1][1] + w2 * P[i2][1];
      const z = w0 * P[i0][2] + w1 * P[i1][2] + w2 * P[i2][2];
      const d = depthOf(u, v, z);
      const bi = py * buf.w + px;
      if (d < buf.depth[bi] - 1e-5) continue;
      ctx.s = w0 * ST[i0][0] + w1 * ST[i1][0] + w2 * ST[i2][0];
      ctx.t = w0 * ST[i0][1] + w1 * ST[i1][1] + w2 * ST[i2][1];
      ctx.px = px; ctx.py = py;
      ctx.pos[0] = u; ctx.pos[1] = v; ctx.pos[2] = z;
      resetOut();
      f.material(ctx, out);
      writePixel(buf, bi, d, faceId, shade);
    }
  }
}

// ------------------------------------------------------------ implicit shapes

export type Implicit =
  | { kind: 'ellipsoid'; c: Vec3; r: Vec3; material: Material; info: FaceInfo }
  | { kind: 'cylinder'; c: Vec3; r: number; h: number; material: Material; capMaterial?: Material; info: FaceInfo }
  | { kind: 'cone'; c: Vec3; r: number; h: number; material: Material; info: FaceInfo };

/** Ray-cast an implicit primitive into the buffer (orthographic rays along the view axis). */
export function drawImplicit(buf: PixelBuffer, prim: Implicit): void {
  const faceId = faceCounter++;
  let minU: number, maxU: number, minV: number, maxV: number, minZ: number, maxZ: number;
  if (prim.kind === 'ellipsoid') {
    minU = prim.c[0] - prim.r[0]; maxU = prim.c[0] + prim.r[0];
    minV = prim.c[1] - prim.r[1]; maxV = prim.c[1] + prim.r[1];
    minZ = prim.c[2] - prim.r[2]; maxZ = prim.c[2] + prim.r[2];
  } else {
    minU = prim.c[0] - prim.r; maxU = prim.c[0] + prim.r;
    minV = prim.c[1] - prim.r; maxV = prim.c[1] + prim.r;
    minZ = prim.c[2]; maxZ = prim.c[2] + prim.h;
  }
  const xs = [buf.projX(minU, maxV), buf.projX(maxU, minV)];
  const ys = [buf.projY(minU, minV, maxZ), buf.projY(maxU, maxV, minZ)];
  const x0 = Math.max(0, Math.floor(xs[0]) - 1), x1 = Math.min(buf.w - 1, Math.ceil(xs[1]) + 1);
  const y0 = Math.max(0, Math.floor(ys[0]) - 1), y1 = Math.min(buf.h - 1, Math.ceil(ys[1]) + 1);
  const D: Vec3 = [RAY_UV, RAY_UV, 1];
  const ctx: ShadeCtx = { s: 0, t: 0, n: [0, 0, 1], px: 0, py: 0, res: buf.res, pos: [0, 0, 0], info: prim.info };
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const P0 = buf.unproject(px, py, 0);
      let hitL = -Infinity;
      let nrm: Vec3 = [0, 0, 1];
      let mat = prim.material;
      if (prim.kind === 'ellipsoid') {
        const [rx, ry, rz] = prim.r;
        const qx = (P0[0] - prim.c[0]) / rx, qy = (P0[1] - prim.c[1]) / ry, qz = (P0[2] - prim.c[2]) / rz;
        const dx = D[0] / rx, dy = D[1] / ry, dz = D[2] / rz;
        const a = dx * dx + dy * dy + dz * dz;
        const b = 2 * (qx * dx + qy * dy + qz * dz);
        const c = qx * qx + qy * qy + qz * qz - 1;
        const disc = b * b - 4 * a * c;
        if (disc < 0) continue;
        hitL = (-b + Math.sqrt(disc)) / (2 * a);
        const hx = qx + dx * hitL, hy = qy + dy * hitL, hz = qz + dz * hitL;
        nrm = normalize([hx / rx, hy / ry, hz / rz]);
      } else if (prim.kind === 'cylinder') {
        const qx = P0[0] - prim.c[0], qy = P0[1] - prim.c[1];
        const a = D[0] * D[0] + D[1] * D[1];
        const b = 2 * (qx * D[0] + qy * D[1]);
        const c = qx * qx + qy * qy - prim.r * prim.r;
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const L = (-b + Math.sqrt(disc)) / (2 * a);
          const z = P0[2] + L;
          if (z >= prim.c[2] && z <= prim.c[2] + prim.h) {
            hitL = L;
            nrm = normalize([qx + D[0] * L, qy + D[1] * L, 0]);
          }
        }
        // Top cap.
        const Lt = prim.c[2] + prim.h - P0[2];
        const tx = qx + D[0] * Lt, ty = qy + D[1] * Lt;
        if (tx * tx + ty * ty <= prim.r * prim.r && Lt > hitL) {
          hitL = Lt;
          nrm = [0, 0, 1];
          if (prim.capMaterial) mat = prim.capMaterial;
        }
        if (hitL === -Infinity) continue;
      } else {
        // Cone with apex at c.z + h.
        const k = prim.r / prim.h;
        const apexZ = prim.c[2] + prim.h;
        const qx = P0[0] - prim.c[0], qy = P0[1] - prim.c[1], qz = P0[2] - apexZ;
        const a = D[0] * D[0] + D[1] * D[1] - k * k * D[2] * D[2];
        const b = 2 * (qx * D[0] + qy * D[1] - k * k * qz * D[2]);
        const c = qx * qx + qy * qy - k * k * qz * qz;
        const disc = b * b - 4 * a * c;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        const roots = [(-b + sq) / (2 * a), (-b - sq) / (2 * a)].sort((m, n2) => n2 - m);
        for (const L of roots) {
          const z = P0[2] + L;
          if (z >= prim.c[2] && z <= apexZ) {
            hitL = L;
            const hx = qx + D[0] * L, hy = qy + D[1] * L, hz = qz + D[2] * L;
            nrm = normalize([hx, hy, -k * k * hz]);
            break;
          }
        }
        if (hitL === -Infinity) continue;
      }
      const u = P0[0] + D[0] * hitL, v = P0[1] + D[1] * hitL, z = P0[2] + D[2] * hitL;
      const d = depthOf(u, v, z);
      const bi = py * buf.w + px;
      if (d < buf.depth[bi] - 1e-5) continue;
      ctx.n = nrm;
      ctx.px = px; ctx.py = py;
      ctx.pos[0] = u; ctx.pos[1] = v; ctx.pos[2] = z;
      ctx.s = Math.atan2(v - (prim.c[1]), u - prim.c[0]);
      ctx.t = (z - prim.c[2]) * 16;
      resetOut();
      mat(ctx, out);
      writePixel(buf, bi, d, faceId, shadeFor(nrm));
    }
  }
}

// --------------------------------------------------------------- post effects

/** Darken silhouette pixels and creases between faces for crisp, readable sprites. */
export function outline(buf: PixelBuffer, silhouette = 0.72, crease = 0.88, creaseDepth = 0.08): void {
  const { w, h, data, face, depth } = buf;
  const factor = new Float32Array(w * h).fill(1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] === 0) continue;
      let k = 1;
      // Silhouette: transparent neighbor.
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1
        || data[(i - 1) * 4 + 3] === 0 || data[(i + 1) * 4 + 3] === 0
        || data[(i - w) * 4 + 3] === 0 || data[(i + w) * 4 + 3] === 0) {
        k = silhouette;
      } else if (face[i] >= 0) {
        // Crease: neighbor above/left belongs to a different face that is noticeably closer.
        const up = i - w, lf = i - 1;
        if ((face[up] !== face[i] && depth[up] - depth[i] > creaseDepth)
          || (face[lf] !== face[i] && depth[lf] - depth[i] > creaseDepth)) k = crease;
      }
      factor[i] = k;
    }
  }
  for (let i = 0; i < w * h; i++) {
    const k = factor[i];
    if (k !== 1) { data[i * 4] *= k; data[i * 4 + 1] *= k; data[i * 4 + 2] *= k; }
  }
}

/** Convert to premultiplied alpha (what the GPU textures expect). */
export function premultiply(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 255) continue;
    if (a === 0) { data[i] = 0; data[i + 1] = 0; data[i + 2] = 0; continue; }
    const k = a / 255;
    data[i] *= k; data[i + 1] *= k; data[i + 2] *= k;
  }
}
