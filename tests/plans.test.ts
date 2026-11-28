import { describe, expect, it } from 'vitest';
import { lPath, planRoad, planBuilding } from '../src/shared/plans';
import type { MapLayers } from '../src/shared/terrain';
import { checkSlopeInvariant, tileCorners, tileRoadSlope } from '../src/shared/terrain';

function flatMap(n = 16, h = 10): MapLayers {
  return {
    n, waterLevel: 8,
    heights: new Uint8Array((n + 1) ** 2).fill(h),
    trees: new Uint8Array(n * n), transport: new Uint8Array(n * n), bldg: new Uint32Array(n * n), zones: new Uint8Array(n * n), power: new Uint8Array(n * n),
  };
}

describe('lPath', () => {
  it('goes along the longer axis first and marks the corner', () => {
    const p = lPath(0, 0, 4, 2);
    expect(p[0]).toEqual({ x: 0, y: 0, axis: 1 });
    expect(p[4]).toEqual({ x: 4, y: 0, axis: 3 });
    expect(p[p.length - 1]).toEqual({ x: 4, y: 2, axis: 2 });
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
    const w = flatMap(16, 7); // all below sea level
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
  it('rejects uneven ground', () => {
    const m = flatMap();
    const W = m.n + 1;
    m.heights[3 * W + 3] = 11;
    m.heights[4 * W + 4] = 12;
    m.heights[3 * W + 4] = 11;
    expect(planBuilding(m, 2, 2, 3, 50).ok).toBe(false);
  });
});
