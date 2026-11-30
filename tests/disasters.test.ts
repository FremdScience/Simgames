// Phase 5: disasters, emergency response, rewards, landmarks, arcologies and the landmark goal.
import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/config/balance';
import { Engine } from '../src/sim/engine';
import { serializeState, deserializeState } from '../src/save/serialize';
import { encodeSaveFile, decodeSaveFile } from '../src/save/format';
import { params } from './helpers';

const flat = { mode: 'flat' as const, seed: 1, hills: 0, water: 0, trees: 0 };

function days(e: Engine, d: number) {
  for (let i = 0; i < d; i++) e.tick();
}

/** Temporarily override balance numbers (restored afterwards, even if the test fails). */
function withBalance<T>(target: object, patch: Record<string, unknown>, fn: () => T): T {
  const obj = target as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  for (const k of Object.keys(patch)) { saved[k] = obj[k]; obj[k] = patch[k]; }
  try {
    return fn();
  } finally {
    Object.assign(obj, saved);
  }
}

/** A built-up town: homes, shops and industry along a road, powered. */
function town(over = {}) {
  const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950, ...over }));
  e.apply({ type: 'foundCity' });
  e.apply({ type: 'setDisasters', on: false });
  e.apply({ type: 'road', x0: 2, y0: 30, x1: 62, y1: 30 });
  e.apply({ type: 'zone', x0: 4, y0: 26, x1: 40, y1: 29, zone: 'res', density: 1 });
  e.apply({ type: 'zone', x0: 4, y0: 31, x1: 40, y1: 34, zone: 'com', density: 1 });
  e.apply({ type: 'zone', x0: 41, y0: 26, x1: 60, y1: 29, zone: 'ind', density: 1 });
  e.apply({ type: 'plant', kind: 'coal', x: 50, y: 40 });
  e.apply({ type: 'powerLine', x0: 51, y0: 39, x1: 51, y1: 29 });
  days(e, 360);
  e.state.funds = 1_000_000;
  return e;
}

const rubbleCount = (e: Engine) => e.state.rubble.reduce((a, v) => a + (v ? 1 : 0), 0);
const FIRE = BALANCE.disasters.fire;

describe('fire', () => {
  it('burns unattended buildings down to rubble, dies out, and the rubble can be cleared', () => {
    const e = town();
    const s = e.state;
    const target = Array.from(s.buildings.values()).find((b) => b.zone === 'res' && b.x > 10)!;
    withBalance(FIRE, { naturalPutOut: 0 }, () => {
      expect(e.apply({ type: 'disaster', kind: 'fire', x: target.x, y: target.y }).ok).toBe(true);
      expect(s.fire[target.y * s.n + target.x]).toBeGreaterThan(0);
      days(e, FIRE.burnDays + 2);
    });
    expect(s.buildings.has(target.id)).toBe(false);
    expect(s.rubble[target.y * s.n + target.x]).toBeGreaterThan(0);
    expect(e.apply({ type: 'disaster', kind: 'fire', x: 0, y: 0 }).ok).toBe(false); // nothing to burn there
    withBalance(FIRE, { naturalPutOut: 0.9 }, () => days(e, 20)); // rain
    expect(s.stats.burning).toBe(0);
    expect(s.disasters.active.some((d) => d.kind === 'fire')).toBe(false);
    expect(e.query(target.x, target.y)!.title).toBe('Rubble');
    expect(e.apply({ type: 'bulldoze', x0: 0, y0: 0, x1: 63, y1: 63 }).ok).toBe(true);
    expect(s.rubble.every((v) => v === 0)).toBe(true);
  });

  it('fire units put fires out', () => {
    const e = town();
    const s = e.state;
    e.apply({ type: 'civic', kind: 'fire', x: 10, y: 36 });
    days(e, 2);
    const target = Array.from(s.buildings.values()).find((b) => b.zone === 'res' && b.x > 25)!;
    e.apply({ type: 'disaster', kind: 'fire', x: target.x, y: target.y });
    expect(e.apply({ type: 'dispatch', unit: 'fire', x: target.x, y: target.y }).ok).toBe(true);
    expect(s.disasters.units.length).toBe(1);
    days(e, 12);
    expect(s.stats.burning).toBe(0);
    expect(s.buildings.has(target.id)).toBe(true);
    expect(s.disasters.units.length).toBe(0); // units go home when the fire is out
  });

  it('can only dispatch units the city has', () => {
    const e = town();
    expect(e.apply({ type: 'dispatch', unit: 'police', x: 10, y: 10 }).message).toMatch(/police station/);
  });

  it('fires started by other disasters burn too', () => {
    const e = town();
    const s = e.state;
    const b = Array.from(s.buildings.values()).find((x) => x.zone === 'com')!;
    // Light it directly, without a fire disaster on the list (as an earthquake or UFO does).
    s.fire[b.y * s.n + b.x] = 1;
    s.stats.burning = 1;
    withBalance(FIRE, { naturalPutOut: 0 }, () => days(e, FIRE.burnDays + 2));
    expect(s.buildings.has(b.id)).toBe(false);
  });
});

describe('other disasters', () => {
  it('floods low ground near water and the water recedes', () => {
    const e = Engine.newGame(params({ size: 64, terrain: flat, startYear: 1950 }));
    for (let y = 0; y < 64; y += 2) e.apply({ type: 'terraform', op: 'water', cx: 40, cy: y, radius: 1 });
    e.apply({ type: 'foundCity' });
    const s = e.state;
    expect(e.apply({ type: 'disaster', kind: 'flood', x: 40, y: 32 }).ok).toBe(true);
    expect(s.flood.some((v) => v > 0)).toBe(true);
    expect(e.query(37, 32)!.lines.some((l) => l.startsWith('Flooded'))).toBe(true);
    days(e, BALANCE.disasters.flood.days + 2);
    expect(s.flood.every((v) => v === 0)).toBe(true);
    expect(s.disasters.active.length).toBe(0);
  });

  it('floods need water nearby', () => {
    const e = town();
    expect(e.apply({ type: 'disaster', kind: 'flood', x: 20, y: 28 }).ok).toBe(false);
  });

  it('a tornado cuts a path of destruction and blows itself out', () => {
    const e = town();
    const s = e.state;
    expect(e.apply({ type: 'disaster', kind: 'tornado', x: 20, y: 28 }).ok).toBe(true);
    days(e, BALANCE.disasters.tornado.days + 1);
    expect(rubbleCount(e)).toBeGreaterThan(0);
    expect(s.disasters.active.some((d) => d.kind === 'tornado')).toBe(false);
  });

  it('an earthquake shakes the camera and topples buildings', () => {
    const e = town();
    e.takeEvents();
    expect(e.apply({ type: 'disaster', kind: 'earthquake', x: 25, y: 30 }).ok).toBe(true);
    const ev = e.takeEvents();
    expect(ev.some((x) => x.kind === 'shake')).toBe(true);
    expect(ev.some((x) => x.kind === 'disaster')).toBe(true);
    expect(rubbleCount(e)).toBeGreaterThan(0);
  });

  it('police units break up riots', () => {
    const e = town();
    const s = e.state;
    e.apply({ type: 'civic', kind: 'police', x: 10, y: 36 });
    expect(e.apply({ type: 'disaster', kind: 'riot', x: 20, y: 28 }).ok).toBe(true);
    e.apply({ type: 'dispatch', unit: 'police', x: 20, y: 28 });
    const riot = s.disasters.active.find((d) => d.kind === 'riot')!;
    for (let i = 0; i < 40 && s.disasters.active.some((d) => d.kind === 'riot'); i++) {
      // Keep the unit on top of the moving crowd.
      const u = s.disasters.units.find((x) => x.kind === 'police');
      if (u) { u.x = Math.round(riot.x); u.y = Math.round(riot.y); }
      days(e, 1);
    }
    expect(s.disasters.active.some((d) => d.kind === 'riot')).toBe(false);
  });

  it('a UFO heads for the city, zaps buildings and leaves', () => {
    const e = town();
    const s = e.state;
    expect(e.apply({ type: 'disaster', kind: 'ufo', x: 5, y: 55 }).ok).toBe(true); // starts over open land
    days(e, BALANCE.disasters.ufo.days + FIRE.burnDays + 2);
    expect(rubbleCount(e)).toBeGreaterThan(0);
    expect(s.disasters.active.some((d) => d.kind === 'ufo')).toBe(false);
  });

  it('random disasters only happen when switched on', () => {
    withBalance(BALANCE.disasters, { monthlyChance: 1, minPopulation: 0, minYears: 0 }, () => {
      const off = town();
      off.state.disasters.lastDay = -100_000;
      days(off, 31);
      expect(off.state.disasters.lastDay).toBe(-100_000);
      const on = town();
      on.apply({ type: 'setDisasters', on: true });
      on.state.disasters.lastDay = -100_000;
      days(on, 31);
      expect(on.state.disasters.lastDay).toBeGreaterThan(0);
    });
  });
});

describe('rewards, landmarks and arcologies', () => {
  const R = BALANCE.rewards;

  it('rewards unlock with the city, are free, and come one of each', () => {
    const e = town();
    const s = e.state;
    expect(e.apply({ type: 'reward', kind: 'mayor-house', x: 10, y: 40 }).message).toMatch(/Not offered/);
    withBalance(R['mayor-house'], { minPop: 1, minApproval: 0 }, () => withBalance(R.statue, { minPop: 1, minApproval: 0 }, () => days(e, 30)));
    expect(s.rewards.unlocked).toContain('mayor-house');
    expect(s.rewards.unlocked).toContain('statue');
    expect(s.rewards.unlocked).not.toContain('opera-house');
    const f = s.funds;
    expect(e.apply({ type: 'reward', kind: 'mayor-house', x: 10, y: 40 }).ok).toBe(true);
    expect(s.funds).toBe(f);
    expect(e.apply({ type: 'reward', kind: 'mayor-house', x: 20, y: 40 }).message).toMatch(/Already built/);
    expect(e.query(10, 40)!.title).toBe(R['mayor-house'].name);
    // Unlocked rewards stay available (and survive a save).
    expect(e.syncState().rewards.unlocked).toContain('statue');
  });

  it('landmarks cost money and raise nearby land value', () => {
    const e = town();
    const s = e.state;
    days(e, 30);
    const lv = s.landValue[44 * s.n + 22];
    const f = s.funds;
    expect(e.apply({ type: 'reward', kind: 'clock-tower', x: 22, y: 42 }).ok).toBe(true);
    expect(f - s.funds).toBe(R['clock-tower'].cost);
    days(e, 30);
    expect(s.landValue[44 * s.n + 22]).toBeGreaterThan(lv);
  });

  it('landmarks and parks need no power, so they never count as blacked out', () => {
    const e = town();
    expect(e.apply({ type: 'reward', kind: 'clock-tower', x: 5, y: 50 }).ok).toBe(true); // far from the grid
    expect(e.apply({ type: 'civic', kind: 'park-small', x: 8, y: 50 }).ok).toBe(true);
    const unpowered = e.state.stats.unpowered;
    days(e, 31);
    for (const b of e.state.buildings.values()) if (b.kind === 'clock-tower' || b.kind === 'park-small') expect(b.powered, b.kind).toBe(true);
    expect(e.state.stats.unpowered).toBeLessThanOrEqual(unpowered);
  });

  it('lighthouses must stand by the water', () => {
    const e = town();
    expect(e.apply({ type: 'reward', kind: 'lighthouse', x: 22, y: 42 }).ok).toBe(false);
  });

  it('arcologies unlock late, need power and water, and fill with residents', () => {
    const e = town({ startYear: 2000 });
    expect(e.apply({ type: 'reward', kind: 'arco-terrace', x: 20, y: 42 }).message).toMatch(/residents/);
    const sb = town({ startYear: 2000, difficulty: 'sandbox' });
    expect(sb.apply({ type: 'reward', kind: 'arco-terrace', x: 20, y: 42 }).ok).toBe(true);
    // Hook it up: a power line from the town, and a row of pumps beside it (powered through it).
    sb.apply({ type: 'powerLine', x0: 21, y0: 35, x1: 21, y1: 41 });
    for (let y = 42; y <= 45; y++) expect(sb.apply({ type: 'civic', kind: 'water-pump', x: 24, y }).ok).toBe(true);
    const pop0 = sb.state.stats.population;
    days(sb, 360 * 2);
    const arco = Array.from(sb.state.buildings.values()).find((b) => b.kind === 'arco-terrace')!;
    expect(arco.powered).toBe(true);
    expect(arco.water).toBe(true);
    expect(arco.occupancy).toBeGreaterThan(0.3);
    expect(sb.state.stats.population).toBeGreaterThan(pop0 + 3000);
  });

  it('a landmark goal is met once it stands', () => {
    const e = town({ goal: { type: 'landmark', target: 0, landmark: 'statue', deadlineYear: null } });
    expect(e.stats('medium').goalHealth!.target).toBe(false);
    withBalance(R.statue, { minPop: 1, minApproval: 0 }, () => days(e, 30));
    expect(e.apply({ type: 'reward', kind: 'statue', x: 12, y: 40 }).ok).toBe(true);
    days(e, 30);
    expect(e.stats('medium').goalHealth!.target).toBe(true);
  });
});

describe('saving', () => {
  it('disasters in progress survive save/load and stay deterministic', async () => {
    const a = town();
    const target = Array.from(a.state.buildings.values()).find((b) => b.zone === 'res')!;
    a.apply({ type: 'disaster', kind: 'fire', x: target.x, y: target.y });
    days(a, 3);
    const b = new Engine(deserializeState(await decodeSaveFile(await encodeSaveFile(serializeState(a.syncState())))));
    expect(b.state.fire.some((v) => v > 0)).toBe(true);
    days(a, 30);
    days(b, 30);
    expect(Buffer.from(b.state.rubble).equals(Buffer.from(a.state.rubble))).toBe(true);
    expect(b.state.buildings.size).toBe(a.state.buildings.size);
  });
});
