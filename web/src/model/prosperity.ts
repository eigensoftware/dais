import type { GoalDiagnosis } from '../types';
import type { Wing } from './company';

/** How well a company does, in four steps. The floor shows it, so it must not change without a reason in the data. */

export type ProsperityTier = 'seed' | 'growing' | 'thriving' | 'flagship';
export type ProsperityLevel = 0 | 1 | 2 | 3;

export interface ProsperityInfo {
  tier: ProsperityTier;
  level: ProsperityLevel;
  label: string;
  shipped: number;
  /** Null when the company has no goal that can be read. */
  goalPct: number | null;
  workedBets: number;
  positiveKpis: number;
}

const TIERS: ProsperityTier[] = ['seed', 'growing', 'thriving', 'flagship'];
const LABELS: Record<ProsperityTier, string> = { seed: 'Seed', growing: 'Growing', thriving: 'Thriving', flagship: 'Flagship' };

export const tierLevel = (tier: ProsperityTier): ProsperityLevel => TIERS.indexOf(tier) as ProsperityLevel;

export function computeProsperity(shipped: number, goal: GoalDiagnosis | null, wings: Wing[]): ProsperityInfo {
  const goalPct = goal && !goal.error ? goal.objective?.progress_pct ?? null : null;
  const workedBets = goal?.bets?.recent_closed?.filter((b) => b.verdict === 'worked').length ?? 0;
  const metStages = goal?.stages?.filter((s) => s.status === 'met').length ?? 0;
  // People edit metrics.json by hand, so the list can be anything.
  const metrics = wings.flatMap((w) => (Array.isArray(w.project.metrics?.items) ? w.project.metrics.items : []));
  const positiveKpis = metrics.filter((m) => m?.headline && m.trend === 'up').length;
  const reached = (pct: number) => goalPct !== null && goalPct >= pct;

  let level: ProsperityLevel = 0;
  if (shipped >= 50 || goal?.kind === 'goal_met' || reached(90)) level = 3;
  else if (shipped >= 20 || reached(60) || metStages >= 2 || workedBets >= 2) level = 2;
  else if (shipped >= 5 || reached(25) || metStages >= 1 || positiveKpis >= 1) level = 1;
  const tier = TIERS[level];
  return { tier, level, label: LABELS[tier], shipped, goalPct, workedBets, positiveKpis };
}
