import { Soundscape } from '../audio/engine';
import { fetchSnapshot, isEmptySnapshot, LiveSource } from '../api/live';
import { DemoSource } from '../demo/demoSource';
import { allTasks, buildCompany, companyOfProject, diffTransitions, findTask, type Company, type Transition } from '../model/company';
import { compact, money, parseTs, roleName, safeLink, words } from '../model/format';
import type { CelebrationReason } from '../model/celebration';
import { MomentBus } from '../model/moments';
import { withQuota } from '../model/quota';
import { missed, type DirectorView } from '../scene/director';
import { companyColor } from '../scene/themes';
import { sameTarget, World, type Selection } from '../scene/world';
import type { DataSource, OverlayMode, Snapshot, ThemeName } from '../types';
import { openAddTask } from './actions';
import { fadeEnds, h, icon, s, s as svg, setText, toast } from './dom';
import { FeedLog } from './feed';
import { Inspector } from './inspector';
import { CelebrationBanner } from './milestones';
import { counts, OpsDrawer } from './ops';
import { Peek } from './peek';
import { openPostcard } from './postcard';
import { StatsDrawer } from './stats';
import { Triage, type Decision } from './triage';

type ModeChoice = 'auto' | 'live' | 'demo';
/** Below this width only one side panel is open at a time. Below the second one, panels are bottom sheets. */
const ONE_PANEL = 1150;
const SHEET = 700;
const EDGE = 14;
const NOTICE = 48;
const BANNER = 78;
/** Milliseconds without a look at the floor that count as away. */
const AWAY = 30 * 60_000;
const CAMERA = {
  director: 'M4 8.5h10.5v8H4zM14.5 11.5l5.5-3v8l-5.5-3M7 5.5h4.5',
  postcard: 'M4 7.5h3.5l1.5-2h6l1.5 2H20v11H4zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
};
const cameraIcon = (name: keyof typeof CAMERA) => svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: CAMERA[name] }));
const OVERLAYS: [OverlayMode, string, string][] = [
  ['auto', 'Auto', 'Companies from far, departments and people from near'],
  ['all', 'All', 'The stats of every section'],
  ['clean', 'Clean', 'Only the floor'],
];

const store = {
  get(key: string): string | null { try { return localStorage.getItem(`dais.${key}`); } catch { return null; } },
  set(key: string, value: string): void { try { localStorage.setItem(`dais.${key}`, value); } catch { /* private window */ } },
};

/** Wires the data source, the 3D world and the HUD together. */
export class App {
  /** Everything that happens on the floor. Subscribe here instead of comparing snapshots. */
  readonly moments = new MomentBus();
  private world: World | null = null;
  private source: DataSource | null = null;
  private company: Company | null = null;
  private theme: ThemeName = document.documentElement.dataset.theme === 'loft' ? 'loft' : 'obsidian';
  private readonly demoOnly =
    new URLSearchParams(location.search).has('demo') ||
    document.querySelector('meta[name="dais-demo-only"]')?.getAttribute('content') === '1';
  private readonly homeUrl = document.querySelector('meta[name="dais-home-url"]')?.getAttribute('content') || '';
  private choice: ModeChoice = this.demoOnly ? 'demo' : ((store.get('mode') as ModeChoice) || 'auto');
  private selection: Selection | null = null;
  private connected = true;
  private epoch = 0;
  private retry = 0;
  private cost: number | null = null;
  private events: { text: string; at: number; target: Selection | null }[] = [];
  private log = new FeedLog();
  private ops: OpsDrawer;
  /** What the founder asked for. A narrow window can still hide the drawer behind the inspector. */
  private opsWanted = (store.get('ops') ?? (innerWidth >= 1360 ? 'open' : 'closed')) === 'open';
  private inspector: Inspector;
  private stats: StatsDrawer;
  private peek: Peek;
  private triage: Triage;
  /** Off by default. `playGong()` is here for the debug console too. */
  readonly audio = new Soundscape(store.get('sound') === 'on', this.theme);
  private overlay: OverlayMode = OVERLAYS.find(([m]) => m === store.get('overlay'))?.[0] ?? 'auto';
  /** What `L` brings back. */
  private lastOverlay: OverlayMode = this.overlay === 'clean' ? 'auto' : this.overlay;

  // HUD nodes that change
  private ws = h('span', { class: 'workspace' });
  private running = h('b', {}, '0');
  private gates = h('b', {}, '0');
  private gatesBtn = h('button', { class: 'counter gates', type: 'button', title: 'Open your inbox (I)', onclick: () => this.pick({ type: 'dais' }) }, icon('gate', 13), this.gates, h('span', {}, 'need you'));
  private spend = h('button', { class: 'counter spend', type: 'button', title: 'Open the analytics (S)', onclick: () => this.openUsage() });
  private loopState = h('span', { class: 'loop-state' });
  private loopBtn = h('button', { class: 'icon-btn', type: 'button' });
  private tickBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Run one tick now', 'aria-label': 'Run one tick now', onclick: () => this.loop('tick') }, icon('tick'));
  private themeSeg = h('div', { class: 'seg theme-seg', role: 'group', 'aria-label': 'Theme' });
  private overlaySeg = h('div', { class: 'seg overlay-seg', role: 'group', 'aria-label': 'Overlay on the map' });
  private modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Data' });
  private notice = h('div', { class: 'notice', role: 'status', hidden: true });
  private dock = h('nav', { class: 'dock', 'aria-label': 'Camera' });
  private ticker = h('button', { class: 'ticker', type: 'button', hidden: true });
  private dockKey = '';
  private switcher = h('nav', { class: 'switcher', 'aria-label': 'Companies', hidden: true });
  private switcherKey = '';
  private soundBtn = h('button', { class: 'icon-btn sound-btn', type: 'button', onclick: () => this.toggleSound() });
  private opsBtn = h('button', { class: 'ops-btn', type: 'button', title: 'Live ops (F)', onclick: () => this.toggleOps() }, icon('ops'), h('span', {}, 'Live ops'));

  private directorBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Director mode (C)', 'aria-label': 'Director mode', 'aria-pressed': 'false', onclick: () => this.toggleDirector() }, cameraIcon('director'));
  /** What the director films, or the offer to catch up. */
  private reel = h('div', { class: 'reel', role: 'status', hidden: true });
  private offering = false;
  private banner = new CelebrationBanner(() => this.pick({ type: 'gong' }), () => this.fitHeadroom());
  /** Keys of the milestones that are reached and need no gong any more. Null before the first snapshot. */
  private seenReached: Set<string> | null = null;
  /** The last look at the floor before this one. Null when there is nothing to catch up. */
  private awaySince: number | null = Number(store.get('lastVisit')) || null;

  constructor() {
    const app = this;
    const host = {
      source: () => this.source!, company: () => this.company, select: (s: Selection | null) => this.pick(s),
      addTask: (project: string | null) => this.addTask(project), closed: () => document.body.classList.remove('stats-open'),
      log: this.log, companyColor: (name?: string) => companyColor(this.theme, this.company?.companies.find((g) => g.name === name)?.index ?? 0),
      desk: {
        hold: (task: string) => this.world?.holdDossier(task),
        stamp: (task: string, tone: 'approved' | 'rejected') => this.world?.stampDossier(task, tone),
        release: (task: string) => this.world?.releaseDossier(task),
      },
      analytics: () => this.stats.toggle(true),
      accepted: (task: string, visit: string) => this.triage.accepted(task, visit),
      get testGong() { return app.world && (app.source?.kind === 'demo' || new URLSearchParams(location.search).has('debug')) ? (company?: string) => { app.world?.testGong(company); } : null; },
      get testCelebrate() { return app.company?.campus && app.world && (app.source?.kind === 'demo' || new URLSearchParams(location.search).has('debug')) ? (company: string) => { app.testCelebrate(company); } : null; },
    };
    this.ops = new OpsDrawer({ company: host.company, selection: () => this.selection, theme: () => this.theme, log: this.log, select: (s) => this.pick(s), close: () => this.toggleOps(false) });
    this.inspector = new Inspector(host);
    this.stats = new StatsDrawer({ ...host, closed: host.closed });
    this.peek = new Peek({ company: host.company, companyColor: host.companyColor, blocked: () => this.stats.open || !!document.querySelector('dialog[open]'), neutral: () => this.world?.privacyMode ?? false });
    this.triage = new Triage({
      company: host.company, selection: () => this.selection, decide: (d) => this.decide(d), leave: () => this.world?.focusEnvoy(null),
      go: (d) => { this.pick(d?.at ?? null, { fly: false, byUser: true }); if (d) this.world?.focusEnvoy(d.at); },
    });
    this.moments.subscribe((m) => this.audio.hear(m, m.project ? this.world?.panOf(m.project) ?? 0 : 0));
  }

  start(): void {
    this.buildHud();
    try {
      this.world = new World(document.getElementById('stage')!, document.getElementById('labels')!, this.theme, {
        onPick: (s) => { this.peek.dismiss(); this.pick(s); }, 
        // The inspector already tells more about the open section than a peek can.
        onHover: (s) => this.peek.hover(sameTarget(s, this.selection) ? null : s),
        onTake: () => this.takeCamera(),
        onGong: (company, label) => this.celebrate(company, label),
      });
      this.world.director.onChange = (v) => this.paintReel(v);
      this.world.director.listen(this.moments);
      this.world.setOverlay(this.overlay);
      // The signs and wall displays are drawn on canvas, so draw them again when the typeface arrives.
      document.fonts.load("700 40px 'Archivo Variable'").then(() => this.world?.redrawText());
      if (import.meta.env.DEV || location.search.includes('debug')) (window as any).dais = this;
    } catch (err) {
      console.error(err);
      document.getElementById('stage')!.append(h('p', { class: 'no-gl' }, 'This browser cannot draw the 3D floor. Turn on WebGL 2, then reload. The panels still work.'));
    }
    this.bindKeys();
    addEventListener('resize', () => this.arrange());
    this.arrange();
    this.watchVisits();
    void this.connect();
    setInterval(() => this.paintTicker(), 5000);
  }

  // ------------------------------------------------------------------ data
  private async connect(): Promise<void> {
    const epoch = ++this.epoch;
    clearInterval(this.retry);
    if (this.choice === 'demo') return this.use(new DemoSource(), epoch);
    let snap: Snapshot | null = null;
    try {
      snap = await fetchSnapshot();
      if (!Array.isArray(snap.projects)) snap = null;
    } catch { /* no server: handled below */ }
    if (epoch !== this.epoch) return;
    if (this.choice === 'live') {
      this.showNotice(!snap ? 'offline' : isEmptySnapshot(snap) ? 'empty' : null);
      return this.use(new LiveSource(), epoch, snap);
    }
    if (snap && !isEmptySnapshot(snap)) {
      this.showNotice(null);
      return this.use(new LiveSource(), epoch, snap);
    }
    // Nothing to show yet: preview the demo company, and switch when real work appears.
    this.use(new DemoSource(), epoch);
    this.showNotice(snap ? 'preview-empty' : 'preview-offline');
    this.retry = window.setInterval(async () => {
      try {
        const s = await fetchSnapshot();
        if (epoch === this.epoch && Array.isArray(s.projects) && !isEmptySnapshot(s)) {
          toast('Your workspace has work. The floor now shows live data.');
          void this.connect();
        }
      } catch { /* still offline */ }
    }, 15_000);
  }

  private use(source: DataSource, epoch: number, first: Snapshot | null = null): void {
    this.source?.stop();
    this.source = source;
    this.company = null;
    this.moments.reset();
    this.events = [];
    this.seenReached = null;
    this.banner.hide();
    this.cost = null;
    this.log.clear();
    this.ops.reset();
    this.pick(null, { byUser: false });
    this.world?.director.setCompany(null);
    this.world?.setAmbient(source.kind === 'demo');
    document.body.dataset.mode = source.kind;
    this.paintSegs();
    if (first) this.receive(first);
    source.start((s) => { if (epoch === this.epoch) this.receive(s); }, (ok) => {
      if (epoch !== this.epoch || ok === this.connected) return;
      this.connected = ok;
      document.body.classList.toggle('offline', !ok);
      if (source.kind === 'live') this.showNotice(ok ? null : 'offline');
    });
    this.stats.reload();
    const pullCost = () => { if (epoch === this.epoch) source.series(1).then((d) => { this.cost = d.tiles.cost_today; this.tokens = d.tiles.tokens_today; this.paintBar(); }, () => {}); };
    pullCost();
    const t = setInterval(() => (epoch === this.epoch ? pullCost() : clearInterval(t)), 30_000);
  }
  private tokens: number | null = null;

  private async pullFeed(): Promise<void> {
    const { source, epoch } = this;
    try {
      const list = await source!.feed(120);
      if (epoch !== this.epoch) return;
      this.log.add(list.map((e) => ({ ...e, company: (this.company && companyOfProject(this.company, e.project)?.name) ?? e.company })));
      this.ops.refresh(true);
    } catch { /* an older server has no feed */ }
  }

  private receive(s: Snapshot): void {
    const next = buildCompany(s);
    const first = !this.company;
    const moves = this.company ? diffTransitions(this.company, next) : [];
    const moments = this.moments.detect(this.company, next);
    if (this.company) this.logEvents(this.company, next, moves);
    else this.seedEvents(next);
    this.company = next;
    this.log.receive(next);
    document.body.classList.toggle('campus', next.campus);
    if (this.source?.kind === 'live' && this.connected) this.showNotice(isEmptySnapshot(s) ? 'empty' : null);
    this.world?.setCompany(next, moves, moments);
    this.paintBar();
    this.paintDock();
    this.paintSwitcher();
    this.paintTicker();
    this.inspector.refresh();
    this.ops.refresh();
    this.peek.refresh();
    this.triage.refresh();
    this.stats.onSnapshot();
    // Last, so that each subscriber finds the floor and the panels up to date.
    this.moments.emit(moments);
    this.followMilestones(next);
    // The snapshot has the last few events. Ask once for the longer story; an older server has none.
    if (first) void this.pullFeed().then(() => this.offerCatchUp());
  }

  // ------------------------------------------------------------------ milestones
  /** Ring the gong once for each milestone that is new. What was reached before this session stays quiet. */
  private followMilestones(c: Company): void {
    const reached = c.milestones.items.filter((m) => m.reached);
    const seen = this.seenReached;
    this.seenReached = new Set([...(seen ?? []), ...reached.map((m) => m.key)]);
    // A target that the founder set can fall overnight, so it rings on the first look. The server remembers that it rang.
    const fresh = reached.filter((m) => !m.celebrated_at && (seen ? !seen.has(m.key) : m.source === 'custom'));
    if (!fresh.length) return;
    for (const m of fresh) {
      // An older server cannot store this. `seenReached` still keeps this session quiet.
      this.source?.ackMilestone?.(m.key, m.company, m.label).catch((e: Error) => console.warn('dais: the milestone was not stored', e.message));
      this.events.unshift({ text: `${m.company} reached a milestone: ${m.label}`, at: Date.now(), target: { type: 'gong' } });
    }
    this.paintTicker();
    // On the first look, one strike stands for all of them.
    if (seen) for (const m of fresh) this.ring(m.company, m.label);
    else this.ring(fresh[0].company, fresh.length === 1 ? fresh[0].label : `${fresh[0].label}, and ${fresh.length - 1} more`);
  }

  private ring(company: string, label: string): void {
    const { epoch } = this;
    // The walk to the gong takes a few seconds, and the founder can change to other data in that time.
    const name = this.company?.companies.find((g) => g.milestones.some((m) => m.company === company))?.name ?? company;
    const hit = () => { if (epoch === this.epoch) this.celebrate(name, label); };
    if (this.world) this.world.ringGong(name, label, hit);
    else hit();
  }

  /** The mallet hits the disc. */
  private celebrate(company: string, label: string): void {
    const g = this.company?.companies.find((x) => x.name === company);
    if (this.audio.enabled) this.audio.playGong(g?.wings[0] ? this.world?.panOf(g.wings[0].name) ?? 0 : 0);
    this.banner.show(company, label, companyColor(this.theme, g?.index ?? 0));
  }

  /** For the debug console too: `dais.testCelebrate('Acme', 'goal')`. Returns the company, or null without a monument. */
  testCelebrate(company?: string, reason?: CelebrationReason): string | null {
    return this.world?.testCelebrate(company, reason) ?? null;
  }

  // ------------------------------------------------------------------ selection
  /** `fly` is false when triage moves the camera; `byUser` is false when the app itself clears selection. */
  private pick(s: Selection | null, opts: { fly?: boolean; byUser?: boolean } = {}): void {
    const { fly = true, byUser = true } = opts;
    if (!this.triage.owns(s)) this.triage.end();
    if (byUser) this.takeCamera();
    this.selection = s;
    this.world?.select(s);
    this.inspector.show(s);
    this.arrange();
    if (s && fly) this.world?.focus(s);
    this.paintDock();
    this.paintSwitcher();
    this.ops.refresh();
  }

  /** The pill with the quotas leads to the jars that show them. Without a quota there is only the analytics. */
  private openUsage(): void {
    if (!withQuota(this.company?.snapshot.t3_usage).length) return this.stats.toggle();
    if (this.stats.open) this.stats.toggle(false);
    this.pick({ type: 'coffee' });
  }

  private toggleOps(on = !this.ops.open): void {
    this.opsWanted = on;
    store.set('ops', on ? 'open' : 'closed');
    if (on && this.selection && innerWidth < ONE_PANEL) this.pick(null);
    else this.arrange();
  }

  /** Decide which panels are open, and give the camera the part of the window that stays free. */
  private arrange(): void {
    const sheet = innerWidth <= SHEET;
    const right = !!this.selection;
    const left = this.opsWanted && !(right && innerWidth < ONE_PANEL);
    this.ops.toggle(left);
    this.opsBtn.setAttribute('aria-pressed', left ? 'true' : 'false');
    const width = (on: boolean, el: HTMLElement) => (on && !sheet ? el.offsetWidth + EDGE : 0);
    const [l, r] = [width(left, this.ops.el), width(right, this.inspector.el)];
    document.body.classList.toggle('inspecting', right);
    document.body.classList.toggle('ops-open', left);
    document.body.style.setProperty('--pad-l', `${l}px`);
    document.body.style.setProperty('--pad-r', `${r}px`);
    this.alignSwitcher(l, r);
    // A sheet covers the lower part of a phone. Move the jars up between the bars and the sheet.
    const sheetOverJars = sheet && this.selection?.type === 'coffee';
    const bars = this.switcher.hidden ? document.querySelector('.bar') : this.switcher;
    this.world?.rig.setInsets(l, r, sheetOverJars ? Math.max(0, this.inspector.el.offsetHeight + EDGE - (bars?.getBoundingClientRect().bottom ?? 0)) : 0);
  }

  /** The department in view, so that a new task starts in the right place. */
  private get currentProject(): string | null {
    const [c, s] = [this.company, this.selection];
    if (s?.type === 'wing') return s.project;
    if (s?.type === 'agent') return c?.agents.get(s.key)?.project ?? null;
    return c?.companies.find((g) => g.name === this.activeCompany)?.wings[0]?.name ?? null;
  }

  /** The company that the current view belongs to. */
  private get activeCompany(): string | null {
    const [c, s] = [this.company, this.selection];
    if (!c?.campus || !s || s.type === 'dais' || s.type === 'gong' || s.type === 'coffee') return null;
    if (s.type === 'company') return s.company;
    if (s.type === 'shipped') return s.item.company;
    const project = s.type === 'wing' ? s.project : s.type === 'agent' ? c.agents.get(s.key)?.project : findTask(c, s.task)?.wing.name;
    return project ? companyOfProject(c, project)?.name ?? null : null;
  }

  private view(s: 'overview' | Selection): void {
    if (s === 'overview') {
      this.pick(null);
      this.world?.focus('overview');
    } else this.pick(s);
  }

  // ------------------------------------------------------------------ director
  private toggleDirector(): void {
    const director = this.world?.director;
    if (!director || !this.company) return;
    if (director.active) { director.stop(); return; }
    this.clearStage();
    director.start();
  }

  /** The panels about one thing close, so the picture is free. Live ops stays: it is useful on a second screen. */
  private clearStage(): void {
    this.offering = false;
    if (this.stats.open) this.stats.toggle(false);
    if (this.selection) this.pick(null, { byUser: false });
  }

  private takeCamera(): void {
    if (this.world?.director.stop() === 'live') toast('You have the camera. Press C to direct again.');
  }

  /** Remember when somebody last had the floor on the screen. A second monitor that always shows it is never away. */
  private watchVisits(): void {
    const stamp = () => store.set('lastVisit', String(Date.now()));
    setInterval(() => { if (!document.hidden) stamp(); }, 60_000);
    addEventListener('pagehide', stamp);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.awaySince ??= Number(store.get('lastVisit')) || null;
        void this.pullFeed().then(() => this.offerCatchUp());
      }
      stamp();
    });
  }

  private offerCatchUp(): void {
    const { company, awaySince, world } = this;
    // The demo that stands in for an empty or silent server is not the story of the founder. Keep the question for the real data.
    if (!company || !world || !awaySince || (this.source?.kind === 'demo' && this.choice !== 'demo')) return;
    this.awaySince = null;
    if (Date.now() - awaySince < AWAY) return;
    const { count, stops } = missed(company, this.log.events, awaySince);
    if (!count || world.director.active) return;
    this.offering = true;
    this.showReel([
      h('button', { type: 'button', onclick: () => { this.clearStage(); world.director.tour(stops); } }, `Catch up on ${count} ${count === 1 ? 'update' : 'updates'}`),
      h('span', { class: 'hint' }, 'Esc to skip'),
    ], 'Dismiss', () => this.dismissOffer());
  }

  private dismissOffer(): void {
    this.offering = false;
    this.showReel(null);
  }

  private paintReel(v: DirectorView): void {
    this.directorBtn.setAttribute('aria-pressed', v.mode === 'off' ? 'false' : 'true');
    if (v.mode === 'off') this.showReel(null);
    else {
      const tour = v.mode === 'tour';
      this.showReel([tour ? h('b', {}, `${v.step} of ${v.of}`) : h('i', { class: 'rec' }), h('span', { class: 'swap' }, v.caption)], tour ? 'Skip the tour (Esc)' : 'Stop director mode (C)', () => this.world?.director.stop());
    }
  }

  private showReel(nodes: Node[] | null, closeLabel = '', close = () => {}): void {
    this.reel.hidden = !nodes;
    this.reel.replaceChildren(...(nodes ? [...nodes, h('button', { class: 'icon-btn', type: 'button', title: closeLabel, 'aria-label': closeLabel, onclick: close }, icon('close', 13))] : []));
    this.fitHeadroom();
  }

  /** The labels of the floor stay below the lines that stand under the top bar. */
  private fitHeadroom(): void {
    if (this.world) this.world.headroom = (this.notice.hidden ? 0 : NOTICE) + (this.reel.hidden ? 0 : NOTICE) + (this.banner.el.hidden ? 0 : BANNER);
  }

  private postcard(): void {
    const { world } = this;
    const box = openPostcard({ company: () => this.company, theme: () => this.theme, capture: (w, t, hide) => world?.capture(w, t, hide) ?? null });
    if (!box || !world) return;
    // The director waits, so both versions of the picture show the same view.
    world.still = true;
    box.addEventListener('close', () => { world.still = false; });
  }

  // ------------------------------------------------------------------ actions
  private async loop(action: 'pause' | 'resume' | 'tick'): Promise<void> {
    try {
      await this.source!.loop(action);
      toast(action === 'pause' ? 'Auto-loop paused. Runs in progress continue.' : action === 'resume' ? 'Auto-loop started (checks every 30s).' : 'One tick started.');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }

  /** `Enter` in a keyboard round. A permission prompt has its answer in T3, and a task has it in a guarded form. */
  private decide(d: Decision): void {
    if (d.task) return void this.inspector.decide(d.task);
    const href = safeLink(d.link);
    if (!href) return toast('This prompt has no link to T3. Open T3 Code to answer it.', 'bad');
    h('a', { href, ...(/^https?:/i.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {}) }).click();
  }

  private toggleSound(): void {
    const on = this.audio.toggle();
    store.set('sound', on ? 'on' : 'off');
    this.paintSound();
    toast(on ? 'Sound is on.' : 'Sound is off.');
  }

  private paintSound(): void {
    const on = this.audio.enabled;
    this.soundBtn.title = `${on ? 'Mute' : 'Turn on'} the sound (M)`;
    this.soundBtn.setAttribute('aria-label', 'Sound');
    this.soundBtn.setAttribute('aria-pressed', String(on));
    this.soundBtn.replaceChildren(s('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      s('path', { d: `M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z${on ? 'M15.5 9.2a4 4 0 0 1 0 5.6M18.2 6.5a7.8 7.8 0 0 1 0 11' : 'M16 9.5l5 5M21 9.5l-5 5'}` })));
  }

  private addTask(project: string | null): void {
    if (!this.company?.wings.length) return toast('Add a project first: run `dais new` in a terminal.', 'bad');
    openAddTask(this.source!, this.company, project, () => this.inspector.refresh());
  }

  private setTheme(t: ThemeName): void {
    if (t === this.theme) return;
    this.theme = t;
    store.set('theme', t);
    this.audio.setTheme(t);
    const veil = document.getElementById('veil')!;
    veil.classList.add('on');
    // The veil hides the one long frame in which the floor is rebuilt.
    setTimeout(() => {
      document.documentElement.dataset.theme = t;
      this.world?.setTheme(t);
      this.paintSegs();
      this.paintSwitcher();
      this.ops.refresh(true);
      requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove('on')));
    }, 170);
  }

  private setOverlay(m: OverlayMode): void {
    this.overlay = m;
    if (m !== 'clean') this.lastOverlay = m;
    store.set('overlay', m);
    this.world?.setOverlay(m);
    this.paintSegs();
  }

  /** The key says what changed, because the button can be far from the eye. */
  private cycleOverlay(): void {
    const [mode, label, what] = OVERLAYS[(OVERLAYS.findIndex(([m]) => m === this.overlay) + 1) % OVERLAYS.length];
    this.setOverlay(mode);
    toast(`${label}: ${what.charAt(0).toLowerCase()}${what.slice(1)}.`);
  }

  private setMode(m: 'live' | 'demo'): void {
    if (this.choice === m && this.source?.kind === m) return;
    this.choice = m;
    store.set('mode', m);
    this.showNotice(null);
    void this.connect();
  }

  // ------------------------------------------------------------------ HUD
  private buildHud(): void {
    const hud = document.getElementById('hud')!;
    const backLink = this.homeUrl
      ? h('a', { class: 'workspace', href: this.homeUrl, style: 'text-decoration:none;color:var(--accent);font-weight:600' }, '← dais.sh')
      : null;
    hud.append(
      h('header', { class: 'bar' },
        h('div', { class: 'glass group brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }), h('h1', {}, 'DAIS HQ'), backLink, this.ws, this.opsBtn),
        h('div', { class: 'glass group counters' },
          h('button', { class: 'counter run', type: 'button', title: 'Show the whole floor', onclick: () => this.view('overview') }, h('i', { class: 'dot running' }), this.running, h('span', {}, 'running')),
          this.gatesBtn, this.spend, h('span', { class: 'rule' }), this.loopState, this.loopBtn, this.tickBtn),
        h('div', { class: 'glass group tools' }, this.overlaySeg, this.themeSeg, this.modeSeg, this.soundBtn,
          h('button', { class: 'icon-btn', type: 'button', title: 'Add a task (N)', 'aria-label': 'Add a task', onclick: () => this.addTask(this.currentProject) }, icon('plus')),
          this.directorBtn,
          h('button', { class: 'icon-btn', type: 'button', title: 'Postcard (P)', 'aria-label': 'Make a postcard', onclick: () => this.postcard() }, cameraIcon('postcard')),
          h('button', { class: 'icon-btn', type: 'button', title: 'Analytics (S)', 'aria-label': 'Analytics', onclick: () => this.stats.toggle() }, icon('chart')))),
      this.switcher, this.notice, this.triage.el, this.reel, this.banner.el,
      h('div', { class: 'foot' }, this.ticker, this.dock),
      this.ops.el, this.inspector.el, this.stats.el, this.peek.el);
    fadeEnds(this.switcher);
    fadeEnds(this.dock);
    this.loopBtn.addEventListener('click', () => void this.loop(this.company?.snapshot.watch.state === 'running' ? 'pause' : 'resume'));
    this.paintSegs();
    this.paintSound();
  }

  private paintSegs(): void {
    const btn = (label: string, on: boolean, act: () => void, ic?: string) => h('button', { type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: act, title: label }, ic && icon(ic, 14), h('span', {}, label));
    this.themeSeg.replaceChildren(btn('Obsidian', this.theme === 'obsidian', () => this.setTheme('obsidian'), 'moon'), btn('Loft', this.theme === 'loft', () => this.setTheme('loft'), 'sun'));
    // A narrow bar shows only the active mode. A press on it goes to the next one.
    this.overlaySeg.replaceChildren(...OVERLAYS.map(([m, label, what]) => {
      const b = btn(label, m === this.overlay, () => (m === this.overlay ? this.cycleOverlay() : this.setOverlay(m)), 'layers');
      b.title = `${label}: ${what} (H)`;
      return b;
    }));
    this.modeSeg.hidden = this.demoOnly;
    if (!this.demoOnly) {
      const kind = this.source?.kind;
      this.modeSeg.replaceChildren(btn('Live', kind === 'live', () => this.setMode('live')), btn('Demo', kind === 'demo', () => this.setMode('demo')));
    }
  }

  private paintBar(): void {
    const c = this.company;
    if (!c) return;
    const s = c.snapshot;
    setText(this.ws, s.workspace ?? 'workspace');
    setText(this.running, String(c.running));
    this.running.parentElement?.classList.toggle('none', !c.running);
    const gates = Math.max(s.gates ?? 0, c.gates.length) + c.approvals.length;
    setText(this.gates, String(gates));
    this.gatesBtn.classList.toggle('on', gates > 0);
    document.title = gates ? `(${gates}) Dais HQ` : 'Dais HQ';

    const b = s.budget;
    const t3u = s.t3_usage?.available ? s.t3_usage : null;
    const parts: (Node | string)[] = [];
    if (t3u && t3u.totals?.today) {
      const w5 = t3u.totals.w5h;
      const td = t3u.totals.today;
      const fmtEta = (sec: number | null | undefined): string => {
        if (sec == null || sec <= 0) return '';
        const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
        return d > 0 ? `${d}d ${hr}h` : hr > 0 ? `${hr}h ${m}m` : `${Math.max(1, m)}m`;
      };
      const quotaProvs = withQuota(t3u);
      const tightestQuota = quotaProvs.slice().sort((a, z) => (a.quota!.min_remaining_pct - z.quota!.min_remaining_pct))[0] ?? null;
      const tightestBudget = [
        td.budget,
        ...t3u.providers.flatMap((p) => [p.w5h.budget, p.today.budget]),
      ].filter((x): x is NonNullable<typeof x> => !!x).sort((a, z) => z.pct - a.pct)[0] ?? null;

      if ((t3u.active_turns ?? 0) > 0) {
        parts.push(h('i', { class: 'dot running', title: `${t3u.active_turns} active T3 turn(s)` }));
      }
      if (tightestQuota?.quota) {
        for (const qp of quotaProvs.slice(0, 2)) {
          const q = qp.quota!;
          const b5 = q.buckets.find((bk) => bk.window === '5h');
          const b7 = q.buckets.find((bk) => bk.window === 'weekly' || bk.window.startsWith('weekly'));
          const p5 = b5 ? Math.max(0, Math.min(100, b5.remaining_pct)) : null;
          const p7 = b7 ? Math.max(0, Math.min(100, b7.remaining_pct)) : null;
          const short = qp.id === 'antigravity' ? 'AGY' : qp.id === 'claudeAgent' ? 'Claude' : qp.label;
          const clsOf = (st?: string) => (st === 'over' ? 'over' : st === 'near' || st === 'warn' ? 'near' : '');
          const qcls = clsOf(q.status);
          const bar = p5 !== null && p7 !== null
            ? h('span', { class: 'meter-dual' },
                h('span', { class: `meter mini quota ${clsOf(b5?.status)}` }, h('i', { style: { width: `${p5}%` } })),
                h('span', { class: `meter mini quota ${clsOf(b7?.status)}` }, h('i', { style: { width: `${p7}%` } })),
              )
            : h('span', { class: `meter mini quota ${qcls}` }, h('i', { style: { width: `${Math.round(q.min_remaining_pct)}%` } }));
          const nums = p5 !== null && p7 !== null
            ? h('span', { class: 'spend-dual' },
                h('b', { class: `spend-q ${b5?.status ?? 'ok'}` }, `${Math.round(p5)}`),
                h('em', { class: 'spend-slash' }, '/'),
                h('b', { class: `spend-q sub ${b7?.status ?? 'ok'}` }, `${Math.round(p7)}%`),
              )
            : h('b', { class: `spend-q ${q.status}` }, `${Math.round(q.min_remaining_pct)}%`);
          parts.push(
            h('span', { class: `spend-prov ${qcls}` },
              h('span', { class: 'spend-plabel' }, short),
              bar,
              nums,
            ),
          );
        }
        parts.push(
          h('span', { class: 'spend-totals' },
            '· ', compact(td.total_tokens),
            td.cost_usd !== null ? ` ${money(td.cost_usd)}` : '',
          ),
        );
      } else if (tightestBudget) {
        const pct = Math.min(100, tightestBudget.pct);
        parts.push(h('span', { class: `meter ${tightestBudget.over ? 'over' : pct >= 80 ? 'near' : ''}` }, h('i', { style: { width: `${pct}%` } })), h('b', {}, compact(td.total_tokens)), h('span', { class: 'spend-totals' }, td.cost_usd !== null ? money(td.cost_usd) : 'T3 today'));
      } else if (b) {
        const pct = Math.min(100, (b.spent / Math.max(1, b.limit)) * 100);
        parts.push(h('span', { class: `meter ${b.over ? 'over' : pct > 80 ? 'near' : ''}` }, h('i', { style: { width: `${pct}%` } })), h('b', {}, compact(td.total_tokens)), h('span', { class: 'spend-totals' }, td.cost_usd !== null ? money(td.cost_usd) : 'T3 today'));
      } else {
        parts.push(h('b', {}, compact(td.total_tokens)), h('span', { class: 'spend-totals' }, td.cost_usd !== null ? money(td.cost_usd) : 'T3 today'));
      }
      const tipLines = [
        quotaProvs.length ? 'Go to the quota jars on the espresso bar' : 'T3 Live Usage (S)',
        ...quotaProvs.map((p) => {
          const bs = p.quota!.buckets.map((bk) => `${bk.label} ${Math.round(bk.remaining_pct)}% left${bk.reset_in_s ? ` (resets ${fmtEta(bk.reset_in_s)})` : ''}`).join(' · ');
          return `${p.label} quota: ${bs}`;
        }),
        `5h window: ${compact(w5?.total_tokens ?? 0)} (${w5?.cost_usd != null ? money(w5.cost_usd) : '—'}) · ${w5?.cache_hit_pct ?? 0}% cache`,
        `Today: ${compact(td.total_tokens)} (${td.cost_usd != null ? money(td.cost_usd) : '—'}) · ${td.turns} turns`,
        ...t3u.providers.map((p) => `${p.label}: 5h ${compact(p.w5h.total_tokens)} · today ${compact(p.today.total_tokens)}${p.today.cost_usd != null ? ` (${money(p.today.cost_usd)})` : ''}`),
      ];
      this.spend.title = tipLines.join('\n');
      const worst = t3u.providers.some((p) => p.status === 'over') || td.budget?.over ? 'over'
        : t3u.providers.some((p) => p.status === 'near' || p.status === 'warn') || (td.budget && td.budget.pct >= 75) ? 'near' : '';
      this.spend.dataset.health = worst;
    } else {
      if (b) {
        const pct = Math.min(100, (b.spent / Math.max(1, b.limit)) * 100);
        const usd = /usd|\$|dollar/i.test(b.unit);
        parts.push(h('span', { class: `meter ${b.over ? 'over' : pct > 80 ? 'near' : ''}`, title: `${Math.round(pct)}% of the daily budget` }, h('i', { style: { width: `${pct}%` } })), h('b', {}, usd ? money(b.spent) : compact(b.spent)), h('span', {}, `of ${usd ? money(b.limit) : compact(b.limit)} today`));
      } else if (this.tokens !== null) parts.push(h('b', {}, compact(this.tokens)), h('span', {}, 'tokens today'));
      if (this.cost !== null && !/usd|\$/i.test(b?.unit ?? '')) parts.push(h('span', {}, money(this.cost)));
      this.spend.title = 'Open the analytics (S)';
      this.spend.dataset.health = '';
    }
    this.spend.replaceChildren(...(parts.length ? parts : [h('span', {}, 'Analytics')]));

    const st = s.watch?.state ?? 'stopped';
    setText(this.loopState, st === 'running' ? 'Loop on' : st === 'paused' ? 'Loop paused' : 'Loop off');
    this.loopState.dataset.state = st;
    this.loopState.title = s.last_tick ? `Last tick: ${s.last_tick.text}` : st === 'running' ? 'Auto-dispatching every 30s' : 'Click Play to start auto-loop';
    const isRunning = st === 'running';
    const label = isRunning ? 'Pause auto-loop' : 'Start auto-loop';
    if (this.loopBtn.title !== label) {
      this.loopBtn.title = label;
      this.loopBtn.setAttribute('aria-label', label);
      this.loopBtn.replaceChildren(icon(isRunning ? 'pause' : 'play'));
    }
  }

  private paintDock(): void {
    const c = this.company;
    if (!c) return;
    const s = this.selection;
    const wing = s?.type === 'wing' ? s.project : s?.type === 'agent' ? c.agents.get(s.key)?.project ?? null : null;
    // On a campus the dock lists the departments of one company. The switcher above picks the company.
    const active = this.activeCompany;
    const wings = c.campus ? c.companies.find((g) => g.name === active)?.wings ?? [] : c.wings;
    const totalGates = c.gates.length + c.approvals.length;
    const key = JSON.stringify([wing, s?.type, c.campus, wings.map((w) => [w.name, w.gates.length, w.project.running.length]), totalGates]);
    if (key === this.dockKey) return;
    this.dockKey = key;
    const btn = (label: string, title: string, on: boolean, act: () => void, extra: (Node | false)[] = []) => h('button', { type: 'button', title, 'aria-pressed': on ? 'true' : 'false', onclick: act }, label, ...extra);
    this.dock.replaceChildren(
      btn(c.campus ? 'Campus' : 'Overview', 'Overview (0)', !s, () => this.view('overview')),
      btn('Founder gate', 'Your inbox (I)', s?.type === 'dais' || s?.type === 'task', () => this.view({ type: 'dais' }), [totalGates > 0 && h('em', { class: 'gate' }, totalGates)]),
      ...(wings.length ? [h('span', { class: 'rule' })] : []),
      ...wings.map((w, i) => btn(w.name, c.campus ? `Shift+${i + 1}` : `${i + 1}`, wing === w.name, () => this.view({ type: 'wing', project: w.name }), [w.project.running.length > 0 && h('i', { class: 'dot running', title: `${w.project.running.length} running` })])));
    this.dock.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private paintSwitcher(): void {
    const c = this.company;
    this.switcher.hidden = !c?.campus;
    if (!c?.campus) return;
    const active = this.activeCompany;
    const key = JSON.stringify([this.theme, active, !this.selection, c.companies.map((g) => [g.name, g.running, g.gates.length])]);
    if (key === this.switcherKey) return;
    this.switcherKey = key;
    this.switcher.replaceChildren(
      h('button', { type: 'button', title: 'Campus overview (0)', 'aria-pressed': this.selection ? 'false' : 'true', onclick: () => this.view('overview') }, 'All'),
      ...c.companies.map((g, i) => h('button', { type: 'button', title: `${g.name}: ${g.kindSummary} (${i + 1})`, 'aria-pressed': active === g.name ? 'true' : 'false', style: { '--co': companyColor(this.theme, g.index) }, onclick: () => this.view({ type: 'company', company: g.name }) },
        h('i', { class: 'swatch' }), g.name, counts(g))));
    this.switcher.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.alignSwitcher();
  }

  /** Keep the company switcher centered under the top counters pill unless a side panel would overlap it. */
  private alignSwitcher(l?: number, r?: number): void {
    if (this.switcher.hidden) return;
    const padL = l ?? (parseFloat(document.body.style.getPropertyValue('--pad-l')) || 0);
    const padR = r ?? (parseFloat(document.body.style.getPropertyValue('--pad-r')) || 0);
    const w = this.switcher.offsetWidth;
    const half = w / 2;
    const cx = innerWidth / 2;
    const collides = (padL > 0 && cx - half < padL + EDGE) || (padR > 0 && cx + half > innerWidth - padR - EDGE);
    this.switcher.classList.toggle('nudged', collides);
  }

  private showNotice(kind: 'offline' | 'empty' | 'preview-empty' | 'preview-offline' | null): void {
    if (this.notice.dataset.kind === (kind ?? '')) return;
    this.notice.dataset.kind = kind ?? '';
    this.notice.hidden = !kind;
    this.fitHeadroom();
    if (!kind) return;
    const text = {
      offline: 'No connection to the Dais server. Trying again.',
      empty: 'This workspace has no tasks yet.',
      'preview-empty': 'Your workspace is empty, so this is a demo company.',
      'preview-offline': 'No Dais server here, so this is a demo company.',
    }[kind];
    const toDemo = kind === 'offline' || kind === 'empty';
    this.notice.replaceChildren(h('span', {}, text), h('button', { type: 'button', onclick: () => this.setMode(toDemo ? 'demo' : 'live') }, toDemo ? 'See the demo' : 'Go to live'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss', onclick: () => { this.notice.hidden = true; this.fitHeadroom(); } }, icon('close', 13)));
  }

  // ------------------------------------------------------------------ event ticker
  private seedEvents(c: Company): void {
    this.events = (c.snapshot.recent_runs ?? []).slice(0, 5).map((r) => ({
      text: `${roleName(r.agent)} in ${r.project ?? 'the workspace'}: ${r.summary || words(r.status)}`, at: parseTs(r.started_at) ?? Date.now(), target: r.project ? { type: 'agent' as const, key: `${r.project}/${r.agent}` } : null,
    }));
  }

  private logEvents(prev: Company, next: Company, moves: Transition[]): void {
    const now = Date.now();
    const add = (text: string, target: Selection | null) => this.events.unshift({ text, at: now, target });
    for (const m of moves) add(m.fromState ? `${m.task.id} moved to ${words(m.toState)}` : `New task in ${m.project}: ${m.task.title}`, { type: 'task', task: m.task.id });
    for (const [key, a] of next.agents) {
      const was = prev.agents.get(key);
      if (a.status === 'running' && was?.status !== 'running') {
        const t = allTasks(next.wings.find((w) => w.name === a.project)!.project).find((x) => x.id === a.taskId);
        add(`${roleName(a.role)} started ${t ? `“${t.title}”` : 'a run'}`, { type: 'agent', key });
      }
    }
    this.events.length = Math.min(this.events.length, 20);
  }

  private paintTicker(): void {
    const e = this.events[0];
    this.ticker.hidden = !e;
    if (!e || this.ticker.dataset.text === e.text) return;
    this.ticker.dataset.text = e.text;
    this.ticker.replaceChildren(h('span', { class: 'swap' }, e.text));
    this.ticker.onclick = () => { if (e.target) this.pick(e.target); };
  }

  private bindKeys(): void {
    addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable) return;
      // Shift changes the character, so read the key itself.
      const key = e.key.toLowerCase();
      const n = /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : 0;
      if (e.key === 'Escape') {
        if (this.stats.open) this.stats.toggle(false);
        else if (this.offering) this.dismissOffer();
        else if (this.world?.director.active) this.world.director.stop();
        else if (this.selection) this.pick(null);
      } else if (e.key === '0' || e.key === 'o') this.view('overview');
      else if (e.key === 'i') this.view({ type: 'dais' });
      else if (e.key === 's') this.stats.toggle();
      else if (e.key === 'n') { e.preventDefault(); this.addTask(this.currentProject); }
      else if (e.key === 't') this.setTheme(this.theme === 'loft' ? 'obsidian' : 'loft');
      else if (e.key === 'f') this.toggleOps();
      else if (e.key === 'c') this.toggleDirector();
      else if (e.key === 'p') this.postcard();
      else if (e.key === 'h') this.cycleOverlay();
      else if (key === 'j' || key === 'k') {
        // The round starts on the page itself, so that Enter does not press the button that was clicked last.
        (document.activeElement as HTMLElement | null)?.blur();
        if (this.stats.open) this.stats.toggle(false);
        this.triage.step(key === 'j' ? 1 : -1);
      }
      // A focused control keeps its own Enter. A key that is still down from the last form is not an answer.
      else if (e.key === 'Enter' && !e.repeat && this.triage.active && !this.stats.open && !t.closest('button, a, summary, [role="button"], [tabindex]')) { e.preventDefault(); this.triage.open(); }
      else if (key === 'm' && !e.repeat) this.toggleSound();
      else if (e.key === 'l') {
        const on = this.overlay === 'clean';
        this.setOverlay(on ? this.lastOverlay : 'clean');
        toast(on ? 'Labels are on.' : 'Labels are off.');
      }
      else if (e.key === '/') { e.preventDefault(); this.toggleOps(true); this.ops.search(); }
      else if (n && this.company) {
        const c = this.company;
        const wings = c.campus ? c.companies.find((g) => g.name === this.activeCompany)?.wings ?? c.wings : c.wings;
        if (c.campus && !e.shiftKey) { if (c.companies[n - 1]) this.view({ type: 'company', company: c.companies[n - 1].name }); }
        else if (wings[n - 1]) this.view({ type: 'wing', project: wings[n - 1].name });
      }
    });
  }
}
