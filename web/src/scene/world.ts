import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { celebrationsOf, type CelebrationReason } from '../model/celebration';
import { escalationTags, isCalled, silentMinutes, vetoOf, type Agent, type Company, type Transition, type Wing } from '../model/company';
import { modelName, parseTs, roleName, sentence } from '../model/format';
import { isFounderDecision, type Moment } from '../model/moments';
import type { OverlayMode, ShippedItem, ThemeName } from '../types';
import { neutralCompany, setPrivacyMode as maskSigns } from './board';
import { Campus } from './campus';
import { Character, type Mode, type Reaction } from './character';
import { DaisView, type Seal, type VetoTimer } from './dais';
import { Director, type Stage } from './director';
import { Errands } from './errands';
import type { Gesture } from './founder';
import { PROP_LAYER } from './furniture';
import { MilestoneGong } from './gong';
import { Grounds, type Scenery } from './grounds';
import { atriumSpots, hubSpots, IdleLife } from './idle';
import { Kit } from './kit';
import { Labels } from './labels';
import { LaunchDay } from './launch';
import { buildLayout, HUB_RADIUS, layoutKey, OVERFLOW, polar, RING_RADIUS, TERRACE, WAIT_RADIUS, type Layout, type Spot } from './layout';
import { Packets } from './packets';
import { CompanyPlate, WingPlate } from './plates';
import { CameraRig, type Drift, type Shot } from './rig';
import { companyColor, daylight, inQuietHours, THEMES } from './themes';
import { Threads } from './threads';
import { WingView } from './wing';

export type Selection =
  | { type: 'agent'; key: string }
  | { type: 'wing'; project: string }
  | { type: 'company'; company: string }
  | { type: 'task'; task: string }
  | { type: 'gong'; task?: undefined }
  /** The espresso bar with the quota jars. */
  | { type: 'coffee'; task?: undefined }
  | { type: 'shipped'; item: ShippedItem; task?: undefined }
  | { type: 'dais' };

export interface WorldEvents {
  onPick(s: Selection | null): void;
  onHover(s: Selection | null): void;
  /** The pointer or the wheel moved the camera. */
  onTake(): void;
  /** A test strike of the gong hit the disc. */
  onGong(company: string, label: string): void;
}

export const sameTarget = (a: Selection | null, b: Selection | null) => JSON.stringify(a) === JSON.stringify(b);

/** Detail appears closer than the first number and goes away farther than the second one. */
const DETAIL = [0.66, 0.74];

/** Closer to the espresso bar than this, no label covers the jars. */
const CLOSE_UP = 8;

/** Seconds that the pointer must rest on somebody before they look up. */
const NOTICE_AFTER = 0.15;
/** Minutes without a sign of life: where doubt starts, and where the scheduler gives up on the run. */
const SILENT = [10, 45];
/** How far the envoy in the light steps toward the founder. */
const STEP_FORWARD = 0.36;
const RESULTS: Record<string, Reaction> = { 'run-ok': 'ok', 'run-failed': 'failed', capped: 'capped' };

/** Somebody who works on one more run of a role, at a fold-out desk. */
interface Extra { c: Character; seat: Spot; door: Spot; leaving: boolean; grown: number }

/** How the director films each theme: a slow orbit round the dark one, a nearly still frame for the light one. */
const CREW: Record<ThemeName, { flight: number; drift: Drift }> = {
  obsidian: { flight: 2.8, drift: { swing: 0.34, push: 0.05, period: 64 } },
  loft: { flight: 3.4, drift: { swing: 0.05, push: 0.07, period: 48 } },
};
/** Milliseconds until the shade covers the floor for a soft cut. It matches `.shade` in the styles. */
const CUT = 260;
const MINUTE = 60_000;

export class World implements Stage {
  readonly rig: CameraRig;
  readonly director = new Director(this);
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private bloom: UnrealBloomPass;
  private kits = new Map<ThemeName, Kit>();
  private kit!: Kit;
  private stage = new THREE.Group();
  private layout: Layout | null = null;
  private wings: WingView[] = [];
  private characters = new Map<string, Character>();
  /** By `<agent key>#<seat>`. They come and go with their runs. */
  private extras = new Map<string, Extra>();
  private launch: LaunchDay | null = null;
  private threads: Threads | null = null;
  private errands: Errands | null = null;
  private gong: MilestoneGong | null = null;
  private desks = new Map<string, Spot>();
  private waits = new Map<string, Spot>();
  private idle = new IdleLife();
  private companyOf = new Map<string, string>();
  private campus: Campus | null = null;
  private sun: THREE.DirectionalLight | null = null;
  private lamps: { hemi: THREE.HemisphereLight; fill: THREE.DirectionalLight; rim: THREE.DirectionalLight } | null = null;
  /** Toward the sun. Length 1. */
  private sunward = new THREE.Vector3(0, 1, 0);
  /** Null follows the clock. */
  private hour: number | null = null;
  private daylightAt = 0;
  private sunKey = '';
  private overlay: OverlayMode = 'auto';
  /** Companies that the camera is close to. Their departments replace their company card. */
  private detailed = new Set<string>();
  private dais: DaisView | null = null;
  private grounds: Scenery | null = null;
  private packets: Packets | null = null;
  private labels: Labels;
  private company: Company | null = null;
  private selection: Selection | null = null;
  private hovered: Selection | null = null;
  private hoveredAt = 0;
  private pointer = new THREE.Vector2(9, 9);
  private pointerMoved = false;
  private pointerInside = false;
  /** `plate` is set when the press started on a label instead of on the floor. */
  private down: { x: number; y: number; plate: Selection | null } | null = null;
  private ray = new THREE.Raycaster();
  private last = 0;
  private time = 0;
  private size = { w: 1, h: 1 };
  private ambient = false;
  private nextAmbient = 4;
  private slowFrames = 0;
  private quality = 2;
  private skip = false;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');
  /** What the director films, and the timer of a soft cut. */
  private filmed: Selection | null = null;
  private cut = 0;
  private shade = document.createElement('div');
  private privacy = false;

  constructor(private container: HTMLElement, labelRoot: HTMLElement, private theme: ThemeName, private events: WorldEvents) {
    const q = new URLSearchParams(location.search).get('quality');
    if (q === 'low') this.quality = 0;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.append(this.renderer.domElement);
    this.rig = new CameraRig(this.renderer.domElement);
    this.rig.camera.layers.enable(PROP_LAYER);
    this.ray.layers.enable(PROP_LAYER);
    this.rig.reduced = this.reduced.matches;
    this.reduced.addEventListener('change', () => { this.rig.reduced = this.reduced.matches; });
    this.labels = new Labels(labelRoot);
    this.labelRoot = labelRoot;
    this.shade.className = 'shade';
    labelRoot.after(this.shade);
    this.rig.onTake = () => {
      this.endCut();
      this.events.onTake();
    };

    this.renderPass = new RenderPass(this.scene, this.rig.camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.4, 0.6, 0.9);
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: this.quality ? 4 : 0 }));
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.scene.add(this.stage);
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.bindPointer();
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  private labelRoot: HTMLElement;

  // ------------------------------------------------------------------ public API
  setCompany(company: Company, transitions: Transition[], moments: Moment[] = []): void {
    // Answer the one who asked. Read the place now: the next lines send that person back to work.
    // Only the moments know the verb, and that nobody decided when yolo mode approved.
    const decision = moments.filter(isFounderDecision).pop();
    const asked = decision && [...(this.company?.agents.values() ?? [])].find((a) => a.gateTasks.some((g) => g.id === decision.taskId));
    const who = asked && this.characters.get(asked.key);
    const face = who && this.nearHub(who) ? who.group.position.clone() : null;
    // Yolo mode took the decision: the dossier gets its seal, and the founder does not move.
    for (const m of moments) if (m.kind === 'auto-approved') this.dais?.stampDossier(m.taskId, 'approved');
    this.company = company;
    this.director.setCompany(company);
    if (!this.layout || this.layout.key !== layoutKey(company)) this.rebuild();
    else this.sync(false);
    // First the folders: they take the place of the usual packet, and whoever walks does not react to the end of the run.
    const brought = this.errands!.sync(company, moments, this.reduced.matches);
    for (const t of transitions) if (!brought.has(t.task.id)) this.packets?.send(this.pointOf(t.from), this.pointOf(t.to), this.colorOf(t));
    if (decision) {
      const at = decision.kind === 'greenlit' ? this.floorOf(decision.project) ?? face : face;
      this.dais?.founder.decide(decision.kind as Gesture, at, this.reduced.matches);
    }
    this.playRuns(moments);
    this.launch?.sync(company, moments, false);
    for (const [name, reason] of celebrationsOf(company, moments)) this.campus?.celebrate(name, reason);
    if (!this.reduced.matches && moments.some((m) => m.kind === 'tick')) this.grounds?.beat();
  }

  /** For the debug console: one whole launch, or with `failed` one that comes back. */
  testLaunch(company?: string, outcome?: 'shipped' | 'failed', cargo?: number): string | null {
    return this.launch?.testLaunch(company, outcome, cargo) ?? null;
  }

  /**
   * For the debug console: send work back once. One or two tags go to the colleague, and three go to the founder.
   * The board does not change. Returns who sent it to whom.
   */
  testBounce(count: 1 | 2 | 3 = 1): string | null {
    return this.errands?.test(count) ?? null;
  }

  /**
   * For the debug console and the preview button: the monument of a company celebrates once. The board does not change.
   * Returns the company, or null when it has no monument: a workspace with one company has the founder in the middle.
   */
  testCelebrate(company?: string, reason?: CelebrationReason): string | null {
    const names = this.companyNames();
    const who = company ? names.find((n) => n.toLowerCase() === company.toLowerCase()) : names[0];
    return who && this.campus?.celebrate(who, reason) ? who : null;
  }

  // ------------------------------------------------------------------ the gong
  /** Somebody from this company walks to the gong and rings it. `onStrike` runs when the mallet hits. */
  ringGong(company: string, label: string, onStrike: () => void): void {
    if (!this.gong) return onStrike();
    this.gong.strike(company, label, () => {
      this.campus?.cheer(company);
      onStrike();
    });
  }

  /** For the debug console and the test button: one whole ceremony. The server does not hear of it. */
  testGong(company?: string, label = 'A test of the gong'): string | null {
    const names = this.companyNames();
    const who = names.find((n) => n.toLowerCase() === company?.toLowerCase()) ?? names[0];
    if (!who || !this.gong) return null;
    this.ringGong(who, label, () => this.events.onGong(who, label));
    return who;
  }

  get privacyMode(): boolean {
    return this.privacy;
  }

  /** The middle of the company deck, or of the department when there is only one deck. */
  private floorOf(project: string): THREE.Vector3 | null {
    const { campus, decks, wings } = this.layout!;
    return (campus ? decks.find((d) => d.wings.some((w) => w.name === project))?.origin : wings.find((w) => w.name === project)?.center) ?? null;
  }

  /** Steps and results show at the desk, and the person reacts to the result. */
  private playRuns(moments: Moment[]): void {
    const calm = this.reduced.matches;
    const { glow } = this.kit.spec;
    const colors: Record<Reaction, string> = { ok: glow.done, failed: glow.danger, capped: glow.cooling };
    const runs = new Map<string, Reaction | 'step'>();
    // The newest result of a person comes first, and a result says more than a step.
    for (const m of moments) if (m.agent && RESULTS[m.kind] && !runs.has(m.agent)) runs.set(m.agent, RESULTS[m.kind]);
    for (const m of moments) if (m.agent && m.kind === 'step' && !runs.has(m.agent)) runs.set(m.agent, 'step');
    for (const [key, kind] of runs) {
      const c = this.characters.get(key);
      const view = c && this.wings.find((w) => w.wing.name === c.agent.project);
      if (!c || !view) continue;
      view.pulseDesk(c.agent.role, kind === 'step' ? view.accent : colors[kind], kind, calm);
      if (kind === 'step') { c.silence = 0; continue; }
      // Whoever carries a decision to the founder is already on the way.
      if (!calm && c.agent.status !== 'gate' && c.atDesk(this.desks.get(key)!)) c.react(kind);
      if (kind === 'capped') this.idle.rest(key);
    }
  }

  setTheme(theme: ThemeName): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (this.director.active) this.rig.setDrift(CREW[theme].drift);
    if (this.company) this.rebuild();
  }

  /** Extra handoffs between snapshots. Only Demo mode asks for them. */
  setAmbient(on: boolean): void {
    this.ambient = on;
  }

  /** Pixels below the top bar that a notice covers. Labels stay clear of it. */
  headroom = 0;
  /** Holds the camera and the director, so that a picture can be taken again from the same place. */
  still = false;

  setOverlay(mode: OverlayMode): void {
    this.overlay = mode;
  }

  redrawText(): void {
    if (this.company) this.rebuild();
  }

  select(s: Selection | null): void {
    this.selection = s;
  }

  focus(s: Selection | 'overview'): void {
    this.endCut();
    const shot = this.shotOf(s);
    if (shot === 'overview') this.rig.flyOverview();
    else if (shot) this.rig.fly(shot.shot, shot.time);
  }

  /** Null when the place is not on the floor. `atDesk` shows a person at work where the desk is, also when they still walk to it. */
  private shotOf(s: Selection | 'overview', atDesk = false): { shot: Shot; time?: number } | 'overview' | null {
    if (s === 'overview') return s;
    const layout = this.layout;
    if (!layout) return null;
    if (s.type === 'dais' || s.type === 'task') {
      return { shot: { target: new THREE.Vector3(0, layout.hubY + 1.45, 0), azimuth: -0.3, polar: 1.08, distance: 16.2, span: 4.6 } };
    }
    if (s.type === 'gong') {
      if (!this.gong) return null;
      // Past the shoulder of the person who strikes, on the side away from the plants.
      return { shot: { target: this.gong.center.setY(layout.hubY + 1.05), azimuth: this.gong.place.theta + Math.PI - 0.62, polar: 1.2, distance: 9.2, span: 2.3 } };
    }
    if (s.type === 'coffee') return this.grounds && { shot: this.grounds.jars.shot, time: 1.4 };
    if (s.type === 'shipped') {
      const owner = this.ownerOf(s.item);
      return (owner && this.shotOf(owner, atDesk)) ?? this.shotOf({ type: 'wing', project: s.item.project });
    }
    if (s.type === 'company') {
      const d = layout.decks.find((x) => x.company === s.company);
      if (!d) return null;
      if (!layout.campus) return 'overview';
      // Look outward from the hub, but do not swing all the way round: the walls sink when they hide the floor.
      const swing = THREE.MathUtils.clamp(wrap(d.theta + Math.PI + 0.36), -0.95, 0.95);
      return { shot: { target: polar(d.theta, 0.6).add(d.origin), azimuth: -0.36 + swing, polar: 0.92, distance: d.radius * 3.35, span: d.radius * 0.98 }, time: 1.4 };
    }
    if (s.type === 'wing') {
      const w = layout.wings.find((x) => x.name === s.project);
      if (!w) return null;
      if (w.courtyard) {
        return { shot: { target: w.center.clone().setY(w.platform + 0.65), azimuth: this.viewAngle(w.theta), polar: 1.02, distance: 11.5, span: 3.2 } };
      }
      return { shot: { target: polar(w.theta, (w.inner + w.outer) / 2 - 0.4, 0.6).add(w.origin), azimuth: this.viewAngle(w.theta), polar: 1.0, distance: 21 + (w.outer - w.inner - 9) * 1.1, span: 6 } };
    }
    const c = this.characters.get(s.key);
    if (!c) return null;
    const desk = atDesk && c.agent.status === 'running' ? this.desks.get(s.key) : undefined;
    const at = desk?.pos ?? c.group.position;
    return { shot: { target: at.clone().setY(at.y + 1.05), azimuth: (desk?.yaw ?? c.group.rotation.y) + 0.85, polar: 1.08, distance: 8.6, span: 1.9 } };
  }

  // ------------------------------------------------------------------ director
  /** For the director: a slow flight and then a drift, or a soft cut to a still picture. */
  film(s: Selection | 'overview'): boolean {
    const shot = this.shotOf(s, true);
    if (!shot) return false;
    const { flight, drift } = CREW[this.theme];
    this.endCut();
    const go = () => {
      this.filmed = s === 'overview' ? null : s;
      if (shot === 'overview') this.rig.flyOverview(flight);
      else this.rig.fly(shot.shot, flight);
      if (this.director.active) this.rig.setDrift(drift);
    };
    if (!this.reduced.matches) go();
    else {
      this.shade.classList.add('on');
      this.cut = window.setTimeout(() => {
        this.endCut();
        go();
      }, CUT);
    }
    return true;
  }

  get filming(): boolean {
    return !!this.cut || this.rig.flying;
  }

  release(finish = false): void {
    this.filmed = null;
    if (finish) return this.rig.setDrift(null);
    this.endCut();
    this.rig.halt();
  }

  private endCut(): void {
    clearTimeout(this.cut);
    this.cut = 0;
    this.shade.classList.remove('on');
  }

  // ------------------------------------------------------------------ daylight
  /** Show the light of an hour from 0 to 24. Null follows the clock of this computer again. */
  setDaylightHour(hour: number | null): void {
    this.hour = hour !== null && Number.isFinite(hour) ? hour : null;
    this.applyDaylight();
    for (const v of this.wings) v.setQuiet(this.quietIn(v.wing), this.reduced.matches);
  }

  /** The short name for the debug console. */
  setHour(hour: number | null): void {
    this.setDaylightHour(hour);
  }

  /** The server knows its own clock. Only an hour from the debug console goes before it. */
  private quietIn(w: Wing): boolean {
    return this.hour !== null ? inQuietHours(w.project.quiet_hours, this.hour) : !!w.project.in_quiet_hours;
  }

  /** Only the lamps change. The environment map and the background stay as they are. */
  private applyDaylight(): void {
    this.daylightAt = Date.now();
    const { sun, lamps } = this;
    if (!sun || !lamps) return;
    const now = new Date();
    const light = daylight(this.kit.spec.name, this.hour ?? now.getHours() + now.getMinutes() / 60);
    sun.color.copy(light.key.color);
    sun.intensity = light.key.intensity;
    lamps.hemi.color.copy(light.hemi.sky);
    lamps.hemi.intensity = light.hemi.intensity;
    lamps.fill.color.copy(light.fill.color);
    lamps.fill.intensity = light.fill.intensity;
    lamps.rim.intensity = light.rim.intensity;
    this.sunward.copy(light.sun);
    // Aim the shadow camera again.
    this.sunKey = '';
  }

  // ------------------------------------------------------------------ postcard
  /** Neutral names on every sign, display and label of the floor, or the real ones again. */
  setPrivacyMode(on: boolean): void {
    if (on === this.privacy) return;
    this.privacy = on;
    this.maskSigns();
    for (const p of [...this.companyPlates.values(), ...this.wingPlates.values()]) p.setPrivacyMode(on);
    for (const c of this.characters.values()) {
      this.fillPill(c);
      // The same news in other words must not slide in again.
      this.pills.get(c.agent.key)?.querySelector('.pill-act')?.classList.remove('swap');
    }
    if (this.company) this.fillPlates(this.company);
  }

  private maskSigns(): void {
    maskSigns(this.privacy, this.companyNames());
  }

  private companyNames(): string[] {
    return this.company?.companies.map((g) => g.name) ?? [];
  }

  /**
   * The floor as a picture, without labels and panels. All of it happens in one task: the browser never
   * shows the neutral names or the other size. Null before the first data.
   */
  capture(w: number, h: number, hideNames: boolean): HTMLCanvasElement | null {
    if (!this.layout) return null;
    const out = document.createElement('canvas');
    [out.width, out.height] = [w, h];
    const was = this.privacy;
    const scale = this.quality > 0 ? 2 : 1;
    try {
      this.setPrivacyMode(hideNames);
      this.renderPass.camera = this.rig.portrait(w / h);
      this.setBuffers(w, h, scale);
      this.composer.render(0);
      const g = out.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(this.renderer.domElement, 0, 0, w, h);
    } finally {
      this.setPrivacyMode(was);
      this.renderPass.camera = this.rig.camera;
      this.fitBuffers();
      this.composer.render(0);
    }
    return out;
  }

  // ------------------------------------------------------------------ the keyboard round
  /** Fly to the envoy who waits with this decision and put the light there. Null ends the round and leaves the camera. */
  focusEnvoy(s: Selection | null): void {
    this.round = s;
    this.dais?.want(s?.type === 'task' ? s.task : null);
    const { layout } = this;
    if (!s || !layout) return;
    const c = this.envoy();
    // A role that runs already sends nobody. Its dossier still circles the founder.
    if (!c) return this.focus({ type: 'dais' });
    const { theta } = c.spot;
    // Over the shoulder of the founder, but do not swing all the way round.
    const swing = THREE.MathUtils.clamp(wrap(theta + Math.PI + 0.85), -1.15, 1.15);
    this.rig.fly({ target: polar(theta, 2.1, layout.hubY + 1.1), azimuth: swing, polar: 1.12, distance: 11, span: 2.9 }, 0.8);
  }
  private round: Selection | null = null;

  /** Who waits at the dais with the decision of the round. */
  private envoy(): Character | null {
    const s = this.round;
    if (s?.type === 'agent') return this.atGate(this.characters.get(s.key));
    if (s?.type !== 'task') return null;
    return this.atGate([...this.characters.values()].find((c) => c.agent.gateTasks.some((t) => t.id === s.task)));
  }
  private atGate(c: Character | undefined): Character | null {
    return c?.agent.status === 'gate' ? c : null;
  }

  /** Light the envoy of the round. That person takes one step forward, and the one before steps back. */
  private lightEnvoy(): void {
    const envoy = this.envoy();
    const lit = envoy && this.nearHub(envoy) ? envoy : null;
    const others: THREE.Object3D[] = [];
    for (const c of this.characters.values()) {
      if (c.agent.status !== 'gate' || !this.nearHub(c)) continue;
      if (c !== lit) others.push(c.group);
      const base = this.behind.get(c.spot) ?? c.spot;
      const want = c === lit ? this.ahead(base) : base;
      if (c.spot !== want) c.spot = want;
    }
    this.dais!.spotlight(lit?.group ?? null, lit ? others : []);
  }

  private ahead(base: Spot): Spot {
    let s = this.steps.get(base);
    if (!s) {
      this.steps.set(base, (s = { ...base, pos: polar(base.theta, WAIT_RADIUS - STEP_FORWARD, base.pos.y) }));
      this.behind.set(s, base);
    }
    return s;
  }
  /** From a waiting place to the one a step forward, and back. */
  private steps = new WeakMap<Spot, Spot>();
  private behind = new WeakMap<Spot, Spot>();

  holdDossier(task: string): void { this.dais?.holdDossier(task); }
  releaseDossier(task: string): void { this.dais?.releaseDossier(task); }
  stampDossier(task: string, seal: Seal): void { this.dais?.stampDossier(task, seal); }

  /** The soonest decision that yolo mode takes for this envoy. */
  private vetoTimer(c: Character, spot: Spot): VetoTimer | null {
    const { snapshot, wings } = this.company!;
    const project = wings.find((w) => w.name === c.agent.project)!.project;
    const next = c.agent.gateTasks.map((t) => vetoOf(project, t)).filter((v) => v !== null).sort((a, b) => a.at - b.at)[0];
    if (!next) return null;
    // Count on the clock of the server, because the clock of the viewer can be wrong.
    return { key: c.agent.key, spot, left: next.at - (parseTs(snapshot.ts) ?? Date.now()), total: next.windowMs, here: () => this.nearHub(c) };
  }

  /** Where a department, or the deck of its company, is in the picture: -1 is the left edge and 1 is the right one. */
  panOf(project: string): number {
    const at = this.layout && this.floorOf(project);
    if (!at) return 0;
    const { camera } = this.rig;
    const p = at.clone().applyMatrix4(camera.matrixWorldInverse);
    // Behind the camera a projection flips the sides.
    if (p.z > -camera.near) return Math.sign(p.x);
    return THREE.MathUtils.clamp(p.applyMatrix4(camera.projectionMatrix).x, -1, 1);
  }

  /** Look at a wing from the dais side, turned a little toward the overview. */
  private viewAngle(theta: number): number {
    return theta + Math.PI + 0.35;
  }

  // ------------------------------------------------------------------ building
  private kitFor(name: ThemeName): Kit {
    let k = this.kits.get(name);
    if (!k) this.kits.set(name, (k = new Kit(THEMES[name], this.renderer)));
    return k;
  }

  private rebuild(): void {
    const company = this.company!;
    const first = !this.layout;
    const old = this.characters;
    const unrung = this.gong?.handOver() ?? [];
    this.disposeStage();
    if (this.privacy) this.maskSigns();
    this.kit = this.kitFor(this.theme);
    const { spec } = this.kit;
    const loft = spec.name === 'loft';

    this.renderer.toneMapping = spec.toneMapping;
    this.renderer.toneMappingExposure = spec.exposure;
    this.scene.background = this.kit.background;
    this.scene.environment = this.kit.env;
    this.scene.environmentIntensity = spec.envIntensity;
    this.scene.fog = spec.fog ? new THREE.Fog(spec.fog.color, spec.fog.near, spec.fog.far) : null;
    this.bloom.strength = spec.bloom.strength;
    this.bloom.radius = spec.bloom.radius;
    this.bloom.threshold = spec.bloom.threshold;

    const layout = buildLayout(company, loft ? 0.12 : 0.1);
    this.layout = layout;
    this.lights();
    const colors = company.companies.map((g) => companyColor(this.theme, g.index));
    this.campus = layout.campus ? new Campus(this.kit, layout, colors) : null;
    this.grounds = this.campus ?? new Grounds(this.kit, layout);
    this.grounds.setReflections(this.quality > 0);
    this.stage.add(this.grounds.group);

    const accents = new Map<string, string>();
    const seen: Record<string, number> = {};
    this.wings = company.wings.map((w, i) => {
      const variant = (seen[w.kind] = (seen[w.kind] ?? -1) + 1);
      const view = new WingView(layout.wings[i], w, this.kit, variant);
      accents.set(w.name, view.accent);
      this.stage.add(view.group);
      return view;
    });
    this.dais = new DaisView(this.kit, layout, accents, colors);
    this.stage.add(this.dais.group, this.dais.founder.group);
    this.dais.want(this.round?.type === 'task' ? this.round.task : null);
    this.packets = new Packets(this.kit);
    this.stage.add(this.packets.group);

    this.desks.clear();
    this.waits.clear();
    this.characters = new Map();
    this.labels.clear();
    for (const w of layout.wings) for (const st of w.stations) {
      this.desks.set(st.key, st.spot);
      const agent = company.agents.get(st.key)!;
      const c = new Character(agent, st.spot, this.kit, accents.get(w.name)!);
      this.characters.set(st.key, c);
      this.stage.add(c.group);
      this.addPill(c);
    }
    this.extras.clear();
    this.launch = new LaunchDay(this.kit, {
      characters: this.characters, idle: this.idle, layout, colors,
      cheer: (name) => this.campus?.cheer(name), sparkle: () => this.quality > 0,
    });
    const seats = new Map(layout.wings.flatMap((w) => w.stations.map((s) => [s.key, s] as const)));
    this.threads = new Threads(this.kit, ({ key, seat }) => { const s = seats.get(key); return (seat ? s?.overflow[seat - 1] : s?.spot) ?? null; });
    this.errands = new Errands(this.kit, {
      characters: this.characters, stations: seats, home: (c) => this.placeFor(c.agent, [], false),
      release: (key) => { this.idle.release(key); this.launch?.leave(key); },
      daisSpot: (project) => {
        const mates = this.mates(project).length;
        return this.waitSpot(project, mates ? (mates + 1) / 2 : 0);
      },
      packet: (from, to) => this.packets!.send(this.pointOf(from), this.pointOf(to), this.kit.spec.glow.danger),
    });
    this.stage.add(this.launch.group, this.threads.group, this.errands.group);
    this.companyOf = new Map(company.wings.map((w) => [w.name, w.company]));
    this.gong = new MilestoneGong(this.kit, layout, {
      characters: this.characters, companyOf: (project) => this.companyOf.get(project), home: (c) => this.placeFor(c.agent, [], false),
      release: (key) => { this.idle.release(key); this.launch?.leave(key); },
    });
    this.stage.add(this.gong.group);
    for (const x of unrung) this.gong.strike(x.company, x.label, x.onImpact);
    const deckIdle = this.campus ? this.campus.idleSpots() : layout.decks.flatMap((d) => atriumSpots(d));
    this.idle.stage([...this.wings.flatMap((w) => w.idleSpots()), ...deckIdle, ...hubSpots(layout)], layout.campus, company.agents);
    this.detailed.clear();
    this.addPlates(company);
    this.sync(true);
    this.launch.sync(company, [], true);
    for (const [key, c] of this.characters) {
      const before = old.get(key);
      if (before) c.adopt(before);
    }
    this.rig.setFloor({
      radius: layout.radius, wings: layout.wings.length,
      discs: layout.campus ? [...layout.decks.map((d) => ({ x: d.origin.x, z: d.origin.z, r: d.radius, top: 2.8 })), { x: 0, z: TERRACE.z, r: TERRACE.r, top: 1 }] : null,
    }, first);
  }

  private lights(): void {
    const { spec } = this.kit;
    const hemi = new THREE.HemisphereLight(spec.hemi.sky, spec.hemi.ground, spec.hemi.intensity);
    const make = (o: { color: string; intensity: number; position: [number, number, number] }) => {
      const l = new THREE.DirectionalLight(o.color, o.intensity);
      l.position.set(...o.position);
      this.stage.add(l, l.target);
      return l;
    };
    const key = make(spec.key);
    this.lamps = { hemi, fill: make(spec.fill), rim: make(spec.rim) };
    this.stage.add(hemi);
    key.castShadow = true;
    const s = key.shadow;
    s.mapSize.setScalar(this.quality > 1 ? 4096 : 2048);
    s.bias = -0.0004;
    s.normalBias = 0.035;
    s.radius = spec.key.radius;
    s.intensity = spec.key.shadow;
    this.sun = key;
    this.applyDaylight();
  }

  /** Spend the shadow map on what the camera looks at: the whole campus, or one deck. */
  private aimSun(): void {
    const { layout, sun } = this;
    if (!layout || !sun) return;
    let [center, half, key] = [new THREE.Vector3(), layout.radius + (layout.campus ? 3 : 1.5), 'all'];
    if (layout.campus && this.rig.distance < 62) {
      const t = this.rig.controls.target;
      const deck = layout.decks.find((d) => Math.hypot(t.x - d.origin.x, t.z - d.origin.z) < d.radius + 1);
      if (deck) [center, half, key] = [deck.origin, deck.radius + 4, deck.company];
      else [center, half, key] = [new THREE.Vector3(0, 0, 3), 15, 'hub'];
    }
    if (key === this.sunKey) return;
    this.sunKey = key;
    const reach = Math.max(Math.hypot(...this.kit.spec.key.position), half * 2.1);
    sun.position.copy(center).addScaledVector(this.sunward, reach);
    sun.target.position.copy(center);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: Math.max(70, reach + half * 1.6 + 6) });
    sun.shadow.camera.updateProjectionMatrix();
  }

  private disposeStage(): void {
    // The kits own their materials and textures. All other ones belong to this stage.
    const shared = new Set<THREE.Material | THREE.Texture>();
    for (const k of this.kits.values()) for (const m of [...Object.values(k.mats), k.floor, k.platform, k.blob, k.halo, k.beam, k.floor.map, k.platform.map]) if (m) shared.add(m);
    this.grounds?.dispose();
    this.dais?.dispose();
    this.stage.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Points) {
        o.geometry.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (shared.has(m)) continue;
          const { map } = m as THREE.MeshBasicMaterial;
          if (map && !shared.has(map)) map.dispose();
          m.dispose();
        }
      }
      if (o instanceof THREE.InstancedMesh || o instanceof THREE.DirectionalLight) o.dispose();
    });
    this.stage.clear();
  }

  // ------------------------------------------------------------------ labels
  private addPill(c: Character, id = c.agent.key, shown = () => true): void {
    const el = document.createElement('button');
    el.className = 'pill';
    el.type = 'button';
    el.tabIndex = -1;
    el.innerHTML = '<span class="pill-top"><i class="pill-dot"></i><b></b><em></em></span><span class="pill-act"></span>';
    this.target(el, { type: 'agent', key: c.agent.key });
    this.labels.set(id, el, { anchor: () => c.anchor, visible: () => shown() && this.pillVisible(c), drop: true });
    this.fillPill(c, id, el);
  }

  /** The founder's name, a card for each company and a plate for each department. */
  private addPlates(company: Company): void {
    const { founder } = this.dais!;
    const el = document.createElement('button');
    el.className = 'founder-tag';
    el.type = 'button';
    el.tabIndex = -1;
    this.target(el, { type: 'dais' });
    this.labels.set('#founder', el, { anchor: () => founder.anchor, visible: () => !this.closeUp, priority: 3 });
    this.founderTag = el;

    this.companyPlates.clear();
    this.wingPlates.clear();
    const layout = this.layout!;
    for (const g of company.companies) {
      const to: Selection = { type: 'company', company: g.name };
      const plate = new CompanyPlate(companyColor(this.theme, g.index), neutralCompany(g.name, this.companyNames()), () => this.events.onPick(to));
      plate.setPrivacyMode(this.privacy);
      this.target(plate.el, to, false);
      // The only deck has the founder in the middle, so its card stands on the front rim, where no department is.
      const at = this.campus?.mast(g.name) ?? polar(-0.46, layout.radius - 0.6, 0.1);
      this.labels.set(`#c/${g.name}`, plate.el, { anchor: () => at, visible: () => !this.closeUp && (this.overlay === 'all' || (this.overlay === 'auto' && (!this.campus || !this.detailed.has(g.name)))), priority: 2, stem: true });
      this.companyPlates.set(g.name, plate);
    }
    for (const view of this.wings) {
      const { name, company: owner } = view.wing;
      const to: Selection = { type: 'wing', project: name };
      const plate = new WingPlate(view.accent, () => this.events.onPick(to));
      plate.setPrivacyMode(this.privacy);
      this.target(plate.el, to, false);
      this.labels.set(`#w/${name}`, plate.el, { anchor: () => view.anchor, visible: () => !this.closeUp && (this.overlay === 'all' || (this.overlay === 'auto' && this.detailed.has(owner))), priority: 1, stem: true });
      this.wingPlates.set(name, plate);
    }
  }
  private founderTag: HTMLElement | null = null;
  private companyPlates = new Map<string, CompanyPlate>();
  private wingPlates = new Map<string, WingPlate>();
  private targets = new WeakMap<Element, Selection>();

  /** What a label stands for. The pointer code reads it. A click without a pointer comes from assistive tools. */
  private target(el: HTMLElement, to: Selection, listen = true): void {
    this.targets.set(el, to);
    if (listen) el.addEventListener('click', (e) => { if (e.detail === 0) this.events.onPick(to); });
  }

  private fillPlates(company: Company): void {
    const founder = this.privacy ? 'Founder' : company.founder;
    if (this.founderTag && this.founderTag.textContent !== founder) this.founderTag.textContent = founder;
    for (const g of company.companies) this.companyPlates.get(g.name)?.update(g);
    for (const w of company.wings) this.wingPlates.get(w.name)?.update(w);
  }

  /** Decide which decks show their departments. */
  private updateDetail(): void {
    const layout = this.layout!;
    if (!layout.campus) {
      for (const d of layout.decks) this.detailed.add(d.company);
      return;
    }
    const { rig } = this;
    const { reach, aim } = rig;
    const home = rig.distance / reach;
    const shot = this.selection ?? this.filmed;
    const atHub = shot?.type === 'coffee' || Math.hypot(aim.x, aim.z) < HUB_RADIUS;
    const hubShot = !!this.round || shot?.type === 'dais' || shot?.type === 'task' || shot?.type === 'gong' || shot?.type === 'coffee';
    const target = layout.decks.find((d) => Math.hypot(aim.x - d.origin.x, aim.z - d.origin.z) < d.radius * 1.15);
    for (const d of layout.decks) {
      const limit = DETAIL[this.detailed.has(d.company) ? 1 : 0];
      // The deck in the middle of the picture gets the detail. Between two decks, each one counts by its own distance.
      const near = target ? target === d && reach < limit
        : !(atHub && hubShot) && reach < limit && rig.camera.position.distanceTo(d.origin) / home < limit;
      if (near) this.detailed.add(d.company);
      else this.detailed.delete(d.company);
    }
  }

  /** The camera stands at the espresso bar. The tags on the jars are the labels there. */
  private get closeUp(): boolean {
    return this.selection?.type === 'coffee' && this.rig.distance < CLOSE_UP;
  }

  private pillVisible(c: Character): boolean {
    if (this.closeUp) return false;
    if (c.selected) return true;
    if (this.overlay === 'clean') return false;
    const { status, project } = c.agent;
    if (status === 'idle') return !this.rig.atOverview && this.rig.camera.position.distanceTo(c.anchor) < 15;
    if (this.overlay === 'all') return true;
    if (status === 'gate' && this.campus && this.nearHub(c)) return !this.detailed.size && this.rig.reach < DETAIL[0];
    return this.wings.some((w) => w.wing.name === project && this.detailed.has(w.wing.company));
  }

  private fillPill(c: Character, id = c.agent.key, el?: HTMLElement): void {
    const a = c.agent;
    const node = el ?? this.pills.get(id);
    if (!node) return;
    this.pills.set(id, node);
    const [name, badge, act] = [node.querySelector('b')!, node.querySelector('em')!, node.querySelector<HTMLElement>('.pill-act')!];
    const text = pillText(a, this.privacy);
    node.dataset.status = a.status;
    if (name.textContent !== roleName(a.role)) name.textContent = roleName(a.role);
    const model = a.status === 'running' ? modelName(a.model) : '';
    if (badge.textContent !== model) badge.textContent = model;
    badge.hidden = !model;
    if (act.textContent !== text) {
      act.textContent = text;
      act.classList.remove('swap');
      void act.offsetWidth;
      act.classList.add('swap');
    }
    act.hidden = !text;
  }
  private pills = new Map<string, HTMLElement>();

  /** Give each agent a place that matches its state. `jump` skips the walk. */
  private sync(jump: boolean): void {
    const company = this.company!;
    this.dais!.update(company);
    this.campus?.update(company);
    this.grounds!.updateUsage(company.snapshot.t3_usage);
    this.gong!.readiness = company.milestones.items.some((m) => !m.reached && m.progress >= 0.8) ? 1 : 0;
    this.fillPlates(company);
    this.wings.forEach((v) => {
      const wing = company.wings.find((w) => w.name === v.wing.name);
      if (!wing) return;
      v.update(wing, company.agents, this.quietIn(wing));
      if (jump) v.setQuiet(this.quietIn(wing), true);
    });
    this.grounds!.setProsperity(new Map(company.companies.map((g) => [g.name, g.prosperity.tier])));
    this.grounds!.growth.setShipped(company.snapshot.shipped, !jump && !this.reduced.matches, parseTs(company.snapshot.ts) ?? Date.now());
    const waiting = [...company.agents.values()].filter((a) => a.status === 'gate');
    const timers: VetoTimer[] = [];
    for (const [key, c] of this.characters) {
      const agent = company.agents.get(key);
      if (!agent) continue;
      if (agent.status !== c.agent.status && (agent.status === 'running' || agent.status === 'gate')) c.settle();
      c.agent = agent;
      // The floor is never behind the board: work and decisions end an errand on the spot.
      if (isCalled(agent)) c.callOff();
      c.redTags = escalationTags(agent, company.wings.find((w) => w.name === agent.project)?.project.machine);
      const quiet = agent.status === 'running' && agent.run ? silentMinutes(agent.run, company.snapshot.ts) : 0;
      c.silence = silenceOf(quiet);
      this.fillPill(c);
      if (c.errands) continue;
      const [spot, mode] = this.placeFor(agent, waiting, jump);
      const timer = agent.status === 'gate' ? this.vetoTimer(c, spot) : null;
      if (timer) timers.push(timer);
      if (jump) c.place(spot, mode);
      // Whoever stands a step ahead of this place is there already.
      else if (this.behind.get(c.spot) !== spot) c.go(spot, mode);
    }
    this.dais!.setTimers(timers);
    this.seatExtras(company, jump);
    this.threads!.update(company);
    this.grounds!.rest(company.snapshot.watch?.state === 'paused', jump || this.reduced.matches);
  }

  /** One more person for each run of a role after the first one. */
  private seatExtras(company: Company, jump: boolean): void {
    const now = jump || this.reduced.matches;
    for (const view of this.wings) for (const st of view.layout.stations) {
      const agent = company.agents.get(st.key);
      for (let i = 0; agent && i < OVERFLOW; i++) {
        const run = agent.runsLive?.[i + 1] ?? null;
        const id = `${st.key}#${i + 1}`;
        let x = this.extras.get(id);
        view.deploy(st.key, i, !!run, now);
        if (!run) {
          if (!x) continue;
          x.leaving = true;
          x.c.agent = { ...x.c.agent, status: 'idle', run: null, activity: '', pendingApproval: null };
          x.c.silence = 0;
          x.c.go(x.door, 'stand');
          continue;
        }
        const waits = run.pending_approval ?? null;
        const mine: Agent = {
          ...agent, run, status: waits ? 'gate' : 'running', activity: run.activity || '', taskId: run.task_id ?? null,
          model: run.model || agent.model, provider: run.provider || agent.provider, pendingApproval: waits, gateTasks: [],
        };
        if (!x) {
          const seat = st.overflow[i];
          const out = seat.exit[seat.exit.length - 1];
          const door: Spot = { ...seat, pos: out, yaw: seat.theta, sit: false, exit: [out] };
          const entry: Extra = (x = { c: new Character(mine, seat, this.kit, view.accent, undefined, i + 1), seat, door, leaving: false, grown: now ? 1 : 0 });
          this.extras.set(id, entry);
          this.stage.add(x.c.group);
          x.c.place(now ? seat : door, now ? 'type' : 'stand');
          this.addPill(x.c, id, () => this.extras.get(id) === entry && !entry.leaving);
        }
        x.leaving = false;
        x.c.agent = mine;
        x.c.silence = silenceOf(silentMinutes(run, company.snapshot.ts));
        this.fillPill(x.c, id);
        x.c.go(x.seat, waits ? 'sit' : 'type');
      }
    }
  }

  /** People at the fold-out desks grow in at the plaza, and there they go again. */
  private tickExtras(dt: number, calm: boolean, camera: THREE.Vector3 | null): void {
    const { hovered: h, selection: s } = this;
    for (const [id, x] of this.extras) {
      const { c } = x;
      const key = c.agent.key;
      c.highlight = h?.type === 'agent' && h.key === key;
      c.selected = s?.type === 'agent' && s.key === key;
      c.notice = c.highlight ? camera : null;
      const gone = x.leaving && (calm || !c.walking);
      x.grown = THREE.MathUtils.clamp(x.grown + (gone ? -dt : dt) * (calm ? 1000 : 2.5), 0, 1);
      c.group.scale.setScalar(Math.max(0.001, x.grown));
      c.tick(dt, this.time, calm);
      if (!gone || x.grown > 0) continue;
      this.extras.delete(id);
      this.stage.remove(c.group);
      c.dispose();
    }
  }

  private placeFor(a: Agent, waiting: Agent[], jump: boolean): [Spot, Mode] {
    const desk = this.desks.get(a.key)!;
    // Spectators of a launch stay at the rail until work calls them.
    const rail = this.launch?.place(a);
    if (rail) return rail;
    if (a.status === 'idle' || a.status === 'cooling') return this.idle.place(a, this.companyOf.get(a.project) ?? '', jump);
    // Work or a decision ends the idle routine at once.
    this.idle.release(a.key);
    if (a.status === 'running') return [desk, 'type'];
    if (a.status === 'gate') {
      // Whoever needs a decision walks to the founder. On a campus that means over the bridge.
      const mates = this.mates(a.project, waiting);
      const spot = this.waitSpot(a.project, mates.indexOf(a) - (mates.length - 1) / 2, a.key);
      return [spot, 'present'];
    }
    return [desk, 'sit'];
  }

  private deckOf(project: string) {
    return this.layout!.decks.find((d) => d.wings.some((w) => w.name === project))!;
  }

  /** Who waits at the dais on the same side as this department. */
  private mates(project: string, waiting = [...this.company!.agents.values()].filter((a) => a.status === 'gate')): Agent[] {
    const deck = this.deckOf(project);
    return waiting.filter((x) => (this.layout!.campus ? deck.wings.some((w) => w.name === x.project) : x.project === project));
  }

  /** A place in the row at the dais. `offset` counts places from the middle. */
  private waitSpot(project: string, offset: number, who = project): Spot {
    const layout = this.layout!;
    const base = layout.campus ? this.deckOf(project).theta : layout.wings.find((w) => w.name === project)!.theta;
    const theta = base + offset * (layout.campus ? 0.36 : 0.3);
    const id = `${who}@${theta.toFixed(2)}`;
    let spot = this.waits.get(id);
    if (!spot) {
      const at = (r: number) => polar(theta, r, layout.hubY);
      this.waits.set(id, (spot = { pos: at(WAIT_RADIUS), yaw: theta + Math.PI, sit: false, exit: [at(RING_RADIUS)], theta, ring: layout.hubRing }));
    }
    return spot;
  }

  private nearHub(c: Character): boolean {
    return !c.walking && Math.hypot(c.group.position.x, c.group.position.z) < RING_RADIUS + 0.5;
  }

  /** Who the founder looks at: the open task first, then each waiting person in turn, then a dossier. */
  private founderGaze(): THREE.Vector3 | null {
    const company = this.company!;
    if (!company.gates.length && !company.approvals.length) return null;
    const lit = this.envoy();
    if (lit && this.nearHub(lit)) return lit.group.position;
    const waiting = [...this.characters.values()].filter((c) => c.agent.status === 'gate' && this.nearHub(c));
    const open = this.selection?.type === 'task' ? this.selection.task : this.hovered?.type === 'task' ? this.hovered.task : null;
    if (open) {
      const envoy = waiting.find((c) => c.agent.gateTasks.some((t) => t.id === open));
      return envoy?.group.position ?? this.dais!.dossier(open);
    }
    if (waiting.length) {
      const yaw = this.dais!.founder.group.rotation.y;
      waiting.sort((a, b) => a.spot.theta - b.spot.theta);
      // Start with the nearest one, and change every ten seconds.
      const beat = Math.floor(this.time / 10);
      if (beat !== this.gazeBeat || !waiting.some((c) => c.agent.key === this.gaze)) {
        const at = waiting.findIndex((c) => c.agent.key === this.gaze);
        const near = waiting.reduce((best, c, i) => (Math.abs(wrap(c.spot.theta - yaw)) < Math.abs(wrap(waiting[best].spot.theta - yaw)) ? i : best), 0);
        this.gaze = waiting[at < 0 ? near : (at + 1) % waiting.length].agent.key;
        this.gazeBeat = beat;
      }
      return waiting.find((c) => c.agent.key === this.gaze)!.group.position;
    }
    return company.gates[0] ? this.dais!.dossier(company.gates[0].task.id) : null;
  }
  private gaze = '';
  private gazeBeat = -1;

  private pointOf(who: string): THREE.Vector3 {
    const c = this.characters.get(who);
    return c ? c.group.position.clone().setY(c.group.position.y + 1.25) : new THREE.Vector3(0, this.layout!.hubY + 2.1, 0);
  }

  private colorOf(t: { project: string; to: string; toState?: string }): string {
    if (t.to === 'dais' && t.toState && !/done|cancel/.test(t.toState)) return this.kit.spec.glow.attention;
    return this.wings.find((w) => w.wing.name === t.project)?.accent ?? this.kit.spec.glow.calm;
  }

  // ------------------------------------------------------------------ pointer
  private bindPointer(): void {
    const el = this.renderer.domElement;
    const aim = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    el.addEventListener('pointermove', (e) => {
      aim(e);
      // A finger does not hover.
      this.pointerMoved = this.pointerInside = e.pointerType !== 'touch';
    });
    el.addEventListener('pointerleave', () => {
      this.pointerInside = false;
      this.setHover(null);
    });
    el.addEventListener('pointerdown', (e) => { this.down = { x: e.clientX, y: e.clientY, plate: null }; });
    el.addEventListener('pointercancel', () => { this.down = null; });
    el.addEventListener('pointerup', (e) => {
      const d = this.down;
      this.down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || e.button !== 0) return;
      aim(e);
      const to = d.plate ?? this.hit();
      this.events.onPick(to);
    });

    // Labels give their pointer to the canvas. It captures the pointer, so a drag turns the camera and a click still picks the label.
    const root = this.labelRoot;
    const under = (e: Event): Selection | null => {
      for (let n = e.target as Element | null; n && n !== root; n = n.parentElement) {
        const to = this.targets.get(n);
        if (to) return to;
      }
      return null;
    };
    root.addEventListener('pointerdown', (e) => {
      const plate = under(e);
      if (!plate) return;
      e.preventDefault();
      el.dispatchEvent(new PointerEvent('pointerdown', e));
      if (this.down) this.down.plate = plate;
    });
    root.addEventListener('wheel', (e) => {
      e.preventDefault();
      el.dispatchEvent(new WheelEvent('wheel', e));
    }, { passive: false });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch' && !this.down) this.setHover(under(e)); });
    root.addEventListener('pointerleave', () => this.setHover(null));
  }

  /** The company that finished this work, when it still has a deck. */
  private ownerOf(item: ShippedItem): Selection | null {
    const { companies } = this.company!;
    const g = companies.find((x) => x.wings.some((w) => w.name === item.project)) ?? companies.find((x) => x.name.toLowerCase() === item.company?.trim().toLowerCase());
    return g ? { type: 'company', company: g.name } : null;
  }

  private hit(): Selection | null {
    this.ray.setFromCamera(this.pointer, this.rig.camera);
    const targets: THREE.Object3D[] = [...this.characters.values(), ...[...this.extras.values()].map((x) => x.c)].map((c) => c.pick);
    for (const w of this.wings) targets.push(...w.pickables);
    if (this.dais) targets.push(...this.dais.pickables);
    if (this.campus) targets.push(...this.campus.pickables);
    if (this.gong) targets.push(...this.gong.pickables);
    if (this.grounds) targets.push(...this.grounds.jars.pickables);
    const growth = this.grounds?.growth;
    if (growth) targets.push(...growth.pickables);
    const all = this.ray.intersectObjects(targets, false);
    // Finished work counts only when nothing stands in front of it.
    const item = all[0] && growth?.itemAt(all[0]);
    if (item) return { type: 'shipped', item };
    const hits = all.filter((h) => !growth?.pickables.includes(h.object));
    // The bar is a solid thing: somebody who stands behind it does not take the click.
    if (hits[0]?.object.userData.type === 'coffee') return { type: 'coffee' };
    const rank = (s: Selection) => ['task', 'agent', 'gong', 'coffee', 'shipped', 'dais', 'wing', 'company'].indexOf(s.type);
    // The dais volume wraps the dossiers, so a more specific target wins over a nearer wrapper.
    const best = hits.map((h) => h.object.userData as Selection).sort((a, b) => rank(a) - rank(b))[0];
    return best ? { ...best } : null;
  }

  private setHover(s: Selection | null): void {
    if (sameTarget(s, this.hovered)) return;
    this.hovered = s;
    this.hoveredAt = this.time;
    this.events.onHover(s);
    this.renderer.domElement.style.cursor = s ? 'pointer' : 'grab';
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.size = { w, h };
    this.fitBuffers();
    this.rig.resize(w, h);
  }

  /** The buffers for the window. The quality sets how fine they are. */
  private fitBuffers(): void {
    const { w, h } = this.size;
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.setBuffers(w, h, Math.min(devicePixelRatio || 1, [1, 1.35, 2][this.quality]));
  }

  private setBuffers(w: number, h: number, ratio: number): void {
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
  }

  // ------------------------------------------------------------------ frame
  private frame(ms: number): void {
    // An unfocused window renders every second frame. The page often stays open all day.
    if (!document.hasFocus() && (this.skip = !this.skip)) return;
    const raw = (ms - this.last) / 1000;
    this.last = ms;
    const dt = Math.min(0.05, Math.max(0.001, raw));
    this.time += dt;
    if (!this.layout) return;
    this.govern(raw);
    const calm = this.reduced.matches;

    if (this.pointerMoved && this.pointerInside && !this.down) {
      this.pointerMoved = false;
      this.setHover(this.hit());
    }
    const { hovered: h, selection: s } = this;
    this.idle.tick(this.time, this.characters, this.companyOf, calm);
    const rested = !calm && this.time - this.hoveredAt >= NOTICE_AFTER;
    for (const [key, c] of this.characters) {
      c.highlight = h?.type === 'agent' && h.key === key;
      c.selected = s?.type === 'agent' && s.key === key;
      c.notice = rested && c.highlight ? this.rig.camera.position : null;
      c.tick(dt, this.time, calm);
    }
    this.errands!.tick(dt, calm);
    this.gong!.highlighted = h?.type === 'gong' || s?.type === 'gong';
    this.gong!.tick(dt, this.time, calm);
    this.tickExtras(dt, calm, rested ? this.rig.camera.position : null);
    this.launch!.tick(dt, this.time, calm);
    for (const w of this.wings) {
      const name = w.wing.name;
      w.highlighted = (h?.type === 'wing' && h.project === name) || (s?.type === 'wing' && s.project === name);
      w.tick(dt, this.time, this.rig.camera, (key) => this.characters.get(key)!.atDesk(this.desks.get(key)!));
    }
    const { founder } = this.dais!;
    const gaze = this.founderGaze();
    if (!founder.deciding) founder.attend(gaze);
    founder.highlight = h?.type === 'dais';
    founder.selected = s?.type === 'dais';
    founder.notice = rested && (founder.highlight || founder.selected) && !founder.deciding && !gaze ? this.rig.camera.position : null;
    founder.tick(dt, this.time, calm);
    if (this.campus) {
      this.campus.highlighted = h?.type === 'company' ? h.company : s?.type === 'company' ? s.company : null;
      this.campus.calm = calm;
      this.campus.face(this.rig.camera);
    }
    this.dais!.hovered = h?.type === 'task' ? h.task : s?.type === 'task' ? s.task : null;
    this.lightEnvoy();
    this.dais!.tick(dt, this.time, calm, this.rig.camera.position);
    this.grounds!.jars.highlight = h?.type === 'coffee' ? 'hover' : s?.type === 'coffee' ? 'open' : null;
    this.grounds!.growth.hovered = h?.type === 'shipped' ? h.item.id : null;
    this.grounds!.tick(dt, calm ? 0 : this.time);
    this.packets!.tick(dt);
    if (this.ambient && this.time > this.nextAmbient) this.ambientPacket();

    if (!this.still) this.director.tick(dt);
    this.rig.tick(this.still ? 0 : dt);
    if (Date.now() - this.daylightAt >= MINUTE) this.applyDaylight();
    this.aimSun();
    this.haze();
    this.rig.camera.updateMatrixWorld();
    this.updateDetail();
    this.threads!.aim(this.detailed, s?.type === 'task' ? s.task : null);
    this.threads!.tick(dt, this.time, calm);
    const { left, right } = this.rig.covered;
    // The company switcher takes a second row at the top. The dock takes one at the bottom.
    this.labels.tick(dt, this.rig.camera, this.size, { left: left + 8, right: this.size.w - right - 8, top: (this.campus ? 114 : 66) + this.headroom, bottom: this.size.h - 62 });
    this.composer.render(dt);
  }

  /** The fog of one deck would hide a campus, so it moves out with the camera. */
  private haze(): void {
    const { fog } = this.scene;
    const { spec } = this.kit;
    if (!(fog instanceof THREE.Fog) || !spec.fog || !this.campus) return;
    const d = this.rig.distance;
    fog.near = Math.max(spec.fog.near, d + this.layout!.radius * 0.35);
    fog.far = fog.near + (spec.fog.far - spec.fog.near) * (1 + d / 90);
  }

  private ambientPacket(): void {
    this.nextAmbient = this.time + 2.6 + Math.random() * 3.4;
    const busy = [...this.characters.values()].filter((c) => c.agent.status === 'running' && !c.walking);
    const from = busy[Math.floor(Math.random() * busy.length)];
    if (!from) return;
    const mates = [...this.characters.values()].filter((c) => c !== from && c.agent.project === from.agent.project && !c.walking);
    const mate = mates[Math.floor(Math.random() * mates.length)];
    const to = mate && Math.random() < 0.75 ? mate.agent.key : 'dais';
    this.packets!.send(this.pointOf(from.agent.key), this.pointOf(to), this.colorOf({ project: from.agent.project, to }));
  }

  /** Step the quality down when the machine cannot hold a smooth frame rate. */
  private govern(raw: number): void {
    if (this.quality === 0 || this.time < 4 || !document.hasFocus()) return;
    this.slowFrames = raw > 0.034 && raw < 0.4 ? this.slowFrames + 1 : Math.max(0, this.slowFrames - 0.5);
    if (this.slowFrames < 80) return;
    this.slowFrames = 0;
    this.quality--;
    this.grounds?.setReflections(this.quality > 0);
    this.resize();
  }

  /** For tests and for the debug console. */
  stats() {
    const { render, memory } = this.renderer.info;
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    this.composer.render(0);
    const { calls, triangles } = render;
    this.renderer.info.autoReset = true;
    return { calls, triangles, geometries: memory.geometries, textures: memory.textures, quality: this.quality };
  }
}

/** An angle in the range from -PI to PI. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** From 0 to 1, for the minutes that a run gave no sign of life. */
const silenceOf = (minutes: number) => (minutes < SILENT[0] ? 0 : THREE.MathUtils.mapLinear(Math.min(minutes, SILENT[1]), SILENT[0], SILENT[1], 0.1, 1));

/** `neutral` leaves out everything that tells what the work is about. */
function pillText(a: Agent, neutral: boolean): string {
  if (a.pendingApproval) return a.pendingApproval.kind === 'command' ? 'Needs command approval' : 'Needs permission in T3';
  if (a.status === 'running') return neutral ? 'Working' : a.activity || a.taskId || 'Working';
  if (a.status === 'gate') return a.gateTasks.length > 1 ? `${a.gateTasks.length} decisions for you` : `Needs you: ${sentence(a.gateTasks[0]?.status)}`;
  if (a.status === 'over') return 'Over budget';
  if (a.status === 'cooling') return `${a.provider ?? 'Provider'} is cooling down`;
  if (a.status === 'blocked') return `Blocked by ${(!neutral && a.tasks[0]?.blocked_on) || 'another task'}`;
  return a.tasks.length ? `${a.tasks.length} in the queue` : '';
}
