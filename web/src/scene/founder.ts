import * as THREE from 'three';
import type { Agent } from '../model/company';
import { Character, REST, type Persona, type Pose } from './character';
import type { Kit } from './kit';
import type { Ring, Spot } from './layout';

const HEADING_TIME = 9;
const NOD_TIME = 1.9;
const HOME_YAW = -0.3;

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
 * The person in the middle. The founder surveys the floor, turns to whoever waits, and nods when a
 * decision goes out.
 */
export class Founder extends Character {
  private emblem: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private nod = 0;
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
    this.emblem = new THREE.Mesh(new THREE.OctahedronGeometry(0.036), new THREE.MeshBasicMaterial({ color: kit.glow('#ffbe45', kit.spec.name === 'loft' ? 1 : 1.15) }));
    this.emblem.scale.z = 0.4;
    this.emblem.position.set(0.118, 0.335, 0.186);
    this.joints.torso.add(this.emblem);
  }

  /** Look at a point in the world, or go back to surveying. */
  attend(at: THREE.Vector3 | null): void {
    this.aim = at;
  }

  /** A decision went out: face the one who asked, raise a hand and nod. */
  approve(at: THREE.Vector3 | null): void {
    this.nod = NOD_TIME;
    if (at) {
      this.aim = at.clone();
      this.hold = NOD_TIME + 0.6;
    }
  }

  get deciding(): boolean {
    return this.hold > 0;
  }

  override tick(dt: number, time: number, calm: boolean): void {
    this.nod = Math.max(0, this.nod - dt);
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
    if (this.nod > 0) {
      const u = 1 - this.nod / NOD_TIME;
      const swell = Math.sin(Math.PI * Math.min(1, u * 1.15));
      p.headX += Math.max(0, Math.sin(u * Math.PI * 4)) * 0.42;
      p.lean += swell * 0.07;
      p.aR = 0.08 - swell * 1.45; p.eR = -0.2 - swell * 0.5; p.aRz = -0.16 - swell * 0.08;
    }
    return p;
  }
}
