import * as THREE from 'three';
import { kindLabel, priorityRank, type Agent, type Wing } from '../model/company';
import { hash, sentence } from '../model/format';
import { Batch, boxUv, sector, sectorSlab, type MatKey } from './batch';
import { nameplate, NoteBoard, runColors, runHistory, WallBoard } from './board';
import { islandProp, islandRug } from './atrium';
import {
  bookcase, bookStand, commandTable, DESK_HEIGHT, easel, fig, hedge, learningBook, Prop, PROP_LAYER, roundTable, serverRack, STAND_HEIGHT, stool, TRAY, trayItem, tripodCamera, workstation,
  BRASS, PLASTER, WALNUT, WOOD,
} from './furniture';
import { wingSpots, type IdleSpot } from './idle';
import type { Kit } from './kit';
import { FRONT_PAD, OVERFLOW, polar, ROW_GAP, toWorld, type WingLayout } from './layout';

const TRAY_MAX = 8;
const BOOKS_MAX = 12;
/** The small props are only a few pixels from farther away. */
const PROP_RANGE = 60;
const RACK_ROWS = 10;
const RACK_LEDS = 4;

/** Critical, high, medium, low. */
const PRIORITY_COLORS = {
  obsidian: ['#ff5a4d', '#ffad2b', '#3fc8f4', '#8494ad'],
  loft: ['#d8432c', '#e8952a', '#2b8aa3', '#a39b8a'],
};

interface Station {
  key: string;
  /** From the frame of the sitter to the frame of the wing. */
  frame: THREE.Matrix4;
  screens: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
  maps: THREE.Texture[];
  pool: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  on: number;
  running: boolean;
  /** Hidden until a run ends: a comet that circles the desk, or the light of the desk lamp. */
  flare: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  pulse: { kind: PulseKind; color: THREE.Color; age: number; calm: boolean } | null;
  /** A clock starts this role (`every:`), so it sleeps in the quiet hours. */
  scheduled: boolean;
  /** 1 is asleep: dark screens, and only the small lamp is on. */
  sleep: number;
  /** Null for a role that never sleeps. */
  lamp: { bulb: THREE.MeshBasicMaterial; light: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> } | null;
}

/** The light of a desk lamp at night, and the color of screens that sleep. */
const LAMPLIGHT = '#ffaa48';
const isScheduled = (a: Agent | undefined) => /\bevery:/.test(a?.config.trigger ?? '');

/** A fold-out desk for one more run of a role. */
interface Extra {
  /** From the frame of the sitter to the frame of the wing, folded out. */
  frame: THREE.Matrix4;
  /** From the folded desk to the open one: it comes out of the side of the main desk. */
  slide: THREE.Vector3;
  out: boolean;
  /** 0 is folded away and 1 is open. */
  on: number;
}
const FOLD_TIME = 0.55;

/** A step of a live run, or how the run ended. */
export type PulseKind = 'step' | 'ok' | 'failed' | 'capped';
const PULSE_TIME: Record<PulseKind, number> = { step: 0.9, ok: 1.5, failed: 1.7, capped: 2.2 };

/** One department: platform, workstations, back wall with the live display, and its props. */
export class WingView {
  readonly group = new THREE.Group();
  /** Invisible volumes for the raycaster. */
  readonly pickables: THREE.Mesh[] = [];
  readonly board: WallBoard;
  readonly accent: string;
  private wall = new THREE.Group();
  private wallHeight = -1;
  private stations: Station[] = [];
  private flareShape: THREE.BufferGeometry | null = null;
  private border: THREE.MeshBasicMaterial;
  private plate: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private plateFlipped = false;
  private leds: THREE.InstancedMesh | null = null;
  private ledKey = '';
  private notes: NoteBoard | null = null;
  /** The work in the trays of all desks: a sheet per task, and its mark in the color of the priority. */
  private trays: { sheet: Prop; mark: Prop; pitch: number };
  private trayKey = '';
  private books: { prop: Prop; at: THREE.Matrix4; cover: MatKey; pitch: number } | null = null;
  private bookCount = -1;
  private extras = new Map<string, Extra[]>();
  private folding: Prop;
  private folded = true;
  private hover = 0;
  private quiet = false;
  highlighted = false;
  /** Where the stat plate stands: on top of the back wall, or over the floor when the wall is down. */
  readonly anchor = new THREE.Vector3();

  constructor(readonly layout: WingLayout, public wing: Wing, private kit: Kit, variant: number) {
    const loft = kit.spec.name === 'loft';
    this.accent = kit.accent(wing.kind, variant);
    const { theta, span, inner, outer, platform } = layout;
    this.group.position.copy(layout.origin);
    this.board = new WallBoard(kit.spec.name, this.accent);
    this.board.draw(wing);

    // Platform
    const slab = sectorSlab(inner, outer, theta, span, platform);
    boxUv(slab, 1);
    const deck = new THREE.Mesh(slab, kit.platform);
    deck.receiveShadow = true;
    deck.castShadow = loft;
    this.group.add(deck);

    const fixed = new Batch();
    // Zone border: a brass or light inlay that follows the edge of the platform.
    const y = platform + 0.006;
    const inset = layout.courtyard ? 0.1 : 0.2;
    const inSpan = span - (inset * 2) / outer;
    const line = loft ? (layout.courtyard ? 0.06 : 0.075) : 0.035;
    const borderParts = new Batch();
    for (const [a, b] of [[inner + inset, inner + inset + line], [outer - inset - line, outer - inset]]) {
      borderParts.add(sector(a, b, theta, inSpan), 'glow', '#ffffff', { y });
    }
    for (const s of [-1, 1]) {
      const a = theta + (s * inSpan) / 2;
      const mid = (inner + outer) / 2;
      borderParts.box('glow', '#ffffff', line, 0.004, outer - inner - inset * 2, { x: Math.sin(a) * mid, y, z: Math.cos(a) * mid, ry: a });
    }
    this.border = new THREE.MeshBasicMaterial({ color: loft ? new THREE.Color(this.accent) : kit.glow(this.accent, 0.62), fog: true });
    for (const geo of borderParts.geometries().values()) this.group.add(new THREE.Mesh(geo, this.border));

    // Everything below uses the frame of the wing: +z outward, x along the arc.
    fixed.push({ ry: theta });
    if (layout.courtyard) {
      // Executive brass/accent double-trim around the inner-courtyard command island.
      const rimColor = loft ? BRASS : '#d8a94e';
      fixed.add(sector(inner + 0.02, inner + 0.055, 0, span - 0.02), 'metal', rimColor, { y: platform + 0.005 });
      fixed.add(sector(outer - 0.055, outer - 0.02, 0, span - 0.02), 'metal', rimColor, { y: platform + 0.005 });
      const theme = layout.atriumTheme ?? 'beacon';
      islandRug(fixed, theme, loft, this.accent, inner, outer, span, platform + 0.007);
      // With more than one table, the free corner is the way out of the other seat.
      if (layout.stations.length === 1) fixed.at({ x: -1.5, y: platform, z: outer - 0.52, ry: 0.5 }, () => islandProp(fixed, theme, loft, this.accent));
      layout.stations.forEach((st) => {
        const scheduled = isScheduled(wing.agents.find((a) => a.key === st.key));
        fixed.at({ x: st.local.x, y: platform, z: st.local.z, ry: st.local.yaw }, () => commandTable(fixed, kit, this.accent, st.role, hash(st.key), scheduled, theme));
        this.addStation(st.key, st.spot.pos.clone().sub(layout.origin), st.spot.yaw, wing);
      });
    } else {
      if (loft) {
        // A woven runner on the aisle.
        const len = layout.rows * ROW_GAP - 0.6;
        fixed.box('fabric', new THREE.Color(this.accent).lerp(new THREE.Color('#f6ead6'), 0.55), 1.25, 0.018, len, { y: platform + 0.009, z: inner + 1.3 + len / 2 }, 0.006);
        for (const s of [-1, 1]) fixed.box('fabric', '#fbf3e4', 0.05, 0.02, len - 0.2, { x: s * 0.5, y: platform + 0.0105, z: inner + 1.3 + len / 2 });
      }
      layout.stations.forEach((st) => {
        fixed.at({ x: st.local.x, y: platform, z: st.local.z, ry: st.local.yaw }, () => workstation(fixed, kit, this.accent, st.role, hash(st.key)));
        this.addStation(st.key, st.spot.pos.clone().sub(layout.origin), st.spot.yaw, wing);
      });
      // Plants keep the front corners soft and mark the entrance.
      const seed = hash(wing.name);
      const cornerX = (r: number) => r * Math.tan(span / 2) - 0.75;
      for (const s of [-1, 1]) {
        // With a single row, this corner is where the fold-out desks go, so the plant stands farther back.
        const zc = outer - (layout.rows > 1 ? 2.4 : 1.85);
        fixed.at({ x: s * (cornerX(zc) + (layout.rows > 1 ? 0 : 0.35)), y: platform, z: zc, ry: s * 0.4 }, () => fig(fixed, kit, (seed % 97) + s + 2, loft ? 1.75 : 1.45));
      }
      if (wing.agents.length <= 2 && layout.rows > 1) {
        // A small team leaves its second row free: give it a meeting spot.
        const zc = layout.inner + FRONT_PAD + ROW_GAP;
        fixed.at({ x: 0, y: platform, z: zc }, () => {
          roundTable(fixed, kit, 0.72, 0.72);
          for (let i = 0; i < 4; i++) {
            const a = (i / 4) * Math.PI * 2 + 0.6;
            fixed.at({ x: Math.sin(a) * 1.12, z: Math.cos(a) * 1.12 }, () => stool(fixed, kit, loft ? this.accent : '#33425a'));
          }
        });
        for (const s of [-1, 1]) fixed.at({ x: s * Math.min(3, cornerX(zc) - 0.4), y: platform, z: zc, ry: Math.PI / 2 }, () => hedge(fixed, kit, 1.7, s + 9));
      }
    }
    fixed.pop();
    this.group.add(fixed.build(kit.mats));

    const { sheet, mark, pitch } = trayItem(kit);
    const room = layout.stations.length * TRAY_MAX;
    this.trays = { sheet: new Prop(kit, sheet, room), mark: new Prop(kit, mark, room), pitch };
    this.group.add(this.trays.sheet.group, this.trays.mark.group);

    this.folding = new Prop(kit, foldingDesk(kit, this.accent), layout.stations.length * OVERFLOW);
    for (const m of this.folding.group.children) m.castShadow = m.receiveShadow;
    this.group.add(this.folding.group);
    for (const st of layout.stations) {
      this.extras.set(st.key, st.overflow.map((spot) => ({
        frame: new THREE.Matrix4().makeRotationY(spot.yaw).setPosition(spot.pos.clone().sub(layout.origin)),
        slide: st.spot.pos.clone().sub(spot.pos).multiplyScalar(0.6), out: false, on: 0,
      })));
    }

    if (layout.courtyard) this.buildCourtyardProps();
    else this.buildWall(variant, (outer - 0.8) * Math.tan(span / 2) - 0.75);
    this.group.add(this.wall);

    // Nameplate along the front edge
    const tex = nameplate(sentence(wing.name.replace(/-/g, ' ')), kindLabel[wing.kind], kit.spec.name, this.accent);
    tex.center.set(0.5, 0.5);
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = -1;
    const plateSpan = layout.courtyard
      ? Math.min(inSpan * 0.84, 3.1 / (inner + 0.32))
      : Math.min(inSpan * 0.92, 7.2 / (inner + 0.95));
    const arc = plateSpan * (inner + (layout.courtyard ? 0.32 : 0.85));
    const plateIn = layout.courtyard ? inner + 0.19 : inner + 0.36;
    const plateBand = layout.courtyard ? Math.min(0.24, arc / 8) : arc / 8;
    this.plate = new THREE.Mesh(
      sector(plateIn, plateIn + plateBand, theta, plateSpan),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, fog: true }),
    );
    this.plate.position.y = platform + 0.024;
    this.plate.renderOrder = 3;
    this.group.add(this.plate);

    const pick = new THREE.Mesh(sectorSlab(inner, outer, theta, span, platform + 0.05), new THREE.MeshBasicMaterial({ visible: false }));
    pick.userData = { type: 'wing', project: wing.name };
    this.pickables.push(pick);
    this.group.add(pick);
  }

  private addStation(key: string, pos: THREE.Vector3, yaw: number, wing: Wing): void {
    const { kit } = this;
    const loft = kit.spec.name === 'loft';
    const g = new THREE.Group();
    g.position.copy(pos);
    g.rotation.y = yaw;
    const base = kit.screen(wing.kind, this.accent);
    const screens: Station['screens'] = [];
    const maps: THREE.Texture[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, offset: number) => {
      const map = base.clone();
      map.offset.y = offset;
      const mat = loft
        ? new THREE.MeshBasicMaterial({ map })
        : new THREE.MeshBasicMaterial({ map, transparent: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      if (!loft) m.renderOrder = 4;
      g.add(m);
      screens.push(m);
      maps.push(map);
    };
    if (loft) {
      const z = 0.96;
      for (const s of [-1, 1]) {
        const ry = s * 0.2;
        // Sit just in front of the bezel, on the side of the sitter.
        add(new THREE.PlaneGeometry(0.63, 0.38), s * 0.36, DESK_HEIGHT + 0.36, z, ry + Math.PI, s > 0 ? 0 : 0.4);
      }
    } else {
      const arc = (R: number, h: number, a: number, from: number) => new THREE.CylinderGeometry(R, R, h, 20, 1, true, from - a / 2, a);
      add(arc(0.95, 0.46, 0.78, 0), 0, DESK_HEIGHT + 0.38, 0.1, 0, 0);
      add(arc(0.95, 0.38, 0.4, 0.64), 0, DESK_HEIGHT + 0.36, 0.1, 0, 0.35);
      add(arc(0.95, 0.38, 0.4, -0.64), 0, DESK_HEIGHT + 0.36, 0.1, 0, 0.7);
    }
    // Light that the screens throw on the desk and the floor.
    const pool = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 3.2),
      new THREE.MeshBasicMaterial({ map: kit.blob, color: this.accent, transparent: true, opacity: 0, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending }),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.03, 0.4);
    pool.renderOrder = 2;
    g.add(pool);
    const contact = new THREE.Mesh(
      new THREE.PlaneGeometry(2.7, 2.2),
      new THREE.MeshBasicMaterial({ map: kit.blob, color: loft ? '#5b3515' : '#000000', transparent: true, opacity: loft ? 0.34 : 0.6, depthWrite: false }),
    );
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(0, 0.02, 0.55);
    contact.renderOrder = 1;
    g.add(contact);

    const pick = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.25, 1), new THREE.MeshBasicMaterial({ visible: false }));
    pick.position.set(0, 0.62, 0.85);
    pick.userData = { type: 'agent', key };
    g.add(pick);
    this.pickables.push(pick);
    this.group.add(g);
    g.updateMatrix();
    const scheduled = isScheduled(wing.agents.find((a) => a.key === key));
    this.stations.push({ key, frame: g.matrix.clone(), screens, maps, pool, on: 0, running: false, flare: this.addFlare(g), pulse: null, scheduled, sleep: 0, lamp: scheduled ? this.addLamp(g) : null });
  }

  /** A small lamp on the far corner of the desk, and the light that it throws on the top. */
  private addLamp(g: THREE.Group): Station['lamp'] {
    const loft = this.kit.spec.name === 'loft';
    const metal = loft ? BRASS : '#93a0b4';
    const b = new Batch();
    const bulb = new THREE.MeshBasicMaterial();
    let lamp: THREE.Group;
    if (this.layout.courtyard && loft) {
      // On a Loft GM command island, the quiet-hours lamp takes the form of the warm brass war-room banker's lamp.
      b.cyl('metal', BRASS, 0.085, 0.1, 0.026, { y: 0.013 }, 22);
      b.cyl('metal', BRASS, 0.012, 0.014, 0.38, { x: -0.02, y: 0.2, rz: 0.14 }, 10);
      b.box('satin', '#2d684a', 0.26, 0.085, 0.13, { x: 0.02, y: 0.4, rx: -0.18 }, 0.028);
      b.box('metal', BRASS, 0.27, 0.014, 0.14, { x: 0.02, y: 0.44, rx: -0.18 }, 0.005);
      lamp = b.build(this.kit.mats, false);
      lamp.add(new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10).translate(0.02, 0.355, 0), bulb));
      lamp.position.set(-0.88, DESK_HEIGHT, 0.94);
      lamp.rotation.y = 0.35;
    } else {
      b.cyl('metal', metal, 0.05, 0.06, 0.016, { y: 0.008 }, 18);
      b.cyl('metal', metal, 0.008, 0.008, 0.34, { x: 0.018, y: 0.18, rz: -0.1 }, 8);
      b.cyl('satin', loft ? '#5f7f6d' : '#26344a', 0.03, 0.085, 0.09, { x: 0.06, y: 0.36, rz: 0.24 }, 18);
      lamp = b.build(this.kit.mats, false);
      lamp.add(new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8).translate(0.07, 0.315, 0), bulb));
      lamp.position.set(this.layout.courtyard ? -0.94 : -0.83, DESK_HEIGHT, this.layout.courtyard ? 0.94 : 0.86);
    }
    lamp.traverse((o) => o.layers.set(PROP_LAYER));
    const light = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.95).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: this.kit.blob, color: LAMPLIGHT, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    light.position.set(-0.28, DESK_HEIGHT + 0.008, 0.82);
    light.renderOrder = 3;
    light.visible = false;
    light.layers.set(PROP_LAYER);
    g.add(lamp, light);
    return { bulb, light };
  }

  /** The quiet hours of this department start or end. `jump` skips the slow change of the light. */
  setQuiet(quiet: boolean, jump = false): void {
    this.quiet = quiet;
    if (jump) for (const s of this.stations) s.sleep = this.asleep(s) ? 1 : 0;
  }

  private asleep(s: Station): boolean {
    return this.quiet && s.scheduled && !s.running;
  }

  /** Turn one desk down to the light of its lamp. It runs after the desk has its daytime light. */
  private dim(s: Station, dt: number): void {
    const goal = this.asleep(s) ? 1 : 0;
    s.sleep = THREE.MathUtils.clamp(s.sleep + Math.sign(goal - s.sleep) * dt * 0.9, Math.min(s.sleep, goal), Math.max(s.sleep, goal));
    if (!s.lamp) return;
    const loft = this.kit.spec.name === 'loft';
    const k = THREE.MathUtils.smoothstep(s.sleep, 0, 1);
    s.lamp.bulb.color.set(loft ? '#efe3cc' : '#2b3646').lerp(new THREE.Color(LAMPLIGHT).multiplyScalar(loft ? 1.25 : 2.1), k);
    s.lamp.light.visible = k > 0;
    s.lamp.light.material.opacity = k * (loft ? 0.42 : 0.5);
    if (!k) return;
    s.pool.material.color.lerp(new THREE.Color(LAMPLIGHT), k);
    s.pool.material.opacity = Math.max(s.pool.material.opacity, k * (loft ? 0.34 : 0.3));
    for (const m of s.screens) m.material.color.lerp(new THREE.Color('#ffd9ae').multiplyScalar(loft ? 0.15 : 0.12), k);
  }

  /** Fold the extra desk of a role out or away. `jump` skips the movement. */
  deploy(key: string, seat: number, out: boolean, jump: boolean): void {
    const e = this.extras.get(key)?.[seat];
    if (!e || (e.out === out && !jump)) return;
    e.out = out;
    if (jump) e.on = out ? 1 : 0;
    this.folded = false;
  }

  /** Only the desks that are out take a slot, so a department without them costs no draw call. */
  private fold(dt: number): void {
    if (this.folded) return;
    this.folded = true;
    const loft = this.kit.spec.name === 'loft';
    const m = new THREE.Matrix4();
    const t = new THREE.Matrix4();
    const white = new THREE.Color('#ffffff');
    let n = 0;
    for (const e of [...this.extras.values()].flat()) {
      const goal = e.out ? 1 : 0;
      e.on = THREE.MathUtils.clamp(e.on + Math.sign(goal - e.on) * (dt / FOLD_TIME), Math.min(e.on, goal), Math.max(e.on, goal));
      if (e.on !== goal) this.folded = false;
      if (!e.on) continue;
      const k = THREE.MathUtils.smootherstep(e.on, 0, 1);
      // The trestle slides out of the main desk. The light panel opens from its middle, and then it rises.
      const [wide, high] = loft ? [0.35 + k * 0.65, Math.min(1, k * 2)] : [Math.min(1, k * 1.7), 0.05 + 0.95 * Math.max(0, k * 1.7 - 0.7)];
      m.copy(e.frame).multiply(t.makeScale(Math.max(0.01, wide), Math.max(0.01, high), 1));
      if (loft) m.premultiply(t.makeTranslation(e.slide.clone().multiplyScalar(1 - k)));
      this.folding.set(n++, m, white);
    }
    this.folding.commit(n);
  }

  /** All desks share one shape, and a hidden mesh costs no draw call. */
  private addFlare(g: THREE.Group): Station['flare'] {
    const { kit } = this;
    const loft = kit.spec.name === 'loft';
    this.flareShape ??= loft ? new THREE.PlaneGeometry(2.3, 1.15).rotateX(-Math.PI / 2) : comet(1.2, 1.29, 2.6);
    const flare = new THREE.Mesh(this.flareShape, loft
      ? new THREE.MeshBasicMaterial({ map: kit.blob, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })
      : new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    flare.position.set(loft ? -0.15 : 0, loft ? DESK_HEIGHT + 0.006 : 0.036, loft ? 0.86 : 0.45);
    flare.renderOrder = 3;
    flare.visible = false;
    g.add(flare);
    return flare;
  }

  /**
   * One short sign at the desk of `role`. A step only lifts the screens. A result also sends a comet round
   * the desk in the dark theme and blinks the desk lamp in the light one. `calm` fades the color and moves nothing.
   */
  pulseDesk(role: string, colorHex: string, kind: PulseKind = 'step', calm = false): void {
    const s = this.stations.find((x) => x.key === `${this.wing.name}/${role}`);
    // A step must not cut off a result.
    if (!s || (kind === 'step' && s.pulse && s.pulse.kind !== 'step')) return;
    s.pulse = { kind, color: new THREE.Color(colorHex), age: 0, calm };
  }

  /** Advance the pulse of one desk. Returns how much brighter the screens are now. */
  private pulse(s: Station, dt: number): number {
    const loft = this.kit.spec.name === 'loft';
    const { pool, flare, pulse } = s;
    pool.material.color.set(this.accent);
    if (!pulse) return 1;
    const u = (pulse.age += dt) / PULSE_TIME[pulse.kind];
    if (u >= 1) {
      s.pulse = null;
      flare.visible = false;
      return 1;
    }
    const swell = Math.sin(Math.PI * Math.sqrt(u));
    if (pulse.kind === 'step') {
      pool.material.opacity += swell * s.on * (loft ? 0.07 : 0.14);
      return 1 + swell * s.on * (pulse.calm ? 0.12 : loft ? 0.16 : 0.34);
    }
    pool.material.color.lerp(pulse.color, swell);
    pool.material.opacity += swell * (loft ? 0.12 : 0.22);
    flare.visible = !pulse.calm;
    if (!loft) {
      flare.rotation.y = -u * Math.PI * 2.2;
      flare.material.color.copy(pulse.color).multiplyScalar(this.kit.spec.glowGain);
      flare.material.opacity = Math.min(1, u * 6, (1 - u) * 3.5);
      return 1;
    }
    // The lamp: one warm swell for a good end, two blinks for a bad one, and a slow fade for a used up quota.
    const lamp = pulse.kind === 'ok' ? swell : pulse.kind === 'failed' ? (1 - u) * (Math.cos(u * Math.PI * 4) > 0 ? 1 : 0.12) : (1 - u) ** 1.5;
    flare.material.color.set('#ffdf9e').lerp(pulse.color, 0.2);
    flare.material.opacity = lamp * 0.8;
    return pulse.calm ? 1 : 0.55 + lamp * 0.6;
  }

  /** Where idle people of this department can be. */
  idleSpots(): IdleSpot[] {
    return wingSpots(this.layout, this.wing.kind);
  }

  /**
   * Low-profile architectural finishing for an inner-courtyard GM command island: no tall back wall,
   * keeping sightlines to the central monument and outer execution wings completely open.
   */
  private buildCourtyardProps(): void {
    const { kit, layout } = this;
    const { theta, span, inner, outer, platform } = layout;
    const loft = kit.spec.name === 'loft';
    const b = new Batch();
    b.push({ ry: theta });
    // Low curved back rail behind the GM chair so the island reads as a distinct command alcove.
    const railSpan = Math.max(0.24, span - 0.08);
    if (loft) {
      b.add(sectorSlab(outer - 0.14, outer - 0.05, 0, railSpan, 0.24, 0.015), 'wood', WALNUT, {});
      b.add(sectorSlab(outer - 0.13, outer - 0.06, 0, railSpan, 0.03, 0.008), 'metal', BRASS, { y: 0.24 });
    } else {
      b.add(sectorSlab(outer - 0.13, outer - 0.05, 0, railSpan, 0.22, 0.012), 'satin', '#182332', {});
      b.add(sector(outer - 0.13, outer - 0.05, 0, railSpan), 'metal', BRASS, { y: 0.225 });
      b.add(sector(outer - 0.145, outer - 0.125, 0, railSpan), 'glow', this.accent, { y: 0.16, gain: kit.spec.glowGain * 0.85 });
    }
    // Pending learnings stand tucked cleanly inside the left flank of the island.
    const standZ = inner + 0.62;
    const standX = -Math.max(0.92, standZ * Math.tan(span / 2) - 0.3);
    const stand = { x: standX, z: standZ };
    b.at(stand, () => bookStand(b, kit));
    const { parts, cover, pitch } = learningBook(kit);
    const prop = new Prop(kit, parts, BOOKS_MAX);
    this.books = { prop, cover, pitch, at: new THREE.Matrix4().makeRotationY(theta).multiply(new THREE.Matrix4().makeTranslation(stand.x, STAND_HEIGHT, stand.z)) };
    this.wall.add(prop.group);
    b.pop();
    this.wall.add(b.build(kit.mats));
    this.wall.position.y = platform;
  }

  private buildWall(variant: number, edgeX: number): void {
    const { kit, layout } = this;
    const { theta, span, outer, platform } = layout;
    const loft = kit.spec.name === 'loft';
    const b = new Batch();
    b.push({ ry: theta });
    const R = outer - 0.28;
    const n = Math.max(4, Math.round((span * R) / 1.75));
    const step = span / n;
    const w = 2 * R * Math.tan(step / 2);
    const height = loft ? 2.75 : 2.6;
    const boardW = Math.min(4.7, span * R * 0.5);
    for (let i = 0; i < n; i++) {
      const a = -span / 2 + step * (i + 0.5);
      const behindBoard = Math.abs(a) * R < boardW / 2 - 0.3;
      b.at({ x: Math.sin(a) * R, z: Math.cos(a) * R, ry: a }, () => {
        if (loft) {
          b.add(archPanel(w + 0.02, height, behindBoard ? 0 : Math.min(0.5, w * 0.31)), 'matte', PLASTER, {});
          if (!behindBoard) {
            const hw = Math.min(0.5, w * 0.31);
            b.box('glow', '#d9ecf5', hw * 2, 1.45, 0.012, { y: 1.12, z: 0.06, gain: 1 });
            b.add(new THREE.CircleGeometry(hw, 24, 0, Math.PI).rotateY(Math.PI), 'glow', '#d9ecf5', { y: 1.84, z: 0.055, gain: 1 });
            b.box('wood', WOOD, hw * 2 + 0.16, 0.05, 0.3, { y: 0.41, z: -0.06 }, 0.015);
            b.box('wood', WOOD, 0.035, 1.95, 0.05, { y: 1.35, z: 0.03 });
            b.box('wood', WOOD, hw * 2, 0.035, 0.05, { y: 1.5, z: 0.03 });
          }
          b.box('satin', this.accent, w + 0.03, 0.13, 0.24, { y: height + 0.05 }, 0.02);
        } else {
          b.box('satin', '#1a2433', w + 0.02, height, 0.12, { y: height / 2 });
          const fins = 5;
          for (let k = 0; k < fins; k++) {
            b.box('satin', '#26344a', 0.07, height - 0.14, 0.12, { x: -w / 2 + ((k + 0.5) * w) / fins, y: height / 2, z: -0.1 }, 0.015);
          }
          b.box('metal', '#8895a9', w + 0.03, 0.05, 0.2, { y: height + 0.02, z: -0.03 });
          b.box('glow', this.accent, w + 0.02, 0.018, 0.018, { y: height - 0.05, z: -0.17, gain: kit.spec.glowGain * 0.9 });
          if (!behindBoard && i % 2 === 0) b.box('glow', this.accent, 0.022, height - 0.7, 0.02, { x: w / 2, y: height / 2, z: -0.13, gain: kit.spec.glowGain * 0.8 });
        }
      });
    }
    // Frame of the live display
    const bz = R * Math.cos(Math.min(0.5, boardW / 2 / R)) - 0.3;
    const bh = boardW * 0.4;
    const by = 0.62 + bh / 2 + (loft ? 0.1 : 0.05);
    if (loft) {
      b.box('wood', WALNUT, boardW + 0.16, bh + 0.16, 0.08, { y: by, z: bz + 0.05 }, 0.03);
      for (const s of [-1, 1]) b.cyl('metal', BRASS, 0.018, 0.018, by - bh / 2, { x: s * boardW * 0.38, y: (by - bh / 2) / 2, z: bz + 0.06 }, 10);
    } else {
      b.box('metal', '#5c6a80', boardW + 0.1, bh + 0.1, 0.06, { y: by, z: bz + 0.05 }, 0.02);
      b.box('glow', this.accent, boardW * 0.9, 0.016, 0.016, { y: by - bh / 2 - 0.09, z: bz, gain: kit.spec.glowGain });
    }
    const side = Math.max(boardW / 2 + 0.75, 1.9);
    this.kindProps(b, bz, side, edgeX, variant);
    // The pending learnings: between the display and the bookcase, or the prop that a department has in its place.
    const stand = { x: -Math.min(boardW / 2 + 0.17, Math.min(side, edgeX - 0.5) - 0.56), z: bz - 0.3 };
    b.at(stand, () => bookStand(b, kit));
    const { parts, cover, pitch } = learningBook(kit);
    const prop = new Prop(kit, parts, BOOKS_MAX);
    this.books = { prop, cover, pitch, at: new THREE.Matrix4().makeRotationY(theta).multiply(new THREE.Matrix4().makeTranslation(stand.x, STAND_HEIGHT, stand.z)) };
    this.wall.add(prop.group);
    b.pop();
    this.wall.add(b.build(kit.mats));
    this.wall.position.y = platform;

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(boardW, bh),
      new THREE.MeshBasicMaterial({ map: this.board.texture, color: new THREE.Color().setScalar(loft ? 0.94 : 1.12) }),
    );
    screen.position.copy(toWorld(theta, 0, bz, by));
    screen.rotation.y = theta + Math.PI;
    this.wall.add(screen);

    // A low curb stays visible when the wall sinks.
    const curb = new Batch();
    curb.add(sectorSlab(outer - 0.34, outer - 0.22, theta, span, 0.16, 0.02), loft ? 'matte' : 'satin', loft ? PLASTER : '#26344a', { y: platform });
    this.group.add(curb.build(kit.mats));
  }

  private kindProps(b: Batch, bz: number, side: number, edgeX: number, variant: number): void {
    const { kit, wing } = this;
    const loft = kit.spec.name === 'loft';
    const x = Math.min(side, edgeX - 0.5);
    const z = bz - 0.1;
    if (wing.kind === 'ops') {
      const ledSpots: THREE.Vector3[] = [];
      for (const s of [-1, 1]) for (const k of [0, 1]) {
        const px = s * (x + k * 0.86);
        const pz = z - k * 0.12;
        b.at({ x: px, z: pz }, () => serverRack(b, kit, this.accent));
        for (let r = 0; r < RACK_ROWS; r++) for (let c = 0; c < RACK_LEDS; c++) {
          ledSpots.push(toWorld(this.layout.theta, px - 0.26 + c * 0.055, pz - 0.336, 0.2 + r * 0.172));
        }
      }
      const leds = new THREE.InstancedMesh(new THREE.SphereGeometry(0.016, 6, 5), new THREE.MeshBasicMaterial(), ledSpots.length);
      const m = new THREE.Matrix4();
      ledSpots.forEach((p, i) => { leds.setMatrixAt(i, m.makeTranslation(p)); leds.setColorAt(i, new THREE.Color()); });
      leds.layers.set(PROP_LAYER);
      this.leds = leds;
      this.wall.add(leds);
    } else if (wing.kind === 'marketing') {
      const cols = loft ? [['#f2c879', '#cf5f3c', '#fff6e6'], ['#8fb0cf', '#fff1d8', '#d97b56']] : [['#3a2c66', '#ff6f91', '#ffd29a'], ['#123a4a', '#ffb765', '#ff6f91']];
      b.at({ x: -x - 0.1, z: z - 0.1, ry: -0.35 }, () => easel(b, kit, cols[0], 3));
      b.at({ x: x + 0.1, z: z - 0.1, ry: 0.35 }, () => easel(b, kit, cols[1], 8));
      b.at({ x: x + 1.1, z: z - 0.75, ry: 0.9 }, () => tripodCamera(b));
    } else if (wing.kind === 'support') {
      for (const s of [-1, 1]) {
        b.at({ x: s * (x + 0.35), z, ry: s * 0.28 }, () => {
          // Comms column: two stacked displays on a pole
          b.cyl('metal', loft ? BRASS : '#8c97a8', 0.03, 0.03, 1.95, { y: 0.98 }, 12);
          b.cyl('metal', loft ? BRASS : '#8c97a8', 0.24, 0.26, 0.03, { y: 0.015 }, 24);
          for (const [i, y] of [1.62, 1.05].entries()) {
            b.box('satin', loft ? '#f6f2ea' : '#121a26', 0.86, 0.5, 0.05, { y, z: -0.05 }, 0.02);
            b.box('glow', i ? this.accent : loft ? '#27445c' : '#1f6f8f', 0.78, 0.42, 0.01, { y, z: -0.08, gain: loft ? 0.9 : 0.55 });
            for (let k = 0; k < 3; k++) b.box('glow', '#ffffff', 0.5 - k * 0.12, 0.035, 0.006, { x: -0.08 + k * 0.05, y: y + 0.1 - k * 0.1, z: -0.088, gain: 0.85 });
          }
        });
      }
    } else if (wing.kind === 'advisory') {
      for (const s of [-1, 1]) b.at({ x: s * (x + 0.3), z }, () => bookcase(b, kit, variant * 3 + s + 2));
    } else {
      b.at({ x: -x - 0.35, z, ry: -0.2 }, () => bookcase(b, kit, variant + 4));
      // Sprint whiteboard. Its outer edge stays in front of the curved wall, so nothing cuts through the notes.
      const board = { x: x + 0.4, z, ry: 0.25 };
      board.z = Math.min(z, Math.sqrt((this.layout.outer - 0.52) ** 2 - (board.x + 0.75) ** 2) + 0.75 * Math.sin(board.ry));
      b.at(board, () => {
        b.box(loft ? 'wood' : 'metal', loft ? WOOD : '#5c6a80', 1.5, 1.12, 0.05, { y: 1.28 }, 0.02);
        b.box('satin', loft ? '#ffffff' : '#101926', 1.4, 1.02, 0.01, { y: 1.28, z: -0.03 });
        for (const s of [-1, 1]) b.cyl('metal', loft ? BRASS : '#8c97a8', 0.018, 0.018, 0.75, { x: s * 0.6, y: 0.37 }, 8);
      });
      this.notes = new NoteBoard(kit.spec.name);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(1.4, 1.02).rotateY(Math.PI).translate(0, 1.28, -0.037),
        new THREE.MeshBasicMaterial({ map: this.notes.texture, color: new THREE.Color().setScalar(loft ? 0.94 : 1.05) }),
      );
      face.position.copy(toWorld(this.layout.theta, board.x, board.z));
      face.rotation.y = this.layout.theta + board.ry;
      this.wall.add(face);
    }
  }

  /** New snapshot: refresh the walls, the trays, the learnings and the state of each monitor. */
  update(wing: Wing, agents: Map<string, Agent>, quiet = false): void {
    this.wing = wing;
    this.quiet = quiet;
    this.board.draw(wing);
    this.notes?.draw(wing);
    for (const s of this.stations) s.running = agents.get(s.key)?.status === 'running';
    this.fillRacks(wing);
    this.fillTrays(agents);
    this.stackBooks(wing.project.pending_learnings);
  }

  /** One row of lights per run. The newest runs are at the top of the two racks beside the display. */
  private fillRacks(wing: Wing): void {
    if (!this.leds) return;
    const { spec } = this.kit;
    const loft = spec.name === 'loft';
    const units = this.leds.count / RACK_LEDS;
    const runs = runHistory(wing).slice(0, units);
    const key = runs.map((r) => `${r.id}${r.tone}`).join();
    if (key === this.ledKey) return;
    this.ledKey = key;
    const colors = runColors(spec.name);
    const idle = new THREE.Color(loft ? '#1d2630' : '#16304a');
    // The racks are stored as left inner, left outer, right inner, right outer, with the lowest row first.
    for (let i = 0; i < units; i++) {
      const depth = Math.floor(i / (RACK_ROWS * 2));
      const row = RACK_ROWS - 1 - (Math.floor(i / 2) % RACK_ROWS);
      const first = (((i % 2) * 2 + depth) * RACK_ROWS + row) * RACK_LEDS;
      const color = runs[i] ? this.kit.glow(colors[runs[i].tone], 0.9) : idle;
      for (let c = 0; c < RACK_LEDS; c++) this.leds.setColorAt(first + c, color);
    }
    this.leds.instanceColor!.needsUpdate = true;
  }

  private fillTrays(agents: Map<string, Agent>): void {
    // The most urgent task lies on top. A full tray shows the most urgent ones.
    const stacks = this.stations.map((s) => (agents.get(s.key)?.queued ?? []).slice(0, TRAY_MAX).reverse());
    const key = stacks.map((q) => q.map((t) => `${t.id}:${priorityRank(t)}`).join()).join('|');
    if (key === this.trayKey) return;
    this.trayKey = key;
    const { sheet, mark, pitch } = this.trays;
    const loft = this.kit.spec.name === 'loft';
    const marks = PRIORITY_COLORS[this.kit.spec.name].map((c, i) => (loft ? new THREE.Color(c) : this.kit.glow(c, i === 3 ? 0.4 : 0.8)));
    const sheets = (loft ? ['#ecd3a0', '#e4c88f', '#f0dbb0'] : ['#24506e', '#1f4763']).map((c) => new THREE.Color(c));
    const m = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    const slide = new THREE.Matrix4();
    let n = 0;
    stacks.forEach((stack, i) => stack.forEach((t, k) => {
      const h = hash(t.id);
      // The offset comes from the task, so a sheet lies still until its place in the stack changes.
      local.makeRotationY(((h % 17) / 16 - 0.5) * 0.07).setPosition(TRAY.x + ((h % 7) / 6 - 0.5) * 0.012, TRAY.y + k * pitch, TRAY.z);
      m.multiplyMatrices(this.stations[i].frame, local);
      sheet.set(n, m, sheets[h % sheets.length]);
      // Index tabs take turns from left to right, so each one stays visible.
      if (loft) m.multiply(slide.makeTranslation(((k % 3) - 1) * 0.076, 0, 0));
      mark.set(n++, m, marks[priorityRank(t)]);
    }));
    sheet.commit(n);
    mark.commit(n);
  }

  private stackBooks(pending: number): void {
    const n = THREE.MathUtils.clamp(Math.floor(pending || 0), 0, BOOKS_MAX);
    if (!this.books || n === this.bookCount) return;
    this.bookCount = n;
    const { spec } = this.kit;
    const { prop, at, cover, pitch } = this.books;
    const palette = spec.name === 'loft' ? spec.accents[this.wing.kind].map((c) => new THREE.Color(c)) : [this.kit.glow(this.accent, 0.75)];
    const local = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      local.makeRotationY((((i * 7) % 5) / 4 - 0.5) * 0.14).setPosition(0, i * pitch, 0).premultiply(at);
      prop.set(i, local, palette[i % palette.length], cover);
    }
    prop.commit(n);
  }

  redraw(): void {
    this.board.draw(this.wing, true);
    this.notes?.draw(this.wing, true);
  }

  tick(dt: number, time: number, camera: THREE.Camera, seated: (key: string) => boolean): void {
    const loft = this.kit.spec.name === 'loft';
    const out = polar(this.layout.theta, 1);
    const toCam = camera.position.clone().sub(this.layout.center).setY(0).normalize();
    const facing = out.dot(toCam);
    if (this.layout.courtyard) {
      this.wallHeight = 1;
      this.wall.scale.y = 1;
      this.wall.visible = true;
    } else {
      // Sink the wall when the camera looks at its back, as in an architect's cutaway model.
      const target = facing > 0.12 ? 0.02 : 1;
      if (this.wallHeight < 0) this.wallHeight = target;
      this.wallHeight += (target - this.wallHeight) * Math.min(1, dt * 7);
      this.wall.scale.y = this.wallHeight;
      this.wall.visible = this.wallHeight > 0.03;
    }
    const near = camera.position.distanceTo(this.layout.center) < PROP_RANGE;
    this.trays.sheet.group.visible = this.trays.mark.group.visible = this.books!.prop.group.visible = near;
    const { inner, outer, theta, origin, platform } = this.layout;
    if (this.layout.courtyard) {
      this.anchor.copy(polar(theta, (inner + outer) / 2, platform + 2.05)).add(origin);
    } else {
      this.anchor.copy(polar(theta, THREE.MathUtils.lerp((inner + outer) / 2, outer - 0.3, this.wallHeight), platform + THREE.MathUtils.lerp(2.1, 2.7, this.wallHeight))).add(origin);
    }

    // Turn the nameplate so the visitor can always read it.
    const flip = facing > 0.05;
    const mat = this.plate.material;
    if (flip !== this.plateFlipped) {
      mat.opacity -= dt * 6;
      if (mat.opacity <= 0) {
        this.plateFlipped = flip;
        mat.map!.rotation = flip ? Math.PI : 0;
      }
    } else mat.opacity = Math.min(1, mat.opacity + dt * 5);

    this.fold(dt);
    this.hover += ((this.highlighted ? 1 : 0) - this.hover) * Math.min(1, dt * 10);
    this.border.color.copy(loft ? new THREE.Color(this.accent) : this.kit.glow(this.accent, 0.62)).multiplyScalar(1 + this.hover * (loft ? 0.35 : 1.1));

    this.stations.forEach((s, i) => {
      const active = s.running && seated(s.key);
      s.on += ((active ? 1 : 0) - s.on) * Math.min(1, dt * 3);
      s.pool.material.opacity = s.on * (loft ? 0.16 : 0.3);
      const lift = this.pulse(s, dt);
      s.screens.forEach((m, k) => {
        const flicker = 1 + Math.sin(time * 3.1 + i + k * 2) * 0.03 * s.on;
        m.material.color.setScalar((loft ? 0.34 + s.on * 0.8 : 0.1 + s.on * 0.95) * flicker * lift);
        s.maps[k].offset.y -= dt * 0.05 * s.on * (k ? 0.55 : 1);
      });
      this.dim(s, dt);
    });
  }
}

/** Narrower than a workstation. Origin at the sitter, who faces +z. */
function foldingDesk(kit: Kit, accent: string): Batch {
  const b = new Batch();
  const [y, z] = [DESK_HEIGHT, 0.66];
  if (kit.spec.name === 'loft') {
    b.box('wood', WOOD, 1.04, 0.04, 0.5, { y: y - 0.02, z }, 0.014);
    for (const s of [-1, 1]) {
      // Two crossed legs and a foot on each side
      for (const k of [-1, 1]) b.box('wood', WALNUT, 0.035, 0.8, 0.045, { x: s * 0.42, y: (y - 0.04) / 2, z, rx: k * 0.5 }, 0.008);
      b.box('wood', WALNUT, 0.045, 0.035, 0.44, { x: s * 0.42, y: y - 0.06, z }, 0.008);
    }
    b.box('wood', WALNUT, 0.84, 0.03, 0.03, { y: 0.37, z }, 0.008);
    b.box('wood', '#e9dcc4', 0.42, 0.015, 0.27, { y: y + 0.008, z: z - 0.02 }, 0.005);
    b.at({ y: y + 0.012, z: z + 0.12, rx: 0.24 }, () => {
      b.box('wood', '#e9dcc4', 0.42, 0.28, 0.014, { y: 0.14 }, 0.005);
      b.box('glow', '#35567a', 0.385, 0.245, 0.003, { y: 0.14, z: -0.009 });
      for (let i = 0; i < 5; i++) b.box('glow', i % 2 ? '#dbe8f5' : accent, 0.12 + ((i * 5) % 4) * 0.045, 0.014, 0.003, { x: 0.07 - ((i * 3) % 4) * 0.02, y: 0.225 - i * 0.042, z: -0.0115 });
    });
  } else {
    const g = kit.spec.glowGain;
    b.box('glass', '#a8e2ff', 1.06, 0.026, 0.5, { y: y - 0.013, z }, 0.01);
    for (const s of [-1, 1]) {
      b.box('metal', '#93a0b4', 1.08, 0.022, 0.022, { y: y - 0.013, z: z + s * 0.25 }, 0.006);
      b.box('metal', '#3a4657', 0.05, y - 0.03, 0.3, { x: s * 0.44, y: (y - 0.03) / 2, z, rz: -s * 0.1 }, 0.012);
    }
    b.box('glow', accent, 1.02, 0.01, 0.01, { y: y - 0.032, z: z + 0.262, gain: g });
    b.box('glow', accent, 0.4, 0.004, 0.11, { y: y + 0.006, z: z - 0.1, gain: 0.45 });
    // A thin panel of light with a few lines on it, for the screen
    b.box('glass', '#a8e2ff', 0.6, 0.34, 0.008, { y: y + 0.28, z: z + 0.18 });
    b.box('glow', accent, 0.6, 0.008, 0.012, { y: y + 0.1, z: z + 0.18, gain: g });
    for (let i = 0; i < 6; i++) b.box('glow', i % 3 ? accent : '#dff3ff', 0.16 + ((i * 5) % 4) * 0.07, 0.014, 0.004, { x: 0.1 - ((i * 3) % 4) * 0.025, y: y + 0.4 - i * 0.046, z: z + 0.173, gain: 0.75 });
  }
  return b.at({ y: -0.045 }, () => stool(b, kit, kit.spec.name === 'loft' ? accent : '#33425a'));
}

/** An arc on the floor that fades out behind its head. The fade is in the vertex color, for additive light. */
function comet(inner: number, outer: number, span: number): THREE.BufferGeometry {
  const g = sector(inner, outer, 0, span, 40);
  const uv = g.attributes.uv;
  const col = new Float32Array(uv.count * 3);
  for (let i = 0; i < uv.count; i++) col.fill((1 - uv.getX(i)) ** 2, i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** A plaster panel with an optional arched opening. The base sits at y = 0. */
function archPanel(w: number, h: number, half: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h);
  s.lineTo(-w / 2, h);
  s.closePath();
  if (half > 0) {
    const hole = new THREE.Path();
    hole.moveTo(-half, 0.42);
    hole.lineTo(-half, 1.84);
    hole.absarc(0, 1.84, half, Math.PI, 0, true);
    hole.lineTo(half, 0.42);
    hole.closePath();
    s.holes.push(hole);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.2, bevelEnabled: false, curveSegments: 16 });
  return g.translate(0, 0, -0.1);
}
