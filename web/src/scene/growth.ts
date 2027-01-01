import * as THREE from 'three';
import { hash, parseTs } from '../model/format';
import type { ShippedItem } from '../types';
import { Batch, sector } from './batch';
import { Prop, PROP_LAYER, WALNUT } from './furniture';
import type { Kit } from './kit';
import { BRIDGE_WIDTH, HUB_RADIUS, PAD_RAIL, polar, TERRACE, type DeckLayout, type Layout } from './layout';
import { rng } from './textures';

/** The newest work that the ground shows. Older work makes room. */
const MAX_GROWTH = 320;
/** Seconds that one new piece needs to grow. */
const GROW = 1.4;
/** When much work arrives at once, it grows one after the other. */
const STAGGER = 0.12;
const MAX_WAIT = 2.5;
const FRESH = 24 * 3_600_000;
/** Places to try for one piece before it stays hidden. */
const TRIES = 90;
/** Side of a square of the grid that keeps traces apart. */
const CELL = 0.32;
/** Straight lines in one trace. */
const LEGS = 3;

const COOL = '#2a7fae';
const GREENS = ['#6f9a58', '#8aa95f', '#5f8a55', '#93a56a', '#7d9b78', '#a3ad72'];
const BLOSSOM = ['#f0bf5a', '#eaae55', '#f3cc78'];

/** A tree, or a trace of a circuit from the rim of its deck to a node. Never moves once it has its place. */
interface Plant {
  item: ShippedItem;
  at: number;
  fresh: boolean;
  deck: number;
  /** The foot of the tree, or the far end of the trace. */
  pos: THREE.Vector3;
  yaw: number;
  scale: number;
  /** Index into the two shapes of a tree. */
  shape: number;
  tint: THREE.Color;
  /** The corners of the trace. Empty for a tree. */
  route: THREE.Vector3[];
  cells: number[];
  /** Seconds since it started to grow. Below zero it still waits. */
  age: number;
}

/**
 * All the work that the companies ever finished, on the ground around their decks: a small wood on the board of
 * the light theme, and a circuit on the plain of the dark one. The id of a task gives the place, so the same work
 * always stands in the same place, and new work never moves the old one.
 */
export class CampusGrowth {
  readonly group = new THREE.Group();
  /** One invisible volume per piece. A trace is too thin for the pointer. */
  readonly pickables: THREE.Object3D[] = [];
  /** The id of the task below the pointer. */
  hovered: string | null = null;
  private plants = new Map<string, Plant>();
  /** Instance `i` of the meshes belongs to `order[i]`. */
  private order: Plant[] = [];
  private props: Prop[];
  private pick: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>;
  private taken = new Set<number>();
  /** Work that found no free place. It tries again only after older work made room. */
  private refused = new Set<string>();
  private seeded = false;
  private moving = false;
  private lit: string | null = null;
  private loft: boolean;

  /** `ground` is the height of the floor below the decks, and `reach` is how far from the middle it goes. */
  constructor(kit: Kit, private layout: Layout, private colors: string[], private ground: number, private reach: number) {
    this.loft = kit.spec.name === 'loft';
    this.props = (this.loft ? [trunk(), roundTree(), cypress()] : [line(), node()]).map((b, i) => new Prop(kit, b, MAX_GROWTH * (!this.loft && i === 0 ? LEGS : 1)));
    for (const p of this.props) {
      if (this.loft) for (const m of p.group.children) m.castShadow = true;
      this.group.add(p.group);
    }
    const volume = this.loft ? new THREE.CylinderGeometry(0.66, 0.5, 1.9, 8).translate(0, 0.95, 0) : new THREE.CylinderGeometry(0.5, 0.5, 0.3, 8);
    this.pick = new THREE.InstancedMesh(volume, new THREE.MeshBasicMaterial({ visible: false }), MAX_GROWTH);
    this.pick.layers.set(PROP_LAYER);
    this.pick.count = 0;
    this.pickables.push(this.pick);
    this.group.add(this.pick);
  }

  /** How many pieces stand on the ground. */
  get count(): number {
    return this.order.length;
  }

  /** The work at a hit of the raycaster, or null when the hit is on something else. */
  itemAt(hit: THREE.Intersection): ShippedItem | null {
    return hit.object === this.pick && hit.instanceId !== undefined ? this.order[hit.instanceId]?.item ?? null : null;
  }

  /**
   * The whole list each time. The first one is the history, so it stands at once. Later, new work grows when `animate`
   * is set. `now` is the time of the server. An undefined list is not known yet.
   */
  setShipped(items: ShippedItem[] | undefined, animate: boolean, now: number): void {
    if (!items) return;
    const list = items.map((item) => ({ item, at: parseTs(item.shipped_at) ?? 0 }))
      .sort((a, b) => a.at - b.at || (a.item.id < b.item.id ? -1 : 1)).slice(-MAX_GROWTH);
    const keep = new Set(list.map((x) => x.item.id));
    let changed = !this.seeded;
    for (const [id, p] of this.plants) {
      if (keep.has(id)) continue;
      for (const c of p.cells) this.taken.delete(c);
      this.plants.delete(id);
      this.refused.clear();
      changed = true;
    }
    let born = 0;
    for (const { item, at } of list) {
      const fresh = now - at < FRESH;
      const old = this.plants.get(item.id);
      if (old) {
        old.item = item;
        if (old.fresh !== fresh) {
          old.fresh = fresh;
          old.tint = this.tint(old);
          changed = true;
        }
        continue;
      }
      const p = this.refused.has(item.id) ? null : this.plant(item, at, fresh);
      if (!p) {
        this.refused.add(item.id);
        continue;
      }
      if (animate && this.seeded) {
        p.age = -Math.min(MAX_WAIT, born++ * STAGGER);
        this.moving = true;
      }
      this.plants.set(item.id, p);
      changed = true;
    }
    this.seeded = true;
    if (!changed) return;
    this.order = [...this.plants.values()];
    this.draw();
  }

  tick(dt: number): void {
    if (this.moving) {
      this.moving = false;
      for (const p of this.order) if (p.age < GROW) {
        p.age += dt;
        if (p.age < GROW) this.moving = true;
      }
    } else if (this.hovered === this.lit) return;
    this.lit = this.hovered;
    this.draw();
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.InstancedMesh)) return;
      o.geometry.dispose();
      o.dispose();
    });
    // The kit owns all other materials.
    this.pick.material.dispose();
  }

  // ------------------------------------------------------------------ places
  private deckOf(item: ShippedItem): number {
    const { decks } = this.layout;
    const name = item.company?.trim().toLowerCase();
    const at = decks.findIndex((d) => d.wings.some((w) => w.name === item.project));
    return at >= 0 ? at : decks.findIndex((d) => d.company.toLowerCase() === name);
  }

  private plant(item: ShippedItem, at: number, fresh: boolean): Plant | null {
    const deck = this.deckOf(item);
    if (deck < 0) return null;
    const r = rng(hash(item.id));
    const shape = r() < 0.64 ? 0 : 1;
    const scale = this.layout.campus ? 0.56 + r() * 0.36 : 0.4 + r() * 0.14;
    const p: Plant = { item, at, fresh, deck, pos: new THREE.Vector3(), yaw: r() * 6.283, scale, shape, tint: new THREE.Color(), route: [], cells: [], age: GROW };
    const d = this.layout.decks[deck];
    if (!(this.loft ? this.root(p, d, r) : this.trace(p, d, r))) return null;
    p.tint = this.tint(p);
    return p;
  }

  /** A free spot for a tree: near the rim of the deck, or on the rim itself when there is no board around it. */
  private root(p: Plant, d: DeckLayout, r: () => number): boolean {
    const { campus } = this.layout;
    for (let i = 0; i < TRIES; i++) {
      const out = campus ? d.radius + 1 + r() ** 1.5 * 8 : d.radius - 0.55 - r() * 0.17;
      const pos = polar(r() * 6.283, out).add(d.origin).setY(this.ground);
      // A full ground lets the trees stand closer.
      const gap = (campus ? 1.25 : 0.62) * Math.max(0.5, 0.985 ** i);
      if (!this.free(pos, d, campus ? 0.85 : 0.35, !campus)) continue;
      if (this.someTree((q) => Math.hypot(q.x - pos.x, q.z - pos.z) < gap)) continue;
      p.pos = pos;
      return true;
    }
    return false;
  }

  private someTree(near: (pos: THREE.Vector3) => boolean): boolean {
    for (const q of this.plants.values()) if (near(q.pos)) return true;
    return false;
  }

  /** A way out from the rim, as on a circuit board: straight, then a step at 45 degrees, then straight again. */
  private trace(p: Plant, d: DeckLayout, r: () => number): boolean {
    const { campus } = this.layout;
    for (let i = 0; i < TRIES; i++) {
      const a = r() * 6.283;
      // A full rim sends the next traces out from farther away.
      const start = d.radius + (campus ? 0.35 : 1.2) + (i > TRIES / 2 ? r() * 4 : 0);
      const lengths = [0.7 + r() * (campus ? 3.2 : 2.6), (0.4 + r() * 0.8) * Math.SQRT1_2, 0.7 + r() * r() * (campus ? 8 : 4)];
      const out = polar(a, 1);
      const side = polar(a + (r() < 0.5 ? 1 : -1) * (Math.PI / 2), 1);
      const route = [polar(a, start).add(d.origin).setY(this.ground)];
      const go = (dx: number, ds: number) => route.push(route[route.length - 1].clone().addScaledVector(out, dx).addScaledVector(side, ds));
      go(lengths[0], 0);
      go(lengths[1], lengths[1]);
      go(lengths[2], 0);
      const points = along(route, CELL * 0.8);
      if (!points.every((q) => this.free(q, d, 0.3, false))) continue;
      const cells = [...new Set(points.map(cellOf))];
      if (cells.some((c) => this.taken.has(c) || (i < TRIES * 0.7 && AROUND.some((n) => this.taken.has(c + n))))) continue;
      for (const c of cells) this.taken.add(c);
      Object.assign(p, { route, cells, pos: route[LEGS].clone() });
      return true;
    }
    return false;
  }

  /** True when nothing else stands within `room` of this point, and no other deck is nearer to it. */
  private free(at: THREE.Vector3, home: DeckLayout, room: number, onDeck: boolean): boolean {
    const { campus, decks, pads } = this.layout;
    const from = (o: THREE.Vector3) => Math.hypot(at.x - o.x, at.z - o.z);
    const middle = Math.hypot(at.x, at.z);
    if (middle > this.reach - room) return false;
    if (pads.some((p) => from(p.pos) < PAD_RAIL + 0.3 + room)) return false;
    if (onDeck) return true;
    const rim = from(home.origin) - home.radius;
    for (const d of decks) {
      const gap = from(d.origin) - d.radius;
      if (gap < Math.min(room, 0.34) || gap < rim - 1e-6) return false;
      if (d !== home && gap < room) return false;
      if (!campus) continue;
      // The bridge goes straight from the hub to the middle of the deck.
      const [dx, dz] = [Math.sin(d.theta), Math.cos(d.theta)];
      if (at.x * dx + at.z * dz > 0 && Math.abs(at.x * dz - at.z * dx) < BRIDGE_WIDTH / 2 + room && middle < d.origin.length()) return false;
    }
    return !campus || (middle > HUB_RADIUS + room && Math.hypot(at.x, at.z - TERRACE.z) > TERRACE.r + room);
  }

  // ------------------------------------------------------------------ picture
  private tint(p: Plant): THREE.Color {
    const h = hash(`${p.item.id}~`);
    if (this.loft) return new THREE.Color(p.fresh ? BLOSSOM[h % BLOSSOM.length] : GREENS[h % GREENS.length]);
    return new THREE.Color(COOL).lerp(new THREE.Color(this.colors[p.deck]), 0.15 + (h % 50) / 100);
  }

  private draw(): void {
    if (this.loft) this.drawTrees();
    else this.drawTraces();
    this.pick.count = this.order.length;
    this.pick.instanceMatrix.needsUpdate = true;
    this.pick.boundingSphere = null;
  }

  private drawTrees(): void {
    const [trunks, ...crowns] = this.props;
    const n = [0, 0];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const white = new THREE.Color('#ffffff');
    this.order.forEach((p, i) => {
      const k = Math.max(0.001, p.scale * spring(p.age / GROW) * (p.item.id === this.hovered ? 1.14 : 1));
      m.compose(p.pos, q.setFromAxisAngle(UP, p.yaw), s.setScalar(k));
      trunks.set(i, m, white);
      crowns[p.shape].set(n[p.shape]++, m, p.tint);
      this.pick.setMatrixAt(i, m);
    });
    trunks.commit(this.order.length);
    crowns.forEach((c, i) => c.commit(n[i]));
  }

  private drawTraces(): void {
    const [lines, nodes] = this.props;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const color = new THREE.Color();
    const head = new THREE.Vector3();
    this.order.forEach((p, i) => {
      const u = THREE.MathUtils.clamp(p.age / GROW, 0, 1);
      const lens = p.route.slice(1).map((b, k) => b.distanceTo(p.route[k]));
      let left = lens.reduce((a, b) => a + b, 0) * (1 - (1 - u) ** 3);
      // A bright pulse runs out with the head and then goes down.
      const flash = 1 + Math.sin(Math.PI * u) * 2.2;
      const gain = (p.fresh ? 1.25 : 0.7) * flash * (p.item.id === this.hovered ? 1.9 : 1);
      color.copy(p.tint).multiplyScalar(gain);
      head.copy(p.route[0]);
      for (let k = 0; k < LEGS; k++) {
        const [from, to] = [p.route[k], p.route[k + 1]];
        const len = Math.min(left, lens[k]);
        left -= len;
        if (len > 0) head.copy(from).lerp(to, len / lens[k]);
        q.setFromAxisAngle(UP, Math.atan2(to.x - from.x, to.z - from.z));
        lines.set(i * LEGS + k, m.compose(from, q, s.set(1, 1, Math.max(0.001, len))), color);
      }
      const size = Math.max(0.001, Math.min(1, u * 5)) * (p.fresh ? 1.2 : 1) * (p.item.id === this.hovered ? 1.3 : 1);
      m.compose(head, q, s.set(size, 1, size));
      nodes.set(i, m, color.multiplyScalar(1.7));
      this.pick.setMatrixAt(i, m);
    });
    lines.commit(this.order.length * LEGS);
    nodes.commit(this.order.length);
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/** From 0 over 1.08 to 1. */
function spring(t: number): number {
  const u = THREE.MathUtils.clamp(t, 0, 1);
  return u < 0.65 ? 1.08 * (1 - (1 - u / 0.65) ** 3) : 1.08 - 0.08 * THREE.MathUtils.smoothstep(u, 0.65, 1);
}

/** Points on a line with corners, never farther apart than `step`. */
function along(route: THREE.Vector3[], step: number): THREE.Vector3[] {
  const out = [route[0]];
  for (let i = 1; i < route.length; i++) {
    const n = Math.ceil(route[i].distanceTo(route[i - 1]) / step);
    for (let k = 1; k <= n; k++) out.push(route[i - 1].clone().lerp(route[i], k / n));
  }
  return out;
}

/** The plain is far smaller than this many squares. */
const ROW = 4096;
const cellOf = (p: THREE.Vector3) => (Math.round(p.x / CELL) + ROW / 2) * ROW + Math.round(p.z / CELL) + ROW / 2;
const AROUND = [-1, 1, -ROW, ROW];

// ------------------------------------------------------------------ shapes, with the foot at y = 0
const trunk = () => new Batch().cyl('wood', WALNUT, 0.05, 0.085, 0.8, { y: 0.4 }, 8);
const roundTree = () => new Batch().ball('matte', '#ffffff', 0.58, { y: 1.18, sy: 1.08 }, 14).ball('matte', '#e9ecdf', 0.34, { x: 0.3, y: 0.94, z: 0.16 }, 10);
const cypress = () => new Batch().ball('matte', '#ffffff', 0.36, { y: 1.12, sy: 2.1 }, 12);
/** One unit long, from the origin toward +z. */
const line = () => new Batch().box('glow', '#ffffff', 0.05, 0.004, 1, { y: 0.014, z: 0.5 });
const node = () => new Batch().cyl('glow', '#ffffff', 0.085, 0.085, 0.008, { y: 0.016 }, 12).add(sector(0.15, 0.19, 0, Math.PI * 2, 20), 'glow', '#ffffff', { y: 0.016, gain: 0.6 });
