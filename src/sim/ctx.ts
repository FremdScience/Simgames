/** The slice of the engine that simulation modules use (keeps modules free of circular imports). */
import type { Rng } from '../shared/rng';
import type { GameEvent } from '../shared/protocol';
import type { Building, GameMessage, ZoneKind } from '../shared/types';
import type { CoverageMaps } from './services';
import type { CityState } from './state';

export interface SimCtx {
  state: CityState;
  rng: Rng;
  /** Manhattan distance (tiles) to the nearest road, capped at 255. */
  roadDist: Uint8Array;
  /** 1 where a tile currently receives power. */
  poweredTiles: Uint8Array;
  /** 1 where a tile currently receives water. */
  wateredTiles: Uint8Array;
  /** Last month's service coverage (null before the first month). */
  coverage: CoverageMaps | null;
  underConstruction: Set<number>;
  demandWhy: Record<ZoneKind, string[]>;
  markPowerDirty(): void;
  simAddBuilding(b: Building): void;
  simRemoveBuilding(id: number): void;
  /** Notify the renderer that a building's fields changed. */
  simUpdateBuilding(b: Building): void;
  simSetTree(ti: number, v: number): void;
  /** Simulation-made change to one tile of a layer (disasters: rubble, fire, flood, broken networks). */
  simSetTile(layer: 'rubble' | 'fire' | 'flood' | 'trees' | 'power' | 'transport' | 'pipes' | 'rail', ti: number, v: number): void;
  message(kind: GameMessage['kind'], text: string): void;
  event(e: GameEvent): void;
}
