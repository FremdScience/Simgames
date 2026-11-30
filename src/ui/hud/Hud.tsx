import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { DisasterKind, PlantKind, RoadKind, SpeedName } from '../../config/balance';
import { BALANCE } from '../../config/balance';
import { active, describeKind, setTool } from '../../game/game';
import { MONTH_NAMES } from '../../sim/state';
import type { ZoneKind } from '../../shared/types';
import { Icons } from '../icons';
import {
  cityHallTab, cursorInfo, dataMapSig, dialog, flyout, fps, messages, queryInfo, settings, stats, tool, type ToolId, type UiMessage,
  undergroundSig, zoomLevel,
} from '../state';
import { DATA_MAPS } from '../../render/overlays';
import { saveSettings } from '../../game/settings';
import { rewardLock, rewardNeeds } from '../../sim/rewards';

export function Hud() {
  return (
    <div class="ui-layer">
      <TopBar />
      <Toolbar />
      <TerraformBanner />
      <GoalPanel />
      <QueryPanel />
      <Ticker />
      <CamControls />
      <CursorInfo />
      <DataLegend />
      {settings.value.showFps && <div class="fps">{fps.value} fps · zoom {Math.round(zoomLevel.value * 100)}%</div>}
    </div>
  );
}

export function money(v: number): string {
  return `${v < 0 ? '-' : ''}$${Math.abs(Math.round(v)).toLocaleString()}`;
}

function TopBar() {
  const s = stats.value;
  if (!s) return null;
  const sandbox = s.difficulty === 'sandbox';
  const speeds: [SpeedName, string][] = [['paused', '❚❚'], ['slow', '▶'], ['medium', '▶▶'], ['fast', '▶▶▶'], ['cheetah', '⚡']];
  const r = s.report;
  const net = r.resTax + r.comTax + r.indTax + r.ordinanceIncome + r.dealIncome + r.businessIncome
    - r.roads - r.power - r.loans - r.police - r.fire - r.health - r.education - r.parks - r.utilities - r.transit - r.ordinances - r.deals;
  const pol = s.policy;
  const hallBadge = pol.petitions.filter((p) => p.status === 'open').length + pol.dealOffers.length + (pol.businessOffer ? 1 : 0) + pol.businessPending.length;
  const openHall = (tab: typeof cityHallTab.value) => { cityHallTab.value = tab; dialog.value = 'cityhall'; };
  const ap = Math.round(s.approval);
  return (
    <div class="panel topbar">
      <button class="btn small" title="Menu (save, load, settings)" onClick={() => (dialog.value = 'menu')}>☰ Menu</button>
      <div class="city">{s.cityName}</div>
      <div class="stat"><span class="k">Date</span><span class="v">{s.phase === 'terraform' ? 'Not founded' : `${MONTH_NAMES[s.month]} ${s.year}`}</span></div>
      <div class="stat" title={sandbox ? '' : `Last month: ${net >= 0 ? '+' : ''}${money(net)}`}>
        <span class="k">Funds</span>
        <span class={`v ${s.funds < 0 ? 'neg' : ''}`}>{sandbox ? '∞' : money(s.funds)}</span>
      </div>
      <div class="stat"><span class="k">Population</span><span class="v">{s.population.toLocaleString()}</span></div>
      <div class="stat clickable" title={`Mayor approval rating (click for advisors)\n${pol.approvalWhy.join('\n')}`} onClick={() => s.phase !== 'terraform' && openHall('advisors')}>
        <span class="k">Approval</span>
        <span class={`v ${ap < 25 ? 'neg' : ''}`} style={{ color: ap >= 60 ? 'var(--good)' : undefined }}>{ap}%</span>
      </div>
      <Rci />
      {s.phase !== 'terraform' && s.city.unpowered > 0 && (
        <button class="btn small problem-chip" title={`${s.city.unpowered} building(s) without power. Click to find the next one.`} onClick={() => active?.findProblem('power')}>⚡ {s.city.unpowered}</button>
      )}
      {s.phase !== 'terraform' && s.city.dry > 0 && (
        <button class="btn small problem-chip water" title={`${s.city.dry} building(s) without water. Click to find the next one.`} onClick={() => active?.findProblem('water')}>💧 {s.city.dry}</button>
      )}
      <div class="spacer" />
      <button class="btn small" title="Budget, taxes and loans" disabled={s.phase === 'terraform'} onClick={() => (dialog.value = 'budget')}>$ Budget</button>
      <button class="btn small hall-btn" title="City Hall: advisors, ordinances, petitions and deals (C)" disabled={s.phase === 'terraform'}
        onClick={() => openHall(pol.petitions.some((p) => p.status === 'open') ? 'petitions' : hallBadge ? 'deals' : 'advisors')}>
        🏛 City Hall{hallBadge > 0 && <span class="badge">{hallBadge}</span>}
      </button>
      <div class="seg speed">
        {speeds.map(([sp, label], i) => (
          <button class={`btn ${s.speed === sp ? 'active' : ''}`} disabled={s.phase !== 'running'} title={`${sp} (${i})`}
            onClick={() => active?.setSpeed(sp)}>{label}</button>
        ))}
      </div>
      {(settings.value.music || settings.value.sfx || settings.value.ambient) && (
        <button class="btn small" title={settings.value.muted ? 'Sound is muted (click to unmute)' : 'Mute all sound'}
          onClick={() => { const next = { ...settings.value, muted: !settings.value.muted }; settings.value = next; saveSettings(next); }}>
          {settings.value.muted ? '🔇' : '🔊'}
        </button>
      )}
      <button class="btn small" title="Save (slots or file)" onClick={() => (dialog.value = 'save')}>💾 Save</button>
    </div>
  );
}

/** Residential / Commercial / Industrial demand bars with the reasons on hover. */
function Rci() {
  const s = stats.value;
  if (!s || s.phase === 'terraform') return null;
  const bars: [ZoneKind, string, string][] = [['res', 'R', '#5cc860'], ['com', 'C', '#508ce6'], ['ind', 'I', '#ecc440']];
  const tip = bars.map(([z, l]) => `${l}: ${Math.round(s.demand[z] * 100)}\n${(s.demandWhy[z] ?? []).join('\n') || '  (steady)'}`).join('\n\n');
  return (
    <div class="rci" title={tip}>
      {bars.map(([z, label, color]) => {
        const v = s.demand[z];
        const h = Math.min(1, Math.abs(v)) * 15;
        return (
          <div class="rci-col">
            <div class="rci-track">
              <div class="rci-bar" style={{ background: color, height: `${h}px`, top: v >= 0 ? `${15 - h}px` : '15px' }} />
            </div>
            <span>{label}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Goal progress, health checklist and milestone reward choice. */
function GoalPanel() {
  const s = stats.value;
  if (!s || s.phase === 'terraform' || s.goal.type === 'none' || s.keepPlaying) return null;
  const h = s.goalHealth;
  const g = s.goal;
  let label = '';
  if (g.type === 'population') label = `Reach ${g.target.toLocaleString()} citizens`;
  else if (g.type === 'treasury') label = `Treasury of ${money(g.target)} (net of loans)`;
  else if (g.type === 'approval') label = `${g.target}% approval for ${BALANCE.goals.approvalYears} years`;
  else label = `Build the ${BALANCE.rewards[g.landmark ?? '']?.name ?? 'landmark'}`;
  const left = g.deadlineYear ? g.deadlineYear - s.year : null;
  const pct = h ? Math.round(h.progress * 100) : 0;
  const check = (ok: boolean, text: string, find?: 'power' | 'water') => (
    <div class={`check ${ok ? 'ok' : ''}`}>{ok ? '✔' : '✘'} {text}{!ok && find && <a class="find" onClick={() => active?.findProblem(find)}>Find</a>}</div>
  );
  return (
    <div class="panel goal-panel">
      <div class="goal-title">Goal{left !== null ? ` · ${left} year${left === 1 ? '' : 's'} left` : ''}</div>
      <div style={{ fontSize: 12 }}>{label}</div>
      <div class="bar"><div style={{ width: `${pct}%` }} /></div>
      {h && (
        <div class="checks">
          {g.type !== 'approval' && check(h.target, g.type === 'treasury' ? `Target reached (${pct}%) with ${BALANCE.goals.treasuryMinPopulation.toLocaleString()}+ residents` : `Target reached (${pct}%)`)}
          {check(h.income, 'Income covers running costs')}
          {check(h.power, 'No blackouts', s.city.unpowered > 0 ? 'power' : undefined)}
          {check(h.water, 'Water for medium and dense buildings', s.city.dry > 0 ? 'water' : undefined)}
          {check(h.approval, g.type === 'approval' ? `Approval ≥ ${g.target}%` : `Approval ≥ ${BALANCE.goals.minApproval}%`)}
          <div class="streak">Healthy months: {h.streak} / {h.needed}</div>
        </div>
      )}
      {s.pendingReward !== null && (
        <div class="reward">
          <b>{Math.round(s.pendingReward * 100)}% milestone!</b> Choose a reward:
          <div class="preset-row">
            <button class="btn small primary" onClick={() => active?.command({ type: 'chooseReward', choice: 'grant' })}>Grant {money(s.grantOffer)}</button>
            <button class="btn small" onClick={() => active?.command({ type: 'chooseReward', choice: 'boost' })}>Growth boost ({BALANCE.goals.boostMonths} mo)</button>
          </div>
        </div>
      )}
      {s.boostMonths > 0 && <div class="muted" style={{ fontSize: 11 }}>Growth campaign: {s.boostMonths} months left</div>}
    </div>
  );
}

function QueryPanel() {
  const q = queryInfo.value;
  if (!q) return null;
  return (
    <div class="panel query-panel">
      <div class="title-row"><b>{q.title}</b><button class="btn small" onClick={() => (queryInfo.value = null)}>✕</button></div>
      {q.lines.map((l) => <div class="muted" style={{ fontSize: 12 }}>{l}</div>)}
      {q.problems.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {q.problems.map((p) => (
            <div class="problem">
              <div>{p.fix ? '⚠ ' : '✔ '}{p.text}</div>
              {p.fix && <div class="fix">→ {p.fix}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const LAND_TOOLS: { id: ToolId; label: string }[] = [
  { id: 'raise', label: 'Raise land' },
  { id: 'lower', label: 'Lower land' },
  { id: 'level', label: 'Level land' },
  { id: 'water', label: 'Add water' },
  { id: 'treesAdd', label: 'Plant trees' },
  { id: 'treesRemove', label: 'Clear trees' },
];

function Toolbar() {
  const t = tool.value;
  const s = stats.value;
  const fly = flyout.value;
  const setFly = (v: typeof fly) => (flyout.value = fly === v ? null : v);
  const terraform = s?.phase === 'terraform';
  const sandbox = s?.difficulty === 'sandbox';
  const isLand = LAND_TOOLS.some((x) => x.id === t.id);
  const pick = (id: ToolId, keepOpen = false) => { setTool(id); if (!keepOpen) flyout.value = null; };
  return (
    <div class="panel toolbar">
      <button class={`btn tool ${t.id === 'pan' ? 'active' : ''}`} title="Pan / select (Esc)" onClick={() => pick('pan')}><Icons.pan /></button>
      <button class={`btn tool ${t.id === 'query' ? 'active' : ''}`} title="Query: why is this happening? (I)" onClick={() => pick('query')}><Icons.query /><span class="key">I</span></button>
      <button class={`btn tool ${t.id === 'bulldoze' ? 'active' : ''}`} title="Bulldoze (B)" onClick={() => pick('bulldoze')}><Icons.bulldoze /><span class="key">B</span></button>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${isLand ? 'active' : ''}`} title="Landscape" onClick={() => setFly('land')}><Icons.land /></button>
        {fly === 'land' && (
          <div class="panel flyout" style={{ top: 0 }}>
            <h4>Landscape {terraform ? '(free before founding)' : ''}</h4>
            <div class="grid">
              {LAND_TOOLS.map((b) => <button class={`btn small ${t.id === b.id ? 'active' : ''}`} onClick={() => pick(b.id, true)}>{b.label}</button>)}
            </div>
            <BrushSize />
          </div>
        )}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${ROAD_TOOLS.includes(t.id) ? 'active' : ''}`} title={terraform ? 'Roads (found the city first)' : 'Roads, highways and rail (R = road)'} disabled={terraform} onClick={() => setFly('roads')}><Icons.road /><span class="key">R</span></button>
        {fly === 'roads' && <RoadFlyout onPick={(id) => pick(id)} />}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'zone' || t.id === 'dezone' ? 'active' : ''}`} title={terraform ? 'Zones (found the city first)' : 'Zones (Z)'} disabled={terraform} onClick={() => setFly('zone')}><Icons.zone /><span class="key">Z</span></button>
        {fly === 'zone' && <ZoneFlyout onPick={(id) => pick(id)} />}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'powerLine' || t.id === 'plant' ? 'active' : ''}`} title={terraform ? 'Power (found the city first)' : 'Power (P = power line)'} disabled={terraform} onClick={() => setFly('power')}><Icons.power /><span class="key">P</span></button>
        {fly === 'power' && <PowerFlyout onPick={(id) => pick(id)} />}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'pipe' || (t.id === 'civic' && CIVIC_GROUPS.water.kinds.includes(t.civic)) ? 'active' : ''}`} title={terraform ? 'Water (found the city first)' : 'Water: pumps, towers and pipes'} disabled={terraform} onClick={() => setFly('water')}><Icons.pipe /></button>
        {fly === 'water' && <CivicFlyout group="water" onPick={(id) => pick(id)} />}
      </div>
      {(['garbage', 'services', 'parks', 'transit'] as const).map((gk) => {
        const G = CIVIC_GROUPS[gk];
        const Icon = Icons[gk];
        return (
          <div style={{ position: 'relative' }}>
            <button class={`btn tool ${t.id === 'civic' && G.kinds.includes(t.civic) ? 'active' : ''}`} title={terraform ? `${G.title} (found the city first)` : G.title} disabled={terraform} onClick={() => setFly(gk)}><Icon /></button>
            {fly === gk && <CivicFlyout group={gk} onPick={(id) => pick(id)} />}
          </div>
        );
      })}
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'reward' ? 'active' : ''}`} title={terraform ? 'Rewards and landmarks (found the city first)' : 'Rewards, landmarks and arcologies'} disabled={terraform} onClick={() => setFly('rewards')}>
          <Icons.rewards />{rewardsWaiting() > 0 && <span class="badge tool-badge">{rewardsWaiting()}</span>}
        </button>
        {fly === 'rewards' && <RewardsFlyout onPick={(id) => pick(id)} />}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'disaster' || t.id === 'dispatch' ? 'active' : ''} ${s && s.disasters.active.length ? 'alarm' : ''}`} title={terraform ? 'Emergencies and disasters (found the city first)' : 'Emergencies and disasters'} disabled={terraform} onClick={() => setFly('disasters')}>
          <Icons.emergency />{s && s.disasters.active.length > 0 && <span class="badge tool-badge">{s.disasters.active.length}</span>}
        </button>
        {fly === 'disasters' && <EmergencyFlyout onPick={(id) => pick(id)} />}
      </div>
      {sandbox && (
        <div style={{ position: 'relative' }}>
          <button class={`btn tool ${t.id === 'plop' ? 'active' : ''}`} title="Place any building (Sandbox)" disabled={terraform} onClick={() => setFly('plop')}><Icons.plop /></button>
          {fly === 'plop' && <PlopFlyout onPick={(close) => { pick('plop', !close); }} />}
        </div>
      )}
      <div class="sep" />
      <button class={`btn tool ${undergroundSig.value ? 'active' : ''}`} title="Underground view: pipes and subways (U)" disabled={terraform} onClick={() => active?.setUnderground(!undergroundSig.value)}><Icons.underground /><span class="key">U</span></button>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${dataMapSig.value ? 'active' : ''}`} title="Data maps (M)" disabled={terraform} onClick={() => setFly('data')}><Icons.data /><span class="key">M</span></button>
        {fly === 'data' && <DataFlyout />}
      </div>
      <button class="btn tool" title="Graphs (G)" disabled={terraform} onClick={() => (dialog.value = 'graphs')}><Icons.graphs /><span class="key">G</span></button>
      <div class="sep" />
      <button class="btn tool" title="Undo (Ctrl+Z)" disabled={!s?.canUndo} onClick={() => active?.undo()}><Icons.undo /></button>
    </div>
  );
}

const ROAD_TOOLS: ToolId[] = ['road', 'rail', 'subway', 'onramp'];

const CIVIC_GROUPS = {
  water: { title: 'Water', kinds: ['water-pump', 'water-tower', 'water-treatment', 'desalination'], tip: 'Medium and dense buildings need water. Pumps need power; pipes water everything within 4 tiles.' },
  garbage: { title: 'Garbage', kinds: ['landfill', 'incinerator', 'wte', 'recycling'], tip: 'Garbage piles up without a landfill or incinerator. Keep dumps away from homes.' },
  services: { title: 'City services', kinds: ['police', 'police-hq', 'jail', 'fire', 'fire-hq', 'clinic', 'hospital', 'school', 'high-school', 'college', 'library', 'museum'], tip: 'Services cover the area around them; the ring shows how far. They need power.' },
  parks: { title: 'Parks and recreation', kinds: ['park-small', 'plaza', 'playground', 'park-large', 'ballfield', 'marina', 'zoo', 'stadium'], tip: 'Parks raise nearby land value; big ones lift approval citywide.' },
  transit: { title: 'Transit, ports and airports', kinds: ['bus-stop', 'rail-station', 'freight-yard', 'subway-station', 'seaport', 'airport', 'airport-large'], tip: 'Transit needs two connected stations. Big industry needs a seaport or freight yard; big business needs an airport.' },
} satisfies Record<string, { title: string; kinds: string[]; tip: string }>;

type CivicGroup = keyof typeof CIVIC_GROUPS;

function locked(unlockYear: number | undefined): boolean {
  const s = stats.value;
  return !!unlockYear && s?.difficulty !== 'sandbox' && (s?.year ?? 0) < unlockYear;
}

function RoadFlyout(props: { onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const R = BALANCE.transport.roads;
  const setRoad = (k: RoadKind) => { tool.value = { ...tool.value, road: k }; props.onPick('road'); };
  const T = BALANCE.transport;
  return (
    <div class="panel flyout" style={{ top: 0, width: 340 }}>
      <h4>Roads <span class="muted" style={{ fontWeight: 'normal' }}>(drag to build; drag over a road to upgrade it)</span></h4>
      <div class="plant-list">
        {(Object.keys(R) as RoadKind[]).map((k) => {
          const spec = R[k];
          const lk = locked(spec.unlockYear);
          return (
            <button class={`btn small plant ${t.id === 'road' && t.road === k ? 'active' : ''}`} disabled={lk} title={spec.blurb} onClick={() => setRoad(k)}>
              <span>{spec.name}</span>
              <span class="muted">{lk ? `🔒 ${spec.unlockYear}` : `$${spec.cost}/tile · carries ${spec.capacity.toLocaleString()}`}</span>
            </button>
          );
        })}
        <button class={`btn small plant ${t.id === 'onramp' ? 'active' : ''}`} disabled={locked(R.highway.unlockYear)} title="Click a road tile next to (or under) a highway to connect them." onClick={() => props.onPick('onramp')}>
          <span>On-ramp</span><span class="muted">${T.onRamp} · links roads to highways</span>
        </button>
      </div>
      <h4 style={{ marginTop: 8 }}>Rail</h4>
      <div class="plant-list">
        <button class={`btn small plant ${t.id === 'rail' ? 'active' : ''}`} title="Trains carry commuters between stations and freight to freight yards. Crosses roads at right angles." onClick={() => props.onPick('rail')}>
          <span>Rail</span><span class="muted">${T.rail.cost}/tile</span>
        </button>
        <button class={`btn small plant ${t.id === 'subway' ? 'active' : ''}`} disabled={locked(T.subway.unlockYear)} title="Tunnels are built in the underground view. Add subway stations on the surface above them." onClick={() => props.onPick('subway')}>
          <span>Subway tunnel</span><span class="muted">{locked(T.subway.unlockYear) ? `🔒 ${T.subway.unlockYear}` : `$${T.subway.cost}/tile · underground`}</span>
        </button>
      </div>
      <p class="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>Bridges are built automatically when you drag straight across water (they cost {T.bridgeMultiplier}× more). Stations are in the Transit menu.</p>
    </div>
  );
}

function CivicFlyout(props: { group: CivicGroup; onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const s = stats.value;
  const G = CIVIC_GROUPS[props.group];
  const pickCivic = (k: string) => { tool.value = { ...tool.value, civic: k }; props.onPick('civic'); };
  return (
    <div class="panel flyout" style={{ top: 0, width: 380 }}>
      <h4>{G.title}</h4>
      {props.group === 'water' && (
        <div class="preset-row">
          <button class={`btn small ${t.id === 'pipe' ? 'active' : ''}`} onClick={() => props.onPick('pipe')}>Water pipes (${BALANCE.transport.pipe.cost}/tile)</button>
        </div>
      )}
      <div class="plant-list">
        {G.kinds.map((k) => {
          const spec = BALANCE.civic[k];
          const lk = locked(spec.unlockYear);
          const extra = spec.needsWater ? ' · on the shore' : spec.needsRail ? ' · beside rail' : '';
          return (
            <button class={`btn small plant ${t.id === 'civic' && t.civic === k ? 'active' : ''}`} disabled={lk} title={spec.blurb} onClick={() => pickCivic(k)}>
              <span>{spec.name} <span class="muted">({spec.size}×{spec.size})</span></span>
              <span class="muted">{lk ? `🔒 ${spec.unlockYear}` : `$${spec.cost.toLocaleString()} · $${spec.upkeep.toLocaleString()}/yr${extra}`}</span>
            </button>
          );
        })}
      </div>
      <p class="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>{G.tip}</p>
      {s && props.group === 'water' && <p class="muted" style={{ fontSize: 11, margin: '4px 0 0' }}>Water: {s.city.waterDemand.toLocaleString()} used of {s.city.waterSupply.toLocaleString()}{s.city.dry ? ` · ${s.city.dry} buildings dry` : ''}</p>}
      {s && props.group === 'garbage' && <p class="muted" style={{ fontSize: 11, margin: '4px 0 0' }}>Garbage: {s.city.garbageMade.toLocaleString()} t/month, capacity {s.city.garbageCapacity.toLocaleString()} t{s.city.garbageBacklog ? ` · ${s.city.garbageBacklog.toLocaleString()} t piling up` : ''}</p>}
      {s && props.group === 'services' && <p class="muted" style={{ fontSize: 11, margin: '4px 0 0' }}>Crime {s.city.crime} · Health {s.city.health}% · Education {Math.round(s.city.education)}% · Jail {s.city.inmates}/{s.city.jailCapacity}</p>}
      {s && props.group === 'transit' && <p class="muted" style={{ fontSize: 11, margin: '4px 0 0' }}>Riders {s.city.transitRiders.toLocaleString()}/month · Traffic {Math.round((s.city.traffic / 128) * 100)}% · Seaport/freight {s.city.hasSeaport ? 'yes' : 'no'} · Airport {['none', 'regional', 'international'][s.city.airport]}</p>}
    </div>
  );
}

function DataFlyout() {
  const cur = dataMapSig.value;
  return (
    <div class="panel flyout" style={{ top: 'auto', bottom: 0, width: 300 }}>
      <h4>Data maps</h4>
      <div class="grid">
        <button class={`btn small ${!cur ? 'active' : ''}`} onClick={() => active?.showDataMap(null)}>Off</button>
        {DATA_MAPS.map((d) => <button class={`btn small ${cur === d.kind ? 'active' : ''}`} onClick={() => active?.showDataMap(d.kind)}>{d.label}</button>)}
      </div>
    </div>
  );
}

function DataLegend() {
  const kind = dataMapSig.value;
  if (!kind) return null;
  const info = DATA_MAPS.find((d) => d.kind === kind)!;
  const grad = info.ramp === 'bad' ? 'linear-gradient(90deg,#3caa50,#f0d23c,#e66e28,#be1e28)'
    : info.ramp === 'good' ? 'linear-gradient(90deg,#283c8c,#2878d2,#46c8e6)'
      : info.ramp === 'binary' ? 'linear-gradient(90deg,#e04040 50%,#3aa0ff 50%)'
        : 'linear-gradient(90deg,#5a3c8c,#3c82c8,#50be78,#f0dc50)';
  return (
    <div class="panel data-legend">
      <b>{info.label}</b>
      <div class="legend-bar" style={{ background: grad }} />
      <div class="legend-ends muted"><span>{info.low}</span><span>{info.high}</span></div>
      <button class="btn small" onClick={() => active?.showDataMap(null)}>Hide</button>
    </div>
  );
}

function BrushSize() {
  const t = tool.value;
  return (
    <label class="row" style={{ marginTop: 8 }}>
      <span style={{ minWidth: 70 }}>Brush</span>
      <input type="range" min={0} max={5} step={1} value={t.brush} onInput={(e) => { tool.value = { ...tool.value, brush: +e.currentTarget.value }; active?.previewDirtyMark(); }} />
      <span>{t.brush + 1}</span>
    </label>
  );
}

function ZoneFlyout(props: { onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const set = (kind: ZoneKind, density: 1 | 2 | 3) => {
    tool.value = { ...tool.value, zone: { kind, density } };
    props.onPick('zone');
  };
  const cost = BALANCE.costs.zone;
  return (
    <div class="panel flyout" style={{ top: 0, width: 330 }}>
      <h4>Zones <span class="muted" style={{ fontWeight: 'normal' }}>(drag a rectangle)</span></h4>
      {(['res', 'com', 'ind'] as ZoneKind[]).map((z) => (
        <div class="preset-row">
          {([1, 2, 3] as const).map((d) => (
            <button class={`btn small zone-${z} ${t.id === 'zone' && t.zone.kind === z && t.zone.density === d ? 'active' : ''}`} onClick={() => set(z, d)}
              title={`$${cost[d]} per tile`}>{describeKind(`${z}-${d}`)}</button>
          ))}
        </div>
      ))}
      <div class="preset-row"><button class={`btn small ${t.id === 'dezone' ? 'active' : ''}`} onClick={() => props.onPick('dezone')}>De-zone</button></div>
      <p class="muted" style={{ fontSize: 11, margin: 0 }}>Buildings need a road within 3 tiles and electricity. Watch the RCI bars to see what the city needs.</p>
    </div>
  );
}

function PowerFlyout(props: { onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const s = stats.value;
  const year = s?.year ?? 0;
  const sandbox = s?.difficulty === 'sandbox';
  const plants = Object.entries(BALANCE.power.plants) as [PlantKind, (typeof BALANCE.power.plants)[PlantKind]][];
  return (
    <div class="panel flyout" style={{ top: 0, width: 360 }}>
      <h4>Power</h4>
      <div class="preset-row">
        <button class={`btn small ${t.id === 'powerLine' ? 'active' : ''}`} onClick={() => props.onPick('powerLine')}>Power line (${BALANCE.costs.powerLine}/tile)</button>
      </div>
      <div class="plant-list">
        {plants.map(([k, p]) => {
          const locked = !sandbox && year < p.unlockYear;
          return (
            <button class={`btn small plant ${t.id === 'plant' && t.plant === k ? 'active' : ''}`} disabled={locked}
              title={locked ? `Available in ${p.unlockYear}` : `${p.output.toLocaleString()} MW · upkeep $${p.upkeep.toLocaleString()}/yr · pollution ${p.pollution ? 'yes' : 'none'} · lasts ${p.lifespan} yrs`}
              onClick={() => { tool.value = { ...tool.value, plant: k }; props.onPick('plant'); }}>
              <span>{p.name}</span>
              <span class="muted">{locked ? `🔒 ${p.unlockYear}` : `$${p.cost.toLocaleString()} · ${p.output.toLocaleString()} MW${p.pollution ? ' · dirty' : ''}`}</span>
            </button>
          );
        })}
      </div>
      {s && <p class="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>Grid: {s.city.powerDemand.toLocaleString()} MW used of {s.city.powerSupply.toLocaleString()} MW{s.city.unpowered ? ` · ${s.city.unpowered} buildings without power` : ''}</p>}
    </div>
  );
}

/** Reward buildings citizens have offered that aren't placed yet. */
function rewardsWaiting(): number {
  const s = stats.value;
  if (!s) return 0;
  return s.rewards.unlocked.filter((k) => !s.built.includes(k)).length;
}

const REWARD_GROUPS = [
  ['reward', 'Rewards', 'Gifts from grateful citizens, free to place. They arrive as the city grows and the mayor is liked.'],
  ['landmark', 'Landmarks', 'Famous-style wonders you can buy at any time. They lift nearby land value and approval.'],
  ['arcology', 'Arcologies', 'Self-contained mega-structures for tens of thousands of residents. They need power and water and fill up over a few years.'],
] as const;

function RewardsFlyout(props: { onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const s = stats.value;
  if (!s) return null;
  const ctx = { sandbox: s.difficulty === 'sandbox', unlocked: s.rewards.unlocked, built: s.built, year: s.year, population: s.population };
  const pickReward = (k: string) => { tool.value = { ...tool.value, reward: k }; props.onPick('reward'); };
  return (
    <div class="panel flyout tall-flyout" style={{ width: 470 }}>
      {REWARD_GROUPS.map(([group, title, tip]) => (
        <>
          <h4 style={{ marginTop: group === 'reward' ? 0 : 8 }}>{title}</h4>
          <div class="plant-list">
            {Object.entries(BALANCE.rewards).filter(([, r]) => r.group === group).map(([k, r]) => {
              const lock = rewardLock(ctx, k);
              const built = s.built.includes(k);
              const note = built ? '✔ built' : lock === 'Not offered yet.' ? `🔒 needs ${rewardNeeds(r)}` : lock ? `🔒 ${lock.replace(/\.$/, '')}`
                : r.cost ? `$${r.cost.toLocaleString()}${r.upkeep ? ` · $${r.upkeep.toLocaleString()}/yr` : ''}` : `free${r.upkeep ? ` · $${r.upkeep.toLocaleString()}/yr` : ''}`;
              const extra = r.group === 'arcology' ? ` Houses up to ${(r.residents ?? 0).toLocaleString()} people and ${(r.jobs ?? 0).toLocaleString()} jobs.` : '';
              return (
                <button class={`btn small plant ${t.id === 'reward' && t.reward === k ? 'active' : ''}`} disabled={!!lock} title={`${r.blurb}${extra}${r.needsWater ? ' Must touch water.' : ''}`} onClick={() => pickReward(k)}>
                  <span>{r.name} <span class="muted">({r.size}×{r.size})</span></span>
                  <span class="muted">{note}</span>
                </button>
              );
            })}
          </div>
          <p class="muted" style={{ fontSize: 11, margin: '4px 0 0' }}>{tip}</p>
        </>
      ))}
    </div>
  );
}

const DISASTER_LIST: [DisasterKind, string, string][] = [
  ['fire', '🔥 Fire', 'Click a building or trees to set them alight.'],
  ['flood', '🌊 Flood', 'Click near a river, lake or coast.'],
  ['tornado', '🌪 Tornado', 'Click where it should touch down.'],
  ['earthquake', '🌋 Earthquake', 'Click the epicenter.'],
  ['riot', '✊ Riot', 'Click where the crowd gathers.'],
  ['ufo', '🛸 UFO attack', 'Click where it arrives.'],
];

function EmergencyFlyout(props: { onPick: (id: ToolId) => void }) {
  const t = tool.value;
  const s = stats.value;
  if (!s) return null;
  const D = s.disasters;
  const out = (k: 'fire' | 'police') => D.units.filter((u) => u.kind === k).length;
  const pickUnit = (unit: 'fire' | 'police') => { tool.value = { ...tool.value, unit }; props.onPick('dispatch'); };
  const pickDisaster = (disaster: DisasterKind) => { tool.value = { ...tool.value, disaster }; props.onPick('disaster'); };
  const sandbox = s.difficulty === 'sandbox';
  return (
    <div class="panel flyout" style={{ top: 0, width: 380 }}>
      <h4>Emergency response</h4>
      {D.active.length > 0 ? (
        <div class="emergency-list">
          {D.active.map((d) => (
            <div class="emergency-row">
              <span>{DISASTER_LIST.find(([k]) => k === d.kind)?.[1] ?? d.kind}</span>
              <a class="find" onClick={() => active?.centerOn(d.x, d.y)}>Go to</a>
            </div>
          ))}
          {s.city.burning > 0 && <div class="muted" style={{ fontSize: 11 }}>{s.city.burning} tile{s.city.burning === 1 ? '' : 's'} burning</div>}
        </div>
      ) : <p class="muted" style={{ fontSize: 11, margin: '0 0 4px' }}>All quiet.{s.city.rubble ? ` ${s.city.rubble} tiles of rubble still need bulldozing.` : ''}</p>}
      <div class="plant-list">
        <button class={`btn small plant ${t.id === 'dispatch' && t.unit === 'fire' ? 'active' : ''}`} disabled={s.unitsAvailable.fire === 0}
          title="Click the map to send a fire engine there. It puts out fires within 2 tiles." onClick={() => pickUnit('fire')}>
          <span>🚒 Send fire engine</span><span class="muted">{s.unitsAvailable.fire ? `${out('fire')} of ${s.unitsAvailable.fire} out` : 'build a fire station'}</span>
        </button>
        <button class={`btn small plant ${t.id === 'dispatch' && t.unit === 'police' ? 'active' : ''}`} disabled={s.unitsAvailable.police === 0}
          title="Click the map to send a police car there. It can break up riots within 3 tiles." onClick={() => pickUnit('police')}>
          <span>🚓 Send police</span><span class="muted">{s.unitsAvailable.police ? `${out('police')} of ${s.unitsAvailable.police} out` : 'build a police station'}</span>
        </button>
        {D.units.length > 0 && <button class="btn small" onClick={() => active?.command({ type: 'recallUnits' })}>Recall all units</button>}
      </div>
      <h4 style={{ marginTop: 8 }}>Disasters</h4>
      <label class="check-row" title={sandbox ? 'Random disasters never strike in Sandbox; you can still start them below.' : 'Fires, floods, storms and stranger things now and then.'}>
        <input type="checkbox" disabled={sandbox} checked={s.randomDisasters && !sandbox} onChange={(e) => active?.command({ type: 'setDisasters', on: e.currentTarget.checked })} />
        Random disasters{sandbox ? ' (off in Sandbox)' : ''}
      </label>
      <div class="disaster-grid">
        {DISASTER_LIST.map(([k, label, how]) => (
          <div class="disaster-cell">
            <button class={`btn small ${t.id === 'disaster' && t.disaster === k ? 'active' : ''}`} title={`${how} Riots also break out on their own when approval is very low or crime is high.`} onClick={() => pickDisaster(k)}>{label}</button>
            <button class="btn small dice" title="Somewhere random" onClick={() => { active?.command({ type: 'disaster', kind: k }); flyout.value = null; }}>🎲</button>
          </div>
        ))}
      </div>
      <p class="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>Fire stations nearby put fires out; police stations calm riots. Destroyed buildings leave rubble: bulldoze it so the city can rebuild.</p>
    </div>
  );
}

const PLOP_SIZES: Record<string, number[]> = BALANCE.zones.sizes;

function PlopFlyout(props: { onPick: (close: boolean) => void }) {
  const t = tool.value;
  const set = (zone: ZoneKind, density: 1 | 2 | 3, size?: number) => {
    const sizes = PLOP_SIZES[`${zone}-${density}`];
    const sz = size && sizes.includes(size) ? size : sizes[0];
    tool.value = { ...tool.value, plop: { zone, density, size: sz } };
    props.onPick(size === undefined && sizes.length === 1);
  };
  const cur = `${t.plop.zone}-${t.plop.density}`;
  return (
    <div class="panel flyout" style={{ top: 0, width: 300 }}>
      <h4>Place any building (Sandbox)</h4>
      {(['res', 'com', 'ind'] as ZoneKind[]).map((z) => (
        <div class="preset-row">
          {([1, 2, 3] as const).map((d) => (
            <button class={`btn small ${cur === `${z}-${d}` && t.id === 'plop' ? 'active' : ''}`} onClick={() => set(z, d)}>{describeKind(`${z}-${d}`)}</button>
          ))}
        </div>
      ))}
      <div class="preset-row">
        <span class="muted" style={{ alignSelf: 'center' }}>Size:</span>
        {PLOP_SIZES[cur].map((sz) => (
          <button class={`btn small ${t.plop.size === sz ? 'active' : ''}`} onClick={() => set(t.plop.zone, t.plop.density, sz)}>{sz}×{sz}</button>
        ))}
      </div>
    </div>
  );
}

function TerraformBanner() {
  const s = stats.value;
  if (!s || s.phase !== 'terraform') return null;
  return (
    <div class="panel terraform-banner">
      <div><b>Terraforming</b> — shape the land for free with the Landscape tools, then found your city.</div>
      <button class="btn primary" onClick={() => active?.foundCity()}>Found {s.cityName}!</button>
    </div>
  );
}

/** Base scroll speed of the news ticker (pixels per second); it speeds up when messages queue. */
const TICKER_SPEED = 75;
/** If more than this many messages are waiting, the oldest are skipped (they stay in the log). */
const TICKER_MAX_QUEUE = 5;

function messageDate(m: UiMessage, startYear: number): string {
  const month = Math.floor(m.day / 30) % 12;
  return `${MONTH_NAMES[month].slice(0, 3)} ${startYear + Math.floor(m.day / 360)}`;
}

/**
 * News ticker: each message scrolls across once and then leaves. Hover pauses it;
 * click it to open the message log with everything that was said recently.
 */
function Ticker() {
  const all = messages.value;
  const s = stats.value;
  const [current, setCurrent] = useState<UiMessage | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const shownId = useRef(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const anim = useRef<Animation | null>(null);

  // Start the next waiting message when the ticker is free.
  useEffect(() => {
    if (current) return;
    let queue = all.filter((m) => m.id > shownId.current);
    if (!queue.length) return;
    if (queue.length > TICKER_MAX_QUEUE) queue = queue.slice(-TICKER_MAX_QUEUE);
    shownId.current = queue[0].id;
    setCurrent(queue[0]);
  }, [all, current]);

  // Scroll it from the right edge until it has fully left on the left.
  useLayoutEffect(() => {
    const box = boxRef.current, text = textRef.current;
    if (!current || !box || !text) return;
    const W = box.clientWidth, w = text.scrollWidth;
    const waiting = messages.value.filter((m) => m.id > shownId.current).length;
    const speed = TICKER_SPEED * (settings.value.tickerSpeed ?? 1) * (1 + Math.min(waiting, TICKER_MAX_QUEUE) * 0.25);
    const a = text.animate(
      [{ transform: `translateX(${W}px)` }, { transform: `translateX(${-w - 10}px)` }],
      { duration: ((W + w + 10) / speed) * 1000, easing: 'linear' },
    );
    anim.current = a;
    a.onfinish = () => setCurrent(null);
    return () => a.cancel();
  }, [current]);

  const startYear = s?.startYear ?? 0;
  const recent = all.slice().reverse();
  return (
    <>
      {logOpen && (
        <div class="panel message-log">
          <div class="title-row"><b>Messages</b><button class="btn small" onClick={() => setLogOpen(false)}>✕</button></div>
          {recent.length === 0 && <div class="muted">No messages yet.</div>}
          {recent.map((m) => (
            <div class={`log-item ${m.kind}`}>
              <span class="muted">{s?.phase === 'terraform' ? '' : messageDate(m, startYear)}</span>
              <span>{m.text}</span>
            </div>
          ))}
        </div>
      )}
      <div class="panel ticker" ref={boxRef} title="Click for the message log" onClick={() => setLogOpen(!logOpen)}
        onMouseEnter={() => anim.current?.pause()} onMouseLeave={() => { if (anim.current?.playState === 'paused') anim.current.play(); }}>
        {current
          ? <span class={`scroll item ${current.kind}`} ref={textRef} key={current.id}>{current.text}</span>
          : <span class="muted idle">{s && s.phase !== 'terraform' ? `${s.cityName} · ${MONTH_NAMES[s.month]} ${s.year}` : 'Welcome to SimBuilder.'} · click for messages ({all.length})</span>}
      </div>
    </>
  );
}

function CamControls() {
  return (
    <div class="panel cam-controls">
      <button class="btn tool" title="Rotate left (Q)" onClick={() => active?.rotate(-1)}><Icons.rotL /></button>
      <button class="btn tool" title="Rotate right (E)" onClick={() => active?.rotate(1)}><Icons.rotR /></button>
      <button class="btn tool" title="Zoom out (-)" onClick={() => active?.camera.zoomStep(-1)}><Icons.zoomOut /></button>
      <button class="btn tool" title="Zoom in (+)" onClick={() => active?.camera.zoomStep(1)}><Icons.zoomIn /></button>
    </div>
  );
}

function CursorInfo() {
  const c = cursorInfo.value;
  if (!c) return null;
  const flip = c.x > window.innerWidth - 260;
  return (
    <div class={`cursor-info ${c.bad ? 'bad' : ''}`}
      style={flip ? { right: window.innerWidth - c.x + 14, top: c.y + 14 } : { left: c.x + 18, top: c.y + 14 }}>{c.text}</div>
  );
}
