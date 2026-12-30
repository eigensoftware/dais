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
    },
    companies: ['#2f62c9', '#8a4f9e', '#2f8a72', '#b8466a', '#54618c', '#6f7f2f'],
  },
};

export const companyColor = (theme: ThemeName, index: number): string => {
  const list = THEMES[theme].companies;
  return list[index % list.length];
};
