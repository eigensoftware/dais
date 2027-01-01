import type { GoalStage, PendingApproval, TaskItem } from '../types';
import { allTasks, diffTransitions, edgeBetween, edgeOf, sendsBack, type Company, type CompanyGroup, type Wing } from './company';
import { gmWing, verdictOf } from './goal';

/**
 * What just happened in the company, as named moments. The scene, the camera and the sound all
 * subscribe to this one source, so no feature compares snapshots on its own. No DOM and no scene here.
 */

/** The founder closed a gate. `auto-approved` is yolo mode: nobody decided. */
export type DecisionKind = 'approved' | 'greenlit' | 'returned' | 'rejected' | 'auto-approved';
export type TransitionKind = 'handoff' | DecisionKind | 'bounced' | 'escalated' | 'shipped' | 'release-failed' | 'bet-won';
export type GoalKind = 'stage-met' | 'goal-met';
export type RunKind = 'run-started' | 'run-ok' | 'run-failed' | 'capped';
export type MomentKind = TransitionKind | 'gate-opened' | RunKind | GoalKind | 'step' | 'tick';

interface Base {
  /** UTC stamp. A run result and a tick carry the time of the snapshot that showed them. */
  ts: string;
  project: string;
  /** Who acted: an agent key, `dais` for the founder, or null for the system. */
  agent: string | null;
}

/**
 * Each state change gives one `handoff`. The same change can also have a meaning, and then a second
 * moment follows with the same fields: `greenlit`, `bounced`, `shipped` and so on.
 */
export interface TransitionMoment extends Base {
  kind: TransitionKind;
  taskId: string;
  /** Null when the task already left the board. */
  task: TaskItem | null;
  /** Null for a new task. */
  from: string | null;
  to: string;
  /** The exact verb of the edge. Null when no edge explains the change, as for a new task. */
  verb: string | null;
}

/** Something waits for the founder: a task in a `NEEDS YOU` state, or a permission prompt in T3. */
export interface GateMoment extends Base {
  kind: 'gate-opened';
  taskId: string | null;
  task: TaskItem | null;
  /** The state that waits. Null for a permission prompt. */
  state: string | null;
  approval: PendingApproval | null;
}

export interface RunMoment extends Base {
  kind: RunKind;
  runId: number | null;
  taskId: string | null;
  /** The exact status. `interrupted` also gives `run-failed`. */
  status: string;
  summary: string | null;
}

export interface StepMoment extends Base {
  kind: 'step';
  runId: number | null;
  taskId: string | null;
  message: string;
}

/** A stage of the goal of a company is met, or the whole goal. `project` is the department of the GM, or else the first one. */
export interface GoalMoment extends Base {
  kind: GoalKind;
  company: string;
  label: string;
}

/** The scheduler went round once. It belongs to no project. */
export interface TickMoment {
  kind: 'tick';
  ts: string;
  project: null;
  agent: null;
  message: string;
}

export type Moment = TransitionMoment | GateMoment | RunMoment | StepMoment | GoalMoment | TickMoment;
export type MomentListener = (m: Moment) => void;

const FOUNDER_KINDS: readonly MomentKind[] = ['approved', 'greenlit', 'returned', 'rejected'];

/** The founder took this decision in person. An automatic approval is not one. */
export const isFounderDecision = (m: Moment): m is TransitionMoment => FOUNDER_KINDS.includes(m.kind);

/** Founder verbs that send work back or put it aside. Unknown verbs count as approval, because the work goes on. */
const RETURNS = /change|revise|rework|rethink|return|send_back|dig_deeper|defer/;
const REJECTS = /cancel|reject|abort|decline|drop|give_up/;
const YOLO = /\[yolo\](?: auto-fired (\S+))?/g;

/** Yolo mode leaves a note on the task. Notes only grow and a spawned task inherits them, so only a new note counts. */
function autoFired(before: TaskItem | undefined, after: TaskItem | undefined, verb: string | null): boolean {
  const marks = (t: TaskItem | undefined) => [...(t?.notes ?? '').matchAll(YOLO)];
  return marks(after).slice(marks(before).length).some((m) => !m[1] || m[1] === verb);
}

function decisionOf(verb: string | null, to: string, auto: boolean): DecisionKind {
  if (auto) return 'auto-approved';
  if (verb === 'greenlight') return 'greenlit';
  // The state counts too: support closes a case into `cancelled`, and operations closes one into `done`.
  if (REJECTS.test(to) || REJECTS.test(verb ?? '')) return 'rejected';
  return RETURNS.test(verb ?? '') ? 'returned' : 'approved';
}

const resultOf = (status: string): RunKind => (/succ|ok|done/.test(status) ? 'run-ok' : status === 'capped' ? 'capped' : 'run-failed');

/** Keys that were handled before. It forgets the ones that no snapshot has shown for a long time. */
class Seen {
  private keys = new Set<string>();

  /** True the first time. */
  add(key: string): boolean {
    const fresh = !this.keys.delete(key);
    this.keys.add(key);
    if (this.keys.size > 4000) this.keys.delete(this.keys.values().next().value!);
    return fresh;
  }
}

interface Move { ts: string; taskId: string; from: string | null; to: string; verb: string | null; actor: string | null; auto: boolean }

/** Compares snapshots and names what is new. It remembers ids, so each event counts once. */
export class MomentTracker {
  private seeded = false;
  private events = new Seen();
  private steps = new Seen();
  private starts = new Seen();
  private results = new Seen();
  private prompts = new Seen();
  private tick: string | null = null;
  /** By stage and target, if it was ever met. Old data makes a stage `stale`, and the next sample must not count as news. */
  private goals = new Map<string, boolean>();
  /** The last state that this tracker reported for each task. */
  private told = new Map<string, string>();

  /** The first snapshot, and the first look at a new project, only mark what is there. They report nothing. */
  ingest(prev: Company | null, next: Company): Moment[] {
    const first = !prev || !this.seeded;
    this.seeded = true;
    const known = new Set(first ? [] : prev.wings.map((w) => w.name));
    const out = [...this.ticks(next), ...this.runStarts(next), ...this.newSteps(next), ...this.transitions(first ? null : prev, next), ...this.runResults(next), ...this.goalSteps(next), ...this.approvals(next)];
    for (const w of next.wings) for (const t of allTasks(w.project)) if (!known.has(w.name) || !this.told.has(t.id)) this.told.set(t.id, t.status);
    return first ? [] : out.filter((m) => m.project === null || known.has(m.project));
  }

  private ticks(next: Company): Moment[] {
    const t = next.snapshot.last_tick;
    if (!t?.ts || t.ts === this.tick) return [];
    this.tick = t.ts;
    // The journal writes local time, so take the UTC stamp of the snapshot.
    return [{ kind: 'tick', ts: next.snapshot.ts, project: null, agent: null, message: t.text }];
  }

  // ------------------------------------------------------------------ runs
  private runStarts(next: Company): Moment[] {
    return next.wings.flatMap((w) => (w.project.running ?? [])
      .filter((r) => this.starts.add(`${r.run_id ?? `${w.name}/${r.agent}@${r.since}`}`))
      .map((r): Moment => ({
        kind: 'run-started', ts: r.since ?? next.snapshot.ts, project: w.name, agent: `${w.name}/${r.agent}`,
        runId: r.run_id, taskId: r.task_id ?? null, status: 'running', summary: null,
      })));
  }

  private newSteps(next: Company): Moment[] {
    return next.wings.flatMap((w) => (w.project.running ?? []).flatMap((r) => (r.events ?? [])
      .filter((e) => this.steps.add(e.id != null ? `${e.id}` : `${r.run_id}|${e.ts}|${e.message}`) && e.kind === 'activity')
      .map((e): Moment => ({
        kind: 'step', ts: e.ts, project: w.name, agent: `${w.name}/${r.agent}`, runId: r.run_id, taskId: r.task_id ?? null, message: e.message,
      }))));
  }

  private runResults(next: Company): Moment[] {
    // The list also has the open runs. They get their result later.
    return next.wings.flatMap((w) => (w.project.recent_runs ?? [])
      .filter((r) => r.status !== 'running' && this.results.add(`${r.id ?? `${w.name}/${r.agent}@${r.started_at}`}`))
      .map((r): Moment => ({
        kind: resultOf(r.status), ts: next.snapshot.ts, project: w.name, agent: `${w.name}/${r.agent}`,
        runId: r.id ?? null, taskId: r.task_id ?? null, status: r.status, summary: r.summary ?? null,
      })));
  }

  // ------------------------------------------------------------------ goals
  /** A goal that appears, or a target that moves, starts a new count: what is met at the first look is not news. */
  private goalSteps(next: Company): Moment[] {
    const out: Moment[] = [];
    /** `before` tells if it was already there at the first look. */
    const reach = (g: CompanyGroup, kind: GoalKind, id: string, label: string, met: boolean, before: boolean) => {
      const key = `${g.name}|${kind}|${id}`;
      const was = this.goals.get(key);
      this.goals.set(key, met || (was ?? before));
      if (was === false && met) out.push({ kind, ts: next.snapshot.ts, project: (gmWing(g) ?? g.wings[0]).name, agent: null, company: g.name, label });
    };
    for (const g of next.companies) {
      const { goal } = g;
      if (!goal || goal.error) continue;
      const full = (s: GoalStage) => s.status === 'met' || (s.progress ?? 0) >= 1;
      for (const s of goal.stages ?? []) reach(g, 'stage-met', `${s.id}|${s.target}`, s.label, s.status === 'met', full(s));
      const o = goal.objective;
      if (!o) continue;
      const last = goal.stages?.find((s) => s.id === o.stage);
      // With a focus on one stage, `goal_met` speaks of that stage. And a broken limit can hide that the goal is met.
      reach(g, 'goal-met', `${o.name}|${o.target}`, o.name, goal.kind === 'goal_met' && (!last || full(last)), last ? full(last) : goal.kind === 'goal_met');
    }
    return out;
  }

  // ------------------------------------------------------------------ gates and state changes
  private approvals(next: Company): Moment[] {
    const inRuns = next.wings.flatMap((w) => (w.project.running ?? []).flatMap((r): PendingApproval[] =>
      (r.pending_approval ? [{ ...r.pending_approval, project: w.name, agent: r.agent, task_id: r.task_id, run_id: r.run_id }] : [])));
    return [...next.approvals, ...inRuns]
      .filter((a) => this.prompts.add(a.request_id || `${a.run_id}|${a.kind}|${a.since}`))
      .map((a): Moment => ({
        kind: 'gate-opened', ts: next.snapshot.ts, project: a.project ?? '', agent: a.agent ? `${a.project}/${a.agent}` : null,
        taskId: a.task_id ?? null, task: null, state: null, approval: a,
      }));
  }

  /**
   * The feed has every hop, also two hops between snapshots, so it goes first. The snapshot diff then
   * adds the changes that no feed event explains: new tasks, manual edits and older servers.
   */
  private transitions(prev: Company | null, next: Company): Moment[] {
    const out: Moment[] = [];
    const wings = new Map(next.wings.map((w) => [w.name, w]));
    const told = new Set<string>();
    const tell = (wing: Wing, m: Move) => {
      this.told.set(m.taskId, m.to);
      told.add(`${m.taskId}>${m.to}`);
      const bets = next.companies.find((g) => g.name === wing.company)?.goal?.bets?.recent_closed;
      out.push(...describe(wing, prev?.wings.find((w) => w.name === wing.name), m, bets?.find((b) => b.id === m.taskId)?.verdict ?? null));
    };

    // Newest first on the wire. Reverse it, so that the hops of one task stay in order.
    for (const e of [...(next.snapshot.recent_feed ?? [])].reverse()) {
      if (!e.to_state || !e.task_id || !this.events.add(e.id != null ? `${e.id}` : `${e.ts}|${e.task_id}|${e.verb}`)) continue;
      const wing = wings.get(e.project);
      if (!wing) continue;
      // The log has no entry for a new task. If it moved before anyone saw it, report its start first.
      if (e.from_state && !this.told.has(e.task_id)) tell(wing, { ts: e.ts, taskId: e.task_id, from: null, to: e.from_state, verb: null, actor: null, auto: false });
      tell(wing, { ts: e.ts, taskId: e.task_id, from: e.from_state ?? null, to: e.to_state, verb: e.verb ?? null, actor: e.actor ?? e.agent, auto: e.message.includes('[yolo]') });
    }

    for (const t of prev ? diffTransitions(prev, next) : []) {
      const { id } = t.task;
      // The feed can be one hop ahead of the board, so also accept a state that it passed just now.
      if (this.told.get(id) === t.toState || told.has(`${id}>${t.toState}`)) continue;
      const wing = wings.get(t.project)!;
      const from = this.told.get(id) ?? t.fromState;
      const edge = from ? edgeBetween(wing.project.machine, from, t.toState) : undefined;
      tell(wing, { ts: t.task.state_entered_at ?? t.task.updated_at ?? next.snapshot.ts, taskId: id, from, to: t.toState, verb: edge?.verb ?? null, actor: edge?.by ?? null, auto: false });
    }
    return out;
  }
}

/** One state change as moments: the `handoff` first, then what it means, then the gate that it opens. */
function describe(wing: Wing, before: Wing | undefined, m: Move, closedVerdict: string | null): Moment[] {
  const { project: p } = wing;
  const find = (w: Wing | undefined) => (w ? allTasks(w.project).find((t) => t.id === m.taskId) : undefined);
  const task = find(wing);
  const edge = edgeOf(p.machine, m);
  const gates = p.bands?.['NEEDS YOU'] ?? [];
  const founder = m.actor === 'founder';
  const agent = founder ? 'dais' : m.actor && m.actor !== 'system' ? `${p.name}/${m.actor}` : null;
  const base = { ts: m.ts, project: p.name, agent, taskId: m.taskId, task: task ?? null };

  const kinds: TransitionKind[] = ['handoff'];
  if (founder && m.from && gates.includes(m.from)) kinds.push(decisionOf(m.verb, m.to, m.auto || autoFired(find(before), task, m.verb)));
  if (agent && !founder) {
    const limit = !!edge?.bounce && edge.to !== m.to && edge.bounce.to === m.to;
    if (limit || m.to === 'escalated' || m.verb === 'escalate') kinds.push('escalated');
    else if (sendsBack(edge ?? { by: m.actor ?? '', verb: m.verb ?? '' })) kinds.push('bounced');
  }
  if (m.to === 'release_failed') kinds.push('release-failed');
  else if (edge?.effect?.script?.outward || m.verb === 'shipped') kinds.push('shipped');
  // The board can drop the task at once, and then the list of closed bets still has it.
  if (wing.kind === 'gm' && m.to === 'done' && (verdictOf(task?.verdict) ?? closedVerdict)?.trim().toLowerCase() === 'worked') kinds.push('bet-won');

  const out: Moment[] = kinds.map((kind) => ({ ...base, kind, from: m.from, to: m.to, verb: m.verb }));
  if (gates.includes(m.to)) out.push({ ...base, kind: 'gate-opened', state: m.to, approval: null });
  return out;
}

/** The one place to subscribe. `App` owns it, feeds it, and resets it when the data source changes. */
export class MomentBus {
  private tracker = new MomentTracker();
  private listeners = new Set<MomentListener>();
  /** The last moments, newest last. For the debug console. */
  recent: Moment[] = [];

  /** Returns the function that ends the subscription. */
  subscribe(fn: MomentListener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  emit(moments: Moment | Moment[]): void {
    for (const m of Array.isArray(moments) ? moments : [moments]) {
      this.recent = [...this.recent.slice(-99), m];
      for (const fn of [...this.listeners]) {
        // One broken effect must not stop the others or the live view.
        try { fn(m); } catch (err) { console.error(`dais: a listener failed on "${m.kind}"`, err); }
      }
    }
  }

  /** Name what is new, but do not tell the listeners yet. */
  detect(prev: Company | null, next: Company): Moment[] {
    return this.tracker.ingest(prev, next);
  }

  /** Name what is new and tell the listeners. */
  ingest(prev: Company | null, next: Company): Moment[] {
    const moments = this.detect(prev, next);
    this.emit(moments);
    return moments;
  }

  /** Forget all ids. The next snapshot is a first look again. Subscriptions stay. */
  reset(): void {
    this.tracker = new MomentTracker();
    this.recent = [];
  }
}
