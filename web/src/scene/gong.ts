import * as THREE from 'three';
import { isCalled } from '../model/company';
import { Batch } from './batch';
import type { Character, Mode } from './character';
import { PROP_LAYER } from './furniture';
import type { Kit } from './kit';
import { BRIDGE_WIDTH, DAIS_RADIUS, footprint, HUB_RADIUS, polar, RING_RADIUS, TERRACE, WAIT_RADIUS, type Layout, type Spot } from './layout';
import { rng } from './textures';

/**
 * The gong beside the dais. It rings when a company reaches a milestone: somebody who is free walks up, takes the
 * mallet and strikes. Real work always wins. Then the gong rings without a striker, so no milestone stays silent.
 */

/** Half of the floor that the stand needs, across and in depth. */
const HALF = { x: 1.02, z: 0.38 };
/** From the middle of the disc to the person who strikes it. */
const REACH = 1.0;
const DISC = { r: 0.68, y: 1.32 };
/** Free floor around one person. */
const BODY = 0.3;

const WALNUT = '#4f2f1d';
const BRASS = '#d8a94e';
const GOLD = '#ffc766';

/** Seconds after the arrival: the mallet is in the hand, it is behind the shoulder, it hits, and the arm is down. */
const BEAT = { take: 0.5, wind: 1.1, hit: 1.3, rest: 1.9, leave: 4.2 };
/** Seconds of the swing of the disc, of the light on it, and between two strikes. */
const SWING_TIME = 2.6;
const FLARE_TIME = 1.9;
const PAUSE = 2.8;
const WAVE = { from: 0.8, to: 18, time: 2.2 };

const { clamp, lerp, smoothstep } = THREE.MathUtils;

export interface GongHost {
  characters: Map<string, Character>;
  /** The company that owns a department. */
  companyOf(project: string): string | undefined;
  /** Where somebody without work goes now. */
  home(c: Character): [Spot, Mode];
  /** End an idle routine, or the visit to a launch. */
  release(key: string): void;
}

/** One milestone that waits for its strike. */
export interface Strike {
  company: string;
  label: string;
  onImpact(): void;
}

// ------------------------------------------------------------------ the place
/** A line on the floor with a width, that the stand must not touch. */
interface Block { what: string; a: THREE.Vector3; b: THREE.Vector3; r: number }

export interface GongPlace {
  pos: THREE.Vector3;
  /** Direction from the dais. The front of the gong looks back at the dais. */
  theta: number;
  striker: Spot;
  /** Below 1 on a floor without room for the full size. */
  scale: number;
  /** Free floor around the stand, in meters, and the thing that is nearest. */
  clearance: number;
  nearest: string;
}

/** Everything on the plaza that somebody can walk on or bump into. */
function blocks(l: Layout): Block[] {
  const out: Block[] = [];
  const line = (what: string, a: THREE.Vector3, b: THREE.Vector3, r: number) => out.push({ what, a, b, r });
  const dot = (what: string, x: number, z: number, r: number) => { const p = new THREE.Vector3(x, 0, z); line(what, p, p, r); };
  const path = (what: string, spot: Spot) => {
    const points = [spot.pos, ...spot.exit];
    points.slice(1).forEach((p, i) => line(what, points[i], p, BODY));
  };
  dot('dais', 0, 0, DAIS_RADIUS + 0.24);
  for (const s of l.lounge.spots) path('lounge path', s);
  // The furniture of the lounge, from `loungeFurniture`.
  for (const [what, x, z, r] of [['espresso bar', -1.6, 10.1, 1.1], ['stool', 2.95, 8.3, 0.3], ['rug', 1.55, 9.5, 1.75], ['signpost', -3.05, 9.4, 0.1], ['plant', 3.3, 9.9, 0.55]] as const) dot(what, x, z, r);
  if (l.campus) {
    for (const d of l.decks) {
      line('bridge', polar(d.theta, RING_RADIUS), polar(d.theta, HUB_RADIUS + 1), BRIDGE_WIDTH / 2);
      // A row of five people who wait for the founder.
      for (let i = -2; i <= 2; i++) { const p = polar(d.theta + i * 0.36, WAIT_RADIUS); dot('envoy', p.x, p.z, BODY); }
    }
    for (const s of [-1, 1]) dot('plant', s * 4.9, 2.5, 0.4);
    return out;
  }
  for (const p of l.pads) for (const s of p.rail) path('launch pad path', s);
  const atrium = l.decks[0]?.atrium;
  for (const p of atrium?.pods ?? []) for (const { at, r } of footprint(p)) dot('courtyard', at.x, at.z, r);
  for (const t of atrium?.trees ?? []) { const p = polar(t.theta, t.r); dot('tree', p.x, p.z, t.room); }
  for (const w of l.wings) {
    for (let i = -1; i <= 1; i++) { const p = polar(w.theta + i * 0.3, WAIT_RADIUS); dot('envoy', p.x, p.z, BODY); }
    for (let r = w.inner + 0.3; r < w.inner + 3; r += 0.6) {
      const n = Math.ceil((w.span * r) / 0.6);
      for (let i = 0; i <= n; i++) { const p = polar(w.theta + w.span * (i / n - 0.5), r); dot('department', p.x, p.z, 0.3); }
    }
    if (!atrium) for (const s of [-1, 1]) { const p = polar(w.theta + s * (w.span / 2 + 0.03), w.inner - 0.2); dot('plant', p.x, p.z, 0.4); }
  }
  // A single deck has many departments, and only the ones at the front can be near.
  return out.filter((b) => b.what === 'dais' || Math.max(b.a.z, b.b.z) > 1.5);
}

/** Free floor between the stand and the nearest thing. A negative number is a collision. */
function clearance(list: Block[], theta: number, r: number, scale: number): { gap: number; nearest: string } {
  const [sin, cos] = [Math.sin(theta), Math.cos(theta)];
  // The one who strikes stands on the walkway side. Only the dais is in the way there.
  let best = { gap: r - REACH * scale - BODY - DAIS_RADIUS - 0.24, nearest: 'dais' };
  for (let i = -4; i <= 4; i++) for (let k = -1; k <= 1; k++) {
    const [u, v] = [(i / 4) * HALF.x * scale, r + k * HALF.z * scale];
    const [x, z] = [u * cos + v * sin, -u * sin + v * cos];
    for (const { what, a, b, r: width } of list) {
      const [dx, dz] = [b.x - a.x, b.z - a.z];
      const len = dx * dx + dz * dz;
      const t = len ? clamp(((x - a.x) * dx + (z - a.z) * dz) / len, 0, 1) : 0;
      const gap = Math.hypot(a.x + dx * t - x, a.z + dz * t - z) - width;
      if (gap < best.gap) best = { gap, nearest: what };
    }
  }
  return best;
}

/** Enough free floor. Below the second number, a smaller gong takes the place. */
const ROOM = [0.3, 0.1];
const SCALES = [1, 0.88, 0.78];

/** The best free place at the front of the plaza. It follows the floorplan, because more companies mean more bridges. */
export function gongPlace(l: Layout): GongPlace {
  const list = blocks(l);
  const wish = l.campus ? -0.78 : 0.42;
  const reach = l.campus ? 2.1 : 0.9;
  let best = { score: -Infinity, scale: 1, theta: wish, r: RING_RADIUS + 1, gap: -Infinity, nearest: '' };
  for (const scale of SCALES) {
    // On the hub: between the walkway and the handrail. On a single deck: between the walkway and the lounge.
    const depth = HALF.z * scale;
    const [near, far] = l.campus ? [RING_RADIUS + 0.48 + depth, HUB_RADIUS - 0.24 - depth] : [RING_RADIUS + 0.5 + depth, 8];
    const rings = Math.max(1, Math.round((far - near) / 0.12));
    for (let theta = -reach; theta <= reach; theta += 0.05) for (let k = 0; k <= rings; k++) {
      const r = near + ((far - near) * k) / rings;
      // The corners of the stand must stay on the hub.
      if (l.campus && Math.hypot(r + depth, HALF.x * scale) > HUB_RADIUS - 0.2) continue;
      const { gap, nearest } = clearance(list, theta, r, scale);
      // Enough room is enough. After that, the place that the camera sees best wins.
      const door = l.campus ? Math.max(0, 0.62 + HALF.x / r - Math.abs(theta)) * 0.25 : 0;
      const score = Math.min(gap, ROOM[0]) * 6 - Math.abs(theta - wish) * 0.5 - door - Math.abs(r - near) * 0.05;
      if (score > best.score) best = { score, scale, theta, r, gap, nearest };
    }
    if (best.gap >= ROOM[1]) break;
  }
  const { theta, r, gap, nearest, scale } = best;
  const at = (d: number) => polar(theta, d, l.hubY);
  return { pos: at(r), theta, scale, clearance: gap, nearest, striker: { pos: at(r - REACH * scale), yaw: theta, sit: false, exit: [at(RING_RADIUS)], theta, ring: l.hubRing } };
}

// ------------------------------------------------------------------ the parts
/** A round bar between two points. */
function strut(b: Batch, mat: 'wood' | 'metal', color: string, from: [number, number, number], to: [number, number, number], r0: number, r1: number): void {
  const [p, q] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
  const way = q.clone().sub(p);
  const geo = new THREE.CylinderGeometry(r1, r0, way.length(), 14);
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.normalize()));
  b.add(geo.translate(...p.add(q).multiplyScalar(0.5).toArray()), mat, color);
}

/** A metal plate that hangs in the xy plane. `bulge` gives the thickness at a radius from 0 to 1. */
function plate(r: number, steps: number, bulge: (u: number) => number, dent: (i: number) => number): THREE.BufferGeometry {
  const half = Array.from({ length: steps + 1 }, (_, i) => new THREE.Vector2(Math.max(0.0005, (i / steps) * r), bulge(i / steps)));
  const g = new THREE.LatheGeometry([...half.map((p) => new THREE.Vector2(p.x, -p.y)), ...half.reverse()], 72);
  const pos = g.attributes.position;
  const across = 2 * (steps + 1);
  for (let i = 0; i < pos.count; i++) {
    // The first column and the last one are the same line, so they need the same dents.
    const edge = Math.hypot(pos.getX(i), pos.getZ(i)) / r;
    if (edge < 0.9) pos.setY(i, pos.getY(i) + dent(i % (72 * across)) * Math.min(1, edge * 2.6) * (1 - edge * 0.5));
  }
  g.computeVertexNormals();
  return g.rotateX(Math.PI / 2);
}

function loftStand(b: Batch): void {
  const W = 'wood' as const;
  b.box(W, WALNUT, 2.0, 0.09, 0.74, { y: 0.045 }, 0.03);
  b.box(W, '#5d3823', 1.72, 0.08, 0.54, { y: 0.13 }, 0.025);
  b.box('metal', BRASS, 1.74, 0.014, 0.56, { y: 0.095 });
  for (const s of [-1, 1]) {
    // Two legs on each side lean together and carry the beam.
    for (const k of [-1, 1]) strut(b, 'wood', WALNUT, [s * 0.9, 0.15, k * 0.22], [s * 0.8, 2.16, k * 0.035], 0.05, 0.038);
    strut(b, 'wood', WALNUT, [s * 0.872, 0.72, -0.15], [s * 0.872, 0.72, 0.15], 0.022, 0.022);
    b.cyl('metal', BRASS, 0.066, 0.07, 0.05, { x: s * 0.9, y: 0.19, z: 0.215 }, 16);
    b.cyl('metal', BRASS, 0.066, 0.07, 0.05, { x: s * 0.9, y: 0.19, z: -0.215 }, 16);
    b.box('metal', BRASS, 0.13, 0.05, 0.16, { x: s * 0.8, y: 2.1 }, 0.012);
  }
  // The beam curves up at both ends.
  const beam = new THREE.CatmullRomCurve3([[-1.1, 2.33], [-0.8, 2.2], [0, 2.17], [0.8, 2.2], [1.1, 2.33]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  b.add(new THREE.TubeGeometry(beam, 36, 0.06, 12), 'wood', WALNUT, { sz: 1.35 });
  for (const s of [-1, 1]) b.ball('metal', BRASS, 0.068, { x: s * 1.1, y: 2.335, sz: 1.3, sx: 0.7 }, 16);
}

function obsidianStand(b: Batch, gain: number): void {
  b.box('gloss', '#131b28', 1.5, 0.1, 0.72, { y: 0.05 }, 0.03);
  b.box('metal', '#2a3546', 1.06, 0.1, 0.5, { y: 0.15 }, 0.03);
  b.box('glow', GOLD, 1.08, 0.012, 0.52, { y: 0.108, gain: gain * 0.55 });
  // A ring with its hole above the middle: heavy at the foot, thin at the top.
  const shape = new THREE.Shape().absarc(0, 0, 1.0, 0, Math.PI * 2, false);
  shape.holes.push(new THREE.Path().absarc(0, 0.085, 0.845, 0, Math.PI * 2, true));
  const portal = new THREE.ExtrudeGeometry(shape, { depth: 0.13, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2, curveSegments: 72 });
  b.add(portal.translate(0, DISC.y - 0.085, -0.065), 'metal', '#33405a');
  for (const k of [-1, 1]) b.torus('glow', GOLD, 0.862, 0.006, { y: DISC.y, z: k * 0.086, gain: gain * 0.6 }, Math.PI * 2, 96);
  // The gold collar at the top, where the disc hangs.
  b.box('metal', '#c79a45', 0.24, 0.13, 0.19, { y: DISC.y + 0.885 }, 0.025);
  // The rest for the wand.
  b.cyl('metal', '#33405a', 0.025, 0.035, 0.72, { x: -0.9, y: 0.36, z: -0.24 }, 14);
  b.cyl('metal', '#2a3546', 0.1, 0.12, 0.03, { x: -0.9, y: 0.015, z: -0.24 }, 24);
}

/** The disc with its straps. The origin is the beam above it. */
function discParts(b: Batch, loft: boolean, drop: number, gain: number): void {
  const r = rng(loft ? 41 : 43);
  const bumps = Array.from({ length: 4000 }, () => r() - 0.5);
  if (loft) {
    const face = plate(DISC.r, 17, (u) => (u > 0.9 ? 0.045 : 0.02 + 0.035 * Math.exp(-((u / 0.2) ** 4))), (i) => bumps[i % bumps.length] * 0.017);
    b.add(face, 'metal', '#c9963f', { y: -drop });
    b.torus('metal', '#f0cd7c', DISC.r, 0.034, { y: -drop }, Math.PI * 2, 84);
    for (const k of [-1, 1]) b.torus('metal', '#8a6024', DISC.r * 0.42, 0.006, { y: -drop, z: k * 0.022 }, Math.PI * 2, 64);
  } else {
    // Standing waves: the grooves stay on the disc.
    b.add(plate(DISC.r, 44, (u) => 0.024 + 0.014 * Math.cos(u * Math.PI * 11) * (1 - u * 0.4), () => 0), 'metal', '#8b6a2c', { y: -drop });
    for (const k of [-1, 1]) for (const [q, g] of [[0.19, 0.75], [0.55, 0.4]]) b.torus('glow', GOLD, DISC.r * q, 0.005, { y: -drop, z: k * 0.036, gain: gain * g }, Math.PI * 2, 72);
  }
  // From the beam to two holes near the rim.
  for (const s of [-1, 1]) {
    const [x, y] = [Math.sin(0.5) * DISC.r * 0.93 * s, -drop + Math.cos(0.5) * DISC.r * 0.93];
    if (loft) { strut(b, 'wood', '#6b4427', [x * 1.25, 0, 0], [x, y, 0], 0.016, 0.016); b.torus('wood', '#6b4427', 0.07, 0.016, { x: x * 1.25, y: 0.02, ry: Math.PI / 2 }, Math.PI * 2, 20); }
    else strut(b, 'metal', '#d9b467', [s * 0.07, 0.0, 0], [x, y, 0], 0.007, 0.007);
  }
}

/** The mallet, or the wand. The hand holds the origin and the head is at -y. */
function malletParts(b: Batch, loft: boolean, gain: number): void {
  if (loft) {
    b.cyl('wood', '#a9713f', 0.014, 0.018, 0.5, { y: -0.17 }, 12);
    b.cyl('fabric', '#efe0c4', 0.07, 0.07, 0.11, { y: -0.44, rx: Math.PI / 2 }, 20);
    b.cyl('metal', BRASS, 0.024, 0.024, 0.03, { y: -0.36 }, 12);
  } else {
    b.cyl('metal', '#54627a', 0.011, 0.016, 0.46, { y: -0.16 }, 12);
    b.ball('glow', GOLD, 0.052, { y: -0.43, gain: gain * 0.9 }, 16);
    b.torus('metal', '#d9b467', 0.056, 0.007, { y: -0.43, rx: Math.PI / 2 }, Math.PI * 2, 24);
  }
}

/** A ring of light that runs over the floor. It steps down from the hub to the decks, and it stays level on the terrace. */
function waveMaterial(kit: Kit, l: Layout): THREE.ShaderMaterial {
  const loft = kit.spec.name === 'loft';
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    uniforms: {
      reach: { value: WAVE.from }, width: { value: 1 }, power: { value: 0 }, color: { value: loft ? new THREE.Color('#cf8a14') : kit.glow(GOLD, 0.62) },
      hub: { value: new THREE.Vector2(l.campus ? HUB_RADIUS + 0.1 : 5, l.hubY) }, terrace: { value: new THREE.Vector2(TERRACE.z, TERRACE.r + 0.1) },
    },
    vertexShader: /* glsl */ `
      uniform float reach, width;
      uniform vec2 hub, terrace;
      varying float across;
      void main() {
        across = position.y;
        vec4 p = modelMatrix * vec4(position.x * (reach + across * width), 0.0, position.z * (reach + across * width), 1.0);
        float off = min(length(p.xz) - hub.x, length(p.xz - vec2(0.0, terrace.x)) - terrace.y);
        p.y = mix(hub.y + 0.05, 0.16, smoothstep(0.0, 0.9, off));
        gl_Position = projectionMatrix * viewMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform float power;
      varying float across;
      void main() {
        // A bright front, and two softer rings behind it.
        float front = exp(-pow((across - 0.62) * 9.0, 2.0));
        float second = exp(-pow((across + 0.05) * 11.0, 2.0)) * 0.45;
        float third = exp(-pow((across + 0.6) * 13.0, 2.0)) * 0.22;
        float glow = (1.0 - across * across) * 0.16;
        gl_FragColor = vec4(color, (front + second + third + glow) * power);
      }`,
  });
}

function waveRing(): THREE.BufferGeometry {
  const [pos, idx]: [number[], number[]] = [[], []];
  const [N, M] = [128, 4];
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    for (let k = 0; k <= M; k++) pos.push(Math.sin(a), (k / M) * 2 - 1, Math.cos(a));
    if (i < N) for (let k = 0; k < M; k++) { const p = i * (M + 1) + k; idx.push(p, p + 1, p + M + 1, p + M + 1, p + 1, p + M + 2); }
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)).setIndex(idx);
}

// ------------------------------------------------------------------ the gong
type GlowMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

export class MilestoneGong {
  readonly group = new THREE.Group();
  readonly place: GongPlace;
  readonly pickables: THREE.Mesh[] = [];
  /** The pointer is on it, or its panel is open. */
  highlighted = false;
  /** From 0 to 1: a milestone is close. The rim shimmers. */
  readiness = 0;
  private stand = new THREE.Group();
  private disc = new THREE.Group();
  private mallet = new THREE.Group();
  private hook = new THREE.Group();
  private rim: GlowMesh;
  private flare: GlowMesh;
  private wave: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private loft: boolean;
  private queue: Strike[] = [];
  /** The strike of the moment. `age` counts from the arrival of the striker. */
  private now: { strike: Strike; c: Character | null; age: number; rung: boolean } | null = null;
  /** Seconds since the last hit, and until the next strike can start. */
  private since = 99;
  private rest = 0;
  private level = 0;

  constructor(private kit: Kit, layout: Layout, private host: GongHost) {
    const loft = (this.loft = kit.spec.name === 'loft');
    const gain = kit.spec.glowGain;
    this.place = gongPlace(layout);
    this.stand.position.copy(this.place.pos);
    this.stand.rotation.y = this.place.theta;
    this.stand.scale.setScalar(this.place.scale);

    const b = new Batch();
    if (loft) loftStand(b);
    else obsidianStand(b, gain);
    const top = loft ? 2.15 : DISC.y + 0.83;
    const d = new Batch();
    discParts(d, loft, top - DISC.y, gain);
    this.disc.position.y = top;
    this.disc.add(d.build(kit.mats));

    const light = (map: THREE.Texture | null) => new THREE.MeshBasicMaterial({ map, color: '#000000', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.rim = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(new THREE.TorusGeometry(DISC.r + 0.012, loft ? 0.036 : 0.016, 10, 96), light(null));
    this.rim.position.y = DISC.y - top;
    const face = new THREE.PlaneGeometry(DISC.r * 3, DISC.r * 3);
    // Both sides of the disc light up, each one in front of the metal.
    const sides = new Batch().add(face.clone().translate(0, 0, 0.07), 'glow', '#ffffff').add(face.rotateY(Math.PI).translate(0, 0, -0.07), 'glow', '#ffffff');
    this.flare = new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>([...sides.geometries().values()][0], light(kit.halo));
    this.flare.position.y = DISC.y - top;
    for (const m of [this.rim, this.flare]) { m.layers.set(PROP_LAYER); m.renderOrder = 3; m.visible = false; }
    this.disc.add(this.rim, this.flare);

    const held = new Batch();
    malletParts(held, loft, gain);
    this.mallet.add(held.build(kit.mats));
    // On the side of the right hand of the striker.
    if (loft) this.hook.position.set(-0.99, 1.16, -0.1);
    else this.hook.position.set(-0.9, 1.16, -0.24);
    if (loft) b.torus('metal', BRASS, 0.035, 0.008, { x: -0.95, y: 1.2, z: -0.1, rx: Math.PI / 2 }, Math.PI * 2, 16);
    this.hook.add(this.mallet);

    const pick = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.45, 0.95).translate(0, 1.22, 0), new THREE.MeshBasicMaterial({ visible: false }));
    pick.userData = { type: 'gong' };
    this.pickables.push(pick);
    this.stand.add(b.build(kit.mats), this.disc, this.hook, pick);

    this.wave = new THREE.Mesh(waveRing(), waveMaterial(kit, layout));
    this.wave.position.copy(this.place.pos);
    this.wave.layers.set(PROP_LAYER);
    this.wave.frustumCulled = false;
    this.wave.renderOrder = 3;
    this.wave.visible = false;
    this.group.add(this.stand, this.wave);
  }

  /** The middle of the disc, in world space. */
  get center(): THREE.Vector3 {
    return this.place.pos.clone().setY(this.place.pos.y + DISC.y * this.place.scale);
  }

  /** Ring for a milestone now, or after the ones before it. `onImpact` runs when the mallet hits. */
  strike(company: string, label: string, onImpact: () => void): void {
    this.queue.push({ company, label, onImpact });
  }

  /** The strikes that did not sound yet. A new floor takes them over, so a change of the theme loses none. */
  handOver(): Strike[] {
    const open = this.now && !this.now.rung ? [this.now.strike] : [];
    const out = [...open, ...this.queue];
    this.now = null;
    this.queue = [];
    return out;
  }

  // ------------------------------------------------------------------ the ceremony
  private begin(calm: boolean): void {
    const strike = this.queue.shift();
    if (!strike) return;
    const c = calm ? null : this.striker(strike.company);
    const now = (this.now = { strike, c, age: 0, rung: false });
    if (!c) return this.hit();
    this.host.release(c.agent.key);
    c.send({
      to: this.place.striker, tags: 0, mode: 'deliver', stay: BEAT.leave, home: () => this.host.home(c),
      // Work called before the strike.
      lost: () => { if (this.now === now && !now.rung) this.hit(); },
    });
  }

  /** Somebody free, first from the company of the milestone and then from the nearest one. */
  private striker(company: string): Character | null {
    const { characters, companyOf } = this.host;
    const far = (c: Character) => c.group.position.distanceTo(this.place.pos) + (companyOf(c.agent.project) === company ? 0 : 1000);
    return [...characters.values()].filter((c) => !isCalled(c.agent) && !c.errands).sort((a, b) => far(a) - far(b))[0] ?? null;
  }

  private hit(): void {
    const { now } = this;
    if (!now || now.rung) return;
    now.rung = true;
    this.since = 0;
    this.rest = PAUSE;
    now.strike.onImpact();
  }

  /** After the characters took their own pose. */
  tick(dt: number, time: number, calm: boolean): void {
    this.rest -= dt;
    if (!this.now && this.queue.length && this.rest <= 0) this.begin(calm);
    if (this.now) this.follow(this.now, dt, calm);
    this.since += dt;
    this.glow(dt, time, calm);
  }

  private follow(now: NonNullable<MilestoneGong['now']>, dt: number, calm: boolean): void {
    const { c } = now;
    const here = !!c && c.errands > 0 && c.spot === this.place.striker;
    if (c && here && !c.walking) {
      now.age += dt;
      this.act(c, now, calm);
      if (now.age < BEAT.leave) return;
    } else if (c && here) return;
    // The striker goes home, or work called.
    if (c) this.dropMallet();
    if (!now.rung) this.hit();
    this.now = null;
  }

  /** Take the mallet, swing, and be glad about it. The arms follow this clock and not the one of the character. */
  private act(c: Character, now: NonNullable<MilestoneGong['now']>, calm: boolean): void {
    const { age } = now;
    if (!now.rung) c.mode = 'stand';
    if (age >= BEAT.hit || calm) this.hit();
    const j = c['joints'];
    const armed = age >= BEAT.take * 0.7 && age < BEAT.rest;
    if (armed && this.mallet.parent !== j.foreR) { j.foreR.add(this.mallet); this.mallet.position.set(0, -0.245, 0.01); }
    else if (!armed) this.dropMallet();
    if (age >= BEAT.rest) { c.mode = 'cheer'; return; }
    if (calm) return;
    // From the hook, back over the shoulder, through the disc and down again.
    const take = smoothstep(age, 0, BEAT.take);
    const wind = smoothstep(age, BEAT.take, BEAT.wind);
    const blow = clamp((age - BEAT.wind) / (BEAT.hit - BEAT.wind), 0, 1) ** 2;
    const back = smoothstep(age, BEAT.hit, BEAT.rest);
    const pose = (reach: number, high: number, flat: number, low: number) => lerp(lerp(lerp(reach, high, wind), flat, blow), low, back);
    const k = take * (1 - back * 0.6);
    j.armR.rotation.x = lerp(j.armR.rotation.x, pose(-0.9, -2.5, -1.5, -0.7), k);
    j.armR.rotation.z = lerp(j.armR.rotation.z, pose(-0.7, -0.3, 0.14, -0.1), k);
    j.foreR.rotation.x = lerp(j.foreR.rotation.x, pose(-0.4, -1.15, -0.05, -0.5), k);
    j.torso.rotation.x = lerp(j.torso.rotation.x, pose(0, -0.14, 0.13, 0), k);
    j.torso.rotation.y = lerp(j.torso.rotation.y, pose(-0.1, -0.34, 0.24, 0), k);
    j.head.rotation.x = lerp(j.head.rotation.x, -0.05, k);
    j.head.rotation.y = lerp(j.head.rotation.y, pose(-0.35, 0.28, -0.16, 0), k);
  }

  private dropMallet(): void {
    if (this.mallet.parent === this.hook) return;
    this.hook.add(this.mallet);
    this.mallet.position.set(0, 0, 0);
  }

  // ------------------------------------------------------------------ the light
  private glow(dt: number, time: number, calm: boolean): void {
    const t = this.since;
    this.disc.rotation.x = calm || t > SWING_TIME ? 0 : 0.2 * Math.sin(t * 24) * Math.exp(-t * 2.2);
    const flare = t < FLARE_TIME ? (1 - t / FLARE_TIME) ** 2 : 0;
    const ready = this.readiness * (calm ? 0.2 : 0.15 + 0.11 * Math.sin(time * 1.7) + 0.05 * Math.sin(time * 4.3));
    this.level += ((this.highlighted ? 0.55 : ready) - this.level) * Math.min(1, dt * 7);
    // The dark theme always shows a thin line of light. The light theme has its brass.
    const base = this.loft ? 0 : 0.34;
    const rim = base + this.level + flare * 1.6;
    this.rim.visible = rim > 0.01;
    this.rim.material.color.copy(this.kit.glow(GOLD, rim * (this.loft ? 0.75 : 1)));
    this.flare.visible = flare > 0.005;
    this.flare.material.color.copy(this.kit.glow('#ffd98f', flare * (this.loft ? 0.75 : 0.5)));

    const u = t / WAVE.time;
    this.wave.visible = !calm && u < 1;
    if (!this.wave.visible) return;
    const { uniforms } = this.wave.material;
    const out = 1 - (1 - u) ** 1.7;
    uniforms.reach.value = lerp(WAVE.from, WAVE.to, out);
    uniforms.width.value = lerp(0.35, 1.7, out);
    uniforms.power.value = (1 - u) ** 1.25 * smoothstep(u, 0, 0.05) * (this.loft ? 1.35 : 1);
  }
}
