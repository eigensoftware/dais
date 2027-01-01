import type { Company, CompanyGroup } from '../model/company';
import { age, sentence } from '../model/format';
import { metricsOf } from '../model/metrics';
import type { Comparator, DataSource, GoalDiagnosis, GoalStage, MilestoneItem } from '../types';
import { h, icon, liveSlot, toast } from './dom';

/** What the gong stands for: the goal of each company, the milestones on the way, and the times that it rang. */

export interface MilestoneHost {
  source(): DataSource;
  company(): Company | null;
  companyColor(name?: string): string;
  /** Ring the gong without a milestone. Null hides the button. */
  testGong: ((company?: string) => void) | null;
}

const OPS: [Comparator, string][] = [['>=', 'at least'], ['<=', 'at most'], ['>', 'more than'], ['<', 'less than'], ['==', 'exactly']];
/** The entry of the metric list that opens a text field. */
const OTHER = '#other';
const RECENT = 8;

const KINDS: Record<string, [label: string, tone: string]> = {
  goal_met: ['Goal met', 'good'], bottleneck: ['Bottleneck', 'warn'], waiting_on_founder: ['Waits for you', 'warn'],
  unmeasured: ['No data yet', 'quiet'], constraint_breach: ['Limit broken', 'bad'],
};

// ------------------------------------------------------------------ words and numbers
/** `$7,500`, `7.4%` or `24 mo`. */
export function amount(n: number | null | undefined, unit?: string | null): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'no data';
  const text = n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const u = (unit ?? '').trim();
  if (/^(\$|usd|dollars?)$/i.test(u)) return `$${text}`;
  if (/^(%|percent|pct)$/i.test(u)) return `${text}%`;
  return u ? `${text} ${u}` : text;
}

const percent = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 100);
/** A milestone that is not there yet never shows 100%. */
const share = (m: MilestoneItem) => (m.reached ? 100 : Math.min(99, percent(m.progress)));

function distance(m: MilestoneItem): string {
  if (m.op === '>=' || m.op === '>') return `${amount(m.current, /^(\$|%|usd)$/i.test(m.unit ?? '') ? m.unit : null)} of ${amount(m.target, m.unit)}`;
  return `${amount(m.current, m.unit)} now, target ${OPS.find(([op]) => op === m.op)?.[1] ?? m.op} ${amount(m.target, m.unit)}`;
}

/** The open milestone that is nearest to its target. */
export const closest = (items: MilestoneItem[]): MilestoneItem | undefined => items.filter((m) => !m.reached).sort((a, b) => b.progress - a.progress)[0];

/** The milestones that the list shows: all custom ones, and the next shipped count of each company. */
const tracked = (items: MilestoneItem[]) => items.filter((m) => m.source === 'custom' || (m.source === 'shipped' && !m.reached))
  .sort((a, b) => Number(a.reached) - Number(b.reached) || b.progress - a.progress);

/** `10,000`, `$7.5k` and `99.9%` are all numbers for a person. */
function parseTarget(text: string): number | null {
  const m = /^\$?\s*(-?[\d,]*\.?\d+)\s*([kmb])?\s*%?$/i.exec(text.trim());
  const n = m ? Number(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase()] ?? 1) : NaN;
  return Number.isFinite(n) ? n : null;
}

const unitOf = (value: string): string | null => (value.includes('$') ? '$' : value.trim().endsWith('%') ? '%' : null);

// ------------------------------------------------------------------ parts
const bar = (pct: number, label: string, cls = '') => h('span', { class: `track ${cls}`, role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(pct) }, h('i', { style: { width: `${Math.max(0, Math.min(100, pct))}%` } }));

export function goalPill(goal: GoalDiagnosis): HTMLElement {
  const [label, tone] = goal.status === 'draft' ? ['Draft', 'quiet'] : KINDS[goal.kind ?? ''] ?? [sentence(goal.kind ?? goal.status ?? 'unmeasured'), 'quiet'];
  return h('span', { class: `chip ${tone}` }, label);
}

const goalPercent = (goal: GoalDiagnosis) => goal.objective?.progress_pct ?? 0;

function stageRow(s: GoalStage): HTMLElement {
  const met = s.status === 'met';
  const now = met || s.status === 'in_progress' ? `${amount(s.current)} of ${amount(s.target)}` : s.status === 'stale' ? 'Old data' : 'No data';
  return h('li', { class: met ? 'met' : s.status }, h('span', { class: 'tick', 'aria-hidden': 'true' }, met && icon('end', 11)), h('span', {}, s.label), h('span', { class: 'sr' }, met ? ' is met' : ' is open'), h('em', {}, now));
}

/** The short card at the top of a company. */
export function goalCard(goal: GoalDiagnosis): HTMLElement {
  const bets = goal.bets?.active.length ?? 0;
  const pct = goalPercent(goal);
  const name = goal.objective?.name || 'Goal';
  return h('section', { class: 'goal-card' },
    h('h3', {}, 'Goal Engine', goalPill(goal)),
    h('p', { class: 'goal-name' }, name),
    h('div', { class: 'goal-bar' }, bar(pct, name, goal.kind === 'goal_met' ? 'done' : ''), h('b', {}, `${Math.round(pct)}%`)),
    h('p', { class: 'muted small' }, [
      goal.kind === 'goal_met' ? 'Goal met' : goal.bottleneck_label ? `Bottleneck: ${goal.bottleneck_label}` : goal.reason,
      `${bets} active ${bets === 1 ? 'bet' : 'bets'}`,
    ].filter(Boolean).join(' · ')));
}

/** One line that leads to the gong. */
export function milestoneRow(g: CompanyGroup, open: () => void): HTMLElement | null {
  const items = g.milestones;
  if (!items.length) return null;
  const next = closest(items);
  return h('button', { class: 'row milestones-row', type: 'button', 'data-k': 'milestones', onclick: open },
    h('span', { class: 'gong-mark', 'aria-hidden': 'true' }),
    h('span', { class: 'row-main' }, h('b', {}, 'Milestones'), h('small', {}, next ? `Next: ${next.label}, ${share(next)}%` : 'All of them are reached')),
    h('span', { class: 'row-side' }, `${items.filter((m) => m.reached).length}/${items.length} reached`));
}

// ------------------------------------------------------------------ the panel of the gong
/** It stays in the page while the numbers change, so a form that is half full keeps its text and its focus. */
export class MilestonePanel {
  readonly el: HTMLElement;
  private sub = h('p', { class: 'muted' });
  private goals = h('div', { class: 'slot' });
  private list = h('div', { class: 'slot' });
  private recent = h('div', { class: 'slot' });
  private paint = { goals: liveSlot(this.goals), list: liveSlot(this.list), recent: liveSlot(this.recent) };
  private shown: Record<string, string> = {};

  private firm = h('select', { 'aria-label': 'Company', onchange: () => this.fillMetrics(true) });
  private metric = h('select', { 'aria-label': 'Metric', onchange: () => this.hint() });
  private key = h('input', { type: 'text', placeholder: 'weekly_signups', 'aria-label': 'Key of the metric', autocomplete: 'off', spellcheck: 'false' });
  private op = h('select', { 'aria-label': 'Comparison' }, ...OPS.map(([op, label]) => h('option', { value: op }, label)));
  private target = h('input', { type: 'text', inputmode: 'decimal', placeholder: '10,000', 'aria-label': 'Target', autocomplete: 'off' });
  private label = h('input', { type: 'text', placeholder: 'What it means to you', 'aria-label': 'Label', autocomplete: 'off', maxlength: 90 });
  private now = h('p', { class: 'muted small' });
  private error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  private submit = h('button', { class: 'btn primary', type: 'submit' }, icon('plus', 14), 'Add milestone');
  private busy = false;

  constructor(private host: MilestoneHost) {
    const field = (label: string, control: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), control);
    const form = h('form', { class: 'milestone-form', novalidate: true, onsubmit: (e: Event) => { e.preventDefault(); void this.add(); } },
      h('div', { class: 'field-row' }, field('Company', this.firm), field('Metric', this.metric)),
      this.keyField,
      h('div', { class: 'field-row' }, field('Ring when it is', this.op), field('Target', this.target)),
      field('Label (optional)', this.label), this.now, this.error, this.submit);
    this.keyField.append(h('span', {}, 'Key of the metric'), this.key);
    this.el = h('div', { class: 'gong-panel' },
      h('header', { class: 'insp-head' }, h('h2', {}, 'Milestones and goals'), this.sub),
      this.goals, this.list,
      h('section', {}, h('h3', {}, 'Add a milestone'), form),
      this.recent,
      this.test);
  }
  private keyField = h('label', { class: 'field', hidden: true });
  private test = h('button', { class: 'btn wide', type: 'button', onclick: () => this.host.testGong?.(this.firm.value || undefined) }, 'Test the gong');

  /** Start with the company that the founder looked at before. */
  open(company: string | null): void {
    this.fillFirms();
    if (company && [...this.firm.options].some((o) => o.value === company)) this.firm.value = company;
    this.fillMetrics(true);
    this.error.hidden = true;
    this.update();
  }

  /** Draw only the parts that changed. */
  update(): void {
    const c = this.host.company();
    if (!c) return;
    this.fillFirms();
    this.fillMetrics(false);
    this.test.hidden = !this.host.testGong;
    const { items, recent_celebrations: rang } = c.milestones;
    const goals = c.companies.filter((g) => g.goal);
    const rows = tracked(items);
    const open = items.filter((m) => !m.reached).length;
    this.sub.textContent = items.length ? `${open} ${open === 1 ? 'milestone is' : 'milestones are'} ahead. The gong rings when one is reached.` : 'The gong rings when a company reaches a milestone.';
    const minute = Math.floor(Date.now() / 60_000);
    this.draw('goals', [goals.map((g) => [g.name, g.goal?.error, g.goal?.objective, g.goal?.kind, g.goal?.reason, g.goal?.status, g.goal?.stages])], () =>
      (goals.length ? [h('section', {}, h('h3', {}, 'Objectives'), h('div', { class: 'cards' }, ...goals.map((g) => this.goal(g))))] : []));
    this.draw('list', rows, () => [h('section', {}, h('h3', {}, 'Milestones', rows.length > 0 && h('span', {}, `${rows.filter((m) => m.reached).length} of ${rows.length} reached`)),
      ...(rows.length ? rows.map((m) => this.row(m, c.campus)) : [h('p', { class: 'muted' }, 'No milestones yet. Add the first one below.')]))]);
    this.draw('recent', [rang, minute], () => [h('section', {}, h('h3', {}, 'Recent celebrations'),
      ...(rang.length ? [h('ol', { class: 'rang' }, ...rang.slice(0, RECENT).map((r) => h('li', { style: { '--co': this.host.companyColor(r.company) } },
        h('i', { class: 'swatch' }), h('span', {}, h('b', {}, r.label), h('small', {}, r.company)), h('time', { title: `${r.celebrated_at} UTC` }, `${age(r.celebrated_at)} ago`))))]
        : [h('p', { class: 'muted' }, 'The gong did not ring yet.')]))]);
  }

  private draw(part: 'goals' | 'list' | 'recent', data: unknown, nodes: () => Node[]): void {
    const key = JSON.stringify(data);
    if (key === this.shown[part]) return;
    this.shown[part] = key;
    this.paint[part](nodes);
  }

  private goal(g: CompanyGroup): HTMLElement {
    const goal = g.goal!;
    const style = { '--co': this.host.companyColor(g.name) };
    const head = h('header', {}, h('i', { class: 'swatch' }), h('span', {}, g.name), !goal.error && goalPill(goal));
    if (goal.error) return h('article', { class: 'goal-block', style }, head, h('p', { class: 'form-error' }, `The goal did not load. ${goal.error}`));
    const pct = goalPercent(goal);
    const name = goal.objective?.name || 'Goal';
    return h('article', { class: 'goal-block', style }, head,
      h('p', { class: 'goal-name' }, name),
      h('div', { class: 'goal-bar' }, bar(pct, name, goal.kind === 'goal_met' ? 'done' : ''), h('b', {}, `${Math.round(pct)}%`)),
      goal.reason && h('p', { class: 'muted small' }, goal.reason),
      !!goal.stages?.length && h('ul', { class: 'stages' }, ...goal.stages.map(stageRow)));
  }

  private row(m: MilestoneItem, campus: boolean): HTMLElement {
    const { id } = m;
    return h('div', { class: `milestone ${m.reached ? 'reached' : ''}` },
      h('b', {}, m.label),
      m.reached ? h('span', { class: 'chip good' }, 'Reached') : h('span', { class: 'pct' }, `${share(m)}%`),
      m.source === 'custom' && id !== null ? h('button', { class: 'icon-btn', type: 'button', title: 'Remove this milestone', 'aria-label': `Remove the milestone ${m.label}`, 'data-k': `x${m.key}`, onclick: () => void this.remove(id, m.label) }, icon('close', 12)) : h('span', {}),
      bar(share(m), m.label, m.reached ? 'done' : ''),
      h('small', {}, [campus && m.company, distance(m)].filter(Boolean).join(' · ')));
  }

  // ------------------------------------------------------------------ the form
  private group(): CompanyGroup | undefined {
    return this.host.company()?.companies.find((g) => g.name === this.firm.value);
  }

  /** Put the options in only when they changed: an open list must not close. */
  private options(el: HTMLSelectElement, list: [value: string, label: string][]): void {
    const key = JSON.stringify(list);
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    const was = el.value;
    el.replaceChildren(...list.map(([value, label]) => h('option', { value }, label)));
    if (list.some(([value]) => value === was)) el.value = was;
  }

  private fillFirms(): void {
    this.options(this.firm, (this.host.company()?.companies ?? []).map((g) => [g.name, g.name]));
  }

  private metrics() {
    return (this.group()?.wings ?? []).flatMap((w) => metricsOf(w.project).map((m) => ({ ...m, project: w.name, id: `${w.name}/${m.key}` })));
  }

  private fillMetrics(fresh: boolean): void {
    const list = this.metrics();
    this.options(this.metric, [...list.map((m): [string, string] => [m.id, `${m.label}, ${m.project}`]), [OTHER, 'Another metric…']]);
    if (fresh) this.metric.value = list[0]?.id ?? OTHER;
    this.hint();
  }

  private hint(): void {
    const other = this.metric.value === OTHER;
    const m = this.metrics().find((x) => x.id === this.metric.value);
    this.keyField.hidden = !other;
    this.now.textContent = m ? `${m.label} is ${m.value} now.` : 'The gong waits until a project reports this key.';
  }

  private async add(): Promise<void> {
    const source = this.host.source();
    const known = this.metrics().find((m) => m.id === this.metric.value);
    // `project/key` names the project too.
    const typed = this.key.value.trim();
    const owner = this.group()?.wings.find((w) => typed.startsWith(`${w.name}/`))?.name ?? null;
    const metric_key = known?.key ?? (owner ? typed.slice(owner.length + 1) : typed);
    const target = parseTarget(this.target.value);
    const fail = (text: string, at?: HTMLElement) => { this.error.textContent = text; this.error.hidden = false; at?.focus(); };
    this.error.hidden = true;
    if (!metric_key) return fail('Type the key of the metric.', this.key);
    if (target === null) return fail('Type the target as a number, for example 10,000.', this.target);
    if (!source.addMilestone) return fail('This server cannot store milestones.');
    if (this.busy) return;
    this.busy = this.submit.disabled = true;
    try {
      const label = this.label.value.trim();
      await source.addMilestone({
        company: this.firm.value, project: known?.project ?? owner, metric_key, op: this.op.value as Comparator, target,
        unit: known ? unitOf(known.value) : null, ...(label ? { label } : {}),
      });
      toast('Milestone added. The gong rings when it is reached.');
      this.target.value = this.label.value = this.key.value = '';
      this.update();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      this.busy = this.submit.disabled = false;
    }
  }

  private async remove(id: number, label: string): Promise<void> {
    try {
      const source = this.host.source();
      if (!source.deleteMilestone) throw new Error('This server cannot remove milestones.');
      await source.deleteMilestone(id);
      toast(`Removed “${label}”.`);
      this.update();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  }
}

// ------------------------------------------------------------------ the news
/** Milliseconds on the screen. A pointer or the keyboard on the banner holds it. */
const BANNER_TIME = 9000;

/** A calm line at the top of the floor while the gong sounds. */
export class CelebrationBanner {
  readonly el = h('div', { class: 'celebration', role: 'status', 'aria-live': 'polite', hidden: true });
  private timer = 0;
  private held = false;

  /** `moved` runs when it comes and when it goes. */
  constructor(private inspect: () => void, private moved: () => void) {
    const hold = (on: boolean) => () => { this.held = on; if (!on && !this.el.hidden) this.arm(BANNER_TIME / 3); };
    this.el.addEventListener('pointerenter', hold(true));
    this.el.addEventListener('pointerleave', hold(false));
    this.el.addEventListener('focusin', hold(true));
    this.el.addEventListener('focusout', hold(false));
  }

  show(company: string, label: string, color: string): void {
    this.el.style.setProperty('--co', color);
    this.el.replaceChildren(
      h('span', { class: 'gong-mark', 'aria-hidden': 'true' }),
      h('span', { class: 'what' }, h('b', {}, label), h('small', {}, h('i', { class: 'swatch' }), company)),
      h('button', { class: 'more', type: 'button', onclick: () => { this.hide(); this.inspect(); } }, 'View milestones'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss', onclick: () => this.hide() }, icon('close', 13)));
    this.el.hidden = false;
    this.el.classList.remove('gone', 'in');
    void this.el.offsetWidth;
    this.el.classList.add('in');
    this.held = false;
    this.arm(BANNER_TIME);
    this.moved();
  }

  hide(): void {
    clearTimeout(this.timer);
    this.el.hidden = true;
    this.moved();
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (this.held) return;
      this.el.classList.add('gone');
      this.timer = window.setTimeout(() => this.hide(), 700);
    }, ms);
  }
}
