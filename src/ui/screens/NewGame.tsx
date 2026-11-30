import { useEffect, useRef, useState } from 'preact/hooks';
import { BALANCE, type Difficulty, type MapSizeName } from '../../config/balance';
import { generateTerrain } from '../../sim/terrain/generate';
import { blankLayers } from '../../shared/terrain';
import { renderMinimap } from '../../render/thumbnail';
import type { GoalConfig, GoalType, NewGameParams, TerrainParams } from '../../shared/types';
import { launchNew } from '../host';
import { screen } from '../state';

const POP_PRESETS = [10_000, 50_000, 100_000, 250_000];
const CASH_PRESETS = [250_000, 1_000_000, 5_000_000];
/** Reward buildings and arcologies that make a good long-term goal. */
const GOAL_LANDMARKS = ['science-center', 'city-hall', 'opera-house', 'arco-terrace', 'arco-forest', 'arco-spire', 'arco-orbital'];
const APPROVAL_PRESETS = [60, 70, 80];

const CITY_NAMES = ['Maple Hollow', 'Port Avalon', 'Riverbend', 'Cedar Falls', 'New Brighton', 'Stonebridge', 'Harbor Point', 'Ashford', 'Lakeview', 'Fairhaven', 'Copper Ridge', 'Willowmere'];

export function NewGame() {
  const [cityName, setCityName] = useState(() => CITY_NAMES[Math.floor(Math.random() * CITY_NAMES.length)]);
  const [mayorName, setMayorName] = useState('Mayor');
  const [mode, setMode] = useState<'generated' | 'flat'>('generated');
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1_000_000));
  const [hills, setHills] = useState(0.5);
  const [water, setWater] = useState(0.35);
  const [trees, setTrees] = useState(0.5);
  const [size, setSize] = useState<MapSizeName>('medium');
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [startYear, setStartYear] = useState(1950);
  const [goalType, setGoalType] = useState<GoalType>('population');
  const [goalTarget, setGoalTarget] = useState(50_000);
  const [landmark, setLandmark] = useState('city-hall');
  const [deadlineOn, setDeadlineOn] = useState(false);
  const [deadline, setDeadline] = useState(2050);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Live terrain preview (debounced).
  useEffect(() => {
    const id = setTimeout(() => {
      const n = 128;
      const terrain: TerrainParams = { mode, seed, hills, water, trees };
      const t = generateTerrain(n, terrain);
      const cv = renderMinimap({ n, waterLevel: BALANCE.map.waterLevel, heights: t.heights, trees: t.trees, ...blankLayers(n) }, 180);
      const ctx = canvasRef.current?.getContext('2d');
      if (ctx) ctx.drawImage(cv, 0, 0);
    }, 120);
    return () => clearTimeout(id);
  }, [mode, seed, hills, water, trees]);

  useEffect(() => {
    if (deadline <= startYear) setDeadline(startYear + 50);
  }, [startYear]);

  const setGoal = (t: GoalType) => {
    setGoalType(t);
    if (t === 'population') setGoalTarget(50_000);
    if (t === 'treasury') setGoalTarget(1_000_000);
    if (t === 'approval') setGoalTarget(70);
  };

  const start = () => {
    const floor = goalType === 'treasury' ? BALANCE.difficulty[difficulty].startFunds + BALANCE.goals.treasuryMinAboveStart : 0;
    const goal: GoalConfig = difficulty === 'sandbox'
      ? { type: 'none', target: 0 }
      : goalType === 'landmark'
        ? { type: 'landmark', target: 0, landmark, deadlineYear: deadlineOn ? deadline : null }
        : { type: goalType, target: Math.max(floor, goalTarget), deadlineYear: deadlineOn ? deadline : null };
    const params: NewGameParams = {
      cityName, mayorName, difficulty, size: BALANCE.map.sizes[size],
      terrain: { mode, seed, hills, water, trees }, startYear, goal,
    };
    launchNew(params);
  };

  const sandbox = difficulty === 'sandbox';
  const minCash = BALANCE.difficulty[difficulty].startFunds + BALANCE.goals.treasuryMinAboveStart;
  const fmt = (v: number) => (v >= 1_000_000 ? `${v / 1_000_000}M` : `${v / 1000}k`);

  return (
    <div class="screen">
      <div class="panel newgame">
        <h2>Found a New City</h2>
        <div class="ng-grid">
          <fieldset>
            <legend>City</legend>
            <label class="row"><span>City name</span><input class="field" value={cityName} maxLength={32} onInput={(e) => setCityName(e.currentTarget.value)} /></label>
            <label class="row"><span>Mayor name</span><input class="field" value={mayorName} maxLength={32} onInput={(e) => setMayorName(e.currentTarget.value)} /></label>
            <label class="row"><span>Starting year</span>
              <span class="seg">{BALANCE.time.startYears.map((y) => <button class={`btn small ${startYear === y ? 'active' : ''}`} onClick={() => setStartYear(y)}>{y}</button>)}</span>
            </label>
            <label class="row"><span>Difficulty</span>
              <span class="seg">{(['easy', 'medium', 'hard', 'sandbox'] as Difficulty[]).map((d) => (
                <button class={`btn small ${difficulty === d ? 'active' : ''}`} onClick={() => setDifficulty(d)}>{d[0].toUpperCase() + d.slice(1)}</button>
              ))}</span>
            </label>
            <p class="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
              {sandbox ? 'Sandbox: unlimited money, no goal, nothing to lose.' : `Starting funds: $${BALANCE.difficulty[difficulty].startFunds.toLocaleString()}`}
            </p>
          </fieldset>

          <fieldset>
            <legend>Map</legend>
            <div class="preview-wrap">
              <canvas ref={canvasRef} width={180} height={180} />
              <div style={{ flex: 1 }}>
                <label class="row"><span>Terrain</span>
                  <span class="seg">
                    <button class={`btn small ${mode === 'generated' ? 'active' : ''}`} onClick={() => setMode('generated')}>Generated</button>
                    <button class={`btn small ${mode === 'flat' ? 'active' : ''}`} onClick={() => setMode('flat')}>Blank flat</button>
                  </span>
                </label>
                <label class="row"><span>Size</span>
                  <span class="seg">{(['small', 'medium', 'large'] as MapSizeName[]).map((s) => (
                    <button class={`btn small ${size === s ? 'active' : ''}`} onClick={() => setSize(s)}>{BALANCE.map.sizes[s]}²</button>
                  ))}</span>
                </label>
                {mode === 'generated' && (
                  <>
                    <label class="row"><span>Hills</span><input type="range" min={0} max={1} step={0.05} value={hills} onInput={(e) => setHills(+e.currentTarget.value)} /></label>
                    <label class="row"><span>Water</span><input type="range" min={0} max={1} step={0.05} value={water} onInput={(e) => setWater(+e.currentTarget.value)} /></label>
                    <label class="row"><span>Trees</span><input type="range" min={0} max={1} step={0.05} value={trees} onInput={(e) => setTrees(+e.currentTarget.value)} /></label>
                    <label class="row"><span>Seed</span>
                      <input class="field" style={{ width: 100 }} value={seed} onInput={(e) => setSeed(Math.abs(parseInt(e.currentTarget.value, 10) || 0))} />
                      <button class="btn small" onClick={() => setSeed(Math.floor(Math.random() * 1_000_000))}>Random</button>
                    </label>
                  </>
                )}
              </div>
            </div>
          </fieldset>

          <fieldset style={{ gridColumn: '1 / -1', opacity: sandbox ? 0.5 : 1 }} disabled={sandbox}>
            <legend>Goal {sandbox && '(none in Sandbox)'}</legend>
            <div class="preset-row">
              <button class={`btn small ${goalType === 'population' ? 'active' : ''}`} onClick={() => setGoal('population')}>Population</button>
              <button class={`btn small ${goalType === 'treasury' ? 'active' : ''}`} onClick={() => setGoal('treasury')}>Treasury</button>
              <button class={`btn small ${goalType === 'approval' ? 'active' : ''}`} onClick={() => setGoal('approval')}>Approval</button>
              <button class={`btn small ${goalType === 'landmark' ? 'active' : ''}`} onClick={() => setGoal('landmark')}>Landmark</button>
            </div>
            {goalType === 'population' && (
              <div class="preset-row">
                {POP_PRESETS.map((p) => <button class={`btn small ${goalTarget === p ? 'active' : ''}`} onClick={() => setGoalTarget(p)}>{fmt(p)} citizens</button>)}
                <input class="field" style={{ width: 110 }} type="number" min={1000} step={1000} value={goalTarget} onInput={(e) => setGoalTarget(Math.max(1000, +e.currentTarget.value))} />
              </div>
            )}
            {goalType === 'treasury' && (
              <div class="preset-row">
                {CASH_PRESETS.filter((p) => p >= minCash).map((p) => <button class={`btn small ${goalTarget === p ? 'active' : ''}`} onClick={() => setGoalTarget(p)}>${fmt(p)}</button>)}
                <input class="field" style={{ width: 120 }} type="number" min={minCash} step={10000} value={goalTarget} onInput={(e) => setGoalTarget(Math.max(minCash, +e.currentTarget.value))} />
                <span class="muted" style={{ alignSelf: 'center', fontSize: 11 }}>needs {BALANCE.goals.treasuryMinPopulation.toLocaleString()}+ residents</span>
              </div>
            )}
            {goalType === 'landmark' && (
              <div class="preset-row">
                {GOAL_LANDMARKS.map((k) => {
                  const r = BALANCE.rewards[k];
                  const late = !!r.unlockYear && deadlineOn && deadline <= r.unlockYear;
                  return (
                    <button class={`btn small ${landmark === k ? 'active' : ''}`} disabled={late}
                      title={`${r.blurb} ${r.group === 'arcology' ? `Can be built from ${r.unlockYear} with ${(r.minPop ?? 0).toLocaleString()} residents.` : `Offered at ${(r.minPop ?? 0).toLocaleString()} residents${r.minEducation ? ` and ${r.minEducation}% education` : ''}.`}`}
                      onClick={() => setLandmark(k)}>{r.name}{r.unlockYear ? ` (${r.unlockYear}+)` : ''}</button>
                  );
                })}
              </div>
            )}
            {goalType === 'approval' && (
              <div class="preset-row">
                {APPROVAL_PRESETS.map((p) => <button class={`btn small ${goalTarget === p ? 'active' : ''}`} onClick={() => setGoalTarget(p)}>{p}% for 5 years</button>)}
              </div>
            )}
            <label class="row">
              <input type="checkbox" checked={deadlineOn} onChange={(e) => setDeadlineOn(e.currentTarget.checked)} />
              <span style={{ minWidth: 0 }}>Time limit: reach it before</span>
              <input class="field" style={{ width: 90 }} type="number" min={startYear + 5} value={deadline} disabled={!deadlineOn} onInput={(e) => setDeadline(Math.max(startYear + 5, +e.currentTarget.value))} />
            </label>
            <p class="muted" style={{ fontSize: 12, margin: 0 }}>
              To win, reach the target and then keep the city healthy for {BALANCE.goals.healthyMonths} months in a row: income must cover
              running costs, no blackouts, and approval of at least {BALANCE.goals.minApproval}%. Treasury goals count cash minus loans.
              {goalType === 'approval' && ` Approval goals need at least ${BALANCE.goals.approvalMinPopulation.toLocaleString()} residents.`}
              {goalType === 'landmark' && ' Landmark goals are reached once the building stands: grow the city until citizens offer it (or until the technology arrives), then place it.'}
              {' '}You lose if you stay bankrupt with every loan taken for a year, or approval stays under {BALANCE.lose.ousterApproval}% for two years.
            </p>
          </fieldset>
        </div>
        <div class="ng-actions">
          <button class="btn" onClick={() => (screen.value = 'menu')}>Back</button>
          <button class="btn primary" onClick={start}>Start Terraforming →</button>
        </div>
      </div>
    </div>
  );
}
