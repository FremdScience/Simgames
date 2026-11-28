import { describe, expect, it } from 'vitest';
import { generateTerrain, enforceSlopeInvariant } from '../src/sim/terrain/generate';
import { checkSlopeInvariant, HeightOverlay, propagateTargets, isWaterTile, tileCorners } from '../src/shared/terrain';
import { BALANCE } from '../src/config/balance';

describe('terrain generation', () => {
  it('is deterministic for a seed', () => {
    const p = { mode: 'generated' as const, seed: 99, hills: 0.6, water: 0.4, trees: 0.5 };
    const a = generateTerrain(64, p);
    const b = generateTerrain(64, p);
    expect(Buffer.from(a.heights).equals(Buffer.from(b.heights))).toBe(true);
    expect(Buffer.from(a.trees).equals(Buffer.from(b.trees))).toBe(true);
    const c = generateTerrain(64, { ...p, seed: 100 });
    expect(Buffer.from(a.heights).equals(Buffer.from(c.heights))).toBe(false);
  });

  it('always satisfies the slope invariant', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const t = generateTerrain(96, { mode: 'generated', seed, hills: 1, water: 0.6, trees: 1 });
      expect(checkSlopeInvariant(96, t.heights)).toBe(true);
    }
  });

  it('respects the water slider', () => {
    const n = 96;
    const count = (water: number) => {
      const t = generateTerrain(n, { mode: 'generated', seed: 7, hills: 0.5, water, trees: 0 });
      let w = 0;
      const m = { n, heights: t.heights, waterLevel: BALANCE.map.waterLevel };
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (isWaterTile(m, x, y)) w++;
      return w / (n * n);
    };
    expect(count(0)).toBe(0);
    expect(count(0.8)).toBeGreaterThan(count(0.2));
  });

  it('every tile is cleanly land or water', () => {
    const n = 96;
    const t = generateTerrain(n, { mode: 'generated', seed: 3, hills: 0.8, water: 0.5, trees: 0 });
    const WL = BALANCE.map.waterLevel;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const c = tileCorners({ n, heights: t.heights }, x, y);
      const lo = Math.min(...c);
      const hi = Math.max(...c);
      if (lo < WL) expect(hi).toBeLessThanOrEqual(WL);
    }
  });

  it('flat maps are flat with no trees', () => {
    const t = generateTerrain(32, { mode: 'flat', seed: 1, hills: 1, water: 1, trees: 1 });
    expect(new Set(t.heights).size).toBe(1);
    expect(t.trees.every((v) => v === 0)).toBe(true);
  });

  it('enforceSlopeInvariant fixes arbitrary input', () => {
    const n = 20;
    const h = new Uint8Array((n + 1) ** 2);
    for (let i = 0; i < h.length; i++) h[i] = (i * 7919) % 40;
    enforceSlopeInvariant(n, h);
    expect(checkSlopeInvariant(n, h)).toBe(true);
  });

  it('propagateTargets keeps the invariant and respects locks', () => {
    const n = 16;
    const h = new Uint8Array((n + 1) ** 2).fill(10);
    const hv = new HeightOverlay(h);
    const W = n + 1;
    const r = propagateTargets(n, 48, hv, new Map([[8 * W + 8, 15]]), () => false);
    expect(r.ok).toBe(true);
    for (const [ci, v] of hv.changes) h[ci] = v;
    expect(checkSlopeInvariant(n, h)).toBe(true);
    expect(h[8 * W + 8]).toBe(15);
    expect(h[8 * W + 10]).toBe(13);
    // A lock in the way blocks the change.
    const h2 = new Uint8Array((n + 1) ** 2).fill(10);
    const r2 = propagateTargets(n, 48, new HeightOverlay(h2), new Map([[8 * W + 8, 15]]), (ci) => ci === 8 * W + 9);
    expect(r2.ok).toBe(false);
  });
});
