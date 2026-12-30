import * as THREE from 'three';
import type { Company } from '../model/company';
import { Batch, sector, sectorSlab } from './batch';
import { Founder } from './founder';
import { BRASS, WALNUT, WOOD } from './furniture';
import type { Kit } from './kit';
import { DAIS_RADIUS, type Layout } from './layout';

const TIERS = 3;
const TIER_H = 0.15;
export const TOP = TIERS * TIER_H;
const LECTERN_YAW = -0.3;
const LECTERN_H = 1.02;
const TICKS = 16;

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
    const shown = c.gates.slice(0, 7);
    const ids = shown.map((g) => g.task.id).join('|');
    if (ids === this.dossiers.map((d) => d.userData.task).join('|')) return;
    const keep = new Map(this.dossiers.map((d) => [d.userData.task as string, d]));
    this.dossiers = shown.map((g) => {
      const old = keep.get(g.task.id);
      if (old) { keep.delete(g.task.id); return old; }
      const d = new THREE.Group();
      const mesh = new THREE.Mesh(this.folder, this.paper);
      mesh.castShadow = true;
      const pick = new THREE.Mesh(this.grip, this.unseen);
      d.userData = { type: 'task', task: g.task.id };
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
      const i = this.pickables.findIndex((p) => p.userData === gone.userData);
      if (i >= 0) this.pickables.splice(i, 1);
    }
  }

  /** Shared parts of the dossiers. The stage cannot find them when no decision waits. */
  dispose(): void {
    for (const x of [this.folder, this.grip, this.paper, this.unseen]) x.dispose();
  }

  /** World position of the dossier of a task. */
  dossier(task: string): THREE.Vector3 | null {
    return this.dossiers.find((d) => d.userData.task === task)?.getWorldPosition(new THREE.Vector3()) ?? null;
  }

  tick(dt: number, time: number, calm: boolean): void {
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
  }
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
