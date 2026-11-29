// Visual check for Phase 3 network sprites. Only runs with PREVIEW=1.
import { it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Canvas } from './png';

const DIR = new URL('../scratch/preview', import.meta.url).pathname;
import { renderTerrainTile, renderWaterTile } from '../src/render/foundry/ground';
import { renderBridge, renderHighway, renderOnRamp, renderRailTile, renderRoadKindTile, renderVehicle } from '../src/render/foundry/network';
import { renderDropIcon } from '../src/render/foundry/utility';

it.runIf(process.env.PREVIEW === '1')('network sprites preview', () => {
  const res = 2;
  const cv = new Canvas(1100, 760, [60, 64, 70]);
  const tile = (img: any, x: number, y: number) => cv.draw(img, x - img.ox, y - img.oy);
  // Row 1: road kinds straight/junction, one-way arrows, crossing.
  const items = [
    renderRoadKindTile(0b1010, 0, 1, -1, 0, res), renderRoadKindTile(0b1010, 0, 2, -1, 0, res), renderRoadKindTile(0b1010, 0, 3, -1, 0, res),
    renderRoadKindTile(0b1010, 0, 4, 1, 0, res), renderRoadKindTile(0b0101, 0, 4, 2, 0, res), renderRoadKindTile(0b1111, 0, 3, -1, 0, res),
    renderRoadKindTile(0b1010, 0, 1, -1, 2, res),
  ];
  items.forEach((img, i) => { tile(renderTerrainTile(0, 'grass', 0, res), 80 + i * 140, 60); tile(img, 80 + i * 140, 60); });
  // Row 2: rail straight, curves, cross, sloped.
  const rails = [renderRailTile(0b1010, 0, res), renderRailTile(0b0101, 0, res), renderRailTile(0b0110, 0, res), renderRailTile(0b1001, 0, res), renderRailTile(0b1111, 0, res), renderRailTile(0b1010, 0b0011, res)];
  rails.forEach((img, i) => { tile(renderTerrainTile(i === 5 ? 0b0011 : 0, 'grass', 0, res), 80 + i * 140, 200); tile(img, 80 + i * 140, 200); });
  // Row 3: bridges over water.
  for (let i = 0; i < 4; i++) {
    const [k, a] = [[1, 1], [3, 2], [9, 1], [2, 2]][i];
    tile(renderWaterTile(0, 0, res), 80 + i * 140, 360);
    tile(renderBridge(k, a, res), 80 + i * 140, 360);
  }
  // Row 4: highway pieces (with a road below one) and on-ramps.
  const hw = [[0b1010, 0, true], [0b0101, 0, true], [0b0110, 0, true], [0b1111, 0, false], [0b1010, 0b0011, true]] as const;
  hw.forEach(([m, b, p], i) => {
    tile(renderTerrainTile(b, 'grass', 0, res), 80 + i * 140, 560);
    if (!p) tile(renderRoadKindTile(0b0101, 0, 1, -1, 0, res), 80 + i * 140, 560);
    tile(renderHighway(m, b, p, res), 80 + i * 140, 560);
  });
  tile(renderTerrainTile(0, 'grass', 0, res), 800, 560);
  tile(renderRoadKindTile(0b1010, 0, 1, -1, 0, res), 800, 560);
  tile(renderOnRamp(1, 0, res), 800, 560);
  tile(renderTerrainTile(0, 'grass', 0, res), 940, 560);
  tile(renderRoadKindTile(0b0101, 0, 1, -1, 0, res), 940, 560);
  tile(renderOnRamp(0, 0, res), 940, 560);
  // Row 5: vehicles.
  for (let k = 0; k < 6; k++) for (let a = 1; a <= 2; a++) tile(renderVehicle(k, k + a, a, res), 60 + (k * 2 + a - 1) * 85, 720);
  tile(renderDropIcon(res), 1060, 720);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(`${DIR}/network.png`, cv.png());
});
