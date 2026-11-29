import { active } from '../../game/game';
import { type GlobalSettings, type Quality, saveSettings } from '../../game/settings';
import { dialog, settings, stats, toast } from '../state';

export function SettingsWindow() {
  const s = settings.value;
  const st = stats.value;
  const update = (patch: Partial<GlobalSettings>) => {
    const next = { ...s, ...patch };
    settings.value = next;
    saveSettings(next);
    if (patch.quality && active) toast('Graphics quality applies the next time a city is loaded.', 'info');
  };
  const close = () => (dialog.value = null);
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window" style={{ width: 'min(480px, 94vw)' }}>
        <div class="title"><span>Settings</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <h3>Graphics</h3>
          <label class="row"><span>Quality</span>
            <span class="seg">{(['low', 'medium', 'high'] as Quality[]).map((q) => (
              <button class={`btn small ${s.quality === q ? 'active' : ''}`} onClick={() => update({ quality: q })}>{q[0].toUpperCase() + q.slice(1)}</button>
            ))}</span>
          </label>
          <p class="muted" style={{ fontSize: 12, marginTop: 0 }}>Low uses half-resolution sprites (less memory, faster on big maps). High gives crisp detail at 200% zoom.</p>
          <label class="row"><span>Show FPS</span><input type="checkbox" checked={s.showFps} onChange={(e) => update({ showFps: e.currentTarget.checked })} /></label>
          <h3 style={{ marginTop: 14 }}>Controls</h3>
          <label class="row"><span>Edge scrolling</span><input type="checkbox" checked={s.edgeScroll} onChange={(e) => update({ edgeScroll: e.currentTarget.checked })} /></label>
          <label class="row"><span>Scroll speed</span>
            <input type="range" min={0.5} max={2.5} step={0.25} value={s.scrollSpeed} onInput={(e) => update({ scrollSpeed: +e.currentTarget.value })} />
            <span>{Math.round(s.scrollSpeed * 100)}%</span>
          </label>
          {st && (
            <>
              <h3 style={{ marginTop: 14 }}>This city</h3>
              <label class="row"><span>Autosave every</span>
                <select class="field" value={st.autosaveYears} onChange={(e) => active?.setAutosave(+e.currentTarget.value)}>
                  <option value={0}>Off</option>
                  <option value={1}>1 game year</option>
                  <option value={2}>2 game years</option>
                  <option value={5}>5 game years</option>
                  <option value={10}>10 game years</option>
                </select>
              </label>
            </>
          )}
          <div class="row-actions"><button class="btn" onClick={close}>Done</button></div>
        </div>
      </div>
    </div>
  );
}
