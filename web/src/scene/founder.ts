import * as THREE from 'three';
import type { Agent } from '../model/company';
import type { DecisionKind } from '../model/moments';
import { Batch } from './batch';
import { Character, REST, type Persona, type Pose } from './character';
import type { Kit } from './kit';
import type { Ring, Spot } from './layout';

const HEADING_TIME = 9;
const HOME_YAW = -0.3;
const HEAD_Y = 0.265;
const SKIN = '#c98a62';
const HAIR = '#241a18';

/** What the founder does in person. Nobody moves for an automatic approval. */
export type Gesture = Exclude<DecisionKind, 'auto-approved'>;
const GESTURE_TIME: Record<Gesture, number> = { approved: 2.1, returned: 2.4, rejected: 2.7, greenlit: 3.2 };
const FLASH_TIME = 1.9;

const CAPE_COLS = 16;
const CAPE_ROWS = 14;
const MOUTH_SEGS = 12;

interface Expression {
  smile: number;
  open: number;
  browL: number;
  browR: number;
  tiltL: number;
  tiltR: number;
  lidRest: number;
  squint: number;
}

interface FaceRig {
  group: THREE.Group;
  irisL: THREE.Group;
  irisR: THREE.Group;
  lidL: THREE.Mesh;
  lidR: THREE.Mesh;
  lowerLidL: THREE.Mesh;
  lowerLidR: THREE.Mesh;
  browL: THREE.Group;
  browR: THREE.Group;
  mouthGeo: THREE.BufferGeometry;
  mouthCavityGeo: THREE.BufferGeometry;
  mouthTeethGeo: THREE.BufferGeometry;
  mouthCavity: THREE.Mesh;
  mouthTeeth: THREE.Mesh;
}

interface CapeRig {
  outer: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  lining: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  geo: THREE.BufferGeometry;
  rest: Float32Array;
}

/** A pale coat on the dark floor and a dark coat on the pale one, so the founder always stands out. */
function persona(kit: Kit): Persona {
  const loft = kit.spec.name === 'loft';
  return {
    look: {
      top: 'founder',
      main: loft ? '#162344' : '#ede5d5',
      under: loft ? '#fbf4e4' : '#152038',
      legs: loft ? '#111b35' : '#1b253a',
      shoes: loft ? '#5c3119' : '#c99437',
      hair: 'swept',
    },
    skin: SKIN,
    hair: HAIR,
    rim: { color: loft ? '#ffc765' : '#ffd073', strength: loft ? 0.24 : 0.38 },
  };
}

const NOBODY: Agent = {
  key: 'founder', project: '', role: 'founder', kind: 'advisory', status: 'idle', run: null, config: {}, provider: null, model: null,
  activity: '', taskId: null, tasks: [], gateTasks: [], pendingApproval: null, runs: [],
};

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The sovereign figure in the middle of the dais. Surveys the floor in royal regalia and flowing cape,
 * tracks waiting envoys with expressive facial cues, and delivers each decision with a signature gesture.
 */
export class Founder extends Character {
  private emblem: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private crownJewel: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private sceptreOrb: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private sceptreRings: THREE.Group;
  private gemMat: THREE.MeshBasicMaterial;
  private cape: CapeRig;
  private face: FaceRig;
  private gesture: { kind: Gesture; age: number } | null = null;
  /** The sovereign gems show the color of the last decision for a moment. */
  private flash: { color: THREE.Color; age: number } | null = null;
  private gold: THREE.Color;
  private attentive = 0;
  private greeting = 0;
  private aim: THREE.Vector3 | null = null;
  private hold = 0;

  // Dynamic cloth & facial animation state (mutated in-place, zero per-tick allocations).
  private lastYaw = HOME_YAW;
  private capeSwing = 0;
  private capeBillow = 0;
  private gazeX = 0;
  private gazeY = 0;
  private blinkTimer = 2.4;
  private blinkProgress = 0;
  private doubleBlink = false;
  private expr: Expression = { smile: 0.32, open: 0, browL: 0.002, browR: 0.002, tiltL: 0, tiltR: 0, lidRest: 0.32, squint: 0.14 };
  private exprGoal: Expression = { smile: 0.32, open: 0, browL: 0.002, browR: 0.002, tiltL: 0, tiltR: 0, lidRest: 0.32, squint: 0.14 };

  /** `headings` are the directions worth a look when nobody waits. */
  constructor(kit: Kit, at: THREE.Vector3, ring: Ring, private headings: number[]) {
    const spot: Spot = { pos: at, yaw: HOME_YAW, sit: false, exit: [], theta: 0, ring };
    super(NOBODY, spot, kit, '#e9b347', persona(kit));
    const loft = kit.spec.name === 'loft';
    this.group.scale.setScalar(1.16);
    this.turnRate = 2.4;
    this.pick.userData = { type: 'dais' };
    this.gold = kit.glow('#ffbe45', loft ? 1.0 : 1.22);
    this.gemMat = new THREE.MeshBasicMaterial({ color: this.gold.clone() });

    // Sovereign Chest Medallion, Metallic Regalia, Crown, Sceptre, Flowing Cape, and Expressive Face Rig.
    this.emblem = this.buildRegalia(kit, loft);
    this.crownJewel = this.buildCrown(kit, loft);
    const sceptre = this.buildSceptre(kit, loft);
    this.sceptreOrb = sceptre.orb;
    this.sceptreRings = sceptre.rings;
    this.cape = this.buildCape(loft);
    this.face = this.buildFaceRig();
    this.updateMouth(this.expr.smile, this.expr.open);
  }

  /** Look at a point in the world, or go back to surveying. */
  attend(at: THREE.Vector3 | null): void {
    this.aim = at;
  }

  /**
   * A decision went out: turn to `at` and answer with a gesture. That is the person who asked, or the
   * company that got its green light. `calm` leaves only the color of the sovereign gems.
   */
  decide(kind: Gesture, at: THREE.Vector3 | null, calm: boolean): void {
    const { spec } = this.kit;
    const loft = spec.name === 'loft';
    if (calm || !loft) {
      const color = { approved: spec.glow.done, returned: spec.glow.attention, rejected: spec.glow.danger, greenlit: spec.glow.calm }[kind];
      this.flash = { color: loft ? new THREE.Color(color) : this.kit.glow(color, 1.3), age: 0 };
    }
    if (calm) return;
    this.gesture = { kind, age: 0 };
    if (at) {
      this.aim = at.clone();
      this.hold = GESTURE_TIME[kind] + 0.6;
    }
  }

  get deciding(): boolean {
    return this.hold > 0;
  }

  override tick(dt: number, time: number, calm: boolean): void {
    if (this.gesture && (this.gesture.age += dt) >= GESTURE_TIME[this.gesture.kind]) this.gesture = null;
    this.hold = Math.max(0, this.hold - dt);
    this.attentive += ((this.aim ? 1 : 0) - this.attentive) * Math.min(1, dt * 3);
    const greetWant = (this.highlight || this.selected) && !this.gesture ? 1 : 0;
    this.greeting += (greetWant - this.greeting) * Math.min(1, dt * 4.5);

    if (this.aim) this.spot.yaw = Math.atan2(this.aim.x - this.spot.pos.x, this.aim.z - this.spot.pos.z);
    else if (calm) this.spot.yaw = HOME_YAW;
    else {
      // Every second look returns to the visitor.
      const beat = Math.floor(time / HEADING_TIME);
      this.spot.yaw = beat % 2 || !this.headings.length ? HOME_YAW : this.headings[(beat / 2) % this.headings.length];
    }

    const prevYaw = this.group.rotation.y;
    super.tick(dt, time, calm);
    this.anchor.y += 0.64;

    const yawVel = dt > 1e-4 ? wrap(this.group.rotation.y - prevYaw) / dt : 0;
    this.lastYaw = this.group.rotation.y;

    this.updateCape(dt, time, calm, yawVel);
    this.updateFace(dt, time, calm);
    this.updateGems(dt, time, calm);
  }

  protected override updateRing(dt: number, time: number): void {
    const boost = this.gesture?.kind === 'greenlit' ? 0.35 : this.gesture ? 0.18 : 0;
    const want = Math.min(1, (this.highlight || this.selected ? 1 : 0.58 + Math.sin(time * 1.6) * 0.08) + boost);
    this.ringFull.material.color.copy(this.kit.glow('#ffb63a', 0.78));
    this.ringFull.material.opacity += (want - this.ringFull.material.opacity) * Math.min(1, dt * 6);
    this.ringArcs.visible = false;
  }

  protected override target(t: number): Pose {
    const breath = Math.sin(t * 1.45);
    const shift = Math.sin(t * 0.38);
    const p: Pose = { ...REST };
    p.y += breath * 0.0045;
    p.tilt = shift * 0.022;
    p.lean = -0.042 + breath * 0.012 + this.attentive * 0.055;
    // Grounded subtle weight transfer between feet so the stance breathes organically.
    p.kL = Math.max(0, shift) * 0.075;
    p.lL = -p.kL * 0.5;
    p.kR = Math.max(0, -shift) * 0.075;
    p.lR = -p.kR * 0.5;

    // The head leads the body into a turn.
    const ahead = wrap(this.spot.yaw - this.group.rotation.y);
    p.headY = THREE.MathUtils.clamp(ahead, -0.78, 0.78) + Math.sin(t * 0.31) * 0.24 * (1 - this.attentive * 0.8);
    p.headX = -0.035 + this.attentive * 0.055 + Math.sin(t * 0.23) * 0.032;
    p.headZ = Math.sin(t * 0.29) * 0.03 * (1 - this.attentive * 0.5);

    // Left hand holds the Sovereign Command Sceptre regally upright-angled in front-left.
    p.aL = -0.46 + breath * 0.018 - this.attentive * 0.08;
    p.aLz = 0.22;
    p.eL = -1.12 + breath * 0.022;

    // Right hand cycles calmly between commanding lectern poise and thoughtful contemplation,
    // and opens welcomingly toward waiting envoys.
    const ponder = this.attentive < 0.25 && !this.gesture
      ? THREE.MathUtils.smoothstep(Math.sin(t * 0.22), 0.55, 0.92) * (1 - this.greeting * 0.8)
      : 0;
    p.aR = THREE.MathUtils.lerp(0.06 - this.attentive * 0.44, -0.72, ponder);
    p.aRz = THREE.MathUtils.lerp(-0.17 - this.attentive * 0.12, 0.16, ponder);
    p.eR = THREE.MathUtils.lerp(-0.24 - this.attentive * 0.66, -1.85, ponder);
    if (ponder > 0.01) {
      p.headX += ponder * 0.055;
      p.headZ += ponder * 0.05;
    }

    // Subtle gracious nod when visitor focuses or hovers on the dais.
    if (this.greeting > 0.02 && !this.gesture && this.attentive < 0.3) {
      p.headX += Math.sin(t * 1.4) * 0.025 * this.greeting;
      p.lean += 0.025 * this.greeting;
    }

    if (this.gesture) this.gesturePose(p, this.gesture.kind, this.gesture.age / GESTURE_TIME[this.gesture.kind]);
    return p;
  }

  /** `u` runs from 0 to 1 over the decision gesture. */
  private gesturePose(p: Pose, kind: Gesture, u: number): void {
    const { lerp, smoothstep } = THREE.MathUtils;
    if (kind === 'approved') {
      // Royal Seal of Approval: decisive double nod, right-hand seal flourish, sceptre raised in crisp affirmation.
      const k = smoothstep(u, 0, 0.18) * (1 - smoothstep(u, 0.8, 1));
      const stamp = Math.sin(smoothstep(u, 0.15, 0.72) * Math.PI);
      p.headX += Math.max(0, Math.sin(u * Math.PI * 4)) * 0.4;
      p.lean += k * 0.085;
      p.aR = lerp(p.aR, -1.42 + stamp * 0.34, k);
      p.eR = lerp(p.eR, -0.58 - stamp * 0.25, k);
      p.aRz = lerp(p.aRz, -0.24, k);
      p.aL = lerp(p.aL, -0.82, k);
      p.eL = lerp(p.eL, -0.92, k);
      return;
    }
    const k = smoothstep(u, 0, 0.18) * (1 - smoothstep(u, 0.78, 1));
    if (kind === 'returned') {
      // Measured revision: empathetic head tilt, open-palm two-beat offering hand, calm sceptre poise.
      const offer = Math.sin(u * Math.PI * 3) * 0.08;
      p.aR = lerp(p.aR, -0.98 + offer, k);
      p.eR = lerp(p.eR, -0.46 - offer, k);
      p.aRz = lerp(p.aRz, -0.34, k);
      p.aL = lerp(p.aL, -0.52, k);
      p.eL = lerp(p.eL, -1.08, k);
      p.headZ = lerp(p.headZ, 0.24, k);
      p.headX += 0.07 * k;
      p.lean += 0.065 * k;
    } else if (kind === 'rejected') {
      // Sovereign Veto: dignified draw-back, two deliberate head shakes, decisive right-hand halt wave, sceptre planted.
      const wave = Math.sin(smoothstep(u, 0.16, 0.82) * Math.PI * 3);
      p.headY += Math.sin(smoothstep(u, 0.08, 0.9) * Math.PI * 4) * 0.46;
      p.headX += 0.08 * k;
      p.lean -= 0.06 * k;
      p.aR = lerp(p.aR, -0.88, k);
      p.eR = lerp(p.eR, -0.78, k);
      p.aRz = lerp(p.aRz, -0.36 + wave * 0.24, k);
      p.aL = lerp(p.aL, -0.32, k);
      p.eL = lerp(p.eL, -1.24, k);
    } else {
      // Grand Sovereign Proclamation (greenlit): sceptre lifted high in left hand while right arm sweeps heroically across the deck.
      const sweep = smoothstep(u, 0.14, 0.76);
      const lift = smoothstep(u, 0.08, 0.34) * (1 - smoothstep(u, 0.78, 1));
      p.aR = lerp(p.aR, -1.58, k);
      p.eR = lerp(p.eR, -0.14, k);
      p.aRz = lerp(p.aRz, lerp(0.58, -1.22, sweep), k);
      p.aL = lerp(p.aL, -2.08, lift);
      p.aLz = lerp(p.aLz, 0.42, lift);
      p.eL = lerp(p.eL, -0.44, lift);
      p.twist += lerp(0.24, -0.34, sweep) * k;
      p.headY += lerp(0.28, -0.38, sweep) * k;
      p.headX -= 0.12 * k;
      p.lean -= 0.06 * k;
    }
  }

  // ------------------------------------------------------------------ sovereign regalia
  /** Metallic gold pauldrons, collar trim, chain of office, sash clasps, belt, cuffs, and glowing chest medallion. */
  private buildRegalia(kit: Kit, loft: boolean): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#f7d882' : '#ffe196';
    const metal = kit.mats.metal;

    const b = new Batch();
    // Standing royal collar top metallic gold piping.
    b.add(
      new THREE.LatheGeometry(
        [[0.145, 0.654], [0.159, 0.656], [0.161, 0.667], [0.146, 0.666]].map(([x, y]) => new THREE.Vector2(x, y)),
        36, 0.78, Math.PI * 2 - 1.56,
      ),
      'metal', bright, {},
    );

    // Sculpted layered metallic shoulder pauldrons & bullion fringe tassels.
    for (const k of [-1, 1]) {
      // Main curved pauldron plate and raised crest ridge.
      b.ball('metal', gold, 0.102, { x: 0.214 * k, y: 0.488, sx: 1.04, sy: 0.36, sz: 0.96, rz: -0.22 * k }, 18);
      b.torus('metal', bright, 0.088, 0.011, { x: 0.218 * k, y: 0.494, rx: Math.PI / 2, rz: -0.22 * k, sy: 0.92 }, Math.PI * 1.4, 24);
      b.box('metal', bright, 0.112, 0.018, 0.032, { x: 0.206 * k, y: 0.514, rz: -0.24 * k }, 0.007);
      // Bullion gold fringe tassels arrayed along the outer curve of each epaulette.
      for (let i = -2; i <= 2; i++) {
        const a = i * 0.28;
        b.capsule('metal', gold, 0.0085, 0.042, {
          x: (0.292 + Math.cos(a) * 0.014) * k,
          y: 0.448 - Math.abs(i) * 0.004,
          z: Math.sin(a) * 0.072,
          rz: 0.14 * k,
        });
      }
      // Sculpted octagonal shoulder cape clasps.
      b.add(new THREE.OctahedronGeometry(0.028), 'metal', bright, { x: 0.142 * k, y: 0.468, z: 0.136, sz: 0.42 });
      b.torus('metal', gold, 0.026, 0.006, { x: 0.142 * k, y: 0.468, z: 0.138, ry: 0.32 * k }, Math.PI * 2, 16);
    }

    // Draping metallic gold collarbone cape chain between the two clasps.
    for (let i = 0; i <= 8; i++) {
      const u = (i / 8) * 2 - 1;
      const sag = (1 - u * u) * 0.052;
      b.ball('metal', i % 2 ? bright : gold, i % 2 ? 0.01 : 0.012, {
        x: u * 0.136,
        y: 0.464 - sag,
        z: 0.14 + (1 - u * u) * 0.034,
      }, 10);
    }

    // Ceremonial Chain of Office sweeping across the chest into the central Starburst Sovereign Bezel.
    for (let i = 0; i <= 10; i++) {
      const u = (i / 10) * 2 - 1;
      const curve = 1 - u * u;
      b.ball('metal', i % 2 ? bright : gold, i % 2 ? 0.012 : 0.016, {
        x: u * 0.165,
        y: 0.445 - curve * 0.165,
        z: 0.135 + curve * 0.048,
        sz: 0.55,
      }, 10);
    }
    // Central Starburst Sovereign Medallion bezel & rays at chest center.
    b.torus('metal', bright, 0.052, 0.009, { x: 0, y: 0.285, z: 0.181 }, Math.PI * 2, 24);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const len = i % 2 === 0 ? 0.028 : 0.018;
      b.box('metal', bright, 0.01, len, 0.008, {
        x: Math.sin(a) * (0.056 + len * 0.35),
        y: 0.285 + Math.cos(a) * (0.056 + len * 0.35),
        z: 0.18,
        rz: -a,
      }, 0.003);
    }
    // Left-breast sovereign house star crest.
    b.add(new THREE.OctahedronGeometry(0.024), 'metal', bright, { x: 0.118, y: 0.362, z: 0.178, sz: 0.36 });

    // Double-breasted gold buttons and horizontal brandebourg frog bars.
    for (let row = 0; row < 3; row++) {
      const y = 0.055 + row * 0.072;
      for (const k of [-1, 1]) {
        b.ball('metal', bright, 0.014, { x: 0.076 * k, y, z: 0.171 }, 10);
        b.box('metal', gold, 0.048, 0.009, 0.008, { x: 0.046 * k, y, z: 0.168 }, 0.003);
      }
    }

    // Metallic gold edge piping aligned flush along both sides of the imperial sash.
    b.at({ x: 0.01, y: 0.255, z: 0.154, rz: -0.58, rx: -0.05 }, () => {
      for (const s of [-1, 1]) {
        b.box('metal', bright, 0.009, 0.515, 0.014, { x: s * 0.031, z: 0.008 }, 0.003);
      }
    });

    // Sculpted metallic gold waist belt & octagonal sovereign buckle.
    b.torus('metal', gold, 0.194, 0.014, { y: 0.018, rx: Math.PI / 2, sy: 0.87 }, Math.PI * 2, 40);
    b.box('metal', bright, 0.072, 0.056, 0.022, { y: 0.018, z: 0.174 }, 0.01);
    b.box('metal', '#7b192d', 0.04, 0.028, 0.025, { y: 0.018, z: 0.176 }, 0.006);

    // Metallic gold hem filigree border around the flared coat tail.
    const hemPts = [[0.296, -0.62], [0.308, -0.62], [0.306, -0.594], [0.294, -0.594]].map(([x, y]) => new THREE.Vector2(x, y));
    b.add(new THREE.LatheGeometry(hemPts, 40, 0.36, Math.PI * 2 - 0.72), 'metal', gold, { sz: 0.86 });

    const regaliaGroup = new THREE.Group();
    regaliaGroup.name = 'sovereign-regalia';
    for (const geo of b.geometries().values()) {
      const mesh = new THREE.Mesh(geo, metal);
      mesh.castShadow = mesh.receiveShadow = true;
      regaliaGroup.add(mesh);
    }
    this.joints.torso.add(regaliaGroup);

    // Metallic gold double bullion cuff rings on both forearms.
    for (const s of ['L', 'R'] as const) {
      const cb = new Batch();
      cb.torus('metal', bright, 0.053, 0.0075, { y: -0.172, rx: Math.PI / 2 }, Math.PI * 2, 24);
      cb.torus('metal', gold, 0.051, 0.0065, { y: -0.194, rx: Math.PI / 2 }, Math.PI * 2, 24);
      const cuffMesh = new THREE.Mesh([...cb.geometries().values()][0], metal);
      cuffMesh.name = `sovereign-cuff-${s}`;
      cuffMesh.castShadow = true;
      this.joints[`fore${s}`].add(cuffMesh);
    }

    // Glowing Sovereign Medallion centerpiece inside the starburst bezel.
    const emblem = new THREE.Mesh(new THREE.OctahedronGeometry(0.036), this.gemMat);
    emblem.name = 'sovereign-emblem';
    emblem.scale.z = 0.44;
    emblem.position.set(0, 0.285, 0.188);
    this.joints.torso.add(emblem);
    return emblem;
  }

  /** Architectural sculpted sovereign crown resting atop the swept hair with a luminous central jewel. */
  private buildCrown(kit: Kit, loft: boolean): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fae096' : '#ffe6a6';
    const crown = new THREE.Group();
    crown.name = 'sovereign-crown';
    crown.position.set(0, HEAD_Y + 0.162, -0.014);
    crown.rotation.x = -0.18;

    const b = new Batch();
    // Main beveled circlet band + beaded upper and lower gold rims.
    const R = 0.238;
    const bandPts = [
      [R - 0.006, -0.022],
      [R + 0.004, -0.022],
      [R + 0.006, 0.024],
      [R - 0.005, 0.024],
      [R - 0.006, -0.022],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    b.add(new THREE.LatheGeometry(bandPts, 40, Math.PI / 40, Math.PI * 2), 'metal', gold, { sz: 0.97 });
    b.torus('metal', bright, R + 0.004, 0.0075, { y: -0.02, rx: Math.PI / 2, sy: 0.97 }, Math.PI * 2, 40);
    b.torus('metal', bright, R + 0.005, 0.0075, { y: 0.022, rx: Math.PI / 2, sy: 0.97 }, Math.PI * 2, 40);

    // Seven architectural sovereign spires (tallest lancet spire in front, stepping down around the brow).
    const spires: [number, number, number][] = [
      [0, 0.145, 0.032],
      [0.52, 0.098, 0.024],
      [-0.52, 0.098, 0.024],
      [1.08, 0.072, 0.021],
      [-1.08, 0.072, 0.021],
      [1.72, 0.048, 0.018],
      [-1.72, 0.048, 0.018],
    ];
    for (const [angle, height, radius] of spires) {
      const sx = Math.sin(angle) * (R + 0.002);
      const sz = Math.cos(angle) * (R + 0.002) * 0.97;
      // Faceted 4-sided lancet spire leaning subtly outward for a dramatic silhouette (YXZ order: Rx tilts +z, Ry aligns radially).
      b.cyl('metal', angle === 0 ? bright : gold, 0.002, radius, height, {
        x: sx * 1.03,
        y: 0.022 + height * 0.5,
        z: sz * 1.03,
        ry: angle,
        rx: 0.14,
      }, 4);
      // Crown finial pearl atop each spire.
      b.ball('metal', bright, angle === 0 ? 0.015 : 0.011, {
        x: sx * 1.07,
        y: 0.024 + height + 0.006,
        z: sz * 1.07,
      }, 10);
    }

    // Subtle filigree chevrons between the front spires and a 4-prong bezel for the central crown jewel.
    for (const k of [-1, 1]) {
      b.box('metal', gold, 0.068, 0.01, 0.012, { x: 0.064 * k, y: 0.036, z: 0.224, ry: 0.28 * k, rz: -0.24 * k }, 0.003);
      b.box('metal', gold, 0.064, 0.009, 0.011, { x: 0.172 * k, y: 0.032, z: 0.158, ry: 0.78 * k, rz: -0.2 * k }, 0.003);
    }
    b.torus('metal', bright, 0.025, 0.0055, { x: 0, y: 0.05, z: 0.256 }, Math.PI * 2, 16);

    const mesh = new THREE.Mesh([...b.geometries().values()][0], kit.mats.metal);
    mesh.name = 'sovereign-crown-band';
    mesh.castShadow = mesh.receiveShadow = true;
    crown.add(mesh);

    // Central luminous sovereign crown diamond mounted proud of the front spire bezel.
    const jewel = new THREE.Mesh(new THREE.OctahedronGeometry(0.026), this.gemMat);
    jewel.name = 'sovereign-crown-jewel';
    jewel.scale.set(0.85, 1.15, 0.52);
    jewel.position.set(0, 0.05, 0.264);
    crown.add(jewel);

    this.joints.head.add(crown);
    return jewel;
  }

  /** Architectural Sovereign Command Sceptre held in the left hand with orbiting gold rings & glowing finial orb. */
  private buildSceptre(kit: Kit, loft: boolean): { orb: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; rings: THREE.Group } {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fae096' : '#ffe6a6';
    const shaftColor = loft ? '#3a2216' : '#182338';

    const sceptre = new THREE.Group();
    sceptre.name = 'sovereign-sceptre';
    // Positioned at the left hand grip; rotated so +y points upright when left elbow bends ~90deg.
    sceptre.position.set(0.01, -0.245, 0.015);
    sceptre.rotation.set(Math.PI / 2 - 0.16, 0, -0.08);

    const sb = new Batch();
    // Tapered architectural shaft.
    sb.cyl('skin', shaftColor, 0.015, 0.011, 0.52, { y: 0.04 }, 14);
    const shaftMesh = new THREE.Mesh([...sb.geometries().values()][0], this.material);
    shaftMesh.castShadow = true;
    sceptre.add(shaftMesh);

    const mb = new Batch();
    // Gold pommel cap, grip collars, and upper crown cradle.
    mb.ball('metal', gold, 0.02, { y: -0.225 }, 12);
    mb.cyl('metal', bright, 0.018, 0.014, 0.036, { y: -0.205 }, 14);
    for (const y of [-0.045, 0.055, 0.265]) mb.torus('metal', bright, 0.019, 0.0055, { y, rx: Math.PI / 2 }, Math.PI * 2, 18);
    // Sculpted 4-petal gold finial cradle at the sceptre head.
    mb.cyl('metal', gold, 0.034, 0.016, 0.05, { y: 0.305 }, 16);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      mb.box('metal', bright, 0.009, 0.064, 0.009, { x: Math.sin(a) * 0.036, y: 0.352, z: Math.cos(a) * 0.036, rx: -0.22 * Math.cos(a), rz: 0.22 * Math.sin(a) }, 0.003);
    }
    const hardware = new THREE.Mesh([...mb.geometries().values()][0], kit.mats.metal);
    hardware.castShadow = true;
    sceptre.add(hardware);

    // Delicate orbital rings around the glowing sceptre orb.
    const rings = new THREE.Group();
    rings.position.y = 0.368;
    const rb = new Batch();
    rb.torus('metal', bright, 0.052, 0.0045, { rx: 0.55, ry: 0.2 }, Math.PI * 2, 28);
    rb.torus('metal', gold, 0.046, 0.004, { rx: -0.7, rz: 0.6 }, Math.PI * 2, 28);
    const ringMesh = new THREE.Mesh([...rb.geometries().values()][0], kit.mats.metal);
    rings.add(ringMesh);
    sceptre.add(rings);

    // Glowing sovereign octahedron finial orb.
    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.032), this.gemMat);
    orb.name = 'sovereign-sceptre-orb';
    orb.position.y = 0.368;
    sceptre.add(orb);

    this.joints.foreL.add(sceptre);
    return { orb, rings };
  }

  // ------------------------------------------------------------------ flowing cape
  /** Double-faced royal cape (outer embroidered fabric + imperial crimson lining) with vertex-driven drapery physics. */
  private buildCape(loft: boolean): CapeRig {
    const stride = CAPE_COLS + 1;
    const count = stride * (CAPE_ROWS + 1);
    const rest = new Float32Array(count * 3);
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);

    const cloakBase = new THREE.Color(loft ? '#17254a' : '#e6ddc8');
    const cloakDeep = new THREE.Color(loft ? '#101a36' : '#cfc4ab');
    const goldBorder = new THREE.Color(loft ? '#e6b74b' : '#f2c453');
    const tmp = new THREE.Color();

    for (let r = 0; r <= CAPE_ROWS; r++) {
      const v = r / CAPE_ROWS;
      const flare = 1 + 1.68 * Math.pow(v, 0.92);
      const pleatAmp = 0.026 * Math.pow(v, 0.85);
      for (let c = 0; c <= CAPE_COLS; c++) {
        const u = (c / CAPE_COLS) * 2 - 1;
        const theta = u * 1.18;
        const xTop = Math.sin(theta) * 0.228;
        const yTop = 0.515 - Math.abs(u) * 0.036;
        const zTop = -0.02 - Math.cos(theta) * 0.178;

        const pleat = Math.cos(u * Math.PI * 3.0) * pleatAmp;
        const x = xTop * flare;
        const y = yTop - v * (1.20 - Math.abs(u) * 0.06);
        const z = zTop - 0.135 * v - 0.115 * v * v + 0.095 * (u * u) * (1 - 0.35 * v) - pleat;

        const idx = r * stride + c;
        rest[idx * 3] = pos[idx * 3] = x;
        rest[idx * 3 + 1] = pos[idx * 3 + 1] = y;
        rest[idx * 3 + 2] = pos[idx * 3 + 2] = z;
        uvs[idx * 2] = c / CAPE_COLS;
        uvs[idx * 2 + 1] = v;

        // Sculptural fold shading + royal gold embroidered hem and side border.
        const foldTint = 0.5 - 0.5 * Math.cos(u * Math.PI * 3.0);
        tmp.copy(cloakBase).lerp(cloakDeep, foldTint * 0.42 * v);
        const isHem = v >= 0.89 || (v >= 0.79 && v <= 0.83) || Math.abs(u) >= 0.92;
        if (isHem) tmp.lerp(goldBorder, v >= 0.89 ? 0.95 : 0.72);
        col[idx * 3] = tmp.r;
        col[idx * 3 + 1] = tmp.g;
        col[idx * 3 + 2] = tmp.b;
      }
    }

    const indices: number[] = [];
    for (let r = 0; r < CAPE_ROWS; r++) {
      for (let c = 0; c < CAPE_COLS; c++) {
        const a = r * stride + c;
        const b = a + 1;
        const d = (r + 1) * stride + c;
        const e = d + 1;
        // Outward winding so FrontSide normals point toward -z (away from the founder's back).
        indices.push(a, b, d, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    // Outer cape shares the character's golden Fresnel rim shader for cohesive lighting.
    const outerMat = this.material.clone();
    outerMat.side = THREE.FrontSide;
    outerMat.roughness = 0.72;
    outerMat.onBeforeCompile = (shader) => {
      shader.uniforms.uRim = this.rim;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uRim;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float rimF = pow(1.0 - clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0), 2.4);
          totalEmissiveRadiance += uRim.rgb * uRim.a * rimF;`,
        );
    };
    outerMat.customProgramCacheKey = () => 'dais-founder-cape';

    const liningMat = new THREE.MeshStandardMaterial({
      color: loft ? '#82192e' : '#781529',
      roughness: 0.84,
      side: THREE.BackSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const outer = new THREE.Mesh(geo, outerMat);
    outer.name = 'sovereign-cape';
    outer.castShadow = outer.receiveShadow = true;

    const lining = new THREE.Mesh(geo, liningMat);
    lining.name = 'sovereign-cape-lining';
    lining.receiveShadow = true;

    this.joints.torso.add(outer, lining);
    return { outer, lining, geo, rest };
  }

  /** Animate cape drapery waves, turn-lag sweep, and heroic gesture billow (or hold sculpted rest in calm mode). */
  private updateCape(dt: number, time: number, calm: boolean, yawVel: number): void {
    const { geo, rest } = this.cape;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;

    if (calm) {
      this.capeSwing = 0;
      this.capeBillow = 0;
      let dirty = false;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] !== rest[i]) {
          arr[i] = rest[i];
          dirty = true;
        }
      }
      if (dirty) {
        pos.needsUpdate = true;
        geo.computeVertexNormals();
      }
      return;
    }

    const clampedYawVel = THREE.MathUtils.clamp(yawVel, -3.5, 3.5);
    let gestureImpulse = 0;
    if (this.gesture) {
      const u = this.gesture.age / GESTURE_TIME[this.gesture.kind];
      const env = Math.sin(Math.PI * Math.min(1, u));
      gestureImpulse = this.gesture.kind === 'greenlit' ? env * 1.15 : this.gesture.kind === 'approved' ? env * 0.55 : env * 0.35;
    }

    const kSwing = Math.min(1, dt * 5.2);
    const kBillow = Math.min(1, dt * 4.5);
    this.capeSwing += (-clampedYawVel * 0.45 - this.capeSwing) * kSwing;
    const wantBillow = Math.min(1.4, Math.abs(clampedYawVel) * 0.42 + gestureImpulse);
    this.capeBillow += (wantBillow - this.capeBillow) * kBillow;

    const stride = CAPE_COLS + 1;
    for (let r = 0; r <= CAPE_ROWS; r++) {
      const v = r / CAPE_ROWS;
      const w = Math.pow(v, 1.35);
      for (let c = 0; c <= CAPE_COLS; c++) {
        const u = (c / CAPE_COLS) * 2 - 1;
        const i3 = (r * stride + c) * 3;
        const rx = rest[i3];
        const ry = rest[i3 + 1];
        const rz = rest[i3 + 2];

        if (r === 0) {
          arr[i3] = rx;
          arr[i3 + 1] = ry;
          arr[i3 + 2] = rz;
          continue;
        }

        const primaryWave = Math.sin(time * 2.15 - v * 4.4 + u * 1.35) * 0.048 * w;
        const secondaryRipple = Math.sin(time * 3.65 - v * 6.8 - u * 2.4) * 0.021 * w;
        const gentleSway = Math.sin(time * 1.35 - v * 2.5) * 0.024 * w;

        const dx = gentleSway + this.capeSwing * 0.3 * w;
        const dz = primaryWave + secondaryRipple - Math.abs(this.capeSwing) * 0.15 * w - this.capeBillow * 0.24 * w;
        const lift = (Math.abs(this.capeSwing) * 0.065 + this.capeBillow * 0.115 + Math.max(0, -primaryWave) * 0.45) * w;

        arr[i3] = rx + dx;
        arr[i3 + 1] = Math.max(-0.76, ry + lift);
        arr[i3 + 2] = rz + dz;
      }
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  // ------------------------------------------------------------------ expressive face rig
  /** Articulated eyes with tracking irises & eyelids, sculpted eyebrows, and deforming expressive mouth. */
  private buildFaceRig(): FaceRig {
    const group = new THREE.Group();
    group.name = 'sovereign-face';
    const S = 'skin' as const;

    const buildEye = (side: 1 | -1) => {
      const socket = new THREE.Group();
      socket.position.set(0.078 * side, HEAD_Y + 0.012, 0.197);
      socket.rotation.y = 0.35 * side;

      // Sclera base flush on the face contour.
      const sb = new Batch().ball(S, '#fbf7f0', 0.031, { sx: 1.05, sy: 1.24, sz: 0.32 }, 14);
      const sclera = new THREE.Mesh([...sb.geometries().values()][0], this.material);
      socket.add(sclera);

      // Expressive iris + twin specular catchlights (tracks target gaze).
      const iris = new THREE.Group();
      iris.position.set(0, 0, 0.0085);
      const ib = new Batch();
      ib.ball(S, '#1c181d', 0.021, { sy: 1.18, sz: 0.32 }, 12);
      ib.ball(S, '#ffffff', 0.0072, { x: 0.006, y: 0.009, z: 0.0055, sz: 0.35 }, 8);
      ib.ball(S, '#ffe8be', 0.0038, { x: -0.006, y: -0.006, z: 0.0055, sz: 0.35 }, 8);
      iris.add(new THREE.Mesh([...ib.geometries().values()][0], this.material));
      socket.add(iris);

      // Upper eyelid cap anchored at top rim; scales smoothly down in y for natural blinks & brow focus.
      const lb = new Batch();
      lb.add(new THREE.SphereGeometry(0.0335, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54), S, SKIN, { y: -0.039, sx: 1.12, sy: 1.26, sz: 0.54 });
      const lid = new THREE.Mesh([...lb.geometries().values()][0], this.material);
      lid.position.set(0, 0.039, 0.004);
      lid.scale.y = 0.32;
      socket.add(lid);

      // Lower eyelid cheek-lift rim (rises subtly during warm Duchenne smiles).
      const llb = new Batch();
      llb.add(new THREE.SphereGeometry(0.0325, 12, 8, 0, Math.PI * 2, Math.PI * 0.56, Math.PI * 0.44), S, SKIN, { y: 0.038, sx: 1.08, sy: 1.22, sz: 0.52 });
      const lowerLid = new THREE.Mesh([...llb.geometries().values()][0], this.material);
      lowerLid.position.set(0, -0.038, 0.004);
      lowerLid.scale.y = 0.14;
      socket.add(lowerLid);

      group.add(socket);
      return { iris, lid, lowerLid };
    };

    const leftEye = buildEye(1);
    const rightEye = buildEye(-1);

    // Articulated sculpted eyebrows.
    const buildBrow = (side: 1 | -1) => {
      const brow = new THREE.Group();
      brow.position.set(0.08 * side, HEAD_Y + 0.074, 0.201);
      brow.rotation.y = 0.36 * side;
      const bb = new Batch();
      bb.box(S, HAIR, 0.044, 0.017, 0.018, { x: -0.014 * side, y: 0.002, rz: 0.08 * side }, 0.007);
      bb.box(S, HAIR, 0.038, 0.013, 0.016, { x: 0.018 * side, y: -0.002, rz: -0.16 * side }, 0.006);
      brow.add(new THREE.Mesh([...bb.geometries().values()][0], this.material));
      group.add(brow);
      return brow;
    };
    const browL = buildBrow(1);
    const browR = buildBrow(-1);

    // Expressive deforming mouth ribbons (front lips + layered speaking interior & teeth tucked cleanly inside the lip gap).
    const makeRibbonGeo = (segs: number, hex: string, stripCount = 1) => {
      const stripVerts = (segs + 1) * 2;
      const vertCount = stripVerts * stripCount;
      const pos = new Float32Array(vertCount * 3);
      const col = new Float32Array(vertCount * 3);
      const uv = new Float32Array(vertCount * 2);
      const c = new THREE.Color(hex);
      for (let i = 0; i < vertCount; i++) {
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
        uv[i * 2] = Math.floor((i % stripVerts) / 2) / segs;
        uv[i * 2 + 1] = i % 2;
      }
      const idx: number[] = [];
      for (let s = 0; s < stripCount; s++) {
        const base = s * stripVerts;
        for (let i = 0; i < segs; i++) {
          const a = base + i * 2;
          idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(idx);
      return geo;
    };

    const mouthGeo = makeRibbonGeo(MOUTH_SEGS, '#7a3129', 2);
    const mouthMesh = new THREE.Mesh(mouthGeo, this.material);
    mouthMesh.name = 'sovereign-mouth';
    group.add(mouthMesh);

    const mouthCavityGeo = makeRibbonGeo(MOUTH_SEGS, '#3b1416', 1);
    const mouthCavity = new THREE.Mesh(mouthCavityGeo, this.material);
    mouthCavity.name = 'sovereign-mouth-cavity';
    mouthCavity.visible = false;
    group.add(mouthCavity);

    const mouthTeethGeo = makeRibbonGeo(MOUTH_SEGS, '#fbf6ec', 1);
    const mouthTeeth = new THREE.Mesh(mouthTeethGeo, this.material);
    mouthTeeth.name = 'sovereign-mouth-teeth';
    mouthTeeth.visible = false;
    group.add(mouthTeeth);

    this.joints.head.add(group);
    return {
      group,
      irisL: leftEye.iris,
      irisR: rightEye.iris,
      lidL: leftEye.lid,
      lidR: rightEye.lid,
      lowerLidL: leftEye.lowerLid,
      lowerLidR: rightEye.lowerLid,
      browL,
      browR,
      mouthGeo,
      mouthCavityGeo,
      mouthTeethGeo,
      mouthCavity,
      mouthTeeth,
    };
  }

  /** Update upper/lower lip ribbon curvature and layered speaking cavity/teeth strictly inside the parted-lip gap. */
  private updateMouth(smile: number, open: number): void {
    const pos = this.face.mouthGeo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const baseY = HEAD_Y - 0.068;
    const halfWidth = 0.046 + Math.max(0, smile) * 0.008;
    const lowerBase = (MOUTH_SEGS + 1) * 6;

    for (let i = 0; i <= MOUTH_SEGS; i++) {
      const u = (i / MOUTH_SEGS) * 2 - 1;
      const arch = 1 - u * u;
      const x = u * halfWidth;
      const z = 0.2095 - 0.0055 * u * u;
      const curve = (u * u - 0.45) * smile * 0.022;
      const gap = arch * open * 0.017;
      const lipThick = 0.0044 * (0.45 + 0.55 * arch);

      const uTop = baseY + curve + gap * 0.35 + lipThick;
      const uBot = baseY + curve + gap * 0.35;
      const lTop = baseY + curve - gap * 0.65;
      const lBot = baseY + curve - gap * 0.65 - lipThick;

      const up = i * 6;
      arr[up] = x; arr[up + 1] = uTop; arr[up + 2] = z;
      arr[up + 3] = x; arr[up + 4] = uBot; arr[up + 5] = z;

      const lo = lowerBase + i * 6;
      arr[lo] = x; arr[lo + 1] = lTop; arr[lo + 2] = z;
      arr[lo + 3] = x; arr[lo + 4] = lBot; arr[lo + 5] = z;
    }
    pos.needsUpdate = true;
    this.face.mouthGeo.computeVertexNormals();
    this.face.mouthGeo.computeBoundingSphere();

    const showOpen = open > 0.06;
    const showTeeth = showOpen && smile > 0.15;
    this.face.mouthCavity.visible = showOpen;
    this.face.mouthTeeth.visible = showTeeth;

    if (showOpen) {
      // Dark mouth cavity recessed strictly between head contour (~0.2045) and teeth/lips (0.2080 / 0.2095),
      // vertically clamped strictly inside the parted-lip gap [lTop, uBot].
      const cPos = this.face.mouthCavityGeo.attributes.position as THREE.BufferAttribute;
      const cArr = cPos.array as Float32Array;
      for (let i = 0; i <= MOUTH_SEGS; i++) {
        const u = ((i / MOUTH_SEGS) * 2 - 1) * 0.84;
        const arch = 1 - u * u;
        const x = u * halfWidth;
        const z = 0.2065 - 0.0055 * u * u;
        const curve = (u * u - 0.45) * smile * 0.022;
        const gap = arch * open * 0.017;
        const topY = baseY + curve + gap * 0.35 - gap * 0.03;
        const botY = baseY + curve - gap * 0.65 + gap * 0.03;
        const k = i * 6;
        cArr[k] = x; cArr[k + 1] = topY; cArr[k + 2] = z;
        cArr[k + 3] = x; cArr[k + 4] = botY; cArr[k + 5] = z;
      }
      cPos.needsUpdate = true;
      this.face.mouthCavityGeo.computeVertexNormals();
      this.face.mouthCavityGeo.computeBoundingSphere();
    }

    if (showTeeth) {
      // Subtle upper teeth glint strictly between mouthCavity (0.2065) and sovereign-mouth (0.2095).
      const tPos = this.face.mouthTeethGeo.attributes.position as THREE.BufferAttribute;
      const tArr = tPos.array as Float32Array;
      for (let i = 0; i <= MOUTH_SEGS; i++) {
        const u = ((i / MOUTH_SEGS) * 2 - 1) * 0.56;
        const arch = 1 - u * u;
        const x = u * halfWidth;
        const z = 0.208 - 0.0055 * u * u;
        const curve = (u * u - 0.45) * smile * 0.022;
        const gap = arch * open * 0.017;
        const topY = baseY + curve + gap * 0.35 - gap * 0.06;
        const botY = topY - Math.min(0.0042, gap * 0.42);
        const k = i * 6;
        tArr[k] = x; tArr[k + 1] = topY; tArr[k + 2] = z;
        tArr[k + 3] = x; tArr[k + 4] = botY; tArr[k + 5] = z;
      }
      tPos.needsUpdate = true;
      this.face.mouthTeethGeo.computeVertexNormals();
      this.face.mouthTeethGeo.computeBoundingSphere();
    }
  }

  /** Drive expressive facial animation: emotion blending, blinking, eye-tracking, and speaking cadence. */
  private updateFace(dt: number, time: number, calm: boolean): void {
    const g = this.exprGoal;
    // Default serene confident sovereign poise.
    g.smile = 0.32;
    g.open = 0;
    g.browL = 0.002;
    g.browR = 0.002;
    g.tiltL = 0;
    g.tiltR = 0;
    g.lidRest = 0.30;
    g.squint = 0.14;

    if (this.gesture) {
      const { kind, age } = this.gesture;
      const u = age / GESTURE_TIME[kind];
      const env = THREE.MathUtils.smoothstep(u, 0, 0.16) * (1 - THREE.MathUtils.smoothstep(u, 0.78, 1));
      const speak = calm ? 0 : Math.max(0, Math.sin(u * Math.PI * 5)) * env;
      if (kind === 'approved') {
        g.smile = THREE.MathUtils.lerp(0.32, 0.96, env);
        g.open = speak * 0.42;
        g.browL = g.browR = 0.015 * env;
        g.tiltL = g.tiltR = -0.1 * env;
        g.lidRest = 0.26;
        g.squint = THREE.MathUtils.lerp(0.14, 0.56, env);
      } else if (kind === 'returned') {
        g.smile = THREE.MathUtils.lerp(0.32, 0.16, env);
        g.open = speak * 0.48;
        g.browL = 0.013 * env;
        g.browR = 0.004 * env;
        g.tiltL = -0.12 * env;
        g.tiltR = -0.03 * env;
        g.lidRest = 0.34;
        g.squint = 0.18;
      } else if (kind === 'rejected') {
        g.smile = THREE.MathUtils.lerp(0.32, -0.78, env);
        g.open = 0;
        g.browL = g.browR = -0.014 * env;
        g.tiltL = g.tiltR = 0.26 * env;
        g.lidRest = THREE.MathUtils.lerp(0.30, 0.56, env);
        g.squint = 0.08;
      } else {
        // Grand greenlit triumph.
        g.smile = THREE.MathUtils.lerp(0.32, 1.0, env);
        g.open = speak * 0.68;
        g.browL = g.browR = 0.019 * env;
        g.tiltL = g.tiltR = -0.14 * env;
        g.lidRest = THREE.MathUtils.lerp(0.30, 0.18, env);
        g.squint = THREE.MathUtils.lerp(0.14, 0.5, env);
      }
    } else if (this.attentive > 0.15) {
      // Thoughtful focused scrutiny while listening to a waiting envoy.
      const k = this.attentive;
      g.smile = THREE.MathUtils.lerp(0.32, 0.12, k);
      g.browL = THREE.MathUtils.lerp(0.002, 0.009, k);
      g.browR = THREE.MathUtils.lerp(0.002, -0.003, k);
      g.tiltL = -0.06 * k;
      g.tiltR = 0.10 * k;
      g.lidRest = THREE.MathUtils.lerp(0.30, 0.38, k);
      g.squint = 0.12;
    } else if (this.greeting > 0.05) {
      // Warm welcoming acknowledgment when the visitor hovers or selects the dais.
      const k = this.greeting;
      g.smile = THREE.MathUtils.lerp(0.32, 0.74, k);
      g.browL = g.browR = THREE.MathUtils.lerp(0.002, 0.013, k);
      g.tiltL = g.tiltR = -0.08 * k;
      g.lidRest = 0.26;
      g.squint = THREE.MathUtils.lerp(0.14, 0.44, k);
    }

    const kExpr = calm ? 1 : Math.min(1, dt * 8.5);
    const e = this.expr;
    e.smile += (g.smile - e.smile) * kExpr;
    e.open += (g.open - e.open) * kExpr;
    e.browL += (g.browL - e.browL) * kExpr;
    e.browR += (g.browR - e.browR) * kExpr;
    e.tiltL += (g.tiltL - e.tiltL) * kExpr;
    e.tiltR += (g.tiltR - e.tiltR) * kExpr;
    e.lidRest += (g.lidRest - e.lidRest) * kExpr;
    e.squint += (g.squint - e.squint) * kExpr;

    // Natural smooth blinking with occasional double-blink cadence.
    let blink = 0;
    if (!calm) {
      this.blinkTimer -= dt;
      if (this.blinkTimer <= 0) {
        this.blinkProgress += dt / 0.15;
        if (this.blinkProgress >= 1) {
          this.blinkProgress = 0;
          if (!this.doubleBlink && Math.sin(time * 3.7 + this.phase) > 0.76) {
            this.doubleBlink = true;
            this.blinkTimer = 0.14;
          } else {
            this.doubleBlink = false;
            this.blinkTimer = 2.2 + Math.abs(Math.sin(time * 5.3 + this.phase)) * 3.4;
          }
        }
        blink = Math.sin(this.blinkProgress * Math.PI);
      }
    }

    // Smooth eye-tracking leading head turns + subtle living micro-saccades.
    const ahead = wrap(this.spot.yaw - this.lastYaw);
    const wantGazeX = calm ? 0 : THREE.MathUtils.clamp(ahead * 1.15 + Math.sin(time * 0.72) * 0.25 * (1 - this.attentive), -1, 1);
    const wantGazeY = calm ? 0 : THREE.MathUtils.clamp(-this.pose.headX * 1.3 + Math.sin(time * 0.53) * 0.15, -0.8, 0.8);
    const kGaze = calm ? 1 : Math.min(1, dt * 11);
    this.gazeX += (wantGazeX - this.gazeX) * kGaze;
    this.gazeY += (wantGazeY - this.gazeY) * kGaze;

    const ix = this.gazeX * 0.008;
    const iy = this.gazeY * 0.0055;
    this.face.irisL.position.set(ix, iy, 0.0085);
    this.face.irisR.position.set(ix, iy, 0.0085);

    const upperLid = THREE.MathUtils.lerp(e.lidRest, 1.72, blink);
    this.face.lidL.scale.y = upperLid;
    this.face.lidR.scale.y = upperLid;
    this.face.lowerLidL.scale.y = e.squint;
    this.face.lowerLidR.scale.y = e.squint;

    this.face.browL.position.y = HEAD_Y + 0.074 + e.browL;
    this.face.browR.position.y = HEAD_Y + 0.074 + e.browR;
    this.face.browL.rotation.z = -0.06 + e.tiltL;
    this.face.browR.rotation.z = 0.06 - e.tiltR;

    this.updateMouth(e.smile, e.open);
  }

  /** Animate the synchronized sovereign gems (chest medallion, crown diamond, sceptre finial orb). */
  private updateGems(dt: number, time: number, calm: boolean): void {
    this.emblem.rotation.z = calm ? 0 : Math.sin(time * 0.9) * 0.12;
    this.sceptreOrb.rotation.y = calm ? 0 : time * 1.1;
    this.sceptreRings.rotation.y = calm ? 0 : -time * 0.75;
    this.sceptreRings.rotation.z = calm ? 0 : Math.sin(time * 0.85) * 0.14;

    if (!this.flash) {
      this.gemMat.color.copy(this.gold);
      const pulse = calm ? 1 : 1 + Math.sin(time * 1.8) * 0.04;
      this.emblem.scale.set(pulse, pulse, 0.44);
      this.crownJewel.scale.set(0.85 * pulse, 1.15 * pulse, 0.52);
      this.sceptreOrb.scale.setScalar(pulse);
      return;
    }

    const u = (this.flash.age += dt) / FLASH_TIME;
    const k = u < 1 ? Math.min(1, u * 7) * (1 - u) : 0;
    this.gemMat.color.copy(this.gold).lerp(this.flash.color, Math.min(1, k * 1.65));
    if (!calm) {
      const s = 1 + k * 0.52;
      this.emblem.scale.set(s, s, 0.44);
      this.crownJewel.scale.set(0.85 * s, 1.15 * s, 0.52);
      this.sceptreOrb.scale.setScalar(s);
    }
    if (u >= 1) this.flash = null;
  }
}
