/** The wire contract with harness/web.py. Optional fields are the ones an older server omits. */

export type Priority = 'critical' | 'high' | 'medium' | 'low';

export interface TaskItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  assignee?: string | null;
  pr_url?: string | null;
  notes?: string | null;
  updated_at?: string | null;
  state_entered_at?: string | null;
  blocked_on?: string | null;
  blocked?: boolean;
  blocked_status?: string | null;
  verdict?: string | null;
  check_results?: string | null;
  over_budget?: { runs?: number; tokens?: number } | null;
  /** How often an agent sent this work back, over the task and all of its fixes. */
  bounces?: number;
}

export interface RunItem {
  id?: number | null;
  started_at: string;
  agent: string;
  status: string;
  summary?: string | null;
  dur_min?: number | null;
  project?: string | null;
  model?: string | null;
  provider?: string | null;
  account?: string | null;
  task_ids?: string[];
  claim?: string | null;
  task_id?: string | null;
  input_tokens?: number | null;
  cost_usd?: number | null;
  thread_link?: string | null;
}

export interface PendingApproval {
  request_id?: string | null;
  kind: string;
  since?: string | null;
  count?: number;
  project?: string;
  company?: string;
  agent?: string;
  task_id?: string | null;
  task_title?: string | null;
  run_id?: number | null;
  thread_link?: string | null;
}

export interface RunningItem {
  agent: string;
  since: string | null;
  run_id: number | null;
  task_id?: string | null;
  model?: string | null;
  provider?: string | null;
  thread_id?: string | null;
  thread_link?: string | null;
  activity?: string | null;
  heartbeat_at?: string | null;
  pending_approval?: PendingApproval | null;
  /** The recent steps of this run, oldest first. */
  events?: RunStep[];
}

export interface RunStep {
  id?: number;
  ts: string;
  kind: string;
  message: string;
}

export interface RunTransition {
  ts: string;
  task_id: string;
  verb: string | null;
  from_state: string | null;
  to_state: string;
  actor: string | null;
}

/** `GET ./api/run/<id>`: everything the log knows about one run. */
export interface RunDetail {
  run: RunItem;
  events: RunStep[];
  tasks: { task_id: string; verb: string | null }[];
  transitions: RunTransition[];
}

export interface FeedEvent {
  id?: number;
  ts: string;
  kind: 'start' | 'activity' | 'fire' | 'learn' | 'end' | 'transition';
  project: string;
  company?: string;
  agent: string;
  run_id?: number | null;
  task_id?: string | null;
  message: string;
  /** Only a state change has the next four. An older server sends none of them. */
  verb?: string | null;
  from_state?: string | null;
  to_state?: string | null;
  actor?: string | null;
}

export interface RoleConfig {
  access?: string;
  provider?: string;
  model?: string;
  effort?: string;
  trigger?: string;
  playbook?: string;
}

export interface MachineEdge {
  from: string;
  to: string;
  by: string;
  verb: string;
  guards?: string[];
  effect?: Record<string, any>;
  note?: string;
  yolo?: boolean;
  /** After this many fires on one task and its fixes, the next fire goes to this state instead. */
  bounce?: { after: number; to: string };
}

export interface Machine {
  name: string | null;
  states: Record<string, any>;
  edges: MachineEdge[];
  checks?: string[];
}

export interface Tick {
  ts: string;
  text: string;
  age_min: number;
}

/** One business number that a project reports. The project formats `value` and `delta` itself. */
export interface MetricItem {
  key: string;
  label: string;
  value: string;
  delta?: string | null;
  trend?: 'up' | 'down' | 'flat' | null;
  headline?: boolean;
}

export interface ProjectMetrics {
  updated_at?: string | null;
  items: MetricItem[];
}

export interface ProjectStatsToday {
  runs: number;
  tokens: number;
  cost_usd: number | null;
  succeeded: number;
  failed: number;
}

export interface ProjectSnapshot {
  name: string;
  /** Projects with the same company share one deck. */
  company?: string;
  /** Optional explicit wing kind from the server (e.g. 'gm'). */
  kind?: string;
  stage_goal: string;
  machine_name?: string;
  roles?: Record<string, RoleConfig>;
  running: RunningItem[];
  tasks_by_status: Record<string, TaskItem[]>;
  bands: Record<string, string[]>;
  machine: Machine;
  recent_runs: RunItem[];
  last_tick: Tick | null;
  pending_learnings: number;
  yolo?: { expires_at?: number; veto_min?: number } | null;
  metrics?: ProjectMetrics | null;
  stats_today?: ProjectStatsToday | null;
  /** All work that this project ever finished. */
  shipped_total?: number;
  /** Hours on the clock of the server when scheduled roles sleep, e.g. `23-7`. */
  quiet_hours?: string | null;
  in_quiet_hours?: boolean;
}

/** One finished piece of work that stands on the floor. */
export interface ShippedItem {
  id: string;
  project: string;
  company: string;
  title: string;
  status: string;
  shipped_at: string;
}

/** `GET ./api/shipped`: the newest items, and how many there are in all, by company. */
export interface ShippedResponse {
  items: ShippedItem[];
  totals: Record<string, number>;
}

/** One step on the way to the objective of a company. */
export interface GoalStage {
  id: string;
  label: string;
  kind?: string;
  source?: string | null;
  current: number | null;
  target: number | null;
  direction?: string;
  /** From 0 to 1. */
  progress?: number | null;
  status: 'met' | 'in_progress' | 'stale' | 'unmeasured' | (string & {});
  stale?: boolean;
  observed_at?: string | null;
  requires?: string[];
  wings?: string[];
}

/** One task that the general manager of a company started to move a stage. */
export interface GoalBet {
  id: string;
  project?: string;
  title: string;
  status: string;
  target_stage?: string | null;
  target_metric?: string | null;
  window_days?: number | null;
  verdict?: string | null;
  updated_at?: string | null;
}

/** A limit that the company must hold while it goes for the goal. Only a hard one stops the bets. */
export interface GoalConstraint {
  id: string;
  label: string;
  source?: string | null;
  value: number | null;
  max?: number | null;
  min?: number | null;
  unit?: string | null;
  hard: boolean;
  status: 'ok' | 'breached' | 'unmeasured' | (string & {});
  observed_at?: string | null;
}

/** A founder decision that holds the goal back. */
export interface GoalGate {
  id: string;
  project: string;
  status: string;
  title: string;
}

/** What the Goal Engine says about one company. With `error`, all other fields can be absent. */
export interface GoalDiagnosis {
  company: string;
  slug: string;
  status?: string;
  ts?: string;
  error?: string;
  objective?: { name: string; stage?: string | null; horizon?: string | null; current: number | null; target: number | null; progress_pct: number | null };
  kind?: 'goal_met' | 'bottleneck' | 'waiting_on_founder' | 'unmeasured' | 'constraint_breach' | (string & {});
  reason?: string;
  bottleneck_stage?: string | null;
  bottleneck_label?: string | null;
  waiting_on_founder?: GoalGate[];
  constraints_ok?: boolean;
  constraints?: GoalConstraint[];
  stages?: GoalStage[];
  bets?: { active: GoalBet[]; waiting: GoalBet[]; recent_closed: GoalBet[] };
}

export type Comparator = '>=' | '<=' | '>' | '<' | '==';

/** A target that the gong rings for. */
export interface MilestoneItem {
  key: string;
  /** Only a custom milestone has one. */
  id: number | null;
  source: 'custom' | 'goal' | 'shipped';
  company: string;
  project?: string | null;
  metric_key?: string | null;
  label: string;
  op: Comparator;
  current: number | null;
  target: number;
  unit?: string | null;
  /** From 0 to 1. */
  progress: number;
  reached: boolean;
  celebrated_at: string | null;
}

export interface MilestoneSnapshot {
  items: MilestoneItem[];
  recent_celebrations: { key: string; company: string; label: string; celebrated_at: string }[];
}

export interface AddMilestoneBody {
  company: string;
  project?: string | null;
  metric_key: string;
  label?: string;
  op: Comparator;
  target: number;
  unit?: string | null;
}

export interface T3UsageBudget {
  unit: string;
  limit: number;
  spent: number;
  pct: number;
  over: boolean;
  status: 'ok' | 'warn' | 'near' | 'over';
}

export interface T3UsageModel {
  model: string;
  turns: number;
  tokens: number;
  cost_usd: number;
}

export interface T3UsageBucket {
  turns: number;
  active_turns: number;
  input_tokens: number;
  uncached_input_tokens: number;
  cached_input_tokens: number;
  cache_creation_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  cache_hit_pct: number;
  cost_usd: number | null;
  models: T3UsageModel[];
  budget: T3UsageBudget | null;
}

export interface T3QuotaBucket {
  id: string;
  label: string;
  window: string;
  remaining_pct: number;
  used_pct: number;
  reset_at: string | null;
  reset_in_s: number | null;
  expired?: boolean;
  status: 'ok' | 'warn' | 'near' | 'over';
}

export interface T3QuotaGroup {
  name: string;
  buckets: T3QuotaBucket[];
}

export interface T3ProviderQuota {
  source: string;
  updated_at: string;
  floor_pct: number;
  min_remaining_pct: number;
  status: 'ok' | 'warn' | 'near' | 'over';
  buckets: T3QuotaBucket[];
  groups?: T3QuotaGroup[];
}

export interface T3UsageProvider {
  id: string;
  label: string;
  active_turns: number;
  status: 'ok' | 'warn' | 'near' | 'over';
  w5h: T3UsageBucket;
  today: T3UsageBucket;
  w7d: T3UsageBucket;
  quota?: T3ProviderQuota | null;
}

export interface T3UsageSnapshot {
  available: boolean;
  source: string;
  updated_at: string;
  active_turns?: number;
  min_remaining_pct?: number;
  providers: T3UsageProvider[];
  totals: {
    w5h?: T3UsageBucket;
    today?: T3UsageBucket;
    w7d?: T3UsageBucket;
  };
  daily?: {
    days: string[];
    by_provider: Record<string, number[]>;
  };
}

/** `emblem` picks the monument and its courtyard. `atrium` changes only the courtyard. */
export interface CompanyBranding {
  emblem?: string;
  atrium?: string;
}

export interface Snapshot {
  ts: string;
  workspace: string | null;
  founder?: { name: string };
  recent_feed?: FeedEvent[];
  mode?: string;
  t3_connected?: boolean;
  projects: ProjectSnapshot[];
  recent_runs: RunItem[];
  links?: [string, string, string][];
  gates: number;
  pending_approvals?: PendingApproval[];
  cooling: string[];
  budget: { limit: number; unit: string; spent: number; over: boolean } | null;
  t3_usage?: T3UsageSnapshot | null;
  last_tick: Tick | null;
  watch: { state: string; interval: number | string | null; parallel: number | string | null };
  over_budget: { project: string; task: string; runs?: number; tokens?: number }[];
  /** By company slug. An older server sends neither of these two. */
  goals?: Record<string, GoalDiagnosis>;
  /** By company slug, and only for companies that choose their own look. */
  branding?: Record<string, CompanyBranding>;
  milestones?: MilestoneSnapshot;
  /** Not from the server: the data source adds the list of `shipped()` here. Undefined until it is known. */
  shipped?: ShippedItem[];
}

/** One entry of `edge.prompts` (machine.prompts_for). `typed` and `typed_confirm` are synonyms. */
export interface EdgePrompt {
  kind: string;
  fact?: string;
  check?: string;
  declared?: boolean;
}

export interface Edge {
  verb: string;
  to: string;
  by?: string;
  guards: string[];
  human: boolean;
  prompts: (EdgePrompt | string)[];
  effects?: Record<string, any>;
}

export interface EdgesResponse {
  task: string;
  state: string;
  project: string;
  dispatch: string | null;
  t3_url?: string | null;
  edges: Edge[];
}

export interface MachineResponse extends Machine {
  counts: Record<string, number>;
  bands: Record<string, string[]>;
  roles: Record<string, any>;
}

export interface SeriesRun {
  id: number;
  project: string;
  agent: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  input_tokens: number | null;
}

export interface GateStat {
  project: string;
  state: string;
  n: number;
  pct: number;
  wait_median_s: number | null;
  candidate: boolean;
}

export interface Series {
  days: string[];
  today: string;
  usage_source?: string;
  spend_by_role: Record<string, number[]>;
  runs: SeriesRun[];
  gates: GateStat[];
  t3_usage?: T3UsageSnapshot | null;
  tiles: {
    tokens_today: number;
    cost_today: number | null;
    runs_today: number;
    gates_waiting: number;
    median_wait_s: number | null;
  };
}

export interface Settings {
  workspace: Record<string, any>;
  accounts: { name: string; provider: string; kind: string; credential?: string; window?: any; implicit?: boolean }[];
  pools: { name: string; members: any[]; policy: string }[];
  packs: string[];
  projects: { name: string; roles: Record<string, Record<string, any>>; machine: string }[];
}

export interface FireBody {
  task: string;
  verb: string;
  confirm?: boolean;
  typed?: string;
  attest?: string[];
  verify?: string[];
  notes?: string;
}

export interface AddTaskBody {
  project: string;
  title: string;
  priority: string;
  notes: string;
}

export interface ActionResult {
  ok?: boolean;
  output?: string;
  error?: string;
}

/** Live and Demo implement the same source, so no HUD code knows which one it talks to. */
export interface DataSource {
  readonly kind: 'live' | 'demo';
  start(onSnapshot: (s: Snapshot) => void, onStatus: (ok: boolean) => void): void;
  stop(): void;
  edges(task: string): Promise<EdgesResponse>;
  brief(task: string): Promise<string>;
  machine(project: string): Promise<MachineResponse>;
  series(days: number): Promise<Series>;
  settings(): Promise<Settings>;
  getRunDetail(runId: number): Promise<RunDetail>;
  feed(limit: number): Promise<FeedEvent[]>;
  shipped?(limit?: number): Promise<ShippedResponse>;
  fire(body: FireBody): Promise<ActionResult>;
  addTask(body: AddTaskBody): Promise<ActionResult>;
  chatTask(task: string): Promise<ActionResult>;
  loop(action: 'pause' | 'resume' | 'tick'): Promise<ActionResult>;
  addMilestone?(body: AddMilestoneBody): Promise<ActionResult>;
  /** `id` is the one of a custom milestone. */
  deleteMilestone?(id: number): Promise<ActionResult>;
  /** The gong rang for this one, so it must not ring for it again. */
  ackMilestone?(key: string, company: string, label: string): Promise<ActionResult>;
}

export type ThemeName = 'obsidian' | 'loft';

/** What floats above the floor. `auto` follows the zoom, `all` shows every section, `clean` shows none. */
export type OverlayMode = 'auto' | 'all' | 'clean';
