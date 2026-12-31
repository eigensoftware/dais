import * as THREE from 'three';
import type { Agent } from '../model/company';
import type { DecisionKind } from '../model/moments';
import { Character, REST, type Persona, type Pose } from './character';
import type { Kit } from './kit';
import type { Ring, Spot } from './layout';

const HEADING_TIME = 9;
const HOME_YAW = -0.3;

/** What the founder does in person. Nobody moves for an automatic approval. */
export type Gesture = Exclude<DecisionKind, 'auto-approved'>;
const GESTURE_TIME: Record<Gesture, number> = { approved: 1.9, returned: 2.3, rejected: 2.6, greenlit: 3 };
const FLASH_TIME = 1.7;

/** A pale coat on the dark floor and a dark coat on the pale one, so the founder always stands out. */
function persona(kit: Kit): Persona {
  const loft = kit.spec.name === 'loft';
  return {
    look: { top: 'founder', main: loft ? '#1d2b4c' : '#e6ddcc', under: loft ? '#fbf6ea' : '#1b2436', legs: loft ? '#16203a' : '#20293b', shoes: loft ? '#6b3d22' : '#c99437', hair: 'swept' },
    skin: '#c98a62',
    hair: '#241a18',
    rim: { color: '#ffc765', strength: loft ? 0.2 : 0.34 },
  };
}

const NOBODY: Agent = {
  key: 'founder', project: '', role: 'founder', kind: 'advisory', status: 'idle', run: null, config: {}, provider: null, model: null,
  activity: '', taskId: null, tasks: [], gateTasks: [], pendingApproval: null, runs: [],
};

/**
 * The person in the middle. The founder surveys the floor, turns to whoever waits, and answers each
 * decision with a gesture of its own.
 */
export class Founder extends Character {
  private emblem: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private gesture: { kind: Gesture; age: number } | null = null;
  /** The emblem shows the color of the last decision for a moment. */
  private flash: { color: THREE.Color; age: number } | null = null;
  private gold: THREE.Color;
  private attentive = 0;
  private aim: THREE.Vector3 | null = null;
  private hold = 0;

  /** `headings` are the directions worth a look when nobody waits. */
  constructor(kit: Kit, at: THREE.Vector3, ring: Ring, private headings: number[]) {
    const spot: Spot = { pos: at, yaw: HOME_YAW, sit: false, exit: [], theta: 0, ring };
    super(NOBODY, spot, kit, '#e9b347', persona(kit));
    this.group.scale.setScalar(1.16);
    this.turnRate = 2.4;
    this.pick.userData = { type: 'dais' };
    this.gold = kit.glow('#ffbe45', kit.spec.name === 'loft' ? 1 : 1.15);
    this.emblem = new THREE.Mesh(new THREE.OctahedronGeometry(0.036), new THREE.MeshBasicMaterial({ color: this.gold }));
    this.emblem.scale.z = 0.4;
    this.emblem.position.set(0.118, 0.335, 0.186);
    this.joints.torso.add(this.emblem);
  }

  /** Look at a point in the world, or go back to surveying. */
  attend(at: THREE.Vector3 | null): void {
    this.aim = at;
  }

  /**
   * A decision went out: turn to `at` and answer with a gesture. That is the person who asked, or the
   * company that got its green light. `calm` leaves only the color of the emblem.
   */
  decide(kind: Gesture, at: THREE.Vector3 | null, calm: boolean): void {
    const { spec } = this.kit;
    const loft = spec.name === 'loft';
    if (calm || !loft) {
      const color = { approved: spec.glow.done, returned: spec.glow.attention, rejected: spec.glow.danger, greenlit: spec.glow.calm }[kind];
      this.flash = { color: loft ? new THREE.Color(color) : this.kit.glow(color, 1.25), age: 0 };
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
    if (this.aim) this.spot.yaw = Math.atan2(this.aim.x - this.spot.pos.x, this.aim.z - this.spot.pos.z);
    else if (calm) this.spot.yaw = HOME_YAW;
    else {
      // Every second look returns to the visitor.
      const beat = Math.floor(time / HEADING_TIME);
      this.spot.yaw = beat % 2 || !this.headings.length ? HOME_YAW : this.headings[(beat / 2) % this.headings.length];
    }
    super.tick(dt, time, calm);
    this.anchor.y += 0.5;
    this.emblem.rotation.z = calm ? 0 : Math.sin(time * 0.9) * 0.12;
    if (!this.flash) return;
    const u = (this.flash.age += dt) / FLASH_TIME;
    const k = u < 1 ? Math.min(1, u * 7) * (1 - u) : 0;
    this.emblem.material.color.copy(this.gold).lerp(this.flash.color, Math.min(1, k * 1.6));
    if (!calm) this.emblem.scale.set(1 + k * 0.5, 1 + k * 0.5, 0.4);
    if (u >= 1) this.flash = null;
  }

  protected override updateRing(dt: number, time: number): void {
    const want = this.highlight || this.selected ? 1 : 0.55 + Math.sin(time * 1.6) * 0.08;
    this.ringFull.material.color.copy(this.kit.glow('#ffb63a', 0.7));
    this.ringFull.material.opacity += (want - this.ringFull.material.opacity) * Math.min(1, dt * 6);
    this.ringArcs.visible = false;
  }

  protected override target(t: number): Pose {
    const breath = Math.sin(t * 1.5);
    const shift = Math.sin(t * 0.42);
    const p: Pose = { ...REST };
    p.y += breath * 0.004;
    p.tilt = shift * 0.02;
    p.lean = -0.035 + breath * 0.012 + this.attentive * 0.05;
    // The head leads the body into a turn.
    let ahead = (this.spot.yaw - this.group.rotation.y) % (Math.PI * 2);
    if (ahead > Math.PI) ahead -= Math.PI * 2;
    if (ahead < -Math.PI) ahead += Math.PI * 2;
    p.headY = THREE.MathUtils.clamp(ahead, -0.75, 0.75) + Math.sin(t * 0.31) * 0.26 * (1 - this.attentive * 0.8);
    p.headX = -0.03 + this.attentive * 0.05 + Math.sin(t * 0.23) * 0.03;
    // One hand rests on the lapel; the other hangs, and opens toward the person who waits.
    p.aL = -0.3; p.aLz = 0.3; p.eL = -1.72 + breath * 0.02;
    p.aR = 0.08 - this.attentive * 0.42; p.aRz = -0.16 - this.attentive * 0.1; p.eR = -0.2 - this.attentive * 0.62;
    if (this.gesture) this.gesturePose(p, this.gesture.kind, this.gesture.age / GESTURE_TIME[this.gesture.kind]);
    return p;
  }

  /** `u` runs from 0 to 1 over the gesture. */
  private gesturePose(p: Pose, kind: Gesture, u: number): void {
    const { lerp, smoothstep } = THREE.MathUtils;
    if (kind === 'approved') {
      const swell = Math.sin(Math.PI * Math.min(1, u * 1.15));
      p.headX += Math.max(0, Math.sin(u * Math.PI * 4)) * 0.42;
      p.lean += swell * 0.07;
      p.aR = 0.08 - swell * 1.45; p.eR = -0.2 - swell * 0.5; p.aRz = -0.16 - swell * 0.08;
      return;
    }
    const k = smoothstep(u, 0, 0.2) * (1 - smoothstep(u, 0.78, 1));
    if (kind === 'returned') {
      // An open hand gives the work back, with the head to one side: once more, please.
      const offer = Math.sin(u * Math.PI * 3) * 0.06;
      p.aR = lerp(p.aR, -0.95 + offer, k); p.eR = lerp(p.eR, -0.45 - offer, k); p.aRz = lerp(p.aRz, -0.3, k);
      p.headZ = lerp(p.headZ, 0.24, k); p.headX += 0.06 * k; p.lean += 0.06 * k;
    } else if (kind === 'rejected') {
      // Two slow turns of the head. The hand stays down.
      p.headY += Math.sin(smoothstep(u, 0.08, 0.92) * Math.PI * 4) * 0.46;
      p.headX += 0.1 * k; p.lean -= 0.04 * k;
      p.aR = lerp(p.aR, 0.05, k); p.eR = lerp(p.eR, -0.25, k); p.aRz = lerp(p.aRz, -0.12, k);
    } else {
      // The arm goes wide over the whole deck, and the eyes follow the hand.
      const sweep = smoothstep(u, 0.16, 0.74);
      p.aR = lerp(p.aR, -1.5, k); p.eR = lerp(p.eR, -0.12, k); p.aRz = lerp(p.aRz, lerp(0.62, -1.15, sweep), k);
      p.twist += lerp(0.2, -0.3, sweep) * k;
      p.headY += lerp(0.25, -0.35, sweep) * k; p.headX -= 0.08 * k; p.lean -= 0.03 * k;
    }
  }
}
