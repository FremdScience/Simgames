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

export type Dept = 'police' | 'fire' | 'health' | 'education' | 'parks' | 'utilities' | 'transit';

/**
 * City-wide effect modifiers from ordinances and business deals (Phase 4).
 * Multipliers are deltas (-0.1 = 10% less); others add directly.
 */
export interface Modifiers {
  crime: number;
  fireRisk: number;
  /** Added to the health score (0..1). */
  health: number;
  /** Added to the education target (points out of 100). */
  education: number;
  indPollution: number;
  pollution: number;
  garbage: number;
  water: number;
  power: number;
  traffic: number;
  /** Added land value (points out of 255). */
  landValue: number;
  demandRes: number;
  demandCom: number;
  demandInd: number;
  /** Approval points. */
  approval: number;
}

export type OrdinanceCategory = 'finance' | 'safety' | 'health' | 'education' | 'environment' | 'transport' | 'promotion';

export interface OrdinanceSpec {
  name: string;
  category: OrdinanceCategory;
  blurb: string;
  /** Monthly cost: per 1,000 residents, plus a flat amount. */
  costPer1000?: number;
  costFlat?: number;
  /** Monthly income per 1,000 residents (finance ordinances). */
  incomePer1000?: number;
  /** Becomes available at this population. */
  minPop: number;
  effects: Partial<Modifiers>;
}

export type DealType = 'sellPower' | 'buyPower' | 'sellWater' | 'buyWater' | 'importGarbage' | 'exportGarbage';

/** Reward buildings, landmarks and arcologies (Phase 5). */
export interface RewardSpec {
  name: string;
  group: 'reward' | 'landmark' | 'arcology';
  size: number;
  /** Cost to place (rewards are free gifts from grateful citizens). */
  cost: number;
  upkeep: number;
  /** Unlock requirements. */
  minPop?: number;
  minApproval?: number;
  minEducation?: number;
  unlockYear?: number;
  needsWater?: boolean;
  /** City-wide effects while standing. */
  effects: Partial<Modifiers>;
  /** Land value bonus at the center, fading over the radius (tiles). */
  landValue?: number;
  radius?: number;
  /** Arcologies: residents and jobs when full, power (MW) and water (units) they need when full. */
  residents?: number;
  jobs?: number;
  power?: number;
  water?: number;
  blurb: string;
}

export type DisasterKind = 'fire' | 'flood' | 'tornado' | 'earthquake' | 'riot' | 'ufo';

export interface BusinessSpec {
  name: string;
  size: number;
  /** Monthly payment to the city. */
  income: number;
  /** Offers start arriving at this population. */
  minPop: number;
  effects: Partial<Modifiers>;
  /** Lowers land value around it (0..1 strength within the radius). */
  nuisance?: number;
  nuisanceRadius?: number;
  pollution?: number;
  /** Extra jail space (prison). */
  jailCapacity?: number;
  pitch: string;
  downside: string;
}
export type CivicCategory =
  | 'police' | 'jail' | 'fire' | 'health' | 'school' | 'library' | 'museum' | 'park'
  | 'water' | 'waterTreatment' | 'landfill' | 'incinerator' | 'recycling'
  | 'busStop' | 'railStation' | 'freightYard' | 'subwayStation' | 'seaport' | 'airport' | 'business';

export interface CivicSpec {
  name: string;
  size: number;
  cost: number;
  /** Yearly upkeep at 100% funding. */
  upkeep: number;
  category: CivicCategory;
  dept: Dept;
  /** Coverage radius in tiles (effect fades linearly to zero at the edge). */
  radius?: number;
  /** Capacity: jail inmates, school students, water units/month, garbage tons (landfill total, burners per month). */
  capacity?: number;
  /** Land value bonus at the center (parks). */
  landValue?: number;
  /** Citywide approval bonus (zoo, stadium, museum). */
  approval?: number;
  pollution?: number;
  /** Electricity produced (waste-to-energy). */
  power?: number;
  unlockYear?: number;
  /** Must touch water (marina, seaport, desalination). */
  needsWater?: boolean;
  /** Must touch a rail line (rail station, freight yard). */
  needsRail?: boolean;
  /** Short description for the build menu. */
  blurb: string;
}

export type RoadKind = 'street' | 'road' | 'avenue' | 'oneway' | 'highway';

export interface RoadSpec {
  name: string;
  /** Value stored in the transport layer (highway uses its own layer). */
  code: number;
  cost: number;
  upkeep: number;
  /** Trips per month the tile can carry before congestion. */
  capacity: number;
  /** Travel cost per tile (lower = faster). */
  travel: number;
  unlockYear?: number;
  blurb: string;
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
    pollutionWeight: 0.3,
    /** Most approval pollution can cost. */
    maxPollutionPenalty: 25,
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

  /** Service, utility, park and transport buildings (Phases 2-3). */
  civic: {
    'police': { name: 'Police Station', size: 2, cost: 2_000, upkeep: 320, category: 'police', dept: 'police', radius: 13, blurb: 'Fights crime nearby. Arrests need jail space.' },
    'police-hq': { name: 'Police Headquarters', size: 3, cost: 6_500, upkeep: 850, category: 'police', dept: 'police', radius: 21, unlockYear: 1920, blurb: 'Large crime-fighting radius.' },
    'jail': { name: 'Jail', size: 3, cost: 7_000, upkeep: 1_000, category: 'jail', dept: 'police', capacity: 900, blurb: 'Holds criminals so police stay effective. Lowers nearby land value.' },
    'fire': { name: 'Fire Station', size: 2, cost: 2_000, upkeep: 300, category: 'fire', dept: 'fire', radius: 13, blurb: 'Lowers fire risk nearby.' },
    'fire-hq': { name: 'Fire Headquarters', size: 3, cost: 6_000, upkeep: 800, category: 'fire', dept: 'fire', radius: 21, unlockYear: 1920, blurb: 'Large fire-protection radius.' },
    'clinic': { name: 'Clinic', size: 1, cost: 1_500, upkeep: 260, category: 'health', dept: 'health', radius: 9, blurb: 'Neighborhood health care.' },
    'hospital': { name: 'Hospital', size: 3, cost: 8_000, upkeep: 1_200, category: 'health', dept: 'health', radius: 22, blurb: 'Big health boost; residents live longer.' },
    'school': { name: 'Elementary School', size: 2, cost: 2_500, upkeep: 380, category: 'school', dept: 'education', radius: 11, capacity: 900, blurb: 'Basic education for nearby children.' },
    'high-school': { name: 'High School', size: 3, cost: 5_000, upkeep: 700, category: 'school', dept: 'education', radius: 17, capacity: 1_600, blurb: 'Raises education further.' },
    'college': { name: 'College', size: 4, cost: 15_000, upkeep: 1_600, category: 'school', dept: 'education', radius: 32, capacity: 3_000, unlockYear: 1900, blurb: 'Highly educated workers attract high-tech industry.' },
    'library': { name: 'Library', size: 2, cost: 2_500, upkeep: 220, category: 'library', dept: 'education', radius: 15, blurb: 'Lifelong learning boosts education nearby.' },
    'museum': { name: 'Museum', size: 3, cost: 6_000, upkeep: 500, category: 'museum', dept: 'education', approval: 2, blurb: 'Citywide education and pride.' },
    'park-small': { name: 'Small Park', size: 1, cost: 200, upkeep: 15, category: 'park', dept: 'parks', radius: 4, landValue: 22, blurb: 'Raises nearby land value.' },
    'plaza': { name: 'Plaza', size: 1, cost: 300, upkeep: 20, category: 'park', dept: 'parks', radius: 4, landValue: 18, blurb: 'A paved square that downtowns love.' },
    'playground': { name: 'Playground', size: 1, cost: 250, upkeep: 15, category: 'park', dept: 'parks', radius: 4, landValue: 20, blurb: 'Families love it.' },
    'park-large': { name: 'Large Park', size: 3, cost: 1_500, upkeep: 80, category: 'park', dept: 'parks', radius: 8, landValue: 38, blurb: 'Big land value boost over a wide area.' },
    'ballfield': { name: 'Ball Field', size: 2, cost: 1_000, upkeep: 60, category: 'park', dept: 'parks', radius: 6, landValue: 25, blurb: 'Weekend games and cheering crowds.' },
    'marina': { name: 'Marina', size: 3, cost: 2_500, upkeep: 100, category: 'park', dept: 'parks', radius: 8, landValue: 42, needsWater: true, blurb: 'Waterfront glamour. Must touch water.' },
    'zoo': { name: 'Zoo', size: 4, cost: 8_000, upkeep: 800, category: 'park', dept: 'parks', radius: 12, landValue: 30, approval: 3, blurb: 'A citywide favorite.' },
    'stadium': { name: 'Stadium', size: 4, cost: 12_000, upkeep: 1_000, category: 'park', dept: 'parks', radius: 10, landValue: 12, approval: 4, blurb: 'Big-league pride (and big-league traffic).' },
    'water-pump': { name: 'Water Pump', size: 1, cost: 600, upkeep: 60, category: 'water', dept: 'utilities', capacity: 900, blurb: 'Pumps water into connected pipes. Twice the output next to fresh water.' },
    'water-tower': { name: 'Water Tower', size: 1, cost: 300, upkeep: 30, category: 'water', dept: 'utilities', capacity: 350, blurb: 'Small, cheap water supply anywhere.' },
    'water-treatment': { name: 'Water Treatment Plant', size: 3, cost: 8_000, upkeep: 800, category: 'waterTreatment', dept: 'utilities', capacity: 25_000, blurb: 'Clean water improves health citywide.' },
    'desalination': { name: 'Desalination Plant', size: 3, cost: 12_000, upkeep: 1_000, category: 'water', dept: 'utilities', capacity: 9_000, needsWater: true, unlockYear: 1975, blurb: 'Lots of water. Must touch water.' },
    'landfill': { name: 'Landfill', size: 3, cost: 1_000, upkeep: 100, category: 'landfill', dept: 'utilities', capacity: 150_000, pollution: 40, blurb: 'Cheap but fills up, smells and lowers land value.' },
    'incinerator': { name: 'Incinerator', size: 2, cost: 6_000, upkeep: 600, category: 'incinerator', dept: 'utilities', capacity: 3_000, pollution: 130, blurb: 'Burns garbage every month. Dirty.' },
    'wte': { name: 'Waste-to-Energy Plant', size: 3, cost: 14_000, upkeep: 1_200, category: 'incinerator', dept: 'utilities', capacity: 4_000, pollution: 90, power: 400, unlockYear: 1975, blurb: 'Burns garbage and makes 400 MW.' },
    'recycling': { name: 'Recycling Center', size: 2, cost: 5_000, upkeep: 500, category: 'recycling', dept: 'utilities', capacity: 0, unlockYear: 1970, blurb: 'Cuts garbage by about a fifth.' },
    'bus-stop': { name: 'Bus Stop', size: 1, cost: 150, upkeep: 30, category: 'busStop', dept: 'transit', radius: 4, blurb: 'Some commuters ride the bus between nearby stops.' },
    'rail-station': { name: 'Rail Station', size: 2, cost: 600, upkeep: 120, category: 'railStation', dept: 'transit', radius: 5, needsRail: true, blurb: 'Commuters ride trains between stations. Must touch rail.' },
    'freight-yard': { name: 'Freight Yard', size: 3, cost: 3_000, upkeep: 300, category: 'freightYard', dept: 'transit', radius: 14, needsRail: true, blurb: 'Boosts nearby industry and moves trucks off the roads. Must touch rail.' },
    'subway-station': { name: 'Subway Station', size: 1, cost: 500, upkeep: 90, category: 'subwayStation', dept: 'transit', radius: 5, unlockYear: 1910, blurb: 'Connects to subway tunnels below.' },
    'seaport': { name: 'Seaport', size: 4, cost: 10_000, upkeep: 1_200, category: 'seaport', dept: 'transit', needsWater: true, blurb: 'Big industry needs a port to export. Must touch water.' },
    'airport': { name: 'Airport', size: 4, cost: 12_000, upkeep: 1_400, category: 'airport', dept: 'transit', unlockYear: 1925, blurb: 'Big business needs an airport.' },
    'airport-large': { name: 'International Airport', size: 6, cost: 30_000, upkeep: 3_000, category: 'airport', dept: 'transit', unlockYear: 1960, blurb: 'Supports a much larger commercial sector.' },
  } as Record<string, CivicSpec>,

  services: {
    /** Department names shown in the budget. */
    depts: { police: 'Police', fire: 'Fire', health: 'Health', education: 'Education', parks: 'Parks', utilities: 'Water & Garbage', transit: 'Transit' } as Record<Dept, string>,
    /** Water used per footprint tile per month by density (light/medium/dense). */
    waterUse: [0, 6, 20, 50],
    /** Pipes water everything within this many tiles. */
    pipeReach: 4,
    /** Medium and dense buildings need water; this many months of grace for 1B saves. */
    waterGraceMonths: 24,
    /** Garbage tons per footprint tile per month by density. */
    garbage: [0, 2.5, 6, 14],
    recyclingCut: 0.2,
    /** Inmates generated per point of police coverage-weighted crime. */
    arrestsPerCrime: 0.02,
    /** Education level drifts toward school coverage at this monthly rate. */
    educationDrift: 0.03,
    /** Service buildings use this much power per footprint tile (parks use none). */
    civicPowerPerTile: 1.5,
    /** Coverage of an unpowered service building, as a fraction of normal. */
    unpoweredService: 0.3,
    /**
     * How services shape the city. Scores are 0..1 attractiveness terms; caps limit occupancy;
     * approval values are points; demand values are shifts on the -1..1 RCI scale.
     */
    effects: {
      crimeScore: 0.35,
      healthScore: 0.08,
      fireScore: 0.05,
      educationComScore: 0.15,
      freightIndScore: 0.15,
      /** Medium/dense buildings without water can't fill beyond this. */
      waterlessCap: 0.35,
      /** Commute cost above which homes start to lose appeal, and penalty when no job is reachable. */
      commuteOk: 45,
      noJobsPenalty: 0.2,
      /** Job buildings fill to this floor plus their reachable-worker share. */
      workersFloor: 0.15,
      /** Educated cities pollute less (high-tech industry): up to this share at 100 education. */
      educationCleaner: 0.5,
      landValueCrime: 0.12,
      landValueNuisance: 35,
      approvalCrime: 14,
      approvalGarbage: 12,
      approvalCommute: 10,
      approvalDry: 12,
      approvalHealth: 6,
      demandCrime: 0.45,
      demandGarbage: 0.4,
      demandCommute: 0.35,
      demandDry: 0.5,
      demandEducationCom: 0.12,
      /** Industry/commerce demand without the port or airport they need beyond the thresholds. */
      demandNoPort: -0.6,
      /** Garbage and crime only start to bother people as the city grows (full effect at these populations). */
      garbageFullPop: 2_500,
      crimeFullPop: 8_000,
    },
  },

  transport: {
    roads: {
      street: { name: 'Street', code: 2, cost: 6, upkeep: 0.6, capacity: 220, travel: 1.3, blurb: 'Cheap and quiet. Low capacity.' },
      road: { name: 'Road', code: 1, cost: 10, upkeep: 1.2, capacity: 500, travel: 1.0, blurb: 'The workhorse.' },
      avenue: { name: 'Avenue', code: 3, cost: 25, upkeep: 2.5, capacity: 1_200, travel: 0.85, blurb: 'Wide, fast, high capacity.' },
      oneway: { name: 'One-way Road', code: 4, cost: 14, upkeep: 1.4, capacity: 900, travel: 0.9, blurb: 'Traffic flows in the direction you drag.' },
      highway: { name: 'Highway', code: 0, cost: 60, upkeep: 5, capacity: 3_500, travel: 0.4, unlockYear: 1930, blurb: 'Elevated and very fast. Connects to roads only through on-ramps.' },
    } as Record<RoadKind, RoadSpec>,
    onRamp: 120,
    rail: { cost: 25, upkeep: 2 },
    subway: { cost: 50, upkeep: 3, unlockYear: 1910 },
    /** Bridges over water cost this multiple of the normal price. */
    bridgeMultiplier: 4,
    pipe: { cost: 4, upkeep: 0.2 },
    /** Commuting: how far (travel cost) people will go to work, and walking distance to transit. */
    maxCommute: 70,
    transitShare: { bus: 0.25, rail: 0.45, subway: 0.5 },
    /** Road load of a transit trip compared with a car (buses still use the road). */
    busLoad: 0.25,
    /** Jobs above which industry/commerce need a seaport/airport to keep growing. */
    portThreshold: 2_500,
    airportThreshold: 2_500,
    largeAirportThreshold: 12_000,
    /** Pollution added per unit of congestion on a road tile. */
    trafficPollution: 12,
  },
  /** Ordinances (Phase 4): costs, income and city-wide effects. */
  ordinances: {
    'sales-tax': { name: 'Local Sales Tax', category: 'finance', incomePer1000: 20, minPop: 2_000, effects: { demandCom: -0.06, approval: -2 }, blurb: 'A small tax on every purchase. Shops grumble.' },
    'gambling': { name: 'Legalized Gambling', category: 'finance', incomePer1000: 25, minPop: 5_000, effects: { crime: 0.12, demandCom: 0.03, approval: -1 }, blurb: 'Card rooms bring money, visitors and a bit more crime.' },
    'parking-fines': { name: 'Parking Enforcement', category: 'finance', incomePer1000: 8, minPop: 1_500, effects: { traffic: -0.03, approval: -1 }, blurb: 'Meter maids patrol downtown. Fewer cars circle for spaces.' },
    'utility-surcharge': { name: 'Utility Surcharge', category: 'finance', incomePer1000: 12, minPop: 3_000, effects: { demandRes: -0.03, approval: -2 }, blurb: 'An extra line on every utility bill.' },
    'neighborhood-watch': { name: 'Neighborhood Watch', category: 'safety', costPer1000: 4, minPop: 1_000, effects: { crime: -0.08 }, blurb: 'Neighbors keep an eye out and call in trouble.' },
    'youth-curfew': { name: 'Youth Curfew', category: 'safety', costPer1000: 2, minPop: 2_000, effects: { crime: -0.1, demandCom: -0.02, approval: -2 }, blurb: 'Teens home by 10 pm. Less crime, quieter nightlife.' },
    'smoke-detectors': { name: 'Smoke Detector Program', category: 'safety', costPer1000: 3, minPop: 500, effects: { fireRisk: -0.15 }, blurb: 'Free detectors for every home.' },
    'volunteer-fire': { name: 'Volunteer Fire Brigades', category: 'safety', costPer1000: 1.5, costFlat: 15, minPop: 0, effects: { fireRisk: -0.08 }, blurb: 'Trained volunteers back up the fire department.' },
    'free-clinics': { name: 'Free Clinics', category: 'health', costPer1000: 8, minPop: 3_000, effects: { health: 0.08, approval: 2 }, blurb: 'Walk-in care for anyone who needs it.' },
    'smoking-ban': { name: 'Smoking Ban', category: 'health', costPer1000: 1, minPop: 2_000, effects: { health: 0.05, demandCom: -0.03, approval: -1 }, blurb: 'No smoking in restaurants and offices.' },
    'junior-sports': { name: 'Junior Sports Leagues', category: 'health', costPer1000: 3, minPop: 2_500, effects: { crime: -0.05, health: 0.03, approval: 1 }, blurb: 'Kids play ball instead of getting into trouble.' },
    'reading-campaign': { name: 'Reading Campaign', category: 'education', costPer1000: 3, minPop: 1_000, effects: { education: 6 }, blurb: 'Posters, story hours and free library cards.' },
    'tutoring': { name: 'After-School Tutoring', category: 'education', costPer1000: 6, minPop: 4_000, effects: { education: 8, crime: -0.03 }, blurb: 'Homework help in every neighborhood.' },
    'recycling-program': { name: 'Curbside Recycling', category: 'environment', costPer1000: 5, minPop: 1_500, effects: { garbage: -0.15 }, blurb: 'Blue bins at every curb keep trash out of the dump.' },
    'clean-air': { name: 'Clean Air Act', category: 'environment', costPer1000: 2, minPop: 4_000, effects: { indPollution: -0.25, demandInd: -0.08 }, blurb: 'Strict smokestack rules. Factories pollute less, and some go elsewhere.' },
    'water-saving': { name: 'Water Conservation', category: 'environment', costPer1000: 2, minPop: 1_500, effects: { water: -0.12 }, blurb: 'Low-flow fixtures and lawn-watering days.' },
    'power-saving': { name: 'Power Conservation', category: 'environment', costPer1000: 3, minPop: 2_500, effects: { power: -0.1 }, blurb: 'Rebates for efficient lights and appliances.' },
    'leaf-burning-ban': { name: 'Leaf Burning Ban', category: 'environment', costPer1000: 0.5, minPop: 500, effects: { pollution: -0.05 }, blurb: 'Compost the leaves instead of burning them.' },
    'nuclear-free': { name: 'Nuclear-Free Zone', category: 'environment', minPop: 3_000, effects: { approval: 2 }, blurb: 'No nuclear plants may be built in the city. Many residents approve.' },
    'carpool': { name: 'Carpool Incentives', category: 'transport', costPer1000: 3, minPop: 4_000, effects: { traffic: -0.12 }, blurb: 'Share the ride, skip the jam.' },
    'commuter-shuttles': { name: 'Commuter Shuttles', category: 'transport', costPer1000: 7, minPop: 8_000, effects: { traffic: -0.08, demandRes: 0.02 }, blurb: 'Free vans between neighborhoods and job centers.' },
    'tourism': { name: 'Tourism Campaign', category: 'promotion', costPer1000: 10, costFlat: 30, minPop: 3_000, effects: { demandCom: 0.08 }, blurb: 'Ads in faraway cities bring shoppers and visitors.' },
    'industry-promotion': { name: 'Industry Promotion', category: 'promotion', costPer1000: 10, costFlat: 30, minPop: 2_000, effects: { demandInd: 0.08 }, blurb: 'Trade-show booths that pitch the city to factories.' },
    'beautification': { name: 'City Beautification', category: 'promotion', costPer1000: 6, minPop: 2_000, effects: { landValue: 6, approval: 2 }, blurb: 'Flower beds, benches and fresh paint.' },
    'homeless-shelters': { name: 'Homeless Shelters', category: 'promotion', costPer1000: 5, minPop: 6_000, effects: { crime: -0.04, approval: 2 }, blurb: 'Beds and meals for people with nowhere to go.' },
  } as Record<string, OrdinanceSpec>,

  /** Neighbor deals (Phase 4). Prices are per month. */
  deals: {
    /** Price per unit of amount per month (power per MW, water per unit, garbage per ton). */
    price: { sellPower: 0.25, buyPower: 0.35, sellWater: 0.04, buyWater: 0.06, importGarbage: 0.4, exportGarbage: 0.6 } as Record<DealType, number>,
    termMonths: 120,
    /** Breaking a deal (or failing to deliver twice in a row) costs this many months of its payment. */
    penaltyMonths: 12,
    /** Months after signing before missed deliveries count (time to connect). */
    graceMonths: 3,
    /** New offers each January. */
    offersPerYear: 3,
  },

  /** Business deals (Phase 4): offers that pay well but bring problems. */
  business: {
    'casino': { name: 'Riverboat-Style Casino', size: 3, income: 180, minPop: 5_000, effects: { crime: 0.1, demandCom: 0.04, approval: -3 }, pitch: 'A resort group wants to open a casino and will pay the city every month.', downside: 'More crime citywide, and some voters disapprove.' },
    'federal-prison': { name: 'State Prison', size: 4, income: 250, minPop: 8_000, effects: { approval: -4 }, nuisance: 0.9, nuisanceRadius: 10, jailCapacity: 2_000, pitch: 'The state needs a site for a big prison and offers a monthly fee.', downside: 'Land value drops around it and approval dips (but your jails get room to spare).' },
    'toxic-dump': { name: 'Toxic Waste Facility', size: 4, income: 420, minPop: 3_000, effects: { health: -0.06, approval: -8 }, pollution: 180, nuisance: 1, nuisanceRadius: 12, pitch: 'A chemical company will pay handsomely to store its waste here.', downside: 'Heavy pollution, worse health and a big approval hit.' },
    'missile-range': { name: 'Military Test Range', size: 4, income: 300, minPop: 6_000, effects: { approval: -3 }, nuisance: 0.8, nuisanceRadius: 12, pollution: 40, pitch: 'The military wants a test range and pays a steady lease.', downside: 'Noise lowers land value nearby; some protests.' },
    'mega-mall': { name: 'Mega Mall', size: 4, income: 220, minPop: 15_000, effects: { demandCom: -0.12, approval: 1 }, pitch: 'A developer wants to build a giant mall and share its rent with the city.', downside: 'Shoppers flock to the mall instead of local stores (less commercial demand).' },
  } as Record<string, BusinessSpec>,
  businessRules: {
    /** Monthly chance of an offer when one is possible. */
    offerChance: 0.12,
    /** Months an offer stays open. */
    offerMonths: 6,
    /** Years before a declined business asks again. */
    declineCooldownYears: 5,
    /** Bulldozing a business deal costs this many months of its payment. */
    penaltyMonths: 12,
  },

  /** Petitions (Phase 4). */
  petitions: {
    /** Months between petitions (random within the range). */
    minGapMonths: 4,
    maxGapMonths: 9,
    maxOpen: 3,
    /** Months to answer before a petition lapses (counts as declined). */
    answerMonths: 6,
    /** Months to keep a promise to build something. */
    promiseMonths: 12,
    /** Goodwill (approval points) from answers; goodwill fades by this share each month. */
    kept: 6,
    declined: -2,
    lapsed: 0,
    broken: -10,
    fade: 0.12,
  },

  /** Reward buildings, landmarks and arcologies (Phase 5). */
  rewards: {
    'mayor-house': { name: "Mayor's Residence", group: 'reward', size: 2, cost: 0, upkeep: 0, minPop: 2_000, minApproval: 55, effects: { approval: 2 }, landValue: 20, radius: 6, blurb: 'A stately home for the mayor, a gift from grateful citizens.' },
    'town-hall': { name: 'Town Hall', group: 'reward', size: 3, cost: 0, upkeep: 200, minPop: 5_000, effects: { approval: 2 }, landValue: 15, radius: 8, blurb: 'A proper seat of government with a clock and a flag.' },
    'statue': { name: 'Statue of the Mayor', group: 'reward', size: 1, cost: 0, upkeep: 0, minPop: 1_000, minApproval: 65, effects: { approval: 1 }, landValue: 10, radius: 4, blurb: 'Citizens honor a beloved mayor in bronze.' },
    'courthouse': { name: 'Courthouse', group: 'reward', size: 2, cost: 0, upkeep: 300, minPop: 10_000, effects: { crime: -0.05 }, landValue: 12, radius: 6, blurb: 'Swift justice cuts crime citywide.' },
    'science-center': { name: 'Science Center', group: 'reward', size: 3, cost: 0, upkeep: 400, minPop: 20_000, minEducation: 50, effects: { education: 4 }, landValue: 15, radius: 8, blurb: 'Hands-on exhibits inspire a new generation.' },
    'city-hall': { name: 'Grand City Hall', group: 'reward', size: 4, cost: 0, upkeep: 600, minPop: 30_000, effects: { approval: 3 }, landValue: 25, radius: 10, blurb: 'A domed civic palace worthy of a great city.' },
    'opera-house': { name: 'Opera House', group: 'reward', size: 3, cost: 0, upkeep: 500, minPop: 50_000, effects: { approval: 3, demandCom: 0.03 }, landValue: 25, radius: 10, blurb: 'World-class performances draw visitors and pride.' },
    'needle-tower': { name: 'Observation Needle', group: 'landmark', size: 2, cost: 12_000, upkeep: 100, effects: { approval: 1, demandCom: 0.01 }, landValue: 15, radius: 8, blurb: 'A slender tower with a revolving restaurant on top.' },
    'grand-arch': { name: 'Grand Arch', group: 'landmark', size: 2, cost: 9_000, upkeep: 60, effects: { approval: 1, demandCom: 0.01 }, landValue: 12, radius: 6, blurb: 'A soaring stainless arch over a plaza.' },
    'clock-tower': { name: 'Clock Tower', group: 'landmark', size: 1, cost: 4_000, upkeep: 30, effects: { approval: 1 }, landValue: 10, radius: 5, blurb: 'A Gothic clock tower that chimes the hours.' },
    'pyramid': { name: 'Glass Pyramid', group: 'landmark', size: 2, cost: 10_000, upkeep: 80, effects: { approval: 1, demandCom: 0.01 }, landValue: 14, radius: 7, blurb: 'A gleaming glass pyramid over a sunken plaza.' },
    'capitol-dome': { name: 'Domed Capitol', group: 'landmark', size: 3, cost: 18_000, upkeep: 150, effects: { approval: 2 }, landValue: 18, radius: 8, blurb: 'A white columned capitol under a great dome.' },
    'lighthouse': { name: 'Lighthouse', group: 'landmark', size: 1, cost: 3_000, upkeep: 20, needsWater: true, effects: { approval: 1 }, landValue: 12, radius: 5, blurb: 'A striped lighthouse watching over the shore. Must touch water.' },
    'great-wheel': { name: 'Great Wheel', group: 'landmark', size: 2, cost: 8_000, upkeep: 90, effects: { approval: 1, demandCom: 0.02 }, landValue: 10, radius: 6, blurb: 'A giant observation wheel with views for miles.' },
    'pagoda': { name: 'Pagoda Garden', group: 'landmark', size: 2, cost: 7_000, upkeep: 50, effects: { approval: 1 }, landValue: 16, radius: 6, blurb: 'A five-tiered pagoda in a tranquil garden.' },
    'arco-terrace': { name: 'Terrace Arcology', group: 'arcology', size: 4, cost: 120_000, upkeep: 4_000, minPop: 40_000, unlockYear: 2000, residents: 15_000, jobs: 3_000, power: 500, water: 3_000, effects: {}, blurb: 'A stepped mega-structure of homes, shops and gardens for 15,000 people.' },
    'arco-forest': { name: 'Forest Arcology', group: 'arcology', size: 4, cost: 180_000, upkeep: 5_000, minPop: 50_000, unlockYear: 2025, residents: 25_000, jobs: 5_000, power: 350, water: 4_000, effects: { pollution: -0.02 }, blurb: 'A living tower wrapped in forest, home to 25,000.' },
    'arco-spire': { name: 'Spire Arcology', group: 'arcology', size: 4, cost: 260_000, upkeep: 7_000, minPop: 60_000, unlockYear: 2050, residents: 40_000, jobs: 8_000, power: 800, water: 6_000, effects: {}, blurb: 'A gleaming spire city reaching into the clouds, home to 40,000.' },
    'arco-orbital': { name: 'Launch Arcology', group: 'arcology', size: 4, cost: 400_000, upkeep: 10_000, minPop: 80_000, unlockYear: 2075, residents: 60_000, jobs: 12_000, power: 1_000, water: 8_000, effects: { approval: 2 }, blurb: 'A self-contained city of 60,000, with its own launch pad to the stars.' },
  } as Record<string, RewardSpec>,

  /** Disasters and emergency response (Phase 5). */
  disasters: {
    /** Random disasters: monthly chance once the city qualifies. */
    monthlyChance: 1 / 140,
    minPopulation: 2_000,
    minYears: 5,
    /** Weights for which random disaster happens (riots and UFOs are rarer, fires most common). */
    weights: { fire: 5, flood: 2, tornado: 2, earthquake: 1.5, riot: 1, ufo: 0.4 } as Record<DisasterKind, number>,
    /** Approval penalty while a disaster is under way. */
    approvalHit: 5,
    fire: { spreadChance: 0.08, burnDays: 12, naturalPutOut: 0.04, stationPutOut: 0.22, unitPutOut: 0.65, unitRadius: 2, treeSpread: 0.06 },
    flood: { radius: 12, days: 24, damageChance: 0.35, maxRise: 1 },
    tornado: { days: 10, stepsPerDay: 2, radius: 1, fireChance: 0.08 },
    earthquake: { minRadius: 10, maxRadius: 22, centerDamage: 0.55, fireChance: 0.1, roadBreak: 0.12, shakeDays: 2 },
    riot: { days: 30, radius: 3, damageChance: 0.06, fireChance: 0.3, unitDisperse: 0.3, unitRadius: 3, approvalMax: 25, crimeMin: 90 },
    ufo: { days: 14, stepsPerDay: 1.5, travelSteps: 3, zapsPerDay: 1, radius: 2 },
    /** Clearing rubble costs this per tile. */
    rubbleClear: 5,
    /** Dispatchable units: fire units per fire station (HQ counts double), police units per station. */
    unitsPerStation: 1,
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
