import * as THREE from 'three';
import type { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Company, CompanyGroup } from '../model/company';
import { hash } from '../model/format';
import { Batch, boxUv, sector, sectorSlab } from './batch';
import { companyPlate } from './board';
import { ringGlow } from './dais';
import { BRASS, fig, hedge, PLASTER, roundTable, sofa, WALNUT, WOOD } from './furniture';
import { dust, loungeFurniture, polishedFloor, type Scenery } from './grounds';
import type { Kit } from './kit';
import { BRIDGE_WIDTH, HUB_HEIGHT, HUB_RADIUS, PLAZA_RING, pocketZ, polar, TERRACE, type DeckLayout, type Layout } from './layout';
import { rng } from './textures';

/** Floor level around the decks: a slate plain in one theme, a model board in the other. */
const GROUND = { obsidian: -1.7, loft: -3.3 };
const GOLD = '#ffbe55';
const CARRIERS = 7;

interface Deck {
  layout: DeckLayout;
  accent: string;
  /** Beacon, plaza ring and bridge lights share it, so the whole path tells the status. */
  status: THREE.MeshBasicMaterial;
  halo: THREE.MeshBasicMaterial;
  beacon: THREE.Group;
  plate: THREE.Mesh;
  /** Half of the arc that the name covers. */
  plateHalf: number;
  path: THREE.CurvePath<THREE.Vector3>;
  length: number;
  gates: number;
  running: number;
  level: number;
  hover: number;
}

/** The portfolio: the founder's hub in the middle, one deck per company and the bridges between them. */
export class Campus implements Scenery {
  readonly group = new THREE.Group();
  readonly pickables: THREE.Mesh[] = [];
  private decks: Deck[] = [];
  private mirror: Reflector | null = null;
  private reflect = true;
  private motes: THREE.Points;
  private carriers: THREE.InstancedMesh;
  highlighted: string | null = null;

  constructor(private kit: Kit, layout: Layout, colors: string[]) {
    const loft = kit.spec.name === 'loft';
    this.land(layout, loft);
    this.hub(layout, loft);
    const halo = ringGlow();
    for (const d of layout.decks) this.decks.push(this.deck(d, colors[d.index], halo, loft));

    if (!loft) {
      const discs = layout.decks.map((d) => new THREE.CircleGeometry(d.radius - 0.05, 72).translate(d.origin.x, -d.origin.z, 0));
      this.mirror = polishedFloor(mergeGeometries(discs), layout.radius * 3);
      discs.forEach((g) => g.dispose());
      this.group.add(this.mirror);
    }
    this.motes = dust(kit, layout.radius, 420);
    this.group.add(this.motes);

    this.carriers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.07, 0.4), new THREE.MeshBasicMaterial(), this.decks.length * CARRIERS);
    this.carriers.frustumCulled = false;
    for (let i = 0; i < this.carriers.count; i++) this.carriers.setColorAt(i, new THREE.Color());
    this.group.add(this.carriers);
  }

  // ------------------------------------------------------------------ land
  private land(layout: Layout, loft: boolean): void {
    const { kit } = this;
    const R = layout.radius;
    const y = GROUND[kit.spec.name];
    const b = new Batch();
    if (loft) {
      // An architect's model: every tower stands on one round board.
      const edge = R + 2.6;
      b.cyl('matte', '#eadcc3', edge, edge, 0.5, { y: y - 0.25 }, 128);
      b.torus('matte', PLASTER, edge, 0.12, { y: y - 0.04, rx: Math.PI / 2 }, Math.PI * 2, 128);
      b.cyl('matte', '#d99a78', edge - 1.2, edge - 1.5, 2.6, { y: y - 1.8 }, 128);
      b.cyl('matte', '#efe2cd', edge - 0.6, edge - 0.6, 0.4, { y: y - 3.3 }, 128);
      b.cyl('matte', '#c9805f', edge - 2.6, edge - 3.4, 16, { y: y - 11.5 }, 128);
      for (const [r, w] of [[edge - 0.8, 0.09], [HUB_RADIUS + 2.4, 0.06]]) b.add(sector(r - w, r, 0, Math.PI * 2, 128), 'metal', BRASS, { y: y + 0.006 });
      // Round trees on the board, clear of the towers and the terrace.
      const r = rng(31);
      for (let i = 0, made = 0; i < 260 && made < 34; i++) {
        const p = polar(r() * 6.283, HUB_RADIUS + 1.5 + r() * (edge - HUB_RADIUS - 2.6));
        if (layout.decks.some((d) => p.distanceTo(d.origin) < d.radius + 0.9 || Math.abs(Math.sin(Math.atan2(p.x, p.z) - d.theta)) * p.length() < 2 && p.distanceTo(d.origin) < d.origin.length())) continue;
        if (Math.hypot(p.x, p.z - TERRACE.z) < TERRACE.r + 1.3) continue;
        made++;
        const s = 0.8 + r() * 0.8;
        b.at({ x: p.x, y, z: p.z, s }, () => {
          b.cyl('wood', WALNUT, 0.06, 0.09, 0.8, { y: 0.4 }, 8);
          b.ball('matte', ['#7fa463', '#94b573', '#6b9358', '#d8a25f'][made % 4], 0.62, { y: 1.2, sy: 1.1 }, 14);
        });
      }
      // The skylight frame. It only casts shadows.
      const [sx, sy, sz] = kit.spec.key.position;
      const bars = new Batch();
      const half = R * 1.5;
      for (let i = -Math.ceil(half / 4.1); i * 4.1 <= half; i++) bars.box('matte', '#fff', 0.24, 0.12, half * 2, { x: i * 4.1 });
      for (let i = -Math.ceil(half / 3.3); i * 3.3 <= half; i++) bars.box('matte', '#fff', half * 2, 0.12, i % 2 ? 0.13 : 0.32, { z: i * 3.3 });
      const caster = new THREE.Mesh([...bars.geometries().values()][0], new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
      caster.position.set(sx * 0.42, sy * 0.42, sz * 0.42);
      caster.rotation.y = 0.42;
      caster.castShadow = true;
      this.group.add(caster);
    } else {
      const plane = new THREE.CircleGeometry(R + 110, 72).rotateX(-Math.PI / 2).toNonIndexed();
      boxUv(plane, 1);
      // Darker and calmer than the decks, so the companies carry the picture.
      const floor = new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ map: kit.floor.map, color: '#66718a', roughness: 0.96, metalness: 0 }));
      floor.position.y = y;
      floor.receiveShadow = true;
      this.group.add(floor);
      const cool = '#2a7fae';
      const seg = (a: number, r0: number, r1: number, w: number, gain: number) => {
        const m = (r0 + r1) / 2;
        b.box('glow', cool, w, 0.003, r1 - r0, { x: Math.sin(a) * m, y: y + 0.014, z: Math.cos(a) * m, ry: a, gain });
      };
      for (const [r, w, gain] of [[HUB_RADIUS + 1.6, 0.05, 0.9], [HUB_RADIUS + 3.4, 0.035, 0.6], [R + 1.5, 0.08, 0.85], [R + 2.4, 0.04, 0.5]]) {
        b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 200), 'glow', cool, { y: y + 0.014, gain });
      }
      const r = rng(21);
      for (let i = 0; i < 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        const fade = 0.35 + r() * 0.4;
        const r1 = R + 3 + r() * 6;
        const da = (r() - 0.5) * 0.12;
        const r2 = r1 + 4 + r() * 22;
        seg(a, R + 1.5, r1, 0.04, fade);
        b.add(sector(r1 - 0.02, r1 + 0.02, a + da / 2, Math.abs(da), 8), 'glow', cool, { y: y + 0.014, gain: fade });
        seg(a + da, r1, r2, 0.04, fade * 0.7);
        b.cyl('glow', cool, 0.12, 0.12, 0.008, { x: Math.sin(a + da) * r2, y: y + 0.014, z: Math.cos(a + da) * r2, gain: fade * 1.8 }, 10);
      }
    }
    this.group.add(b.build(kit.mats));
  }

  // ------------------------------------------------------------------ hub
  private hub(layout: Layout, loft: boolean): void {
    const { kit } = this;
    const base = GROUND[kit.spec.name];
    const h = HUB_HEIGHT - base;
    const b = new Batch();
    const tops: THREE.BufferGeometry[] = [];
    for (const [r, z] of [[HUB_RADIUS, 0], [TERRACE.r, TERRACE.z]]) {
      const drop = loft ? 0.5 : h;
      tops.push(new THREE.CylinderGeometry(r, r, drop, 96).toNonIndexed().translate(0, HUB_HEIGHT - drop / 2, z));
      b.torus(loft ? 'matte' : 'metal', loft ? PLASTER : '#c79a45', r, loft ? 0.1 : 0.035, { y: HUB_HEIGHT - 0.05, z, rx: Math.PI / 2 }, Math.PI * 2, 96);
      if (loft) {
        b.cyl('matte', '#efe2cd', r - 0.02, r - 0.02, 0.7, { y: HUB_HEIGHT - 0.8, z }, 96);
        b.add(sectorSlab(r - 0.03, r + 0.02, 0, Math.PI * 1.9999, 0.07, 0.01), 'metal', BRASS, { y: HUB_HEIGHT - 0.98, z });
        b.cyl('matte', '#e2a786', r - 0.6, r - 0.7, h - 1.1, { y: base + (h - 1.1) / 2, z }, 96);
        const n = Math.round(r * 3.3);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          b.at({ x: Math.sin(a) * (r - 0.64), y: base + 1, z: z + Math.cos(a) * (r - 0.64), ry: a }, () => niche(b));
        }
        b.add(sector(r - 0.42, r - 0.38, 0, Math.PI * 2, 96), 'metal', BRASS, { y: HUB_HEIGHT + 0.005, z });
      } else {
        b.add(band(r + 0.012, 0.05), 'glow', GOLD, { y: HUB_HEIGHT - 0.2, z, gain: 1.8 });
        b.add(band(r + 0.012, 0.03), 'glow', GOLD, { y: base + 0.1, z, gain: 1.2 });
        for (let i = 0, n = Math.round(r * 5); i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          b.box('satin', '#26344a', 0.12, h - 0.5, 0.08, { x: Math.sin(a) * r, y: base + h / 2 - 0.12, z: z + Math.cos(a) * r, ry: a }, 0.02);
        }
      }
    }
    const top = mergeGeometries(tops.map((g) => { for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); return g; }));
    tops.forEach((g) => g.dispose());
    boxUv(top, 1);
    const floor = new THREE.Mesh(top, kit.floor);
    floor.receiveShadow = floor.castShadow = true;
    this.group.add(floor);

    // A balustrade that opens at each bridge and at the terrace.
    const doors = [...layout.decks.map((d) => ({ at: d.theta, half: 0.19 })), { at: 0, half: 0.62 }]
      .map((x) => ({ ...x, at: ((x.at % 6.2832) + 6.2832) % 6.2832 })).sort((p, q) => p.at - q.at);
    doors.forEach((d, i) => {
      const next = doors[(i + 1) % doors.length];
      const from = d.at + d.half;
      const span = (next.at - next.half + (i === doors.length - 1 ? Math.PI * 2 : 0)) - from;
      if (span > 0.08) rail(b, loft, HUB_RADIUS - 0.16, from, span, HUB_HEIGHT);
    });
    const rim = Math.acos((TERRACE.z ** 2 + TERRACE.r ** 2 - HUB_RADIUS ** 2) / (2 * TERRACE.z * TERRACE.r));
    b.at({ z: TERRACE.z }, () => rail(b, loft, TERRACE.r - 0.16, Math.PI + rim + 0.1, Math.PI * 2 - rim * 2 - 0.2, HUB_HEIGHT));
    // A line on the floor from each bridge to the dais.
    for (const d of layout.decks) {
      const color = kit.spec.companies[d.index % kit.spec.companies.length];
      const m = (HUB_RADIUS + 3.4) / 2;
      b.box(loft ? 'satin' : 'glow', color, loft ? 0.3 : 0.05, 0.005, HUB_RADIUS - 3.5, { x: Math.sin(d.theta) * m, y: HUB_HEIGHT + 0.005, z: Math.cos(d.theta) * m, ry: d.theta, gain: loft ? 1 : 1.4 });
    }
    for (const s of [-1, 1]) b.at({ x: s * 4.9, y: HUB_HEIGHT, z: 2.5 }, () => fig(b, kit, 6 + s, 1.7));
    this.group.add(b.build(kit.mats));
    const lounge = loungeFurniture(kit);
    lounge.position.y = HUB_HEIGHT;
    this.group.add(lounge);
  }

  // ------------------------------------------------------------------ one company
  private deck(d: DeckLayout, accent: string, haloMap: THREE.Texture, loft: boolean): Deck {
    const { kit } = this;
    const R = d.radius;
    const base = GROUND[kit.spec.name];
    const g = new THREE.Group();
    g.position.copy(d.origin);
    this.group.add(g);
    const inward = d.theta + Math.PI;

    const drop = loft ? 0.5 : -base;
    const disc = new THREE.CylinderGeometry(R, R, drop, 112).toNonIndexed().translate(0, -drop / 2, 0);
    boxUv(disc, 1);
    const floor = new THREE.Mesh(disc, kit.floor);
    floor.receiveShadow = floor.castShadow = true;
    g.add(floor);

    const b = new Batch();
    if (loft) {
      b.torus('matte', PLASTER, R, 0.1, { y: -0.06, rx: Math.PI / 2 }, Math.PI * 2, 112);
      b.cyl('matte', '#f3e7d3', R - 0.02, R - 0.02, 1.2, { y: -0.95 }, 112);
      b.add(sectorSlab(R - 0.04, R + 0.05, 0, Math.PI * 1.9999, 0.1, 0.02), 'satin', accent, { y: -1.62 });
      b.cyl('matte', '#e2a786', R - 0.8, R - 0.9, -base - 1.55, { y: (base - 1.55) / 2 }, 112);
      const n = Math.round(R * 3.1);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        b.at({ x: Math.sin(a) * (R - 0.85), y: base + 0.75, z: Math.cos(a) * (R - 0.85), ry: a }, () => niche(b));
      }
      for (const [r, w] of [[PLAZA_RING - 0.42, 0.03], [PLAZA_RING + 0.42, 0.03], [R - 0.45, 0.05]]) b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 96), 'metal', BRASS, { y: 0.004 });
    } else {
      b.torus('metal', '#8895a9', R, 0.035, { y: -0.03, rx: Math.PI / 2 }, Math.PI * 2, 112);
      b.add(band(R + 0.012, 0.07), 'glow', accent, { y: -0.16, gain: kit.spec.glowGain * 0.85 });
      b.add(band(R + 0.012, 0.025), 'glow', accent, { y: base + 0.08, gain: kit.spec.glowGain * 0.55 });
      for (const [r, w, gain] of [[PLAZA_RING - 0.45, 0.018, 0.55], [PLAZA_RING + 0.45, 0.018, 0.55], [R - 0.35, 0.03, 0.7]]) b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 112), 'glow', accent, { y: 0.006, gain });
    }
    // The walk from the plaza to the bridge
    const walk = (R + PLAZA_RING + 0.45) / 2;
    const len = R - PLAZA_RING - 0.45;
    b.at({ ry: inward }, () => {
      if (loft) {
        b.box('fabric', new THREE.Color(accent).lerp(new THREE.Color('#f6ead6'), 0.5), 1.3, 0.016, len, { y: 0.008, z: walk }, 0.005);
        for (const s of [-1, 1]) b.box('fabric', '#fbf3e4', 0.06, 0.018, len, { x: s * 0.52, y: 0.0095, z: walk });
      } else for (const s of [-1, 0, 1]) b.box('glow', accent, s ? 0.03 : 0.015, 0.004, len, { x: s * 0.72, y: 0.008, z: walk, gain: s ? 1.1 : 0.6 });
    });
    this.plaza(b, accent, loft);
    this.garden(b, d, accent, loft);
    g.add(b.build(kit.mats));

    const status = new THREE.MeshBasicMaterial();
    const halo = new THREE.MeshBasicMaterial({ map: haloMap, transparent: true, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending });
    const glow = new THREE.Mesh(sector(0.9, 3.6, 0, Math.PI * 2, 64), halo);
    glow.position.y = 0.03;
    glow.renderOrder = 2;
    g.add(glow, new THREE.Mesh(sectorSlab(1.42, 1.54, 0, Math.PI * 1.9999, 0.06, 0.01), status));
    if (!loft) {
      // Light that spills from under the deck
      const spill = new THREE.Mesh(sector(R - 1.2, R + 4.2, 0, Math.PI * 2, 96), new THREE.MeshBasicMaterial({ map: haloMap, color: accent, transparent: true, opacity: 0.34, depthWrite: false, blending: THREE.AdditiveBlending }));
      spill.position.y = base + 0.02;
      g.add(spill);
    }

    const beacon = new THREE.Group();
    beacon.position.y = loft ? 2.62 : 2.75;
    beacon.add(new THREE.Mesh(loft ? new THREE.SphereGeometry(0.24, 24, 16) : new THREE.OctahedronGeometry(0.3), status));
    if (!loft) {
      for (const [r, tilt] of [[0.52, 0.5], [0.68, -0.35]]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.014, 6, 48), status);
        ring.rotation.x = Math.PI / 2 + tilt;
        beacon.add(ring);
      }
    }
    g.add(beacon);
    this.bridge(d, status, accent, loft);

    // The name rides on the rim and always faces the visitor.
    const arc = Math.min(8.8, R * 0.76);
    const plate = new THREE.Mesh(
      new THREE.CylinderGeometry(R + 0.03, R + 0.03, arc / 8, 48, 1, true, -arc / R / 2, arc / R),
      new THREE.MeshBasicMaterial({ map: companyPlate(d.company, kit.spec.name, accent), transparent: true, depthWrite: false, fog: true }),
    );
    if (!loft) (plate.material as THREE.MeshBasicMaterial).color.setScalar(1.25);
    plate.position.y = loft ? -0.96 : -0.83;
    plate.renderOrder = 3;
    g.add(plate);

    const pick = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.05, R + 0.05, 1.7, 48).translate(0, -0.88, 0), new THREE.MeshBasicMaterial({ visible: false }));
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 3, 16).translate(0, 1.5, 0), pick.material);
    pick.userData = mast.userData = { type: 'company', company: d.company };
    this.pickables.push(pick, mast);
    g.add(pick, mast);

    const path = new THREE.CurvePath<THREE.Vector3>();
    const [from, edge, landing, to] = d.ring.bridge!;
    path.add(new THREE.LineCurve3(from, edge));
    path.add(new THREE.LineCurve3(edge, landing));
    path.add(new THREE.LineCurve3(landing, to));
    return { layout: d, accent, status, halo, beacon, plate, plateHalf: arc / R / 2, path, length: path.getLength(), gates: 0, running: 0, level: 0, hover: 0 };
  }

  /** The middle of a company deck: two low steps and the mast of the beacon. */
  private plaza(b: Batch, accent: string, loft: boolean): void {
    for (const [i, r] of [1.4, 0.95].entries()) {
      b.cyl('satin', loft ? ['#f3e9d9', '#fffaf0'][i] : ['#1c2738', '#28374e'][i], r - 0.02, r, 0.12, { y: 0.06 + i * 0.12 }, 64);
      if (loft) b.torus('metal', BRASS, r - 0.01, 0.012, { y: 0.1 + i * 0.12, rx: Math.PI / 2 }, Math.PI * 2, 64);
    }
    if (loft) {
      b.cyl('metal', BRASS, 0.035, 0.06, 2.1, { y: 1.28 }, 14);
      b.torus('metal', BRASS, 0.3, 0.018, { y: 2.62 }, Math.PI * 2, 32);
      b.torus('metal', BRASS, 0.3, 0.018, { y: 2.62, ry: Math.PI / 2 }, Math.PI * 2, 32);
      // A pennant in the company color
      b.box('satin', accent, 0.8, 0.4, 0.014, { x: 0.45, y: 1.9 });
      b.add(new THREE.CylinderGeometry(0.2, 0.2, 0.014, 3), 'satin', accent, { x: 0.93, y: 1.9, rx: Math.PI / 2 });
    } else {
      b.cyl('metal', '#8c97a8', 0.03, 0.09, 1.9, { y: 1.18 }, 14);
      b.torus('metal', '#8c97a8', 0.22, 0.02, { y: 2.12, rx: Math.PI / 2 }, Math.PI * 2, 32);
      for (let i = 0; i < 3; i++) b.torus('glow', accent, 0.1 + i * 0.012, 0.007, { y: 1.8 - i * 0.45, rx: Math.PI / 2, gain: 1.5 }, Math.PI * 2, 24);
    }
  }

  /** The free arc on both sides of the bridge: a pocket lounge, then trees, hedges and benches. */
  private garden(b: Batch, d: DeckLayout, accent: string, loft: boolean): void {
    const { kit } = this;
    const seed = hash(d.company) % 50;
    const z = pocketZ(d);
    b.at({ ry: d.lounge.theta }, () => b.at({ z }, () => {
      if (loft) {
        b.cyl('fabric', '#e9cfa6', 1.75, 1.75, 0.02, { y: 0.011 }, 48);
        b.add(sector(1.5, 1.6, 0, Math.PI * 2, 48), 'fabric', accent, { y: 0.024 });
      } else {
        b.cyl('fabric', '#18212f', 1.75, 1.75, 0.02, { y: 0.014 }, 48);
        b.add(sector(1.71, 1.75, 0, Math.PI * 2, 64), 'glow', '#ffb765', { y: 0.027, gain: 1.1 });
      }
      b.at({ z: 0.9, ry: Math.PI }, () => sofa(b, kit, 2.25));
      b.at({ z: -0.35 }, () => roundTable(b, kit, 0.42, 0.38));
      b.at({ x: 1.6, z: 0.9 }, () => fig(b, kit, seed + 2, 1.5));
    }));
    const clear = (a: number) => Math.abs(Math.atan2(Math.sin(a - d.lounge.theta), Math.cos(a - d.lounge.theta))) > 0.52;
    for (const f of d.free) {
      const room = f.to - f.from - 0.16;
      const n = Math.max(1, Math.round(room / 0.46));
      for (let i = 0; i < n; i++) {
        const a = f.from + 0.08 + ((i + 0.5) * room) / n;
        if (!clear(a)) continue;
        const at = (r: number, fn: () => void) => b.at({ x: Math.sin(a) * r, z: Math.cos(a) * r, ry: a }, fn);
        at(d.outer - 0.35, () => fig(b, kit, seed + i * 3, 1.9));
        if (i % 2) at(d.inner + 1.5, () => fig(b, kit, seed + i, 1.3));
        else {
          at(d.inner + 2.6, () => hedge(b, kit, 1.9, seed + i));
          at(d.inner + 1.5, () => {
            b.box(loft ? 'wood' : 'satin', loft ? WOOD : '#2a374b', 1.5, 0.08, 0.44, { y: 0.42 }, 0.03);
            for (const x of [-0.58, 0.58]) b.box(loft ? 'metal' : 'satin', loft ? BRASS : '#141c28', 0.07, 0.4, 0.38, { x, y: 0.2 }, 0.01);
            if (!loft) b.box('glow', accent, 1.3, 0.012, 0.012, { y: 0.36, z: -0.21, gain: 1.2 });
          });
        }
      }
    }
  }

  private bridge(d: DeckLayout, status: THREE.Material, accent: string, loft: boolean): void {
    const { kit } = this;
    const [, edge] = d.ring.bridge!;
    const z0 = HUB_RADIUS - 0.12;
    const z1 = Math.hypot(edge.x, edge.z) + 0.12;
    const run = z1 - z0;
    const L = Math.hypot(run, HUB_HEIGHT);
    const W = BRIDGE_WIDTH;
    const g = new THREE.Group();
    g.position.copy(polar(d.theta, (z0 + z1) / 2, HUB_HEIGHT / 2));
    g.rotation.set(Math.atan2(HUB_HEIGHT, run), d.theta, 0, 'YXZ');
    const b = new Batch();
    const lights = new Batch();
    if (loft) {
      // Timber planks on a stone viaduct
      const n = Math.round(L / 0.32);
      for (let i = 0; i < n; i++) b.box('wood', i % 3 ? WOOD : '#cf9860', W, 0.07, L / n - 0.025, { y: -0.03, z: -L / 2 + ((i + 0.5) * L) / n }, 0.012);
      b.add(viaduct(L - 0.1, -GROUND.loft + HUB_HEIGHT / 2 - 0.1, W - 0.3), 'matte', '#efe2cd', { y: -0.07 });
      for (const s of [-1, 1]) {
        const x = s * (W / 2 - 0.06);
        const posts = Math.max(3, Math.round(L / 1.3));
        for (let i = 0; i <= posts; i++) {
          b.cyl('wood', WALNUT, 0.035, 0.04, 0.8, { x, y: 0.4, z: -L / 2 + 0.12 + (i * (L - 0.24)) / posts }, 10);
          b.ball('metal', BRASS, 0.05, { x, y: 0.83, z: -L / 2 + 0.12 + (i * (L - 0.24)) / posts }, 10);
        }
        b.cyl('wood', WALNUT, 0.026, 0.026, L - 0.2, { x, y: 0.7, rx: Math.PI / 2 }, 8);
        b.cyl('metal', BRASS, 0.012, 0.012, L - 0.2, { x, y: 0.42, rx: Math.PI / 2 }, 6);
        lights.box('glow', '#fff', 0.07, 0.012, L - 0.2, { x: x - s * 0.13, y: 0.012 });
      }
    } else {
      b.box('gloss', '#131d2b', W - 0.3, 0.05, L, { y: -0.09 });
      b.box('glass', '#9fdcff', W - 0.1, 0.03, L, { y: -0.015 });
      const ribs = Math.round(L / 0.62);
      for (let i = 0; i <= ribs; i++) b.box('metal', '#66758c', W, 0.05, 0.05, { y: -0.045, z: -L / 2 + (i * L) / ribs });
      for (const s of [-1, 1]) {
        const x = s * (W / 2 - 0.04);
        b.box('metal', '#93a0b4', 0.07, 0.14, L, { x, y: -0.05 }, 0.015);
        b.box('glass', '#a8e2ff', 0.025, 0.66, L - 0.1, { x, y: 0.36 });
        b.box('metal', '#93a0b4', 0.045, 0.035, L, { x, y: 0.7 }, 0.01);
        lights.box('glow', '#fff', 0.028, 0.03, L, { x: x + s * 0.045, y: -0.03 });
        lights.box('glow', '#fff', 0.03, 0.008, L, { x: x - s * 0.15, y: 0.006 });
      }
      // Hoops make it a skybridge.
      const hoops = Math.max(2, Math.round(L / 1.9));
      for (let i = 0; i < hoops; i++) {
        const z = -L / 2 + ((i + 0.5) * L) / hoops;
        b.torus('metal', '#7d8ba0', W / 2, 0.032, { y: 0.7, z, sy: 1.9 }, Math.PI, 36);
        b.torus('glow', accent, W / 2 - 0.045, 0.009, { y: 0.7, z, sy: 1.9, gain: 1.1 }, Math.PI, 36);
      }
    }
    g.add(b.build(kit.mats));
    const strip = new THREE.Mesh([...lights.geometries().values()][0], status);
    g.add(strip);
    this.group.add(g);
  }

  // ------------------------------------------------------------------ state
  update(c: Company): void {
    for (const d of this.decks) {
      const g: CompanyGroup | undefined = c.companies.find((x) => x.name === d.layout.company);
      d.gates = g?.gates.length ?? 0;
      d.running = g?.running ?? 0;
    }
  }

  /** Point above the beacon, for the label of the company. */
  mast(company: string): THREE.Vector3 | null {
    const d = this.decks.find((x) => x.layout.company === company);
    return d ? d.layout.origin.clone().setY(3.5) : null;
  }

  face(camera: THREE.Camera): void {
    this.mirrorFor(camera);
    for (const d of this.decks) {
      const { origin, theta } = d.layout;
      const want = Math.atan2(camera.position.x - origin.x, camera.position.z - origin.z);
      // Step aside where the bridge would cover the letters.
      const door = theta + Math.PI;
      const off = Math.atan2(Math.sin(want - door), Math.cos(want - door));
      const room = d.plateHalf + (BRIDGE_WIDTH / 2 + 0.5) / d.layout.radius;
      const yaw = Math.abs(off) < room ? door + (off < 0 ? -room : room) : want;
      const turn = Math.atan2(Math.sin(yaw - d.plate.rotation.y), Math.cos(yaw - d.plate.rotation.y));
      d.plate.rotation.y += Math.abs(turn) > 2 ? turn : turn * 0.12;
    }
  }

  tick(dt: number, time: number): void {
    const { spec } = this.kit;
    const loft = spec.name === 'loft';
    this.motes.rotation.y = time * 0.004;
    this.motes.position.y = Math.sin(time * 0.13) * 0.3;
    const pulse = 0.72 + Math.sin(time * 2.4) * 0.28;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3();
    const amber = this.kit.glow(spec.glow.attention, 0.5 + pulse * 0.5);
    this.decks.forEach((d, k) => {
      const ease = Math.min(1, dt * 4);
      d.level += ((d.gates ? 1 : 0) - d.level) * ease;
      d.hover += ((this.highlighted === d.layout.company ? 1 : 0) - d.hover) * ease;
      d.status.color.copy(this.kit.glow(d.accent, (d.running ? 0.75 : 0.4) + d.hover * 0.5)).lerp(amber, d.level);
      d.halo.color.set(d.accent).lerp(new THREE.Color(spec.glow.attention), d.level);
      d.halo.opacity = (loft ? 0.2 : 0.16) + d.level * pulse * 0.34 + d.hover * 0.3;
      d.beacon.rotation.y = time * 0.5;
      d.beacon.scale.setScalar(1 + d.level * (pulse - 0.7) * 0.5 + d.hover * 0.15);

      // Dossiers ride to the founder while a decision waits. Otherwise a small sign of life while work runs.
      const active = d.gates ? Math.min(CARRIERS, 2 + d.gates * 2) : Math.min(2, d.running);
      const yaw = d.layout.theta + Math.PI;
      const color = d.gates ? this.kit.glow(spec.glow.attention, loft ? 1 : 0.95) : this.kit.glow(d.accent, 0.7);
      for (let i = 0; i < CARRIERS; i++) {
        const n = k * CARRIERS + i;
        if (i >= active) { this.carriers.setMatrixAt(n, m.makeScale(0, 0, 0)); continue; }
        const u = (time * (d.gates ? 2.6 : 1.7) / d.length + i / active) % 1;
        const p = d.path.getPoint(u);
        p.y += 0.16 + Math.sin(u * 20) * 0.02;
        const fade = Math.min(1, u * 9, (1 - u) * 9) * (d.gates ? 1 : 0.6);
        this.carriers.setMatrixAt(n, m.compose(p, q.setFromAxisAngle(up, yaw), one.setScalar(Math.max(0.001, fade))));
        this.carriers.setColorAt(n, color);
      }
    });
    this.carriers.instanceMatrix.needsUpdate = true;
    this.carriers.instanceColor!.needsUpdate = true;
  }

  setReflections(on: boolean): void {
    this.reflect = on;
  }

  /** From far away the mirror image is only a few pixels, so the second pass of the scene is not worth its cost. */
  private mirrorFor(camera: THREE.Camera): void {
    if (!this.mirror) return;
    const near = Math.min(...this.decks.map((d) => camera.position.distanceTo(d.layout.origin) / d.layout.radius));
    const strength = 1 - THREE.MathUtils.smoothstep(near, 3.4, 4.6);
    this.mirror.visible = this.reflect && strength > 0.001;
    (this.mirror.material as THREE.ShaderMaterial).uniforms.strength.value = strength;
  }

  dispose(): void {
    this.mirror?.dispose();
  }
}

const band = (r: number, h: number) => new THREE.CylinderGeometry(r, r, h, 128, 1, true);

function niche(b: Batch): void {
  b.box('matte', '#7d4a36', 0.8, 0.7, 0.14);
  b.cyl('matte', '#7d4a36', 0.4, 0.4, 0.14, { y: 0.35, rx: Math.PI / 2 }, 20);
}

function rail(b: Batch, loft: boolean, r: number, from: number, span: number, y: number): void {
  const seg = Math.max(4, Math.ceil(span * 14));
  const wall = (radius: number, h: number) => new THREE.CylinderGeometry(radius, radius, h, seg, 1, true, from, span);
  const middle = from + span / 2;
  if (loft) {
    b.add(sectorSlab(r - 0.07, r + 0.07, middle, span, 0.3, 0.02), 'matte', PLASTER, { y });
    b.add(sectorSlab(r - 0.03, r + 0.03, middle, span, 0.04, 0.01), 'metal', BRASS, { y: y + 0.62 });
  } else {
    b.add(wall(r, 0.56), 'glass', '#a8e2ff', { y: y + 0.3 });
    b.add(sectorSlab(r - 0.03, r + 0.03, middle, span, 0.04, 0.01), 'metal', '#93a0b4', { y: y + 0.58 });
    b.add(sector(r - 0.12, r - 0.09, middle, span, seg), 'glow', GOLD, { y: y + 0.006, gain: 1.2 });
  }
  const posts = Math.max(1, Math.round((span * r) / 1.1));
  for (let i = 0; i <= posts; i++) {
    const a = from + (span * i) / posts;
    b.cyl('metal', loft ? BRASS : '#93a0b4', 0.02, 0.024, 0.62, { x: Math.sin(a) * r, y: y + 0.31, z: Math.cos(a) * r }, 8);
  }
}

/** Two stone arches below a walkway of length `len`. The top sits at y = 0. */
function viaduct(len: number, height: number, width: number): THREE.BufferGeometry {
  const s = new THREE.Shape([new THREE.Vector2(-len / 2, 0), new THREE.Vector2(-len / 2, -height), new THREE.Vector2(len / 2, -height), new THREE.Vector2(len / 2, 0)]);
  const n = Math.max(1, Math.round(len / 3.1));
  const pitch = len / n;
  const half = pitch / 2 - 0.26;
  const spring = -0.5 - half;
  for (let i = 0; i < n; i++) {
    const x = -len / 2 + pitch * (i + 0.5);
    const hole = new THREE.Path();
    hole.moveTo(x - half, -height + 0.02);
    hole.lineTo(x - half, spring);
    hole.absarc(x, spring, half, Math.PI, 0, true);
    hole.lineTo(x + half, -height + 0.02);
    hole.closePath();
    s.holes.push(hole);
  }
  return new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: false, curveSegments: 14 }).translate(0, 0, -width / 2).rotateY(Math.PI / 2);
}
