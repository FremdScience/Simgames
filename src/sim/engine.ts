/**
 * Simulation engine: applies player commands and advances game time.
 * Runs inside the worker, and directly in Node for tests.
 */
import { BALANCE, type RoadKind, type SpeedName } from '../config/balance';
import {
  planBuilding, planBulldoze, planCivic, planDezone, planOnRamp, planPlant, planPowerLine, planRail, planRoad,
  planUnderground, planZone,
} from '../shared/plans';
import type {
  BuildingOp, Command, CommandResult, DataMapKind, GameEvent, HudStats, QueryResult, WorldDelta, WorldInit,
} from '../shared/protocol';
import { Rng } from '../shared/rng';
import {
  HeightOverlay, cornerLockedBy, inBounds, isWaterTile, propagateTargets, tileHasStructure,
} from '../shared/terrain';
import {
  TRANSPORT_NONE, type Building, type GameMessage, type NewGameParams, type ZoneKind,
  zoneCode, zoneDensityOf, zoneKindOf,
} from '../shared/types';
import type { SimCtx } from './ctx';
import {
  type InfraUpkeep, canEmergencyLoan, census, loanPayment, loansMaxed, maxLoans, monthlyBudget, updateApproval, updateDemand,
} from './economy';
import { updateLandValue, updatePollution } from './environment';
import { applyReward, goalHealth, grantAmount, monthlyGoals, monthlyTips } from './goals';
import { advanceConstruction, computeRoadDist, evaluate, growthStripe, waterRequired } from './growth';
import { buildingPowerUse, computePower, generatorOutput, plantAgeYears, plantOutput } from './power';
import {
  type CoverageMaps, buildingGarbage, buildingWaterUse, civicNeedsPower, civicSpec, computeConditions, computeCoverage,
  computeWater, landfillStage, monthlyGarbage, updateEducation,
} from './services';
import { Traffic } from './traffic';
import {
  acceptOffer, cancelDeal, dealsOf, edgeConnections, generateOffers, monthlyDeals,
} from './deals';
import { monthlyNews } from './news';
import { answerBusiness, answerPetition, businessSpec, monthlyPolicy, setOrdinance } from './policy';
import { dailyDisasters, dispatchUnit, monthlyDisasterCheck, recallUnits, startDisaster, unitsAvailable } from './disasters';
import { monthlyRewards, rewardBlocker, rewardSpec } from './rewards';
import { type CityState, createCityState, dateOf } from './state';
import { MAX_TREE_DENSITY } from './terrain/generate';

const STAGES = BALANCE.zones.constructionStages;

/** Per-tile layers that player actions can change (and undo restores). */
const TILE_LAYERS = ['trees', 'transport', 'zones', 'power', 'pipes', 'rail', 'subway', 'highway', 'onramp', 'oneway', 'rubble'] as const;
type TileLayer = (typeof TILE_LAYERS)[number];

interface Txn {
  heights: Map<number, number>;
  layers: Record<TileLayer, Map<number, number>>;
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
  const layers = {} as Record<TileLayer, Map<number, number>>;
  for (const l of TILE_LAYERS) layers[l] = new Map();
  return { heights: new Map(), layers, added: [], removed: [], touched: new Set(), cost: 0 };
}

const ROAD_BY_CODE: Record<number, RoadKind> = {};
for (const k of Object.keys(BALANCE.transport.roads) as RoadKind[]) if (k !== 'highway') ROAD_BY_CODE[BALANCE.transport.roads[k].code] = k;

export class Engine implements SimCtx {
  state: CityState;
  rng: Rng;
  roadDist: Uint8Array;
  poweredTiles: Uint8Array;
  wateredTiles: Uint8Array;
  coverage: CoverageMaps | null = null;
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
  private waterDirty = false;
  private coverageDirty = true;
  private trafficChanged = false;
  private waterChanged = false;
  private traffic: Traffic;
  private powerDeals = new Map<number, boolean>();
  private waterDeals = new Map<number, boolean>();
  /** Latest grid / pipe-network totals per generator and water facility (for queries). */
  private powerGrids = new Map<number, { own: number; supply: number; demand: number }>();
  private waterNets = new Map<number, { own: number; supply: number; demand: number }>();
  private fireMap: Uint8Array;
  private healthMap: Uint8Array;
  private sim = newTxn(); // scratch txn for simulation-made changes

  constructor(state: CityState) {
    this.state = state;
    this.rng = new Rng(state.rngState.length === 4 ? state.rngState : state.meta.terrain.seed ^ 0x5eed);
    const N = state.n * state.n;
    this.stamps = new Uint32Array(N);
    this.roadDist = new Uint8Array(N).fill(255);
    this.poweredTiles = new Uint8Array(N);
    this.wateredTiles = state.watered;
    this.fireMap = new Uint8Array(N);
    this.healthMap = new Uint8Array(N);
    this.traffic = new Traffic(state);
    for (let i = 0; i < N; i++) if (state.transport[i] !== TRANSPORT_NONE) this.roadCount++;
    for (const b of state.buildings.values()) if (b.stage < STAGES && !b.plant && b.zone !== 'civic') this.underConstruction.add(b.id);
    this.refreshDerived();
  }

  static newGame(params: NewGameParams): Engine {
    const e = new Engine(createCityState(params));
    e.state.meta.createdAt = new Date().toISOString();
    updateLandValue(e.state);
    const name = e.state.meta.mayorName.trim();
    const mayor = !name || name.toLowerCase() === 'mayor' ? 'Mayor' : `Mayor ${name}`;
    e.message('info', `Welcome, ${mayor}! Shape the land, then found ${e.state.meta.cityName}.`);
    return e;
  }

  /** Rebuild caches that aren't saved (road distances, power grid). */
  private refreshDerived(): void {
    computeRoadDist(this.state, this.roadDist);
    this.roadDirty = false;
    this.recomputePower(false);
    this.recomputeCoverage();
    // Display-only maps (fire risk, health) for a freshly loaded city; the saved crime map is left alone.
    const s = this.state;
    const cond = computeConditions(s, this.coverage!, s.stats.waterTreated, s.stats.waterDemand, s.crime.slice());
    this.fireMap = cond.fireMap;
    this.healthMap = cond.healthMap;
  }

  private recomputeCoverage(): void {
    this.coverage = computeCoverage(this.state);
    this.coverageDirty = false;
  }

  private recomputeWater(): void {
    const s = this.state;
    const before = new Map<number, boolean | undefined>();
    for (const b of s.buildings.values()) if (buildingWaterUse(b) > 0) before.set(b.id, b.water);
    const w = computeWater(s);
    this.waterDeals = w.dealDelivered;
    this.waterNets = w.nets;
    s.watered.set(w.watered);
    s.stats.waterSupply = w.supply;
    s.stats.waterDemand = w.demand;
    s.stats.waterTreated = Math.round(w.treated);
    // Only buildings that actually need water count as dry.
    let dry = 0;
    const required = waterRequired(s);
    for (const b of s.buildings.values()) {
      if (buildingWaterUse(b) <= 0) continue;
      if (required && b.density >= 2 && !b.water) dry++;
      if (before.has(b.id) && before.get(b.id) !== b.water) this.simUpdateBuilding(b);
    }
    s.stats.dry = dry;
    this.waterDirty = false;
    this.waterChanged = true;
  }

  /** Copy RNG state into the city state (call before serializing). */
  syncState(): CityState {
    this.state.rngState = this.rng.getState();
    return this.state;
  }

  // ---------------------------------------------------------------- commands

  apply(cmd: Command): CommandResult {
    const r = this.applyCmd(cmd);
    // Utility networks update right away so the result is the same whether or not the game is saved.
    if (this.coverageDirty) this.recomputeCoverage();
    if (this.waterDirty) this.recomputeWater();
    return r;
  }

  private applyCmd(cmd: Command): CommandResult {
    switch (cmd.type) {
      case 'terraform': return this.cmdTerraform(cmd);
      case 'trees': return this.cmdTrees(cmd);
      case 'road': return this.cmdRoad(cmd);
      case 'rail': return this.cmdRail(cmd);
      case 'underground': return this.cmdUnderground(cmd);
      case 'onramp': return this.cmdOnRamp(cmd);
      case 'civic': return this.cmdCivic(cmd);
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
        if (cmd.dept === 'power' || cmd.dept === 'utilities') this.markPowerDirty();
        if (cmd.dept !== 'roads' && cmd.dept !== 'power') this.coverageDirty = true;
        if (cmd.dept === 'utilities') this.waterDirty = true;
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
      case 'ordinance': {
        const r = setOrdinance(this, cmd.id, cmd.on);
        this.policyChanged();
        return r;
      }
      case 'petition': {
        const r = answerPetition(this, cmd.id, cmd.accept);
        this.policyChanged();
        return r;
      }
      case 'acceptDeal': {
        if (this.state.meta.difficulty === 'sandbox') return { ok: false, message: 'Deals are off in Sandbox.' };
        const r = acceptOffer(this, cmd.offerId);
        this.policyChanged();
        return r;
      }
      case 'cancelDeal': {
        const r = cancelDeal(this, cmd.dealId);
        this.policyChanged();
        return r;
      }
      case 'business': return answerBusiness(this, cmd.accept);
      case 'placeBusiness': return this.cmdPlaceBusiness(cmd);
      case 'foundCity': return this.cmdFound();
      case 'setAutosave':
        this.state.settings.autosaveYears = Math.max(0, Math.min(50, Math.floor(cmd.years)));
        return { ok: true };
      case 'reward': return this.cmdReward(cmd);
      case 'disaster': {
        const nf = this.needsFounding();
        if (nf) return nf;
        return startDisaster(this, cmd.kind, cmd.x, cmd.y);
      }
      case 'dispatch': return dispatchUnit(this, cmd.unit, cmd.x, cmd.y);
      case 'recallUnits': return recallUnits(this);
      case 'setDisasters':
        this.state.settings.disasters = cmd.on;
        this.message('info', cmd.on ? 'Random disasters are on.' : 'Random disasters are off.');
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

  private locked(unlockYear: number | undefined, what: string): CommandResult | null {
    if (!unlockYear || this.state.meta.difficulty === 'sandbox' || dateOf(this.state).year >= unlockYear) return null;
    return { ok: false, message: `${what} become available in ${unlockYear}.` };
  }

  private cmdRoad(cmd: Extract<Command, { type: 'road' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const kind: RoadKind = cmd.kind ?? 'road';
    const spec = BALANCE.transport.roads[kind];
    if (!spec) return { ok: false, message: 'Unknown road type.' };
    const lk = this.locked(spec.unlockYear, `${spec.name}s`);
    if (lk) return lk;
    const plan = planRoad(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, kind);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      const ti = t.y * s.n + t.x;
      if (kind === 'highway') {
        this.setTile(txn, 'highway', ti, 1);
      } else {
        this.setTransport(txn, ti, spec.code);
        if (kind === 'oneway') this.setTile(txn, 'oneway', ti, t.dir ?? 0);
        else if (s.oneway[ti]) this.setTile(txn, 'oneway', ti, 0);
        if (s.zones[ti]) this.setZone(txn, ti, 0);
      }
      built++;
    }
    if (built === 0 && plan.heights.size === 0) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, `Build ${spec.name.toLowerCase()}`);
    return { ok: true, cost: txn.cost };
  }

  private cmdRail(cmd: Extract<Command, { type: 'rail' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const plan = planRail(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      const ti = t.y * s.n + t.x;
      this.setTile(txn, 'rail', ti, 1);
      if (s.zones[ti]) this.setZone(txn, ti, 0);
      built++;
    }
    if (!built) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, 'Build rail');
    return { ok: true, cost: txn.cost };
  }

  private cmdUnderground(cmd: Extract<Command, { type: 'underground' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    if (cmd.layer === 'subway') {
      const lk = this.locked(BALANCE.transport.subway.unlockYear, 'Subways');
      if (lk) return lk;
    }
    const plan = planUnderground(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, cmd.layer);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    let built = 0;
    for (const t of plan.tiles) {
      if (t.existing) continue;
      this.setTile(txn, cmd.layer, t.y * s.n + t.x, 1);
      built++;
    }
    if (!built) return { ok: true, cost: 0 };
    this.charge(txn, plan.cost);
    this.commit(txn, cmd.layer === 'pipes' ? 'Water pipes' : 'Subway tunnel');
    return { ok: true, cost: txn.cost };
  }

  private cmdOnRamp(cmd: Extract<Command, { type: 'onramp' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const plan = planOnRamp(s, cmd.x, cmd.y);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    this.setTile(txn, 'onramp', cmd.y * s.n + cmd.x, 1);
    this.charge(txn, plan.cost);
    this.commit(txn, 'On-ramp');
    return { ok: true, cost: txn.cost };
  }

  private cmdCivic(cmd: Extract<Command, { type: 'civic' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const spec = BALANCE.civic[cmd.kind];
    if (!spec) return { ok: false, message: 'Unknown building.' };
    const plan = planCivic(s, cmd.kind, cmd.x, cmd.y, dateOf(s).year, s.meta.difficulty === 'sandbox');
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    for (let dy = 0; dy < spec.size; dy++) for (let dx = 0; dx < spec.size; dx++) {
      const ti = (cmd.y + dy) * s.n + cmd.x + dx;
      if (s.zones[ti]) this.setZone(txn, ti, 0);
    }
    const b: Building = {
      id: s.nextBuildingId++,
      kind: cmd.kind,
      zone: 'civic',
      density: 1,
      x: cmd.x,
      y: cmd.y,
      size: spec.size,
      facing: plan.facing,
      variant: spec.category === 'landfill' ? 0 : this.rng.int(0, 0xffff),
      baseHeight: plan.baseHeight,
      builtDay: s.day,
      stage: STAGES,
      stageDay: s.day,
      capacity: spec.capacity ?? 0,
      occupancy: 1,
      abandoned: false,
      emptyMonths: 0,
      powered: !civicNeedsPower(spec),
    };
    if (spec.category === 'landfill') b.fill = 0;
    this.addBuilding(txn, b);
    this.charge(txn, plan.cost);
    this.commit(txn, `Build ${spec.name}`);
    this.markPowerDirty();
    return { ok: true, cost: txn.cost };
  }

  private cmdBulldoze(cmd: Extract<Command, { type: 'bulldoze' }>): CommandResult {
    const s = this.state;
    const plan = planBulldoze(s, cmd.x0, cmd.y0, cmd.x1, cmd.y1, (id) => s.buildings.get(id)?.size ?? 1, cmd.layer ?? 'surface');
    if (!plan.ok) return { ok: true, cost: 0 };
    // Tearing down a business deal breaks the contract.
    const broken = plan.buildings.map((id) => s.buildings.get(id)).filter((b): b is Building => !!b && !!businessSpec(b));
    const penalty = broken.reduce((a, b) => a + businessSpec(b)!.income * BALANCE.businessRules.penaltyMonths, 0);
    plan.cost += penalty;
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const b of broken) this.message('warning', `You broke the ${businessSpec(b)!.name} contract and paid a $${(businessSpec(b)!.income * BALANCE.businessRules.penaltyMonths).toLocaleString()} penalty.`);
    for (const id of plan.buildings) this.removeBuilding(txn, id);
    for (const ti of plan.roads) {
      this.setTransport(txn, ti, TRANSPORT_NONE);
      if (s.oneway[ti]) this.setTile(txn, 'oneway', ti, 0);
    }
    for (const ti of plan.lines) this.setPower(txn, ti, 0);
    for (const ti of plan.trees) this.setTree(txn, ti, 0);
    for (const ti of plan.rail) this.setTile(txn, 'rail', ti, 0);
    for (const ti of plan.highway) this.setTile(txn, 'highway', ti, 0);
    for (const ti of plan.ramps) this.setTile(txn, 'onramp', ti, 0);
    for (const ti of plan.pipes) this.setTile(txn, 'pipes', ti, 0);
    for (const ti of plan.subway) this.setTile(txn, 'subway', ti, 0);
    for (const ti of plan.rubble) this.setTile(txn, 'rubble', ti, 0);
    if (plan.rubble.length) s.stats.rubble = Math.max(0, s.stats.rubble - plan.rubble.length);
    this.charge(txn, plan.cost);
    this.commit(txn, 'Bulldoze');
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
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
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
    for (const ti of plan.clearPower) this.setPower(txn, ti, 0);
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
    if (cmd.kind === 'nuclear' && s.policy.ordinances.includes('nuclear-free')) {
      return { ok: false, message: 'The Nuclear-Free Zone ordinance forbids nuclear plants. Repeal it first.' };
    }
    const plan = planPlant(s, cmd.kind, cmd.x, cmd.y, dateOf(s).year, s.meta.difficulty === 'sandbox');
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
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

  private cmdReward(cmd: Extract<Command, { type: 'reward' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const spec = BALANCE.rewards[cmd.kind];
    if (!spec) return { ok: false, message: 'Unknown building.' };
    const blocked = rewardBlocker(s, cmd.kind);
    if (blocked) return { ok: false, message: `${spec.name}: ${blocked}` };
    const plan = planBuilding(s, cmd.x, cmd.y, spec.size, 0);
    if (!plan.ok) return { ok: false, message: plan.reason };
    if (spec.needsWater) {
      let wet = false;
      for (let k = -1; k <= spec.size && !wet; k++) {
        for (const [tx, ty] of [[cmd.x + k, cmd.y - 1], [cmd.x + k, cmd.y + spec.size], [cmd.x - 1, cmd.y + k], [cmd.x + spec.size, cmd.y + k]]) {
          if (inBounds(s.n, tx, ty) && isWaterTile(s, tx, ty)) { wet = true; break; }
        }
      }
      if (!wet) return { ok: false, message: `The ${spec.name} must touch water.` };
    }
    const cost = spec.cost + plan.cost;
    if (!this.canAfford(cost)) return this.notEnough(cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    for (let dy = 0; dy < spec.size; dy++) for (let dx = 0; dx < spec.size; dx++) {
      const ti = (cmd.y + dy) * s.n + cmd.x + dx;
      if (s.zones[ti]) this.setZone(txn, ti, 0);
    }
    const arco = spec.group === 'arcology';
    const b: Building = {
      id: s.nextBuildingId++, kind: cmd.kind, zone: 'civic', density: 3, x: cmd.x, y: cmd.y, size: spec.size,
      facing: plan.facing, variant: this.rng.int(0, 0xffff), baseHeight: plan.baseHeight, builtDay: s.day,
      stage: STAGES, stageDay: s.day, capacity: spec.residents ?? 0, occupancy: arco ? 0.02 : 1, abandoned: false, emptyMonths: 0,
      powered: !arco,
    };
    this.addBuilding(txn, b);
    this.charge(txn, cost);
    this.commit(txn, `Build ${spec.name}`);
    this.coverageDirty = true;
    this.markPowerDirty();
    if (arco) this.waterDirty = true;
    this.message('news', spec.group === 'reward' ? `${s.meta.cityName} unveils its new ${spec.name}. Crowds cheer.`
      : spec.group === 'landmark' ? `The ${spec.name} opens to the public. Tourists line up for photos.`
        : `The ${spec.name} is finished. The first residents move in.`);
    return { ok: true, cost: txn.cost };
  }

  private policyChanged(): void {
    // Ordinances and deals change power and water use, and what reaches the map edges.
    this.markPowerDirty();
    this.waterDirty = true;
    this.coverageDirty = true;
  }

  private cmdPlaceBusiness(cmd: Extract<Command, { type: 'placeBusiness' }>): CommandResult {
    const s = this.state;
    const nf = this.needsFounding();
    if (nf) return nf;
    const spec = BALANCE.business[cmd.kind];
    if (!spec) return { ok: false, message: 'Unknown business.' };
    if (!s.policy.businessPending.includes(cmd.kind)) return { ok: false, message: `There is no signed ${spec.name} deal waiting for a site.` };
    const plan = planBuilding(s, cmd.x, cmd.y, spec.size, 0);
    if (!plan.ok) return { ok: false, message: plan.reason };
    // The business pays for the building; the city only pays for clearing and leveling the site.
    if (!this.canAfford(plan.cost)) return this.notEnough(plan.cost);
    const txn = newTxn();
    for (const [ci, h] of plan.heights) this.setHeight(txn, ci, h);
    for (const ti of plan.clearTrees) this.setTree(txn, ti, 0);
    for (let dy = 0; dy < spec.size; dy++) for (let dx = 0; dx < spec.size; dx++) {
      const ti = (cmd.y + dy) * s.n + cmd.x + dx;
      if (s.zones[ti]) this.setZone(txn, ti, 0);
    }
    const b: Building = {
      id: s.nextBuildingId++, kind: cmd.kind, zone: 'civic', density: 1, x: cmd.x, y: cmd.y, size: spec.size,
      facing: plan.facing, variant: this.rng.int(0, 0xffff), baseHeight: plan.baseHeight, builtDay: s.day,
      stage: STAGES, stageDay: s.day, capacity: 0, occupancy: 1, abandoned: false, emptyMonths: 0, powered: true,
    };
    this.addBuilding(txn, b);
    this.charge(txn, plan.cost);
    // Placing a deal can't be undone (the contract is signed): keep it out of the undo stack.
    this.commit(txn, `Place ${spec.name}`);
    this.undoStack.pop();
    s.policy.businessPending = s.policy.businessPending.filter((k) => k !== cmd.kind);
    this.coverageDirty = true;
    this.message('news', `The ${spec.name} opens in ${s.meta.cityName}. It will pay the city $${spec.income.toLocaleString()} a month.`);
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
    for (const l of TILE_LAYERS) for (const [ti, v] of t.layers[l]) this.setTile(scratch, l, ti, v);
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

  /** Change one tile of a layer, remembering the original for undo. */
  private setTile(txn: Txn, layer: TileLayer, ti: number, v: number): void {
    const s = this.state;
    const arr = s[layer];
    const m = txn.layers[layer];
    if (!m.has(ti)) m.set(ti, arr[ti]);
    if (layer === 'transport') {
      if (arr[ti] === TRANSPORT_NONE && v !== TRANSPORT_NONE) this.roadCount++;
      if (arr[ti] !== TRANSPORT_NONE && v === TRANSPORT_NONE) this.roadCount--;
      this.roadDirty = true;
    } else if (layer === 'pipes') this.waterDirty = true;
    arr[ti] = v;
    this.dirtyTiles.add(ti);
    txn.touched.add(ti);
  }

  private setTree(txn: Txn, ti: number, v: number): void {
    this.setTile(txn, 'trees', ti, v);
  }

  private setTransport(txn: Txn, ti: number, v: number): void {
    this.setTile(txn, 'transport', ti, v);
  }

  private setZone(txn: Txn, ti: number, v: number): void {
    this.setTile(txn, 'zones', ti, v);
  }

  private setPower(txn: Txn, ti: number, v: number): void {
    this.setTile(txn, 'power', ti, v);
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
    if (b.stage < STAGES && !b.plant && b.zone !== 'civic') this.underConstruction.add(b.id);
    this.civicChanged(b);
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
    this.civicChanged(b);
    txn.removed.push(b);
    this.bldgOps.push({ op: 'remove', id });
  }

  private civicChanged(b: Building): void {
    const spec = civicSpec(b);
    if (!spec) return;
    this.coverageDirty = true;
    if (spec.category === 'water' || spec.category === 'waterTreatment') this.waterDirty = true;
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
      for (const l of TILE_LAYERS) {
        for (const [k, v] of txn.layers[l]) if (!top.txn.layers[l].has(k)) top.txn.layers[l].set(k, v);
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

  simSetTile(layer: 'rubble' | 'fire' | 'flood' | 'trees' | 'power' | 'transport' | 'pipes' | 'rail', ti: number, v: number): void {
    const s = this.state;
    if (s[layer][ti] === v) return;
    if (layer === 'fire' || layer === 'flood') {
      // Not undoable: fires and floods are the simulation's business.
      s[layer][ti] = v;
      this.dirtyTiles.add(ti);
      return;
    }
    this.setTile(this.sim, layer, ti, v);
    if (layer === 'power') this.markPowerDirty();
    if (layer === 'pipes') this.waterDirty = true;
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
    this.powerDeals = r.dealDelivered;
    this.powerGrids = r.grids;
    s.stats.powerSupply = r.supply;
    s.stats.powerDemand = Math.round(r.demand);
    s.stats.unpowered = r.unpoweredBuildings;
    this.powerDirty = false;
    if (notify) {
      for (const b of s.buildings.values()) {
        if (before.get(b.id) === b.powered) continue;
        this.simUpdateBuilding(b);
        if (b.zone === 'civic') this.civicChanged(b);
      }
    }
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
    if (this.coverageDirty) this.recomputeCoverage();
    // Water is re-balanced every few days (and right away when the network changes).
    if (this.waterDirty || s.day % 5 === 0) this.recomputeWater();
    advanceConstruction(this);
    growthStripe(this, s.day % dpm);
    dailyDisasters(this);
    if (s.day % dpm === 0) this.endOfMonth();
  }

  private popYearAgo(): number {
    const h = this.state.history;
    return h.length >= 12 ? h[h.length - 12].population : 0;
  }

  private endOfMonth(): void {
    const s = this.state;
    // Commuting: every home looks for reachable jobs; roads fill with traffic.
    const t = this.traffic.runMonth();
    s.stats.traffic = t.traffic;
    s.stats.commute = t.commute;
    s.stats.transitRiders = t.riders;
    this.trafficChanged = true;
    this.recomputePower();
    if (this.coverageDirty) this.recomputeCoverage();
    const cov = this.coverage!;
    // Garbage.
    const conn = edgeConnections(s);
    const tons = (type: 'importGarbage' | 'exportGarbage') => dealsOf(s, type)
      .filter((d) => conn[s.policy.neighbors[d.neighbor].side].road).reduce((a, d) => a + d.amount, 0);
    const g = monthlyGarbage(s, s.stats.garbageBacklog, tons('importGarbage'), tons('exportGarbage'));
    s.stats.garbageMade = g.made;
    s.stats.garbageCapacity = g.capacity;
    s.stats.garbageBacklog = g.backlog;
    for (const b of g.changed) this.simUpdateBuilding(b);
    // Crime, fire risk, health and education.
    const cond = computeConditions(s, cov, s.stats.waterTreated, s.stats.waterDemand);
    Object.assign(s.stats, {
      crime: cond.crime, fireRisk: cond.fireRisk, health: cond.health, lifeExpectancy: cond.lifeExpectancy,
      inmates: cond.inmates, jailCapacity: cond.jailCapacity,
    });
    this.fireMap = cond.fireMap;
    this.healthMap = cond.healthMap;
    s.stats.education = updateEducation(s, cov);
    // Ports and airports.
    s.stats.hasSeaport = false;
    s.stats.airport = 0;
    for (const b of s.buildings.values()) {
      // A freight rail yard ships goods too, so landlocked cities can still grow big industry.
      if (b.kind === 'seaport' || b.kind === 'freight-yard') s.stats.hasSeaport = true;
      else if (b.kind === 'airport' && s.stats.airport < 1) s.stats.airport = 1;
      else if (b.kind === 'airport-large') s.stats.airport = 2;
    }
    updatePollution(s);
    updateLandValue(s, cov);
    if (s.goal.waterGraceMonths > 0) {
      s.goal.waterGraceMonths--;
      if (s.goal.waterGraceMonths === 6) this.message('warning', 'Utilities: in six months, medium and dense buildings will need water. Build pumps and pipes.');
    }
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
    monthlyPolicy(this);
    monthlyRewards(this);
    monthlyDisasterCheck(this);
    monthlyDeals(this, new Map([...this.powerDeals, ...this.waterDeals]));
    monthlyBudget(this, this.infraUpkeep());
    updateApproval(this, this.popYearAgo());
    this.plantWarnings();
    s.history.push({
      day: s.day,
      funds: Math.round(s.funds),
      income: Math.round(s.month.income),
      expenses: Math.round(s.month.expenses),
      population: s.stats.population,
      approval: Math.round(s.approval),
      crime: s.stats.crime,
      pollution: s.stats.avgPollution,
      traffic: s.stats.traffic,
      education: Math.round(s.stats.education),
      health: s.stats.health,
      jobs: s.stats.comJobs + s.stats.indJobs,
    });
    if (s.history.length > 12 * 200) s.history.splice(0, s.history.length - 12 * 200);
    s.month = { income: 0, expenses: 0 };
    monthlyGoals(this);
    if (s.phase === 'running') monthlyNews(this);
    monthlyTips(this, this.roadCount);
    const d = dateOf(s);
    if (d.month === 0) {
      generateOffers(this);
      this.yearStarts.push(d.year);
      if (d.year % 10 === 0) this.message('news', `Happy new decade! ${s.meta.cityName} welcomes the ${d.year}s.`);
      for (const spec of Object.values(BALANCE.power.plants)) {
        if (spec.unlockYear === d.year) this.message('news', `New technology: the ${spec.name} is now available.`);
      }
      for (const spec of Object.values(BALANCE.civic)) {
        if (spec.unlockYear === d.year) this.message('news', `Now available: ${spec.name}.`);
      }
      for (const spec of Object.values(BALANCE.transport.roads)) {
        if (spec.unlockYear === d.year) this.message('news', `Now available: ${spec.name}s.`);
      }
      if (BALANCE.transport.subway.unlockYear === d.year) this.message('news', 'Now available: subways.');
    }
  }

  /** Yearly upkeep of road, rail and pipe networks. */
  private infraUpkeep(): InfraUpkeep {
    const s = this.state;
    const TR = BALANCE.transport;
    let roads = 0, transit = 0, utilities = 0;
    for (let i = 0; i < s.n * s.n; i++) {
      const code = s.transport[i];
      if (code) roads += TR.roads[ROAD_BY_CODE[code] ?? 'road'].upkeep;
      if (s.highway[i]) roads += TR.roads.highway.upkeep;
      if (s.onramp[i]) roads += 2;
      if (s.rail[i]) transit += TR.rail.upkeep;
      if (s.subway[i]) transit += TR.subway.upkeep;
      if (s.pipes[i]) utilities += TR.pipe.upkeep;
    }
    return { roads, transit, utilities };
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

  /** "How much of this plant/pump is in use" lines for a query, from its network's totals. */
  private usageLines(net: { own: number; supply: number; demand: number } | undefined, unit: string, problems: { text: string; fix: string }[]): string[] {
    if (!net) return [];
    const fmt = (v: number) => Math.round(v).toLocaleString();
    const own = Math.max(0, net.own);
    const load = net.supply > 0 ? Math.min(1, net.demand / net.supply) : 0;
    const used = own * load;
    const out = [`In use: ${fmt(used)} of ${fmt(own)} ${unit} (${Math.round(load * 100)}%) · ${fmt(own - used)} ${unit} spare`];
    if (Math.round(net.supply) !== Math.round(own)) {
      out.push(`Its network: ${fmt(net.demand)} ${unit} needed of ${fmt(net.supply)} ${unit} from all sources`);
    }
    if (net.demand > net.supply) {
      problems.push({
        text: `Overloaded: the network needs ${fmt(net.demand - net.supply)} ${unit} more than it gets.`,
        fix: unit === 'MW' ? 'Build another power plant on this grid, or connect it to one with spare power.' : 'Build another pump or water tower on this pipe network.',
      });
    }
    return out;
  }

  query(x: number, y: number): QueryResult | null {
    const s = this.state;
    if (!inBounds(s.n, x, y)) return null;
    const ti = y * s.n + x;
    const lines: string[] = [];
    const problems: { text: string; fix: string }[] = [];
    const b = s.buildings.get(s.bldg[ti]);
    lines.push(`Land value: ${s.landValue[ti]} / 255 · Pollution: ${s.pollution[ti]} / 255`);
    const cspec = b ? civicSpec(b) : undefined;
    if (b && cspec) return this.queryCivic(b, cspec, lines);
    const rspec = b ? rewardSpec(b) : undefined;
    if (b && rspec) {
      const out = [rspec.blurb];
      if (rspec.group === 'arcology') {
        out.push(`Residents: ${Math.round((rspec.residents ?? 0) * b.occupancy).toLocaleString()} of ${(rspec.residents ?? 0).toLocaleString()} · jobs ${Math.round((rspec.jobs ?? 0) * b.occupancy).toLocaleString()}`);
        out.push(`Power: ${b.powered ? 'yes' : 'NO'} · Water: ${b.water === false ? 'NO' : 'yes'}`);
      }
      if (rspec.upkeep) out.push(`Upkeep: $${rspec.upkeep.toLocaleString()}/year`);
      const probs = rspec.group === 'arcology' && (!b.powered || b.water === false) ? [{ text: 'Arcologies need power and water to fill up.', fix: 'Connect it to the grid and lay pipes within 4 tiles.' }] : [];
      return { title: rspec.name, lines: [...out, ...lines], problems: probs };
    }
    if (s.fire[ti]) lines.unshift(`ON FIRE (day ${s.fire[ti]})`);
    if (s.flood[ti]) lines.unshift(`Flooded (${s.flood[ti]} more days)`);
    if (!b && s.rubble[ti]) return { title: 'Rubble', lines: ['Destroyed in a disaster. Bulldoze it so the city can rebuild.', ...lines], problems: [] };
    const bspec = b ? businessSpec(b) : undefined;
    if (b && bspec) {
      return {
        title: bspec.name,
        lines: [`Business deal: pays the city $${bspec.income.toLocaleString()} a month.`, `Downside: ${bspec.downside}`,
          `Tearing it down breaks the contract (penalty $${(bspec.income * BALANCE.businessRules.penaltyMonths).toLocaleString()}).`, ...lines],
        problems: [],
      };
    }
    if (b?.plant) {
      const spec = BALANCE.power.plants[b.plant];
      const age = plantAgeYears(s, b);
      lines.unshift(`Output: ${Math.round(plantOutput(s, b)).toLocaleString()} MW of ${spec.output.toLocaleString()} MW`, ...this.usageLines(this.powerGrids.get(b.id), 'MW', problems),
        `Age: ${age.toFixed(1)} years (lifespan ${spec.lifespan})`, `Upkeep: $${spec.upkeep.toLocaleString()}/year`);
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
        const wUse = buildingWaterUse(b);
        if (wUse > 0) lines.push(`Water: ${b.water ? 'yes' : 'no'} · uses ${Math.round(wUse)} units`);
        lines.push(`Garbage: ${buildingGarbage(b).toFixed(1)} t/month · Crime here: ${s.crime[ti]} / 255`);
        if (kind === 'res' && b.commute !== undefined) lines.push(b.commute === 255 ? 'Commute: can’t reach enough jobs' : `Commute: ${b.commute} (lower is better)`);
        if (kind !== 'res' && b.workers !== undefined) lines.push(`Workers who can reach it: ${Math.round(b.workers * 100)}% of jobs`);
      }
      this.explain(problems, kind, b.powered || b.stage < STAGES, road, ev.score, ev.pollution, s.landValue[ti]);
      this.explainServices(problems, b, ti);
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
    const under: string[] = [];
    if (s.pipes[ti]) under.push('water pipe');
    if (s.subway[ti]) under.push('subway tunnel');
    if (under.length) lines.push(`Underground: ${under.join(', ')}`);
    if (this.wateredTiles[ti]) lines.push('Water service: yes');
    if (s.highway[ti]) {
      const cong = Math.round((s.traffic[ti] / 128) * 100);
      return { title: s.onramp[ti] ? 'Highway with on-ramp' : 'Highway', lines: [`Traffic: ${cong}% of capacity`, `Upkeep: $${BALANCE.transport.roads.highway.upkeep}/year per tile`, ...lines], problems: cong > 100 ? [{ text: 'Congested.', fix: 'Add another highway or transit to spread the load.' }] : [] };
    }
    if (s.transport[ti]) {
      const kind = ROAD_BY_CODE[s.transport[ti]] ?? 'road';
      const spec = BALANCE.transport.roads[kind];
      const cong = Math.round((s.traffic[ti] / 128) * 100);
      const extra = [`Traffic: ${cong}% of capacity (${spec.capacity.toLocaleString()} trips/month)`, `Upkeep: $${spec.upkeep}/year`];
      if (s.rail[ti]) extra.push('Rail crossing');
      if (s.onramp[ti]) extra.push('On-ramp to the highway');
      if (isWaterTile(s, x, y)) extra.push('Bridge');
      const probs = cong > 100 ? [{ text: 'Congested road.', fix: kind === 'avenue' ? 'Build parallel roads, a highway, or transit.' : 'Drag an avenue over it to upgrade, or add another route.' }] : [];
      return { title: s.oneway[ti] && kind === 'oneway' ? 'One-way road' : spec.name, lines: [...extra, ...lines], problems: probs };
    }
    if (s.rail[ti]) return { title: isWaterTile(s, x, y) ? 'Rail bridge' : 'Rail', lines: [`Upkeep: $${BALANCE.transport.rail.upkeep}/year`, ...lines], problems: [] };
    if (s.power[ti]) return { title: 'Power line', lines: [`Carries power: ${this.poweredTiles[ti] ? 'yes' : 'no plant connected'}`, ...lines], problems: [] };
    return { title: isWaterTile(s, x, y) ? 'Water' : s.trees[ti] ? 'Woods' : 'Open land', lines, problems };
  }

  private queryCivic(b: Building, spec: NonNullable<ReturnType<typeof civicSpec>>, lines: string[]): QueryResult {
    const s = this.state;
    const problems: { text: string; fix: string }[] = [];
    const out: string[] = [spec.blurb];
    const fund = s.budget.funding[spec.dept] ?? 100;
    out.push(`Upkeep: $${Math.round(spec.upkeep * fund / 100).toLocaleString()}/year (${BALANCE.services.depts[spec.dept]} funding ${fund}%)`);
    if (civicNeedsPower(spec)) {
      out.push(`Power: ${b.powered ? 'yes' : 'NO'}`);
      if (!b.powered) problems.push({ text: 'No power: it barely works.', fix: 'Connect it to the power grid.' });
    }
    if (spec.radius) out.push(`Serves about ${spec.radius} tiles around it`);
    switch (spec.category) {
      case 'water': {
        const touches = b.kind === 'water-pump' && planCivicTouchesWater(s, b);
        out.push(`Pumps up to ${Math.round((spec.capacity ?? 0) * (touches ? 2 : 1)).toLocaleString()} units/month${touches ? ' (next to water: doubled)' : ''}`);
        if (!b.powered) out.push('Not pumping: it needs power.');
        else out.push(...this.usageLines(this.waterNets.get(b.id), 'units', problems));
        out.push(`Whole city: ${s.stats.waterDemand.toLocaleString()} units needed (including homes beyond pipe reach) · ${s.stats.waterSupply.toLocaleString()} supplied`);
        if (!s.pipes.some((v) => v)) problems.push({ text: 'No pipes yet.', fix: 'Press U and drag water pipes from here under your neighborhoods.' });
        break;
      }
      case 'waterTreatment': out.push(`Cleans ${(spec.capacity ?? 0).toLocaleString()} units/month (health bonus)`); break;
      case 'landfill': {
        const cap = spec.capacity ?? 1;
        out.push(`Filled: ${Math.round(((b.fill ?? 0) / cap) * 100)}% (${Math.round(b.fill ?? 0).toLocaleString()} of ${cap.toLocaleString()} t)`);
        if (landfillStage(b) >= 3) problems.push({ text: 'Nearly full.', fix: 'Build another landfill or an incinerator.' });
        break;
      }
      case 'incinerator':
        out.push(`Burns ${(spec.capacity ?? 0).toLocaleString()} t/month${spec.power ? ` and makes ${Math.round(generatorOutput(s, b))} MW` : ''}`);
        if (spec.power) out.push(...this.usageLines(this.powerGrids.get(b.id), 'MW', problems));
        break;
      case 'jail': out.push(`City inmates: ${s.stats.inmates.toLocaleString()} / capacity ${s.stats.jailCapacity.toLocaleString()}`); break;
      case 'seaport': out.push(`Industry jobs: ${s.stats.indJobs.toLocaleString()} (a port is needed above ${BALANCE.transport.portThreshold.toLocaleString()})`); break;
      case 'airport': out.push(`Commercial jobs: ${s.stats.comJobs.toLocaleString()} (airports are needed above ${BALANCE.transport.airportThreshold.toLocaleString()})`); break;
      case 'busStop': case 'railStation': case 'subwayStation':
        out.push(`Transit riders citywide: ${s.stats.transitRiders.toLocaleString()} per month`);
        out.push('A line needs at least two connected stations.');
        break;
      default: break;
    }
    return { title: spec.name, lines: [...out, ...lines], problems };
  }

  private explainServices(problems: { text: string; fix: string }[], b: Building, ti: number): void {
    const s = this.state;
    const cov = this.coverage;
    if (b.stage < STAGES) return;
    if (b.density >= 2 && waterRequired(s) && !b.water) problems.unshift({ text: 'No water: can’t fill beyond a third.', fix: 'Build a water pump or tower and run pipes within 4 tiles (U for underground view).' });
    if (b.zone === 'res' && b.commute === 255 && s.stats.comJobs + s.stats.indJobs > 0) problems.push({ text: 'Residents can’t reach enough jobs by road.', fix: 'Connect this neighborhood to job areas, or add transit.' });
    else if (b.zone === 'res' && (b.commute ?? 0) > BALANCE.services.effects.commuteOk) problems.push({ text: 'Long commute.', fix: 'Fix congestion with avenues or highways, or add bus, rail or subway stations.' });
    if (b.zone !== 'res' && b.workers !== undefined && b.workers < 0.5) problems.push({ text: 'Few workers can get here.', fix: 'Connect it to homes by road, or zone homes nearby.' });
    if (s.crime[ti] > 90) problems.push({ text: `High crime (${s.crime[ti]}).`, fix: cov && cov.police[ti] < 0.2 ? 'Build a police station nearby.' : 'Fund police fully and build a jail if it is full.' });
    if (cov && cov.fire[ti] < 0.1 && b.density >= 2) problems.push({ text: 'No fire protection.', fix: 'Build a fire station nearby.' });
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
      pipes: s.pipes.slice(),
      rail: s.rail.slice(),
      subway: s.subway.slice(),
      highway: s.highway.slice(),
      onramp: s.onramp.slice(),
      oneway: s.oneway.slice(),
      traffic: s.traffic.slice(),
      watered: s.watered.slice(),
      rubble: s.rubble.slice(),
      fire: s.fire.slice(),
      flood: s.flood.slice(),
      bldg: s.bldg.slice(),
      buildings: Array.from(s.buildings.values(), (b) => ({ ...b })),
    };
  }

  takeDelta(): WorldDelta | null {
    if (this.dirtyCorners.size === 0 && this.dirtyTiles.size === 0 && this.bldgOps.length === 0 && !this.trafficChanged && !this.waterChanged) return null;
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
    const extra = {
      pipes: new Uint8Array(k), rail: new Uint8Array(k), subway: new Uint8Array(k), highway: new Uint8Array(k), onramp: new Uint8Array(k), oneway: new Uint8Array(k),
      rubble: new Uint8Array(k), fire: new Uint8Array(k), flood: new Uint8Array(k),
    };
    for (let i = 0; i < k; i++) {
      const ti = tileIdx[i];
      trees[i] = s.trees[ti];
      transport[i] = s.transport[ti];
      zones[i] = s.zones[ti];
      power[i] = s.power[ti];
      bldg[i] = s.bldg[ti];
      extra.pipes[i] = s.pipes[ti];
      extra.rail[i] = s.rail[ti];
      extra.subway[i] = s.subway[ti];
      extra.highway[i] = s.highway[ti];
      extra.onramp[i] = s.onramp[ti];
      extra.oneway[i] = s.oneway[ti];
      extra.rubble[i] = s.rubble[ti];
      extra.fire[i] = s.fire[ti];
      extra.flood[i] = s.flood[ti];
    }
    const buildings = this.bldgOps;
    this.dirtyCorners = new Set();
    this.dirtyTiles = new Set();
    this.bldgOps = [];
    const d: WorldDelta = { cornerIdx, cornerVal, tileIdx, trees, transport, zones, power, bldg, buildings, ...extra };
    if (this.trafficChanged) { d.traffic = s.traffic.slice(); this.trafficChanged = false; }
    if (this.waterChanged) { d.watered = s.watered.slice(); this.waterChanged = false; }
    return d;
  }

  /** Values (0..255) for a data-map overlay. 0 means nothing to show on that tile. */
  dataMap(kind: DataMapKind): Uint8Array {
    const s = this.state;
    const N = s.n * s.n;
    const out = new Uint8Array(N);
    const cov = this.coverage;
    const fromField = (f: Float32Array | undefined, scale: number) => {
      if (!f) return;
      for (let i = 0; i < N; i++) out[i] = Math.min(255, Math.round(f[i] * scale));
    };
    switch (kind) {
      case 'landValue': for (let i = 0; i < N; i++) out[i] = s.landValue[i] > 1 ? s.landValue[i] : 0; break;
      case 'pollution': out.set(s.pollution); break;
      case 'crime': out.set(s.crime); break;
      case 'traffic': for (let i = 0; i < N; i++) if (s.transport[i] || s.highway[i]) out[i] = Math.max(1, Math.min(255, s.traffic[i])); break;
      case 'police': fromField(cov?.police, 255); break;
      case 'fire': fromField(cov?.fire, 255); break;
      case 'health':
        fromField(cov?.health, 255);
        for (let i = 0; i < N; i++) if (s.bldg[i] && this.healthMap[i]) out[i] = this.healthMap[i];
        break;
      case 'education': fromField(cov?.education, 255); break;
      case 'parks': fromField(cov?.parks, 255 / 60); break;
      case 'fireRisk': out.set(this.fireMap); break;
      case 'water': for (let i = 0; i < N; i++) out[i] = this.wateredTiles[i] ? 200 : s.bldg[i] ? 40 : 0; break;
      case 'power': for (let i = 0; i < N; i++) out[i] = this.poweredTiles[i] ? 200 : s.bldg[i] || s.zones[i] ? 40 : 0; break;
      case 'density':
      case 'garbage':
        for (const b of s.buildings.values()) {
          if (b.zone === 'civic') continue;
          const per = kind === 'density'
            ? (b.capacity * b.occupancy) / (b.size * b.size) / 2
            : (buildingGarbage(b) / (b.size * b.size)) * 14;
          const v = Math.max(1, Math.min(255, Math.round(per)));
          for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) out[(b.y + dy) * s.n + b.x + dx] = v;
        }
        break;
    }
    return out;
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
      policy: s.policy,
      connections: edgeConnections(s),
      disasters: s.disasters,
      unitsAvailable: unitsAvailable(s),
      randomDisasters: s.settings.disasters,
      rewards: s.rewards,
      built: Array.from(s.buildings.values()).filter((b) => rewardSpec(b)).map((b) => b.kind),
    };
  }
}

function planCivicTouchesWater(s: CityState, b: Building): boolean {
  for (let k = -1; k <= b.size; k++) {
    for (const [tx, ty] of [[b.x + k, b.y - 1], [b.x + k, b.y + b.size], [b.x - 1, b.y + k], [b.x + b.size, b.y + k]]) {
      if (inBounds(s.n, tx, ty) && isWaterTile(s, tx, ty)) return true;
    }
  }
  return false;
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
