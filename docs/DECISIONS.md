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

## Phases 2 and 3 (utilities, services, transportation)

Where SC3000 was unclear, these choices aim for the most fun and readable game:

- **Water.** Medium and dense buildings need water; light ones don't. Without water a medium or dense zone still grows,
  but only small houses, and they redevelop at full density once water arrives (SC3000 behaves similarly and it keeps
  early cities moving). Pumps need power and pump twice as much next to water; pipes serve everything within 4 tiles.
  Shortages hit buildings farthest (by pipe distance) from the pumps first.
- **Old saves get a grace period.** Cities from Phase 1B have 24 months before buildings need water, with a warning
  six months before it ends, so loading an old save doesn't empty every apartment block overnight.
- **Garbage and crime grow with the city.** Garbage backlog and crime only reach full strength at about 2,500 and
  8,000 residents, so a village isn't punished for not having a landfill or police on day one.
- **Police stations hold a few prisoners** (50 per station, 150 per HQ), so small towns don't need a jail; big cities do.
- **Services need power** (except parks, bus stops and landfills). Unpowered services work at 30%.
- **Education cleans up industry.** A well-educated city attracts high-tech industry, cutting industrial pollution by
  up to half, and makes commerce more attractive.
- **Ports.** Industry beyond ~2,500 jobs needs a seaport **or a freight rail yard**, so landlocked maps aren't stuck.
  Commerce beyond ~2,500 jobs needs an airport and beyond ~12,000 an international airport.
- **Traffic is simulated, but monthly.** Every occupied home sends its workers along the cheapest route (streets slow,
  avenues and highways fast, last month's congestion slows things down) to the nearest jobs with room. Transit riders
  between two connected stations leave the roads; bus riders take far less space. The whole month is computed in one
  batch at month end so a loaded game continues exactly like an unsaved one.
- **Commuting matters.** Homes that can't reach jobs, or have very long commutes, lose appeal; shops and factories
  only fill as far as workers can reach them.
- **Vehicles are decoration.** Moving cars, trucks, buses and trains follow the road and rail networks in numbers that
  match the simulated congestion, but they never affect the simulation.
- **Bridges** are built automatically when a road, rail or highway is dragged straight across water. They must start
  and end on land and can't turn on water; they cost 4× (highways 2×, since they're elevated anyway).
- **Highways** are elevated and pass over roads, rail and rivers, but not over zoned land or buildings. They connect to
  roads only through on-ramps. Locked until 1930.
- **One-way roads** take the direction of the drag; dragging the other way over them flips them.
- **Upgrading roads**: dragging a road type along an existing road replaces it (pay the new price); crossing it doesn't.
- **Tunnels are deferred.** Terrain here is never steeper than one level per tile and roads follow any slope, so a
  tunnel is never needed to get somewhere. Subways are the only underground transport for now.
- **Traffic pollution** is mild (congested roads add a little smog) so dense road grids don't poison whole cities.
- **Data maps** draw over the city with buildings faded back; land value and density are stretched to the city's own
  range so differences are easy to see.
- **Department budgets.** Each department has a funding slider (0–120%). Less funding shrinks coverage radius and
  strength; above 100% gives a small boost.
- **Placed buildings level their own site.** Service, park, utility, transit and power buildings no longer need flat
  ground: placing one on a slope levels the site automatically for an earthworks fee (shown in the placement tooltip;
  typically $15–$200). Ground beside roads and other buildings stays put; where that ground slopes steeply, the
  building stands on a stone foundation up to three levels deep. Zoned buildings still pick naturally flat spots.

## Phase 4 (city management)

- **Everything lives in City Hall.** Advisors, ordinances, petitions and deals share one tabbed window (`C`, the 🏛 button,
  or click the approval rating) with a badge for anything waiting on you, so the top bar stays uncluttered.
- **Ordinances** have a monthly cost or income per 1,000 residents (plus a few flat fees), unlock at population
  thresholds, and feed a single set of city-wide modifiers (crime, fire risk, health, education, pollution, garbage,
  water and power use, traffic, land value, demand, approval). All names and wording are original.
- **Advisors give advice, they don't nag.** Their advice is computed from live city numbers whenever you open the tab,
  each with a "show me" button (open a data map, find the problem building, jump to the budget, pick the right tool).
  Urgent problems still reach the ticker through the simulation's own warnings.
- **Petitions**: at most three at a time, every 4–9 months, chosen from the city's real problems. Agreeing to a tax,
  funding or ordinance request applies it immediately (+6 goodwill); a "build something" request becomes a promise
  with 12 months to deliver (+6 if kept, −10 if broken). Declining costs −2. Ignoring one costs nothing (you just miss
  the bonus). Goodwill counts toward approval and fades about 12% a month.
- **Neighbor deals connect at the map edge** like in the classics: power needs a power line (or a powered zone or
  building) touching that edge, water needs a pipe there, and garbage needs a road there. You get three months to
  connect after signing. Power and water sales only use spare capacity (the city is served first), so a short grid
  means a missed delivery, not a blackout at home. Two misses in a row, or cancelling, costs 12 months' payment and
  sours relations. Prices improve with relations.
- **Business deals** arrive one at a time once the city is big enough. Accepting means you choose a site; the business
  pays for the building (you only pay for clearing and leveling). They pay every month and bring real downsides
  (crime, pollution, lower land value nearby, approval). Bulldozing one breaks the contract (12 months' payment).
  Wealth-level taxes are left for the optional Phase 7 (wealth levels), as agreed.
- **Approval explains itself.** The rating is the sum of named factors (taxes, unemployment, pollution, crime,
  services, commutes, debt, growth, ordinances, deals, petitions...) and the biggest ones are shown on hover and in
  City Hall. Big cities (3,000+, phased in up to 8,000) also expect police, fire, health and school coverage everywhere.
  The "city is growing" bonus now scales smoothly with the growth rate instead of switching on and off.
- **News**: at most one story a month: population milestones first, then "firsts" (first school, stadium, airport...),
  then city conditions (each topic at most once a year), then original local-color filler.

## v0.4.2

- **Zoning over power lines** replaces a line that stands alone on a tile. Zoned land already conducts power in
  SimBuilder, so the grid stays connected through the new zone and no re-wiring is needed. Lines on road or rail
  crossings are left alone. Undo restores the line.
- **Plant and pump capacity**: the query shows "In use: X of Y (Z%) · N spare". A plant's share of the load is its
  share of its grid's supply (grids share load evenly by output), and the whole grid's totals are shown when more
  than one source feeds it. Overloaded grids or pipe networks are flagged as a problem with a fix.

## Phase 5 (rewards, landmarks, arcologies, disasters)

- **Three kinds of special buildings.** *Rewards* are gifts: citizens offer them at population, approval and
  education thresholds, they are free, and one of each can stand. *Landmarks* are original famous-style wonders the
  player can buy at any time (one of each). *Arcologies* unlock by year (2000, 2025, 2050, 2075) and population, cost
  a fortune, and fill slowly; their residents and jobs count in the census and pay taxes. All of them lift land value
  around them (through the parks field) and add a small approval bonus. Names and art are original.
- **Landmark goal**: met once the chosen building stands, then the usual healthy streak applies. Only buildings that
  take real effort are offered (big rewards and arcologies); buyable landmarks would be too easy.
- **Disasters are fun, not punishing.** Fires spread slowly enough (8% a day to each neighbor, 12 days to burn down,
  4% a day chance to die out on their own) that a fire station nearby or one fire engine usually saves the block;
  without fire cover a fire can take out a few dozen tiles. Roads and water are firebreaks. Floods only reach ground
  at most one level above the water and drain in about a month. Tornadoes last ten days; earthquakes are instant.
- **Riots** are the one disaster that grows out of play: when approval is under 25% or crime over 90 in a city of
  3,000+, a riot may break out even with random disasters off. Police stations shorten riots; a police car can end one.
- **Random disasters**: at most one every two years, only after five years and 2,000 residents, and on
  average about one every 10–15 years. On by default except in Sandbox (where they never strike), and switchable in the siren menu. Old saves
  start their two-year quiet period on load.
- **UFOs head for the city.** Over open land the saucer flies straight for the nearest building, then wanders and zaps.
- **Emergency units** are a simple, readable model: each fire or police station gives one unit (headquarters two);
  a unit works on everything within 2 (fire) or 3 (police) tiles. Sending more units than you have moves the oldest.
  Units go home by themselves when the fires or riots are over.
- **Rubble** blocks growth and building until bulldozed (cheap). Earthquake damage to roads leaves rubble too.
- **Effects are drawn over the city.** Flames, smoke, the tornado, the UFO and crowds sit in one layer above
  buildings rather than being depth-sorted into them; it reads clearly and avoids flames hiding inside tall buildings.
  Flood water is drawn on the ground under buildings. Earthquakes shake the camera for a moment.
- **Buildings that use no electricity** (parks, landmarks, rewards) never count as blacked out, even when nothing
  connects them to the grid.
- **Opera house roof** is champagne bronze so its sweeping wave roof reads as its own design rather than echoing a
  real opera house.
- **Sound** (generative jazz, effects, ambience) is synthesized with Web Audio, off by default, and created only after
  the first click or key press, as browsers require.

