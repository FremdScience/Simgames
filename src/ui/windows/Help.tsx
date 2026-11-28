import { dialog } from '../state';

const KEYS: [string, string][] = [
  ['Left drag', 'Use the current tool (pan tool: move the map)'],
  ['Right / middle drag', 'Pan the map'],
  ['Arrows / WASD', 'Pan the map'],
  ['Mouse wheel, + / -', 'Zoom'],
  ['Q / E', 'Rotate the map'],
  ['R', 'Road tool'],
  ['B', 'Bulldozer'],
  ['I', 'Query tool'],
  ['T', 'Plant trees'],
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
          <p class="muted" style={{ fontSize: 12 }}>Roads follow the drag as an L-shape and grade gentle slopes automatically. Terraforming is free before you found the city.</p>
          <div class="row-actions"><button class="btn" onClick={close}>Close</button></div>
        </div>
      </div>
    </div>
  );
}
