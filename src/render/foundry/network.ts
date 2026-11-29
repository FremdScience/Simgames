/**
 * Transport network sprites (Phase 3): road kinds, rail, rail crossings, bridges,
 * elevated highways, on-ramps and vehicles. Ground decals share the ground-tile layout;
 * objects (bridges, highways, ramps, vehicles) are 1-tile scenes.
 *
 * View directions for masks: 0:(v-1) 1:(u+1) 2:(v+1) 3:(u-1); in tile coordinates
 * s runs along u and t along v, so bit 1 is the s=1 edge and bit 2 the t=1 edge.
 */
import { STEP_H, Z_PX_PER_UNIT } from '../../shared/geom';
import { hash2 } from '../../shared/rng';
import type { RGB } from './color';
import { set, solid } from './materials';
import { type Material, PixelBuffer, type Vec3, drawFace, premultiply } from './raster';
import { Scene, type SpriteImage, renderScene } from './scene';

const H = 1 / 4294967296;
const STEP_Z = STEP_H / Z_PX_PER_UNIT; // one height level, tile units
const STEP_M = STEP_Z * 16; // one height level, meters
const PAD = 2;

const ASPHALT: RGB = [84, 86, 90];
const ASPHALT_LIGHT: RGB = [104, 104, 106];
const SIDEWALK: RGB = [184, 180, 168];
const CURB: RGB = [140, 138, 132];
const LINE_Y: RGB = [226, 196, 72];
const LINE_W: RGB = [236, 236, 230];
const BALLAST: RGB = [128, 118, 104];
const TIE: RGB = [96, 70, 48];
const RAIL: RGB = [168, 170, 176];

interface RoadStyle {
  a0: number; a1: number; s0: number; s1: number;
  asphalt: RGB;
  center: 'dash' | 'double' | 'none' | 'lanes';
}

/** Road styles by transport code: 1 road, 2 street, 3 avenue, 4 one-way. */
const STYLES: Record<number, RoadStyle> = {
  1: { a0: 0.22, a1: 0.78, s0: 0.1, s1: 0.9, asphalt: ASPHALT, center: 'dash' },
  2: { a0: 0.3, a1: 0.7, s0: 0.18, s1: 0.82, asphalt: ASPHALT_LIGHT, center: 'none' },
  3: { a0: 0.05, a1: 0.95, s0: 0.02, s1: 0.98, asphalt: [76, 78, 82], center: 'double' },
  4: { a0: 0.2, a1: 0.8, s0: 0.1, s1: 0.9, asphalt: ASPHALT, center: 'lanes' },
};

function groundBuffer(res: number): PixelBuffer {
  const w = Math.ceil(64 * res) + PAD * 2;
  const h = Math.ceil(40 * res) + PAD * 2;
  return new PixelBuffer(w, h, res, 32 * res + PAD, 8 * res + PAD);
}

function finish(buf: PixelBuffer): SpriteImage {
  premultiply(buf.data);
  return { w: buf.w, h: buf.h, ox: buf.ox, oy: buf.oy, res: buf.res, pixels: buf.data };
}

function cornerZ(bits: number): [number, number, number, number] {
  return [bits & 1, (bits >> 1) & 1, (bits >> 2) & 1, (bits >> 3) & 1].map((b) => b * STEP_Z) as [number, number, number, number];
}

/** Draw a ground decal over a (possibly sloped) tile with the given material. */
function drawGround(buf: PixelBuffer, bits: number, material: Material): void {
  const z = cornerZ(bits);
  const T: Vec3 = [0, 0, z[0]], R: Vec3 = [1, 0, z[1]], B: Vec3 = [1, 1, z[2]], L: Vec3 = [0, 1, z[3]];
  const sT: [number, number] = [0, 0], sR: [number, number] = [1, 0], sB: [number, number] = [1, 1], sL: [number, number] = [0, 1];
  const tris = z[0] === z[2]
    ? [{ pts: [T, R, B], st: [sT, sR, sB] }, { pts: [T, B, L], st: [sT, sB, sL] }]
    : [{ pts: [T, R, L], st: [sT, sR, sL] }, { pts: [R, B, L], st: [sR, sB, sL] }];
  for (const tri of tris) {
    // Gentle slope shading: faces tilted toward the light (+v, -u) are a little brighter.
    const [p0, p1, p2] = tri.pts;
    const nx = (p1[1] - p0[1]) * (p2[2] - p0[2]) - (p1[2] - p0[2]) * (p2[1] - p0[1]);
    const ny = (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]);
    const shade = 1 + (-nx * 0.9 + ny * 0.9) * 0.9;
    drawFace(buf, { pts: tri.pts, st: tri.st as [number, number][], material, info: { side: 'ground', len: 1, height: 0, seed: 0 }, expand: 1, shade: Math.max(0.75, Math.min(1.2, shade)) });
  }
}

/** Arrow shape for one-way roads: true where (s,t) is inside an arrow pointing in view dir d. */
function inArrow(s: number, t: number, d: number): boolean {
  const a = d === 1 ? s : d === 3 ? 1 - s : d === 2 ? t : 1 - t;
  const p = d === 1 || d === 3 ? t : s;
  for (const off of [0.36, 0.64]) {
    const q = Math.abs(p - off);
    if (a >= 0.3 && a <= 0.56 && q < 0.025) return true;
    if (a > 0.56 && a <= 0.72 && q < (0.72 - a) * 0.55) return true;
  }
  return false;
}

/**
 * Road decal for any road kind.
 * @param code transport code (1 road, 2 street, 3 avenue, 4 one-way)
 * @param arrow view direction of one-way travel (-1 = none)
 * @param railAxis rail crossing on this tile: 1 = rail along u, 2 = along v, 0 = none
 */
export function renderRoadKindTile(mask: number, bits: number, code: number, arrow: number, railAxis: number, res: number): SpriteImage {
  const st = STYLES[code] ?? STYLES[1];
  const buf = groundBuffer(res);
  const conn = (d: number) => (mask >> d) & 1;
  const count = conn(0) + conn(1) + conn(2) + conn(3);
  const straightU = mask === 0b1010 || mask === 0b0010 || mask === 0b1000;
  const straightV = mask === 0b0101 || mask === 0b0001 || mask === 0b0100;
  const within = (s: number, t: number, lo: number, hi: number) => {
    if (s >= lo && s <= hi && t >= lo && t <= hi) return true;
    if (conn(1) && s >= 0.5 && t >= lo && t <= hi) return true;
    if (conn(3) && s <= 0.5 && t >= lo && t <= hi) return true;
    if (conn(0) && t <= 0.5 && s >= lo && s <= hi) return true;
    if (conn(2) && t >= 0.5 && s >= lo && s <= hi) return true;
    return false;
  };
  const lw = res >= 1.5 ? 0.014 : 0.02;
  const material: Material = (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const r = hash2(ctx.px, ctx.py, 21) * H;
    if (railAxis) {
      // Rails across the road, set into the asphalt.
      const p = railAxis === 1 ? t : s;
      if (Math.abs(p - 0.4) < 0.018 || Math.abs(p - 0.6) < 0.018) { set(out, RAIL, 0.9 + r * 0.1); return; }
      if (Math.abs(p - 0.5) < 0.17 && within(s, t, st.a0, st.a1)) { set(out, [70, 70, 72], 1 + (r - 0.5) * 0.1); return; }
    }
    if (within(s, t, st.a0, st.a1)) {
      let col = st.asphalt;
      const k = 1 + (r - 0.5) * 0.1;
      const along = straightU ? s : t;
      const across = straightU ? t : s;
      if (straightU || straightV) {
        if (st.center === 'dash' && Math.abs(across - 0.5) < lw && (along * 2 + 0.25) % 1 < 0.5) col = LINE_W;
        else if (st.center === 'double' && (Math.abs(across - 0.48) < lw * 0.8 || Math.abs(across - 0.52) < lw * 0.8)) col = LINE_Y;
        else if (st.center === 'double' && (Math.abs(across - 0.27) < lw || Math.abs(across - 0.73) < lw) && (along * 2 + 0.25) % 1 < 0.5) col = LINE_W;
        else if (st.center === 'lanes' && Math.abs(across - 0.5) < lw && (along * 3) % 1 < 0.4) col = LINE_W;
      } else if (count >= 3 && res >= 1) {
        if (conn(1) && Math.abs(s - (st.a1 + 0.04)) < 0.012 && t > 0.5) col = LINE_W;
        if (conn(3) && Math.abs(s - (st.a0 - 0.04)) < 0.012 && t < 0.5) col = LINE_W;
        if (conn(0) && Math.abs(t - (st.a0 - 0.04)) < 0.012 && s > 0.5) col = LINE_W;
        if (conn(2) && Math.abs(t - (st.a1 + 0.04)) < 0.012 && s < 0.5) col = LINE_W;
      }
      if (arrow >= 0 && count <= 2 && inArrow(s, t, arrow)) col = LINE_W;
      set(out, col, k);
      return;
    }
    if (within(s, t, st.s0, st.s1)) {
      const nearAsphalt = within(s, t, st.a0 - 0.025, st.a1 + 0.025);
      set(out, nearAsphalt ? CURB : SIDEWALK, 1 + (r - 0.5) * 0.06);
      return;
    }
    out.a = 0;
  };
  drawGround(buf, bits, material);
  return finish(buf);
}

/** Rail decal: ballast, ties and two rails; L-shaped connections curve. */
export function renderRailTile(mask: number, bits: number, res: number): SpriteImage {
  const buf = groundBuffer(res);
  const conn = (d: number) => (mask >> d) & 1;
  const count = conn(0) + conn(1) + conn(2) + conn(3);
  const curve = count === 2 && mask !== 0b1010 && mask !== 0b0101;
  const cs = conn(1) ? 1 : 0, ct = conn(2) ? 1 : 0; // corner the curve bends around
  const alongU = count === 0 || (mask & 0b1010) !== 0;
  const alongV = (mask & 0b0101) !== 0;
  const track = (a: number, p: number, r: number, out: Parameters<Material>[1]): boolean => {
    // a: position along the track (0..1+), p: across (0.5 = centerline)
    const q = Math.abs(p - 0.5);
    if (Math.abs(q - 0.085) < 0.018) { set(out, RAIL, 0.95 + r * 0.1); return true; }
    if (Math.abs(q - 0.085) < 0.03) { set(out, [70, 66, 60], 1); return true; } // rail shadow
    if (q < 0.17 && (a * 7) % 1 < 0.38) { set(out, TIE, 0.9 + r * 0.2); return true; }
    if (q < 0.22) { set(out, BALLAST, 0.85 + r * 0.3); return true; }
    return false;
  };
  const material: Material = (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const r = hash2(ctx.px, ctx.py, 23) * H;
    if (curve) {
      const d = Math.hypot(s - cs, t - ct);
      const ang = Math.atan2(t - ct, s - cs);
      if (track(Math.abs(ang) * 0.5 / (Math.PI / 2) * 1.6, d, r, out)) return;
      out.a = 0;
      return;
    }
    if (alongV && track(t, s, r, out)) return;
    if (alongU && track(s, t, r, out)) return;
    out.a = 0;
  };
  drawGround(buf, bits, material);
  return finish(buf);
}

// ------------------------------------------------------------------ objects

const CONCRETE = solid([176, 172, 164], 0.06);
const CONCRETE_DARK = solid([140, 136, 130], 0.06);
const STEEL = solid([120, 126, 134], 0.05);

/** Asphalt deck top (meters frame) with lane dashes along x or y. */
const DECK_ASPHALT: RGB = [100, 102, 106]; // a touch lighter than ground roads: deck tops catch less light

function deckTop(alongX: boolean, lanes: number): Material {
  return (ctx, out) => {
    const r = hash2(ctx.px, ctx.py, 17) * H;
    const along = alongX ? ctx.s : ctx.t;
    const across = alongX ? ctx.t : ctx.s;
    let col: RGB = DECK_ASPHALT;
    for (let i = 1; i < lanes; i++) {
      const y = 2 + (12 / lanes) * i;
      const center = i === lanes / 2;
      // At low zoom only the center line survives; thin dashes just turn into noise.
      if ((center || ctx.res >= 1.5) && Math.abs(across - y) < 0.2 && (center || (along / 3) % 1 < 0.5)) col = center ? LINE_Y : LINE_W;
    }
    if (ctx.res >= 1.5 && (Math.abs(across - 2.3) < 0.15 || Math.abs(across - 13.7) < 0.15)) col = LINE_W;
    set(out, col, 1 + (r - 0.5) * 0.05);
  };
}

/** Rail deck top with ties and rails. */
function railTop(alongX: boolean): Material {
  return (ctx, out) => {
    const r = hash2(ctx.px, ctx.py, 19) * H;
    const along = alongX ? ctx.s : ctx.t;
    const q = Math.abs((alongX ? ctx.t : ctx.s) - 8);
    if (Math.abs(q - 1.3) < 0.25) set(out, RAIL, 0.95 + r * 0.1);
    else if (q < 2.6 && (along / 2.2) % 1 < 0.4) set(out, TIE, 0.9 + r * 0.2);
    else set(out, BALLAST, 0.85 + r * 0.25);
  };
}

/**
 * Bridge deck over water, one tile, running along view u (axis 1) or v (axis 2).
 * kind: road code 1-4, or 9 for rail. Reference: tile top corner at WATER level.
 */
export function renderBridge(kind: number, axis: number, res: number): SpriteImage {
  const sc = new Scene(1, kind * 7 + axis);
  const alongX = axis !== 2;
  const z0 = STEP_M * 0.6, z1 = STEP_M; // deck underside and top
  const top = kind === 9 ? railTop(alongX) : deckTop(alongX, kind === 3 ? 4 : 2);
  const w0 = kind === 9 ? 4 : kind === 2 ? 3 : 1.2;
  const w1 = 16 - w0;
  if (alongX) {
    sc.box(0, w0, z0, 16, w1, z1, { wall: CONCRETE_DARK, top });
    sc.box(0, w0 - 0.3, z1, 16, w0, z1 + 1.0, { wall: STEEL, top: STEEL });
    sc.box(0, w1, z1, 16, w1 + 0.3, z1 + 1.0, { wall: STEEL, top: STEEL });
    sc.box(6.6, w0 + 1.5, 0, 9.4, w1 - 1.5, z0, { wall: CONCRETE, top: CONCRETE });
  } else {
    sc.box(w0, 0, z0, w1, 16, z1, { wall: CONCRETE_DARK, top });
    sc.box(w0 - 0.3, 0, z1, w0, 16, z1 + 1.0, { wall: STEEL, top: STEEL });
    sc.box(w1, 0, z1, w1 + 0.3, 16, z1 + 1.0, { wall: STEEL, top: STEEL });
    sc.box(w0 + 1.5, 6.6, 0, w1 - 1.5, 9.4, z0, { wall: CONCRETE, top: CONCRETE });
  }
  return renderScene(sc, { k: 0, res, outline: true });
}

/** Height of elevated highway decks above the ground (meters). */
export const HIGHWAY_DECK_M = 9;

/**
 * Elevated highway piece. mask: connected view directions. bits: view slope bits of the
 * ground beneath (the deck follows the terrain). pillar: draw a support column.
 * Reference: tile top corner at the tile's MINIMUM corner height.
 */
export function renderHighway(mask: number, bits: number, pillar: boolean, res: number): SpriteImage {
  const sc = new Scene(1, mask * 31 + bits);
  const zc = [0, 1, 2, 3].map((i) => ((bits >> i) & 1) * STEP_M);
  // Bilinear deck height over the tile (T=(0,0), R=(16,0), B=(16,16), L=(0,16)).
  const zAt = (x: number, y: number) => {
    const s = x / 16, t = y / 16;
    return HIGHWAY_DECK_M + zc[0] * (1 - s) * (1 - t) + zc[1] * s * (1 - t) + zc[2] * s * t + zc[3] * (1 - s) * t;
  };
  const conn = (d: number) => (mask >> d) & 1;
  const alongX = (mask & 0b1010) !== 0 || mask === 0;
  const rects: [number, number, number, number][] = [[1.5, 1.5, 14.5, 14.5]];
  if (conn(1)) rects.push([14.5, 1.5, 16, 14.5]);
  if (conn(3)) rects.push([0, 1.5, 1.5, 14.5]);
  if (conn(0)) rects.push([1.5, 0, 14.5, 1.5]);
  if (conn(2)) rects.push([1.5, 14.5, 14.5, 16]);
  const top = deckTop(alongX, 4);
  const th = 1.1;
  for (const [x0, y0, x1, y1] of rects) {
    sc.poly([[x0, y0, zAt(x0, y0)], [x1, y0, zAt(x1, y0)], [x1, y1, zAt(x1, y1)], [x0, y1, zAt(x0, y1)]], top, 'roof');
    // Visible deck edges (front faces +x and +y) and the back ones for corners.
    sc.poly([[x1, y0, zAt(x1, y0)], [x1, y1, zAt(x1, y1)], [x1, y1, zAt(x1, y1) - th], [x1, y0, zAt(x1, y0) - th]], CONCRETE_DARK, 'side', undefined, [1, 0, 0]);
    sc.poly([[x0, y1, zAt(x0, y1)], [x1, y1, zAt(x1, y1)], [x1, y1, zAt(x1, y1) - th], [x0, y1, zAt(x0, y1) - th]], CONCRETE, 'front', undefined, [0, 1, 0]);
  }
  // Guard walls on sides without a connection.
  const wallH = 0.9, wt = 0.35;
  const guard = (x0: number, y0: number, x1: number, y1: number) => {
    const za = zAt((x0 + x1) / 2, (y0 + y1) / 2);
    sc.box(x0, y0, za - 0.05, x1, y1, za + wallH, { wall: CONCRETE, top: CONCRETE });
  };
  if (!conn(0)) guard(1.5, 1.5, 14.5, 1.5 + wt);
  if (!conn(2)) guard(1.5, 14.5 - wt, 14.5, 14.5);
  if (!conn(3)) guard(1.5, 1.5, 1.5 + wt, 14.5);
  if (!conn(1)) guard(14.5 - wt, 1.5, 14.5, 14.5);
  if (conn(0) && conn(2) && !conn(1) && !conn(3)) { guard(1.5, 0, 1.5 + wt, 16); guard(14.5 - wt, 0, 14.5, 16); }
  if (conn(1) && conn(3) && !conn(0) && !conn(2)) { guard(0, 1.5, 16, 1.5 + wt); guard(0, 14.5 - wt, 16, 14.5); }
  if (pillar) {
    const zb = Math.min(zc[0], zc[1], zc[2], zc[3]);
    sc.box(6.8, 6.8, zb, 9.2, 9.2, zAt(8, 8) - th, { wall: CONCRETE, top: CONCRETE });
    sc.box(4.5, 6.6, zAt(8, 8) - th - 1.2, 11.5, 9.4, zAt(8, 8) - th, { wall: CONCRETE, top: CONCRETE });
  }
  return renderScene(sc, { k: 0, res, outline: true });
}

/** On-ramp climbing toward view direction dir (where the highway is). */
export function renderOnRamp(dir: number, bits: number, res: number): SpriteImage {
  const sc = new Scene(1, dir * 13 + bits);
  const zc = [0, 1, 2, 3].map((i) => ((bits >> i) & 1) * STEP_M);
  const base = (x: number, y: number) => {
    const s = x / 16, t = y / 16;
    return zc[0] * (1 - s) * (1 - t) + zc[1] * s * (1 - t) + zc[2] * s * t + zc[3] * (1 - s) * t;
  };
  // Ramp runs along the axis toward dir, on one side of the tile so the road stays visible.
  const alongX = dir === 1 || dir === 3;
  const top = deckTop(alongX, 1);
  const rise = (a: number) => (dir === 1 || dir === 2 ? a : 1 - a) * HIGHWAY_DECK_M; // a: 0..1 along x or y
  const [p0, p1] = [11, 15.5];
  const pts: [number, number][] = alongX ? [[0, p0], [16, p0], [16, p1], [0, p1]] : [[p0, 0], [p1, 0], [p1, 16], [p0, 16]];
  const z = (x: number, y: number) => base(x, y) + rise((alongX ? x : y) / 16) + 0.2;
  sc.poly(pts.map(([x, y]) => [x, y, z(x, y)] as Vec3), top, 'roof');
  // Side walls down to the ground.
  if (alongX) {
    sc.poly([[0, p1, z(0, p1)], [16, p1, z(16, p1)], [16, p1, base(16, p1)], [0, p1, base(0, p1)]], CONCRETE, 'front', undefined, [0, 1, 0]);
    sc.poly([[0, p0, z(0, p0)], [16, p0, z(16, p0)], [16, p0, base(16, p0)], [0, p0, base(0, p0)]], CONCRETE_DARK, 'back', undefined, [0, -1, 0]);
  } else {
    sc.poly([[p1, 0, z(p1, 0)], [p1, 16, z(p1, 16)], [p1, 16, base(p1, 16)], [p1, 0, base(p1, 0)]], CONCRETE_DARK, 'side', undefined, [1, 0, 0]);
    sc.poly([[p0, 0, z(p0, 0)], [p0, 16, z(p0, 16)], [p0, 16, base(p0, 16)], [p0, 0, base(p0, 0)]], CONCRETE, 'side', undefined, [-1, 0, 0]);
  }
  return renderScene(sc, { k: 0, res, outline: true });
}

// ------------------------------------------------------------------ vehicles

export const CAR_COLORS: RGB[] = [
  [196, 44, 40], [40, 80, 160], [230, 230, 226], [40, 40, 44], [214, 182, 60], [70, 130, 80], [150, 150, 156], [120, 60, 120],
];

/**
 * A vehicle centered on the tile center, oriented along view u (axis 1) or v (axis 2).
 * kind: 0 car, 1 bus, 2 truck, 3 locomotive, 4 rail car, 5 subway-style commuter car.
 */
export function renderVehicle(kind: number, color: number, axis: number, res: number): SpriteImage {
  const sc = new Scene(1, kind * 17 + color);
  const alongX = axis !== 2;
  const c = CAR_COLORS[color % CAR_COLORS.length];
  const dims: [number, number, number][] = [[4.4, 1.9, 1.5], [11, 2.5, 3.0], [8.5, 2.4, 3.4], [15, 3.0, 4.2], [15, 3.0, 3.8], [15, 3.0, 3.6]];
  const [L, W, Ht] = dims[kind] ?? dims[0];
  const hx = alongX ? L / 2 : W / 2, hy = alongX ? W / 2 : L / 2;
  const x = 8, y = 8;
  const bodyCol: RGB = kind === 1 ? [232, 186, 48] : kind === 3 ? [70, 74, 82] : kind === 4 ? [150, 70, 50] : kind === 5 ? [196, 200, 204] : c;
  const body = solid(bodyCol, 0.04);
  const roof = solid(kind >= 3 ? [90, 94, 100] : bodyCol, 0.04);
  if (kind === 0) {
    sc.box(x - hx, y - hy, 0.25, x + hx, y + hy, 0.95, { wall: body, top: body });
    const cx = alongX ? hx * 0.55 : hx * 0.92, cy = alongX ? hy * 0.92 : hy * 0.55;
    sc.box(x - cx, y - cy, 0.95, x + cx, y + cy, Ht, { wall: solid([50, 60, 72]), top: roof });
  } else if (kind === 2) {
    const cab = 2.2;
    if (alongX) {
      sc.box(x - hx, y - hy, 0.4, x + hx - cab, y + hy, Ht, { wall: solid([226, 226, 222]), top: solid([210, 210, 206]) });
      sc.box(x + hx - cab + 0.1, y - hy, 0.4, x + hx, y + hy, 2.6, { wall: body, top: body });
    } else {
      sc.box(x - hx, y - hy + cab, 0.4, x + hx, y + hy, Ht, { wall: solid([226, 226, 222]), top: solid([210, 210, 206]) });
      sc.box(x - hx, y - hy, 0.4, x + hx, y - hy + cab - 0.1, 2.6, { wall: body, top: body });
    }
  } else {
    // Bus, locomotive and rail cars: a long box with a window band.
    const win: Material = (ctx, out) => {
      const band = ctx.t > Ht * 0.5 && ctx.t < Ht * 0.82;
      if (band && (ctx.s % 2.2) < 1.5) set(out, [60, 76, 92]);
      else set(out, bodyCol, 1 + ((ctx.px + ctx.py) % 3 === 0 ? -0.03 : 0));
    };
    sc.box(x - hx, y - hy, kind >= 3 ? 0.6 : 0.4, x + hx, y + hy, Ht, { wall: kind === 3 ? body : win, top: roof });
    if (kind === 3) {
      const cx = alongX ? x + hx - 3 : x, cy = alongX ? y : y + hy - 3;
      sc.box(cx - (alongX ? 2.8 : hx - 0.2), cy - (alongX ? hy - 0.2 : 2.8), Ht, cx + (alongX ? 2.8 : hx - 0.2), cy + (alongX ? hy - 0.2 : 2.8), Ht + 0.8, { wall: solid([60, 64, 70]), top: roof });
    }
  }
  return renderScene(sc, { k: 0, res, outline: res >= 1 });
}
