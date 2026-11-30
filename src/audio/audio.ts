/**
 * Audio engine: music, sound effects and city ambience, all synthesized with Web Audio.
 * Everything is off until the player turns it on in Settings. Browsers only allow sound
 * after a click, so the audio context is created/resumed on the first user gesture.
 */
import { MusicPlayer, makeReverb } from './music';
import { type SfxName, noiseBuffer, playSfx } from './sfx';

export interface AudioPrefs {
  music: boolean;
  musicVolume: number;
  sfx: boolean;
  sfxVolume: number;
  ambient: boolean;
  muted: boolean;
}

/** Soft city bed: low hum, traffic swish and the occasional bird, mixed by zoom and city size. */
class Ambient {
  private hum: GainNode;
  private traffic: GainNode;
  private birdsOut: GainNode;
  private birdTimer: number | null = null;
  private birdRate = 0;
  private sources: AudioBufferSourceNode[] = [];

  constructor(private ctx: AudioContext, out: AudioNode) {
    const loop = (filter: BiquadFilterType, freq: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer(ctx);
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = filter;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f);
      f.connect(g);
      g.connect(out);
      src.start();
      this.sources.push(src);
      return g;
    };
    this.hum = loop('lowpass', 160, 0.5);
    this.traffic = loop('bandpass', 750, 0.6);
    // Traffic ebbs and flows.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.13;
    const depth = ctx.createGain();
    depth.gain.value = 0.02;
    lfo.connect(depth);
    depth.connect(this.traffic.gain);
    lfo.start();
    this.birdsOut = ctx.createGain();
    this.birdsOut.gain.value = 0.5;
    this.birdsOut.connect(out);
    this.birdTimer = window.setInterval(() => this.maybeBird(), 400);
  }

  update(zoom: number, density: number, traffic: number): void {
    const t = this.ctx.currentTime;
    const close = Math.max(0, Math.min(1, (zoom - 0.3) / 1.2));
    this.hum.gain.setTargetAtTime(0.03 + 0.18 * density * (0.6 + 0.4 * (1 - close)), t, 1.5);
    this.traffic.gain.setTargetAtTime(0.05 * Math.min(1, traffic) * (0.4 + 0.6 * close), t, 1.5);
    this.birdRate = (1 - Math.min(1, density)) * close;
  }

  private maybeBird(): void {
    if (Math.random() > this.birdRate * 0.12) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.02;
    const base = 2600 + Math.random() * 1600;
    const n = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const o = ctx.createOscillator();
      const tt = t + i * 0.11;
      o.frequency.setValueAtTime(base, tt);
      o.frequency.exponentialRampToValueAtTime(base * (1.2 + Math.random() * 0.4), tt + 0.05);
      o.frequency.exponentialRampToValueAtTime(base * 0.9, tt + 0.09);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, tt);
      g.gain.exponentialRampToValueAtTime(0.02, tt + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, tt + 0.09);
      o.connect(g);
      g.connect(this.birdsOut);
      o.start(tt);
      o.stop(tt + 0.12);
    }
  }

  stop(): void {
    if (this.birdTimer !== null) clearInterval(this.birdTimer);
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private ambientBus!: GainNode;
  private music: MusicPlayer | null = null;
  private ambient: Ambient | null = null;
  private prefs: AudioPrefs = { music: false, musicVolume: 0.6, sfx: false, sfxVolume: 0.7, ambient: false, muted: false };
  private lastPlayed = new Map<SfxName, number>();
  private gestured = false;

  private wanted(): boolean {
    return !this.prefs.muted && (this.prefs.music || this.prefs.sfx || this.prefs.ambient);
  }

  /** Create the audio graph (only after a user gesture). */
  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (!this.gestured || typeof AudioContext === 'undefined') return null;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp);
    comp.connect(ctx.destination);
    const reverb = makeReverb(ctx);
    const wet = ctx.createGain();
    wet.gain.value = 0.32;
    reverb.connect(wet);
    wet.connect(this.master);
    this.musicBus = ctx.createGain();
    this.sfxBus = ctx.createGain();
    this.ambientBus = ctx.createGain();
    for (const b of [this.musicBus, this.sfxBus, this.ambientBus]) b.connect(this.master);
    this.music = new MusicPlayer(ctx, this.musicBus, reverb);
    return ctx;
  }

  /** Call from any user gesture: unlocks audio in the browser. */
  unlock(): void {
    this.gestured = true;
    if (!this.wanted()) return;
    const ctx = this.ensure();
    if (ctx && ctx.state === 'suspended') void ctx.resume();
    this.apply();
  }

  configure(p: AudioPrefs): void {
    this.prefs = { ...p };
    if (this.wanted()) this.ensure();
    this.apply();
  }

  private apply(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const p = this.prefs;
    const t = ctx.currentTime;
    this.master.gain.setTargetAtTime(p.muted ? 0 : 1, t, 0.05);
    this.musicBus.gain.setTargetAtTime(p.music ? p.musicVolume : 0, t, 0.2);
    this.sfxBus.gain.setTargetAtTime(p.sfx ? p.sfxVolume : 0, t, 0.05);
    this.ambientBus.gain.setTargetAtTime(p.ambient ? 0.8 : 0, t, 0.5);
    if (p.music && !p.muted && !this.music?.playing) this.music?.start();
    if ((!p.music || p.muted) && this.music?.playing) this.music.stop();
    if (p.ambient && !p.muted && !this.ambient) this.ambient = new Ambient(ctx, this.ambientBus);
    if ((!p.ambient || p.muted) && this.ambient) { this.ambient.stop(); this.ambient = null; }
    if (ctx.state === 'suspended' && this.wanted() && this.gestured) void ctx.resume();
  }

  /** Play a sound effect (if effects are on). Repeats of the same sound are throttled. */
  sfx(name: SfxName, minGapMs = 60): void {
    if (!this.prefs.sfx || this.prefs.muted || !this.ctx) return;
    const now = performance.now();
    const last = this.lastPlayed.get(name) ?? 0;
    if (now - last < minGapMs) return;
    this.lastPlayed.set(name, now);
    playSfx(this.ctx, this.sfxBus, name);
  }

  ambience(zoom: number, density: number, traffic: number): void {
    this.ambient?.update(zoom, density, traffic);
  }

  nextSong(): void {
    this.music?.next();
  }

  get musicPlaying(): boolean {
    return !!this.music?.playing;
  }
}

export const audio = new AudioEngine();
