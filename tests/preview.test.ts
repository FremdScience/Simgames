// Visual preview of foundry output (writes PNGs). Only runs with PREVIEW=1:
//   PREVIEW=1 PREVIEW_DIR=/some/dir npx vitest run tests/preview.test.ts
import { it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Canvas, upscale } from './png';
import { generateTerrain } from '../src/sim/terrain/generate';
import { BALANCE } from '../src/config/balance';
import type { MapLayers } from '../src/shared/terrain';
import { isWaterTile } from '../src/shared/terrain';
import { renderTerrainTile, renderWaterTile, renderRoadTile } from '../src/render/foundry/ground';
import { renderTreeTile } from '../src/render/foundry/trees';
import { terrainMatFor, terrainVariant, viewSlope, backToFront, viewLowMask, isHalfWater, waterNoFoamMask, roadViewMask, roadRampDir } from '../src/render/tileStyle';
import { isoX, isoY } from '../src/shared/geom';
import type { Rotation } from '../src/shared/types';
import { planRoad } from '../src/shared/plans';
import { GENERATORS, renderBuilding } from '../src/render/foundry/buildings';

const DIR = process.env.PREVIEW_DIR ?? '/tmp/claude-0/preview';
const run = process.env.PREVIEW === '1';

function cache<T>(f: (k: string) => T) {
  const m = new Map<string, T>();
  return (k: string) => { let v = m.get(k); if (!v) { v = f(k); m.set(k, v); } return v; };
}

it.runIf(run)('terrain scene preview', () => {
  mkdirSync(DIR, { recursive: true });
  const n = 40;
  const t = generateTerrain(n, { mode: 'generated', seed: Number(process.env.SEED ?? 4), hills: 0.7, water: 0.45, trees: 0.6 });
  const m: MapLayers = { n, waterLevel: BALANCE.map.waterLevel, heights: t.heights, trees: t.trees, transport: new Uint8Array(n * n), bldg: new Uint32Array(n * n), zones: new Uint8Array(n * n), power: new Uint8Array(n * n) };
  // Lay a couple of roads with grading.
  for (const [x0, y0, x1, y1] of [[2, 20, 37, 20], [18, 3, 18, 36], [5, 10, 30, 30]]) {
    const p = planRoad(m, x0, y0, x1, y1);
    for (const [ci, h] of p.heights) m.heights[ci] = h;
    for (const tl of p.tiles) if (tl.ok && !tl.existing) { m.transport[tl.y * n + tl.x] = 1; m.trees[tl.y * n + tl.x] = 0; }
  }
  const res = Number(process.env.RES ?? 1);
  for (const r of [0, 1] as Rotation[]) {
    const W = Math.ceil(n * 64 * res) + 40, Hh = Math.ceil(n * 32 * res + 400 * res);
    const cv = new Canvas(W, Hh);
    const ox = W / 2, oy = 300 * res;
    const terr = cache((k) => { const [b, mat, v] = k.split('|'); return renderTerrainTile(+b, mat as any, +v, res); });
    const wat = cache((k) => { const [a, b] = k.split('|'); return renderWaterTile(+a, 0, res, +b); });
    const road = cache((k) => { const [mk, rd] = k.split('|'); return renderRoadTile(+mk, +rd, res); });
    const tree = cache((k) => { const [d, ty, v] = k.split('|'); return renderTreeTile(+d, +ty as any, +v, res); });
    const objs: [number, () => void][] = [];
    for (const [u, v, x, y] of backToFront(n, r)) {
      const { bits, min } = viewSlope(m, x, y, r);
      if (isWaterTile(m, x, y)) {
        const lm = viewLowMask(m, x, y, r);
        if (isHalfWater(lm)) {
          const ti = terr(`${bits}|sand|${terrainVariant(x, y)}`);
          cv.draw(ti, ox + isoX(u, v) * res - ti.ox, oy + isoY(u, v, min) * res - ti.oy);
        }
        const img = wat(`${lm}|${waterNoFoamMask(m, x, y, r)}`);
        cv.draw(img, ox + isoX(u, v) * res - img.ox, oy + isoY(u, v, m.waterLevel) * res - img.oy);
        continue;
      }
      const img = terr(`${bits}|${terrainMatFor(m, x, y)}|${terrainVariant(x, y)}`);
      const bx = ox + isoX(u, v) * res, by = oy + isoY(u, v, min) * res;
      cv.draw(img, bx - img.ox, by - img.oy);
      if (m.transport[y * n + x]) {
        const ri = road(`${roadViewMask(m, x, y, r)}|${roadRampDir(m, x, y, r)}`);
        cv.draw(ri, bx - ri.ox, by - ri.oy);
      } else if (m.trees[y * n + x]) {
        const ti = tree(`${m.trees[y * n + x]}|${(x * 7 + y * 3) % 3}|${(x + y) % 4}`);
        objs.push([u + v, () => cv.draw(ti, bx - ti.ox, by - ti.oy)]);
      }
    }
    objs.sort((a, b) => a[0] - b[0]).forEach(([, f]) => f());
    writeFileSync(`${DIR}/terrain-r${r}-res${res}.png`, cv.png());
  }
});

it.runIf(run)('building gallery preview', () => {
  mkdirSync(DIR, { recursive: true });
  const res = Number(process.env.RES ?? 2);
  const only = process.env.KINDS?.split(',');
  for (const g of Object.values(GENERATORS)) {
    if (only && !only.includes(g.kind)) continue;
    for (const size of g.sizes) {
      const count = Number(process.env.COUNT ?? 6);
      const imgs = Array.from({ length: count }, (_, v) => renderBuilding(g.kind, size, v, v % 4, res));
      const cellW = size * 64 * res + 16;
      const maxH = Math.max(...imgs.map((i) => i.h));
      const cv = new Canvas(cellW * count + 16, maxH + 32, [96, 140, 70]);
      imgs.forEach((img, i) => cv.draw(img, 16 + i * cellW, 16 + maxH - img.h));
      const z = Number(process.env.ZOOM ?? 1);
      writeFileSync(`${DIR}/bldg-${g.kind}-s${size}.png`, (z > 1 ? upscale(cv, z) : cv).png());
    }
  }
});
