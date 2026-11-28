import type { NewGameParams } from '../src/shared/types';

export function params(over: Partial<NewGameParams> = {}): NewGameParams {
  return {
    cityName: 'Testville',
    mayorName: 'Tester',
    difficulty: 'medium',
    size: 64,
    terrain: { mode: 'generated', seed: 12345, hills: 0.5, water: 0.3, trees: 0.5 },
    startYear: 1950,
    goal: { type: 'population', target: 10000, deadlineYear: null },
    ...over,
  };
}
