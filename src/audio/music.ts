/**
 * Generative background music (original, procedural): relaxed lounge-jazz tunes in the
 * spirit of late-90s city builders. Every song gets a fresh key, tempo, style (swing,
 * bossa or lo-fi), chord progression and melody, played by synthesized electric piano,
 * bass, brushed drums and a lead (vibraphone, muted trumpet or flute) through a reverb.
 * Form: A A B A, twice (about 2–3 minutes), then a short pause and a new song.
 */
import { noiseBuffer } from './sfx';

type Quality = 'maj7' | 'm7' | '7' | 'm7b5' | '6' | 'm6';
type Chord = [number, Quality];
type Style = 'swing' | 'bossa' | 'lofi';
type Lead = 'vibes' | 'trumpet' | 'flute';

const INTERVALS: Record<Quality, number[]> = {
  maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], '7': [0, 4, 7, 10], m7b5: [0, 3, 6, 10], '6': [0, 4, 7, 9], m6: [0, 3, 7, 9],
};
/** Color tones added to voicings (9ths and 13ths). */
const COLOR: Record<Quality, number[]> = { maj7: [14], m7: [14], '7': [14, 21], m7b5: [], '6': [14], m6: [14] };

const A_SECTIONS: Chord[][] = [
  [[2, 'm7'], [7, '7'], [0, 'maj7'], [0, 'maj7'], [2, 'm7'], [7, '7'], [0, '6'], [9, '7']],
  [[0, 'maj7'], [9, 'm7'], [2, 'm7'], [7, '7'], [4, 'm7'], [9, '7'], [2, 'm7'], [7, '7']],
  [[0, 'maj7'], [5, 'maj7'], [0, 'maj7'], [5, 'maj7'], [4, 'm7'], [9, '7'], [2, 'm7'], [7, '7']],
  [[5, 'maj7'], [4, 'm7'], [2, 'm7'], [0, 'maj7'], [5, 'maj7'], [4, 'm7'], [2, 'm7'], [7, '7']],
  [[0, '6'], [2, 'm7'], [4, 'm7'], [5, 'maj7'], [2, 'm7'], [7, '7'], [0, 'maj7'], [7, '7']],
];
const B_SECTIONS: Chord[][] = [
  [[5, 'maj7'], [5, 'm6'], [4, 'm7'], [9, '7'], [2, 'm7'], [7, '7'], [0, 'maj7'], [7, '7']],
  [[4, 'm7b5'], [9, '7'], [2, 'm7'], [2, 'm7'], [7, 'm7'], [0, '7'], [5, 'maj7'], [7, '7']],
  [[10, '7'], [10, '7'], [0, 'maj7'], [0, 'maj7'], [2, '7'], [2, '7'], [2, 'm7'], [7, '7']],
  [[9, 'm7'], [2, '7'], [7, 'maj7'], [7, 'maj7'], [5, 'm7'], [10, '7'], [2, 'm7'], [7, '7']],
];
const MINOR_A: Chord[] = [[0, 'm7'], [5, 'm7'], [10, '7'], [3, 'maj7'], [8, 'maj7'], [2, 'm7b5'], [7, '7'], [7, '7']];
const MINOR_B: Chord[] = [[8, 'maj7'], [8, 'maj7'], [3, 'maj7'], [3, 'maj7'], [5, 'm7'], [10, '7'], [2, 'm7b5'], [7, '7']];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

interface Note { beat: number; dur: number; pitch: number }

interface Song {
  key: number;
  minor: boolean;
  tempo: number;
  style: Style;
  lead: Lead;
  sections: Chord[][]; // [A, B]
  order: number[]; // section index per 8-bar block
  melodies: Note[][][]; // [section][bar] notes
}

const midiHz = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MusicPlayer {
  private out: GainNode;
  private wet: GainNode;
  private timer: number | null = null;
  private song: Song | null = null;
  private bar = 0;
  private nextBar = 0;
  private rand = rng(Date.now() & 0xffffffff);
  private songGain: GainNode | null = null;
  private lastVoicing: number[] = [];
  private pan: StereoPannerNode;

  constructor(private ctx: AudioContext, dest: AudioNode, reverb: AudioNode) {
    this.out = ctx.createGain();
    this.out.gain.value = 1.1;
    this.out.connect(dest);
    this.wet = ctx.createGain();
    this.wet.gain.value = 1;
    this.wet.connect(reverb);
    // Gentle auto-pan for the electric piano.
    this.pan = ctx.createStereoPanner();
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.35;
    const depth = ctx.createGain();
    depth.gain.value = 0.35;
    lfo.connect(depth);
    depth.connect(this.pan.pan);
    lfo.start();
    this.pan.connect(this.out);
  }

  get playing(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer !== null) return;
    this.newSong(this.ctx.currentTime + 0.3);
    this.timer = window.setInterval(() => this.schedule(), 100);
  }

  stop(): void {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    if (this.songGain) {
      const g = this.songGain;
      g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
      setTimeout(() => g.disconnect(), 2000);
      this.songGain = null;
    }
  }

  /** Begin a tune at time `at` without the real-time timer (offline rendering). */
  begin(at: number, seed?: number): void {
    if (seed !== undefined) this.rand = rng(seed);
    this.newSong(at);
  }

  /** Skip to a new song. */
  next(): void {
    if (this.timer === null) return;
    this.stop();
    this.start();
  }

  // ---------------------------------------------------------------- composing

  private newSong(at: number): void {
    const r = this.rand;
    const style: Style = (['swing', 'bossa', 'lofi'] as Style[])[Math.floor(r() * 3)];
    const minor = r() < 0.3;
    const tempo = style === 'swing' ? 96 + Math.floor(r() * 26) : style === 'bossa' ? 118 + Math.floor(r() * 20) : 72 + Math.floor(r() * 14);
    const key = 43 + Math.floor(r() * 10); // G2..E3 roots for the bass register
    const A = minor ? MINOR_A : A_SECTIONS[Math.floor(r() * A_SECTIONS.length)];
    const B = minor ? MINOR_B : B_SECTIONS[Math.floor(r() * B_SECTIONS.length)];
    const lead: Lead = (['vibes', 'trumpet', 'flute'] as Lead[])[Math.floor(r() * 3)];
    const song: Song = { key, minor, tempo, style, lead, sections: [A, B], order: [0, 0, 1, 0, 0, 0, 1, 0], melodies: [] };
    song.melodies = [this.compose(song, A), this.compose(song, B)];
    this.song = song;
    this.bar = 0;
    this.nextBar = at;
    this.lastVoicing = [];
    if (this.songGain) this.songGain.disconnect();
    this.songGain = this.ctx.createGain();
    this.songGain.gain.value = 1;
    this.songGain.connect(this.out);
  }

  /** Melody for one 8-bar section: a 2-bar motif, echoed and varied, ending on a chord tone. */
  private compose(song: Song, chords: Chord[]): Note[][] {
    const r = this.rand;
    const scale = (song.minor ? MINOR_SCALE : MAJOR_SCALE).map((x) => x + song.key);
    const inScale = (p: number) => scale.some((s) => (((p - s) % 12) + 12) % 12 === 0);
    const chordTones = (c: Chord) => [...INTERVALS[c[1]], ...COLOR[c[1]]].map((i) => (song.key + c[0] + i) % 12);
    const rhythms: number[][] = song.style === 'lofi'
      ? [[0, 1.5, 2, 3], [0.5, 1, 2.5], [0, 2, 2.5, 3.5], [1, 1.5, 3]]
      : [[0, 0.5, 1, 1.5, 2.5], [0.5, 1, 2, 3, 3.5], [0, 1.5, 2, 2.5, 3], [1, 1.5, 2, 3.5], [0, 0.5, 1.5, 2, 3]];
    let pitch = song.key + 24 + 7 + Math.floor(r() * 5);
    const snapTo = (p: number, tones: number[]) => {
      for (let d = 0; d < 7; d++) for (const s of [p + d, p - d]) if (tones.includes(((s % 12) + 12) % 12)) return s;
      return p;
    };
    const makeBar = (c: Chord, rhythm: number[], strongToChord: boolean): Note[] => {
      const out: Note[] = [];
      const ct = chordTones(c);
      rhythm.forEach((b, i) => {
        const step = Math.floor(r() * 5) - 2;
        let p = pitch;
        let tries = 0;
        do { p = pitch + step + (tries ? Math.floor(r() * 3) - 1 : 0); tries++; } while (!inScale(p) && tries < 8);
        const low = song.key + 26, high = song.key + 40;
        if (p < low) p += 3; if (p > high) p -= 4;
        if ((b % 1 === 0 && strongToChord) || i === rhythm.length - 1) p = snapTo(p, ct);
        pitch = p;
        const next = rhythm[i + 1] ?? 4;
        out.push({ beat: b, dur: Math.min(1.5, next - b), pitch: p });
      });
      return out;
    };
    const motifR = [rhythms[Math.floor(r() * rhythms.length)], rhythms[Math.floor(r() * rhythms.length)]];
    const bars: Note[][] = [];
    const m1 = makeBar(chords[0], motifR[0], true);
    const m2 = makeBar(chords[1], motifR[1], true);
    bars.push(m1, m2);
    // Echo the motif over the next chords (shifted to fit them).
    const echo = (src: Note[], c: Chord) => src.map((n) => ({ ...n, pitch: snapTo(n.pitch + (r() < 0.5 ? 2 : -1), chordTones(c)) }));
    bars.push(echo(m1, chords[2]), echo(m2, chords[3]));
    bars.push(makeBar(chords[4], rhythms[Math.floor(r() * rhythms.length)], true));
    bars.push(makeBar(chords[5], motifR[1], true));
    // Cadence: a short pickup, then a long chord tone and a breath.
    const last = chordTones(chords[6]);
    const end = snapTo(pitch, last.slice(0, 2));
    bars.push([{ beat: 0, dur: 0.5, pitch: snapTo(end + 2, last) }, { beat: 0.5, dur: 3, pitch: end }]);
    bars.push([]);
    return bars;
  }

  // ---------------------------------------------------------------- scheduling

  private schedule(): void {
    this.scheduleUntil(this.ctx.currentTime + 0.3);
  }

  /** Schedule every bar that starts before `ahead` (also used to render tunes offline in tests). */
  scheduleUntil(ahead: number): void {
    const s = this.song;
    if (!s) return;
    while (this.nextBar < ahead) {
      const beat = 60 / s.tempo;
      const blocks = s.order.length;
      const totalBars = blocks * 8;
      if (this.bar >= totalBars) {
        // Final chord, a pause, then a new tune.
        this.playChord(this.nextBar, s, [0, s.minor ? 'm7' : 'maj7'], 4 * beat, 0.9);
        this.bass(this.nextBar, s.key, 4 * beat, 0.9);
        this.newSong(this.nextBar + 8 * beat);
        return;
      }
      const block = Math.floor(this.bar / 8);
      const sec = s.order[block];
      const inSec = this.bar % 8;
      const chord = s.sections[sec][inSec];
      const nextChord = s.sections[s.order[Math.floor((this.bar + 1) / 8) % blocks]][(inSec + 1) % 8];
      const second = block >= 4; // second chorus: melody an octave lower on vibes/flute, sparser comping
      this.playBar(this.nextBar, s, chord, nextChord, s.melodies[sec][inSec], second);
      this.nextBar += 4 * beat;
      this.bar++;
    }
  }

  private swing(s: Song, b: number): number {
    // Swung eighths: offbeats land two-thirds of the way through the beat.
    if (s.style !== 'swing') return b;
    const whole = Math.floor(b);
    return Math.abs(b - whole - 0.5) < 0.01 ? whole + 0.66 : b;
  }

  private playBar(t: number, s: Song, chord: Chord, next: Chord, melody: Note[], second: boolean): void {
    const beat = 60 / s.tempo;
    const at = (b: number) => t + this.swing(s, b) * beat;
    const r = this.rand;
    const root = s.key + chord[0];
    // Comping.
    const comp = s.style === 'swing' ? (r() < 0.5 ? [0, 1.5] : [0.5, 2.5]) : s.style === 'bossa' ? [0, 1.5, 3] : [0];
    for (const b of comp) this.playChord(at(b), s, chord, (s.style === 'lofi' ? 3.8 : 0.9) * beat, s.style === 'lofi' ? 0.8 : second ? 0.55 : 0.7);
    if (s.style === 'swing' && r() < 0.3) this.playChord(at(3.5), s, next, 0.5 * beat, 0.5);
    // Bass.
    const tones = INTERVALS[chord[1]];
    const bassRoot = root <= 40 ? root + 12 : root;
    if (s.style === 'swing') {
      const nextRoot = s.key + next[0];
      const walk = [bassRoot, bassRoot + tones[1 + Math.floor(r() * 2)], bassRoot + (r() < 0.5 ? tones[2] : 12), nextRoot + (r() < 0.5 ? -1 : 1)];
      walk.forEach((p, i) => this.bass(at(i), p, beat * 0.9, i === 0 ? 1 : 0.8));
    } else if (s.style === 'bossa') {
      this.bass(at(0), bassRoot, beat * 1.4, 1);
      this.bass(at(1.5), bassRoot + 7, beat * 0.45, 0.8);
      this.bass(at(2), bassRoot + 7, beat * 1.4, 0.85);
      this.bass(at(3.5), bassRoot, beat * 0.45, 0.8);
    } else {
      this.bass(at(0), bassRoot, beat * 2.5, 1);
      if (r() < 0.6) this.bass(at(2.5), bassRoot + (r() < 0.5 ? 7 : 12), beat * 1.2, 0.7);
    }
    // Drums.
    this.drums(t, s, beat);
    // Melody.
    for (const n of melody) {
      const p = second && s.lead !== 'trumpet' ? n.pitch - 12 : n.pitch;
      if (second && r() < 0.15) continue; // breathe a little more the second time
      this.lead(at(n.beat), s.lead, p, n.dur * beat);
    }
  }

  // ---------------------------------------------------------------- voices

  private dest(): GainNode {
    return this.songGain ?? this.out;
  }

  private voicing(s: Song, chord: Chord): number[] {
    const pcs = [INTERVALS[chord[1]][1], INTERVALS[chord[1]][3], ...COLOR[chord[1]].slice(0, 1), INTERVALS[chord[1]][2]]
      .map((i) => (s.key + chord[0] + i) % 12);
    const prev = this.lastVoicing.length ? this.lastVoicing : [55, 59, 62, 65];
    // Smooth voice leading: each tone takes the octave closest to the previous voice.
    const out = pcs.map((pc, i) => {
      const target = prev[Math.min(i, prev.length - 1)];
      let best = pc + 48;
      for (let o = 36; o <= 72; o += 12) if (Math.abs(pc + o - target) < Math.abs(best - target)) best = pc + o;
      return Math.max(50, Math.min(72, best));
    }).sort((a, b) => a - b);
    this.lastVoicing = out;
    return out;
  }

  private playChord(t: number, s: Song, chord: Chord, dur: number, vel: number): void {
    for (const p of this.voicing(s, chord)) this.ep(t, p, dur, vel);
  }

  /** Electric piano: two-operator FM with a decaying bell. */
  private ep(t: number, pitch: number, dur: number, vel: number): void {
    const ctx = this.ctx;
    const f = midiHz(pitch);
    const car = ctx.createOscillator();
    car.frequency.value = f;
    const mod = ctx.createOscillator();
    mod.frequency.value = f;
    const idx = ctx.createGain();
    idx.gain.setValueAtTime(f * 1.6 * vel, t);
    idx.gain.exponentialRampToValueAtTime(f * 0.15, t + 0.9);
    mod.connect(idx);
    idx.connect(car.frequency);
    const g = ctx.createGain();
    const peak = 0.05 * vel;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    g.gain.exponentialRampToValueAtTime(peak * 0.35, t + 0.6);
    g.gain.setTargetAtTime(0.0001, t + Math.max(0.1, dur), 0.12);
    car.connect(g);
    g.connect(this.pan);
    const send = ctx.createGain();
    send.gain.value = 0.35;
    g.connect(send);
    send.connect(this.wet);
    car.start(t); mod.start(t);
    const end = t + dur + 0.8;
    car.stop(end); mod.stop(end);
  }

  private bass(t: number, pitch: number, dur: number, vel: number): void {
    const ctx = this.ctx;
    const f = midiHz(pitch);
    const o1 = ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.value = f;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = f / 2;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(320, t + 0.25);
    const g = ctx.createGain();
    const peak = 0.22 * vel;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.01);
    g.gain.exponentialRampToValueAtTime(peak * 0.4, t + 0.3);
    g.gain.setTargetAtTime(0.0001, t + dur, 0.05);
    const sub = ctx.createGain();
    sub.gain.value = 0.6;
    o1.connect(lp);
    o2.connect(sub);
    sub.connect(lp);
    lp.connect(g);
    g.connect(this.dest());
    o1.start(t); o2.start(t);
    o1.stop(t + dur + 0.4); o2.stop(t + dur + 0.4);
  }

  private noiseHit(t: number, dur: number, peak: number, type: BiquadFilterType, freq: number, q: number, attack = 0.002, wet = 0.15): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    const bq = ctx.createBiquadFilter();
    bq.type = type;
    bq.frequency.value = freq;
    bq.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
    src.connect(bq);
    bq.connect(g);
    g.connect(this.dest());
    if (wet > 0) {
      const send = ctx.createGain();
      send.gain.value = wet;
      g.connect(send);
      send.connect(this.wet);
    }
    src.start(t, this.rand() * 1.5);
    src.stop(t + attack + dur + 0.05);
  }

  private kick(t: number, vel: number): void {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25 * vel, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.connect(g);
    g.connect(this.dest());
    o.start(t);
    o.stop(t + 0.35);
  }

  private drums(t: number, s: Song, beat: number): void {
    const r = this.rand;
    const at = (b: number) => t + this.swing(s, b) * beat;
    if (s.style === 'swing') {
      for (const b of [0, 1, 1.5, 2, 3, 3.5]) this.noiseHit(at(b), 0.25, 0.025 * (b % 1 ? 0.7 : 1), 'highpass', 7000, 0.7);
      for (const b of [1, 3]) {
        this.noiseHit(at(b), 0.18, 0.04, 'bandpass', 3200, 0.8, 0.03); // brush swish
        this.noiseHit(at(b), 0.04, 0.02, 'highpass', 5000, 0.5); // hi-hat foot
      }
      if (r() < 0.4) this.kick(at(0), 0.4);
    } else if (s.style === 'bossa') {
      for (let b = 0; b < 4; b += 0.5) this.noiseHit(at(b), 0.06, b % 1 ? 0.012 : 0.018, 'highpass', 8000, 0.5, 0.002, 0.05);
      for (const b of [0, 1.5, 3]) this.noiseHit(at(b), 0.035, 0.05, 'bandpass', 1800, 6, 0.001, 0.1); // rim click
      this.kick(at(0), 0.55);
      this.kick(at(2), 0.45);
    } else {
      this.kick(at(0), 0.8);
      this.kick(at(2.5), 0.55);
      for (const b of [1, 3]) this.noiseHit(at(b), 0.16, 0.07, 'bandpass', 1800, 0.9, 0.002, 0.2);
      for (let b = 0; b < 4; b += 0.5) this.noiseHit(at(b + 0.02), 0.05, 0.012 + r() * 0.01, 'highpass', 8500, 0.5, 0.002, 0.05);
    }
  }

  private lead(t: number, kind: Lead, pitch: number, dur: number): void {
    const ctx = this.ctx;
    const f = midiHz(pitch);
    const g = ctx.createGain();
    const send = ctx.createGain();
    send.gain.value = 0.5;
    g.connect(this.dest());
    g.connect(send);
    send.connect(this.wet);
    const end = t + dur + 1.6;
    if (kind === 'vibes') {
      const o1 = ctx.createOscillator();
      o1.frequency.value = f;
      const o2 = ctx.createOscillator();
      o2.frequency.value = f * 4;
      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.25, t);
      g2.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      o2.connect(g2);
      g2.connect(g);
      o1.connect(g);
      // Tremolo, like a vibraphone's spinning fans.
      const trem = ctx.createOscillator();
      trem.frequency.value = 5.2;
      const tg = ctx.createGain();
      tg.gain.value = 0.025;
      trem.connect(tg);
      tg.connect(g.gain);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.085, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.03, t + 0.5);
      g.gain.setTargetAtTime(0.0001, t + Math.max(dur, 0.3), 0.35);
      for (const o of [o1, o2, trem]) { o.start(t); o.stop(end); }
    } else if (kind === 'trumpet') {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const vib = ctx.createOscillator();
      vib.frequency.value = 5.5;
      const vg = ctx.createGain();
      vg.gain.setValueAtTime(0, t);
      vg.gain.linearRampToValueAtTime(f * 0.012, t + Math.min(0.4, dur));
      vib.connect(vg);
      vg.connect(o.frequency);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(700, t);
      lp.frequency.linearRampToValueAtTime(1500, t + 0.06);
      lp.Q.value = 2;
      const bp = ctx.createBiquadFilter(); // harmon-mute nasal formant
      bp.type = 'peaking';
      bp.frequency.value = 1700;
      bp.gain.value = 9;
      bp.Q.value = 3;
      o.connect(lp);
      lp.connect(bp);
      bp.connect(g);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.045, t + 0.035);
      g.gain.setValueAtTime(0.04, t + Math.max(0.05, dur * 0.9));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
      for (const x of [o, vib]) { x.start(t); x.stop(t + dur + 0.2); }
    } else {
      const o = ctx.createOscillator();
      o.frequency.value = f * 2 > 1500 ? f : f * 2;
      const vib = ctx.createOscillator();
      vib.frequency.value = 4.8;
      const vg = ctx.createGain();
      vg.gain.value = f * 0.008;
      vib.connect(vg);
      vg.connect(o.frequency);
      o.connect(g);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.06, t + 0.05);
      g.gain.setValueAtTime(0.055, t + Math.max(0.06, dur * 0.85));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);
      for (const x of [o, vib]) { x.start(t); x.stop(t + dur + 0.25); }
      this.noiseHit(t, 0.08, 0.008, 'bandpass', o.frequency.value * 2, 1, 0.02, 0.3); // breath
    }
  }
}

/** A soft hall reverb from a synthesized impulse response. */
export function makeReverb(ctx: AudioContext): ConvolverNode {
  const len = Math.floor(ctx.sampleRate * 2.6);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    let seed = 777 + ch * 31;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const n = seed / 2147483648 - 1;
      lp = lp * 0.55 + n * 0.45; // darken the tail
      d[i] = lp * Math.exp(-3.2 * (i / ctx.sampleRate)) * (i < ctx.sampleRate * 0.01 ? i / (ctx.sampleRate * 0.01) : 1);
    }
  }
  const c = ctx.createConvolver();
  c.buffer = ir;
  return c;
}
