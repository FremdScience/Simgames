/**
 * Sprite jobs: a string key fully describes a sprite, so results can be cached
 * and generated in any worker. Runs in foundry workers (and tests).
 */
import { renderBuilding } from './buildings';
import { type TerrainMat, WATER_FRAMES, renderFoundation, renderRoadTile, renderTerrainTile, renderWaterTile } from './ground';
import type { SpriteImage } from './scene';
import { type TreeType, renderTreeTile } from './trees';
import { renderBoltIcon, renderDropIcon, renderPowerLine, renderZoneTile } from './utility';
import { renderBridge, renderHighway, renderOnRamp, renderRailTile, renderRoadKindTile, renderVehicle } from './network';
import { renderCrowd, renderFlames, renderRubble, renderSmoke, renderTornado, renderUfo, renderUnit } from './disasterArt';
import { renderConstruction } from './buildings/construction';

/**
 * Key formats:
 *   t|bits|mat|variant      terrain tile
 *   w|lowMask|noFoam        water tile (returns WATER_FRAMES images)
 *   r|mask|bits[|code|arrow|rail]  road decal (code: 1 road 2 street 3 avenue 4 one-way)
 *   rl|mask|bits            rail decal
 *   bd|kind|axis            bridge deck over water (kind: road code, 9 = rail)
 *   hw|mask|bits|pillar     elevated highway piece
 *   or|dir|bits             highway on-ramp
 *   veh|kind|color|axis     vehicle
 *   f|dddd                  foundation (depth in steps below the base per corner T,R,B,L; legacy: f|lowBits)
 *   tr|density|type|variant tree cluster
 *   b|kind|size|variant|k   building
 *   cs|size|stage|density|k construction site
 *   z|code|bits             zone marking
 *   pl|mask|bits|road       power line
 *   icon|bolt / icon|drop   no-power / no-water icons
 *   fx|flames|intensity|frame, fx|smoke|frame, fx|rubble|variant, fx|tornado|frame,
 *   fx|ufo|frame, fx|crowd|frame, fx|unit|kind|frame     disaster effects (Phase 5)
 */
export function runJob(key: string, res: number): SpriteImage[] {
  const p = key.split('|');
  switch (p[0]) {
    case 't': return [renderTerrainTile(+p[1], p[2] as TerrainMat, +p[3], res)];
    case 'w': return Array.from({ length: WATER_FRAMES }, (_, f) => renderWaterTile(+p[1], f, res, +p[2]));
    case 'r': return [p.length > 3 ? renderRoadKindTile(+p[1], +p[2], +p[3], +p[4], +p[5], res) : renderRoadTile(+p[1], +p[2], res)];
    case 'rl': return [renderRailTile(+p[1], +p[2], res)];
    case 'bd': return [renderBridge(+p[1], +p[2], res)];
    case 'hw': return [renderHighway(+p[1], +p[2], p[3] === '1', res)];
    case 'or': return [renderOnRamp(+p[1], +p[2], res)];
    case 'veh': return [renderVehicle(+p[1], +p[2], +p[3], res)];
    case 'f': return [renderFoundation(p[1].length === 4 ? p[1].split('').map(Number) : [0, 1, 2, 3].map((i) => (+p[1] >> i) & 1), res)];
    case 'tr': return [renderTreeTile(+p[1], +p[2] as TreeType, +p[3], res)];
    case 'b': return [renderBuilding(p[1], +p[2], +p[3], +p[4], res)];
    case 'cs': return [renderConstruction(+p[1], +p[2], +p[3], +p[4], res)];
    case 'z': return [renderZoneTile(+p[1], +p[2], res)];
    case 'pl': return [renderPowerLine(+p[1], +p[2], p[3] === '1', res)];
    case 'fx': return [renderFx(p, res)];
    case 'icon': return [p[1] === 'drop' ? renderDropIcon(res) : renderBoltIcon(res)];
    default: throw new Error(`Unknown sprite key ${key}`);
  }
}

function renderFx(p: string[], res: number): SpriteImage {
  switch (p[1]) {
    case 'flames': return renderFlames(+p[2], +p[3], res);
    case 'smoke': return renderSmoke(+p[2], res);
    case 'rubble': return renderRubble(+p[2], res);
    case 'tornado': return renderTornado(+p[2], res);
    case 'ufo': return renderUfo(+p[2], res);
    case 'crowd': return renderCrowd(+p[2], res);
    case 'unit': return renderUnit(p[2] === 'police' ? 'police' : 'fire', +p[3], res);
    default: throw new Error(`Unknown effect ${p.join('|')}`);
  }
}
