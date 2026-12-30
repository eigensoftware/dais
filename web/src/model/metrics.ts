import type { MetricItem, ProjectSnapshot, ProjectStatsToday, TaskItem } from '../types';
import { bandTasks, type Agent, type Wing } from './company';
import { compact, money, parseTs, roleName, sentence } from './format';

/** Business numbers and the daily operations of a section. An older server sends neither. */

/** People edit metrics.json by hand, so accept numbers and skip entries without a value. */
export function metricsOf(p: ProjectSnapshot): MetricItem[] {
  const items = Array.isArray(p.metrics?.items) ? p.metrics.items : [];
  return items.filter((m) => m && m.value !== null && m.value !== undefined && m.value !== '').map((m) => ({
    ...m, key: String(m.key ?? m.label), label: String(m.label ?? sentence(m.key)), value: String(m.value), delta: m.delta ? String(m.delta) : null,
  }));
}

/** The numbers of all wings. The first headline of each department comes before a second one. */
export function headlines(wings: Wing[], limit: number, onlyHeadline = false): MetricItem[] {
  const ranked = wings.flatMap((w) => {
    let nth = 0;
    return metricsOf(w.project).map((m) => ({ m, rank: m.headline ? nth++ : 100 + nth++ }));
  });
  return ranked.filter(({ m }) => !onlyHeadline || m.headline).sort((a, b) => a.rank - b.rank).slice(0, limit).map(({ m }) => m);
}

/** When the numbers were written, by the oldest project. */
export function metricsUpdated(wings: Wing[]): string | null {
  const stamps = wings.filter((w) => metricsOf(w.project).length).map((w) => w.project.metrics?.updated_at).filter((t): t is string => !!t);
  return stamps.sort((a, b) => (parseTs(a) ?? 0) - (parseTs(b) ?? 0))[0] ?? null;
}

const LOWER_IS_BETTER = /\btickets?$|\bopen tickets|churn|latency|\bp\d\d\b|error|alert|incident|crash(?!-free)|refund|bounce|(median|first|average|avg) (reply|response|wait)|(reply|response|wait|load) time|backlog|\bcac\b|\bburn\b|downtime|overdue|\bcosts?\b/i;

/** `trend` tells the direction. Fewer open tickets is good news, so read the label too. */
export function tone(m: MetricItem): 'good' | 'warn' | 'flat' {
  if (m.trend !== 'up' && m.trend !== 'down') return 'flat';
  return (m.trend === 'up') !== LOWER_IS_BETTER.test(m.label) ? 'good' : 'warn';
}

export function statsOf(wings: Wing[]): ProjectStatsToday | null {
  const all = wings.map((w) => w.project.stats_today).filter((s): s is ProjectStatsToday => !!s);
  if (!all.length) return null;
  const sum = (k: 'runs' | 'tokens' | 'succeeded' | 'failed') => all.reduce((n, s) => n + (s[k] ?? 0), 0);
  // No provider reported a cost: say so, and do not claim that the work was free.
  const cost = all.some((s) => s.cost_usd != null) ? all.reduce((n, s) => n + (s.cost_usd ?? 0), 0) : null;
  return { runs: sum('runs'), tokens: sum('tokens'), cost_usd: cost, succeeded: sum('succeeded'), failed: sum('failed') };
}

/** Today in one number: the cost, or the tokens when no provider reports a cost. */
export function spendLabel(s: ProjectStatsToday | null): string {
  if (!s) return '';
  if (s.cost_usd) return money(s.cost_usd);
  return s.tokens ? `${compact(s.tokens)} tok` : '';
}

/** Tasks that wait for a role. A task in progress stays in the same band, but it is not in the queue. */
export function queued(w: Wing): TaskItem[] {
  const busy = new Set((w.project.running ?? []).map((r) => r.task_id));
  return bandTasks(w.project, 'QUEUED').filter((t) => !busy.has(t.id));
}

const lastStep = (a: Agent) => a.run?.events?.at(-1)?.ts ?? a.run?.since ?? '';

/** One line about what a department does now: the newest step, then the top decision, then the queue. */
export function ticker(w: Wing): { kind: 'run' | 'gate' | 'idle'; who: string; text: string } {
  const live = w.agents.filter((a) => a.run).sort((a, b) => lastStep(b).localeCompare(lastStep(a)))[0];
  if (live) return { kind: 'run', who: roleName(live.role), text: live.activity || 'Working' };
  const gate = topGate(w.gates);
  if (gate) return { kind: 'gate', who: 'Needs you', text: gate.title };
  const n = queued(w).length;
  return { kind: 'idle', who: '', text: n ? `Idle, ${n} queued` : 'Idle' };
}

const PRIORITY = ['critical', 'high', 'medium', 'low'];
export const topGate = (gates: TaskItem[]): TaskItem | undefined =>
  [...gates].sort((a, b) => PRIORITY.indexOf(a.priority) - PRIORITY.indexOf(b.priority))[0];
