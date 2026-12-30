import { statusLabel, type Agent, type Company, type CompanyGroup } from '../model/company';
import { age, modelName, roleName, sentence } from '../model/format';
import { headlines } from '../model/metrics';
import { companyColor } from '../scene/themes';
import type { Selection } from '../scene/world';
import type { ThemeName } from '../types';
import { h, icon, liveSlot } from './dom';
import { feedRow, type FeedLog } from './feed';
import { kpiChip } from './kpi';

type Tab = 'roster' | 'feed';

export interface OpsHost {
  company(): Company | null;
  selection(): Selection | null;
  theme(): ThemeName;
  log: FeedLog;
  select(s: Selection): void;
  close(): void;
}

/** The drawer on the left: everybody on the payroll, and what they do now. */
export class OpsDrawer {
  readonly el = h('aside', { class: 'ops', 'aria-label': 'Live ops', hidden: true });
  private tab: Tab = 'roster';
  private scope: { company: string | null; project: string | null } = { company: null, project: null };
  private tabs = h('div', { class: 'seg', role: 'tablist' });
  private query = h('input', { type: 'text', class: 'filter', placeholder: 'Filter agents, tasks, companies…', 'aria-label': 'Filter agents, tasks and companies', spellcheck: 'false', autocomplete: 'off' });
  private pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Company' });
  private body = h('div', { class: 'ops-body' });
  private paint = liveSlot(this.body);
  private signature = '';
  private known = new Set<string>();
  private closing = 0;
  private shown = false;

  constructor(private host: OpsHost) {
    this.query.addEventListener('input', () => this.refresh(true));
    this.query.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (this.query.value) { this.query.value = ''; this.refresh(true); } else this.query.blur();
    });
    this.el.append(
      h('header', {}, this.tabs, h('button', { class: 'icon-btn', type: 'button', title: 'Close (F)', 'aria-label': 'Close', onclick: () => host.close() }, icon('close'))),
      h('label', { class: 'search' }, icon('search', 14), this.query), this.pills, this.body);
  }

  get open(): boolean { return this.shown; }

  toggle(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    clearTimeout(this.closing);
    if (on) {
      this.el.hidden = false;
      this.refresh(true);
      requestAnimationFrame(() => this.el.classList.add('open'));
    } else {
      this.el.classList.remove('open');
      this.closing = window.setTimeout(() => { this.el.hidden = true; }, 320);
    }
  }

  search(): void {
    this.query.focus();
    this.query.select();
  }

  reset(): void {
    this.scope = { company: null, project: null };
    this.known.clear();
    this.signature = '';
  }

  refresh(force = false): void {
    const c = this.host.company();
    if (!this.shown || !c) return;
    const q = this.query.value.trim().toLowerCase();
    const minute = Math.floor(Date.now() / 60_000);
    const sig = JSON.stringify([this.tab, q, this.scope, this.host.theme(), minute, this.host.selection(), this.tab === 'roster'
      ? c.wings.map((w) => [w.name, w.project.metrics?.items, w.company, w.agents.map((a) => [a.role, a.status, a.activity, a.model, a.gateTasks.length, a.runs[0]?.id, q && a.tasks.map((t) => t.title)])])
      : [this.host.log.events[0]?.id ?? this.host.log.events[0]?.ts, this.host.log.events.length]]);
    if (!force && sig === this.signature) return;
    this.signature = sig;
    this.paintTabs(c);
    this.paint(() => (this.tab === 'roster' ? this.roster(c, q) : this.feed(c, q)), this.tab === 'feed');
  }

  private paintTabs(c: Company): void {
    const tab = (id: Tab, label: string) => h('button', { type: 'button', role: 'tab', 'aria-selected': id === this.tab ? 'true' : 'false', onclick: () => { this.tab = id; this.body.scrollTop = 0; this.refresh(true); } }, label);
    this.tabs.replaceChildren(tab('roster', 'Roster'), tab('feed', 'Live feed'));
    this.pills.hidden = this.tab !== 'feed' || (!c.campus && c.wings.length < 2);
    if (this.pills.hidden) return;
    const pill = (label: string, on: boolean, act: () => void, color?: string) =>
      h('button', { type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: () => { act(); this.body.scrollTop = 0; this.refresh(true); } }, color && h('i', { class: 'swatch', style: { '--co': color } }), label);
    const { company, project } = this.scope;
    const group = c.campus ? c.companies.find((g) => g.name === company) : c.companies[0];
    this.pills.replaceChildren(
      pill('All', !company && !project, () => { this.scope = { company: null, project: null }; }),
      ...(c.campus ? c.companies.map((g) => pill(g.name, company === g.name, () => { this.scope = { company: company === g.name ? null : g.name, project: null }; }, this.color(g.name))) : []),
      ...(group && group.wings.length > 1 ? group.wings.map((w) => pill(w.name, project === w.name, () => { this.scope = { company, project: project === w.name ? null : w.name }; })) : []));
  }

  private color = (name?: string): string => {
    const g = this.host.company()?.companies.find((x) => x.name === name);
    return companyColor(this.host.theme(), g?.index ?? 0);
  };

  // ------------------------------------------------------------------ roster
  private roster(c: Company, q: string): Node[] {
    const out = c.companies.map((g) => this.group(g, q)).filter(Boolean) as Node[];
    return out.length ? out : [h('p', { class: 'empty' }, q ? `Nobody and nothing matches “${this.query.value.trim()}”.` : 'No projects yet.')];
  }

  private group(g: CompanyGroup, q: string): Node | null {
    const hit = (...xs: (string | null | undefined)[]) => !q || xs.some((x) => x?.toLowerCase().includes(q));
    const all = hit(g.name);
    const s = this.host.selection();
    const wings = g.wings.map((w) => {
      const whole = all || hit(w.name, w.kind);
      const rows = w.agents.flatMap((a) => {
        // A task belongs to the person who has it now, so show it below that person.
        const tasks = q ? [...a.gateTasks, ...a.tasks].filter((t, i, list) => hit(t.title, t.id) && list.indexOf(t) === i).slice(0, 3) : [];
        if (!whole && !tasks.length && !hit(a.role, roleName(a.role), a.activity, a.model, modelName(a.model), statusLabel[a.status])) return [];
        return [this.agent(a, s?.type === 'agent' && s.key === a.key), ...tasks.map((t) => h('button', { class: 'member task', type: 'button', 'data-k': `t${t.id}`, onclick: () => this.host.select({ type: 'task', task: t.id }) },
          h('span', { class: `prio-bar ${t.priority}` }), h('span', { class: 'member-main' }, h('b', {}, t.title), h('small', {}, `${t.id}, ${sentence(t.status).toLowerCase()}`))))];
      });
      if (!rows.length) return null;
      return h('div', { class: 'team' },
        h('button', { class: 'team-head', type: 'button', 'data-k': `w${w.name}`, 'aria-current': s?.type === 'wing' && s.project === w.name ? 'true' : null, onclick: () => this.host.select({ type: 'wing', project: w.name }) }, w.name),
        ...rows);
    }).filter(Boolean) as Node[];
    if (!wings.length) return null;
    const kpis = q ? [] : headlines(g.wings, 2);
    return h('section', { class: 'firm', style: { '--co': this.color(g.name) } },
      h('button', { class: 'firm-head', type: 'button', 'data-k': `c${g.name}`, 'aria-current': s?.type === 'company' && s.company === g.name ? 'true' : null, onclick: () => this.host.select({ type: 'company', company: g.name }) },
        h('i', { class: 'swatch' }), h('b', {}, g.name), counts(g)),
      kpis.length > 0 && h('div', { class: 'firm-kpis' }, ...kpis.map(kpiChip)),
      ...wings);
  }

  private agent(a: Agent, current: boolean): Node {
    const last = a.runs[0];
    const line = a.pendingApproval ? (a.pendingApproval.kind === 'command' ? 'Needs command approval in T3' : 'Needs permission in T3')
      : a.status === 'running' ? a.activity || 'Working'
      : a.status === 'gate' ? `Waits for you: ${a.gateTasks[0]?.title ?? ''}`
        : a.status === 'idle' ? (last ? last.summary || sentence(last.status) : 'No runs yet') : statusLabel[a.status];
    const gateCount = a.gateTasks.length + (a.pendingApproval ? 1 : 0);
    return h('button', { class: 'member', type: 'button', 'data-k': `a${a.key}`, 'aria-current': current ? 'true' : null, onclick: () => this.host.select({ type: 'agent', key: a.key }) },
      h('span', { class: `dot ${a.status}`, title: statusLabel[a.status] }),
      h('span', { class: 'member-main' },
        h('span', { class: 'member-top' }, h('b', {}, roleName(a.role)), a.model && h('span', { class: 'model' }, modelName(a.model)), gateCount > 0 && h('em', { class: 'gate-badge', title: a.pendingApproval ? 'Needs permission in T3' : 'Decisions for you' }, gateCount)),
        h('small', { title: line }, line)),
      h('time', {}, a.run ? age(a.run.since) : last ? age(last.started_at) : ''));
  }

  // ------------------------------------------------------------------ feed
  private feed(c: Company, q: string): Node[] {
    const { company, project } = this.scope;
    const list = this.host.log.events.filter((e) => (!company || e.company === company) && (!project || e.project === project)
      && (!q || [e.message, e.agent, e.project, e.company, e.task_id].some((x) => x?.toLowerCase().includes(q)))).slice(0, 120);
    if (!list.length) return [h('p', { class: 'empty' }, q || company || project ? 'No event matches this filter.' : 'Nothing happened yet. Steps appear here when a run starts.')];
    const first = !this.known.size;
    const rows: Node[] = [];
    let day = '';
    for (const e of list) {
      const id = String(e.id ?? e.ts + e.message);
      const d = new Date(`${e.ts.replace(' ', 'T')}Z`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      if (d !== day && day) rows.push(h('h4', { class: 'day' }, d));
      day = d;
      rows.push(feedRow(e, c, (s) => this.host.select(s), this.color, !first && !this.known.has(id)));
      this.known.add(id);
    }
    return rows;
  }
}

export function counts(g: { running: number; gates: { length: number } }): HTMLElement {
  return h('span', { class: 'counts' },
    g.running > 0 && h('span', { class: 'run', title: `${g.running} running` }, h('i', {}), g.running),
    g.gates.length > 0 && h('span', { class: 'gate', title: `${g.gates.length} need you` }, h('i', {}), g.gates.length));
}
