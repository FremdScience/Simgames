import type { SpeedName } from '../../config/balance';
import { active, describeKind, setTool } from '../../game/game';
import { MONTH_NAMES } from '../../sim/state';
import type { ZoneKind } from '../../shared/types';
import { Icons } from '../icons';
import { cursorInfo, dialog, flyout, fps, messages, settings, stats, tool, type ToolId, zoomLevel } from '../state';

export function Hud() {
  return (
    <div class="ui-layer">
      <TopBar />
      <Toolbar />
      <TerraformBanner />
      <Ticker />
      <CamControls />
      <CursorInfo />
      {settings.value.showFps && <div class="fps">{fps.value} fps · zoom {Math.round(zoomLevel.value * 100)}%</div>}
    </div>
  );
}

function money(v: number): string {
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString()}`;
}

function TopBar() {
  const s = stats.value;
  if (!s) return null;
  const sandbox = s.difficulty === 'sandbox';
  const speeds: [SpeedName, string][] = [['paused', '❚❚'], ['slow', '▶'], ['medium', '▶▶'], ['fast', '▶▶▶'], ['cheetah', '⚡']];
  return (
    <div class="panel topbar">
      <button class="btn small" title="Menu (save, load, settings)" onClick={() => (dialog.value = 'menu')}>☰ Menu</button>
      <div class="city">{s.cityName}</div>
      <div class="stat"><span class="k">Date</span><span class="v">{s.phase === 'terraform' ? 'Not founded' : `${MONTH_NAMES[s.month]} ${s.year}`}</span></div>
      <div class="stat"><span class="k">Funds</span><span class={`v ${s.funds < 0 ? 'neg' : ''}`}>{sandbox ? '∞' : money(s.funds)}</span></div>
      <div class="stat"><span class="k">Population</span><span class="v">{s.population.toLocaleString()}</span></div>
      <Goal />
      <div class="spacer" />
      <div class="seg speed">
        {speeds.map(([sp, label]) => (
          <button class={`btn ${s.speed === sp ? 'active' : ''}`} disabled={s.phase === 'terraform'} title={`${sp} (${speeds.findIndex((x) => x[0] === sp)})`}
            onClick={() => active?.setSpeed(sp)}>{label}</button>
        ))}
      </div>
      <button class="btn small" title="Save (slots or file)" onClick={() => (dialog.value = 'save')}>💾 Save</button>
    </div>
  );
}

function Goal() {
  const s = stats.value;
  if (!s || s.goal.type === 'none') return null;
  const g = s.goal;
  let label = '';
  let pct = 0;
  if (g.type === 'population') { label = `Reach ${g.target.toLocaleString()} citizens`; pct = s.population / g.target; }
  else if (g.type === 'treasury') { label = `Treasury of ${money(g.target)}`; pct = s.funds / g.target; }
  else if (g.type === 'approval') { label = `${g.target}% approval for 5 years`; pct = 0; }
  else if (g.type === 'landmark') { label = 'Build the landmark'; }
  pct = Math.max(0, Math.min(1, pct));
  const left = g.deadlineYear ? g.deadlineYear - s.year : null;
  return (
    <div class="stat goal" title="Your goal">
      <span class="k">Goal{left !== null && s.phase !== 'terraform' ? ` · ${left} yr${left === 1 ? '' : 's'} left` : g.deadlineYear ? ` · by ${g.deadlineYear}` : ''}</span>
      <span style={{ fontSize: 12 }}>{label}</span>
      <div class="bar"><div style={{ width: `${pct * 100}%` }} /></div>
    </div>
  );
}

interface ToolBtn { id: ToolId; icon: () => preact.JSX.Element; label: string; key?: string }

const LAND_TOOLS: ToolBtn[] = [
  { id: 'raise', icon: Icons.raise, label: 'Raise land' },
  { id: 'lower', icon: Icons.lower, label: 'Lower land' },
  { id: 'level', icon: Icons.level, label: 'Level land' },
  { id: 'water', icon: Icons.water, label: 'Add water' },
  { id: 'treesAdd', icon: Icons.trees, label: 'Plant trees', key: 'T' },
  { id: 'treesRemove', icon: Icons.bulldoze, label: 'Clear trees' },
];

function Toolbar() {
  const t = tool.value;
  const s = stats.value;
  const fly = flyout.value;
  const setFly = (v: null | 'land' | 'plop') => (flyout.value = v);
  const terraform = s?.phase === 'terraform';
  const isLand = LAND_TOOLS.some((x) => x.id === t.id);
  const pick = (id: ToolId) => { setTool(id); if (id !== 'plop' && !LAND_TOOLS.some((x) => x.id === id)) setFly(null); };
  return (
    <div class="panel toolbar">
      <button class={`btn tool ${t.id === 'pan' ? 'active' : ''}`} title="Pan / select (Esc)" onClick={() => pick('pan')}><Icons.pan /></button>
      <button class={`btn tool ${t.id === 'query' ? 'active' : ''}`} title="Query (I)" onClick={() => pick('query')}><Icons.query /><span class="key">I</span></button>
      <button class={`btn tool ${t.id === 'bulldoze' ? 'active' : ''}`} title="Bulldoze (B)" onClick={() => pick('bulldoze')}><Icons.bulldoze /><span class="key">B</span></button>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${isLand ? 'active' : ''}`} title="Landscape" onClick={() => setFly(fly === 'land' ? null : 'land')}><Icons.land /></button>
        {fly === 'land' && (
          <div class="panel flyout" style={{ top: 0 }}>
            <h4>Landscape {terraform ? '(free before founding)' : ''}</h4>
            <div class="grid">
              {LAND_TOOLS.map((b) => (
                <button class={`btn small ${t.id === b.id ? 'active' : ''}`} onClick={() => { pick(b.id); }}>{b.label}</button>
              ))}
            </div>
            <BrushSize />
          </div>
        )}
      </div>
      <button class={`btn tool ${t.id === 'road' ? 'active' : ''}`} title={terraform ? 'Roads (found the city first)' : 'Road (R)'} disabled={terraform} onClick={() => pick('road')}><Icons.road /><span class="key">R</span></button>
      <div style={{ position: 'relative' }}>
        <button class={`btn tool ${t.id === 'plop' ? 'active' : ''}`} title={terraform ? 'Buildings (found the city first)' : 'Preview buildings'} disabled={terraform}
          onClick={() => setFly(fly === 'plop' ? null : 'plop')}><Icons.plop /></button>
        {fly === 'plop' && <PlopFlyout onPick={(close) => { pick('plop'); if (close) setFly(null); }} />}
      </div>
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

const PLOP_SIZES: Record<string, number[]> = {
  'res-1': [1], 'res-2': [1, 2], 'res-3': [2, 3],
  'com-1': [1], 'com-2': [2], 'com-3': [2, 3, 4],
  'ind-1': [1, 2], 'ind-2': [2, 3], 'ind-3': [3, 4],
};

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
      <h4>Preview buildings (Phase 1A)</h4>
      <p class="muted" style={{ fontSize: 11, margin: '0 0 6px' }}>Zoning and growth arrive in Phase 1B. Until then you can place sample buildings to see the art.</p>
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
