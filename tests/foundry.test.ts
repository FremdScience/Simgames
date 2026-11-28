import { describe, expect, it } from 'vitest';
import { runJob } from '../src/render/foundry/jobs';
import { GENERATORS } from '../src/render/foundry/buildings';

function opaque(px: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++;
  return n;
}

describe('sprite foundry', () => {
  it('renders every ground sprite type with content', () => {
    for (const key of ['t|0|grass|0', 't|5|rock|1', 't|9|sand|2', 'r|10|-1', 'r|5|1', 'r|15|-1', 'f|6', 'tr|3|0|1', 'tr|4|1|2']) {
      const [img] = runJob(key, 1);
      expect(img.w).toBeGreaterThan(0);
      expect(opaque(img.pixels)).toBeGreaterThan(50);
    }
    const water = runJob('w|15|0', 1);
    expect(water.length).toBe(6);
    expect(opaque(water[0].pixels)).toBeGreaterThan(500);
  });

  it('is deterministic (same key -> identical pixels)', () => {
    const a = runJob('b|res-1|1|3|0', 1)[0];
    const b = runJob('b|res-1|1|3|0', 1)[0];
    expect(Buffer.from(a.pixels).equals(Buffer.from(b.pixels))).toBe(true);
  });

  it('every registered building kind renders at each size and rotation', () => {
    for (const g of Object.values(GENERATORS)) {
      for (const size of g.sizes) {
        for (const k of [0, 1]) {
          const img = runJob(`b|${g.kind}|${size}|${k}|${k}`, 1)[0];
          expect(img.w).toBe(size * 64);
          expect(opaque(img.pixels)).toBeGreaterThan(size * size * 200);
        }
      }
    }
  });

  it('terrain tiles join without gaps (expanded diamond covers its edges)', () => {
    const img = runJob('t|0|grass|0', 1)[0];
    // Pixel just inside each diamond corner must be opaque.
    const at = (x: number, y: number) => img.pixels[(Math.round(y) * img.w + Math.round(x)) * 4 + 3];
    expect(at(img.ox, img.oy + 0.5)).toBe(255);
    expect(at(img.ox + 31, img.oy + 16)).toBe(255);
    expect(at(img.ox - 31, img.oy + 16)).toBe(255);
    expect(at(img.ox, img.oy + 31)).toBe(255);
  });
});
