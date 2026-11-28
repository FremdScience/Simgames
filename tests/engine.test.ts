import { describe, expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { checkSlopeInvariant, isWaterTile } from '../src/shared/terrain';
import { params } from './helpers';

function flatEngine(over = {}) {
  return Engine.newGame(params({ terrain: { mode: 'flat', seed: 1, hills: 0, water: 0, trees: 0 }, ...over }));
}

describe('engine: terraform phase', () => {
  it('terraforming is free before founding and keeps the invariant', () => {
    const e = Engine.newGame(params());
    const funds = e.state.funds;
    for (let i = 0; i < 6; i++) expect(e.apply({ type: 'terraform', op: 'raise', cx: 30, cy: 30, radius: 2 }).ok).toBe(true);
    expect(e.apply({ type: 'terraform', op: 'lower', cx: 10, cy: 10, radius: 3 }).ok).toBe(true);
    expect(e.state.funds).toBe(funds);
    expect(checkSlopeInvariant(e.state.n, e.state.heights)).toBe(true);
  });

  it('roads require a founded city', () => {
    const e = flatEngine();
    expect(e.apply({ type: 'road', x0: 1, y0: 1, x1: 5, y1: 1 }).ok).toBe(false);
    e.apply({ type: 'foundCity' });
    expect(e.apply({ type: 'road', x0: 1, y0: 1, x1: 5, y1: 1 }).ok).toBe(true);
  });

  it('water tool floods land and drowns trees', () => {
    const e = flatEngine();
    e.apply({ type: 'trees', op: 'add', x: 20, y: 20, radius: 2 });
    expect(e.state.trees[20 * e.state.n + 20]).toBeGreaterThan(0);
    e.apply({ type: 'terraform', op: 'water', cx: 20, cy: 20, radius: 3 });
    expect(isWaterTile(e.state, 20, 20)).toBe(true);
    expect(e.state.trees[20 * e.state.n + 20]).toBe(0);
  });
});

describe('engine: building and money', () => {
  it('charges for roads and refunds on undo', () => {
    const e = flatEngine();
    e.apply({ type: 'foundCity' });
    const f0 = e.state.funds;
    const r = e.apply({ type: 'road', x0: 2, y0: 2, x1: 11, y1: 2 });
    expect(r.ok).toBe(true);
    expect(e.state.funds).toBe(f0 - 100);
    expect(e.apply({ type: 'undo' }).ok).toBe(true);
    expect(e.state.funds).toBe(f0);
    expect(e.state.transport.every((v) => v === 0)).toBe(true);
  });

  it('cannot build what it cannot afford', () => {
    const e = flatEngine({ difficulty: 'hard' });
    e.apply({ type: 'foundCity' });
    e.state.funds = 25;
    expect(e.apply({ type: 'road', x0: 0, y0: 0, x1: 10, y1: 0 }).ok).toBe(false);
    expect(e.state.funds).toBe(25);
  });

  it('sandbox never spends money', () => {
    const e = flatEngine({ difficulty: 'sandbox' });
    e.apply({ type: 'foundCity' });
    const f0 = e.state.funds;
    e.apply({ type: 'road', x0: 0, y0: 0, x1: 30, y1: 0 });
    for (let i = 0; i < 400; i++) e.tick();
    expect(e.state.funds).toBe(f0);
  });

  it('places buildings, bulldozes them, and undoes the bulldoze', () => {
    const e = flatEngine();
    e.apply({ type: 'foundCity' });
    expect(e.apply({ type: 'plop', zone: 'res', density: 1, x: 5, y: 5, size: 2 }).ok).toBe(true);
    expect(e.state.buildings.size).toBe(1);
    expect(e.apply({ type: 'plop', zone: 'com', density: 1, x: 6, y: 6, size: 1 }).ok).toBe(false);
    expect(e.apply({ type: 'bulldoze', x0: 6, y0: 6, x1: 6, y1: 6 }).ok).toBe(true);
    expect(e.state.buildings.size).toBe(0);
    expect(e.state.bldg.every((v) => v === 0)).toBe(true);
    e.apply({ type: 'undo' });
    expect(e.state.buildings.size).toBe(1);
    expect(e.state.bldg[5 * e.state.n + 5]).not.toBe(0);
  });

  it('merges a brush stroke into one undo step', () => {
    const e = flatEngine();
    const h0 = e.state.heights.slice();
    for (let i = 0; i < 4; i++) e.apply({ type: 'terraform', op: 'raise', cx: 20, cy: 20, radius: 1, stroke: 7 });
    expect(e.apply({ type: 'undo' }).ok).toBe(true);
    expect(Buffer.from(e.state.heights).equals(Buffer.from(h0))).toBe(true);
    expect(e.canUndo()).toBe(false);
  });

  it('keeps at most 10 undo steps', () => {
    const e = flatEngine();
    e.apply({ type: 'foundCity' });
    for (let i = 0; i < 15; i++) e.apply({ type: 'road', x0: 0, y0: i * 2, x1: 5, y1: i * 2 });
    let undos = 0;
    while (e.apply({ type: 'undo' }).ok) undos++;
    expect(undos).toBe(10);
  });
});

describe('engine: time', () => {
  it('advances months and charges road maintenance', () => {
    const e = flatEngine();
    e.apply({ type: 'foundCity' });
    e.apply({ type: 'road', x0: 0, y0: 0, x1: 49, y1: 0 });
    const f0 = e.state.funds;
    for (let i = 0; i < 360; i++) e.tick();
    expect(e.stats('medium').year).toBe(1951);
    expect(e.state.history.length).toBe(12);
    expect(e.state.funds).toBeCloseTo(f0 - 50 * 1.2, 0);
    expect(e.takeYearStarts()).toEqual([1951]);
  });

  it('time does not pass before founding', () => {
    const e = flatEngine();
    for (let i = 0; i < 100; i++) e.tick();
    expect(e.state.day).toBe(0);
  });
});

describe('engine: deltas', () => {
  it('reports changed tiles and buildings in order', () => {
    const e = flatEngine();
    e.apply({ type: 'foundCity' });
    e.takeDelta();
    e.apply({ type: 'plop', zone: 'ind', density: 2, x: 3, y: 3, size: 1 });
    e.apply({ type: 'undo' });
    const d = e.takeDelta()!;
    expect(d.buildings.map((o) => o.op)).toEqual(['add', 'remove']);
    expect(Array.from(d.tileIdx)).toContain(3 * e.state.n + 3);
    expect(e.takeDelta()).toBeNull();
  });
});
