/** Glue between UI actions and the game controller. */
import { decodeSaveFile } from '../save/format';
import { readSlot } from '../save/slots';
import { startGame, stopGame } from '../game/game';
import type { NewGameParams } from '../shared/types';
import { dialog, screen, toast } from './state';

let host: HTMLElement | null = null;

export function setGameHost(el: HTMLElement): void {
  host = el;
}

export async function launchNew(params: NewGameParams): Promise<void> {
  if (!host) return;
  dialog.value = null;
  try {
    await startGame(host, { type: 'new', params });
  } catch (err) {
    screen.value = 'menu';
    toast(`Could not start the game: ${err instanceof Error ? err.message : err}`, 'error', 8000);
  }
}

export async function launchFromBytes(bytes: Uint8Array): Promise<void> {
  if (!host) return;
  try {
    const save = await decodeSaveFile(bytes);
    dialog.value = null;
    await startGame(host, { type: 'load', save });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'error', 8000);
  }
}

export async function launchFromSlot(id: string): Promise<void> {
  const bytes = await readSlot(id);
  if (!bytes) { toast('That save slot is empty.', 'error'); return; }
  await launchFromBytes(bytes);
}

export function pickFile(): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.simbuilder,application/octet-stream,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) { resolve(null); return; }
      resolve(new Uint8Array(await f.arrayBuffer()));
    };
    input.click();
  });
}

export function quitToMenu(): void {
  stopGame();
  dialog.value = null;
  screen.value = 'menu';
}
