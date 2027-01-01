import * as THREE from 'three';
import type { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ShowClock, type CelebrationReason } from '../model/celebration';
import type { Company, CompanyGroup } from '../model/company';
import { hash } from '../model/format';
import { tierLevel, type ProsperityTier } from '../model/prosperity';
import { Batch, boxUv, sector, sectorSlab } from './batch';
import { companyPlate } from './board';
import { ringGlow } from './dais';
import { atriumInlays, atriumScenery } from './atrium';
import { BRASS, fig, hedge, PLASTER, roundTable, sofa, WALNUT, WOOD } from './furniture';
import { CampusGrowth } from './growth';
import { dust, FloorWave, loungeFurniture, polishedFloor, WAVE_Y, type Scenery, type WavePatch } from './grounds';
import { deckSpots, type IdleSpot } from './idle';
import { QuotaJars } from './jars';
import type { Kit } from './kit';
import { buildPad } from './launch';
import { BRIDGE_WIDTH, gardenPlots, HUB_HEIGHT, HUB_RADIUS, PAD_RADIUS, PAD_RAIL, PLAZA_RING, pocketZ, polar, TERRACE, type DeckLayout, type LaunchPad, type Layout } from './layout';
import { attachProsperityAura, buildDeckTrim, buildMonument, type DeckTrim, type Monument } from './monuments';
import { swell } from './shine';
import type { T3UsageSnapshot } from '../types';

/** Floor level around the decks: a slate plain in one theme, a model board in the other. */
const GROUND = { obsidian: -1.7, loft: -3.3 };
const GOLD = '#ffbe55';
/** How far the model board goes out behind the outermost deck. */
const BOARD = 2.6;
const CARRIERS = 7;
const SPILL = 0.34;

interface Deck {
  layout: DeckLayout;
  accent: string;
  /** Beacon, plaza ring and bridge lights share it, so the whole path tells the status. */
  status: THREE.MeshBasicMaterial;
  halo: THREE.MeshBasicMaterial;
  /** Light from under the deck. Only the dark theme has it. */
  spill: THREE.MeshBasicMaterial | null;
  monument: Monument;
  trim: DeckTrim;
  plate: THREE.Mesh;
  path: THREE.CurvePath<THREE.Vector3>;
  length: number;
  gates: number;
  running: number;
  level: number;
  hover: number;
  /** 1 at a launch or a strike of the gong, and then it fades. */
  cheer: number;
  /** The celebration of the monument itself. */
  show: ShowClock;
  /** Angles that the name keeps clear of, with half of the arc that each one needs. */
  blocked: { at: number; half: number }[];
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
  readonly jars: QuotaJars;
  private wave: FloorWave;
  readonly pads: LaunchPad[];
  readonly growth: CampusGrowth;
  highlighted: string | null = null;
  /** The viewer wants less motion: a celebration is then only a soft light. */
  calm = false;

  constructor(private kit: Kit, layout: Layout, colors: string[]) {
    const loft = kit.spec.name === 'loft';
    this.land(layout, loft);
    this.jars = new QuotaJars(kit);
    this.hub(layout, loft);
    this.pads = layout.pads;
    const halo = ringGlow();
    for (const d of layout.decks) this.decks.push(this.deck(d, colors[d.index], halo, loft));

    if (!loft) {
      const discs = layout.decks.map((d) => new THREE.CircleGeometry(d.radius - 0.05, 72).translate(d.origin.x, -d.origin.z, 0));
      this.mirror = polishedFloor(mergeGeometries(discs), layout.radius * 3);
      discs.forEach((g) => g.dispose());
      this.group.add(this.mirror);
    }
    this.growth = new CampusGrowth(kit, layout, colors, GROUND[kit.spec.name], layout.radius + (loft ? BOARD - 0.2 : 14));
    this.group.add(this.growth.group);
    this.motes = dust(kit, layout.radius, 420);
    this.group.add(this.motes);

    this.carriers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.07, 0.4), new THREE.MeshBasicMaterial(), this.decks.length * CARRIERS);
    this.carriers.frustumCulled = false;
    for (let i = 0; i < this.carriers.count; i++) this.carriers.setColorAt(i, new THREE.Color());
    this.group.add(this.carriers);

    this.wave = this.floorWave(layout, loft);
    this.group.add(this.wave.mesh);
  }

  /** The plain, the hub with its terrace, and all decks with their departments. Each deck sleeps as one. */
  private floorWave(layout: Layout, loft: boolean): FloorWave {
    const R = layout.radius;
    const ring = (r0: number, r1: number, y: number, order: number, inlay = false): WavePatch => ({ geo: sector(r0, r1, 0, Math.PI * 2, 112).translate(0, y, 0), order, inlay });
    const patches: WavePatch[] = [
      ring(HUB_RADIUS, loft ? R + 2.5 : R + 9, GROUND[this.kit.spec.name] + 0.03, -1),
      ring(2.4, HUB_RADIUS, HUB_HEIGHT + WAVE_Y, -1),
      { geo: terraceShape().translate(0, HUB_HEIGHT + WAVE_Y, 0), order: -1 },
    ];
    if (loft) patches.push(ring(HUB_RADIUS - 0.45, HUB_RADIUS - 0.35, HUB_HEIGHT + WAVE_Y + 0.003, -1, true));
    layout.decks.forEach((d, i) => {
      const on = (p: WavePatch): WavePatch => ({ ...p, geo: p.geo.translate(d.origin.x, 0, d.origin.z) });
      patches.push(on(ring(0, d.radius - 0.02, WAVE_Y, i)));
      for (const w of d.wings) patches.push(on({ geo: sector(w.inner, w.outer, w.theta, w.span).translate(0, w.platform + WAVE_Y, 0), order: i }));
      if (loft) {
        for (const r of [PLAZA_RING - 0.42, PLAZA_RING + 0.42, d.radius - 0.45]) patches.push(on(ring(r - 0.05, r + 0.05, WAVE_Y + 0.003, -1, true)));
        for (const geo of atriumInlays(d, d.theta + Math.PI)) patches.push(on({ geo: geo.translate(0, WAVE_Y + 0.003, 0), order: -1, inlay: true }));
      }
    });
    return new FloorWave(this.kit, patches, 2.4, loft ? R + 2 : R + 8);
  }

  beat(): void {
    this.wave.beat();
  }

  rest(asleep: boolean, jump: boolean): void {
    this.wave.rest(asleep, jump);
  }

  /** The decks and the monuments show how well each company does. */
  setProsperity(tiers: Map<string, ProsperityTier>): void {
    for (const d of this.decks) {
      const level = tierLevel(tiers.get(d.layout.company) ?? 'seed');
      d.trim.setTier(level);
      d.monument.setTier?.(level);
    }
  }

  /** The lights of a company beat while its release goes up, or when the gong rings for it. */
  cheer(company: string): void {
    const d = this.deckOf(company);
    if (d) d.cheer = 1;
  }

  /** The monument plays its own celebration. During one, more news only joins it. False without a deck for this company. */
  celebrate(company: string, reason?: CelebrationReason): boolean {
    const d = this.deckOf(company);
    d?.show.start(reason);
    return !!d;
  }

  private deckOf(company: string): Deck | undefined {
    return this.decks.find((x) => x.layout.company === company);
  }

  // ------------------------------------------------------------------ land
  private land(layout: Layout, loft: boolean): void {
    const { kit } = this;
    const R = layout.radius;
    const y = GROUND[kit.spec.name];
    const b = new Batch();
    if (loft) {
      // An architect's model: every tower stands on one round board.
      const edge = R + BOARD;
      b.cyl('matte', '#eadcc3', edge, edge, 0.5, { y: y - 0.25 }, 128);
      b.torus('matte', PLASTER, edge, 0.12, { y: y - 0.04, rx: Math.PI / 2 }, Math.PI * 2, 128);
      b.cyl('matte', '#d99a78', edge - 1.2, edge - 1.5, 2.6, { y: y - 1.8 }, 128);
      b.cyl('matte', '#efe2cd', edge - 0.6, edge - 0.6, 0.4, { y: y - 3.3 }, 128);
      b.cyl('matte', '#c9805f', edge - 2.6, edge - 3.4, 16, { y: y - 11.5 }, 128);
      for (const [r, w] of [[edge - 0.8, 0.09], [HUB_RADIUS + 2.4, 0.06]]) b.add(sector(r - w, r, 0, Math.PI * 2, 128), 'metal', BRASS, { y: y + 0.006 });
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
      for (const [r, w, gain] of [[HUB_RADIUS + 1.6, 0.05, 0.9], [HUB_RADIUS + 3.4, 0.035, 0.6], [R + 1.5, 0.08, 0.85], [R + 2.4, 0.04, 0.5]]) {
        b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 200), 'glow', cool, { y: y + 0.014, gain });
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
    const lounge = loungeFurniture(kit, this.jars);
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
    const pad = this.pads[d.index];
    atriumScenery(b, kit, d, accent, hash(d.company), inward);
    this.garden(b, d, accent, loft, pad.theta);
    b.at({ x: -d.origin.x, z: -d.origin.z }, () => buildPad(b, kit, pad, accent, loft ? null : base));
    g.add(b.build(kit.mats));

    const status = new THREE.MeshBasicMaterial();
    const halo = new THREE.MeshBasicMaterial({ map: haloMap, transparent: true, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending });
    const glow = new THREE.Mesh(sector(0.9, 3.6, 0, Math.PI * 2, 64), halo);
    glow.position.y = 0.03;
    glow.renderOrder = 2;
    g.add(glow, new THREE.Mesh(sectorSlab(1.42, 1.54, 0, Math.PI * 1.9999, 0.06, 0.01), status));
    const spill = loft ? null : new THREE.MeshBasicMaterial({ map: haloMap, color: accent, transparent: true, opacity: SPILL, depthWrite: false, blending: THREE.AdditiveBlending });
    if (spill) {
      const light = new THREE.Mesh(sector(R - 1.2, R + 4.2, 0, Math.PI * 2, 96), spill);
      light.position.y = base + 0.02;
      g.add(light);
    }

    const monument = attachProsperityAura(buildMonument(d.emblem, kit, accent, status, loft), kit, accent, loft);
    const trim = buildDeckTrim(kit, accent, loft, {
      radius: R, ring: PLAZA_RING, collar: [1.7, 2.2],
      free: (a) => Math.abs(wrap(a - inward)) * R > BRIDGE_WIDTH / 2 + 0.35 && Math.abs(wrap(a - pad.theta)) * R > PAD_RAIL + 0.3,
    });
    g.add(monument.group, trim.group);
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
    const plateHalf = arc / R / 2;
    const blocked = [{ at: inward, half: plateHalf + (BRIDGE_WIDTH / 2 + 0.5) / R }, { at: pad.theta, half: plateHalf + (PAD_RADIUS + 0.2) / R }];
    return { layout: d, accent, status, halo, spill, monument, trim, plate, path, length: path.getLength(), gates: 0, running: 0, level: 0, hover: 0, cheer: 0, show: new ShowClock(monument.seconds), blocked };
  }

  /** The free arc on both sides of the bridge: a pocket lounge, then trees, hedges and benches. */
  private garden(b: Batch, d: DeckLayout, accent: string, loft: boolean, pad: number): void {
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
    for (const { a, i } of gardenPlots(d)) {
      const at = (r: number, fn: () => void) => b.at({ x: Math.sin(a) * r, z: Math.cos(a) * r, ry: a }, fn);
      // The spectators of a launch stand where this tree would be.
      if (Math.abs(wrap(a - pad)) * d.outer > 2.5) at(d.outer - 0.35, () => fig(b, kit, seed + i * 3, 1.9));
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

  /** Where idle people can be: around the monument, in the pocket lounge and near the trees. */
  idleSpots(): IdleSpot[] {
    return this.decks.flatMap((d) => deckSpots(d.layout));
  }

  updateUsage(usage: T3UsageSnapshot | null | undefined): void {
    this.jars.update(usage);
  }

  /** Point above the beacon, for the label of the company. */
  mast(company: string): THREE.Vector3 | null {
    const d = this.decks.find((x) => x.layout.company === company);
    return d ? d.layout.origin.clone().setY(3.5) : null;
  }

  face(camera: THREE.Camera): void {
    this.mirrorFor(camera);
    for (const d of this.decks) {
      const { origin } = d.layout;
      const want = Math.atan2(camera.position.x - origin.x, camera.position.z - origin.z);
      // Step aside where the bridge or the launch pad would cover the letters.
      const clear = (a: number) => d.blocked.every((b) => Math.abs(wrap(a - b.at)) > b.half - 1e-3);
      const yaw = clear(want) ? want : d.blocked.flatMap((b) => [b.at - b.half, b.at + b.half]).filter(clear)
        .sort((a, b) => Math.abs(wrap(a - want)) - Math.abs(wrap(b - want)))[0] ?? want;
      const turn = Math.atan2(Math.sin(yaw - d.plate.rotation.y), Math.cos(yaw - d.plate.rotation.y));
      d.plate.rotation.y += Math.abs(turn) > 2 ? turn : turn * 0.12;
    }
  }

  tick(dt: number, time: number): void {
    this.jars.tick(dt);
    this.wave.tick(dt);
    this.growth.tick(dt);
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
      d.cheer = Math.max(0, d.cheer - dt / 7);
      const show = d.show.tick(dt);
      const lit = show === null ? 0 : swell(show, 0, 0.2, 0.6, 1);
      const party = Math.min(1, d.cheer * 2) * (0.5 + Math.sin(time * 5) * 0.5);
      // A sleeping deck keeps its decisions in sight, so only the lights of the company go down.
      const awake = 1 - this.wave.dim(k) * 0.55;
      if (d.spill) d.spill.opacity = SPILL * awake;
      d.status.color.copy(this.kit.glow(d.accent, ((d.running ? 0.75 : 0.4) + d.hover * 0.5 + party * 0.7 + lit * 0.2) * awake)).lerp(amber, d.level);
      d.halo.color.set(d.accent).lerp(new THREE.Color(spec.glow.attention), d.level);
      d.halo.opacity = (loft ? 0.2 : 0.16) * awake + d.level * pulse * 0.34 + d.hover * 0.3 + party * 0.35 + lit * 0.18;
      d.monument.tick(time, d.level, pulse, d.hover + party * 1.6, this.calm ? null : show);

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
    this.growth.dispose();
    this.mirror?.dispose();
  }
}

/** An angle in the range from -PI to PI. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The part of the terrace outside the hub, flat at y = 0. The two circles must not overlap in a transparent layer. */
function terraceShape(): THREE.BufferGeometry {
  const { z, r } = TERRACE;
  const rim = Math.acos((z ** 2 + r ** 2 - HUB_RADIUS ** 2) / (2 * z * r));
  const n = 64;
  const points: THREE.Vector2[] = [];
  for (let i = 0; i <= n; i++) {
    const p = polar(Math.PI + rim + ((Math.PI * 2 - rim * 2) * i) / n, r);
    points.push(new THREE.Vector2(p.x, -(p.z + z)));
  }
  const end = Math.atan2(points[n].x, -points[n].y);
  for (let i = 1; i < 16; i++) {
    const p = polar(end - (end * 2 * i) / 16, HUB_RADIUS);
    points.push(new THREE.Vector2(p.x, -p.z));
  }
  return new THREE.ShapeGeometry(new THREE.Shape(points)).rotateX(-Math.PI / 2);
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
