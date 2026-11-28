/**
 * Sprite jobs: a string key fully describes a sprite, so results can be cached
 * and generated in any worker. Runs in foundry workers (and tests).
 */
import { renderBuilding } from './buildings';
import { type TerrainMat, WATER_FRAMES, renderFoundation, renderRoadTile, renderTerrainTile, renderWaterTile } from './ground';
import type { SpriteImage } from './scene';
import { type TreeType, renderTreeTile } from './trees';

/**
 * Key formats:
 *   t|bits|mat|variant      terrain tile
 *   w|lowMask|noFoam        water tile (returns WATER_FRAMES images)
 *   r|mask|rampDir          road decal
 *   f|lowBits               foundation
 *   tr|density|type|variant tree cluster
 *   b|kind|size|variant|k   building
 */
export function runJob(key: string, res: number): SpriteImage[] {
  const p = key.split('|');
  switch (p[0]) {
    case 't': return [renderTerrainTile(+p[1], p[2] as TerrainMat, +p[3], res)];
    case 'w': return Array.from({ length: WATER_FRAMES }, (_, f) => renderWaterTile(+p[1], f, res, +p[2]));
    case 'r': return [renderRoadTile(+p[1], +p[2], res)];
    case 'f': return [renderFoundation(+p[1], res)];
    case 'tr': return [renderTreeTile(+p[1], +p[2] as TreeType, +p[3], res)];
    case 'b': return [renderBuilding(p[1], +p[2], +p[3], +p[4], res)];
    default: throw new Error(`Unknown sprite key ${key}`);
  }
}
