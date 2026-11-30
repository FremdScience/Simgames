import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Engine } from '../src/sim/engine';
import { serializeState, deserializeState } from '../src/save/serialize';
import { encodeSaveFile, decodeSaveFile } from '../src/save/format';
import { runMigrations, SaveVersionError, SAVE_VERSION } from '../src/save/migrations';
import { params } from './helpers';
import { BALANCE } from '../src/config/balance';

function stateHash(e: Engine): string {
  const s = e.syncState();
  const json = JSON.stringify(serializeState(s).state);
  let h = 0;
  for (let i = 0; i < json.length; i++) h = (Math.imul(h, 31) + json.charCodeAt(i)) | 0;
  return `${h}:${json.length}`;
}

function playSome(e: Engine) {
  e.apply({ type: 'terraform', op: 'raise', cx: 20, cy: 20, radius: 2 });
  e.apply({ type: 'trees', op: 'add', x: 40, y: 40, radius: 2 });
  e.apply({ type: 'foundCity' });
  e.apply({ type: 'road', x0: 5, y0: 30, x1: 50, y1: 30 });
  e.apply({ type: 'plop', zone: 'res', density: 1, x: 10, y: 31, size: 1 });
  e.apply({ type: 'plop', zone: 'com', density: 2, x: 12, y: 31, size: 2 });
}

describe('save round-trip', () => {
  it('serialize -> deserialize preserves everything', async () => {
    const e = Engine.newGame(params());
    playSome(e);
    for (let i = 0; i < 100; i++) e.tick();
    const file = serializeState(e.syncState());
    const bytes = await encodeSaveFile(file);
    expect(bytes[0]).toBe(0x1f); // gzip magic
    const back = await decodeSaveFile(bytes);
    const e2 = new Engine(deserializeState(back));
    expect(stateHash(e2)).toBe(stateHash(e));
    expect(e2.state.buildings.size).toBe(2);
    expect(Buffer.from(e2.state.heights).equals(Buffer.from(e.state.heights))).toBe(true);
  });

  it('a loaded game continues exactly like the original (determinism)', async () => {
    const a = Engine.newGame(params({ size: 96 }));
    playSome(a);
    for (let i = 0; i < 200; i++) a.tick();
    const bytes = await encodeSaveFile(serializeState(a.syncState()));
    const b = new Engine(deserializeState(await decodeSaveFile(bytes)));
    const cont = (e: Engine) => {
      for (let i = 0; i < 400; i++) e.tick();
      e.apply({ type: 'plop', zone: 'ind', density: 3, x: 60, y: 31, size: 3 });
      e.apply({ type: 'trees', op: 'add', x: 70, y: 70, radius: 3 });
      e.apply({ type: 'civic', kind: 'water-tower', x: 20, y: 31 });
      e.apply({ type: 'underground', layer: 'pipes', x0: 5, y0: 32, x1: 40, y1: 32 });
      e.apply({ type: 'civic', kind: 'police', x: 25, y: 31 });
      for (let i = 0; i < 400; i++) e.tick();
    };
    cont(a);
    cont(b);
    expect(stateHash(b)).toBe(stateHash(a));
  });

  it('rejects junk and newer saves with clear errors', async () => {
    await expect(decodeSaveFile(new TextEncoder().encode('hello'))).rejects.toThrow(/not a valid/);
    await expect(decodeSaveFile(new TextEncoder().encode('{"format":"other"}'))).rejects.toThrow(/not a SimBuilder/);
    const future = { format: 'simbuilder', version: SAVE_VERSION + 5, state: {} };
    expect(() => runMigrations(future)).toThrow(SaveVersionError);
  });
});

describe('migrations', () => {
  it('runs a migration chain in order', () => {
    const chain = {
      1: (s: any) => ({ ...s, a: 1 }),
      2: (s: any) => ({ ...s, b: s.a + 1 }),
    };
    const out = runMigrations({ format: 'simbuilder', version: 1 }, chain, 3);
    expect(out).toMatchObject({ version: 3, a: 1, b: 2 });
  });

  it('v1 saves migrate: 1A sample buildings become zoned, finished buildings', async () => {
    const bytes = new Uint8Array(Buffer.from(readFileSync(new URL('./fixtures/v1-small-city.simbuilder.b64', import.meta.url), 'utf8'), 'base64'));
    const save = await decodeSaveFile(bytes);
    expect(save.version).toBe(SAVE_VERSION);
    const e = new Engine(deserializeState(save));
    const b = Array.from(e.state.buildings.values())[0];
    expect(b.stage).toBe(3);
    expect(b.capacity).toBeGreaterThan(0);
    expect(e.state.zones[b.y * e.state.n + b.x]).not.toBe(0);
    expect(e.state.power.length).toBe(e.state.n * e.state.n);
  });

  it('v2 saves migrate: new layers, department funding and a water grace period', async () => {
    const bytes = new Uint8Array(Buffer.from(readFileSync(new URL('./fixtures/v2-small-city.simbuilder.b64', import.meta.url), 'utf8'), 'base64'));
    const save = await decodeSaveFile(bytes);
    const e = new Engine(deserializeState(save));
    const s = e.state;
    expect(s.pipes.length).toBe(s.n * s.n);
    expect(s.watered.length).toBe(s.n * s.n);
    expect(s.budget.funding.police).toBe(100);
    expect(s.lastReport.transit).toBe(0);
    if (s.phase !== 'terraform') expect(s.goal.waterGraceMonths).toBe(BALANCE.services.waterGraceMonths);
    for (let i = 0; i < 90; i++) e.tick();
    expect(Number.isFinite(s.stats.crime)).toBe(true);
  });

  it('v3 saves migrate: neighbors, empty ordinances and deals, new report categories', async () => {
    const bytes = new Uint8Array(Buffer.from(readFileSync(new URL('./fixtures/v3-small-city.simbuilder.b64', import.meta.url), 'utf8'), 'base64'));
    const e = new Engine(deserializeState(await decodeSaveFile(bytes)));
    const p = e.state.policy;
    expect(p.neighbors.length).toBe(4);
    expect(p.ordinances).toEqual([]);
    expect(p.deals).toEqual([]);
    expect(p.nextPetitionDay).toBeGreaterThan(e.state.day);
    expect(e.state.lastReport.dealIncome).toBe(0);
    for (let i = 0; i < 90; i++) e.tick();
  });

  it('v4 saves migrate: empty disaster layers, no rewards yet, random disasters per difficulty', async () => {
    const bytes = new Uint8Array(Buffer.from(readFileSync(new URL('./fixtures/v4-small-city.simbuilder.b64', import.meta.url), 'utf8'), 'base64'));
    const e = new Engine(deserializeState(await decodeSaveFile(bytes)));
    const s = e.state;
    expect(s.rubble.length).toBe(s.n * s.n);
    expect(s.fire.every((v) => v === 0)).toBe(true);
    expect(s.flood.every((v) => v === 0)).toBe(true);
    expect(s.disasters.active).toEqual([]);
    expect(s.disasters.lastDay).toBe(s.day); // no random disaster straight after loading an old city
    expect(s.rewards.unlocked).toEqual([]);
    expect(s.settings.disasters).toBe(s.meta.difficulty !== 'sandbox');
    expect(s.lastReport.landmarks).toBe(0);
    for (let i = 0; i < 90; i++) e.tick();
  });

  it('every committed fixture save still loads', async () => {
    // Fixtures are stored base64-encoded (text) copies of real .simbuilder files.
    const fixtures = ['v1', 'v2', 'v3', 'v4', 'v5'].map((v) => `${v}-small-city.simbuilder.b64`);
    for (const f of fixtures) {
      const bytes = new Uint8Array(Buffer.from(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'), 'base64'));
      const save = await decodeSaveFile(bytes);
      const e = new Engine(deserializeState(save));
      expect(e.state.n).toBeGreaterThan(0);
      for (let i = 0; i < 60; i++) e.tick();
    }
  });
});
