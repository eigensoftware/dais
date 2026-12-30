import type { DataSource, Settings, T3ProviderQuota, T3UsageBudget, T3UsageProvider, T3UsageSnapshot } from '../types';
import type { Company } from '../model/company';
import { compact, duration, modelName, money, roleName, sentence, words } from '../model/format';
import type { Selection } from '../scene/world';
import { defaultTimelineWindow, gatesTable, machineDiagram, timeline, tokensChart } from './charts';
import { h, icon } from './dom';

type Tab = 'activity' | 'machines' | 'cast';
const TABS: [Tab, string][] = [['activity', 'Activity'], ['machines', 'State machines'], ['cast', 'Cast and settings']];

/** The analytics drawer. It rises from the bottom and leaves the top bar in reach. */
export class StatsDrawer {
  readonly el = h('section', { class: 'drawer', 'aria-label': 'Analytics', hidden: true });
  private tab: Tab = 'activity';
  private project: string | null = null;
  private runWin: 1 | 3 | 24 | null = null;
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

  private fmtCountdown(sec: number | null | undefined): string {
    if (sec == null) return '';
    if (sec <= 0) return 'resetting';
    const d = Math.floor(sec / 86400);
    const hr = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `resets in ${d}d ${hr}h`;
    if (hr > 0) return `resets in ${hr}h ${m}m`;
    return `resets in ${Math.max(1, m)}m`;
  }

  private buildQuotaBars(q: T3ProviderQuota | null | undefined, providerId: string): HTMLElement | null {
    if (!q || !q.buckets.length) {
      if (providerId === 'claudeAgent') {
        return h('p', { class: 't3-quota-hint' }, 'Live % remaining syncs via Claude statusLine on your next CLI turn · T3 token tracking active.');
      }
      return null;
    }
    const floor = q.floor_pct > 0 ? Math.min(95, q.floor_pct) : 0;
    return h('div', { class: 't3-quotas' },
      ...q.buckets.map((bk) => {
        const left = Math.max(0, Math.min(100, bk.remaining_pct));
        const cd = bk.expired ? 'window reset' : this.fmtCountdown(bk.reset_in_s);
        return h('div', { class: `t3-qbar ${bk.status}` },
          h('div', { class: 't3-bbar-top' },
            h('span', {}, `${bk.label} remaining`, cd ? h('em', { class: 't3-reset' }, ` · ${cd}`) : ''),
            h('b', {}, `${Math.round(left)}%`)),
          h('div', { class: 't3-qbar-track', title: floor ? `Safety pause floor: ${floor}% remaining` : undefined },
            h('i', { style: { width: `${left}%` } }),
            floor > 0 && h('span', { class: 't3-qbar-floor', style: { left: `${floor}%` } })));
      }));
  }

  private buildBudgetBar(label: string, b: T3UsageBudget | null): HTMLElement | null {
    if (!b) return null;
    const pct = Math.min(100, b.pct);
    const usd = b.unit === 'usd';
    return h('div', { class: `t3-bbar ${b.status}` },
      h('div', { class: 't3-bbar-top' },
        h('span', {}, label),
        h('b', {}, `${usd ? money(b.spent) : compact(b.spent)} / ${usd ? money(b.limit) : compact(b.limit)} (${Math.round(b.pct)}%)`)),
      h('div', { class: 't3-bbar-track' }, h('i', { style: { width: `${pct}%` } })));
  }

  private buildProviderCard(p: T3UsageProvider): HTMLElement {
    const models = (p.today.models.length ? p.today.models : p.w7d.models).slice(0, 3);
    const pillText = p.status === 'over'
      ? (p.quota?.status === 'over' ? `Floor (${Math.round(p.quota.min_remaining_pct)}% left)` : 'At limit')
      : p.status === 'near' ? 'Low quota'
      : p.status === 'warn' ? 'Watch'
      : p.active_turns > 0 ? `${p.active_turns} live`
      : p.quota ? `${Math.round(p.quota.min_remaining_pct)}% left` : 'Healthy';
    return h('div', { class: `t3-prov-card ${p.status}` },
      h('div', { class: 't3-prov-head' },
        h('div', { class: 't3-prov-name' },
          p.active_turns > 0 && h('i', { class: 'dot running' }),
          h('strong', {}, p.label),
          h('small', {}, p.id)),
        h('span', { class: `t3-pill ${p.status}${p.active_turns > 0 ? ' live' : ''}` }, pillText)),
      this.buildQuotaBars(p.quota, p.id),
      h('div', { class: 't3-prov-grid' },
        h('div', { class: 't3-win' },
          h('span', {}, '5h rolling'),
          h('b', {}, compact(p.w5h.total_tokens)),
          h('small', {}, `${p.w5h.cost_usd !== null ? money(p.w5h.cost_usd) : '—'} · ${p.w5h.turns} turns`)),
        h('div', { class: 't3-win' },
          h('span', {}, 'Today'),
          h('b', {}, compact(p.today.total_tokens)),
          h('small', {}, `${p.today.cost_usd !== null ? money(p.today.cost_usd) : '—'} · ${p.today.cache_hit_pct}% cache`)),
        h('div', { class: 't3-win' },
          h('span', {}, 'Last 7d'),
          h('b', {}, compact(p.w7d.total_tokens)),
          h('small', {}, `${p.w7d.cost_usd !== null ? money(p.w7d.cost_usd) : '—'} · ${p.w7d.turns} turns`))),
      this.buildBudgetBar('5h cap', p.w5h.budget),
      this.buildBudgetBar('Daily cap', p.today.budget),
      models.length > 0 && h('div', { class: 't3-models' },
        ...models.map((m) => h('span', { class: 't3-model-chip', title: `${m.model}: ${compact(m.tokens)} tokens · ${money(m.cost_usd)}` },
          modelName(m.model) || m.model, ' ', h('em', {}, compact(m.tokens))))));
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
      td?.budget ? this.buildBudgetBar('Workspace daily budget', td.budget) : null,
      h('div', { class: 't3-cards' },
        ...(u.providers.length
          ? u.providers.map((p) => this.buildProviderCard(p))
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
    const winH = this.runWin ?? defaultTimelineWindow(d.runs);
    const runBody = h('div', {}, timeline(d.runs, winH));
    const runHead = h('h3', { class: 'panel-head' },
      h('span', { class: 'panel-title' }, 'Recent runs'),
      h('div', { class: 'seg tiny', role: 'group', 'aria-label': 'Run timeline window' },
        ...([1, 3, 24] as const).map((hrs) => h('button', {
          type: 'button',
          'aria-pressed': hrs === winH ? 'true' : 'false',
          onclick: (e: Event) => {
            this.runWin = hrs;
            const grp = (e.currentTarget as HTMLElement).parentElement!;
            grp.querySelectorAll('button').forEach((btn, idx) => btn.setAttribute('aria-pressed', ([1, 3, 24][idx] === hrs) ? 'true' : 'false'));
            runBody.replaceChildren(timeline(d.runs, hrs));
          },
        }, `${hrs}h`))),
    );
    const runPanel = h('section', { class: 'panel' }, runHead, runBody);
    nodes.push(
      h('div', { class: 'tiles' },
        tile('Tokens today', compact(t.tokens_today), prior ? `${compact(prior)} yesterday` : (d.usage_source === 't3' ? 'live from T3' : '')),
        tile('API-equiv cost', money(t.cost_today), t.cost_today === null ? 'The provider reports no cost' : (d.usage_source === 't3' ? 'T3 model rates' : '')),
        tile(d.usage_source === 't3' ? 'Turns today' : 'Runs today', compact(t.runs_today)),
        tile('Waiting on you', compact(t.gates_waiting), '', t.gates_waiting ? 'attention' : ''),
        tile('Median gate wait', duration(t.median_wait_s), 'last 30 days')),
      h('div', { class: 'panels' }, card(chartTitle, tokensChart(d)), runPanel, card('Your decisions', gatesTable(d.gates), 'full')),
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
