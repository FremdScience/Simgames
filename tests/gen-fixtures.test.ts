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
  for (let i = 0; i < 400; i++) e.tick();
  const bytes = await encodeSaveFile(serializeState(e.syncState()));
  writeFileSync(new URL(`./fixtures/v${SAVE_VERSION}-small-city.simbuilder.b64`, import.meta.url), Buffer.from(bytes).toString('base64'));
});
