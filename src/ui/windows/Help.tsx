import { dialog } from '../state';

const KEYS: [string, string][] = [
  ['Left click and drag', 'Move the map (pan tool and click tools such as query or placing buildings; a plain click still uses the tool)'],
  ['Left drag with roads, zones, lines, bulldozer', 'Use the tool'],
  ['Right / middle drag', 'Move the map with any tool'],
  ['Arrows / WASD', 'Pan the map'],
  ['Mouse wheel, + / -', 'Zoom'],
  ['Q / E', 'Rotate the map'],
  ['R', 'Road tool (press again to cycle street, road, avenue, one-way, highway)'],
  ['Z', 'Zone tool (choose type in the Zones menu)'],
  ['P', 'Power line tool'],
  ['B', 'Bulldozer'],
  ['I', 'Query tool: click anything to see what it needs'],
  ['T', 'Plant trees'],
  ['U', 'Underground view (water pipes and subways)'],
  ['M', 'Data maps on/off'],
  ['G', 'Graphs'],
  ['C', 'City Hall: advisors, ordinances, petitions, deals'],
  ['★', 'Rewards, landmarks and arcologies (toolbar)'],
  ['Siren', 'Emergencies: fire engines, police, disasters (toolbar)'],
  ['[ / ]', 'Brush size (landscape tools)'],
  ['Esc', 'Back to pan tool'],
  ['Ctrl+Z', 'Undo last action (up to 10)'],
  ['Space', 'Pause / resume'],
  ['0 1 2 3 4', 'Pause, slow, medium, fast, cheetah'],
];

export function HelpWindow() {
  const close = () => (dialog.value = null);
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window" style={{ width: 'min(520px, 94vw)' }}>
        <div class="title"><span>Controls</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <div class="help-grid">
            {KEYS.map(([k, v]) => <><kbd>{k}</kbd><span>{v}</span></>)}
          </div>
          <p class="muted" style={{ fontSize: 12 }}>Getting started: build a road, zone residential and some industrial land beside it, then build a power plant and run a power line to the zones. Power passes through zones, buildings and power lines, and across a road when both sides are developed. Watch the RCI bars to see what the city needs, and use the query tool on anything that is not growing. Medium and dense zones need water (pumps plus pipes in the underground view). When you're unsure what to do next, open City Hall and ask the advisors.</p>
          <div class="row-actions"><button class="btn" onClick={close}>Close</button></div>
        </div>
      </div>
    </div>
  );
}
