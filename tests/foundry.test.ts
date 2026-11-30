import { describe, expect, it } from 'vitest';
import { runJob } from '../src/render/foundry/jobs';
import { GENERATORS } from '../src/render/foundry/buildings';
import * as FX from '../src/render/foundry/disasterArt';
import { FX_FRAMES } from '../src/render/fxFrames';

function opaque(px: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++;
  return n;
}

describe('sprite foundry', () => {
  it('disaster effects render every frame the renderer asks for', () => {
    expect(FX_FRAMES).toMatchObject({ flames: FX.FIRE_FRAMES, smoke: FX.SMOKE_FRAMES, tornado: FX.TORNADO_FRAMES, ufo: FX.UFO_FRAMES, crowd: FX.CROWD_FRAMES });
    const keys = ['fx|rubble|0', 'fx|rubble|3', `fx|flames|3|${FX_FRAMES.flames - 1}`, `fx|smoke|${FX_FRAMES.smoke - 1}`, `fx|tornado|${FX_FRAMES.tornado - 1}`,
      `fx|ufo|${FX_FRAMES.ufo - 1}`, `fx|crowd|${FX_FRAMES.crowd - 1}`, ...[0, 1].flatMap((f) => [`fx|unit|fire|${f}`, `fx|unit|police|${f}`])];
    for (const k of keys) {
      const [img] = runJob(k, 1);
      let lit = 0;
      for (let i = 3; i < img.pixels.length; i += 4) if (img.pixels[i]) lit++;
      expect(lit, k).toBeGreaterThan(20);
    }
  });

  it('renders every ground sprite type with content', () => {
    for (const key of ['t|0|grass|0', 't|5|rock|1', 't|9|sand|2', 'r|10|0', 'r|5|3', 'r|15|9', 'f|6', 'tr|3|0|1', 'tr|4|1|2']) {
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
