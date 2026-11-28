/**
 * Main-thread mirror of the map layers and buildings, kept in sync with the
 * simulation through deltas. The renderer and tool previews read from here.
 */
import type { WorldDelta, WorldInit } from '../shared/protocol';
import type { MapLayers } from '../shared/terrain';
import type { Building } from '../shared/types';

export class CityView implements MapLayers {
  n: number;
  waterLevel: number;
  heights: Uint8Array;
  trees: Uint8Array;
  transport: Uint8Array;
  zones: Uint8Array;
  power: Uint8Array;
  bldg: Uint32Array;
  buildings = new Map<number, Building>();

  constructor(w: WorldInit) {
    this.n = w.n;
    this.waterLevel = w.waterLevel;
    this.heights = w.heights;
    this.trees = w.trees;
    this.transport = w.transport;
    this.zones = w.zones;
    this.power = w.power;
    this.bldg = w.bldg;
    for (const b of w.buildings) this.buildings.set(b.id, b);
  }

  /** Apply a delta; returns world tile indices whose appearance may have changed. */
  applyDelta(d: WorldDelta): { tiles: Set<number>; added: Building[]; removed: Building[]; updated: Building[] } {
    const n = this.n;
    const W = n + 1;
    const tiles = new Set<number>();
    const touch = (x: number, y: number) => {
      // Neighbors matter too (road masks, shore foam, beaches).
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tx = x + dx, ty = y + dy;
          if (tx >= 0 && ty >= 0 && tx < n && ty < n) tiles.add(ty * n + tx);
        }
      }
    };
    for (let i = 0; i < d.cornerIdx.length; i++) {
      const ci = d.cornerIdx[i];
      this.heights[ci] = d.cornerVal[i];
      const cx = ci % W, cy = (ci - cx) / W;
      touch(cx - 1, cy - 1);
      touch(cx, cy);
    }
    for (let i = 0; i < d.tileIdx.length; i++) {
      const ti = d.tileIdx[i];
      this.trees[ti] = d.trees[i];
      this.transport[ti] = d.transport[i];
      this.zones[ti] = d.zones[i];
      this.power[ti] = d.power[i];
      this.bldg[ti] = d.bldg[i];
      touch(ti % n, Math.floor(ti / n));
    }
    const added: Building[] = [];
    const removed: Building[] = [];
    const updated: Building[] = [];
    for (const op of d.buildings) {
      if (op.op === 'add') {
        this.buildings.set(op.b.id, op.b);
        added.push(op.b);
      } else if (op.op === 'update') {
        if (this.buildings.has(op.b.id)) {
          this.buildings.set(op.b.id, op.b);
          updated.push(op.b);
        }
      } else {
        const b = this.buildings.get(op.id);
        if (b) {
          this.buildings.delete(op.id);
          removed.push(b);
        }
      }
    }
    return { tiles, added, removed, updated };
  }
}
