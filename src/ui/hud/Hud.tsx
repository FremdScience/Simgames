import type { PlantKind, SpeedName } from '../../config/balance';
import { BALANCE } from '../../config/balance';
import { active, describeKind, setTool } from '../../game/game';
import { MONTH_NAMES } from '../../sim/state';
import type { ZoneKind } from '../../shared/types';
import { Icons } from '../icons';
import { cursorInfo, dialog, flyout, fps, messages, queryInfo, settings, stats, tool, type ToolId, zoomLevel } from '../state';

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
  const net = r.resTax + r.comTax + r.indTax - r.roads - r.power - r.loans;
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
      <div class="stat" title="Mayor approval rating">
        <span class="k">Approval</span>
        <span class={`v ${ap < 25 ? 'neg' : ''}`} style={{ color: ap >= 60 ? 'var(--good)' : undefined }}>{ap}%</span>
      </div>
      <Rci />
      <div class="spacer" />
      <button class="btn small" title="Budget, taxes and loans" disabled={s.phase === 'terraform'} onClick={() => (dialog.value = 'budget')}>$ Budget</button>
      <div class="seg speed">
        {speeds.map(([sp, label], i) => (
          <button class={`btn ${s.speed === sp ? 'active' : ''}`} disabled={s.phase !== 'running'} title={`${sp} (${i})`}
            onClick={() => active?.setSpeed(sp)}>{label}</button>
        ))}
      </div>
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
  else label = 'Build the landmark';
  const left = g.deadlineYear ? g.deadlineYear - s.year : null;
  const pct = h ? Math.round(h.progress * 100) : 0;
  const check = (ok: boolean, text: string) => <div class={`check ${ok ? 'ok' : ''}`}>{ok ? '✔' : '✘'} {text}</div>;
  return (
    <div class="panel goal-panel">
      <div class="goal-title">Goal{left !== null ? ` · ${left} year${left === 1 ? '' : 's'} left` : ''}</div>
      <div style={{ fontSize: 12 }}>{label}</div>
      <div class="bar"><div style={{ width: `${pct}%` }} /></div>
      {h && (
        <div class="checks">
          {g.type !== 'approval' && check(h.target, g.type === 'treasury' ? `Target reached (${pct}%) with ${BALANCE.goals.treasuryMinPopulation.toLocaleString()}+ residents` : `Target reached (${pct}%)`)}
          {check(h.income, 'Income covers running costs')}
          {check(h.power, 'No blackouts')}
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
      <button class={`btn tool ${t.id === 'road' ? 'active' : ''}`} title={terraform ? 'Roads (found the city first)' : 'Road (R)'} disabled={terraform} onClick={() => pick('road')}><Icons.road /><span class="key">R</span></button>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'zone' || t.id === 'dezone' ? 'active' : ''}`} title={terraform ? 'Zones (found the city first)' : 'Zones (Z)'} disabled={terraform} onClick={() => setFly('zone')}><Icons.zone /><span class="key">Z</span></button>
        {fly === 'zone' && <ZoneFlyout onPick={(id) => pick(id)} />}
      </div>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'powerLine' || t.id === 'plant' ? 'active' : ''}`} title={terraform ? 'Power (found the city first)' : 'Power (P = power line)'} disabled={terraform} onClick={() => setFly('power')}><Icons.power /><span class="key">P</span></button>
        {fly === 'power' && <PowerFlyout onPick={(id) => pick(id)} />}
      </div>
      {sandbox && (
        <div style={{ position: 'relative' }}>
          <button class={`btn tool ${t.id === 'plop' ? 'active' : ''}`} title="Place any building (Sandbox)" disabled={terraform} onClick={() => setFly('plop')}><Icons.plop /></button>
          {fly === 'plop' && <PlopFlyout onPick={(close) => { pick('plop', !close); }} />}
        </div>
      )}
      <div class="sep" />
      <button class="btn tool" title="Undo (Ctrl+Z)" disabled={!s?.canUndo} onClick={() => active?.undo()}><Icons.undo /></button>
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

function Ticker() {
  const m = messages.value.slice(-4).reverse();
  return (
    <div class="panel ticker">
      {m.length === 0 ? <span class="muted">Welcome to SimBuilder.</span> : m.map((x) => <span class={`item ${x.kind}`}>{x.text}</span>)}
    </div>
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
