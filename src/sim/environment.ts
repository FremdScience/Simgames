/** Pollution and land value maps, recomputed once a month. */
import { BALANCE } from '../config/balance';
import { isWaterTile, tileCorners } from '../shared/terrain';
import { cityModifiers } from './policy';
import type { CoverageMaps } from './services';
import type { CityState } from './state';

const STAGES = BALANCE.zones.constructionStages;

/** Box blur (separable, radius r) of a float field in place. */
function blur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  const w = 2 * r + 1;
  for (let y = 0; y < n; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * n + Math.min(n - 1, Math.max(0, x))];
    for (let x = 0; x < n; x++) {
      tmp[y * n + x] = acc / w;
      acc += src[y * n + Math.min(n - 1, x + r + 1)] - src[y * n + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < n; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(n - 1, Math.max(0, y)) * n + x];
    for (let y = 0; y < n; y++) {
      out[y * n + x] = acc / w;
      acc += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x];
    }
  }
  return out;
}

export function updatePollution(state: CityState): void {
  const n = state.n;
  const emit = new Float32Array(n * n);
  const P = BALANCE.pollution;
  // Educated cities attract cleaner, high-tech industry.
  const mods = cityModifiers(state);
  const clean = (1 - BALANCE.services.effects.educationCleaner * Math.min(1, state.stats.education / 100)) * Math.max(0.2, 1 + mods.indPollution);
  for (const b of state.buildings.values()) {
    let e = 0;
    if (b.plant) e = BALANCE.power.plants[b.plant].pollution;
    else if (b.zone === 'civic') e = BALANCE.civic[b.kind]?.pollution ?? BALANCE.business[b.kind]?.pollution ?? 0;
    else if (b.stage >= STAGES && !b.abandoned) {
      if (b.zone === 'ind') e = P.industry[b.density] * (0.3 + 0.7 * b.occupancy) * clean;
      else if (b.zone === 'com') e = P.commerce[b.density] * b.occupancy;
    }
    if (e <= 0) continue;
    for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) emit[(b.y + dy) * n + b.x + dx] += e;
  }
  // Car exhaust from congested roads and highways.
  const TP = BALANCE.transport.trafficPollution;
  for (let i = 0; i < n * n; i++) if (state.traffic[i]) emit[i] += Math.min(2, state.traffic[i] / 128) * TP;
  // Two blur passes ≈ a soft gaussian plume; scale so a lone factory still reads clearly nearby.
  const r = P.spread;
  const spread = blur(blur(emit, n, r), n, r);
  const k = (2 * r + 1) * 0.9;
  const allK = Math.max(0.3, 1 + mods.pollution);
  for (let i = 0; i < n * n; i++) state.pollution[i] = Math.min(255, Math.round(spread[i] * k * allK));
}

export function updateLandValue(state: CityState, cov: CoverageMaps | null = null): void {
  const E = BALANCE.services.effects;
  const lvBonus = cityModifiers(state).landValue;
  const n = state.n;
  const L = BALANCE.landValue;
  const WL = state.waterLevel;
  // Distance to water (multi-source BFS, capped).
  const dist = new Uint8Array(n * n).fill(255);
  const queue = new Int32Array(n * n);
  let head = 0, tail = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (isWaterTile(state, x, y)) { dist[y * n + x] = 0; queue[tail++] = y * n + x; }
  }
  while (head < tail) {
    const ti = queue[head++];
    const d = dist[ti];
    if (d >= L.waterReach) continue;
    const x = ti % n, y = (ti - x) / n;
    for (const nb of [x > 0 ? ti - 1 : -1, x < n - 1 ? ti + 1 : -1, y > 0 ? ti - n : -1, y < n - 1 ? ti + n : -1]) {
      if (nb >= 0 && dist[nb] > d + 1) { dist[nb] = d + 1; queue[tail++] = nb; }
    }
  }
  // Downtown: centroid of commercial jobs.
  let cx = n / 2, cy = n / 2, wsum = 0, sx = 0, sy = 0;
  for (const b of state.buildings.values()) {
    if (b.zone !== 'com' || b.abandoned) continue;
    const w = b.capacity * b.occupancy;
    sx += (b.x + b.size / 2) * w; sy += (b.y + b.size / 2) * w; wsum += w;
  }
  const hasDowntown = wsum > 50;
  if (hasDowntown) { cx = sx / wsum; cy = sy / wsum; }
  const reach = n * 0.3;
  const tr = state.trees;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const ti = y * n + x;
      if (dist[ti] === 0) { state.landValue[ti] = 0; continue; }
      const c = tileCorners(state, x, y);
      const h = Math.min(c[0], c[1], c[2], c[3]);
      let v = L.base + Math.min(L.maxHeightBonus, Math.max(0, h - WL) * L.perHeightLevel);
      if (dist[ti] <= L.waterReach) v += L.waterBonus * (1 - (dist[ti] - 1) / L.waterReach);
      let trees = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const tx = x + dx, ty = y + dy;
        if (tx >= 0 && ty >= 0 && tx < n && ty < n && tr[ty * n + tx]) trees++;
      }
      v += L.treeBonus * Math.min(1, trees / 4);
      if (hasDowntown) v += L.downtownBonus * Math.max(0, 1 - Math.hypot(x - cx, y - cy) / reach);
      v -= state.pollution[ti] * L.pollutionWeight;
      v -= state.crime[ti] * E.landValueCrime;
      v += lvBonus;
      if (cov) v += cov.parks[ti] - cov.nuisance[ti] * E.landValueNuisance;
      state.landValue[ti] = Math.max(1, Math.min(255, Math.round(v)));
    }
  }
}
