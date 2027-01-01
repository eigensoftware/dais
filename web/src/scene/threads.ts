import * as THREE from 'three';
import { allTasks, byPriority, dispatchRole, type Company, type Wing } from '../model/company';
import { hash } from '../model/format';
import type { TaskItem } from '../types';
import { Batch } from './batch';
import { DESK_HEIGHT, PROP_LAYER } from './furniture';
import type { Kit } from './kit';
import { toWorld, type Spot } from './layout';

/** A thread from the desk of a blocked task to the desk that holds it up. */

const MAX = 24;
const SEGMENTS = 22;
const SIDES = 5;
const RING = SIDES + 1;
const VERTS = (SEGMENTS + 1) * RING;
const RADIUS = { obsidian: 0.017, loft: 0.016 };
/** Seconds to appear, to fade when the camera leaves, and to fall when the task is free again. */
const SHOW_TIME = 0.5;
const HIDE_TIME = 0.35;
const FREE_TIME = 1.5;
/** How high the head of a pin stands over the desk. */
const PIN = 0.34;

/** One task waits for another one. */
export interface Tie {
  id: string;
  task: string;
  blocker: string;
  /** Companies at the two ends. */
  companies: [string, string];
}

/** The role that holds a task, and its seat when the role has more than one run. */
export interface Desk { key: string; seat: number }

interface Place { task: TaskItem; wing: Wing }

const isClosed = ({ task, wing }: Place) => !!wing.project.machine?.states?.[task.status]?.terminal || /^(done|cancelled)$/.test(task.status);

/** A parent with open children is not always stuck. It waits only in a state that the `unblocked` guard ends. */
const isWaiting = ({ task, wing }: Place) => task.status === 'blocked'
  || !!wing.project.machine?.edges?.some((e) => e.from === task.status && e.guards?.includes('unblocked'));

const placesOf = (c: Company) => new Map(c.wings.flatMap((wing) => allTasks(wing.project).map((task): [string, Place] => [task.id, { task, wing }])));

/** All ties between open tasks, with the most urgent task first. */
export function tiesOf(c: Company, places = placesOf(c)): Tie[] {
  const out = new Map<string, Tie & { first: TaskItem }>();
  const add = (task: string, blocker: string, sure: boolean) => {
    const [a, b] = [places.get(task), places.get(blocker)];
    const id = `${task}>${blocker}`;
    if (!a || !b || task === blocker || out.has(id) || isClosed(a) || isClosed(b) || !(sure || isWaiting(a))) return;
    out.set(id, { id, task, blocker, companies: [a.wing.company, b.wing.company], first: a.task });
  };
  for (const { task } of places.values()) if (task.blocked_on && task.blocked !== false) add(task.id, task.blocked_on, true);
  // The child of this link is the fix, and the parent waits for it.
  for (const [parent, child, rel] of c.snapshot.links ?? []) if (rel === 'blocks_parent') add(parent, child, false);
  return [...out.values()].sort((a, b) => byPriority(a.first, b.first));
}

/** Everything that hangs together with one task. */
export function chainOf(ties: Tie[], task: string): Set<string> {
  const tasks = new Set([task]);
  const chain = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const t of ties) {
      if (chain.has(t.id) || (!tasks.has(t.task) && !tasks.has(t.blocker))) continue;
      tasks.add(t.task).add(t.blocker);
      chain.add(t.id);
      grew = true;
    }
  }
  return chain;
}

/** Whose desk a task lies on: the run that has it, the role that takes it next, or the role that put it where it is. */
function deskOf({ task, wing }: Place): Desk | null {
  for (const a of wing.agents) {
    const seat = (a.runsLive ?? []).findIndex((r) => r.task_id === task.id);
    if (seat >= 0) return { key: a.key, seat };
  }
  const m = wing.project.machine;
  const named = (role?: string | null) => wing.agents.find((a) => a.role === role);
  const a = named(dispatchRole(m, task.status)) ?? named(m?.edges?.find((e) => e.to === task.status && named(e.by))?.by) ?? wing.agents[0];
  return a ? { key: a.key, seat: 0 } : null;
}

interface Thread {
  tie: Tie;
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Where the two ends go when a task moves to another desk. */
  goal: [THREE.Vector3, THREE.Vector3];
  on: number;
  state: 'on' | 'hide' | 'free';
  /** 1 in the chain of the open task, and lower for the rest. */
  weight: number;
}

/** All threads are one mesh. The light theme has a second one for the pins. */
export class Threads {
  readonly group = new THREE.Group();
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private pins: THREE.InstancedMesh | null = null;
  private live: Thread[] = [];
  private ties: Tie[] = [];
  private places = new Map<string, Place>();
  private focus = '';
  private companies = new Set<string>();
  private selected: string | null = null;
  private dirty = false;
  private loft: boolean;

  /** `spotOf` finds the seat of a desk on the floor. */
  constructor(kit: Kit, private spotOf: (d: Desk) => Spot | null) {
    const loft = (this.loft = kit.spec.name === 'loft');
    const geo = new THREE.BufferGeometry();
    const buffer = (size: number) => new THREE.BufferAttribute(new Float32Array(MAX * VERTS * size), size).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', buffer(3));
    geo.setAttribute('normal', buffer(3));
    geo.setAttribute('info', buffer(4));
    const index: number[] = [];
    for (let t = 0; t < MAX; t++) for (let i = 0; i < SEGMENTS; i++) for (let k = 0; k < SIDES; k++) {
      const a = t * VERTS + i * RING + k;
      index.push(a, a + RING, a + 1, a + 1, a + RING, a + RING + 1);
    }
    geo.setIndex(index);
    geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
      defines: loft ? { LOFT: '' } : {},
      uniforms: { time: { value: 0 }, color: { value: loft ? new THREE.Color('#b92f27') : kit.glow(kit.spec.glow.attention, 0.8) }, calm: { value: 0 } },
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
    }));
    // Neither the mirror nor the shadow map draws them.
    this.mesh.layers.set(PROP_LAYER);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    this.group.add(this.mesh);
    if (loft) {
      const pin = new Batch().cyl('satin', '#c9ced6', 0.006, 0.003, PIN, { y: -PIN / 2 }, 6).ball('satin', '#c0392b', 0.036, { y: 0.01 }, 12);
      this.pins = new THREE.InstancedMesh([...pin.geometries().values()][0], kit.mats.satin, MAX * 2);
      this.pins.layers.set(PROP_LAYER);
      this.pins.frustumCulled = false;
      this.pins.visible = false;
      this.group.add(this.pins);
    }
  }

  update(c: Company): void {
    this.places = placesOf(c);
    this.ties = tiesOf(c, this.places);
    this.choose();
  }

  /** Companies near the camera, and the open task. Its chain shows from any distance. */
  aim(companies: Set<string>, task: string | null): void {
    const key = `${[...companies].join('|')}#${task ?? ''}`;
    if (key === this.focus) return;
    this.focus = key;
    this.companies = new Set(companies);
    this.selected = task;
    this.choose();
  }

  private choose(): void {
    const chain = this.selected ? chainOf(this.ties, this.selected) : new Set<string>();
    const wanted = this.ties.filter((t) => chain.has(t.id) || t.companies.some((x) => this.companies.has(x)))
      .sort((a, b) => Number(chain.has(b.id)) - Number(chain.has(a.id))).slice(0, MAX);
    const open = new Set(this.ties.map((t) => t.id));
    const keep = new Set(wanted.map((t) => t.id));
    for (const x of this.live) if (x.state !== 'free' && !keep.has(x.tie.id)) x.state = open.has(x.tie.id) ? 'hide' : 'free';
    for (const tie of wanted) {
      const ends = this.ends(tie);
      if (!ends) continue;
      let x = this.live.find((l) => l.tie.id === tie.id && l.state !== 'free');
      if (!x) this.live.push((x = { tie, from: ends[0].clone(), to: ends[1].clone(), goal: ends, on: 0, state: 'on', weight: 1 }));
      x.state = 'on';
      x.goal = ends;
      x.weight = !chain.size ? 0.62 : chain.has(tie.id) ? 1 : 0.2;
    }
    // New threads take the place of the ones that already go.
    while (this.live.length > MAX) this.live.splice(Math.max(0, this.live.findIndex((x) => x.state !== 'on')), 1);
    this.dirty = true;
  }

  private ends(t: Tie): [THREE.Vector3, THREE.Vector3] | null {
    const at = (id: string, side: number): THREE.Vector3 | null => {
      const desk = deskOf(this.places.get(id)!);
      const spot = desk && this.spotOf(desk);
      if (!spot) return null;
      // The blocked task ends at the in-tray and the blocker at the other side, so a desk can hold both. Neighbours keep a small distance.
      const wide = desk.seat ? 0.36 : 0.66;
      const x = side * (wide - (hash(id) % 5) * 0.05);
      return toWorld(spot.yaw, x, desk.seat ? 0.72 : 0.84 + (hash(id) % 3) * 0.06, DESK_HEIGHT + (this.loft ? PIN : 0.1)).add(spot.pos);
    };
    const [a, b] = [at(t.task, 1), at(t.blocker, -1)];
    return a && b && [a, b];
  }

  tick(dt: number, time: number, calm: boolean): void {
    const { uniforms } = this.mesh.material;
    uniforms.time.value = calm ? 0 : time;
    uniforms.calm.value = calm ? 1 : 0;
    for (const x of this.live) {
      const goal = x.state === 'on' ? 1 : 0;
      const speed = x.state === 'on' ? SHOW_TIME : x.state === 'free' ? FREE_TIME : HIDE_TIME;
      if (x.on !== goal) {
        x.on = calm ? goal : THREE.MathUtils.clamp(x.on + Math.sign(goal - x.on) * (dt / speed), 0, 1);
        this.dirty = true;
      }
      [x.from, x.to].forEach((p, i) => {
        if (p.distanceToSquared(x.goal[i]) < 1e-6) return;
        p.lerp(x.goal[i], calm ? 1 : Math.min(1, dt * 5));
        this.dirty = true;
      });
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.live = this.live.filter((x) => x.on > 0 || x.state === 'on');
    this.draw();
  }

  /** Write the tubes again. This runs only while something changes, and the light along them moves in the shader. */
  private draw(): void {
    const { geometry: geo } = this.mesh;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const nor = geo.attributes.normal as THREE.BufferAttribute;
    const info = geo.attributes.info as THREE.BufferAttribute;
    const r0 = RADIUS[this.loft ? 'loft' : 'obsidian'];
    const up = new THREE.Vector3(0, 1, 0);
    const [p, q, dir, side, out, n] = Array.from({ length: 6 }, () => new THREE.Vector3());
    const m = new THREE.Matrix4();
    let v = 0;
    let pins = 0;
    for (const x of this.live) {
      const length = x.from.distanceTo(x.to);
      // A free thread loses its tension: the filament sinks, and the yarn hangs deeper.
      const slack = x.state === 'free' ? 1 - x.on : 0;
      const rise = this.loft ? -(Math.min(0.42, 0.07 + length * 0.045) * (1 + slack * 1.6)) : THREE.MathUtils.lerp(0.28 + length * 0.1, -0.5, slack * slack);
      const at = (u: number, to: THREE.Vector3) => { to.lerpVectors(x.from, x.to, u).y += rise * 4 * u * (1 - u); return to; };
      const radius = r0 * (x.weight === 1 ? 1.5 : 1);
      for (let i = 0; i <= SEGMENTS; i++) {
        const u = i / SEGMENTS;
        at(u, p);
        dir.copy(at(Math.min(1, u + 0.01), q)).sub(at(Math.max(0, u - 0.01), side)).normalize();
        side.crossVectors(dir, up).normalize();
        out.crossVectors(side, dir);
        for (let k = 0; k < RING; k++, v++) {
          const a = (k / SIDES) * Math.PI * 2;
          n.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(out, Math.sin(a));
          pos.setXYZ(v, p.x + n.x * radius, p.y + n.y * radius, p.z + n.z * radius);
          nor.setXYZ(v, n.x, n.y, n.z);
          info.setXYZW(v, u * length, length, x.on * x.weight, k / SIDES);
        }
      }
      if (this.pins) for (const end of [x.from, x.to]) this.pins.setMatrixAt(pins++, m.makeScale(x.on, x.on, x.on).setPosition(end));
    }
    for (const a of [pos, nor, info]) a.needsUpdate = true;
    geo.setDrawRange(0, this.live.length * SEGMENTS * SIDES * 6);
    this.mesh.visible = this.live.length > 0;
    if (this.pins) {
      this.pins.count = pins;
      this.pins.visible = pins > 0;
      this.pins.instanceMatrix.needsUpdate = true;
    }
  }
}

const VERTEX = /* glsl */ `
  attribute vec4 info;
  varying vec4 way;
  varying vec3 face;
  void main() {
    way = info;
    face = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

/** `way`: distance from the blocked task, whole length, strength, and the angle round the thread. */
const FRAGMENT = /* glsl */ `
  uniform float time, calm;
  uniform vec3 color;
  varying vec4 way;
  varying vec3 face;
  void main() {
    #ifdef LOFT
      float twist = 0.84 + 0.16 * sin(way.x * 85.0 + way.w * 6.2832);
      float light = 0.62 + 0.38 * clamp(normalize(face).y * 0.5 + 0.5, 0.0, 1.0);
      gl_FragColor = vec4(color * twist * light, min(1.0, way.z * 1.5));
    #else
      // A spark runs to the blocker and pulls a tail. Without motion, the thread is brighter at that end.
      float run = fract(way.x * 0.28 - time * 0.42);
      float glow = mix(0.34 + 1.5 * pow(run, 7.0), 0.3 + 0.9 * way.x / max(way.y, 0.01), calm);
      float ends = smoothstep(0.0, 0.25, way.x) * smoothstep(0.0, 0.12, way.y - way.x);
      gl_FragColor = vec4(color * glow, way.z * (0.35 + 0.65 * ends));
    #endif
  }`;
