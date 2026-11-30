// Regenerates fixture saves. Only runs when GEN_FIXTURES=1:
//   GEN_FIXTURES=1 npx vitest run tests/gen-fixtures.test.ts
// Fixtures for OLD versions must never be regenerated; add a new file per save version.
import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { Engine } from '../src/sim/engine';
import { serializeState } from '../src/save/serialize';
import { encodeSaveFile } from '../src/save/format';
import { SAVE_VERSION } from '../src/save/migrations';
import { params } from './helpers';

it.runIf(process.env.GEN_FIXTURES === '1')('generate fixture for current save version', async () => {
  const e = Engine.newGame(params({ size: 64, cityName: 'Fixture Falls' }));
  e.apply({ type: 'terraform', op: 'raise', cx: 20, cy: 20, radius: 2 });
  e.apply({ type: 'foundCity' });
  e.apply({ type: 'road', x0: 5, y0: 30, x1: 50, y1: 30 });
  e.apply({ type: 'plop', zone: 'res', density: 1, x: 10, y: 31, size: 1 });
  // Phase 2/3 layers (v3+): pipes, a pump, rail and a service building.
  e.apply({ type: 'zone', x0: 12, y0: 31, x1: 20, y1: 34, zone: 'res', density: 2 });
  e.apply({ type: 'civic', kind: 'water-pump', x: 21, y: 31 });
  e.apply({ type: 'underground', layer: 'pipes', x0: 10, y0: 35, x1: 22, y1: 35 });
  e.apply({ type: 'rail', x0: 30, y0: 20, x1: 30, y1: 40 });
  e.apply({ type: 'civic', kind: 'police', x: 24, y: 31 });
  // Phase 4 state (v4+): an ordinance and a neighbor deal.
  e.apply({ type: 'ordinance', id: 'volunteer-fire', on: true });
  e.state.policy.dealOffers = [{ id: 1, neighbor: 3, type: 'exportGarbage', amount: 200, price: 120, months: 120, expiresDay: 9999 }];
  e.state.policy.nextDealId = 2;
  e.apply({ type: 'acceptDeal', offerId: 1 });
  // Phase 5 state (v5+): a landmark, an offered reward, rubble and a fire in progress.
  e.state.funds += 20_000;
  e.apply({ type: 'reward', kind: 'clock-tower', x: 40, y: 34 });
  e.state.rewards.unlocked = ['statue'];
  for (let i = 0; i < 400; i++) e.tick();
  e.apply({ type: 'disaster', kind: 'fire', x: 21, y: 31 });
  e.state.rubble[45 * e.state.n + 45] = 2;
  for (let i = 0; i < 3; i++) e.tick();
  const bytes = await encodeSaveFile(serializeState(e.syncState()));
  writeFileSync(new URL(`./fixtures/v${SAVE_VERSION}-small-city.simbuilder.b64`, import.meta.url), Buffer.from(bytes).toString('base64'));
});
