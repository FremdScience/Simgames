/**
 * Simulation engine: applies player commands and advances game time.
 * Runs inside the worker, and directly in Node for tests.
 */
import { BALANCE, type SpeedName } from '../config/balance';
import { planBuilding, planBulldoze, planDezone, planPlant, planPowerLine, planRoad, planZone } from '../shared/plans';
import type {
  BuildingOp, Command, CommandResult, GameEvent, HudStats, QueryResult, WorldDelta, WorldInit,
} from '../shared/protocol';
import { Rng } from '../shared/rng';
import {
  HeightOverlay, cornerLockedBy, inBounds, isWaterTile, propagateTargets, tileHasStructure,
} from '../shared/terrain';
import {
  TRANSPORT_NONE, TRANSPORT_ROAD, type Building, type GameMessage, type NewGameParams, type ZoneKind,
  zoneCode, zoneDensityOf, zoneKindOf,
} from '../shared/types';
import type { SimCtx } from './ctx';
import {
  canEmergencyLoan, census, loanPayment, loansMaxed, maxLoans, monthlyBudget, updateApproval, updateDemand,
} from './economy';
import { updateLandValue, updatePollution } from './environment';
import { applyReward, goalHealth, grantAmount, monthlyGoals, monthlyTips } from './goals';
import { advanceConstruction, computeRoadDist, evaluate, growthStripe } from './growth';
import { buildingPowerUse, computePower, plantAgeYears, plantOutput } from './power';
import { type CityState, createCityState, dateOf } from './state';
import { MAX_TREE_DENSITY } from './terrain/generate';

const STAGES = BALANCE.zones.constructionStages;

interface Txn {
  heights: Map<number, number>;
  trees: Map<number, number>;
  transport: Map<number, number>;
  zones: Map<number, number>;
  power: Map<number, number>;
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
  return {
    heights: new Map(), trees: new Map(), transport: new Map(), zones: new Map(), power: new Map(),
    added: [], removed: [], touched: new Set(), cost: 0,
  };
}

export class Engine implements SimCtx {
  state: CityState;
  rng: Rng;
  roadDist: Uint8Array;
  poweredTiles: Uint8Array;
  underConstruction = new Set<number>();
  demandWhy: Record<ZoneKind, string[]> = { res: [], com: [], ind: [] };
  private undoStack: UndoEntry[] = [];
  private stamps: Uint32Array;
  private stampCounter = 1;
  private dirtyCorners = new Set<number>();
  private dirtyTiles = new Set<number>();
  private bldgOps: BuildingOp[] = [];
  private newMessages: GameMessage[] = [];
  private events: GameEvent[] = [];
  private yearStarts: number[] = [];
  private roadCount = 0;
  private powerDirty = true;
  private roadDirty = true;
  private sim = newTxn(); // scratch txn for simulation-made changes

  constructor(state: CityState) {
    this.state = state;
    this.rng = new Rng(state.rngState.length === 4 ? state.rngState : state.meta.terrain.seed ^ 0x5eed);
    const N = state.n * state.n;
    this.stamps = new Uint32Array(N);
    this.roadDist = new Uint8Array(N).fill(255);
    this.poweredTiles = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (state.transport[i] !== TRANSPORT_NONE) this.roadCount++;
    for (const b of state.buildings.values()) if (b.stage < STAGES && !b.plant) this.underConstruction.add(b.id);
    this.refreshDerived();
  }

  static newGame(params: NewGameParams): Engine {
    const e = new Engine(createCityState(params));
    e.state.meta.createdAt = new Date().toISOString();
    updateLandValue(e.state);
    e.message('info', `Welcome, Mayor ${e.state.meta.mayorName}! Shape the land, then found ${e.state.meta.cityName}.`);
    return e;
  }

  /** Rebuild caches that aren't saved (road distances, power grid). */
  private refreshDerived(): void {
    computeRoadDist(this.state, this.roadDist);
    this.roadDirty = false;
    this.recomputePower(false);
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
      case 'zone': return this.cmdZone(cmd);
      case 'dezone': return this.cmdDezone(cmd);
      case 'powerLine': return this.cmdPowerLine(cmd);
      case 'plant': return this.cmdPlant(cmd);
      case 'setTax': {
        const r = Math.max(BALANCE.taxes.min, Math.min(BALANCE.taxes.max, Math.round(cmd.rate)));
        this.state.budget.tax[cmd.zone] = r;
        return { ok: true };
      }
      case 'setFunding': {
        this.state.budget.funding[cmd.dept] = Math.max(0, Math.min(120, Math.round(cmd.pct)));
        if (cmd.dept === 'power') this.markPowerDirty();
        return { ok: true };
      }
      case 'borrow': return this.cmdBorrow(!!cmd.emergency);
      case 'repay': return this.cmdRepay(cmd.loanId);
      case 'chooseReward': return { ok: applyReward(this, cmd.choice) };
      case 'keepPlaying': {
        const s = this.state;
        if (s.phase !== 'won') return { ok: false };
        s.phase = 'running';
        s.goal.keepPlaying = true;
        s.goal.canLoseAfterWin = cmd.canLose;
        this.message('info', 'The goal is complete. Keep building your city!');
        return { ok: true };
      }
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
    this.state.report.construction += cost;
    txn.cost += cost;
  }

  private notEnough(cost: number): CommandResult {
    return { ok: false, message: `Not enough funds. That costs $${Math.round(cost).toLocaleString()}.`, cost };
  }

  private needsFounding(): CommandResult | null {
    return this.state.phase === 'terraform' ? { ok: false, message: 'Found your city first.' } : null;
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
    if (targets.size === 0) return { ok: false, message: "Can't reshape land under roads, lines or buildings." };
    const hv = new HeightOverlay(s.heights);
    const res = propagateTargets(n, maxH, hv, targets, isLocked);
    if (!res.ok) return { ok: false, message: "Can't reshape land under roads, lines or buildings." };
    if (hv.changes.size === 0) return { ok: true, cost: 0 };
    const cost = res.totalDelta * BALANCE.costs.terraformPerStep;
    if (!this.canAfford(cost)) return this.notEnough(cost);
    const txn = newTxn();
    for (const [ci, h] of hv.changes) this.setHeight(txn, ci, h);
    for (const ti of txn.touched) {
      const x = ti % n;
      const y = (ti - x) / n;
      if (isWaterTile(s, x, y)) {
        if (s.trees[ti]) this.setTree(txn, ti, 0);
        if (s.zones[ti]) this.setZone(txn, ti, 0);
      }
    }
    this.charge(txn, cost);
    this.commit(txn, 'Terraform', cmd.stroke);
    this.roadDirty = true;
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
    const nf = this.needsFounding();
    if (nf) return nf;
    const plan = planRoad(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      const ti = t.y * s.n + t.x;
      this.setTransport(txn, ti, TRANSPORT_ROAD);
      if (s.zones[ti]) this.setZone(txn, ti, 0);
      built++;
    }
    if (built === 0 && plan.heights.size === 0) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, 'Build road');
    this.roadDirty = true;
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
    for (const ti of plan.lines) this.setPower(txn, ti, 0);
    for (const ti of plan.trees) this.setTree(txn, ti, 0);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Bulldoze');
    if (plan.roads.length) this.roadDirty = true;
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdPlop(cmd: Extract<Command, { type: 'plop' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const size = Math.max(1, Math.min(4, Math.floor(cmd.size)));
    const plan = planBuilding(s, cmd.x, cmd.y, size, BALANCE.costs.sampleBuildingPerTile);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    const code = zoneCode(cmd.zone, cmd.density);
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) this.setZone(txn, (cmd.y + dy) * s.n + cmd.x + dx, code);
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
      stage: STAGES,
      stageDay: s.day,
      capacity: Math.round(BALANCE.zones.capacity[cmd.zone][cmd.density] * size * size),
      occupancy: 0.3,
      abandoned: false,
      emptyMonths: 0,
      powered: false,
    };
    this.addBuilding(txn, b);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Place building');
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdZone(cmd: Extract<Command, { type: 'zone' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const plan = planZone(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, cmd.zone, cmd.density);
    if (!plan.ok) return { ok: true, cost: 0 };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    const code = zoneCode(cmd.zone, cmd.density);
    for (const ti of plan.tiles) this.setZone(txn, ti, code);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Zone');
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdDezone(cmd: Extract<Command, { type: 'dezone' }>): CommandResult {
    const s = this.state;
    const plan = planDezone(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, (id) => s.buildings.get(id)?.size ?? 1);
    if (!plan.ok) return { ok: true, cost: 0 };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const id of plan.buildings) {
      const b = s.buildings.get(id);
      if (b && !b.plant) this.removeBuilding(txn, id);
    }
    for (const ti of plan.tiles) this.setZone(txn, ti, 0);
    this.charge(txn, plan.cost);
    this.commit(txn, 'De-zone');
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdPowerLine(cmd: Extract<Command, { type: 'powerLine' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const plan = planPowerLine(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      const ti = t.y * s.n + t.x;
      this.setPower(txn, ti, 1);
      if (s.zones[ti]) this.setZone(txn, ti, 0);
      built++;
    }
    if (!built) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, 'Power line');
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdPlant(cmd: Extract<Command, { type: 'plant' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const spec = BALANCE.power.plants[cmd.kind];
    if (!spec) return { ok: false, message: 'Unknown power plant.' };
    const plan = planPlant(s, cmd.kind, cmd.x, cmd.y, dateOf(s).year, s.meta.difficulty === 'sandbox');
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    for (let dy = 0; dy < spec.size; dy++) for (let dx = 0; dx < spec.size; dx++) {
      const ti = (cmd.y + dy) * s.n + cmd.x + dx;
      if (s.zones[ti]) this.setZone(txn, ti, 0);
    }
    const b: Building = {
      id: s.nextBuildingId++,
      kind: `power-${cmd.kind}`,
      zone: 'civic',
      density: 1,
      x: cmd.x,
      y: cmd.y,
      size: spec.size,
      facing: plan.facing,
      variant: this.rng.int(0, 0xffff),
      baseHeight: plan.baseHeight,
      builtDay: s.day,
      stage: STAGES,
      stageDay: s.day,
      capacity: 0,
      occupancy: 1,
      abandoned: false,
      emptyMonths: 0,
      powered: true,
      plant: cmd.kind,
    };
    this.addBuilding(txn, b);
    this.charge(txn, plan.cost);
    this.commit(txn, `Build ${spec.name}`);
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdBorrow(emergency: boolean): CommandResult {
    const s = this.state;
    const L = BALANCE.loans;
    const diff = BALANCE.difficulty[s.meta.difficulty];
    if (s.meta.difficulty === 'sandbox') return { ok: false, message: 'No loans needed in Sandbox.' };
    if (emergency) {
      if (!canEmergencyLoan(s)) return { ok: false, message: 'The emergency loan is only for a city that is broke with every loan taken (once per decade).' };
    } else if (loansMaxed(s)) {
      return { ok: false, message: 'The bank will not lend us any more.' };
    }
    const amount = emergency ? L.emergencyAmount : L.amount;
    const rate = diff.loanRate * (emergency ? L.emergencyRateMultiplier : 1);
    const months = L.termYears * 12;
    s.loans.push({ id: s.nextLoanId++, principal: amount, remaining: amount, rate, payment: Math.round(loanPayment(amount, rate, months) * 100) / 100, monthsLeft: months, emergency });
    s.funds += amount;
    if (emergency) s.goal.emergencyLoanDay = s.day;
    this.message('info', `${emergency ? 'Emergency loan' : 'Loan'} of $${amount.toLocaleString()} at ${(rate * 100).toFixed(1)}% received.`);
    return { ok: true };
  }

  private cmdRepay(id: number): CommandResult {
    const s = this.state;
    const loan = s.loans.find((l) => l.id === id);
    if (!loan) return { ok: false, message: 'No such loan.' };
    const cost = Math.round(loan.remaining);
    if (s.funds < cost) return this.notEnough(cost);
    s.funds -= cost;
    s.loans = s.loans.filter((l) => l.id !== id);
    this.message('success', `Loan repaid early ($${cost.toLocaleString()}).`);
    return { ok: true };
  }

  private cmdFound(): CommandResult {
    const s = this.state;
    if (s.phase !== 'terraform') return { ok: false, message: 'The city is already founded.' };
    s.phase = 'running';
    s.day = 0;
    this.undoStack = [];
    updateLandValue(s);
    this.message('success', `${s.meta.cityName} is founded! The year is ${s.meta.startYear}.`);
    monthlyTips(this, this.roadCount);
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
    for (const [ti, v] of t.zones) this.setZone(scratch, ti, v);
    for (const [ti, v] of t.power) this.setPower(scratch, ti, v);
    for (const b of t.removed) this.addBuilding(scratch, b);
    if (t.cost && !this.isFree()) {
      s.funds += t.cost;
      s.month.expenses -= t.cost;
      s.report.construction -= t.cost;
    }
    for (const ti of scratch.touched) this.stamps[ti] = this.stampCounter++;
    this.roadDirty = true;
    this.markPowerDirty();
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

  private setZone(txn: Txn, ti: number, v: number): void {
    const s = this.state;
    if (!txn.zones.has(ti)) txn.zones.set(ti, s.zones[ti]);
    s.zones[ti] = v;
    this.dirtyTiles.add(ti);
    txn.touched.add(ti);
  }

  private setPower(txn: Txn, ti: number, v: number): void {
    const s = this.state;
    if (!txn.power.has(ti)) txn.power.set(ti, s.power[ti]);
    s.power[ti] = v;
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
    if (b.stage < STAGES && !b.plant) this.underConstruction.add(b.id);
    txn.added.push(b.id);
    this.bldgOps.push({ op: 'add', b: { ...b } });
  }

  private removeBuilding(txn: Txn, id: number): void {
    const s = this.state;
    const b = s.buildings.get(id);
    if (!b) return;
    s.buildings.delete(id);
    this.underConstruction.delete(id);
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
      for (const key of ['heights', 'trees', 'transport', 'zones', 'power'] as const) {
        for (const [k, v] of txn[key]) if (!top.txn[key].has(k)) top.txn[key].set(k, v);
      }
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

  // ------------------------------------------------------- SimCtx (growth)

  markPowerDirty(): void {
    this.powerDirty = true;
  }

  private bumpSim(): void {
    // Simulation changes invalidate undo for the tiles they touch.
    for (const ti of this.sim.touched) this.stamps[ti] = this.stampCounter++;
    this.sim = newTxn();
  }

  simAddBuilding(b: Building): void {
    this.addBuilding(this.sim, b);
    this.markPowerDirty();
    this.bumpSim();
  }

  simRemoveBuilding(id: number): void {
    this.removeBuilding(this.sim, id);
    this.markPowerDirty();
    this.bumpSim();
  }

  simUpdateBuilding(b: Building): void {
    this.bldgOps.push({ op: 'update', b: { ...b } });
  }

  simSetTree(ti: number, v: number): void {
    this.setTree(this.sim, ti, v);
    this.bumpSim();
  }

  event(e: GameEvent): void {
    this.events.push(e);
  }

  private recomputePower(notify = true): void {
    const s = this.state;
    const before = new Map<number, boolean>();
    if (notify) for (const b of s.buildings.values()) before.set(b.id, b.powered);
    const r = computePower(s);
    this.poweredTiles = r.powered;
    s.stats.powerSupply = r.supply;
    s.stats.powerDemand = Math.round(r.demand);
    s.stats.unpowered = r.unpoweredBuildings;
    this.powerDirty = false;
    if (notify) for (const b of s.buildings.values()) if (before.get(b.id) !== b.powered) this.simUpdateBuilding(b);
  }

  // -------------------------------------------------------------------- time

  /** Advance one game day. */
  tick(): void {
    const s = this.state;
    if (s.phase !== 'running') return;
    s.day++;
    const dpm = BALANCE.time.daysPerMonth;
    if (this.roadDirty) { computeRoadDist(s, this.roadDist); this.roadDirty = false; }
    if (this.powerDirty) this.recomputePower();
    advanceConstruction(this);
    growthStripe(this, s.day % dpm);
    if (s.day % dpm === 0) this.endOfMonth();
  }

  private popYearAgo(): number {
    const h = this.state.history;
    return h.length >= 12 ? h[h.length - 12].population : 0;
  }

  private endOfMonth(): void {
    const s = this.state;
    this.recomputePower();
    updatePollution(s);
    updateLandValue(s);
    const c = census(s);
    // Average pollution where people live, average land value of developed tiles.
    let pw = 0, pol = 0, lvSum = 0, lvN = 0;
    for (const b of s.buildings.values()) {
      if (b.zone === 'civic') continue;
      const ti = b.y * s.n + b.x;
      lvSum += s.landValue[ti]; lvN++;
      if (b.zone === 'res') { const w = b.capacity * b.occupancy; pw += w; pol += s.pollution[ti] * w; }
    }
    s.stats.avgPollution = pw > 0 ? Math.round(pol / pw) : 0;
    s.stats.avgLandValue = lvN > 0 ? Math.round(lvSum / lvN) : 0;
    updateDemand(this, c);
    monthlyBudget(this, this.roadCount);
    updateApproval(this, this.popYearAgo());
    this.plantWarnings();
    s.history.push({
      day: s.day,
      funds: Math.round(s.funds),
      income: Math.round(s.month.income),
      expenses: Math.round(s.month.expenses),
      population: s.stats.population,
      approval: Math.round(s.approval),
    });
    if (s.history.length > 12 * 200) s.history.splice(0, s.history.length - 12 * 200);
    s.month = { income: 0, expenses: 0 };
    monthlyGoals(this);
    monthlyTips(this, this.roadCount);
    const d = dateOf(s);
    if (d.month === 0) {
      this.yearStarts.push(d.year);
      if (d.year % 10 === 0) this.message('news', `Happy new decade! ${s.meta.cityName} welcomes the ${d.year}s.`);
      for (const [kind, spec] of Object.entries(BALANCE.power.plants)) {
        if (spec.unlockYear === d.year) this.message('news', `New technology: the ${spec.name} is now available.`);
        void kind;
      }
    }
  }

  private plantWarnings(): void {
    const s = this.state;
    for (const b of s.buildings.values()) {
      if (!b.plant) continue;
      const spec = BALANCE.power.plants[b.plant];
      const age = plantAgeYears(s, b);
      const prev = age - 1 / 12;
      if (prev < spec.lifespan - 1 && age >= spec.lifespan - 1) this.message('warning', `Utilities: a ${spec.name} is nearly worn out. Plan a replacement within a year.`);
      if (prev < spec.lifespan && age >= spec.lifespan) this.message('warning', `Utilities: a ${spec.name} has passed its lifespan and its output is falling.`);
    }
  }

  message(kind: GameMessage['kind'], text: string): void {
    const m = { kind, text, day: this.state.day };
    this.state.messages.push(m);
    if (this.state.messages.length > 100) this.state.messages.shift();
    this.newMessages.push(m);
  }

  // ------------------------------------------------------------ queries

  query(x: number, y: number): QueryResult | null {
    const s = this.state;
    if (!inBounds(s.n, x, y)) return null;
    const ti = y * s.n + x;
    const lines: string[] = [];
    const problems: { text: string; fix: string }[] = [];
    const b = s.buildings.get(s.bldg[ti]);
    lines.push(`Land value: ${s.landValue[ti]} / 255 · Pollution: ${s.pollution[ti]} / 255`);
    if (b?.plant) {
      const spec = BALANCE.power.plants[b.plant];
      const age = plantAgeYears(s, b);
      lines.unshift(`Output: ${Math.round(plantOutput(s, b)).toLocaleString()} MW of ${spec.output.toLocaleString()} MW`, `Age: ${age.toFixed(1)} years (lifespan ${spec.lifespan})`, `Upkeep: $${spec.upkeep.toLocaleString()}/year`);
      if (age > spec.lifespan) problems.push({ text: 'Worn out: output is dropping.', fix: 'Build a replacement plant, then bulldoze this one.' });
      if (s.budget.funding.power < 100) problems.push({ text: `Power funding is ${s.budget.funding.power}%.`, fix: 'Raise power funding in the Budget window.' });
      return { title: spec.name, lines, problems };
    }
    if (b) {
      const kind = b.zone as ZoneKind;
      const ev = evaluate(this, b.x, b.y, kind);
      const label = kind === 'res' ? 'Residents' : 'Jobs';
      let road = false;
      for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) if (this.roadDist[(b.y + dy) * s.n + b.x + dx] <= BALANCE.zones.roadReach) road = true;
      const title = `${b.abandoned ? 'Abandoned ' : ''}${describe(kind, b.density)} (${b.size}×${b.size})`;
      if (b.stage < STAGES) {
        lines.unshift(`Under construction: stage ${b.stage + 1} of ${STAGES}`, `${label} when finished: about ${b.capacity.toLocaleString()}`);
      } else {
        lines.unshift(`${label}: ${Math.round(b.capacity * b.occupancy).toLocaleString()} of ${b.capacity.toLocaleString()} (${Math.round(b.occupancy * 100)}% full)`);
        lines.push(`Power: ${b.powered ? 'yes' : 'NO'} · uses ${buildingPowerUse(b).toFixed(1)} MW`);
      }
      this.explain(problems, kind, b.powered || b.stage < STAGES, road, ev.score, ev.pollution, s.landValue[ti]);
      if (b.abandoned) problems.unshift({ text: 'Abandoned: nobody wanted to stay here.', fix: 'Fix the problems below; it may be reoccupied, or bulldoze it to let something new grow.' });
      return { title, lines, problems };
    }
    const code = s.zones[ti];
    const kind = zoneKindOf(code);
    if (kind) {
      const ev = evaluate(this, x, y, kind);
      lines.unshift(`Waiting to develop · demand ${(s.demand[kind] * 100).toFixed(0)}`);
      this.explain(problems, kind, ev.powered, ev.road, ev.score, ev.pollution, ev.landValue);
      if (s.demand[kind] <= 0) problems.push({ text: `No ${kind === 'res' ? 'residential' : kind === 'com' ? 'commercial' : 'industrial'} demand right now.`, fix: demandFix(kind) });
      return { title: `${describe(kind, zoneDensityOf(code))} zone`, lines, problems };
    }
    if (s.power[ti]) return { title: 'Power line', lines: [`Carries power: ${this.poweredTiles[ti] ? 'yes' : 'no plant connected'}`], problems: [] };
    if (s.transport[ti]) return { title: 'Road', lines: [`Upkeep: $${BALANCE.maintenance.roadPerTilePerYear}/year`], problems: [] };
    return { title: isWaterTile(s, x, y) ? 'Water' : s.trees[ti] ? 'Woods' : 'Open land', lines, problems };
  }

  private explain(problems: { text: string; fix: string }[], kind: ZoneKind, powered: boolean, road: boolean, score: number, pollution: number, lv: number): void {
    const s = this.state;
    if (!powered) problems.push({ text: 'No power.', fix: 'Connect a power line from a plant, or build more power if the grid is overloaded.' });
    if (!road) problems.push({ text: 'No road within 3 tiles.', fix: 'Build a road nearby.' });
    const tax = s.budget.tax[kind];
    if (tax >= 10) problems.push({ text: `Taxes are high (${tax}%).`, fix: 'Lower this zone’s tax rate in the Budget window.' });
    if (kind === 'res' && pollution > 70) problems.push({ text: `Polluted air (${pollution}).`, fix: 'Keep homes away from factories and dirty power plants, or plant trees as a buffer.' });
    if (kind === 'res' && s.stats.unemployment > 0.12) problems.push({ text: `Few jobs: ${Math.round(s.stats.unemployment * 100)}% unemployment.`, fix: 'Zone more industrial or commercial land.' });
    if (kind === 'com' && s.stats.population < 300) problems.push({ text: 'Too few customers nearby.', fix: 'Grow the residential population first.' });
    if (kind !== 'ind' && lv < 40) problems.push({ text: `Low land value (${lv}).`, fix: 'Waterfront, hills, trees and distance from pollution raise land value.' });
    if (problems.length === 0 && score > 0.6) problems.push({ text: 'No problems: this is a desirable spot.', fix: '' });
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
      power: s.power.slice(),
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
    const power = new Uint8Array(k);
    const bldg = new Uint32Array(k);
    for (let i = 0; i < k; i++) {
      const ti = tileIdx[i];
      trees[i] = s.trees[ti];
      transport[i] = s.transport[ti];
      zones[i] = s.zones[ti];
      power[i] = s.power[ti];
      bldg[i] = s.bldg[ti];
    }
    const buildings = this.bldgOps;
    this.dirtyCorners = new Set();
    this.dirtyTiles = new Set();
    this.bldgOps = [];
    return { cornerIdx, cornerVal, tileIdx, trees, transport, zones, power, bldg, buildings };
  }

  takeMessages(): GameMessage[] {
    const m = this.newMessages;
    this.newMessages = [];
    return m;
  }

  takeEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  takeYearStarts(): number[] {
    const y = this.yearStarts;
    this.yearStarts = [];
    return y;
  }

  stats(speed: SpeedName): HudStats {
    const s = this.state;
    const d = dateOf(s);
    const diff = BALANCE.difficulty[s.meta.difficulty];
    return {
      phase: s.phase,
      day: s.day,
      year: d.year,
      month: d.month,
      funds: Math.round(s.funds),
      population: s.stats.population,
      speed,
      canUndo: this.canUndo(),
      cityName: s.meta.cityName,
      mayorName: s.meta.mayorName,
      difficulty: s.meta.difficulty,
      goal: s.meta.goal,
      startYear: s.meta.startYear,
      autosaveYears: s.settings.autosaveYears,
      approval: s.approval,
      demand: { ...s.demand },
      demandWhy: this.demandWhy,
      city: { ...s.stats },
      budget: { tax: { ...s.budget.tax }, funding: { ...s.budget.funding } },
      report: { ...s.lastReport },
      loans: s.loans.map((l) => ({ ...l })),
      maxLoans: maxLoans(s),
      loanAmount: BALANCE.loans.amount,
      loanRate: diff.loanRate,
      canEmergencyLoan: canEmergencyLoan(s),
      goalHealth: goalHealth(s),
      pendingReward: s.goal.pendingReward === null ? null : BALANCE.goals.milestones[s.goal.pendingReward],
      grantOffer: grantAmount(s),
      boostMonths: s.goal.boostMonths,
      keepPlaying: s.goal.keepPlaying,
      bankruptMonths: s.goal.bankruptMonths,
      lowApprovalMonths: s.goal.lowApprovalMonths,
    };
  }
}

export function describe(kind: ZoneKind, density: number): string {
  const zone = kind === 'res' ? 'Residential' : kind === 'com' ? 'Commercial' : 'Industrial';
  return `${density === 1 ? 'Light' : density === 2 ? 'Medium' : 'Dense'} ${zone}`;
}

function demandFix(kind: ZoneKind): string {
  if (kind === 'res') return 'Residents follow jobs: zone industry or commerce, and keep taxes moderate.';
  if (kind === 'com') return 'Shops follow residents: grow the population first.';
  return 'Industry needs workers: grow the population, or lower industrial taxes.';
}
