/**
 * In-browser save slots in IndexedDB: 10 manual slots + rotating autosaves.
 * Each record stores the compressed .simbuilder bytes plus metadata and a thumbnail.
 */
import { BALANCE } from '../config/balance';
import type { SaveMeta } from './serialize';

const DB_NAME = 'simbuilder';
const STORE = 'slots';

export interface SlotInfo {
  id: string;
  name: string;
  meta: SaveMeta;
  thumbnail: string;
  savedAt: string;
  auto: boolean;
}

interface SlotRecord extends SlotInfo {
  data: Uint8Array;
}

export const MANUAL_SLOTS = Array.from({ length: BALANCE.save.slotCount }, (_, i) => `slot-${i + 1}`);
export const AUTO_SLOTS = Array.from({ length: BALANCE.save.autosaveSlots }, (_, i) => `auto-${i + 1}`);

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Could not open browser storage.'));
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Browser storage error.'));
  }));
}

export async function listSlots(): Promise<SlotInfo[]> {
  const all = await tx<SlotRecord[]>('readonly', (s) => s.getAll() as IDBRequest<SlotRecord[]>);
  return all.map(({ data: _data, ...info }) => info);
}

export async function writeSlot(id: string, name: string, data: Uint8Array, meta: SaveMeta, thumbnail: string): Promise<void> {
  const rec: SlotRecord = { id, name, data, meta, thumbnail, savedAt: new Date().toISOString(), auto: id.startsWith('auto-') };
  await tx('readwrite', (s) => s.put(rec));
}

export async function readSlot(id: string): Promise<Uint8Array | null> {
  const rec = await tx<SlotRecord | undefined>('readonly', (s) => s.get(id) as IDBRequest<SlotRecord | undefined>);
  return rec ? rec.data : null;
}

export async function deleteSlot(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

/** The autosave slot to write next: an empty one, else the oldest. */
export async function nextAutosaveSlot(): Promise<string> {
  const slots = await listSlots();
  let best = AUTO_SLOTS[0];
  let bestTime = Infinity;
  for (const id of AUTO_SLOTS) {
    const s = slots.find((x) => x.id === id);
    if (!s) return id;
    const t = Date.parse(s.savedAt);
    if (t < bestTime) { bestTime = t; best = id; }
  }
  return best;
}

/** Most recent save of any kind (for "Load last save"). */
export async function latestSlot(): Promise<SlotInfo | null> {
  const slots = await listSlots();
  slots.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  return slots[0] ?? null;
}
