/**
 * Dynamic texture atlases: sprites generated at runtime are packed into large
 * pages so the GPU can batch thousands of them into few draw calls.
 */
import { BufferImageSource, Rectangle, Texture } from 'pixi.js';
import type { SpriteImage } from './foundry/scene';

const PAD = 2;

interface Page {
  source: BufferImageSource;
  data: Uint8Array;
  size: number;
  shelfY: number;
  shelfH: number;
  cursorX: number;
  dirty: boolean;
}

export interface AtlasEntry {
  texture: Texture;
  /** Pixel rect in the page. */
  x: number;
  y: number;
  w: number;
  h: number;
  ox: number;
  oy: number;
  res: number;
  source: BufferImageSource;
}

export class DynamicAtlas {
  private pages: Page[] = [];

  constructor(private pageSize = 2048, private mipmaps = true) {}

  private newPage(minSize: number): Page {
    const size = Math.max(this.pageSize, nextPow2(minSize));
    const data = new Uint8Array(size * size * 4);
    const source = new BufferImageSource({
      resource: data,
      width: size,
      height: size,
      alphaMode: 'premultiplied-alpha',
      autoGenerateMipmaps: this.mipmaps,
      scaleMode: 'linear',
    });
    const page: Page = { source, data, size, shelfY: 0, shelfH: 0, cursorX: 0, dirty: false };
    this.pages.push(page);
    return page;
  }

  private place(w: number, h: number): { page: Page; x: number; y: number } {
    const W = w + PAD * 2;
    const Hh = h + PAD * 2;
    let page = this.pages[this.pages.length - 1];
    if (!page || W > page.size || Hh > page.size) page = this.newPage(Math.max(W, Hh));
    if (page.cursorX + W > page.size) {
      page.shelfY += page.shelfH;
      page.shelfH = 0;
      page.cursorX = 0;
    }
    if (page.shelfY + Hh > page.size) {
      page = this.newPage(Math.max(W, Hh));
    }
    const x = page.cursorX + PAD;
    const y = page.shelfY + PAD;
    page.cursorX += W;
    page.shelfH = Math.max(page.shelfH, Hh);
    return { page, x, y };
  }

  add(img: SpriteImage): AtlasEntry {
    const { page, x, y } = this.place(img.w, img.h);
    blit(page.data, page.size, img.pixels, img.w, img.h, x, y);
    page.dirty = true;
    const texture = new Texture({ source: page.source, frame: new Rectangle(x, y, img.w, img.h) });
    return { texture, x, y, w: img.w, h: img.h, ox: img.ox, oy: img.oy, res: img.res, source: page.source };
  }

  /** Upload changed pages to the GPU (call once per frame). */
  flush(): void {
    for (const p of this.pages) {
      if (p.dirty) {
        p.dirty = false;
        p.source.update();
      }
    }
  }

  destroy(): void {
    for (const p of this.pages) p.source.destroy();
    this.pages = [];
  }
}

/**
 * Water atlas: every entry occupies the same rect in each animation frame's
 * buffer; animating just swaps which buffer the page shows.
 */
export class FrameAtlas {
  private frames: Uint8Array[];
  private source: BufferImageSource;
  private cursorX = 0;
  private shelfY = 0;
  private shelfH = 0;
  private dirty = false;
  private current = 0;

  constructor(private frameCount: number, private size = 1024) {
    this.frames = Array.from({ length: frameCount }, () => new Uint8Array(size * size * 4));
    this.source = new BufferImageSource({
      resource: this.frames[0], width: size, height: size, alphaMode: 'premultiplied-alpha', autoGenerateMipmaps: false, scaleMode: 'linear',
    });
  }

  add(imgs: SpriteImage[]): AtlasEntry | null {
    const img = imgs[0];
    const W = img.w + PAD * 2, Hh = img.h + PAD * 2;
    if (this.cursorX + W > this.size) { this.shelfY += this.shelfH; this.shelfH = 0; this.cursorX = 0; }
    if (this.shelfY + Hh > this.size) return null; // full (should not happen in practice)
    const x = this.cursorX + PAD, y = this.shelfY + PAD;
    this.cursorX += W;
    this.shelfH = Math.max(this.shelfH, Hh);
    for (let f = 0; f < this.frameCount; f++) blit(this.frames[f], this.size, imgs[f % imgs.length].pixels, img.w, img.h, x, y);
    this.dirty = true;
    const texture = new Texture({ source: this.source, frame: new Rectangle(x, y, img.w, img.h) });
    return { texture, x, y, w: img.w, h: img.h, ox: img.ox, oy: img.oy, res: img.res, source: this.source };
  }

  setFrame(f: number): void {
    const next = f % this.frameCount;
    if (next === this.current && !this.dirty) return;
    this.current = next;
    this.source.resource = this.frames[next];
    this.source.update();
    this.dirty = false;
  }

  flush(): void {
    if (this.dirty) { this.dirty = false; this.source.update(); }
  }

  destroy(): void {
    this.source.destroy();
  }
}

function blit(dst: Uint8Array, dstSize: number, src: Uint8ClampedArray, w: number, h: number, x: number, y: number): void {
  for (let j = 0; j < h; j++) {
    dst.set(src.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * dstSize + x) * 4);
  }
}

function nextPow2(v: number): number {
  let p = 1;
  while (p < v) p <<= 1;
  return p;
}
