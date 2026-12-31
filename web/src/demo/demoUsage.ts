import type { RunItem, T3ProviderQuota, T3QuotaBucket, T3UsageBucket, T3UsageProvider, T3UsageSnapshot } from '../types';
import { spendHistory, stamp } from './demoData';

/** Fictional provider usage for Demo mode, in the shape of harness/t3_usage.py. */

const HOUR = 3_600_000;
const FLOOR = 10;
/** The demo makes a run every few seconds, so its quota stops here. The floor stays healthy. */
const LOWEST = 28;

type Status = T3QuotaBucket['status'];
interface Window { id: string; label: string; window: string; length: number; left: number; resetAt: number; perRun: number }

const LABELS: Record<string, string> = { claudeAgent: 'Claude', antigravity: 'Antigravity', codex: 'Codex' };
const PROVIDERS = Object.keys(LABELS);
/** Who did the work of the past days. */
const ROLE_PROVIDER: Record<string, [string, string]> = {
  engineer: ['codex', 'gpt-5-codex'], qa: ['antigravity', 'gemini-4-neon'], writer: ['claudeAgent', 'claude-sonnet-5-6'], other: ['claudeAgent', 'claude-opus-5-6'],
};
const COST_PER_TOKEN = 4.2e-6;

const statusOf = (left: number): Status => (left <= FLOOR ? 'over' : left <= FLOOR + 5 ? 'near' : left <= 25 ? 'warn' : 'ok');
const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

type Turn = Pick<RunItem, 'provider' | 'model' | 'input_tokens' | 'cost_usd'>;

/** The runs of the last six full days. Today comes from the demo itself. */
const pastTurns: Turn[] = Object.entries(spendHistory).flatMap(([role, days]) => {
  const [provider, model] = ROLE_PROVIDER[role];
  return days.slice(-6).flatMap((k) => {
    const n = Math.max(1, Math.round(k / 130));
    const tokens = Math.round((k * 1000) / n);
    return Array.from({ length: n }, (): Turn => ({ provider, model, input_tokens: tokens, cost_usd: provider === 'claudeAgent' ? tokens * COST_PER_TOKEN : null }));
  });
});

function bucket(turns: Turn[], active: number): T3UsageBucket {
  const total = sum(turns.map((t) => t.input_tokens ?? 0));
  const output = Math.round(total * 0.04);
  const input = total - output;
  const cached = Math.round(input * 0.84);
  const created = Math.round(input * 0.06);
  const priced = turns.filter((t) => t.cost_usd != null);
  const models = [...new Set(turns.map((t) => t.model ?? ''))].map((model) => {
    const own = turns.filter((t) => t.model === model);
    return { model, turns: own.length, tokens: sum(own.map((t) => t.input_tokens ?? 0)), cost_usd: sum(own.map((t) => t.cost_usd ?? 0)) };
  }).sort((a, b) => b.tokens - a.tokens);
  return {
    turns: turns.length, active_turns: active, input_tokens: input, uncached_input_tokens: input - cached - created, cached_input_tokens: cached,
    cache_creation_tokens: created, output_tokens: output, reasoning_tokens: Math.round(output * 0.4), total_tokens: total,
    cache_hit_pct: input ? Math.round((cached / input) * 100) : 0, cost_usd: priced.length ? sum(priced.map((t) => t.cost_usd!)) : null, models, budget: null,
  };
}

export class DemoUsage {
  private quotas: Record<string, Window[]>;

  constructor(now: number) {
    const win = (id: string, weekly: boolean, left: number, resetInH: number): Window => ({
      id, label: weekly ? 'Weekly' : '5h', window: weekly ? 'weekly' : '5h', length: (weekly ? 168 : 5) * HOUR, left, resetAt: now + resetInH * HOUR, perRun: weekly ? 0.05 : 0.4,
    });
    // Codex reports no quota, as on a real server.
    this.quotas = {
      claudeAgent: [win('five_hour', false, 62, 2.3), win('seven_day', true, 47, 74)],
      antigravity: [win('gemini-5h', false, 88, 3.6), win('gemini-weekly', true, 71, 101)],
    };
  }

  /** A finished run takes a little from each window of its provider. */
  spend(provider: string | null | undefined): void {
    for (const w of this.quotas[provider ?? ''] ?? []) w.left = Math.max(LOWEST, w.left - w.perRun);
  }

  private quota(provider: string, now: number): T3ProviderQuota | null {
    const windows = this.quotas[provider];
    if (!windows) return null;
    const buckets = windows.map((w): T3QuotaBucket => {
      while (w.resetAt <= now) { w.resetAt += w.length; w.left = 100; }
      const left = Math.round(w.left * 10) / 10;
      return {
        id: w.id, label: w.label, window: w.window, remaining_pct: left, used_pct: Math.round((100 - left) * 10) / 10,
        reset_at: iso(w.resetAt), reset_in_s: Math.floor((w.resetAt - now) / 1000), expired: false, status: statusOf(left),
      };
    });
    const min = Math.min(...buckets.map((b) => b.remaining_pct));
    return {
      source: 'demo', updated_at: iso(now), floor_pct: FLOOR, min_remaining_pct: min, status: statusOf(min), buckets,
      ...(provider === 'antigravity' ? { groups: [{ name: 'Gemini', buckets }] } : {}),
    };
  }

  /** `history` has the finished runs, newest first. `midnight` starts the day of the viewer. */
  snapshot(now: number, midnight: number, history: RunItem[], running: (string | undefined)[]): T3UsageSnapshot {
    const since = (ms: number) => { const from = stamp(ms); return history.filter((r) => r.started_at >= from); };
    const today = since(midnight);
    const windows = { w5h: since(now - 5 * HOUR), today, w7d: [...pastTurns, ...today] };
    const all = (of: (t: Turn) => boolean, active: number) => ({
      w5h: bucket(windows.w5h.filter(of), active), today: bucket(windows.today.filter(of), active), w7d: bucket(windows.w7d.filter(of), active),
    });
    return {
      available: true, source: 'demo', updated_at: iso(now), active_turns: running.length, min_remaining_pct: FLOOR,
      providers: PROVIDERS.map((id): T3UsageProvider => {
        const active = running.filter((p) => p === id).length;
        const quota = this.quota(id, now);
        return { id, label: LABELS[id], active_turns: active, status: quota?.status ?? 'ok', ...all((t) => t.provider === id, active), quota };
      }),
      totals: all(() => true, running.length),
    };
  }
}
