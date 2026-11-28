import { quitToMenu } from '../host';
import { dialog } from '../state';

export function GameMenu() {
  const close = () => (dialog.value = null);
  return (
    <div class="modal-back" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div class="panel window" style={{ width: 'min(320px, 92vw)' }}>
        <div class="title"><span>Menu</span><button class="btn small" onClick={close}>✕</button></div>
        <div class="body">
          <div class="menu-buttons" style={{ marginTop: 0 }}>
            <button class="btn" onClick={() => (dialog.value = 'save')}>Save City</button>
            <button class="btn" onClick={() => (dialog.value = 'load')}>Load City</button>
            <button class="btn" onClick={() => (dialog.value = 'settings')}>Settings</button>
            <button class="btn" onClick={() => (dialog.value = 'help')}>Controls</button>
            <button class="btn danger" onClick={() => { if (confirm('Quit to the main menu? Unsaved progress will be lost.')) quitToMenu(); }}>Quit to Main Menu</button>
            <button class="btn primary" onClick={close}>Resume</button>
          </div>
        </div>
      </div>
    </div>
  );
}
