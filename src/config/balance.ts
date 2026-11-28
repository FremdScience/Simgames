/**
 * SimBuilder balance configuration.
 *
 * Every tunable gameplay number lives here: costs, speeds, map parameters,
 * difficulty settings. Change a value, reload, and the game uses it.
 * (Visual-only constants such as sprite sizes live in src/render.)
 */

export type Difficulty = 'easy' | 'medium' | 'hard' | 'sandbox';
export type MapSizeName = 'small' | 'medium' | 'large';
export type SpeedName = 'paused' | 'slow' | 'medium' | 'fast' | 'cheetah';

export const BALANCE = {
  map: {
    sizes: { small: 128, medium: 192, large: 256 } as Record<MapSizeName, number>,
    /** Corner heights are integers 0..maxHeight. */
    maxHeight: 48,
    /** Sea level. Corners below this are under water. */
    waterLevel: 8,
    /** Heights available above sea level for the tallest generated mountains (scaled by the hills slider). */
    minHillRange: 3,
    maxHillRange: 30,
  },

  time: {
    daysPerMonth: 30,
    monthsPerYear: 12,
    /** Game days advanced per real second at each speed. */
    daysPerSecond: { paused: 0, slow: 1.5, medium: 3, fast: 7.5, cheetah: 30 } as Record<SpeedName, number>,
    startYears: [1900, 1950, 2000, 2050],
  },

  difficulty: {
    easy: { startFunds: 100_000 },
    medium: { startFunds: 50_000 },
    hard: { startFunds: 20_000 },
    sandbox: { startFunds: 1_000_000_000 },
  } as Record<Difficulty, { startFunds: number }>,

  costs: {
    /** Per road tile. */
    road: 10,
    /** Extra cost per corner height unit moved when a road auto-grades a slope. */
    roadGradePerStep: 8,
    bulldoze: { tree: 3, road: 5, buildingPerTile: 10, rubble: 2 },
    /** Terraform cost per corner height unit changed (only after the city is founded). */
    terraformPerStep: 15,
    /** Planting trees, per tile. */
    treePlant: 3,
    /** Placing a preview building, per footprint tile (Phase 1A sample buildings). */
    sampleBuildingPerTile: 50,
  },

  maintenance: {
    /** Yearly upkeep per road tile, charged monthly. */
    roadPerTilePerYear: 1.2,
  },

  undo: {
    maxEntries: 10,
  },

  save: {
    slotCount: 10,
    autosaveSlots: 3,
    /** Default autosave interval in game years (0 disables). */
    defaultAutosaveYears: 2,
  },
} as const;
