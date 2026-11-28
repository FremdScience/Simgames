import { useEffect, useState } from 'preact/hooks';
import { latestSlot, type SlotInfo } from '../../save/slots';
import { GAME_VERSION, PHASE } from '../../version';
import { launchFromBytes, launchFromSlot, pickFile } from '../host';
import { dialog, screen } from '../state';

export function MainMenu() {
  const [last, setLast] = useState<SlotInfo | null>(null);
  useEffect(() => {
    latestSlot().then(setLast).catch(() => setLast(null));
  }, []);
  return (
    <div class="screen">
      <Skyline />
      <div class="panel menu-card">
        <div class="logo">SimBuilder<small>CITY PLANNING SIMULATOR</small></div>
        <div class="menu-buttons">
          <button class="btn primary" onClick={() => (screen.value = 'newgame')}>New City</button>
          {last && (
            <button class="btn" onClick={() => launchFromSlot(last.id)}>
              Continue “{last.meta.cityName}” <span class="muted">({last.meta.year})</span>
            </button>
          )}
          <button class="btn" onClick={() => (dialog.value = 'load')}>Load City</button>
          <button class="btn" onClick={async () => { const b = await pickFile(); if (b) launchFromBytes(b); }}>Import .simbuilder File</button>
          <button class="btn" onClick={() => (dialog.value = 'gallery')}>Building Gallery</button>
          <button class="btn" onClick={() => (dialog.value = 'settings')}>Settings</button>
          <button class="btn" onClick={() => (dialog.value = 'help')}>Controls</button>
        </div>
        <p class="muted" style={{ marginTop: 18, fontSize: 12 }}>{PHASE} · v{GAME_VERSION} · all art is generated in code</p>
      </div>
    </div>
  );
}

/** Decorative procedural skyline silhouette for the menu background. */
function Skyline() {
  const bars: { x: number; w: number; h: number }[] = [];
  let x = 0, s = 7;
  while (x < 1600) {
    s = (s * 9301 + 49297) % 233280;
    const r = s / 233280;
    const w = 30 + r * 60;
    bars.push({ x, w, h: 40 + Math.pow(r, 2) * 140 + ((x / 1600) * 20) });
    x += w + 4;
  }
  return (
    <svg class="skyline" viewBox="0 0 1600 180" preserveAspectRatio="none">
      {bars.map((b) => <rect x={b.x} y={180 - b.h} width={b.w} height={b.h} fill="#7d93b8" />)}
    </svg>
  );
}
