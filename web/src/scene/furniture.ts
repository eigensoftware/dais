import * as THREE from 'three';
import { Batch, sector, type MatKey } from './batch';
import { rng } from './textures';
import type { Kit } from './kit';
import type { DeckLayout } from './layout';

/** Furniture, plants and small props. Each theme gets its own geometry, not a recolor. */

const WOOD = '#d9a56c';
const WALNUT = '#8f5b3a';
const BRASS = '#d8a94e';
const PLASTER = '#f4ecdf';
const INK = '#141c28';
const TITAN = '#8c97a8';

export const SEAT_HEIGHT = 0.44;
export const DESK_HEIGHT = 0.76;
/** Middle of the in-tray, in the frame of the sitter, and the height where its first sheet lies. */
export const TRAY = { x: 0.73, y: DESK_HEIGHT + 0.014, z: 0.96 };
/** Top of the low stand that carries the pending learnings. */
export const STAND_HEIGHT = 0.06;

/** Origin at the sitter, who faces +z. */
export function workstation(b: Batch, kit: Kit, accent: string, role: string, seed: number): void {
  const r = rng(seed);
  if (kit.spec.name === 'loft') {
    const z = 0.8;
    b.box('wood', WOOD, 1.78, 0.06, 0.8, { y: DESK_HEIGHT - 0.03, z }, 0.028);
    for (const x of [-0.78, 0.78]) for (const dz of [-0.3, 0.3]) {
      b.cyl('wood', WALNUT, 0.032, 0.02, DESK_HEIGHT - 0.06, { x, y: (DESK_HEIGHT - 0.06) / 2, z: z + dz, rz: x > 0 ? 0.07 : -0.07, rx: dz > 0 ? -0.06 : 0.06 }, 10);
    }
    b.box('satin', accent, 0.42, 0.34, 0.6, { x: 0.52, y: DESK_HEIGHT - 0.25, z }, 0.03);
    for (const y of [0.42, 0.58]) b.box('metal', BRASS, 0.13, 0.018, 0.02, { x: 0.52, y, z: z - 0.31 });
    // Two monitors with pale backs.
    for (const s of [-1, 1]) {
      b.at({ x: s * 0.36, y: DESK_HEIGHT, z: z + 0.16, ry: s * 0.2 }, () => {
        b.box('satin', '#f6f2ea', 0.68, 0.43, 0.035, { y: 0.36, z: 0.02 }, 0.017);
        b.cyl('metal', '#d9d4ca', 0.022, 0.022, 0.2, { y: 0.1, z: 0.05 }, 10);
        b.cyl('metal', '#d9d4ca', 0.1, 0.11, 0.014, { y: 0.008, z: 0.05 }, 20);
        b.cyl('satin', accent, 0.035, 0.035, 0.006, { y: 0.38, z: 0.04, rx: Math.PI / 2 }, 16);
      });
    }
    b.box('satin', '#f8f4ec', 0.46, 0.018, 0.15, { y: DESK_HEIGHT + 0.01, z: z - 0.22 }, 0.008);
    b.box('satin', '#fffdf8', 0.07, 0.022, 0.1, { x: 0.33, y: DESK_HEIGHT + 0.012, z: z - 0.2 }, 0.01);
    mug(b, -0.62, DESK_HEIGHT, z - 0.12, r() > 0.5 ? '#c96a48' : '#6f8fb0');
    b.at({ x: -0.76, y: DESK_HEIGHT, z: z + 0.22 }, () => (r() > 0.45 ? lamp(b) : pottedSprig(b, r)));
    chairLoft(b, accent);
  } else {
    const z = 0.82;
    b.box('gloss', '#1a2534', 1.9, 0.045, 0.82, { y: DESK_HEIGHT - 0.02, z }, 0.02);
    b.box('metal', TITAN, 1.92, 0.018, 0.84, { y: DESK_HEIGHT - 0.052, z }, 0.008);
    b.box('glow', accent, 1.7, 0.012, 0.014, { y: DESK_HEIGHT - 0.075, z: z + 0.4, gain: kit.spec.glowGain });
    b.box('metal', '#3a4657', 0.16, DESK_HEIGHT - 0.1, 0.5, { x: -0.66, y: (DESK_HEIGHT - 0.1) / 2, z, rz: 0.09 }, 0.03);
    b.box('metal', '#3a4657', 0.16, DESK_HEIGHT - 0.1, 0.5, { x: 0.66, y: (DESK_HEIGHT - 0.1) / 2, z, rz: -0.09 }, 0.03);
    // The emitter bar under the holographic panels.
    b.box('metal', '#aab6c8', 1.15, 0.03, 0.07, { y: DESK_HEIGHT + 0.015, z: z + 0.2 }, 0.012);
    b.box('glow', accent, 1.05, 0.008, 0.02, { y: DESK_HEIGHT + 0.033, z: z + 0.2, gain: kit.spec.glowGain * 1.2 });
    b.box('gloss', '#0c131d', 0.52, 0.014, 0.17, { y: DESK_HEIGHT + 0.012, z: z - 0.23 }, 0.006);
    b.box('glow', accent, 0.44, 0.004, 0.1, { y: DESK_HEIGHT + 0.02, z: z - 0.23, gain: 0.42 });
    mug(b, -0.7, DESK_HEIGHT, z - 0.16, '#5b6a80');
    if (r() > 0.5) b.at({ x: -0.78, y: DESK_HEIGHT, z: z + 0.25, s: 0.9 }, () => pottedSprig(b, r, '#2c3a4c', '#2f7d6c'));
    chairObsidian(b, accent, kit.spec.glowGain);
  }
  inTray(b, kit);
  roleProp(b, kit, role, accent);
}

/** The empty tray. `WingView` puts the queued work in it. */
function inTray(b: Batch, kit: Kit): void {
  const loft = kit.spec.name === 'loft';
  const [mat, color]: [MatKey, string] = loft ? ['wood', WALNUT] : ['metal', '#5c6a80'];
  b.at({ x: TRAY.x, y: DESK_HEIGHT, z: TRAY.z }, () => {
    b.box(mat, color, 0.28, 0.012, 0.35, { y: 0.006 });
    for (const s of [-1, 1]) b.box(mat, color, 0.01, 0.036, 0.35, { x: s * 0.137, y: 0.018 });
    b.box(mat, color, 0.28, 0.036, 0.01, { y: 0.018, z: -0.17 });
  });
}

/** The low stand for the pending learnings. The front is at -z, as for the other props at the wall. */
export function bookStand(b: Batch, kit: Kit): void {
  const loft = kit.spec.name === 'loft';
  b.box(loft ? 'wood' : 'metal', loft ? WALNUT : '#5c6a80', 0.34, 0.03, 0.27, { y: STAND_HEIGHT - 0.015 }, 0.008);
  for (const s of [-1, 1]) b.box(loft ? 'wood' : 'satin', loft ? WALNUT : '#1b2432', 0.03, STAND_HEIGHT - 0.03, 0.22, { x: s * 0.13, y: (STAND_HEIGHT - 0.03) / 2 });
}

/** The main camera shows this layer. The camera of the mirror does not, so the reflection pass skips small props. */
export const PROP_LAYER = 1;

/** Many copies of one small object: one draw call per material, no shadow and no mirror image. */
export class Prop {
  readonly group = new THREE.Group();
  private meshes = new Map<MatKey, THREE.InstancedMesh>();

  constructor(kit: Kit, parts: Batch, readonly capacity: number) {
    for (const [key, geo] of parts.geometries()) {
      const mesh = new THREE.InstancedMesh(geo, kit.mats[key], capacity);
      mesh.layers.set(PROP_LAYER);
      mesh.receiveShadow = key !== 'glow' && key !== 'glass';
      mesh.setColorAt(0, new THREE.Color('#ffffff'));
      this.meshes.set(key, mesh);
      this.group.add(mesh);
    }
    this.commit(0);
  }

  /** `tint` multiplies the color of the parts that use `only`, or of all parts. */
  set(i: number, m: THREE.Matrix4, tint: THREE.Color, only?: MatKey): void {
    for (const [key, mesh] of this.meshes) {
      mesh.setMatrixAt(i, m);
      if (!only || only === key) mesh.setColorAt(i, tint);
    }
  }

  /** Show the first `n` copies. */
  commit(n: number): void {
    for (const mesh of this.meshes.values()) {
      mesh.count = n;
      mesh.visible = n > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      // The old bounds would hide the new copies at the edge of the picture.
      mesh.boundingSphere = null;
    }
  }
}

/** One task in the tray. The base is at y = 0. `mark` is the part that carries the color of the priority. */
export function trayItem(kit: Kit): { sheet: Batch; mark: Batch; pitch: number } {
  if (kit.spec.name === 'loft') {
    return {
      sheet: new Batch().box('matte', '#ffffff', 0.235, 0.012, 0.31, { y: 0.006 }),
      // The index tab stands out past the edge of the folder.
      mark: new Batch().box('satin', '#ffffff', 0.066, 0.011, 0.045, { y: 0.0065, z: 0.165 }),
      pitch: 0.0155,
    };
  }
  return {
    sheet: new Batch().box('glass', '#ffffff', 0.24, 0.009, 0.31, { y: 0.0045 }),
    mark: new Batch().box('glow', '#ffffff', 0.24, 0.0085, 0.01, { y: 0.0045, z: 0.16 }).box('glow', '#ffffff', 0.24, 0.0085, 0.006, { y: 0.0045, z: -0.158 }),
    pitch: 0.0165,
  };
}

/** One pending learning. The base is at y = 0 and the spine is at -z. The tint goes to `cover`. */
export function learningBook(kit: Kit): { parts: Batch; cover: MatKey; pitch: number } {
  if (kit.spec.name === 'loft') {
    const parts = new Batch().box('matte', '#f6ecd8', 0.25, 0.026, 0.18, { y: 0.017, z: 0.004 });
    for (const y of [0.002, 0.032]) parts.box('fabric', '#ffffff', 0.27, 0.004, 0.2, { y });
    parts.box('fabric', '#ffffff', 0.27, 0.034, 0.008, { y: 0.017, z: -0.098 });
    return { parts, cover: 'fabric', pitch: 0.035 };
  }
  const parts = new Batch().box('satin', '#1c2737', 0.27, 0.022, 0.2, { y: 0.011 }, 0.004);
  parts.box('glow', '#ffffff', 0.19, 0.007, 0.004, { y: 0.011, z: -0.101 });
  return { parts, cover: 'glow', pitch: 0.027 };
}

function chairLoft(b: Batch, accent: string): void {
  const seat = new THREE.Color(accent).lerp(new THREE.Color('#fff2e0'), 0.35).getStyle();
  b.box('fabric', seat, 0.5, 0.1, 0.48, { y: SEAT_HEIGHT - 0.05 }, 0.045);
  b.box('fabric', seat, 0.48, 0.48, 0.09, { y: 0.78, z: -0.27, rx: -0.12 }, 0.042);
  b.cyl('metal', BRASS, 0.026, 0.026, 0.3, { y: 0.24 }, 10);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    b.box('wood', WALNUT, 0.045, 0.035, 0.27, { x: Math.sin(a) * 0.14, y: 0.075, z: Math.cos(a) * 0.14, ry: a }, 0.012);
    b.ball('satin', '#3b322b', 0.032, { x: Math.sin(a) * 0.27, y: 0.034, z: Math.cos(a) * 0.27 }, 8);
  }
}

function chairObsidian(b: Batch, accent: string, gain: number): void {
  b.box('fabric', '#2a3547', 0.52, 0.08, 0.5, { y: SEAT_HEIGHT - 0.045 }, 0.036);
  b.box('satin', '#1b2432', 0.5, 0.66, 0.06, { y: 0.86, z: -0.29, rx: -0.13 }, 0.028);
  b.box('fabric', '#33415a', 0.4, 0.54, 0.04, { y: 0.86, z: -0.25, rx: -0.13 }, 0.018);
  b.box('glow', accent, 0.24, 0.012, 0.012, { y: 1.1, z: -0.355, rx: -0.13, gain });
  b.cyl('metal', TITAN, 0.028, 0.034, 0.3, { y: 0.24 }, 12);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    b.box('metal', '#66738a', 0.04, 0.03, 0.3, { x: Math.sin(a) * 0.15, y: 0.07, z: Math.cos(a) * 0.15, ry: a }, 0.01);
    b.ball('satin', '#10161f', 0.032, { x: Math.sin(a) * 0.29, y: 0.034, z: Math.cos(a) * 0.29 }, 8);
  }
}

function mug(b: Batch, x: number, y: number, z: number, color: string): void {
  b.cyl('satin', color, 0.043, 0.038, 0.095, { x, y: y + 0.048, z }, 16);
  b.cyl('matte', '#4a2c18', 0.036, 0.036, 0.004, { x, y: y + 0.095, z }, 16);
  b.torus('satin', color, 0.028, 0.008, { x: x + 0.05, y: y + 0.05, z }, Math.PI * 2, 14);
}

function lamp(b: Batch): void {
  b.cyl('metal', BRASS, 0.07, 0.08, 0.02, { y: 0.01 }, 20);
  b.cyl('metal', BRASS, 0.009, 0.009, 0.4, { y: 0.21, rz: 0.12, x: -0.02 }, 8);
  b.cyl('satin', '#fbf4e6', 0.045, 0.1, 0.11, { x: -0.03, y: 0.44, rz: -0.2 }, 20);
  b.ball('glow', '#ffd98f', 0.036, { x: -0.03, y: 0.4, gain: 1.6 }, 10);
}

function pottedSprig(b: Batch, r: () => number, pot = '#e8d9c3', green = '#5f8f52'): void {
  b.cyl('matte', pot, 0.06, 0.045, 0.09, { y: 0.045 }, 14);
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4;
    b.add(leafShape(0.055, 0.17 + r() * 0.06), 'leaf', shade(green, 0.85 + r() * 0.35), { y: 0.08, ry: a, rx: 0.35 + r() * 0.5 });
  }
}

/** One telling object per role, so a station reads as somebody's desk. */
function roleProp(b: Batch, kit: Kit, role: string, accent: string): void {
  const loft = kit.spec.name === 'loft';
  const y = DESK_HEIGHT;
  if (/engineer|dev/.test(role)) {
    b.ball('satin', '#ffcf33', 0.05, { x: 0.12, y: y + 0.045, z: 1.12, sy: 0.85 }, 14);
    b.ball('satin', '#ffcf33', 0.032, { x: 0.12, y: y + 0.105, z: 1.09 }, 12);
    b.cyl('satin', '#f0782a', 0.002, 0.012, 0.03, { x: 0.12, y: y + 0.1, z: 1.05, rx: -Math.PI / 2 }, 8);
  } else if (/design/.test(role)) {
    b.box('satin', loft ? '#fffaf0' : '#2b3a50', 0.36, 0.02, 0.26, { x: -0.44, y: y + 0.03, z: 0.62, rx: -0.16 }, 0.008);
    ['#e4572e', '#2e86ab', '#f2c14e'].forEach((c, i) => b.cyl('satin', c, 0.009, 0.009, 0.15, { x: 0.62 + i * 0.022, y: y + 0.1, z: 0.62, rz: (i - 1) * 0.16 }, 6));
    b.cyl('matte', loft ? '#b98a5a' : '#3b485c', 0.035, 0.035, 0.08, { x: 0.64, y: y + 0.04, z: 0.62 }, 12);
  } else if (/qa|review|editor/.test(role)) {
    b.box('matte', '#fdf8ee', 0.2, 0.05, 0.27, { x: -0.5, y: y + 0.026, z: 0.62, ry: 0.15 }, 0.004);
    b.torus('metal', '#b8c0cc', 0.05, 0.008, { x: 0.6, y: y + 0.012, z: 0.6, rx: Math.PI / 2 }, Math.PI * 2, 20);
    b.cyl('satin', accent, 0.008, 0.008, 0.1, { x: 0.6, y: y + 0.012, z: 0.5, rx: Math.PI / 2 }, 8);
  } else if (/lead|strateg|\bgm\b/.test(role)) {
    b.cyl('metal', BRASS, 0.035, 0.05, 0.03, { x: 0.62, y: y + 0.015, z: 0.62 }, 16);
    b.cyl('metal', BRASS, 0.004, 0.004, 0.24, { x: 0.62, y: y + 0.14, z: 0.62 }, 6);
    b.box('satin', accent, 0.13, 0.08, 0.004, { x: 0.685, y: y + 0.22, z: 0.62 });
  } else if (/writer/.test(role)) {
    b.box('satin', loft ? '#5f8f86' : '#33465e', 0.32, 0.09, 0.24, { x: -0.48, y: y + 0.05, z: 0.6 }, 0.03);
    b.cyl('satin', '#222831', 0.024, 0.024, 0.38, { x: -0.48, y: y + 0.12, z: 0.68, rz: Math.PI / 2 }, 12);
    b.box('matte', '#fffaf0', 0.22, 0.16, 0.006, { x: -0.48, y: y + 0.2, z: 0.7, rx: 0.2 });
  }
}

let leafCache: { w: number; h: number; g: THREE.BufferGeometry } | null = null;
/** A curved leaf that grows along +y and bends toward +z. */
export function leafShape(w: number, h: number): THREE.BufferGeometry {
  if (!leafCache) {
    const g = new THREE.PlaneGeometry(1, 1, 2, 5);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) + 0.5;
      const width = Math.sin(Math.pow(t, 0.75) * Math.PI) * 0.92 + 0.05;
      const x = p.getX(i) * width;
      p.setXYZ(i, x, t, t * t * 0.38 + Math.abs(x) * 0.2);
    }
    g.computeVertexNormals();
    leafCache = { w: 1, h: 1, g };
  }
  return leafCache.g.clone().scale(w, h, h);
}

function shade(color: string, k: number): string {
  return `#${new THREE.Color(color).multiplyScalar(k).getHexString()}`;
}

/** A fiddle-leaf fig in a planter. */
export function fig(b: Batch, kit: Kit, seed: number, height = 1.9): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed * 31 + 11);
  const pot = loft ? ['#c7714e', '#f0e6d6', '#7f9a78', '#dcc6a4'][seed % 4] : '#1b2533';
  b.cyl('matte', pot, 0.3, 0.22, 0.46, { y: 0.23 }, 28);
  b.torus('matte', pot, 0.29, 0.026, { y: 0.455, rx: Math.PI / 2 });
  if (!loft) b.torus('glow', '#2fd0b4', 0.235, 0.008, { y: 0.03, rx: Math.PI / 2, gain: 1.4 });
  b.cyl('matte', '#4b3424', 0.265, 0.265, 0.02, { y: 0.435 }, 24);
  const trunk = loft ? '#8a6542' : '#4a4440';
  const greens = loft ? ['#5c8f4a', '#74a457', '#467a45', '#8bb567'] : ['#1f6b57', '#2a8068', '#1a5a50', '#38937a'];
  const stems = 3;
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + r();
    const lean = 0.1 + r() * 0.14;
    const h = height * (0.72 + r() * 0.3);
    b.at({ y: 0.42, ry: a, rx: lean }, () => {
      b.cyl('matte', trunk, 0.014, 0.024, h * 0.86, { y: h * 0.43 }, 8);
      for (let i = 0; i < 15; i++) {
        const t = 0.26 + (i / 15) * 0.7;
        const size = 0.3 + r() * 0.16;
        b.add(leafShape(size * 0.66, size), 'leaf', greens[Math.floor(r() * 4)], { y: h * t * 0.94, ry: i * 2.4 + r() * 0.5, rx: 0.5 + (1 - t) * 0.75 + r() * 0.2 });
      }
    });
  }
}

/** A long planter of upright leaves, for the edges of a wing. */
export function hedge(b: Batch, kit: Kit, len: number, seed: number): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed + 5);
  b.box(loft ? 'wood' : 'satin', loft ? '#c89a68' : '#18212e', len, 0.36, 0.32, { y: 0.18 }, 0.03);
  if (!loft) b.box('glow', '#2fd0b4', len * 0.92, 0.01, 0.01, { y: 0.04, z: 0.165, gain: 1.4 });
  const greens = loft ? ['#6b9a55', '#7fae63', '#558650', '#9bbd72'] : ['#1f6b57', '#2a8068', '#1a5a50', '#2f8b86'];
  const n = Math.round(len * 13);
  for (let i = 0; i < n; i++) {
    const size = 0.3 + r() * 0.3;
    b.add(leafShape(size * 0.3, size), 'leaf', greens[Math.floor(r() * 4)], { x: (r() - 0.5) * (len - 0.15), y: 0.33, z: (r() - 0.5) * 0.18, ry: r() * 6.3, rx: 0.12 + r() * 0.45 });
  }
}

export function serverRack(b: Batch, kit: Kit, accent: string): void {
  const loft = kit.spec.name === 'loft';
  b.box('satin', loft ? '#3d4654' : '#141c28', 0.78, 1.95, 0.6, { y: 0.98 }, 0.03);
  b.box('gloss', loft ? '#28303c' : '#0a1018', 0.68, 1.8, 0.02, { y: 0.98, z: -0.305 });
  for (let i = 0; i < 10; i++) {
    const y = 0.2 + i * 0.172;
    b.box('satin', loft ? '#5b6676' : '#263243', 0.62, 0.13, 0.02, { y, z: -0.32 }, 0.008);
    b.box('metal', '#93a0b4', 0.24, 0.05, 0.008, { x: 0.12, y, z: -0.334 });
  }
  b.box('glow', accent, 0.012, 1.8, 0.012, { x: -0.37, y: 0.98, z: -0.31, gain: kit.spec.glowGain });
}

export function bookcase(b: Batch, kit: Kit, seed: number): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed + 90);
  const body = loft ? '#c08e5c' : '#1c2635';
  const mat = loft ? 'wood' : 'satin';
  for (const x of [-0.72, 0.72]) b.box(mat, body, 0.05, 1.9, 0.34, { x, y: 0.95 }, 0.012);
  for (let i = 0; i < 5; i++) b.box(mat, body, 1.44, 0.04, 0.34, { y: 0.06 + i * 0.45 }, 0.01);
  b.box(mat, body, 1.44, 1.85, 0.03, { y: 0.95, z: 0.16 });
  const cols = loft ? ['#c9603f', '#f3e8d2', '#3c62a8', '#7d9b6d', '#d9a441', '#8d4a3a'] : ['#33465f', '#56708f', '#8a7a5c', '#2f6f73', '#9fb0c6', '#4d4a78'];
  for (let i = 0; i < 4; i++) {
    let x = -0.62;
    const until = 0.1 + r() * 0.5;
    while (x < until) {
      const w = 0.035 + r() * 0.04;
      const h = 0.22 + r() * 0.12;
      b.box('matte', cols[Math.floor(r() * cols.length)], w, h, 0.2, { x: x + w / 2, y: 0.08 + i * 0.45 + h / 2, rz: r() > 0.92 ? 0.14 : 0 }, 0.004);
      x += w + 0.006;
    }
    if (r() > 0.4) b.ball('satin', cols[Math.floor(r() * cols.length)], 0.08, { x: 0.52, y: 0.16 + i * 0.45 }, 14);
    else b.cyl('matte', loft ? '#efe3cf' : '#52647d', 0.05, 0.07, 0.2, { x: 0.52, y: 0.18 + i * 0.45 }, 14);
  }
}

export function easel(b: Batch, kit: Kit, colors: string[], seed: number): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed);
  const leg = loft ? WOOD : '#5d6a7e';
  const m = loft ? 'wood' : 'metal';
  b.box(m, leg, 0.045, 1.75, 0.045, { x: -0.34, y: 0.86, rz: -0.13 }, 0.01);
  b.box(m, leg, 0.045, 1.75, 0.045, { x: 0.34, y: 0.86, rz: 0.13 }, 0.01);
  b.box(m, leg, 0.045, 1.7, 0.045, { y: 0.82, z: 0.32, rx: -0.36 }, 0.01);
  b.box(m, leg, 0.95, 0.05, 0.08, { y: 0.62, z: -0.05 }, 0.01);
  b.at({ y: 1.12, z: -0.05, rx: 0.1 }, () => {
    b.box('matte', loft ? '#fffaf0' : '#dfe8f5', 0.98, 0.92, 0.03);
    b.box('matte', colors[0], 0.86, 0.8, 0.01, { z: -0.02 });
    b.cyl('matte', colors[1], 0.2 + r() * 0.08, 0.2 + r() * 0.08, 0.008, { x: -0.1, y: 0.1, z: -0.03, rx: Math.PI / 2 }, 28);
    b.box('matte', colors[2], 0.5, 0.18, 0.008, { x: 0.1, y: -0.2, z: -0.034, rz: 0.2 });
  });
}

export function tripodCamera(b: Batch): void {
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    b.cyl('metal', '#39414e', 0.014, 0.018, 1.2, { x: Math.sin(a) * 0.19, y: 0.57, z: Math.cos(a) * 0.19, ry: a, rx: -0.33 }, 8);
  }
  b.box('satin', '#252c37', 0.26, 0.18, 0.16, { y: 1.24 }, 0.03);
  b.cyl('gloss', '#141922', 0.07, 0.075, 0.16, { y: 1.24, z: -0.15, rx: Math.PI / 2 }, 20);
  b.ball('glow', '#ff4438', 0.012, { x: 0.09, y: 1.29, z: -0.085, gain: 2 }, 8);
}

/** The free half of the counter is for the bean jars. See `QuotaJars`. */
export function espressoBar(b: Batch, kit: Kit): void {
  const loft = kit.spec.name === 'loft';
  const len = 2.5;
  if (loft) {
    b.box('satin', '#7f9a78', len, 0.92, 0.6, { y: 0.46 }, 0.04);
    for (let i = 0; i < 17; i++) b.cyl('satin', '#8ba884', 0.05, 0.05, 0.84, { x: -len / 2 + 0.13 + i * 0.14, y: 0.47, z: -0.29 }, 10);
    b.box('wood', WOOD, len + 0.14, 0.06, 0.74, { y: 0.95 }, 0.025);
  } else {
    b.box('satin', '#151e2b', len, 0.92, 0.6, { y: 0.46 }, 0.04);
    b.box('gloss', '#223047', len + 0.14, 0.05, 0.74, { y: 0.95 }, 0.02);
    b.box('glow', '#ffb765', len, 0.014, 0.014, { y: 0.9, z: -0.32, gain: 1.7 });
  }
  const metal = loft ? '#e6ded0' : '#a7b3c4';
  b.at({ x: 0.55, y: 0.98 }, () => {
    b.box('metal', metal, 0.7, 0.14, 0.42, { y: 0.07 }, 0.04);
    b.box('metal', metal, 0.7, 0.16, 0.42, { y: 0.42 }, 0.06);
    b.box('satin', loft ? '#c7613f' : '#1a2331', 0.62, 0.22, 0.2, { y: 0.24, z: 0.08 }, 0.02);
    for (const x of [-0.17, 0.17]) {
      b.cyl('metal', '#c9a25a', 0.045, 0.04, 0.05, { x, y: 0.3, z: -0.1 }, 16);
      b.capsule('satin', '#2b2320', 0.014, 0.12, { x, y: 0.29, z: -0.22, rx: Math.PI / 2 });
      mug(b, x, 0.14, -0.1, '#fffaf0');
    }
    // The guest side, which the close-up shows: two gauges, a name plate and the vents.
    for (const [x, needle] of [[-0.17, 0.7], [0.0, -0.5]]) {
      b.cyl('matte', '#f6eedd', 0.05, 0.05, 0.012, { x, y: 0.25, z: 0.184, rx: Math.PI / 2 }, 28);
      b.torus('metal', '#c9a25a', 0.052, 0.008, { x, y: 0.25, z: 0.188 }, Math.PI * 2, 32);
      b.box('satin', '#b23a24', 0.006, 0.036, 0.004, { x: x - Math.sin(needle) * 0.014, y: 0.25 + Math.cos(needle) * 0.014, z: 0.193, rz: needle });
    }
    b.box('metal', '#c9a25a', 0.15, 0.05, 0.01, { x: 0.19, y: 0.25, z: 0.184 }, 0.004);
    for (let i = 0; i < 5; i++) b.box('satin', '#2b2320', 0.07, 0.008, 0.004, { x: -0.2 + i * 0.1, y: 0.42, z: 0.211 });
    for (let i = 0; i < 4; i++) mug(b, -0.24 + i * 0.15, 0.5, 0.02, i % 2 ? '#fffaf0' : loft ? '#c7613f' : '#5a6a82');
  });
}

export function sofa(b: Batch, kit: Kit, width: number): void {
  const loft = kit.spec.name === 'loft';
  const c = loft ? '#d5825f' : '#33425a';
  const legs = loft ? WALNUT : TITAN;
  b.box('fabric', c, width, 0.24, 0.86, { y: 0.28 }, 0.08);
  const n = 2;
  for (let i = 0; i < n; i++) {
    const w = (width - 0.34) / n;
    const x = -width / 2 + 0.17 + w * (i + 0.5);
    b.box('fabric', shade(c, 1.1), w - 0.03, 0.13, 0.66, { x, y: SEAT_HEIGHT - 0.05, z: 0.06 }, 0.055);
    b.box('fabric', shade(c, 1.06), w - 0.03, 0.46, 0.2, { x, y: 0.66, z: -0.3, rx: -0.14 }, 0.08);
  }
  for (const s of [-1, 1]) b.box('fabric', c, 0.2, 0.42, 0.86, { x: s * (width / 2 - 0.08), y: 0.42 }, 0.08);
  for (const x of [-1, 1]) for (const z of [-0.34, 0.34]) b.cyl(loft ? 'wood' : 'metal', legs, 0.028, 0.02, 0.17, { x: x * (width / 2 - 0.14), y: 0.085, z }, 10);
  b.box('fabric', loft ? '#f1d9a0' : '#58d0c4', 0.36, 0.34, 0.12, { x: -width / 2 + 0.36, y: 0.64, z: -0.08, rx: -0.3, rz: 0.1 }, 0.055);
}

export function roundTable(b: Batch, kit: Kit, r: number, h: number): void {
  const loft = kit.spec.name === 'loft';
  b.cyl(loft ? 'wood' : 'gloss', loft ? WALNUT : '#1d2939', r, r * 0.97, 0.05, { y: h - 0.025 }, 48);
  if (!loft) b.torus('metal', TITAN, r, 0.014, { y: h - 0.025, rx: Math.PI / 2 }, Math.PI * 2, 64);
  b.cyl('metal', loft ? BRASS : TITAN, 0.04, 0.06, h - 0.05, { y: (h - 0.05) / 2 }, 16);
  b.cyl('metal', loft ? BRASS : TITAN, r * 0.5, r * 0.55, 0.025, { y: 0.013 }, 32);
}

export function stool(b: Batch, kit: Kit, accent: string): void {
  const loft = kit.spec.name === 'loft';
  b.cyl('fabric', accent, 0.2, 0.19, 0.09, { y: 0.44 }, 24);
  b.cyl(loft ? 'wood' : 'metal', loft ? WALNUT : TITAN, 0.13, 0.17, 0.4, { y: 0.2 }, 20);
}

/**
 * Executive GM Strategy / Command Table for the inner-courtyard island.
 * Origin at sitter, who faces +z (matching `workstation` so screens, in-tray, errands, and threads align).
 */
export function commandTable(b: Batch, kit: Kit, accent: string, role: string, seed: number, hasAnimatedLamp = false): void {
  const r = rng(seed + 19);
  const loft = kit.spec.name === 'loft';
  const z = 0.82;
  if (loft) {
    // Walnut war-room command table with inlaid brass trim and splayed tapered walnut legs.
    b.box('wood', WALNUT, 2.14, 0.065, 0.9, { y: DESK_HEIGHT - 0.032, z }, 0.03);
    b.box('metal', BRASS, 2.17, 0.016, 0.92, { y: DESK_HEIGHT - 0.068, z }, 0.008);
    // Subtle recessed leather writing blotter in the center of the war-room table.
    b.box('fabric', '#3a4a3f', 0.96, 0.008, 0.5, { y: DESK_HEIGHT + 0.004, z: z - 0.05 }, 0.004);
    b.add(sector(0.24, 0.26, 0, Math.PI * 2, 32), 'metal', BRASS, { y: DESK_HEIGHT + 0.009, z: z + 0.02 });
    // Tapered walnut legs with brass feet and a low cross-stretcher.
    for (const x of [-0.9, 0.9]) for (const dz of [-0.34, 0.34]) {
      b.cyl('wood', WALNUT, 0.036, 0.022, DESK_HEIGHT - 0.08, { x, y: (DESK_HEIGHT - 0.08) / 2, z: z + dz, rz: x > 0 ? 0.08 : -0.08, rx: dz > 0 ? -0.06 : 0.06 }, 12);
      b.cyl('metal', BRASS, 0.026, 0.024, 0.09, { x: x * 1.03, y: 0.045, z: z + dz * 1.05 }, 10);
    }
    b.box('wood', WALNUT, 1.72, 0.035, 0.05, { y: 0.22, z }, 0.012);
    // Twin walnut-and-brass executive displays (faces align with WingView loft screen planes).
    for (const s of [-1, 1]) {
      b.at({ x: s * 0.36, y: DESK_HEIGHT, z: z + 0.16, ry: s * 0.2 }, () => {
        b.box('wood', WALNUT, 0.69, 0.44, 0.036, { y: 0.36, z: 0.02 }, 0.016);
        b.box('metal', BRASS, 0.71, 0.46, 0.016, { y: 0.36, z: 0.024 }, 0.01);
        b.cyl('metal', BRASS, 0.02, 0.022, 0.2, { y: 0.1, z: 0.05 }, 10);
        b.cyl('metal', BRASS, 0.1, 0.11, 0.014, { y: 0.008, z: 0.05 }, 20);
      });
    }
    // Warm brass war-room banker's lamp on the left flank (skipped when WingView mounts the animated quiet-hours banker's lamp there).
    if (!hasAnimatedLamp) {
      b.at({ x: -0.88, y: DESK_HEIGHT, z: z + 0.12, ry: 0.35 }, () => {
        b.cyl('metal', BRASS, 0.085, 0.1, 0.026, { y: 0.013 }, 22);
        b.cyl('metal', BRASS, 0.012, 0.014, 0.38, { x: -0.02, y: 0.2, rz: 0.14 }, 10);
        b.box('satin', '#2d684a', 0.26, 0.085, 0.13, { x: 0.02, y: 0.4, rx: -0.18 }, 0.028);
        b.box('metal', BRASS, 0.27, 0.014, 0.14, { x: 0.02, y: 0.44, rx: -0.18 }, 0.005);
        b.ball('glow', '#ffd98f', 0.042, { x: 0.02, y: 0.355, gain: 1.75 }, 12);
      });
    }
    // Slim keyboard, leather strategy folio, and ceramic mug.
    b.box('satin', '#f8f4ec', 0.46, 0.018, 0.15, { y: DESK_HEIGHT + 0.012, z: z - 0.24 }, 0.008);
    b.box('satin', '#7c4b30', 0.24, 0.024, 0.32, { x: -0.58, y: DESK_HEIGHT + 0.014, z: z - 0.12, ry: 0.18 }, 0.006);
    mug(b, -0.78, DESK_HEIGHT, z - 0.22, '#c96a48');
    // Executive walnut & leather armchair.
    chairLoft(b, accent);
    for (const s of [-1, 1]) {
      b.box('wood', WALNUT, 0.055, 0.04, 0.42, { x: s * 0.29, y: 0.62, z: -0.04 }, 0.015);
      b.cyl('metal', BRASS, 0.014, 0.014, 0.18, { x: s * 0.29, y: 0.51, z: 0.1 }, 8);
    }
  } else {
    const g = kit.spec.glowGain;
    // Obsidian holographic glass command table with brushed brass + accent rim.
    b.box('glass', '#9fdcff', 2.22, 0.036, 0.92, { y: DESK_HEIGHT - 0.018, z }, 0.016);
    b.box('gloss', '#111a28', 1.88, 0.028, 0.72, { y: DESK_HEIGHT - 0.048, z }, 0.014);
    b.box('metal', BRASS, 2.25, 0.02, 0.95, { y: DESK_HEIGHT - 0.042, z }, 0.008);
    b.box('glow', accent, 2.04, 0.012, 0.014, { y: DESK_HEIGHT - 0.068, z: z + 0.46, gain: g * 0.95 });
    b.box('glow', accent, 2.04, 0.012, 0.014, { y: DESK_HEIGHT - 0.068, z: z - 0.46, gain: g * 0.65 });
    // Central inlaid tabletop tactical ring.
    b.add(sector(0.22, 0.245, 0, Math.PI * 2, 36), 'glow', accent, { y: DESK_HEIGHT + 0.006, z: z - 0.04, gain: g * 0.85 });
    b.add(sector(0.11, 0.125, 0, Math.PI * 2, 24), 'metal', BRASS, { y: DESK_HEIGHT + 0.007, z: z - 0.04 });
    // Sculpted angled architectural pedestals with brass collars and accent light fins.
    for (const s of [-1, 1]) {
      b.box('metal', '#2f3c4f', 0.18, DESK_HEIGHT - 0.08, 0.56, { x: s * 0.78, y: (DESK_HEIGHT - 0.08) / 2, z, rz: -s * 0.1 }, 0.03);
      b.box('metal', BRASS, 0.2, 0.03, 0.58, { x: s * 0.81, y: 0.03, z }, 0.01);
      b.box('glow', accent, 0.014, DESK_HEIGHT - 0.22, 0.018, { x: s * 0.88, y: (DESK_HEIGHT - 0.08) / 2, z: z + 0.22, gain: g * 0.85 });
    }
    // Holographic emitter bar under the curved strategy screens.
    b.box('metal', BRASS, 1.32, 0.032, 0.08, { y: DESK_HEIGHT + 0.016, z: z + 0.24 }, 0.012);
    b.box('glow', accent, 1.22, 0.01, 0.024, { y: DESK_HEIGHT + 0.035, z: z + 0.24, gain: g * 1.15 });
    b.box('gloss', '#0c131d', 0.52, 0.014, 0.17, { y: DESK_HEIGHT + 0.012, z: z - 0.25 }, 0.006);
    b.box('glow', accent, 0.44, 0.004, 0.1, { y: DESK_HEIGHT + 0.02, z: z - 0.25, gain: 0.5 });
    mug(b, -0.82, DESK_HEIGHT, z - 0.18, '#5b6a80');
    if (r() > 0.3) b.at({ x: -0.9, y: DESK_HEIGHT, z: z + 0.2, s: 0.88 }, () => pottedSprig(b, r, '#243144', '#2f7d6c'));
    chairObsidian(b, accent, g);
    b.box('metal', BRASS, 0.28, 0.014, 0.014, { y: 1.15, z: -0.355, rx: -0.13 });
  }
  inTray(b, kit);
  roleProp(b, kit, role, accent);
}

/**
 * Low collaborative huddle seating pod for the scalable mid-ring atrium.
 * Origin at pod center; seats at x = +/-0.86 face inward toward the center table.
 */
export function huddlePod(b: Batch, kit: Kit, accent: string, seed: number): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed + 41);
  // Subtle circular floor pad / rug.
  if (loft) {
    b.cyl('fabric', '#eadbc0', 1.22, 1.22, 0.016, { y: 0.008 }, 40);
    b.add(sector(1.06, 1.12, 0, Math.PI * 2, 40), 'fabric', new THREE.Color(accent).lerp(new THREE.Color('#f4e8d2'), 0.35), { y: 0.018 });
  } else {
    b.cyl('fabric', '#151e2c', 1.22, 1.22, 0.014, { y: 0.007 }, 40);
    b.add(sector(1.19, 1.22, 0, Math.PI * 2, 48), 'glow', accent, { y: 0.016, gain: 0.72 });
  }
  // Low round huddle table (h = 0.62, well below sightlines).
  roundTable(b, kit, 0.48, 0.62);
  if (loft) {
    b.box('matte', '#f6ecd8', 0.24, 0.02, 0.18, { x: -0.1, y: 0.635, z: 0.06, ry: 0.35 }, 0.004);
    mug(b, 0.16, 0.62, -0.1, r() > 0.5 ? '#c96a48' : '#6f8fb0');
  } else {
    b.add(sector(0.24, 0.26, 0, Math.PI * 2, 32), 'glow', accent, { y: 0.626, gain: 0.75 });
    b.box('gloss', '#0e1724', 0.26, 0.014, 0.18, { x: -0.06, y: 0.63, z: 0.05, ry: 0.3 }, 0.004);
    b.box('glow', accent, 0.22, 0.004, 0.14, { x: -0.06, y: 0.638, z: 0.05, ry: 0.3, gain: 0.45 });
  }
  // Two low curved-feel banquette seating pods facing inward across the table.
  const seatColor = loft
    ? new THREE.Color(accent).lerp(new THREE.Color('#efe1ca'), 0.45).getStyle()
    : '#2a374b';
  for (const side of [-1, 1]) {
    b.at({ x: side * 0.86, ry: -side * (Math.PI / 2) }, () => {
      b.box('fabric', seatColor, 0.84, 0.14, 0.44, { y: SEAT_HEIGHT - 0.07 }, 0.06);
      // Low contoured backrest (top at y = 0.67 so it never blocks monument or bay sightlines).
      b.box('fabric', shade(seatColor, 1.06), 0.78, 0.24, 0.11, { y: 0.55, z: -0.2, rx: -0.14 }, 0.045);
      // Plinth base / legs.
      if (loft) {
        for (const lx of [-0.32, 0.32]) for (const lz of [-0.14, 0.14]) {
          b.cyl('wood', WALNUT, 0.024, 0.018, 0.3, { x: lx, y: 0.15, z: lz }, 8);
        }
        b.box('metal', BRASS, 0.66, 0.016, 0.02, { y: 0.16, z: 0.14 });
      } else {
        b.box('metal', '#3a475b', 0.66, 0.28, 0.3, { y: 0.15 }, 0.04);
        b.box('glow', accent, 0.58, 0.01, 0.012, { y: 0.05, z: 0.16, gain: 0.8 });
      }
    });
  }
}

/**
 * Low-profile architectural courtyard planter (max height ~0.85m so sightlines stay wide open).
 */
export function courtyardPlanter(b: Batch, kit: Kit, accent: string, seed: number): void {
  const loft = kit.spec.name === 'loft';
  const r = rng(seed * 23 + 7);
  if (loft) {
    const pot = ['#e6d6be', '#d69774', '#efe5d4'][seed % 3];
    b.cyl('matte', pot, 0.56, 0.44, 0.36, { y: 0.18 }, 28);
    b.torus('metal', BRASS, 0.55, 0.018, { y: 0.36, rx: Math.PI / 2 }, Math.PI * 2, 32);
    b.cyl('matte', '#4b3424', 0.51, 0.51, 0.02, { y: 0.345 }, 24);
  } else {
    b.cyl('satin', '#172130', 0.55, 0.44, 0.34, { y: 0.17 }, 24);
    b.torus('metal', TITAN, 0.54, 0.016, { y: 0.34, rx: Math.PI / 2 }, Math.PI * 2, 28);
    b.torus('glow', accent, 0.46, 0.01, { y: 0.035, rx: Math.PI / 2, gain: 1.0 }, Math.PI * 2, 28);
    b.cyl('matte', '#1d2836', 0.49, 0.49, 0.02, { y: 0.325 }, 24);
  }
  const greens = loft ? ['#5d8f4b', '#74a457', '#4a7d47', '#8cb569'] : ['#1f6b57', '#2a8068', '#1a5a50', '#38937a'];
  // Lush low-profile rosette of curved architectural fronds (max y ~0.82).
  for (let i = 0; i < 18; i++) {
    const a = i * 2.399 + r() * 0.3;
    const rad = 0.08 + r() * 0.3;
    const h = 0.34 + r() * 0.24;
    b.add(leafShape(h * 0.38, h), 'leaf', greens[i % greens.length], {
      x: Math.sin(a) * rad,
      y: 0.33,
      z: Math.cos(a) * rad,
      ry: a,
      rx: 0.35 + (rad / 0.38) * 0.52,
    });
  }
}

/** Break a full ring at blocked angular intervals (bridge runner, GM island) into clean drawable arcs. */
export function ringArcs(cuts: { at: number; half: number }[]): { mid: number; span: number }[] {
  const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const sorted = cuts.map((c) => ({ at: norm(c.at), half: c.half })).sort((p, q) => p.at - q.at);
  if (!sorted.length) return [{ mid: 0, span: Math.PI * 2 }];
  const out: { mid: number; span: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const next = sorted[(i + 1) % sorted.length];
    const from = cur.at + cur.half;
    const to = next.at - next.half + (i === sorted.length - 1 ? Math.PI * 2 : 0);
    const span = to - from;
    if (span > 0.06) out.push({ mid: from + span / 2, span });
  }
  return out;
}

/**
 * Mid-ring courtyard atrium floor inlays, radial walkways, collaborative huddle pods, and architectural planters.
 * Merges directly into the deck's static Batch so draw-call overhead stays flat.
 */
export function atriumScenery(b: Batch, kit: Kit, d: DeckLayout, accent: string, seed: number, inward: number): void {
  const { atrium } = d;
  if (!atrium) return;
  const loft = kit.spec.name === 'loft';
  const cuts = [{ at: inward, half: 0.16 }];
  if (d.gm) cuts.push({ at: d.gm.theta, half: d.gm.span / 2 + 0.12 });
  const arcs = ringArcs(cuts);

  // Concentric courtyard promenade ring inlays.
  for (const { mid, span } of arcs) {
    const seg = Math.max(12, Math.round(span * 24));
    if (loft) {
      for (const dr of [-0.36, 0.36]) {
        const r = atrium.ringR + dr;
        b.add(sector(r - 0.015, r + 0.015, mid, span, seg), 'metal', BRASS, { y: 0.004 });
      }
    } else {
      for (const dr of [-0.4, 0.4]) {
        const r = atrium.ringR + dr;
        b.add(sector(r - 0.01, r + 0.01, mid, span, seg), 'glow', accent, { y: 0.006, gain: 0.5 });
      }
    }
  }

  // Radial walkways connecting the plaza / GM island cleanly to each outer execution bay.
  const runnerTint = new THREE.Color(accent).lerp(new THREE.Color('#f4e8d2'), 0.72);
  for (const w of atrium.walkways) {
    const len = w.toR - w.fromR;
    if (len < 0.35) continue;
    const midR = (w.fromR + w.toR) / 2;
    b.at({ ry: w.theta }, () => {
      if (loft) {
        b.box('fabric', runnerTint, 0.88, 0.01, len, { y: 0.005, z: midR }, 0.003);
        for (const s of [-1, 1]) b.box('metal', BRASS, 0.022, 0.012, len, { x: s * 0.45, y: 0.006, z: midR });
      } else {
        for (const s of [-1, 1]) b.box('glow', accent, 0.02, 0.004, len, { x: s * 0.42, y: 0.007, z: midR, gain: 0.65 });
        b.box('glow', accent, 0.012, 0.003, len, { y: 0.006, z: midR, gain: 0.32 });
      }
    });
  }

  // Huddle seating pods and architectural planters in clear courtyard wedges.
  atrium.pods.forEach((pod, i) => {
    b.at({ x: Math.sin(pod.theta) * pod.r, z: Math.cos(pod.theta) * pod.r, ry: pod.theta }, () => {
      if (pod.kind === 'huddle') huddlePod(b, kit, accent, seed + i * 7);
      else courtyardPlanter(b, kit, accent, seed + i * 5);
    });
  });
}

export { BRASS, INK, PLASTER, TITAN, WALNUT, WOOD };
