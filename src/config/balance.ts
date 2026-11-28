/**
 * SimBuilder balance configuration.
 *
 * Every tunable gameplay number lives here: costs, speeds, map parameters,
 * difficulty settings. Change a value, reload, and the game uses it.
 * (Visual-only constants such as sprite sizes live in src/render.)
 */

export type Difficulty = 'easy' | 'medium' | 'hard' | 'sandbox';
export type PlantKind = 'coal' | 'oil' | 'gas' | 'nuclear' | 'hydro' | 'wind' | 'solar' | 'microwave' | 'fusion';

export interface PlantSpec {
  name: string;
  size: number;
  cost: number;
  /** Megawatts when new and fully funded. */
  output: number;
  /** Yearly maintenance. */
  upkeep: number;
  /** Pollution emitted per footprint tile (0..255 scale before spreading). */
  pollution: number;
  /** Years until the plant starts wearing out. */
  lifespan: number;
  /** Year the technology becomes available. */
  unlockYear: number;
  /** Must touch water (hydro). */
  needsWater?: boolean;
}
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
    easy: { startFunds: 100_000, maxLoans: 10, loanRate: 0.04, demandBonus: 0.15 },
    medium: { startFunds: 50_000, maxLoans: 6, loanRate: 0.06, demandBonus: 0 },
    hard: { startFunds: 20_000, maxLoans: 3, loanRate: 0.08, demandBonus: -0.1 },
    sandbox: { startFunds: 1_000_000_000, maxLoans: 0, loanRate: 0, demandBonus: 0.2 },
  } as Record<Difficulty, { startFunds: number; maxLoans: number; loanRate: number; demandBonus: number }>,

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
    /** Placing a preview building, per footprint tile (sandbox "place building" tool). */
    sampleBuildingPerTile: 50,
    /** Zoning cost per tile by density (light, medium, dense). */
    zone: [0, 5, 10, 20],
    /** Power line per tile (on land / over water). */
    powerLine: 5,
    powerLineWater: 20,
  },

  zones: {
    /** Residents (R) or jobs (C, I) per footprint tile when fully occupied, by density. */
    capacity: {
      res: [0, 14, 70, 260],
      com: [0, 8, 36, 150],
      ind: [0, 12, 30, 60],
    } as Record<'res' | 'com' | 'ind', number[]>,
    /** Building footprint sizes each density can grow. */
    sizes: {
      'res-1': [1], 'res-2': [1, 2], 'res-3': [2, 3],
      'com-1': [1], 'com-2': [2], 'com-3': [2, 3, 4],
      'ind-1': [1, 2], 'ind-2': [2, 3], 'ind-3': [3, 4],
    } as Record<string, number[]>,
    /** A building needs a road within this many tiles (Manhattan) of its footprint. */
    roadReach: 3,
    /** Construction stages; days per stage. */
    constructionStages: 3,
    daysPerStage: 25,
    /** Months a building can stay empty before it is abandoned. */
    abandonAfterMonths: 6,
    /** Base chance per month that an eligible empty zone tile starts a building at full demand. */
    growthChance: 0.35,
    /** Chance per month that a building upgrades to a bigger one when conditions are great. */
    upgradeChance: 0.04,
    /** Power use per footprint tile (MW) by density. */
    powerUse: [0, 1, 3, 7],
  },

  pollution: {
    /** Emission per footprint tile of industry by density (before spreading). */
    industry: [0, 70, 110, 160],
    /** Commercial traffic and bustle. */
    commerce: [0, 5, 10, 20],
    /** Radius of the blur used to spread pollution. */
    spread: 4,
  },

  landValue: {
    base: 50,
    perHeightLevel: 2.5,
    maxHeightBonus: 35,
    waterBonus: 45,
    waterReach: 4,
    treeBonus: 12,
    pollutionWeight: 0.7,
    /** Bonus for being close to the commercial heart of the city. */
    downtownBonus: 40,
  },

  demand: {
    /** Fraction of residents who want jobs. */
    workforce: 0.48,
    /** Commercial jobs a resident supports. */
    comPerResident: 0.22,
    /** Industrial jobs a resident supports. */
    indPerResident: 0.2,
    /** Baseline external demand (pulls the first settlers and factories in). */
    externalRes: 0.55,
    externalInd: 0.45,
    externalCom: 0.12,
    /** Each tax point above/below neutral shifts demand by this much. */
    neutralTax: 7,
    taxSensitivity: 0.09,
  },

  power: {
    plants: {
      coal: { name: 'Coal Power Plant', size: 4, cost: 7_500, output: 2_200, upkeep: 900, pollution: 230, lifespan: 50, unlockYear: 1880 },
      hydro: { name: 'Hydroelectric Dam', size: 1, cost: 2_200, output: 260, upkeep: 160, pollution: 0, lifespan: 80, unlockYear: 1880, needsWater: true },
      oil: { name: 'Oil Power Plant', size: 4, cost: 11_000, output: 2_800, upkeep: 1_200, pollution: 170, lifespan: 50, unlockYear: 1910 },
      gas: { name: 'Natural Gas Plant', size: 3, cost: 5_500, output: 1_300, upkeep: 700, pollution: 90, lifespan: 50, unlockYear: 1950 },
      nuclear: { name: 'Nuclear Power Plant', size: 4, cost: 28_000, output: 7_000, upkeep: 3_000, pollution: 0, lifespan: 50, unlockYear: 1960 },
      wind: { name: 'Wind Turbine', size: 1, cost: 450, output: 70, upkeep: 40, pollution: 0, lifespan: 30, unlockYear: 1980 },
      solar: { name: 'Solar Power Plant', size: 3, cost: 9_000, output: 700, upkeep: 350, pollution: 0, lifespan: 40, unlockYear: 1995 },
      microwave: { name: 'Microwave Receiver', size: 4, cost: 40_000, output: 10_000, upkeep: 4_000, pollution: 0, lifespan: 60, unlockYear: 2025 },
      fusion: { name: 'Fusion Power Plant', size: 4, cost: 75_000, output: 25_000, upkeep: 6_000, pollution: 0, lifespan: 80, unlockYear: 2045 },
    } as Record<PlantKind, PlantSpec>,
    /** After lifespan, output falls to zero over this many years. */
    wearOutYears: 5,
  },

  taxes: {
    default: 7,
    min: 0,
    max: 20,
    /** Yearly income per resident / job per 1% tax, before the land value multiplier. */
    perResident: 0.22,
    perComJob: 0.3,
    perIndJob: 0.28,
  },

  loans: {
    amount: 10_000,
    termYears: 10,
    /** One emergency loan when broke with loans maxed: bigger, double interest, blocks new loans. */
    emergencyAmount: 25_000,
    emergencyRateMultiplier: 2,
  },

  approval: {
    start: 55,
    /** Monthly smoothing toward the target (0..1). */
    smoothing: 0.18,
    taxWeight: 3.2,
    unemploymentWeight: 70,
    pollutionWeight: 0.35,
    blackoutWeight: 45,
    debtWeight: 8,
    growthBonus: 8,
  },

  goals: {
    /** Years approval must stay at/above the target for an approval goal. */
    approvalYears: 5,
    milestones: [0.25, 0.5, 0.75],
    /**
     * A goal only counts while the city is healthy, for this many consecutive months:
     * operating income >= running costs, no blackouts, approval >= minApproval.
     */
    healthyMonths: 12,
    minApproval: 40,
    /** Approval goals only count once the city has at least this many residents. */
    approvalMinPopulation: 2_000,
    /** Treasury goals also need a real city behind the money. */
    treasuryMinPopulation: 1_000,
    /** Treasury targets must be at least this far above the starting funds. */
    treasuryMinAboveStart: 50_000,
    /** Milestone rewards: cash grant = this many dollars per citizen (min/max), or a demand boost. */
    grantPerCitizen: 2,
    grantMin: 5_000,
    grantMax: 60_000,
    boostMonths: 12,
    boostAmount: 0.25,
  },

  lose: {
    /** Consecutive months with negative funds AND maxed loans. */
    bankruptMonths: 12,
    /** Approval below this for ousterMonths consecutive months removes the mayor. */
    ousterApproval: 10,
    ousterMonths: 24,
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
