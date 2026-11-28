// Minimal PNG encoder for foundry previews in Node (tests/dev only).
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Encode RGBA (straight alpha) to PNG bytes. */
export function encodePNG(w: number, h: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Simple canvas for compositing premultiplied sprites in previews. */
export class Canvas {
  data: Uint8ClampedArray;
  constructor(public w: number, public h: number, bg: [number, number, number] = [40, 44, 52]) {
    this.data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      this.data[i * 4] = bg[0]; this.data[i * 4 + 1] = bg[1]; this.data[i * 4 + 2] = bg[2]; this.data[i * 4 + 3] = 255;
    }
  }
  /** Draw premultiplied RGBA image with top-left at (x, y). */
  draw(img: { w: number; h: number; pixels: Uint8ClampedArray }, x: number, y: number): void {
    x = Math.round(x); y = Math.round(y);
    for (let j = 0; j < img.h; j++) {
      const ty = y + j;
      if (ty < 0 || ty >= this.h) continue;
      for (let i = 0; i < img.w; i++) {
        const tx = x + i;
        if (tx < 0 || tx >= this.w) continue;
        const s = (j * img.w + i) * 4;
        const a = img.pixels[s + 3] / 255;
        if (a === 0) continue;
        const d = (ty * this.w + tx) * 4;
        this.data[d] = img.pixels[s] + this.data[d] * (1 - a);
        this.data[d + 1] = img.pixels[s + 1] + this.data[d + 1] * (1 - a);
        this.data[d + 2] = img.pixels[s + 2] + this.data[d + 2] * (1 - a);
      }
    }
  }
  png(): Uint8Array {
    return encodePNG(this.w, this.h, this.data);
  }
}

/** Nearest-neighbor upscale of a canvas (for inspecting pixel art). */
export function upscale(c: Canvas, k: number): Canvas {
  const out = new Canvas(c.w * k, c.h * k);
  for (let y = 0; y < out.h; y++) {
    for (let x = 0; x < out.w; x++) {
      const s = (Math.floor(y / k) * c.w + Math.floor(x / k)) * 4;
      const d = (y * out.w + x) * 4;
      out.data[d] = c.data[s]; out.data[d + 1] = c.data[s + 1]; out.data[d + 2] = c.data[s + 2]; out.data[d + 3] = 255;
    }
  }
  return out;
}
