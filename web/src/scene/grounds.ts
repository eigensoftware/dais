import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tierLevel, type ProsperityTier } from '../model/prosperity';
import { Batch, boxUv, sector } from './batch';
import { atriumScenery, BRASS, espressoBar, fig, hedge, PLASTER, PROP_LAYER, ringArcs, roundTable, sofa, stool, WOOD } from './furniture';
import { CampusGrowth } from './growth';
import { QuotaJars } from './jars';
import type { Kit } from './kit';
import { PAD_RAIL, RING_RADIUS, type LaunchPad, type Layout } from './layout';
import { buildPad } from './launch';
import { buildDeckTrim, type DeckTrim } from './monuments';
import { companyColor } from './themes';
import { rng } from './textures';
import type { T3UsageSnapshot } from '../types';

/** What the world needs from the floor around the departments. */
export interface Scenery {
  readonly group: THREE.Group;
  setReflections(on: boolean): void;
  /** New provider quotas for the jars on the espresso bar. */
  updateUsage(usage: T3UsageSnapshot | null | undefined): void;
  /** The bean jars, and the bar that they stand on. */
  readonly jars: QuotaJars;
  /** Where releases take off. */
  readonly pads: LaunchPad[];
  /** The finished work of all companies. */
  readonly growth: CampusGrowth;
  /** How well each company does, by its name. */
  setProsperity(tiers: Map<string, ProsperityTier>): void;
  /** The loop went round: a ring of light runs out from the dais. */
  beat(): void;
  /** The loop sleeps or wakes, one deck after the other. `jump` skips the wave. */
  rest(asleep: boolean, jump: boolean): void;
  tick(dt: number, time: number): void;
  dispose(): void;
}

/** Seconds that the ring needs to reach the edge, and seconds between two decks that go to sleep. */
const SWEEP = 3.8;
const STAGGER = 0.42;
/** Above the thin inlays and below the light of the halos. */
export const WAVE_Y = 0.022;

/** A flat part of the floor, in world space. */
export interface WavePatch {
  geo: THREE.BufferGeometry;
  /** Position in the order of the pause wave. Nothing dims a patch with -1. */
  order: number;
  /** A brass inlay. In the light theme the ring shows mostly there. */
  inlay?: boolean;
}

/**
 * The heartbeat of the loop and the sleep of the decks: one mesh over all floors, and hidden while nothing happens.
 * The shader measures the distance from the dais, so the ring crosses floors of any height as one circle.
 */
export class FloorWave {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private age = SWEEP;
  private asleep = false;
  private since = 0;
  private dims: number[];

  constructor(kit: Kit, patches: WavePatch[], private from: number, private reach: number) {
    const loft = kit.spec.name === 'loft';
    this.dims = new Array(Math.max(1, ...patches.map((p) => p.order + 1))).fill(0);
    const parts = patches.map(({ geo, order, inlay }) => {
      for (const k of Object.keys(geo.attributes)) if (k !== 'position') geo.deleteAttribute(k);
      const n = geo.attributes.position.count;
      geo.setAttribute('patchInfo', new THREE.BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? Number(!!inlay) : order)), 2));
      return geo;
    });
    const merged = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    this.mesh = new THREE.Mesh(merged, new THREE.ShaderMaterial({
      // The ring adds light and the sleep takes it away, so one pass needs a color that is already multiplied.
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      defines: { DECKS: this.dims.length, ...(loft ? { LOFT: '' } : {}) },
      uniforms: {
        dims: { value: this.dims }, front: { value: 0 }, reach: { value: reach }, power: { value: 0 },
        near: { value: loft ? new THREE.Color('#ffb640') : kit.glow('#ffbe55', 0.75) },
        far: { value: loft ? new THREE.Color('#f2a02e') : kit.glow('#3fc8f4', 0.7) },
        night: { value: new THREE.Color(loft ? '#54402c' : '#02050a') },
      },
      vertexShader: WAVE_VERTEX, fragmentShader: WAVE_FRAGMENT,
    }));
    // Not in the mirror: the floor itself is the mirror.
    this.mesh.layers.set(PROP_LAYER);
    this.mesh.renderOrder = 2;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
  }

  /** A beat that comes while the ring still runs is part of the same one. */
  beat(): void {
    if (this.age >= SWEEP) this.age = 0;
  }

  rest(asleep: boolean, jump: boolean): void {
    if (asleep !== this.asleep) this.since = 0;
    this.asleep = asleep;
    if (jump) this.dims.fill(asleep ? 1 : 0);
  }

  /** How deep a deck sleeps, from 0 to 1. */
  dim(order: number): number {
    return this.dims[order] ?? 0;
  }

  tick(dt: number): void {
    this.since += dt;
    const goal = this.asleep ? 1 : 0;
    this.dims.forEach((d, i) => {
      if (this.since >= i * STAGGER) this.dims[i] = THREE.MathUtils.clamp(d + Math.sign(goal - d) * dt * 1.6, Math.min(d, goal), Math.max(d, goal));
    });
    this.age = Math.min(SWEEP, this.age + dt);
    const u = this.age / SWEEP;
    const { uniforms } = this.mesh.material;
    uniforms.front.value = THREE.MathUtils.lerp(this.from, this.reach, 1 - (1 - u) ** 1.5);
    uniforms.power.value = Math.min(1, u * 8) * (1 - THREE.MathUtils.smoothstep(u, 0.55, 1));
    this.mesh.visible = u < 1 || this.dims.some((d) => d > 0);
  }
}

const WAVE_VERTEX = /* glsl */ `
  uniform float dims[DECKS];
  attribute vec2 patchInfo;
  varying vec2 at;
  varying float dim;
  varying float inlay;
  void main() {
    at = position.xz;
    dim = patchInfo.x < 0.0 ? 0.0 : dims[int(patchInfo.x + 0.5)];
    inlay = patchInfo.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const WAVE_FRAGMENT = /* glsl */ `
  uniform float front, reach, power;
  uniform vec3 near, far, night;
  varying vec2 at;
  varying float dim;
  varying float inlay;
  void main() {
    float r = length(at);
    float d = r - front;
    vec3 tint = mix(near, far, smoothstep(0.08, 0.45, r / reach));
    #ifdef LOFT
      float shimmer = 0.72 + 0.28 * sin(r * 7.0 + atan(at.x, at.y) * 30.0);
      float a = exp(-d * d / 2.2) * shimmer * power * mix(0.36, 0.95, inlay);
      float veil = dim * 0.27 * (1.0 - inlay);
      gl_FragColor = vec4(tint * a + night * veil * (1.0 - a), a + veil * (1.0 - a));
    #else
      // Never thinner than one pixel, or the ring breaks up when the camera is far away.
      float w = max(0.045, fwidth(r) * 0.9);
      float a = exp(-d * d / (w * w)) + (d < 0.0 ? 0.09 * exp(d / 1.1) : 0.0);
      float veil = dim * 0.5;
      gl_FragColor = vec4(tint * a * power + night * veil, veil);
    #endif
  }`;

/** Everything that is not a department and not the dais: floor, inlays, lounge, skylight. */
export class Grounds implements Scenery {
  readonly group = new THREE.Group();
  private reflector: Reflector | null = null;
  readonly pads: LaunchPad[];
  readonly growth: CampusGrowth;
  private trim: DeckTrim | null = null;
  private motes: THREE.Points;
  readonly jars: QuotaJars;
  private wave: FloorWave;
  private pulses: { mesh: THREE.InstancedMesh; tracks: { r: number; from: number; dir: number; speed: number }[] } | null = null;

  constructor(kit: Kit, private layout: Layout) {
    const R = layout.radius;
    const loft = kit.spec.name === 'loft';
    if (loft) this.loft(kit, layout);
    else this.obsidian(kit, layout);
    this.jars = new QuotaJars(kit);
    this.group.add(loungeFurniture(kit, this.jars));
    this.garden(kit, layout);
    this.motes = dust(kit, layout.radius, 260);
    this.group.add(this.motes);

    this.pads = layout.pads;
    const pad = new Batch();
    for (const p of this.pads) buildPad(pad, kit, p, kit.spec.companies[p.index % kit.spec.companies.length], kit.spec.name === 'loft' ? null : 0);
    this.group.add(pad.build(kit.mats));
    this.wave = this.floorWave(kit, layout);
    this.group.add(this.wave.mesh);

    const colors = layout.decks.map((d) => companyColor(kit.spec.name, d.index));
    this.growth = new CampusGrowth(kit, layout, colors, 0, loft ? R : R + 10);
    this.group.add(this.growth.group);
    if (!layout.decks.length) return;
    const side = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) * R;
    this.trim = buildDeckTrim(kit, colors[0], loft, { radius: R, ring: RING_RADIUS, collar: [3.1, 3.85], free: (a) => this.pads.every((p) => side(a, p.theta) > PAD_RAIL + 0.3) });
    this.group.add(this.trim.group);
  }

  setProsperity(tiers: Map<string, ProsperityTier>): void {
    this.trim?.setTier(tierLevel(tiers.get(this.layout.decks[0].company) ?? 'seed'));
  }

  /** The shared floor goes to sleep first, and then one department after the other. */
  private floorWave(kit: Kit, layout: Layout): FloorWave {
    const R = layout.radius;
    const loft = kit.spec.name === 'loft';
    const patches: WavePatch[] = [
      { geo: sector(0, R - 0.02, 0, Math.PI * 2, 96).translate(0, WAVE_Y, 0), order: 0 },
      ...layout.wings.map((w, i) => ({ geo: sector(w.inner, w.outer, w.theta, w.span).translate(0, w.platform + WAVE_Y, 0), order: i + 1 })),
    ];
    if (loft) {
      for (const r of [RING_RADIUS - 0.42, RING_RADIUS + 0.42, R - 0.5]) patches.push({ geo: sector(r - 0.05, r + 0.05, 0, Math.PI * 2, 128).translate(0, WAVE_Y + 0.003, 0), order: -1, inlay: true });
      const d0 = layout.decks[0];
      if (d0?.atrium) {
        const cuts = [{ at: 0, half: 0.16 }, ...(d0.gm ? [{ at: d0.gm.theta, half: d0.gm.span / 2 + 0.12 }] : [])];
        for (const { mid, span } of ringArcs(cuts)) {
          const seg = Math.max(12, Math.round(span * 24));
          for (const dr of [-0.36, 0.36]) {
            const r = d0.atrium.ringR + dr;
            patches.push({ geo: sector(r - 0.04, r + 0.04, mid, span, seg).translate(0, WAVE_Y + 0.003, 0), order: -1, inlay: true });
          }
        }
      }
    } else patches.push({ geo: sector(R, R + 9, 0, Math.PI * 2, 96).translate(0, WAVE_Y, 0), order: -1 });
    return new FloorWave(kit, patches, RING_RADIUS - 1.5, loft ? R + 1 : R + 8);
  }

  beat(): void {
    this.wave.beat();
  }

  rest(asleep: boolean, jump: boolean): void {
    this.wave.rest(asleep, jump);
  }

  // ------------------------------------------------------------------ Sunlit Studio
  private loft(kit: Kit, layout: Layout): void {
    const R = layout.radius;
    const disc = new THREE.CylinderGeometry(R, R, 0.5, 128).toNonIndexed();
    boxUv(disc, 1);
    const floor = new THREE.Mesh(disc, kit.floor);
    floor.position.y = -0.25;
    floor.receiveShadow = true;
    this.group.add(floor);

    // The studio stands on tiers with arched niches, like an architect's model.
    const b = new Batch();
    b.torus('matte', PLASTER, R, 0.1, { y: -0.06, rx: Math.PI / 2 }, Math.PI * 2, 128);
    b.cyl('matte', '#efe2cd', R - 0.02, R - 0.02, 0.5, { y: -0.36 }, 128);
    b.cyl('matte', '#e2a786', R - 0.9, R - 1.0, 1.7, { y: -1.4 }, 128);
    b.cyl('matte', '#efe2cd', R - 0.3, R - 0.3, 0.3, { y: -2.35 }, 128);
    b.cyl('matte', '#c9805f', R - 1.8, R - 2.2, 7, { y: -6 }, 128);
    const niches = 44;
    for (let i = 0; i < niches; i++) {
      const a = (i / niches) * Math.PI * 2;
      b.at({ x: Math.sin(a) * (R - 0.95), y: -1.72, z: Math.cos(a) * (R - 0.95), ry: a }, () => {
        b.box('matte', '#7d4a36', 0.8, 0.7, 0.14, { y: 0 });
        b.cyl('matte', '#7d4a36', 0.4, 0.4, 0.14, { y: 0.35, rx: Math.PI / 2 }, 24);
      });
    }
    // Brass inlays in the terrazzo
    for (const [r, w] of [[RING_RADIUS - 0.42, 0.03], [RING_RADIUS + 0.42, 0.03], [R - 0.5, 0.05]] as const) {
      b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 128), 'metal', BRASS, { y: 0.004 });
    }
    // Trees in the gaps between the wings
    const outerWings = layout.wings.filter((w) => !w.courtyard);
    const seams = this.seams(layout);
    seams.forEach((a, i) => {
      const r = outerWings[0] ? outerWings[0].inner - 0.35 : 6;
      b.at({ x: Math.sin(a) * r, z: Math.cos(a) * r }, () => fig(b, kit, i + 3, 1.5));
    });
    if (layout.decks[0]?.atrium) atriumScenery(b, kit, layout.decks[0], companyColor(kit.spec.name, 0), 17, 0);
    this.group.add(b.build(kit.mats));

    // The skylight is outside the picture. Its frame only casts shadows on the floor.
    const [sx, sy, sz] = kit.spec.key.position;
    const bars = new Batch();
    for (let i = -6; i <= 6; i++) {
      bars.box('matte', '#fff', 0.22, 0.12, 60, { x: i * 4.1 });
      bars.box('matte', '#fff', 60, 0.12, i % 2 ? 0.12 : 0.3, { z: i * 3.3 });
    }
    const caster = new THREE.Mesh([...bars.geometries().values()][0], new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    caster.position.set(sx * 0.42, sy * 0.42, sz * 0.42);
    caster.rotation.y = 0.42;
    caster.castShadow = true;
    this.group.add(caster);
  }

  // ------------------------------------------------------------------ Command HQ
  private obsidian(kit: Kit, layout: Layout): void {
    const R = layout.radius;
    const plane = new THREE.CircleGeometry(100, 64).rotateX(-Math.PI / 2).toNonIndexed();
    boxUv(plane, 1);
    const floor = new THREE.Mesh(plane, kit.floor);
    floor.receiveShadow = true;
    this.group.add(floor);

    // Circuit inlays. The traces outside the rings are finished work: see `CampusGrowth`.
    const g = kit.spec.glowGain;
    const cool = '#2a7fae';
    const b = new Batch();
    const line = (r: number, w: number, gain: number) => b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 160), 'glow', cool, { y: 0.006, gain });
    line(RING_RADIUS - 0.5, 0.018, 0.75);
    line(RING_RADIUS + 0.5, 0.018, 0.75);
    line(R - 0.35, 0.03, 0.9);
    line(R + 0.15, 0.014, 0.5);
    const outerWings = layout.wings.filter((w) => !w.courtyard);
    if (layout.decks[0]?.atrium) {
      atriumScenery(b, kit, layout.decks[0], companyColor(kit.spec.name, 0), 17, 0);
    } else {
      for (const w of outerWings) for (let k = -2; k <= 2; k++) {
        const a = w.theta + k * 0.045;
        const m = (RING_RADIUS + 0.5 + w.inner) / 2;
        b.box('glow', kit.accent('coding', 0), 0.02, 0.003, w.inner - RING_RADIUS - 0.5, { x: Math.sin(a) * m, y: 0.007, z: Math.cos(a) * m, ry: a, gain: 0.55 });
      }
    }
    // Light bollards in the gaps between the wings
    this.seams(layout).forEach((a, i) => {
      for (const [k, rr] of [outerWings[0]?.inner ?? 6, (outerWings[0]?.outer ?? 14) + 0.5].entries()) {
        b.at({ x: Math.sin(a) * rr, z: Math.cos(a) * rr, ry: a }, () => {
          if (k === 0) return fig(b, kit, i + 5, 1.25);
          b.box('metal', '#39465a', 0.2, 1.1, 0.2, { y: 0.55 }, 0.03);
          b.box('glow', '#bfe6ff', 0.21, 0.1, 0.21, { y: 0.98, gain: g * 0.7 });
          return undefined;
        });
      }
    });
    this.group.add(b.build(kit.mats));

    // Signals that run along the inlays
    const r = rng(21);
    const tracks = Array.from({ length: 34 }, (_, i) => ({
      r: i % 3 === 0 ? RING_RADIUS + (i % 2 ? 0.5 : -0.5) : R - 0.35, from: r() * 6.28, dir: r() > 0.5 ? 1 : -1, speed: 0.6 + r() * 1.4,
    }));
    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.045, 8, 6), new THREE.MeshBasicMaterial({ color: kit.glow('#7fdcff', 1.1) }), tracks.length);
    mesh.frustumCulled = false;
    this.pulses = { mesh, tracks };
    this.group.add(mesh);

    this.reflector = polishedFloor(new THREE.CircleGeometry(R + 12, 64), R + 12);
    this.group.add(this.reflector);
  }

  /** Angles halfway between neighbours, where nothing else stands. */
  private seams(layout: Layout): number[] {
    const w = layout.wings.filter((x) => !x.courtyard);
    if (!w.length) return [];
    const half = w[0].span / 2 + 0.03;
    const out = [w[0].theta - half - 0.02];
    for (let i = 0; i < w.length; i++) out.push(w[i].theta + half + 0.02);
    return out;
  }

  /** A small company leaves part of the circle free. Trees and benches fill it until a team moves in. */
  private garden(kit: Kit, layout: Layout): void {
    const wings = layout.wings.filter((x) => !x.courtyard);
    const { lounge } = layout;
    if (!wings.length) return;
    const loft = kit.spec.name === 'loft';
    const b = new Batch();
    const { inner, outer } = wings[0];
    const from = wings[wings.length - 1].theta + wings[0].span / 2;
    const to = Math.PI * 2 - lounge.span / 2;
    const room = to - from;
    const n = Math.floor(room / 0.5);
    for (let i = 0; i < n; i++) {
      const a = from + ((i + 0.5) * room) / n;
      // The free arc is symmetric around the lounge, so mirror each piece.
      for (const [k, t] of [a, -a].entries()) {
        const at = (r: number, fn: () => void, turn = 0, da = 0) => b.at({ x: Math.sin(t + da) * r, z: Math.cos(t + da) * r, ry: t + turn }, fn);
        at(outer - 0.9, () => fig(b, kit, i * 3 + k, 2), 0, 0.12);
        if (i % 2 === 0) {
          at((inner + outer) / 2 + 0.4, () => hedge(b, kit, 2.4, i + k));
          at((inner + outer) / 2 - 0.9, () => {
            b.box(loft ? 'wood' : 'satin', loft ? WOOD : '#2a374b', 1.7, 0.08, 0.46, { y: 0.42 }, 0.03);
            for (const x of [-0.65, 0.65]) b.box(loft ? 'metal' : 'satin', loft ? BRASS : '#141c28', 0.07, 0.4, 0.4, { x, y: 0.2 }, 0.01);
            if (!loft) b.box('glow', '#2fd0b4', 1.5, 0.012, 0.012, { y: 0.36, z: -0.22, gain: 1.3 });
          });
        } else at(inner + 1.6, () => fig(b, kit, i * 5 + k + 1, 1.5));
      }
    }
    this.group.add(b.build(kit.mats));
  }

  setReflections(on: boolean): void {
    if (this.reflector) this.reflector.visible = on;
  }

  updateUsage(usage: T3UsageSnapshot | null | undefined): void {
    this.jars.update(usage);
  }

  tick(dt: number, time: number): void {
    this.jars.tick(dt);
    this.wave.tick(dt);
    this.growth.tick(dt);
    this.motes.rotation.y = time * 0.008;
    this.motes.position.y = Math.sin(time * 0.13) * 0.3;
    if (!this.pulses) return;
    const m = new THREE.Matrix4();
    this.pulses.tracks.forEach((t, i) => {
      const a = t.from + (time * t.speed * t.dir) / t.r;
      m.makeTranslation(Math.sin(a) * t.r, 0.02, Math.cos(a) * t.r);
      this.pulses!.mesh.setMatrixAt(i, m);
    });
    this.pulses.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.growth.dispose();
    this.reflector?.dispose();
  }
}

/** The lounge in front of the dais, in the frame of the dais. */
export function loungeFurniture(kit: Kit, jars: QuotaJars): THREE.Group {
  const loft = kit.spec.name === 'loft';
  const b = new Batch();
  if (loft) {
    b.cyl('fabric', '#e9cfa6', 1.75, 1.75, 0.02, { x: 1.55, y: 0.011, z: 9.5 }, 48);
    b.add(sector(1.5, 1.6, 0, Math.PI * 2, 48), 'fabric', '#c9694a', { x: 1.55, y: 0.024, z: 9.5 });
    b.add(sector(1.2, 1.24, 0, Math.PI * 2, 48), 'fabric', '#6d9a63', { x: 1.55, y: 0.024, z: 9.5 });
  } else {
    b.cyl('fabric', '#18212f', 1.75, 1.75, 0.02, { x: 1.55, y: 0.014, z: 9.5 }, 48);
    b.add(sector(1.72, 1.75, 0, Math.PI * 2, 64), 'glow', '#ffb765', { x: 1.55, y: 0.027, z: 9.5, gain: 1.2 });
  }
  b.at({ x: 1.77, z: 10.42, ry: Math.PI }, () => sofa(b, kit, 2.25));
  b.at({ x: 1.6, z: 9.15 }, () => {
    roundTable(b, kit, 0.5, 0.38);
    b.box('matte', loft ? '#f3e8d2' : '#53647d', 0.28, 0.025, 0.2, { x: -0.1, y: 0.395, ry: 0.4 }, 0.004);
    b.cyl('satin', loft ? '#7d9b6d' : '#2f8b86', 0.06, 0.045, 0.12, { x: 0.18, y: 0.44, z: 0.1 }, 16);
  });
  const bar = { x: -1.6, z: 10.1 };
  b.at(bar, () => espressoBar(b, kit));
  jars.group.position.set(bar.x, 0, bar.z);
  for (const [x, z] of [[0.05, 10.9], [3.3, 9.9]]) b.at({ x, z }, () => fig(b, kit, Math.round(x * 3) + 8, 1.55));
  b.at({ x: 0.9, z: 11.6, ry: 0 }, () => hedge(b, kit, 2.6, 3));
  b.at({ x: 2.95, z: 8.3 }, () => stool(b, kit, loft ? '#7d9b6d' : '#33425a'));
  if (loft) {
    // Shelf-high sign post with a pennant: a small Monument Valley flourish
    b.cyl('wood', WOOD, 0.03, 0.035, 2.4, { x: -3.05, y: 1.2, z: 9.4 }, 10);
    b.box('satin', '#cf5f3c', 0.55, 0.26, 0.012, { x: -2.76, y: 2.2, z: 9.4 });
  }
  return b.build(kit.mats).add(jars.group);
}

export function dust(kit: Kit, radius: number, n: number): THREE.Points {
  const loft = kit.spec.name === 'loft';
  const r = rng(77);
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = r() * 6.28;
    const d = Math.sqrt(r()) * radius;
    pos.set([Math.sin(a) * d, 0.4 + r() * 6, Math.cos(a) * d], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({
    map: kit.halo, color: loft ? '#fff3d6' : '#6fc9f5', size: loft ? 0.09 : 0.07, transparent: true, opacity: loft ? 0.6 : 0.42, depthWrite: false,
    blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
  }));
}

/** A mirror that lies on the floor at y = 0. The geometry is in the xy plane, with -y toward +z. */
export function polishedFloor(shape: THREE.BufferGeometry, radius: number): Reflector {
  const mirror = new Reflector(shape, { textureWidth: 1024, textureHeight: 1024, multisample: 0, clipBias: 0.002, shader: POLISHED });
  mirror.rotation.x = -Math.PI / 2;
  mirror.position.y = 0.012;
  const m = mirror.material as THREE.ShaderMaterial;
  m.transparent = true;
  m.depthWrite = false;
  m.blending = THREE.AdditiveBlending;
  m.uniforms.radius.value = radius;
  mirror.renderOrder = 1;
  return mirror;
}

/** Polished stone: a blurred mirror image that is stronger at grazing angles, added over the floor. */
const POLISHED = {
  name: 'PolishedFloor',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, radius: { value: 20 }, strength: { value: 1 } },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv4;
    varying vec3 vWorld;
    void main() {
      vUv4 = textureMatrix * vec4(position, 1.0);
      vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float radius;
    uniform float strength;
    varying vec4 vUv4;
    varying vec3 vWorld;
    void main() {
      vec2 uv = vUv4.xy / vUv4.w;
      vec3 sum = vec3(0.0);
      float total = 0.0;
      for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) {
        vec2 o = vec2(float(x), float(y));
        float w = exp(-dot(o, o) * 0.32);
        sum += min(texture2D(tDiffuse, uv + o * 0.0021).rgb, vec3(3.0)) * w;
        total += w;
      }
      vec3 view = normalize(cameraPosition - vWorld);
      float fres = 0.12 + 0.6 * pow(1.0 - max(view.y, 0.0), 2.2);
      float edge = 1.0 - smoothstep(radius * 0.55, radius, length(vWorld.xz));
      gl_FragColor = vec4(sum / total * fres * edge * strength, 1.0);
    }`,
};
