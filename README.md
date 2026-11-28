# SimBuilder

An original browser city-builder in the spirit of the late-90s classics: isometric 2D, four-way rotation,
smooth zoom, terraforming, roads, and (in later phases) zoning, utilities, services, traffic, disasters and more.
Every sprite is generated in code by a tiny software 3D renderer — there are no image files.

**Status: Phase 1A** (core engine, terrain, rendering, roads, saving). See [Roadmap](#roadmap).

![A test town built from Phase 1A sample buildings](docs/screenshots/phase1a-town.png)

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
| Left drag | Use the current tool (pan tool: move the map) |
| Right / middle drag, arrows, WASD | Pan |
| Mouse wheel, `+` / `-` | Zoom (25%–250%, smooth) |
| `Q` / `E` | Rotate the map |
| `R` road, `B` bulldoze, `I` query, `T` plant trees, `Esc` pan tool | Tools |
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
4. Phase 1A only: use **Preview buildings** to place sample residential/commercial/industrial buildings and see
   the procedural art. Real zoning and growth arrive in Phase 1B.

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
2. **Phase 1B** zoning & growth, RCI demand, power, budget & taxes, loans, approval, goals, win/lose screens.
3. **Phase 2** water (underground view), garbage, police, fire, health, education, parks, data maps, query, graphs.
4. **Phase 3** all road types, highways, rail, subway, buses, seaport, airport, traffic simulation.
5. **Phase 4** ordinances, advisors, petitioners, news ticker, neighbor & business deals.
6. **Phase 5** reward buildings, landmarks, arcologies, disasters & emergency response.
7. **Phase 6** day/night lighting, more variety, sound & music, settings, performance, tutorial tips.
8. **Phase 7** (optional) wealth levels, region map.
