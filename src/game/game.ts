/**
 * Game controller: owns the Pixi app, the simulation client, the world renderer,
 * input handling, tools and saving. The Preact UI talks to the active Game.
 */
import { Application, Graphics } from 'pixi.js';
import { BALANCE, type RoadKind, type SpeedName } from '../config/balance';
import { civicNeedsPower } from '../sim/services';
import { audio } from '../audio/audio';
import type { SfxName } from '../audio/sfx';
import type { Building } from '../shared/types';
import type { Command, DataMapKind, HudStats, WorldInit } from '../shared/protocol';
import { cornerToView, isoX, isoY, tileToView } from '../shared/geom';
import {
  planBuilding, planBulldoze, planCivic, planDezone, planOnRamp, planPlant, planPowerLine, planRail, planRoad, planUnderground, planZone,
} from '../shared/plans';
import { cornerIndex, isWaterTile, tileCorners } from '../shared/terrain';
import type { NewGameParams, Rotation } from '../shared/types';
import { Camera } from '../render/camera';
import { CityView } from '../render/cityView';
import { type Pick, pickTile } from '../render/picking';
import { SpriteStore } from '../render/spriteStore';
import { renderMinimap } from '../render/thumbnail';
import { WorldRenderer } from '../render/world';
import { Vehicles } from '../render/vehicles';
import { DisasterFx } from '../render/disasterFx';
import { encodeSaveFile, saveFileName } from '../save/format';
import type { SaveFile } from '../save/serialize';
import { nextAutosaveSlot, writeSlot } from '../save/slots';
import {
  cursorInfo, dataMapSig, dialog, endScreen, pushMessages, flyout, fps, loadingText, messages, queryInfo, rotationSig, screen, settings, stats, toast, tool,
  undergroundSig, zoomLevel,
} from '../ui/state';
import { qualityRes } from './settings';
import { SimClient } from './simClient';

export type StartSpec = { type: 'new'; params: NewGameParams } | { type: 'load'; save: SaveFile };

type Drag =
  | { kind: 'pan'; sx: number; sy: number }
  /** Left press with a click tool: becomes a pan if the mouse moves, otherwise a click on release. */
  | { kind: 'click'; sx: number; sy: number; p: Pick }
  | { kind: 'road' | 'bulldoze' | 'zone' | 'dezone' | 'powerLine' | 'rail' | 'pipe' | 'subway'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'brush'; stroke: number; level: number; last: number };

const BRUSH_REPEAT_MS = 130;
/** How far (screen px) the mouse must move before a click turns into dragging the map. */
const DRAG_SLOP = 6;
/** Tools that act on a single click: left-dragging with them moves the map instead. */
const CLICK_TOOLS = new Set(['query', 'civic', 'business', 'reward', 'disaster', 'dispatch', 'onramp', 'plant', 'plop']);
const STAGES = BALANCE.zones.constructionStages;

/** Finished buildings that should have power but don't. */
function lacksPower(b: Building): boolean {
  if (b.powered || b.plant || b.abandoned || b.stage < STAGES) return false;
  if (b.zone === 'civic') {
    const spec = BALANCE.civic[b.kind];
    return !!spec && civicNeedsPower(spec);
  }
  return true;
}

/** Finished medium/dense buildings without water. */
function lacksWater(b: Building): boolean {
  return b.water === false && b.density >= 2 && b.zone !== 'civic' && !b.abandoned && b.stage >= STAGES;
}

export class Game {
  app = new Application();
  camera = new Camera();
  view: CityView | null = null;
  world: WorldRenderer | null = null;
  vehicles: Vehicles | null = null;
  fx: DisasterFx | null = null;
  /** Camera shake (earthquakes): until when, in elapsed ms. */
  private shakeUntil = 0;
  store: SpriteStore;
  sim: SimClient;
  private overlay = new Graphics();
  private drag: Drag | null = null;
  private keys = new Set<string>();
  private hover: Pick | null = null;
  private mouse = { x: 0, y: 0, inside: false };
  private strokeCounter = 1;
  private elapsed = 0;
  private frames = 0;
  private fpsTimer = 0;
  private destroyed = false;
  private lastStats: HudStats | null = null;
  private previewDirty = true;
  private cleanup: (() => void)[] = [];

  private constructor(private host: HTMLElement) {
    const q = qualityRes(settings.value.quality);
    this.store = new SpriteStore(q.obj);
    this.sim = new SimClient({
      ready: (w, s) => this.onReady(w, s),
      delta: (d) => {
        if (!this.view || !this.world) return;
        const ch = this.view.applyDelta(d);
        this.world.applyChanges(ch.tiles, ch.added, ch.removed, ch.updated, ch.watered);
        this.previewDirty = true;
        // Data maps follow the simulation: refresh when the monthly maps change.
        if (ch.traffic && this.world.dataMapKind) this.refreshDataMap();
      },
      stats: (s) => { this.lastStats = s; stats.value = s; },
      messages: (m) => {
        pushMessages(m);
        // Tips and news scroll by in the ticker; only warnings and good news also pop up.
        for (const msg of m) if (msg.kind === 'warning' || msg.kind === 'success') toast(msg.text, msg.kind, 5000);
        if (m.some((x) => x.kind === 'warning')) audio.sfx('alert', 3000);
        else if (m.some((x) => x.kind === 'success')) audio.sfx('chime', 1500);
        else if (m.some((x) => x.kind === 'news')) audio.sfx('news', 4000);
      },
      yearStart: (year) => this.onYearStart(year),
      event: (e) => {
        if (e.kind === 'won') { endScreen.value = { kind: 'won', summary: e.summary }; this.setSpeed('paused'); audio.sfx('fanfare'); }
        else if (e.kind === 'lost') { endScreen.value = { kind: 'lost', reason: e.reason, summary: e.summary }; this.setSpeed('paused'); audio.sfx('sad'); }
        else if (e.kind === 'milestone') audio.sfx('fanfare');
        else if (e.kind === 'shake') this.shakeUntil = this.elapsed + 900 + e.days * 500;
        else if (e.kind === 'disaster') {
          const cue: Record<string, SfxName[]> = {
            fire: ['siren'], flood: ['rumble', 'siren'], tornado: ['wind', 'siren'], earthquake: ['boom', 'rumble'], riot: ['crowd', 'siren'], ufo: ['zap', 'siren'],
          };
          (cue[e.disaster] ?? ['alert']).forEach((name, i) => setTimeout(() => audio.sfx(name), i * 450));
        }
      },
      error: (msg) => toast(`Simulation error: ${msg}`, 'error', 8000),
    });
  }

  static async start(host: HTMLElement, spec: StartSpec): Promise<Game> {
    const g = new Game(host);
    loadingText.value = 'Starting renderer…';
    await g.app.init({
      resizeTo: host,
      background: '#151a22',
      antialias: false,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
      preference: 'webgl',
    });
    host.appendChild(g.app.canvas);
    g.bindInput();
    loadingText.value = spec.type === 'new' ? 'Generating terrain…' : 'Loading city…';
    if (spec.type === 'new') g.sim.newGame(spec.params);
    else g.sim.load(spec.save);
    return g;
  }

  private onReady(w: WorldInit, s: HudStats): void {
    this.lastStats = s;
    stats.value = s;
    messages.value = [];
    this.view = new CityView(w);
    this.world = new WorldRenderer(this.view, this.store);
    this.world.maxGroundRes = qualityRes(settings.value.quality).groundMax;
    const dpr = this.app.renderer.resolution;
    this.camera.zoom = this.camera.targetZoom = 0.5;
    this.world.groundRes = Math.min(this.world.maxGroundRes, 0.5 * dpr >= 1 ? 1 : 0.5);
    loadingText.value = 'Drawing the world…';
    this.world.build(this.camera.rotation);
    this.world.overlay.addChild(this.overlay);
    this.vehicles = new Vehicles(this.view, this.world, this.store);
    this.fx = new DisasterFx(this.view, this.world, this.store);
    undergroundSig.value = false;
    dataMapSig.value = null;
    this.app.stage.addChild(this.world.root);
    const n = w.n;
    this.centerOn(n / 2, n / 2);
    this.app.ticker.add((t) => this.frame(t.deltaMS));
    // Show the game once the first wave of sprites is ready (or after a short timeout).
    const t0 = performance.now();
    const waitArt = () => {
      if (this.destroyed) return;
      const pending = this.store.pendingCount;
      if (pending === 0 || performance.now() - t0 > 6000) {
        screen.value = 'game';
        return;
      }
      loadingText.value = `Painting the city… (${pending} sprites to go)`;
      setTimeout(waitArt, 100);
    };
    waitArt();
  }

  // ------------------------------------------------------------------ frame

  private frame(dt: number): void {
    if (!this.world || !this.view) return;
    this.elapsed += dt;
    const cam = this.camera;
    cam.width = this.app.screen.width;
    cam.height = this.app.screen.height;
    // Keyboard / edge panning.
    const sp = (dt / 1000) * 900 * (settings.value.scrollSpeed ?? 1);
    let px = 0, py = 0;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) px += sp;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) px -= sp;
    if (this.keys.has('ArrowUp') || this.keys.has('KeyW')) py += sp;
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) py -= sp;
    if (settings.value.edgeScroll && this.mouse.inside && !this.drag) {
      const m = 12;
      if (this.mouse.x < m) px += sp;
      if (this.mouse.x > cam.width - m) px -= sp;
      if (this.mouse.y < m) py += sp;
      if (this.mouse.y > cam.height - m) py -= sp;
    }
    if (px || py) { cam.pan(px, py); this.previewDirty = true; }
    if (cam.update(dt)) this.previewDirty = true;
    this.clampCamera();
    const root = this.world.root;
    root.scale.set(cam.zoom);
    root.position.set(cam.width / 2 - cam.x * cam.zoom, cam.height / 2 - cam.y * cam.zoom);
    if (this.elapsed < this.shakeUntil) {
      const left = Math.min(1, (this.shakeUntil - this.elapsed) / 600);
      root.position.x += (Math.random() - 0.5) * 14 * left;
      root.position.y += (Math.random() - 0.5) * 9 * left;
    }
    const [x0, y0] = cam.screenToWorld(0, 0);
    const [x1, y1] = cam.screenToWorld(cam.width, cam.height);
    this.world.cull(x0 - 64, y0 - 64, x1 + 64, y1 + 64);
    this.world.setZoomForTextures(cam.zoom, this.app.renderer.resolution);
    this.world.tick(dt);
    this.vehicles?.update(dt, BALANCE.time.daysPerSecond[this.lastStats?.speed ?? 'paused']);
    const running = (this.lastStats?.speed ?? 'paused') !== 'paused';
    this.fx?.update(dt, this.lastStats?.disasters, running);
    zoomLevel.value = Math.round(cam.zoom * 100) / 100;
    // City ambience follows zoom, city size and traffic (updated about once a second).
    if (Math.floor(this.elapsed / 1000) !== Math.floor((this.elapsed - dt) / 1000) && this.lastStats) {
      const st = this.lastStats;
      audio.ambience(cam.zoom, Math.min(1, st.population / 30000), Math.min(1, st.city.traffic / 100 + st.population / 60000));
      // Ongoing disasters keep making themselves heard.
      if (running) {
        if (st.city.burning > 0) audio.sfx('fire', 3500);
        for (const d of st.disasters.active) {
          if (d.kind === 'tornado') audio.sfx('wind', 2600);
          else if (d.kind === 'ufo' && Math.random() < 0.6) audio.sfx('zap', 1500);
          else if (d.kind === 'riot') audio.sfx('crowd', 3800);
        }
      }
    }
    // Brush tools repeat while the mouse is held.
    if (this.drag?.kind === 'brush' && this.elapsed - this.drag.last > BRUSH_REPEAT_MS) {
      this.drag.last = this.elapsed;
      this.applyBrush(this.drag);
    }
    if (this.highlight) this.previewDirty = true; // animate the problem highlight
    if (this.previewDirty) {
      this.previewDirty = false;
      this.updateHover();
      this.drawPreview();
    }
    this.store.flush(Math.floor(this.elapsed / 170));
    this.frames++;
    this.fpsTimer += dt;
    if (this.fpsTimer > 1000) {
      fps.value = Math.round((this.frames * 1000) / this.fpsTimer);
      this.frames = 0;
      this.fpsTimer = 0;
    }
  }

  private clampCamera(): void {
    if (!this.world) return;
    const b = this.world.bounds();
    this.camera.x = Math.max(b.x0, Math.min(b.x1, this.camera.x));
    this.camera.y = Math.max(b.y0, Math.min(b.y1, this.camera.y));
  }

  centerOn(x: number, y: number): void {
    if (!this.view || !this.world) return;
    const n = this.view.n;
    const tx = Math.max(0, Math.min(n - 1, Math.floor(x))), ty = Math.max(0, Math.min(n - 1, Math.floor(y)));
    const [u, v] = tileToView(tx, ty, this.camera.rotation, n);
    this.camera.x = isoX(u + 0.5, v + 0.5);
    this.camera.y = isoY(u + 0.5, v + 0.5, this.world.heightAt(tx, ty));
  }

  // ------------------------------------------------------------------ input

  private bindInput(): void {
    const cv = this.app.canvas;
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, ev: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(ev, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(ev, fn as EventListener, opts));
    };
    on(cv, 'contextmenu', (e) => e.preventDefault());
    // Middle-button drags pan the map; don't let the browser start its own auto-scroll.
    on(cv, 'mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    on(cv, 'auxclick', (e) => e.preventDefault());
    on(cv, 'pointerdown', (e) => this.onDown(e));
    on(window, 'pointermove', (e) => this.onMove(e));
    on(window, 'pointerup', (e) => this.onUp(e));
    on(cv, 'pointerenter', () => { this.mouse.inside = true; });
    on(cv, 'pointerleave', () => { this.mouse.inside = false; cursorInfo.value = null; this.hover = null; this.previewDirty = true; });
    on(cv, 'wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      this.camera.zoomTo(this.camera.targetZoom * factor, { sx: e.clientX - r.left, sy: e.clientY - r.top });
    }, { passive: false });
    on(window, 'keydown', (e) => this.onKey(e, true));
    on(window, 'keyup', (e) => this.onKey(e, false));
    on(window, 'blur', () => this.keys.clear());
  }

  private local(e: PointerEvent): [number, number] {
    const r = this.app.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private pickAt(sx: number, sy: number): Pick | null {
    if (!this.view) return null;
    const [wx, wy] = this.camera.screenToWorld(sx, sy);
    return pickTile(this.view, wx, wy, this.camera.rotation);
  }

  private onDown(e: PointerEvent): void {
    if (!this.view) return;
    if (flyout.value) flyout.value = null; // clicking the map closes toolbar menus
    const [sx, sy] = this.local(e);
    this.app.canvas.setPointerCapture?.(e.pointerId);
    const t = tool.value.id;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && t === 'pan')) {
      this.drag = { kind: 'pan', sx, sy };
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;
    const p = this.pickAt(sx, sy);
    if (CLICK_TOOLS.has(t)) {
      // Decide on release: a click uses the tool, a drag moves the map.
      if (p) this.drag = { kind: 'click', sx, sy, p };
      else { this.drag = { kind: 'pan', sx, sy }; this.updateCursor(); }
      return;
    }
    if (!p) return;
    switch (t) {
      case 'road': case 'bulldoze': case 'zone': case 'dezone': case 'powerLine': case 'rail': case 'pipe': case 'subway':
        this.drag = { kind: t, x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        break;
      case 'raise': case 'lower': case 'level': case 'water': case 'treesAdd': case 'treesRemove': {
        const level = this.view.heights[cornerIndex(this.view.n, p.cx, p.cy)];
        const d: Drag = { kind: 'brush', stroke: this.strokeCounter++, level, last: this.elapsed };
        this.drag = d;
        this.hover = p;
        this.applyBrush(d);
        break;
      }
    }
    this.previewDirty = true;
  }

  /** Use a single-click tool on a tile. */
  private clickTool(t: string, p: Pick): void {
    switch (t) {
      case 'civic':
        this.command({ type: 'civic', kind: tool.value.civic, x: p.x, y: p.y });
        break;
      case 'business':
        this.command({ type: 'placeBusiness', kind: tool.value.business, x: p.x, y: p.y }).then((ok) => { if (ok) setTool('pan'); });
        break;
      case 'reward':
        this.command({ type: 'reward', kind: tool.value.reward, x: p.x, y: p.y }).then((ok) => { if (ok) setTool('pan'); });
        break;
      case 'disaster':
        this.command({ type: 'disaster', kind: tool.value.disaster, x: p.x, y: p.y }).then((ok) => { if (ok) setTool('pan'); });
        break;
      case 'dispatch':
        this.command({ type: 'dispatch', unit: tool.value.unit, x: p.x, y: p.y });
        break;
      case 'onramp':
        this.command({ type: 'onramp', x: p.x, y: p.y });
        break;
      case 'plant':
        this.command({ type: 'plant', kind: tool.value.plant, x: p.x, y: p.y });
        break;
      case 'plop': {
        const pl = tool.value.plop;
        this.command({ type: 'plop', zone: pl.zone, density: pl.density, x: p.x, y: p.y, size: pl.size });
        break;
      }
      case 'query':
        this.query(p);
        break;
    }
    this.previewDirty = true;
  }

  private cursorStyle = '';
  /** Grab hand for the pan tool, closed hand while dragging the map. */
  updateCursor(): void {
    const c = this.drag?.kind === 'pan' ? 'grabbing' : tool.value.id === 'pan' ? 'grab' : '';
    if (c !== this.cursorStyle) { this.cursorStyle = c; this.app.canvas.style.cursor = c; }
  }

  private onMove(e: PointerEvent): void {
    const [sx, sy] = this.local(e);
    const dxs = sx - this.mouse.x, dys = sy - this.mouse.y;
    this.mouse.x = sx;
    this.mouse.y = sy;
    const d = this.drag;
    if (d?.kind === 'click' && Math.hypot(sx - d.sx, sy - d.sy) > DRAG_SLOP) {
      // The mouse moved: this is a drag, so move the map (including the distance already covered).
      this.drag = { kind: 'pan', sx: d.sx, sy: d.sy };
      this.camera.pan(sx - d.sx, sy - d.sy);
      this.updateCursor();
    } else if (d?.kind === 'pan') {
      this.camera.pan(dxs, dys);
    }
    this.updateCursor();
    this.previewDirty = true;
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    this.app.canvas.releasePointerCapture?.(e.pointerId);
    this.updateCursor();
    if (d.kind === 'click') { this.clickTool(tool.value.id, d.p); return; }
    if (d.kind === 'pan' || d.kind === 'brush') return;
    const r = { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 };
    if (d.kind === 'road') this.command({ type: 'road', ...r, kind: tool.value.road });
    else if (d.kind === 'rail') this.command({ type: 'rail', ...r });
    else if (d.kind === 'pipe') this.command({ type: 'underground', layer: 'pipes', ...r });
    else if (d.kind === 'subway') this.command({ type: 'underground', layer: 'subway', ...r });
    else if (d.kind === 'bulldoze') this.command({ type: 'bulldoze', ...r, layer: this.world?.underground ? 'underground' : 'surface' });
    else if (d.kind === 'zone') this.command({ type: 'zone', ...r, zone: tool.value.zone.kind, density: tool.value.zone.density });
    else if (d.kind === 'dezone') this.command({ type: 'dezone', ...r });
    else if (d.kind === 'powerLine') this.command({ type: 'powerLine', ...r });
    this.previewDirty = true;
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    if (down) this.keys.add(e.code);
    else { this.keys.delete(e.code); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); this.undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.code) {
      case 'KeyQ': this.rotate(-1); break;
      case 'KeyE': this.rotate(1); break;
      case 'Equal': case 'NumpadAdd': this.camera.zoomStep(1); break;
      case 'Minus': case 'NumpadSubtract': this.camera.zoomStep(-1); break;
      case 'Escape': if (flyout.value) flyout.value = null; else setTool('pan'); break;
      case 'KeyB': setTool('bulldoze'); break;
      case 'KeyR': this.cycleRoad(); break;
      case 'KeyI': setTool('query'); break;
      case 'KeyT': setTool('treesAdd'); break;
      case 'KeyZ': setTool('zone'); break;
      case 'KeyP': setTool('powerLine'); break;
      case 'KeyU': this.setUnderground(!undergroundSig.value); break;
      case 'KeyM': this.showDataMap(dataMapSig.value ? null : 'landValue'); break;
      case 'KeyG': dialog.value = dialog.value === 'graphs' ? null : 'graphs'; break;
      case 'KeyC': if (this.lastStats?.phase !== 'terraform') dialog.value = dialog.value === 'cityhall' ? null : 'cityhall'; break;
      case 'BracketLeft': tool.value = { ...tool.value, brush: Math.max(0, tool.value.brush - 1) }; this.previewDirty = true; break;
      case 'BracketRight': tool.value = { ...tool.value, brush: Math.min(5, tool.value.brush + 1) }; this.previewDirty = true; break;
      case 'Space': e.preventDefault(); this.togglePause(); break;
      case 'Digit0': this.setSpeed('paused'); break;
      case 'Digit1': this.setSpeed('slow'); break;
      case 'Digit2': this.setSpeed('medium'); break;
      case 'Digit3': this.setSpeed('fast'); break;
      case 'Digit4': this.setSpeed('cheetah'); break;
    }
  }

  // ------------------------------------------------------------------ tools

  private applyBrush(d: Extract<Drag, { kind: 'brush' }>): void {
    const p = this.hover;
    if (!p) return;
    const t = tool.value;
    const radius = t.brush;
    let cmd: Command | null = null;
    switch (t.id) {
      case 'raise': case 'lower': case 'water':
        cmd = { type: 'terraform', op: t.id, cx: p.cx, cy: p.cy, radius, stroke: d.stroke };
        break;
      case 'level':
        cmd = { type: 'terraform', op: 'level', cx: p.cx, cy: p.cy, radius, level: d.level, stroke: d.stroke };
        break;
      case 'treesAdd': case 'treesRemove':
        cmd = { type: 'trees', op: t.id === 'treesAdd' ? 'add' : 'remove', x: p.x, y: p.y, radius, stroke: d.stroke };
        break;
    }
    if (cmd) this.command(cmd, true);
  }

  async command(cmd: Command, quietOk = false): Promise<boolean> {
    const r = await this.sim.send(cmd);
    if (!r.ok && r.message) toast(r.message, 'error');
    else if (r.ok && r.message && !quietOk) toast(r.message, 'info');
    const sound = commandSound(cmd, r.ok, r.cost ?? 0);
    if (sound) audio.sfx(sound, sound === 'place' ? 120 : 60);
    return r.ok;
  }

  undo(): void {
    this.command({ type: 'undo' });
  }

  /** R picks the road tool; pressed again it cycles through the road types you can build. */
  private cycleRoad(): void {
    if (tool.value.id !== 'road') { setTool('road'); return; }
    const s = this.lastStats;
    const kinds = (Object.keys(BALANCE.transport.roads) as RoadKind[]).filter((k) => {
      const y = BALANCE.transport.roads[k].unlockYear;
      return !y || s?.difficulty === 'sandbox' || (s?.year ?? 0) >= y;
    });
    const next = kinds[(kinds.indexOf(tool.value.road) + 1) % kinds.length];
    tool.value = { ...tool.value, road: next };
    toast(`${BALANCE.transport.roads[next].name} (R for the next type)`, 'info', 1500);
    this.previewDirty = true;
  }

  private problemIdx = { power: -1, water: -1 };
  private highlight: { b: Building; until: number } | null = null;

  /** Buildings with a problem the player can fix, in a stable order. */
  problems(kind: 'power' | 'water'): Building[] {
    if (!this.view) return [];
    const test = kind === 'power' ? lacksPower : lacksWater;
    return Array.from(this.view.buildings.values()).filter(test).sort((a, b) => a.id - b.id);
  }

  /** Jump to the next building without power (or water), highlight it and show what it needs. */
  findProblem(kind: 'power' | 'water'): void {
    const list = this.problems(kind);
    if (!list.length) { toast(kind === 'power' ? 'Every building has power.' : 'Every building that needs water has it.', 'success', 2500); return; }
    this.problemIdx[kind] = (this.problemIdx[kind] + 1) % list.length;
    const b = list[this.problemIdx[kind]];
    this.centerOn(b.x + b.size / 2, b.y + b.size / 2);
    if (this.camera.targetZoom < 0.75) this.camera.zoom = this.camera.targetZoom = 1;
    this.highlight = { b, until: this.elapsed + 3000 };
    this.queryAt(b.x, b.y);
    toast(`${kind === 'power' ? 'No power' : 'No water'}: ${this.problemIdx[kind] + 1} of ${list.length}`, 'info', 1800);
    this.previewDirty = true;
  }

  private async queryAt(x: number, y: number): Promise<void> {
    const r = await this.sim.query(x, y);
    if (r) queryInfo.value = { ...r, x, y };
  }

  private async query(p: Pick): Promise<void> {
    const r = await this.sim.query(p.x, p.y);
    if (r) queryInfo.value = { ...r, x: p.x, y: p.y };
  }

  private updateHover(): void {
    if (!this.mouse.inside && !this.drag) { this.hover = null; return; }
    this.hover = this.pickAt(this.mouse.x, this.mouse.y);
    const d = this.drag;
    if (this.hover && d && d.kind !== 'pan' && d.kind !== 'brush' && d.kind !== 'click') {
      d.x1 = this.hover.x;
      d.y1 = this.hover.y;
    }
  }

  // --------------------------------------------------------------- previews

  private tilePoly(x: number, y: number): number[] {
    const m = this.view!;
    const n = m.n;
    const r = this.camera.rotation;
    const c = tileCorners(m, x, y);
    const wc: [number, number][] = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    const pts: number[] = [];
    for (let i = 0; i < 4; i++) {
      const [cu, cv] = cornerToView(wc[i][0], wc[i][1], r, n);
      pts.push(isoX(cu, cv), isoY(cu, cv, Math.max(c[i], m.waterLevel)));
    }
    return pts;
  }

  private drawPreview(): void {
    const g = this.overlay;
    g.clear();
    cursorInfo.value = null;
    const m = this.view;
    // Pulsing outline around a building found with the problem finder.
    const hl = this.highlight;
    if (m && hl) {
      if (this.elapsed > hl.until) this.highlight = null;
      else {
        const a = 0.5 + 0.5 * Math.sin(this.elapsed / 120);
        for (let dy = 0; dy < hl.b.size; dy++) for (let dx = 0; dx < hl.b.size; dx++) {
          g.poly(this.tilePoly(hl.b.x + dx, hl.b.y + dy)).fill({ color: 0xffd040, alpha: 0.15 + 0.25 * a }).stroke({ color: 0xffd040, width: 2.5 / this.camera.zoom, alpha: 0.6 + 0.4 * a });
        }
      }
    }
    const p = this.hover;
    if (!m || !p) return;
    const t = tool.value;
    const good = 0x5ce07a, bad = 0xff5050;
    const tile = (x: number, y: number, color: number, alpha = 0.35) => {
      const pts = this.tilePoly(x, y);
      g.poly(pts).fill({ color, alpha }).stroke({ color, width: 1.5 / this.camera.zoom, alpha: 0.9 });
    };
    const info = (text: string, isBad = false) => {
      cursorInfo.value = { text, x: this.mouse.x, y: this.mouse.y, bad: isBad };
    };
    const d = this.drag;
    if (t.id === 'road' || t.id === 'rail' || t.id === 'pipe' || t.id === 'subway') {
      const spec = t.id === 'road' ? BALANCE.transport.roads[t.road] : null;
      const unit = spec ? spec.cost : t.id === 'rail' ? BALANCE.transport.rail.cost : t.id === 'pipe' ? BALANCE.transport.pipe.cost : BALANCE.transport.subway.cost;
      const name = spec ? spec.name : t.id === 'rail' ? 'Rail' : t.id === 'pipe' ? 'Water pipe' : 'Subway tunnel';
      const locked = (spec?.unlockYear ?? (t.id === 'subway' ? BALANCE.transport.subway.unlockYear : 0)) > (this.lastStats?.year ?? 9999) && this.lastStats?.difficulty !== 'sandbox';
      if (d && d.kind === t.id) {
        const plan = t.id === 'road' ? planRoad(m, d.x0, d.y0, d.x1, d.y1, t.road)
          : t.id === 'rail' ? planRail(m, d.x0, d.y0, d.x1, d.y1)
            : planUnderground(m, d.x0, d.y0, d.x1, d.y1, t.id === 'pipe' ? 'pipes' : 'subway');
        for (const pt of plan.tiles) tile(pt.x, pt.y, !pt.ok ? bad : pt.bridge ? 0x60c0ff : pt.existing ? 0xaaaaaa : good, pt.existing ? 0.15 : 0.35);
        const bridge = plan.tiles.some((pt) => pt.bridge && !pt.existing);
        info(locked ? `${name}s are not available yet` : plan.ok ? `$${Math.round(plan.cost).toLocaleString()}${bridge ? ' (includes bridge)' : ''}` : plan.reason ?? "Can't build here", locked || !plan.ok);
      } else {
        tile(p.x, p.y, 0xffffff, 0.2);
        info(`${name} $${unit}/tile — drag to build${t.id === 'road' && t.road === 'oneway' ? ' (traffic flows the way you drag)' : ''}`);
      }
      return;
    }
    if (t.id === 'business') {
      const spec = BALANCE.business[t.business];
      if (!spec) return;
      const plan = planBuilding(m, p.x, p.y, spec.size, 0);
      for (const pt of plan.tiles) tile(pt.x, pt.y, pt.ok && plan.ok ? good : bad);
      info(plan.ok ? `${spec.name}: free (the business builds it)${plan.cost ? `; site work $${plan.cost.toLocaleString()}` : ''}` : plan.reason ?? "Can't build here", !plan.ok);
      return;
    }
    if (t.id === 'onramp') {
      const plan = planOnRamp(m, p.x, p.y);
      tile(p.x, p.y, plan.ok ? good : bad);
      info(plan.ok ? `On-ramp $${plan.cost}` : plan.reason ?? "Can't build here", !plan.ok);
      return;
    }
    if (t.id === 'reward') {
      const spec = BALANCE.rewards[t.reward];
      if (!spec) return;
      const plan = planBuilding(m, p.x, p.y, spec.size, 0);
      let ok = plan.ok;
      let reason = plan.reason;
      if (ok && spec.needsWater) {
        let wet = false;
        for (let k = -1; k <= spec.size && !wet; k++) {
          for (const [tx, ty] of [[p.x + k, p.y - 1], [p.x + k, p.y + spec.size], [p.x - 1, p.y + k], [p.x + spec.size, p.y + k]]) {
            if (tx >= 0 && ty >= 0 && tx < m.n && ty < m.n && isWaterTile(m, tx, ty)) { wet = true; break; }
          }
        }
        if (!wet) { ok = false; reason = `The ${spec.name} must touch water.`; }
      }
      for (const pt of plan.tiles) tile(pt.x, pt.y, pt.ok && ok ? good : bad);
      if (spec.radius && plan.tiles.length) this.drawRing(g, p.x + spec.size / 2, p.y + spec.size / 2, spec.radius);
      const price = spec.cost ? `$${(spec.cost + plan.cost).toLocaleString()}` : plan.cost ? `free (site work $${plan.cost.toLocaleString()})` : 'free';
      const fill = spec.group === 'arcology' ? ' · needs power and water' : '';
      info(ok ? `${spec.name}: ${price}${spec.upkeep ? ` · upkeep $${spec.upkeep.toLocaleString()}/yr` : ''}${fill}` : reason ?? "Can't build here", !ok);
      return;
    }
    if (t.id === 'disaster') {
      const D = BALANCE.disasters;
      const r = t.disaster === 'flood' ? D.flood.radius : t.disaster === 'earthquake' ? D.earthquake.maxRadius : t.disaster === 'riot' ? D.riot.radius
        : t.disaster === 'ufo' ? D.ufo.radius : t.disaster === 'tornado' ? D.tornado.radius + 1 : 0;
      tile(p.x, p.y, 0xff5030, 0.45);
      if (r) this.drawRing(g, p.x + 0.5, p.y + 0.5, r, 0xff6040);
      const names: Record<string, string> = { fire: 'Start a fire', flood: 'Flood the shore', tornado: 'Touch down a tornado', earthquake: 'Earthquake epicenter', riot: 'Start a riot', ufo: 'Send in the UFO' };
      info(`${names[t.disaster]} here (click) · Esc to cancel`);
      return;
    }
    if (t.id === 'dispatch') {
      const r = t.unit === 'fire' ? BALANCE.disasters.fire.unitRadius : BALANCE.disasters.riot.unitRadius;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) tile(p.x + dx, p.y + dy, t.unit === 'fire' ? 0xff7040 : 0x5080ff, dx || dy ? 0.15 : 0.4);
      const st = this.lastStats;
      const avail = st?.unitsAvailable[t.unit] ?? 0;
      const out = st?.disasters.units.filter((u) => u.kind === t.unit).length ?? 0;
      info(avail ? `Send a ${t.unit === 'fire' ? 'fire engine' : 'police car'} here (${out} of ${avail} out${out >= avail ? '; the first one moves' : ''})` : `Build a ${t.unit} station first`, !avail);
      return;
    }
    if (t.id === 'civic') {
      const spec = BALANCE.civic[t.civic];
      const st = this.lastStats;
      const plan = planCivic(m, t.civic, p.x, p.y, st?.year ?? 0, st?.difficulty === 'sandbox');
      for (const pt of plan.tiles) tile(pt.x, pt.y, pt.ok && plan.ok ? good : bad);
      if (spec?.radius && plan.tiles.length) this.drawRing(g, p.x + spec.size / 2, p.y + spec.size / 2, spec.radius); // coverage
      const lvl = plan.levelCost ? ` (incl. $${plan.levelCost.toLocaleString()} leveling)` : '';
      const notes = plan.ok && spec ? this.siteNotes(t.civic, p.x, p.y, spec.size) : '';
      info(plan.ok && spec ? `${spec.name}: $${plan.cost.toLocaleString()}${lvl} · upkeep $${spec.upkeep.toLocaleString()}/yr${notes}` : plan.reason ?? "Can't build here", !plan.ok);
      return;
    }
    if (t.id === 'bulldoze') {
      const x0 = d?.kind === 'bulldoze' ? d.x0 : p.x, y0 = d?.kind === 'bulldoze' ? d.y0 : p.y;
      const x1 = d?.kind === 'bulldoze' ? d.x1 : p.x, y1 = d?.kind === 'bulldoze' ? d.y1 : p.y;
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) tile(x, y, 0xff9040, 0.3);
      const under = this.world?.underground ?? false;
      const plan = planBulldoze(m, x0, y0, x1, y1, (id) => m.buildings.get(id)?.size ?? 1, under ? 'underground' : 'surface');
      const deals = plan.buildings.map((id) => BALANCE.business[m.buildings.get(id)?.kind ?? '']).filter(Boolean);
      const penalty = deals.reduce((a, d) => a + d.income * BALANCE.businessRules.penaltyMonths, 0);
      if (plan.ok) info(`Bulldoze${under ? ' pipes/tunnels' : ''} $${(plan.cost + penalty).toLocaleString()}${penalty ? ` (includes $${penalty.toLocaleString()} for breaking the ${deals.map((d) => d.name).join(', ')} contract)` : ''}`, penalty > 0);
      return;
    }
    const rect = d && d.kind !== 'pan' && d.kind !== 'brush' && d.kind !== 'click' ? d : { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    if (t.id === 'zone' || t.id === 'dezone') {
      const { x0, y0, x1, y1 } = rect;
      const color = t.id === 'dezone' ? 0xff9040 : t.zone.kind === 'res' ? 0x5cc860 : t.zone.kind === 'com' ? 0x508ce6 : 0xecc440;
      if (t.id === 'zone') {
        const plan = planZone(m, x0, y0, x1, y1, t.zone.kind, t.zone.density);
        const ok = new Set(plan.tiles);
        for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
          for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
            if (x < 0 || y < 0 || x >= m.n || y >= m.n) continue;
            const yes = ok.has(y * m.n + x);
            tile(x, y, yes ? color : 0x888888, yes ? 0.35 : 0.12);
          }
        }
        info(`${describeKind(`${t.zone.kind}-${t.zone.density}`)} zone: ${plan.tiles.length} tiles, $${plan.cost.toLocaleString()}`);
      } else {
        const plan = planDezone(m, x0, y0, x1, y1, (id) => m.buildings.get(id)?.size ?? 1);
        for (const ti of plan.tiles) tile(ti % m.n, Math.floor(ti / m.n), color, 0.3);
        info(plan.buildings.length ? `De-zone (demolishes ${plan.buildings.length} buildings) $${plan.cost.toLocaleString()}` : 'De-zone');
      }
      return;
    }
    if (t.id === 'powerLine') {
      if (d && d.kind === 'powerLine') {
        const plan = planPowerLine(m, d.x0, d.y0, d.x1, d.y1);
        for (const pt of plan.tiles) tile(pt.x, pt.y, !pt.ok ? bad : pt.carries ? 0x9fe6a0 : 0xffe050, pt.carries ? 0.18 : 0.35);
        const through = plan.tiles.some((pt) => pt.carries);
        info(plan.ok ? `$${plan.cost.toLocaleString()}${through ? ' (zones and buildings carry power by themselves)' : ''}` : plan.reason ?? "Can't build here", !plan.ok);
      } else {
        tile(p.x, p.y, 0xffe050, 0.25);
        info(`Power line $${BALANCE.costs.powerLine}/tile, drag to build`);
      }
      return;
    }
    if (t.id === 'plant') {
      const spec = BALANCE.power.plants[t.plant];
      const st = this.lastStats;
      const plan = planPlant(m, t.plant, p.x, p.y, st?.year ?? 0, st?.difficulty === 'sandbox');
      for (const pt of plan.tiles) tile(pt.x, pt.y, pt.ok && plan.ok ? good : bad);
      const lvl = plan.levelCost ? ` (incl. $${plan.levelCost.toLocaleString()} leveling)` : '';
      info(plan.ok ? `${spec.name}: ${spec.output.toLocaleString()} MW, $${plan.cost.toLocaleString()}${lvl}` : plan.reason ?? "Can't build here", !plan.ok);
      return;
    }
    if (t.id === 'plop') {
      const pl = t.plop;
      const plan = planBuilding(m, p.x, p.y, pl.size, BALANCE.costs.sampleBuildingPerTile);
      for (const pt of plan.tiles) tile(pt.x, pt.y, pt.ok && plan.ok ? good : bad);
      info(plan.ok ? `${describeKind(`${pl.zone}-${pl.density}`)} $${plan.cost.toLocaleString()}` : plan.reason ?? "Can't build here", !plan.ok);
      return;
    }
    if (t.id === 'raise' || t.id === 'lower' || t.id === 'level' || t.id === 'water') {
      const r = t.brush;
      const n = m.n;
      const color = t.id === 'raise' ? 0xffe070 : t.id === 'lower' ? 0x70b0ff : t.id === 'water' ? 0x40a0ff : 0xffffff;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r + r) continue;
          const cx = p.cx + dx, cy = p.cy + dy;
          if (cx < 0 || cy < 0 || cx > n || cy > n) continue;
          const [cu, cv] = cornerToView(cx, cy, this.camera.rotation, n);
          const h = Math.max(m.heights[cornerIndex(n, cx, cy)], m.waterLevel);
          g.circle(isoX(cu, cv), isoY(cu, cv, h), 3 / this.camera.zoom).fill({ color, alpha: 0.95 });
        }
      }
      const free = this.lastStats?.phase === 'terraform' || this.lastStats?.difficulty === 'sandbox';
      if (!free && !d) info(`$${BALANCE.costs.terraformPerStep} per step`);
      return;
    }
    if (t.id === 'treesAdd' || t.id === 'treesRemove') {
      const r = t.brush;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r + r) continue;
          const x = p.x + dx, y = p.y + dy;
          if (x < 0 || y < 0 || x >= m.n || y >= m.n) continue;
          tile(x, y, t.id === 'treesAdd' ? 0x60d060 : 0xd09060, 0.25);
        }
      }
      return;
    }
    if (t.id === 'query') tile(p.x, p.y, 0xffffff, 0.25);
  }

  /** Heads-up for a service site: no power nearby, no pipes, pumps beside water. */
  private siteNotes(kind: string, x: number, y: number, size: number): string {
    const m = this.view!;
    const n = m.n;
    const spec = BALANCE.civic[kind];
    const ring: number[] = [];
    for (let k = -1; k <= size; k++) {
      for (const [tx, ty] of [[x + k, y - 1], [x + k, y + size], [x - 1, y + k], [x + size, y + k]]) {
        if (tx >= 0 && ty >= 0 && tx < n && ty < n) ring.push(ty * n + tx);
      }
    }
    const notes: string[] = [];
    if (civicNeedsPower(spec)) {
      // Power arrives through touching zones, buildings or power lines.
      const grid = ring.some((ti) => m.power[ti] || m.zones[ti] || (m.bldg[ti] && (m.buildings.get(m.bldg[ti])?.powered ?? false)));
      if (!grid) notes.push('⚠ Not connected to power: place it touching powered zones or buildings, or run a power line to it');
    }
    if (spec.category === 'water' || spec.category === 'waterTreatment') {
      const piped = ring.some((ti) => m.pipes[ti]);
      if (!piped) notes.push('Connect pipes to it in the underground view (U)');
      if (kind === 'water-pump') {
        const wet = ring.some((ti) => isWaterTile(m, ti % n, Math.floor(ti / n)));
        notes.push(wet ? 'Next to water: pumps twice as much' : 'Tip: next to water it pumps twice as much');
      }
    }
    return notes.length ? `\n${notes.join('\n')}` : '';
  }

  /** A circle on the ground (coverage, effect radius) around world point (cx, cy). */
  private drawRing(g: Graphics, cx: number, cy: number, radius: number, color = 0xffffff): void {
    const m = this.view;
    if (!m) return;
    const n = m.n;
    const pts: number[] = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const wx = cx + Math.cos(a) * radius, wy = cy + Math.sin(a) * radius;
      const tx = Math.max(0, Math.min(n - 1, Math.floor(wx))), ty = Math.max(0, Math.min(n - 1, Math.floor(wy)));
      const [cu, cv] = cornerToView(wx, wy, this.camera.rotation, n);
      const c = tileCorners(m, tx, ty);
      pts.push(isoX(cu, cv), isoY(cu, cv, Math.max(m.waterLevel, Math.min(c[0], c[1], c[2], c[3]))));
    }
    g.poly(pts, false).stroke({ color, width: 2 / this.camera.zoom, alpha: 0.6 });
  }

  // -------------------------------------------------------------- controls

  rotate(dir: number): void {
    if (!this.world || !this.view) return;
    const center = this.pickAt(this.camera.width / 2, this.camera.height / 2);
    this.camera.rotation = ((this.camera.rotation + dir + 4) & 3) as Rotation;
    rotationSig.value = this.camera.rotation;
    this.world.build(this.camera.rotation);
    this.fx?.rebuild();
    this.world.setUnderground(undergroundSig.value);
    if (center) this.centerOn(center.x, center.y);
    this.previewDirty = true;
  }

  setSpeed(speed: SpeedName): void {
    this.sim.setSpeed(speed);
  }

  /** Underground view: pipes, subway tunnels and water coverage. */
  setUnderground(on: boolean): void {
    undergroundSig.value = on;
    this.world?.setUnderground(on);
    this.previewDirty = true;
  }

  /** Show a data map overlay (null hides it). */
  showDataMap(kind: DataMapKind | null): void {
    dataMapSig.value = kind;
    if (!kind) { this.world?.setDataMap(null); return; }
    this.refreshDataMap();
  }

  private async refreshDataMap(): Promise<void> {
    const kind = dataMapSig.value;
    if (!kind) return;
    const values = await this.sim.dataMap(kind);
    if (dataMapSig.value === kind) this.world?.setDataMap(kind, values);
  }

  private resumeSpeed: SpeedName = 'medium';
  togglePause(): void {
    const cur = this.lastStats?.speed ?? 'paused';
    if (cur === 'paused') this.setSpeed(this.resumeSpeed);
    else { this.resumeSpeed = cur; this.setSpeed('paused'); }
  }

  foundCity(): void {
    this.command({ type: 'foundCity' }).then((ok) => {
      if (ok && (tool.value.id === 'raise' || tool.value.id === 'lower' || tool.value.id === 'level' || tool.value.id === 'water')) setTool('road');
    });
  }

  previewDirtyMark(): void {
    this.previewDirty = true;
  }

  // ---------------------------------------------------------------- saving

  async snapshot(): Promise<SaveFile> {
    return this.sim.snapshot();
  }

  thumbnail(): string {
    if (!this.view) return '';
    return renderMinimap(this.view, 96).toDataURL('image/png');
  }

  async saveToSlot(id: string, name?: string): Promise<void> {
    const save = await this.snapshot();
    const bytes = await encodeSaveFile(save);
    await writeSlot(id, name ?? `${save.meta.cityName}`, bytes, save.meta, this.thumbnail());
  }

  async saveToFile(): Promise<void> {
    const save = await this.snapshot();
    const bytes = await encodeSaveFile(save);
    const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = saveFileName(save.meta.cityName, save.meta.year);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  private async onYearStart(year: number): Promise<void> {
    const s = this.lastStats;
    if (!s || s.autosaveYears <= 0) return;
    if ((year - s.startYear) % s.autosaveYears !== 0) return;
    try {
      const slot = await nextAutosaveSlot();
      await this.saveToSlot(slot, `Autosave: ${s.cityName}`);
      toast(`Autosaved (${year})`, 'info', 2000);
    } catch (err) {
      toast(`Autosave failed: ${err instanceof Error ? err.message : err}`, 'error');
    }
  }

  setAutosave(years: number): void {
    this.sim.send({ type: 'setAutosave', years });
  }

  destroy(): void {
    this.destroyed = true;
    for (const f of this.cleanup) f();
    this.sim.terminate();
    this.store.destroy();
    this.app.destroy({ removeView: true }, { children: true });
    cursorInfo.value = null;
    void this.host;
  }
}

export function setTool(id: import('../ui/state').ToolId): void {
  tool.value = { ...tool.value, id };
  // Pipes and subways are built in the underground view; surface tools switch back.
  if (id === 'pipe' || id === 'subway') active?.setUnderground(true);
  else if (id !== 'bulldoze' && id !== 'query' && id !== 'pan' && undergroundSig.value) active?.setUnderground(false);
  active?.previewDirtyMark();
  active?.updateCursor();
}

/** The sound a player action makes (if any). */
function commandSound(cmd: Command, ok: boolean, cost: number): SfxName | null {
  if (!ok) return cmd.type === 'terraform' || cmd.type === 'trees' ? null : 'error';
  switch (cmd.type) {
    case 'road': case 'rail': return cost ? 'road' : null;
    case 'zone': case 'dezone': return cost || cmd.type === 'dezone' ? 'zone' : null;
    case 'bulldoze': return cost ? 'bulldoze' : null;
    case 'civic': case 'plant': case 'placeBusiness': case 'plop': return 'build';
    case 'reward': return 'fanfare';
    case 'dispatch': return 'siren';
    case 'recallUnits': case 'setDisasters': return 'click';
    case 'powerLine': case 'underground': case 'onramp': return cost ? 'place' : null;
    case 'borrow': case 'acceptDeal': return 'money';
    case 'ordinance': case 'petition': case 'business': case 'chooseReward': return 'zone';
    case 'foundCity': return 'fanfare';
    default: return null;
  }
}

export function describeKind(kind: string): string {
  const [z, d] = kind.split('-');
  const zone = z === 'res' ? 'Residential' : z === 'com' ? 'Commercial' : z === 'ind' ? 'Industrial' : 'Civic';
  const dens = d === '1' ? 'Light' : d === '2' ? 'Medium' : 'Dense';
  return `${dens} ${zone}`;
}

/** The currently running game (one at a time). */
export let active: Game | null = null;

export async function startGame(host: HTMLElement, spec: StartSpec): Promise<Game> {
  if (active) active.destroy();
  active = null;
  screen.value = 'loading';
  const g = await Game.start(host, spec);
  active = g;
  // Debug handle for the browser console and automated smoke tests.
  (window as unknown as { __game: Game }).__game = g;
  return g;
}

export function stopGame(): void {
  if (active) active.destroy();
  active = null;
  stats.value = null;
}
