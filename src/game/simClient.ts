/** Main-thread handle to the simulation worker. */
import type { SpeedName } from '../config/balance';
import type { Command, CommandResult, FromWorker, HudStats, WorldDelta, WorldInit } from '../shared/protocol';
import type { GameMessage, NewGameParams } from '../shared/types';
import type { SaveFile } from '../save/serialize';

export interface SimHandlers {
  ready(world: WorldInit, stats: HudStats): void;
  delta(d: WorldDelta): void;
  stats(s: HudStats): void;
  messages(m: GameMessage[]): void;
  yearStart(year: number): void;
  error(msg: string): void;
}

export class SimClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, (r: CommandResult) => void>();
  private snapshots = new Map<number, (s: SaveFile) => void>();

  constructor(private h: SimHandlers) {
    this.worker = new Worker(new URL('../sim/worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => this.onMessage(ev.data);
    this.worker.onerror = (ev) => h.error(ev.message || 'Simulation worker crashed');
  }

  private onMessage(m: FromWorker): void {
    switch (m.type) {
      case 'ready': this.h.ready(m.world, m.stats); break;
      case 'delta': this.h.delta(m.delta); break;
      case 'stats': this.h.stats(m.stats); break;
      case 'messages': this.h.messages(m.messages); break;
      case 'yearStart': this.h.yearStart(m.year); break;
      case 'error': this.h.error(m.message); break;
      case 'cmdResult': {
        const cb = this.pending.get(m.id);
        this.pending.delete(m.id);
        cb?.(m.result);
        break;
      }
      case 'snapshot': {
        const cb = this.snapshots.get(m.reqId);
        this.snapshots.delete(m.reqId);
        cb?.(m.save as SaveFile);
        break;
      }
    }
  }

  newGame(params: NewGameParams): void {
    this.worker.postMessage({ type: 'new', params });
  }

  load(save: SaveFile): void {
    this.worker.postMessage({ type: 'load', save });
  }

  send(cmd: Command): Promise<CommandResult> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ type: 'cmd', id, cmd });
    });
  }

  setSpeed(speed: SpeedName): void {
    this.worker.postMessage({ type: 'speed', speed });
  }

  snapshot(): Promise<SaveFile> {
    const reqId = this.nextId++;
    return new Promise((resolve) => {
      this.snapshots.set(reqId, resolve);
      this.worker.postMessage({ type: 'snapshot', reqId });
    });
  }

  terminate(): void {
    this.worker.terminate();
  }
}
