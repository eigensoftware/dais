import { amount, betPlan, isBottleneck, limitNumbers, stageNumbers, stagePercent, stageState, type BetGroups, type BetItem } from '../model/goal';
import { age, sentence } from '../model/format';
import type { GoalConstraint, GoalDiagnosis, GoalStage } from '../types';
import { h, icon } from './dom';

/** The goal of one company and its bets. The inspector of the company and the one of its general manager share these parts. */

const KINDS: Record<string, [label: string, tone: string]> = {
  goal_met: ['Goal met', 'good'], bottleneck: ['Bottleneck', 'warn'], waiting_on_founder: ['Waits for you', 'warn'],
  unmeasured: ['No data yet', 'quiet'], constraint_breach: ['Limit broken', 'bad'],
};
const VERDICTS: Record<string, string> = { worked: 'good', flat: 'quiet', hurt: 'bad', inconclusive: 'quiet' };
const LIMITS: Record<string, [label: string, tone: string]> = { ok: ['OK', 'good'], breached: ['Breached', 'bad'], unmeasured: ['No data', 'quiet'] };

export const bar = (pct: number, label: string, cls = '') => h('span', { class: `track ${cls}`, role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(pct) }, h('i', { style: { width: `${Math.max(0, Math.min(100, pct))}%` } }));

export function goalPill(goal: GoalDiagnosis): HTMLElement {
  const [label, tone] = goal.status === 'draft' ? ['Draft', 'quiet'] : KINDS[goal.kind ?? ''] ?? [sentence(goal.kind ?? goal.status ?? 'unmeasured'), 'quiet'];
  return h('span', { class: `chip ${tone}` }, label);
}

export const goalPercent = (goal: GoalDiagnosis) => goal.objective?.progress_pct ?? 0;
export const goalName = (goal: GoalDiagnosis) => goal.objective?.name || 'Goal';

function stageRow(s: GoalStage, bottleneck: boolean): HTMLElement {
  const met = s.status === 'met';
  return h('li', { class: `${s.status} ${bottleneck ? 'bottleneck' : ''}` },
    h('span', { class: 'tick', 'aria-hidden': 'true' }, met && icon('end', 11)),
    h('span', { class: 'what' }, h('b', {}, s.label), h('small', {}, stageState(s), bottleneck && h('span', { class: 'chip warn' }, 'Bottleneck'))),
    h('em', {}, stageNumbers(s)),
    s.status === 'in_progress' && bar(stagePercent(s), s.label));
}

function limitRow(c: GoalConstraint): HTMLElement {
  const [label, tone] = LIMITS[c.status] ?? [sentence(c.status), 'quiet'];
  return h('li', {}, h('span', { class: 'what' }, h('b', {}, c.label), h('small', {}, [c.hard ? 'Hard limit' : 'Soft limit', limitNumbers(c)].filter(Boolean).join(' · '))), h('span', { class: `chip ${tone}` }, label));
}

export interface GoalCardOptions {
  openTask(id: string): void;
  /** True when the board still has this task. */
  onBoard(id: string): boolean;
  /** Without it, the card is always open. */
  fold?: { open: boolean; toggle(): void };
  /** More parts at the end of the open card. */
  more?: (Node | null | false)[];
}

/** Why the goal does not move. A founder gate is a link to the decision. */
function diagnosis(goal: GoalDiagnosis, o: GoalCardOptions): (Node | null | false)[] {
  const [gate, ...others] = goal.kind === 'waiting_on_founder' ? goal.waiting_on_founder ?? [] : [];
  const label = goal.kind !== 'goal_met' && goal.bottleneck_label;
  return [
    !!label && h('p', {}, h('span', { class: 'muted' }, 'Bottleneck: '), label),
    gate ? h('p', { class: 'goal-gate' }, h('span', { class: 'muted' }, 'Waits for you: '),
      o.onBoard(gate.id) ? h('button', { class: 'link', type: 'button', 'data-k': 'goal-gate', onclick: () => o.openTask(gate.id) }, gate.title) : gate.title,
      others.length > 0 && h('span', { class: 'muted' }, ` and ${others.length} more`))
      : !!goal.reason && h('p', { class: 'muted small' }, goal.reason.charAt(0).toUpperCase() + goal.reason.slice(1)),
  ];
}

/** The scorecard: objective, diagnosis, stages and limits. */
export function goalCard(goal: GoalDiagnosis, o: GoalCardOptions): HTMLElement {
  if (goal.error) return h('section', { class: 'goal-card' }, h('h3', {}, 'Goal'), h('p', { class: 'form-error' }, `The goal did not load. ${goal.error}`), ...(o.more ?? []));
  const { objective: obj, stages = [], constraints = [] } = goal;
  const pct = goalPercent(goal);
  const name = goalName(goal);
  const open = o.fold?.open ?? true;
  const part = (title: string, side: string, list: HTMLElement) => h('div', { class: 'goal-part' }, h('h4', {}, title, h('span', {}, side)), list);
  return h('section', { class: 'goal-card' },
    h('h3', {}, 'Goal', goalPill(goal)),
    h('p', { class: 'goal-name' }, name),
    h('div', { class: 'goal-bar' }, bar(pct, name, goal.kind === 'goal_met' ? 'done' : ''), h('b', {}, `${Math.round(pct)}%`)),
    obj && obj.target !== null && h('p', { class: 'muted small' }, [`${obj.current === null ? 'No data yet, target' : `${amount(obj.current)} of`} ${amount(obj.target)}`, obj.horizon].filter(Boolean).join(' · ')),
    ...diagnosis(goal, o),
    open && stages.length > 0 && part('Stages', `${stages.filter((s) => s.status === 'met').length} of ${stages.length} met`, h('ul', { class: 'stages' }, ...stages.map((s) => stageRow(s, isBottleneck(goal, s))))),
    open && constraints.length > 0 && part('Limits', '', h('ul', { class: 'limits' }, ...constraints.map(limitRow))),
    ...(open ? o.more ?? [] : []),
    o.fold && h('button', { class: 'fold', type: 'button', 'data-k': 'goal-fold', 'aria-expanded': open ? 'true' : 'false', onclick: () => o.fold!.toggle() }, icon('chevron', 14), open ? 'Show less' : 'Show stages, limits and bets'));
}

// ------------------------------------------------------------------ bets
/** One bet. It opens its task, where the founder decides. The short form names only the stage. */
function betRow(b: BetItem, goal: GoalDiagnosis | null, open: (id: string) => void, short = false): HTMLElement {
  const closed = ['done', 'cancelled'].includes(b.status);
  const chip = b.verdict && (closed || b.status === 'verdict_review') ? h('span', { class: `chip ${VERDICTS[b.verdict] ?? 'quiet'}` }, sentence(b.verdict))
    : closed && h('span', { class: 'chip quiet' }, b.status === 'done' ? 'Closed' : 'Cancelled');
  const plan = [...(closed ? [] : [sentence(b.status)]), ...betPlan(b, goal).slice(0, short ? 1 : undefined)];
  const inner = [h('span', { class: 'row-main' }, h('b', {}, b.title), h('small', {}, ...plan.flatMap((x, i) => [i > 0 && ' · ', h('span', {}, x)]))),
    h('span', { class: 'row-side' }, chip, h('small', {}, age(b.updated_at)))];
  // A very old bet can be gone from the board.
  return b.open ? h('button', { class: 'row bet', type: 'button', 'data-k': `b${b.id}`, onclick: () => open(b.id) }, ...inner) : h('div', { class: 'row static bet' }, ...inner);
}

const count = (n: number, one: string, many: string) => n > 0 && `${n} ${n === 1 ? one : many}`;

/** The bets in the card of a company: how many there are, and the ones that matter now. `all` opens the general manager. */
export function betSummary(groups: BetGroups, goal: GoalDiagnosis | null, open: (id: string) => void, all: (() => void) | null): HTMLElement | null {
  const { needsYou, running, later, closed } = groups;
  const total = needsYou.length + running.length + later.length + closed.length;
  if (!total && !all) return null;
  const shown = [...needsYou.slice(0, 3), ...running.slice(0, 3), ...closed.slice(0, 2)];
  return h('div', { class: 'goal-part' },
    h('h4', {}, 'Bets', h('span', {}, [count(needsYou.length, 'needs you', 'need you'), count(running.length, 'runs', 'run'), count(later.length, 'later', 'later'), count(closed.length, 'closed', 'closed')].filter(Boolean).join(', '))),
    shown.length ? h('div', { class: 'bets' }, ...shown.map((b) => betRow(b, goal, open, true))) : h('p', { class: 'muted small' }, total ? 'No bet runs now.' : 'No bets yet.'),
    all && h('button', { class: 'btn wide', type: 'button', 'data-k': 'all-bets', onclick: all }, icon('gm', 14), 'Open goal and bets'));
}

/** All bets by their place in the lifecycle, for the general manager. */
export function betSections(groups: BetGroups, goal: GoalDiagnosis | null, open: (id: string) => void): HTMLElement[] {
  const part = (title: string, list: BetItem[], empty = '') => (list.length || empty) && h('section', { class: 'bets' }, h('h3', {}, title, list.length > 0 && h('span', {}, list.length)),
    ...(list.length ? list.map((b) => betRow(b, goal, open)) : [h('p', { class: 'muted' }, empty)]));
  return [
    part('Bets that need you', groups.needsYou, 'No bet waits for a decision.'),
    part('Active bets', groups.running, 'No bet runs now.'),
    part('Ideas and parked bets', groups.later),
    part('Recent verdicts', groups.closed, 'No bet is closed yet.'),
  ].filter((x): x is HTMLElement => !!x);
}
