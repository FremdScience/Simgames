/** Caches generated sprites (per key and resolution) and fetches missing ones from the foundry pool. */
import { Rectangle, Texture } from 'pixi.js';
import { type AtlasEntry, DynamicAtlas, FrameAtlas } from './atlas';
import { WATER_FRAMES } from './foundry/ground';
import { FoundryPool } from './foundryPool';

export class SpriteStore {
  private entries = new Map<string, AtlasEntry>();
  private waiting = new Map<string, Array<(e: AtlasEntry) => void>>();
  private objAtlas = new DynamicAtlas(2048, true);
  private groundAtlases = new Map<number, DynamicAtlas>();
  private waterAtlases = new Map<number, FrameAtlas>();
  private strips = new Map<string, Texture[]>();
  readonly pool: FoundryPool;

  constructor(public objRes: number) {
    this.pool = new FoundryPool();
  }

  private atlasFor(key: string, res: number): DynamicAtlas {
    if (key.startsWith('t|') || key.startsWith('r|') || key.startsWith('z|')) {
      let a = this.groundAtlases.get(res);
      if (!a) { a = new DynamicAtlas(1024, false); this.groundAtlases.set(res, a); }
      return a;
    }
    return this.objAtlas;
  }

  get(key: string, res: number): AtlasEntry | undefined {
    return this.entries.get(`${key}@${res}`);
  }

  /** Return the entry if ready; otherwise request it and call onReady when it arrives. */
  request(key: string, res: number, onReady?: (e: AtlasEntry) => void, priority = 0): AtlasEntry | undefined {
    const id = `${key}@${res}`;
    const e = this.entries.get(id);
    if (e) return e;
    let list = this.waiting.get(id);
    if (list) {
      if (onReady) list.push(onReady);
      return undefined;
    }
    list = onReady ? [onReady] : [];
    this.waiting.set(id, list);
    this.pool.request(key, res, priority).then((imgs) => {
      let entry: AtlasEntry | null;
      if (key.startsWith('w|')) {
        let wa = this.waterAtlases.get(res);
        if (!wa) { wa = new FrameAtlas(WATER_FRAMES, res >= 2 ? 2048 : 1024); this.waterAtlases.set(res, wa); }
        entry = wa.add(imgs);
      } else {
        entry = this.atlasFor(key, res).add(imgs[0]);
      }
      if (!entry) return;
      this.entries.set(id, entry);
      const cbs = this.waiting.get(id) ?? [];
      this.waiting.delete(id);
      for (const cb of cbs) cb(entry);
    }).catch((err) => {
      console.error('Sprite generation failed', key, err);
      this.waiting.delete(id);
    });
    return undefined;
  }

  /** Vertical strips of a multi-tile building sprite, 32 world px wide each. */
  stripsFor(id: string, e: AtlasEntry, count: number): Texture[] {
    let s = this.strips.get(id);
    if (s) return s;
    const sw = 32 * e.res;
    s = [];
    for (let j = 0; j < count; j++) {
      s.push(new Texture({ source: e.source, frame: new Rectangle(e.x + j * sw, e.y, Math.min(sw, e.w - j * sw), e.h) }));
    }
    this.strips.set(id, s);
    return s;
  }

  get pendingCount(): number {
    return this.waiting.size;
  }

  private lastFlush = 0;

  flush(waterFrame: number): void {
    // Re-uploading an atlas page is costly; batch new sprites into at most ~8 uploads per second.
    const now = performance.now();
    if (now - this.lastFlush > 120 || this.waiting.size === 0) {
      this.lastFlush = now;
      this.objAtlas.flush();
      for (const a of this.groundAtlases.values()) a.flush();
    }
    for (const w of this.waterAtlases.values()) { w.flush(); w.setFrame(waterFrame); }
  }

  destroy(): void {
    this.pool.destroy();
    this.objAtlas.destroy();
    for (const a of this.groundAtlases.values()) a.destroy();
    for (const w of this.waterAtlases.values()) w.destroy();
  }
}
