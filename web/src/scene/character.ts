import * as THREE from 'three';
import type { Agent, AgentStatus } from '../model/company';
import { hash } from '../model/format';
import { Batch, sector, type Place } from './batch';
import { TaggedFolder } from './folder';
import { SEAT_HEIGHT } from './furniture';
import type { Kit } from './kit';
import { route, shortcut, type Spot } from './layout';
import { rng } from './textures';

/** A procedural person: rigid parts on a small skeleton, posed by blending joint angles. */

type Hair = 'swept' | 'short' | 'part' | 'messy' | 'bob' | 'ponytail' | 'bun' | 'curly' | 'bald';
type Top = 'blazer' | 'hoodie' | 'turtleneck' | 'labcoat' | 'coat' | 'cardigan' | 'waistcoat' | 'polo' | 'workjacket' | 'tee' | 'founder';

export interface Look {
  top: Top;
  main: string;
  under: string;
  legs: string;
  shoes: string;
  hair: Hair;
  gear?: 'headphones' | 'headset' | 'beret' | 'cap' | 'goggles';
  glasses?: boolean;
  beard?: boolean;
  carry?: 'tablet' | 'clipboard';
}

/** Fixed traits, for somebody who is not drawn from the role table. */
export interface Persona {
  look: Look;
  skin: string;
  hair: string;
  rim: { color: string; strength: number };
}

const SKIN = ['#f3cdb0', '#e5b08a', '#c98a62', '#9b6443', '#74472e', '#f0c19c'];
const HAIR = ['#2a1d18', '#4a2d1d', '#7a4a28', '#b5793f', '#1a1a20', '#8d8a88', '#a3402a'];

function lookFor(role: string, accent: string, r: () => number): Look {
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const base = { legs: '#2f3b52', shoes: '#f3efe8' };
  if (/lead|chief|pm|manager/.test(role)) return { ...base, top: 'blazer', main: '#27344d', under: '#f7f4ee', legs: '#1f2939', shoes: '#6d432a', hair: 'part', carry: 'tablet' };
  if (/engineer|dev/.test(role)) return { ...base, top: 'hoodie', main: accent, under: '#f1eee7', legs: '#36445e', hair: 'messy', gear: 'headphones' };
  if (/design/.test(role)) return { ...base, top: 'turtleneck', main: '#22252e', under: accent, legs: '#c9a77d', shoes: '#22252e', hair: 'bob', gear: 'beret', glasses: true };
  if (/qa|test|review/.test(role)) return { ...base, top: 'labcoat', main: '#f4f6f8', under: accent, legs: '#4a566b', hair: 'ponytail', glasses: true, carry: 'clipboard' };
  if (/strateg/.test(role)) return { ...base, top: 'coat', main: '#b98852', under: accent, legs: '#33302f', shoes: '#4b2d20', hair: 'bun' };
  if (/writer/.test(role)) return { ...base, top: 'cardigan', main: '#d9a441', under: '#fbf4e6', legs: '#5a6b58', shoes: '#7a4a2c', hair: 'curly' };
  if (/editor/.test(role)) return { ...base, top: 'waistcoat', main: '#4a3b57', under: '#fdf6ea', legs: '#3a3346', shoes: '#2c211d', hair: 'bald', beard: true, glasses: true };
  if (/analyst|data/.test(role)) return { ...base, top: 'waistcoat', main: '#33586b', under: '#dfe9f0', legs: '#28323f', hair: 'short', glasses: true, carry: 'tablet' };
  if (/support|success|care/.test(role)) return { ...base, top: 'polo', main: accent, under: '#ffffff', legs: '#39465a', hair: 'ponytail', gear: 'headset' };
  if (/sre|ops|infra|release/.test(role)) {
    return /sre/.test(role)
      ? { ...base, top: 'workjacket', main: '#3c4658', under: accent, legs: '#252c38', shoes: '#c8662f', hair: 'short', gear: 'goggles' }
      : { ...base, top: 'workjacket', main: '#e0862f', under: '#2b3444', legs: '#34405a', shoes: '#4a3325', hair: 'short', gear: 'cap', beard: true };
  }
  return { ...base, top: pick<Top>(['tee', 'hoodie', 'polo', 'cardigan']), main: accent, under: '#f4efe6', hair: pick<Hair>(['short', 'bob', 'messy', 'part', 'bun', 'curly']), glasses: r() > 0.6 };
}

const HAIR_STYLES: Hair[] = ['short', 'part', 'messy', 'bob', 'ponytail', 'bun', 'curly'];

/**
 * Who sits at seat `seat` of a role. Seat 0 is the person that everybody knows. The others wear the same clothes, and
 * the steps below never give two seats of one role the same skin, hair color or hair style.
 */
function castFor(agent: Agent, accent: string, seat: number, r: () => number): { look: Look; skin: string; hair: string } {
  const look = lookFor(agent.role.toLowerCase(), accent, r);
  let [skin, hair] = [Math.floor(r() * SKIN.length), Math.floor(r() * HAIR.length)];
  if (seat) {
    const h = hash(agent.key);
    const step = (n: number) => (seat === 1 ? 1 : 1 + n) + (h % n);
    skin += step(2);
    hair += step(3);
    look.hair = HAIR_STYLES[(HAIR_STYLES.indexOf(look.hair) + step(3)) % HAIR_STYLES.length];
    look.glasses = !look.glasses;
  }
  return { look, skin: SKIN[skin % SKIN.length], hair: HAIR[hair % HAIR.length] };
}

const HIP_Y = 0.82;
const THIGH = 0.33;
const ARM = 0.25;

type JointName = 'hips' | 'torso' | 'head' | 'armL' | 'armR' | 'foreL' | 'foreR' | 'legL' | 'legR' | 'shinL' | 'shinR';

export interface Pose {
  y: number; lean: number; twist: number; tilt: number;
  headX: number; headY: number; headZ: number;
  aL: number; aLz: number; eL: number;
  aR: number; aRz: number; eR: number;
  lL: number; kL: number; lR: number; kR: number;
}

export const REST: Pose = { y: HIP_Y, lean: 0, twist: 0, tilt: 0, headX: 0, headY: 0, headZ: 0, aL: 0.05, aLz: 0.13, eL: -0.22, aR: 0.05, aRz: -0.13, eR: -0.22, lL: 0, kL: 0, lR: 0, kR: 0 };

export type Mode = 'type' | 'sit' | 'stand' | 'mug' | 'present' | 'browse' | 'admire' | 'stretch' | 'espresso' | 'rail' | 'cheer' | 'deliver';

/** A short trip with a red-tagged folder. */
export interface Errand {
  to: Spot;
  tags: number;
  /** What to do there: lay the folder down, or hold it up. */
  mode: 'deliver' | 'present';
  /** Seconds there. */
  stay: number;
  /** The folder leaves the hand. Without this, it comes home again. */
  drop?(folder: THREE.Object3D): void;
  /** Real work came first, and the folder did not arrive. */
  lost?(): void;
  /** The way home. Asked at the last moment, because the board can change on the way. */
  home(): [Spot, Mode];
}
/** Seconds at the desk before the folder leaves the hand. */
const DROP_AT = 0.6;

/** How a run ended, for the person who did it. */
export type Reaction = 'ok' | 'failed' | 'capped';
const REACTION_TIME: Record<Reaction, number> = { ok: 2.8, failed: 3.1, capped: 3.2 };
/** Somebody at work looks up only this long. */
const GLANCE_TIME = 1.1;

const { clamp, lerp, smoothstep } = THREE.MathUtils;
/** An angle in the range from -PI to PI. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class Character {
  readonly group = new THREE.Group();
  readonly pick: THREE.Mesh;
  /** World position of the point above the head, for labels. */
  readonly anchor = new THREE.Vector3();
  agent: Agent;
  spot: Spot;
  mode: Mode = 'sit';
  highlight = false;
  selected = false;
  /** 0 while the run gives signs of life. It grows to 1 while a silent run comes close to its time limit. */
  silence = 0;
  /** The visitor points at this person: the place of the camera. */
  notice: THREE.Vector3 | null = null;
  /** A talk with the person at `at`. One of the two leads, so they speak in turns. */
  chat: { at: THREE.Vector3; lead: boolean } | null = null;

  /** Red tags on the folder of an envoy. None means the usual dossier. */
  redTags = 0;

  protected joints = {} as Record<JointName, THREE.Group>;
  protected body = new THREE.Group();
  protected eyes: THREE.Mesh | null = null;
  private props: Partial<Record<'mug' | 'dossier' | 'carry', THREE.Object3D>> = {};
  /** Built when it is needed the first time. Most people never carry one. */
  private folder: TaggedFolder | null = null;
  /** The errand of the moment. The next ones wait in `queue`. */
  private trip: { errand: Errand; phase: 'out' | 'there' | 'back'; age: number; full: boolean } | null = null;
  private queue: Errand[] = [];
  protected material: THREE.MeshStandardMaterial;
  protected rim: { value: THREE.Vector4 };
  protected ringArcs: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  protected ringFull: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private marker: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  protected shadow: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  protected pose: Pose = { ...REST };
  private path: THREE.Vector3[] = [];
  private lengths: number[] = [];
  private travelled = 0;
  /** The part of the path that the walk is on now, and the exact point there. */
  private leg = 0;
  private step = new THREE.Vector3();
  private reaction: { kind: Reaction; age: number } | null = null;
  private noticed = 0;
  /** Reduced motion: hold the quiet part of each pose. */
  private calm = false;
  private attention = 0;
  private look = { yaw: 0, pitch: 0 };
  private stride = 0;
  private nextMode: Mode = 'sit';
  protected phase: number;
  /** How fast the body turns toward the yaw of its spot. */
  protected turnRate = 6;
  private hurry = 1;
  private rimStrength: number;
  private blinkAt = 0;
  private speed: number;
  private ringColor = new THREE.Color('#ffffff');
  private ringLevel = 0;

  constructor(agent: Agent, spot: Spot, protected kit: Kit, accent: string, persona?: Persona, seat = 0) {
    this.agent = agent;
    this.spot = spot;
    const seed = hash(agent.key);
    const r = rng(seed);
    this.phase = r() * 20 + seat * 7.3;
    this.speed = 1.55 + r() * 0.3;

    const { color, strength } = persona?.rim ?? kit.spec.characterRim;
    this.rimStrength = strength;
    const c = new THREE.Color(color);
    this.rim = { value: new THREE.Vector4(c.r, c.g, c.b, strength) };
    this.material = (kit.mats.skin as THREE.MeshStandardMaterial).clone();
    this.material.side = THREE.DoubleSide;
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uRim = this.rim;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uRim;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float rimF = pow(1.0 - clamp(dot(normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0), normalize(vViewPosition)), 0.0, 1.0), 2.6);
          totalEmissiveRadiance += uRim.rgb * uRim.a * rimF;`,
        );
    };
    this.material.customProgramCacheKey = () => 'dais-character';

    if (persona) this.build(persona.look, persona.skin, persona.hair);
    else {
      const { look, skin, hair } = castFor(agent, accent, seat, r);
      this.build(look, skin, hair);
    }

    const glowMat = () => new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, fog: true });
    const arcs = new Batch();
    for (let i = 0; i < 3; i++) arcs.add(sector(0.6, 0.66, (i * Math.PI * 2) / 3, 1.25, 18), 'glow', '#ffffff');
    this.ringArcs = new THREE.Mesh([...arcs.geometries().values()][0], glowMat());
    this.ringFull = new THREE.Mesh(sector(0.52, 0.56, 0, Math.PI * 2, 56), glowMat());
    this.ringArcs.position.y = this.ringFull.position.y = 0.035;
    this.ringArcs.renderOrder = this.ringFull.renderOrder = 3;
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.11), new THREE.MeshBasicMaterial({ color: kit.glow(kit.spec.glow.attention, 1.1) }));
    this.marker.visible = false;
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), new THREE.MeshBasicMaterial({ map: kit.blob, color: kit.spec.name === 'loft' ? '#4a2b10' : '#000000', transparent: true, opacity: 0.42, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.028;
    this.shadow.renderOrder = 2;
    this.pick = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 2, 10), new THREE.MeshBasicMaterial({ visible: false }));
    this.pick.position.y = 1;
    this.pick.userData = { type: 'agent', key: agent.key };
    this.group.add(this.body, this.ringArcs, this.ringFull, this.marker, this.shadow, this.pick);
    this.place(spot, spot.sit ? 'sit' : 'stand');
  }

  // ------------------------------------------------------------------ body
  private build(look: Look, skin: string, hair: string): void {
    const parts = {} as Record<JointName, Batch>;
    const joint = (name: JointName, parent: THREE.Object3D, x: number, y: number, z = 0) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      parent.add(g);
      this.joints[name] = g;
      parts[name] = new Batch();
      return g;
    };
    const hips = joint('hips', this.body, 0, HIP_Y);
    const torso = joint('torso', hips, 0, 0);
    const head = joint('head', torso, 0, 0.55);
    const limbs: ['L' | 'R', number][] = [['L', 1], ['R', -1]];
    for (const [s, k] of limbs) {
      joint(`fore${s}`, joint(`arm${s}`, torso, 0.222 * k, 0.45), 0, -ARM);
      joint(`shin${s}`, joint(`leg${s}`, hips, 0.092 * k, -0.02), 0, -THIGH);
    }
    const S = 'skin' as const;

    // Hips and legs
    parts.hips.ball(S, look.legs, 0.165, { y: 0.0, sy: 0.72, sz: 0.82 });
    for (const [s] of limbs) {
      parts[`leg${s}`].capsule(S, look.legs, 0.08, 0.2, { y: -0.165 });
      parts[`shin${s}`].capsule(S, look.legs, 0.064, 0.24, { y: -0.18 });
      parts[`shin${s}`].box(S, look.shoes, 0.125, 0.09, 0.25, { y: -0.425, z: 0.045 }, 0.042);
      parts[`shin${s}`].box(S, '#e9e4da', 0.13, 0.026, 0.262, { y: -0.458, z: 0.045 }, 0.012);
    }

    // Torso
    const t = parts.torso;
    const jacket = ['blazer', 'labcoat', 'coat', 'cardigan', 'workjacket', 'founder'].includes(look.top);
    const profile = (grow: number, bottom: number) =>
      new THREE.LatheGeometry([[0.001, bottom], [0.15, bottom], [0.166, 0.04], [0.156, 0.18], [0.182, 0.36], [0.172, 0.46], [0.1, 0.535], [0.001, 0.55]].map(([x, y]) => new THREE.Vector2(x + (x > 0.01 ? grow : 0), y)), 28);
    t.add(profile(0, -0.05), S, jacket || look.top === 'waistcoat' ? look.under : look.main, { sz: 0.8 });
    if (look.top === 'founder') this.founderCoat(t, look);
    else if (jacket) {
      // An open shell: a lathe that leaves a gap at the front (+z).
      const long = look.top === 'coat' || look.top === 'labcoat' ? -0.32 : -0.09;
      const gap = look.top === 'workjacket' ? 0.16 : 0.42;
      const pts = [[0.2, long], [0.186, 0.0], [0.176, 0.18], [0.2, 0.36], [0.19, 0.455], [0.115, 0.54]].map(([x, y]) => new THREE.Vector2(x, y));
      t.add(new THREE.LatheGeometry(pts, 32, gap, Math.PI * 2 - gap * 2), S, look.main, { sz: 0.84 });
      const lapel = look.top === 'labcoat' ? '#dfe5ea' : new THREE.Color(look.main).multiplyScalar(0.78).getStyle();
      for (const [, k] of limbs) t.box(S, lapel, 0.05, 0.27, 0.02, { x: 0.077 * k, y: 0.37, z: 0.148, rz: -0.22 * k, ry: 0.3 * k, rx: -0.06 }, 0.009);
    }
    if (look.top === 'waistcoat') {
      t.add(new THREE.LatheGeometry([[0.172, -0.07], [0.178, 0.04], [0.17, 0.18], [0.19, 0.34], [0.15, 0.47]].map(([x, y]) => new THREE.Vector2(x, y)), 32, 0.12, Math.PI * 2 - 0.24), S, look.main, { sz: 0.84 });
      for (let i = 0; i < 3; i++) t.ball(S, '#e2c27a', 0.011, { x: 0.026, y: 0.05 + i * 0.075, z: 0.152 }, 8);
      t.box(S, '#c0483a', 0.1, 0.045, 0.03, { y: 0.475, z: 0.128 }, 0.014);
    }
    if (look.top === 'hoodie') {
      t.torus(S, new THREE.Color(look.main).multiplyScalar(0.86).getStyle(), 0.115, 0.05, { y: 0.52, z: -0.025, rx: Math.PI / 2 - 0.28 }, Math.PI * 2, 24);
      t.box(S, new THREE.Color(look.main).multiplyScalar(0.84).getStyle(), 0.2, 0.11, 0.03, { y: 0.08, z: 0.132 }, 0.014);
      for (const [, k] of limbs) t.capsule(S, '#ffffff', 0.007, 0.1, { x: 0.035 * k, y: 0.4, z: 0.158, rx: -0.1 });
    }
    if (look.top === 'turtleneck') {
      t.cyl(S, look.main, 0.078, 0.092, 0.1, { y: 0.555 });
      t.box(S, look.under, 0.075, 0.022, 0.012, { x: 0.09, y: 0.36, z: 0.145, ry: 0.4 }, 0.005);
    }
    if (look.top === 'coat') {
      t.torus(S, look.under, 0.1, 0.044, { y: 0.525, rx: Math.PI / 2 - 0.1 }, Math.PI * 2, 24);
      t.box(S, look.under, 0.075, 0.24, 0.03, { x: 0.06, y: 0.38, z: 0.17, rz: 0.08 }, 0.013);
    }
    if (look.top === 'polo') {
      for (const [, k] of limbs) t.box(S, look.under, 0.07, 0.03, 0.05, { x: 0.045 * k, y: 0.52, z: 0.09, rz: -0.5 * k, rx: 0.4 }, 0.01);
    }
    if (look.top === 'workjacket') {
      for (const y of [0.12, 0.3]) t.torus(S, '#eef3c4', 0.197, 0.012, { y, rx: Math.PI / 2, sy: 0.84 }, Math.PI * 2, 36);
      parts.hips.torus(S, '#6b4427', 0.172, 0.026, { y: 0.03, rx: Math.PI / 2, sy: 0.86 }, Math.PI * 2, 30);
      parts.hips.box(S, '#8a5a33', 0.08, 0.13, 0.05, { x: 0.18, y: -0.03 }, 0.015);
    }
    if (['blazer', 'tee', 'labcoat', 'polo'].includes(look.top)) {
      // Lanyard and badge
      for (const [, k] of limbs) t.box(S, '#e0a63a', 0.009, 0.25, 0.006, { x: 0.036 * k, y: 0.4, z: 0.16, rz: -0.24 * k, rx: -0.08 });
      t.box(S, '#ffffff', 0.062, 0.082, 0.008, { y: 0.25, z: 0.162 }, 0.003);
      t.box(S, '#5b86c9', 0.05, 0.026, 0.004, { y: 0.27, z: 0.168 });
    }
    t.cyl(S, skin, 0.058, 0.064, 0.12, { y: 0.56 }, 16);

    // Arms
    const sleeve = jacket ? look.main : look.top === 'waistcoat' ? look.under : look.main;
    const bare = look.top === 'polo' || look.top === 'tee';
    for (const [s] of limbs) {
      const a = parts[`arm${s}`];
      a.ball(S, sleeve, 0.073, { y: -0.008 }, 14);
      a.capsule(S, bare ? skin : sleeve, 0.055, 0.15, { y: -0.13 });
      if (bare) a.cyl(S, sleeve, 0.07, 0.074, 0.13, { y: -0.07 }, 16);
      const f = parts[`fore${s}`];
      f.capsule(S, bare ? skin : sleeve, 0.05, 0.13, { y: -0.095 });
      if (!bare) f.cyl(S, jacket ? look.under : sleeve, 0.047, 0.047, 0.03, { y: -0.195 }, 14);
      f.ball(S, skin, 0.054, { y: -0.245, sz: 0.85 }, 14);
      f.capsule(S, skin, 0.017, 0.03, { x: s === 'L' ? -0.035 : 0.035, y: -0.235, z: 0.03, rz: s === 'L' ? -0.5 : 0.5 });
    }

    // Head
    const h = parts.head;
    const cy = 0.265;
    h.ball(S, skin, 0.225, { y: cy, sy: 1.04, sz: 0.95 }, 28);
    h.ball(S, skin, 0.028, { y: cy - 0.025, z: 0.215 }, 10);
    for (const [, k] of limbs) {
      h.ball(S, skin, 0.045, { x: 0.222 * k, y: cy - 0.02, sx: 0.5 }, 12);
      h.ball(S, new THREE.Color(skin).lerp(new THREE.Color('#e8654f'), 0.3).getStyle(), 0.036, { x: 0.128 * k, y: cy - 0.058, z: 0.163, sz: 0.35, ry: 0.65 * k }, 10);
      if (look.top !== 'founder') {
        h.box(S, hair, 0.07, 0.016, 0.018, { x: 0.082 * k, y: cy + 0.075, z: 0.2, rz: -0.1 * k, ry: 0.35 * k }, 0.007);
      }
    }
    if (look.top !== 'founder') {
      h.add(new THREE.TorusGeometry(0.05, 0.0085, 6, 14, Math.PI * 0.8), S, '#7a2f28', { y: cy - 0.07, z: 0.198, rz: Math.PI + Math.PI * 0.1, rx: 0.2 });
    }
    this.addHair(h, look, hair, cy);
    this.addGear(h, look, cy);

    if (look.top !== 'founder') {
      const eyes = new Batch();
      for (const [, k] of limbs) {
        eyes.ball(S, '#1e1a1f', 0.027, { x: 0.08 * k, sy: 1.35, sz: 0.5, ry: 0.3 * k }, 12);
        eyes.ball(S, '#ffffff', 0.008, { x: 0.08 * k + 0.008, y: 0.014, z: 0.0125 }, 8);
      }
      this.eyes = new THREE.Mesh([...eyes.geometries().values()][0], this.material);
      this.eyes.position.set(0, cy + 0.01, 0.2);
      head.add(this.eyes);
    }

    for (const name of Object.keys(parts) as JointName[]) {
      for (const geo of parts[name].geometries().values()) {
        const mesh = new THREE.Mesh(geo, this.material);
        mesh.castShadow = mesh.receiveShadow = true;
        this.joints[name].add(mesh);
      }
    }

    // Things to hold. The left forearm carries them.
    const held = (name: 'mug' | 'dossier' | 'carry', fill: (b: Batch) => void, p: Place) => {
      const b = new Batch();
      b.at(p, () => fill(b));
      const m = new THREE.Mesh([...b.geometries().values()][0], this.material);
      m.castShadow = true;
      m.visible = false;
      this.joints.foreL.add(m);
      this.props[name] = m;
    };
    held('mug', (b) => {
      b.cyl(S, '#fdf6ea', 0.045, 0.04, 0.1, {}, 16);
      b.cyl(S, '#4a2c18', 0.037, 0.037, 0.004, { y: 0.05 }, 16);
      b.torus(S, '#fdf6ea', 0.028, 0.008, { x: 0.05 }, Math.PI * 2, 12);
    }, { y: -0.27, z: 0.055, rx: 1.5 });
    held('dossier', (b) => {
      b.box(S, '#f2ad2e', 0.3, 0.38, 0.03, {}, 0.01);
      b.box(S, '#fffaf0', 0.27, 0.35, 0.02, { y: 0.02, z: 0.006 });
      b.box(S, '#c97f12', 0.12, 0.05, 0.034, { x: -0.07, y: 0.2 }, 0.008);
    }, { x: -0.12, y: -0.27, z: 0.08, rx: 1.1 });
    if (look.carry) {
      held('carry', (b) => {
        if (look.carry === 'tablet') {
          b.box(S, '#20262f', 0.2, 0.28, 0.016, {}, 0.007);
          b.box(S, '#9fd8f5', 0.175, 0.25, 0.004, { z: 0.009 });
        } else {
          b.box(S, '#9a6a42', 0.21, 0.29, 0.014, {}, 0.006);
          b.box(S, '#ffffff', 0.18, 0.24, 0.006, { y: -0.01, z: 0.009 });
          b.box(S, '#aeb6c2', 0.08, 0.03, 0.02, { y: 0.135, z: 0.008 }, 0.006);
        }
      }, { x: -0.06, y: -0.26, z: 0.07, rx: 1.0 });
    }
  }

  /** A long tailored sovereign coat: royal crimson lining, high standing collar, sculpted lapels and cravat. */
  private founderCoat(t: Batch, look: Look): void {
    const S = 'skin' as const;
    const lining = '#7b192d';
    const trim = '#d9a43e';
    const gap = 0.36;
    const line = [[0.305, -0.62], [0.242, -0.25], [0.195, 0.0], [0.18, 0.17], [0.218, 0.36], [0.205, 0.46], [0.122, 0.55]];
    const shell = (grow: number, color: string) => t.add(new THREE.LatheGeometry(line.map(([x, y]) => new THREE.Vector2(x + grow, y)), 40, gap, Math.PI * 2 - gap * 2), S, color, { sz: 0.86 });
    shell(0, look.main);
    shell(-0.012, lining);
    // High architectural standing collar with royal crimson inner facing.
    t.add(new THREE.LatheGeometry([[0.11, 0.5], [0.132, 0.565], [0.158, 0.658], [0.146, 0.66], [0.114, 0.565]].map(([x, y]) => new THREE.Vector2(x, y)), 32, 0.78, Math.PI * 2 - 1.56), S, look.main, {});
    t.add(new THREE.LatheGeometry([[0.106, 0.51], [0.125, 0.568], [0.146, 0.65], [0.141, 0.65], [0.11, 0.565]].map(([x, y]) => new THREE.Vector2(x, y)), 32, 0.8, Math.PI * 2 - 1.6), S, lining, {});
    // Crisp sculpted cravat / royal throat collar accent.
    t.box(S, look.under, 0.09, 0.08, 0.03, { y: 0.47, z: 0.14 }, 0.012);
    t.box(S, lining, 0.045, 0.11, 0.024, { y: 0.415, z: 0.148 }, 0.008);
    // Broad sculpted lapels and tailored shoulder foundations.
    for (const k of [-1, 1]) {
      t.box(S, trim, 0.082, 0.315, 0.014, { x: 0.085 * k, y: 0.365, z: 0.159, rz: -0.24 * k, ry: 0.3 * k, rx: -0.06 }, 0.006);
      t.box(S, look.main, 0.066, 0.305, 0.022, { x: 0.088 * k, y: 0.368, z: 0.162, rz: -0.24 * k, ry: 0.3 * k, rx: -0.06 }, 0.008);
      t.ball(S, look.main, 0.096, { x: 0.205 * k, y: 0.455, sy: 0.68 }, 16);
    }
    // Imperial diagonal sovereign sash from left shoulder across chest to right hip.
    t.box(S, '#8a1b32', 0.062, 0.52, 0.024, { x: 0.01, y: 0.255, z: 0.154, rz: -0.58, rx: -0.05 }, 0.008);
  }

  private addHair(h: Batch, look: Look, color: string, cy: number): void {
    const S = 'skin' as const;
    const cap = (theta: number, tilt: number, r = 0.243) => h.add(new THREE.SphereGeometry(r, 28, 16, 0, Math.PI * 2, 0, theta), S, color, { y: cy + 0.005, rx: tilt, sy: 1.04, sz: 0.98 });
    const curtain = (theta: number, open: number, r = 0.252) =>
      h.add(new THREE.SphereGeometry(r, 28, 18, Math.PI / 2 + open, Math.PI * 2 - open * 2, 0.5, theta), S, color, { y: cy });
    switch (look.hair) {
      case 'swept':
        // Full on top and swept to one side, with one light streak.
        cap(1.44, -0.44, 0.247); curtain(1.42, 1.2, 0.246);
        if (look.top === 'founder') {
          // Crowned coif: swept volume & light streak sculpted cleanly inside the sovereign crown circlet.
          h.ball(S, color, 0.132, { x: -0.028, y: cy + 0.172, z: 0.015, sx: 1.12, sy: 0.56, rz: 0.16, rx: -0.14 }, 20);
          h.ball(S, color, 0.102, { x: 0.072, y: cy + 0.176, z: 0.01, sx: 0.96, sy: 0.54, rz: -0.32 }, 18);
          h.ball(S, '#e9dcc2', 0.076, { x: 0.015, y: cy + 0.212, z: 0.022, sx: 0.34, sy: 0.55, sz: 1.18, rz: 0.1, rx: -0.16 }, 14);
        } else {
          h.ball(S, color, 0.15, { x: -0.045, y: cy + 0.185, z: 0.075, sx: 1.25, sy: 0.62, rz: 0.2, rx: -0.12 }, 20);
          h.ball(S, color, 0.115, { x: 0.105, y: cy + 0.19, z: 0.06, sx: 1.05, sy: 0.6, rz: -0.38 }, 18);
          h.ball(S, '#e9dcc2', 0.09, { x: 0.02, y: cy + 0.235, z: 0.1, sx: 0.34, sy: 0.6, sz: 1.35, rz: 0.12, rx: -0.12 }, 14);
        }
        break;
      case 'short': cap(1.42, -0.42); curtain(1.35, 1.25, 0.24); break;
      case 'part':
        cap(1.45, -0.45); curtain(1.4, 1.2, 0.242);
        h.ball(S, color, 0.13, { x: -0.06, y: cy + 0.19, z: 0.11, sy: 0.5, sx: 1.25, rz: 0.24 });
        h.ball(S, color, 0.08, { x: 0.11, y: cy + 0.175, z: 0.11, sy: 0.55, rz: -0.4 });
        break;
      case 'messy':
        cap(1.45, -0.4, 0.246); curtain(1.45, 1.15, 0.246);
        for (let i = 0; i < 11; i++) {
          const a = i * 2.4;
          const d = 0.07 + (i % 4) * 0.04;
          h.ball(S, color, 0.062, { x: Math.sin(a) * d, y: cy + 0.225 - d * 0.35, z: Math.cos(a) * d + 0.03, sy: 1.15, rz: Math.sin(a) * 0.6 }, 10);
        }
        break;
      case 'bob':
        cap(1.4, -0.3, 0.25); curtain(1.95, 0.88, 0.262);
        h.ball(S, color, 0.12, { y: cy + 0.15, z: 0.145, sy: 0.42, sx: 1.4, rx: 0.4 });
        break;
      case 'ponytail':
        cap(1.45, -0.45); curtain(1.35, 1.2, 0.243);
        h.ball(S, color, 0.075, { y: cy + 0.1, z: -0.25 }, 12);
        h.capsule(S, color, 0.056, 0.2, { y: cy - 0.05, z: -0.31, rx: 0.28 });
        break;
      case 'bun':
        cap(1.45, -0.42); curtain(1.35, 1.2, 0.243);
        h.ball(S, color, 0.1, { y: cy + 0.27, z: -0.08 }, 16);
        break;
      case 'curly':
        for (let i = 0; i < 34; i++) {
          const u = 1 - (i / 34) * 1.05;
          const a = i * 2.399;
          const s = Math.sqrt(Math.max(0, 1 - u * u));
          const z = Math.cos(a) * s;
          if (z > 0.5 && u < 0.6) continue;
          h.ball(S, color, 0.082, { x: Math.sin(a) * s * 0.21, y: cy + 0.03 + u * 0.215, z: z * 0.2 - 0.02 }, 9);
        }
        break;
      case 'bald': curtain(1.35, 1.55, 0.236); break;
    }
    if (look.beard) {
      h.add(new THREE.SphereGeometry(0.236, 24, 12, Math.PI / 2 - 1.25, 2.5, 1.86, 0.85), S, color, { y: cy, sz: 0.98 });
      for (const k of [-1, 1]) h.capsule(S, color, 0.014, 0.05, { x: 0.032 * k, y: cy - 0.052, z: 0.216, rz: Math.PI / 2 - 0.3 * k });
    }
  }

  private addGear(h: Batch, look: Look, cy: number): void {
    const S = 'skin' as const;
    if (look.glasses) {
      for (const k of [-1, 1]) {
        h.torus(S, '#23262e', 0.056, 0.0085, { x: 0.08 * k, y: cy + 0.01, z: 0.224, ry: 0.22 * k }, Math.PI * 2, 24);
        h.box(S, '#23262e', 0.008, 0.012, 0.2, { x: 0.188 * k, y: cy + 0.02, z: 0.11, ry: -0.28 * k });
      }
      h.box(S, '#23262e', 0.045, 0.009, 0.009, { y: cy + 0.015, z: 0.232 });
    }
    if (look.gear === 'headphones' || look.gear === 'headset') {
      const big = look.gear === 'headphones';
      h.torus(S, big ? '#f4f1ea' : '#2b323d', 0.262, big ? 0.02 : 0.013, { y: cy + 0.01, sy: 1.02 }, Math.PI, 30);
      for (const k of [-1, 1]) {
        if (!big && k < 0) continue;
        h.cyl(S, big ? '#2b323d' : '#e9edf2', big ? 0.078 : 0.055, big ? 0.078 : 0.055, 0.055, { x: 0.25 * k, y: cy - 0.01, rz: Math.PI / 2 }, 20);
        h.cyl(S, big ? '#f4f1ea' : '#2b323d', 0.045, 0.045, 0.062, { x: 0.254 * k, y: cy - 0.01, rz: Math.PI / 2 }, 20);
      }
      if (!big) {
        h.capsule(S, '#2b323d', 0.008, 0.2, { x: 0.215, y: cy - 0.09, z: 0.11, rx: Math.PI / 2 - 0.25, ry: -0.35 });
        h.ball(S, '#2b323d', 0.02, { x: 0.165, y: cy - 0.12, z: 0.215 }, 10);
      }
    }
    if (look.gear === 'beret') {
      h.ball(S, look.under, 0.235, { x: 0.05, y: cy + 0.2, z: -0.03, sy: 0.4, rz: -0.24, rx: -0.12 }, 24);
      h.cyl(S, look.under, 0.008, 0.01, 0.05, { x: 0.075, y: cy + 0.31, z: -0.04, rz: -0.2 }, 8);
    }
    if (look.gear === 'cap') {
      h.add(new THREE.SphereGeometry(0.256, 28, 12, 0, Math.PI * 2, 0, 1.35), S, '#2b3a55', { y: cy + 0.025, rx: -0.1 });
      h.cyl(S, '#22304a', 0.16, 0.17, 0.018, { y: cy + 0.095, z: 0.235, sz: 0.85, rx: 0.14 }, 24);
      h.box(S, '#f4f1ea', 0.1, 0.06, 0.012, { y: cy + 0.16, z: 0.235, rx: -0.55 }, 0.005);
    }
    if (look.gear === 'goggles') {
      h.torus(S, '#2a303b', 0.243, 0.015, { y: cy + 0.13, rx: Math.PI / 2 - 0.24 }, Math.PI * 2, 32);
      for (const k of [-1, 1]) {
        h.cyl(S, '#2a303b', 0.055, 0.055, 0.05, { x: 0.065 * k, y: cy + 0.168, z: 0.215, rx: Math.PI / 2 - 0.45 }, 20);
        h.cyl(S, '#7fd6e8', 0.043, 0.043, 0.055, { x: 0.065 * k, y: cy + 0.169, z: 0.217, rx: Math.PI / 2 - 0.45 }, 20);
      }
    }
  }

  // ------------------------------------------------------------------ movement
  /** Put the character on a spot at once. */
  place(spot: Spot, mode: Mode): void {
    this.spot = spot;
    this.mode = this.nextMode = mode;
    this.path = [];
    this.reaction = this.trip = null;
    this.queue = [];
    this.group.position.copy(spot.pos);
    this.group.rotation.y = spot.yaw;
  }

  /** Walk to a spot, then hold `mode` there. Nobody hurries on a `stroll`. */
  go(spot: Spot, mode: Mode, stroll = false): void {
    this.nextMode = mode;
    if (spot === this.spot || (spot.pos.distanceTo(this.spot.pos) < 0.05 && !this.walking)) {
      this.spot = spot;
      if (!this.walking) this.mode = mode;
      return;
    }
    this.reaction = null;
    // From the middle of a walk, the route starts at the old target. `shortcut` then finds where it passes this
    // point again, so a call to work turns the person round on the spot and nobody leaves the walkways.
    const path = shortcut(this.walking ? [this.step.clone(), ...this.path.slice(this.leg + 1), ...route(this.spot, spot).slice(1)] : route(this.spot, spot));
    this.path = path;
    this.lengths = path.slice(1).map((p, i) => p.distanceTo(path[i]));
    this.travelled = this.leg = 0;
    this.step.copy(path[0]);
    // A trip over a bridge is long, so walk faster and arrive while the news is fresh.
    this.hurry = clamp(this.lengths.reduce((a, b) => a + b, 0) / 16, 1, stroll ? 1.3 : 2.4);
    this.spot = spot;
  }

  /** Show how the run ended. It needs a person who is not on the way to somewhere. */
  react(kind: Reaction): void {
    if (!this.walking && !this.trip) this.reaction = { kind, age: 0 };
  }

  /** Work arrived: stop everything that is not work. */
  settle(): void {
    this.reaction = this.chat = null;
  }

  /** In the middle of something that an idle routine must not cut short. */
  get occupied(): boolean {
    return !!this.reaction || !!this.notice || !!this.trip;
  }

  // ------------------------------------------------------------------ errands
  /** Go on an errand now, or after the one before it. */
  send(e: Errand): void {
    this.queue.push(e);
    if (!this.trip || this.trip.phase === 'back') this.depart();
  }

  /** Errands that are not over, with the one on the way home. */
  get errands(): number {
    return this.queue.length + (this.trip ? 1 : 0);
  }

  /** Real work calls: forget all errands at once. The caller says where to go. */
  callOff(): void {
    const { trip, queue } = this;
    this.trip = null;
    this.queue = [];
    if (trip?.full && trip.phase !== 'back') trip.errand.lost?.();
    for (const e of queue) e.lost?.();
  }

  /** Red tags that this person carries now, on an errand or to the founder. */
  get tagsInHand(): number {
    if (this.trip) return this.trip.full ? this.trip.errand.tags : 0;
    return this.presenting ? this.redTags : 0;
  }

  /** At the founder with a decision, or on the way there. */
  private get presenting(): boolean {
    return this.agent.status === 'gate' && (this.mode === 'present' || this.nextMode === 'present');
  }

  private depart(): void {
    const errand = this.queue.shift()!;
    this.settle();
    this.trip = { errand, phase: 'out', age: 0, full: true };
    this.go(errand.to, errand.mode);
  }

  private runErrand(dt: number): void {
    const { trip } = this;
    if (!trip || this.walking) return;
    const { errand } = trip;
    if (trip.phase === 'back') { this.trip = null; return; }
    trip.phase = 'there';
    trip.age += dt;
    if (trip.full && errand.drop && trip.age >= DROP_AT) {
      errand.drop(this.folder?.group ?? this.group);
      trip.full = false;
    }
    if (trip.age < errand.stay) return;
    if (this.queue.length) return this.depart();
    trip.phase = 'back';
    this.go(...errand.home());
  }

  private showFolder(tags: number): void {
    if (!tags && !this.folder) return;
    if (!this.folder) {
      this.folder = new TaggedFolder(this.kit);
      // In the left hand, where the dossier is too.
      this.folder.group.position.set(-0.12, -0.27, 0.08);
      this.folder.group.rotation.x = 1.1;
      this.joints.foreL.add(this.folder.group);
    }
    this.folder.show(tags);
  }

  get walking(): boolean {
    return this.path.length > 0;
  }

  /** True while the character sits at the desk that belongs to it. */
  atDesk(desk: Spot): boolean {
    return !this.walking && this.spot === desk;
  }

  adopt(old: Character): void {
    this.pose = { ...old.pose };
    this.stride = old.stride;
  }

  /** For somebody who leaves before the stage does. The textures belong to the kit. */
  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      // The parts of a folder use the materials of the kit.
      if (!Object.values(this.kit.mats).includes(o.material as THREE.Material)) (o.material as THREE.Material).dispose();
    });
  }

  private advance(dt: number): void {
    this.travelled += dt * this.speed * this.hurry;
    this.stride += dt * this.speed * 4.6 * Math.sqrt(this.hurry);
    let d = this.travelled;
    let i = 0;
    while (i < this.lengths.length && d > this.lengths[i]) d -= this.lengths[i++];
    if (i >= this.lengths.length) {
      this.path = [];
      this.mode = this.nextMode;
      return;
    }
    const target = this.path[i].clone().lerp(this.path[i + 1], d / Math.max(1e-4, this.lengths[i]));
    this.leg = i;
    this.step.copy(target);
    const before = this.group.position.clone();
    this.group.position.lerp(target, Math.min(1, dt * 9));
    const move = target.sub(before);
    if (move.x * move.x + move.z * move.z > 1e-6) this.turn(Math.atan2(move.x, move.z), dt * 8);
  }

  protected turn(yaw: number, k: number): void {
    let d = (yaw - this.group.rotation.y) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    this.group.rotation.y += d * Math.min(1, k);
  }

  // ------------------------------------------------------------------ animation
  tick(dt: number, time: number, calm: boolean): void {
    if (this.walking) this.advance(calm ? dt * 1000 : dt);
    else {
      this.group.position.lerp(this.spot.pos, calm ? 1 : Math.min(1, dt * 8));
      const { chat, spot } = this;
      // People who talk face each other. On a sofa only the heads turn.
      this.turn(chat && !spot.sit ? Math.atan2(chat.at.x - spot.pos.x, chat.at.z - spot.pos.z) : spot.yaw, dt * this.turnRate);
    }
    this.runErrand(dt);
    this.calm = calm;
    const t = calm ? this.phase : time + this.phase;
    const p = this.target(t);
    this.express(p, dt, calm ? 0 : time, calm);
    const k = Math.min(1, dt * (this.walking || this.mode === 'type' ? 16 : 7));
    for (const key of Object.keys(p) as (keyof Pose)[]) this.pose[key] += (p[key] - this.pose[key]) * k;
    this.apply();

    // Blink every few seconds.
    if (this.eyes) {
      if (time > this.blinkAt + 0.14) this.blinkAt = time + 1.6 + Math.abs(Math.sin(time * 7.7 + this.phase)) * 3.6;
      this.eyes.scale.y = time > this.blinkAt ? 0.12 : 1;
    }

    const status = this.agent.status;
    const still = !this.walking;
    if (this.props.mug) this.props.mug.visible = still && (this.mode === 'mug' || this.mode === 'espresso');
    const tags = this.tagsInHand;
    this.showFolder(tags);
    if (this.props.dossier) this.props.dossier.visible = this.presenting && !tags;
    if (this.props.carry) this.props.carry.visible = this.mode === 'stand' && !this.props.dossier!.visible && !tags;

    this.updateRing(dt, time, status);
    this.marker.visible = status === 'gate';
    if (this.marker.visible) {
      this.marker.position.set(0, this.pose.y + 1.3 + Math.sin(time * 2.6) * 0.05, 0);
      this.marker.rotation.y = time * 1.8;
    }
    this.anchor.set(this.group.position.x, this.group.position.y + this.pose.y + (status === 'gate' ? 1.52 : 1.2), this.group.position.z);
    const lift = this.highlight || this.selected ? 1.6 : 1;
    this.rim.value.w += (this.rimStrength * lift - this.rim.value.w) * Math.min(1, dt * 10);
  }

  /** Short things on top of the pose: a reaction, a talk, and a look at the visitor. */
  private express(p: Pose, dt: number, time: number, calm: boolean): void {
    if (this.reaction) {
      this.reaction.age += dt;
      const { kind, age } = this.reaction;
      const u = age / REACTION_TIME[kind];
      if (u >= 1 || this.walking || calm) this.reaction = null;
      else reactionPose(p, kind, u, smoothstep(u, 0, 0.16) * (1 - smoothstep(u, 0.78, 1)));
    }
    if (this.chat && !this.walking && !this.reaction) this.talk(p, this.chat, time);
    this.glance(p, dt);
  }

  private talk(p: Pose, chat: { at: THREE.Vector3; lead: boolean }, time: number): void {
    const { x, z } = this.group.position;
    const turn = Math.sin(time * 0.52) * (chat.lead ? 1 : -1);
    p.headY = clamp(wrap(Math.atan2(chat.at.x - x, chat.at.z - z) - this.group.rotation.y), -0.95, 0.95) + Math.sin(time * 0.7 + this.phase) * 0.07;
    p.headX = 0;
    if (turn > 0.12) {
      // The speaker explains with the free hand.
      const k = this.spot.sit ? 0.55 : 1;
      p.aR = lerp(p.aR, -0.72 + Math.sin(time * 2.9) * 0.16, k);
      p.eR = lerp(p.eR, -1.15 + Math.sin(time * 4.1) * 0.22, k);
      p.aRz = -0.14;
      p.headZ = Math.sin(time * 1.7) * 0.05;
    } else p.headX = Math.max(0, Math.sin(time * 2.3)) * 0.1;
  }

  /** Turn to the visitor, as far as a neck goes. */
  private glance(p: Pose, dt: number): void {
    const { notice: at, look } = this;
    const status = this.agent.status;
    this.noticed = at ? this.noticed + dt : 0;
    const want = at && !this.reaction && (status !== 'running' || this.noticed < GLANCE_TIME) ? 1 : 0;
    this.attention += (want - this.attention) * Math.min(1, dt * 7);
    if (this.attention < 0.01) return;
    if (at) {
      const { x, y, z } = this.group.position;
      const yaw = wrap(Math.atan2(at.x - x, at.z - z) - this.group.rotation.y);
      // Straight behind, both sides are as near. Keep the side, so the head does not swing round.
      look.yaw = Math.abs(yaw) > 2.6 && look.yaw ? Math.sign(look.yaw) * Math.abs(yaw) : yaw;
      look.pitch = Math.atan2(at.y - (y + p.y + 0.8), Math.hypot(at.x - x, at.z - z));
    }
    const k = this.attention;
    const twist = this.kit.spec.name === 'loft' ? clamp(look.yaw * 0.25, -0.26, 0.26) : 0;
    p.twist += twist * k;
    p.headY = lerp(p.headY, clamp(look.yaw - twist, -1.1, 1.1), k);
    p.headX = lerp(p.headX, clamp(-look.pitch, -0.45, 0.15) - p.lean * 0.3, k);
    if (this.walking || status === 'running') return;
    if (status === 'gate') {
      // Lift the folder: this is what waits for you.
      if (this.mode === 'present') { p.aL = lerp(p.aL, -1.0, k); p.eL = lerp(p.eL, -1.0, k); }
    } else if (status === 'idle' || status === 'cooling') {
      p.headZ += 0.08 * Math.sign(look.yaw) * k;
      if (this.props.mug?.visible) { p.aL = lerp(p.aL, -0.95, k); p.eL = lerp(p.eL, -1.3, k); }
    }
  }

  protected updateRing(dt: number, time: number, status: AgentStatus): void {
    const { glow } = this.kit.spec;
    const pulse = 0.72 + Math.sin(time * 3) * 0.28;
    const table: Record<AgentStatus, [string, number, number]> = {
      running: [glow.done, 0.95, 0.25],
      gate: [glow.attention, 0.95 * pulse, 0.9 * pulse],
      over: [glow.danger, 0.4, pulse],
      cooling: [glow.cooling, 0.35, 0.9],
      blocked: [glow.attention, 0.5 * pulse, 0.55],
      idle: ['#ffffff', 0, 0],
    };
    let [color, arcs, full] = table[status];
    if (this.highlight || this.selected) {
      full = Math.max(full, this.selected ? 1 : 0.7);
      if (status === 'idle') color = this.kit.spec.name === 'loft' ? '#3a2c1e' : '#ffffff';
    }
    this.ringLevel += (1 - this.ringLevel) * Math.min(1, dt * 2);
    this.ringColor.lerp(this.kit.glow(color, 0.85), Math.min(1, dt * 6));
    this.ringArcs.material.color.copy(this.ringColor);
    this.ringFull.material.color.copy(this.ringColor);
    this.ringArcs.material.opacity += (arcs - this.ringArcs.material.opacity) * Math.min(1, dt * 6);
    this.ringFull.material.opacity += (full - this.ringFull.material.opacity) * Math.min(1, dt * 6);
    this.ringArcs.visible = this.ringArcs.material.opacity > 0.01;
    this.ringFull.visible = this.ringFull.material.opacity > 0.01;
    this.ringArcs.rotation.y = time * (status === 'running' ? 0.9 : 0.3);
  }

  protected target(t: number): Pose {
    const p: Pose = { ...REST };
    const breath = Math.sin(t * 1.7);
    if (this.walking) {
      const s = Math.sin(this.stride);
      const c = Math.cos(this.stride);
      p.y = HIP_Y - 0.022 + Math.abs(c) * 0.03;
      p.lean = 0.06;
      p.twist = s * 0.09;
      p.lL = -s * 0.62; p.lR = s * 0.62;
      p.kL = Math.max(0, c) * 0.95 + 0.06; p.kR = Math.max(0, -c) * 0.95 + 0.06;
      p.aL = s * 0.52; p.aR = -s * 0.52;
      p.eL = -0.5; p.eR = -0.5;
      p.headX = -0.03;
      if (this.nextMode === 'present' || this.tagsInHand) { p.aL = -0.62; p.eL = -1.15; }
      return p;
    }
    if (this.mode === 'type' || this.mode === 'sit') {
      p.y = SEAT_HEIGHT + 0.075;
      p.lL = -1.5; p.lR = -1.46; p.kL = 1.5; p.kR = 1.4;
    }
    if (this.mode === 'type' && this.silence > 0) {
      // No news from this run for a long time: chin in the hand, and deeper in thought as the minutes pass.
      const deep = this.silence;
      p.lean = 0.12 + deep * 0.1 + breath * 0.012;
      p.aR = -1.15; p.eR = -1.95; p.aRz = 0.4;
      p.aL = -0.72; p.eL = -0.95; p.aLz = -0.16;
      p.headX = 0.04 + deep * 0.14 + Math.sin(t * 0.3) * 0.03;
      p.headY = Math.sin(t * 0.22) * 0.2 * (1 - deep * 0.6);
      p.headZ = 0.11 + deep * 0.05;
    } else if (this.mode === 'type') {
      // Bursts of typing, with a short pause to read.
      const burst = Math.sin(t * 0.62) > -0.62 ? 1 : 0;
      p.lean = 0.12 + breath * 0.008;
      p.headX = 0.06 + Math.sin(t * 0.8) * 0.045;
      p.headY = Math.sin(t * 0.47) * 0.24;
      p.aL = -0.78 + Math.sin(t * 15) * 0.045 * burst;
      p.aR = -0.78 + Math.sin(t * 13 + 1.4) * 0.045 * burst;
      p.eL = -0.9 + Math.sin(t * 19) * 0.13 * burst;
      p.eR = -0.9 + Math.sin(t * 17 + 2) * 0.13 * burst;
      p.aLz = -0.05; p.aRz = 0.05;
      if (!burst) {
        // Hand to the chin while reading.
        p.aR = -0.85; p.eR = -2.05; p.aRz = 0.2; p.headX = 0.1; p.headZ = 0.07;
      }
    } else if (this.mode === 'sit') {
      p.lean = -0.1 + breath * 0.012;
      p.headY = Math.sin(t * 0.33) * 0.5;
      p.headX = 0.04 + Math.sin(t * 0.21) * 0.08;
      p.aL = -0.42; p.aR = -0.4; p.eL = -0.75; p.eR = -0.8;
      p.aLz = 0.08; p.aRz = -0.08;
      p.kR = 1.5 + Math.max(0, Math.sin(t * 0.5)) * Math.sin(t * 5) * 0.06;
    } else {
      const shift = Math.sin(t * 0.55);
      p.y = HIP_Y - 0.004 + breath * 0.003;
      p.tilt = shift * 0.028;
      p.lean = breath * 0.01;
      p.headY = Math.sin(t * 0.38) * 0.42;
      p.headZ = Math.sin(t * 0.29) * 0.05;
      p.kL = Math.max(0, shift) * 0.12; p.lL = -p.kL * 0.5;
      p.kR = Math.max(0, -shift) * 0.12; p.lR = -p.kR * 0.5;
      p.aL = 0.03 + breath * 0.03; p.aR = 0.03 - breath * 0.03;
      if (this.mode === 'stand' && this.props.carry) { p.aL = -0.5; p.eL = -1.45; p.aLz = -0.05; p.headX = 0.14; }
      if (this.mode === 'mug') {
        const sip = Math.max(0, Math.sin(t * 0.45) - 0.82) * 5;
        p.aL = -0.35 - sip * 0.55; p.eL = -1.35 - sip * 0.8; p.aLz = -0.02;
        p.headX = -sip * 0.12;
      }
      if (this.mode === 'browse') {
        // One arm carries the elbow of the other. Now and then a hand goes to the shelf.
        const reach = this.calm ? 0 : smoothstep(Math.sin(t * 0.37), 0.62, 0.86);
        p.aL = lerp(-0.62, -0.1, reach); p.eL = lerp(-1.5, -0.3, reach); p.aLz = lerp(-0.42, 0.1, reach);
        p.aR = lerp(-1.1, -1.55, reach); p.eR = lerp(-1.95, -0.35, reach); p.aRz = lerp(0.36, 0.05, reach);
        p.headY *= 0.7; p.headX = -0.06 + Math.sin(t * 0.46) * 0.12;
      }
      if (this.mode === 'admire') {
        // Hands behind the back and the eyes on the top.
        p.aL = p.aR = 0.46; p.eL = p.eR = -0.3; p.aLz = -0.1; p.aRz = 0.1;
        p.headY *= 0.5; p.headX = -0.24 + Math.sin(t * 0.31) * 0.09;
      }
      if (this.mode === 'stretch') {
        const up = this.calm ? 0 : smoothstep(Math.sin(t * 0.5), 0.05, 0.75);
        const side = Math.sin(t * 1.0) * 0.13 * up;
        p.aL = lerp(p.aL, -2.95, up); p.aR = lerp(p.aR, -2.95, up);
        p.eL = p.eR = lerp(-0.22, -0.4, up); p.aLz = lerp(0.13, 0.24, up); p.aRz = lerp(-0.13, -0.24, up);
        p.tilt += side; p.lean -= up * 0.1; p.headX = -up * 0.16; p.headY *= 1 - up * 0.8;
      }
      if (this.mode === 'espresso') {
        // Work the machine, then drink.
        const brew = this.calm ? 0 : smoothstep(Math.sin(t * 0.33), -0.1, 0.25);
        const sip = this.calm ? 0 : Math.max(0, Math.sin(t * 0.33 + Math.PI) - 0.7) * 3.3;
        p.aL = -0.35 - sip * 0.55; p.eL = -1.35 - sip * 0.8; p.aLz = -0.02;
        p.aR = lerp(p.aR, -1.18 + Math.sin(t * 2.1) * 0.05, brew); p.eR = lerp(p.eR, -0.5 + Math.sin(t * 2.7) * 0.08, brew);
        p.headX = lerp(-sip * 0.12, 0.14, brew); p.headY *= 1 - brew * 0.7;
      }
      if (this.mode === 'rail') {
        // Both hands on the rail, and the eyes on what stands behind it.
        p.lean = 0.17 + breath * 0.01; p.tilt *= 0.5;
        p.aL = p.aR = -0.66; p.eL = p.eR = -0.52; p.aLz = 0.1; p.aRz = -0.1;
        p.headY *= 0.45; p.headX = -0.16 + Math.sin(t * 0.4) * 0.06;
      }
      if (this.mode === 'cheer') {
        const wave = this.calm ? 0 : Math.sin(t * 7.5);
        p.y += this.calm ? 0 : Math.abs(Math.sin(t * 3.75)) * 0.05;
        p.lean = -0.09; p.headX = -0.34; p.headY *= 0.25;
        p.aL = -2.72 + wave * 0.16; p.aR = -2.72 - wave * 0.16; p.aLz = 0.26 + wave * 0.1; p.aRz = -0.26 + wave * 0.1;
        p.eL = p.eR = -0.38;
      }
      if (this.mode === 'deliver') {
        // Bow to the desk, lay the folder down, and stand up with empty hands.
        const age = this.trip?.age ?? 9;
        const reach = smoothstep(age, 0, DROP_AT * 0.8) * (1 - smoothstep(age, DROP_AT + 0.15, DROP_AT + 0.7));
        const full = this.trip?.full;
        p.aL = lerp(full ? -0.62 : p.aL, -1.0, reach); p.eL = lerp(full ? -1.15 : p.eL, -0.4, reach);
        p.aR = lerp(p.aR, -0.8, reach); p.eR = lerp(p.eR, -0.5, reach);
        p.lean += 0.34 * reach; p.headX = 0.16 + 0.1 * reach; p.headY *= 0.2;
      }
      if (this.mode === 'present') {
        p.aL = -0.62; p.eL = -1.15; p.aLz = -0.04;
        p.headY *= 0.4; p.headX = -0.05;
        // A wave every few seconds, so the founder looks this way.
        const w = Math.sin(t * 0.8);
        if (w > 0.45) { p.aR = -2.75; p.aRz = -0.3 + Math.sin(t * 9) * 0.2; p.eR = -0.35; p.tilt = 0.04; }
      }
    }
    return p;
  }

  private apply(): void {
    const { joints: j, pose: p } = this;
    j.hips.position.y = p.y;
    j.hips.rotation.set(0, 0, p.tilt);
    j.torso.rotation.set(p.lean, p.twist, -p.tilt * 1.6);
    j.head.rotation.set(p.headX - p.lean * 0.7, p.headY, p.headZ);
    j.armL.rotation.set(p.aL, 0, p.aLz);
    j.armR.rotation.set(p.aR, 0, p.aRz);
    j.foreL.rotation.x = p.eL;
    j.foreR.rotation.x = p.eR;
    j.legL.rotation.x = p.lL;
    j.legR.rotation.x = p.lR;
    j.shinL.rotation.x = p.kL;
    j.shinR.rotation.x = p.kR;
  }
}

/** `k` fades the reaction in and out, and `u` runs from 0 to 1. */
function reactionPose(p: Pose, kind: Reaction, u: number, k: number): void {
  const to = (goal: Partial<Pose>, w = k) => { for (const key of Object.keys(goal) as (keyof Pose)[]) p[key] = lerp(p[key], goal[key]!, w); };
  if (kind === 'ok') {
    // Lean back, both arms up, and let go.
    to({ lean: -0.2, headX: -0.2, headY: 0, headZ: 0, aL: -2.85, aR: -2.85, aLz: 0.2, aRz: -0.2, eL: -0.45, eR: -0.45, tilt: Math.sin(u * Math.PI * 2) * 0.06 });
  } else if (kind === 'failed') {
    // The face goes into both hands.
    to({ lean: 0.3, headX: 0.44, headY: Math.sin(u * Math.PI * 5) * 0.06, headZ: 0, aL: -1.9, aR: -1.9, aLz: -0.2, aRz: 0.2, eL: -1.35, eR: -1.35 });
  } else {
    // A yawn behind one hand, and the other arm goes up.
    to({ lean: -0.17, headX: -0.24, headY: 0.1, headZ: 0.08, aL: -2.8, aLz: 0.28, eL: -0.5, aR: -1.7, aRz: 0.45, eR: -1.55 });
  }
}
