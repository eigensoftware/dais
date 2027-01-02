import * as THREE from 'three';
import type { AtriumTheme } from '../model/emblem';
import { Batch, sector, type MatKey } from './batch';
import { BRASS, leafShape, mug, roundTable, SEAT_HEIGHT, shade, TITAN, WALNUT, WOOD } from './furniture';
import type { Kit } from './kit';
import { HUDDLE_RADIUS, polar, PROMENADE, type AtriumLayout, type AtriumPod, type DeckLayout } from './layout';
import { rng } from './textures';

/**
 * The courtyard between the monument and the departments of a large deck. The layout says where the promenade, the
 * crossings, the pods, the trees and the posts are, and a theme says what they look like: a golf course, a marble court,
 * a celestial floor, a recording studio, a market exchange hall, an acoustic language courtyard, a stadium arena, or the plain atrium. People walk at y = 0,
 * so everything on a path is flat. Only a pod, a tree or a post stands up.
 */

/** Floor layers: above the mirror of the dark theme (0.012) and below the wave of light (`WAVE_Y`). */
const Y = { base: 0.014, path: 0.0165, line: 0.019 };
/** Half of the opening for the runner to the bridge. */
const GAP = 0.92;
/** Half of the same opening in the promenade, which goes up to the edge of the runner. */
const GATE = { loft: 0.66, obsidian: 0.77 };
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
  /** The free floor between the plaza walkway and the promenade. */
  r0: number;
  r1: number;
  /** Slabs or mown cells around the court. */
  cols: number;
}

/** Steps in the outline of one cell. All strips use the same steps, so no crack opens between two of them. */
const STEPS = 4;

type Radius = (u: number) => number;

/** The angle at `u`, from one side of the front opening (0) all the way round to the other side (1). `cut` is half of the opening as an angle. */
function angleAt(c: Pick<Court, 'inward'>, r: number, u: number, cut = Math.asin(Math.min(1, GAP / r))): number {
  return c.inward + cut + (TAU - cut * 2) * u;
}

/** A flat piece of floor between two outlines. Neighbours that share an outline have no seam. */
function strip(c: Court, r0: Radius, r1: Radius, u0 = 0, u1 = 1, cut?: (r: number) => number): THREE.BufferGeometry {
  const seg = Math.round((u1 - u0) * c.cols * STEPS);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const u = u0 + ((u1 - u0) * i) / seg;
    for (const r of [r0(u), r1(u)]) {
      const a = angleAt(c, r, u, cut?.(r));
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

/** A part of the promenade between two distances from its middle line. */
function lane(c: Court, from: number, to: number, u0 = 0, u1 = 1): THREE.BufferGeometry {
  const { r, gap } = c.atrium.promenade;
  const open = c.loft ? GATE.loft : GATE.obsidian;
  return strip(c, () => r + from, () => r + to, u0, u1, (at) => gap?.half ?? Math.asin(open / at));
}

/** In the frame of each joint or slab of the promenade: +z outward, at the middle line. */
function onLane(c: Court, step: number, fn: (i: number, n: number) => void): void {
  const { r, gap } = c.atrium.promenade;
  const cut = gap?.half ?? Math.asin((c.loft ? GATE.loft : GATE.obsidian) / r);
  const n = Math.round(((TAU - cut * 2) * r) / step);
  for (let i = 0; i < n; i++) c.b.at({ ry: angleAt(c, r, (i + 0.5) / n, cut) }, () => c.b.at({ z: r }, () => fn(i, n)));
}

/** A flat ribbon along a line on the floor. */
function ribbon(points: THREE.Vector3[], width: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  points.forEach((p, i) => {
    const d = points[Math.min(i + 1, points.length - 1)].clone().sub(points[Math.max(i - 1, 0)]).normalize();
    for (const s of [-width / 2, width / 2]) pos.push(p.x - d.z * s, 0, p.z + d.x * s);
    if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
  });
  return flat(pos, idx);
}

const onPod = (c: Court, p: { theta: number; r: number }, fn: () => void) => c.b.at({ x: Math.sin(p.theta) * p.r, z: Math.cos(p.theta) * p.r, ry: p.theta }, fn);

/** In the frame of each post. `side` is -1 or 1, for a pair that mirrors. */
function onPosts(c: Court, fn: (side: number) => void): void {
  for (const p of c.atrium.posts) c.b.at({ ry: p.theta }, () => c.b.at({ x: p.x, z: p.r }, () => fn(Math.sign(p.x))));
}

/** In the frame of each crossing: +z outward, from z = 0 to z = len. */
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
  loft: { rough: '#4a8244', fringe: '#5b9650', fairway: ['#6dab59', '#7cb866'], sand: '#f0deb2', path: '#e6d8bd', joint: '#cdbb98' },
  obsidian: { rough: '#103a27', fringe: '#164b31', fairway: ['#1b5d3b', '#226c46'], sand: '#a8946a', path: '#2c3646', joint: '#1b2431' },
};
/** Mown stripes across the fairway. */
const MOWN = 5;

function golfCourse(c: Court): void {
  const { b, d, loft, r0, r1, seed, accent, atrium } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const phase = (seed % 63) / 10;
  // One fairway sweeps round the whole court. It is wide and narrow in turn, and the rough takes what it leaves.
  const room = r1 - r0;
  const wave = (k: number, at: number): Radius => (u) => Math.sin(u * TAU * k + phase * at);
  const [slow, fast, drift] = [wave(3, 1), wave(5, 2), wave(2, 3)];
  const inner: Radius = (u) => r0 + room * (0.15 + slow(u) * 0.08 + fast(u) * 0.03);
  const outer: Radius = (u) => r1 - room * (0.19 + drift(u) * 0.11 + fast(u) * 0.035);
  const fringe = Math.min(0.15, room * 0.07);
  b.add(strip(c, () => r0, inner), 'matte', turf.rough, { y: Y.base });
  b.add(strip(c, outer, () => r1), 'matte', turf.rough, { y: Y.base });
  b.add(strip(c, inner, (u) => inner(u) + fringe), 'matte', turf.fringe, { y: Y.base });
  b.add(strip(c, (u) => outer(u) - fringe, outer), 'matte', turf.fringe, { y: Y.base });
  const mown = (k: number): Radius => (u) => inner(u) + fringe + (outer(u) - inner(u) - fringe * 2) * k;
  for (let i = 0; i < MOWN; i++) b.add(strip(c, mown(i / MOWN), mown((i + 1) / MOWN)), 'matte', turf.fairway[i % 2], { y: Y.base });
  if (!loft) for (const r of [inner, outer]) b.add(strip(c, (u) => r(u) - 0.007, (u) => r(u) + 0.007), 'glow', '#4fe08c', { y: Y.line - 0.003, gain: 0.4 });
  // The green of the monument goes on over the plaza. On a deck with one company the dais stands there.
  if (d.ring.bridge) {
    b.add(sector(1.56, 1.98, 0, TAU, 72), 'matte', turf.fairway[1], { y: 0.0025 });
    b.add(sector(1.98, 2.28, 0, TAU, 72), 'matte', turf.rough, { y: 0.0025 });
  }

  // The cart path: the promenade and the crossings. All edges lie below all surfaces, so paths that meet become one.
  const [edge, edgeColor]: [MatKey, string] = loft ? ['wood', WALNUT] : ['satin', '#4a586d'];
  const { half } = PROMENADE;
  b.add(lane(c, -half, half), edge, edgeColor, { y: Y.path - 0.0008 });
  b.add(lane(c, 0.05 - half, half - 0.05), 'matte', turf.path, { y: Y.path + 0.0018 });
  const joint = (z = 0, ry = 0) => b.add(new THREE.PlaneGeometry(0.022, half * 2 - 0.16).rotateX(-Math.PI / 2), 'matte', turf.joint, { y: Y.line + 0.0006, z, ry });
  onLane(c, 0.5, (i, n) => { if (i && i < n - 1) joint(); });
  if (!loft) for (const s of [-1, 1]) b.add(lane(c, s * (half - 0.02) - 0.008, s * (half - 0.02) + 0.008), 'glow', accent, { y: Y.path + 0.0002, gain: 0.6 });
  onWalkways(c, (len) => {
    const line = [0.02, len / 2, len + 0.07].map((z) => new THREE.Vector3(0, 0, z));
    b.add(ribbon(line, 1.02), edge, edgeColor, { y: Y.path - 0.0008 });
    b.add(ribbon(line, 0.92), 'matte', turf.path, { y: Y.path + 0.0018 });
    if (!loft) for (const s of [-1, 1]) b.box('glow', accent, 0.016, 0.0004, len, { x: s * 0.485, y: Y.path + 0.0002, z: len / 2, gain: 0.6 });
    const n = Math.round(len / 0.5);
    for (let i = 0; i < n; i++) joint(((i + 0.5) * len) / n, Math.PI / 2);
  });

  let bunkers = 0;
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') clubhouseBenches(c, seed + i);
    else if (pod.kind === 'feature') pond(c, pod, seed + i);
    else if (bunkers++ < 2) bunker(c, pod.room, seed + i);
    else courtyardPlanter(b, c.kit, accent, seed + i * 5);
  }));
  atrium.trees.forEach((t, i) => onPod(c, t, () => courseTree(c, i, seed)));
  // Tee markers
  onPosts(c, () => {
    b.cyl(loft ? 'wood' : 'metal', loft ? WALNUT : '#39465a', 0.035, 0.045, 0.2, { y: 0.1 }, 12);
    b.ball('satin', accent, 0.085, { y: 0.25 }, 16);
    if (loft) b.torus('metal', BRASS, 0.045, 0.01, { y: 0.18, rx: Math.PI / 2 }, TAU, 16);
    else b.torus('glow', accent, 0.05, 0.008, { y: 0.17, rx: Math.PI / 2, gain: 1.1 }, TAU, 16);
  });
}

/** From the middle to the shore at the angle `a`, as a part of half of the length (x) and half of the depth (z). */
type Shore = (a: number) => [x: number, z: number];

/** A round shape in layers. `profile` goes from the outside to the middle: part of the way to the shore, then the height. */
function basin(shore: Shore, profile: [k: number, y: number][], bend = Infinity): THREE.BufferGeometry {
  const seg = 64;
  const pos: number[] = [];
  const idx: number[] = [];
  for (const [k, y] of profile) for (let i = 0; i <= seg; i++) {
    const [x, z] = shore((i / seg) * TAU);
    // Along the arc of the court
    const a = (x * k) / bend;
    pos.push(bend === Infinity ? x * k : Math.sin(a) * (bend + z * k), y, bend === Infinity ? z * k : Math.cos(a) * (bend + z * k) - bend);
  }
  for (let j = 0; j < profile.length - 1; j++) for (let i = 0; i < seg; i++) {
    const [p, q] = [j * (seg + 1) + i, (j + 1) * (seg + 1) + i];
    idx.push(p, p + 1, q, q, p + 1, q + 1);
  }
  return flat(pos, idx);
}

const WATER = {
  loft: { deep: ['#0c5a66', '#11707a', '#1c8a90'], stone: ['#d9cbb0', '#c4b497', '#e8dcc4'], light: '#8fd6d2', reed: '#6d8f3f', pad: '#5d9a4e' },
  obsidian: { deep: ['#07505c', '#0b6b74', '#12878b'], stone: ['#55647a', '#465468', '#66768d'], light: '#5fe6de', reed: '#2f7d5a', pad: '#1f7a55' },
};

/** A water hazard: a turf lip, a shore of flat stones, and dark glossy water that is a little lower than both. */
function pond(c: Court, pod: AtriumPod, seed: number): void {
  const { b, loft } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const w = WATER[loft ? 'loft' : 'obsidian'];
  const r = rng(seed * 13 + 5);
  // A bean: one end is fuller, and the side to the plaza has a shallow bay.
  const shore: Shore = (a) => {
    const [x, z] = [Math.sin(a), Math.cos(a)];
    return [x * pod.long * 0.97, z * pod.room * (0.84 + x * 0.1 - (z < 0 ? 0.3 * (1 - Math.abs(x)) : 0))];
  };
  const add = (profile: [number, number][], mat: MatKey, color: string) => b.add(basin(shore, profile, pod.r), mat, color);
  add([[1, Y.base], [0.97, 0.055], [0.93, 0.085], [0.88, 0.09]], 'matte', turf.rough);
  add([[0.88, 0.09], [0.85, 0.095], [0.81, 0.085], [0.785, 0.045]], 'satin', w.stone[1]);
  // Three tones from the shore to the deep middle
  add([[0.8, 0.05], [0.62, 0.05]], 'gloss', w.deep[2]);
  add([[0.62, 0.05], [0.4, 0.05]], 'gloss', w.deep[1]);
  add([[0.4, 0.05], [0.001, 0.05]], 'gloss', w.deep[0]);
  const on = (a: number, k: number) => {
    const [x, z] = shore(a);
    const t = (x * k) / pod.r;
    return { x: Math.sin(t) * (pod.r + z * k), z: Math.cos(t) * (pod.r + z * k) - pod.r };
  };
  // Light on the water: thin lines that follow the shore, each only for a part of the way
  for (const [k, from, span] of [[0.7, 0.5, 1.5], [0.7, 3.6, 1.1], [0.52, 2.2, 1.3], [0.5, 5.1, 1], [0.3, 0.2, 1.2]]) {
    const line = Array.from({ length: 21 }, (_, i) => { const p = on(from + (span * i) / 20, k); return new THREE.Vector3(p.x, 0, p.z); });
    b.add(ribbon(line, 0.014), loft ? 'satin' : 'glow', w.light, { y: 0.0525, gain: loft ? 1 : 0.55 });
  }
  const stones = 30;
  for (let i = 0; i < stones; i++) {
    const a = ((i + r() * 0.5) / stones) * TAU;
    const size = 0.07 + r() * 0.06;
    b.ball('matte', w.stone[i % 3], size, { ...on(a, 0.835), y: 0.085, ry: r() * 6, sx: 1.3, sy: 0.45 }, 8);
  }
  // Two groups of reeds at the ends, and lily pads
  for (const a of [1.25, 4.9]) for (let i = 0; i < 9; i++) {
    const p = on(a + (r() - 0.5) * 0.35, 0.74 + r() * 0.06);
    const h = 0.2 + r() * 0.2;
    b.cyl('matte', shade(w.reed, 0.85 + r() * 0.35), 0.004, 0.011, h, { ...p, y: 0.05 + h / 2, rx: (r() - 0.5) * 0.3, rz: (r() - 0.5) * 0.3 }, 5);
    if (i % 3 === 0) b.capsule('matte', loft ? '#7a4f2c' : '#5b4634', 0.016, 0.05, { ...p, y: 0.05 + h });
  }
  for (const [a, k, size] of [[1.6, 0.56, 0.1], [1.85, 0.62, 0.075], [1.4, 0.45, 0.065], [4.3, 0.55, 0.085]]) {
    b.add(new THREE.CircleGeometry(size, 18, 0.3, TAU - 0.6).rotateX(-Math.PI / 2), 'matte', w.pad, { ...on(a, k), y: 0.054, ry: a * 7 });
  }
  b.ball('satin', loft ? '#f6c9d4' : '#d79ab0', 0.03, { ...on(1.85, 0.62), y: 0.075, sy: 0.8 }, 10);
}

/** A small sculpted tree on a mound of turf: a pine, a cypress, or a round crown. People on a path see over it or past it. */
function courseTree(c: Court, i: number, seed: number): void {
  const { b, loft } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const r = rng(seed * 7 + i * 31 + 3);
  const bark = loft ? '#7d5736' : '#4b4038';
  const greens = loft ? ['#3f7a42', '#4f8d4a', '#63a055'] : ['#17553d', '#1f6a4a', '#2a7f59'];
  b.add(basin((a) => [Math.sin(a) * 0.4, Math.cos(a) * 0.4], [[1, Y.base], [0.9, 0.05], [0.6, 0.08], [0.001, 0.09]]), 'matte', turf.rough);
  b.cyl('matte', loft ? '#8a6a48' : '#2e2a28', 0.15, 0.19, 0.02, { y: 0.09 }, 20);
  const turn = r() * 6;
  if (i % 3 === 0) {
    b.cyl('wood', bark, 0.035, 0.055, 0.4, { y: 0.28 }, 10);
    // Tiers of a pine. Few sides keep the look of a carved model.
    for (const [k, [y, wide, high]] of ([[0.5, 0.38, 0.46], [0.78, 0.31, 0.42], [1.04, 0.235, 0.38], [1.28, 0.155, 0.34]] as const).entries()) {
      b.add(new THREE.ConeGeometry(wide, high, 9).toNonIndexed(), 'matte', greens[Math.min(2, k)], { y, ry: turn + k * 0.5 });
    }
  } else if (i % 3 === 1) {
    b.cyl('wood', bark, 0.055, 0.075, 0.62, { y: 0.38, rz: 0.06, ry: turn }, 10);
    for (const s of [-1, 1]) b.cyl('wood', bark, 0.022, 0.035, 0.36, { x: s * 0.09, y: 0.74, rz: -s * 0.6 }, 8);
    for (const [x, y, z, size, tone] of [[0, 1.06, 0, 0.32, 1], [0.21, 0.95, 0.08, 0.23, 0], [-0.2, 0.97, -0.07, 0.24, 0], [0.04, 0.98, -0.2, 0.21, 0], [-0.05, 0.95, 0.2, 0.21, 1], [0.05, 1.22, 0.02, 0.22, 2]]) {
      b.ball('matte', greens[tone], size, { x, y, z, sy: 0.82 }, 14);
    }
  } else {
    b.cyl('wood', bark, 0.035, 0.05, 0.3, { y: 0.22 }, 10);
    for (const [x, y, z, wide, high, tone] of [[0, 0.84, 0, 0.185, 0.56, 0], [0.05, 0.72, 0.05, 0.16, 0.42, 1], [-0.05, 0.76, 0.04, 0.15, 0.42, 1]]) b.ball('matte', greens[tone], 1, { x, y, z, sx: wide, sy: high, sz: wide }, 16);
  }
}

/** A bowl of sand with a raised grass lip. `room` is the radius that it may use. */
function bunker(c: Court, room: number, seed: number): void {
  const { b, loft } = c;
  const turf = TURF[loft ? 'loft' : 'obsidian'];
  const turn = seed % 6;
  const shore: Shore = (a) => {
    const k = room * (0.8 + Math.cos(a * 2 + turn) * 0.13 + Math.cos(a * 3 - turn) * 0.07);
    return [Math.sin(a) * k, Math.cos(a) * k];
  };
  b.add(basin(shore, [[1, Y.base], [0.95, 0.06], [0.89, 0.105], [0.83, 0.115], [0.79, 0.09]]), 'matte', turf.rough);
  b.add(basin(shore, [[0.79, 0.09], [0.66, 0.05], [0.45, 0.032], [0.2, 0.026], [0.001, 0.025]]), 'matte', turf.sand);
  // A rake on the edge, and the ball that somebody must play from here
  b.at({ x: room * 0.3, y: 0.11, z: -room * 0.18, ry: 0.7 + turn }, () => {
    b.cyl('wood', loft ? WOOD : '#7a8699', 0.014, 0.014, room * 0.78, { rx: Math.PI / 2 }, 8);
    b.box('wood', loft ? WALNUT : '#566377', 0.26, 0.03, 0.03, { z: room * 0.39 }, 0.008);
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

  const { half } = PROMENADE;
  const rim = half - 0.055;
  b.add(lane(c, -half, half), stone, m.verde, { y: Y.path });
  for (const s of [-1, 1]) b.add(lane(c, s * rim - 0.0125, s * rim + 0.0125), 'metal', gold, { y: Y.line });
  const tiles = Math.round((TAU * atrium.promenade.r) / 0.86);
  for (let i = 0; i < tiles; i++) b.add(lane(c, 0.03 - rim, rim - 0.03, (i + 0.018) / tiles, (i + 0.982) / tiles), stone, m.pale, { y: Y.line - 0.001 });
  onLane(c, 0.86, () => b.add(new THREE.CircleGeometry(0.09, 4).rotateX(-Math.PI / 2), stone, m.rosso, { y: Y.line + 0.0015 }));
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
  const pillar = () => {
    column(b, m.shaft, gold, 0.085, 0.5);
    b.cyl('matte', loft ? '#d9c8ab' : '#4f4a42', 0.12, 0.085, 0.1, { y: 0.55 }, 16);
    b.ball('matte', loft ? '#5d8a4c' : '#21604e', 0.14, { y: 0.69 }, 14);
  };
  onPosts(c, pillar);
  for (const t of atrium.trees) onPod(c, t, () => b.at({ s: 1.25 }, pillar));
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
  // The outer orbit is the promenade, and a line of light joins it to the plaza.
  const { half } = PROMENADE;
  b.add(lane(c, -half, half), loft ? 'satin' : 'gloss', sky.band, { y: Y.path });
  for (const s of [-1, 1]) b.add(lane(c, s * (half - 0.02) - 0.012, s * (half - 0.02) + 0.012), 'metal', sky.warm, { y: Y.line });
  onLane(c, 0.5, (i) => cool(new THREE.CircleGeometry(i % 2 ? 0.03 : 0.055, 16).rotateX(-Math.PI / 2), Y.line + 0.001, 0.9));
  onWalkways(c, (len) => {
    for (const s of [-1, 1]) b.box('metal', sky.warm, 0.024, 0.003, len, { x: s * 0.46, y: Y.line, z: len / 2 });
    b.box(loft ? 'satin' : 'gloss', sky.band, 0.9, 0.003, len, { y: Y.path, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.5));
    for (let i = 0; i < n; i++) cool(new THREE.CircleGeometry(i % 2 ? 0.03 : 0.055, 16).rotateX(-Math.PI / 2), Y.line + 0.001, 0.9, { z: ((i + 0.5) * len) / n });
  });

  atrium.pods.forEach((pod, i) => onPod(c, pod, () => (pod.kind === 'huddle' ? orbitConsole(c) : armillary(c, pod, seed + i))));
  const star = () => {
    b.cyl('metal', loft ? BRASS : '#5c6a80', 0.022, 0.06, 0.36, { y: 0.18 }, 14);
    b.ball(loft ? 'satin' : 'glow', sky.cool, 0.06, { y: 0.42, gain: loft ? 1 : 0.9 }, 16);
    b.torus('metal', sky.warm, 0.11, 0.009, { y: 0.42, rx: Math.PI / 2 - 0.4 }, TAU, 28);
  };
  onPosts(c, star);
  for (const t of atrium.trees) onPod(c, t, () => b.at({ s: 1.7 }, star));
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

// ------------------------------------------------------------------ music (Recording Studio Courtyard)
const STUDIO = {
  loft: {
    floor: ['#d9bc94', '#cba97e'],
    seam: '#9e7c54',
    band: '#2b2428',
    carpet: ['#7d3730', '#6d2f29'],
    path: '#f2e8d8',
    edge: WALNUT,
    brass: BRASS,
    amber: '#e5922c',
    vu: '#3a9c63',
    tube: '#ffd480',
    vinyl: '#1e1b22',
    seat: '#8a4431',
    wood: WALNUT,
    grille: '#523b2c',
  },
  obsidian: {
    floor: ['#191620', '#201c2a'],
    seam: '#0f0d15',
    band: '#120f1a',
    carpet: ['#2a1829', '#341e33'],
    path: '#221d2d',
    edge: '#3c3145',
    brass: '#d4b36a',
    amber: '#ffaa44',
    vu: '#3be08c',
    tube: '#ffd47a',
    vinyl: '#100e16',
    seat: '#452333',
    wood: '#463128',
    grille: '#2a2233',
  },
};

function studioCourt(c: Court): void {
  const { b, loft, r0, r1, cols, atrium, seed, accent } = c;
  const st = STUDIO[loft ? 'loft' : 'obsidian'];
  const amberMat: MatKey = loft ? 'satin' : 'glow';
  const vuMat: MatKey = loft ? 'satin' : 'glow';
  const floorMat: MatKey = loft ? 'wood' : 'satin';
  const edge = (at: number) => () => at;

  // Inner and outer dark acoustic isolation framing channels
  const trim = 0.16;
  b.add(strip(c, edge(r0), edge(r0 + trim)), 'satin', st.band, { y: Y.base });
  b.add(strip(c, edge(r1 - trim), edge(r1)), 'satin', st.band, { y: Y.base });

  const inner = r0 + trim;
  const outer = r1 - trim;
  const grooveHalf = Math.min(0.46, Math.max(0.24, (outer - inner) * 0.23));
  const bandIn = Math.max(inner + 0.1, atrium.ringR - grooveHalf);
  const bandOut = Math.min(outer - 0.1, atrium.ringR + grooveHalf);

  // Live-room hardwood parquet zones inside & outside the central vinyl-groove acoustic runner
  for (const [a, z] of [[inner, bandIn], [bandOut, outer]]) {
    if (z - a < 0.08) continue;
    const rows = Math.max(1, Math.round((z - a) / 0.68));
    for (let i = 0; i < rows; i++) {
      const p = a + ((z - a) * i) / rows;
      const q = a + ((z - a) * (i + 1)) / rows;
      for (let k = 0; k < cols; k++) {
        b.add(strip(c, edge(p), edge(q), k / cols, (k + 1) / cols), floorMat, st.floor[(i + k) % 2], { y: Y.base });
      }
      if (i > 0) b.add(ringStrip(c, p, 0.018), 'matte', st.seam, { y: Y.base + 0.001 });
    }
  }

  // Concentric studio acoustic carpet / vinyl-groove tracking ring around the middle of the courtyard
  const grooves = 3;
  for (let i = 0; i < grooves; i++) {
    const p = bandIn + ((bandOut - bandIn) * i) / grooves;
    const q = bandIn + ((bandOut - bandIn) * (i + 1)) / grooves;
    b.add(strip(c, edge(p), edge(q)), loft ? 'fabric' : 'satin', st.carpet[i % 2], { y: Y.base });
    if (i > 0) b.add(ringStrip(c, p, 0.018), amberMat, st.amber, { y: Y.path + 0.001, gain: loft ? 1 : 0.6 });
  }

  // Subtle radial studio measure-bar / timecode fret ticks across the groove ring
  const measures = Math.max(12, Math.round((TAU * atrium.ringR) / 1.4));
  for (let i = 0; i < measures; i++) {
    const a = angleAt(c, atrium.ringR, (i + 0.5) / measures);
    const pts = [polar(a, bandIn + 0.03), polar(a, bandOut - 0.03)];
    const major = i % 4 === 0;
    b.add(ribbon(pts, major ? 0.026 : 0.015), major ? amberMat : 'metal', major ? st.amber : st.brass, {
      y: Y.path + 0.0015,
      gain: loft ? 1 : 0.65,
    });
  }

  // Crisp concentric brass inlay rings (also feed the Loft light wave)
  for (const r of inlayRadii(c.d)) b.add(ringStrip(c, r, 0.028), 'metal', st.brass, { y: Y.line });

  // Outer studio corridor promenade with walnut curb, brass cable-channel rails & VU-meter bar ticks
  const { half } = PROMENADE;
  const rim = half - 0.048;
  b.add(lane(c, -half, half), loft ? 'wood' : 'satin', st.edge, { y: Y.path - 0.0006 });
  b.add(lane(c, 0.05 - half, half - 0.05), loft ? 'matte' : 'satin', st.path, { y: Y.path + 0.0012 });
  for (const s of [-1, 1]) b.add(lane(c, s * rim - 0.011, s * rim + 0.011), 'metal', st.brass, { y: Y.line });
  onLane(c, 0.52, (i) => {
    const barLen = [0.1, 0.18, 0.26, 0.22, 0.14, 0.28][i % 6];
    const peak = i % 6 === 5;
    const mid = i % 3 === 1;
    b.add(
      new THREE.PlaneGeometry(0.026, barLen).rotateX(-Math.PI / 2),
      peak ? amberMat : mid ? vuMat : 'metal',
      peak ? st.amber : mid ? st.vu : st.brass,
      { y: Y.line + 0.0008, gain: loft ? 1 : 0.72 },
    );
  });

  // Side crossings matching the studio corridor with inlaid equalizer bars
  onWalkways(c, (len) => {
    b.box(loft ? 'wood' : 'satin', st.edge, 1.06, 0.003, len, { y: Y.path - 0.0006, z: len / 2 });
    b.box(loft ? 'matte' : 'satin', st.path, 0.92, 0.003, len, { y: Y.path + 0.0012, z: len / 2 });
    for (const s of [-1, 1]) b.box('metal', st.brass, 0.022, 0.003, len, { x: s * 0.48, y: Y.line, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.52));
    for (let i = 0; i < n; i++) {
      const barLen = [0.14, 0.24, 0.18, 0.28][i % 4];
      const peak = i % 4 === 3;
      b.add(
        new THREE.PlaneGeometry(barLen, 0.026).rotateX(-Math.PI / 2),
        peak ? amberMat : 'metal',
        peak ? st.amber : st.brass,
        { y: Y.line + 0.0008, z: ((i + 0.5) * len) / n, gain: loft ? 1 : 0.72 },
      );
    }
  });

  // Courtyard pods: producer's listening lounges, curved analog mixing console island & vintage amp/vinyl pods
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') studioLoungeHuddle(c, seed + i * 7);
    else if (pod.kind === 'feature') studioConsolePit(c, pod, accent);
    else studioAmpVinylPod(c, pod, accent);
  }));

  // Warm "ON AIR" amber studio bollards flanking every crossing
  onPosts(c, () => studioOnAirBollard(b, st, loft, 1));

  // Low-profile studio acoustic diffuser & reference monitor totems at tree positions (max height < 1.06m)
  for (const t of atrium.trees) onPod(c, t, () => studioMonitorTotem(b, st, loft));
}

/** Compact studio "ON AIR" warm-amber lantern bollard with acoustic louver rings (max r <= 0.125, h <= 0.56). */
function studioOnAirBollard(b: Batch, st: (typeof STUDIO)['loft'], loft: boolean, scale: number): void {
  b.at({ s: scale }, () => {
    b.cyl('satin', st.band, 0.1, 0.118, 0.08, { y: 0.04 }, 16);
    b.cyl('metal', st.brass, 0.05, 0.062, 0.27, { y: 0.215 }, 14);
    b.cyl('glow', st.tube, 0.052, 0.052, 0.13, { y: 0.415, gain: loft ? 1.15 : 1.55 }, 16);
    for (const y of [0.358, 0.415, 0.472]) b.torus('metal', st.brass, 0.068, 0.008, { y, rx: Math.PI / 2 }, TAU, 18);
    b.cyl('satin', st.band, 0.038, 0.088, 0.052, { y: 0.515 }, 16);
    b.ball('metal', st.brass, 0.02, { y: 0.555 }, 10);
  });
}

/** Low-profile wooden acoustic diffuser column crowned by a studio reference monitor (max r <= 0.35, h <= 0.92). */
function studioMonitorTotem(b: Batch, st: (typeof STUDIO)['loft'], loft: boolean): void {
  const amberMat: MatKey = loft ? 'satin' : 'glow';
  b.cyl('satin', st.band, 0.33, 0.35, 0.06, { y: 0.03 }, 32);
  b.torus('metal', st.brass, 0.335, 0.012, { y: 0.06, rx: Math.PI / 2 }, TAU, 32);
  b.add(sector(0.21, 0.238, 0, TAU, 28), amberMat, st.amber, { y: 0.063, gain: loft ? 1 : 0.85 });

  // Stepped wooden quadratic-residue acoustic diffuser spine around a walnut pedestal
  b.box('wood', st.wood, 0.16, 0.52, 0.16, { y: 0.32 }, 0.012);
  const slats = [
    { x: -0.12, z: 0.04, h: 0.42 },
    { x: 0.12, z: 0.04, h: 0.48 },
    { x: -0.06, z: -0.12, h: 0.36 },
    { x: 0.06, z: -0.12, h: 0.45 },
  ];
  for (const s of slats) {
    b.box('wood', loft ? '#c9a06c' : '#5a4033', 0.055, s.h, 0.055, { x: s.x, y: 0.06 + s.h / 2, z: s.z }, 0.006);
    b.box('metal', st.brass, 0.06, 0.014, 0.06, { x: s.x, y: 0.06 + s.h + 0.007, z: s.z }, 0.002);
  }

  // Dual-faced studio reference monitor head (top y <= 0.90)
  b.box('metal', st.brass, 0.24, 0.022, 0.2, { y: 0.59 }, 0.004);
  b.box('satin', st.band, 0.23, 0.28, 0.18, { y: 0.74 }, 0.016);
  for (const sz of [-1, 1]) {
    b.torus('metal', st.brass, 0.064, 0.008, { y: 0.695, z: sz * 0.092 }, TAU, 20);
    b.cyl('satin', st.grille, 0.048, 0.056, 0.014, { y: 0.695, z: sz * 0.088, rx: Math.PI / 2 }, 16);
    b.ball('glow', st.tube, 0.024, { y: 0.815, z: sz * 0.09, gain: loft ? 1.15 : 1.5 }, 10);
  }
}

/** Long feature pod: curved recording-studio live-room rug, analog mixing console desk & twin studio monitor wedges. */
function studioConsolePit(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const st = STUDIO[loft ? 'loft' : 'obsidian'];
  const amberMat: MatKey = loft ? 'satin' : 'glow';
  const vuMat: MatKey = loft ? 'satin' : 'glow';

  const shore: Shore = (a) => [Math.sin(a) * pod.long * 0.94, Math.cos(a) * pod.room * 0.85];
  b.add(basin(shore, [[1, Y.base], [0.95, 0.056], [0.89, 0.072], [0.85, 0.064]], pod.r), 'satin', st.band);
  b.add(basin(shore, [[0.85, 0.064], [0.52, 0.062], [0.001, 0.06]], pod.r), loft ? 'fabric' : 'satin', st.carpet[0]);

  // Brass & amber-glow acoustic perimeter inlays on the studio stage island
  for (const [k, mat, col] of [[0.78, 'metal', st.brass], [0.64, amberMat, st.amber]] as [number, MatKey, string][]) {
    const pts = Array.from({ length: 49 }, (_, i) => {
      const [sx, sz] = shore((i / 48) * TAU);
      const t = (sx * k) / pod.r;
      return new THREE.Vector3(Math.sin(t) * (pod.r + sz * k), 0, Math.cos(t) * (pod.r + sz * k) - pod.r);
    });
    b.add(ribbon(pts, 0.018), mat, col, { y: 0.066, gain: loft ? 1 : 0.85 });
  }

  // Central sculpted analog recording mixing console with sloped fader deck & glowing VU meter bridge (h <= 0.72)
  const consoleW = Math.min(pod.long * 0.68, 1.32);
  const baseY = 0.064;
  // Console pedestal & walnut side cheeks
  b.box('satin', st.band, consoleW * 0.86, 0.34, 0.36, { y: baseY + 0.17 }, 0.014);
  for (const s of [-1, 1]) {
    b.box('wood', st.wood, 0.065, 0.44, 0.56, { x: s * (consoleW * 0.5 - 0.02), y: baseY + 0.24 }, 0.016);
    b.box('metal', st.brass, 0.072, 0.018, 0.57, { x: s * (consoleW * 0.5 - 0.02), y: baseY + 0.46 }, 0.004);
  }
  // Sloped console control surface with fader tracks & staggered fader caps
  b.at({ y: baseY + 0.43, z: 0.03, rx: 0.22 }, () => {
    b.box('satin', loft ? '#3a343a' : '#1b1824', consoleW - 0.1, 0.05, 0.46, {}, 0.01);
    const channels = 7;
    for (let i = 0; i < channels; i++) {
      const fx = ((i / (channels - 1)) - 0.5) * (consoleW - 0.26);
      const faderZ = 0.04 + Math.sin(i * 1.15) * 0.075;
      b.box('matte', st.vinyl, 0.012, 0.008, 0.22, { x: fx, y: 0.028, z: 0.05 });
      b.box('metal', i === 3 ? accent : st.brass, 0.042, 0.024, 0.026, { x: fx, y: 0.038, z: faderZ }, 0.004);
      // Small rotary EQ pots above each fader
      for (const qz of [-0.1, -0.16]) {
        b.cyl('metal', st.brass, 0.014, 0.016, 0.018, { x: fx, y: 0.034, z: qz }, 8);
      }
    }
  });
  // Overhead glowing VU meter bridge along the rear edge of the mixing console
  b.box('satin', st.band, consoleW - 0.1, 0.14, 0.12, { y: baseY + 0.56, z: -0.18 }, 0.012);
  b.box('metal', st.brass, consoleW - 0.08, 0.018, 0.13, { y: baseY + 0.635, z: -0.18 }, 0.004);
  for (let i = 0; i < 6; i++) {
    const mx = ((i / 5) - 0.5) * (consoleW - 0.28);
    b.box('glow', i % 3 === 2 ? st.vu : st.tube, 0.11, 0.068, 0.016, { x: mx, y: baseY + 0.56, z: -0.116, gain: loft ? 1.15 : 1.45 });
  }

  // Pair of angled studio reference monitor wedges flanking both curved ends of the island
  const span = Math.min(pod.long - pod.room * 0.78, pod.long * 0.56);
  for (const s of [-1, 1]) {
    const ang = (s * span) / pod.r;
    const mx = Math.sin(ang) * pod.r;
    const mz = Math.cos(ang) * pod.r - pod.r;
    b.at({ x: mx, z: mz, ry: ang - s * 1.15 }, () => {
      b.cyl('metal', st.brass, 0.04, 0.09, 0.22, { y: baseY + 0.11 }, 14);
      b.box('wood', st.wood, 0.26, 0.34, 0.22, { y: baseY + 0.38 }, 0.016);
      b.box('satin', st.band, 0.22, 0.3, 0.018, { y: baseY + 0.38, z: 0.106 }, 0.004);
      b.torus('metal', st.brass, 0.072, 0.009, { y: baseY + 0.32, z: 0.116 }, TAU, 20);
      b.cyl('satin', st.grille, 0.055, 0.065, 0.014, { y: baseY + 0.32, z: 0.112, rx: Math.PI / 2 }, 16);
      b.ball(vuMat, st.amber, 0.024, { y: baseY + 0.46, z: 0.114, gain: loft ? 1.1 : 1.4 }, 10);
    });
  }
}

/** Compact pod: circular vinyl-record stage dais topped with a mini vintage tube amplifier & glowing vacuum tubes (h <= 0.76). */
function studioAmpVinylPod(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const st = STUDIO[loft ? 'loft' : 'obsidian'];
  const amberMat: MatKey = loft ? 'satin' : 'glow';
  const R = Math.min(pod.room * 0.86, 0.82);

  b.cyl('satin', st.band, R, R + 0.03, 0.064, { y: 0.032 }, 40);
  // Flat oversized vinyl record floor graphic inlaid on top of the circular dais
  b.cyl('gloss', st.vinyl, R * 0.9, R * 0.9, 0.02, { y: 0.07 }, 40);
  b.torus('metal', st.brass, R * 0.92, 0.013, { y: 0.078, rx: Math.PI / 2 }, TAU, 40);
  for (const k of [0.76, 0.64, 0.52]) {
    b.add(sector(R * k, R * k + 0.014, 0, TAU, 36), 'metal', st.brass, { y: 0.082 });
  }
  b.add(sector(R * 0.34, R * 0.46, 0, TAU, 32), amberMat, accent, { y: 0.083, gain: loft ? 1 : 0.85 });

  // Miniature boutique combo tube amp stack centered on the vinyl dais (top y <= 0.74)
  b.box('satin', loft ? '#c9ad84' : '#241e2e', 0.46, 0.36, 0.28, { y: 0.26 }, 0.018);
  b.box('fabric', st.grille, 0.38, 0.26, 0.018, { y: 0.25, z: 0.136 }, 0.004);
  b.torus('metal', st.brass, 0.095, 0.009, { y: 0.25, z: 0.146 }, TAU, 24);
  b.box('wood', st.wood, 0.42, 0.14, 0.22, { y: 0.51 }, 0.012);
  b.box('metal', st.brass, 0.36, 0.068, 0.014, { y: 0.51, z: 0.11 }, 0.004);
  for (const tx of [-0.11, 0, 0.11]) {
    b.cyl('metal', st.brass, 0.024, 0.026, 0.028, { x: tx, y: 0.594 }, 12);
    b.cyl('glow', st.tube, 0.016, 0.018, 0.09, { x: tx, y: 0.65, gain: loft ? 1.15 : 1.5 }, 12);
    b.ball('glass', loft ? '#f4e6d2' : '#9ed4f0', 0.024, { x: tx, y: 0.695 }, 10);
  }
}

/** Producer's listening lounge huddle pod: circular acoustic rug, turntable listening table & tufted studio sofas. */
function studioLoungeHuddle(c: Court, seed: number): void {
  const { b, kit, loft, accent } = c;
  const st = STUDIO[loft ? 'loft' : 'obsidian'];
  const amberMat: MatKey = loft ? 'satin' : 'glow';

  b.cyl('fabric', st.carpet[0], HUDDLE_RADIUS, HUDDLE_RADIUS, 0.02, { y: 0.01 }, 48);
  b.add(sector(HUDDLE_RADIUS - 0.075, HUDDLE_RADIUS - 0.035, 0, TAU, 48), 'metal', st.brass, { y: 0.021 });
  b.add(sector(0.75, 0.785, 0, TAU, 40), amberMat, st.amber, { y: 0.021, gain: loft ? 1 : 0.75 });

  roundTable(b, kit, 0.44, 0.58);
  // Tabletop miniature vinyl turntable (walnut plinth, black vinyl LP, accent label, brass tonearm)
  b.box('wood', st.wood, 0.32, 0.034, 0.26, { x: -0.02, y: 0.597, z: 0.02, ry: 0.18 }, 0.006);
  b.cyl('gloss', st.vinyl, 0.105, 0.105, 0.012, { x: -0.04, y: 0.62, z: 0.02 }, 24);
  b.cyl('satin', accent, 0.038, 0.038, 0.014, { x: -0.04, y: 0.622, z: 0.02 }, 16);
  b.cyl('metal', st.brass, 0.008, 0.008, 0.16, { x: 0.09, y: 0.635, z: 0.02, rx: Math.PI / 2, ry: -0.25 }, 8);
  // Studio headphones resting beside the turntable
  b.torus('satin', st.band, 0.068, 0.012, { x: 0.22, y: 0.596, z: -0.1, rx: Math.PI / 2 }, Math.PI, 16);
  for (const s of [-1, 1]) b.cyl('metal', st.brass, 0.032, 0.032, 0.026, { x: 0.22 + s * 0.068, y: 0.598, z: -0.1, rz: Math.PI / 2 }, 12);
  if (seed % 2) mug(b, -0.24, 0.58, -0.15, loft ? '#c96a48' : '#5e4b6b');

  benches(b, () => {
    b.box('fabric', st.seat, 0.96, 0.1, 0.4, { y: SEAT_HEIGHT - 0.05 }, 0.04);
    b.box('wood', st.wood, 1.0, 0.045, 0.42, { y: SEAT_HEIGHT - 0.115 }, 0.012);
    // Low acoustic slat-wall backrest with brass cap rail (top <= 0.67)
    for (let i = -4; i <= 4; i++) {
      b.box(i % 2 === 0 ? 'wood' : 'metal', i % 2 === 0 ? st.wood : st.brass, 0.045, 0.21, 0.032, { x: i * 0.105, y: 0.555, z: -0.205, rx: -0.12 }, 0.008);
    }
    b.box('metal', st.brass, 0.94, 0.018, 0.038, { y: 0.665, z: -0.218, rx: -0.12 }, 0.006);
    for (const x of [-0.42, 0.42]) {
      b.box('metal', st.brass, 0.042, SEAT_HEIGHT - 0.12, 0.34, { x, y: (SEAT_HEIGHT - 0.12) / 2 }, 0.01);
    }
    b.box(amberMat, st.amber, 0.84, 0.01, 0.012, { y: SEAT_HEIGHT - 0.13, z: 0.2, gain: loft ? 1 : 0.85 });
  });
}

// ------------------------------------------------------------------ chart (Market Exchange Courtyard)
const EXCHANGE = {
  loft: {
    tile: ['#ebe4d6', '#e0d6c4'],
    grid: '#c9beaa',
    band: '#1f3e37',
    path: '#f3ece0',
    edge: '#293937',
    brass: BRASS,
    bull: '#2b8a5b',
    gold: '#d49a35',
    lantern: '#ffdc92',
    bar: ['#d8cbb4', '#c9b796', '#5aa278', '#2b8a5b'],
    seat: '#2d5148',
    wood: WALNUT,
  },
  obsidian: {
    tile: ['#121c29', '#172434'],
    grid: '#0c141f',
    band: '#0f2728',
    path: '#1d2b3d',
    edge: '#2c4152',
    brass: '#d4b36a',
    bull: '#34e69a',
    gold: '#ffc566',
    lantern: '#7ff5c5',
    bar: ['#3a88b8', '#3db5c4', '#2ec99b', '#34e69a'],
    seat: '#1c3540',
    wood: '#3a3028',
  },
};

function marketCourt(c: Court): void {
  const { b, loft, r0, r1, cols, atrium, seed, accent } = c;
  const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
  const bullMat: MatKey = loft ? 'satin' : 'glow';
  const stoneMat: MatKey = loft ? 'matte' : 'satin';
  const edge = (at: number) => () => at;

  // Inner and outer deep slate-emerald framing channels
  const trim = 0.16;
  b.add(strip(c, edge(r0), edge(r0 + trim)), 'satin', ex.band, { y: Y.base });
  b.add(strip(c, edge(r1 - trim), edge(r1)), 'satin', ex.band, { y: Y.base });

  // Precision radial ledger tile grid across the exchange floor
  const inner = r0 + trim;
  const outer = r1 - trim;
  const rows = Math.max(3, Math.round((outer - inner) / 0.72));
  for (let i = 0; i < rows; i++) {
    const a = inner + ((outer - inner) * i) / rows;
    const z = inner + ((outer - inner) * (i + 1)) / rows;
    for (let k = 0; k < cols; k++) {
      b.add(strip(c, edge(a), edge(z), k / cols, (k + 1) / cols), stoneMat, ex.tile[(i + k) % 2], { y: Y.base });
    }
    if (i > 0) b.add(ringStrip(c, a, 0.022), 'matte', ex.grid, { y: Y.base + 0.001 });
  }

  // Subtle radial coordinate hairlines dividing the ledger floor
  const radials = Math.max(8, Math.round(cols / 2));
  for (let i = 0; i < radials; i++) {
    const a = angleAt(c, inner, (i + 0.5) / radials);
    const pts = [polar(a, inner + 0.02), polar(a, outer - 0.02)];
    b.add(ribbon(pts, 0.018), 'metal', ex.brass, { y: Y.base + 0.0016 });
  }

  // Sweeping bullish equity-curve & moving-average ribbons inlaid flat into the courtyard floor
  const room = outer - inner;
  const mid = inner + room * 0.5;
  const amp = Math.min(0.18, room * 0.12);
  const equityR: Radius = (u) => mid + Math.sin(u * TAU * 3 + 0.4) * amp + Math.sin(u * TAU * 7 - 0.8) * (amp * 0.32);
  const avgR: Radius = (u) => mid + Math.sin(u * TAU * 3 + 0.12) * (amp * 0.62);
  b.add(strip(c, (u) => equityR(u) - 0.018, (u) => equityR(u) + 0.018), bullMat, ex.bull, { y: Y.path + 0.0012, gain: loft ? 1 : 0.62 });
  b.add(strip(c, (u) => avgR(u) - 0.011, (u) => avgR(u) + 0.011), 'metal', ex.brass, { y: Y.path + 0.0016 });

  // Crisp concentric brass ticker inlay rings (also feed the Loft light wave)
  for (const r of inlayRadii(c.d)) b.add(ringStrip(c, r, 0.028), 'metal', ex.brass, { y: Y.line });

  // Outer promenade with architectural stone surface, slate-emerald curb, brass ticker rails & bar mosaic
  const { half } = PROMENADE;
  const rim = half - 0.048;
  b.add(lane(c, -half, half), 'satin', ex.edge, { y: Y.path - 0.0006 });
  b.add(lane(c, 0.05 - half, half - 0.05), stoneMat, ex.path, { y: Y.path + 0.0012 });
  for (const s of [-1, 1]) b.add(lane(c, s * rim - 0.011, s * rim + 0.011), 'metal', ex.brass, { y: Y.line });
  onLane(c, 0.56, (i) => {
    const barLen = [0.1, 0.18, 0.14, 0.24, 0.28][i % 5];
    const bullish = i % 3 !== 1;
    b.add(
      new THREE.PlaneGeometry(0.028, barLen).rotateX(-Math.PI / 2),
      bullish ? bullMat : 'metal',
      bullish ? ex.bull : ex.brass,
      { y: Y.line + 0.0008, gain: loft ? 1 : 0.72 },
    );
  });

  // Side crossings matching the promenade with inlaid candlestick bar ticks
  onWalkways(c, (len) => {
    b.box('satin', ex.edge, 1.06, 0.003, len, { y: Y.path - 0.0006, z: len / 2 });
    b.box(stoneMat, ex.path, 0.92, 0.003, len, { y: Y.path + 0.0012, z: len / 2 });
    for (const s of [-1, 1]) b.box('metal', ex.brass, 0.022, 0.003, len, { x: s * 0.48, y: Y.line, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.56));
    for (let i = 0; i < n; i++) {
      const barLen = [0.12, 0.2, 0.16, 0.26][i % 4];
      const bullish = i % 2 === 0;
      b.add(
        new THREE.PlaneGeometry(barLen, 0.028).rotateX(-Math.PI / 2),
        bullish ? bullMat : 'metal',
        bullish ? ex.bull : ex.brass,
        { y: Y.line + 0.0008, z: ((i + 0.5) * len) / n, gain: loft ? 1 : 0.72 },
      );
    }
  });

  // Courtyard pods: trading huddle lounges, curved 3D ticker skyline pit & sculpted allocation dial pedestals
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') marketHuddle(c, seed + i * 7);
    else if (pod.kind === 'feature') marketTickerFeature(c, pod, accent);
    else marketDialPod(c, pod, accent);
  }));

  // Brass exchange ticker bollards flanking every crossing
  onPosts(c, () => marketBollard(b, ex, loft, 1));

  // Ascending illuminated bar-lantern totems at tree positions (low profile < 1.06m)
  for (const t of atrium.trees) onPod(c, t, () => marketTotem(b, ex, loft));
}

/** A machined slate-and-brass exchange ticker bollard with luminous emerald/gold ring (max r <= 0.12, h <= 0.56). */
function marketBollard(b: Batch, ex: (typeof EXCHANGE)['loft'], loft: boolean, scale: number): void {
  b.at({ s: scale }, () => {
    b.cyl('satin', ex.band, 0.1, 0.118, 0.08, { y: 0.04 }, 8);
    b.cyl('metal', ex.brass, 0.052, 0.064, 0.28, { y: 0.22 }, 8);
    b.cyl('glow', ex.lantern, 0.05, 0.05, 0.12, { y: 0.42, gain: loft ? 1.15 : 1.5 }, 8);
    for (const y of [0.365, 0.475]) b.torus('metal', ex.brass, 0.066, 0.009, { y, rx: Math.PI / 2 }, TAU, 16);
    b.cyl('metal', ex.brass, 0.03, 0.078, 0.055, { y: 0.515 }, 8);
    b.ball('metal', ex.brass, 0.02, { y: 0.555 }, 10);
  });
}

/** Three-tier ascending illuminated bar-lantern totem on a carved slate & brass disc (max r <= 0.34, h <= 0.88). */
function marketTotem(b: Batch, ex: (typeof EXCHANGE)['loft'], loft: boolean): void {
  const bullMat: MatKey = loft ? 'satin' : 'glow';
  b.cyl('satin', ex.band, 0.33, 0.35, 0.06, { y: 0.03 }, 32);
  b.torus('metal', ex.brass, 0.335, 0.012, { y: 0.06, rx: Math.PI / 2 }, TAU, 32);
  b.add(sector(0.22, 0.245, 0, TAU, 28), bullMat, ex.bull, { y: 0.063, gain: loft ? 1 : 0.85 });
  const specs = [
    { x: -0.11, z: 0.08, h: 0.42, col: ex.bar[1] },
    { x: 0.11, z: 0.08, h: 0.58, col: ex.bar[2] },
    { x: 0, z: -0.1, h: 0.76, col: ex.bull },
  ];
  for (const s of specs) {
    b.box('satin', ex.edge, 0.11, 0.04, 0.11, { x: s.x, y: 0.08, z: s.z }, 0.006);
    b.box(loft ? 'satin' : 'glass', s.col, 0.082, s.h, 0.082, { x: s.x, y: 0.08 + s.h / 2, z: s.z });
    b.box('glow', ex.lantern, 0.022, s.h * 0.86, 0.088, { x: s.x, y: 0.08 + s.h / 2, z: s.z, gain: loft ? 1.05 : 1.35 });
    b.box('metal', ex.brass, 0.098, 0.024, 0.098, { x: s.x, y: 0.08 + s.h + 0.012, z: s.z }, 0.004);
  }
}

/** Long feature pod: curved slate-and-brass ticker pit with a 7-bar ascending 3D market relief & brass trend arc. */
function marketTickerFeature(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
  const bullMat: MatKey = loft ? 'satin' : 'glow';

  const shore: Shore = (a) => [Math.sin(a) * pod.long * 0.92, Math.cos(a) * pod.room * 0.84];
  b.add(basin(shore, [[1, Y.base], [0.95, 0.058], [0.89, 0.078], [0.85, 0.072]], pod.r), 'satin', ex.band);
  b.add(basin(shore, [[0.85, 0.072], [0.55, 0.07], [0.001, 0.068]], pod.r), loft ? 'matte' : 'satin', ex.tile[0]);

  // Brass & emerald inlaid perimeter ticker ribbons on the plinth terrace
  for (const [k, mat, col] of [[0.78, 'metal', ex.brass], [0.64, bullMat, ex.bull]] as [number, MatKey, string][]) {
    const pts = Array.from({ length: 49 }, (_, i) => {
      const [sx, sz] = shore((i / 48) * TAU);
      const t = (sx * k) / pod.r;
      return new THREE.Vector3(Math.sin(t) * (pod.r + sz * k), 0, Math.cos(t) * (pod.r + sz * k) - pod.r);
    });
    b.add(ribbon(pts, 0.018), mat, col, { y: 0.074, gain: loft ? 1 : 0.85 });
  }

  // 7 ascending sculptural crystal & brass market bars curving along the pit centerline
  const barHeights = [0.16, 0.25, 0.21, 0.34, 0.3, 0.44, 0.54];
  const halfSpan = Math.min(pod.long - pod.room * 0.72, pod.long * 0.62);
  const peaks: THREE.Vector3[] = [];
  const baseY = 0.072;

  barHeights.forEach((h, i) => {
    const u = (i / (barHeights.length - 1)) * 2 - 1;
    const ang = (u * halfSpan) / pod.r;
    const bx = Math.sin(ang) * pod.r;
    const bz = Math.cos(ang) * pod.r - pod.r;
    const barCol = i === barHeights.length - 1 ? accent : ex.bar[Math.min(3, Math.floor((i * 4) / barHeights.length))];
    b.at({ x: bx, z: bz, ry: ang }, () => {
      b.box('metal', ex.brass, 0.132, 0.024, 0.132, { y: baseY + 0.012 }, 0.004);
      b.box(loft ? 'satin' : 'glass', barCol, 0.104, h, 0.104, { y: baseY + 0.024 + h / 2 });
      b.box('metal', ex.brass, 0.118, 0.022, 0.118, { y: baseY + 0.024 + h + 0.011 }, 0.004);
      b.box(bullMat, i === barHeights.length - 1 ? ex.gold : ex.bull, 0.082, 0.01, 0.082, { y: baseY + 0.024 + h + 0.026, gain: loft ? 1 : 1.1 });
    });
    peaks.push(new THREE.Vector3(bx, baseY + 0.024 + h + 0.068, bz));
  });

  // Sculpted brass trendline linking every bar peak cleanly across the pit
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const q = new THREE.Quaternion();
  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i];
    b.ball('metal', ex.brass, 0.024, { x: p.x, y: p.y, z: p.z }, 10);
    if (i < peaks.length - 1) {
      const next = peaks[i + 1];
      dir.subVectors(next, p);
      const len = dir.length();
      const rod = new THREE.CylinderGeometry(0.01, 0.01, len, 6);
      q.setFromUnitVectors(up, dir.clone().divideScalar(len));
      rod.applyQuaternion(q);
      rod.translate((p.x + next.x) / 2, (p.y + next.y) / 2, (p.z + next.z) / 2);
      b.add(rod, 'metal', ex.brass);
    }
  }
}

/** Compact allocation dial pod: stepped slate plinth, 4-sector pie dial inlay & 3-bar crystal cluster (h <= 0.72). */
function marketDialPod(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
  const bullMat: MatKey = loft ? 'satin' : 'glow';
  const R = Math.min(pod.room * 0.86, 0.82);

  b.cyl('satin', ex.band, R, R + 0.03, 0.064, { y: 0.032 }, 40);
  b.cyl(loft ? 'matte' : 'satin', ex.tile[0], R * 0.9, R * 0.9, 0.02, { y: 0.07 }, 40);
  b.torus('metal', ex.brass, R * 0.92, 0.013, { y: 0.078, rx: Math.PI / 2 }, TAU, 40);

  // Inlaid 4-sector allocation dial around the central bar cluster
  const slices: [number, number, MatKey, string][] = [
    [0, Math.PI * 0.52, bullMat, ex.bull],
    [Math.PI * 0.56, Math.PI * 0.44, 'satin', accent],
    [Math.PI * 1.04, Math.PI * 0.46, 'metal', ex.brass],
    [Math.PI * 1.54, Math.PI * 0.42, 'satin', loft ? ex.band : ex.bar[0]],
  ];
  for (const [start, span, mat, col] of slices) {
    b.add(sector(R * 0.52, R * 0.78, start + span / 2, span, 20), mat, col, { y: 0.083, gain: loft ? 1 : 0.85 });
  }
  b.add(sector(R * 0.48, R * 0.51, 0, TAU, 36), 'metal', ex.brass, { y: 0.084 });

  // Central sculpted 3-column ascending cluster + tilted brass ticker ring
  const mini = [
    { x: -0.14, h: 0.24, col: ex.bar[1] },
    { x: 0, h: 0.38, col: ex.bar[2] },
    { x: 0.14, h: 0.52, col: accent },
  ];
  for (const m of mini) {
    b.box(loft ? 'satin' : 'glass', m.col, 0.1, m.h, 0.1, { x: m.x, y: 0.08 + m.h / 2 });
    b.box('metal', ex.brass, 0.114, 0.022, 0.114, { x: m.x, y: 0.08 + m.h + 0.011 }, 0.004);
  }
  b.torus('metal', ex.brass, 0.31, 0.012, { y: 0.36, rx: Math.PI / 2 + 0.36 }, TAU, 36);
}

/** Trading lounge huddle pod: circular slate & brass rug, analyst table with 3D mini chart prism & club benches. */
function marketHuddle(c: Court, seed: number): void {
  const { b, kit, loft, accent } = c;
  const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
  const bullMat: MatKey = loft ? 'satin' : 'glow';

  b.cyl('fabric', ex.band, HUDDLE_RADIUS, HUDDLE_RADIUS, 0.02, { y: 0.01 }, 48);
  b.add(sector(HUDDLE_RADIUS - 0.075, HUDDLE_RADIUS - 0.035, 0, TAU, 48), 'metal', ex.brass, { y: 0.021 });
  b.add(sector(0.76, 0.79, 0, TAU, 40), bullMat, ex.bull, { y: 0.021, gain: loft ? 1 : 0.7 });

  roundTable(b, kit, 0.44, 0.58);
  // Tabletop miniature 3D market ticker cube + brass ledger notebook
  b.cyl('metal', ex.brass, 0.11, 0.125, 0.022, { y: 0.591 }, 24);
  for (const [x, h, col] of [[-0.048, 0.055, ex.bar[1]], [0, 0.085, ex.bull], [0.048, 0.118, accent]] as [number, number, string][]) {
    b.box(loft ? 'satin' : 'glow', col, 0.032, h, 0.032, { x, y: 0.602 + h / 2, gain: loft ? 1 : 1.05 });
  }
  b.torus('metal', ex.brass, 0.112, 0.008, { y: 0.64, rx: Math.PI / 2 + 0.25 }, TAU, 24);
  b.box('matte', '#f6efe0', 0.15, 0.014, 0.21, { x: -0.22, y: 0.588, z: 0.12, ry: 0.35 });
  if (seed % 2) mug(b, 0.22, 0.58, -0.16, loft ? '#2b8a5b' : '#4a6b7c');

  benches(b, () => {
    b.box('fabric', ex.seat, 0.96, 0.1, 0.4, { y: SEAT_HEIGHT - 0.05 }, 0.04);
    b.box('wood', ex.wood, 1.0, 0.045, 0.42, { y: SEAT_HEIGHT - 0.115 }, 0.012);
    b.box('fabric', shade(ex.seat, 1.08), 0.92, 0.21, 0.08, { y: 0.555, z: -0.2, rx: -0.12 }, 0.034);
    b.box('metal', ex.brass, 0.94, 0.016, 0.03, { y: 0.665, z: -0.215, rx: -0.12 }, 0.005);
    for (const x of [-0.42, 0.42]) {
      b.box('metal', ex.brass, 0.04, SEAT_HEIGHT - 0.12, 0.34, { x, y: (SEAT_HEIGHT - 0.12) / 2 }, 0.01);
    }
    b.box(bullMat, ex.bull, 0.84, 0.01, 0.012, { y: SEAT_HEIGHT - 0.13, z: 0.2, gain: loft ? 1 : 0.85 });
  });
}

// ------------------------------------------------------------------ voice (Acoustic Language Courtyard)
const ACOUSTIC = {
  loft: {
    stone: ['#efe6d7', '#e5dac7'],
    groove: '#cfc0a5',
    band: '#2c535f',
    path: '#f5eee2',
    edge: WALNUT,
    brass: BRASS,
    wave: '#248da6',
    lantern: '#ffdc92',
    baffle: '#dfd2bc',
    wood: WALNUT,
    seat: '#456a75',
  },
  obsidian: {
    stone: ['#162130', '#1c2a3c'],
    groove: '#0e1622',
    band: '#112638',
    path: '#202e41',
    edge: '#3d5068',
    brass: '#d4b36a',
    wave: '#4ad6f5',
    lantern: '#ffca72',
    baffle: '#27384d',
    wood: '#4d3a2c',
    seat: '#25384d',
  },
};

function soundwaveCourt(c: Court): void {
  const { b, loft, r0, r1, atrium, seed } = c;
  const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
  const waveMat: MatKey = loft ? 'satin' : 'glow';
  const stoneMat: MatKey = loft ? 'matte' : 'satin';
  const edge = (at: number) => () => at;

  // Inner and outer acoustic resonance border channels
  const trim = 0.14;
  b.add(strip(c, edge(r0), edge(r0 + trim)), 'satin', ac.band, { y: Y.base });
  b.add(strip(c, edge(r1 - trim), edge(r1)), 'satin', ac.band, { y: Y.base });

  // Concentric carved stone / zen soundwave ripple bands across the terrace floor
  const inner = r0 + trim;
  const outer = r1 - trim;
  const bands = Math.max(6, Math.round((outer - inner) / 0.34));
  for (let i = 0; i < bands; i++) {
    const a = inner + ((outer - inner) * i) / bands;
    const z = inner + ((outer - inner) * (i + 1)) / bands;
    b.add(strip(c, edge(a), edge(z)), stoneMat, ac.stone[i % 2], { y: Y.base });
    if (i > 0) b.add(ringStrip(c, a, 0.032), 'matte', ac.groove, { y: Y.base + 0.0012 });
  }

  // Gentle undulating ambient soundwave accent ribbons sweeping concentrically around the courtyard
  const room = outer - inner;
  const amp = Math.min(0.11, room * 0.045);
  for (const [frac, freq, phase] of [[0.28, 4, 0], [0.72, 6, 1.1]] as const) {
    const mid = inner + room * frac;
    const waveR: Radius = (u) => mid + Math.sin(u * TAU * freq + phase) * amp;
    b.add(strip(c, (u) => waveR(u) - 0.014, (u) => waveR(u) + 0.014), waveMat, ac.wave, { y: Y.path + 0.001, gain: loft ? 1 : 0.58 });
  }

  // Crisp concentric brass resonance inlay rings
  for (const r of inlayRadii(c.d)) b.add(ringStrip(c, r, 0.026), 'metal', ac.brass, { y: Y.line });

  // Outer promenade with carved stone surface, brass edge trim & etched waveform centerline bars
  const { half } = PROMENADE;
  const rim = half - 0.048;
  b.add(lane(c, -half, half), loft ? 'wood' : 'satin', ac.edge, { y: Y.path - 0.0006 });
  b.add(lane(c, 0.05 - half, half - 0.05), stoneMat, ac.path, { y: Y.path + 0.0014 });
  for (const s of [-1, 1]) b.add(lane(c, s * rim - 0.011, s * rim + 0.011), 'metal', ac.brass, { y: Y.line });
  onLane(c, 0.55, (i) => {
    const bars = [0.1, 0.22, 0.14, 0.28, 0.12][i % 5];
    const barMat: MatKey = i % 2 === 0 ? 'metal' : waveMat;
    const barCol = i % 2 === 0 ? ac.brass : ac.wave;
    b.add(new THREE.PlaneGeometry(0.024, bars).rotateX(-Math.PI / 2), barMat, barCol, { y: Y.line + 0.0008, gain: loft ? 1 : 0.72 });
  });

  // Two side crossings matching the promenade with etched acoustic waveform ticks
  onWalkways(c, (len) => {
    b.box(loft ? 'wood' : 'satin', ac.edge, 1.06, 0.003, len, { y: Y.path - 0.0006, z: len / 2 });
    b.box(stoneMat, ac.path, 0.92, 0.003, len, { y: Y.path + 0.0014, z: len / 2 });
    for (const s of [-1, 1]) b.box('metal', ac.brass, 0.022, 0.003, len, { x: s * 0.48, y: Y.line, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.55));
    for (let i = 0; i < n; i++) {
      const bars = [0.12, 0.24, 0.16, 0.28][i % 4];
      const barMat: MatKey = i % 2 === 0 ? 'metal' : waveMat;
      const barCol = i % 2 === 0 ? ac.brass : ac.wave;
      b.add(new THREE.PlaneGeometry(bars, 0.024).rotateX(-Math.PI / 2), barMat, barCol, { y: Y.line + 0.0008, z: ((i + 0.5) * len) / n, gain: loft ? 1 : 0.72 });
    }
  });

  // Courtyard pods: acoustic lounge huddles, twin sculpted acoustic baffle arches & zen resonator pods
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') acousticHuddle(c, seed + i * 7);
    else if (pod.kind === 'feature') acousticBaffleFeature(c, pod);
    else acousticResonatorPod(c, pod);
  }));

  // Warm glowing brass acoustic lantern bollards flanking every crossing
  onPosts(c, () => acousticLanternBollard(b, ac, loft, 1));

  // Acoustic lantern & brass tuning-reed columns at tree positions (low profile < 1.06m)
  for (const t of atrium.trees) onPod(c, t, () => acousticReedColumn(b, ac, loft));
}

/** A warm glowing brass acoustic lantern bollard with concentric louver rings (max r <= 0.13, h <= 0.61). */
function acousticLanternBollard(b: Batch, ac: (typeof ACOUSTIC)['loft'], loft: boolean, scale: number): void {
  b.at({ s: scale }, () => {
    b.cyl('satin', ac.band, 0.105, 0.125, 0.08, { y: 0.04 }, 20);
    b.cyl('metal', ac.brass, 0.056, 0.068, 0.28, { y: 0.22 }, 18);
    b.cyl('glow', ac.lantern, 0.054, 0.054, 0.15, { y: 0.435, gain: loft ? 1.15 : 1.55 }, 18);
    for (const y of [0.38, 0.435, 0.49]) b.torus('metal', ac.brass, 0.072, 0.008, { y, rx: Math.PI / 2 }, TAU, 22);
    b.cyl('metal', ac.brass, 0.024, 0.092, 0.06, { y: 0.54 }, 20);
    b.ball('metal', ac.brass, 0.022, { y: 0.585 }, 10);
  });
}

/** Sculpted brass acoustic lantern & resonant tuning-reed column on a carved zen stone disc (max r <= 0.36, h <= 0.92). */
function acousticReedColumn(b: Batch, ac: (typeof ACOUSTIC)['loft'], loft: boolean): void {
  const waveMat: MatKey = loft ? 'satin' : 'glow';
  b.cyl('satin', ac.stone[1], 0.36, 0.38, 0.06, { y: 0.03 }, 32);
  b.torus('metal', ac.brass, 0.36, 0.012, { y: 0.06, rx: Math.PI / 2 }, TAU, 32);
  b.add(sector(0.24, 0.265, 0, TAU, 28), waveMat, ac.wave, { y: 0.063, gain: loft ? 1 : 0.8 });
  acousticLanternBollard(b, ac, loft, 1.32);
  for (const [i, h] of ([0.54, 0.72, 0.64] as const).entries()) {
    const a = (i / 3) * TAU + 0.4;
    const rad = 0.21;
    b.cyl('metal', ac.brass, 0.012, 0.016, h, { x: Math.sin(a) * rad, y: 0.06 + h / 2, z: Math.cos(a) * rad }, 10);
    b.ball(waveMat, ac.wave, 0.024, { x: Math.sin(a) * rad, y: 0.06 + h + 0.02, z: Math.cos(a) * rad, gain: loft ? 1 : 1.1 }, 10);
  }
}

/** A sculpted semicircular acoustic baffle arch with layered brass trim & timber/stone acoustic ribs. */
function baffleArch(b: Batch, ac: (typeof ACOUSTIC)['loft'], loft: boolean, r: number, yBase: number): void {
  const waveMat: MatKey = loft ? 'satin' : 'glow';
  b.torus('satin', ac.baffle, r, 0.052, { y: yBase }, Math.PI, 32);
  b.torus('metal', ac.brass, r + 0.048, 0.013, { y: yBase }, Math.PI, 32);
  b.torus(waveMat, ac.wave, r - 0.048, 0.009, { y: yBase, gain: loft ? 1 : 0.9 }, Math.PI, 28);
  // Subtle radial acoustic diffuser fins along the arch spine
  for (let i = 1; i <= 5; i++) {
    const a = (i / 6) * Math.PI;
    b.box('metal', ac.brass, 0.016, 0.095, 0.09, { x: Math.cos(a) * r, y: yBase + Math.sin(a) * r, rz: a - Math.PI / 2 }, 0.004);
  }
  for (const s of [-1, 1]) {
    b.cyl('satin', ac.band, 0.078, 0.09, 0.08, { x: s * r, y: yBase + 0.04 }, 16);
    b.torus('metal', ac.brass, 0.082, 0.01, { x: s * r, y: yBase + 0.08, rx: Math.PI / 2 }, TAU, 16);
  }
}

/** Long feature pod: curved zen ripple stone courtyard basin with twin sculpted acoustic baffle arches & central harmonic ring. */
function acousticBaffleFeature(c: Court, pod: AtriumPod): void {
  const { b, loft } = c;
  const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
  const waveMat: MatKey = loft ? 'satin' : 'glow';

  const shore: Shore = (a) => [Math.sin(a) * pod.long * 0.94, Math.cos(a) * pod.room * 0.86];
  b.add(basin(shore, [[1, Y.base], [0.96, 0.055], [0.89, 0.068], [0.85, 0.06]], pod.r), 'satin', ac.band);
  b.add(basin(shore, [[0.85, 0.06], [0.62, 0.054], [0.38, 0.058], [0.001, 0.052]], pod.r), loft ? 'matte' : 'satin', ac.stone[0]);

  // Carved zen ripple accent loops inside the basin
  for (const [k, mat, col] of [[0.72, 'metal', ac.brass], [0.5, waveMat, ac.wave], [0.28, 'metal', ac.brass]] as [number, MatKey, string][]) {
    const pts = Array.from({ length: 49 }, (_, i) => {
      const [sx, sz] = shore((i / 48) * TAU);
      const t = (sx * k) / pod.r;
      return new THREE.Vector3(Math.sin(t) * (pod.r + sz * k), 0, Math.cos(t) * (pod.r + sz * k) - pod.r);
    });
    b.add(ribbon(pts, 0.018), mat, col, { y: 0.062, gain: loft ? 1 : 0.85 });
  }

  // Twin sculpted acoustic baffle arches along the curved arc
  const span = Math.min(pod.long - pod.room, pod.long * 0.42);
  const archR = Math.min(pod.room * 0.58, 0.58);
  for (const s of [-1, 1]) {
    const arc = s * span;
    const ang = arc / pod.r;
    const ax = Math.sin(ang) * pod.r;
    const az = Math.cos(ang) * pod.r - pod.r;
    b.at({ x: ax, z: az, ry: ang + Math.PI / 2 }, () => baffleArch(b, ac, loft, archR, 0.06));
  }

  // Central low harmonic resonance ring sculpture between the twin arches (height <= 0.68)
  b.cyl('satin', ac.band, 0.24, 0.28, 0.08, { y: 0.09 }, 28);
  b.torus('metal', ac.brass, 0.26, 0.012, { y: 0.13, rx: Math.PI / 2 }, TAU, 28);
  b.cyl('metal', ac.brass, 0.02, 0.036, 0.18, { y: 0.22 }, 12);
  b.torus('metal', ac.brass, 0.2, 0.015, { y: 0.44 }, TAU, 36);
  b.torus(waveMat, ac.wave, 0.135, 0.011, { y: 0.44, ry: Math.PI / 3, gain: loft ? 1 : 1.1 }, TAU, 32);
  b.ball('glow', ac.lantern, 0.052, { y: 0.44, gain: loft ? 1.1 : 1.4 }, 14);
}

/** Compact resonator pod: zen stone plinth with twin miniature sculpted acoustic baffle arches & glowing harmonic core. */
function acousticResonatorPod(c: Court, pod: AtriumPod): void {
  const { b, loft } = c;
  const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
  const waveMat: MatKey = loft ? 'satin' : 'glow';
  const R = Math.min(pod.room * 0.88, 0.84);

  b.cyl('satin', ac.band, R, R + 0.03, 0.06, { y: 0.03 }, 40);
  b.cyl(loft ? 'matte' : 'satin', ac.stone[0], R * 0.9, R * 0.9, 0.02, { y: 0.068 }, 40);
  b.torus('metal', ac.brass, R * 0.92, 0.013, { y: 0.075, rx: Math.PI / 2 }, TAU, 40);
  b.add(sector(R * 0.56, R * 0.6, 0, TAU, 36), waveMat, ac.wave, { y: 0.08, gain: loft ? 1 : 0.85 });

  // Twin miniature baffle arches framing the central harmonic core
  const archR = Math.min(R * 0.46, 0.36);
  for (const s of [-1, 1]) {
    b.at({ x: s * R * 0.34, ry: Math.PI / 2 }, () => baffleArch(b, ac, loft, archR, 0.075));
  }
  b.cyl('metal', ac.brass, 0.02, 0.04, 0.2, { y: 0.18 }, 12);
  b.torus(waveMat, ac.wave, 0.15, 0.011, { y: 0.38, rx: 0.35, gain: loft ? 1 : 1.05 }, TAU, 28);
  b.ball('glow', ac.lantern, 0.048, { y: 0.38, gain: loft ? 1.1 : 1.4 }, 12);
}

/** Acoustic lounge huddle pod: carved stone ripple dais, round table with studio mic puck, slatted acoustic benches. */
function acousticHuddle(c: Court, seed: number): void {
  const { b, kit, loft } = c;
  const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
  const waveMat: MatKey = loft ? 'satin' : 'glow';

  b.cyl(loft ? 'matte' : 'satin', ac.stone[1], HUDDLE_RADIUS, HUDDLE_RADIUS, 0.02, { y: 0.01 }, 48);
  b.add(sector(HUDDLE_RADIUS - 0.07, HUDDLE_RADIUS - 0.03, 0, TAU, 48), 'metal', ac.brass, { y: 0.021 });
  b.add(sector(0.76, 0.785, 0, TAU, 40), waveMat, ac.wave, { y: 0.021, gain: loft ? 1 : 0.7 });

  roundTable(b, kit, 0.44, 0.58);
  // Tabletop acoustic conference puck / studio mic ring + notebook
  b.cyl('satin', ac.band, 0.1, 0.115, 0.036, { y: 0.598 }, 24);
  b.torus(waveMat, ac.wave, 0.088, 0.008, { y: 0.618, rx: Math.PI / 2, gain: loft ? 1 : 1.1 }, TAU, 24);
  b.ball('metal', ac.brass, 0.036, { y: 0.635 }, 12);
  b.box('matte', '#f6efe0', 0.15, 0.012, 0.2, { x: -0.22, y: 0.586, z: 0.12, ry: 0.35 });
  if (seed % 2) mug(b, 0.2, 0.58, -0.18, loft ? '#c96a48' : '#5b6a80');

  benches(b, () => {
    b.box('fabric', ac.seat, 0.96, 0.1, 0.4, { y: SEAT_HEIGHT - 0.05 }, 0.04);
    b.box('wood', ac.wood, 1.0, 0.045, 0.42, { y: SEAT_HEIGHT - 0.115 }, 0.012);
    // Vertical acoustic timber/brass baffle slats on the low backrest (top <= 0.67)
    for (let i = -4; i <= 4; i++) {
      b.box(i % 2 === 0 ? 'wood' : 'metal', i % 2 === 0 ? ac.wood : ac.brass, 0.045, 0.22, 0.032, { x: i * 0.105, y: 0.56, z: -0.205, rx: -0.12 }, 0.008);
    }
    b.box('metal', ac.brass, 0.94, 0.018, 0.04, { y: 0.67, z: -0.218, rx: -0.12 }, 0.006);
    for (const x of [-0.42, 0.42]) {
      b.box('wood', ac.wood, 0.048, SEAT_HEIGHT - 0.12, 0.34, { x, y: (SEAT_HEIGHT - 0.12) / 2 }, 0.012);
    }
    if (!loft) b.box('glow', ac.wave, 0.84, 0.01, 0.012, { y: SEAT_HEIGHT - 0.13, z: 0.2, gain: 0.85 });
  });
}

// ------------------------------------------------------------------ arena (Stadium Arena Courtyard)
const ARENA = {
  loft: {
    court: ['#e7dac2', '#dccaa9'],
    track: ['#b8543d', '#a64834'],
    lane: '#f6efe2',
    band: '#223044',
    path: '#f1e8d9',
    edge: '#2b394d',
    brass: BRASS,
    ember: '#e06b2b',
    flood: '#ffe4a3',
    seat: '#9e3c30',
    wood: WALNUT,
  },
  obsidian: {
    court: ['#141e2d', '#192538'],
    track: ['#2c1f2b', '#362332'],
    lane: '#ff8d4d',
    band: '#0f1826',
    path: '#1e2c40',
    edge: '#32455f',
    brass: '#d4b36a',
    ember: '#ff7b3b',
    flood: '#ffd88a',
    seat: '#3b2430',
    wood: '#3d3129',
  },
};

function arenaCourt(c: Court): void {
  const { b, loft, r0, r1, cols, atrium, seed, accent } = c;
  const ar = ARENA[loft ? 'loft' : 'obsidian'];
  const laneMat: MatKey = loft ? 'satin' : 'glow';
  const emberMat: MatKey = loft ? 'satin' : 'glow';
  const floorMat: MatKey = loft ? 'matte' : 'satin';
  const edge = (at: number) => () => at;

  // Inner and outer stadium steel-slate framing channels
  const trim = 0.16;
  b.add(strip(c, edge(r0), edge(r0 + trim)), 'satin', ar.band, { y: Y.base });
  b.add(strip(c, edge(r1 - trim), edge(r1)), 'satin', ar.band, { y: Y.base });

  const inner = r0 + trim;
  const outer = r1 - trim;
  const trackHalf = Math.min(0.46, Math.max(0.24, (outer - inner) * 0.24));
  const trackIn = Math.max(inner + 0.1, atrium.ringR - trackHalf);
  const trackOut = Math.min(outer - 0.1, atrium.ringR + trackHalf);

  // Inner & outer parquet / night-stadium court terrace tiles
  for (const [a, z] of [[inner, trackIn], [trackOut, outer]]) {
    if (z - a < 0.08) continue;
    const rows = Math.max(1, Math.round((z - a) / 0.72));
    for (let i = 0; i < rows; i++) {
      const p = a + ((z - a) * i) / rows;
      const q = a + ((z - a) * (i + 1)) / rows;
      for (let k = 0; k < cols; k++) {
        b.add(strip(c, edge(p), edge(q), k / cols, (k + 1) / cols), floorMat, ar.court[(i + k) % 2], { y: Y.base });
      }
    }
  }

  // Concentric 3-lane stadium running track sweeping around the middle of the courtyard
  const lanes = 3;
  for (let i = 0; i < lanes; i++) {
    const p = trackIn + ((trackOut - trackIn) * i) / lanes;
    const q = trackIn + ((trackOut - trackIn) * (i + 1)) / lanes;
    b.add(strip(c, edge(p), edge(q)), floorMat, ar.track[i % 2], { y: Y.base });
    if (i > 0) b.add(ringStrip(c, p, 0.022), laneMat, ar.lane, { y: Y.path + 0.001, gain: loft ? 1 : 0.65 });
  }

  // Radial stadium yard-line / starting-gate hash marks across the running track
  const marks = Math.max(12, Math.round((TAU * atrium.ringR) / 1.45));
  for (let i = 0; i < marks; i++) {
    const a = angleAt(c, atrium.ringR, (i + 0.5) / marks);
    const pts = [polar(a, trackIn + 0.03), polar(a, trackOut - 0.03)];
    b.add(ribbon(pts, i % 2 === 0 ? 0.026 : 0.016), i % 2 === 0 ? laneMat : 'metal', i % 2 === 0 ? ar.lane : ar.brass, {
      y: Y.path + 0.0016,
      gain: loft ? 1 : 0.62,
    });
  }

  // Crisp concentric brass arena inlay rings (also feed the Loft light wave)
  for (const r of inlayRadii(c.d)) b.add(ringStrip(c, r, 0.028), 'metal', ar.brass, { y: Y.line });

  // Outer stadium concourse promenade with slate curb, brass trim rails & sprint hash marks
  const { half } = PROMENADE;
  const rim = half - 0.048;
  b.add(lane(c, -half, half), 'satin', ar.edge, { y: Y.path - 0.0006 });
  b.add(lane(c, 0.05 - half, half - 0.05), floorMat, ar.path, { y: Y.path + 0.0012 });
  for (const s of [-1, 1]) b.add(lane(c, s * rim - 0.011, s * rim + 0.011), 'metal', ar.brass, { y: Y.line });
  onLane(c, 0.58, (i) => {
    const major = i % 2 === 0;
    b.add(
      new THREE.PlaneGeometry(0.028, major ? 0.28 : 0.14).rotateX(-Math.PI / 2),
      major ? emberMat : 'metal',
      major ? ar.ember : ar.brass,
      { y: Y.line + 0.0008, gain: loft ? 1 : 0.72 },
    );
  });

  // Side crossings matching the concourse promenade with stadium yard-line ticks
  onWalkways(c, (len) => {
    b.box('satin', ar.edge, 1.06, 0.003, len, { y: Y.path - 0.0006, z: len / 2 });
    b.box(floorMat, ar.path, 0.92, 0.003, len, { y: Y.path + 0.0012, z: len / 2 });
    for (const s of [-1, 1]) b.box('metal', ar.brass, 0.022, 0.003, len, { x: s * 0.48, y: Y.line, z: len / 2 });
    const n = Math.max(2, Math.round(len / 0.58));
    for (let i = 0; i < n; i++) {
      const major = i % 2 === 0;
      b.add(
        new THREE.PlaneGeometry(major ? 0.28 : 0.16, 0.028).rotateX(-Math.PI / 2),
        major ? emberMat : 'metal',
        major ? ar.ember : ar.brass,
        { y: Y.line + 0.0008, z: ((i + 0.5) * len) / n, gain: loft ? 1 : 0.72 },
      );
    }
  });

  // Courtyard pods: team dugout huddles, curved mini-arena bleacher amphitheater & torch podiums
  atrium.pods.forEach((pod, i) => onPod(c, pod, () => {
    if (pod.kind === 'huddle') arenaDugoutHuddle(c, seed + i * 7);
    else if (pod.kind === 'feature') arenaScoreboardPit(c, pod, accent);
    else arenaTorchPod(c, pod, accent);
  }));

  // Stadium floodlight bollards flanking every crossing
  onPosts(c, () => arenaFloodBollard(b, ar, loft, 1));

  // Low-profile architectural stadium floodlight pylons at tree positions (max height < 1.06m)
  for (const t of atrium.trees) onPod(c, t, () => arenaLightMast(b, ar, loft));
}

/** A compact stadium floodlight bollard with louvered glow lamp & visor hood (max r <= 0.12, h <= 0.56). */
function arenaFloodBollard(b: Batch, ar: (typeof ARENA)['loft'], loft: boolean, scale: number): void {
  b.at({ s: scale }, () => {
    b.cyl('satin', ar.band, 0.1, 0.118, 0.08, { y: 0.04 }, 16);
    b.cyl('metal', ar.brass, 0.05, 0.062, 0.28, { y: 0.22 }, 14);
    b.cyl('glow', ar.flood, 0.052, 0.052, 0.12, { y: 0.42, gain: loft ? 1.15 : 1.55 }, 16);
    for (const y of [0.365, 0.475]) b.torus('metal', ar.brass, 0.068, 0.009, { y, rx: Math.PI / 2 }, TAU, 18);
    b.cyl('satin', ar.band, 0.036, 0.088, 0.055, { y: 0.515 }, 16);
    b.ball('metal', ar.brass, 0.02, { y: 0.555 }, 10);
  });
}

/** Low-profile architectural mini stadium floodlight mast on a court-key plinth (max r <= 0.35, h <= 0.92). */
function arenaLightMast(b: Batch, ar: (typeof ARENA)['loft'], loft: boolean): void {
  const emberMat: MatKey = loft ? 'satin' : 'glow';
  b.cyl('satin', ar.band, 0.33, 0.35, 0.06, { y: 0.03 }, 32);
  b.torus('metal', ar.brass, 0.335, 0.012, { y: 0.06, rx: Math.PI / 2 }, TAU, 32);
  b.add(sector(0.21, 0.238, 0, TAU, 28), emberMat, ar.ember, { y: 0.063, gain: loft ? 1 : 0.85 });

  // Central tapered stadium tower column + 3 tripod base struts
  b.cyl('satin', ar.edge, 0.042, 0.068, 0.66, { y: 0.39 }, 14);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.3;
    b.at({ ry: a }, () => {
      b.cyl('metal', ar.brass, 0.012, 0.016, 0.44, { y: 0.24, z: 0.14, rx: -0.44 }, 8);
    });
  }
  b.torus('metal', ar.brass, 0.11, 0.012, { y: 0.68, rx: Math.PI / 2 }, TAU, 22);
  // 4-lamp stadium floodlight crown head (max y <= 0.91)
  b.box('satin', ar.band, 0.28, 0.14, 0.12, { y: 0.8 }, 0.016);
  b.box('metal', ar.brass, 0.3, 0.155, 0.03, { y: 0.8, z: 0.05 }, 0.008);
  for (const sx of [-0.075, 0.075]) for (const sy of [-0.028, 0.028]) {
    b.box('glow', ar.flood, 0.095, 0.036, 0.02, { x: sx, y: 0.8 + sy, z: 0.064, gain: loft ? 1.15 : 1.55 });
    b.box('glow', ar.flood, 0.095, 0.036, 0.02, { x: sx, y: 0.8 + sy, z: -0.064, gain: loft ? 1.15 : 1.55 });
  }
}

/** Long feature pod: curved mini-stadium bleacher bowl with inlaid championship court, end goal arches & trophy core. */
function arenaScoreboardPit(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const ar = ARENA[loft ? 'loft' : 'obsidian'];
  const laneMat: MatKey = loft ? 'satin' : 'glow';
  const emberMat: MatKey = loft ? 'satin' : 'glow';

  const shore: Shore = (a) => [Math.sin(a) * pod.long * 0.94, Math.cos(a) * pod.room * 0.86];
  // 2-tier sculpted bleacher rim encircling the recessed championship court floor
  b.add(basin(shore, [[1, Y.base], [0.95, 0.068], [0.89, 0.102], [0.83, 0.096], [0.79, 0.056]], pod.r), 'satin', ar.band);
  b.add(basin(shore, [[0.89, 0.102], [0.85, 0.104]], pod.r), 'satin', ar.seat);
  b.add(basin(shore, [[0.79, 0.056], [0.46, 0.054], [0.001, 0.052]], pod.r), loft ? 'matte' : 'satin', ar.court[0]);

  // Inlaid oval running-track & court perimeter ribbons inside the bowl
  for (const [k, mat, col] of [[0.74, 'metal', ar.brass], [0.58, laneMat, ar.lane]] as [number, MatKey, string][]) {
    const pts = Array.from({ length: 49 }, (_, i) => {
      const [sx, sz] = shore((i / 48) * TAU);
      const t = (sx * k) / pod.r;
      return new THREE.Vector3(Math.sin(t) * (pod.r + sz * k), 0, Math.cos(t) * (pod.r + sz * k) - pod.r);
    });
    b.add(ribbon(pts, 0.018), mat, col, { y: 0.058, gain: loft ? 1 : 0.85 });
  }

  // Twin miniature stadium score-portal arches at each curved end of the arena bowl
  const span = Math.min(pod.long - pod.room * 0.85, pod.long * 0.44);
  const goalW = Math.min(pod.room * 0.46, 0.42);
  for (const s of [-1, 1]) {
    const ang = (s * span) / pod.r;
    const ax = Math.sin(ang) * pod.r;
    const az = Math.cos(ang) * pod.r - pod.r;
    b.at({ x: ax, z: az, ry: ang + Math.PI / 2 }, () => {
      for (const side of [-1, 1]) {
        b.cyl('metal', ar.brass, 0.02, 0.026, 0.42, { x: side * goalW * 0.5, y: 0.26 }, 10);
      }
      b.box('satin', ar.band, goalW + 0.08, 0.11, 0.06, { y: 0.51 }, 0.012);
      b.box('metal', ar.brass, goalW + 0.1, 0.02, 0.072, { y: 0.568 }, 0.004);
      b.box('glow', s > 0 ? ar.flood : ar.ember, goalW * 0.72, 0.052, 0.068, { y: 0.51, gain: loft ? 1.15 : 1.45 });
    });
  }

  // Central championship cauldron & laurel trophy sculpture on the mid-court circle (h <= 0.64)
  b.cyl('satin', ar.band, 0.24, 0.28, 0.07, { y: 0.09 }, 28);
  b.torus('metal', ar.brass, 0.26, 0.012, { y: 0.125, rx: Math.PI / 2 }, TAU, 28);
  b.cyl('metal', ar.brass, 0.11, 0.06, 0.18, { y: 0.22 }, 18);
  b.torus('metal', ar.brass, 0.19, 0.014, { y: 0.42, rx: 0.28 }, TAU, 32);
  b.torus(emberMat, accent, 0.14, 0.01, { y: 0.42, ry: Math.PI / 3, gain: loft ? 1 : 1.1 }, TAU, 28);
  b.ball('glow', ar.ember, 0.058, { y: 0.42, gain: loft ? 1.15 : 1.45 }, 14);
}

/** Compact podium pod: circular court dais, 3-tier championship podium blocks & glowing brass stadium brazier (h <= 0.76). */
function arenaTorchPod(c: Court, pod: AtriumPod, accent: string): void {
  const { b, loft } = c;
  const ar = ARENA[loft ? 'loft' : 'obsidian'];
  const emberMat: MatKey = loft ? 'satin' : 'glow';
  const R = Math.min(pod.room * 0.86, 0.82);

  b.cyl('satin', ar.band, R, R + 0.03, 0.064, { y: 0.032 }, 40);
  b.cyl(loft ? 'matte' : 'satin', ar.court[0], R * 0.9, R * 0.9, 0.02, { y: 0.07 }, 40);
  b.torus('metal', ar.brass, R * 0.92, 0.013, { y: 0.078, rx: Math.PI / 2 }, TAU, 40);
  b.add(sector(R * 0.56, R * 0.74, 0, TAU, 36), 'matte', ar.track[0], { y: 0.082 });
  b.add(sector(R * 0.54, R * 0.565, 0, TAU, 36), emberMat, ar.ember, { y: 0.084, gain: loft ? 1 : 0.85 });

  // 3-tier sculpted championship podium (2nd, 1st, 3rd) supporting a central stadium flame brazier
  const steps = [
    { x: -0.17, h: 0.22, col: ar.edge },
    { x: 0, h: 0.34, col: ar.band },
    { x: 0.17, h: 0.16, col: ar.edge },
  ];
  for (const s of steps) {
    b.box('satin', s.col, 0.155, s.h, 0.16, { x: s.x, y: 0.08 + s.h / 2 }, 0.01);
    b.box('metal', ar.brass, 0.165, 0.02, 0.17, { x: s.x, y: 0.08 + s.h + 0.01 }, 0.004);
  }
  // Brazier chalice & glowing ignition ember crystal atop the 1st-place center podium (top y <= 0.74)
  b.cyl('metal', ar.brass, 0.11, 0.06, 0.11, { y: 0.495 }, 20);
  b.torus('metal', ar.brass, 0.115, 0.012, { y: 0.55, rx: Math.PI / 2 }, TAU, 24);
  b.add(new THREE.OctahedronGeometry(0.082, 0), 'glow', ar.ember, { y: 0.64, sx: 0.8, sy: 1.35, sz: 0.8, gain: loft ? 1.15 : 1.5 });
  b.torus(emberMat, accent, 0.16, 0.009, { y: 0.63, rx: Math.PI / 2 + 0.3, gain: loft ? 1 : 1.05 }, TAU, 28);
}

/** Team dugout huddle pod: center-court medallion rug, coaches' playbook table & cushioned stadium dugout benches. */
function arenaDugoutHuddle(c: Court, seed: number): void {
  const { b, kit, loft, accent } = c;
  const ar = ARENA[loft ? 'loft' : 'obsidian'];
  const emberMat: MatKey = loft ? 'satin' : 'glow';

  b.cyl('fabric', ar.band, HUDDLE_RADIUS, HUDDLE_RADIUS, 0.02, { y: 0.01 }, 48);
  b.add(sector(HUDDLE_RADIUS - 0.075, HUDDLE_RADIUS - 0.035, 0, TAU, 48), 'metal', ar.brass, { y: 0.021 });
  b.add(sector(0.75, 0.785, 0, TAU, 40), emberMat, ar.ember, { y: 0.021, gain: loft ? 1 : 0.75 });

  roundTable(b, kit, 0.44, 0.58);
  // Tabletop tactical playbook court board + mini brass championship cup
  b.box('satin', ar.band, 0.3, 0.014, 0.2, { x: -0.04, y: 0.588, z: 0.04, ry: 0.22 }, 0.004);
  b.box(emberMat, ar.lane, 0.25, 0.004, 0.012, { x: -0.04, y: 0.597, z: 0.04, ry: 0.22, gain: loft ? 1 : 0.9 });
  b.add(sector(0.04, 0.05, 0, TAU, 20), 'metal', ar.brass, { x: -0.04, y: 0.598, z: 0.04 });
  b.cyl('metal', ar.brass, 0.045, 0.026, 0.09, { x: 0.2, y: 0.625, z: -0.1 }, 16);
  b.ball('glow', ar.flood, 0.028, { x: 0.2, y: 0.685, z: -0.1, gain: loft ? 1.1 : 1.4 }, 10);
  if (seed % 2) mug(b, -0.22, 0.58, -0.16, accent);

  benches(b, () => {
    b.box('fabric', ar.seat, 0.96, 0.1, 0.4, { y: SEAT_HEIGHT - 0.05 }, 0.04);
    b.box('satin', ar.band, 1.0, 0.045, 0.42, { y: SEAT_HEIGHT - 0.115 }, 0.012);
    b.box('fabric', shade(ar.seat, 1.08), 0.92, 0.21, 0.08, { y: 0.555, z: -0.2, rx: -0.12 }, 0.034);
    b.box('metal', ar.brass, 0.94, 0.018, 0.032, { y: 0.665, z: -0.215, rx: -0.12 }, 0.005);
    for (const x of [-0.42, 0.42]) {
      b.box('metal', ar.brass, 0.042, SEAT_HEIGHT - 0.12, 0.34, { x, y: (SEAT_HEIGHT - 0.12) / 2 }, 0.01);
    }
    b.box(emberMat, ar.ember, 0.84, 0.01, 0.012, { y: SEAT_HEIGHT - 0.13, z: 0.2, gain: loft ? 1 : 0.85 });
  });
}

// ------------------------------------------------------------------ beacon
/** The plain atrium: inlays in the floor, a runner on the promenade and the crossings, pods and planters. */
function plainAtrium(c: Court): void {
  const { b, kit, d, atrium, accent, seed, inward, loft } = c;
  const half = loft ? 0.36 : 0.4;
  for (const { mid, span } of ringArcs(ringCuts(d, inward))) for (const r of [atrium.ringR - half, atrium.ringR + half]) {
    const seg = Math.max(12, Math.round(span * 24));
    if (loft) b.add(sector(r - 0.015, r + 0.015, mid, span, seg), 'metal', BRASS, { y: 0.004 });
    else b.add(sector(r - 0.01, r + 0.01, mid, span, seg), 'glow', accent, { y: 0.006, gain: 0.5 });
  }
  const runner = new THREE.Color(accent).lerp(new THREE.Color('#f4e8d2'), 0.72);
  if (loft) {
    b.add(lane(c, -0.44, 0.44), 'fabric', runner, { y: 0.0095 });
    for (const s of [-1, 1]) b.add(lane(c, s * 0.45 - 0.011, s * 0.45 + 0.011), 'metal', BRASS, { y: 0.0115 });
  } else {
    for (const s of [-1, 1]) b.add(lane(c, s * 0.42 - 0.01, s * 0.42 + 0.01), 'glow', accent, { y: 0.008, gain: 0.65 });
    b.add(lane(c, -0.006, 0.006), 'glow', accent, { y: 0.007, gain: 0.32 });
  }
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
  atrium.trees.forEach((t, i) => onPod(c, t, () => b.at({ s: 0.62 }, () => courtyardPlanter(b, kit, accent, seed + i * 3 + 1))));
  // Low lights in the color of the company
  onPosts(c, () => {
    b.cyl(loft ? 'matte' : 'satin', loft ? '#f1e6d3' : '#1f2b3c', 0.06, 0.075, 0.3, { y: 0.15 }, 18);
    b.cyl(loft ? 'satin' : 'glow', accent, 0.062, 0.062, 0.05, { y: 0.325, gain: 1.1 }, 18);
    b.cyl('metal', loft ? BRASS : TITAN, 0.066, 0.066, 0.018, { y: 0.358 }, 18);
  });
}

// ------------------------------------------------------------------ all themes
const FLOORS: Record<AtriumTheme, (c: Court) => void> = {
  golf: golfCourse,
  scales: marbleCourt,
  orrery: celestialFloor,
  music: studioCourt,
  chart: marketCourt,
  voice: soundwaveCourt,
  arena: arenaCourt,
  beacon: plainAtrium,
};

/** The floor ends a little below the edge of the promenade. */
const courtRadii = (d: DeckLayout): [number, number] => [d.ring.r + 0.78, d.atrium!.promenade.r - PROMENADE.half + 0.02];

/** Radii of the brass rings. Grass has none. */
function inlayRadii(d: DeckLayout): number[] {
  const { ringR } = d.atrium!;
  const [r0, r1] = courtRadii(d);
  switch (d.atriumTheme) {
    case 'golf': return [];
    case 'scales': return [ringR - MEDALLION, ringR + MEDALLION, r0 + 0.16, r1 - 0.16];
    case 'orrery': return [ringR - ORBIT, ringR + ORBIT, (r0 + ringR - ORBIT) / 2, (r1 + ringR + ORBIT) / 2, r0, r1];
    case 'music': return [r0 + 0.16, Math.max(r0 + 0.26, ringR - 0.46), Math.min(r1 - 0.26, ringR + 0.46), r1 - 0.16];
    case 'chart': return [r0 + 0.16, r0 + (r1 - r0) * 0.34, ringR, r0 + (r1 - r0) * 0.66, r1 - 0.16];
    case 'voice': return [r0 + 0.14, r0 + (r1 - r0) * 0.36, ringR, r0 + (r1 - r0) * 0.64, r1 - 0.14];
    case 'arena': return [r0 + 0.16, Math.max(r0 + 0.26, ringR - 0.46), Math.min(r1 - 0.26, ringR + 0.46), r1 - 0.16];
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
  } else if (theme === 'music') {
    const st = STUDIO[loft ? 'loft' : 'obsidian'];
    band(a, z, loft ? 'fabric' : 'satin', st.carpet[0]);
    band(a + (z - a) * 0.22, a + (z - a) * 0.78, 'satin', st.band, 0.001);
    for (const k of [0.22, 0.5, 0.78]) {
      band(a + (z - a) * k, a + (z - a) * k + 0.018, k === 0.5 && !loft ? 'glow' : 'metal', k === 0.5 && !loft ? st.amber : st.brass, 0.002, 0.7);
    }
  } else if (theme === 'chart') {
    const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
    band(a, z, 'satin', ex.band);
    for (const k of [0.2, 0.5, 0.8]) {
      band(a + (z - a) * k, a + (z - a) * k + 0.018, k === 0.5 && !loft ? 'glow' : 'metal', k === 0.5 && !loft ? ex.bull : ex.brass, 0.002, 0.65);
    }
  } else if (theme === 'voice') {
    const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
    band(a, z, 'satin', ac.band);
    for (const k of [0.22, 0.5, 0.78]) {
      band(a + (z - a) * k, a + (z - a) * k + 0.018, k === 0.5 && !loft ? 'glow' : 'metal', k === 0.5 && !loft ? ac.wave : ac.brass, 0.002, 0.65);
    }
  } else if (theme === 'arena') {
    const ar = ARENA[loft ? 'loft' : 'obsidian'];
    band(a, z, 'satin', ar.band);
    band(a + (z - a) * 0.24, a + (z - a) * 0.76, 'matte', ar.track[0], 0.001);
    for (const k of [0.24, 0.5, 0.76]) {
      band(a + (z - a) * k, a + (z - a) * k + 0.018, k === 0.5 && !loft ? 'glow' : 'metal', k === 0.5 && !loft ? ar.ember : ar.brass, 0.002, 0.7);
    }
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
  } else if (theme === 'music') {
    // A walnut studio turntable & warm tube preamp console on a brass-trimmed plinth
    const st = STUDIO[loft ? 'loft' : 'obsidian'];
    b.box('wood', st.wood, 0.42, 0.48, 0.34, { y: 0.24 }, 0.016);
    b.box('metal', st.brass, 0.44, 0.018, 0.36, { y: 0.485 }, 0.004);
    b.cyl('metal', st.brass, 0.135, 0.142, 0.022, { x: -0.04, y: 0.506, z: 0.01 }, 28);
    b.cyl('gloss', st.vinyl, 0.128, 0.128, 0.01, { x: -0.04, y: 0.52, z: 0.01 }, 28);
    b.cyl('satin', accent, 0.044, 0.044, 0.012, { x: -0.04, y: 0.523, z: 0.01 }, 18);
    b.cyl('metal', st.brass, 0.009, 0.009, 0.2, { x: 0.11, y: 0.545, z: 0.02, rx: Math.PI / 2, ry: -0.26 }, 8);
    for (const tx of [-0.1, 0.02, 0.14]) {
      b.cyl('metal', st.brass, 0.022, 0.025, 0.024, { x: tx, y: 0.506, z: -0.11 }, 12);
      b.cyl('glow', st.tube, 0.014, 0.016, 0.085, { x: tx, y: 0.56, z: -0.11, gain: loft ? 1.15 : 1.5 }, 12);
      b.ball('glass', loft ? '#f4e6d2' : '#9ed4f0', 0.022, { x: tx, y: 0.602, z: -0.11 }, 10);
    }
  } else if (theme === 'chart') {
    // A sculpted desktop candlestick & ticker monument on a slate-and-brass stand
    const ex = EXCHANGE[loft ? 'loft' : 'obsidian'];
    b.cyl('satin', ex.band, 0.18, 0.21, 0.04, { y: 0.02 }, 28);
    b.torus('metal', ex.brass, 0.19, 0.01, { y: 0.042, rx: Math.PI / 2 }, TAU, 28);
    b.cyl('wood', ex.wood, 0.05, 0.075, 0.4, { y: 0.24 }, 16);
    b.box('metal', ex.brass, 0.34, 0.024, 0.14, { y: 0.45 }, 0.006);
    const bars: [number, number, string][] = [[-0.11, 0.09, ex.bar[0]], [-0.055, 0.14, ex.bar[1]], [0, 0.12, ex.bar[2]], [0.055, 0.2, ex.bull], [0.11, 0.27, accent]];
    for (const [x, h, col] of bars) {
      b.box(loft ? 'satin' : 'glass', col, 0.04, h, 0.04, { x, y: 0.462 + h / 2 });
      b.box('metal', ex.brass, 0.046, 0.012, 0.046, { x, y: 0.462 + h + 0.006 }, 0.002);
    }
  } else if (theme === 'voice') {
    // A sculpted studio condenser microphone on a brass & acoustic stand
    const ac = ACOUSTIC[loft ? 'loft' : 'obsidian'];
    const waveMat: MatKey = loft ? 'satin' : 'glow';
    b.cyl('satin', ac.band, 0.17, 0.2, 0.04, { y: 0.02 }, 28);
    b.torus('metal', ac.brass, 0.18, 0.01, { y: 0.042, rx: Math.PI / 2 }, TAU, 28);
    b.cyl('metal', ac.brass, 0.018, 0.026, 0.46, { y: 0.27 }, 14);
    b.at({ y: 0.58, rx: 0.18 }, () => {
      b.torus('metal', ac.brass, 0.11, 0.011, { rx: Math.PI / 2 }, TAU, 28);
      b.capsule('satin', ac.band, 0.055, 0.12, { y: 0.04 });
      b.cyl('metal', ac.brass, 0.058, 0.058, 0.08, { y: 0.08 }, 20);
      b.torus(waveMat, ac.wave, 0.068, 0.008, { y: 0.04, rx: Math.PI / 2, gain: loft ? 1 : 1.05 }, TAU, 24);
    });
  } else if (theme === 'arena') {
    // A sculpted brass championship trophy chalice & glowing stadium ignition torch on a stepped podium
    const ar = ARENA[loft ? 'loft' : 'obsidian'];
    b.cyl('satin', ar.band, 0.18, 0.21, 0.05, { y: 0.025 }, 28);
    b.torus('metal', ar.brass, 0.19, 0.01, { y: 0.052, rx: Math.PI / 2 }, TAU, 28);
    b.cyl('satin', ar.edge, 0.12, 0.15, 0.22, { y: 0.16 }, 20);
    b.cyl('metal', ar.brass, 0.036, 0.056, 0.18, { y: 0.36 }, 16);
    b.cyl('metal', ar.brass, 0.145, 0.072, 0.2, { y: 0.54 }, 24);
    b.torus('metal', ar.brass, 0.148, 0.013, { y: 0.64, rx: Math.PI / 2 }, TAU, 28);
    for (const s of [-1, 1]) {
      b.torus('metal', ar.brass, 0.066, 0.012, { x: s * 0.112, y: 0.55, rz: -s * (Math.PI / 2) }, Math.PI, 16);
    }
    b.ball('glow', ar.ember, 0.062, { y: 0.71, gain: loft ? 1.15 : 1.5 }, 14);
    b.torus(loft ? 'metal' : 'glow', loft ? ar.brass : ar.flood, 0.11, 0.008, { y: 0.71, rx: Math.PI / 2 + 0.3, gain: loft ? 1 : 1.1 }, TAU, 24);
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

