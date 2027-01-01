import type { ThemeName } from '../types';

/**
 * Every sound of the floor, made from oscillators and filtered noise. No audio file and no engine state here:
 * a voice only needs a context, an output and a start time, so an `OfflineAudioContext` can render it as well.
 */

/** What the floor says. Both themes use the same intervals, and each one has its own instruments. */
export type Cue = 'gate' | 'resolve' | 'low' | 'shimmer' | 'gong';

/** One struck instrument. It builds its nodes into the bench, and the bench knows when it is silent. */
export type Strike = (b: Bench) => void;

interface Shape {
  attack?: number;
  /** Seconds to fall to one thousandth. */
  decay: number;
  delay?: number;
  type?: OscillatorType;
  /** Cents. Two partials a few cents apart beat slowly, as real metal does. */
  detune?: number;
  /** The pitch falls from this many times the frequency, for the knock of a mallet. */
  drop?: number;
}

const SILENCE = 0.0001;

/** The nodes of one voice. All of them end on their own. */
export class Bench {
  readonly sources: AudioScheduledSourceNode[] = [];
  /** The source that stops last. The voice is over when it ends. */
  last: AudioScheduledSourceNode | null = null;
  private end = 0;

  constructor(readonly ctx: BaseAudioContext, readonly out: AudioNode, readonly at: number, private noise: AudioBuffer) {}

  partial(freq: number, peak: number, o: Shape, into: AudioNode = this.out): void {
    const osc = this.ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    const t = this.at + (o.delay ?? 0);
    osc.frequency.setValueAtTime(freq * (o.drop ?? 1), t);
    if (o.drop) osc.frequency.exponentialRampToValueAtTime(freq, t + 0.05);
    osc.detune.value = o.detune ?? 0;
    osc.connect(this.envelope(t, peak, o, into));
    this.run(osc, t, o);
  }

  /** A breath of noise through one filter. */
  hiss(peak: number, filter: { type: BiquadFilterType; freq: number; q?: number; to?: number }, o: Shape, into: AudioNode = this.out): void {
    const t = this.at + (o.delay ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = this.filter(filter.type, filter.freq, filter.q);
    if (filter.to) {
      f.frequency.setValueAtTime(filter.freq, t);
      f.frequency.exponentialRampToValueAtTime(filter.to, t + (o.attack ?? 0.004) + o.decay * 0.6);
    }
    src.connect(f).connect(this.envelope(t, peak, o, into));
    this.run(src, t, o);
  }

  filter(type: BiquadFilterType, freq: number, q = 0.7, into?: AudioNode): BiquadFilterNode {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    if (into) f.connect(into);
    return f;
  }

  private envelope(t: number, peak: number, o: Shape, into: AudioNode): GainNode {
    const g = this.ctx.createGain();
    const attack = o.attack ?? 0.004;
    g.gain.setValueAtTime(SILENCE, t);
    g.gain.exponentialRampToValueAtTime(Math.max(SILENCE, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(SILENCE, t + attack + o.decay);
    g.connect(into);
    return g;
  }

  private run(src: AudioScheduledSourceNode, t: number, o: Shape): void {
    const stop = t + (o.attack ?? 0.004) + o.decay + 0.02;
    src.start(t);
    src.stop(stop);
    this.sources.push(src);
    if (stop <= this.end) return;
    this.end = stop;
    this.last = src;
  }
}

/** Two seconds of white noise. Each context needs its own. */
export function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// ------------------------------------------------------------------ instruments
const glass = (f: number, v = 1): Strike => (b) => {
  b.partial(f, 0.15 * v, { attack: 0.012, decay: 1.5 });
  b.partial(f * 2.76, 0.03 * v, { attack: 0.006, decay: 0.7 });
  b.partial(f * 5.4, 0.01 * v, { decay: 0.24 });
};

const sineBell = (f: number, v = 1): Strike => (b) => {
  b.partial(f, 0.13 * v, { decay: 2.1 });
  b.partial(f * 2, 0.045 * v, { decay: 1.3 });
  b.partial(f * 3.01, 0.018 * v, { decay: 0.7 });
};

/** Breath under a low sine: bad news, but not an alarm. */
const lowGlass = (f: number): Strike => (b) => {
  const soft = b.filter('lowpass', 520, 0.5, b.out);
  b.partial(f, 0.2, { attack: 0.05, decay: 1.5 }, soft);
  b.partial(f / 2, 0.16, { attack: 0.07, decay: 1.7 }, soft);
  b.partial(f, 0.05, { attack: 0.05, decay: 1, type: 'triangle', detune: 6 }, soft);
};

const marimba = (f: number, v = 1): Strike => (b) => {
  b.partial(f, 0.24 * v, { decay: 0.85, drop: 1.03 });
  b.partial(f * 3.93, 0.05 * v, { decay: 0.2 });
  b.partial(f * 9.2, 0.014 * v, { decay: 0.06 });
  b.hiss(0.035 * v, { type: 'bandpass', freq: 900, q: 1.2 }, { attack: 0.001, decay: 0.03 });
};

const lowMarimba = (f: number): Strike => (b) => {
  b.partial(f, 0.28, { attack: 0.012, decay: 1.2, drop: 1.05 });
  b.partial(f / 2, 0.14, { attack: 0.02, decay: 1.1 });
  b.hiss(0.05, { type: 'lowpass', freq: 380 }, { attack: 0.002, decay: 0.09 });
};

const woodTap: Strike = (b) => {
  b.partial(410, 0.1, { attack: 0.001, decay: 0.07, drop: 1.7 });
  b.hiss(0.11, { type: 'bandpass', freq: 1350, q: 2.4 }, { attack: 0.001, decay: 0.045 });
};

/** A sheet slides over another one: three uneven strokes. */
const paper: Strike = (b) => {
  for (const [delay, peak, decay] of [[0, 0.035, 0.13], [0.07, 0.022, 0.09], [0.14, 0.045, 0.24]]) {
    b.hiss(peak, { type: 'bandpass', freq: 3100, q: 0.6, to: 5200 }, { attack: 0.03, decay, delay });
  }
};

const brassBell = (f: number, v = 1): Strike => (b) => {
  for (const [ratio, peak, decay] of [[1, 0.1, 1.5], [2.01, 0.055, 1.1], [2.98, 0.035, 0.75], [4.2, 0.02, 0.45], [5.43, 0.012, 0.3]]) b.partial(f * ratio, peak * v, { decay });
};

/**
 * A large gong. The low partials speak first and beat in pairs. The high ones bloom after the strike, because
 * the metal needs time to spread the energy, and a deep sine swells below all of them.
 */
const gong = (theme: ThemeName): Strike => (b) => {
  const loft = theme === 'loft';
  const root = loft ? 87 : 98;
  const tone = b.filter('lowpass', loft ? 2300 : 3600, 0.4, b.out);
  const body: [ratio: number, peak: number, attack: number, decay: number][] = [
    [1, 0.15, 0.01, 6.5], [1.47, 0.1, 0.02, 5.6], [2.09, 0.075, 0.05, 4.8], [2.56, 0.06, 0.09, 4.1],
    [3.39, 0.045, 0.16, 3.3], [4.08, 0.034, 0.24, 2.7], [5.21, 0.024, 0.32, 2.1], [6.74, 0.015, 0.4, 1.6],
  ];
  for (const [ratio, peak, attack, decay] of body) {
    b.partial(root * ratio, peak, { attack, decay }, tone);
    if (ratio < 3) b.partial(root * ratio, peak * 0.6, { attack: attack * 1.4, decay: decay * 0.9, detune: 9 }, tone);
  }
  b.partial(root / 2, 0.24, { attack: 0.55, decay: 5.8 });
  // The soft mallet, then the wash of the rim.
  b.hiss(0.09, { type: 'lowpass', freq: 420 }, { attack: 0.003, decay: 0.16 }, tone);
  b.hiss(0.02, { type: 'bandpass', freq: 1500, q: 0.5, to: 700 }, { attack: 0.45, decay: 1.9 }, tone);
};

// ------------------------------------------------------------------ scores
/** Semitones above the root, and seconds after the start. Both themes play these. */
const SCORE: Record<Exclude<Cue, 'gong'>, [step: number, delay: number][]> = {
  gate: [[0, 0], [7, 0.14]],
  // The fourth falls to the third over the root: a question, and its answer.
  resolve: [[5, 0], [4, 0.2], [-12, 0.2]],
  low: [[-12, 0]],
  shimmer: [[12, 0], [16, 0.07], [19, 0.14], [24, 0.21]],
};
const ROOT: Record<ThemeName, number> = { obsidian: 392, loft: 293.66 };

/** The voices of one cue, each with its delay in seconds. */
export function score(cue: Cue, theme: ThemeName): { strike: Strike; delay: number }[] {
  if (cue === 'gong') return [{ strike: gong(theme), delay: 0 }];
  const loft = theme === 'loft';
  const notes = SCORE[cue].map(([step, delay], i) => {
    const f = ROOT[theme] * 2 ** (step / 12);
    const strike = cue === 'low' ? (loft ? lowMarimba(f) : lowGlass(f))
      : cue === 'shimmer' ? (loft ? brassBell(f, 0.62) : sineBell(f, 0.7))
        : loft ? marimba(f) : cue === 'resolve' && i > 0 ? sineBell(f) : glass(f);
    return { strike, delay };
  });
  if (loft && cue === 'gate') return [{ strike: woodTap, delay: 0 }, ...notes.map((n) => ({ ...n, delay: n.delay + 0.05 }))];
  if (loft && cue === 'resolve') return [{ strike: paper, delay: 0 }, ...notes.map((n) => ({ ...n, delay: n.delay + 0.1 }))];
  return notes;
}

/** The quiet room tone of the dark floor: an open fifth that drifts behind a slow filter. It runs until somebody stops it. */
export function pad(ctx: BaseAudioContext, out: AudioNode): AudioScheduledSourceNode[] {
  const root = ROOT.obsidian / 4;
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 420;
  f.connect(out);
  const osc = (freq: number, detune: number, type: OscillatorType, peak: number, into: AudioNode | AudioParam) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.detune.value = detune;
    const g = ctx.createGain();
    g.gain.value = peak;
    o.connect(g);
    if (into instanceof AudioParam) g.connect(into);
    else g.connect(into);
    o.start();
    return o;
  };
  return [osc(root, -4, 'triangle', 0.4, f), osc(root, 5, 'sine', 0.4, f), osc(root * 1.5, 3, 'sine', 0.26, f), osc(root * 3, -6, 'sine', 0.06, f), osc(0.06, 0, 'sine', 150, f.frequency)];
}
