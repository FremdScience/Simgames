import { describe, expect, it } from 'vitest';
import { lPath, planRoad, planBuilding } from '../src/shared/plans';
import type { MapLayers } from '../src/shared/terrain';
import { blankLayers, checkSlopeInvariant, tileCorners, tileRoadSlope } from '../src/shared/terrain';

function flatMap(n = 16, h = 10): MapLayers {
  return {
    n, waterLevel: 8,
    heights: new Uint8Array((n + 1) ** 2).fill(h),
    trees: new Uint8Array(n * n), ...blankLayers(n),
  };
}

describe('lPath', () => {
  it('goes along the longer axis first and marks the corner', () => {
    const p = lPath(0, 0, 4, 2);
    expect(p[0]).toEqual({ x: 0, y: 0, axis: 1, dir: 1 });
    expect(p[4]).toEqual({ x: 4, y: 0, axis: 3, dir: 2 });
    expect(p[p.length - 1]).toEqual({ x: 4, y: 2, axis: 2, dir: 2 });
    expect(p.length).toBe(7);
  });
  it('handles straight and single-tile paths', () => {
    expect(lPath(3, 3, 3, 3)).toEqual([{ x: 3, y: 3, axis: 3 }]);
    expect(lPath(2, 5, 2, 1).map((t) => t.y)).toEqual([5, 4, 3, 2, 1]);
    expect(lPath(5, 1, 1, 1).map((t) => t.x)).toEqual([5, 4, 3, 2, 1]);
  });
});

describe('planRoad', () => {
  it('costs one road per new tile on flat land', () => {
    const m = flatMap();
    const p = planRoad(m, 1, 1, 6, 1);
    expect(p.ok).toBe(true);
    expect(p.tiles.length).toBe(6);
    expect(p.cost).toBe(60);
    expect(p.heights.size).toBe(0);
  });

  it('grades a bumpy tile into a ramp along the road', () => {
    const m = flatMap();
    const W = m.n + 1;
    m.heights[2 * W + 3] = 11; // raise one corner -> single-corner slope
    const p = planRoad(m, 1, 2, 6, 2);
    expect(p.ok).toBe(true);
    expect(p.heights.size).toBeGreaterThan(0);
    const h = m.heights.slice();
    for (const [ci, v] of p.heights) h[ci] = v;
    expect(checkSlopeInvariant(m.n, h)).toBe(true);
    for (const t of p.tiles) {
      const s = tileRoadSlope(tileCorners({ n: m.n, heights: h }, t.x, t.y));
      expect(s === 0 || s === 1).toBe(true);
    }
  });

  it('refuses to cross water or buildings', () => {
    const m = flatMap();
    m.bldg[1 * m.n + 4] = 7;
    expect(planRoad(m, 1, 1, 6, 1).ok).toBe(false);
    const w = flatMap(16, 7); // all below sea level: a bridge needs land at both ends
    expect(planRoad(w, 1, 1, 3, 1).ok).toBe(false);
  });

  it('existing road tiles are free', () => {
    const m = flatMap();
    m.transport[1 * m.n + 2] = 1;
    const p = planRoad(m, 1, 1, 3, 1);
    expect(p.cost).toBe(20);
  });
});

describe('planBuilding', () => {
  it('fits on flat empty land and faces an adjacent road', () => {
    const m = flatMap();
    m.transport[5 * m.n + 3] = 1; // road at (3,5), i.e. +y side of a 2x2 at (2,3)
    const p = planBuilding(m, 2, 3, 2, 50);
    expect(p.ok).toBe(true);
    expect(p.facing).toBe(2);
    expect(p.cost).toBe(200);
  });
  it('levels sloped ground automatically, for a fee', () => {
    const m = flatMap(24);
    const W = m.n + 1;
    // A hillside rising one level per tile across the site.
    for (let cy = 0; cy <= m.n; cy++) for (let cx = 0; cx <= m.n; cx++) m.heights[cy * W + cx] = 10 + Math.min(6, cx);
    const p = planBuilding(m, 2, 4, 3, 50);
    expect(p.ok).toBe(true);
    expect(p.heights.size).toBeGreaterThan(0);
    expect(p.levelCost).toBeGreaterThan(0);
    expect(p.cost).toBe(9 * 50 + p.levelCost);
    const h = m.heights.slice();
    for (const [ci, v] of p.heights) h[ci] = v;
    expect(checkSlopeInvariant(m.n, h)).toBe(true);
    let lo = 255, hi = 0;
    for (let cy = 4; cy <= 7; cy++) for (let cx = 2; cx <= 5; cx++) { lo = Math.min(lo, h[cy * W + cx]); hi = Math.max(hi, h[cy * W + cx]); }
    expect(hi - lo).toBeLessThanOrEqual(1);
    expect(p.baseHeight).toBe(hi);
  });

  it('keeps ground beside roads in place, using a deeper foundation if it must', () => {
    const m = flatMap(24);
    const W = m.n + 1;
    for (let cy = 0; cy <= m.n; cy++) for (let cx = 0; cx <= m.n; cx++) m.heights[cy * W + cx] = 10 + Math.min(6, cx);
    // A road runs up the hill right along the site's north edge.
    for (let x = 0; x < m.n; x++) m.transport[3 * m.n + x] = 1;
    const p = planBuilding(m, 2, 4, 3, 50);
    expect(p.ok).toBe(true);
    for (let cx = 0; cx <= m.n; cx++) expect(p.heights.has(4 * W + cx)).toBe(false); // road-edge corners untouched
  });
});
