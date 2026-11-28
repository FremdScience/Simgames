/** Tree cluster sprites (one tile each), by density 1..4 and forest type. */
import { Rng } from '../../shared/rng';
import { type RGB, jitter } from './color';
import { bark, foliage } from './materials';
import { Scene, type SpriteImage, renderScene } from './scene';

export type TreeType = 0 | 1 | 2; // 0 deciduous, 1 conifer, 2 mixed
export const TREE_VARIANTS = 4;

const LEAF: RGB[] = [[78, 128, 52], [92, 140, 58], [66, 114, 44], [104, 148, 62], [84, 120, 48]];
const NEEDLE: RGB[] = [[48, 92, 56], [58, 102, 60], [42, 82, 52], [64, 108, 66]];

export function addTree(sc: Scene, rng: Rng, x: number, y: number, conifer: boolean, scaleK = 1): void {
  if (conifer) {
    const h = rng.range(8, 12) * scaleK;
    const r = Math.min(3.2, h * rng.range(0.28, 0.34));
    const c = jitter(rng.pick(NEEDLE), 0.15, rng.next());
    sc.cylinder(x, y, 0, h * 0.2, 0.26 * scaleK, bark());
    const tiers = 3;
    for (let i = 0; i < tiers; i++) {
      const z0 = h * (0.1 + i * 0.22);
      const rr = r * (1 - i * 0.22);
      sc.cone(x, y, z0, h * 0.45, rr, foliage(c, 31 + i));
    }
  } else {
    const r = Math.min(3.2, rng.range(2.5, 3.3) * scaleK);
    const h = r * rng.range(2.3, 2.8);
    const c = jitter(rng.pick(LEAF), 0.18, rng.next());
    sc.cylinder(x, y, 0, h - r * 1.4, 0.3 * scaleK, bark());
    sc.ellipsoid(x, y, h - r * 0.95, r, r, r * 0.95, foliage(c, 7));
    if (rng.chance(0.6)) {
      const a = rng.range(0, Math.PI * 2);
      sc.ellipsoid(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, h - r * 1.1, r * 0.7, r * 0.7, r * 0.65, foliage(jitter(c, 0.1, rng.next()), 9));
    }
  }
}

export function renderTreeTile(density: number, type: TreeType, variant: number, res: number): SpriteImage {
  const rng = new Rng(density * 1000 + type * 100 + variant * 7 + 3);
  const sc = new Scene(1, variant);
  const count = [0, 1, 2, 4, 6][Math.max(0, Math.min(4, density))] + (density > 1 ? rng.int(0, 1) : 0);
  const placed: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    let x = 8, y = 8;
    for (let tries = 0; tries < 20; tries++) {
      x = rng.range(3.6, 12.4);
      y = rng.range(3.6, 12.4);
      if (placed.every(([px, py]) => Math.hypot(px - x, py - y) > 4)) break;
    }
    placed.push([x, y]);
  }
  // Draw back-to-front isn't needed (z-buffer), but keep order stable.
  for (const [x, y] of placed) {
    const conifer = type === 1 || (type === 2 && rng.chance(0.5));
    addTree(sc, rng, x, y, conifer, density === 1 ? 1.1 : 1);
  }
  return renderScene(sc, { k: 0, res, outline: true });
}
