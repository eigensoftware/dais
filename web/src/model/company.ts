import { atriumOf, emblemOf, type AtriumTheme, type EmblemKind } from './emblem';
import { parseTs } from './format';
import { computeProsperity, type ProsperityInfo } from './prosperity';
import type { FeedEvent, GoalDiagnosis, Machine, MachineEdge, MilestoneItem, MilestoneSnapshot, PendingApproval, ProjectSnapshot, RoleConfig, RunItem, RunningItem, Snapshot, TaskItem } from '../types';

/** Everything the 3D world and the HUD derive from a snapshot. Pure functions, no DOM. */

export type WingKind = 'coding' | 'marketing' | 'support' | 'ops' | 'advisory' | 'gm';
export type AgentStatus = 'running' | 'gate' | 'over' | 'cooling' | 'blocked' | 'idle';

export interface Agent {
  key: string;
  project: string;
  role: string;
  kind: WingKind;
  status: AgentStatus;
  /** The first live run. */
  run: RunningItem | null;
  /**
   * All live runs of this role, `run` first. The founder has none. The property is not enumerable: the inspector
   * compares a copy of the agent to see if it must draw again, and the heartbeats of these runs change all the time.
   */
  runsLive?: RunningItem[];
  config: RoleConfig;
  provider: string | null;
  model: string | null;
  activity: string;
  taskId: string | null;
  tasks: TaskItem[];
  /** Work that this role can start now: not blocked and not in a run. The most urgent task comes first. The founder has no queue. */
  queued?: TaskItem[];
  gateTasks: TaskItem[];
  pendingApproval: PendingApproval | null;
  runs: RunItem[];
}

export interface Wing {
  name: string;
  /** Name of the company that owns this department. */
  company: string;
  kind: WingKind;
  project: ProjectSnapshot;
  agents: Agent[];
  gates: TaskItem[];
}

/** One business: a deck on the campus, with its own departments. */
export interface CompanyGroup {
  name: string;
  /** Position in the portfolio. It also picks the company color. */
  index: number;
  wings: Wing[];
  agents: Agent[];
  gates: { task: TaskItem; project: string }[];
  approvals: PendingApproval[];
  running: number;
  kindSummary: string;
  /** The monument on the deck, and the look of the courtyard around it. */
  emblem: EmblemKind;
  atrium: AtriumTheme;
  /** What the Goal Engine says. Null without a goal, and with an older server. */
  goal: GoalDiagnosis | null;
  /** All work that the company ever finished. */
  shippedTotal: number;
  prosperity: ProsperityInfo;
  milestones: MilestoneItem[];
}

/** The whole portfolio that one workspace runs. */
export interface Company {
  snapshot: Snapshot;
  founder: string;
  companies: CompanyGroup[];
  /** Two or more companies: each one gets its own deck. */
  campus: boolean;
  /** In deck order, so departments of one company are neighbours. */
  wings: Wing[];
  agents: Map<string, Agent>;
  gates: { task: TaskItem; project: string }[];
  approvals: PendingApproval[];
  running: number;
  /** Of all companies. Empty with an older server. */
  milestones: MilestoneSnapshot;
}

export const kindLabel: Record<WingKind, string> = {
  coding: 'Engineering studio',
  marketing: 'Creative wing',
  support: 'Support desk',
  ops: 'Operations bay',
  advisory: 'Strategy lounge',
  gm: 'Command table',
};

export const statusLabel: Record<AgentStatus, string> = {
  running: 'Working',
  gate: 'Waiting for you',
  over: 'Over budget',
  cooling: 'Cooling down',
  blocked: 'Blocked',
  idle: 'Idle',
};

export function dispatchRole(m: Machine | undefined, state: string): string | null {
  return m?.edges?.find((e) => e.from === state && e.by !== 'founder' && e.by !== 'system')?.by ?? null;
}

/** The edge that explains a move. A bounce limit and `@history` end in a state that the edge does not name as `to`. */
export function edgeBetween(m: Machine | undefined, from: string, to: string): MachineEdge | undefined {
  const out = (m?.edges ?? []).filter((e) => e.from === from);
  return out.find((e) => e.to === to) ?? out.find((e) => e.bounce?.to === to) ?? out.find((e) => e.to === '@history');
}

/** The edge of one state change. Two edges can join the same states, so the verb goes first. */
export const edgeOf = (m: Machine | undefined, move: { from: string | null; to: string; verb: string | null }): MachineEdge | undefined =>
  (move.from ? m?.edges?.find((e) => e.from === move.from && e.verb === move.verb) ?? edgeBetween(m, move.from, move.to) : undefined);

const isAgent = (role?: string | null): role is string => !!role && role !== 'founder' && role !== 'system';

/** An agent sends work back to the person before: by the name of the verb, or because the edge has a bounce limit. */
export const sendsBack = (e: Pick<MachineEdge, 'by' | 'verb' | 'bounce'>): boolean => isAgent(e.by) && (!!e.bounce || /^(fail|request_changes)$/.test(e.verb));

/** Who gets the work when this edge sends it back: the role that fixes it, or the one that takes it next, or the one that did it. */
export function returnsTo(m: Machine | undefined, e: MachineEdge): string | null {
  const other = (role?: string | null) => (isAgent(role) && role !== e.by ? role : null);
  return other(e.effect?.spawn?.by) ?? other(dispatchRole(m, e.to)) ?? other(m?.edges?.find((x) => x.to === e.from && other(x.by))?.by);
}

/** Red tags on a folder. More than this, and the folder says nothing new. */
export const MAX_TAGS = 3;

/** An older server does not count, but one bounce is sure. */
export const tagsOf = (t: TaskItem | null | undefined): number => Math.min(MAX_TAGS, Math.max(1, Math.round(t?.bounces ?? 1)));

/** All tags for an envoy whose work ran into the bounce limit, and none for any other decision. */
export function escalationTags(a: Agent, m: Machine | undefined): number {
  const edges = (m?.edges ?? []).filter((e) => isAgent(e.by));
  const hit = a.gateTasks.some((t) => edges.some((e) => e.bounce?.to === t.status)
    // An agent can also escalate on purpose. Then the count tells the two apart.
    && (!!t.bounces || !edges.some((e) => e.to === t.status)));
  return hit ? MAX_TAGS : 0;
}

/** Work or a decision calls this person. Nothing else may keep them. */
export const isCalled = (a: Agent): boolean => a.status === 'running' || a.status === 'gate';

function rolesOf(p: ProjectSnapshot): string[] {
  const out = new Set<string>(Object.keys(p.roles ?? {}));
  if (!out.size) for (const e of p.machine?.edges ?? []) out.add(e.by);
  for (const r of p.running ?? []) out.add(r.agent);
  if (!out.size) for (const r of p.recent_runs ?? []) out.add(r.agent);
  out.delete('founder');
  out.delete('system');
  if (!out.size) out.add('lead');
  return [...out];
}

function kindOf(p: ProjectSnapshot, roles: string[]): WingKind {
  const explicit = (p.kind ?? '').trim().toLowerCase();
  if (explicit === 'gm' || explicit === 'coding' || explicit === 'marketing' || explicit === 'support' || explicit === 'ops' || explicit === 'advisory') {
    return explicit;
  }
  const name = `${p.machine_name ?? ''} ${p.machine?.name ?? ''}`.toLowerCase();
  if (/\bgm\b|general[-_ ]?manager/.test(name)) return 'gm';
  if (/market|content|growth/.test(name)) return 'marketing';
  if (/support|care|desk/.test(name)) return 'support';
  if (/\bops\b|operation|infra|sre/.test(name)) return 'ops';
  if (/advis|strateg|research/.test(name)) return 'advisory';
  if (/coding|lean|software/.test(name)) return 'coding';
  // A custom machine: read the cast instead.
  if (roles.length === 1 && roles[0].toLowerCase() === 'gm') return 'gm';
  if (roles.some((r) => /engineer|developer|qa/.test(r))) return 'coding';
  if (roles.some((r) => /writer|editor|market/.test(r))) return 'marketing';
  if (roles.some((r) => /support|success/.test(r))) return 'support';
  if (roles.some((r) => /ops|sre/.test(r))) return 'ops';
  return 'advisory';
}

export function bandTasks(p: ProjectSnapshot, band: string): TaskItem[] {
  return (p.bands?.[band] ?? []).flatMap((s) => p.tasks_by_status?.[s] ?? []);
}

export function allTasks(p: ProjectSnapshot): TaskItem[] {
  return Object.values(p.tasks_by_status ?? {}).flat();
}

export function findTask(c: Company, id: string | undefined): { task: TaskItem; wing: Wing } | null {
  for (const wing of c.wings) {
    const task = allTasks(wing.project).find((t) => t.id === id);
    if (task) return { task, wing };
  }
  return null;
}

export function bandOfState(p: ProjectSnapshot, state: string): string {
  return Object.entries(p.bands ?? {}).find(([, states]) => states.includes(state))?.[0] ?? '';
}

/** Minutes since a run gave a sign of life. `now` is the time of the snapshot, because the clock of the viewer can be wrong. */
export function silentMinutes(run: RunningItem, now: string): number {
  const at = parseTs(now);
  const signs = [run.heartbeat_at, run.since, run.events?.at(-1)?.ts].map(parseTs).filter((t) => t !== null);
  return at === null || !signs.length ? 0 : Math.max(0, (at - Math.max(...signs)) / 60_000);
}

const PRIORITY = ['critical', 'high', 'medium', 'low'];
/** 0 is the most urgent. An unknown priority counts as medium. */
export const priorityRank = (t: TaskItem): number => {
  const i = PRIORITY.indexOf(t.priority);
  return i < 0 ? 2 : i;
};
export const byPriority = (a: TaskItem, b: TaskItem) => priorityRank(a) - priorityRank(b);

/** One stay of a task in one state. A task that comes back to the same gate gets a new key. */
export const visitKey = (t: TaskItem): string => `${t.id}|${t.status}|${t.state_entered_at ?? t.updated_at ?? ''}`;

/** When yolo mode takes a decision on its own. `at` is an epoch time on the clock of the server. */
export interface Veto { at: number; windowMs: number; verb: string }

/**
 * The same rules as `yolo_sweep` in harness/machine.py: the edge has the `yolo` tag, a founder owns it, and
 * nothing but `confirm` guards it. Any activity on the task moves `updated_at`, and that starts the window again.
 */
export function vetoOf(p: ProjectSnapshot, t: TaskItem): Veto | null {
  const window = p.yolo?.veto_min ?? 0;
  const since = parseTs(t.updated_at);
  if (window <= 0 || since === null) return null;
  const edge = p.machine?.edges?.find((e) => e.from === t.status && e.by === 'founder' && e.yolo === true && (e.guards ?? []).every((g) => g === 'confirm'));
  if (!edge) return null;
  const at = since + window * 60_000;
  // The mode ends first, so the gate waits for the founder after all.
  const ends = parseTs(p.yolo?.expires_at);
  return ends !== null && ends < at ? null : { at, windowMs: window * 60_000, verb: edge.verb };
}

function buildWing(p: ProjectSnapshot, snap: Snapshot, company: string): Wing {
  const roles = rolesOf(p);
  const kind = kindOf(p, roles);
  const runningIds = new Set((p.running ?? []).map((r) => r.task_id).filter(Boolean));
  const gates = bandTasks(p, 'NEEDS YOU').filter((t) => !runningIds.has(t.id));
  const overIds = new Set((snap.over_budget ?? []).filter((o) => o.project === p.name).map((o) => o.task));
  const cooling = snap.cooling ?? [];

  const agents = roles.map((role): Agent => {
    const runsLive = (p.running ?? []).filter((r) => r.agent === role);
    const run = runsLive[0] ?? null;
    const config = p.roles?.[role] ?? {};
    const runs = (p.recent_runs ?? []).filter((r) => r.agent === role);
    const tasks = Object.entries(p.tasks_by_status ?? {})
      .filter(([st]) => dispatchRole(p.machine, st) === role)
      .flatMap(([, ts]) => ts);
    const queued = tasks.filter((t) => !t.blocked && !runningIds.has(t.id)).sort(byPriority);
    const provider = run?.provider || config.provider || runs[0]?.provider || null;
    const pendingApproval = run?.pending_approval ?? null;
    let status: AgentStatus = 'idle';
    if (pendingApproval) status = 'gate';
    else if (run) status = 'running';
    else if (tasks.some((t) => overIds.has(t.id) || t.over_budget)) status = 'over';
    else if (cooling.includes('all') || (provider && cooling.includes(provider))) status = 'cooling';
    else if (tasks.length && tasks.every((t) => t.blocked)) status = 'blocked';
    const agent: Agent = {
      key: `${p.name}/${role}`, project: p.name, role, kind, status, run, config, provider,
      model: run?.model || config.model || runs[0]?.model || null,
      activity: run?.activity || '', taskId: run?.task_id ?? null, tasks, queued, gateTasks: [], pendingApproval, runs,
    };
    return Object.defineProperty(agent, 'runsLive', { value: runsLive, enumerable: false });
  });

  // Send a free role to the dais for each gate: first the role that raised it, then any idle one.
  for (const task of gates) {
    const edges = (p.machine?.edges ?? []).filter((e) => isAgent(e.by));
    // Work at its bounce limit ends in a state that its edge does not name as `to`.
    const raisedBy = (edges.find((e) => e.to === task.status) ?? edges.find((e) => e.bounce?.to === task.status))?.by;
    const raiser = agents.find((a) => a.role === raisedBy);
    const free = (a?: Agent) => !!a && (a.status === 'idle' || a.status === 'blocked' || a.status === 'gate');
    const envoy = free(raiser) ? raiser : agents.find((a) => a.status === 'gate') ?? agents.find((a) => free(a)) ?? raiser ?? agents[0];
    if (!envoy) continue;
    envoy.gateTasks.push(task);
    if (free(envoy)) envoy.status = 'gate';
  }
  return { name: p.name, company, kind, project: p, agents, gates };
}

const companyOf = (p: ProjectSnapshot, snap: Snapshot) => p.company?.trim() || snap.workspace?.trim() || 'HQ';

/** The same slug as `company_slug` in harness/machine.py. */
const slugOf = (name: string | null | undefined) => (name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** An older server sends no total. Then only the finished work on the board counts. */
const shippedOf = (p: ProjectSnapshot) => p.shipped_total ?? p.tasks_by_status?.done?.length ?? 0;

function groupWings(snapshot: Snapshot): CompanyGroup[] {
  // `Nimbus` and `nimbus` are the same company. The first spelling wins.
  const byKey = new Map<string, { name: string; wings: Wing[] }>();
  for (const p of snapshot.projects) {
    const raw = companyOf(p, snapshot);
    const key = raw.toLowerCase();
    let g = byKey.get(key);
    if (!g) byKey.set(key, (g = { name: raw, wings: [] }));
    g.wings.push(buildWing(p, snapshot, g.name));
  }
  const allApprovals = snapshot.pending_approvals ?? [];
  return [...byKey.values()].map(({ name, wings }, index) => {
    const projSet = new Set(wings.map((w) => w.name));
    const goal = snapshot.goals?.[slugOf(name)] ?? Object.values(snapshot.goals ?? {}).find((x) => slugOf(x.company) === slugOf(name)) ?? null;
    const look = snapshot.branding?.[slugOf(name)];
    const emblem = emblemOf(name, look?.emblem);
    const shippedTotal = wings.reduce((n, w) => n + shippedOf(w.project), 0);
    return {
      name, index, wings, emblem, atrium: atriumOf(emblem, look?.atrium), goal, shippedTotal, prosperity: computeProsperity(shippedTotal, goal, wings),
      agents: wings.flatMap((w) => w.agents),
      gates: wings.flatMap((w) => w.gates.map((task) => ({ task, project: w.name }))),
      approvals: allApprovals.filter((a) => (a.project && projSet.has(a.project)) || a.company?.toLowerCase() === name.toLowerCase()),
      running: wings.reduce((n, w) => n + (w.project.running?.length ?? 0), 0),
      kindSummary: [...new Set(wings.map((w) => kindLabel[w.kind]))].join(', '),
      milestones: (snapshot.milestones?.items ?? []).filter((m) => slugOf(m.company) === slugOf(name)),
    };
  });
}

export function buildCompany(snapshot: Snapshot): Company {
  const companies = groupWings(snapshot);
  const wings = companies.flatMap((c) => c.wings);
  const agents = new Map<string, Agent>();
  for (const w of wings) for (const a of w.agents) agents.set(a.key, a);
  return {
    snapshot, companies, wings, agents,
    founder: snapshot.founder?.name?.trim() || 'Founder',
    campus: companies.length > 1,
    gates: companies.flatMap((c) => c.gates),
    approvals: snapshot.pending_approvals ?? [],
    running: companies.reduce((n, c) => n + c.running, 0),
    milestones: { items: snapshot.milestones?.items ?? [], recent_celebrations: snapshot.milestones?.recent_celebrations ?? [] },
  };
}

export function companyOfProject(c: Company, project: string): CompanyGroup | null {
  return c.companies.find((g) => g.wings.some((w) => w.name === project)) ?? null;
}

/** Newest first. An older server sends no feed, so read the run history instead. */
export function feedOf(c: Company): FeedEvent[] {
  const s = c.snapshot;
  const company = (project: string) => companyOfProject(c, project)?.name;
  const raw: FeedEvent[] = s.recent_feed ?? s.projects.flatMap((p) => [
    ...(p.running ?? []).map((r): FeedEvent => ({ ts: r.since ?? s.ts, kind: 'start', project: p.name, agent: r.agent, run_id: r.run_id, task_id: r.task_id, message: r.activity || 'Started a run' })),
    ...(p.recent_runs ?? []).map((r): FeedEvent => ({ ts: r.started_at, kind: 'end', project: p.name, agent: r.agent, run_id: r.id, task_id: r.task_id, message: r.summary || r.status })),
  ]);
  return raw.map((e) => ({ ...e, company: company(e.project) ?? e.company })).sort(newestFirst);
}

export const newestFirst = (a: { ts: string; id?: number }, b: { ts: string; id?: number }) =>
  (a.ts === b.ts ? 0 : a.ts < b.ts ? 1 : -1) || (b.id ?? 0) - (a.id ?? 0);

export interface Transition {
  project: string;
  task: TaskItem;
  fromState: string | null;
  toState: string;
  /** Agent key, or 'dais' for the founder. */
  from: string | 'dais';
  to: string | 'dais';
  verb: string | null;
  /** The founder just took a decision on this task. */
  decision: boolean;
}

/** Compare two companies and list the tasks that changed state, with who handed them to whom. */
export function diffTransitions(prev: Company, next: Company): Transition[] {
  const out: Transition[] = [];
  for (const wing of next.wings) {
    const before = prev.wings.find((w) => w.name === wing.name);
    if (!before) continue;
    const old = new Map(allTasks(before.project).map((t) => [t.id, t.status]));
    const p = wing.project;
    const actor = (role: string | null | undefined) =>
      role && next.agents.has(`${p.name}/${role}`) ? `${p.name}/${role}` : null;
    for (const task of allTasks(p)) {
      const was = old.get(task.id) ?? null;
      if (was === task.status) continue;
      const edge = was ? edgeBetween(p.machine, was, task.status) : undefined;
      const from = edge?.by === 'founder' || !was ? 'dais' : actor(edge?.by) ?? actor(dispatchRole(p.machine, was)) ?? 'dais';
      const needsYou = p.bands?.['NEEDS YOU'] ?? [];
      const isGate = needsYou.includes(task.status);
      const to = isGate ? 'dais' : actor(dispatchRole(p.machine, task.status)) ?? 'dais';
      out.push({ project: p.name, task, fromState: was, toState: task.status, from, to, verb: edge?.verb ?? null, decision: edge?.by === 'founder' && !!was && needsYou.includes(was) });
    }
  }
  return out;
}
