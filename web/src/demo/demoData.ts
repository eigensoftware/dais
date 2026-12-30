import type { GateStat, Machine, MachineEdge, MetricItem, RoleConfig, RunDetail, RunItem, RunStep, TaskItem } from '../types';

/** The demo portfolio: three companies, six departments, thirteen roles. All of it is invented. */

const min = 60_000;
export const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

const E = (from: string, to: string, by: string, verb: string, extra: Partial<MachineEdge> = {}): MachineEdge => ({ from, to, by, verb, ...extra });

export const codingMachine: Machine = {
  name: 'coding',
  states: {
    proposed: { initial: true }, note: { initial: true }, proposal_review: {}, ready: {}, design: {}, doing: {}, qa_review: {},
    blocked: {}, escalated: {}, approved: { band: 'WAITING' }, release_review: {}, releasing: {},
    deferred: { band: 'WAITING', history: true }, done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: ['ci_green'],
  edges: [
    E('proposed', 'proposal_review', 'lead', 'submit'),
    E('proposed', 'ready', 'lead', 'promote'),
    E('note', 'done', 'founder', 'acknowledge'),
    E('proposal_review', 'done', 'founder', 'approve', { guards: ['confirm'], yolo: true, effect: { spawn: { template: 'impl', initial: 'ready', by: 'engineer' } } }),
    E('proposal_review', 'proposed', 'founder', 'request_changes', { guards: ['note'] }),
    E('proposal_review', 'deferred', 'founder', 'defer'),
    E('ready', 'doing', 'engineer', 'claim'),
    E('ready', 'design', 'engineer', 'needs_design'),
    E('ready', 'cancelled', 'founder', 'cancel', { guards: ['confirm'] }),
    E('design', 'ready', 'designer', 'design_done'),
    E('doing', 'qa_review', 'engineer', 'complete'),
    E('qa_review', 'approved', 'qa', 'pass', { guards: ['verify:tests_pass'] }),
    E('qa_review', 'blocked', 'qa', 'fail'),
    E('blocked', 'qa_review', 'system', 'unblocked', { guards: ['unblocked'] }),
    E('escalated', 'ready', 'founder', 'resume', { guards: ['note'] }),
    E('approved', 'done', 'system', 'released'),
    E('approved', 'release_review', 'engineer', 'assemble'),
    E('release_review', 'releasing', 'founder', 'greenlight', { guards: ['typed_confirm', 'attest:migration_reviewed'] }),
    E('release_review', 'cancelled', 'founder', 'abort', { guards: ['confirm'] }),
    E('releasing', 'done', 'engineer', 'shipped'),
    E('deferred', 'proposed', 'founder', 'undefer'),
  ],
};

export const marketingMachine: Machine = {
  name: 'marketing',
  states: {
    proposed: { initial: true }, brief_review: {}, writing: {}, brand_review: {}, awaiting_publish: {}, publishing: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: ['brand_ok'],
  edges: [
    E('proposed', 'brief_review', 'strategist', 'submit'),
    E('proposed', 'writing', 'strategist', 'promote'),
    E('brief_review', 'done', 'founder', 'approve', { guards: ['confirm'], effect: { spawn: { template: 'content', initial: 'writing', by: 'writer' } } }),
    E('brief_review', 'proposed', 'founder', 'request_changes', { guards: ['note'] }),
    E('writing', 'brand_review', 'writer', 'submit_draft'),
    E('brand_review', 'awaiting_publish', 'editor', 'approve', { guards: ['verify:brand_ok'] }),
    E('brand_review', 'writing', 'editor', 'request_changes'),
    E('awaiting_publish', 'publishing', 'founder', 'schedule', { guards: ['typed_confirm'] }),
    E('awaiting_publish', 'cancelled', 'founder', 'drop', { guards: ['confirm'] }),
    E('publishing', 'done', 'writer', 'published'),
  ],
};

export const supportMachine: Machine = {
  name: 'support',
  states: {
    inbox: { initial: true }, drafting: {}, reply_review: {}, analysis: {}, refund_review: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('inbox', 'drafting', 'support', 'triage'),
    E('drafting', 'done', 'support', 'reply'),
    E('drafting', 'refund_review', 'support', 'escalate_refund'),
    E('refund_review', 'done', 'founder', 'approve', { guards: ['confirm'] }),
    E('refund_review', 'drafting', 'founder', 'answer', { guards: ['note'] }),
    E('analysis', 'done', 'support', 'publish_report'),
  ],
};

export const opsMachine: Machine = {
  name: 'ops',
  states: {
    watch: { initial: true }, remediating: {}, verify: {}, change_review: {}, tuning: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: ['slo_ok'],
  edges: [
    E('watch', 'remediating', 'ops', 'pick_up'),
    E('remediating', 'verify', 'ops', 'mitigate'),
    E('verify', 'done', 'ops', 'confirm_healthy'),
    E('tuning', 'change_review', 'ops', 'propose_change'),
    E('change_review', 'remediating', 'founder', 'approve', { guards: ['confirm', 'attest:rollback_plan_read'] }),
    E('change_review', 'cancelled', 'founder', 'reject', { guards: ['confirm'] }),
  ],
};

export const advisoryMachine: Machine = {
  name: 'advisory',
  states: {
    question: { initial: true }, researching: {}, memo_review: {}, monitoring: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('question', 'researching', 'analyst', 'pick_up'),
    E('researching', 'done', 'analyst', 'file_memo'),
    E('researching', 'memo_review', 'analyst', 'ask_founder'),
    E('monitoring', 'done', 'analyst', 'report'),
    E('memo_review', 'done', 'founder', 'accept', { guards: ['confirm'] }),
    E('memo_review', 'researching', 'founder', 'ask_more', { guards: ['note'] }),
  ],
};

const opus: RoleConfig = { provider: 'claude', model: 'claude-opus-5-6', effort: 'high' };
const sonnet: RoleConfig = { provider: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' };
const codex: RoleConfig = { provider: 'codex', model: 'gpt-5-codex', effort: 'high' };

export interface DemoProject {
  name: string;
  company: string;
  stage_goal: string;
  machine: Machine;
  roles: Record<string, RoleConfig>;
  tasks: TaskItem[];
  metrics: MetricItem[];
  /** Titles the simulation uses for new work, so the floor never runs dry. */
  backlog: { status: string; title: string; priority: string }[];
}

const M = (key: string, label: string, value: string, delta: string | null = null, trend: MetricItem['trend'] = null, headline = false): MetricItem => ({ key, label, value, delta, trend, headline });

export function buildProjects(now: number): DemoProject[] {
  const T = (id: string, title: string, status: string, priority: string, ageMin: number, extra: Partial<TaskItem> = {}): TaskItem => ({
    id, title, status, priority, assignee: null, pr_url: null, notes: null, blocked: false,
    updated_at: stamp(now - ageMin * min), state_entered_at: stamp(now - ageMin * min), ...extra,
  });
  const pr = (n: number) => `https://github.com/nimbus-labs/nimbus-app/pull/${n}`;
  return [
    {
      name: 'nimbus-app',
      company: 'Nimbus',
      stage_goal: 'Ship offline sync 2.0 to every paid workspace',
      metrics: [M('active_users', 'Active Users', '1,284', '+8%', 'up', true), M('crash_free', 'Crash-Free', '99.8%')],
      machine: codingMachine,
      roles: {
        lead: { ...opus, access: 'draft', trigger: 'proposed' },
        engineer: { ...codex, access: 'edit', trigger: 'ready' },
        designer: { ...sonnet, access: 'edit', trigger: 'design' },
        qa: { ...sonnet, access: 'review', trigger: 'qa_review' },
      },
      tasks: [
        T('nimbus-app-r14', 'Release 2.4: offline sync, conflict banner, faster cold start', 'release_review', 'critical', 47, {
          pr_url: pr(418),
          verdict: '{"decision":"pass","risk":"medium","summary":"All 1,284 tests pass. One additive migration on sync_cursor."}',
          check_results: '{"ci_green":true,"tests_pass":true,"bundle_budget":true}',
          notes: 'Encompasses 3 approved tasks. Migration 0042 adds one nullable column and one index.',
        }),
        T('nimbus-app-112', 'Resolve write conflicts when two devices reconnect', 'doing', 'high', 18, { assignee: 'engineer', pr_url: pr(421) }),
        T('nimbus-app-109', 'Rate-limit the presence socket per workspace', 'qa_review', 'high', 9, { assignee: 'qa', pr_url: pr(419) }),
        T('nimbus-app-115', 'Empty state for the shared library', 'design', 'medium', 140),
        T('nimbus-app-116', 'Move search indexing off the request path', 'ready', 'high', 65),
        T('nimbus-app-117', 'Cut cold start below 900 ms on Android', 'ready', 'medium', 220),
        T('nimbus-app-104', 'Offline queue survives an app restart', 'approved', 'high', 300, { pr_url: pr(409) }),
        T('nimbus-app-106', 'Banner that explains a sync conflict', 'approved', 'medium', 420, { pr_url: pr(412) }),
        T('nimbus-app-101', 'Export a workspace as Markdown', 'done', 'medium', 1500, { pr_url: pr(401) }),
        T('nimbus-app-099', 'Fix a duplicate row after paste', 'done', 'low', 2100, { pr_url: pr(398) }),
      ],
      backlog: [
        { status: 'proposed', title: 'Batch the avatar requests on the team page', priority: 'medium' },
        { status: 'ready', title: 'Retry failed uploads with a backoff', priority: 'high' },
        { status: 'design', title: 'Keyboard shortcuts panel', priority: 'low' },
        { status: 'ready', title: 'Log a trace id for every sync error', priority: 'medium' },
        { status: 'proposed', title: 'Remove the legacy token refresh path', priority: 'medium' },
      ],
    },
    {
      name: 'nimbus-growth',
      company: 'Nimbus',
      stage_goal: 'Fill the 2.4 launch week with content that earns trials',
      metrics: [M('mrr', 'MRR', '$6,420', '+14%', 'up', true), M('trial_to_pro', 'Trial→Pro', '7.4%', '+0.6%', 'up')],
      machine: marketingMachine,
      roles: {
        strategist: { ...opus, access: 'draft', trigger: 'proposed' },
        writer: { ...sonnet, access: 'edit', trigger: 'writing' },
        editor: { ...opus, access: 'review', trigger: 'brand_review' },
      },
      tasks: [
        T('nimbus-growth-31', 'Launch week campaign: “Work from anywhere, really”', 'awaiting_publish', 'high', 132, {
          verdict: '{"decision":"pass","summary":"On brand. Two claims were softened to match the benchmark."}',
          check_results: '{"brand_ok":true,"links_ok":true}',
          notes: 'Five emails, one landing page, three posts. Audience: 18,400 opted-in trial users.',
        }),
        T('nimbus-growth-33', 'Case study: how a survey crew syncs from a canyon', 'writing', 'high', 24, { assignee: 'writer' }),
        T('nimbus-growth-34', 'Comparison page for teams that leave spreadsheets', 'proposed', 'medium', 80),
        T('nimbus-growth-35', 'Changelog post for conflict handling', 'writing', 'medium', 190),
        T('nimbus-growth-28', 'Onboarding email rewrite', 'done', 'medium', 2800),
      ],
      backlog: [
        { status: 'writing', title: 'Short demo script for the sync video', priority: 'medium' },
        { status: 'proposed', title: 'Partner newsletter swap with two field-work tools', priority: 'low' },
        { status: 'writing', title: 'Customer quotes for the pricing page', priority: 'medium' },
      ],
    },
    {
      name: 'nimbus-care',
      company: 'Nimbus',
      stage_goal: 'Answer every customer in under two hours',
      metrics: [M('open_tickets', 'Open Tickets', '3', '-4', 'down', true), M('median_reply', 'Median Reply', '18m')],
      machine: supportMachine,
      roles: {
        support: { ...sonnet, access: 'draft', trigger: 'inbox' },
      },
      tasks: [
        T('nimbus-care-208', 'Refund request: annual plan charged twice ($468)', 'refund_review', 'high', 21, {
          notes: 'Stripe shows two captures 40 seconds apart. The second one is a duplicate.',
        }),
        T('nimbus-care-211', 'Sync stuck at 99% on a shared iPad', 'drafting', 'high', 6, { assignee: 'support' }),
        T('nimbus-care-212', 'How do I transfer workspace ownership?', 'inbox', 'medium', 14),
        T('nimbus-care-213', 'SSO login loops after a domain change', 'inbox', 'high', 11),
        T('nimbus-care-205', 'Weekly themes: what customers asked for', 'analysis', 'medium', 95),
        T('nimbus-care-201', 'Invoice needs a VAT number', 'done', 'low', 400),
      ],
      backlog: [
        { status: 'inbox', title: 'Can I restore a deleted folder?', priority: 'medium' },
        { status: 'inbox', title: 'The API returns 429 during import', priority: 'high' },
        { status: 'analysis', title: 'Reasons for downgrades this month', priority: 'medium' },
        { status: 'inbox', title: 'Seat count does not match the invoice', priority: 'medium' },
      ],
    },
    {
      name: 'pulsepay-core',
      company: 'PulsePay',
      stage_goal: 'Bill usage to the cent, with no manual invoices',
      metrics: [M('volume_24h', 'Volume 24h', '$42.8k', '+19%', 'up', true), M('api_p95', 'API p95', '84ms')],
      machine: codingMachine,
      roles: {
        lead: { ...opus, access: 'draft', trigger: 'proposed' },
        engineer: { ...codex, access: 'edit', trigger: 'ready' },
        qa: { ...sonnet, access: 'review', trigger: 'qa_review' },
      },
      tasks: [
        T('pulsepay-core-58', 'Proposal: prorate seats by the minute, not by the day', 'proposal_review', 'high', 34, {
          notes: 'Daily proration overcharged 212 customers last quarter, by $3.10 on average. Per-minute maths removes the rounding.',
        }),
        T('pulsepay-core-55', 'Idempotency keys on every capture', 'doing', 'critical', 13, { assignee: 'engineer', pr_url: 'https://github.com/pulsepay-hq/core/pull/187' }),
        T('pulsepay-core-56', 'Dunning emails respect the customer time zone', 'ready', 'medium', 150),
        T('pulsepay-core-57', 'Webhook retries keep their order', 'qa_review', 'high', 44, { pr_url: 'https://github.com/pulsepay-hq/core/pull/185' }),
        T('pulsepay-core-51', 'Tax lines on credit notes', 'done', 'medium', 1900, { pr_url: 'https://github.com/pulsepay-hq/core/pull/171' }),
      ],
      backlog: [
        { status: 'ready', title: 'Show the next invoice amount before a plan change', priority: 'medium' },
        { status: 'proposed', title: 'One ledger entry for each partial refund', priority: 'high' },
        { status: 'ready', title: 'Export the ledger as double-entry CSV', priority: 'low' },
      ],
    },
    {
      name: 'pulsepay-ops',
      company: 'PulsePay',
      stage_goal: 'Hold 99.99% uptime on the payment path',
      metrics: [M('uptime_30d', 'Uptime 30d', '99.98%', null, null, true), M('active_alerts', 'Active Alerts', '1')],
      machine: opsMachine,
      roles: {
        ops: { ...codex, access: 'edit', trigger: 'watch' },
      },
      tasks: [
        T('pulsepay-ops-77', 'Ledger replica lag above 8 s in eu-west', 'remediating', 'critical', 12, { assignee: 'ops' }),
        T('pulsepay-ops-79', 'Certificate for the status page expires in 9 days', 'watch', 'medium', 260),
        T('pulsepay-ops-80', 'Size the worker pool for month-end invoices', 'tuning', 'high', 170, { blocked_on: 'pulsepay-ops-77', blocked: true, blocked_status: 'remediating' }),
        T('pulsepay-ops-74', 'Rotate the object storage keys', 'done', 'high', 1300),
      ],
      backlog: [
        { status: 'watch', title: 'Queue depth alert on the webhook worker', priority: 'high' },
        { status: 'verify', title: 'Confirm that nightly backups restore', priority: 'medium' },
        { status: 'watch', title: 'Disk at 81% on the metrics node', priority: 'medium' },
      ],
    },
    {
      name: 'eigen-advisory',
      company: 'Eigen HQ',
      stage_goal: 'One clear answer a day for the whole portfolio',
      metrics: [M('portfolio_mrr', 'Portfolio MRR', '$11.9k', '+16%', 'up', true), M('runway', 'Runway', '28 mo', null, null, true)],
      machine: advisoryMachine,
      roles: {
        analyst: { ...opus, access: 'review', trigger: 'question' },
      },
      tasks: [
        T('eigen-advisory-12', 'Can PulsePay replace the Stripe plan inside Nimbus?', 'researching', 'high', 9, { assignee: 'analyst' }),
        T('eigen-advisory-13', 'Runway if Nimbus grows 8% a month', 'question', 'medium', 200),
        T('eigen-advisory-10', 'Which product earns the next hire?', 'done', 'medium', 1700),
      ],
      backlog: [
        { status: 'question', title: 'Compare token spend with revenue for each company', priority: 'medium' },
        { status: 'monitoring', title: 'Watch three competitors for price changes', priority: 'low' },
        { status: 'question', title: 'Where do the two customer lists overlap?', priority: 'medium' },
      ],
    },
  ];
}

/** What a running role reports, in the order a real session does it. */
export const activities: Record<string, string[]> = {
  lead: ['Reading the sprint goal', 'Grep “token refresh” in src/auth', 'Comparing two approaches', 'Drafting a proposal', 'Sizing the work'],
  engineer: ['Edit src/sync/conflict.ts', 'npm test sync/conflict', 'Reading src/sync/queue.ts', 'Edit src/sync/merge.ts', '41 of 41 tests pass', 'git push origin sync-conflicts', 'Fixing a type error in merge.ts'],
  designer: ['Sketching three layouts', 'Checking contrast on dark surfaces', 'Edit library/EmptyState.tsx', 'Exporting component states'],
  qa: ['Reading the diff of PR 419', 'npx playwright test presence', 'Replaying 500 socket joins', 'Checking the rate-limit headers', 'Writing the verdict'],
  strategist: ['Reading trial conversion by channel', 'Ranking six campaign ideas', 'Writing the brief'],
  writer: ['Drafting the opening scene', 'Cutting 180 words', 'Checking a quote against the transcript', 'Writing three headlines', 'Edit drafts/canyon-crew.md'],
  editor: ['Reading the draft aloud', 'Checking claims against the benchmark', 'Marking two passive sentences'],
  support: ['Reading the customer’s last 3 tickets', 'Searching the help center', 'Reproducing on iPadOS', 'Drafting a reply', 'Attaching a sync log guide'],
  analyst: ['Reading both pricing pages', 'Pulling 12 months of invoices', 'Modeling the fee difference', 'Checking the churn assumption', 'Writing the one-page memo'],
  ops: ['Reading replica lag for eu-west', 'Throttling the backfill job', 'kubectl rollout status ledger-api', 'Watching lag fall: 5.1 s', 'Writing the incident note'],
};

export const summaries: Record<string, string> = {
  lead: 'Promoted one task and sharpened its acceptance criteria.',
  engineer: 'Built the change, added tests, and opened a PR.',
  designer: 'Delivered specs and all component states.',
  qa: 'Verified the change against its acceptance criteria.',
  strategist: 'Wrote a brief with audience, claim and channel.',
  writer: 'Finished a draft and passed it to the editor.',
  editor: 'Reviewed the draft against the brand guide.',
  support: 'Answered the customer and linked the right guide.',
  analyst: 'Filed a one-page memo with a clear recommendation.',
  ops: 'Mitigated the incident and wrote the note.',
};

/** Work that is in progress when the demo starts. */
export const openingRuns: { project: string; role: string; task: string; startedMin: number }[] = [
  { project: 'nimbus-app', role: 'engineer', task: 'nimbus-app-112', startedMin: 18 },
  { project: 'nimbus-app', role: 'qa', task: 'nimbus-app-109', startedMin: 5 },
  { project: 'nimbus-growth', role: 'writer', task: 'nimbus-growth-33', startedMin: 11 },
  { project: 'pulsepay-core', role: 'engineer', task: 'pulsepay-core-55', startedMin: 13 },
  { project: 'pulsepay-ops', role: 'ops', task: 'pulsepay-ops-77', startedMin: 8 },
  { project: 'eigen-advisory', role: 'analyst', task: 'eigen-advisory-12', startedMin: 9 },
];

export function buildHistory(projects: DemoProject[], now: number, rnd: () => number): RunItem[] {
  const runs: RunItem[] = [];
  const cast = projects.flatMap((p) => Object.entries(p.roles).map(([role, cfg]) => ({ p, role, cfg })))
    // The busiest roles run more often, as the daily history shows.
    .flatMap((c) => Array.from({ length: { engineer: 6, qa: 3, writer: 3 }[c.role] ?? 1 }, () => c));
  let t = now - 23.5 * 60 * min;
  let id = 1800;
  while (t < now - 24 * min) {
    const { p, role, cfg } = cast[Math.floor(rnd() * cast.length)];
    const dur = 4 + Math.floor(rnd() * 26);
    const roll = rnd();
    const task = p.tasks[Math.floor(rnd() * p.tasks.length)];
    const tokens = Math.round((40 + rnd() * 190) * 1000);
    if (t + dur * min < now) {
      runs.push({
        id: id++, started_at: stamp(t), agent: role, status: roll < 0.88 ? 'succeeded' : roll < 0.95 ? 'failed' : 'capped',
        summary: roll < 0.88 ? summaries[role] : roll < 0.95 ? 'Stopped: a check failed twice.' : 'Provider limit reached. The run will resume.',
        dur_min: dur, project: p.name, model: cfg.model, provider: cfg.provider, task_id: task.id, task_ids: [task.id],
        input_tokens: tokens, cost_usd: cfg.provider === 'claude' ? Math.round(tokens * 0.0042) / 1000 : null,
      });
    }
    t += (8 + rnd() * 34) * min;
  }
  return runs.reverse();
}

/** Prompt tokens per day in thousands, oldest first. Today is computed from the runs. */
export const spendHistory: Record<string, number[]> = {
  engineer: [1840, 2110, 1960, 2480, 2720, 980, 760, 2260, 2540, 2890, 3120, 2760, 3340],
  qa: [720, 810, 940, 1020, 1180, 420, 310, 990, 1080, 1260, 1390, 1210, 1480],
  writer: [510, 620, 480, 700, 830, 260, 190, 640, 910, 1040, 980, 1120, 1190],
  other: [930, 1010, 1160, 1090, 1310, 540, 470, 1180, 1240, 1420, 1510, 1390, 1620],
};

export const gateStats: GateStat[] = [
  { project: 'nimbus-app', state: 'proposal_review', n: 34, pct: 94, wait_median_s: 2700, candidate: true },
  { project: 'nimbus-app', state: 'release_review', n: 11, pct: 82, wait_median_s: 5400, candidate: false },
  { project: 'nimbus-growth', state: 'brief_review', n: 19, pct: 74, wait_median_s: 7900, candidate: false },
  { project: 'nimbus-growth', state: 'awaiting_publish', n: 16, pct: 88, wait_median_s: 10800, candidate: false },
  { project: 'nimbus-care', state: 'refund_review', n: 27, pct: 96, wait_median_s: 1500, candidate: true },
  { project: 'pulsepay-core', state: 'proposal_review', n: 21, pct: 90, wait_median_s: 3300, candidate: false },
  { project: 'pulsepay-ops', state: 'change_review', n: 8, pct: 100, wait_median_s: 1260, candidate: false },
];

/** Steps spread over a run, as the hook log records them. */
export function stepsFor(role: string, title: string, from: number, to: number, offset = 0): RunStep[] {
  const acts = activities[role] ?? ['Working'];
  const n = Math.max(3, Math.min(9, Math.round((to - from) / (2.2 * min))));
  const gap = (to - from) / (n + 1);
  return [
    { ts: stamp(from), kind: 'start', message: `Picked up “${title}”` },
    ...Array.from({ length: n }, (_, i): RunStep => ({ ts: stamp(from + gap * (i + 0.6 + ((i * 7) % 5) * 0.09)), kind: 'activity', message: acts[(i + offset) % acts.length] })),
  ];
}

/** The full story of a finished run. The run id seeds it, so each run always tells the same one. */
export function historicDetail(run: RunItem, project: DemoProject): RunDetail {
  const from = Date.parse(`${run.started_at.replace(' ', 'T')}Z`);
  const to = from + (run.dur_min ?? 5) * min;
  const id = run.id ?? 0;
  const task = project.tasks.find((t) => t.id === run.task_id);
  const edges = project.machine.edges.filter((e) => e.by === run.agent);
  const ok = run.status === 'succeeded';
  const done = edges.find((e) => !['claim', 'triage', 'pick_up'].includes(e.verb)) ?? edges[0];
  const claim = edges.find((e) => ['claim', 'triage', 'pick_up'].includes(e.verb) && e.to === done?.from);
  const events = stepsFor(run.agent, task?.title ?? run.task_id ?? 'a task', from, to, id);
  const transitions: RunDetail['transitions'] = [];
  const fire = (e: MachineEdge | undefined, at: number) => {
    if (!e || !run.task_id) return;
    transitions.push({ ts: stamp(at), task_id: run.task_id, verb: e.verb, from_state: e.from, to_state: e.to, actor: run.agent });
    events.push({ ts: stamp(at), kind: 'fire', message: `${e.verb.replace(/_/g, ' ')}: ${e.from.replace(/_/g, ' ')} → ${e.to.replace(/_/g, ' ')}` });
  };
  fire(claim, from + 20_000);
  if (ok) fire(done, to - 15_000);
  if (ok && id % 5 === 0) events.push({ ts: stamp(to - 9000), kind: 'learn', message: 'Saved a learning for the next run' });
  events.push({ ts: stamp(to), kind: 'end', message: run.summary || run.status });
  events.sort((a, b) => a.ts.localeCompare(b.ts));
  return {
    run, transitions, events: events.map((e, i) => ({ ...e, id: id * 100 + i })),
    tasks: run.task_id ? [{ task_id: run.task_id, verb: ok ? done?.verb ?? null : claim?.verb ?? null }] : [],
  };
}
