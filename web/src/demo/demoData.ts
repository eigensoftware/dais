import type { CompanyBranding, GateStat, GoalBet, GoalConstraint, GoalDiagnosis, GoalStage, Machine, MachineEdge, MetricItem, MilestoneItem, RoleConfig, RunDetail, RunItem, RunStep, ShippedItem, TaskItem } from '../types';
import { EMBLEMS } from '../model/emblem';
import { verdictOf } from '../model/goal';

/** The demo portfolio: three fictional companies, six departments, thirteen roles. */

const min = 60_000;
export const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

const E = (from: string, to: string, by: string, verb: string, extra: Partial<MachineEdge> = {}): MachineEdge => ({ from, to, by, verb, ...extra });

export const codingMachine: Machine = {
  name: 'coding',
  states: {
    proposed: { initial: true }, note: { initial: true }, proposal_review: {}, ready: {}, design: {}, doing: {}, qa_review: {},
    blocked: {}, escalated: {}, approved: { band: 'WAITING' }, release_open: { initial: true }, release_review: {}, releasing: {},
    release_failed: {}, deferred: { band: 'WAITING', history: true }, done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: ['tests_pass'],
  edges: [
    E('proposed', 'proposal_review', 'lead', 'submit'),
    E('proposed', 'ready', 'lead', 'promote'),
    E('note', 'done', 'founder', 'acknowledge'),
    E('proposal_review', 'done', 'founder', 'approve', { guards: ['confirm'], yolo: true, effect: { spawn: { template: 'impl', initial: 'ready', by: 'engineer', rel: 'from_proposal' } } }),
    E('proposal_review', 'proposed', 'founder', 'request_changes'),
    E('proposed', 'cancelled', 'founder', 'reject', { guards: ['confirm'] }),
    E('proposed', 'deferred', 'founder', 'defer'),
    E('ready', 'doing', 'engineer', 'claim'),
    E('ready', 'design', 'engineer', 'needs_design'),
    E('ready', 'deferred', 'founder', 'defer'),
    E('ready', 'cancelled', 'founder', 'cancel', { guards: ['confirm'] }),
    E('design', 'ready', 'designer', 'design_done'),
    E('design', 'ready', 'founder', 'skip_design'),
    E('doing', 'qa_review', 'engineer', 'complete'),
    E('qa_review', 'approved', 'qa', 'pass', { guards: ['verify:tests_pass'] }),
    E('qa_review', 'blocked', 'qa', 'fail', { effect: { spawn: { template: 'fix', initial: 'ready', by: 'engineer', rel: 'blocks_parent' } }, bounce: { after: 2, to: 'escalated' } }),
    E('blocked', 'qa_review', 'system', 'unblocked', { guards: ['unblocked'] }),
    E('escalated', 'ready', 'founder', 'resume', { guards: ['note'] }),
    E('escalated', 'cancelled', 'founder', 'cancel', { guards: ['confirm'] }),
    E('approved', 'done', 'system', 'released'),
    E('release_open', 'release_review', 'engineer', 'assemble'),
    E('release_review', 'releasing', 'founder', 'greenlight', { guards: ['typed_confirm', 'attest:migration_reviewed when task:touches_migrations'] }),
    E('release_review', 'cancelled', 'founder', 'abort', { guards: ['confirm'] }),
    E('releasing', 'done', 'engineer', 'shipped', { effect: { script: { name: 'release', outward: true }, then: 'encompassed:approved->done' } }),
    E('release_failed', 'release_open', 'founder', 'retry'),
    E('release_failed', 'cancelled', 'founder', 'give_up', { guards: ['confirm'] }),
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
    E('brief_review', 'done', 'founder', 'approve', { guards: ['confirm'], effect: { spawn: { template: 'content', initial: 'writing', by: 'writer', rel: 'from_proposal' } } }),
    E('brief_review', 'proposed', 'founder', 'request_changes'),
    E('proposed', 'cancelled', 'founder', 'reject', { guards: ['confirm'] }),
    E('writing', 'brand_review', 'writer', 'submit_draft'),
    E('brand_review', 'awaiting_publish', 'editor', 'approve', { guards: ['verify:brand_ok'] }),
    E('brand_review', 'writing', 'editor', 'request_changes'),
    E('awaiting_publish', 'publishing', 'founder', 'schedule', { guards: ['typed_confirm'] }),
    E('awaiting_publish', 'cancelled', 'founder', 'drop', { guards: ['confirm'] }),
    E('publishing', 'done', 'writer', 'published', { effect: { script: { name: 'publish', outward: true } } }),
  ],
};

export const supportMachine: Machine = {
  name: 'support',
  states: {
    incoming: { initial: true }, triaging: {}, reply_review: {}, escalated: {}, waiting_fix: { band: 'WAITING' }, sending: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('incoming', 'triaging', 'support', 'claim'),
    E('incoming', 'cancelled', 'founder', 'spam', { guards: ['confirm'] }),
    E('triaging', 'reply_review', 'support', 'draft_reply', { guards: ['note'] }),
    E('triaging', 'escalated', 'support', 'escalate', { guards: ['note'] }),
    E('triaging', 'waiting_fix', 'support', 'needs_fix', { guards: ['note'] }),
    E('waiting_fix', 'triaging', 'system', 'unblocked', { guards: ['unblocked'] }),
    E('waiting_fix', 'triaging', 'founder', 'reopen'),
    E('reply_review', 'sending', 'founder', 'approve_send', { guards: ['confirm'], yolo: true }),
    E('reply_review', 'triaging', 'founder', 'revise', { guards: ['note'] }),
    E('reply_review', 'cancelled', 'founder', 'drop', { guards: ['confirm'] }),
    E('escalated', 'sending', 'founder', 'resolve', { guards: ['typed_confirm', 'note'] }),
    E('escalated', 'triaging', 'founder', 'return', { guards: ['note'] }),
    E('escalated', 'cancelled', 'founder', 'close', { guards: ['confirm'] }),
    E('sending', 'done', 'support', 'sent', { effect: { script: { name: 'send_reply', outward: true } } }),
  ],
};

export const opsMachine: Machine = {
  name: 'ops',
  states: {
    alert: { initial: true }, investigating: {}, action_review: {}, mitigating: {}, postmortem: {},
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('alert', 'investigating', 'ops', 'claim'),
    E('alert', 'cancelled', 'founder', 'dismiss', { guards: ['confirm'] }),
    E('investigating', 'action_review', 'ops', 'propose_fix', { guards: ['note'] }),
    E('investigating', 'postmortem', 'ops', 'self_healed', { guards: ['note'] }),
    E('action_review', 'mitigating', 'founder', 'authorize', { guards: ['typed_confirm'] }),
    E('action_review', 'investigating', 'founder', 'rethink', { guards: ['note'] }),
    E('action_review', 'cancelled', 'founder', 'abort', { guards: ['confirm'] }),
    E('mitigating', 'postmortem', 'ops', 'mitigated', { effect: { script: { name: 'ops_mitigate', outward: true } } }),
    E('mitigating', 'action_review', 'ops', 'escalate', { guards: ['note'] }),
    E('postmortem', 'done', 'founder', 'close', { guards: ['confirm'], yolo: true }),
  ],
};

export const advisoryMachine: Machine = {
  name: 'advisory',
  states: {
    raised: { initial: true }, analyzing: {}, needs_you: {}, recommended: {}, deferred: { band: 'WAITING', history: true },
    done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('raised', 'analyzing', 'analyst', 'claim'),
    E('analyzing', 'recommended', 'analyst', 'recommend'),
    E('analyzing', 'needs_you', 'analyst', 'need_input'),
    E('needs_you', 'analyzing', 'founder', 'answer'),
    E('recommended', 'done', 'founder', 'accept'),
    E('recommended', 'analyzing', 'founder', 'dig_deeper'),
    E('raised', 'cancelled', 'founder', 'cancel', { guards: ['confirm'] }),
    E('raised', 'deferred', 'founder', 'defer'),
    E('recommended', 'deferred', 'founder', 'defer'),
    E('deferred', 'raised', 'founder', 'undefer'),
    E('deferred', 'cancelled', 'founder', 'cancel', { guards: ['confirm'] }),
  ],
};

const opus: RoleConfig = { provider: 'claudeAgent', model: 'claude-opus-5-6', effort: 'high' };
const sonnet: RoleConfig = { provider: 'claudeAgent', model: 'claude-sonnet-5-6', effort: 'medium' };
const neon: RoleConfig = { provider: 'antigravity', model: 'gemini-4-neon', effort: 'high' };
const codex: RoleConfig = { provider: 'codex', model: 'gpt-5-codex', effort: 'high' };

export interface DemoProject {
  name: string;
  company: string;
  kind?: string;
  stage_goal: string;
  machine: Machine;
  roles: Record<string, RoleConfig>;
  tasks: TaskItem[];
  metrics: MetricItem[];
  /** Scheduled roles sleep in these hours. */
  quiet_hours?: string;
  /** Titles the simulation uses for new work, so the floor never runs dry. */
  backlog: { status: string; title: string; priority: string }[];
}

export const gmMachine: Machine = {
  name: 'gm',
  states: {
    proposed: { initial: true }, proposal_review: {}, active: { band: 'WAITING' }, measuring: { band: 'WAITING' }, scoring: {}, verdict_review: {},
    deferred: { band: 'WAITING' }, done: { terminal: true }, cancelled: { terminal: true },
  },
  checks: [],
  edges: [
    E('proposed', 'proposal_review', 'gm', 'submit'),
    E('proposal_review', 'active', 'founder', 'approve', { guards: ['confirm'] }),
    E('proposal_review', 'proposed', 'founder', 'request_changes', { guards: ['note'] }),
    E('proposal_review', 'cancelled', 'founder', 'reject', { guards: ['confirm'] }),
    E('proposal_review', 'deferred', 'founder', 'defer'),
    E('active', 'measuring', 'system', 'launched'),
    E('active', 'measuring', 'founder', 'launch_now', { guards: ['note'] }),
    E('active', 'cancelled', 'founder', 'stop', { guards: ['confirm'] }),
    E('measuring', 'scoring', 'system', 'window_closed'),
    E('measuring', 'scoring', 'founder', 'score_now', { guards: ['note'] }),
    E('measuring', 'cancelled', 'founder', 'stop', { guards: ['confirm'] }),
    E('scoring', 'verdict_review', 'gm', 'submit_verdict'),
    E('verdict_review', 'done', 'founder', 'scale', { guards: ['confirm'] }),
    E('verdict_review', 'done', 'founder', 'close', { guards: ['confirm'] }),
    E('verdict_review', 'measuring', 'founder', 'extend', { guards: ['note'] }),
    E('deferred', 'proposed', 'founder', 'reopen', { guards: ['note'] }),
  ],
};

const M = (key: string, label: string, value: string, delta: string | null = null, trend: MetricItem['trend'] = null, headline = false): MetricItem => ({ key, label, value, delta, trend, headline });

export function buildProjects(now: number): DemoProject[] {
  const T = (id: string, title: string, status: string, priority: string, ageMin: number, extra: Partial<TaskItem> = {}): TaskItem => ({
    id, title, status, priority, assignee: null, pr_url: null, notes: null, blocked: false,
    updated_at: stamp(now - ageMin * min), state_entered_at: stamp(now - ageMin * min), ...extra,
  });
  const pr = (n: number) => `https://github.com/sundial-studio-example/sundial-app/pull/${n}`;
  return [
    {
      name: 'sundial-app',
      company: 'Sundial Studio',
      stage_goal: 'Ship offline sync 2.0 to every paid workspace',
      metrics: [M('active_users', 'Active Users', '1,284', '+8%', 'up', true), M('crash_free', 'Crash-Free', '99.8%')],
      machine: codingMachine,
      roles: {
        lead: { ...opus, access: 'draft', trigger: 'proposed' },
        engineer: { ...codex, access: 'edit', trigger: 'ready' },
        designer: { ...sonnet, access: 'edit', trigger: 'design' },
        qa: { ...neon, access: 'review', trigger: 'qa_review' },
      },
      tasks: [
        T('sundial-app-r14', 'Release 2.4: offline sync, conflict banner, faster cold start', 'release_review', 'critical', 47, {
          pr_url: pr(418),
          verdict: '{"decision":"pass","risk":"medium","summary":"All 1,284 tests pass. One additive migration on sync_cursor."}',
          check_results: '{"ci_green":true,"tests_pass":true,"bundle_budget":true}',
          notes: 'Encompasses 3 approved tasks. Migration 0042 adds one nullable column and one index.',
        }),
        T('sundial-app-112', 'Resolve write conflicts when two devices reconnect', 'doing', 'high', 18, { assignee: 'engineer', pr_url: pr(421) }),
        T('sundial-app-109', 'Rate-limit the presence socket per workspace', 'qa_review', 'high', 9, { assignee: 'qa', pr_url: pr(419) }),
        T('sundial-app-115', 'Empty state for the shared library', 'design', 'medium', 140),
        T('sundial-app-116', 'Move search indexing off the request path', 'doing', 'high', 7, { assignee: 'engineer', pr_url: pr(423) }),
        T('sundial-app-117', 'Cut cold start below 900 ms on Android', 'ready', 'medium', 220),
        T('sundial-app-104', 'Offline queue survives an app restart', 'approved', 'high', 300, { pr_url: pr(409) }),
        T('sundial-app-106', 'Banner that explains a sync conflict', 'approved', 'medium', 420, { pr_url: pr(412) }),
        T('sundial-app-108', 'Sync status in the title bar', 'approved', 'medium', 510, { pr_url: pr(414) }),
        T('sundial-app-101', 'Export a workspace as Markdown', 'done', 'medium', 1500, { pr_url: pr(401) }),
        T('sundial-app-099', 'Fix a duplicate row after paste', 'done', 'low', 2100, { pr_url: pr(398) }),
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
      name: 'sundial-growth',
      company: 'Sundial Studio',
      stage_goal: 'Fill the 2.4 launch week with clear product guides',
      metrics: [M('mrr', 'MRR', '$6,420', '+14%', 'up', true), M('trial_to_pro', 'Trial→Pro', '7.4%', '+0.6%', 'up')],
      machine: marketingMachine,
      quiet_hours: '23-7',
      roles: {
        strategist: { ...opus, access: 'draft', trigger: 'every:24h' },
        writer: { ...sonnet, access: 'edit', trigger: 'writing' },
        editor: { ...opus, access: 'review', trigger: 'every:6h' },
      },
      tasks: [
        T('sundial-growth-31', 'Launch week campaign: “Work offline, sync cleanly”', 'awaiting_publish', 'high', 132, {
          verdict: '{"decision":"pass","summary":"On brand. Two claims were softened to match the benchmark."}',
          check_results: '{"brand_ok":true,"links_ok":true}',
          notes: 'Five emails, one landing page, three posts. Audience: 18,400 opted-in trial users.',
        }),
        T('sundial-growth-33', 'Case study: how a survey crew syncs from a canyon', 'writing', 'high', 24, { assignee: 'writer' }),
        T('sundial-growth-34', 'Comparison page for teams leaving spreadsheets', 'proposed', 'medium', 80),
        T('sundial-growth-35', 'Changelog post for conflict handling', 'writing', 'medium', 190),
        T('sundial-growth-28', 'Onboarding email rewrite', 'done', 'medium', 2800),
      ],
      backlog: [
        { status: 'writing', title: 'Short demo script for the sync video', priority: 'medium' },
        { status: 'proposed', title: 'Partner newsletter swap with two field-work tools', priority: 'low' },
        { status: 'writing', title: 'Customer quotes for the pricing page', priority: 'medium' },
      ],
    },
    {
      name: 'sundial-care',
      company: 'Sundial Studio',
      stage_goal: 'Answer every customer in under two hours',
      metrics: [M('open_tickets', 'Open Tickets', '3', '-4', 'down', true), M('median_reply', 'Median Reply', '18m')],
      machine: supportMachine,
      roles: {
        support: { ...sonnet, access: 'draft', trigger: 'incoming' },
      },
      tasks: [
        T('sundial-care-208', 'Refund request: annual plan charged twice ($468)', 'escalated', 'high', 21, {
          notes: 'Billing shows two captures 40 seconds apart. The second charge is a duplicate.',
        }),
        T('sundial-care-211', 'Sync stuck at 99% on a shared iPad', 'triaging', 'high', 6, { assignee: 'support' }),
        T('sundial-care-212', 'How do I transfer workspace ownership?', 'incoming', 'medium', 14),
        T('sundial-care-213', 'SSO login loops after a domain change', 'incoming', 'high', 11),
        T('sundial-care-205', 'Export job times out on large workspaces', 'waiting_fix', 'medium', 95),
        T('sundial-care-201', 'Invoice needs a VAT number', 'done', 'low', 400),
      ],
      backlog: [
        { status: 'incoming', title: 'Can I restore a deleted folder?', priority: 'medium' },
        { status: 'incoming', title: 'The API returns 429 during import', priority: 'high' },
        { status: 'incoming', title: 'Seat count does not match the invoice', priority: 'medium' },
      ],
    },
    {
      name: 'meridian-core',
      company: 'Meridian Capital',
      stage_goal: 'Reconcile usage billing with zero manual invoices',
      metrics: [M('volume_24h', 'Volume 24h', '$42.8k', '+19%', 'up', true), M('api_p95', 'API p95', '84ms')],
      machine: codingMachine,
      roles: {
        lead: { ...opus, access: 'draft', trigger: 'proposed' },
        engineer: { ...codex, access: 'edit', trigger: 'ready' },
        qa: { ...neon, access: 'review', trigger: 'qa_review' },
      },
      tasks: [
        T('meridian-core-58', 'Proposal: prorate seats by the minute instead of the day', 'proposal_review', 'high', 34, {
          notes: 'Daily proration overcharged 212 customers last quarter, by $3.10 on average. Per-minute rounding removes the drift.',
        }),
        T('meridian-core-55', 'Idempotency keys on every settlement capture', 'doing', 'critical', 13, { assignee: 'engineer', pr_url: 'https://github.com/meridian-example/core/pull/187' }),
        T('meridian-core-56', 'Dunning emails respect the customer time zone', 'ready', 'medium', 150),
        T('meridian-core-57', 'Webhook retries preserve event order', 'qa_review', 'high', 44, { pr_url: 'https://github.com/meridian-example/core/pull/185' }),
        T('meridian-core-54', 'Partial refunds round to the cent', 'blocked', 'high', 58, {
          pr_url: 'https://github.com/meridian-example/core/pull/183', notes: 'QA: a refund split over three captures loses one cent.',
        }),
        T('meridian-core-59', '[fix] Partial refunds round to the cent', 'ready', 'high', 58),
        ...['Ledger export keeps the time zone of the account', 'Retry a capture after a network timeout', 'Invoice preview loads in one request', 'Round each tax line once', 'Audit log for every manual credit']
          .map((title, i) => T(`meridian-core-${46 + i}`, title, 'approved', 'medium', 260 + i * 70, { pr_url: `https://github.com/meridian-example/core/pull/${175 + i}` })),
        T('meridian-core-51', 'Tax lines on credit notes', 'done', 'medium', 1900, { pr_url: 'https://github.com/meridian-example/core/pull/171' }),
      ],
      backlog: [
        { status: 'ready', title: 'Show the next invoice amount before a plan change', priority: 'medium' },
        { status: 'proposed', title: 'One ledger entry for each partial refund', priority: 'high' },
        { status: 'ready', title: 'Export the ledger as double-entry CSV', priority: 'low' },
      ],
    },
    {
      name: 'meridian-ops',
      company: 'Meridian Capital',
      stage_goal: 'Hold 99.99% uptime on the settlement path',
      metrics: [M('uptime_30d', 'Uptime 30d', '99.98%', null, null, true), M('active_alerts', 'Active Alerts', '1')],
      machine: opsMachine,
      roles: {
        ops: { ...codex, access: 'edit', trigger: 'alert' },
      },
      tasks: [
        T('meridian-ops-77', 'Ledger replica lag above 8 s in eu-west', 'investigating', 'critical', 12, { assignee: 'ops' }),
        T('meridian-ops-79', 'Certificate for the status page expires in 9 days', 'alert', 'medium', 260),
        T('meridian-ops-80', 'Size the worker pool for month-end invoices', 'alert', 'high', 170, { blocked_on: 'meridian-ops-77', blocked: true, blocked_status: 'investigating' }),
        T('meridian-ops-74', 'Rotate the object storage keys', 'done', 'high', 1300),
      ],
      backlog: [
        { status: 'alert', title: 'Queue depth alert on the webhook worker', priority: 'high' },
        { status: 'alert', title: 'Disk at 81% on the metrics node', priority: 'medium' },
      ],
    },
    {
      name: 'meridian-gm',
      company: 'Meridian Capital',
      kind: 'gm',
      stage_goal: 'Grow net settlement volume to $100k/day through high-conviction bets',
      metrics: [M('ad_spend', 'Ad Spend', '$0'), M('active_bets', 'Active Bets', '3')],
      machine: gmMachine,
      roles: { gm: { ...opus, access: 'draft', trigger: 'every:12h' } },
      tasks: [
        T('meridian-gm-1', 'Expand instant payouts to EU merchants', 'active', 'high', 2 * 1440, {
          notes: 'Target stage: merchants on instant payouts. The plan has two tasks, in meridian-core and meridian-ops.',
        }),
        T('meridian-gm-2', 'Self-serve annual contract checkout', 'proposal_review', 'high', 95, {
          notes: 'Merchants wait four days for a contract. A self-serve checkout removes that step. The plan needs no ad spend.',
        }),
        T('meridian-gm-3', 'Cut settlement retry latency below 200ms', 'deferred', 'medium', 4 * 1440),
        T('meridian-gm-4', 'Guided setup for new merchants', 'measuring', 'high', 5 * 1440),
        T('meridian-gm-5', 'One-click retry for a failed capture', 'verdict_review', 'high', 190, {
          verdict: '{"verdict":"worked","summary":"Daily volume rose 11% in the window, and no other launch touched the metric."}',
          notes: 'The window closed with 212 samples. The GM recommends to keep the change and to offer it in the API.',
        }),
        T('meridian-gm-6', 'Shorter application form', 'scoring', 'medium', 140),
        T('meridian-gm-0', 'Prorate usage billing by the minute', 'done', 'medium', 9 * 1440, { verdict: '{"verdict":"worked","summary":"Invoice disputes fell by half."}' }),
        T('meridian-gm-7', 'Weekly volume digest for merchants', 'done', 'medium', 16 * 1440, { verdict: '{"verdict":"flat","summary":"Merchants read the digest, but the volume did not move."}' }),
        T('meridian-gm-8', 'Phone number as a required field', 'done', 'low', 23 * 1440, { verdict: '{"verdict":"hurt","summary":"Applications fell by 14%. The field is gone again."}' }),
      ],
      backlog: [
        { status: 'proposed', title: 'Multi-currency treasury sweep experiment', priority: 'high' },
      ],
    },
    {
      name: 'harbor-advisory',
      company: 'Harbor Counsel',
      stage_goal: 'Decision briefs for the portfolio with no automatic actions',
      metrics: [M('portfolio_mrr', 'Portfolio MRR', '$11.9k', '+16%', 'up', true), M('runway', 'Runway', '28 mo', null, null, true)],
      machine: advisoryMachine,
      roles: {
        analyst: { ...opus, access: 'draft', trigger: 'raised' },
      },
      tasks: [
        T('harbor-advisory-12', 'Should Sundial Studio bundle annual billing discounts?', 'analyzing', 'high', 9, { assignee: 'analyst' }),
        T('harbor-advisory-13', 'Runway if Sundial grows 8% a month', 'raised', 'medium', 200),
        T('harbor-advisory-10', 'Which product needs the next engineer?', 'done', 'medium', 1700),
      ],
      backlog: [
        { status: 'raised', title: 'Compare token spend with revenue for each company', priority: 'medium' },
        { status: 'raised', title: 'Review vendor contract renewals for Q3', priority: 'low' },
        { status: 'raised', title: 'Where do the two customer lists overlap?', priority: 'medium' },
      ],
    },
  ];
}

/**
 * Large multi-wing demo fixture (`?demo=large`): showcases a 3-wing deck (Sundial Studio),
 * a 6-wing deck WITH an inner-courtyard GM wing (Meridian Capital), and a 6-wing deck WITHOUT
 * a GM wing (Atlas Labs) side by side on one campus.
 */
export function buildLargeProjects(now: number): DemoProject[] {
  const base = buildProjects(now);
  const T = (id: string, title: string, status: string, priority: string, ageMin: number, extra: Partial<TaskItem> = {}): TaskItem => ({
    id, title, status, priority, assignee: null, pr_url: null, notes: null, blocked: false,
    updated_at: stamp(now - ageMin * min), state_entered_at: stamp(now - ageMin * min), ...extra,
  });
  const sundial = base.filter((p) => p.company === 'Sundial Studio');
  const meridian = base.filter((p) => p.company === 'Meridian Capital');
  const extraMeridian: DemoProject[] = [
    {
      name: 'meridian-web',
      company: 'Meridian Capital',
      stage_goal: 'Fast billing portal and merchant onboarding',
      metrics: [M('signup_conv', 'Signup Conv', '9.2%', '+1.1%', 'up', true)],
      machine: codingMachine,
      roles: { engineer: { ...codex, access: 'edit', trigger: 'ready' }, qa: { ...neon, access: 'review', trigger: 'qa_review' } },
      tasks: [
        T('meridian-web-1', 'Instant invoice preview drawer', 'ready', 'high', 35),
        T('meridian-web-2', 'Tax ID validation on checkout', 'done', 'medium', 420),
      ],
      backlog: [{ status: 'ready', title: 'CSV export for payout ledger', priority: 'medium' }],
    },
    {
      name: 'meridian-growth',
      company: 'Meridian Capital',
      stage_goal: 'Publish transparent billing architecture guides',
      metrics: [M('leads_7d', 'Leads 7d', '84', '+12%', 'up', true)],
      machine: marketingMachine,
      roles: { strategist: { ...opus, access: 'draft', trigger: 'proposed' }, writer: { ...sonnet, access: 'edit', trigger: 'writing' } },
      tasks: [
        T('meridian-growth-1', 'Guide: Designing idempotent billing webhooks', 'writing', 'high', 40),
      ],
      backlog: [{ status: 'writing', title: 'Benchmark: Sub-second ledger reconciliation', priority: 'medium' }],
    },
    {
      name: 'meridian-care',
      company: 'Meridian Capital',
      stage_goal: 'Resolve merchant settlement inquiries in under 1 hour',
      metrics: [M('csat', 'CSAT', '99.1%', null, null, true)],
      machine: supportMachine,
      roles: { support: { ...sonnet, access: 'draft', trigger: 'incoming' } },
      tasks: [
        T('meridian-care-1', 'Wire reference number lookup for batch #402', 'incoming', 'medium', 28),
      ],
      backlog: [{ status: 'incoming', title: 'Clarify VAT reverse-charge format', priority: 'low' }],
    },
  ];
  const atlas: DemoProject[] = [
    {
      name: 'atlas-core',
      company: 'Atlas Labs',
      stage_goal: 'Keep real-time collaborative canvas smooth at 120fps',
      metrics: [M('fps_p95', 'Frame p95', '118fps', '+6%', 'up', true)],
      machine: codingMachine,
      roles: { engineer: { ...codex, access: 'edit', trigger: 'ready' }, qa: { ...neon, access: 'review', trigger: 'qa_review' } },
      tasks: [T('atlas-core-1', 'Spatial tile cache eviction tuning', 'doing', 'high', 15, { assignee: 'engineer' })],
      backlog: [{ status: 'ready', title: 'Batch vector stroke uploads', priority: 'medium' }],
    },
    {
      name: 'atlas-web',
      company: 'Atlas Labs',
      stage_goal: 'Zero-latency web share links and embeds',
      metrics: [M('embeds_7d', 'Embeds 7d', '4.2k', '+15%', 'up', true)],
      machine: codingMachine,
      roles: { engineer: { ...codex, access: 'edit', trigger: 'ready' }, designer: { ...sonnet, access: 'edit', trigger: 'design' } },
      tasks: [T('atlas-web-1', 'Read-only presenter bar for shared boards', 'ready', 'medium', 55)],
      backlog: [{ status: 'design', title: 'Compact comment pins on mobile web', priority: 'low' }],
    },
    {
      name: 'atlas-mobile',
      company: 'Atlas Labs',
      stage_goal: 'Touch-first review companion app',
      metrics: [M('dau', 'Mobile DAU', '3,140', '+9%', 'up', true)],
      machine: codingMachine,
      roles: { engineer: { ...codex, access: 'edit', trigger: 'ready' } },
      tasks: [T('atlas-mobile-1', 'Offline annotation queue on iPad', 'ready', 'high', 62)],
      backlog: [{ status: 'ready', title: 'Pencil pressure curve calibration', priority: 'medium' }],
    },
    {
      name: 'atlas-growth',
      company: 'Atlas Labs',
      stage_goal: 'Grow design-team templates library',
      metrics: [M('templates', 'Template Installs', '1,820', '+21%', 'up', true)],
      machine: marketingMachine,
      roles: { writer: { ...sonnet, access: 'edit', trigger: 'writing' }, editor: { ...opus, access: 'review', trigger: 'brand_review' } },
      tasks: [T('atlas-growth-1', 'Architecture diagram template pack', 'writing', 'medium', 44)],
      backlog: [{ status: 'writing', title: 'Customer showcase: distributed hardware team', priority: 'medium' }],
    },
    {
      name: 'atlas-care',
      company: 'Atlas Labs',
      stage_goal: 'Keep team onboarding frictionless',
      metrics: [M('median_reply', 'Median Reply', '14m')],
      machine: supportMachine,
      roles: { support: { ...sonnet, access: 'draft', trigger: 'incoming' } },
      tasks: [T('atlas-care-1', 'SAML group sync for enterprise workspace', 'incoming', 'medium', 19)],
      backlog: [{ status: 'incoming', title: 'Export board as high-DPI PDF', priority: 'low' }],
    },
    {
      name: 'atlas-ops',
      company: 'Atlas Labs',
      stage_goal: 'Maintain global edge sync health',
      metrics: [M('uptime', 'Edge Uptime', '99.99%')],
      machine: opsMachine,
      roles: { ops: { ...codex, access: 'edit', trigger: 'alert' } },
      tasks: [T('atlas-ops-1', 'Verify regional failover in ap-northeast', 'alert', 'low', 80)],
      backlog: [{ status: 'alert', title: 'Rotate CDN signing key', priority: 'medium' }],
    },
  ];
  return [...sundial, ...meridian, ...extraMeridian, ...atlas];
}

/** Eight companies with the same six departments and a command island, one for each courtyard (`?demo=atriums`). */
export const atriumCompanies: { name: string; look?: CompanyBranding }[] = [
  // Nothing in this name says golf, so it shows the override.
  { name: 'Juniper Works', look: { emblem: 'golf' } },
  { name: 'Harbor Counsel' },
  { name: 'Nexus Agents' },
  { name: 'Velvet Chord' },
  { name: 'Summit Capital' },
  { name: 'Lingua Acoustic' },
  { name: 'Apex Arena' },
  { name: 'Atlas Labs' },
];

export function buildAtriumProjects(now: number): DemoProject[] {
  const all = buildLargeProjects(now);
  const model = [all.find((p) => p.kind === 'gm')!, ...all.filter((p) => p.company === 'Atlas Labs').slice(0, 5)];
  return atriumCompanies.flatMap(({ name }) => {
    const prefix = name.split(' ')[0].toLowerCase();
    return model.map((p): DemoProject => {
      const project = p.name.replace(/^[^-]+/, prefix);
      return { ...p, name: project, company: name, tasks: p.tasks.map((t) => ({ ...t, id: t.id.replace(p.name, project) })) };
    });
  });
}

/** One small company for each monument, with the same department (`?demo=emblems`). */
export const emblemCompanies: { name: string; look: CompanyBranding }[] = EMBLEMS.map((emblem) => ({ name: `${emblem[0].toUpperCase()}${emblem.slice(1)} Works`, look: { emblem } }));

export function buildEmblemProjects(now: number): DemoProject[] {
  return emblemCompanies.map(({ name, look }): DemoProject => {
    const p = buildProjects(now).find((x) => x.name === 'sundial-app')!;
    const project = `${look.emblem}-app`;
    return { ...p, name: project, company: name, tasks: p.tasks.map((t) => ({ ...t, id: t.id.replace(p.name, project), blocked_on: t.blocked_on?.replace(p.name, project) ?? t.blocked_on })) };
  });
}

/** Work from before the demo, oldest first, by project. The finished tasks on the board come on top of it. */
const PAST: Record<string, string[]> = {
  'sundial-app': [
    'First sync engine behind a flag', 'Workspaces with up to 50 members', 'Presence dots in the sidebar', 'Undo for a deleted page', 'Dark theme', 'Import from CSV',
    'Search inside attachments', 'Release 2.2: shared library', 'Passkey sign-in', 'Drag a page between folders', 'Release 2.3: comments and mentions', 'Crash on a rotated photo',
  ],
  'sundial-growth': ['Landing page for field teams', 'Pricing page with three plans', 'Case study: a museum archive', 'Welcome email series', 'Product tour video'],
  'sundial-care': ['Help center: first 20 articles', 'Saved replies for billing questions', 'Guide: move to a new device'],
  'meridian-core': ['Usage events land in the ledger once', 'Invoices close at the end of the month', 'Credit notes', 'Settlement report for finance'],
  'meridian-ops': ['Failover test for the ledger', 'Alerts with a runbook link', 'Status page'],
  'harbor-advisory': ['Annual pricing', 'Hiring plan', 'Cloud contract', 'Customer churn', 'Second product line', 'Payment fees', 'Office lease', 'Support hours', 'Data retention', 'Partner program', 'Currency risk', 'Free plan', 'Insurance']
    .flatMap((topic) => ['Options for', 'Risks of', 'Decision brief:', 'Review after 30 days:'].map((form) => `${form} ${topic.toLowerCase()}`)).slice(0, 51),
};

/** Everything that the companies finished before the demo starts: about three months, and a few pieces from today. */
export function buildShipped(projects: DemoProject[], now: number): ShippedItem[] {
  return projects.flatMap((p) => {
    const base = { project: p.name, company: p.company, status: 'done' };
    const past = PAST[p.name] ?? [];
    return [
      // Never on the same day, and the last one a day or more before the finished work on the board.
      ...past.map((title, i): ShippedItem => ({ ...base, id: `${p.name}-h${i + 1}`, title, shipped_at: stamp(now - (3 + ((past.length - i) * 88) / past.length) * 1440 * min) })),
      ...p.tasks.filter((t) => t.status === 'done').map((t): ShippedItem => ({ ...base, id: t.id, title: t.title, shipped_at: t.updated_at! })),
    ];
  });
}

/** Links between the opening tasks, as the server sends them: parent, child, relation. A `blocks_parent` child holds its parent back. */
export const openingLinks: [string, string, string][] = [
  ['sundial-app-r14', 'sundial-app-104', 'encompasses'],
  ['sundial-app-r14', 'sundial-app-106', 'encompasses'],
  ['sundial-app-r14', 'sundial-app-108', 'encompasses'],
  ['meridian-core-54', 'meridian-core-59', 'blocks_parent'],
  ['meridian-ops-80', 'meridian-ops-77', 'blocks_parent'],
  ['sundial-care-205', 'sundial-app-116', 'blocks_parent'],
];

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
  gm: ['Reviewing funnel conversion metrics', 'Diagnosing active goal bottleneck', 'Sizing next high-conviction bet', 'Checking bet measurement window', 'Drafting founder bet proposal'],
};

export const summaries: Record<string, string> = {
  lead: 'Promoted one task and sharpened its acceptance criteria.',
  engineer: 'Built the change, added tests, and opened a PR.',
  designer: 'Delivered specs and all component states.',
  qa: 'Verified the change against its acceptance criteria.',
  strategist: 'Wrote a brief with audience, claim and channel.',
  writer: 'Finished a draft and passed it to the editor.',
  editor: 'Reviewed the draft against the brand guide.',
  support: 'Drafted a customer reply and linked the relevant guide.',
  analyst: 'Filed a one-page memo with a clear recommendation.',
  ops: 'Investigated the alert and drafted a mitigation plan.',
  gm: 'Diagnosed the company bottleneck and proposed the next bet.',
};

/** Work that is in progress when the demo starts. */
export const openingRuns: { project: string; role: string; task: string; startedMin: number }[] = [
  { project: 'sundial-app', role: 'engineer', task: 'sundial-app-112', startedMin: 18 },
  // The second run of the same role gets a fold-out desk.
  { project: 'sundial-app', role: 'engineer', task: 'sundial-app-116', startedMin: 7 },
  { project: 'sundial-app', role: 'qa', task: 'sundial-app-109', startedMin: 5 },
  { project: 'sundial-growth', role: 'writer', task: 'sundial-growth-33', startedMin: 11 },
  { project: 'meridian-core', role: 'engineer', task: 'meridian-core-55', startedMin: 13 },
  { project: 'meridian-ops', role: 'ops', task: 'meridian-ops-77', startedMin: 8 },
  { project: 'harbor-advisory', role: 'analyst', task: 'harbor-advisory-12', startedMin: 9 },
];

export function buildHistory(projects: DemoProject[], now: number, rnd: () => number): RunItem[] {
  const runs: RunItem[] = [];
  const cast = projects.flatMap((p) => Object.entries(p.roles).map(([role, cfg]) => ({ p, role, cfg })))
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
        input_tokens: tokens, cost_usd: cfg.provider === 'claudeAgent' ? Math.round(tokens * 0.0042) / 1000 : null,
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
  { project: 'sundial-app', state: 'proposal_review', n: 34, pct: 94, wait_median_s: 2700, candidate: true },
  { project: 'sundial-app', state: 'release_review', n: 11, pct: 82, wait_median_s: 5400, candidate: false },
  { project: 'sundial-growth', state: 'brief_review', n: 19, pct: 74, wait_median_s: 7900, candidate: false },
  { project: 'sundial-growth', state: 'awaiting_publish', n: 16, pct: 88, wait_median_s: 10800, candidate: false },
  { project: 'sundial-care', state: 'reply_review', n: 27, pct: 96, wait_median_s: 1500, candidate: true },
  { project: 'meridian-core', state: 'proposal_review', n: 21, pct: 90, wait_median_s: 3300, candidate: false },
  { project: 'meridian-ops', state: 'action_review', n: 8, pct: 100, wait_median_s: 1260, candidate: false },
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
  const done = edges.find((e) => e.verb !== 'claim') ?? edges[0];
  const claim = edges.find((e) => e.verb === 'claim' && e.to === done?.from);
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

// ------------------------------------------------------------------ goals and milestones
/** The number in a metric that people read: `$42.8k` is 42,800 and `7.4%` is 7.4. */
export function metricNumber(value: string | null | undefined): number | null {
  const m = /(-?[\d,]*\.?\d+)\s*([kKMB]\b)?/.exec(value ?? '');
  const n = m ? Number(m[1].replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? n * ({ k: 1e3, K: 1e3, M: 1e6, B: 1e9 }[m![2]] ?? 1) : null;
}

/** Active users climb from the number in `buildProjects` to the first milestone in this time. A visitor sees the gong ring. */
export const CLIMB = { project: 'sundial-app', key: 'active_users', from: 1284, to: 1300, ms: 50_000, then: 24_000 };

/** Work that each project shipped before the demo starts. */
export const shippedBefore: Record<string, number> = {
  'sundial-app': 21, 'sundial-growth': 9, 'sundial-care': 7, 'meridian-core': 12, 'meridian-ops': 5, 'harbor-advisory': 6,
};
/** A shipped count worth a strike. */
export const SHIPPED_STEPS = [5, 10, 25, 50, 100, 250, 500, 1000];

/** The custom milestones. `celebrated` is in days before now, or null for one that is still open. */
export const openingMilestones: (Pick<MilestoneItem, 'company' | 'label' | 'op' | 'target' | 'unit'> & { project: string; metric_key: string; celebrated: number | null })[] = [
  { company: 'Sundial Studio', project: 'sundial-app', metric_key: 'active_users', label: '1,300 active users', op: '>=', target: 1300, unit: 'users', celebrated: null },
  { company: 'Sundial Studio', project: 'sundial-growth', metric_key: 'mrr', label: '$7,500 in monthly revenue', op: '>=', target: 7500, unit: '$', celebrated: null },
  { company: 'Meridian Capital', project: 'meridian-core', metric_key: 'volume_24h', label: '$50k volume in one day', op: '>=', target: 50_000, unit: '$', celebrated: null },
  { company: 'Harbor Counsel', project: 'harbor-advisory', metric_key: 'portfolio_mrr', label: 'Portfolio revenue above $11k', op: '>=', target: 11_000, unit: '$', celebrated: 2.2 },
];

/** What the GM wrote into each bet of the demo: the stage that it must move, the metric, and the days of the measurement. */
const BET_PLANS: Record<string, [target_stage: string, target_metric: string, window_days: number]> = {
  'meridian-gm-0': ['volume_24h', 'meridian-core/volume_24h', 14],
  'meridian-gm-1': ['instant_payouts', 'meridian-core/instant_payouts', 21],
  'meridian-gm-2': ['merchants_live', 'meridian-core/merchants_live', 14],
  'meridian-gm-3': ['volume_24h', 'meridian-core/volume_24h', 14],
  'meridian-gm-4': ['merchants_live', 'meridian-core/merchants_live', 14],
  'meridian-gm-5': ['volume_24h', 'meridian-core/volume_24h', 7],
  'meridian-gm-6': ['merchants_applied', 'meridian-core/merchants_applied', 14],
  'meridian-gm-7': ['volume_24h', 'meridian-core/volume_24h', 14],
  'meridian-gm-8': ['merchants_applied', 'meridian-core/merchants_applied', 7],
};

/** The bets of a company are the tasks of its GM, sorted as the server sorts them. */
function demoBets(projects: DemoProject[], company: string): NonNullable<GoalDiagnosis['bets']> {
  const bets = projects.filter((p) => p.company === company && p.kind === 'gm').flatMap((p) => p.tasks.map((t): GoalBet => {
    const [target_stage = null, target_metric = null, window_days = null] = BET_PLANS[t.id] ?? [];
    return { id: t.id, project: p.name, title: t.title, status: t.status, target_stage, target_metric, window_days, verdict: verdictOf(t.verdict), updated_at: t.updated_at };
  })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const active = bets.filter((b) => ['active', 'measuring', 'scoring'].includes(b.status));
  const waiting = bets.filter((b) => ['proposed', 'proposal_review', 'verdict_review', 'deferred'].includes(b.status));
  return { active, waiting, recent_closed: bets.filter((b) => !active.includes(b) && !waiting.includes(b)).slice(0, 10) };
}

/**
 * The goals, as the Goal Engine reports them. Sundial Studio has a goal and no GM, Meridian Capital has both, and
 * Harbor Counsel has none. `read` gives the metric of a project as a number.
 */
export function buildGoals(now: number, projects: DemoProject[], read: (project: string, key: string) => number | null): Record<string, GoalDiagnosis> {
  const stage = (id: string, label: string, project: string, target: number, over: Partial<GoalStage> = {}): GoalStage => {
    const current = over.current !== undefined ? over.current : read(project, id);
    const progress = current === null ? 0 : Math.min(1, current / target);
    return {
      id, label, kind: 'metric', source: `${project}/${id}`, current, target, direction: 'up', progress, status: current === null ? 'unmeasured' : progress >= 1 ? 'met' : 'in_progress',
      stale: false, observed_at: current === null ? null : stamp(now - 12 * min), requires: [], wings: [project], ...over,
    };
  };
  const limit = (id: string, label: string, project: string, hard: boolean, over: Pick<GoalConstraint, 'min' | 'max' | 'unit'>): GoalConstraint => {
    const value = read(project, id);
    const ok = value === null || (value <= (over.max ?? Infinity) && value >= (over.min ?? -Infinity));
    return { id, label, source: `${project}/${id}`, value, hard, status: value === null ? 'unmeasured' : ok ? 'ok' : 'breached', observed_at: stamp(now - 12 * min), ...over };
  };
  const goal = (company: string, slug: string, name: string, horizon: string, stages: GoalStage[], constraints: GoalConstraint[], rest: Partial<GoalDiagnosis>): GoalDiagnosis => {
    const end = stages[stages.length - 1];
    const first = stages.find((s) => s.status !== 'met');
    // A decision at the GM holds the whole goal.
    const gates = projects.filter((p) => p.company === company && p.kind === 'gm')
      .flatMap((p) => p.tasks.filter((t) => ['proposal_review', 'verdict_review'].includes(t.status)).map((t) => ({ id: t.id, project: p.name, title: t.title, status: t.status })));
    return {
      company, slug, status: 'active', ts: stamp(now), constraints_ok: true, stages, constraints, bets: demoBets(projects, company),
      objective: { name, stage: end.id, horizon, current: end.current, target: end.target, progress_pct: Math.round((end.progress ?? 0) * 1000) / 10 },
      kind: 'bottleneck', bottleneck_stage: first?.id ?? null, bottleneck_label: first?.label ?? null, waiting_on_founder: gates, ...rest,
      ...(gates.length ? { kind: 'waiting_on_founder', reason: `${gates[0].title} waits for a decision.` } : {}),
    };
  };
  const all = {
    'sundial-studio': goal('Sundial Studio', 'sundial-studio', 'Reach $10,000 in monthly revenue', 'This quarter', [
      stage('active_users', 'Active users', 'sundial-app', 1200),
      stage('trial_to_pro', 'Trials that become paid', 'sundial-growth', 9, { requires: ['active_users'] }),
      stage('mrr', 'Monthly revenue', 'sundial-growth', 10_000, { requires: ['trial_to_pro'] }),
    ], [
      limit('open_tickets', 'Open support tickets', 'sundial-care', true, { max: 25 }),
      limit('crash_free', 'Sessions without a crash', 'sundial-app', false, { min: 99.9, unit: '%' }),
    ], { reason: 'Enough people arrive, but too few trials become paid.' }),
    'meridian-capital': goal('Meridian Capital', 'meridian-capital', 'Reach $100k in daily settlement volume', 'Two quarters', [
      stage('merchants_applied', 'Merchants that apply each week', 'meridian-core', 40, { current: 42 }),
      stage('merchants_live', 'Merchants that go live', 'meridian-core', 30, { current: 17, requires: ['merchants_applied'] }),
      stage('referrals', 'Partner referrals each month', 'meridian-core', 10, { current: 6, status: 'stale', stale: true, observed_at: stamp(now - 9 * 1440 * min) }),
      stage('instant_payouts', 'Merchants on instant payouts', 'meridian-core', 12, { requires: ['merchants_live'] }),
      stage('volume_24h', 'Daily settlement volume', 'meridian-core', 100_000, { requires: ['merchants_live'] }),
    ], [
      limit('ad_spend', 'Ad spend cap', 'meridian-gm', true, { max: 100, unit: '$' }),
      limit('uptime_30d', 'Uptime in 30 days', 'meridian-ops', false, { min: 99.9, unit: '%' }),
    ], { reason: 'Merchants apply, but too few of them go live.' }),
  };
  return Object.fromEntries(Object.entries(all).filter(([, g]) => projects.some((p) => p.company === g.company)));
}
