/**
 * Building generator registry. Each generator builds a Scene for a given kind,
 * footprint size and variant index; renderBuilding turns it into a sprite.
 */
import { Rng, hashString } from '../../../shared/rng';
import { Scene, type SpriteImage, renderScene } from '../scene';
import { RES_GENERATORS } from './residential';
import { COM_GENERATORS } from './commercial';
import { IND_GENERATORS } from './industrial';
import { CIVIC_GENERATORS } from './civic';
import { SERVICE_GENERATORS } from './services';
import { TRANSPORT_GENERATORS } from './transport';
import { BUSINESS_GENERATORS } from './business';
import { REWARD_GENERATORS } from './rewards';

export interface BuildingGenerator {
  kind: string;
  /** Footprint sizes this kind can grow at. */
  sizes: number[];
  /** Number of distinct visual variants per size. */
  variants: number;
  build: (sc: Scene, rng: Rng, size: number, variant: number) => void;
}

export const GENERATORS: Record<string, BuildingGenerator> = {};
for (const g of [...RES_GENERATORS, ...COM_GENERATORS, ...IND_GENERATORS, ...CIVIC_GENERATORS, ...SERVICE_GENERATORS, ...TRANSPORT_GENERATORS, ...BUSINESS_GENERATORS, ...REWARD_GENERATORS]) GENERATORS[g.kind] = g;

export function variantIndex(kind: string, variant: number): number {
  const g = GENERATORS[kind];
  return g ? variant % g.variants : 0;
}

/**
 * Render a building. k = quarter turns from model frame (front +y) to view.
 * The sprite's (ox, oy) is the footprint's view-top corner at the base height.
 */
export function renderBuilding(kind: string, size: number, variant: number, k: number, res: number, lights = false): SpriteImage {
  const g = GENERATORS[kind];
  const v = g ? variant % g.variants : 0;
  const seed = hashString(`${kind}|${size}|${v}`);
  const sc = new Scene(size, seed & 0xffff);
  if (g) g.build(sc, new Rng(seed), size, v);
  return renderScene(sc, { k, res, lights });
}
