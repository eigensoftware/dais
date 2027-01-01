import * as THREE from 'three';
import type { ThemeName } from '../types';
import type { WingKind } from '../model/company';

/** Two complete looks. The builders read this spec and also branch on `name` for their geometry. */
export interface ThemeSpec {
  name: ThemeName;
  toneMapping: THREE.ToneMapping;
  exposure: number;
  background: [string, string, string];
  fog: { color: string; near: number; far: number } | null;
  envIntensity: number;
  hemi: { sky: string; ground: string; intensity: number };
  key: { color: string; intensity: number; position: [number, number, number]; shadow: number; radius: number };
  fill: { color: string; intensity: number; position: [number, number, number] };
  rim: { color: string; intensity: number; position: [number, number, number] };
  bloom: { strength: number; radius: number; threshold: number };
  /** Fresnel rim painted on characters, so they separate from the floor. */
  characterRim: { color: string; strength: number };
  glow: { calm: string; attention: string; cooling: string; danger: string; done: string };
  /** Multiplier on emissive colors. Values above 1 feed the bloom pass. */
  glowGain: number;
  accents: Record<WingKind, string[]>;
  /** One color per company, in portfolio order. None of them is close to the attention color. */
  companies: string[];
}

export const THEMES: Record<ThemeName, ThemeSpec> = {
  obsidian: {
    name: 'obsidian',
    toneMapping: THREE.ACESFilmicToneMapping,
    exposure: 1.18,
    background: ['#070b13', '#0d1522', '#101a29'],
    fog: { color: '#0b121d', near: 42, far: 92 },
    envIntensity: 0.75,
    hemi: { sky: '#7f9cc8', ground: '#0b0f17', intensity: 0.75 },
    key: { color: '#dbe7ff', intensity: 2.5, position: [-14, 24, 10], shadow: 0.9, radius: 3 },
    fill: { color: '#ffc58f', intensity: 0.55, position: [18, 12, 16] },
    rim: { color: '#8fcaff', intensity: 0.7, position: [6, 10, -24] },
    bloom: { strength: 0.42, radius: 0.62, threshold: 0.92 },
    characterRim: { color: '#6fbfea', strength: 0.3 },
    glow: { calm: '#3fc8f4', attention: '#ffad2b', cooling: '#8fdcff', danger: '#ff5a4d', done: '#3fe0a0' },
    glowGain: 2.1,
    accents: {
      coding: ['#35c2f5', '#5a8dff', '#4fe0e6'],
      marketing: ['#ff6f91', '#ff8a70', '#e07bff'],
      support: ['#38dca0', '#7fe08a', '#2fd0c0'],
      ops: ['#9d8bff', '#6f9bff', '#c58bff'],
      advisory: ['#c9d6ee', '#a9c0e0', '#dcd2f0'],
      gm: ['#e8c77b', '#d4b483', '#f0d699'],
    },
    companies: ['#48c8f7', '#b08cff', '#49dfa6', '#ff86a4', '#7f9dff', '#8fe3df'],
  },
  loft: {
    name: 'loft',
    toneMapping: THREE.NeutralToneMapping,
    exposure: 0.98,
    background: ['#8fc3da', '#cfe3e2', '#f0dfc4'],
    fog: { color: '#eee6d6', near: 60, far: 140 },
    envIntensity: 0.3,
    hemi: { sky: '#dcecff', ground: '#d9a873', intensity: 0.7 },
    key: { color: '#ffe2b4', intensity: 2.7, position: [-15, 23, 7], shadow: 0.88, radius: 2.2 },
    fill: { color: '#cfe4ff', intensity: 0.3, position: [16, 14, 14] },
    rim: { color: '#ffd9a8', intensity: 0.3, position: [4, 9, -22] },
    bloom: { strength: 0.08, radius: 0.45, threshold: 1.0 },
    characterRim: { color: '#fff0d2', strength: 0.1 },
    glow: { calm: '#e2b45a', attention: '#ff9400', cooling: '#4aa8dd', danger: '#d8432c', done: '#4f9a5b' },
    glowGain: 1.15,
    accents: {
      coding: ['#2f62c9', '#2b8aa3', '#5a55c0'],
      marketing: ['#cf5f3c', '#d98236', '#b8496a'],
      support: ['#6d9a63', '#3f8f7c', '#93a044'],
      ops: ['#7a4f92', '#8a5a3c', '#54618c'],
      advisory: ['#b3832f', '#86684a', '#a35c4a'],
      gm: ['#9b6b2f', '#7c5528', '#b07b38'],
    },
    companies: ['#2f62c9', '#8a4f9e', '#2f8a72', '#b8466a', '#54618c', '#6f7f2f'],
  },
};

// ------------------------------------------------------------------ daylight
/** The light of one moment of the day, ready for the lamps. */
export interface Daylight {
  /** Toward the sun. Length 1. */
  sun: THREE.Vector3;
  key: { color: THREE.Color; intensity: number };
  hemi: { sky: THREE.Color; intensity: number };
  fill: { color: THREE.Color; intensity: number };
  rim: { intensity: number };
}

/**
 * How the light differs from the design of the theme, which is the light of midday. `swing` and `lift` turn the
 * sun in radians. Numbers after a color are gains. They stay near 1, because the engraved names need their contrast.
 */
interface DayStop { hour: number; swing: number; lift: number; key: [string, number]; sky: [string, number]; fill: [string, number]; rim: number }

const midday = (t: ThemeName, hour: number, swing: number): DayStop => {
  const { key, hemi, fill } = THEMES[t];
  return { hour, swing, lift: 0, key: [key.color, 1], sky: [hemi.sky, 1], fill: [fill.color, 1], rim: 1 };
};

const DAY: Record<ThemeName, DayStop[]> = {
  obsidian: [
    { hour: 4.5, swing: 0.1, lift: 0.04, key: ['#9dbcff', 0.6], sky: ['#5c84d6', 0.85], fill: ['#ffb877', 1.35], rim: 0.9 },
    { hour: 7, swing: -0.45, lift: -0.3, key: ['#ffdcb8', 0.88], sky: ['#8ea6c8', 0.95], fill: ['#ffc58f', 1], rim: 1.1 },
    midday('obsidian', 10.5, -0.12),
    midday('obsidian', 14.5, 0.12),
    { hour: 17.5, swing: 0.45, lift: -0.32, key: ['#ffc48a', 0.95], sky: ['#8c92bc', 0.95], fill: ['#ffb877', 1.3], rim: 1.1 },
    { hour: 20.5, swing: 0.3, lift: 0.04, key: ['#9dbcff', 0.6], sky: ['#5c84d6', 0.85], fill: ['#ffb877', 1.35], rim: 0.9 },
  ],
  loft: [
    { hour: 4.5, swing: 0.1, lift: 0.04, key: ['#d3deff', 0.62], sky: ['#c3d3f2', 0.88], fill: ['#ffcf96', 2], rim: 1.3 },
    { hour: 7, swing: -0.45, lift: -0.3, key: ['#ffd2a0', 0.95], sky: ['#ffeeda', 1], fill: ['#cfe4ff', 1.1], rim: 1.2 },
    midday('loft', 10.5, -0.12),
    midday('loft', 14.5, 0.12),
    { hour: 17.5, swing: 0.45, lift: -0.32, key: ['#ffbe74', 0.98], sky: ['#ffe2c4', 1], fill: ['#d9d8f5', 1.1], rim: 1.5 },
    { hour: 20.5, swing: 0.3, lift: 0.04, key: ['#d3deff', 0.62], sky: ['#c3d3f2', 0.88], fill: ['#ffcf96', 2], rim: 1.3 },
  ],
};

/** The light at an hour from 0 to 24. Parts of an hour count, and the night joins the evening to the morning. */
export function daylight(theme: ThemeName, hour: number): Daylight {
  const spec = THEMES[theme];
  const stops = DAY[theme];
  const h = ((hour % 24) + 24) % 24;
  const next = stops.findIndex((s) => s.hour > h);
  const b = stops[Math.max(0, next)];
  const a = stops[next > 0 ? next - 1 : stops.length - 1];
  const gap = (b.hour - a.hour + 24) % 24;
  const k = THREE.MathUtils.smoothstep(((h - a.hour + 24) % 24) / gap, 0, 1);
  const mix = (x: number, y: number) => x + (y - x) * k;
  const tint = (x: string, y: string) => new THREE.Color(x).lerp(new THREE.Color(y), k);
  const at = new THREE.Spherical().setFromVector3(new THREE.Vector3(...spec.key.position));
  return {
    sun: new THREE.Vector3().setFromSphericalCoords(1, at.phi - mix(a.lift, b.lift), at.theta + mix(a.swing, b.swing)),
    key: { color: tint(a.key[0], b.key[0]), intensity: spec.key.intensity * mix(a.key[1], b.key[1]) },
    hemi: { sky: tint(a.sky[0], b.sky[0]), intensity: spec.hemi.intensity * mix(a.sky[1], b.sky[1]) },
    fill: { color: tint(a.fill[0], b.fill[0]), intensity: spec.fill.intensity * mix(a.fill[1], b.fill[1]) },
    rim: { intensity: spec.rim.intensity * mix(a.rim, b.rim) },
  };
}

/** The same rule as `in_quiet_hours` in harness/router.py. `23-7` goes over midnight. The end is not part of it. */
export function inQuietHours(spec: string | null | undefined, hour: number): boolean {
  const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(spec ?? '');
  if (!m) return false;
  const [start, end] = [Number(m[1]), Number(m[2])];
  if (start > 23 || end > 23 || start === end) return false;
  const h = Math.floor(((hour % 24) + 24) % 24);
  return start > end ? h >= start || h < end : h >= start && h < end;
}

export const companyColor = (theme: ThemeName, index: number): string => {
  const list = THEMES[theme].companies;
  return list[index % list.length];
};
