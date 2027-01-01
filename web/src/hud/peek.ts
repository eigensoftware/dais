import { bandTasks, companyOfProject, kindLabel, statusLabel, type Agent, type Company, type CompanyGroup, type Wing } from '../model/company';
import { age, compact, modelName, money, roleName, sentence } from '../model/format';
import { metricsOf, queued, statsOf } from '../model/metrics';
import { withQuota } from '../model/quota';
import { neutralCompany } from '../scene/board';
import type { Selection } from '../scene/world';
import type { MetricItem, ProjectStatsToday, ShippedItem } from '../types';
import { h, icon } from './dom';
import { bandStrip, kpiGrid } from './kpi';
import { closest, thresholds } from './milestones';

/** Long enough that a pointer on its way across the map shows nothing. */
const DELAY = 140;
/** From one section to the next, while the card is open. */
const SWAP = 70;
const LEAVE = 90;
/** The wheel moves the map below the pointer, so wait until it rests. */
const SETTLE = 320;
/** Pixels per millisecond. */
const FAST = 0.7;
const OFFSET = 18;
const MARGIN = 8;
const PEOPLE = 5;
const KPIS = 6;

export interface PeekHost {
  company(): Company | null;
  companyColor(name?: string): string;
  /** True while a dialog or a drawer covers the map. */
  blocked(): boolean;
  /** True while the floor hides names. */
  neutral(): boolean;
}

/** A card next to the pointer that tells what a section does now. It never takes the pointer. */
export class Peek {
  readonly el = h('div', { class: 'peek', role: 'tooltip', hidden: true });
  private target: Selection | null = null;
  private shown: Selection | null = null;
  private timer = 0;
  private pressed = false;
  private at = { x: 0, y: 0, t: 0 };
  private size = { w: 0, h: 0 };

  constructor(private host: PeekHost) {
    addEventListener('pointermove', (e) => {
      const speed = Math.hypot(e.clientX - this.at.x, e.clientY - this.at.y) / Math.max(1, e.timeStamp - this.at.t);
      this.at = { x: e.clientX, y: e.clientY, t: e.timeStamp };
      if (this.shown) this.place();
      // A pointer that crosses a large deck stays over it for a while, but it does not ask about it.
      else if (speed > FAST && this.timer) this.arm(DELAY);
    }, { passive: true });
    addEventListener('pointerdown', () => { this.pressed = true; this.hide(); }, true);
    const lift = () => { this.pressed = false; };
    addEventListener('pointerup', lift, true);
    addEventListener('pointercancel', lift, true);
    addEventListener('blur', () => { this.pressed = false; this.hide(); });
    addEventListener('resize', () => this.hide());
    addEventListener('wheel', () => { this.hide(); this.arm(SETTLE); }, { passive: true, capture: true });
  }

  hover(s: Selection | null): void {
    this.target = s && (s.type === 'company' || s.type === 'wing' || s.type === 'agent' || s.type === 'gong' || s.type === 'coffee' || s.type === 'shipped') ? s : null;
    if (this.target) this.arm(this.shown ? SWAP : DELAY);
    else {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.hide(), LEAVE);
    }
  }

  /** The section is open in the inspector now, or a flight starts. Wait for a new target. */
  dismiss(): void {
    this.target = null;
    this.hide();
  }

  /** New data while the card is open. */
  refresh(): void {
    if (this.shown) this.show();
  }

  private arm(ms: number): void {
    clearTimeout(this.timer);
    if (this.target) this.timer = window.setTimeout(() => this.show(), ms);
  }

  private hide(): void {
    clearTimeout(this.timer);
    this.shown = null;
    this.el.hidden = true;
  }

  private show(): void {
    const c = this.host.company();
    const nodes = c && this.target && !this.pressed && !this.host.blocked() ? this.view(this.target, c) : null;
    if (!nodes) return this.hide();
    this.shown = this.target;
    this.el.replaceChildren(...nodes.filter((n): n is Node => !!n));
    this.el.hidden = false;
    this.size = { w: this.el.offsetWidth, h: this.el.offsetHeight };
    this.place();
  }

  /** Right of the pointer and below it. Change the side at an edge, then stay inside the window. */
  private place(): void {
    const { x, y } = this.at;
    const { w, h: tall } = this.size;
    const side = (p: number, len: number, max: number) => {
      const after = p + OFFSET;
      const v = after + len + MARGIN <= max ? after : p - OFFSET - len;
      return Math.max(MARGIN, Math.min(v, max - len - MARGIN));
    };
    this.el.style.transform = `translate3d(${Math.round(side(x, w, innerWidth))}px, ${Math.round(side(y, tall, innerHeight))}px, 0)`;
  }

  // ------------------------------------------------------------------ views
  private view(s: Selection, c: Company): (Node | null | false)[] | null {
    if (s.type === 'company') { const g = c.companies.find((x) => x.name === s.company); return g ? this.firm(g) : null; }
    if (s.type === 'wing') { const w = c.wings.find((x) => x.name === s.project); return w ? this.wing(w, c) : null; }
    if (s.type === 'agent') { const a = c.agents.get(s.key); return a ? this.agent(a, c) : null; }
    if (s.type === 'gong') return this.gong(c);
    if (s.type === 'coffee') return this.coffee(c);
    if (s.type === 'shipped') return this.shippedWork(s.item, c);
    return null;
  }

  private gong(c: Company): (Node | null | false)[] {
    const open = thresholds(c.milestones.items).filter((m) => !m.reached);
    const next = closest(open);
    const hide = this.host.neutral();
    const where = next && this.companyName(next.company, c);
    return [
      this.head('Milestone Gong', `${open.length} active`, h('i', { class: 'gong-mark' }), this.host.companyColor(next?.company)),
      next ? line('Closest target', hide ? 'A company target' : next.label) : line('No open milestone', 'Click to add one.'),
      !!next && h('div', { class: 'goal-bar' }, h('span', { class: 'track' }, h('i', { style: { width: `${Math.round(next.progress * 100)}%` } })), h('b', {}, `${Math.min(99, Math.round(next.progress * 100))}%`)),
      !!next && c.campus && h('p', { class: 'peek-foot' }, where),
    ];
  }

  private coffee(c: Company): (Node | null | false)[] {
    const jars = withQuota(c.snapshot.t3_usage);
    return [
      this.head('Espresso bar', 'Provider quotas', null, 'var(--brass)'),
      ...jars.map((p) => {
        const left = Math.round(Math.max(0, Math.min(100, p.quota!.min_remaining_pct)));
        return h('div', { class: 'peek-quota' }, h('span', {}, p.label), h('span', { class: `t3-qbar ${p.quota!.status}` }, h('span', { class: 't3-qbar-track' }, h('i', { style: { width: `${left}%` } }))), h('b', {}, `${left}% left`));
      }),
      !jars.length && line('Empty jars', 'No provider reports a quota.'),
    ];
  }

  private shippedWork(x: ShippedItem, c: Company): (Node | null | false)[] {
    const hide = this.host.neutral();
    return [
      this.head(hide ? 'Shipped work' : x.title, '', h('i', { class: 'kind' }, icon('end', 14)), this.host.companyColor(x.company)),
      h('p', { class: 'peek-foot' }, hide ? 'Task' : x.id, h('span', {}, `Shipped ${age(x.shipped_at)} ago`)),
      h('p', { class: 'peek-foot' }, this.companyName(x.company, c)),
    ];
  }

  private companyName(name: string, c: Company): string {
    return this.host.neutral() ? neutralCompany(name, c.companies.map((g) => g.name)) : name;
  }

  private firm(g: CompanyGroup): (Node | null | false)[] {
    const waiting = g.wings.reduce((n, w) => n + queued(w).length, 0);
    return [
      this.head(g.name, `${g.prosperity.label} · ${g.wings.length} ${g.wings.length === 1 ? 'department' : 'departments'}`, h('i', { class: 'swatch' }), this.host.companyColor(g.name)),
      (g.running + g.gates.length + waiting > 0) && bandStrip({ running: g.running, gates: g.gates.length, queued: waiting }, true),
      people(g.agents, g.wings.length > 1),
      today(statsOf(g.wings)),
      numbers(g.wings.flatMap((w) => metricsOf(w.project))),
    ];
  }

  private wing(w: Wing, c: Company): (Node | null | false)[] {
    const p = w.project;
    const live = w.agents.some((a) => a.run);
    const last = p.recent_runs?.[0];
    const tick = p.last_tick;
    const band = (label: string, n: number, cls = '') => h('div', { class: n ? cls : 'none' }, h('dt', {}, label), h('dd', {}, n));
    return [
      this.head(w.name, kindLabel[w.kind], h('i', { class: 'kind' }, icon(w.kind === 'ops' ? 'pulse' : w.kind, 14)), this.host.companyColor(companyOfProject(c, w.name)?.name)),
      p.stage_goal ? h('p', { class: 'peek-goal' }, p.stage_goal) : null,
      h('dl', { class: 'peek-bands' },
        band('Needs you', w.gates.length, 'gate'), band('Queued', queued(w).length), band('Waiting', bandTasks(p, 'WAITING').length), band('Done', bandTasks(p, 'ARCHIVE').length + bandTasks(p, 'DONE').length)),
      people(w.agents, false),
      !live && (tick ? line('Last tick', `${tick.text}${tick.age_min >= 1 ? ` (${Math.round(tick.age_min)}m ago)` : ''}`)
        : last ? line('Last run', `${roleName(last.agent)}, ${age(last.started_at)} ago. ${last.summary ?? sentence(last.status)}`) : line('Idle', 'No runs yet.')),
      today(statsOf([w])),
      numbers(metricsOf(p)),
    ];
  }

  private agent(a: Agent, c: Company): (Node | null | false)[] {
    const last = a.runs[0];
    const waiting = a.tasks.filter((t) => t.id !== a.taskId).length;
    // The newest step is the live line, so the list shows the two before it.
    const steps = (a.run?.events ?? []).filter((e) => e.message !== a.activity).slice(-2).reverse();
    return [
      this.head(roleName(a.role), a.project, null, this.host.companyColor(companyOfProject(c, a.project)?.name)),
      h('div', { class: 'chips' }, h('span', { class: `status ${a.status}` }, statusLabel[a.status]), a.model && h('span', { class: 'chip' }, modelName(a.model)), a.provider && h('span', { class: 'chip quiet' }, a.provider)),
      a.pendingApproval && line('Permission in T3', a.pendingApproval.kind === 'command' ? 'Waiting for command approval' : 'Waiting for approval'),
      a.run && h('p', { class: 'peek-now' }, a.activity || 'Working'),
      steps.length > 0 && h('ul', { class: 'peek-steps' }, ...steps.map((e) => h('li', {}, h('span', {}, e.message), h('time', {}, age(e.ts))))),
      a.gateTasks.length > 0 && line('Waits for you', a.gateTasks[0].title),
      a.status === 'blocked' && line('Blocked by', a.tasks[0]?.blocked_on ?? 'another task'),
      !a.run && (last ? line(`Last run, ${age(last.started_at)} ago`, last.summary || sentence(last.status)) : line('Last run', 'None yet.')),
      h('p', { class: 'peek-foot' }, waiting ? `${waiting} in the queue` : 'Nothing in the queue', a.run && h('span', {}, `Started ${age(a.run.since)} ago`)),
    ];
  }

  private head(title: string, sub: string, mark: Node | null, color: string): Node {
    return h('header', { style: { '--co': color } }, mark, h('b', {}, title), h('span', {}, sub));
  }
}

const line = (label: string, text: string) => h('p', { class: 'peek-line' }, h('span', {}, label), text);

function people(agents: Agent[], where: boolean): Node | null {
  const live = agents.filter((a) => a.run);
  if (!live.length) return null;
  return h('ul', { class: 'peek-people' }, ...live.slice(0, PEOPLE).map((a) => h('li', {},
    h('i', { class: 'dot running' }), h('span', {}, h('b', {}, roleName(a.role)), where && h('em', {}, a.project), h('small', {}, a.activity || 'Working')))),
  live.length > PEOPLE && h('li', { class: 'muted' }, `and ${live.length - PEOPLE} more`));
}

function today(s: ProjectStatsToday | null): Node | null {
  if (!s) return null;
  if (!s.runs) return h('p', { class: 'peek-foot' }, 'No runs today');
  const cell = (value: string, unit: string) => h('span', {}, h('b', {}, value), ` ${unit}`);
  return h('p', { class: 'peek-today' }, cell(String(s.runs), s.runs === 1 ? 'run today' : 'runs today'), cell(compact(s.tokens), 'tokens'), s.cost_usd !== null && cell(money(s.cost_usd), 'cost'));
}

const numbers = (items: MetricItem[]) => (items.length ? kpiGrid(items.slice(0, KPIS)) : null);
