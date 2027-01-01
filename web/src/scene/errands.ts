import * as THREE from 'three';
import { edgeOf, isCalled, MAX_TAGS, returnsTo, sendsBack, tagsOf, type Company, type Wing } from '../model/company';
import type { Moment } from '../model/moments';
import type { Character, Mode } from './character';
import { TaggedFolder } from './folder';
import { DESK_HEIGHT, PROP_LAYER } from './furniture';
import type { Kit } from './kit';
import { toWorld, type Spot, type StationLayout } from './layout';

/**
 * Work that comes back. The person who sent it back carries a red-tagged folder to the one who did the work, lays it
 * on the desk and goes home. Real work always wins: then the folder flies the rest of the way as a red packet.
 * At the bounce limit the founder decides, and the envoy at the dais holds the folder. See `escalationTags`.
 */

/** Folders on their way at the same time on one company deck. */
const PER_DECK = 2;
/** Seconds at the desk of the colleague. */
const DELIVER_TIME = 1.7;
/** Seconds that a folder waits for the end of the run that sent the work back. After that it is old news. */
const PATIENCE = 120;
/** Seconds from the hand to the desk, on the desk, and to go away. */
const LAND_TIME = 0.35;
const REST_TIME = 6;
const FADE_TIME = 0.4;
/** Seconds of a still picture, for people who asked for less motion. */
const STILL_TIME = 3.5;
/** Seconds at the dais, for the debug console only. */
const TEST_STAY = 9;

/** The red light on the floor behind a folder. */
const MARKS = 96;
const MARK_GAP = 0.24;
const MARK_TIME = 1.7;

export interface ErrandHost {
  characters: Map<string, Character>;
  stations: Map<string, StationLayout>;
  /** Where somebody without work goes now. */
  home(c: Character): [Spot, Mode];
  /** End an idle routine, or the visit to a launch. */
  release(key: string): void;
  /** A free place at the dais for somebody from this department. */
  daisSpot(project: string): Spot;
  /** A red orb from one agent to another one, or to `dais`. */
  packet(from: string, to: string): void;
}

/** One piece of work on its way back, between two agent keys. */
interface Return { from: string; to: string; tags: number; task: string | null }

/** A folder that lies on a desk. */
interface Laid {
  folder: TaggedFolder;
  from: { at: THREE.Vector3; turn: THREE.Quaternion } | null;
  at: THREE.Vector3;
  turn: THREE.Quaternion;
  age: number;
}

export class Errands {
  readonly group = new THREE.Group();
  private company: Company | null = null;
  /** Folders that wait for the end of a run. */
  private waiting: (Return & { run: number | null; since: number })[] = [];
  /** One per desk, and one for the dais. They stay in the stage, so each one is built once. */
  private laid = new Map<string, Laid>();
  private trail: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private marks: { at: THREE.Vector3; age: number }[] = [];
  private lastMark = new WeakMap<Character, THREE.Vector3>();
  private red: THREE.Color;
  private time = 0;
  private calm = false;

  constructor(private kit: Kit, private host: ErrandHost) {
    this.red = kit.glow(kit.spec.glow.danger, 0.3);
    if (kit.spec.name === 'loft') return;
    this.trail = new THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>(
      new THREE.PlaneGeometry(0.62, 0.62).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: kit.halo, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), MARKS);
    this.trail.setColorAt(0, new THREE.Color());
    this.trail.layers.set(PROP_LAYER);
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 2;
    this.trail.count = 0;
    this.trail.visible = false;
    this.group.add(this.trail);
  }

  // ------------------------------------------------------------------ news
  /** Follow a new snapshot, after everybody has the new state. Returns the tasks that need no other packet. */
  sync(company: Company, moments: Moment[], calm: boolean): Set<string> {
    this.company = company;
    this.calm = calm;
    const told = new Set<string>();
    const held = this.waiting;
    this.waiting = [];
    for (const w of held) {
      const runs = company.agents.get(w.from)?.runsLive ?? [];
      if (!runs.some((r) => r.run_id === w.run)) this.bring(w);
      else if (this.time - w.since < PATIENCE) this.waiting.push(w);
      else this.host.packet(w.from, w.to);
    }
    for (const m of moments) {
      if ((m.kind !== 'bounced' && m.kind !== 'escalated') || !m.agent) continue;
      const wing = company.wings.find((w) => w.name === m.project);
      const edge = wing && edgeOf(wing.project.machine, m);
      if (!wing || !edge) continue;
      if (m.kind === 'bounced') {
        const role = returnsTo(wing.project.machine, edge);
        if (!role) continue;
        told.add(m.taskId);
        this.bring({ from: m.agent, to: `${m.project}/${role}`, tags: tagsOf(m.task), task: m.taskId });
      } else if (edge.bounce?.to === m.to && edge.to !== m.to) {
        told.add(m.taskId);
        // The envoy walks as soon as the run ends. When everybody is busy, nobody walks.
        const open = wing.agents.some((a) => a.runsLive?.some((r) => r.task_id === m.taskId));
        const envoy = wing.agents.some((a) => a.status === 'gate' && a.gateTasks.some((t) => t.id === m.taskId));
        if (!open && !envoy) this.host.packet(m.agent, 'dais');
      }
    }
    return told;
  }

  private bring(r: Return): void {
    const { host } = this;
    const c = host.characters.get(r.from);
    const desk = host.stations.get(r.to);
    if (!c || !desk) return host.packet(r.from, r.to);
    if (this.calm) return this.flash(desk, r.tags);
    if (isCalled(c.agent)) {
      // An agent sends the work back first and ends the run later. Any other run is new work.
      const run = c.agent.runsLive?.find((x) => r.task && x.task_id === r.task);
      if (run) this.waiting.push({ ...r, run: run.run_id, since: this.time });
      else host.packet(r.from, r.to);
      return;
    }
    if (this.load(c) >= PER_DECK) return host.packet(r.from, r.to);
    host.release(r.from);
    c.send({
      to: desk.visit, tags: r.tags, mode: 'deliver', stay: DELIVER_TIME, home: () => host.home(c),
      drop: (folder) => this.lay(desk, r.tags, folder), lost: () => host.packet(r.from, r.to),
    });
  }

  /** Folders on their way on the deck of this person. */
  private load(c: Character): number {
    const owner = (project: string) => this.company?.wings.find((w) => w.name === project)?.company;
    const deck = owner(c.agent.project);
    return [...this.host.characters.values()].reduce((n, x) => n + (x.errands && owner(x.agent.project) === deck ? x.errands : 0), 0);
  }

  // ------------------------------------------------------------------ folders on a desk
  private lay(desk: StationLayout, tags: number, hand: THREE.Object3D | null): void {
    const { spot } = desk;
    // At the end of the desk on the side of the aisle, in front of the in-tray.
    const side = Math.sign(desk.local.x);
    const loft = this.kit.spec.name === 'loft';
    const at = toWorld(spot.yaw, side * 0.8, 0.6, DESK_HEIGHT + (loft ? 0.075 : 0.13)).add(spot.pos);
    // A hologram floats at an angle, and paper lies nearly flat.
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(loft ? -1.42 : -1.12, spot.yaw + Math.PI, 0, 'YXZ'));
    this.put(desk.key, tags, at, turn, hand);
  }

  private flash(desk: StationLayout, tags: number): void {
    this.lay(desk, tags, null);
  }

  private put(key: string, tags: number, at: THREE.Vector3, turn: THREE.Quaternion, hand: THREE.Object3D | null): void {
    let x = this.laid.get(key);
    if (!x) {
      const folder = new TaggedFolder(this.kit);
      this.laid.set(key, (x = { folder, from: null, at, turn, age: 0 }));
      this.group.add(folder.group);
    }
    const from = hand && { at: hand.getWorldPosition(new THREE.Vector3()), turn: hand.getWorldQuaternion(new THREE.Quaternion()) };
    Object.assign(x, { from, at, turn, age: 0 });
    x.folder.show(tags);
    this.pose(x);
  }

  private pose(x: Laid): void {
    const { group } = x.folder;
    const u = x.from ? THREE.MathUtils.smoothstep(x.age / LAND_TIME, 0, 1) : 1;
    group.position.copy(x.at);
    group.quaternion.copy(x.turn);
    if (x.from && u < 1) {
      group.position.lerpVectors(x.from.at, x.at, u);
      group.quaternion.slerpQuaternions(x.from.turn, x.turn, u);
    }
    group.scale.setScalar(this.calm ? 1 : Math.max(0.001, Math.min(1, (REST_TIME - x.age) / FADE_TIME)));
  }

  // ------------------------------------------------------------------ frame
  tick(dt: number, calm: boolean): void {
    this.time += dt;
    this.calm = calm;
    for (const x of this.laid.values()) {
      if (!x.folder.group.visible) continue;
      x.age += dt;
      if (x.age >= (calm ? STILL_TIME : REST_TIME)) x.folder.show(0);
      else this.pose(x);
    }
    if (this.trail) this.tickTrail(this.trail, dt, calm);
  }

  private tickTrail(mesh: THREE.InstancedMesh, dt: number, calm: boolean): void {
    for (const c of this.host.characters.values()) {
      if (calm || !c.walking || !c.tagsInHand) continue;
      const at = c.group.position;
      const last = this.lastMark.get(c);
      if (last && last.distanceTo(at) < MARK_GAP) continue;
      this.lastMark.set(c, at.clone());
      this.marks.push({ at: at.clone().setY(at.y + 0.04), age: 0 });
    }
    if (!this.marks.length && !mesh.visible) return;
    for (const k of this.marks) k.age += dt / MARK_TIME;
    this.marks = calm ? [] : this.marks.filter((k) => k.age < 1).slice(-MARKS);
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    this.marks.forEach((k, i) => {
      mesh.setMatrixAt(i, m.makeTranslation(k.at));
      mesh.setColorAt(i, color.copy(this.red).multiplyScalar((1 - k.age) ** 2));
    });
    mesh.count = this.marks.length;
    mesh.visible = mesh.count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
  }

  // ------------------------------------------------------------------ debug console
  /**
   * Send one folder now, without a change on the board. Three tags go to the founder. It follows the rules of a real
   * bounce: somebody at work does not walk, so then a packet flies. Returns who sent it to whom, or null on a floor without such roles.
   */
  test(count: number): string | null {
    const tags = THREE.MathUtils.clamp(Math.round(count) || 1, 1, MAX_TAGS);
    const last = tags === MAX_TAGS;
    const routes = (w: Wing) => (w.project.machine?.edges ?? []).filter(sendsBack).flatMap((e) => {
      const role = returnsTo(w.project.machine, e);
      const from = `${w.name}/${e.by}`;
      const c = this.host.characters.get(from);
      return role && c ? [{ c, from, to: `${w.name}/${role}`, limit: !!e.bounce }] : [];
    });
    // First somebody who is free, and for the last tag somebody whose work has a limit.
    const rank = (r: { c: Character; limit: boolean }) => (isCalled(r.c.agent) ? 4 : 0) + (r.c.errands ? 2 : 0) + (last && !r.limit ? 1 : 0);
    const route = (this.company?.wings ?? []).flatMap(routes).sort((a, b) => rank(a) - rank(b))[0];
    if (!route) return null;
    const { c, from, to } = route;
    if (!last) this.bring({ from, to, tags, task: null });
    else this.testDais(c, from);
    return `${from} → ${last ? 'dais' : to}`;
  }

  private testDais(c: Character, from: string): void {
    const { host } = this;
    const spot = host.daisSpot(c.agent.project);
    if (this.calm) return this.put('dais', MAX_TAGS, spot.pos.clone().setY(spot.pos.y + 1), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spot.theta), null);
    if (isCalled(c.agent) || this.load(c) >= PER_DECK) return host.packet(from, 'dais');
    host.release(from);
    c.send({ to: spot, tags: MAX_TAGS, mode: 'present', stay: TEST_STAY, home: () => host.home(c), lost: () => host.packet(from, 'dais') });
  }
}
