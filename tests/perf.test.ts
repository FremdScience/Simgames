import { expect, it } from 'vitest';
import { Engine } from '../src/sim/engine';
import { params } from './helpers';

it('a large map generates and simulates a year quickly', () => {
  const t0 = performance.now();
  const e = Engine.newGame(params({ size: 256, terrain: { mode: 'generated', seed: 5, hills: 0.8, water: 0.5, trees: 0.8 } }));
  const gen = performance.now() - t0;
  e.apply({ type: 'foundCity' });
  const t1 = performance.now();
  for (let i = 0; i < 360; i++) e.tick();
  const year = performance.now() - t1;
  expect(gen).toBeLessThan(3000);
  expect(year).toBeLessThan(1000);
});
