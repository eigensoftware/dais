import * as THREE from 'three';
import { visitKey, type Company } from '../model/company';
import { Batch, sector, sectorSlab } from './batch';
import { Founder } from './founder';
import { BRASS, PROP_LAYER, WALNUT, WOOD } from './furniture';
import type { Kit } from './kit';
import { DAIS_RADIUS, type Layout, type Spot } from './layout';
import { canvas, toTexture } from './textures';

const TIERS = 3;
const TIER_H = 0.15;
export const TOP = TIERS * TIER_H;
const LECTERN_YAW = -0.3;
const LECTERN_H = 1.02;
const TICKS = 16;
/** Dossiers that circle the founder. */
const SHOWN = 7;
/** A stamped dossier turns to the visitor, the seal lands and rests, and then the folder goes. Seconds after the answer. */
const SEAL_FALLS = 0.2;
const SEAL_LANDS = 0.36;
const SEAL_RESTS = 1.5;
const STAMP_TIME = 1.85;

/** What the seal says: the work goes on, or it ends here. */
export type Seal = 'approved' | 'rejected';

/** A decision that yolo mode takes when the founder does not. */
export interface VetoTimer {
  /** The agent who waits with it. */
  key: string;
  spot: Spot;
  /** Milliseconds left now, and in the whole window. */
  left: number;
  total: number;
  /** False while that person is still on the way. */
  here: () => boolean;
}

interface TimerView {
  group: THREE.Group;
  spec: VetoTimer;
  /** On the clock of `performance.now()`. */
  due: number;
  /** The part that drains. The ring owns its geometry, because each one shows another part of it. */
  show(left: number, yaw: number): void;
  own: THREE.BufferGeometry[];
}

interface Stamp { folder: THREE.Group; seal: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; ink: THREE.Color; age: number }

/** The landmark in the middle: tiers, status ring, the founder at a lectern and one dossier per decision. */
export class DaisView {
  readonly group = new THREE.Group();
  readonly pickables: THREE.Mesh[] = [];
  readonly founder: Founder;
  private ring: THREE.MeshBasicMaterial;
  private halo: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private pendant: THREE.MeshBasicMaterial;
  private beam: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private light: THREE.PointLight;
  private ticks: THREE.InstancedMesh;
  private lit = -1;
  private dossiers: THREE.Group[] = [];
  private folder: THREE.BufferGeometry;
  private grip = new THREE.SphereGeometry(0.42, 8, 6);
  private paper: THREE.MeshStandardMaterial;
  private unseen = new THREE.MeshBasicMaterial({ visible: false });
  private model = new THREE.Group();
  private modelMats: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial; project: string }[] = [];
  private gates = 0;
  private level = 0;
  private busy = new Set<string>();
  hovered: string | null = null;
  /** The tasks at the gates, as the last snapshot showed them. */
  private waiting: { id: string; visit: string }[] = [];
  /** Decisions on their way to the server. Their dossiers stay until the answer. */
  private held = new Set<string>();
  /** Stamped gates that an old snapshot can still show. */
  private sealed = new Map<string, string>();
  private stamps: Stamp[] = [];
  private sealGeo = new THREE.PlaneGeometry(0.36, 0.36);
  private sealMap = sealTexture();
  /** The decision of the keyboard round. It always has a dossier. */
  private wanted: string | null = null;

  private cone: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private lightPool: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private beamLevel = 0;
  private lightOn: THREE.Object3D | null = null;
  /** People whose brightness is not 1 now, by the material of their body. */
  private shade = new Map<THREE.MeshStandardMaterial, { now: number; goal: number }>();

  private timers = new Map<string, TimerView>();
  /** Shared by all veto timers of this dais. */
  private timerGeo: THREE.BufferGeometry[] = [];
  private timerMats: THREE.MeshBasicMaterial[] = [];

  constructor(private kit: Kit, layout: Layout, accents: Map<string, string>, companies: string[]) {
    const loft = kit.spec.name === 'loft';
    this.group.position.y = layout.hubY;
    const b = new Batch();
    for (let i = 0; i < TIERS; i++) {
      const r = DAIS_RADIUS - i * 0.52;
      const color = loft ? ['#f3e9d9', '#faf3e6', '#fffaf0'][i] : ['#1c2738', '#212e42', '#28374e'][i];
      b.add(new THREE.LatheGeometry([[0.001, 0], [r, 0], [r, TIER_H - 0.03], [r - 0.03, TIER_H], [0.001, TIER_H]].map(([x, y]) => new THREE.Vector2(x, y)), 96), 'satin', color, { y: i * TIER_H });
      if (loft) b.torus('metal', BRASS, r - 0.012, 0.014, { y: (i + 1) * TIER_H - 0.03, rx: Math.PI / 2 }, Math.PI * 2, 96);
    }
    // A compass inlay on the top tier: one line toward each department, or toward each company.
    const marks = layout.campus ? layout.decks.map((d) => ({ theta: d.theta, color: companies[d.index] })) : layout.wings.map((w) => ({ theta: w.theta, color: accents.get(w.name)! }));
    for (const { theta, color } of marks) {
      b.box(loft ? 'satin' : 'glow', color, 0.07, 0.006, 0.5, { x: Math.sin(theta) * 1.46, y: TOP + 0.004, z: Math.cos(theta) * 1.46, ry: theta, gain: loft ? 1 : kit.spec.glowGain * 0.8 });
    }
    // The founder stands on a low plinth with a gold edge.
    b.cyl('satin', loft ? '#fffaf0' : '#2f405a', 0.62, 0.65, 0.06, { y: TOP + 0.03 }, 48);
    b.torus('metal', loft ? BRASS : '#c79a45', 0.63, 0.014, { y: TOP + 0.056, rx: Math.PI / 2 }, Math.PI * 2, 64);
    b.at({ y: TOP, ry: LECTERN_YAW }, () => this.lectern(b, loft));
    // A light ring that floats above the founder.
    const PY = 4;
    b.torus('metal', loft ? BRASS : '#77859a', 1.3, 0.04, { y: PY + 0.05, rx: Math.PI / 2 }, Math.PI * 2, 96);
    this.group.add(b.build(kit.mats));
    this.pendant = new THREE.MeshBasicMaterial();
    const lamp = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.026, 8, 96), this.pendant);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.y = PY;
    this.group.add(lamp);

    // Status ring around the base
    this.ring = new THREE.MeshBasicMaterial();
    this.group.add(new THREE.Mesh(sectorSlab(DAIS_RADIUS + 0.1, DAIS_RADIUS + 0.24, 0, Math.PI * 1.9999, 0.05, 0.01), this.ring));
    this.halo = new THREE.Mesh(
      sector(DAIS_RADIUS - 0.4, DAIS_RADIUS + 1.7, 0, Math.PI * 2, 96),
      new THREE.MeshBasicMaterial({ map: ringGlow(), transparent: true, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending }),
    );
    this.halo.position.y = 0.034;
    this.halo.renderOrder = 2;
    this.group.add(this.halo);

    // One tick per waiting decision, over all companies, on the lowest step.
    this.ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.018, 0.1), new THREE.MeshBasicMaterial(), TICKS);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < TICKS; i++) {
      const a = LECTERN_YAW + (i / TICKS) * Math.PI * 2;
      const r = DAIS_RADIUS - 0.26;
      this.ticks.setMatrixAt(i, m.compose(new THREE.Vector3(Math.sin(a) * r, TIER_H + 0.01, Math.cos(a) * r), q.setFromAxisAngle(up, a), new THREE.Vector3(1, 1, 1)));
      this.ticks.setColorAt(i, new THREE.Color());
    }
    this.group.add(this.ticks);

    this.beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 1.72, 4.6, 64, 1, true),
      new THREE.MeshBasicMaterial({ map: kit.beam, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending }),
    );
    this.beam.position.y = TOP + 2.3;
    this.beam.renderOrder = 6;
    this.group.add(this.beam);
    this.light = new THREE.PointLight('#ffc067', 0, 9, 1.6);
    this.light.position.y = 3.6;
    this.group.add(this.light);
    // A warm pool of light that belongs to the founder, whatever the status is.
    const pool = new THREE.Mesh(
      new THREE.CircleGeometry(1.7, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: kit.halo, color: '#ffb84a', transparent: true, opacity: loft ? 0.5 : 0.42, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending }),
    );
    pool.position.y = TOP + 0.012;
    pool.renderOrder = 2;
    this.group.add(pool);

    // The light on one envoy: a cold beam in the dark theme, a shaft of sun from the skylight in the pale one.
    const shaft = (geo: THREE.BufferGeometry, map: THREE.Texture, order: number) => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map, color: loft ? '#ffcf7a' : '#bcd9ff', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
      mesh.renderOrder = order;
      mesh.visible = false;
      mesh.layers.set(PROP_LAYER);
      this.group.add(mesh);
      return mesh;
    };
    this.cone = shaft(new THREE.CylinderGeometry(loft ? 0.5 : 0.16, loft ? 0.74 : 0.7, 4.4, 40, 1, true).translate(0, 2.2, 0), kit.beam, 6);
    this.lightPool = shaft(new THREE.CircleGeometry(0.95, 40).rotateX(-Math.PI / 2), kit.halo, 2);
    // The sun stands to one side, so its shaft leans.
    if (loft) this.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...kit.spec.key.position).multiply(new THREE.Vector3(0.34, 1, 0.34)).normalize());

    this.scaleModel(layout, accents, loft);

    const f = new Batch();
    f.box('skin', '#f5b234', 0.44, 0.56, 0.05, {}, 0.018);
    f.box('skin', '#fffaf0', 0.39, 0.5, 0.03, { y: 0.025, z: 0.014 });
    f.box('skin', '#f5b234', 0.18, 0.07, 0.05, { x: -0.11, y: 0.3 }, 0.015);
    for (let i = 0; i < 4; i++) f.box('skin', i ? '#c9bda8' : '#8a6a34', 0.28 - i * 0.03, 0.022, 0.004, { x: -0.03, y: 0.16 - i * 0.075, z: 0.031 });
    this.folder = [...f.geometries().values()][0];
    this.paper = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, emissive: '#ff9a1a', emissiveIntensity: loft ? 0.16 : 0.22 });

    const pick = new THREE.Mesh(new THREE.CylinderGeometry(DAIS_RADIUS, DAIS_RADIUS, 1.5, 32), this.unseen);
    pick.position.y = 0.75;
    pick.userData = { type: 'dais' };
    this.pickables.push(pick);
    this.group.add(pick);

    this.founder = new Founder(kit, new THREE.Vector3(0, layout.hubY + TOP + 0.06, 0), layout.hubRing, marks.map((x) => x.theta));
    this.pickables.push(this.founder.pick);
  }

  /** The console in front of the founder. +z points away from the founder. */
  private lectern(b: Batch, loft: boolean): void {
    const span = 1.7;
    const curve = (r: number, h: number, a: number) => new THREE.CylinderGeometry(r, r, h, 32, 1, true, -a / 2, a);
    if (loft) {
      b.add(sectorSlab(0.86, 1.04, 0, span, LECTERN_H - 0.08, 0.02), 'wood', WOOD, {});
      for (let i = 0; i <= 12; i++) {
        const a = (i / 12 - 0.5) * (span - 0.1);
        b.cyl('wood', '#c58d55', 0.03, 0.03, LECTERN_H - 0.14, { x: Math.sin(a) * 1.04, y: (LECTERN_H - 0.1) / 2, z: Math.cos(a) * 1.04 }, 10);
      }
      b.add(sectorSlab(0.72, 1.16, 0, span + 0.14, 0.055, 0.02), 'wood', WALNUT, { y: LECTERN_H - 0.055 });
      b.add(sectorSlab(1.05, 1.085, 0, span + 0.02, 0.035, 0.006), 'metal', BRASS, { y: 0.1 });
      b.add(sectorSlab(1.05, 1.085, 0, span + 0.02, 0.035, 0.006), 'metal', BRASS, { y: LECTERN_H - 0.14 });
      // The house emblem, in brass
      b.add(new THREE.OctahedronGeometry(0.15), 'metal', BRASS, { y: 0.52, z: 1.08, sz: 0.25 });
    } else {
      b.add(sectorSlab(0.88, 1.02, 0, span, LECTERN_H - 0.08, 0.02), 'metal', '#4a586e', {});
      for (let i = 0; i <= 8; i++) {
        const a = (i / 8 - 0.5) * (span - 0.06);
        b.box('metal', '#8492a8', 0.035, LECTERN_H - 0.12, 0.05, { x: Math.sin(a) * 1.03, y: (LECTERN_H - 0.08) / 2, z: Math.cos(a) * 1.03, ry: a }, 0.01);
      }
      b.add(sectorSlab(0.72, 1.14, 0, span + 0.12, 0.05, 0.016), 'gloss', '#101a28', { y: LECTERN_H - 0.05 });
      b.add(curve(1.145, 0.016, span + 0.1), 'glow', '#ffbe55', { y: LECTERN_H - 0.03, gain: 1.7 });
      b.add(curve(1.06, 0.012, span), 'glow', '#ffbe55', { y: 0.08, gain: 1.2 });
      b.add(new THREE.OctahedronGeometry(0.13), 'glow', '#ffbe55', { y: 0.52, z: 1.06, sz: 0.25, gain: 1.3 });
      // Keys on the console, on the founder's side
      for (const s of [-1, 1]) b.add(sector(0.78, 0.86, s * 0.62, 0.4, 10), 'glow', '#5fd4ff', { y: LECTERN_H + 0.004, gain: 0.7 });
    }
  }

  /** On the lectern: a scale model of the whole floor. Light in one theme, painted wood in the other. */
  private scaleModel(layout: Layout, accents: Map<string, string>, loft: boolean): void {
    const { kit } = this;
    const k = 0.42 / layout.radius;
    const block = (geo: THREE.BufferGeometry, color: string, at: THREE.Vector3) => {
      const mat = loft
        ? new THREE.MeshStandardMaterial({ color, roughness: 0.6 })
        : new THREE.MeshBasicMaterial({ color: kit.glow(color, 0.6), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(at.x * k, 0, at.z * k);
      this.model.add(mesh);
      return { mesh, mat };
    };
    for (const w of layout.wings) {
      this.modelMats.push({ ...block(sectorSlab(w.inner * k, w.outer * k, w.theta, w.span, 0.05, 0.003), accents.get(w.name)!, w.origin), project: w.name });
    }
    block(new THREE.CylinderGeometry(DAIS_RADIUS * k, DAIS_RADIUS * k * 1.1, 0.06, 24).translate(0, 0.03, 0), '#ffc45e', new THREE.Vector3());
    this.model.position.set(Math.sin(LECTERN_YAW) * 0.93, TOP + LECTERN_H + (loft ? 0.002 : 0.05), Math.cos(LECTERN_YAW) * 0.93);
    this.group.add(this.model);
  }

  update(c: Company): void {
    this.busy = new Set(c.wings.filter((w) => w.project.running.length).map((w) => w.name));
    this.gates = Math.max(c.gates.length, c.snapshot.gates);
    this.waiting = c.gates.map(({ task }) => ({ id: task.id, visit: visitKey(task) }));
    // The task moved on, so its seal has done its work.
    for (const [id, visit] of this.sealed) if (!this.waiting.some((w) => w.visit === visit)) this.sealed.delete(id);
    this.layDossiers();
  }

  /** One dossier per waiting decision, as far as there is room. */
  private layDossiers(): void {
    const open = this.waiting.filter((w) => this.sealed.get(w.id) !== w.visit).map((w) => w.id);
    const ids = open.slice(0, SHOWN);
    if (this.wanted && open.includes(this.wanted) && !ids.includes(this.wanted)) ids[SHOWN - 1] = this.wanted;
    for (const d of this.dossiers) if (this.held.has(d.userData.task) && !ids.includes(d.userData.task)) ids.push(d.userData.task);
    if (ids.join('|') === this.dossiers.map((d) => d.userData.task).join('|')) return;
    const keep = new Map(this.dossiers.map((d) => [d.userData.task as string, d]));
    this.dossiers = ids.map((task) => {
      const old = keep.get(task);
      if (old) { keep.delete(task); return old; }
      const d = new THREE.Group();
      const mesh = new THREE.Mesh(this.folder, this.paper);
      mesh.castShadow = true;
      const pick = new THREE.Mesh(this.grip, this.unseen);
      d.userData = { type: 'task', task };
      pick.userData = d.userData;
      d.add(mesh, pick);
      d.scale.setScalar(0.001);
      d.position.y = TOP + 1;
      this.pickables.push(pick);
      this.group.add(d);
      return d;
    });
    for (const gone of keep.values()) {
      this.group.remove(gone);
      this.unpick(gone);
    }
  }

  private unpick(dossier: THREE.Group): void {
    const i = this.pickables.findIndex((p) => p.userData === dossier.userData);
    if (i >= 0) this.pickables.splice(i, 1);
  }

  // ------------------------------------------------------------------ stamps
  /** The founder's answer is on its way: keep the dossier, also when a snapshot is faster than the answer. */
  holdDossier(task: string): void {
    this.held.add(task);
  }

  /** The server refused. The dossier belongs to the board again. */
  releaseDossier(task: string): void {
    this.held.delete(task);
    this.layDossiers();
  }

  /** The decision counts: a seal burns into the dossier, or brass ink marks it, and then the dossier goes. */
  stampDossier(task: string, tone: Seal): void {
    this.held.delete(task);
    const visit = this.waiting.find((w) => w.id === task)?.visit;
    if (visit) this.sealed.set(task, visit);
    const i = this.dossiers.findIndex((d) => d.userData.task === task);
    if (i < 0) return;
    const [folder] = this.dossiers.splice(i, 1);
    this.unpick(folder);
    const loft = this.kit.spec.name === 'loft';
    const { glow } = this.kit.spec;
    const ink = loft ? new THREE.Color(tone === 'approved' ? '#8a5f16' : '#8f2f20') : this.kit.glow(tone === 'approved' ? glow.done : glow.danger, 0.5);
    const seal = new THREE.Mesh(this.sealGeo, new THREE.MeshBasicMaterial({ map: this.sealMap, transparent: true, opacity: 0, depthWrite: false }));
    // Nobody stamps perfectly straight.
    seal.rotation.z = loft ? -0.24 : 0;
    seal.position.set(0.02, -0.05, 0.036);
    seal.renderOrder = 7;
    seal.layers.set(PROP_LAYER);
    folder.add(seal);
    this.stamps.push({ folder, seal, ink, age: 0 });
  }

  private tickStamps(dt: number, camera: THREE.Vector3, calm: boolean): void {
    if (!this.stamps.length) return;
    const { clamp, smoothstep } = THREE.MathUtils;
    const loft = this.kit.spec.name === 'loft';
    for (const st of this.stamps) {
      st.age += dt;
      const { folder, seal, ink, age } = st;
      const land = calm ? 1 : clamp((age - SEAL_FALLS) / (SEAL_LANDS - SEAL_FALLS), 0, 1);
      // Metal from the fire: first white, then the color of the decision.
      const heat = loft || calm ? 0 : 1 - smoothstep(age, SEAL_LANDS, 0.85);
      seal.material.color.copy(ink).multiplyScalar(1 + heat * 1.6).lerp(WHITE_HOT, heat * 0.45);
      seal.material.opacity = land * (loft ? 0.9 : 1);
      seal.scale.setScalar(1 + (1 - land) * 0.9);
      if (calm) continue;
      const out = smoothstep(age, SEAL_RESTS, STAMP_TIME);
      const hit = Math.max(0, 1 - Math.abs(age - SEAL_LANDS) / 0.13);
      const k = Math.min(1, dt * 10);
      folder.position.y += (TOP + 1.34 + out * 0.3 - folder.position.y) * k;
      folder.scale.setScalar(Math.max(0.001, (folder.scale.x + (1.3 - folder.scale.x) * k) * (1 - hit * 0.05) * (1 - out)));
      // Round the founder to the side of the visitor, so nobody stands in front of the seal.
      const from = Math.atan2(folder.position.x, folder.position.z);
      const round = from + turn(Math.atan2(camera.x, camera.z) + 0.42 - from) * k;
      folder.position.x = Math.sin(round) * 1.7;
      folder.position.z = Math.cos(round) * 1.7;
      folder.rotation.y += turn(Math.atan2(camera.x - folder.position.x, camera.z - folder.position.z) - folder.rotation.y) * k;
    }
    this.stamps = this.stamps.filter((st) => {
      if (st.age < STAMP_TIME) return true;
      this.group.remove(st.folder);
      st.seal.material.dispose();
      return false;
    });
  }

  // ------------------------------------------------------------------ the light on one envoy
  /** The keyboard round looks at this task. */
  want(task: string | null): void {
    if (task === this.wanted) return;
    this.wanted = task;
    this.layDossiers();
  }

  /** Put the light on one person. In the dark theme the other envoys step into the shade. */
  spotlight(envoy: THREE.Object3D | null, others: THREE.Object3D[]): void {
    const loft = this.kit.spec.name === 'loft';
    this.lightOn = envoy;
    for (const s of this.shade.values()) s.goal = 1;
    const set = (o: THREE.Object3D, goal: number) => {
      const mat = bodyOf(o);
      if (!mat) return;
      const s = this.shade.get(mat);
      if (s) s.goal = goal;
      else if (goal !== 1) this.shade.set(mat, { now: 1, goal });
    };
    if (!envoy) return;
    set(envoy, loft ? 1.12 : 1.04);
    if (!loft) for (const o of others) set(o, 0.26);
  }

  private tickLight(dt: number, calm: boolean): void {
    const loft = this.kit.spec.name === 'loft';
    const k = calm ? 1 : Math.min(1, dt * 7);
    for (const [mat, s] of this.shade) {
      s.now += (s.goal - s.now) * k;
      if (s.goal === 1 && Math.abs(s.now - 1) < 0.01) {
        s.now = 1;
        this.shade.delete(mat);
      }
      mat.color.setScalar(s.now);
    }
    if (this.lightOn) {
      const at = this.lightOn.position;
      // The light comes on where the envoy stands, and then it sweeps from one to the next.
      const move = this.beamLevel < 0.05 ? 1 : k;
      this.cone.position.x += (at.x - this.cone.position.x) * move;
      this.cone.position.z += (at.z - this.cone.position.z) * move;
      this.lightPool.position.set(this.cone.position.x, 0.04, this.cone.position.z);
    }
    this.beamLevel += ((this.lightOn ? 1 : 0) - this.beamLevel) * k;
    this.cone.visible = this.lightPool.visible = this.beamLevel > 0.01;
    this.cone.material.opacity = this.beamLevel * (loft ? 0.24 : 0.06);
    this.lightPool.material.opacity = this.beamLevel * (loft ? 0.7 : 0.34);
  }

  // ------------------------------------------------------------------ veto timers
  /** One timer beside each envoy whose decision yolo mode takes soon. */
  setTimers(list: VetoTimer[]): void {
    const now = performance.now();
    for (const [key, t] of this.timers) if (!list.some((x) => x.key === key)) this.dropTimer(key, t);
    for (const spec of list) {
      let t = this.timers.get(spec.key);
      if (!t) {
        t = { ...this.buildTimer(), spec, due: 0 };
        t.group.scale.setScalar(0.001);
        this.timers.set(spec.key, t);
        this.group.add(t.group);
      }
      t.spec = spec;
      t.due = now + spec.left;
      // Beside the envoy and a little behind, on the side that the camera of the round sees.
      const { theta, pos } = spec.spot;
      const [sin, cos] = [Math.sin(theta), Math.cos(theta)];
      t.group.position.set(pos.x - cos * 0.52 + sin * 0.2, 0, pos.z + sin * 0.52 + cos * 0.2);
    }
  }

  private dropTimer(key: string, t: TimerView): void {
    this.group.remove(t.group);
    for (const g of t.own) g.dispose();
    this.timers.delete(key);
  }

  private buildTimer(): Pick<TimerView, 'group' | 'show' | 'own'> {
    const group = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = group) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.layers.set(PROP_LAYER);
      parent.add(mesh);
      return mesh;
    };
    const { mats, spec } = this.kit;
    if (spec.name === 'loft') {
      if (!this.timerGeo.length) this.timerGeo = sandTimer();
      const [metal, glass, top, heap] = this.timerGeo;
      add(metal, mats.metal);
      add(glass, mats.glass).renderOrder = 4;
      const [upper, lower] = [add(top, mats.matte), add(heap, mats.matte)];
      upper.position.y = NECK;
      lower.position.y = NECK - BULB;
      return {
        group, own: [],
        show: (left) => {
          // The cones keep their shape, so the height goes with the cube root of the sand.
          upper.scale.setScalar(Math.max(0.001, Math.cbrt(left)));
          lower.scale.setScalar(Math.max(0.001, Math.cbrt(1 - left)));
        },
      };
    }
    if (!this.timerMats.length) {
      const mat = (gain: number, opacity: number) => new THREE.MeshBasicMaterial({ color: this.kit.glow(spec.glow.attention, gain), transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
      this.timerMats = [mat(0.5, 0.22), mat(0.85, 1)];
      this.timerGeo = [new THREE.RingGeometry(0.125, 0.165, ARC, 1)];
    }
    const dial = new THREE.Group();
    dial.position.y = 1.16;
    group.add(dial);
    const arc = new THREE.RingGeometry(0.118, 0.172, ARC, 1, Math.PI / 2, Math.PI * 2);
    add(this.timerGeo[0], this.timerMats[0], dial);
    add(arc, this.timerMats[1], dial).position.z = 0.002;
    return {
      group, own: [arc],
      show: (left, yaw) => {
        dial.rotation.y = yaw;
        arc.setDrawRange(0, Math.ceil(left * ARC) * 6);
      },
    };
  }

  private tickTimers(dt: number, camera: THREE.Vector3, calm: boolean): void {
    const now = performance.now();
    for (const { group, spec, due, show } of this.timers.values()) {
      const size = group.scale.x + ((spec.here() ? 1 : 0.001) - group.scale.x) * (calm ? 1 : Math.min(1, dt * 6));
      group.scale.setScalar(size);
      group.visible = size > 0.01;
      if (group.visible) show(THREE.MathUtils.clamp((due - now) / spec.total, 0, 1), Math.atan2(camera.x - group.position.x, camera.z - group.position.z));
    }
  }

  /** Shared parts of the dossiers, the seals and the timers. The stage cannot find them when none of them shows. */
  dispose(): void {
    for (const x of [this.folder, this.grip, this.paper, this.unseen, this.sealGeo, this.sealMap, ...this.timerGeo, ...this.timerMats]) x.dispose();
  }

  /** World position of the dossier of a task. */
  dossier(task: string): THREE.Vector3 | null {
    return this.dossiers.find((d) => d.userData.task === task)?.getWorldPosition(new THREE.Vector3()) ?? null;
  }

  tick(dt: number, time: number, calm: boolean, camera: THREE.Vector3): void {
    const loft = this.kit.spec.name === 'loft';
    const { glow } = this.kit.spec;
    this.level += ((this.gates > 0 ? 1 : 0) - this.level) * Math.min(1, dt * 3);
    const pulse = calm ? 0.85 : 0.72 + Math.sin(time * 2.4) * 0.28;
    const color = this.kit.glow(glow.calm, 0.55).lerp(this.kit.glow(glow.attention, 0.45 + pulse * 0.4), this.level);
    this.ring.color.copy(color);
    this.pendant.color.copy(this.kit.glow(loft ? '#ffe3ab' : '#ffe2b0', 0.7)).lerp(color, this.level * 0.6);
    this.halo.material.color.set(this.level > 0.5 ? glow.attention : glow.calm);
    this.halo.material.opacity = (loft ? 0.16 : 0.2) + this.level * pulse * (loft ? 0.45 : 0.2);
    this.beam.material.color.set(glow.attention);
    this.beam.material.opacity = this.level * (loft ? 0.13 : 0.07) * (0.6 + pulse * 0.4);
    this.beam.visible = this.beam.material.opacity > 0.01;
    this.light.intensity = (loft ? 3 : 7) + this.level * pulse * (loft ? 3 : 5);

    const lit = Math.min(TICKS, this.gates);
    if (lit !== this.lit) {
      this.lit = lit;
      for (let i = 0; i < TICKS; i++) this.ticks.setColorAt(i, i < lit ? this.kit.glow(glow.attention, 0.95) : new THREE.Color(loft ? '#e3d3b8' : '#33425a'));
      this.ticks.instanceColor!.needsUpdate = true;
    }

    this.modelMats.forEach(({ mesh, mat, project }, i) => {
      const lift = this.busy.has(project) ? 1.7 + Math.sin(time * 2 + i) * 0.35 : 0.8;
      mesh.scale.y += (lift - mesh.scale.y) * Math.min(1, dt * 3);
      if (mat instanceof THREE.MeshBasicMaterial) mat.opacity = this.busy.has(project) ? 0.7 : 0.35;
    });

    // The dossiers circle the founder at chest height, outside the lectern.
    const n = this.dossiers.length;
    this.dossiers.forEach((d, i) => {
      const a = (i / n) * Math.PI * 2 + (calm ? 0 : time * 0.2);
      const hot = this.hovered === d.userData.task;
      const k = Math.min(1, dt * 5);
      d.position.x += (Math.sin(a) * 1.62 - d.position.x) * k;
      d.position.z += (Math.cos(a) * 1.62 - d.position.z) * k;
      d.position.y = TOP + 1.12 + (calm ? 0 : Math.sin(time * 1.7 + i * 1.9) * 0.06);
      d.rotation.y = a;
      d.scale.setScalar(d.scale.x + ((hot ? 1.25 : 0.88) - d.scale.x) * Math.min(1, dt * 7));
    });
    this.tickStamps(dt, camera, calm);
    this.tickLight(dt, calm);
    this.tickTimers(dt, camera, calm);
  }
}

/** An angle in the range from -PI to PI. */
const turn = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const WHITE_HOT = new THREE.Color(2.4, 2.1, 1.6);
/** Steps of the ring of a veto timer. */
const ARC = 72;
/** The sand timer: the height of its neck above the floor, and the height of one bulb. */
const NECK = 1.0;
const BULB = 0.15;
const BULB_R = 0.095;

/** Each character owns the material of its body, so a tint on it changes nobody else. */
function bodyOf(o: THREE.Object3D): THREE.MeshStandardMaterial | null {
  let found: THREE.MeshStandardMaterial | null = null;
  o.traverse((x) => { if (!found && x instanceof THREE.Mesh && x.material instanceof THREE.MeshStandardMaterial) found = x.material; });
  return found;
}

/** A brass sand timer on a thin stand: metal, glass, the sand above the neck and the heap below it. */
function sandTimer(): THREE.BufferGeometry[] {
  const b = new Batch();
  b.cyl('metal', BRASS, 0.15, 0.17, 0.02, { y: 0.01 }, 28);
  b.cyl('metal', BRASS, 0.014, 0.014, NECK - BULB - 0.04, { y: (NECK - BULB) / 2 }, 12);
  for (const side of [-1, 1]) {
    const y = NECK + side * (BULB + 0.012);
    b.cyl('metal', BRASS, 0.125, 0.125, 0.022, { y }, 28);
    b.torus('metal', BRASS, 0.122, 0.009, { y: y + side * 0.01, rx: Math.PI / 2 }, Math.PI * 2, 28);
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    b.cyl('metal', BRASS, 0.008, 0.008, BULB * 2, { x: Math.sin(a) * 0.108, y: NECK, z: Math.cos(a) * 0.108 }, 8);
  }
  const wall = [[BULB_R, -BULB], [BULB_R, -BULB * 0.7], [0.05, -BULB * 0.24], [0.011, 0], [0.05, BULB * 0.24], [BULB_R, BULB * 0.7], [BULB_R, BULB]];
  b.add(new THREE.LatheGeometry(wall.map(([x, y]) => new THREE.Vector2(x, y)), 24), 'glass', '#a9c9cc', { y: NECK });
  const frame = b.geometries();
  // Both cones start at their fixed point: the sand at the neck and the heap at the floor of its bulb.
  const cone = (r: number, height: number, flip: boolean) => {
    const c = new Batch().cyl('matte', '#e0a94a', flip ? r : 0.002, flip ? 0.002 : r, height, { y: height / 2 }, 20);
    return [...c.geometries().values()][0];
  };
  return [frame.get('metal')!, frame.get('glass')!, cone(BULB_R * 0.84, BULB * 0.8, true), cone(BULB_R * 0.9, BULB * 0.62, false)];
}

/** The house seal, white on nothing: two rings, a toothed edge and the emblem. The material gives the color. */
function sealTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(256, 256);
  g.translate(128, 128);
  g.strokeStyle = g.fillStyle = '#fff';
  for (let i = 0; i < 40; i++) {
    g.rotate((Math.PI * 2) / 40);
    g.fillRect(-4, -121, 8, 12);
  }
  for (const [r, w] of [[106, 9], [82, 4]]) {
    g.lineWidth = w;
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.stroke();
  }
  const diamond = (r: number) => {
    g.beginPath();
    g.moveTo(0, -r);
    g.lineTo(r * 0.72, 0);
    g.lineTo(0, r);
    g.lineTo(-r * 0.72, 0);
    g.closePath();
  };
  g.lineWidth = 6;
  diamond(62);
  g.stroke();
  diamond(38);
  g.fill();
  return toTexture(c);
}

/** Alpha peaks near the ring and fades on both sides. `v` runs outward on a sector. */
export function ringGlow(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 128;
  const g = c.getContext('2d')!;
  const l = g.createLinearGradient(0, 128, 0, 0);
  l.addColorStop(0, 'rgba(255,255,255,0)');
  l.addColorStop(0.26, 'rgba(255,255,255,1)');
  l.addColorStop(0.45, 'rgba(255,255,255,.4)');
  l.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = l;
  g.fillRect(0, 0, 4, 128);
  return new THREE.CanvasTexture(c);
}
