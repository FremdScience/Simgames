/**
 * Terrain rules shared by the simulation and the renderer (for previews).
 *
 * Heights live on tile corners: an (n+1) x (n+1) grid of integer levels.
 * Invariant: any two corners that touch (including diagonally) differ by at most 1.
 * Consequence: a tile with any corner below sea level has all corners <= sea level,
 * so every tile is cleanly either water or land.
 */

export interface MapLayers {
  n: number;
  waterLevel: number;
  heights: Uint8Array; // (n+1)^2
  trees: Uint8Array; // n^2
  transport: Uint8Array; // n^2
  bldg: Uint32Array; // n^2
  zones: Uint8Array; // n^2
  power: Uint8Array; // n^2
  pipes: Uint8Array; // n^2 (underground)
  rail: Uint8Array; // n^2
  subway: Uint8Array; // n^2 (underground)
  highway: Uint8Array; // n^2 (elevated)
  onramp: Uint8Array; // n^2
  oneway: Uint8Array; // n^2 world dir for one-way roads
  rubble: Uint8Array; // n^2 disaster rubble (1..4 = variant + 1)
}

export function cornerIndex(n: number, cx: number, cy: number): number {
  return cy * (n + 1) + cx;
}

/** Corner heights of tile (x,y): [c0 (x,y), c1 (x+1,y), c2 (x+1,y+1), c3 (x,y+1)] */
export function tileCorners(m: Pick<MapLayers, 'n' | 'heights'>, x: number, y: number): [number, number, number, number] {
  const w = m.n + 1;
  const i = y * w + x;
  return [m.heights[i], m.heights[i + 1], m.heights[i + w + 1], m.heights[i + w]];
}

/** The four corner indices of tile (x,y) in c0..c3 order. */
export function tileCornerIndices(n: number, x: number, y: number): [number, number, number, number] {
  const w = n + 1;
  const i = y * w + x;
  return [i, i + 1, i + w + 1, i + w];
}

export function tileMinHeight(m: Pick<MapLayers, 'n' | 'heights'>, x: number, y: number): number {
  const c = tileCorners(m, x, y);
  return Math.min(c[0], c[1], c[2], c[3]);
}

export function tileMaxHeight(m: Pick<MapLayers, 'n' | 'heights'>, x: number, y: number): number {
  const c = tileCorners(m, x, y);
  return Math.max(c[0], c[1], c[2], c[3]);
}

export function isWaterTile(m: Pick<MapLayers, 'n' | 'heights' | 'waterLevel'>, x: number, y: number): boolean {
  return tileMinHeight(m, x, y) < m.waterLevel;
}

export function inBounds(n: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < n && y < n;
}

/** Axis a road runs along on a tile: 1 = along x, 2 = along y, 3 = both (needs flat). */
export type RoadAxis = 1 | 2 | 3;

/**
 * Classify a tile's slope for road purposes:
 * 0 = flat, 1 = ramp along x (level across y), 2 = ramp along y, -1 = unusable.
 */
export function tileRoadSlope(c: readonly number[]): -1 | 0 | 1 | 2 {
  const [c0, c1, c2, c3] = c;
  if (c0 === c1 && c1 === c2 && c2 === c3) return 0;
  if (c0 === c3 && c1 === c2) return 1; // west edge level, east edge level
  if (c0 === c1 && c3 === c2) return 2; // north edge level, south edge level
  return -1;
}

export function slopeSupportsAxis(slope: -1 | 0 | 1 | 2, axis: RoadAxis): boolean {
  if (slope === 0) return true;
  if (slope === -1) return false;
  return axis === slope;
}

/** Corners shared by tiles: is this corner touched by any locked tile (road/building)? */
export function cornerLockedBy(m: MapLayers, ci: number, isLockedTile: (ti: number) => boolean): boolean {
  const w = m.n + 1;
  const cx = ci % w;
  const cy = (ci - cx) / w;
  for (let dy = -1; dy <= 0; dy++) {
    for (let dx = -1; dx <= 0; dx++) {
      const tx = cx + dx;
      const ty = cy + dy;
      if (tx < 0 || ty < 0 || tx >= m.n || ty >= m.n) continue;
      if (isLockedTile(ty * m.n + tx)) return true;
    }
  }
  return false;
}

/** Empty structure layers for a map of size n (for previews and tests). */
export function blankLayers(n: number): Omit<MapLayers, 'n' | 'waterLevel' | 'heights' | 'trees'> {
  const u8 = () => new Uint8Array(n * n);
  return {
    transport: u8(), zones: u8(), power: u8(), pipes: u8(), rail: u8(), subway: u8(), highway: u8(), onramp: u8(), oneway: u8(), rubble: u8(),
    bldg: new Uint32Array(n * n),
  };
}

export function tileHasStructure(m: Pick<MapLayers, 'transport' | 'bldg' | 'power'> & Partial<Pick<MapLayers, 'rail' | 'highway' | 'rubble'>>, ti: number): boolean {
  return m.transport[ti] !== 0 || m.bldg[ti] !== 0 || m.power[ti] !== 0 || (m.rail?.[ti] ?? 0) !== 0 || (m.highway?.[ti] ?? 0) !== 0
    || (m.rubble?.[ti] ?? 0) !== 0;
}

/**
 * Axis of a linear network on a tile from its 4 neighbors: 1 = along x, 2 = along y,
 * 0 = isolated, 3 = both (junction/corner).
 */
export function networkAxis(layer: Uint8Array, n: number, x: number, y: number): 0 | 1 | 2 | 3 {
  const at = (tx: number, ty: number) => tx >= 0 && ty >= 0 && tx < n && ty < n && layer[ty * n + tx] !== 0;
  const ax = at(x - 1, y) || at(x + 1, y);
  const ay = at(x, y - 1) || at(x, y + 1);
  return ((ax ? 1 : 0) | (ay ? 2 : 0)) as 0 | 1 | 2 | 3;
}

/**
 * Height accessor with an overlay of pending changes, so plans (road grading,
 * terraforming) can be computed without mutating the map, then committed.
 */
export class HeightOverlay {
  changes = new Map<number, number>();
  constructor(public base: Uint8Array) {}
  get(ci: number): number {
    const v = this.changes.get(ci);
    return v === undefined ? this.base[ci] : v;
  }
  set(ci: number, v: number): void {
    if (this.base[ci] === v) this.changes.delete(ci);
    else this.changes.set(ci, v);
  }
}

export interface PropagateResult {
  ok: boolean;
  /** Sum of |delta| over all changed corners (for pricing). */
  totalDelta: number;
  /** First locked corner that would have had to move, if any. */
  blockedAt?: number;
}

/**
 * Pin `targets` to the given heights and move surrounding corners the minimum
 * needed to keep the slope invariant. The result equals clamp(h0, L, U) where
 * L/U are the lower/upper bounds implied by the targets, which is guaranteed
 * valid when the targets are mutually consistent.
 *
 * `isLocked(ci)` marks corners that must not move (under roads/buildings).
 */
export function propagateTargets(
  n: number,
  maxHeight: number,
  hv: HeightOverlay,
  targets: Map<number, number>,
  isLocked: (ci: number) => boolean,
): PropagateResult {
  const w = n + 1;
  const before = new Map<number, number>();
  const record = (ci: number) => {
    if (!before.has(ci)) before.set(ci, hv.get(ci));
  };
  let blockedAt: number | undefined;

  for (const [ci, h] of targets) {
    const clamped = Math.max(0, Math.min(maxHeight, h));
    if (hv.get(ci) !== clamped) {
      if (isLocked(ci)) blockedAt ??= ci;
      record(ci);
      hv.set(ci, clamped);
    }
  }

  // Two monotone passes: raise neighbors that are too low, then lower neighbors that are too high.
  for (const pass of [0, 1]) {
    const queue: number[] = Array.from(targets.keys());
    let head = 0;
    while (head < queue.length) {
      const ci = queue[head++];
      const h = hv.get(ci);
      const cx = ci % w;
      const cy = (ci - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny > n) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx > n) continue;
          const ni = ny * w + nx;
          if (targets.has(ni)) continue;
          const nh = hv.get(ni);
          let want = nh;
          if (pass === 0 && nh < h - 1) want = h - 1;
          if (pass === 1 && nh > h + 1) want = h + 1;
          if (want !== nh) {
            if (isLocked(ni)) blockedAt ??= ni;
            record(ni);
            hv.set(ni, want);
            queue.push(ni);
          }
        }
      }
    }
  }

  let totalDelta = 0;
  for (const [ci, h0] of before) totalDelta += Math.abs(hv.get(ci) - h0);
  return { ok: blockedAt === undefined, totalDelta, blockedAt };
}

/** Verify the slope invariant over the whole map (used by tests and debug). */
export function checkSlopeInvariant(n: number, heights: Uint8Array): boolean {
  const w = n + 1;
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      const h = heights[y * w + x];
      if (x < n && Math.abs(h - heights[y * w + x + 1]) > 1) return false;
      if (y < n && Math.abs(h - heights[(y + 1) * w + x]) > 1) return false;
      if (x < n && y < n && Math.abs(h - heights[(y + 1) * w + x + 1]) > 1) return false;
      if (x > 0 && y < n && Math.abs(h - heights[(y + 1) * w + x - 1]) > 1) return false;
    }
  }
  return true;
}
