/** Small top-down map image used for save slot thumbnails and the new-game preview. */
import { isWaterTile, type MapLayers, tileCorners } from '../shared/terrain';

export function renderMinimap(m: MapLayers, size = 128): HTMLCanvasElement {
  const n = m.n;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const WL = m.waterLevel;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = Math.floor((px / size) * n), y = Math.floor((py / size) * n);
      const ti = y * n + x;
      const c = tileCorners(m, x, y);
      const h = (c[0] + c[1] + c[2] + c[3]) / 4;
      // Simple hill shading from the corner slope.
      const shade = 1 + ((c[3] + c[0]) - (c[1] + c[2])) * 0.06;
      let r: number, g: number, b: number;
      if (isWaterTile(m, x, y)) {
        const d = Math.min(1, (WL - h) / 6);
        r = 70 - d * 30; g = 130 - d * 40; b = 180 - d * 30;
      } else if (m.bldg[ti]) {
        r = 190; g = 170; b = 150;
      } else if (m.transport[ti]) {
        r = 80; g = 80; b = 84;
      } else {
        const t = Math.min(1, (h - WL) / 30);
        r = 100 + t * 70; g = 150 - t * 20; b = 60 + t * 50;
        if (m.trees[ti]) { r *= 0.7; g *= 0.82; b *= 0.7; }
        r *= shade; g *= shade; b *= shade;
      }
      const i = (py * size + px) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}
