/** Zone markings, power line pylons and status icons. */
import { STEP_H, Z_PX_PER_UNIT } from '../../shared/geom';
import { hash2 } from '../../shared/rng';
import { GROUND_PAD } from './ground';
import { set } from './materials';
import { type Material, PixelBuffer, type Vec3, drawFace, premultiply } from './raster';
import { Scene, type SpriteImage, renderScene } from './scene';

const STEP_Z = STEP_H / Z_PX_PER_UNIT;

const ZONE_COLORS: Record<number, [number, number, number]> = {
  1: [92, 200, 96], // residential: green
  2: [80, 140, 230], // commercial: blue
  3: [236, 196, 64], // industrial: yellow
};

/**
 * Zone marking over empty zoned land: translucent tint, a solid border, and a
 * density pattern (dots / grid / hatching). Follows the tile slope (view bits).
 */
export function renderZoneTile(code: number, bits: number, res: number): SpriteImage {
  const w = Math.ceil(64 * res) + GROUND_PAD * 2;
  const h = Math.ceil(40 * res) + GROUND_PAD * 2;
  const buf = new PixelBuffer(w, h, res, 32 * res + GROUND_PAD, 8 * res + GROUND_PAD);
  const kind = code >> 2;
  const density = code & 3;
  const c = ZONE_COLORS[kind] ?? [200, 200, 200];
  const material: Material = (ctx, out) => {
    const s = ctx.s, t = ctx.t;
    const edge = Math.min(s, t, 1 - s, 1 - t);
    if (edge < 0.05) { set(out, c, 0.85); out.a = 235; out.unlit = true; return; }
    let pattern = false;
    if (density === 1) pattern = Math.abs((s * 4) % 1 - 0.5) < 0.09 && Math.abs((t * 4) % 1 - 0.5) < 0.09;
    else if (density === 2) pattern = (s * 4) % 1 < 0.07 || (t * 4) % 1 < 0.07;
    else pattern = ((s + t) * 6) % 1 < 0.16 || ((s - t + 1) * 6) % 1 < 0.16;
    if (pattern) { set(out, c, 0.9); out.a = 200; out.unlit = true; return; }
    const r = hash2(ctx.px, ctx.py, 3) / 4294967296;
    set(out, c, 1 + (r - 0.5) * 0.05);
    out.a = 70;
    out.unlit = true;
  };
  const z = [0, 1, 2, 3].map((i) => ((bits >> i) & 1) * STEP_Z);
  const pts: Vec3[] = [[0, 0, z[0]], [1, 0, z[1]], [1, 1, z[2]], [0, 1, z[3]]];
  drawFace(buf, { pts, st: [[0, 0], [1, 0], [1, 1], [0, 1]], material, info: { side: 'ground', len: 1, height: 0, seed: 0 } });
  premultiply(buf.data);
  return { w: buf.w, h: buf.h, ox: buf.ox, oy: buf.oy, res, pixels: buf.data };
}

/**
 * Power line tile: a lattice pylon (omitted on road crossings) and wires toward
 * connected view directions (bit0 v-1, bit1 u+1, bit2 v+1, bit3 u-1).
 * cornerBits: which view corners (T,R,B,L) are one level above the tile's minimum.
 */
export function renderPowerLine(mask: number, cornerBits: number, onRoad: boolean, res: number): SpriteImage {
  const sc = new Scene(1, mask);
  const S = sc.S;
  const H = 13; // pylon height (m)
  const steel = (ctx: { px: number; py: number }, out: { r: number; g: number; b: number }) => {
    const k = (ctx.px + ctx.py) % 2 ? 0.9 : 1.05;
    out.r = 110 * k; out.g = 114 * k; out.b = 118 * k;
  };
  const m: Material = (ctx, out) => steel(ctx, out);
  const c = S / 2;
  if (!onRoad) {
    // Tapered lattice: four legs leaning in, cross arms at the top.
    const legs: [number, number][] = [[-1.4, -1.4], [1.4, -1.4], [1.4, 1.4], [-1.4, 1.4]];
    for (const [dx, dy] of legs) {
      sc.poly([[c + dx, c + dy, 0], [c + dx * 0.25 + 0.15, c + dy * 0.25, H], [c + dx * 0.25 - 0.15, c + dy * 0.25, H]], m, 'other', undefined, [dx, dy, 0]);
      sc.box(c + dx - 0.15, c + dy - 0.15, 0, c + dx + 0.15, c + dy + 0.15, 0.4, { wall: m });
    }
    sc.box(c - 0.45, c - 0.45, 0, c + 0.45, c + 0.45, H, { wall: m, top: m });
    const alongU = (mask & 0b1010) !== 0 && (mask & 0b0101) === 0;
    if (alongU) sc.box(c - 0.25, c - 3.2, H - 1.4, c + 0.25, c + 3.2, H - 0.9, { wall: m, top: m });
    else sc.box(c - 3.2, c - 0.25, H - 1.4, c + 3.2, c + 0.25, H - 0.9, { wall: m, top: m });
  }
  const img = renderScene(sc, { k: 0, res, outline: !onRoad });
  // Wires: straight 2D lines (with sag) from the pylon top to each connected edge midpoint.
  const proj = (u: number, v: number, zMeters: number) => [img.ox + (u - v) * 32 * res, img.oy + (u + v) * 16 * res - (zMeters / 16) * Z_PX_PER_UNIT * res];
  const zc = [0, 1, 2, 3].map((i) => ((cornerBits >> i) & 1) * STEP_Z * 16);
  const mid = [(zc[0] + zc[1]) / 2, (zc[1] + zc[2]) / 2, (zc[2] + zc[3]) / 2, (zc[3] + zc[0]) / 2];
  const centerZ = (zc[0] + zc[1] + zc[2] + zc[3]) / 4;
  const edge: [number, number][] = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
  for (let d = 0; d < 4; d++) {
    if (!((mask >> d) & 1)) continue;
    for (const off of [-0.18, 0.18]) {
      const perp = d % 2 === 0 ? [off, 0] : [0, off];
      const top = proj(0.5 + perp[0], 0.5 + perp[1], H - 1.1 + centerZ);
      const end = proj(edge[d][0] + perp[0], edge[d][1] + perp[1], H - 1.1 + mid[d] - 0.6);
      drawLine(img, top[0], top[1], end[0], end[1]);
    }
  }
  return img;
}

function drawLine(img: SpriteImage, x0: number, y0: number, x1: number, y1: number): void {
  const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 1.5) + 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const sag = Math.sin(t * Math.PI) * 1.2 * img.res;
    const x = Math.round(x0 + (x1 - x0) * t), y = Math.round(y0 + (y1 - y0) * t + sag);
    if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
    const p = (y * img.w + x) * 4;
    img.pixels[p] = 40; img.pixels[p + 1] = 40; img.pixels[p + 2] = 44; img.pixels[p + 3] = 255;
  }
}

/** Yellow lightning bolt with a dark outline (unpowered building marker). */
export function renderBoltIcon(res: number): SpriteImage {
  return pixelIcon([
    '....XXXX',
    '...XXXX.',
    '..XXXX..',
    '.XXXXXXX',
    '....XXX.',
    '...XXX..',
    '..XXX...',
    '.XX.....',
  ], [255, 220, 40], [60, 30, 10], res);
}

/** Blue water drop with a dark outline (building without water). */
export function renderDropIcon(res: number): SpriteImage {
  return pixelIcon([
    '...XX...',
    '...XX...',
    '..XXXX..',
    '.XXXXXX.',
    '.XXXXXX.',
    'XXXXXXXX',
    '.XXXXXX.',
    '..XXXX..',
  ], [80, 170, 255], [10, 30, 70], res);
}

/** Tiny outlined pixel-art icon; reference point is the bottom center. */
function pixelIcon(shape: string[], fill: number[], edge: number[], res: number): SpriteImage {
  const s = Math.max(1, Math.round(res));
  const W = (shape[0].length + 2) * s, Hh = (shape.length + 2) * s;
  const px = new Uint8ClampedArray(W * Hh * 4);
  const filled = (x: number, y: number) => y >= 0 && y < shape.length && x >= 0 && x < shape[0].length && shape[y][x] === 'X';
  for (let y = -1; y <= shape.length; y++) {
    for (let x = -1; x <= shape[0].length; x++) {
      let col: number[] | null = null;
      if (filled(x, y)) col = fill;
      else if (filled(x - 1, y) || filled(x + 1, y) || filled(x, y - 1) || filled(x, y + 1)) col = edge;
      if (!col) continue;
      for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
        const p = (((y + 1) * s + j) * W + (x + 1) * s + i) * 4;
        px[p] = col[0]; px[p + 1] = col[1]; px[p + 2] = col[2]; px[p + 3] = 255;
      }
    }
  }
  return { w: W, h: Hh, ox: W / 2, oy: Hh, res: s, pixels: px };
}
