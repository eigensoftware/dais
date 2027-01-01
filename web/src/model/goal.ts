import type { GoalBet, GoalConstraint, GoalDiagnosis, GoalStage } from '../types';
import { allTasks, bandOfState, type CompanyGroup, type Wing } from './company';

/** Goals and bets as plain data: what the inspectors of a company and of its general manager show. */

/** `$7,500`, `7.4%` or `24 mo`. */
export function amount(n: number | null | undefined, unit?: string | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'no data';
  const text = n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const u = (unit ?? '').trim();
  if (/^(\$|usd|dollars?)$/i.test(u)) return `$${text}`;
  if (/^(%|percent|pct)$/i.test(u)) return `${text}%`;
  return u ? `${text} ${u}` : text;
}

/** The department where the general manager of a company works. */
export const gmWing = (g: CompanyGroup): Wing | null => g.wings.find((w) => w.kind === 'gm') ?? null;

// ------------------------------------------------------------------ stages and limits
/** The stage that holds the company back. None when the goal is met. An older server sends only the label. */
export function isBottleneck(goal: GoalDiagnosis, s: GoalStage): boolean {
  if (goal.kind === 'goal_met' || s.status === 'met') return false;
  return goal.bottleneck_stage ? s.id === goal.bottleneck_stage : !!goal.bottleneck_label && s.label === goal.bottleneck_label;
}

/** From 0 to 100. A stage that is not met never shows 100. */
export function stagePercent(s: GoalStage): number {
  if (s.status === 'met') return 100;
  return Math.min(99, Math.round(Math.max(0, Math.min(1, s.progress ?? 0)) * 100));
}

/** `17 of 30`. A stage that must go down reads `12, at most 9`. */
export function stageNumbers(s: GoalStage): string {
  const has = (n: number | null | undefined) => n !== null && n !== undefined;
  if (!has(s.current)) return has(s.target) ? `Target ${amount(s.target)}` : '';
  if (!has(s.target)) return amount(s.current);
  return s.direction === 'down' ? `${amount(s.current)}, at most ${amount(s.target)}` : `${amount(s.current)} of ${amount(s.target)}`;
}

export function stageState(s: GoalStage): string {
  if (s.status === 'met') return 'Met';
  if (s.status === 'in_progress') return `In progress, ${stagePercent(s)}%`;
  if (s.status === 'stale') return 'Old data';
  return s.status === 'unmeasured' ? 'No data yet' : s.status.replace(/_/g, ' ');
}

/** `$0, at most $100`. */
export function limitNumbers(c: GoalConstraint): string {
  const has = (n: number | null | undefined) => n !== null && n !== undefined;
  const limits = [has(c.min) && `at least ${amount(c.min, c.unit)}`, has(c.max) && `at most ${amount(c.max, c.unit)}`].filter(Boolean).join(' and ');
  return [has(c.value) ? amount(c.value, c.unit) : '', limits].filter(Boolean).join(', ');
}

// ------------------------------------------------------------------ bets
export interface BetItem extends GoalBet {
  /** The board has this task, so a click can open it. */
  open: boolean;
}

export interface BetGroups {
  /** A proposal or a verdict that waits for the founder. */
  needsYou: BetItem[];
  /** Active, in measurement, or in scoring. */
  running: BetItem[];
  /** Ideas that are not submitted yet, and parked ones. */
  later: BetItem[];
  /** Closed bets, newest first. */
  closed: BetItem[];
}

const RECENT = 10;
const GROUP: Record<string, keyof BetGroups> = {
  proposal_review: 'needsYou', verdict_review: 'needsYou', active: 'running', measuring: 'running', scoring: 'running',
  proposed: 'later', deferred: 'later', done: 'closed', cancelled: 'closed',
};
/** For the states of a custom machine. */
const BAND: Record<string, keyof BetGroups> = { 'NEEDS YOU': 'needsYou', QUEUED: 'later', WAITING: 'running', ARCHIVE: 'closed' };

/** The bets of the Goal Engine, and the work on the board of the GM that it does not list, e.g. without a goal. */
export function betsOf(g: CompanyGroup): BetGroups {
  const board = new Map(g.wings.flatMap((w) => allTasks(w.project).map((task) => [task.id, { task, wing: w }] as const)));
  const { active = [], waiting = [], recent_closed = [] } = g.goal?.bets ?? {};
  const known: GoalBet[] = [...active, ...waiting, ...recent_closed];
  const seen = new Set(known.map((b) => b.id));
  const rest = [...board.values()].filter(({ task, wing }) => wing.kind === 'gm' && !seen.has(task.id))
    .map(({ task, wing }): GoalBet => ({ id: task.id, project: wing.name, title: task.title, status: task.status, verdict: verdictOf(task.verdict), updated_at: task.updated_at }));
  const out: BetGroups = { needsYou: [], running: [], later: [], closed: [] };
  for (const b of [...known, ...rest]) {
    const at = board.get(b.id);
    const band = at ? bandOfState(at.wing.project, b.status) : '';
    out[GROUP[b.status] ?? BAND[band] ?? 'closed'].push({ ...b, open: !!at });
  }
  for (const list of Object.values(out)) list.sort((a: BetItem, b: BetItem) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')));
  out.closed.length = Math.min(out.closed.length, RECENT);
  return out;
}

/** The word in a stored review verdict: worked, flat, hurt or inconclusive. */
export function verdictOf(raw: string | null | undefined): string | null {
  try {
    const v = JSON.parse(raw ?? 'null')?.verdict;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** What the bet must move, where it is measured, and for how long: `Trials that become paid`, `growth/trials`, `14 day window`. */
export function betPlan(b: GoalBet, goal: GoalDiagnosis | null): string[] {
  const stage = b.target_stage && (goal?.stages?.find((s) => s.id === b.target_stage)?.label ?? b.target_stage);
  return [stage, b.target_metric && b.target_metric !== stage && b.target_metric, b.window_days && `${b.window_days} day window`].filter((x): x is string => !!x);
}

/** Everything that the scorecard shows, without the clocks that move in each snapshot. */
export function goalKey(g: CompanyGroup): unknown {
  const x = g.goal;
  return [betsOf(g), x && [x.error, x.status, x.objective, x.kind, x.reason, x.bottleneck_stage, x.bottleneck_label,
    x.stages?.map((s) => [s.id, s.label, s.status, s.current, s.target, s.progress]),
    x.constraints?.map((c) => [c.id, c.label, c.status, c.value, c.min, c.max, c.hard]),
    x.waiting_on_founder?.map((w) => [w.id, w.title])]];
}
