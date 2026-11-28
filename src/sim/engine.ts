/**
 * Simulation engine: applies player commands and advances game time.
 * Runs inside the worker, and directly in Node for tests.
 */
import { BALANCE, type SpeedName } from '../config/balance';
import { planBuilding, planBulldoze, planRoad } from '../shared/plans';
import type { BuildingOp, Command, CommandResult, HudStats, WorldDelta, WorldInit } from '../shared/protocol';
import { Rng } from '../shared/rng';
import {
  HeightOverlay, cornerLockedBy, inBounds, isWaterTile, propagateTargets, tileHasStructure,
} from '../shared/terrain';
import { TRANSPORT_NONE, TRANSPORT_ROAD, type Building, type GameMessage } from '../shared/types';
import { MAX_TREE_DENSITY } from './terrain/generate';
import { type CityState, createCityState, dateOf } from './state';
import type { NewGameParams } from '../shared/types';

interface Txn {
  heights: Map<number, number>;
  trees: Map<number, number>;
  transport: Map<number, number>;
  added: number[];
  removed: Building[];
  touched: Set<number>;
  cost: number;
}

interface UndoEntry {
  txn: Txn;
  stamps: Map<number, number>;
  stroke?: number;
  label: string;
}

function newTxn(): Txn {
  return { heights: new Map(), trees: new Map(), transport: new Map(), added: [], removed: [], touched: new Set(), cost: 0 };
}

export class Engine {
  state: CityState;
  rng: Rng;
  private undoStack: UndoEntry[] = [];
  private stamps: Uint32Array;
  private stampCounter = 1;
  private dirtyCorners = new Set<number>();
  private dirtyTiles = new Set<number>();
  private bldgOps: BuildingOp[] = [];
  private newMessages: GameMessage[] = [];
  private yearStarts: number[] = [];
  private roadCount = 0;

  constructor(state: CityState) {
    this.state = state;
    this.rng = new Rng(state.rngState.length === 4 ? state.rngState : state.meta.terrain.seed ^ 0x5eed);
    this.stamps = new Uint32Array(state.n * state.n);
    for (let i = 0; i < state.transport.length; i++) if (state.transport[i] !== TRANSPORT_NONE) this.roadCount++;
  }

  static newGame(params: NewGameParams): Engine {
    const e = new Engine(createCityState(params));
    e.state.meta.createdAt = new Date().toISOString();
    e.message('info', `Welcome, Mayor ${e.state.meta.mayorName}! Shape the land, then found ${e.state.meta.cityName}.`);
    return e;
  }

  /** Copy RNG state into the city state (call before serializing). */
  syncState(): CityState {
    this.state.rngState = this.rng.getState();
    return this.state;
  }

  // ---------------------------------------------------------------- commands

  apply(cmd: Command): CommandResult {
    switch (cmd.type) {
      case 'terraform': return this.cmdTerraform(cmd);
      case 'trees': return this.cmdTrees(cmd);
      case 'road': return this.cmdRoad(cmd);
      case 'bulldoze': return this.cmdBulldoze(cmd);
      case 'plop': return this.cmdPlop(cmd);
      case 'undo': return this.cmdUndo();
      case 'foundCity': return this.cmdFound();
      case 'setAutosave':
        this.state.settings.autosaveYears = Math.max(0, Math.min(50, Math.floor(cmd.years)));
        return { ok: true };
    }
  }

  private isFree(): boolean {
    return this.state.phase === 'terraform' || this.state.meta.difficulty === 'sandbox';
  }

  private canAfford(cost: number): boolean {
    return this.isFree() || cost <= this.state.funds;
  }

  private charge(txn: Txn, cost: number): void {
    if (this.isFree() || cost === 0) return;
    this.state.funds -= cost;
    this.state.month.expenses += cost;
    txn.cost += cost;
  }

  private notEnough(cost: number): CommandResult {
    return { ok: false, message: `Not enough funds. That costs $${Math.round(cost).toLocaleString()}.`, cost };
  }

  private cmdTerraform(cmd: Extract<Command, { type: 'terraform' }>): CommandResult {
    const s = this.state;
    const n = s.n;
    const maxH = BALANCE.map.maxHeight;
    const r = Math.max(0, Math.min(8, cmd.radius));
    const lockedTile = (ti: number) => tileHasStructure(s, ti);
    const isLocked = (ci: number) => cornerLockedBy(s, ci, lockedTile);
    const targets = new Map<number, number>();
    const W = n + 1;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + r) continue;
        const cx = cmd.cx + dx;
        const cy = cmd.cy + dy;
        if (cx < 0 || cy < 0 || cx > n || cy > n) continue;
        const ci = cy * W + cx;
        if (isLocked(ci)) continue;
        const h = s.heights[ci];
        let t = h;
        if (cmd.op === 'raise') t = Math.min(maxH, h + 1);
        else if (cmd.op === 'lower') t = Math.max(0, h - 1);
        else if (cmd.op === 'level') t = Math.max(0, Math.min(maxH, cmd.level ?? h));
        else if (cmd.op === 'water') t = Math.min(h, s.waterLevel - 1);
        targets.set(ci, t);
      }
    }
    if (targets.size === 0) return { ok: false, message: "Can't reshape land under roads or buildings." };
    const hv = new HeightOverlay(s.heights);
    const res = propagateTargets(n, maxH, hv, targets, isLocked);
    if (!res.ok) return { ok: false, message: "Can't reshape land under roads or buildings." };
    if (hv.changes.size === 0) return { ok: true, cost: 0 };
    const cost = res.totalDelta * BALANCE.costs.terraformPerStep;
    if (!this.canAfford(cost)) return this.notEnough(cost);
    const txn = newTxn();
    for (const [ci, h] of hv.changes) this.setHeight(txn, ci, h);
    // Trees drown when land goes under water.
    for (const ti of txn.touched) {
      const x = ti % n;
      const y = (ti - x) / n;
      if (s.trees[ti] && isWaterTile(s, x, y)) this.setTree(txn, ti, 0);
    }
    this.charge(txn, cost);
    this.commit(txn, 'Terraform', cmd.stroke);
    return { ok: true, cost: txn.cost };
  }

  private cmdTrees(cmd: Extract<Command, { type: 'trees' }>): CommandResult {
    const s = this.state;
    const n = s.n;
    const r = Math.max(0, Math.min(8, cmd.radius));
    const tiles: number[] = [];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + r) continue;
        const x = cmd.x + dx;
        const y = cmd.y + dy;
        if (!inBounds(n, x, y)) continue;
        const ti = y * n + x;
        if (cmd.op === 'add') {
          if (tileHasStructure(s, ti) || isWaterTile(s, x, y) || s.trees[ti] >= MAX_TREE_DENSITY) continue;
        } else if (s.trees[ti] === 0) continue;
        tiles.push(ti);
      }
    }
    if (tiles.length === 0) return { ok: true, cost: 0 };
    const unit = cmd.op === 'add' ? BALANCE.costs.treePlant : BALANCE.costs.bulldoze.tree;
    const cost = tiles.length * unit;
    if (!this.canAfford(cost)) return this.notEnough(cost);
    const txn = newTxn();
    for (const ti of tiles) {
      const cur = s.trees[ti];
      const next = cmd.op === 'add' ? Math.min(MAX_TREE_DENSITY, cur + 1 + this.rng.int(0, 1)) : 0;
      this.setTree(txn, ti, next);
    }
    this.charge(txn, cost);
    this.commit(txn, cmd.op === 'add' ? 'Plant trees' : 'Clear trees', cmd.stroke);
    return { ok: true, cost: txn.cost };
  }

  private cmdRoad(cmd: Extract<Command, { type: 'road' }>): CommandResult {
    const s = this.state;
    if (s.phase === 'terraform') return { ok: false, message: 'Found your city before building roads.' };
    const plan = planRoad(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      this.setTransport(txn, t.y * s.n + t.x, TRANSPORT_ROAD);
      built++;
    }
    if (built === 0 && plan.heights.size === 0) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, 'Build road');
    return { ok: true, cost: txn.cost };
  }

  private cmdBulldoze(cmd: Extract<Command, { type: 'bulldoze' }>): CommandResult {
    const s = this.state;
    const plan = planBulldoze(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, (id) => s.buildings.get(id)?.size ?? 1);
    if (!plan.ok) return { ok: true, cost: 0 };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const id of plan.buildings) this.removeBuilding(txn, id);
    for (const ti of plan.roads) this.setTransport(txn, ti, TRANSPORT_NONE);
    for (const ti of plan.trees) this.setTree(txn, ti, 0);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Bulldoze');
    return { ok: true, cost: txn.cost };
  }

  private cmdPlop(cmd: Extract<Command, { type: 'plop' }>): CommandResult {
    const s = this.state;
    if (s.phase === 'terraform') return { ok: false, message: 'Found your city before building.' };
    const size = Math.max(1, Math.min(4, Math.floor(cmd.size)));
    const plan = planBuilding(s, cmd.x, cmd.y, size, BALANCE.costs.sampleBuildingPerTile);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    const b: Building = {
      id: s.nextBuildingId++,
      kind: `${cmd.zone}-${cmd.density}`,
      zone: cmd.zone,
      density: cmd.density,
      x: cmd.x,
      y: cmd.y,
      size,
      facing: plan.facing,
      variant: this.rng.int(0, 0xffff),
      baseHeight: plan.baseHeight,
      builtDay: s.day,
    };
    this.addBuilding(txn, b);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Place building');
    return { ok: true, cost: txn.cost };
  }

  private cmdFound(): CommandResult {
    const s = this.state;
    if (s.phase !== 'terraform') return { ok: false, message: 'The city is already founded.' };
    s.phase = 'running';
    s.day = 0;
    this.undoStack = [];
    this.message('success', `${s.meta.cityName} is founded! The year is ${s.meta.startYear}.`);
    return { ok: true };
  }

  private cmdUndo(): CommandResult {
    const entry = this.undoStack[this.undoStack.length - 1];
    if (!entry) return { ok: false, message: 'Nothing to undo.' };
    for (const [ti, st] of entry.stamps) {
      if (this.stamps[ti] !== st) {
        this.undoStack = [];
        return { ok: false, message: 'That area has changed since, so it can no longer be undone.' };
      }
    }
    this.undoStack.pop();
    const s = this.state;
    const t = entry.txn;
    const scratch = newTxn();
    for (const id of t.added) this.removeBuilding(scratch, id);
    for (const [ci, h] of t.heights) this.setHeight(scratch, ci, h);
    for (const [ti, v] of t.trees) this.setTree(scratch, ti, v);
    for (const [ti, v] of t.transport) this.setTransport(scratch, ti, v);
    for (const b of t.removed) this.addBuilding(scratch, b);
    if (t.cost && !this.isFree()) {
      s.funds += t.cost;
      s.month.expenses -= t.cost;
    }
    for (const ti of scratch.touched) this.stamps[ti] = this.stampCounter++;
    return { ok: true, message: `Undid: ${entry.label}`, cost: -t.cost };
  }

  // ----------------------------------------------------------- mutation core

  private touchCorner(txn: Txn, ci: number): void {
    const n = this.state.n;
    const W = n + 1;
    const cx = ci % W;
    const cy = (ci - cx) / W;
    for (let dy = -1; dy <= 0; dy++) {
      for (let dx = -1; dx <= 0; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && y >= 0 && x < n && y < n) txn.touched.add(y * n + x);
      }
    }
  }

  private setHeight(txn: Txn, ci: number, h: number): void {
    const s = this.state;
    if (!txn.heights.has(ci)) txn.heights.set(ci, s.heights[ci]);
    s.heights[ci] = h;
    this.dirtyCorners.add(ci);
    this.touchCorner(txn, ci);
  }

  private setTree(txn: Txn, ti: number, v: number): void {
    const s = this.state;
    if (!txn.trees.has(ti)) txn.trees.set(ti, s.trees[ti]);
    s.trees[ti] = v;
    this.dirtyTiles.add(ti);
    txn.touched.add(ti);
  }

  private setTransport(txn: Txn, ti: number, v: number): void {
    const s = this.state;
    if (!txn.transport.has(ti)) txn.transport.set(ti, s.transport[ti]);
    if (s.transport[ti] === TRANSPORT_NONE && v !== TRANSPORT_NONE) this.roadCount++;
    if (s.transport[ti] !== TRANSPORT_NONE && v === TRANSPORT_NONE) this.roadCount--;
    s.transport[ti] = v;
    this.dirtyTiles.add(ti);
    txn.touched.add(ti);
  }

  private addBuilding(txn: Txn, b: Building): void {
    const s = this.state;
    s.buildings.set(b.id, b);
    for (let dy = 0; dy < b.size; dy++) {
      for (let dx = 0; dx < b.size; dx++) {
        const ti = (b.y + dy) * s.n + (b.x + dx);
        s.bldg[ti] = b.id;
        this.dirtyTiles.add(ti);
        txn.touched.add(ti);
      }
    }
    txn.added.push(b.id);
    this.bldgOps.push({ op: 'add', b: { ...b } });
  }

  private removeBuilding(txn: Txn, id: number): void {
    const s = this.state;
    const b = s.buildings.get(id);
    if (!b) return;
    s.buildings.delete(id);
    for (let dy = 0; dy < b.size; dy++) {
      for (let dx = 0; dx < b.size; dx++) {
        const ti = (b.y + dy) * s.n + (b.x + dx);
        if (s.bldg[ti] === id) s.bldg[ti] = 0;
        this.dirtyTiles.add(ti);
        txn.touched.add(ti);
      }
    }
    txn.removed.push(b);
    this.bldgOps.push({ op: 'remove', id });
  }

  private commit(txn: Txn, label: string, stroke?: number): void {
    const stamps = new Map<number, number>();
    for (const ti of txn.touched) {
      this.stamps[ti] = this.stampCounter++;
      stamps.set(ti, this.stamps[ti]);
    }
    const top = this.undoStack[this.undoStack.length - 1];
    if (stroke !== undefined && top && top.stroke === stroke) {
      // Merge continuous brush strokes into a single undo step (keep the earliest originals).
      for (const [k, v] of txn.heights) if (!top.txn.heights.has(k)) top.txn.heights.set(k, v);
      for (const [k, v] of txn.trees) if (!top.txn.trees.has(k)) top.txn.trees.set(k, v);
      for (const [k, v] of txn.transport) if (!top.txn.transport.has(k)) top.txn.transport.set(k, v);
      top.txn.added.push(...txn.added);
      top.txn.removed.push(...txn.removed);
      for (const ti of txn.touched) top.txn.touched.add(ti);
      top.txn.cost += txn.cost;
      for (const [k, v] of stamps) top.stamps.set(k, v);
      return;
    }
    this.undoStack.push({ txn, stamps, stroke, label });
    if (this.undoStack.length > BALANCE.undo.maxEntries) this.undoStack.shift();
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  // -------------------------------------------------------------------- time

  /** Advance one game day. */
  tick(): void {
    const s = this.state;
    if (s.phase !== 'running') return;
    s.day++;
    const dpm = BALANCE.time.daysPerMonth;
    if (s.day % dpm === 0) this.endOfMonth();
  }

  private endOfMonth(): void {
    const s = this.state;
    const roadCost = (this.roadCount * BALANCE.maintenance.roadPerTilePerYear) / BALANCE.time.monthsPerYear;
    if (s.meta.difficulty !== 'sandbox') {
      s.funds -= roadCost;
      s.month.expenses += roadCost;
    }
    s.funds = Math.round(s.funds * 100) / 100;
    s.history.push({
      day: s.day,
      funds: Math.round(s.funds),
      income: Math.round(s.month.income),
      expenses: Math.round(s.month.expenses),
      population: 0,
    });
    if (s.history.length > 12 * 200) s.history.splice(0, s.history.length - 12 * 200);
    s.month = { income: 0, expenses: 0 };
    const d = dateOf(s);
    if (d.month === 0) {
      this.yearStarts.push(d.year);
      if (d.year % 10 === 0) this.message('news', `Happy new decade! ${s.meta.cityName} welcomes the ${d.year}s.`);
    }
  }

  message(kind: GameMessage['kind'], text: string): void {
    const m = { kind, text, day: this.state.day };
    this.state.messages.push(m);
    if (this.state.messages.length > 100) this.state.messages.shift();
    this.newMessages.push(m);
  }

  // ------------------------------------------------------------ reporting

  worldInit(): WorldInit {
    const s = this.state;
    return {
      n: s.n,
      waterLevel: s.waterLevel,
      heights: s.heights.slice(),
      trees: s.trees.slice(),
      transport: s.transport.slice(),
      zones: s.zones.slice(),
      bldg: s.bldg.slice(),
      buildings: Array.from(s.buildings.values(), (b) => ({ ...b })),
    };
  }

  takeDelta(): WorldDelta | null {
    if (this.dirtyCorners.size === 0 && this.dirtyTiles.size === 0 && this.bldgOps.length === 0) return null;
    const s = this.state;
    const cornerIdx = Int32Array.from(this.dirtyCorners);
    const cornerVal = new Uint8Array(cornerIdx.length);
    for (let i = 0; i < cornerIdx.length; i++) cornerVal[i] = s.heights[cornerIdx[i]];
    const tileIdx = Int32Array.from(this.dirtyTiles);
    const k = tileIdx.length;
    const trees = new Uint8Array(k);
    const transport = new Uint8Array(k);
    const zones = new Uint8Array(k);
    const bldg = new Uint32Array(k);
    for (let i = 0; i < k; i++) {
      const ti = tileIdx[i];
      trees[i] = s.trees[ti];
      transport[i] = s.transport[ti];
      zones[i] = s.zones[ti];
      bldg[i] = s.bldg[ti];
    }
    const buildings = this.bldgOps;
    this.dirtyCorners = new Set();
    this.dirtyTiles = new Set();
    this.bldgOps = [];
    return { cornerIdx, cornerVal, tileIdx, trees, transport, zones, bldg, buildings };
  }

  takeMessages(): GameMessage[] {
    const m = this.newMessages;
    this.newMessages = [];
    return m;
  }

  takeYearStarts(): number[] {
    const y = this.yearStarts;
    this.yearStarts = [];
    return y;
  }

  stats(speed: SpeedName): HudStats {
    const s = this.state;
    const d = dateOf(s);
    return {
      phase: s.phase,
      day: s.day,
      year: d.year,
      month: d.month,
      funds: Math.round(s.funds),
      population: 0,
      speed,
      canUndo: this.canUndo(),
      cityName: s.meta.cityName,
      mayorName: s.meta.mayorName,
      difficulty: s.meta.difficulty,
      goal: s.meta.goal,
      startYear: s.meta.startYear,
      autosaveYears: s.settings.autosaveYears,
    };
  }
}
