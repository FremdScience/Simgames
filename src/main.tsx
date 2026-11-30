import { render } from 'preact';
import { effect } from '@preact/signals';
import { App } from './ui/App';
import { settings } from './ui/state';
import { audio } from './audio/audio';
import './ui/styles.css';

// Audio follows the settings; browsers need a click before any sound can play.
effect(() => {
  const s = settings.value;
  audio.configure({ music: s.music, musicVolume: s.musicVolume, sfx: s.sfx, sfxVolume: s.sfxVolume, ambient: s.ambient, muted: s.muted });
});
window.addEventListener('pointerdown', () => audio.unlock(), { capture: true });
window.addEventListener('keydown', () => audio.unlock(), { capture: true });
document.addEventListener('click', (e) => {
  if ((e.target as HTMLElement | null)?.closest?.('button.btn')) audio.sfx('click');
}, { capture: true });

render(<App />, document.getElementById('app')!);
