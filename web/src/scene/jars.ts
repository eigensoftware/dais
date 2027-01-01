import * as THREE from 'three';
import { hash } from '../model/format';
import { withQuota } from '../model/quota';
import type { T3UsageSnapshot } from '../types';
import { Batch } from './batch';
import { BRASS, Prop, PROP_LAYER, TITAN } from './furniture';
import type { Kit } from './kit';
import type { Shot } from './rig';
import { canvas, FONT, rng, toTexture } from './textures';

/** The bean jars on the espresso bar: one per provider that reports a quota. The fill is what remains. */

const MAX_JARS = 5;
/** The counter, and the middle of its free half, in the frame of the bar. */
const COUNTER = { x: -0.5, y: 0.98 };
const GAP = 0.25;
const RADIUS = 0.104;
const HEIGHT = 0.33;
/** Height of the beans at 100%. */
const FULL = 0.28;
const LAYER = 0.0215;
const PER_LAYER = 16;
/** The flat top of the beans: a middle one and two rings. */
const TOP: [number, number][] = [[0, 1], [0.03, 6], [0.06, 12]];
const PER_JAR = Math.ceil(FULL / LAYER) * PER_LAYER + 19;

/** A jump of this many points is a window reset. A smaller one is only a new reading. */
const RESET = 8;
const POUR_TIME = 1.1;
const POUR_BEANS = 40;
const FALL_TIME = 0.32;

/** The space that the bar, the jars and the machine fill, in the frame of the bar. The pointer needs no better aim. */
const HIT = { w: 2.85, h: 1.85, d: 1.1 };
/** The light along the edge of the counter, and how strong it is below the pointer and while the panel is open. */
const EDGE = { w: 2.66, d: 0.76, y: 0.952 };
const LIT = { hover: 0.85, open: 0.3 };

/** The side of the camera in the close-up. The tags on the guest side turn to it. */
const GUEST = -0.6;

/**
 * The close-up of the jars and the machine, from the free side of the bar. The camera stands on the side of the jars,
 * so they are the nearest thing in the picture. A long row of jars needs a wider one.
 */
export function coffeeShot(bar: THREE.Vector3, jars: number): Shot {
  const more = Math.max(0, Math.min(jars, MAX_JARS) - 2) * (GAP / 2);
  return { target: bar.clone().add(new THREE.Vector3(0.03 - more * 0.5, COUNTER.y + 0.2, 0)), azimuth: GUEST, polar: 1.3, distance: 2.7, span: 0.84 + more * 0.9 };
}

type Tone = 'ok' | 'near' | 'over';

interface Jar {
  id: string;
  label: string;
  left: number;
  tone: Tone;
  /** What the glass shows now. It differs from `left` only during a pour. */
  shown: number;
  /** Null when no pour runs. */
  pour: { from: number; t: number } | null;
}

/** The size of a tag in the units of its drawing, and the pixels for each unit. The close-up shows them large. */
const TAG = { w: 256, h: 112, scale: 2 };
const lerp = THREE.MathUtils.lerp;

export class QuotaJars {
  readonly group = new THREE.Group();
  readonly pickables: THREE.Mesh[] = [];
  /** The pointer is on the bar, or its panel is open. */
  highlight: 'hover' | 'open' | null = null;
  private level = 0;
  private edge: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private jars: Jar[] = [];
  private signature = '';
  private glass: THREE.Group | null = null;
  private core: Prop;
  private beans: Prop;
  private falling: Prop;
  private g: CanvasRenderingContext2D;
  private tags: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private tints: Record<Tone, THREE.Color[]>;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private kit: Kit) {
    const loft = kit.spec.name === 'loft';
    const bean = () => (loft
      ? new Batch().ball('satin', '#ffffff', 0.0135, { sx: 1.35, sy: 0.85 }, 6)
      : new Batch().ball('glow', '#ffffff', 0.0115, {}, 6));
    this.beans = new Prop(kit, bean(), MAX_JARS * PER_JAR);
    this.falling = new Prop(kit, bean(), POUR_BEANS);
    // A solid middle, so nobody looks through the gaps between the beans.
    this.core = new Prop(kit, new Batch().cyl(loft ? 'matte' : 'glow', '#ffffff', 0.078, 0.078, 1, { y: 0.5 }, 16), MAX_JARS);

    const { attention, danger, calm, done } = kit.spec.glow;
    const lit = (...colors: string[]) => colors.map((c) => kit.glow(c, 0.62));
    const roast = ['#6b3f22', '#7d4b2a', '#59331b', '#8a5631'].map((c) => new THREE.Color(c));
    this.tints = loft ? { ok: roast, near: roast, over: roast } : { ok: lit(calm, done, calm), near: lit(attention), over: lit(danger) };

    const [c, g] = canvas(TAG.w * TAG.scale, TAG.h * TAG.scale * MAX_JARS);
    g.scale(TAG.scale, TAG.scale);
    this.g = g;
    // The mesh stays in the scene when it has no jars, because the stage disposes what it finds there.
    this.tags = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: toTexture(c) }));
    this.tags.layers.set(PROP_LAYER);
    this.tags.visible = false;

    const frame = new Batch();
    for (const s of [-1, 1]) {
      frame.box('glow', '#ffffff', EDGE.w, 0.016, 0.016, { y: EDGE.y, z: (s * EDGE.d) / 2 });
      frame.box('glow', '#ffffff', 0.016, 0.016, EDGE.d, { x: (s * EDGE.w) / 2, y: EDGE.y });
    }
    this.edge = new THREE.Mesh([...frame.geometries().values()][0], new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.edge.layers.set(PROP_LAYER);
    this.edge.renderOrder = 3;
    this.edge.visible = false;

    const pick = new THREE.Mesh(new THREE.BoxGeometry(HIT.w, HIT.h, HIT.d).translate(0, HIT.h / 2, 0), new THREE.MeshBasicMaterial({ visible: false }));
    pick.userData = { type: 'coffee' };
    this.pickables.push(pick);
    this.group.add(this.core.group, this.beans.group, this.falling.group, this.tags, this.edge, pick);
  }

  /** The floorplan can move the bar, so the shot starts at its place in world space. */
  get shot(): Shot {
    return coffeeShot(this.group.getWorldPosition(new THREE.Vector3()), this.jars.length);
  }

  update(usage: T3UsageSnapshot | null | undefined): void {
    const next = withQuota(usage).slice(0, MAX_JARS).map((p): Jar => {
      const q = p.quota!;
      const left = THREE.MathUtils.clamp(q.min_remaining_pct, 0, 100);
      const tone: Tone = q.status === 'over' || left <= (q.floor_pct ?? 0) ? 'over' : q.status === 'ok' ? 'ok' : 'near';
      return { id: p.id, label: p.label || p.id, left, tone, shown: left, pour: null };
    });
    const signature = JSON.stringify(next.map((j) => [j.id, j.label, j.left, j.tone]));
    if (signature === this.signature) return;
    this.signature = signature;

    const old = this.jars;
    for (const j of next) {
      const before = old.find((o) => o.id === j.id);
      if (!before) continue;
      if (j.left - before.left >= RESET && !this.reduced.matches) j.pour = { from: before.shown, t: 0 };
      else j.pour = before.pour;
      if (j.pour) j.shown = before.shown;
    }
    this.jars = next;
    if (next.map((j) => j.id).join() !== old.map((j) => j.id).join()) this.build();
    this.drawTags();
    this.fill();
  }

  /** Costs nothing between two pours, while nobody points at the bar. */
  tick(dt: number): void {
    this.shine(dt);
    const active = this.jars.filter((j) => j.pour);
    if (!active.length) return;
    for (const j of active) {
      const p = j.pour!;
      p.t = this.reduced.matches ? POUR_TIME : p.t + dt;
      j.shown = lerp(p.from, j.left, THREE.MathUtils.smoothstep(p.t, FALL_TIME * 0.7, POUR_TIME));
      if (p.t >= POUR_TIME) {
        j.shown = j.left;
        j.pour = null;
      }
    }
    this.fill();
    this.drop(active.filter((j) => j.pour));
  }

  private shine(dt: number): void {
    const want = this.highlight ? LIT[this.highlight] : 0;
    if (this.level === want) return;
    const next = this.reduced.matches ? want : lerp(this.level, want, Math.min(1, dt * 7));
    this.level = Math.abs(next - want) < 0.005 ? want : next;
    this.edge.visible = this.level > 0;
    this.edge.material.color.copy(this.kit.glow('#ffc766', this.level));
  }

  private x(jar: Jar): number {
    return COUNTER.x + (this.jars.indexOf(jar) - (this.jars.length - 1) / 2) * GAP;
  }

  /** The glass and the shape of the tags. Only a provider that comes or goes changes them. */
  private build(): void {
    const loft = this.kit.spec.name === 'loft';
    if (this.glass) {
      this.group.remove(this.glass);
      for (const m of this.glass.children) (m as THREE.Mesh).geometry.dispose();
      this.glass = null;
    }
    this.tags.geometry.dispose();
    this.tags.visible = this.jars.length > 0;
    if (!this.jars.length) return;

    const b = new Batch();
    const labels = new Batch();
    const rim = loft ? BRASS : TITAN;
    this.jars.forEach((jar, row) => {
      const x = this.x(jar);
      b.at({ x, y: COUNTER.y }, () => {
        b.cyl('glass', loft ? '#8fbcc4' : '#ffffff', RADIUS, RADIUS * 0.96, HEIGHT, { y: HEIGHT / 2 }, 24, true);
        b.cyl('metal', rim, RADIUS + 0.004, RADIUS + 0.006, 0.012, { y: 0.006 }, 24);
        b.torus('metal', rim, RADIUS, 0.008, { y: HEIGHT, rx: Math.PI / 2 }, Math.PI * 2, 24);
      });
      // A curved tag on both sides: one for the visitor and one for the people at the bar. The level stays visible beside it.
      for (const side of [GUEST * 0.8, Math.PI]) {
        const arc = 1.5;
        const geo = new THREE.CylinderGeometry(RADIUS + 0.004, RADIUS + 0.003, 0.068, 12, 1, true, -arc / 2, arc);
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - (row + 1 - uv.getY(i)) / MAX_JARS);
        labels.add(geo, 'matte', '#ffffff', { x, y: COUNTER.y + 0.06, ry: side });
      }
    });
    this.glass = b.build(this.kit.mats, false);
    for (const m of this.glass.children) m.layers.set(PROP_LAYER);
    this.group.add(this.glass);
    this.tags.geometry = [...labels.geometries().values()][0];
  }

  private drawTags(): void {
    const { g } = this;
    const loft = this.kit.spec.name === 'loft';
    const { attention, danger, done } = this.kit.spec.glow;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'center';
    this.jars.forEach((jar, row) => {
      const y = row * TAG.h;
      g.fillStyle = loft ? '#f3e8d0' : '#0b1522';
      g.fillRect(0, y, TAG.w, TAG.h);
      g.fillStyle = { ok: done, near: attention, over: danger }[jar.tone];
      g.fillRect(0, y + TAG.h - 9, TAG.w, 9);
      let size = 44;
      do g.font = `680 ${size}px ${FONT}`; while (g.measureText(jar.label).width > TAG.w - 24 && (size -= 2) > 18);
      g.fillStyle = loft ? '#3a2a1c' : '#e9f2ff';
      g.fillText(jar.label, TAG.w / 2, y + 48);
      g.font = `560 32px ${FONT}`;
      g.fillStyle = loft ? 'rgba(58,42,28,.78)' : 'rgba(200,220,245,.85)';
      g.fillText(`${Math.round(jar.left)}% left`, TAG.w / 2, y + 88);
    });
    this.tags.material.map!.needsUpdate = true;
  }

  /** Lay the beans up to the level of each jar: a wall behind the glass and a flat top. */
  private fill(): void {
    const loft = this.kit.spec.name === 'loft';
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const dark = new THREE.Color();
    let n = 0;
    let cores = 0;
    for (const jar of this.jars) {
      const h = (jar.shown / 100) * FULL;
      if (h < 0.004) continue;
      const x = this.x(jar);
      const tints = this.tints[jar.tone];
      const base = COUNTER.y + 0.012;
      // The same seed each time, so the beans lie still when the level moves.
      const r = rng(hash(jar.id));
      const put = (radius: number, angle: number, y: number) => {
        e.set(r() * 3, r() * 6.3, r() * 3);
        const tint = tints[Math.floor(r() * tints.length)];
        p.set(x + Math.sin(angle) * radius, base + y, Math.cos(angle) * radius);
        this.beans.set(n++, m.compose(p, q.setFromEuler(e), one), tint);
      };
      for (const [radius, count] of TOP) for (let i = 0; i < count; i++) put(radius, (i / count) * Math.PI * 2 + radius * 40, h - 0.006 + r() * 0.006);
      for (let l = 0; (l + 1) * LAYER <= h; l++) for (let i = 0; i < PER_LAYER; i++) put(RADIUS - 0.018, ((i + (l % 2) / 2) / PER_LAYER) * Math.PI * 2, (l + 0.5) * LAYER);
      dark.copy(tints[0]).multiplyScalar(loft ? 0.45 : 0.22);
      this.core.set(cores++, m.makeScale(1, Math.max(0.002, h - 0.008), 1).setPosition(x, base, 0), dark);
    }
    this.beans.commit(n);
    this.core.commit(cores);
  }

  /** The stream of a pour. All jars that refill at the same time share the beans. */
  private drop(active: Jar[]): void {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const p = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    let n = 0;
    const share = Math.floor(POUR_BEANS / Math.max(1, active.length));
    for (const jar of active) {
      const x = this.x(jar);
      const tints = this.tints[jar.tone];
      const floor = COUNTER.y + 0.012 + (jar.shown / 100) * FULL;
      for (let i = 0; i < share; i++) {
        const u = (jar.pour!.t - (i / share) * (POUR_TIME - FALL_TIME)) / FALL_TIME;
        if (u < 0 || u >= 1) continue;
        const a = i * 2.4;
        const spread = 0.012 + u * 0.03;
        p.set(x + Math.sin(a) * spread, lerp(COUNTER.y + HEIGHT + 0.34, floor, u * u), Math.cos(a) * spread);
        this.falling.set(n++, m.compose(p, q.setFromEuler(e.set(a + u * 5, a, u * 4)), one), tints[i % tints.length]);
      }
    }
    this.falling.commit(n);
  }
}
