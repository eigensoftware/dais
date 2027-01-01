import type {
  ActionResult, AddMilestoneBody, AddTaskBody, CompanyBranding, DataSource, Edge, EdgePrompt, EdgesResponse, FeedEvent, FireBody, Machine, MachineEdge, MachineResponse, MilestoneItem, MilestoneSnapshot, ProjectSnapshot,
  ProjectStatsToday, RunDetail, RunItem, RunStep, Series, Settings, ShippedItem, ShippedResponse, Snapshot, TaskItem,
} from '../types';
import { sendsBack } from '../model/company';
import { inQuietHours } from '../scene/themes';
import {
  activities, atriumCompanies, buildAtriumProjects, buildEmblemProjects, buildGoals, buildHistory, buildLargeProjects, buildProjects, buildShipped, CLIMB, emblemCompanies, gateStats, historicDetail, metricNumber, openingLinks, openingMilestones, openingRuns, SHIPPED_STEPS, spendHistory, stamp, stepsFor,
  summaries, type DemoProject,
} from './demoData';
import { DemoUsage } from './demoUsage';

/**
 * A small state machine engine for Demo mode. It follows the same rules as harness/machine.py:
 * tasks move only along edges, founder edges need their guards, and roles pick up the states
 * that dispatch to them. Nothing here reaches the network.
 */

const words = (s: string) => s.replace(/_/g, ' ');

const BANDS = ['NEEDS YOU', 'QUEUED', 'WAITING', 'ARCHIVE'];
const MAX_RUNNING = 7;
const MAX_GATES = 8;
const CLAIMS = ['claim'];
const TICK_MS = 2000;
/** An idle scheduler still ticks this often. A tick that starts a run comes at once. */
const HEARTBEAT_MS = 30_000;
/** How often a review sends work back: the first time, and when the same work already came back. */
const BOUNCE_CHANCE = [0.18, 0.5];
/** Without a limit in the machine, a review accepts the work after this many bounces. */
const MAX_BOUNCES = 3;
/** Time for the reviewer to bring the work back before the next run. */
const ERRAND_MS = 24_000;
/** Two engineers of one team can work side by side. All other roles have one run at a time. */
const SEATS: Record<string, number> = { engineer: 2 };
/** The first release goes up soon after the start. The next ones follow at this distance. */
const TRAIN = { first: 24_000, every: 150_000, run: 21_000 };
const PRIORITY = ['critical', 'high', 'medium', 'low'];

interface LiveRun {
  id: number;
  project: DemoProject;
  role: string;
  task: TaskItem;
  startedAt: number;
  endsAt: number;
  step: number;
  nextStepAt: number;
  events: RunStep[];
  transitions: RunDetail['transitions'];
}

/** A milestone that somebody typed in. The rest of `MilestoneItem` follows from the metric. */
interface CustomMilestone extends AddMilestoneBody { id: number; label: string }

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The demo day starts at midnight on the clock of the viewer. */
const midnight = () => new Date().setHours(0, 0, 0, 0);
const localDay = (ms: number) => stamp(ms - new Date(ms).getTimezoneOffset() * 60_000).slice(0, 10);

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dispatchRole(m: Machine, state: string): string | null {
  return m.edges.find((e) => e.from === state && e.by !== 'founder' && e.by !== 'system')?.by ?? null;
}

function bandOf(m: Machine, state: string): string {
  const meta = m.states[state] ?? {};
  if (meta.band) return meta.band;
  if (meta.terminal) return 'ARCHIVE';
  if (dispatchRole(m, state)) return 'QUEUED';
  return m.edges.some((e) => e.from === state && e.by === 'founder') ? 'NEEDS YOU' : 'WAITING';
}

function bandsOf(m: Machine): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const b of BANDS) {
    const states = Object.keys(m.states).filter((s) => bandOf(m, s) === b);
    if (states.length) out[b] = states;
  }
  return out;
}

function promptsFor(guards: string[]): EdgePrompt[] {
  return guards.flatMap((g): EdgePrompt[] => {
    if (g === 'typed_confirm') return [{ kind: 'typed' }];
    if (g === 'confirm' || g === 'note') return [{ kind: g }];
    if (g.startsWith('attest:')) return [{ kind: 'attest', fact: g.slice(7).split(' ')[0] }];
    if (g.startsWith('verify:')) return [{ kind: 'verify', check: g.slice(7).split(' ')[0], declared: true }];
    return [];
  });
}

export class DemoSource implements DataSource {
  readonly kind = 'demo' as const;
  private rnd = seeded(20260909);
  private projects: DemoProject[];
  private history: RunItem[];
  /** All finished work, oldest first. The board forgets old work, and this list does not. */
  private done: ShippedItem[];
  private live: LiveRun[] = [];
  private branding: Record<string, CompanyBranding> = {};
  private links = openingLinks.map((l): [string, string, string] => [...l]);
  private usage: DemoUsage;
  private lastTick: { at: number; text: string };
  private paused = false;
  private metricsAt = stamp(Date.now() - 12 * 60_000);
  private nextRunId = 1900;
  private nextTask = 300;
  private nextEvent = 5000;
  /** Newest first. */
  private log: FeedEvent[] = [];
  private details = new Map<number, RunDetail>();
  private nextTrain: number;
  private version = 9;
  private timer = 0;
  private born = Date.now();
  private milestones: CustomMilestone[] = [];
  private nextMilestone = 1;
  /** When the gong rang, by the key of the milestone. */
  private rung = new Map<string, { company: string; label: string; at: number }>();
  private emit: (s: Snapshot) => void = () => {};

  constructor() {
    const now = Date.now();
    const fixture = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('demo') : null;
    const atriums = fixture === 'atriums';
    const emblems = fixture === 'emblems';
    const large = atriums || fixture === 'large';
    this.projects = emblems ? buildEmblemProjects(now) : atriums ? buildAtriumProjects(now) : large ? buildLargeProjects(now) : buildProjects(now);
    if (atriums || emblems) this.branding = Object.fromEntries((emblems ? emblemCompanies : atriumCompanies).flatMap(({ name, look }) => (look ? [[name.toLowerCase().replace(/ /g, '-'), look]] : [])));
    this.history = buildHistory(this.projects, now, this.rnd);
    this.done = buildShipped(this.projects, now);
    this.usage = new DemoUsage(now);
    openingRuns.forEach((o, i) => {
      const project = this.projects.find((p) => p.name === o.project);
      const task = project?.tasks.find((t) => t.id === o.task);
      if (!project || !task) return;
      const startedAt = now - o.startedMin * 60_000;
      this.live.push({
        id: this.nextRunId++, project, role: o.role, task, startedAt, transitions: [],
        endsAt: now + 18_000 + i * 9000, step: i + 9, nextStepAt: now + 3000 + i * 900, events: stepsFor(o.role, task.title, startedAt, now - 20_000 - i * 7000, i),
      });
    });
    if (large) {
      const gmProj = this.projects.find((p) => p.kind === 'gm');
      const gmTask = gmProj?.tasks[0];
      if (gmProj && gmTask) {
        const startedAt = now - 6 * 60_000;
        this.live.push({
          id: this.nextRunId++, project: gmProj, role: 'gm', task: gmTask, startedAt, transitions: [],
          endsAt: now + 45_000, step: 3, nextStepAt: now + 4000, events: stepsFor('gm', gmTask.title, startedAt, now - 15_000, 1),
        });
      }
    }
    // QA sent one piece of work back before the demo starts. Its fix waits in the queue.
    for (const p of this.projects) for (const t of p.tasks) if (t.status === 'blocked') this.countFire(t, 'fail');
    this.nextTrain = now + TRAIN.first;
    this.openMilestones(now);
    this.log = this.openingLog();
    this.lastTick = { at: now - 12_000, text: this.idleText() };
  }

  start(onSnapshot: (s: Snapshot) => void, onStatus: (ok: boolean) => void): void {
    this.emit = onSnapshot;
    onStatus(true);
    onSnapshot(this.snapshot());
    this.timer = window.setInterval(() => {
      this.step();
      this.emit(this.snapshot());
    }, TICK_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.emit = () => {};
  }

  /** The feed starts with the real steps of the open runs and of the last finished ones. */
  private openingLog(): FeedEvent[] {
    const out: FeedEvent[] = [];
    const add = (p: DemoProject, agent: string, run_id: number, task_id: string | null, steps: RunStep[]) => {
      for (const e of steps) out.push({ ts: e.ts, kind: e.kind as FeedEvent['kind'], project: p.name, company: p.company, agent, run_id, task_id, message: e.message });
    };
    for (const r of this.live) add(r.project, r.role, r.id, r.task.id, r.events);
    for (const r of this.history.slice(0, 5)) {
      const p = this.projects.find((x) => x.name === r.project)!;
      add(p, r.agent, r.id!, r.task_id ?? null, historicDetail(r, p).events);
    }
    out.sort((a, b) => a.ts.localeCompare(b.ts)).forEach((e) => { e.id = this.nextEvent++; });
    return out.reverse();
  }

  private record(p: DemoProject, agent: string, kind: FeedEvent['kind'], message: string, now: number, task: TaskItem | null, run: LiveRun | null = null, move: Partial<FeedEvent> = {}): void {
    const e: FeedEvent = { id: this.nextEvent++, ts: stamp(now), kind, project: p.name, company: p.company, agent, run_id: run?.id ?? null, task_id: task?.id ?? null, message, ...move };
    this.log.unshift(e);
    this.log.length = Math.min(this.log.length, 240);
    run?.events.push({ id: e.id, ts: e.ts, kind, message });
  }

  /** Move a task along an edge, write it to the log and run the effects of the edge, as `dais fire` does. */
  private transition(p: DemoProject, task: TaskItem, e: MachineEdge, actor: string, now: number, run: LiveRun | null = null): void {
    const from = task.status;
    const fires = sendsBack(e) ? this.countFire(task, e.verb) : 0;
    const limit = !!e.bounce && fires > e.bounce.after;
    const to = limit ? e.bounce!.to : e.to;
    this.move(task, to, now);
    // The same rule as the server: each good end counts.
    if (to !== 'cancelled' && p.machine.states[to]?.terminal) this.done = [...this.done, { id: task.id, project: p.name, company: p.company, title: task.title, status: to, shipped_at: stamp(now) }];
    const move = { verb: e.verb, from_state: from, to_state: to, actor };
    run?.transitions.push({ ts: stamp(now), task_id: task.id, ...move });
    this.record(p, actor, run ? 'fire' : 'transition', `${words(e.verb)}: ${words(from)} → ${words(to)}`, now, task, run, move);
    // At the bounce limit the founder decides, so the edge has no effects.
    if (!limit) this.applyEffects(p, task, e, now);
  }

  private applyEffects(p: DemoProject, task: TaskItem, e: MachineEdge, now: number): void {
    const { spawn, then } = e.effect ?? {};
    if (spawn) {
      const title = spawn.template === 'fix' ? `[fix] ${task.title.replace(/^\[fix\] /, '')}` : task.title;
      const child = this.create(p, title, spawn.initial, task.priority, now);
      this.links.push([task.id, child.id, spawn.rel === 'blocks_parent' ? 'blocks_parent' : 'spawned_from']);
    }
    // A release closes the tasks that it encompasses: `encompassed:approved->done`.
    const [, childFrom, childTo] = /^encompassed:(\w+)->(\w+)$/.exec(then ?? '') ?? [];
    const close = childFrom && p.machine.edges.find((x) => x.from === childFrom && x.to === childTo && x.by === 'system');
    if (close) for (const kid of this.children(task.id, 'encompasses')) if (kid.t.status === childFrom) this.transition(kid.p, kid.t, close, 'system', now);
  }

  /** The tasks at the other end of the links of one kind. */
  private children(parent: string, rel: string): { p: DemoProject; t: TaskItem }[] {
    const ids = this.links.filter(([from, , r]) => from === parent && r === rel).map(([, id]) => id);
    return this.projects.flatMap((p) => p.tasks.filter((t) => ids.includes(t.id)).map((t) => ({ p, t })));
  }

  /** Count a verb that sends work back. A task and all of its fixes share one count. */
  private countFire(task: TaskItem, verb: string): number {
    const root = this.rootOf(task);
    const by = this.fires.get(root) ?? new Map<string, number>();
    const n = (by.get(verb) ?? 0) + 1;
    this.fires.set(root, by.set(verb, n));
    return n;
  }
  /** By the first task of a chain of fixes, and then by verb. */
  private fires = new Map<string, Map<string, number>>();

  private rootOf(task: TaskItem): string {
    let root = task.id;
    for (let up: string | undefined = root; up; up = this.links.find(([, id, rel]) => id === up && rel === 'blocks_parent')?.[0]) root = up;
    return root;
  }

  /** The same number as `bounces` from the server. Closed work has none. */
  private bouncesOf(p: DemoProject, task: TaskItem): number {
    if (p.machine.states[task.status]?.terminal) return 0;
    return [...(this.fires.get(this.rootOf(task))?.values() ?? [])].reduce((a, b) => a + b, 0);
  }

  private beat(now: number, text: string): void {
    this.lastTick = { at: now, text };
  }

  private idleText(): string {
    return this.live.length >= MAX_RUNNING ? `All ${MAX_RUNNING} parallel runs are in use` : 'Nothing is ready to start';
  }

  // ------------------------------------------------------------------ simulation
  private step(): void {
    const now = Date.now();
    for (const r of [...this.live]) {
      if (now >= r.nextStepAt) {
        r.step++;
        const acts = activities[r.role] ?? ['Working'];
        this.record(r.project, r.role, 'activity', acts[r.step % acts.length], now, r.task, r);
        r.nextStepAt = now + 3500 + this.rnd() * 4500;
      }
      if (now >= r.endsAt) this.finish(r, now);
    }
    this.climb(now);
    if (this.paused) return;
    if (now >= this.nextTrain) this.releaseTrain(now);
    this.dispatch(now);
    if (now - this.lastTick.at >= HEARTBEAT_MS) this.beat(now, this.idleText());
  }

  private move(task: TaskItem, to: string, now = Date.now()): void {
    task.status = to;
    task.updated_at = task.state_entered_at = stamp(now);
    task.assignee = null;
  }

  private finish(r: LiveRun, now: number): void {
    this.live = this.live.filter((x) => x !== r);
    const m = r.project.machine;
    const options = m.edges.filter((e) => e.from === r.task.status && e.by === r.role);
    const gates = this.gateCount();
    // Prefer the first (forward) edge. Hold back new gates when the founder already has enough.
    const allowed = options.filter((e) => bandOf(m, e.to) !== 'NEEDS YOU' || gates < MAX_GATES);
    // A review sends work back only by chance. A full inbox of the founder is no reason for it.
    const back = allowed.find(sendsBack);
    const onward = allowed.filter((e) => e !== back);
    const before = this.bouncesOf(r.project, r.task);
    // At its limit, the work goes to the founder, and one such case per department is enough. This gate may pass
    // `MAX_GATES`: the inbox is often full, and then nobody would ever see an escalation.
    const limit = !!back?.bounce && before >= back.bounce.after;
    const enough = limit ? r.project.tasks.some((t) => t.status === back.bounce!.to) : before >= MAX_BOUNCES;
    const edge = back && !enough && this.rnd() < BOUNCE_CHANCE[before ? 1 : 0] ? back : onward.length > 1 && this.rnd() < 0.16 ? onward[1] : onward[0];
    if (edge) this.transition(r.project, r.task, edge, r.role, now, r);
    if (edge && edge === back) this.away.set(`${r.project.name}/${r.role}`, now + ERRAND_MS);
    const tokens = Math.round((50 + this.rnd() * 190) * 1000);
    const cfg = r.project.roles[r.role];
    this.record(r.project, r.role, 'end', summaries[r.role], now, r.task, r);
    const run: RunItem = {
      id: r.id, started_at: stamp(r.startedAt), agent: r.role, status: 'succeeded', summary: summaries[r.role],
      dur_min: Math.max(1, Math.round((now - r.startedAt) / 60_000)), project: r.project.name, model: cfg.model, provider: cfg.provider,
      task_id: r.task.id, task_ids: [r.task.id], input_tokens: tokens, cost_usd: cfg.provider === 'claudeAgent' ? tokens * 4.2e-6 : null,
    };
    this.history.unshift(run);
    this.usage.spend(cfg.provider);
    this.details.set(r.id, { run, events: r.events, tasks: [{ task_id: r.task.id, verb: edge?.verb ?? null }], transitions: r.transitions });
    this.unblock(now);
  }

  private unblock(now: number): void {
    for (const p of this.projects) {
      for (const t of p.tasks) {
        if (!t.blocked_on) continue;
        const dep = p.tasks.find((x) => x.id === t.blocked_on);
        const open = !!dep && !['done', 'cancelled'].includes(dep.status);
        t.blocked = open;
        t.blocked_status = open ? dep!.status : null;
        if (!open) t.blocked_on = null;
      }
      // A task in a blocked state goes on when its fixes land. Releases are rare here, so an approved fix is enough.
      for (const t of p.tasks) {
        const edge = p.machine.edges.find((e) => e.from === t.status && e.by === 'system' && e.guards?.includes('unblocked'));
        const blockers = edge ? this.children(t.id, 'blocks_parent') : [];
        if (edge && blockers.length && blockers.every((b) => ['approved', 'done', 'cancelled'].includes(b.t.status))) this.transition(p, t, edge, 'system', now);
      }
    }
  }

  /**
   * The founder greenlights a release of the team with the most approved work, and an engineer ships it. The release
   * that waits in the inbox stays there: that decision belongs to the visitor.
   */
  private releaseTrain(now: number): void {
    if (this.live.length >= MAX_RUNNING) return;
    const packed = new Set(this.links.filter(([, , rel]) => rel === 'encompasses').map(([, id]) => id));
    const ready = this.projects.filter((p) => p.machine.states.releasing && !p.tasks.some((t) => t.status === 'releasing') && this.seatsOf(p, 'engineer') > 0)
      .map((p) => ({ p, kids: p.tasks.filter((t) => t.status === 'approved' && !packed.has(t.id)) }))
      .sort((a, b) => b.kids.length - a.kids.length)[0];
    if (!ready) return;
    this.nextTrain = now + TRAIN.every;
    const { p, kids } = ready;
    const t = this.create(p, `Release 1.${this.version++}: ${kids[0]?.title ?? 'maintenance and small fixes'}`, 'release_review', 'high', now);
    for (const k of kids) this.links.push([t.id, k.id, 'encompasses']);
    this.transition(p, t, p.machine.edges.find((e) => e.from === t.status && e.verb === 'greenlight')!, 'founder', now);
    this.startRun(p, t, 'engineer', now, TRAIN.run);
  }

  /** Who brings work back now, and until when. */
  private away = new Map<string, number>();

  /** Free seats of a role. */
  private seatsOf(p: DemoProject, role: string): number {
    if ((this.away.get(`${p.name}/${role}`) ?? 0) > Date.now()) return 0;
    return (SEATS[role] ?? 1) - this.live.filter((r) => r.project === p && r.role === role).length;
  }

  private dispatch(now: number): void {
    if (this.live.length >= MAX_RUNNING) return;
    const ready: { p: DemoProject; t: TaskItem; role: string; score: number }[] = [];
    for (const p of this.projects) {
      if (inQuietHours(p.quiet_hours, new Date().getHours())) continue;
      const busy = this.live.filter((r) => r.project === p);
      for (const t of p.tasks) {
        const role = dispatchRole(p.machine, t.status);
        if (!role || t.blocked || t.status === 'approved' || busy.some((r) => r.task === t) || this.seatsOf(p, role) <= 0) continue;
        ready.push({ p, t, role, score: busy.length * 3 + PRIORITY.indexOf(t.priority) + this.rnd() * 2 });
      }
    }
    if (ready.length < 4) this.seedWork(now);
    const pick = ready.sort((a, b) => a.score - b.score)[0];
    if (!pick) return;
    this.startRun(pick.p, pick.t, pick.role, now, 26_000 + this.rnd() * 34_000);
  }

  private startRun(p: DemoProject, t: TaskItem, role: string, now: number, ms: number): void {
    t.assignee = role;
    const run: LiveRun = {
      id: this.nextRunId++, project: p, role, task: t, startedAt: now, events: [], transitions: [],
      endsAt: now + ms, step: Math.floor(this.rnd() * 3), nextStepAt: now + 3000,
    };
    this.live.push(run);
    this.beat(now, `dispatched ${p.name}/${role} (run #${run.id}, task ${t.id})`);
    this.record(p, role, 'start', `Picked up “${t.title}”`, now, t, run);
    // Claiming a queued task moves it to its working state, as `claim` does in the real engine.
    const claim = p.machine.edges.find((e) => e.from === t.status && CLAIMS.includes(e.verb));
    if (claim) { this.transition(p, t, claim, role, now, run); t.assignee = role; }
  }

  private seedWork(now: number): void {
    const p = [...this.projects].sort((a, b) => this.openCount(a) - this.openCount(b))[0];
    const item = p.backlog.shift();
    if (!item) return;
    p.backlog.push(item);
    this.create(p, item.title, item.status, item.priority, now);
    const old = p.tasks.filter((t) => ['done', 'cancelled'].includes(t.status));
    if (old.length > 12) {
      p.tasks.splice(p.tasks.indexOf(old[0]), 1);
      this.links = this.links.filter(([a, b]) => a !== old[0].id && b !== old[0].id);
    }
  }

  private openCount(p: DemoProject): number {
    return p.tasks.filter((t) => !p.machine.states[t.status]?.terminal).length;
  }

  private create(p: DemoProject, title: string, status: string, priority: string, now = Date.now(), notes: string | null = null): TaskItem {
    const t: TaskItem = {
      id: `${p.name}-${this.nextTask++}`, title, status, priority, notes, assignee: null, pr_url: null,
      updated_at: stamp(now), state_entered_at: stamp(now), blocked: false,
    };
    p.tasks.push(t);
    return t;
  }

  private gateCount(): number {
    return this.projects.reduce((n, p) => n + p.tasks.filter((t) => bandOf(p.machine, t.status) === 'NEEDS YOU').length, 0);
  }

  // ------------------------------------------------------------------ the read API
  private todayTokens(): { tokens: number; cost: number; runs: number } {
    const from = stamp(midnight());
    const runs = this.history.filter((r) => r.started_at >= from);
    return {
      tokens: runs.reduce((n, r) => n + (r.input_tokens ?? 0), 0),
      cost: runs.reduce((n, r) => n + (r.cost_usd ?? 0), 0),
      runs: runs.length + this.live.length,
    };
  }

  /** The same rules as the server: open runs count as runs, but they have no tokens and no result yet. */
  private statsToday(p: DemoProject): ProjectStatsToday {
    const from = stamp(midnight());
    const runs = this.history.filter((r) => r.project === p.name && r.started_at >= from);
    const costs = runs.map((r) => r.cost_usd).filter((c) => c != null);
    return {
      runs: runs.length + this.live.filter((r) => r.project === p).length,
      tokens: runs.reduce((n, r) => n + (r.input_tokens ?? 0), 0),
      cost_usd: costs.length ? costs.reduce((n, c) => n + c, 0) : null,
      succeeded: runs.filter((r) => r.status === 'succeeded').length,
      failed: runs.filter((r) => r.status !== 'succeeded').length,
    };
  }

  /** Why a department has no run now. */
  private idleReason(p: DemoProject): string {
    if (this.paused) return 'The loop is paused';
    if (this.live.length >= MAX_RUNNING) return `All ${MAX_RUNNING} parallel runs are in use`;
    return this.openCount(p) ? 'The next task waits for its turn' : 'Nothing to do';
  }

  snapshot(): Snapshot {
    const now = Date.now();
    const spent = this.todayTokens().tokens;
    const tick = (text: string) => ({ ts: stamp(this.lastTick.at), text, age_min: Math.floor((now - this.lastTick.at) / 60_000) });
    const projects = this.projects.map((p): ProjectSnapshot => {
      const by: Record<string, TaskItem[]> = {};
      for (const t of p.tasks) (by[t.status] ??= []).push({ ...t, bounces: this.bouncesOf(p, t) });
      return {
        name: p.name, company: p.company, kind: p.kind, stage_goal: p.stage_goal, machine_name: p.machine.name!, roles: p.roles,
        running: this.live.filter((r) => r.project === p).map((r) => {
          return {
            agent: r.role, since: stamp(r.startedAt), run_id: r.id, task_id: r.task.id, model: p.roles[r.role].model,
            provider: p.roles[r.role].provider, thread_id: null, thread_link: null,
            activity: [...r.events].reverse().find((e) => e.kind === 'activity')?.message ?? 'Reading the brief', heartbeat_at: stamp(now), events: r.events.slice(-14),
          };
        }),
        tasks_by_status: by, bands: bandsOf(p.machine), machine: p.machine,
        recent_runs: this.history.filter((r) => r.project === p.name).slice(0, 12),
        last_tick: this.live.some((r) => r.project === p) ? null : tick(this.idleReason(p)), pending_learnings: p.name === 'sundial-app' ? 2 : 0,
        yolo: null, metrics: { updated_at: this.metricsAt, items: p.metrics }, stats_today: this.statsToday(p),
        shipped_total: this.done.filter((x) => x.project === p.name).length,
        quiet_hours: p.quiet_hours ?? null, in_quiet_hours: inQuietHours(p.quiet_hours, new Date().getHours()),
      };
    });
    return {
      ts: stamp(now), workspace: 'demo-portfolio', founder: { name: 'You' }, recent_feed: this.log.slice(0, 30), mode: 'demo', t3_connected: true, projects,
      recent_runs: this.history.slice(0, 30), links: this.links.map((l): [string, string, string] => [...l]), gates: this.gateCount(), cooling: [],
      budget: { limit: 14_000_000, unit: 'tokens', spent, over: false },
      t3_usage: this.usage.snapshot(now, midnight(), this.history, this.live.map((r) => r.project.roles[r.role].provider)),
      last_tick: tick(this.lastTick.text), watch: { state: this.paused ? 'paused' : 'running', interval: HEARTBEAT_MS / 1000, parallel: MAX_RUNNING }, over_budget: [],
      branding: this.branding,
      goals: buildGoals(now, this.projects, (project, key) => this.metric(project, key)), milestones: this.milestoneSnapshot(now), shipped: this.done,
    };
  }

  // ------------------------------------------------------------------ milestones
  private openMilestones(now: number): void {
    const day = 86_400_000;
    for (const { celebrated, ...m } of openingMilestones) {
      const id = this.nextMilestone++;
      this.milestones.push({ ...m, id });
      if (celebrated !== null) this.rung.set(`custom:${id}`, { company: m.company, label: m.label, at: now - celebrated * day });
    }
    // What the companies reached before the visitor came in rang long ago.
    this.milestoneSnapshot(now).items.filter((m) => m.reached && !m.celebrated_at && m.source !== 'custom')
      .forEach((m, i) => this.rung.set(m.key, { company: m.company, label: m.label, at: now - (4.3 + i * 5.1) * day }));
  }

  /** The users of one product grow while the visitor looks. */
  private climb(now: number): void {
    const m = this.projects.find((p) => p.name === CLIMB.project)?.metrics.find((x) => x.key === CLIMB.key);
    if (!m) return;
    const t = now - this.born;
    const users = t < CLIMB.ms ? CLIMB.from + Math.floor(((CLIMB.to - CLIMB.from) * t) / CLIMB.ms) : CLIMB.to + Math.floor((t - CLIMB.ms) / CLIMB.then);
    const value = users.toLocaleString('en-US');
    if (m.value === value) return;
    m.value = value;
    this.metricsAt = stamp(now);
  }

  private metric(project: string | null | undefined, key: string): number | null {
    return metricNumber(this.projects.find((p) => p.name === project)?.metrics.find((m) => m.key === key)?.value);
  }

  private milestoneSnapshot(now: number): MilestoneSnapshot {
    const item = (m: Omit<MilestoneItem, 'progress' | 'reached' | 'celebrated_at'>): MilestoneItem => {
      const { current: c, target: t, op } = m;
      const reached = c !== null && (op === '>=' ? c >= t : op === '<=' ? c <= t : op === '>' ? c > t : op === '<' ? c < t : c === t);
      const ratio = c === null ? 0 : op.startsWith('<') ? t / Math.max(c, 1e-9) : t ? c / t : 0;
      const at = this.rung.get(m.key)?.at;
      return { ...m, reached, progress: reached ? 1 : Math.max(0, Math.min(0.999, ratio)), celebrated_at: at === undefined ? null : stamp(at) };
    };
    const items = this.milestones.map((m) => item({ ...m, key: `custom:${m.id}`, source: 'custom', current: this.metric(m.project, m.metric_key) }));
    for (const g of Object.values(buildGoals(now, this.projects, (project, key) => this.metric(project, key)))) {
      for (const s of g.stages ?? []) items.push(item({ key: `goal:${g.slug}:${s.id}`, id: null, source: 'goal', company: g.company, metric_key: s.id, label: s.label, op: '>=', current: s.current, target: s.target ?? 0 }));
    }
    for (const company of new Set(this.projects.map((p) => p.company))) {
      const total = this.done.filter((x) => x.company === company).length;
      // The steps that are behind this company, and the next one.
      const next = SHIPPED_STEPS.findIndex((n) => n > total);
      for (const n of SHIPPED_STEPS.slice(0, next < 0 ? undefined : next + 1)) {
        items.push(item({ key: `shipped:${slug(company)}:${n}`, id: null, source: 'shipped', company, label: `${n} tasks shipped`, op: '>=', current: total, target: n, unit: 'tasks' }));
      }
    }
    const recent = [...this.rung].sort(([, a], [, b]) => b.at - a.at).slice(0, 8).map(([key, { company, label, at }]) => ({ key, company, label, celebrated_at: stamp(at) }));
    return { items, recent_celebrations: recent };
  }

  private find(id: string): { p: DemoProject; t: TaskItem } {
    for (const p of this.projects) {
      const t = p.tasks.find((x) => x.id === id);
      if (t) return { p, t };
    }
    throw new Error(`No task ${id} on the demo board.`);
  }

  async edges(id: string): Promise<EdgesResponse> {
    const { p, t } = this.find(id);
    const edges = p.machine.edges
      .filter((e) => e.from === t.status && e.by !== 'system')
      .map((e): Edge => ({ verb: e.verb, to: e.to, by: e.by, guards: e.guards ?? [], human: e.by === 'founder', prompts: promptsFor(e.guards ?? []), effects: e.effect ?? {} }))
      .sort((a, b) => Number(b.human) - Number(a.human));
    return { task: id, state: t.status, project: p.name, dispatch: dispatchRole(p.machine, t.status), edges };
  }

  async brief(id: string): Promise<string> {
    const { p, t } = this.find(id);
    const lines = [`▌ ${t.id} — ${t.title}`, `  ${t.status.replace(/_/g, ' ')} in ${p.name}`, `  priority ${t.priority}`, ''];
    if (t.status === 'release_review') {
      const kids = this.children(t.id, 'encompasses').map((c) => c.t);
      lines.push(`  encompasses ${kids.length} tasks:`, ...kids.map((k) => `   • ${k.id}  ${k.title}`), '',
        '  migration', '   0042_sync_cursor.sql adds one nullable column and one index', '   Rollback: drop the index, then the column', '',
        '  checks', '   ✓ ci green      1,284 tests', '   ✓ bundle budget 212 KB of 240 KB', '   ✓ staging soak  6 h, 0 sync errors', '');
    } else if (t.status === 'awaiting_publish') {
      lines.push('  what goes out', '   5 emails to 18,400 opted-in trial users', '   1 landing page and 3 posts', '',
        '  the claim', '   “Your work syncs the moment you reconnect.”', '   Backed by the 2.4 benchmark: median 1.8 s', '',
        '  editor verdict', '   On brand. Two claims were softened.', '');
    } else if (t.status === 'escalated') {
      lines.push('  the customer', '   Annual plan since 2023, 14 seats', '', '  what happened', '   Two captures 40 seconds apart', '   The second charge is a duplicate', '',
        '  proposed reply', '   “You were charged twice and that is our mistake.', '    The refund of $468 reaches your card in 5 days.”', '');
    }
    if (t.notes) lines.push('  notes', ...t.notes.split('\n').map((n) => `   ${n}`));
    return lines.join('\n');
  }

  async machine(name: string): Promise<MachineResponse> {
    const p = this.projects.find((x) => x.name === name);
    if (!p) throw new Error(`No project ${name}.`);
    const counts: Record<string, number> = {};
    for (const t of p.tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
    return { ...p.machine, counts, bands: bandsOf(p.machine), roles: p.roles };
  }

  async series(days: number): Promise<Series> {
    const now = Date.now();
    const dates = Array.from({ length: 14 }, (_, i) => localDay(now - (13 - i) * 86_400_000));
    const today = dates[13];
    const from = stamp(midnight());
    const todayBy = (match: (role: string) => boolean) =>
      this.history.filter((r) => r.started_at >= from && match(r.agent)).reduce((n, r) => n + (r.input_tokens ?? 0), 0);
    const named = Object.keys(spendHistory).filter((k) => k !== 'other');
    const spend: Record<string, number[]> = {};
    for (const [role, hist] of Object.entries(spendHistory)) {
      const last = role === 'other' ? todayBy((a) => !named.includes(a)) : todayBy((a) => a === role);
      spend[role] = [...hist.map((v) => v * 1000), last].slice(-days);
    }
    const t = this.todayTokens();
    const cutoff = stamp(now - 86_400_000);
    const runs = this.history.filter((r) => r.started_at > cutoff).map((r) => ({
      id: r.id!, project: r.project!, agent: r.agent, status: r.status, started_at: r.started_at,
      ended_at: stamp(Date.parse(r.started_at.replace(' ', 'T') + 'Z') + (r.dur_min ?? 1) * 60_000), input_tokens: r.input_tokens ?? null,
    }));
    for (const r of this.live) {
      runs.push({ id: r.id, project: r.project.name, agent: r.role, status: 'running', started_at: stamp(r.startedAt), ended_at: null as unknown as string, input_tokens: null });
    }
    return {
      days: dates.slice(-days), today, spend_by_role: spend, runs, gates: gateStats,
      tiles: { tokens_today: t.tokens, cost_today: t.cost, runs_today: t.runs, gates_waiting: this.gateCount(), median_wait_s: 2700 },
    };
  }

  async settings(): Promise<Settings> {
    return {
      workspace: { name: 'demo-portfolio', parallel: String(MAX_RUNNING), notify: true, daily_budget: '14M tokens', min_remaining_pct: 10, quiet_hours: '23:00-07:00' },
      accounts: [
        { name: 'claudeAgent', provider: 'claudeAgent', kind: 't3' },
        { name: 'antigravity', provider: 'antigravity', kind: 't3' },
        { name: 'codex', provider: 'codex', kind: 't3' },
      ],
      pools: [], packs: ['claudeAgent', 'antigravity', 'codex'],
      projects: this.projects.map((p) => ({ name: p.name, roles: p.roles as Record<string, Record<string, any>>, machine: `${p.machine.name}.machine.json` })),
    };
  }

  async getRunDetail(runId: number): Promise<RunDetail> {
    const kept = this.details.get(runId);
    if (kept) return kept;
    const live = this.live.find((r) => r.id === runId);
    if (live) {
      const cfg = live.project.roles[live.role];
      return {
        run: { id: live.id, started_at: stamp(live.startedAt), agent: live.role, status: 'running', project: live.project.name, model: cfg.model, provider: cfg.provider, task_id: live.task.id },
        events: live.events, tasks: [{ task_id: live.task.id, verb: null }], transitions: live.transitions,
      };
    }
    const run = this.history.find((r) => r.id === runId);
    const project = this.projects.find((p) => p.name === run?.project);
    if (!run || !project) throw new Error(`No run ${runId} in the demo log.`);
    return historicDetail(run, project);
  }

  async feed(limit: number): Promise<FeedEvent[]> {
    return this.log.slice(0, limit);
  }

  async shipped(limit = 500): Promise<ShippedResponse> {
    const totals: Record<string, number> = {};
    for (const x of this.done) totals[x.company] = (totals[x.company] ?? 0) + 1;
    return { items: this.done.slice(-limit), totals };
  }

  // ------------------------------------------------------------------ the write API
  async fire(body: FireBody): Promise<ActionResult> {
    const { p, t } = this.find(body.task);
    const e = p.machine.edges.find((x) => x.from === t.status && x.verb === body.verb && x.by !== 'system');
    if (!e) throw new Error(`No edge ${body.verb} from ${t.status}.`);
    for (const g of e.guards ?? []) {
      if (g === 'confirm' && !body.confirm) throw new Error('This action needs a confirmation.');
      if (g === 'typed_confirm' && body.typed !== t.id) throw new Error(`Type the task id ${t.id} exactly.`);
      if (g === 'note' && !body.notes?.trim()) throw new Error('This action needs a note.');
      if (g.startsWith('attest:')) {
        const fact = g.slice(7).split(' ')[0];
        if (!body.attest?.includes(fact)) throw new Error(`Attest that ${fact.replace(/_/g, ' ')}.`);
      }
      if (g.startsWith('verify:')) {
        const chk = g.slice(7).split(' ')[0];
        if (!body.verify?.includes(chk)) throw new Error(`The check ${chk} must pass.`);
      }
    }
    if (body.notes) t.notes = [t.notes, `founder: ${body.notes}`].filter(Boolean).join('\n');
    this.live = this.live.filter((r) => r.task !== t);
    const now = Date.now();
    this.transition(p, t, e, 'founder', now);
    this.unblock(now);
    this.emit(this.snapshot());
    return { ok: true, output: `${t.id}: ${e.from} to ${e.to}` };
  }

  async addTask(body: AddTaskBody): Promise<ActionResult> {
    const p = this.projects.find((x) => x.name === body.project);
    if (!p) throw new Error(`No project ${body.project}.`);
    if (!body.title.trim()) throw new Error('A task needs a title.');
    const entry = Object.keys(p.machine.states).find((s) => p.machine.states[s].initial)!;
    const t = this.create(p, body.title.trim(), entry, body.priority, Date.now(), body.notes || null);
    this.record(p, 'founder', 'transition', `Added “${t.title}”`, Date.now(), t);
    this.emit(this.snapshot());
    return { ok: true, output: `Added ${t.id}` };
  }

  async addMilestone(body: AddMilestoneBody): Promise<ActionResult> {
    const key = body.metric_key.trim();
    const company = this.projects.find((p) => p.company === body.company)?.company;
    if (!company) throw new Error(`No company ${body.company}.`);
    if (!key) throw new Error('A milestone needs a metric.');
    if (!Number.isFinite(body.target)) throw new Error('A milestone needs a target number.');
    const project = body.project ?? this.projects.find((p) => p.company === company && p.metrics.some((m) => m.key === key))?.name ?? null;
    const name = this.projects.find((p) => p.name === project)?.metrics.find((m) => m.key === key)?.label ?? words(key);
    const label = body.label?.trim() || `${name} ${body.op.replace('>=', '≥').replace('<=', '≤').replace('==', '=')} ${body.target.toLocaleString('en-US')}`;
    this.milestones.push({ ...body, company, project, metric_key: key, label, id: this.nextMilestone++ });
    this.emit(this.snapshot());
    return { ok: true, output: `Added ${label}` };
  }

  async deleteMilestone(id: number): Promise<ActionResult> {
    if (!this.milestones.some((m) => m.id === id)) throw new Error(`No milestone ${id}.`);
    this.milestones = this.milestones.filter((m) => m.id !== id);
    this.emit(this.snapshot());
    return { ok: true };
  }

  /** It does not send a snapshot: the page calls this while it reads one. The next one has the time. */
  async ackMilestone(key: string, company: string, label: string): Promise<ActionResult> {
    if (!this.rung.has(key)) this.rung.set(key, { company, label, at: Date.now() });
    return { ok: true };
  }

  async chatTask(task: string): Promise<ActionResult> {
    return { ok: true, output: `Demo mode: would open a T3 chat for ${task}.` };
  }

  async loop(action: 'pause' | 'resume' | 'tick'): Promise<ActionResult> {
    if (action === 'tick') {
      const now = Date.now();
      this.beat(now, this.idleText());
      this.dispatch(now);
    } else this.paused = action === 'pause';
    this.emit(this.snapshot());
    return { ok: true };
  }
}
