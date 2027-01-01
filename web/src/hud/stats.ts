import type { DataSource, Settings, T3UsageSnapshot } from '../types';
import type { Company } from '../model/company';
import { compact, duration, modelName, money, roleName, sentence, words } from '../model/format';
import type { Selection } from '../scene/world';
import { defaultTimelineWindow, gatesTable, machineDiagram, timeline, tokensChart } from './charts';
import { h, icon } from './dom';
import { budgetBar, providerCard } from './quotas';

type Tab = 'activity' | 'machines' | 'cast';
const TABS: [Tab, string][] = [['activity', 'Activity'], ['machines', 'State machines'], ['cast', 'Cast and settings']];

/** The analytics drawer. It rises from the bottom and leaves the top bar in reach. */
export class StatsDrawer {
  readonly el = h('section', { class: 'drawer', 'aria-label': 'Analytics', hidden: true });
  private tab: Tab = 'activity';
  private project: string | null = null;
  private runWin: 1 | 3 | 24 | null = null;
  private runCompany: string | null = null;
  private content = h('div', { class: 'drawer-body' });
  private tabs = h('div', { class: 'seg', role: 'tablist' });
  private token = 0;
  private timer = 0;

  constructor(private host: { source(): DataSource; company(): Company | null; select(s: Selection): void; closed(): void }) {
    this.el.append(h('header', {}, h('h2', {}, 'Analytics'), this.tabs, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => this.toggle(false) }, icon('close'))), this.content);
  }

  get open(): boolean { return !this.el.hidden; }

  toggle(on = !this.open): void {
    clearInterval(this.timer);
    if (!on) {
      if (!this.open) return;
      this.el.classList.remove('open');
      setTimeout(() => { this.el.hidden = true; }, 300);
      this.host.closed();
      return;
    }
    this.el.hidden = false;
    document.body.classList.add('stats-open');
    requestAnimationFrame(() => this.el.classList.add('open'));
    this.render();
    this.timer = window.setInterval(() => { if (this.tab === 'activity' && !this.content.querySelector('details[open]') && !this.content.contains(document.activeElement)) this.render(true); }, 20_000);
  }

  reload(): void { if (this.open) this.render(); }

  /** Patch the live T3 Usage block in place on every SSE snapshot without re-fetching charts. */
  onSnapshot(): void {
    if (!this.open || this.tab !== 'activity') return;
    const box = this.content.querySelector('.t3-live-usage');
    const u = this.host.company()?.snapshot.t3_usage;
    if (!box || !u?.available) return;
    box.replaceChildren(...this.buildT3UsageContent(u));
  }

  private render(quiet = false): void {
    this.tabs.replaceChildren(...TABS.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': id === this.tab ? 'true' : 'false', onclick: () => { this.tab = id; this.render(); } }, label)));
    const token = ++this.token;
    if (!quiet) this.content.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    const view = this.tab === 'activity' ? this.activity() : this.tab === 'machines' ? this.machines() : this.cast();
    view.then((nodes) => { if (token === this.token) this.content.replaceChildren(...nodes); },
      (e: Error) => { if (token === this.token) this.content.replaceChildren(h('p', { class: 'form-error' }, `The data did not load. ${e.message}`), h('button', { class: 'btn', type: 'button', onclick: () => this.render() }, 'Try again')); });
  }

  private buildT3UsageContent(u: T3UsageSnapshot): Node[] {
    const w5 = u.totals.w5h;
    const td = u.totals.today;
    const active = u.active_turns ?? 0;
    const items: (HTMLElement | null)[] = [
      h('div', { class: 't3-live-head' },
        h('h3', {},
          h('i', { class: `dot ${active > 0 ? 'running' : ''}` }),
          'T3 Real-Time Usage',
          h('span', { class: 't3-sub' }, active > 0 ? `${active} turn${active === 1 ? '' : 's'} active now` : 'Live sync from T3')),
        h('span', { class: 't3-summary' },
          w5 ? `5h: ${compact(w5.total_tokens)} (${w5.cost_usd !== null ? money(w5.cost_usd) : '—'})` : '',
          td ? ` · Today: ${compact(td.total_tokens)} (${td.cost_usd !== null ? money(td.cost_usd) : '—'}) · ${td.cache_hit_pct}% cached` : '')),
      td?.budget ? budgetBar('Workspace daily budget', td.budget) : null,
      h('div', { class: 't3-cards' },
        ...(u.providers.length
          ? u.providers.map((p) => providerCard(p))
          : [h('p', { class: 'muted small' }, 'No T3 turns recorded in the last 7 days.')])),
    ];
    return items.filter((x): x is HTMLElement => x !== null);
  }

  private async activity(): Promise<Node[]> {
    const d = await this.host.source().series(14);
    const t = d.tiles;
    const liveU = this.host.company()?.snapshot.t3_usage ?? d.t3_usage;
    const prior = d.days.length > 1 ? Object.values(d.spend_by_role).reduce((n, a) => n + (a[a.length - 2] ?? 0), 0) : 0;
    const tile = (label: string, value: string, sub = '', cls = '') => h('div', { class: `tile ${cls}` }, h('span', {}, label), h('b', {}, value), sub && h('small', {}, sub));
    const card = (title: string, node: Node, cls = '') => h('section', { class: `panel ${cls}` }, h('h3', {}, title), node);
    const nodes: Node[] = [];
    if (liveU?.available) {
      nodes.push(h('section', { class: 't3-live-usage' }, ...this.buildT3UsageContent(liveU)));
    }
    const chartTitle = d.usage_source === 't3' ? 'Daily T3 tokens by provider' : 'Daily tokens by role';
    const company = this.host.company();
    const companyOf = (proj: string) => company?.wings.find((w) => w.name === proj)?.company ?? proj;
    const companiesWithRuns = company?.campus
      ? [...new Set(d.runs.map((r) => companyOf(r.project)))].sort()
      : [];
    if (this.runCompany && !companiesWithRuns.includes(this.runCompany)) this.runCompany = null;
    const winH = this.runWin ?? defaultTimelineWindow(d.runs);
    const filteredRuns = () => (this.runCompany ? d.runs.filter((r) => companyOf(r.project) === this.runCompany) : d.runs);
    const pickAgent = (project: string, agent: string) => {
      const key = `${project}/${agent}`;
      if (!this.host.company()?.agents.has(key)) return;
      this.toggle(false);
      this.host.select({ type: 'agent', key });
    };
    const runBody = h('div', {}, timeline(filteredRuns(), winH, pickAgent));
    const paintRuns = () => runBody.replaceChildren(timeline(filteredRuns(), this.runWin ?? winH, pickAgent));
    const companyFilter = companiesWithRuns.length > 1
      ? h('div', { class: 'seg tiny tl-filter', role: 'group', 'aria-label': 'Filter runs by company' },
        ...[null, ...companiesWithRuns].map((co) => h('button', {
          type: 'button',
          'aria-pressed': co === this.runCompany ? 'true' : 'false',
          onclick: (e: Event) => {
            this.runCompany = co;
            const grp = (e.currentTarget as HTMLElement).parentElement!;
            grp.querySelectorAll('button').forEach((btn, idx) => btn.setAttribute('aria-pressed', (idx === 0 ? co === null : companiesWithRuns[idx - 1] === co) ? 'true' : 'false'));
            paintRuns();
          },
        }, co ?? 'All')))
      : null;
    const runControls = h('div', { class: 'panel-controls' },
      ...(companyFilter ? [companyFilter] : []),
      h('div', { class: 'seg tiny', role: 'group', 'aria-label': 'Run timeline window' },
        ...([1, 3, 24] as const).map((hrs) => h('button', {
          type: 'button',
          'aria-pressed': hrs === winH ? 'true' : 'false',
          onclick: (e: Event) => {
            this.runWin = hrs;
            const grp = (e.currentTarget as HTMLElement).parentElement!;
            grp.querySelectorAll('button').forEach((btn, idx) => btn.setAttribute('aria-pressed', ([1, 3, 24][idx] === hrs) ? 'true' : 'false'));
            paintRuns();
          },
        }, `${hrs}h`))),
    );
    const runHead = h('h3', { class: 'panel-head' }, h('span', { class: 'panel-title' }, 'Recent runs'), runControls);
    const runPanel = h('section', { class: 'panel full' }, runHead, runBody);
    nodes.push(
      h('div', { class: 'tiles' },
        tile('Tokens today', compact(t.tokens_today), prior ? `${compact(prior)} yesterday` : (d.usage_source === 't3' ? 'live from T3' : '')),
        tile('API-equiv cost', money(t.cost_today), t.cost_today === null ? 'The provider reports no cost' : (d.usage_source === 't3' ? 'T3 model rates' : '')),
        tile(d.usage_source === 't3' ? 'Turns today' : 'Runs today', compact(t.runs_today)),
        tile('Waiting on you', compact(t.gates_waiting), '', t.gates_waiting ? 'attention' : ''),
        tile('Median gate wait', duration(t.median_wait_s), 'last 30 days')),
      h('div', { class: 'panels' },
        card(chartTitle, tokensChart(d)),
        card('Your decisions', gatesTable(d.gates)),
        runPanel),
    );
    return nodes;
  }

  private projectTabs(names: string[], pick: () => void): HTMLElement {
    if (!this.project || !names.includes(this.project)) this.project = names[0] ?? null;
    return h('div', { class: 'seg small' }, ...names.map((n) => h('button', { type: 'button', 'aria-pressed': n === this.project ? 'true' : 'false', onclick: () => { this.project = n; pick(); } }, n)));
  }

  private async machines(): Promise<Node[]> {
    const names = this.host.company()?.wings.map((w) => w.name) ?? [];
    const tabs = this.projectTabs(names, () => this.render());
    if (!this.project) return [h('p', { class: 'empty' }, 'No projects yet.')];
    const name = this.project;
    const m = await this.host.source().machine(name);
    return [tabs, machineDiagram(m, (state) => {
      const tasks = this.host.company()?.wings.find((w) => w.name === name)?.project.tasks_by_status[state] ?? [];
      const list = tasks.length
        ? tasks.map((t) => h('button', { class: 'row', type: 'button', onclick: () => { this.toggle(false); this.host.select({ type: 'task', task: t.id }); } }, h('span', { class: `prio-bar ${t.priority}` }), h('span', { class: 'row-main' }, h('b', {}, t.title), h('small', {}, t.id))))
        : [h('p', { class: 'muted' }, `No tasks in ${words(state)}.`)];
      const box = this.content.querySelector('.state-tasks')!;
      box.replaceChildren(h('h3', {}, sentence(state)), ...list);
    }), h('div', { class: 'state-tasks' })];
  }

  private async cast(): Promise<Node[]> {
    const d: Settings = await this.host.source().settings();
    const w = d.workspace ?? {};
    const facts = [
      ['Workspace', w.name],
      ['Parallel runs', w.parallel],
      ['Daily budget', w.daily_budget || 'none'],
      ['Quota safety floor', w.min_remaining_pct ? `${w.min_remaining_pct}% remaining` : 'off'],
      ['Provider 5h caps', w.provider_5h_budget || 'none'],
      ['Provider daily caps', w.provider_daily_budget || 'none'],
      ['Quiet hours', w.quiet_hours || 'none'],
      ['Notifications', w.notify ? 'on' : 'off'],
    ];
    return [
      h('dl', { class: 'facts inline' }, ...facts.filter(([, v]) => v).flatMap(([k, v]) => [h('div', {}, h('dt', {}, k), h('dd', {}, String(v)))])),
      ...d.projects.map((p) => h('section', { class: 'panel full' }, h('h3', {}, p.name, h('span', {}, p.machine)),
        h('div', { class: 'table-scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ...['Role', 'Provider', 'Model', 'Effort', 'Access', 'Trigger', 'Account'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...Object.entries(p.roles).map(([role, r]) => h('tr', {}, h('td', {}, h('b', {}, roleName(role))), h('td', {}, r.provider || 'default'), h('td', { title: r.model }, modelName(r.model) || 'default'), h('td', {}, r.effort || ''), h('td', {}, r.access || ''), h('td', {}, words(String(r.trigger ?? ''))), h('td', {}, r.account || '')))))))),
      h('p', { class: 'muted small' }, 'This view is read-only. Change these values in dais.yaml and in each project.yaml.'),
    ];
  }
}
