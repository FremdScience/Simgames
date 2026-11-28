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
- Roads auto-grade a slope into a ramp along the road when that's possible without moving land under existing
  roads/buildings (extra cost per height step). Ramps connect only along their slope; intersections must be flat.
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
