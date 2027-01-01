import * as THREE from 'three';
import type { AtriumTheme } from '../model/emblem';
import { Batch, sector, type MatKey } from './batch';
import { BRASS, leafShape, mug, roundTable, SEAT_HEIGHT, shade, TITAN, WALNUT, WOOD } from './furniture';
import type { Kit } from './kit';
import { HUDDLE_RADIUS, polar, type AtriumLayout, type AtriumPod, type DeckLayout } from './layout';
import { rng } from './textures';

/**
 * The courtyard between the monument and the departments of a large deck. The layout says where the walkways, the
 * pods and the posts are, and a theme says what they look like: a golf course, a marble court, a celestial floor, or
 * the plain atrium. People walk at y = 0, so everything on a path is flat. Only a pod or a post stands up.
 */

/** Floor layers: above the mirror of the dark theme (0.012) and below the wave of light (`WAVE_Y`). */
const Y = { base: 0.014, path: 0.0165, line: 0.019 };
/** Half of the opening for the runner to the bridge. */
const GAP = 0.92;
const TAU = Math.PI * 2;

interface Court {
  b: Batch;
  kit: Kit;
  d: DeckLayout;
  atrium: AtriumLayout;
  accent: string;
  seed: number;
  inward: number;
  loft: boolean;
  /** The free floor between the plaza walkway and the departments. */
  r0: number;
  r1: number;
  /** Slabs or mown cells around the court. */
  cols: number;
}

/** Steps in the outline of one cell. All strips use the same steps, so no crack opens between two of them. */
const STEPS = 4;

type Radius = (u: number) => number;

/** The angle at `u`, from one side of the bridge runner (0) all the way round to the other side (1). The opening has parallel sides. */
function angleAt(c: Pick<Court, 'inward'>, r: number, u: number): number {
  const cut = Math.asin(Math.min(1, GAP / r));
  return c.inward + cut + (TAU - cut * 2) * u;
}

/** A flat piece of floor between two outlines. Neighbours that share an outline have no seam. */
function strip(c: Court, r0: Radius, r1: Radius, u0 = 0, u1 = 1): THREE.BufferGeometry {
  const seg = Math.round((u1 - u0) * c.cols * STEPS);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const u = u0 + ((u1 - u0) * i) / seg;
    for (const r of [r0(u), r1(u)]) {
      const a = angleAt(c, r, u);
      pos.push(Math.sin(a) * r, 0, Math.cos(a) * r);
    }
    if (i < seg) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  return flat(pos, idx);
}

function flat(pos: number[], idx: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const ringStrip = (c: Court, r: number, w: number) => strip(c, () => r - w / 2, () => r + w / 2);

/** A flat ribbon along a line on the floor. `side` moves it to the right of the line. */
function ribbon(points: THREE.Vector3[], width: number, side = 0): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  points.forEach((p, i) => {
    const d = points[Math.min(i + 1, points.length - 1)].clone().sub(points[Math.max(i - 1, 0)]).normalize();
    for (const s of [side - width / 2, side + width / 2]) pos.push(p.x - d.z * s, 0, p.z + d.x * s);
    if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  return flat(pos, idx);
}

/** Round the corners of a walk. The line stays so near to the way that people take that they never leave the path. */
function smooth(points: THREE.Vector3[]): THREE.Vector3[] {
  let line: THREE.Vector3[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const n = Math.max(1, Math.round(points[i].distanceTo(points[i - 1]) / 1.1));
    for (let k = 1; k <= n; k++) line.push(points[i - 1].clone().lerp(points[i], k / n));
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = [line[0]];
    for (let i = 0; i < line.length - 1; i++) next.push(line[i].clone().lerp(line[i + 1], 0.25), line[i].clone().lerp(line[i + 1], 0.75));
    line = [...next, line[line.length - 1]];
  }
  return line;
}

const onPod = (c: Court, p: { theta: number; r: number }, fn: () => void) => c.b.at({ x: Math.sin(p.theta) * p.r, z: Math.cos(p.theta) * p.r, ry: p.theta }, fn);

/** In the frame of each post. `side` is -1 or 1, for a pair that mirrors. */
function onPosts(c: Court, fn: (side: number) => void): void {
  for (const p of c.atrium.posts) c.b.at({ ry: p.theta }, () => c.b.at({ x: p.x, z: p.r }, () => fn(Math.sign(p.x))));
}

/** In the frame of each straight walkway: +z outward, from z = 0 to z = len. */
function onWalkways(c: Court, fn: (len: number) => void): void {
  for (const w of c.atrium.walkways) {
    const len = w.toR - w.fromR;
    if (len >= 0.35) c.b.at({ ry: w.theta }, () => c.b.at({ z: w.fromR }, () => fn(len)));
  }
}

/** Two low benches that face each other over the middle of a pod. The seats are where the layout puts people. */
function benches(b: Batch, fn: (side: number) => void): void {
  for (const side of [-1, 1]) b.at({ x: side * 0.86, ry: -side * (Math.PI / 2) }, () => fn(side));
}

// ------------------------------------------------------------------ golf
const TURF = {
  loft: { rough: '#4f8a48', fairway: ['#6aa657', '#78b263'], sand: '#f0deb2', path: '#e6d8bd', joint: '#cdbb98' },
  obsidian: { rough: '#12402a', fairway: ['#1a5a39', '#206843'], sand: '#a8946a', path: '#2c3646', joint: '#1b2431' },
};

function golfCourse(c: Court): void {
  const { b, d, loft, r0, r1, cols, seed, accent } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const phase = (seed % 63) / 10;
  // The fairway has soft outlines, and a fringe of longer grass on both sides.
  const inner: Radius = (u) => r0 + 0.07 + Math.sin(u * TAU * 5 + phase) * 0.06;
  const outer: Radius = (u) => r1 - 0.17 + Math.sin(u * TAU * 4 + phase) * 0.12 + Math.sin(u * TAU * 9 + phase * 2) * 0.045;
  const cut = (k: number): Radius => (u) => inner(u) + 0.17 + (outer(u) - inner(u) - 0.39) * k;
  b.add(strip(c, inner, cut(0)), 'matte', turf.rough, { y: Y.base });
  b.add(strip(c, cut(1), outer), 'matte', turf.rough, { y: Y.base });
  const rows = Math.max(2, Math.round((r1 - r0 - 0.4) / 0.62));
  for (let i = 0; i < rows; i++) for (let k = 0; k < cols; k++) {
    b.add(strip(c, cut(i / rows), cut((i + 1) / rows), k / cols, (k + 1) / cols), 'matte', turf.fairway[(i + k) % 2], { y: Y.base });
  }
  if (!loft) for (const r of [inner, outer]) b.add(strip(c, (u) => r(u) - 0.008, (u) => r(u) + 0.008), 'glow', '#4fe08c', { y: Y.line, gain: 0.5 });
  // The green of the monument goes on over the plaza. On a deck with one company the dais stands there.
  if (d.ring.bridge) {
    b.add(sector(1.56, 1.98, 0, TAU, 72), 'matte', turf.fairway[1], { y: 0.0025 });
    b.add(sector(1.98, 2.28, 0, TAU, 72), 'matte', turf.rough, { y: 0.0025 });
  }

  // Cart paths follow the way that people take, so a path also bends around the command island.
  d.wings.filter((w) => !w.courtyard).forEach((w, i) => {
    const way = [polar(w.theta, d.inner - 0.03), ...w.toRing.map((p) => p.clone().sub(d.origin))];
    const end = way[way.length - 1];
    end.setLength(d.ring.r + 0.47);
    if (way.length === 2) {
      // A straight walk gets a light bend, less than the path is wide.
      const aside = new THREE.Vector3(Math.cos(w.theta), 0, -Math.sin(w.theta)).multiplyScalar(i % 2 ? 0.17 : -0.17);
      way.splice(1, 0, way[0].clone().lerp(end, 0.3).add(aside), way[0].clone().lerp(end, 0.7).sub(aside));
    }
    const line = smooth(way);
    // All edges lie below all surfaces, so two paths that meet become one.
    b.add(ribbon(line, 1.02), loft ? 'wood' : 'satin', loft ? WALNUT : '#4a586d', { y: Y.path - 0.0008 });
    if (!loft) for (const s of [-0.485, 0.485]) b.add(ribbon(line, 0.016, s), 'glow', accent, { y: Y.path + 0.0002, gain: 0.6 });
    b.add(ribbon(line, 0.92), 'matte', turf.path, { y: Y.path + 0.0018 });
    let walked = 0;
    for (let k = 1; k < line.length - 1; k++) {
      walked += line[k].distanceTo(line[k - 1]);
      if (walked < 0.46) continue;
      walked = 0;
      const dir = line[k + 1].clone().sub(line[k - 1]);
      b.add(new THREE.PlaneGeometry(0.84, 0.022).rotateX(-Math.PI / 2), 'matte', turf.joint, { x: line[k].x, y: Y.line + 0.0006, z: line[k].z, ry: Math.atan2(dir.x, dir.z) });
    }
  });

  let bunkers = 0;
  c.atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') clubhouseBenches(c, seed + i);
    else if (bunkers++ < 2) bunker(c, pod.room, seed + i);
    else courtyardPlanter(b, c.kit, accent, seed + i * 5);
  }));
  // Tee markers
  onPosts(c, () => {
    b.cyl(loft ? 'wood' : 'metal', loft ? WALNUT : '#39465a', 0.035, 0.045, 0.2, { y: 0.1 }, 12);
    b.ball('satin', accent, 0.085, { y: 0.25 }, 16);
    if (loft) b.torus('metal', BRASS, 0.045, 0.01, { y: 0.18, rx: Math.PI / 2 }, TAU, 16);
    else b.torus('glow', accent, 0.05, 0.008, { y: 0.17, rx: Math.PI / 2, gain: 1.1 }, TAU, 16);
  });
}

/** A bowl of sand with a raised grass lip. `room` is the radius that it may use. */
function bunker(c: Court, room: number, seed: number): void {
  const { b, loft } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const turn = seed % 6;
  const edge = (a: number) => room * (0.8 + Math.cos(a * 2 + turn) * 0.13 + Math.cos(a * 3 - turn) * 0.07);
  /** `profile` goes from the outside to the middle: part of the radius, then the height. */
  const bowl = (profile: [number, number][]) => {
    const seg = 48;
    const pos: number[] = [];
    const idx: number[] = [];
    for (const [k, y] of profile) for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU;
      pos.push(Math.sin(a) * edge(a) * k, y, Math.cos(a) * edge(a) * k);
    }
    for (let j = 0; j < profile.length - 1; j++) for (let i = 0; i < seg; i++) {
      const [p, q] = [j * (seg + 1) + i, (j + 1) * (seg + 1) + i];
      idx.push(p, p + 1, q, q, p + 1, q + 1);
    }
    return flat(pos, idx);
  };
  b.add(bowl([[1, Y.base], [0.95, 0.06], [0.89, 0.105], [0.83, 0.115], [0.79, 0.09]]), 'matte', turf.rough);
  b.add(bowl([[0.79, 0.09], [0.66, 0.05], [0.45, 0.032], [0.2, 0.026], [0.001, 0.025]]), 'matte', turf.sand);
  // A rake on the edge, and the ball that somebody must play from here
  b.at({ x: room * 0.3, y: 0.11, z: -room * 0.18, ry: 0.7 + turn }, () => {
    b.cyl('wood', loft ? WOOD : '#7a8699', 0.014, 0.014, room * 0.95, { rx: Math.PI / 2 }, 8);
    b.box('wood', loft ? WALNUT : '#566377', 0.26, 0.03, 0.03, { z: room * 0.475 }, 0.008);
  });
  b.ball('gloss', '#ffffff', 0.042, { x: -room * 0.22, y: 0.066, z: room * 0.14 }, 14);
}

/** A stone patio with two slatted benches and a low table. */
function clubhouseBenches(c: Court, seed: number): void {
  const { b, kit, loft, accent } = c;
  b.cyl('matte', loft ? '#e9dcc3' : '#242f3e', HUDDLE_RADIUS, HUDDLE_RADIUS, 0.02, { y: 0.01 }, 48);
  b.add(sector(HUDDLE_RADIUS - 0.1, HUDDLE_RADIUS - 0.04, 0, TAU, 48), loft ? 'wood' : 'glow', loft ? WALNUT : accent, { y: 0.0215, gain: loft ? 1 : 0.6 });
  roundTable(b, kit, 0.42, 0.56);
  // Score card, pencil and a bowl of balls
  b.box('matte', '#fbf6ea', 0.15, 0.008, 0.21, { x: -0.13, y: 0.566, z: 0.1, ry: 0.4 });
  b.cyl('satin', '#3f7d4c', 0.006, 0.006, 0.13, { x: -0.1, y: 0.575, z: 0.1, rx: Math.PI / 2, ry: 0.9 }, 6);
  b.cyl(loft ? 'wood' : 'metal', loft ? WOOD : TITAN, 0.13, 0.08, 0.07, { x: 0.12, y: 0.595, z: -0.08 }, 20);
  for (let i = 0; i < 4; i++) b.ball('gloss', '#ffffff', 0.04, { x: 0.12 + Math.cos(i * 1.57) * 0.05, y: 0.64, z: -0.08 + Math.sin(i * 1.57) * 0.05 }, 10);
  if (seed % 2) mug(b, 0.02, 0.56, 0.24, '#f6efe0');
  const [mat, slat, leg]: [MatKey, string, string] = loft ? ['wood', WOOD, WALNUT] : ['satin', '#3c4a5f', '#1b2432'];
  benches(b, () => {
    for (let i = 0; i < 4; i++) b.box(mat, slat, 0.98, 0.035, 0.088, { y: SEAT_HEIGHT - 0.018, z: -0.15 + i * 0.102 }, 0.012);
    for (const y of [0.55, 0.65]) b.box(mat, slat, 0.98, 0.07, 0.03, { y, z: -0.235 - (y - 0.55) * 0.18, rx: -0.14 }, 0.012);
    for (const x of [-0.4, 0.4]) {
      b.box(mat, leg, 0.05, SEAT_HEIGHT - 0.035, 0.36, { x, y: (SEAT_HEIGHT - 0.035) / 2 }, 0.012);
      b.box(mat, leg, 0.045, 0.3, 0.04, { x, y: 0.56, z: -0.225, rx: -0.14 }, 0.01);
    }
    if (!loft) b.box('glow', accent, 0.86, 0.01, 0.012, { y: 0.385, z: 0.19, gain: 0.75 });
  });
}

// ------------------------------------------------------------------ scales
const MARBLE = {
  loft: { field: ['#f4ecde', '#e7d8bf'], verde: '#3f6b58', rosso: '#9a4a3a', pale: '#fbf6ec', stone: '#f1e7d6', shaft: '#fbf5ea' },
  obsidian: { field: ['#262d39', '#313947'], verde: '#173f35', rosso: '#4a2328', pale: '#a89c86', stone: '#8f8878', shaft: '#b3a994' },
};
/** Half of the width of the band with the lozenges. */
const MEDALLION = 0.34;

function marbleCourt(c: Court): void {
  const { b, loft, r0, r1, cols, atrium, seed } = c;
  const m = MARBLE[loft ? 'loft' : 'obsidian'];
  const stone: MatKey = loft ? 'satin' : 'gloss';
  const gold = loft ? BRASS : '#d1b06b';
  const edge = (at: number) => () => at;

  for (const [a, z] of [[r0, r0 + 0.16], [r1 - 0.16, r1]]) b.add(strip(c, edge(a), edge(z)), stone, m.verde, { y: Y.base });
  // Two fields of slabs in two tones
  for (const [a, z] of [[r0 + 0.16, atrium.ringR - MEDALLION], [atrium.ringR + MEDALLION, r1 - 0.16]]) {
    if (z - a < 0.12) continue;
    const rows = Math.max(1, Math.round((z - a) / 0.8));
    for (let i = 0; i < rows; i++) {
      const [p, q] = [a + ((z - a) * i) / rows, a + ((z - a) * (i + 1)) / rows];
      for (let k = 0; k < cols; k++) b.add(strip(c, edge(p), edge(q), k / cols, (k + 1) / cols), stone, m.field[(i + k) % 2], { y: Y.base });
    }
  }
  // The band in the middle: lozenges on green marble, as in an old court.
  b.add(strip(c, edge(atrium.ringR - MEDALLION), edge(atrium.ringR + MEDALLION)), stone, m.verde, { y: Y.base });
  const n = Math.round((TAU * atrium.ringR) / 0.92);
  for (let i = 0; i < n; i++) {
    const a = angleAt(c, atrium.ringR, (i + 0.5) / n);
    const at = { x: Math.sin(a) * atrium.ringR, z: Math.cos(a) * atrium.ringR, ry: a };
    b.add(new THREE.CircleGeometry(0.25, 4).rotateX(-Math.PI / 2), stone, m.pale, { ...at, y: Y.path, sx: 1.35 });
    b.add(new THREE.CircleGeometry(0.1, 4).rotateX(-Math.PI / 2), stone, m.rosso, { ...at, y: Y.line, sx: 1.35 });
  }
  for (const r of inlayRadii(c.d)) b.add(ringStrip(c, r, 0.035), 'metal', gold, { y: Y.line });

  onWalkways(c, (len) => {
    const slabs = Math.max(1, Math.round(len / 0.7));
    b.box(stone, m.verde, 1.16, 0.003, len, { y: Y.path, z: len / 2 });
    for (let i = 0; i < slabs; i++) {
      const z = ((i + 0.5) * len) / slabs;
      b.box(stone, m.pale, 0.94, 0.003, len / slabs - 0.03, { y: Y.line - 0.001, z });
      b.add(new THREE.CircleGeometry(0.09, 4).rotateX(-Math.PI / 2), stone, m.rosso, { y: Y.line + 0.0015, z });
    }
    for (const s of [-1, 1]) b.box('metal', gold, 0.025, 0.003, len, { x: s * 0.525, y: Y.line, z: len / 2 });
  });

  atrium.pods.forEach((pod, i) => onPod(c, pod, () => (pod.kind === 'huddle' ? readingTable(c, seed + i * 7) : colonnade(c, pod, seed + i))));
  onPosts(c, () => {
    column(b, m.shaft, gold, 0.085, 0.5);
    b.cyl('matte', loft ? '#d9c8ab' : '#4f4a42', 0.12, 0.085, 0.1, { y: 0.55 }, 16);
    b.ball('matte', loft ? '#5d8a4c' : '#21604e', 0.14, { y: 0.69 }, 14);
  });
}

/** A short fluted column on a square foot. */
function column(b: Batch, color: string, gold: string, r: number, h: number): void {
  b.box('satin', color, r * 2.9, 0.05, r * 2.9, { y: 0.025 }, 0.008);
  b.cyl('satin', color, r, r * 1.08, h - 0.1, { y: h / 2 }, 20);
  const flutes = 10;
  for (let i = 0; i < flutes; i++) {
    const a = (i / flutes) * TAU;
    b.cyl('satin', shade(color, 1.06), r * 0.16, r * 0.17, h - 0.15, { x: Math.sin(a) * r, y: h / 2, z: Math.cos(a) * r }, 6);
  }
  b.torus('metal', gold, r * 1.05, 0.008, { y: h - 0.06, rx: Math.PI / 2 }, TAU, 20);
  b.box('satin', color, r * 2.6, 0.04, r * 2.6, { y: h - 0.02 }, 0.008);
}

/** A round planter in a ring of columns, with a clipped tree. It stays below the eyes of a person who sits. */
function colonnade(c: Court, pod: AtriumPod, seed: number): void {
  const { b, loft } = c;
  const m = MARBLE[loft ? 'loft' : 'obsidian'];
  const gold = loft ? BRASS : '#d1b06b';
  const R = Math.min(pod.room, 0.95);
  b.cyl('satin', m.stone, R, R, 0.07, { y: 0.035 }, 48);
  b.cyl('satin', m.shaft, R * 0.93, R * 0.93, 0.05, { y: 0.095 }, 48);
  const n = 8;
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * TAU;
    b.at({ x: Math.sin(a) * R * 0.76, y: 0.12, z: Math.cos(a) * R * 0.76, ry: a }, () => column(b, m.shaft, gold, 0.045, 0.34));
  }
  b.torus('satin', m.stone, R * 0.76, 0.05, { y: 0.49, rx: Math.PI / 2, sz: 0.8 }, TAU, 48);
  b.torus('metal', gold, R * 0.76, 0.012, { y: 0.535, rx: Math.PI / 2 }, TAU, 48);
  b.cyl('matte', loft ? '#d9c8ab' : '#4f4a42', R * 0.5, R * 0.4, 0.36, { y: 0.3 }, 28);
  b.cyl('matte', '#4b3424', R * 0.46, R * 0.46, 0.02, { y: 0.48 }, 24);
  const green = (loft ? ['#5d8a4c', '#54803f'] : ['#21604e', '#1b5344'])[seed % 2];
  // A wide planter does not get a taller tree.
  const tree = Math.min(R, 0.74);
  b.ball('matte', green, R * 0.44, { y: 0.6, sy: (0.72 * tree) / R }, 20);
  b.ball('matte', shade(green, 1.12), tree * 0.24, { y: 0.6 + tree * 0.36 }, 16);
}

/** A library table with two green lamps between leather benches. */
function readingTable(c: Court, seed: number): void {
  const { b, loft } = c;
  const r = rng(seed + 3);
  const gold = loft ? BRASS : '#d1b06b';
  const wood = loft ? WALNUT : '#5a3d2b';
  const rug = loft ? ['#8f3f35', '#ecd9b0'] : ['#4a2026', '#a58c56'];
  b.cyl('fabric', rug[0], HUDDLE_RADIUS, HUDDLE_RADIUS, 0.022, { y: 0.011 }, 48);
  for (const [a, z] of [[0.99, 1.02], [1.08, 1.15]]) b.add(sector(a, z, 0, TAU, 48), 'fabric', rug[1], { y: 0.0235 });
  const top = 0.66;
  b.box('wood', wood, 0.74, 0.05, 1.3, { y: top - 0.025 }, 0.014);
  b.box('metal', gold, 0.76, 0.014, 1.32, { y: top - 0.055 }, 0.004);
  b.box('fabric', loft ? '#3c5b49' : '#1c4438', 0.56, 0.006, 1.06, { y: top + 0.002 });
  for (const z of [-0.5, 0.5]) {
    b.box('wood', wood, 0.56, top - 0.06, 0.09, { y: (top - 0.06) / 2, z }, 0.02);
    b.at({ y: top, z: z * 0.62 }, () => {
      b.cyl('metal', gold, 0.05, 0.06, 0.018, { y: 0.009 }, 18);
      b.cyl('metal', gold, 0.009, 0.009, 0.17, { y: 0.09 }, 8);
      b.box('satin', '#2f7a55', 0.11, 0.055, 0.25, { y: 0.19 }, 0.025);
      b.box('glow', '#ffd98f', 0.08, 0.008, 0.2, { y: 0.16, gain: loft ? 1.05 : 1.5 });
    });
  }
  b.box('wood', wood, 0.06, 0.05, 1, { y: 0.16 }, 0.012);
  // One open book, and a small pile
  for (const s of [-1, 1]) b.box('matte', '#f8f0de', 0.15, 0.012, 0.21, { x: -0.16 + s * 0.073, y: top + 0.014, rz: -s * 0.09 });
  const covers = loft ? ['#8d4a3a', '#3c62a8', '#c9a14a', '#3f6b58'] : ['#6b3a33', '#33465f', '#8a7a5c', '#2f6f63'];
  for (let i = 0; i < 3; i++) b.box('matte', covers[Math.floor(r() * 4)], 0.16, 0.034, 0.22, { x: 0.18, y: top + 0.022 + i * 0.035, ry: (r() - 0.5) * 0.5 }, 0.004);
  const leather = loft ? '#a5623f' : '#6a3d30';
  benches(b, () => {
    b.box('fabric', leather, 1.02, 0.1, 0.42, { y: SEAT_HEIGHT - 0.05 }, 0.04);
    b.box('wood', wood, 1.06, 0.05, 0.44, { y: SEAT_HEIGHT - 0.12 }, 0.012);
    b.box('fabric', shade(leather, 1.08), 0.98, 0.2, 0.08, { y: 0.56, z: -0.2, rx: -0.12 }, 0.035);
    for (const x of [-0.45, 0.45]) for (const z of [-0.16, 0.16]) b.cyl('wood', wood, 0.026, 0.018, SEAT_HEIGHT - 0.14, { x, y: (SEAT_HEIGHT - 0.14) / 2, z }, 8);
    b.box('metal', gold, 0.9, 0.012, 0.012, { y: SEAT_HEIGHT - 0.145, z: 0.21 });
  });
}

// ------------------------------------------------------------------ orrery
const SKY = {
  loft: { band: '#2c4a6b', field: '#dfe3df', disc: '#24405f', warm: BRASS, cool: '#2f8fa8' },
  obsidian: { band: '#16263d', field: '#101a29', disc: '#14233a', warm: '#d4b36a', cool: '#43c9f2' },
};
/** Half of the width of the main orbital walkway. */
const ORBIT = 0.46;

function celestialFloor(c: Court): void {
  const { b, loft, r0, r1, atrium, seed } = c;
  const sky = SKY[loft ? 'loft' : 'obsidian'];
  const g = loft ? 1 : 0.62;
  const cool = (geo: THREE.BufferGeometry, y: number, gain = g, at: { x?: number; z?: number; ry?: number } = {}) => b.add(geo, loft ? 'satin' : 'glow', sky.cool, { ...at, y, gain: loft ? 1 : gain });
  const edge = (at: number) => () => at;

  b.add(strip(c, edge(r0), edge(atrium.ringR - ORBIT)), 'satin', sky.field, { y: Y.base });
  b.add(strip(c, edge(atrium.ringR + ORBIT), edge(r1)), 'satin', sky.field, { y: Y.base });
  b.add(strip(c, edge(atrium.ringR - ORBIT), edge(atrium.ringR + ORBIT)), loft ? 'satin' : 'gloss', sky.band, { y: Y.base });
  // Meridians: two families of arcs that cross, as on an astrolabe.
  const arcs = 14;
  for (let i = 0; i < arcs; i++) for (const s of [-1, 1]) {
    const line: THREE.Vector3[] = [];
    for (let k = 0; k <= 22; k++) {
      const t = k / 22;
      const r = r0 + (r1 - r0) * t;
      const a = (i / arcs) * TAU + s * Math.sin(t * Math.PI * 0.5) * 0.62;
      // Leave out the part below the bridge runner.
      if (Math.cos(a - c.inward) > 0 && Math.abs(Math.sin(a - c.inward)) * r < GAP) break;
      line.push(polar(a, r));
    }
    if (line.length < 2) continue;
    if (s > 0) b.add(ribbon(line, loft ? 0.022 : 0.016), 'metal', sky.warm, { y: Y.path });
    else cool(ribbon(line, loft ? 0.018 : 0.011), Y.path, 0.42);
  }
  for (const [i, r] of inlayRadii(c.d).entries()) b.add(ringStrip(c, r, i < 2 ? 0.035 : 0.02), 'metal', sky.warm, { y: Y.line });
  // Degrees on the main orbit. Longer marks at 15 and 45.
  for (let deg = 0; deg < 360; deg += 3) {
    const a = c.inward + (deg * Math.PI) / 180;
    const len = deg % 45 === 0 ? 0.34 : deg % 15 === 0 ? 0.2 : 0.1;
    const r = atrium.ringR + ORBIT - 0.04 - len / 2;
    if (Math.cos(a - c.inward) > 0 && Math.abs(Math.sin(a - c.inward)) * r < GAP + 0.04) continue;
    const mark = new THREE.PlaneGeometry(deg % 15 ? 0.014 : 0.026, len).rotateX(-Math.PI / 2);
    const at = { x: Math.sin(a) * r, z: Math.cos(a) * r, ry: a };
    if (deg % 45 === 0) cool(mark, Y.line, 1.1, at);
    else b.add(mark, 'metal', sky.warm, { ...at, y: Y.line });
  }
  // Planets that lie flat in the floor, on three orbits
  const r = rng(seed + 29);
  const orbits = [atrium.ringR, ...inlayRadii(c.d).slice(2)];
  for (let i = 0; i < 14; i++) {
    const at = orbits[i % orbits.length];
    const a = angleAt(c, at, (i + 0.3 + r() * 0.5) / 14);
    const size = 0.09 + r() * 0.07;
    const p = { x: Math.sin(a) * at, z: Math.cos(a) * at };
    // Not half below a pod or a walkway
    const spot = polar(a, at);
    if (atrium.pods.some((x) => spot.distanceTo(polar(x.theta, x.r)) < x.room + 0.28)) continue;
    if (atrium.walkways.some((w) => Math.cos(a - w.theta) > 0 && Math.abs(Math.sin(a - w.theta)) * at < 0.74)) continue;
    b.add(new THREE.CircleGeometry(size, 24).rotateX(-Math.PI / 2), 'metal', sky.warm, { ...p, y: Y.line + 0.0006 });
    cool(new THREE.CircleGeometry(size * 0.55, 20).rotateX(-Math.PI / 2), Y.line + 0.0016, 1, p);
    cool(new THREE.RingGeometry(size * 1.45, size * 1.45 + 0.012, 28).rotateX(-Math.PI / 2), Y.line + 0.0006, 0.7, p);
  }
  // A line of light to each department
  onWalkways(c, (len) => {
    for (const s of [-1, 1]) b.box('metal', sky.warm, 0.024, 0.003, len, { x: s * 0.46, y: Y.line, z: len / 2 });
    b.box(loft ? 'satin' : 'gloss', sky.band, 0.9, 0.003, len, { y: Y.path, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.5));
    for (let i = 0; i < n; i++) cool(new THREE.CircleGeometry(i % 2 ? 0.03 : 0.055, 16).rotateX(-Math.PI / 2), Y.line + 0.001, 0.9, { z: ((i + 0.5) * len) / n });
  });

  atrium.pods.forEach((pod, i) => onPod(c, pod, () => (pod.kind === 'huddle' ? orbitConsole(c) : armillary(c, pod, seed + i))));
  onPosts(c, () => {
    b.cyl('metal', loft ? BRASS : '#5c6a80', 0.022, 0.06, 0.36, { y: 0.18 }, 14);
    b.ball(loft ? 'satin' : 'glow', sky.cool, 0.06, { y: 0.42, gain: loft ? 1 : 0.9 }, 16);
    b.torus('metal', sky.warm, 0.11, 0.009, { y: 0.42, rx: Math.PI / 2 - 0.4 }, TAU, 28);
  });
}

/** A round console with a small system of planets over it, and two slim curved seats. */
function orbitConsole(c: Court): void {
  const { b, loft, accent } = c;
  const sky = SKY[loft ? 'loft' : 'obsidian'];
  const light: MatKey = loft ? 'satin' : 'glow';
  b.cyl('satin', sky.disc, HUDDLE_RADIUS, HUDDLE_RADIUS, 0.022, { y: 0.011 }, 56);
  b.add(sector(1.17, 1.2, 0, TAU, 56), 'metal', sky.warm, { y: 0.0235 });
  b.add(sector(0.6, 0.612, 0, TAU, 48), light, sky.cool, { y: 0.0235, gain: loft ? 1 : 0.7 });
  b.cyl('satin', loft ? '#f4efe4' : '#1d2939', 0.2, 0.3, 0.5, { y: 0.27 }, 32);
  b.cyl('gloss', loft ? '#27425f' : '#0f1826', 0.47, 0.4, 0.07, { y: 0.56 }, 48);
  b.torus('metal', sky.warm, 0.47, 0.014, { y: 0.59, rx: Math.PI / 2 }, TAU, 48);
  for (const r of [0.2, 0.31, 0.41]) b.add(sector(r, r + 0.008, 0, TAU, 40), light, sky.cool, { y: 0.598, gain: loft ? 1 : 0.8 });
  b.ball(loft ? 'metal' : 'glow', loft ? BRASS : '#ffc566', 0.06, { y: 0.72, gain: 1.1 }, 18);
  b.torus('metal', sky.warm, 0.17, 0.006, { y: 0.72, rx: Math.PI / 2 + 0.35 }, TAU, 36);
  b.torus(light, sky.cool, 0.26, 0.005, { y: 0.72, rx: Math.PI / 2 - 0.22, gain: loft ? 1 : 0.9 }, TAU, 40);
  for (const [a, r] of [[0.6, 0.17], [2.9, 0.26], [4.7, 0.26]]) b.ball('satin', accent, 0.024, { x: Math.sin(a) * r, y: 0.72, z: Math.cos(a) * r }, 12);
  const seat = loft ? '#e9e4d8' : '#2a3950';
  benches(b, () => {
    b.box('fabric', seat, 0.92, 0.1, 0.42, { y: SEAT_HEIGHT - 0.05 }, 0.05);
    b.box('fabric', shade(seat, 1.07), 0.84, 0.2, 0.07, { y: 0.55, z: -0.2, rx: -0.16 }, 0.034);
    b.box('metal', loft ? BRASS : '#4a586d', 0.14, SEAT_HEIGHT - 0.1, 0.24, { y: (SEAT_HEIGHT - 0.1) / 2 }, 0.03);
    b.box('metal', loft ? BRASS : '#4a586d', 0.5, 0.02, 0.34, { y: 0.032 }, 0.008);
    b.box(light, sky.cool, 0.8, 0.01, 0.012, { y: SEAT_HEIGHT - 0.105, z: 0.2, gain: loft ? 1 : 0.9 });
  });
}

/** A celestial globe in its rings, on a stepped foot. */
function armillary(c: Court, pod: AtriumPod, seed: number): void {
  const { b, loft } = c;
  const sky = SKY[loft ? 'loft' : 'obsidian'];
  const R = Math.min(pod.room, 0.85);
  b.cyl('satin', loft ? '#f4efe4' : '#1c293c', R, R, 0.08, { y: 0.04 }, 48);
  b.torus('metal', sky.warm, R - 0.01, 0.014, { y: 0.08, rx: Math.PI / 2 }, TAU, 56);
  b.cyl('satin', sky.band, R * 0.72, R * 0.76, 0.08, { y: 0.12 }, 48);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    b.box('metal', sky.warm, 0.012, 0.004, i % 3 ? 0.06 : 0.12, { x: Math.sin(a) * R * 0.62, y: 0.162, z: Math.cos(a) * R * 0.62, ry: a });
  }
  b.cyl('metal', sky.warm, 0.035, 0.1, 0.26, { y: 0.29 }, 18);
  b.at({ y: 0.66, rz: 0.41, ry: seed }, () => {
    b.ball('satin', sky.band, 0.17, {}, 24);
    b.torus(loft ? 'satin' : 'glow', sky.cool, 0.172, 0.005, { rx: Math.PI / 2, gain: loft ? 1 : 0.9 }, TAU, 36);
    b.cyl('metal', sky.warm, 0.008, 0.008, 0.66, {}, 8);
    b.torus('metal', sky.warm, 0.3, 0.013, {}, TAU, 44);
    b.torus('metal', sky.warm, 0.3, 0.009, { ry: Math.PI / 2 }, TAU, 44);
    b.torus('metal', sky.warm, 0.31, 0.016, { rx: Math.PI / 2 }, TAU, 44);
  });
}

// ------------------------------------------------------------------ beacon
/** The plain atrium: inlays in the floor, a runner to each department, pods and planters. */
function plainAtrium(c: Court): void {
  const { b, kit, d, atrium, accent, seed, inward, loft } = c;
  const half = loft ? 0.36 : 0.4;
  for (const { mid, span } of ringArcs(ringCuts(d, inward))) for (const r of [atrium.ringR - half, atrium.ringR + half]) {
    const seg = Math.max(12, Math.round(span * 24));
    if (loft) b.add(sector(r - 0.015, r + 0.015, mid, span, seg), 'metal', BRASS, { y: 0.004 });
    else b.add(sector(r - 0.01, r + 0.01, mid, span, seg), 'glow', accent, { y: 0.006, gain: 0.5 });
  }
  const runner = new THREE.Color(accent).lerp(new THREE.Color('#f4e8d2'), 0.72);
  onWalkways(c, (len) => {
    const z = len / 2;
    if (loft) {
      b.box('fabric', runner, 0.88, 0.01, len, { y: 0.005, z }, 0.003);
      for (const s of [-1, 1]) b.box('metal', BRASS, 0.022, 0.012, len, { x: s * 0.45, y: 0.006, z });
    } else {
      for (const s of [-1, 1]) b.box('glow', accent, 0.02, 0.004, len, { x: s * 0.42, y: 0.007, z, gain: 0.65 });
      b.box('glow', accent, 0.012, 0.003, len, { y: 0.006, z, gain: 0.32 });
    }
  });
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => (pod.kind === 'huddle' ? huddlePod(b, kit, accent, seed + i * 7) : courtyardPlanter(b, kit, accent, seed + i * 5))));
  // Low lights in the color of the company
  onPosts(c, () => {
    b.cyl(loft ? 'matte' : 'satin', loft ? '#f1e6d3' : '#1f2b3c', 0.06, 0.075, 0.3, { y: 0.15 }, 18);
    b.cyl(loft ? 'satin' : 'glow', accent, 0.062, 0.062, 0.05, { y: 0.325, gain: 1.1 }, 18);
    b.cyl('metal', loft ? BRASS : TITAN, 0.066, 0.066, 0.018, { y: 0.358 }, 18);
  });
}

// ------------------------------------------------------------------ all themes
const FLOORS: Record<AtriumTheme, (c: Court) => void> = { golf: golfCourse, scales: marbleCourt, orrery: celestialFloor, beacon: plainAtrium };

const courtRadii = (d: DeckLayout): [number, number] => [d.ring.r + 0.78, d.inner - 0.3];

/** Radii of the brass rings. Grass has none. */
function inlayRadii(d: DeckLayout): number[] {
  const { ringR } = d.atrium!;
  const [r0, r1] = courtRadii(d);
  switch (d.atriumTheme) {
    case 'golf': return [];
    case 'scales': return [ringR - MEDALLION, ringR + MEDALLION, r0 + 0.16, r1 - 0.16];
    case 'orrery': return [ringR - ORBIT, ringR + ORBIT, (r0 + ringR - ORBIT) / 2, (r1 + ringR + ORBIT) / 2, r0, r1];
    default: return [ringR - 0.36, ringR + 0.36];
  }
}

const ringCuts = (d: DeckLayout, inward: number) => [{ at: inward, half: 0.16 }, ...(d.gm ? [{ at: d.gm.theta, half: d.gm.span / 2 + 0.12 }] : [])];

/** The brass in the floor of the courtyard, flat at y = 0, for the wave of light in the light theme. */
export function atriumInlays(d: DeckLayout, inward: number): THREE.BufferGeometry[] {
  if (!d.atrium) return [];
  const arcs = ringArcs(ringCuts(d, inward));
  return inlayRadii(d).flatMap((r) => arcs.map(({ mid, span }) => sector(r - 0.04, r + 0.04, mid, span, Math.max(12, Math.round(span * 24)))));
}

/** The whole courtyard goes into the static batch of the deck, so a theme costs no draw calls for each object. */
export function atriumScenery(b: Batch, kit: Kit, d: DeckLayout, accent: string, seed: number, inward: number): void {
  if (!d.atrium) return;
  const [r0, r1] = courtRadii(d);
  FLOORS[d.atriumTheme]({ b, kit, d, atrium: d.atrium, accent, seed, inward, loft: kit.spec.name === 'loft', r0, r1, cols: Math.round((TAU * d.atrium.ringR) / 1.05) });
}

// ------------------------------------------------------------------ command island
/** The carpet of the command island, in the frame of the island. */
export function islandRug(b: Batch, theme: AtriumTheme, loft: boolean, accent: string, inner: number, outer: number, span: number, y: number): void {
  const [a, z] = [inner + 0.22, outer - 0.22];
  const s = Math.max(0.24, span - 0.14);
  const band = (from: number, to: number, mat: MatKey, color: THREE.ColorRepresentation, dy = 0, gain = 1) => b.add(sector(from, to, 0, s), mat, color, { y: y + dy, gain });
  if (theme === 'golf') {
    // A tee box: mown in stripes
    const turf = TURF[loft ? 'loft' : 'obsidian'];
    const n = 6;
    for (let i = 0; i < n; i++) band(a + ((z - a) * i) / n, a + ((z - a) * (i + 1)) / n, 'matte', turf.fairway[i % 2]);
  } else if (theme === 'scales') {
    const m = MARBLE[loft ? 'loft' : 'obsidian'];
    band(a, z, 'fabric', loft ? '#8f3f35' : '#45202a');
    for (const [p, q] of [[a + 0.3, a + 0.34], [z - 0.12, z - 0.08]]) band(p, q, 'metal', loft ? BRASS : '#d1b06b', 0.002);
    band(a, a + 0.26, loft ? 'satin' : 'gloss', m.verde, 0.001);
  } else if (theme === 'orrery') {
    const sky = SKY[loft ? 'loft' : 'obsidian'];
    band(a, z, 'satin', sky.band);
    for (const k of [0.3, 0.55, 0.8]) band(a + (z - a) * k, a + (z - a) * k + 0.016, k === 0.55 && !loft ? 'glow' : 'metal', k === 0.55 && !loft ? sky.cool : sky.warm, 0.002, 0.6);
  } else if (loft) band(a, z, 'fabric', new THREE.Color(accent).lerp(new THREE.Color('#f4e6cf'), 0.62));
}

/** One telling object behind the chair, on the side without a walkway. It is lower than the screens. */
export function islandProp(b: Batch, theme: AtriumTheme, loft: boolean, accent: string): void {
  if (theme === 'golf') {
    // A bag of clubs on its stand
    b.at({ rz: 0.12, rx: 0.1 }, () => {
      b.cyl('fabric', loft ? '#f3ead8' : '#2c3a4f', 0.13, 0.11, 0.62, { y: 0.33 }, 20);
      for (const y of [0.06, 0.62]) b.torus(loft ? 'wood' : 'satin', loft ? WALNUT : '#46556b', 0.125, 0.022, { y, rx: Math.PI / 2 }, TAU, 24);
      b.box('fabric', accent, 0.16, 0.26, 0.07, { y: 0.28, z: 0.13 }, 0.03);
      for (let i = 0; i < 5; i++) {
        const a = i * 1.26;
        const h = 0.74 + (i % 3) * 0.07;
        b.cyl('metal', '#c9d0d8', 0.008, 0.008, 0.3, { x: Math.sin(a) * 0.06, y: h - 0.1, z: Math.cos(a) * 0.06 }, 6);
        if (i < 2) b.ball('satin', i ? accent : '#2b2f36', 0.05, { x: Math.sin(a) * 0.06, y: h + 0.07, z: Math.cos(a) * 0.06, sx: 1.35 }, 12);
        else b.box('metal', '#c9d0d8', 0.03, 0.07, 0.08, { x: Math.sin(a) * 0.06, y: h + 0.06, z: Math.cos(a) * 0.06, ry: a }, 0.01);
      }
    });
    for (const s of [-1, 1]) b.cyl('metal', '#8f98a5', 0.009, 0.009, 0.52, { x: s * 0.12, y: 0.24, z: -0.13, rx: 0.42, rz: s * 0.2 }, 6);
  } else if (theme === 'scales') {
    // A lectern with an open volume
    const wood = loft ? WALNUT : '#5a3d2b';
    b.box('wood', wood, 0.4, 0.05, 0.34, { y: 0.025 }, 0.012);
    b.box('wood', wood, 0.13, 0.74, 0.11, { y: 0.42 }, 0.02);
    b.at({ y: 0.82, rx: 0.42 }, () => {
      b.box('wood', wood, 0.5, 0.04, 0.36, {}, 0.01);
      for (const s of [-1, 1]) b.box('matte', '#f8f0de', 0.19, 0.03, 0.26, { x: s * 0.096, y: 0.036, rz: -s * 0.08 }, 0.006);
      b.box('satin', '#8d2f2a', 0.02, 0.006, 0.34, { x: 0.02, y: 0.056, z: -0.03 });
    });
  } else if (theme === 'orrery') {
    // A globe of stars
    const sky = SKY[loft ? 'loft' : 'obsidian'];
    b.cyl('metal', sky.warm, 0.16, 0.19, 0.03, { y: 0.015 }, 28);
    b.cyl('metal', sky.warm, 0.02, 0.05, 0.42, { y: 0.23 }, 16);
    b.at({ y: 0.66, rz: 0.41 }, () => {
      b.ball('satin', sky.band, 0.2, {}, 28);
      b.torus('metal', sky.warm, 0.235, 0.011, {}, TAU, 40);
      b.torus(loft ? 'satin' : 'glow', sky.cool, 0.203, 0.005, { rx: Math.PI / 2, gain: 0.9 }, TAU, 40);
    });
  }
}

// ------------------------------------------------------------------ plain pieces
/**
 * Low collaborative huddle seating pod for the scalable mid-ring atrium.
 * Origin at pod center; seats at x = +/-0.86 face inward toward the center table.
 */
function huddlePod(b: Batch, kit: Kit, accent: string, seed: number): void {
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
function courtyardPlanter(b: Batch, kit: Kit, accent: string, seed: number): void {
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
function ringArcs(cuts: { at: number; half: number }[]): { mid: number; span: number }[] {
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

