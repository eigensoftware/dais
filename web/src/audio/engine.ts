import type { Moment, MomentKind } from '../model/moments';
import type { ThemeName } from '../types';
import { Bench, noiseBuffer, pad, score, type Cue } from './voices';

/** The room tone counts as one of them. */
const MAX_VOICES = 8;
/** Seconds between the starts of two event sounds. */
const SPACING = 0.4;
/** More than this is old news when its turn comes. */
const MAX_QUEUE = 3;
const VOLUME = 0.6;
const PAD_LEVEL = 0.03;
const FADE = 0.02;
/** Every sound starts this much later, so that a voice that gives up its place is silent by then. */
const LEAD = FADE + 0.005;
/** A hard pan puts the sound in one ear only, and that is unpleasant with headphones. */
const WIDTH = 0.85;

const CUES: Partial<Record<MomentKind, Cue>> = {
  'gate-opened': 'gate', approved: 'resolve', greenlit: 'resolve', rejected: 'low', 'run-failed': 'low', shipped: 'shimmer',
};
const WEIGHT: Record<Cue, number> = { gong: 4, shimmer: 3, resolve: 2, gate: 1, low: 0 };

interface Voice {
  gain: GainNode;
  pan: StereoPannerNode;
  sources: AudioScheduledSourceNode[];
}

/**
 * The sound of the floor. It is off until the founder turns it on, and the audio context starts only inside a
 * click or a key press. Everything that plays goes through one queue, so a busy tick never turns into noise.
 */
export class Soundscape {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  /** Oldest first. */
  private voices: Voice[] = [];
  private room: Voice | null = null;
  private queue: { cue: Cue; pan: number }[] = [];
  private timer = 0;
  private nextAt = 0;
  private sleep = 0;

  constructor(private on: boolean, private theme: ThemeName) {
    // A remembered "on" still waits for the first gesture. The browser can also stop the context later.
    const gesture = () => { if (this.on && this.ctx?.state !== 'running') this.wake(); };
    addEventListener('pointerup', gesture, true);
    addEventListener('keydown', gesture, true);
    document.addEventListener('visibilitychange', () => this.levelRoom());
  }

  get enabled(): boolean { return this.on; }
  /** Voices that sound now. For the debug console. */
  get active(): number { return this.voices.length + (this.room ? 1 : 0); }

  /** Call it from a click or a key press. */
  toggle(on = !this.on): boolean {
    this.on = on;
    if (on) this.wake();
    else this.hush();
    return on;
  }

  setTheme(theme: ThemeName): void {
    this.theme = theme;
    if (this.running) this.tuneRoom();
  }

  /** Something happened on the floor. `pan` is the place of the company in the picture, from -1 to 1. */
  hear(m: Moment, pan: number): void {
    const cue = CUES[m.kind];
    if (cue) this.play(cue, pan);
  }

  /** The large gong, for a day worth one. */
  playGong(pan = 0): boolean {
    if (this.play('gong', pan)) return true;
    console.info('dais: the sound is off. Press M on the page, then call playGong() again.');
    return false;
  }

  /** False when the sound is off or still waits for a gesture. */
  play(cue: Cue, pan = 0): boolean {
    if (!this.running) return false;
    // Two companies with the same news at the same time need one sound.
    if (!this.queue.some((q) => q.cue === cue)) this.queue.push({ cue, pan });
    if (this.queue.length > MAX_QUEUE) {
      const least = this.queue.reduce((a, b) => (WEIGHT[b.cue] < WEIGHT[a.cue] ? b : a));
      this.queue.splice(this.queue.indexOf(least), 1);
    }
    this.pump();
    return true;
  }

  // ------------------------------------------------------------------ context
  private get running(): boolean {
    return this.on && this.ctx?.state === 'running';
  }

  private wake(): void {
    clearTimeout(this.sleep);
    // Only a real gesture can start audio. Some keys, for example Escape, do not count as one.
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    if (!this.ctx) {
      const ctx = new AudioContext();
      const limit = ctx.createDynamicsCompressor();
      limit.threshold.value = -14;
      limit.ratio.value = 6;
      limit.connect(ctx.destination);
      this.master = ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(limit);
      this.noise = noiseBuffer(ctx);
      this.ctx = ctx;
    }
    const { ctx } = this;
    void ctx.resume().then(() => {
      if (!this.running) return;
      this.master!.gain.setTargetAtTime(VOLUME, ctx.currentTime, 0.08);
      this.tuneRoom();
    }, () => { /* the next gesture tries again */ });
  }

  private hush(): void {
    clearTimeout(this.timer);
    this.timer = 0;
    this.queue = [];
    const { ctx } = this;
    if (!ctx) return;
    this.master!.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
    for (const v of [...this.voices]) this.release(v, 0.2);
    this.closeRoom(0.2);
    // A context without work still keeps the audio device awake.
    clearTimeout(this.sleep);
    this.sleep = window.setTimeout(() => { if (!this.on) void ctx.suspend(); }, 400);
  }

  // ------------------------------------------------------------------ voices
  private pump(): void {
    if (this.timer || !this.queue.length) return;
    // Even without a wait this runs after the current batch of moments, so the queue can weigh all of them.
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (!this.running) { this.queue = []; return; }
      const now = this.ctx!.currentTime;
      if (now >= this.nextAt) {
        const { cue, pan } = this.queue.shift()!;
        this.nextAt = now + SPACING;
        for (const { strike, delay } of score(cue, this.theme)) this.strike(strike, pan, now + LEAD + delay);
      }
      this.pump();
    }, Math.max(0, (this.nextAt - this.ctx!.currentTime) * 1000));
  }

  private strike(strike: (b: Bench) => void, pan: number, at: number): void {
    const ctx = this.ctx!;
    // The oldest one is the quietest one.
    if (this.active >= MAX_VOICES) this.release(this.voices[0], FADE);
    const voice = this.voice(pan);
    const bench = new Bench(ctx, voice.gain, at, this.noise!);
    strike(bench);
    voice.sources = bench.sources;
    this.voices.push(voice);
    bench.last!.onended = () => {
      this.voices = this.voices.filter((v) => v !== voice);
      voice.pan.disconnect();
    };
  }

  private voice(pan: number): Voice {
    const ctx = this.ctx!;
    const gain = ctx.createGain();
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan)) * WIDTH;
    gain.connect(p).connect(this.master!);
    return { gain, pan: p, sources: [] };
  }

  /** Fade a voice out and give its place away. */
  private release(v: Voice, fade: number): void {
    const now = this.ctx!.currentTime;
    this.voices = this.voices.filter((x) => x !== v);
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setValueAtTime(v.gain.gain.value, now);
    v.gain.gain.linearRampToValueAtTime(0, now + fade);
    for (const s of v.sources) s.stop(now + fade);
  }

  // ------------------------------------------------------------------ room tone
  /** Only the dark floor hums. The pale one has daylight. */
  private tuneRoom(): void {
    if (this.theme !== 'obsidian') return this.closeRoom(1);
    if (this.room) return;
    if (this.active >= MAX_VOICES) this.release(this.voices[0], FADE);
    this.room = this.voice(0);
    this.room.gain.gain.value = 0;
    const { pan } = this.room;
    this.room.sources = pad(this.ctx!, this.room.gain);
    this.room.sources[0].onended = () => pan.disconnect();
    this.levelRoom();
  }

  /** Nobody wants a hum from a tab in the background. */
  private levelRoom(): void {
    if (this.room) this.room.gain.gain.setTargetAtTime(document.hidden ? 0 : PAD_LEVEL, this.ctx!.currentTime, document.hidden ? 0.3 : 1.6);
  }

  private closeRoom(fade: number): void {
    if (!this.room) return;
    this.release(this.room, fade);
    this.room = null;
  }
}
