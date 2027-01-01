import * as THREE from 'three';
import { allTasks, type Agent, type Company, type Wing } from '../model/company';
import type { Moment, TransitionMoment } from '../model/moments';
import { Batch, sector, sectorSlab } from './batch';
import type { Character, Mode } from './character';
import { BRASS, PLASTER, Prop, PROP_LAYER, WALNUT, WOOD } from './furniture';
import type { IdleLife } from './idle';
import type { Kit } from './kit';
import { CROWD, PAD_RADIUS, PAD_RAIL, polar, type LaunchPad, type Layout, type Spot, type WingLayout } from './layout';
import { rng } from './textures';

/**
 * Launch Day. A greenlit release loads its crates on the pad of its company, and it takes off when it ships.
 * Smaller things that leave the house get a small send-off. All of it is built once and hidden while nothing happens.
 */

/** Crates on one pad. */
const CRATES = 24;
/** A release without links to its tasks still carries something. */
const FALLBACK = 3;
const SPECKS = 200;
const DROP_GAP = 0.11;
const DROP_TIME = 0.55;
const RISE_TIME = 8.5;
const RISE = 25;
const SETTLE_TIME = 6.5;
const PACK_TIME = 0.9;
/** Seconds that a still picture stays, for people who asked for less motion. */
const STILL_TIME = 3;
/** Seconds of cheers after a green light, and how long the spectators then wait for the launch. */
const CHEER_TIME = 7;
const WATCH_TIME = 42;
const SEND_TIME = { plane: 4.2, letter: 2.9, pennant: 4.6 };

const { clamp, smoothstep } = THREE.MathUtils;
const outBack = (u: number) => 1 + 2.2 * (u - 1) ** 3 + 1.2 * (u - 1) ** 2;

/** What `greenlit` leads to: the states of this machine where a release is on its way. */
const flightStates = (w: Wing) => new Set((w.project.machine?.edges ?? []).filter((e) => e.verb === 'greenlight').map((e) => e.to));

/** How many crates a release brings. */
function cargoOf(c: Company, task: string): number {
  const n = (c.snapshot.links ?? []).filter(([parent, , rel]) => parent === task && rel === 'encompasses').length;
  return n ? Math.min(CRATES, n) : FALLBACK;
}

/** The pad itself goes into the batch of its deck, so it costs no draw call. `base` is the ground below, or null for a bracket. */
export function buildPad(b: Batch, kit: Kit, pad: LaunchPad, accent: string, base: number | null): void {
  const R = PAD_RADIUS;
  const rail = (r: number, h: number, t: number) => sectorSlab(r - t, r + t, Math.PI, 2.5, h, 0.01);
  const posts = Array.from({ length: 8 }, (_, i) => Math.PI + (i / 7 - 0.5) * 2.46);
  b.at({ x: pad.pos.x, y: pad.pos.y, z: pad.pos.z, ry: pad.theta }, () => {
    if (kit.spec.name === 'loft') {
      b.cyl('matte', PLASTER, R, R - 0.06, 0.16, { y: -0.08 }, 64);
      b.cyl('matte', '#e2a786', R - 0.25, 0.3, 1.5, { y: -0.9 }, 48);
      b.ball('metal', BRASS, 0.16, { y: -1.68 }, 14);
      b.torus('metal', BRASS, R - 0.02, 0.022, { y: -0.01, rx: Math.PI / 2 }, Math.PI * 2, 64);
      b.add(sector(R - 0.34, R - 0.29, 0, Math.PI * 2, 64), 'metal', BRASS, { y: 0.004 });
      for (let i = 0; i < 12; i++) b.add(sector(R - 0.27, R - 0.1, (i / 12) * Math.PI * 2, 0.26, 4), 'satin', i % 2 ? accent : '#fbf3e4', { y: 0.005 });
      b.add(rail(PAD_RAIL, 0.045, 0.03), 'wood', WOOD, { y: 0.74 });
      for (const a of posts) b.cyl('metal', BRASS, 0.016, 0.02, 0.82, { x: Math.sin(a) * PAD_RAIL, y: 0.33, z: Math.cos(a) * PAD_RAIL }, 8);
      return;
    }
    const g = kit.spec.glowGain;
    const h = base === null ? 0 : pad.pos.y - base;
    b.cyl('satin', '#1c2738', R, R, 0.14, { y: -0.07 }, 64);
    b.cyl('gloss', '#101a28', R - 0.12, R - 0.12, 0.01, { y: 0.002 }, 64);
    b.torus('metal', '#8895a9', R, 0.03, { y: -0.03, rx: Math.PI / 2 }, Math.PI * 2, 64);
    b.add(new THREE.CylinderGeometry(R + 0.012, R + 0.012, 0.03, 64, 1, true), 'glow', accent, { y: -0.1, gain: g * 0.7 });
    if (h > 0.3) {
      b.cyl('satin', '#151f2e', 0.5, 0.72, h - 0.14, { y: -0.14 - (h - 0.14) / 2 }, 32);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        b.box('satin', '#26344a', 0.06, 0.1, R - 0.55, { x: Math.sin(a) * 0.9, y: -0.19, z: Math.cos(a) * 0.9, ry: a });
      }
    }
    // Marks that point out, in the direction of the flight.
    for (let i = 0; i < 3; i++) for (const s of [-1, 1]) b.box('glow', accent, 0.34, 0.004, 0.03, { x: s * 0.13, y: 0.01, z: 0.62 + i * 0.17, ry: s * 0.7, gain: 0.5 + i * 0.25 });
    b.add(rail(PAD_RAIL, 0.035, 0.026), 'metal', '#93a0b4', { y: 0.74 });
    b.add(sector(PAD_RAIL - 0.02, PAD_RAIL + 0.02, Math.PI, 2.44, 40), 'glow', accent, { y: 0.779, gain: 0.8 });
    for (const a of posts) b.cyl('metal', '#93a0b4', 0.016, 0.02, 0.82, { x: Math.sin(a) * PAD_RAIL, y: 0.33, z: Math.cos(a) * PAD_RAIL }, 8);
  });
}

/** A barge of light. The long axis is x and the keel is at y = 0. */
function buildBarge(b: Batch, kit: Kit, accent: string): void {
  const g = kit.spec.glowGain;
  const plan = (k: number, depth: number) => {
    const s = new THREE.Shape();
    s.moveTo(-1.28 * k, 0);
    s.bezierCurveTo(-1.1 * k, 0.5 * k, -0.75 * k, 0.62 * k, -0.2 * k, 0.62 * k);
    s.bezierCurveTo(0.6 * k, 0.62 * k, 1 * k, 0.34 * k, 1.42 * k, 0);
    s.bezierCurveTo(1 * k, -0.34 * k, 0.6 * k, -0.62 * k, -0.2 * k, -0.62 * k);
    s.bezierCurveTo(-0.75 * k, -0.62 * k, -1.1 * k, -0.5 * k, -1.28 * k, 0);
    return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 20 }).rotateX(-Math.PI / 2);
  };
  b.add(plan(0.8, 0.05), 'glow', '#dff6ff', { y: 0.02, gain: 1.15 });
  b.add(plan(0.94, 0.07), 'satin', '#1c2738', { y: 0.07 });
  b.add(plan(1, 0.045), 'glow', accent, { y: 0.14, gain: g * 0.8 });
  b.add(plan(0.985, 0.06), 'gloss', '#223047', { y: 0.185 });
  for (const s of [-1, 1]) {
    b.box('metal', '#93a0b4', 1.35, 0.05, 0.03, { x: -0.1, y: 0.4, z: s * 0.53 }, 0.01);
    for (let i = 0; i < 4; i++) b.box('metal', '#66758c', 0.03, 0.18, 0.03, { x: -0.72 + i * 0.42, y: 0.32, z: s * 0.53 });
    b.box('glass', '#a8e2ff', 0.62, 0.34, 0.02, { x: -0.98, y: 0.42, z: s * 0.3, rz: 0.5, ry: s * 0.2 });
  }
  // Ribs of light over the hold.
  for (const [i, x] of [-0.62, -0.1, 0.42].entries()) b.torus('glow', i === 1 ? '#dff6ff' : accent, 0.56, 0.011, { x, y: 0.26, ry: Math.PI / 2, sy: 1.25, gain: 1.3 }, Math.PI, 32);
  b.cyl('metal', '#93a0b4', 0.012, 0.018, 0.62, { x: 1.02, y: 0.5 }, 8);
  b.ball('glow', '#ffe2b0', 0.05, { x: 1.02, y: 0.84, gain: g }, 12);
}

/** A hot-air balloon of paper and brass, with a wooden cradle for the crates. */
function buildBalloon(b: Batch, accent: string): void {
  b.box('wood', WOOD, 1.36, 0.06, 1.06, { y: 0.07 }, 0.02);
  for (const s of [-1, 1]) {
    b.box('wood', WALNUT, 1.36, 0.05, 0.04, { y: 0.44, z: s * 0.51 }, 0.012);
    b.box('wood', WALNUT, 0.04, 0.05, 1.06, { x: s * 0.66, y: 0.44 }, 0.012);
    b.box('satin', accent, 1.3, 0.2, 0.012, { y: 0.27, z: s * 0.515 });
    for (const t of [-1, 1]) {
      b.cyl('wood', WALNUT, 0.028, 0.028, 0.42, { x: s * 0.65, y: 0.26, z: t * 0.5 }, 8);
      // A rope from each corner up to the ring below the envelope.
      const from = new THREE.Vector3(s * 0.65, 0.46, t * 0.5);
      const to = new THREE.Vector3(s * 0.29, 1.72, t * 0.29);
      const way = to.clone().sub(from);
      const rope = new THREE.CylinderGeometry(0.009, 0.009, way.length(), 5);
      rope.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.clone().normalize()));
      const mid = from.lerp(to, 0.5);
      b.add(rope, 'matte', '#b99a6b', { x: mid.x, y: mid.y, z: mid.z });
    }
  }
  b.torus('metal', BRASS, 0.42, 0.026, { y: 1.72, rx: Math.PI / 2 }, Math.PI * 2, 40);
  b.cyl('metal', BRASS, 0.1, 0.13, 0.16, { y: 1.6 }, 16);
  b.ball('glow', '#ffc46b', 0.085, { y: 1.74, sy: 1.5, gain: 1.5 }, 12);
  const line = [[0.36, 1.84], [0.62, 2.2], [1.02, 2.72], [1.28, 3.26], [1.32, 3.7], [1.14, 4.16], [0.74, 4.5], [0.3, 4.66], [0.02, 4.69]].map(([x, y]) => new THREE.Vector2(x, y));
  const curve = new THREE.SplineCurve(line).getPoints(22);
  const paper = new THREE.Color(accent).lerp(new THREE.Color('#fbf0dc'), 0.28);
  const gores = 14;
  for (let i = 0; i < gores; i++) {
    // Each gore bulges a little, as paper does between two seams.
    b.add(new THREE.LatheGeometry(curve, 3, (i / gores) * Math.PI * 2, (Math.PI * 2) / gores), 'fabric', i % 2 ? paper : '#fdf4e2');
  }
  b.torus('metal', BRASS, 1.325, 0.018, { y: 3.66, rx: Math.PI / 2 }, Math.PI * 2, 64);
  b.torus('metal', BRASS, 0.37, 0.02, { y: 1.85, rx: Math.PI / 2 }, Math.PI * 2, 32);
  b.ball('metal', BRASS, 0.07, { y: 4.72 }, 12);
}

/** One crate. The base is at y = 0. */
function crate(loft: boolean): Batch {
  const b = new Batch();
  if (loft) {
    b.box('wood', '#e6bd88', 0.25, 0.23, 0.25, { y: 0.115 });
    for (const y of [0.02, 0.21]) b.box('wood', '#a8713f', 0.264, 0.035, 0.264, { y });
    for (const x of [-1, 1]) for (const z of [-1, 1]) b.box('wood', '#a8713f', 0.035, 0.23, 0.035, { x: x * 0.116, y: 0.115, z: z * 0.116 });
    return b;
  }
  b.box('satin', '#3d5475', 0.25, 0.23, 0.25, { y: 0.115 }, 0.02);
  b.box('glow', '#ffffff', 0.256, 0.014, 0.256, { y: 0.17, gain: 1 });
  return b;
}

/** Places in the hold, best first: the lower layer fills from the middle. */
const HOLD = Array.from({ length: CRATES }, (_, i) => {
  const [x, z, layer] = [(i % 4) - 1.5, (Math.floor(i / 4) % 3) - 1, Math.floor(i / 12)];
  return { x: x * 0.285, z: z * 0.285, layer, turn: (((i * 7) % 5) - 2) * 0.035 };
}).sort((a, b) => a.layer - b.layer || Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));

type Phase = 'idle' | 'load' | 'ready' | 'rise' | 'settle' | 'pack';

/** One pad with what stands on it. */
interface Bay {
  pad: LaunchPad;
  vessel: THREE.Group;
  /** A ring on the pad that tells the state. */
  ring: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** The column of light below the barge, or the shadow below the balloon. */
  trail: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  phase: Phase;
  age: number;
  task: string | null;
  /** The news came before the loading was done. */
  next: 'rise' | 'settle' | null;
  cargo: number;
  lift: number;
  size: number;
  /** Bursts that this flight already had. */
  bursts: number;
}

type SendKind = keyof typeof SEND_TIME;

/** One small thing on its way out. */
interface Send {
  kind: SendKind;
  body: THREE.Group;
  flag: THREE.Object3D | null;
  curve: THREE.Curve<THREE.Vector3> | null;
  at: THREE.Vector3;
  age: number;
  live: boolean;
}

interface Speck { at: THREE.Vector3; v: THREE.Vector3; spin: number; age: number; life: number }

/** What the launches need from the world. */
export interface LaunchHost {
  characters: Map<string, Character>;
  idle: IdleLife;
  layout: Layout;
  colors: string[];
  /** The monument of the company joins in. */
  celebrate(company: string): void;
  /** No particles at the lowest quality. */
  sparkle(): boolean;
}

export class LaunchDay {
  readonly group = new THREE.Group();
  private bays: Bay[];
  private crates: Prop;
  private sends: Send[] = [];
  private specks: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private dust: Speck[] = [];
  private crowd = new Map<string, { bay: Bay; spot: Spot }>();
  private tints: THREE.Color[];
  private company: Company | null = null;
  private random = rng(4242);
  private calm = false;
  private loft: boolean;
  private test: { bay: Bay; at: number; end: 'rise' | 'settle' } | null = null;

  constructor(private kit: Kit, private host: LaunchHost) {
    const loft = (this.loft = kit.spec.name === 'loft');
    this.bays = host.layout.pads.map((pad) => this.bay(pad, host.colors[pad.index]));
    this.crates = new Prop(kit, crate(loft), Math.max(1, this.bays.length) * CRATES);
    for (const m of this.crates.group.children) m.castShadow = loft;
    this.tints = loft ? ['#ffffff', '#f3dcc0', '#ffeed6'].map((c) => new THREE.Color(c)) : ['#ffffff', '#c9f0ff', '#ffe6bd'].map((c) => new THREE.Color(c));
    this.group.add(this.crates.group);
    for (const kind of Object.keys(SEND_TIME) as SendKind[]) for (let i = 0; i < 2; i++) this.sends.push(this.sendoff(kind));

    this.specks = new THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
      loft ? new THREE.PlaneGeometry(0.09, 0.055) : new THREE.OctahedronGeometry(0.035),
      new THREE.MeshBasicMaterial({ side: loft ? THREE.DoubleSide : THREE.FrontSide }), SPECKS);
    this.specks.setColorAt(0, new THREE.Color());
    this.specks.frustumCulled = false;
    this.specks.layers.set(PROP_LAYER);
    this.specks.count = 0;
    this.specks.visible = false;
    this.group.add(this.specks);
  }

  // ------------------------------------------------------------------ parts
  private bay(pad: LaunchPad, accent: string): Bay {
    const { kit, loft } = this;
    const b = new Batch();
    if (loft) buildBalloon(b, accent);
    else buildBarge(b, kit, accent);
    const vessel = b.build(kit.mats);
    vessel.rotation.y = pad.theta;
    vessel.visible = false;
    const ring = new THREE.Mesh(sector(PAD_RADIUS - 0.22, PAD_RADIUS - 0.13, 0, Math.PI * 2, 64), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
    ring.position.copy(pad.pos).setY(pad.pos.y + 0.014);
    ring.renderOrder = 3;
    const trail = loft
      ? new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(new THREE.PlaneGeometry(2.9, 2.9).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: kit.blob, color: '#4a2b10', transparent: true, opacity: 0, depthWrite: false }))
      : new THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(new THREE.CylinderGeometry(0.62, 1.05, 1, 40, 1, true).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ map: kit.beam, color: kit.glow(accent, 0.55), transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    trail.position.copy(pad.pos).setY(pad.pos.y + 0.02);
    trail.renderOrder = loft ? 2 : 6;
    ring.visible = trail.visible = false;
    this.group.add(vessel, ring, trail);
    return { pad, vessel, ring, trail, phase: 'idle', age: 0, task: null, next: null, cargo: 0, lift: 0, size: 0, bursts: 0 };
  }

  private sendoff(kind: SendKind): Send {
    const { kit, loft } = this;
    const body = new THREE.Group();
    const b = new Batch();
    let flag: THREE.Object3D | null = null;
    if (kind === 'plane') {
      // Four folds of one sheet. The nose is at +z.
      const fold = (x1: number, y1: number, x2: number, y2: number) => {
        const g = new THREE.BufferGeometry();
        const p = [0, y1, 0.42, x1, y1, -0.3, x2, y2, -0.3];
        g.setAttribute('position', new THREE.Float32BufferAttribute([...p, ...p.slice(0, 3), ...p.slice(6), ...p.slice(3, 6)], 3));
        return g;
      };
      const paper = loft ? '#fffaf0' : '#dff2ff';
      for (const s of [-1, 1]) {
        b.add(fold(s * 0.03, 0.04, s * 0.34, 0.07), loft ? 'matte' : 'glow', paper, { gain: loft ? 1 : 0.95 });
        b.add(fold(s * 0.03, 0.04, 0, -0.11), loft ? 'matte' : 'glow', loft ? '#eadfca' : '#8fc4e6', { gain: loft ? 1 : 0.7 });
      }
      body.scale.setScalar(1.5);
    } else if (kind === 'letter') {
      b.box(loft ? 'matte' : 'satin', loft ? '#fffaf0' : '#cfdcf0', 0.52, 0.34, 0.03, {}, 0.008);
      for (const s of [-1, 1]) for (const z of [0.018, -0.018]) b.box('satin', loft ? '#d9c8a8' : '#7f93b2', 0.3, 0.014, 0.006, { x: s * 0.125, y: 0.075, z, rz: s * 0.62 });
      b.cyl(loft ? 'satin' : 'glow', loft ? '#c0392b' : kit.spec.glow.done, 0.05, 0.05, 0.05, { rx: Math.PI / 2, gain: loft ? 1 : 1.5 }, 20);
      body.scale.setScalar(1.35);
    } else {
      b.cyl(loft ? 'wood' : 'metal', loft ? WALNUT : '#93a0b4', 0.025, 0.032, 3.2, { y: 1.6 }, 10);
      b.ball('metal', BRASS, 0.06, { y: 3.24 }, 12);
      b.cyl('metal', loft ? BRASS : '#5c6a80', 0.16, 0.2, 0.05, { y: 0.025 }, 24);
      const cloth = new Batch();
      const shape = new THREE.Shape([[0, 0.3], [1.05, 0.02], [0, -0.3]].map(([x, y]) => new THREE.Vector2(x, y)));
      cloth.add(new THREE.ExtrudeGeometry(shape, { depth: 0.018, bevelEnabled: false }), loft ? 'fabric' : 'glow', kit.accent('ops', 0), { gain: 1.2 });
      cloth.box(loft ? 'fabric' : 'glow', '#ffffff', 0.07, 0.34, 0.026, { x: 0.2, z: 0.009 });
      flag = cloth.build(kit.mats);
      flag.position.y = 2.86;
      body.add(flag);
    }
    body.add(b.build(kit.mats));
    body.visible = false;
    this.group.add(body);
    return { kind, body, flag, curve: null, at: new THREE.Vector3(), age: 0, live: false };
  }

  // ------------------------------------------------------------------ news
  /** Follow a new snapshot. `jump` is a new floor: show what is already on a pad, without the loading. */
  sync(company: Company, moments: Moment[], jump: boolean): void {
    this.company = company;
    const wings = new Map(company.wings.map((w) => [w.name, w]));
    for (const m of moments) {
      if (m.kind !== 'greenlit' && m.kind !== 'shipped' && m.kind !== 'release-failed') continue;
      const wing = wings.get(m.project);
      const bay = wing && this.bayOf(wing.company);
      if (!wing || !bay) continue;
      if (m.kind === 'greenlit') this.load(bay, m.taskId, cargoOf(company, m.taskId));
      else if (this.isRelease(company, wing, bay, m)) this.end(bay, m.taskId, m.kind === 'shipped' ? 'rise' : 'settle');
      else if (m.kind === 'shipped') this.send(wing);
    }
    // The snapshot has the last word: after a reload, a theme change or a cancelled release.
    for (const bay of this.bays) {
      const flying = company.wings.filter((w) => w.company === bay.pad.company)
        .flatMap((w) => { const on = flightStates(w); return allTasks(w.project).filter((t) => on.has(t.status)); });
      if (bay.phase === 'idle' && flying[0]) this.load(bay, flying[0].id, cargoOf(company, flying[0].id), jump);
      const waits = bay.phase === 'load' || bay.phase === 'ready';
      if (waits && !bay.next && bay.task && !flying.some((t) => t.id === bay.task)) this.enter(bay, 'pack');
    }
  }

  private bayOf(company: string): Bay | undefined {
    return this.bays.find((b) => b.pad.company === company);
  }

  private isRelease(c: Company, wing: Wing, bay: Bay, m: TransitionMoment): boolean {
    return m.kind === 'release-failed' || bay.task === m.taskId || m.verb === 'shipped' || wing.kind === 'coding'
      || !!c.snapshot.links?.some(([parent, , rel]) => parent === m.taskId && rel === 'encompasses');
  }

  private enter(bay: Bay, phase: Phase): void {
    bay.phase = phase;
    bay.age = 0;
  }

  private load(bay: Bay, task: string | null, cargo: number, jump = false): void {
    Object.assign(bay, { task, cargo, next: null, lift: 0, bursts: 0 });
    this.enter(bay, jump || this.calm ? 'ready' : 'load');
    if (!jump) this.gather(bay);
  }

  private end(bay: Bay, task: string, next: 'rise' | 'settle'): void {
    // Two releases of one company: the pad shows the one that it holds.
    if (bay.task && bay.task !== task && bay.phase !== 'idle') return;
    if (bay.phase === 'idle' || bay.phase === 'pack') this.load(bay, task, this.company ? cargoOf(this.company, task) : FALLBACK);
    bay.next = next;
  }

  /** For the debug console: one whole launch. `failed` brings the vessel back to the pad. Returns the name of the company. */
  testLaunch(company?: string, outcome: 'shipped' | 'failed' = 'shipped', cargo = 9): string | null {
    const bay = company ? this.bays.find((b) => b.pad.company.toLowerCase().startsWith(company.toLowerCase())) : this.bays[0];
    if (!bay) return null;
    this.load(bay, null, clamp(Math.round(cargo), 1, CRATES));
    this.test = { bay, at: this.calm ? 1 : 10, end: outcome === 'failed' ? 'settle' : 'rise' };
    return bay.pad.company;
  }

  // ------------------------------------------------------------------ spectators
  /** People without work walk to the rail. Nobody walks when the visitor asked for less motion. */
  private gather(bay: Bay): void {
    if (this.calm || !this.company) return;
    const mine = new Set(this.company.wings.filter((w) => w.company === bay.pad.company).map((w) => w.name));
    const taken = new Set([...this.crowd.values()].map((x) => x.spot));
    const free = bay.pad.rail.filter((s) => !taken.has(s));
    const near = [...this.host.characters].filter(([key, c]) => mine.has(c.agent.project) && resting(c.agent) && !c.errands && !this.crowd.has(key))
      .sort(([, a], [, b]) => a.group.position.distanceToSquared(bay.pad.pos) - b.group.position.distanceToSquared(bay.pad.pos));
    // The middle of the rail fills first.
    free.sort((a, b) => a.pos.distanceToSquared(bay.pad.rail[2].pos) - b.pos.distanceToSquared(bay.pad.rail[2].pos));
    for (const [key, c] of near.slice(0, Math.min(CROWD, free.length))) {
      const spot = free.shift()!;
      this.host.idle.release(key);
      this.crowd.set(key, { bay, spot });
      c.go(spot, 'rail');
    }
  }

  private dismiss(bay: Bay): void {
    for (const [key, x] of this.crowd) {
      if (x.bay !== bay) continue;
      this.crowd.delete(key);
      const c = this.host.characters.get(key);
      // The idle routine starts at the desk.
      if (c && resting(c.agent)) c.go(...this.host.idle.place(c.agent, bay.pad.company, false));
    }
  }

  /** Where a spectator stands. Null for everybody else, and from the moment that work arrives. */
  place(a: Agent): [Spot, Mode] | null {
    const x = this.crowd.get(a.key);
    if (!x) return null;
    if (resting(a) && !this.calm) return [x.spot, this.mood(x.bay)];
    this.crowd.delete(a.key);
    return null;
  }

  /** Something else calls this spectator. */
  leave(key: string): void {
    this.crowd.delete(key);
  }

  private mood(bay: Bay): Mode {
    const fresh = bay.phase === 'load' || (bay.phase === 'ready' && bay.age < CHEER_TIME);
    return fresh || bay.phase === 'rise' ? 'cheer' : 'rail';
  }

  // ------------------------------------------------------------------ send-offs
  private send(wing: Wing): void {
    const view = this.host.layout.wings.find((w) => w.name === wing.name);
    const kind: SendKind = wing.kind === 'support' ? 'letter' : wing.kind === 'ops' ? 'pennant' : 'plane';
    const pool = this.sends.filter((s) => s.kind === kind);
    const s = pool.find((x) => !x.live) ?? pool.sort((a, b) => b.age - a.age)[0];
    if (!view || !s) return;
    Object.assign(s, { age: 0, live: true, ...this.course(kind, view) });
    s.body.position.copy(s.at);
    s.body.rotation.set(0, view.theta, 0);
  }

  private course(kind: SendKind, w: WingLayout): { at: THREE.Vector3; curve: THREE.Curve<THREE.Vector3> | null } {
    const out = (r: number, y: number, da = 0) => polar(w.theta + da, r, y).add(w.origin);
    if (kind === 'pennant') return { at: out(w.inner + 2.5, w.platform), curve: null };
    const mid = (w.inner + w.outer) / 2;
    const at = out(mid, 2.1);
    if (kind === 'letter') return { at, curve: new THREE.QuadraticBezierCurve3(at.clone(), out(w.outer + 1, 8.5, 0.04), out(w.outer + 9, 1.6, 0.1)) };
    // Up over the plaza, one wide turn, and away over the wall.
    return { at, curve: new THREE.CatmullRomCurve3([at.clone(), out(w.inner - 1, 3.6, -0.1), out(w.inner + 1, 5.2, -0.5), out(w.outer, 6.2, -0.34), out(w.outer + 8, 8.4, 0.1), out(w.outer + 17, 11.5, 0.3)]) };
  }

  // ------------------------------------------------------------------ frame
  tick(dt: number, time: number, calm: boolean): void {
    this.calm = calm;
    if (this.test && (this.test.at -= dt) <= 0) {
      if (this.test.bay.phase === 'load' || this.test.bay.phase === 'ready') this.test.bay.next = this.test.end;
      this.test = null;
    }
    let shown = 0;
    for (const bay of this.bays) if (bay.phase !== 'idle') shown = this.tickBay(bay, dt, time, shown);
    if (shown || this.crates.group.visible) this.crates.commit(shown);
    this.crates.group.visible = shown > 0;
    for (const [key, { bay, spot }] of this.crowd) this.host.characters.get(key)?.go(spot, this.mood(bay));
    for (const s of this.sends) if (s.live || s.body.visible) this.tickSend(s, dt, time);
    this.tickSpecks(dt);
  }

  private tickBay(bay: Bay, dt: number, time: number, shown: number): number {
    const { calm, loft, kit } = this;
    const { glow } = kit.spec;
    const { pad } = bay;
    bay.age += dt;
    const loaded = bay.cargo * DROP_GAP + DROP_TIME + 0.7;
    if (bay.phase === 'load' && bay.age > loaded) this.enter(bay, 'ready');
    if (bay.phase === 'ready' && bay.next) {
      this.enter(bay, bay.next);
      if (bay.next === 'rise') this.takeoff(bay);
      bay.next = null;
    }
    if (bay.phase === 'ready' && bay.age > WATCH_TIME) this.dismiss(bay);

    const { age } = bay;
    let tone = glow.attention;
    let power = 0.55 + Math.sin(time * 2.2) * 0.2;
    bay.lift = 0;
    if (bay.phase === 'load') bay.size = calm ? 1 : outBack(clamp(age / 0.7, 0, 1));
    else if (bay.phase === 'ready') {
      bay.size = 1;
      bay.lift = calm || loft ? 0 : 0.05 + Math.sin(time * 1.1) * 0.03;
    } else if (bay.phase === 'rise') {
      tone = glow.done;
      const u = age / (calm ? STILL_TIME : RISE_TIME);
      if (!calm) {
        bay.lift = RISE * u * u * (0.45 + 0.55 * u);
        // Far up it is a small point, and then it is gone. A cut would look like an error.
        bay.size = 1 - smoothstep(u, 0.72, 1);
        if (bay.bursts === 1 && bay.lift > 5) this.burst(bay, 110, bay.lift + (loft ? 3 : 0.5), 2.6);
      }
      power = (1 - u) * 0.9;
      if (u >= 1) this.clear(bay);
    } else if (bay.phase === 'settle') {
      tone = glow.danger;
      const u = age / (calm ? STILL_TIME : SETTLE_TIME);
      // It leaves the pad, hangs for a moment, and comes back down slowly.
      if (!calm) bay.lift = 1.5 * smoothstep(u, 0, 0.2) * (1 - smoothstep(u, 0.3, 0.78)) + (u < 0.5 ? Math.sin(time * 9) * 0.02 : 0);
      power = 0.8;
      if (u >= 1) { this.dismiss(bay); this.enter(bay, 'pack'); }
    } else if (bay.phase === 'pack') {
      const u = calm ? 1 : age / PACK_TIME;
      bay.size = Math.max(0, 1 - u);
      power = bay.size * 0.5;
      if (u >= 1) this.clear(bay);
    }

    const on = bay.phase !== 'idle';
    const size = Math.max(0.001, bay.size);
    bay.vessel.visible = on && bay.size > 0.01;
    bay.vessel.scale.setScalar(size);
    const sway = calm ? 0 : Math.sin(time * 0.8 + pad.theta) * (loft ? 0.018 : 0.012) * Math.min(1, bay.lift);
    bay.vessel.rotation.set(sway, pad.theta + bay.lift * (loft ? 0.05 : 0), sway * 0.7);
    bay.vessel.position.copy(pad.pos).addScaledVector(polar(pad.theta, 1), bay.lift * (loft ? 0.1 : 0.03));
    bay.vessel.position.y += bay.lift + 0.012;
    bay.ring.visible = on;
    bay.ring.material.color.copy(kit.glow(tone, 0.9));
    bay.ring.material.opacity = Math.max(0, power);
    this.tickTrail(bay, on);
    return on && bay.vessel.visible ? this.placeCrates(bay, shown) : shown;
  }

  private tickTrail(bay: Bay, on: boolean): void {
    const { trail, lift, size } = bay;
    if (this.loft) {
      // The shadow gets wide and pale as the balloon climbs.
      trail.material.opacity = on ? 0.42 * size * Math.exp(-lift * 0.22) : 0;
      trail.scale.setScalar(1 + lift * 0.09);
    } else {
      trail.material.opacity = on && lift > 0.12 ? Math.min(0.5, lift * 0.35) * Math.min(1, size * 1.6) * (1 - lift / (RISE * 1.25)) : 0;
      trail.scale.set(1, Math.max(0.01, lift), 1);
    }
    trail.visible = trail.material.opacity > 0.01;
  }

  private placeCrates(bay: Bay, shown: number): number {
    const { vessel } = bay;
    vessel.updateMatrix();
    const floor = this.loft ? 0.1 : 0.245;
    const m = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    for (let i = 0; i < bay.cargo; i++) {
      const u = bay.phase === 'load' ? (bay.age - 0.5 - i * DROP_GAP) / DROP_TIME : 1;
      if (u <= 0) continue;
      const fall = (1 - Math.min(1, u)) ** 2;
      const { x, z, layer, turn } = HOLD[i];
      local.makeRotationY(turn + fall * 0.9).setPosition(x, floor + layer * 0.235 + fall * 2.6, z);
      if (u < 0.25) local.scale(new THREE.Vector3().setScalar(u * 4));
      this.crates.set(shown++, m.multiplyMatrices(vessel.matrix, local), this.tints[i % this.tints.length]);
    }
    return shown;
  }

  private takeoff(bay: Bay): void {
    this.host.celebrate(bay.pad.company);
    if (this.calm) return;
    this.gather(bay);
    this.burst(bay, 70, 0.3, 1.5);
    // Whoever rests somewhere else on the deck cheers on the spot.
    const mine = new Set(this.company?.wings.filter((w) => w.company === bay.pad.company).map((w) => w.name));
    for (const [key, c] of this.host.characters) if (mine.has(c.agent.project) && resting(c.agent) && !this.crowd.has(key)) c.react('ok');
  }

  private clear(bay: Bay): void {
    this.dismiss(bay);
    Object.assign(bay, { task: null, next: null, cargo: 0, lift: 0, size: 0 });
    this.enter(bay, 'idle');
    bay.vessel.visible = bay.ring.visible = bay.trail.visible = false;
  }

  private tickSend(s: Send, dt: number, time: number): void {
    const { calm } = this;
    s.age += dt;
    const u = s.age / (calm ? STILL_TIME : SEND_TIME[s.kind]);
    s.live = u < 1;
    s.body.visible = s.live;
    if (!s.live) return;
    const size = s.kind === 'plane' ? 1.5 : s.kind === 'letter' ? 1.35 : 1;
    if (calm) {
      s.body.position.copy(s.at);
      s.body.scale.setScalar(size);
      return;
    }
    if (!s.curve) {
      // The pole goes up, the cloth unrolls and waves, and both go away again.
      const up = Math.min(1, outBack(Math.min(1, u * 6))) * (1 - smoothstep(u, 0.88, 1));
      s.body.scale.set(1, Math.max(0.001, up), 1);
      s.flag!.scale.x = Math.max(0.001, smoothstep(u, 0.12, 0.3));
      s.flag!.rotation.y = Math.sin(time * 3.4) * 0.3;
      return;
    }
    const k = s.kind === 'plane' ? u * (0.75 + 0.25 * u) : u;
    s.curve.getPoint(k, s.body.position);
    const ahead = s.curve.getTangent(k).add(s.body.position);
    s.body.lookAt(ahead);
    if (s.kind === 'plane') s.body.rotateZ(Math.sin(u * 9) * 0.35);
    else s.body.rotateX(u * Math.PI * 2);
    s.body.scale.setScalar(size * Math.min(1, u * 10) * (1 - smoothstep(u, 0.82, 1)) + 0.001);
  }

  // ------------------------------------------------------------------ specks
  private burst(bay: Bay, n: number, height: number, force: number): void {
    bay.bursts++;
    if (!this.host.sparkle()) return;
    const r = this.random;
    const { glow } = this.kit.spec;
    const accent = this.host.colors[bay.pad.index];
    const colors = this.loft ? [accent, '#f2c14e', '#fff6e6', '#d97b56'].map((c) => new THREE.Color(c)) : [accent, glow.attention, '#dff6ff'].map((c) => this.kit.glow(c, 0.7));
    for (let i = 0; i < n && this.dust.length < SPECKS; i++) {
      const a = r() * Math.PI * 2;
      const out = (0.4 + r()) * force;
      // The color goes with the slot, and a slot keeps its color until the next burst.
      this.specks.setColorAt(this.dust.length, colors[Math.floor(r() * colors.length)]);
      this.dust.push({
        at: bay.pad.pos.clone().add(new THREE.Vector3(Math.sin(a) * 0.5, height, Math.cos(a) * 0.5)),
        v: new THREE.Vector3(Math.sin(a) * out, 0.6 + r() * force, Math.cos(a) * out), spin: r() * 6, age: 0, life: 1.8 + r() * 2.2,
      });
    }
    this.specks.instanceColor!.needsUpdate = true;
  }

  private tickSpecks(dt: number): void {
    if (!this.dust.length) { this.specks.visible = false; return; }
    if (this.calm || !this.host.sparkle()) this.dust = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const drag = Math.exp(-dt * 1.5);
    let live = false;
    this.dust.forEach((d, i) => {
      d.age += dt;
      d.v.multiplyScalar(drag);
      d.v.y -= dt * (this.loft ? 0.9 : 0.5);
      d.at.addScaledVector(d.v, dt);
      const left = 1 - d.age / d.life;
      live ||= left > 0;
      this.specks.setMatrixAt(i, m.compose(d.at, q.setFromEuler(e.set(d.age * 4 + d.spin, d.spin, d.age * 2.6)), s.setScalar(Math.max(0, Math.min(1, left * 3)))));
    });
    // All slots go at once, so that no speck takes the color of another one.
    if (!live) this.dust = [];
    this.specks.count = this.dust.length;
    this.specks.visible = live;
    this.specks.instanceMatrix.needsUpdate = true;
  }
}

/** Somebody who is free to watch. */
const resting = (a: Agent) => a.status === 'idle' || a.status === 'cooling';
