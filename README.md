# SimBuilder

An original browser city-builder in the spirit of the late-90s classics: isometric 2D, four-way rotation,
smooth zoom, terraforming, roads, and (in later phases) zoning, utilities, services, traffic, disasters and more.
Every sprite is generated in code by a tiny software 3D renderer — there are no image files.

**Status: Phase 5** (rewards, landmarks, arcologies, disasters and emergency response, on top of city management,
utilities, services, transportation, zoning, power, budget and goals; optional procedural music and sound).
See [Roadmap](#roadmap).

![A Phase 3 town: houses, shops, a police station, an avenue bridge and industry across the river](docs/screenshots/phase3-town.png)

## Play

Hosted on GitHub Pages: `https://<your-user>.github.io/<repo>/` (after the first successful deploy).

Desktop Chrome, Edge, Firefox or Safari with WebGL2.

## Run locally

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # unit tests (simulation, terrain, saves, foundry)
npm run build        # typecheck + production build into dist/
npm run preview      # serve the production build
```

Requires Node 20+ (CI uses Node 22).

## Deploy (GitHub Pages)

1. Push to the `main` branch. The workflow in `.github/workflows/deploy.yml` typechecks, runs the tests,
   builds, and deploys `dist/` to GitHub Pages.
2. One-time setup in the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The site uses a relative base path, so it works under any repository name.

On a free GitHub plan the repository must be public for Pages to work.

## Controls

| Input | Action |
| --- | --- |
| Left click and drag | Move the map with the pan tool (`Esc`) and with click tools (query, buildings, plants, landmarks, emergency units); a plain click still uses the tool |
| Left drag with roads, rail, zones, power lines, pipes, bulldozer, landscape | Use the tool |
| Right / middle drag, arrows, WASD | Move the map with any tool |
| Mouse wheel, `+` / `-` | Zoom (25%–250%, smooth) |
| `Q` / `E` | Rotate the map |
| `R` road (press again to cycle street → road → avenue → one-way → highway), `Z` zone, `P` power line, `B` bulldoze, `I` query, `T` plant trees, `Esc` pan tool | Tools |
| `U` | Underground view (water pipes, subway tunnels, water coverage) |
| `M` | Data maps on/off (pick one from the map button: crime, pollution, traffic, coverage…) |
| `G` | Graphs window |
| `C` | City Hall: advisors, ordinances, petitions and deals |
| ★ button (toolbar) | Rewards, landmarks and arcologies (a badge shows rewards waiting to be placed) |
| Siren button (toolbar) | Emergencies: send fire engines and police, start disasters, random disasters on/off |
| ⚡ / 💧 buttons (top bar) | Appear when buildings lack power or water: click to jump to the next one |
| Click the news ticker | Message log (tips, news and warnings you may have missed) |
| `[` / `]` | Brush size for landscape tools |
| `Ctrl+Z` | Undo (up to 10 steps, refunds cost) |
| `Space` | Pause / resume |
| `0`–`4` | Pause, slow, medium, fast, cheetah |

### Starting a city

1. **New City**: name, mayor, starting year (1900/1950/2000/2050), difficulty (Easy/Medium/Hard/Sandbox),
   map (generated with hills/water/trees sliders and a seed, or blank flat; 128², 192² or 256²) and a goal
   (population, treasury, or approval, with an optional deadline year).
2. **Terraform** for free with the Landscape tools (raise, lower, level, add water, plant/clear trees).
3. **Found the city** — the clock starts. Build roads (drag; they follow an L-shape and auto-grade gentle slopes).
4. **Zone** residential, commercial and industrial land (light, medium, dense) beside the roads. Buildings need a road
   within 3 tiles and electricity.
5. **Power**: build a plant (coal and hydro at first; gas, nuclear, wind, solar, microwave and fusion unlock over
   the years) and run **power lines** to your zones. Power passes through zones, buildings and lines, and across a
   road when both sides are developed. Zoning over a power line replaces the line; the zone carries the power on.
   Unpowered buildings flash a lightning bolt. Click a plant (or a water pump) to see how much of its capacity is in
   use and how much is spare.
6. **Water**: medium and dense zones need water. Without it they only grow small houses. Build a pump (it needs
   power and pumps twice as much beside a river or lake), then run **pipes** in the underground view (`U`). Pipes
   water everything within 4 tiles. Dry buildings show a blue drop.
7. **Garbage**: build a landfill (fills up in four visible stages) or an incinerator before trash piles up.
8. **Services**: police, fire, clinics/hospitals, schools/high schools/colleges, libraries and museums each cover the
   area around them (the placement preview shows the ring). Parks raise nearby land value. Services need power.
9. **Transportation**: streets, roads, avenues and one-way roads (drag over an existing road to upgrade it); bridges
   are built automatically when you drag straight across water. Highways are elevated and join roads through
   **on-ramps**. Rail with stations, freight yards, subways with stations, and bus stops carry commuters. Industry
   needs a **seaport** or **freight yard** to grow past ~2,500 jobs, and commerce needs an **airport** (and later an
   international airport). Commuters really drive to jobs: the **traffic** data map shows congestion.
10. Watch the **RCI bars** (hover for the reasons), the **approval** rating, the **Budget** window (taxes, department
    funding, loans) and the **Graphs**. Click anything with the **query tool** to see what it needs and why.
11. **City Hall** (`C`, or click the approval rating):
    - **Advisors**: seven advisors read your city's numbers and tell you what needs attention, each with a "show me"
      button. The top of the tab lists the biggest reasons behind your approval rating.
    - **Ordinances**: 25 city laws (sales tax, legalized gambling, neighborhood watch, youth curfew, free clinics,
      reading campaign, curbside recycling, Clean Air Act, carpool incentives, tourism campaign and more). Each has a
      monthly cost or income that scales with population, and real effects. They unlock as the city grows.
    - **Petitions**: citizens ask for things (lower a tax, build a school, pass an ordinance). Agreeing and keeping your
      word raises approval; declining or breaking a promise lowers it.
    - **Deals**: four neighboring towns, one on each map edge, make offers every January to buy or sell power and
      water, or to take or send garbage. Connect a power line, pipe or road to that edge of the map. Missing two
      deliveries in a row, or cancelling, costs a penalty. Businesses (a casino, a prison, a toxic waste facility,
      a military test range, a mega mall) also offer monthly payments with real downsides; accept one and place it.
12. The **news ticker** reports milestones, firsts, problems and local color. Click it for the message log.
13. **Sound** (Settings → Sound, all off by default): generative lounge-jazz music, sound effects and city
    ambience that changes as you zoom. Everything is synthesized in the browser; there are no audio files.
14. **Rewards** (★): as the city grows and the mayor is liked, grateful citizens offer reward buildings (a mayor's
    residence, statue, town hall, courthouse, science center, grand city hall, opera house). They are free; place them
    from the ★ menu. **Landmarks** (an observation needle, grand arch, clock tower, glass pyramid, capitol dome,
    lighthouse, great wheel, pagoda) can be bought at any time. All of them raise nearby land value and approval.
15. **Arcologies** unlock from 2000 onward once the city is big: huge self-contained structures that house up to
    60,000 people. They need power and water and fill up over a few years.
16. **Disasters**: fires spread between buildings and trees (roads are firebreaks), floods rise along shores, tornadoes
    cut a path, earthquakes topple buildings and crack roads and pipes, riots break out when approval is very low or
    crime very high, and now and then a UFO attacks. Destroyed buildings leave **rubble**: bulldoze it so the city
    can rebuild. Random disasters can be switched off in the siren menu (they never strike in Sandbox), and you can
    start any disaster yourself, at a spot you click or somewhere random.
17. **Emergency response**: fire stations nearby put fires out on their own, and police stations calm riots. For more
    help, send a fire engine or police car from the siren menu (one per station, two per headquarters); they go home
    when the job is done.

### Winning and losing

- **Goals**: population, treasury, approval, or a **landmark** goal: grow the city until citizens offer a big reward
  (science center, grand city hall, opera house) or until an arcology's technology arrives, then build it.
- **Win**: reach your goal and keep the city healthy for 12 months in a row: income covers running costs, no
  blackouts, water for medium and dense buildings, approval at least 40%. Treasury goals count cash minus loans and need 1,000+ residents; approval goals
  need 2,000+ residents. Milestones at 25/50/75% offer a choice of reward (cash grant or a growth boost).
- After winning you can **keep playing** with the same economy (optionally keeping defeat conditions on).
- **Lose**: 12 months bankrupt with every loan taken (one emergency loan is offered as a lifeline), approval under 10%
  for two years, or missing a deadline. Plenty of warnings come first. Sandbox can't be lost.

### Saving

- **Save slots**: 10 named slots in the browser (IndexedDB) with thumbnails, plus 3 rotating autosave slots.
  Autosave interval is per city (Settings; default every 2 game years; can be turned off).
- **Save to file**: downloads a `.simbuilder` file (gzip-compressed JSON). Import it on any computer from the
  main menu or the Load window.
- Save files carry a version number; newer game versions migrate older saves (`src/save/migrations.ts`).

## Project layout

```
src/
  config/balance.ts     all gameplay numbers (costs, speeds, map params, difficulty)
  shared/               code used by both threads: types, worker protocol, RNG, geometry, terrain rules, action plans
  sim/                  simulation (runs in a Web Worker; no DOM): engine, state, terrain generation, worker entry
  save/                 serialize, .simbuilder file format, migrations, IndexedDB slots
  render/               PixiJS renderer: camera, chunked world layers, picking, atlases, sprite store
    foundry/            procedural art: software rasterizer, materials, terrain/water/road/tree sprites,
                        building generators (residential/commercial/industrial), foundry worker
  game/                 game controller (input, tools, previews, saving), sim client, settings
  ui/                   Preact UI: screens, HUD, windows
tests/                  Vitest suites + fixture saves + preview tools
docs/DECISIONS.md       design decisions and how unclear rules were resolved
docs/CREDITS.md         credits
```

Architecture notes:

- **Simulation in a worker.** The UI sends commands (`road`, `terraform`, `bulldoze`, …); the worker validates and
  applies them, then streams back compact deltas. The same pure planning functions (`src/shared/plans.ts`) power both
  the live previews and the real action, so previews are exact.
- **Deterministic.** All simulation randomness comes from a seeded xoshiro128** RNG whose state is saved; a test
  proves that "play → save → load → continue" matches an uninterrupted run exactly.
- **Rendering.** Terrain is drawn in its own pass (slopes never hide terrain behind them). Objects are depth-sorted
  per view row; multi-tile buildings are cut into 32-px vertical strips so sorting is exact. Ground sprites are
  generated per zoom level (crisp at every zoom); buildings use mipmapped atlases. Water animates by swapping
  atlas frames, so thousands of water tiles cost nothing per frame.
- **Procedural art.** Buildings are described as 3D primitives (boxes, roofs, cylinders, cones, ellipsoids) with
  procedural materials (brick, siding, glass curtain walls, shingles, …), rendered with a z-buffer into pixel art
  for each of the four views. Generation happens in background workers.

### Preview tools (development)

```bash
# Render foundry output to PNGs (terrain scene + building galleries)
PREVIEW=1 PREVIEW_DIR=./scratch npx vitest run tests/preview.test.ts
# Regenerate the fixture save for the current save version (never overwrite old versions)
GEN_FIXTURES=1 npx vitest run tests/gen-fixtures.test.ts
```

## Roadmap

1. **Phase 1A** ✅ setup & deploy, terrain generation, terraforming, isometric renderer with rotation/zoom,
   procedural art, roads, bulldozer, undo, new-game screen with goals, save to file, save slots, autosave.
2. **Phase 1B** ✅ zoning & growth, RCI demand with reasons, power plants & lines, pollution & land value,
   budget & taxes, loans, approval, healthy-city goals with milestone rewards, win/lose screens.
3. **Phase 2** ✅ water with an underground view, garbage, police/jails, fire, health, education, parks, department
   budgets, 14 data maps, query explanations, graphs.
4. **Phase 3** ✅ streets/roads/avenues/one-way roads, elevated highways with on-ramps, bridges, rail with stations
   and freight yards, subways, buses, seaports and airports that gate big industry and commerce, commuter traffic
   simulation, moving cars and trains. (Tunnels are deferred: see `docs/DECISIONS.md`.)
5. **Phase 4** ✅ ordinances, advisors, petitions, an event-driven news ticker, approval reasons, neighbor deals
   (power, water, garbage) and business deals.
6. **Phase 5** ✅ reward buildings, landmarks, arcologies, disasters (fire, flood, tornado, earthquake, riot, UFO)
   with emergency response and rubble, a landmark goal, plus optional procedural music, sound effects and ambience.
7. **Phase 6** day/night lighting, more variety, sound & music, settings, performance, tutorial tips.
8. **Phase 7** (optional) wealth levels, region map, **scenarios** (e.g. revive a polluted factory town, an island
   with little land, a boomtown with a failing power plant).
