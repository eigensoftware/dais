import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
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

/** Base hovering elevation of the celestial Founder above the dais plinth (in character-local units). */
const LEVITATION_LIFT = 0.28;
const MOTE_COUNT = 14;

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

interface AstrolabeRig {
  group: THREE.Group;
  outerRing: THREE.Group;
  midRing: THREE.Group;
  innerRing: THREE.Group;
  corona: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  coronaMat: THREE.MeshBasicMaterial;
  coronaBase: THREE.Color;
  coronaBaseOpacity: number;
}

interface WingRig {
  group: THREE.Group;
  left: THREE.Group;
  right: THREE.Group;
  leftOuter: THREE.Group;
  rightOuter: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  baseOpacity: number;
}

interface StaffRig {
  group: THREE.Group;
  orb: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  pommelGem: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  outerRing: THREE.Group;
  innerRing: THREE.Group;
  aura: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  auraMat: THREE.MeshBasicMaterial;
  auraBase: THREE.Color;
  auraBaseOpacity: number;
}

interface SigilRig {
  group: THREE.Group;
  outerRing: THREE.Group;
  innerRing: THREE.Group;
  aura: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  motesGroup: THREE.Group;
  motes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
  sigilMat: THREE.MeshBasicMaterial;
  auraMat: THREE.MeshBasicMaterial;
  baseColor: THREE.Color;
  sigilBaseOpacity: number;
  auraBaseOpacity: number;
}

/** A pale coat on the dark floor and a dark coat on the pale one, so the founder always stands out. */
function persona(kit: Kit): Persona {
  const loft = kit.spec.name === 'loft';
  return {
    look: {
      top: 'founder',
      main: loft ? '#142042' : '#f0e8d8',
      under: loft ? '#fbf4e4' : '#141e36',
      legs: loft ? '#101a34' : '#1a243a',
      shoes: loft ? '#5c3119' : '#cfa042',
      hair: 'swept',
    },
    skin: SKIN,
    hair: HAIR,
    rim: { color: loft ? '#ffcb68' : '#ffd57a', strength: loft ? 0.28 : 0.48 },
  };
}

const NOBODY: Agent = {
  key: 'founder', project: '', role: 'founder', kind: 'advisory', status: 'idle', run: null, config: {}, provider: null, model: null,
  activity: '', taskId: null, tasks: [], gateTasks: [], pendingApproval: null, runs: [],
};

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Build a sculpted, gently curved tapered astral feather vane along +Y with a slight 3D diamond
 * cross-section and luminous root-to-tip vertex color gradient.
 */
function featherVaneGeometry(
  length: number,
  width: number,
  curveX: number,
  curveZ: number,
  rootHex: string,
  midHex: string,
  tipHex: string,
): THREE.BufferGeometry {
  const segs = 8;
  const cols = 3; // left edge, central ridge, right edge
  const count = (segs + 1) * cols;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);

  const cRoot = new THREE.Color(rootHex);
  const cMid = new THREE.Color(midHex);
  const cTip = new THREE.Color(tipHex);
  const tmp = new THREE.Color();

  for (let r = 0; r <= segs; r++) {
    const v = r / segs;
    // Fullest near v ~ 0.36, tapering smoothly to a razor-graceful point at root and tip.
    const env = Math.sin(Math.pow(v, 0.72) * Math.PI);
    const halfW = width * 0.5 * env;
    const ridgeZ = 0.008 * env;
    const cx = curveX * v * v;
    const cy = length * v;
    const cz = curveZ * v * v;

    if (v < 0.45) tmp.copy(cRoot).lerp(cMid, v / 0.45);
    else tmp.copy(cMid).lerp(cTip, (v - 0.45) / 0.55);

    for (let c = 0; c < cols; c++) {
      const side = c - 1; // -1, 0, +1
      const idx = r * cols + c;
      pos[idx * 3] = cx + side * halfW;
      pos[idx * 3 + 1] = cy;
      pos[idx * 3 + 2] = cz + (side === 0 ? ridgeZ : -ridgeZ * 0.35);

      // Slightly brighter along the central luminous spine than at the feathered outer vane edges.
      const edgeFade = side === 0 ? 1.0 : 0.76;
      col[idx * 3] = tmp.r * edgeFade;
      col[idx * 3 + 1] = tmp.g * edgeFade;
      col[idx * 3 + 2] = tmp.b * edgeFade;

      uv[idx * 2] = c * 0.5;
      uv[idx * 2 + 1] = v;
    }
  }

  const indices: number[] = [];
  for (let r = 0; r < segs; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const nonIndexed = geo.toNonIndexed();
  geo.dispose();
  return nonIndexed;
}

/**
 * The mythical celestial overseeing Founder in the heart of the dais. Levitates above a rotating
 * astral sigil, framed by a counter-rotating armillary astrolabe halo and articulated starlight
 * wings, wielding a full-height celestial command staff while delivering expressive decisions.
 */
export class Founder extends Character {
  private emblem: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private crownJewel: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private staff: StaffRig;
  private astrolabe: AstrolabeRig;
  private wings: WingRig;
  private sigil: SigilRig;
  private gemMat: THREE.MeshBasicMaterial;
  private cape: CapeRig;
  private face: FaceRig;
  private gesture: { kind: Gesture; age: number } | null = null;
  /** The celestial gems & astral aura show the color of the last decision for a moment. */
  private flash: { color: THREE.Color; age: number } | null = null;
  private gold: THREE.Color;
  private tmpColor = new THREE.Color();
  private tmpQuatA = new THREE.Quaternion();
  private tmpQuatB = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private attentive = 0;
  private greeting = 0;
  private aim: THREE.Vector3 | null = null;
  private hold = 0;

  // Dynamic cloth, celestial & facial animation state (mutated in-place, zero per-tick allocations).
  private lastYaw = HOME_YAW;
  private capeSwing = 0;
  private capeBillow = 0;
  private astrolabeSpin = 0;
  private staffSpin = 0;
  private sigilSpin = 0;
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
    this.pick.scale.set(1.2, 1.35, 1.2);
    this.pick.position.y = 1.35;
    this.pick.userData = { type: 'dais' };
    this.gold = kit.glow('#ffbe45', loft ? 1.0 : 1.25);
    this.gemMat = new THREE.MeshBasicMaterial({ color: this.gold.clone() });

    // Start immediately in the serene levitating stance & staff-holding pose so frame 0 has no floor-to-air jump.
    this.pose.y = REST.y + LEVITATION_LIFT;
    this.pose.aL = -0.26;
    this.pose.aLz = 0.24;
    this.pose.eL = -1.12;
    this.pose.lL = 0.05;
    this.pose.kL = 0.09;
    this.pose.lR = -0.13;
    this.pose.kR = 0.34;
    this.joints.hips.position.y = this.pose.y;
    this.joints.armL.rotation.set(this.pose.aL, 0, this.pose.aLz);
    this.joints.foreL.rotation.x = this.pose.eL;
    this.joints.legL.rotation.x = this.pose.lL;
    this.joints.shinL.rotation.x = this.pose.kL;
    this.joints.legR.rotation.x = this.pose.lR;
    this.joints.shinR.rotation.x = this.pose.kR;

    // Sovereign Regalia, Crown, Celestial Command Staff, Astrolabe Halo, Astral Wings,
    // Levitation Sigil & Motes, Flowing Cape, and Expressive Face Rig.
    this.emblem = this.buildRegalia(kit, loft);
    this.crownJewel = this.buildCrown(kit, loft);
    this.staff = this.buildCommandStaff(kit, loft);
    this.astrolabe = this.buildAstrolabeHalo(kit, loft);
    this.wings = this.buildAstralWings(kit, loft);
    this.sigil = this.buildLevitationSigil(kit, loft);
    this.cape = this.buildCape(loft);
    this.face = this.buildFaceRig();
    this.updateMouth(this.expr.smile, this.expr.open);
    this.updateCelestial(0, 0, true, 0);
  }

  /** Look at a point in the world, or go back to surveying. */
  attend(at: THREE.Vector3 | null): void {
    this.aim = at;
  }

  /**
   * A decision went out: turn to `at` and answer with a gesture. That is the person who asked, or the
   * company that got its green light. `calm` leaves only the color of the celestial gems.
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
    // Keep floating founder nameplate cleanly above the top solar ray of the Astrolabe Halo.
    this.anchor.y += 0.94;

    const yawVel = dt > 1e-4 ? wrap(this.group.rotation.y - prevYaw) / dt : 0;
    this.lastYaw = this.group.rotation.y;

    const flashMix = this.updateGems(dt, time, calm);
    this.updateCelestial(dt, time, calm, flashMix);
    this.updateCape(dt, time, calm, yawVel);
    this.updateFace(dt, time, calm);
  }

  protected override updateRing(dt: number, time: number): void {
    const boost = this.gesture?.kind === 'greenlit' ? 0.35 : this.gesture ? 0.18 : 0;
    const want = Math.min(1, (this.highlight || this.selected ? 1 : 0.62 + Math.sin(time * 1.6) * 0.08) + boost);
    this.ringFull.material.color.copy(this.kit.glow('#ffb63a', 0.82));
    this.ringFull.material.opacity += (want - this.ringFull.material.opacity) * Math.min(1, dt * 6);
    this.ringArcs.visible = false;
  }

  protected override target(t: number): Pose {
    const breath = Math.sin(t * 1.45);
    const hover = Math.sin(t * 1.15) * 0.048 + Math.sin(t * 2.3 + 0.7) * 0.012;
    const drift = Math.sin(t * 0.42);
    const p: Pose = { ...REST };

    // Serene celestial levitation above the dais plinth with weightless airborne leg suspension.
    p.y = REST.y + LEVITATION_LIFT + hover;
    p.tilt = drift * 0.026;
    p.lean = -0.055 + breath * 0.014 + this.attentive * 0.06;
    p.lL = 0.05 + drift * 0.035;
    p.kL = 0.09 + Math.max(0, drift) * 0.05;
    p.lR = -0.13 - drift * 0.035;
    p.kR = 0.34 - drift * 0.05;

    // The head leads the body into a turn.
    const ahead = wrap(this.spot.yaw - this.group.rotation.y);
    p.headY = THREE.MathUtils.clamp(ahead, -0.78, 0.78) + Math.sin(t * 0.31) * 0.24 * (1 - this.attentive * 0.8);
    p.headX = -0.03 + this.attentive * 0.055 + Math.sin(t * 0.23) * 0.03;
    p.headZ = Math.sin(t * 0.29) * 0.03 * (1 - this.attentive * 0.5);

    // Left hand wields the full-height Celestial Command Staff upright beside the hovering figure.
    p.aL = -0.26 + breath * 0.018 - this.attentive * 0.05;
    p.aLz = 0.24;
    p.eL = -1.12 + breath * 0.02;

    // Right hand floats in serene overseer poise, opening toward waiting envoys or contemplating.
    const ponder = this.attentive < 0.25 && !this.gesture
      ? THREE.MathUtils.smoothstep(Math.sin(t * 0.22), 0.55, 0.92) * (1 - this.greeting * 0.8)
      : 0;
    p.aR = THREE.MathUtils.lerp(0.02 - this.attentive * 0.44, -0.72, ponder);
    p.aRz = THREE.MathUtils.lerp(-0.2 - this.attentive * 0.14, 0.16, ponder);
    p.eR = THREE.MathUtils.lerp(-0.28 - this.attentive * 0.64, -1.85, ponder);
    if (ponder > 0.01) {
      p.headX += ponder * 0.055;
      p.headZ += ponder * 0.05;
    }

    // Subtle gracious nod & gentle rise when visitor focuses or hovers on the dais.
    if (this.greeting > 0.02 && !this.gesture && this.attentive < 0.3) {
      p.y += 0.035 * this.greeting;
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
      // Celestial Seal of Approval: buoyant rise, decisive double nod, seal wave & staff flourish.
      const k = smoothstep(u, 0, 0.18) * (1 - smoothstep(u, 0.8, 1));
      const stamp = Math.sin(smoothstep(u, 0.15, 0.72) * Math.PI);
      p.y += k * 0.075;
      p.headX += Math.max(0, Math.sin(u * Math.PI * 4)) * 0.4;
      p.lean += k * 0.08;
      p.aR = lerp(p.aR, -1.42 + stamp * 0.34, k);
      p.eR = lerp(p.eR, -0.58 - stamp * 0.25, k);
      p.aRz = lerp(p.aRz, -0.26, k);
      p.aL = lerp(p.aL, -0.56, k);
      p.aLz = lerp(p.aLz, 0.26, k);
      p.eL = lerp(p.eL, -1.04, k);
      return;
    }
    const k = smoothstep(u, 0, 0.18) * (1 - smoothstep(u, 0.78, 1));
    if (kind === 'returned') {
      // Measured revision: empathetic head tilt, open-palm offering hand, calm hovering poise.
      const offer = Math.sin(u * Math.PI * 3) * 0.08;
      p.y += k * 0.025;
      p.aR = lerp(p.aR, -0.98 + offer, k);
      p.eR = lerp(p.eR, -0.46 - offer, k);
      p.aRz = lerp(p.aRz, -0.34, k);
      p.aL = lerp(p.aL, -0.32, k);
      p.eL = lerp(p.eL, -1.14, k);
      p.headZ = lerp(p.headZ, 0.24, k);
      p.headX += 0.07 * k;
      p.lean += 0.06 * k;
    } else if (kind === 'rejected') {
      // Sovereign Veto: elevated draw-back, deliberate head shakes, halt wave, staff planted firmly.
      const wave = Math.sin(smoothstep(u, 0.16, 0.82) * Math.PI * 3);
      const strike = Math.sin(smoothstep(u, 0.06, 0.36) * Math.PI);
      p.y += k * 0.05;
      p.headY += Math.sin(smoothstep(u, 0.08, 0.9) * Math.PI * 4) * 0.46;
      p.headX += 0.08 * k;
      p.lean -= 0.06 * k;
      p.aR = lerp(p.aR, -0.88, k);
      p.eR = lerp(p.eR, -0.78, k);
      p.aRz = lerp(p.aRz, -0.36 + wave * 0.24, k);
      p.aL = lerp(p.aL, -0.2 + strike * 0.12, k);
      p.eL = lerp(p.eL, -1.2 - strike * 0.08, k);
    } else {
      // Grand Celestial Proclamation (greenlit): triumphant levitation ascent, command staff raised high,
      // sweeping right arm across the portfolio while astral wings unfurl.
      const sweep = smoothstep(u, 0.14, 0.76);
      const lift = smoothstep(u, 0.08, 0.34) * (1 - smoothstep(u, 0.78, 1));
      p.y += lift * 0.18;
      p.lL = lerp(p.lL, 0.12, lift);
      p.kL = lerp(p.kL, 0.04, lift);
      p.lR = lerp(p.lR, -0.18, lift);
      p.kR = lerp(p.kR, 0.46, lift);
      p.aR = lerp(p.aR, -1.62, k);
      p.eR = lerp(p.eR, -0.14, k);
      p.aRz = lerp(p.aRz, lerp(0.56, -1.26, sweep), k);
      p.aL = lerp(p.aL, -1.12, lift);
      p.aLz = lerp(p.aLz, 0.30, lift);
      p.eL = lerp(p.eL, -0.94, lift);
      p.twist += lerp(0.24, -0.34, sweep) * k;
      p.headY += lerp(0.28, -0.38, sweep) * k;
      p.headX -= 0.12 * k;
      p.lean -= 0.07 * k;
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
      b.ball('metal', gold, 0.102, { x: 0.214 * k, y: 0.488, sx: 1.04, sy: 0.36, sz: 0.96, rz: -0.22 * k }, 18);
      b.torus('metal', bright, 0.088, 0.011, { x: 0.218 * k, y: 0.494, rx: Math.PI / 2, rz: -0.22 * k, sy: 0.92 }, Math.PI * 1.4, 24);
      b.box('metal', bright, 0.112, 0.018, 0.032, { x: 0.206 * k, y: 0.514, rz: -0.24 * k }, 0.007);
      for (let i = -2; i <= 2; i++) {
        const a = i * 0.28;
        b.capsule('metal', gold, 0.0085, 0.042, {
          x: (0.292 + Math.cos(a) * 0.014) * k,
          y: 0.448 - Math.abs(i) * 0.004,
          z: Math.sin(a) * 0.072,
          rz: 0.14 * k,
        });
      }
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
      b.cyl('metal', angle === 0 ? bright : gold, 0.002, radius, height, {
        x: sx * 1.03,
        y: 0.022 + height * 0.5,
        z: sz * 1.03,
        ry: angle,
        rx: 0.14,
      }, 4);
      b.ball('metal', bright, angle === 0 ? 0.015 : 0.011, {
        x: sx * 1.07,
        y: 0.024 + height + 0.006,
        z: sz * 1.07,
      }, 10);
    }

    for (const k of [-1, 1]) {
      b.box('metal', gold, 0.068, 0.01, 0.012, { x: 0.064 * k, y: 0.036, z: 0.224, ry: 0.28 * k, rz: -0.24 * k }, 0.003);
      b.box('metal', gold, 0.064, 0.009, 0.011, { x: 0.172 * k, y: 0.032, z: 0.158, ry: 0.78 * k, rz: -0.2 * k }, 0.003);
    }
    b.torus('metal', bright, 0.025, 0.0055, { x: 0, y: 0.05, z: 0.256 }, Math.PI * 2, 16);

    const mesh = new THREE.Mesh([...b.geometries().values()][0], kit.mats.metal);
    mesh.name = 'sovereign-crown-band';
    mesh.castShadow = mesh.receiveShadow = true;
    crown.add(mesh);

    const jewel = new THREE.Mesh(new THREE.OctahedronGeometry(0.026), this.gemMat);
    jewel.name = 'sovereign-crown-jewel';
    jewel.scale.set(0.85, 1.15, 0.52);
    jewel.position.set(0, 0.05, 0.264);
    crown.add(jewel);

    this.joints.head.add(crown);
    return jewel;
  }

  // ------------------------------------------------------------------ celestial command staff
  /** Full-height mythical Celestial Command Staff with helical filigree, crescent finial, gyroscopic rings & luminous core. */
  private buildCommandStaff(kit: Kit, loft: boolean): StaffRig {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fae096' : '#ffe8ab';
    const shaftColor = loft ? '#2b1b16' : '#131d34';

    const staff = new THREE.Group();
    staff.name = 'celestial-staff';
    // Mounted in the left hand grip; oriented upright when the left forearm holds it forward-left.
    staff.position.set(0.01, -0.245, 0.015);
    staff.rotation.set(Math.PI / 2 - 0.08, 0, -0.06);

    // Tapered full-height architectural shaft (-0.98 to +0.72, total staff height ~2.04 with finial).
    const sb = new Batch();
    sb.cyl('skin', shaftColor, 0.017, 0.012, 1.7, { y: -0.13 }, 14);
    const shaftMesh = new THREE.Mesh([...sb.geometries().values()][0], this.material);
    shaftMesh.castShadow = true;
    staff.add(shaftMesh);

    // Ornate metallic gold hardware: lower spear ferrule, grip guards, helical filigree coils, and sweeping crescent finial cradle.
    const mb = new Batch();
    // Lower counter-weight spear ferrule & bezel.
    mb.cyl('metal', gold, 0.018, 0.004, 0.11, { y: -0.99 }, 8);
    mb.torus('metal', bright, 0.02, 0.005, { y: -0.92, rx: Math.PI / 2 }, Math.PI * 2, 18);

    // Grip collars framing the Founder's hand.
    for (const y of [-0.11, -0.055, 0.055, 0.11, 0.42, 0.67]) {
      mb.torus('metal', bright, 0.021, 0.0055, { y, rx: Math.PI / 2 }, Math.PI * 2, 20);
    }

    // Twin helical gold filigree bands spiraling gracefully along the upper & lower shaft.
    for (let i = 0; i < 18; i++) {
      const u = i / 17;
      const y = -0.68 + u * 1.28;
      if (Math.abs(y) < 0.1) continue;
      const a = u * Math.PI * 5;
      const r = 0.018 + u * 0.003;
      mb.ball('metal', i % 2 ? bright : gold, 0.0065, { x: Math.sin(a) * r, y, z: Math.cos(a) * r }, 8);
    }

    // Flared lotus crown neck supporting the grand celestial crescent finial.
    mb.cyl('metal', gold, 0.042, 0.018, 0.075, { y: 0.725 }, 16);
    mb.torus('metal', bright, 0.044, 0.007, { y: 0.76, rx: Math.PI / 2 }, Math.PI * 2, 24);

    // Sweeping upward-opening golden crescent cradle centered at y = 0.88.
    mb.torus('metal', bright, 0.096, 0.011, { y: 0.88, rz: Math.PI * 0.82 }, Math.PI * 1.36, 36);
    mb.torus('metal', gold, 0.106, 0.0055, { y: 0.88, rz: Math.PI * 0.9 }, Math.PI * 1.2, 32);
    // Twin sculpted swept golden finial horns & crown apex needle.
    for (const k of [-1, 1]) {
      mb.cyl('metal', bright, 0.0025, 0.016, 0.145, { x: 0.088 * k, y: 0.96, rz: -0.22 * k }, 4);
      mb.ball('metal', bright, 0.011, { x: 0.106 * k, y: 1.032 }, 10);
    }
    mb.cyl('metal', bright, 0.002, 0.012, 0.095, { y: 1.035 }, 4);
    mb.ball('metal', bright, 0.009, { y: 1.086 }, 10);

    const hardware = new THREE.Mesh([...mb.geometries().values()][0], kit.mats.metal);
    hardware.castShadow = true;
    staff.add(hardware);

    // Twin counter-rotating gyroscopic armillary rings orbiting the finial crystal.
    const outerRing = new THREE.Group();
    outerRing.name = 'celestial-staff-ring-outer';
    outerRing.position.y = 0.88;
    const orb1 = new Batch();
    orb1.torus('metal', bright, 0.076, 0.0048, { rx: 0.52, ry: 0.24 }, Math.PI * 2, 32);
    orb1.ball('metal', bright, 0.0085, { x: 0.076 }, 8);
    orb1.ball('metal', bright, 0.0085, { x: -0.076 }, 8);
    outerRing.add(new THREE.Mesh([...orb1.geometries().values()][0], kit.mats.metal));
    staff.add(outerRing);

    const innerRing = new THREE.Group();
    innerRing.name = 'celestial-staff-ring-inner';
    innerRing.position.y = 0.88;
    const orb2 = new Batch();
    orb2.torus('metal', gold, 0.056, 0.0042, { rx: -0.78, rz: 0.62 }, Math.PI * 2, 28);
    innerRing.add(new THREE.Mesh([...orb2.geometries().values()][0], kit.mats.metal));
    staff.add(innerRing);

    // Luminous star-diamond core crystal & lower counter-weight pommel gem (both share this.gemMat).
    const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.036), this.gemMat);
    orb.name = 'celestial-staff-orb';
    orb.scale.set(0.92, 1.24, 0.92);
    orb.position.y = 0.88;
    staff.add(orb);

    const pommelGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.017), this.gemMat);
    pommelGem.name = 'celestial-staff-pommel-gem';
    pommelGem.scale.set(0.85, 1.35, 0.85);
    pommelGem.position.y = -1.045;
    staff.add(pommelGem);

    // Soft radiant starlight aura behind the finial crystal.
    const auraBase = loft ? new THREE.Color('#ffd37a') : kit.glow('#ffd882', 0.85);
    const auraBaseOpacity = loft ? 0.36 : 0.44;
    const auraMat = new THREE.MeshBasicMaterial({
      color: auraBase.clone(),
      ...(kit.halo ? { map: kit.halo } : {}),
      transparent: true,
      opacity: auraBaseOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const aura = new THREE.Mesh(new THREE.CircleGeometry(0.13, 28), auraMat);
    aura.name = 'celestial-staff-aura';
    aura.position.set(0, 0.88, -0.006);
    aura.renderOrder = 5;
    staff.add(aura);

    this.joints.foreL.add(staff);
    return { group: staff, orb, pommelGem, outerRing, innerRing, aura, auraMat, auraBase, auraBaseOpacity };
  }

  // ------------------------------------------------------------------ celestial astrolabe halo
  /** Multi-ring counter-rotating golden armillary astrolabe floating behind the Founder's head & crown. */
  private buildAstrolabeHalo(kit: Kit, loft: boolean): AstrolabeRig {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fce39c' : '#ffebb2';

    const group = new THREE.Group();
    group.name = 'celestial-astrolabe';
    // Placed cleanly behind the head/crown (z = -0.40) and inner wings so there is zero occlusion or clipping.
    group.position.set(0, 0.84, -0.40);

    // 1. Outer Celestial Meridian Ring with engraved degree ticks and 12 radiating solar-compass rays.
    const outerRing = new THREE.Group();
    outerRing.name = 'astrolabe-outer-ring';
    const ob = new Batch();
    ob.torus('metal', bright, 0.50, 0.011, {}, Math.PI * 2, 64);
    ob.torus('metal', gold, 0.462, 0.0065, {}, Math.PI * 2, 56);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ob.box('metal', i % 2 ? gold : bright, 0.006, 0.036, 0.007, {
        x: Math.sin(a) * 0.481,
        y: Math.cos(a) * 0.481,
        rz: -a,
      }, 0.002);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const major = i % 3 === 0;
      const medium = !major && i % 2 === 0;
      const len = major ? 0.165 : medium ? 0.105 : 0.068;
      const rad = major ? 0.018 : medium ? 0.013 : 0.009;
      ob.cyl('metal', major ? bright : gold, 0.002, rad, len, {
        x: Math.sin(a) * (0.50 + len * 0.5),
        y: Math.cos(a) * (0.50 + len * 0.5),
        rz: -a,
      }, 4);
      if (major) {
        ob.ball('metal', bright, 0.012, {
          x: Math.sin(a) * (0.50 + len + 0.008),
          y: Math.cos(a) * (0.50 + len + 0.008),
        }, 10);
      }
    }
    const outerMesh = new THREE.Mesh([...ob.geometries().values()][0], kit.mats.metal);
    outerMesh.castShadow = true;
    outerRing.add(outerMesh);
    group.add(outerRing);

    // 2. Middle Ecliptic Gimbal Ring with 4 orbiting luminous celestial star-nodes.
    const midRing = new THREE.Group();
    midRing.name = 'astrolabe-mid-ring';
    const mb = new Batch();
    mb.torus('metal', gold, 0.375, 0.009, {}, Math.PI * 2, 52);
    // Inscribed golden crescent arc inside the ecliptic ring.
    mb.torus('metal', bright, 0.338, 0.005, { rz: 0.4 }, Math.PI * 1.15, 36);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      mb.torus('metal', bright, 0.028, 0.005, { x: Math.sin(a) * 0.375, y: Math.cos(a) * 0.375 }, Math.PI * 2, 16);
    }
    midRing.add(new THREE.Mesh([...mb.geometries().values()][0], kit.mats.metal));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.02), this.gemMat);
      star.position.set(Math.sin(a) * 0.375, Math.cos(a) * 0.375, 0);
      midRing.add(star);
    }
    group.add(midRing);

    // 3. Inner Counter-Tilted Astral Dial Ring with delicate open crosshair arcs.
    const innerRing = new THREE.Group();
    innerRing.name = 'astrolabe-inner-ring';
    const ib = new Batch();
    ib.torus('metal', bright, 0.255, 0.0065, {}, Math.PI * 2, 44);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      ib.box('metal', gold, 0.0055, 0.068, 0.006, {
        x: Math.sin(a) * 0.22,
        y: Math.cos(a) * 0.22,
        rz: -a,
      }, 0.002);
    }
    innerRing.add(new THREE.Mesh([...ib.geometries().values()][0], kit.mats.metal));
    group.add(innerRing);

    // 4. Translucent luminous celestial corona ring nestled behind the armillary rings.
    const coronaBase = loft ? new THREE.Color('#ffda85') : kit.glow('#ffd278', 0.68);
    const coronaBaseOpacity = loft ? 0.24 : 0.28;
    const coronaMat = new THREE.MeshBasicMaterial({
      color: coronaBase.clone(),
      transparent: true,
      opacity: coronaBaseOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const corona = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.505, 56), coronaMat);
    corona.name = 'astrolabe-corona';
    corona.position.z = -0.014;
    corona.renderOrder = 4;
    group.add(corona);

    this.joints.torso.add(group);
    return { group, outerRing, midRing, innerRing, corona, coronaMat, coronaBase, coronaBaseOpacity };
  }

  // ------------------------------------------------------------------ articulated astral wings
  /** Sculpted pair of two-stage mythical astral wings (golden filigree spine + luminous starlight pinions). */
  private buildAstralWings(kit: Kit, loft: boolean): WingRig {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fce39c' : '#ffebb2';

    const rootHex = loft ? '#f6cb64' : '#ffdc86';
    const midHex = loft ? '#fff3cf' : '#c9e8ff';
    const tipHex = loft ? '#dfba6e' : '#1b3556';

    const baseColor = new THREE.Color('#ffffff');
    const baseOpacity = loft ? 0.64 : 0.84;
    const wingMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      color: baseColor.clone(),
      transparent: true,
      opacity: baseOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    });

    const group = new THREE.Group();
    group.name = 'celestial-wings';
    group.position.set(0, 0.45, -0.185);

    const buildHalf = (side: 1 | -1) => {
      const tag = side === 1 ? 'L' : 'R';
      const inner = new THREE.Group();
      inner.name = `astral-wing-${tag}`;
      inner.position.set(0.135 * side, 0, 0);

      // Inner filigree shoulder scroll & sweeping gold primary bone arch up to the wing wrist.
      const ib = new Batch();
      ib.torus('metal', bright, 0.04, 0.008, { x: 0.02 * side, y: 0.01 }, Math.PI * 2, 18);
      ib.ball('metal', bright, 0.022, { x: 0.02 * side, y: 0.01 }, 12);
      const archPts: [number, number, number][] = [
        [0.02, 0.01, 0],
        [0.11, 0.11, -0.02],
        [0.22, 0.21, -0.045],
        [0.34, 0.28, -0.07],
      ];
      for (let i = 0; i < archPts.length - 1; i++) {
        const [x0, y0, z0] = archPts[i];
        const [x1, y1, z1] = archPts[i + 1];
        const dx = (x1 - x0) * side;
        const dy = y1 - y0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dy, dz);
        const midX = (x0 + x1) * 0.5 * side;
        const midY = (y0 + y1) * 0.5;
        const midZ = (z0 + z1) * 0.5;
        const rz = -Math.atan2(dx, dy);
        ib.cyl('metal', i === 0 ? bright : gold, 0.01 - i * 0.0016, 0.013 - i * 0.0016, len * 1.04, {
          x: midX, y: midY, z: midZ, rz,
        }, 10);
      }
      // Wrist filigree medallion at the joint between inner arch and outer sweeping pinions.
      ib.ball('metal', bright, 0.02, { x: 0.34 * side, y: 0.28, z: -0.07 }, 12);
      ib.torus('metal', gold, 0.028, 0.005, { x: 0.34 * side, y: 0.28, z: -0.07 }, Math.PI * 2, 16);

      // 5 secondary inner astral plumes fanning gracefully downward & outward from the inner arch.
      const innerVanes: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 5; i++) {
        const u = i / 4;
        const ax = (0.08 + u * 0.25) * side;
        const ay = 0.07 + u * 0.19;
        const az = -0.018 - u * 0.05;
        const len = 0.30 + u * 0.20;
        const w = 0.085 + u * 0.022;
        const angle = -(2.45 - u * 0.45) * side;
        const quillLen = len * 0.72;
        const qx = ax - Math.sin(angle) * quillLen * 0.5;
        const qy = ay + Math.cos(angle) * quillLen * 0.5;
        ib.cyl('metal', bright, 0.002, 0.005, quillLen, { x: qx, y: qy, z: az, rz: angle }, 6);

        const vane = featherVaneGeometry(len, w, -0.032 * side, -0.025, rootHex, midHex, tipHex);
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(ax, ay, az),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.14 * side, angle, 'YXZ')),
          new THREE.Vector3(1, 1, 1),
        );
        vane.applyMatrix4(m);
        innerVanes.push(vane);
      }

      const innerFrame = new THREE.Mesh([...ib.geometries().values()][0], kit.mats.metal);
      innerFrame.castShadow = true;
      inner.add(innerFrame);

      const mergedInnerVanes = mergeGeometries(innerVanes, false)!;
      innerVanes.forEach((g) => g.dispose());
      const innerPlumes = new THREE.Mesh(mergedInnerVanes, wingMat);
      innerPlumes.name = `astral-wing-plumes-inner-${tag}`;
      innerPlumes.renderOrder = 5;
      inner.add(innerPlumes);

      // Outer articulated pinion fan pivoting cleanly at the wing wrist.
      const outer = new THREE.Group();
      outer.name = `astral-wing-outer-${tag}`;
      outer.position.set(0.34 * side, 0.28, -0.07);

      const ob = new Batch();
      // Sweeping upper metallic filigree crest extending along the outer wing ridge.
      ob.cyl('metal', bright, 0.0028, 0.01, 0.28, { x: 0.125 * side, y: 0.06, z: -0.022, rz: -1.12 * side }, 8);

      // 7 sweeping primary astral pinions fanning dramatically upward, outward, and gracefully downward
      // while staying cleanly inside the circling dossier orbit (world radius < 1.50 vs dossier 1.62).
      const outerVanes: THREE.BufferGeometry[] = [];
      const primaries: { ox: number; oy: number; len: number; width: number; angle: number; curve: number }[] = [
        { ox: 0.22, oy: 0.105, len: 0.48, width: 0.095, angle: -0.68, curve: -0.06 },
        { ox: 0.18, oy: 0.09, len: 0.55, width: 0.105, angle: -0.94, curve: -0.07 },
        { ox: 0.14, oy: 0.07, len: 0.57, width: 0.11, angle: -1.20, curve: -0.07 },
        { ox: 0.10, oy: 0.05, len: 0.54, width: 0.105, angle: -1.48, curve: -0.06 },
        { ox: 0.065, oy: 0.03, len: 0.49, width: 0.10, angle: -1.74, curve: -0.05 },
        { ox: 0.03, oy: 0.01, len: 0.44, width: 0.092, angle: -1.98, curve: -0.04 },
        { ox: 0.00, oy: -0.01, len: 0.39, width: 0.085, angle: -2.22, curve: -0.035 },
      ];
      for (const spec of primaries) {
        const ax = spec.ox * side;
        const ay = spec.oy;
        const az = -0.012 - spec.ox * 0.07;
        const angle = spec.angle * side;
        const quillLen = spec.len * 0.76;
        const qx = ax - Math.sin(angle) * quillLen * 0.5;
        const qy = ay + Math.cos(angle) * quillLen * 0.5;
        ob.cyl('metal', bright, 0.002, 0.005, quillLen, { x: qx, y: qy, z: az, rz: angle }, 6);

        const vane = featherVaneGeometry(spec.len, spec.width, spec.curve * side, -0.036, rootHex, midHex, tipHex);
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(ax, ay, az),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.12 * side, angle, 'YXZ')),
          new THREE.Vector3(1, 1, 1),
        );
        vane.applyMatrix4(m);
        outerVanes.push(vane);
      }

      const outerFrame = new THREE.Mesh([...ob.geometries().values()][0], kit.mats.metal);
      outerFrame.castShadow = true;
      outer.add(outerFrame);

      const mergedOuterVanes = mergeGeometries(outerVanes, false)!;
      outerVanes.forEach((g) => g.dispose());
      const outerPlumes = new THREE.Mesh(mergedOuterVanes, wingMat);
      outerPlumes.name = `astral-wing-plumes-outer-${tag}`;
      outerPlumes.renderOrder = 5;
      outer.add(outerPlumes);

      inner.add(outer);
      group.add(inner);
      return { inner, outer };
    };

    const left = buildHalf(1);
    const right = buildHalf(-1);

    this.joints.torso.add(group);
    return {
      group,
      left: left.inner,
      right: right.inner,
      leftOuter: left.outer,
      rightOuter: right.outer,
      mat: wingMat,
      baseColor,
      baseOpacity,
    };
  }

  // ------------------------------------------------------------------ levitation sigil & starlight motes
  /** Counter-rotating sacred celestial sigil on the plinth beneath the hovering Founder + rising starlight motes. */
  private buildLevitationSigil(kit: Kit, loft: boolean): SigilRig {
    const gold = loft ? '#e7b546' : '#f4c758';
    const bright = loft ? '#fce39c' : '#ffebb2';

    const group = new THREE.Group();
    group.name = 'celestial-sigil';
    group.position.y = 0.044;

    // Outer brass zodiac compass ring.
    const outerRing = new THREE.Group();
    outerRing.name = 'celestial-sigil-outer';
    const ob = new Batch();
    ob.torus('metal', gold, 0.54, 0.0085, { rx: Math.PI / 2 }, Math.PI * 2, 64);
    ob.torus('metal', bright, 0.585, 0.0045, { rx: Math.PI / 2 }, Math.PI * 2, 64);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const cardinal = i % 3 === 0;
      ob.box('metal', cardinal ? bright : gold, cardinal ? 0.014 : 0.008, 0.006, cardinal ? 0.08 : 0.048, {
        x: Math.sin(a) * 0.562,
        z: Math.cos(a) * 0.562,
        ry: a,
      }, 0.002);
      if (cardinal) {
        ob.add(new THREE.OctahedronGeometry(0.022), 'metal', bright, {
          x: Math.sin(a) * 0.615,
          z: Math.cos(a) * 0.615,
          sy: 0.35,
        });
      }
    }
    outerRing.add(new THREE.Mesh([...ob.geometries().values()][0], kit.mats.metal));
    group.add(outerRing);

    // Inner luminous 8-point celestial star rune ring.
    const baseColor = loft ? new THREE.Color('#f0bc52') : kit.glow('#ffca5e', 0.9);
    const sigilBaseOpacity = loft ? 0.65 : 0.82;
    const sigilMat = new THREE.MeshBasicMaterial({
      color: baseColor.clone(),
      transparent: true,
      opacity: sigilBaseOpacity,
      depthWrite: false,
      blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const innerRing = new THREE.Group();
    innerRing.name = 'celestial-sigil-inner';
    const ib = new Batch();
    ib.torus('glow', '#ffffff', 0.39, 0.007, { rx: Math.PI / 2 }, Math.PI * 2, 48);
    ib.torus('glow', '#ffffff', 0.24, 0.0055, { rx: Math.PI / 2 }, Math.PI * 2, 36);
    // Two crossed sacred-geometry square frames forming an 8-point celestial star compass.
    for (const rot of [0, Math.PI / 4]) {
      const sideLen = 0.54;
      const half = sideLen * 0.5;
      ib.at({ ry: rot }, () => {
        ib.box('glow', '#ffffff', sideLen, 0.004, 0.009, { z: half });
        ib.box('glow', '#ffffff', sideLen, 0.004, 0.009, { z: -half });
        ib.box('glow', '#ffffff', 0.009, 0.004, sideLen, { x: half });
        ib.box('glow', '#ffffff', 0.009, 0.004, sideLen, { x: -half });
      });
    }
    const innerMesh = new THREE.Mesh([...ib.geometries().values()][0], sigilMat);
    innerMesh.renderOrder = 3;
    innerRing.add(innerMesh);
    group.add(innerRing);

    // Soft glowing levitation energy pool right beneath the Founder's floating feet.
    const auraBaseOpacity = loft ? 0.32 : 0.42;
    const auraMat = new THREE.MeshBasicMaterial({
      color: baseColor.clone(),
      ...(kit.halo ? { map: kit.halo } : {}),
      transparent: true,
      opacity: auraBaseOpacity,
      depthWrite: false,
      blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const aura = new THREE.Mesh(new THREE.CircleGeometry(0.58, 40).rotateX(-Math.PI / 2), auraMat);
    aura.name = 'celestial-sigil-aura';
    aura.position.y = -0.004;
    aura.renderOrder = 2;
    group.add(aura);

    // Rising starlight motes spiraling upward from the levitation sigil (pre-allocated, zero per-tick allocations).
    const motesGroup = new THREE.Group();
    motesGroup.name = 'celestial-motes';
    const moteGeo = new THREE.OctahedronGeometry(0.017);
    const motes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
    for (let i = 0; i < MOTE_COUNT; i++) {
      const m = new THREE.Mesh(moteGeo, this.gemMat);
      m.renderOrder = 5;
      motesGroup.add(m);
      motes.push(m);
    }
    group.add(motesGroup);

    this.group.add(group);
    return { group, outerRing, innerRing, aura, motesGroup, motes, sigilMat, auraMat, baseColor, sigilBaseOpacity, auraBaseOpacity };
  }

  /** Animate astrolabe precession, wing unfurl & hover beats, staff gyroscopes, levitation sigil, motes, and ground shadow. */
  private updateCelestial(dt: number, time: number, calm: boolean, flashMix: number): void {
    const hover = Math.max(0, this.pose.y - REST.y);

    // Dynamic ground shadow shrinks & softens gracefully with levitation height.
    const shadowScale = THREE.MathUtils.clamp(1.0 - hover * 0.42, 0.56, 1.0);
    this.shadow.scale.setScalar(shadowScale);
    this.shadow.material.opacity = THREE.MathUtils.clamp(0.30 - hover * 0.22, 0.10, 0.30);

    // Compute decision surge envelope for wings, astrolabe acceleration, and aura radiance.
    let gestureEnv = 0;
    let greenlitEnv = 0;
    let rejectEnv = 0;
    if (this.gesture && !calm) {
      const u = this.gesture.age / GESTURE_TIME[this.gesture.kind];
      gestureEnv = THREE.MathUtils.smoothstep(u, 0, 0.16) * (1 - THREE.MathUtils.smoothstep(u, 0.78, 1));
      if (this.gesture.kind === 'greenlit') greenlitEnv = gestureEnv;
      else if (this.gesture.kind === 'rejected') rejectEnv = gestureEnv;
    }

    // 1. Astrolabe Halo counter-rotation & ecliptic precession.
    if (calm) {
      this.astrolabeSpin = 0;
      this.astrolabe.outerRing.rotation.set(0, 0, 0);
      this.astrolabe.midRing.rotation.set(0.22, 0.1, 0);
      this.astrolabe.innerRing.rotation.set(-0.18, -0.14, Math.PI / 8);
      this.astrolabe.coronaMat.opacity = this.astrolabe.coronaBaseOpacity;
      this.astrolabe.coronaMat.color.copy(this.astrolabe.coronaBase);
    } else {
      const speedBoost = 1 + gestureEnv * 1.4 + greenlitEnv * 2.1 + this.greeting * 0.4;
      this.astrolabeSpin += dt * speedBoost;
      this.astrolabe.outerRing.rotation.set(
        Math.sin(time * 0.55) * 0.04,
        Math.cos(time * 0.42) * 0.04,
        this.astrolabeSpin * 0.16,
      );
      this.astrolabe.midRing.rotation.set(
        0.22 + Math.sin(time * 0.65) * 0.06,
        0.10 + Math.cos(time * 0.5) * 0.06,
        -this.astrolabeSpin * 0.42,
      );
      this.astrolabe.innerRing.rotation.set(
        -0.18 + Math.cos(time * 0.72) * 0.05,
        -0.14 + Math.sin(time * 0.6) * 0.07,
        this.astrolabeSpin * 0.68,
      );
      const coronaPulse = 1 + Math.sin(time * 1.9) * 0.12 + gestureEnv * 0.45 + this.greeting * 0.22;
      this.astrolabe.coronaMat.opacity = Math.min(0.85, this.astrolabe.coronaBaseOpacity * coronaPulse);
      this.astrolabe.coronaMat.color.copy(this.astrolabe.coronaBase);
      if (this.flash && flashMix > 0) this.astrolabe.coronaMat.color.lerp(this.flash.color, flashMix * 0.7);
    }

    // 2. Articulated Astral Wings (serene hover wingbeats, attentive fold, triumphant greenlit unfurl).
    if (calm) {
      this.wings.left.rotation.set(0, 0.22, 0.04);
      this.wings.right.rotation.set(0, -0.22, -0.04);
      this.wings.leftOuter.rotation.set(0, 0.10, 0.02);
      this.wings.rightOuter.rotation.set(0, -0.10, -0.02);
      this.wings.mat.opacity = this.wings.baseOpacity;
      this.wings.mat.color.copy(this.wings.baseColor);
    } else {
      // Gentle buoying wingbeat slightly out-of-phase with hover bob so the figure feels truly aloft.
      const beat = Math.sin(time * 1.15 - 0.55);
      const outerLag = Math.sin(time * 1.15 - 1.1);
      const unfurl = greenlitEnv * 0.32 + gestureEnv * 0.12 + this.greeting * 0.1;
      const tuck = this.attentive * 0.14 * (1 - gestureEnv);
      const baseSweepY = 0.24 - unfurl * 0.16 + tuck + rejectEnv * 0.18 + beat * 0.065;
      const baseLiftZ = 0.04 + unfurl * 0.26 - tuck * 0.1 + beat * 0.055;
      const outerSweepY = 0.12 - unfurl * 0.12 + outerLag * 0.085;
      const outerLiftZ = 0.02 + unfurl * 0.18 + outerLag * 0.06;

      this.wings.left.rotation.set(0, baseSweepY, baseLiftZ);
      this.wings.right.rotation.set(0, -baseSweepY, -baseLiftZ);
      this.wings.leftOuter.rotation.set(0, outerSweepY, outerLiftZ);
      this.wings.rightOuter.rotation.set(0, -outerSweepY, -outerLiftZ);

      const shimmer = 1 + Math.sin(time * 2.2) * 0.07 + gestureEnv * 0.18 + greenlitEnv * 0.14 + this.greeting * 0.08;
      this.wings.mat.opacity = Math.min(1, this.wings.baseOpacity * shimmer);
      this.wings.mat.color.copy(this.wings.baseColor);
      if (this.flash && flashMix > 0) {
        this.tmpColor.copy(this.flash.color).lerp(this.wings.baseColor, 0.45);
        this.wings.mat.color.lerp(this.tmpColor, flashMix * 0.75);
      }
    }

    // 3. Celestial Command Staff wrist stabilization, gyroscopic armillary rings & radiant finial aura.
    // Keep the full-height staff regally upright in character-local space across every arm lift & lean
    // so the finial frames the left silhouette cleanly and the lower shaft never clips the Dais lectern.
    this.tmpQuatA
      .copy(this.joints.hips.quaternion)
      .multiply(this.joints.torso.quaternion)
      .multiply(this.joints.armL.quaternion)
      .multiply(this.joints.foreL.quaternion);
    this.tmpEuler.set(0.03, 0, -0.045 - greenlitEnv * 0.03, 'XYZ');
    this.tmpQuatB.setFromEuler(this.tmpEuler);
    this.staff.group.quaternion.copy(this.tmpQuatA).invert().multiply(this.tmpQuatB);

    if (calm) {
      this.staffSpin = 0;
      this.staff.outerRing.rotation.set(0, 0, 0);
      this.staff.innerRing.rotation.set(0, 0, 0);
      this.staff.orb.rotation.set(0, 0, 0);
      this.staff.pommelGem.rotation.set(0, 0, 0);
      this.staff.auraMat.opacity = this.staff.auraBaseOpacity;
      this.staff.auraMat.color.copy(this.staff.auraBase);
      this.staff.aura.scale.setScalar(1);
    } else {
      const staffBoost = 1 + gestureEnv * 1.8 + greenlitEnv * 2.2;
      this.staffSpin += dt * staffBoost;
      this.staff.orb.rotation.y = this.staffSpin * 1.25;
      this.staff.pommelGem.rotation.y = -this.staffSpin * 0.9;
      this.staff.outerRing.rotation.set(Math.sin(time * 0.9) * 0.15, -this.staffSpin * 0.9, Math.cos(time * 0.75) * 0.12);
      this.staff.innerRing.rotation.set(Math.cos(time * 1.1) * 0.22, this.staffSpin * 1.45, Math.sin(time * 0.85) * 0.18);
      const auraPulse = 1 + Math.sin(time * 2.4) * 0.14 + gestureEnv * 0.5 + greenlitEnv * 0.45;
      this.staff.aura.scale.setScalar(auraPulse);
      this.staff.auraMat.opacity = Math.min(0.95, this.staff.auraBaseOpacity * auraPulse);
      this.staff.auraMat.color.copy(this.staff.auraBase);
      if (this.flash && flashMix > 0) this.staff.auraMat.color.lerp(this.flash.color, flashMix * 0.8);
    }

    // 4. Levitation Sigil counter-rotation & rising celestial starlight motes.
    if (calm) {
      this.sigilSpin = 0;
      this.sigil.outerRing.rotation.y = 0;
      this.sigil.innerRing.rotation.y = 0;
      this.sigil.sigilMat.opacity = this.sigil.sigilBaseOpacity;
      this.sigil.sigilMat.color.copy(this.sigil.baseColor);
      this.sigil.auraMat.opacity = this.sigil.auraBaseOpacity;
      this.sigil.auraMat.color.copy(this.sigil.baseColor);
      this.sigil.aura.scale.setScalar(1);
    } else {
      const sigilBoost = 1 + gestureEnv * 1.5 + greenlitEnv * 2.0;
      this.sigilSpin += dt * sigilBoost;
      this.sigil.outerRing.rotation.y = this.sigilSpin * 0.22;
      this.sigil.innerRing.rotation.y = -this.sigilSpin * 0.46;
      const pulse = 0.88 + Math.sin(time * 2.1) * 0.12 + gestureEnv * 0.35 + hover * 0.2;
      this.sigil.sigilMat.opacity = Math.min(1, this.sigil.sigilBaseOpacity * pulse);
      this.sigil.auraMat.opacity = Math.min(0.9, this.sigil.auraBaseOpacity * pulse);
      this.sigil.aura.scale.setScalar(0.95 + Math.sin(time * 1.15) * 0.08 + greenlitEnv * 0.18);
      this.sigil.sigilMat.color.copy(this.sigil.baseColor);
      this.sigil.auraMat.color.copy(this.sigil.baseColor);
      if (this.flash && flashMix > 0) {
        this.sigil.sigilMat.color.lerp(this.flash.color, flashMix * 0.75);
        this.sigil.auraMat.color.lerp(this.flash.color, flashMix * 0.75);
      }
    }

    // Update spiraling starlight motes (steady constellation in calm mode, gentle rising vortex live).
    for (let i = 0; i < MOTE_COUNT; i++) {
      const mote = this.sigil.motes[i];
      const seed = i / MOTE_COUNT;
      const cycle = calm ? seed : (seed + time * 0.16) % 1;
      const angle = seed * Math.PI * 2 + (calm ? cycle * 1.8 : cycle * 3.4 + time * 0.25);
      const radius = 0.50 - cycle * 0.12 + Math.sin(i * 2.3 + cycle * 6) * 0.05;
      const y = 0.06 + cycle * 1.48;
      const fade = Math.sin(cycle * Math.PI);
      const size = Math.max(0.001, fade * (0.72 + (i % 3) * 0.18) * (1 + greenlitEnv * 0.35));
      mote.position.set(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
      mote.rotation.set(cycle * 3, angle, cycle * 2);
      mote.scale.setScalar(size);
    }
  }

  // ------------------------------------------------------------------ flowing cape
  /** Double-faced royal cape (outer embroidered fabric + imperial crimson lining) with celestial updraft drapery physics. */
  private buildCape(loft: boolean): CapeRig {
    const stride = CAPE_COLS + 1;
    const count = stride * (CAPE_ROWS + 1);
    const rest = new Float32Array(count * 3);
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);

    const cloakBase = new THREE.Color(loft ? '#152248' : '#eae1cc');
    const cloakDeep = new THREE.Color(loft ? '#0e1733' : '#d2c6ad');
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
        indices.push(a, b, d, b, e, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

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

  /** Animate cape drapery waves, celestial levitation updraft, turn-lag sweep, and heroic gesture billow. */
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
      gestureImpulse = this.gesture.kind === 'greenlit' ? env * 1.25 : this.gesture.kind === 'approved' ? env * 0.58 : env * 0.38;
    }

    const kSwing = Math.min(1, dt * 5.2);
    const kBillow = Math.min(1, dt * 4.5);
    this.capeSwing += (-clampedYawVel * 0.45 - this.capeSwing) * kSwing;
    // Persistent gentle celestial updraft keeps the levitating mantle buoyantly afloat.
    const wantBillow = Math.min(1.5, 0.22 + Math.abs(clampedYawVel) * 0.42 + gestureImpulse);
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

        const primaryWave = Math.sin(time * 2.15 - v * 4.4 + u * 1.35) * 0.052 * w;
        const secondaryRipple = Math.sin(time * 3.65 - v * 6.8 - u * 2.4) * 0.022 * w;
        const gentleSway = Math.sin(time * 1.35 - v * 2.5) * 0.026 * w;

        const dx = gentleSway + this.capeSwing * 0.3 * w;
        const dz = primaryWave + secondaryRipple - Math.abs(this.capeSwing) * 0.15 * w - this.capeBillow * 0.24 * w;
        const lift = (Math.abs(this.capeSwing) * 0.065 + this.capeBillow * 0.12 + Math.max(0, -primaryWave) * 0.45) * w;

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

      const sb = new Batch().ball(S, '#fbf7f0', 0.031, { sx: 1.05, sy: 1.24, sz: 0.32 }, 14);
      const sclera = new THREE.Mesh([...sb.geometries().values()][0], this.material);
      socket.add(sclera);

      const iris = new THREE.Group();
      iris.position.set(0, 0, 0.0085);
      const ib = new Batch();
      ib.ball(S, '#1c181d', 0.021, { sy: 1.18, sz: 0.32 }, 12);
      ib.ball(S, '#ffffff', 0.0072, { x: 0.006, y: 0.009, z: 0.0055, sz: 0.35 }, 8);
      ib.ball(S, '#ffe8be', 0.0038, { x: -0.006, y: -0.006, z: 0.0055, sz: 0.35 }, 8);
      iris.add(new THREE.Mesh([...ib.geometries().values()][0], this.material));
      socket.add(iris);

      const lb = new Batch();
      lb.add(new THREE.SphereGeometry(0.0335, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54), S, SKIN, { y: -0.039, sx: 1.12, sy: 1.26, sz: 0.54 });
      const lid = new THREE.Mesh([...lb.geometries().values()][0], this.material);
      lid.position.set(0, 0.039, 0.004);
      lid.scale.y = 0.32;
      socket.add(lid);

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
        g.smile = THREE.MathUtils.lerp(0.32, 1.0, env);
        g.open = speak * 0.68;
        g.browL = g.browR = 0.019 * env;
        g.tiltL = g.tiltR = -0.14 * env;
        g.lidRest = THREE.MathUtils.lerp(0.30, 0.18, env);
        g.squint = THREE.MathUtils.lerp(0.14, 0.5, env);
      }
    } else if (this.attentive > 0.15) {
      const k = this.attentive;
      g.smile = THREE.MathUtils.lerp(0.32, 0.12, k);
      g.browL = THREE.MathUtils.lerp(0.002, 0.009, k);
      g.browR = THREE.MathUtils.lerp(0.002, -0.003, k);
      g.tiltL = -0.06 * k;
      g.tiltR = 0.10 * k;
      g.lidRest = THREE.MathUtils.lerp(0.30, 0.38, k);
      g.squint = 0.12;
    } else if (this.greeting > 0.05) {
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

  /** Animate synchronized celestial gems (chest emblem, crown diamond, staff crystals, astrolabe star-nodes & motes). */
  private updateGems(dt: number, time: number, calm: boolean): number {
    this.emblem.rotation.z = calm ? 0 : Math.sin(time * 0.9) * 0.12;

    if (!this.flash) {
      this.gemMat.color.copy(this.gold);
      const pulse = calm ? 1 : 1 + Math.sin(time * 1.8) * 0.045;
      this.emblem.scale.set(pulse, pulse, 0.44);
      this.crownJewel.scale.set(0.85 * pulse, 1.15 * pulse, 0.52);
      this.staff.orb.scale.set(0.92 * pulse, 1.24 * pulse, 0.92 * pulse);
      this.staff.pommelGem.scale.set(0.85 * pulse, 1.35 * pulse, 0.85 * pulse);
      return 0;
    }

    const u = (this.flash.age += dt) / FLASH_TIME;
    const k = u < 1 ? Math.min(1, u * 7) * (1 - u) : 0;
    const mix = Math.min(1, k * 1.65);
    this.gemMat.color.copy(this.gold).lerp(this.flash.color, mix);
    if (!calm) {
      const s = 1 + k * 0.52;
      this.emblem.scale.set(s, s, 0.44);
      this.crownJewel.scale.set(0.85 * s, 1.15 * s, 0.52);
      this.staff.orb.scale.set(0.92 * s, 1.24 * s, 0.92 * s);
      this.staff.pommelGem.scale.set(0.85 * s, 1.35 * s, 0.85 * s);
    }
    if (u >= 1) this.flash = null;
    return mix;
  }
}
