import type { DataSource, Edge, EdgesResponse, PendingApproval, RunDetail, RunItem, ShippedItem, TaskItem } from '../types';
import { allTasks, bandOfState, bandTasks, companyOfProject, findTask, kindLabel, statusLabel, vetoOf, visitKey, type Agent, type Company, type CompanyGroup, type Wing } from '../model/company';
import { age, clock, compact, modelName, money, parseTs, roleName, safeLink, sentence, words } from '../model/format';
import { betsOf, gmWing, goalKey } from '../model/goal';
import { metricsOf, metricsUpdated, queued, statsOf } from '../model/metrics';
import type { Selection } from '../scene/world';
import { quotaKey, quotaPanel } from './quotas';
import { isRefusal, openEdge, type StampDesk } from './actions';
import { h, icon, liveSlot, toast } from './dom';
import { feedRow, stepList, type FeedLog } from './feed';
import { kpiGrid, opsRow } from './kpi';
import { betSections, betSummary, goalCard, type GoalCardOptions } from './goals';
import { MilestonePanel, milestoneRow } from './milestones';

export interface InspectorHost {
  source(): DataSource;
  company(): Company | null;
  select(s: Selection | null): void;
  addTask(project: string | null): void;
  log: FeedLog;
  companyColor(name?: string): string;
  desk: StampDesk;
  /** The server accepted a step on this task. `visit` is the `visitKey` of the state that it left. */
  accepted(task: string, visit: string): void;
  /** Ring the gong without a milestone. Null when the page is neither a demo nor in debug mode. */
  testGong: ((company?: string) => void) | null;
  /** Let the monument of a company celebrate. Null in the same cases, and when there is no campus. */
  testCelebrate: ((company: string) => void) | null;
  analytics(): void;
}

type OpenRun = { state: 'loading' } | { state: 'ready'; detail: RunDetail } | { state: 'failed'; error: string };
const LIVE_STEPS = 6;

/** The slide-over on the right. It shows an agent, a department, the inbox or one task. */
export class Inspector {
  readonly el = h('aside', { class: 'inspector', 'aria-label': 'Inspector', hidden: true });
  private selection: Selection | null = null;
  private body = h('div', { class: 'insp-body' });
  private signature = '';
  private detail: { task: string; status: string; edges?: EdgesResponse; brief?: string; error?: string } | null = null;
  private closing = 0;
  private paint = liveSlot(this.body);
  private runs = new Map<number, OpenRun>();
  private allSteps = false;
  private milestones: MilestonePanel | null = null;
  /** The scorecard of a company shows all of its parts until the founder folds it. */
  private goalOpen = true;

  constructor(private host: InspectorHost) {
    this.el.append(h('button', { class: 'icon-btn insp-close', type: 'button', 'aria-label': 'Close', onclick: () => host.select(null) }, icon('close')), this.body);
  }

  get open(): boolean { return this.selection !== null; }

  show(s: Selection | null): void {
    const same = JSON.stringify(s) === JSON.stringify(this.selection);
    const from = this.selection;
    this.selection = s;
    clearTimeout(this.closing);
    if (!s) {
      this.el.classList.remove('open');
      this.closing = window.setTimeout(() => { this.el.hidden = true; }, 320);
      return;
    }
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('open'));
    if (!same) {
      this.signature = '';
      this.detail = null;
      this.runs.clear();
      this.allSteps = false;
      this.body.scrollTop = 0;
      if (s.type === 'gong') {
        this.milestones ??= new MilestonePanel(this.host);
        this.milestones.open(this.companyAt(from));
      }
    }
    this.refresh();
  }

  /** Render again only when the data behind the view changed, so that scroll and focus survive. */
  refresh(): void {
    const c = this.host.company();
    const s = this.selection;
    if (!c || !s) return;
    // This panel holds a form, so it stays in the page and draws its own parts.
    if (s.type === 'gong' && this.milestones?.el.parentElement === this.body) return this.milestones.update();
    if (s.type === 'task') this.loadDetail(s.task, c);
    const sig = JSON.stringify([s, this.dataFor(s, c), this.detail, [...this.runs], this.allSteps, this.goalOpen, Math.floor(Date.now() / 60_000)]);
    if (sig === this.signature) return;
    this.signature = sig;
    this.paint(() => {
      const nodes = this.view(s, c);
      if (this.body.querySelector('details')?.open) for (const n of nodes) if (n instanceof HTMLDetailsElement) n.open = true;
      return nodes;
    });
  }

  /** The company that a selection belongs to. */
  private companyAt(s: Selection | null): string | null {
    const c = this.host.company();
    if (!c || !s) return null;
    if (s.type === 'company') return s.company;
    if (s.type === 'shipped') return s.item.company;
    const project = s.type === 'wing' ? s.project : s.type === 'agent' ? c.agents.get(s.key)?.project : s.type === 'task' ? findTask(c, s.task)?.wing.name : undefined;
    return project ? companyOfProject(c, project)?.name ?? null : null;
  }

  private dataFor(s: Selection, c: Company): unknown {
    if (s.type === 'agent') { const a = c.agents.get(s.key); return a && { ...a, run: a.run && { ...a.run, heartbeat_at: null } }; }
    if (s.type === 'wing') { const w = c.wings.find((x) => x.name === s.project); const g = w?.kind === 'gm' && companyOfProject(c, w.name); return w && [g && [goalKey(g), w.project.recent_runs], w.project.tasks_by_status, w.agents.map((a) => [a.role, a.status, a.activity]), w.project.yolo, w.project.last_tick?.text, w.project.metrics, w.project.stats_today, w.project.in_quiet_hours]; }
    if (s.type === 'gong') return null;
    if (s.type === 'coffee') return quotaKey(c.snapshot.t3_usage);
    if (s.type === 'shipped') return s.item;
    if (s.type === 'task') { const f = findTask(c, s.task); return f && [f.task, f.wing.project.yolo]; }
    if (s.type === 'company') {
      const g = c.companies.find((x) => x.name === s.company);
      return g && [g.gates, g.approvals, g.wings.map((w) => [w.name, w.gates.length]), g.agents.map((a) => [a.key, a.status, a.activity, a.pendingApproval?.request_id]), g.wings.map((w) => [queued(w).length, w.project.metrics, w.project.stats_today]), goalKey(g), g.milestones.map((m) => [m.key, m.reached, m.progress]), this.host.log.events.find((e) => e.company === g.name)?.id];
    }
    return [c.gates, c.approvals, c.founder];
  }

  private view(s: Selection, c: Company): Node[] {
    if (s.type === 'agent') { const a = c.agents.get(s.key); return a ? this.agent(a) : gone('This role is no longer on the floor.'); }
    if (s.type === 'wing') { const w = c.wings.find((x) => x.name === s.project); return w ? (w.kind === 'gm' ? this.command(w, c) : this.wing(w)) : gone('This department is no longer on the floor.'); }
    if (s.type === 'task') { const f = findTask(c, s.task); return f ? this.task(f.task, f.wing) : gone('This task is no longer on the board.'); }
    if (s.type === 'company') { const g = c.companies.find((x) => x.name === s.company); return g ? this.firm(g, c) : gone('This company is no longer on the campus.'); }
    if (s.type === 'gong') return [this.milestones!.el];
    if (s.type === 'coffee') return quotaPanel(c.snapshot.t3_usage, () => this.host.analytics());
    if (s.type === 'shipped') return this.shippedWork(s.item, c);
    return this.inbox(c);
  }

  // ------------------------------------------------------------------ views
  private agent(a: Agent): Node[] {
    const link = safeLink(a.run?.thread_link) ?? null;
    const tokens = a.runs.reduce((n, r) => n + (r.input_tokens ?? 0), 0);
    const cost = a.runs.some((r) => r.cost_usd != null) ? a.runs.reduce((n, r) => n + (r.cost_usd ?? 0), 0) : null;
    return [
      h('header', { class: 'insp-head' },
        this.crumb(a.project, { type: 'wing', project: a.project }),
        h('h2', {}, roleName(a.role)),
        h('div', { class: 'chips' }, h('span', { class: `status ${a.status}` }, statusLabel[a.status]), a.model && h('span', { class: 'chip' }, modelName(a.model)), a.provider && h('span', { class: 'chip quiet' }, a.provider), a.config.effort && h('span', { class: 'chip quiet' }, `${a.config.effort} effort`)),
      ),
      a.pendingApproval && h('section', { class: 'perm-card' },
        h('b', {}, a.pendingApproval.kind === 'command' ? 'Waiting for command approval in T3' : 'Waiting for your permission in T3'),
        h('p', { class: 'muted small' }, 'Approve or deny in T3 Code — this character walks back to their desk automatically once you decide.'),
        link && h('a', {
          class: 'btn primary',
          href: link,
          ...(/^https?:/i.test(link) ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
        }, icon('open'), 'Approve in T3'),
      ),
      a.run && h('section', { class: 'now' },
        h('p', { class: 'now-act' }, a.activity || 'Working'),
        a.taskId && this.taskRow(a.taskId),
        this.liveSteps(a.run.events ?? []),
        h('p', { class: 'muted' }, `Started ${age(a.run.since)} ago, at ${clock(a.run.since, false)}`),
        link && !a.pendingApproval && h('a', {
          class: 'btn primary',
          href: link,
          ...(/^https?:/i.test(link) ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
        }, icon('open'), 'Open in T3'),
      ),
      a.gateTasks.length > 0 && section('Waiting for you', a.gateTasks.map((t) => this.row(t))),
      section('Queue', a.tasks.filter((t) => t.id !== a.taskId).map((t) => this.row(t)), 'No tasks wait for this role.'),
      section('Recent runs', a.runs.slice(0, 10).map((r) => this.runRow(r)), 'No runs yet.', a.runs.length ? `${compact(tokens)} tokens${cost !== null ? `, ${money(cost)}` : ''}` : ''),
      Object.keys(a.config).length > 0 && section('Setup', [facts([['Access', a.config.access], ['Trigger', words(a.config.trigger)], ['Model', a.config.model], ['Playbook', a.config.playbook]])]),
    ].filter(Boolean) as Node[];
  }

  private wing(w: Wing): Node[] {
    const p = w.project;
    const bands: [string, TaskItem[]][] = [['Waiting for you', w.gates], ['Queue', bandTasks(p, 'QUEUED')], ['Parked', bandTasks(p, 'WAITING')]];
    return [
      this.wingHead(w),
      ...numbers([w]),
      this.team(w),
      ...bands.filter(([, t]) => t.length).map(([label, t]) => section(label, t.map((x) => this.row(x)))),
      !allTasks(p).length && h('p', { class: 'empty' }, 'This board is empty. Add a task and the lead picks it up on the next tick.'),
      ...this.wingFoot(w),
    ].filter(Boolean) as Node[];
  }

  /** The general manager: the goal of the company first, then its bets, and then the parts that all departments have. */
  private command(w: Wing, c: Company): Node[] {
    const g = companyOfProject(c, w.name);
    const open = (id: string) => this.host.select({ type: 'task', task: id });
    const runs = w.project.recent_runs ?? [];
    return [
      this.wingHead(w),
      g?.goal ? goalCard(g.goal, this.goalOptions(c)) : h('p', { class: 'empty' }, `${w.company} has no goal yet. Run “dais goal init” for this company to write a draft.`),
      ...(g ? betSections(betsOf(g), g.goal, open) : []),
      ...numbers([w]),
      this.team(w),
      section('Recent runs', runs.slice(0, 8).map((r) => this.runRow(r)), 'No runs yet.'),
      ...this.wingFoot(w),
    ].filter(Boolean) as Node[];
  }

  private goalOptions(c: Company): GoalCardOptions {
    return { openTask: (id) => this.host.select({ type: 'task', task: id }), onBoard: (id) => !!findTask(c, id) };
  }

  /** The goal in the inspector of a company. Without a goal there is nothing to show. */
  private firmGoal(g: CompanyGroup, c: Company): Node | null {
    if (!g.goal) return null;
    const gm = gmWing(g);
    const o = this.goalOptions(c);
    return goalCard(g.goal, {
      ...o, fold: { open: this.goalOpen, toggle: () => { this.goalOpen = !this.goalOpen; this.refresh(); } },
      more: [betSummary(betsOf(g), g.goal, o.openTask, gm && (() => this.host.select({ type: 'wing', project: gm.name })))],
    });
  }

  private wingHead(w: Wing): Node {
    const p = w.project;
    return h('header', { class: 'insp-head' }, this.host.company()?.campus && this.crumb(w.company, { type: 'company', company: w.company }), h('h2', {}, w.name), h('p', { class: 'muted' }, kindLabel[w.kind]), p.stage_goal && h('p', { class: 'goal' }, p.stage_goal),
        h('div', { class: 'chips' }, p.in_quiet_hours && h('span', { class: 'chip quiet', title: 'The scheduler starts no work in this time' }, p.quiet_hours ? `Quiet hours (${p.quiet_hours})` : 'Quiet hours'), p.yolo && h('span', { class: 'chip warn' }, 'Yolo mode is on'), p.pending_learnings > 0 && h('span', { class: 'chip quiet' }, `${p.pending_learnings} learnings to review`)));
  }

  private team(w: Wing): Node {
    return section('Team', w.agents.map((a) => h('button', { class: 'row', type: 'button', onclick: () => this.host.select({ type: 'agent', key: a.key }) },
        h('span', { class: `dot ${a.status}` }), h('span', { class: 'row-main' }, h('b', {}, roleName(a.role)), h('small', {}, a.status === 'running' ? a.activity || 'Working' : statusLabel[a.status])), h('span', { class: 'row-side' }, modelName(a.model)))));
  }

  private wingFoot(w: Wing): (Node | null)[] {
    const tick = w.project.last_tick;
    return [
      h('button', { class: 'btn wide', type: 'button', onclick: () => this.host.addTask(w.name) }, icon('plus'), 'Add task'),
      tick && h('p', { class: 'muted small' }, `Last tick: ${tick.text}`),
    ];
  }

  private firm(g: CompanyGroup, c: Company): Node[] {
    const go = (s: Selection) => this.host.select(s);
    const live = g.agents.filter((a) => a.run);
    const news = this.host.log.events.filter((e) => e.company === g.name).slice(0, 9);
    const spent = g.wings.flatMap((w) => w.project.recent_runs ?? []);
    const cost = spent.reduce((n, r) => n + (r.cost_usd ?? 0), 0);
    return [
      h('header', { class: 'insp-head firm-title', style: { '--co': this.host.companyColor(g.name) } }, h('h2', {}, g.name), h('p', { class: 'muted' }, g.kindSummary),
        h('div', { class: 'chips' }, h('span', { class: `chip ${g.prosperity.level >= 2 ? 'good' : 'quiet'}`, title: `${g.prosperity.shipped} shipped tasks` }, g.prosperity.label), h('span', { class: `chip ${g.running ? 'good' : 'quiet'}` }, `${g.running} running`), g.gates.length > 0 && h('span', { class: 'chip warn' }, `${g.gates.length} need you`), h('span', { class: 'chip quiet' }, `${g.agents.length} agents`))),
      this.firmGoal(g, c),
      milestoneRow(g, () => go({ type: 'gong' })),
      ...numbers(g.wings),
      g.gates.length > 0 && section('Waiting for you', [h('div', { class: 'cards' }, ...g.gates.map(({ task, project }) => this.gateCard(task, project)))]),
      section('Departments', g.wings.map((w) => h('button', { class: 'row', type: 'button', 'data-k': `w${w.name}`, onclick: () => go({ type: 'wing', project: w.name }) },
        h('span', { class: 'row-main' }, h('b', {}, w.name), h('small', {}, `${kindLabel[w.kind]}, ${queued(w).length} in the queue`)),
        h('span', { class: 'counts' }, w.project.running.length > 0 && h('span', { class: 'run', title: `${w.project.running.length} running` }, h('i', {}), w.project.running.length), w.gates.length > 0 && h('span', { class: 'gate', title: `${w.gates.length} need you` }, h('i', {}), w.gates.length))))),
      section('Working now', live.map((a) => h('button', { class: 'row', type: 'button', 'data-k': `a${a.key}`, onclick: () => go({ type: 'agent', key: a.key }) },
        h('span', { class: `dot ${a.status}` }), h('span', { class: 'row-main' }, h('b', {}, `${roleName(a.role)}, ${a.project}`), h('small', {}, a.activity || 'Working')), h('span', { class: 'row-side' }, age(a.run!.since)))), 'Nobody runs at the moment.'),
      section('Add a task', [h('div', { class: 'decide' }, ...g.wings.map((w) => h('button', { class: 'btn', type: 'button', 'data-k': `+${w.name}`, onclick: () => this.host.addTask(w.name) }, icon('plus', 14), w.name)))]),
      section('Latest activity', news.map((e) => feedRow(e, c, go, (x) => this.host.companyColor(x))), 'No activity yet.', cost ? `${money(cost)} in the last runs` : ''),
      this.host.testCelebrate && h('button', { class: 'btn wide', type: 'button', onclick: () => this.host.testCelebrate?.(g.name) }, 'Preview the celebration'),
    ].filter(Boolean) as Node[];
  }

  private shippedWork(x: ShippedItem, c: Company): Node[] {
    const here = c.wings.some((w) => w.name === x.project);
    return [
      h('header', { class: 'insp-head' }, here && this.crumb(x.project, { type: 'wing', project: x.project }), h('h2', { class: 'task-title' }, x.title),
        h('div', { class: 'chips' }, h('span', { class: 'chip good' }, 'Shipped'), h('span', { class: 'chip quiet' }, `${age(x.shipped_at)} ago`))),
      facts([['Task', x.id], ['Company', x.company], ['Department', x.project]]),
      findTask(c, x.id) && h('button', { class: 'btn wide', type: 'button', onclick: () => this.host.select({ type: 'task', task: x.id }) }, 'Open the task'),
    ].filter(Boolean) as Node[];
  }

  private gateCard(t: TaskItem, where: string): Node {
    return h('button', { class: 'gate-card', type: 'button', 'data-k': `g${t.id}`, onclick: () => this.host.select({ type: 'task', task: t.id }) },
      h('b', {}, t.title), h('span', { class: 'gate-meta' }, h('span', { class: `prio ${t.priority}` }, sentence(t.priority)), h('span', {}, where), h('span', {}, sentence(t.status)), h('span', { class: 'end' }, age(t.state_entered_at ?? t.updated_at))));
  }

  private approvalCard(a: PendingApproval, c: Company): Node {
    const link = safeLink(a.thread_link);
    const where = a.project ? (c.campus ? `${a.company ?? companyOfProject(c, a.project)?.name ?? ''} / ${a.project}` : a.project) : '';
    const who = a.agent ? roleName(a.agent) : 'Agent';
    const label = a.kind === 'command' ? 'Command permission' : 'Permission needed';
    return h('div', { class: 'perm-card', 'data-k': `p${a.request_id ?? a.run_id ?? who}` },
      h('b', {}, `${who} needs ${a.kind === 'command' ? 'command approval' : 'permission'} in T3`),
      a.task_title && h('p', { class: 'muted small' }, a.task_title),
      h('span', { class: 'gate-meta' }, h('span', { class: 'prio high' }, label), where && h('span', {}, where), a.since && h('span', { class: 'end' }, age(a.since))),
      h('div', { class: 'decide' },
        link && h('a', {
          class: 'btn primary',
          href: link,
          ...(/^https?:/i.test(link) ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
        }, icon('open', 14), 'Approve in T3'),
        a.project && a.agent && h('button', { class: 'btn', type: 'button', onclick: () => this.host.select({ type: 'agent', key: `${a.project}/${a.agent}` }) }, 'Inspect agent'),
      ),
    );
  }

  private inbox(c: Company): Node[] {
    const sorted = [...c.gates].sort((a, b) => rank(a.task) - rank(b.task) || String(a.task.state_entered_at).localeCompare(String(b.task.state_entered_at)));
    const total = sorted.length + c.approvals.length;
    return [
      h('header', { class: 'insp-head' }, h('h2', {}, 'Needs you'), h('p', { class: 'muted' }, total ? `${total} ${total === 1 ? 'item waits' : 'items wait'} at the dais${c.founder !== 'Founder' ? ` for ${c.founder}` : ''}.` : 'Nothing waits for you.')),
      c.approvals.length > 0 && section('Permissions in T3', [h('div', { class: 'cards' }, ...c.approvals.map((a) => this.approvalCard(a, c)))], '', `${c.approvals.length}`),
      sorted.length
        ? (c.approvals.length > 0
          ? section('Decisions', [h('div', { class: 'cards' }, ...sorted.map(({ task, project }) => this.gateCard(task, c.campus ? `${companyOfProject(c, project)?.name} / ${project}` : project)))])
          : h('div', { class: 'cards' }, ...sorted.map(({ task, project }) => this.gateCard(task, c.campus ? `${companyOfProject(c, project)?.name} / ${project}` : project))))
        : (!c.approvals.length && h('p', { class: 'empty' }, 'The team works without you. A task appears here when it needs an approval, an answer or a release.')),
    ].filter(Boolean) as Node[];
  }

  private task(t: TaskItem, w: Wing): Node[] {
    const d = this.detail?.task === t.id ? this.detail : null;
    const pr = safeLink(t.pr_url);
    const edges = d?.edges?.edges ?? [];
    const mine = edges.filter((e) => e.human);
    const others = edges.filter((e) => !e.human);
    const button = (e: (typeof edges)[number], i: number) =>
      h('button', { class: `btn ${i === 0 && e.human ? 'primary' : ''} ${isRefusal(e.verb) ? 'danger' : ''}`, type: 'button', title: `Moves the task to ${words(e.to)}`,
        onclick: () => this.act(t, e) }, sentence(e.verb));
    const checks = parseChecks(t.check_results);
    const verdict = parseVerdict(t.verdict);
    return [
      h('header', { class: 'insp-head' },
        h('button', { class: 'crumb', type: 'button', onclick: () => this.host.select(bandOfState(w.project, t.status) === 'NEEDS YOU' ? { type: 'dais' } : { type: 'wing', project: w.name }) }, icon('back', 14), bandOfState(w.project, t.status) === 'NEEDS YOU' ? 'Needs you' : w.name),
        h('h2', { class: 'task-title' }, t.title),
        h('div', { class: 'chips' }, h('span', { class: 'chip' }, sentence(t.status)), h('span', { class: `prio ${t.priority}` }, sentence(t.priority)), h('span', { class: 'chip quiet' }, `${age(t.state_entered_at ?? t.updated_at)} in this state`))),
      mine.length > 0 && h('section', { class: 'decide' }, ...mine.map(button)),
      this.vetoLine(t, w),
      d?.error && h('p', { class: 'form-error' }, d.error),
      facts([['Task', t.id], ['Department', w.name], ['Assignee', t.assignee && roleName(t.assignee)], ['Blocked by', t.blocked ? t.blocked_on : null], ['Budget', t.over_budget ? 'Over the task limit' : null]]),
      h('div', { class: 't3-actions' },
        h('button', {
          class: 'btn',
          type: 'button',
          title: 'Launch a new T3 Code chat pre-loaded with this task context',
          onclick: async (ev: Event) => {
            const btn = ev.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            const prev = btn.textContent;
            btn.textContent = 'Opening…';
            try {
              await this.host.source().chatTask(t.id);
              toast(`Spinning up T3 chat for ${t.id} — check T3 Code in a few seconds.`);
            } catch (err) {
              toast((err as Error).message, 'bad');
            } finally {
              btn.disabled = false;
              btn.replaceChildren(icon('open', 14), prev || 'Chat in T3');
            }
          },
        }, icon('open', 14), 'Chat in T3'),
        h('button', {
          class: 'btn',
          type: 'button',
          title: 'Copy a ready-to-paste T3 prompt with this task ID & context',
          onclick: async () => {
            const prompt = `Let's discuss Dais task ${t.id} (${w.name}, status: ${t.status}): "${t.title}".${pr ? ` PR: ${pr}.` : ''} Call dais_task_show("${t.id}") to pull the latest notes and help me decide next steps.`;
            try {
              await navigator.clipboard.writeText(prompt);
              toast(`Copied T3 prompt for ${t.id}.`);
            } catch {
              toast('Could not access clipboard.', 'bad');
            }
          },
        }, 'Copy prompt'),
        safeLink(d?.edges?.t3_url) && h('a', {
          class: 'btn',
          href: safeLink(d?.edges?.t3_url)!,
          title: 'Open the latest T3 thread for this task in T3 Code',
        }, icon('open', 14), 'Last T3 run'),
      ),
      pr && h('a', { class: 'btn wide', href: pr, target: '_blank', rel: 'noopener noreferrer' }, icon('open'), `Pull request${/\/(\d+)\/?$/.test(pr) ? ` ${/\/(\d+)\/?$/.exec(pr)![1]}` : ''}`),
      verdict && section('Review verdict', [h('p', { class: 'verdict' }, verdict)]),
      checks.length > 0 && section('Checks', [h('ul', { class: 'checks' }, ...checks.map(([name, ok]) => h('li', { class: ok ? 'ok' : 'bad' }, h('i', { 'aria-hidden': 'true' }, ok ? '✓' : '✕'), sentence(name), h('span', { class: 'sr' }, ok ? ' passed' : ' failed'))))]),
      ...renderBriefSection(t.notes ?? null, d?.brief, d?.error),
      others.length > 0 && h('details', { class: 'others' }, h('summary', {}, 'Act for a role'), h('p', { class: 'muted small' }, 'These steps belong to an agent. Use them to unstick a task.'), h('div', { class: 'decide' }, ...others.map(button))),
    ].filter(Boolean) as Node[];
  }

  private act(t: TaskItem, e: Edge): void {
    const visit = visitKey(t);
    openEdge(this.host.source(), t.id, t.title, e, () => {
      this.detail = null;
      this.refresh();
      this.host.accepted(t.id, visit);
    }, this.host.desk);
  }

  /** Open the form of the first founder action, as a click on its button does. */
  async decide(id: string): Promise<void> {
    const c = this.host.company();
    const task = c && findTask(c, id)?.task;
    if (!task) return;
    const known = this.detail?.task === id && this.detail.status === task.status ? this.detail.edges : undefined;
    let edge: Edge | undefined;
    try {
      edge = (known ?? await this.host.source().edges(id)).edges.find((e) => e.human);
    } catch (err) {
      return toast((err as Error).message, 'bad');
    }
    // The founder can move on while the answer is on its way.
    if (this.selection?.type !== 'task' || this.selection.task !== id || document.querySelector('dialog[open]')) return;
    if (findTask(this.host.company()!, id)?.task.status !== task.status) return;
    if (edge) this.act(task, edge);
    else toast('This task has no founder action now.', 'bad');
  }

  /** Yolo mode takes this decision when the founder does not. */
  private vetoLine(t: TaskItem, w: Wing): Node | null {
    const v = vetoOf(w.project, t);
    if (!v) return null;
    const now = parseTs(this.host.company()!.snapshot.ts) ?? Date.now();
    const at = new Date(v.at);
    const day = at.toDateString() === new Date(now).toDateString() ? '' : `${at.toLocaleDateString([], { weekday: 'short' })} `;
    return h('p', { class: 'veto', title: `Yolo mode fires “${words(v.verb)}” on the first tick after this time. Any activity on the task starts the wait again.` },
      icon('tick', 14), v.at > now ? `Auto-approves after ${day}${clock(at.toISOString(), false)}` : 'Auto-approves on the next tick');
  }

  private loadDetail(id: string, c: Company): void {
    const status = findTask(c, id)?.task.status ?? '';
    if (this.detail?.task === id && this.detail.status === status) return;
    const detail: NonNullable<Inspector['detail']> = { task: id, status };
    // Keep the old brief on screen while the new one loads.
    if (this.detail?.task === id) detail.brief = this.detail.brief;
    this.detail = detail;
    if (!status) return;
    const src = this.host.source();
    const apply = (patch: Partial<typeof detail>) => { if (this.detail === detail) { Object.assign(detail, patch); this.refresh(); } };
    src.edges(id).then((edges) => apply({ edges }), (e: Error) => apply({ error: e.message }));
    src.brief(id).then((brief) => apply({ brief }), (e: Error) => apply({ error: e.message }));
  }

  // ------------------------------------------------------------------ parts
  private crumb(label: string, to: Selection): Node {
    return h('button', { class: 'crumb', type: 'button', onclick: () => this.host.select(to) }, icon('back', 14), label);
  }

  private row(t: TaskItem): Node {
    return h('button', { class: 'row', type: 'button', onclick: () => this.host.select({ type: 'task', task: t.id }) },
      h('span', { class: `prio-bar ${t.priority}`, title: `${sentence(t.priority)} priority` }),
      h('span', { class: 'row-main' }, h('b', {}, t.title), h('small', {}, `${sentence(t.status)}${t.blocked ? `, blocked by ${t.blocked_on}` : ''}`)),
      h('span', { class: 'row-side' }, age(t.state_entered_at ?? t.updated_at)));
  }

  /** Every step of the live run, newest first. */
  private liveSteps(events: { ts: string; kind: string; message: string }[]): Node | null {
    if (!events.length) return null;
    const more = events.length - LIVE_STEPS;
    return h('div', { class: 'live-steps' }, stepList(events, true, this.allSteps ? Infinity : LIVE_STEPS),
      more > 0 && h('button', { class: 'more', type: 'button', 'data-k': 'more', onclick: () => { this.allSteps = !this.allSteps; this.refresh(); } }, this.allSteps ? 'Show the latest steps' : `Show ${more} earlier ${more === 1 ? 'step' : 'steps'}`));
  }

  private toggleRun(id: number): void {
    if (this.runs.delete(id)) return this.refresh();
    this.runs.set(id, { state: 'loading' });
    this.refresh();
    const set = (r: OpenRun) => { if (this.runs.has(id)) { this.runs.set(id, r); this.refresh(); } };
    this.host.source().getRunDetail(id).then((detail) => { set({ state: 'ready', detail }); this.reveal(id); }, (e: Error) => { set({ state: 'failed', error: e.message }); this.reveal(id); });
  }

  /** Bring an opened run into view: all of it when it fits, or else from its title down. */
  private reveal(id: number): void {
    // A paint waits while the pointer is down, so let the click end first.
    setTimeout(() => requestAnimationFrame(() => {
      const run = this.body.querySelector(`[data-k="r${id}"]`)?.parentElement;
      if (!run?.classList.contains('open')) return;
      const [box, row] = [this.body.getBoundingClientRect(), run.getBoundingClientRect()];
      const below = row.bottom + 14 - box.bottom;
      if (below > 0) this.body.scrollTop += Math.min(below, row.top - box.top - 14);
    }));
  }

  private runRow(r: RunItem): HTMLElement {
    const inner = [h('span', { class: `dot run-${runTone(r.status)}` }),
      h('span', { class: 'row-main' }, h('b', {}, r.summary || r.task_id || sentence(r.status)), h('small', {}, `${sentence(r.status)}, ${age(r.started_at)} ago${r.dur_min != null ? `, took ${r.dur_min}m` : ''}`)),
      h('span', { class: 'row-side' }, r.input_tokens != null ? compact(r.input_tokens) : '', r.cost_usd != null && h('small', {}, money(r.cost_usd)))];
    if (r.id == null) return h('div', { class: 'row static' }, ...inner);
    const id = r.id;
    const open = this.runs.get(id);
    return h('div', { class: `run ${open ? 'open' : ''}` },
      h('button', { class: 'row', type: 'button', 'data-k': `r${id}`, 'aria-expanded': open ? 'true' : 'false', onclick: () => this.toggleRun(id) }, ...inner, h('span', { class: 'chevron' }, icon('chevron', 14))),
      open && h('div', { class: 'run-detail' }, ...this.runDetail(open, r)));
  }

  private runDetail(open: OpenRun, r: RunItem): (Node | null | false)[] {
    if (open.state === 'loading') return [h('p', { class: 'muted' }, 'Loading the steps…')];
    if (open.state === 'failed') return [h('p', { class: 'form-error' }, `The run did not load. ${open.error}`)];
    const { run, events, tasks, transitions } = open.detail;
    const all = { ...r, ...run };
    const link = safeLink(all.thread_link);
    const c = this.host.company();
    return [
      events.length ? stepList(events, false, Infinity, all.status) : h('p', { class: 'muted' }, 'This run left no steps in the log.'),
      tasks.length > 0 && part('Tasks', tasks.map((t) => {
        const f = c && findTask(c, t.task_id);
        const label = [h('b', {}, f?.task.title ?? t.task_id), t.verb && h('span', { class: 'muted' }, words(t.verb))];
        return f ? h('button', { class: 'touched', type: 'button', 'data-k': `r${r.id}t${t.task_id}`, onclick: () => this.host.select({ type: 'task', task: t.task_id }) }, ...label) : h('p', { class: 'touched' }, ...label);
      })),
      transitions.length > 0 && part('State changes', transitions.map((t) => h('p', { class: 'move', title: `${t.task_id}, ${t.ts} UTC` }, h('span', {}, words(t.from_state) || 'new'), icon('fire', 12), h('b', {}, words(t.to_state)), h('time', {}, clock(t.ts))))),
      facts([['Duration', all.dur_min != null ? `${all.dur_min} min` : null], ['Tokens', all.input_tokens != null ? compact(all.input_tokens) : null], ['Cost', all.cost_usd != null ? money(all.cost_usd) : null], ['Model', modelName(all.model)], ['Account', all.account], ['Run', `#${r.id}`]]),
      link ? h('a', { class: 'btn wide', href: link }, icon('open'), 'Open in T3') : null,
    ];
  }

  private taskRow(id: string): Node {
    const c = this.host.company();
    const f = c && findTask(c, id);
    return f ? this.row(f.task) : h('p', { class: 'muted' }, id);
  }
}

const rank = (t: TaskItem) => ['critical', 'high', 'medium', 'low'].indexOf(t.priority);
const gone = (text: string) => [h('p', { class: 'empty' }, text)];

function section(title: string, children: (Node | null | false)[], empty = '', side = ''): HTMLElement {
  return h('section', {}, h('h3', {}, title, side && h('span', {}, side)), ...(children.length ? children : [h('p', { class: 'muted' }, empty)]));
}

const part = (title: string, children: Node[]) => h('div', { class: 'part' }, h('h4', {}, title), ...children);

/** The business first, then what the agents did today. An older server sends neither. */
function numbers(wings: Wing[]): Node[] {
  const items = wings.flatMap((w) => metricsOf(w.project));
  const stats = statsOf(wings);
  const updated = metricsUpdated(wings);
  return [
    ...(items.length ? [section('Business', [kpiGrid(items)], '', updated ? `Updated ${age(updated)} ago` : '')] : []),
    ...(stats ? [section('Today', [opsRow(stats)])] : []),
  ];
}

function facts(rows: [string, any][]): HTMLElement {
  return h('dl', { class: 'facts' }, ...rows.filter(([, v]) => v).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]));
}

export const runTone = (s: string) => (/succ|ok|done/.test(s) ? 'good' : /cap/.test(s) ? 'warn' : /run/.test(s) ? 'live' : 'bad');

function parseChecks(raw: unknown): [string, boolean][] {
  if (!raw) return [];
  try {
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Object.entries(j as Record<string, any>).map(([k, v]) => [k, v === true || v === 'pass' || v === 'ok' || v?.ok === true || v?.pass === true || v?.passed === true || v?.rc === 0]);
  } catch {
    return [];
  }
}

function formatInline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)>,;]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(h('code', { class: 'inline-code' }, tok.slice(1, -1)));
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(h('strong', { class: 'note-bold' }, ...formatInline(tok.slice(2, -2))));
    } else {
      const clean = tok.replace(/[.,;:]+$/, '');
      const trail = tok.slice(clean.length);
      const label = clean.replace(/^https?:\/\//, '');
      out.push(h('a', { class: 'note-link', href: clean, target: '_blank', rel: 'noopener noreferrer' }, label.length > 44 ? `${label.slice(0, 41)}…` : label));
      if (trail) out.push(trail);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderRichBody(raw: string): HTMLElement {
  const wrap = h('div', { class: 'note-rich' });
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let list: HTMLUListElement | null = null;
  const flushList = () => { if (list) { wrap.append(list); list = null; } };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { flushList(); continue; }
    const mdHeading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (mdHeading) {
      flushList();
      const lvl = mdHeading[1].length;
      wrap.append(h(lvl <= 2 ? 'h4' : 'h5', { class: lvl <= 2 ? 'note-h' : 'note-h sub' }, ...formatInline(mdHeading[2])));
      continue;
    }
    const bullet = /^[-•*]\s+(.+)$/.exec(line) || /^(\d+)\.\s+(.+)$/.exec(line);
    if (bullet) {
      if (!list) list = h('ul', { class: 'note-list' });
      const body = bullet.length === 3 ? `${bullet[1]}. ${bullet[2]}` : bullet[1];
      list.append(h('li', {}, ...formatInline(body)));
      continue;
    }
    flushList();
    const callout = /^(ACTION FOR [A-Z]+|READY FOR FOUNDER GATE|DECISIONS|STILL OPEN|CHECK THE AUTHORIZE SOURCE|WHY NOT [^:]+):?\s*(.*)$/.exec(line);
    if (callout) {
      const isAction = /^ACTION FOR|^READY FOR FOUNDER|^DECISIONS/i.test(callout[1]);
      wrap.append(h('div', { class: `note-callout ${isAction ? 'action' : ''}` },
        h('strong', {}, callout[1]),
        callout[2] ? h('span', {}, ' — ', ...formatInline(callout[2])) : ''));
      continue;
    }
    const heading = /^([A-Z][A-Z0-9 _/-]{2,28})(?::\s*(.*))?$/.exec(line);
    if (heading && heading[1] === heading[1].toUpperCase() && !/^https?:/i.test(line)) {
      if (heading[2]) {
        wrap.append(h('p', { class: 'note-kv' }, h('strong', {}, `${heading[1]}: `), ...formatInline(heading[2])));
      } else {
        wrap.append(h('h4', { class: 'note-h' }, sentence(heading[1].toLowerCase())));
      }
      continue;
    }
    wrap.append(h('p', {}, ...formatInline(line)));
  }
  flushList();
  return wrap;
}

interface NoteEntry { actor: string; ts: string; body: string; }

function parseNoteEntries(notes: string): NoteEntry[] {
  const re = /^\[([a-zA-Z0-9_-]+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})]\s*/gm;
  const matches: { index: number; end: number; actor: string; ts: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(notes)) !== null) {
    matches.push({ index: m.index, end: m.index + m[0].length, actor: m[1], ts: m[2] });
  }
  const raw: NoteEntry[] = [];
  if (!matches.length) {
    const t = notes.trim();
    if (t) raw.push({ actor: 'Task spec', ts: '', body: t });
    return raw;
  }
  const lead = notes.slice(0, matches[0].index).trim();
  if (lead) raw.push({ actor: 'Task spec', ts: '', body: lead });
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextIdx = i + 1 < matches.length ? matches[i + 1].index : notes.length;
    const body = notes.slice(cur.end, nextIdx).trim();
    if (body) raw.push({ actor: cur.actor, ts: cur.ts, body });
  }
  // Merge consecutive notes from the same actor within 5 minutes so a detailed proposal + short fire summary stay in one card.
  const merged: NoteEntry[] = [];
  for (const e of raw) {
    const prev = merged[merged.length - 1];
    if (prev && prev.actor === e.actor && prev.ts && e.ts) {
      const a = Date.parse(`${prev.ts.replace(' ', 'T')}:00Z`);
      const b = Date.parse(`${e.ts.replace(' ', 'T')}:00Z`);
      if (!Number.isNaN(a) && !Number.isNaN(b) && Math.abs(b - a) <= 5 * 60_000) {
        prev.body = `${prev.body}\n\n${e.body}`;
        prev.ts = e.ts;
        continue;
      }
    }
    merged.push({ ...e });
  }
  return merged;
}

function renderEntryCard(e: NoteEntry, latest = false): HTMLElement {
  const who = e.actor === 'Task spec' ? 'Task spec' : roleName(e.actor);
  return h('article', { class: `note-card ${latest ? 'latest' : ''}` },
    h('header', { class: 'note-head' },
      h('b', {}, who),
      e.ts && h('time', { title: e.ts }, age(`${e.ts.replace(' ', 'T')}:00Z`))),
    renderRichBody(e.body));
}

function renderBriefSection(notes: string | null, brief?: string, error?: string): HTMLElement[] {
  const entries = notes ? parseNoteEntries(notes) : [];
  if (!entries.length) {
    return [section('Brief', [brief ? h('pre', { class: 'brief' }, brief) : h('p', { class: 'muted' }, error ? 'The brief is not available.' : 'Loading…')])];
  }
  const latest = entries[entries.length - 1];
  const earlier = entries.slice(0, -1).reverse();
  const out: HTMLElement[] = [section('Latest update', [renderEntryCard(latest, true)])];
  if (earlier.length) {
    out.push(h('details', { class: 'others note-history' },
      h('summary', {}, `Earlier updates (${earlier.length})`),
      h('div', { class: 'note-stack' }, ...earlier.map((e) => renderEntryCard(e, false)))));
  }
  if (brief) {
    out.push(h('details', { class: 'others raw-brief' },
      h('summary', {}, 'Raw brief packet'),
      h('pre', { class: 'brief' }, brief)));
  }
  return out;
}

function parseVerdict(raw: unknown): string {
  if (!raw) return '';
  try {
    const j: any = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (typeof j !== 'object' || !j) return String(j);
    const head = [j.decision ?? j.verdict ?? j.result, j.risk && `${j.risk} risk`].filter(Boolean).map((x) => sentence(String(x))).join(', ');
    const text = j.summary ?? j.notes ?? j.reason ?? '';
    return [head && `${head}.`, text].filter(Boolean).join(' ') || JSON.stringify(j);
  } catch {
    return String(raw);
  }
}
