/**
 * Procedural sound effects: every sound is synthesized with Web Audio (no sample files).
 * Each effect schedules a few short-lived nodes into `out` starting at `t`.
 */

export type SfxName =
  | 'click' | 'build' | 'road' | 'zone' | 'place' | 'bulldoze' | 'error' | 'money' | 'chime' | 'alert' | 'fanfare'
  | 'news' | 'siren' | 'rumble' | 'wind' | 'fire' | 'zap' | 'crowd' | 'boom' | 'sad';

let noiseBuf: AudioBuffer | null = null;

/** Two seconds of white noise, shared by every noisy effect. */
export function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const len = ctx.sampleRate * 2;
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  let seed = 12345;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (seed / 0x3fffffff) - 1;
  }
  noiseBuf = b;
  return b;
}

function env(ctx: BaseAudioContext, out: AudioNode, t: number, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(out);
  return g;
}

function tone(ctx: BaseAudioContext, out: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number, attack = 0.005): void {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  o.connect(env(ctx, out, t, peak, attack, dur));
  o.start(t);
  o.stop(t + attack + dur + 0.05);
}

function noise(ctx: BaseAudioContext, out: AudioNode, t: number, dur: number, peak: number, filter: BiquadFilterType, f0: number, f1 = f0, q = 1, attack = 0.005): void {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  const bq = ctx.createBiquadFilter();
  bq.type = filter;
  bq.Q.value = q;
  bq.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) bq.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  src.connect(bq);
  bq.connect(env(ctx, out, t, peak, attack, dur));
  src.start(t, Math.random() * 1.5);
  src.stop(t + attack + dur + 0.05);
}

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

function bell(ctx: BaseAudioContext, out: AudioNode, t: number, note: number, peak: number, dur = 0.9): void {
  tone(ctx, out, t, 'sine', midi(note), midi(note), dur, peak, 0.004);
  tone(ctx, out, t, 'sine', midi(note) * 2.76, midi(note) * 2.76, dur * 0.4, peak * 0.25, 0.002);
}

/** Schedule one sound effect. */
export function playSfx(ctx: BaseAudioContext, out: AudioNode, name: SfxName, t = ctx.currentTime): void {
  switch (name) {
    case 'click':
      tone(ctx, out, t, 'triangle', 1400, 900, 0.035, 0.12, 0.002);
      break;
    case 'build':
      tone(ctx, out, t, 'sine', 150, 55, 0.18, 0.5);
      noise(ctx, out, t, 0.12, 0.18, 'lowpass', 900, 300);
      tone(ctx, out, t + 0.09, 'sine', 120, 50, 0.15, 0.3);
      break;
    case 'road':
      noise(ctx, out, t, 0.22, 0.16, 'bandpass', 1800, 700, 1.2);
      tone(ctx, out, t, 'sine', 110, 60, 0.12, 0.25);
      break;
    case 'zone':
      tone(ctx, out, t, 'triangle', 660, 660, 0.18, 0.14);
      tone(ctx, out, t + 0.05, 'triangle', 990, 990, 0.2, 0.1);
      break;
    case 'place':
      tone(ctx, out, t, 'sine', 300, 180, 0.1, 0.25);
      noise(ctx, out, t, 0.06, 0.1, 'highpass', 2500);
      break;
    case 'bulldoze':
      noise(ctx, out, t, 0.45, 0.35, 'lowpass', 2200, 250, 0.8);
      tone(ctx, out, t, 'sawtooth', 70, 45, 0.4, 0.12);
      noise(ctx, out, t + 0.12, 0.2, 0.15, 'bandpass', 900, 500, 3);
      break;
    case 'error':
      tone(ctx, out, t, 'square', 220, 220, 0.09, 0.08);
      tone(ctx, out, t + 0.11, 'square', 175, 175, 0.12, 0.08);
      break;
    case 'money':
      bell(ctx, out, t, 88, 0.12, 0.4);
      bell(ctx, out, t + 0.07, 93, 0.1, 0.5);
      break;
    case 'chime':
      bell(ctx, out, t, 76, 0.12);
      bell(ctx, out, t + 0.12, 80, 0.11);
      bell(ctx, out, t + 0.24, 83, 0.1, 1.2);
      break;
    case 'alert':
      for (let i = 0; i < 2; i++) {
        tone(ctx, out, t + i * 0.3, 'triangle', 880, 880, 0.12, 0.14);
        tone(ctx, out, t + i * 0.3 + 0.14, 'triangle', 660, 660, 0.12, 0.14);
      }
      break;
    case 'fanfare': {
      const notes = [60, 64, 67, 72, 76];
      notes.forEach((n, i) => {
        const tt = t + i * 0.11;
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = midi(n);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(800, tt);
        lp.frequency.linearRampToValueAtTime(2600, tt + 0.08);
        o.connect(lp);
        lp.connect(env(ctx, out, tt, 0.14, 0.02, i === notes.length - 1 ? 1.2 : 0.35));
        o.start(tt);
        o.stop(tt + 1.5);
      });
      break;
    }
    case 'news':
      tone(ctx, out, t, 'sine', 1046, 1046, 0.08, 0.06);
      tone(ctx, out, t + 0.09, 'sine', 1318, 1318, 0.12, 0.05);
      break;
    case 'siren': {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800;
      for (let i = 0; i < 3; i++) {
        o.frequency.setValueAtTime(600, t + i * 1.2);
        o.frequency.linearRampToValueAtTime(950, t + i * 1.2 + 0.6);
        o.frequency.linearRampToValueAtTime(600, t + i * 1.2 + 1.2);
      }
      o.connect(lp);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.13, t + 0.2);
      g.gain.setValueAtTime(0.13, t + 3.2);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
      lp.connect(g);
      g.connect(out);
      o.start(t);
      o.stop(t + 3.7);
      break;
    }
    case 'rumble':
      noise(ctx, out, t, 3, 0.6, 'lowpass', 140, 60, 0.7, 0.3);
      tone(ctx, out, t, 'sine', 38, 30, 2.8, 0.3, 0.3);
      break;
    case 'wind':
      noise(ctx, out, t, 3.5, 0.7, 'bandpass', 400, 1200, 2.5, 0.8);
      noise(ctx, out, t + 0.5, 3, 0.45, 'bandpass', 900, 300, 3, 0.8);
      break;
    case 'fire':
      noise(ctx, out, t, 1.6, 0.12, 'lowpass', 600, 400, 0.7, 0.2);
      for (let i = 0; i < 14; i++) noise(ctx, out, t + Math.random() * 1.6, 0.02, 0.15, 'highpass', 3000);
      break;
    case 'zap': {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(1600, t);
      o.frequency.exponentialRampToValueAtTime(180, t + 0.45);
      const vib = ctx.createOscillator();
      vib.frequency.value = 30;
      const vg = ctx.createGain();
      vg.gain.value = 60;
      vib.connect(vg);
      vg.connect(o.frequency);
      o.connect(env(ctx, out, t, 0.12, 0.005, 0.45));
      o.start(t); vib.start(t);
      o.stop(t + 0.55); vib.stop(t + 0.55);
      break;
    }
    case 'crowd':
      for (let i = 0; i < 4; i++) noise(ctx, out, t + i * 0.35, 0.6, 0.6, 'bandpass', 500 + Math.random() * 500, 400 + Math.random() * 600, 4, 0.15);
      break;
    case 'boom':
      noise(ctx, out, t, 0.9, 0.5, 'lowpass', 1200, 80, 0.6);
      tone(ctx, out, t, 'sine', 90, 30, 0.8, 0.5);
      break;
    case 'sad':
      tone(ctx, out, t, 'triangle', midi(67), midi(67), 0.3, 0.1);
      tone(ctx, out, t + 0.32, 'triangle', midi(63), midi(63), 0.3, 0.1);
      tone(ctx, out, t + 0.64, 'triangle', midi(60), midi(58), 0.9, 0.1);
      break;
  }
}
