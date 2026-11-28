# Design decisions

Where the classic games were unclear (or where matching them exactly would be less fun or impractical in a
browser), this log records what SimBuilder does and why.

## Agreed changes to the original spec

- **Phase 1 split into 1A and 1B** so the art direction can be reviewed before the simulation is built on top.
- **Loans, a basic approval rating, undo, all speeds, shortcuts and de-zone move into Phase 1** because the Phase 1
  lose rules depend on them.
- **Landmark goal** is shown but disabled until Phase 5 (reward buildings).
- **Water in Phase 1**: growth treats water as supplied; when Phase 2 adds water, older saves get a 24-month grace
  period with advisor warnings.
- **Starting year** option (1900/1950/2000/2050) added.
- **Sound and music** will be procedural (Web Audio), CC0 only as a fallback.
- **Undo**: up to 10 steps with refunds; a step expires once the simulation changes those tiles.
- **Autosave**: 3 rotating slots.
- **Currency** is plain `$`; all names are original.

## Terrain

- Heights live on tile corners (integers 0–48), sea level 8. Any two touching corners (including diagonals) differ
  by at most 1. This makes every tile cleanly land or water, guarantees terrain never hides terrain behind it
  (so it can be drawn in one cheap pass), and keeps slopes readable. Peaks are therefore pyramid-like, as in the
  classics.
- A water tile with exactly one corner below sea level is drawn as a half tile with a diagonal coastline over sand.
  For gameplay it is still water (unbuildable).
- Single sea level (no mountain lakes above sea level) — simpler and matches most classic maps. The water tool digs
  land below sea level.
- Terrain shading uses each tile's best-fit plane with exaggerated relief so gentle hills are visible and diagonal
  hillsides don't show stripes.

## Roads

- Dragging builds an L-shaped path (longer axis first). The whole drag is built only if every tile is valid; the
  preview shows exactly which tiles fail and why.
- Roads follow any slope (the terrain is never steeper than one level per tile). Where it only moves a little
  nearby ground (at most 6 height steps), a road levels its tile into a tidy ramp for a small extra cost; otherwise
  it simply follows the hillside. Roads connect and form junctions on any slope. (Originally roads had to be flat or
  straight ramps, but on steep hills leveling one tile cascaded down the whole slope into the next road, so most
  roads in hilly towns were refused.)
- Bridges/tunnels arrive with the Phase 3 transport work; until then roads cannot cross water.

## Buildings (Phase 1A preview)

- Footprints are square (1×1 to 4×4). A building sits on a foundation at the highest corner of its footprint;
  ground under it may vary by at most one level, and retaining walls fill the gap.
- Each building faces an adjacent road if there is one.
- Visual variants come from a finite pool per kind/size (12–24), so sprite memory stays bounded however big the city.

## Time

- 1 tick = 1 game day, 30-day months, 12-month years (dates show month and year only).
- Speeds (days per real second): slow 1.5, medium 3, fast 7.5, cheetah 30. Tunable in `balance.ts`.
- New cities start running once founded; loaded cities open paused.
- Building while paused is allowed.

## Saving

- `.simbuilder` = gzip(JSON). Typed arrays are base64 inside the JSON. Every save has a `version`; migrations upgrade
  older saves step by step, and a committed fixture save per version is loaded by the test suite.
- Thumbnails are stored with browser slots, not in the file.
- Undo history is not saved.

## Phase 1B (simulation)

- **Victory needs a healthy city.** The target must be met while income covers running costs, there are no
  blackouts and approval is at least 40%, for 12 consecutive months. Treasury goals count cash minus outstanding
  loans and need 1,000+ residents (and the target must be at least $50k above the starting funds); approval goals
  need 2,000+ residents. All thresholds live in `balance.ts`. (Adopted from design feedback: it prevents winning
  with an empty city, borrowed cash or an unsustainable spike.)
- **Keep playing** after a win keeps the full economy; a checkbox decides whether defeat conditions still apply
  (default off). This replaces the original "sandbox-style continuation", which would have switched off the money
  game just when the city gets interesting.
- **Milestones** (25/50/75%) offer a choice: a cash grant ($2 per citizen, $5k–$60k) or a 12-month demand boost. The
  offer waits in the goal panel and never pauses the game; a new milestone auto-grants an unclaimed earlier one.
- **Emergency loan**: when broke with every loan taken, one emergency loan ($25k at double interest) is offered,
  at most once per decade; no regular loans while it's outstanding.
- **Power across roads**: roads don't carry power, but a road tile with zones/buildings on both sides passes power
  across (so developed blocks share power without a power line at every street), while reaching new land over open
  ground still needs a power line.
- **Hydro dams are 1×1** and must touch water (as in the classics); larger dams didn't fit natural shorelines.
- Zoned land conducts power even before it's developed (classic behavior).
- **Power lines pass through zoned land and buildings** without de-zoning or demolishing anything (those tiles are
  skipped and free, since they already carry power). The classic games de-zoned tiles under a new line, which only
  punished the player.
- **Growth** visits each zoned tile twice a month. A new building needs road access, power and positive demand;
  bigger footprints are likelier with high demand and land value. Construction takes 3 stages of 25 days.
  Occupancy follows demand and desirability; buildings empty for 6 months are abandoned and may be reoccupied when
  conditions improve. Full, desirable buildings occasionally merge into a bigger building.
- **Demand**: residential follows jobs (plus newcomers while the city is small), commercial follows residents,
  industry follows outside markets and the workforce; taxes, pollution and blackouts shift all three. The top
  reasons are shown in the RCI tooltip.
- **Pollution** comes from industry and dirty power plants and spreads a few tiles; it lowers land value, residential
  desirability and approval. **Land value** rises near water, on high ground, near trees and near downtown.
- **Taxes** are per zone (0–20%, neutral 7%). Tax income scales with occupancy and land value.
- **Getting-started tips** appear once each in the ticker (road → zones → power → connect → commercial demand →
  plant capacity → budget). A fuller tutorial is Phase 6.
- The Phase 1A "Preview buildings" tool is now Sandbox-only ("Place any building").
