/**
 * Simulation worker entry point. Owns the Engine, runs the game clock, and
 * streams world deltas + HUD stats back to the main thread.
 */
import { BALANCE, type SpeedName } from '../config/balance';
import type { FromWorker, ToWorker, WorldDelta } from '../shared/protocol';
import { deserializeState, serializeState, type SaveFile } from '../save/serialize';
import { runMigrations } from '../save/migrations';
import { Engine } from './engine';

interface WorkerCtx {
  postMessage(msg: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<ToWorker>) => void) | null;
}
const ctx = globalThis as unknown as WorkerCtx;

let engine: Engine | null = null;
let speed: SpeedName = 'paused';
let acc = 0;
let last = performance.now();
let lastStatsKey = '';

function post(msg: FromWorker, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

function deltaTransfers(d: WorldDelta): Transferable[] {
  const arrays = [d.cornerIdx, d.cornerVal, d.tileIdx, d.trees, d.transport, d.zones, d.power, d.bldg, d.pipes, d.rail, d.subway, d.highway, d.onramp, d.oneway, d.rubble, d.fire, d.flood];
  if (d.traffic) arrays.push(d.traffic);
  if (d.watered) arrays.push(d.watered);
  return arrays.map((a) => a.buffer as ArrayBuffer);
}

function flush(forceStats = false): void {
  if (!engine) return;
  const delta = engine.takeDelta();
  if (delta) post({ type: 'delta', delta }, deltaTransfers(delta));
  const messages = engine.takeMessages();
  if (messages.length) post({ type: 'messages', messages });
  for (const year of engine.takeYearStarts()) post({ type: 'yearStart', year });
  for (const event of engine.takeEvents()) post({ type: 'event', event });
  const stats = engine.stats(speed);
  const b = stats.budget;
  const key = `${stats.phase}|${stats.day}|${stats.funds}|${stats.population}|${stats.speed}|${stats.canUndo}|${stats.autosaveYears}`
    + `|${b.tax.res},${b.tax.com},${b.tax.ind}|${Object.values(b.funding).join(',')}|${stats.loans.length}|${stats.pendingReward}`;
  if (forceStats || key !== lastStatsKey) {
    lastStatsKey = key;
    post({ type: 'stats', stats });
  }
}

function start(e: Engine, loaded: boolean): void {
  engine = e;
  acc = 0;
  // New cities run once founded; loaded cities open paused so the mayor can get their bearings.
  speed = e.state.phase === 'running' && !loaded ? 'medium' : 'paused';
  const world = e.worldInit();
  post(
    { type: 'ready', world, stats: e.stats(speed) },
    [world.heights, world.trees, world.transport, world.zones, world.power, world.bldg, world.pipes, world.rail, world.subway,
      world.highway, world.onramp, world.oneway, world.traffic, world.watered, world.rubble, world.fire, world.flood].map((a) => a.buffer as ArrayBuffer),
  );
  flush(true);
}

ctx.onmessage = (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'new':
        start(Engine.newGame(msg.params), false);
        break;
      case 'load': {
        const save = runMigrations(msg.save) as SaveFile;
        start(new Engine(deserializeState(save)), true);
        break;
      }
      case 'cmd': {
        if (!engine) return;
        const wasTerraform = engine.state.phase === 'terraform';
        const result = engine.apply(msg.cmd);
        if (wasTerraform && engine.state.phase === 'running') speed = 'medium';
        post({ type: 'cmdResult', id: msg.id, result });
        flush(true);
        break;
      }
      case 'speed':
        speed = msg.speed;
        flush(true);
        break;
      case 'query': {
        post({ type: 'queryResult', reqId: msg.reqId, result: engine ? engine.query(msg.x, msg.y) : null });
        break;
      }
      case 'history': {
        post({ type: 'history', reqId: msg.reqId, history: engine ? engine.state.history.slice() : [] });
        break;
      }
      case 'dataMap': {
        if (!engine) return;
        const values = engine.dataMap(msg.map);
        post({ type: 'dataMap', reqId: msg.reqId, map: msg.map, values }, [values.buffer]);
        break;
      }
      case 'snapshot': {
        if (!engine) return;
        const save = serializeState(engine.syncState(), engine.stats(speed).population);
        post({ type: 'snapshot', reqId: msg.reqId, save });
        break;
      }
    }
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (!engine) return;
  if (engine.state.phase === 'running' && speed !== 'paused') {
    acc += dt * BALANCE.time.daysPerSecond[speed];
    let steps = 0;
    while (acc >= 1 && steps < 120) {
      engine.tick();
      acc -= 1;
      steps++;
    }
    if (steps >= 120) acc = 0; // never spiral if the sim falls behind
  }
  flush();
}, 33);
