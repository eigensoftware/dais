import type { T3UsageProvider, T3UsageSnapshot } from '../types';

/** The providers with a quota, in the order of the jars on the espresso bar. The jars, the panel and the top bar share it. */
export function withQuota(u: T3UsageSnapshot | null | undefined): T3UsageProvider[] {
  return u && u.available !== false ? u.providers.filter((p) => p.quota?.buckets.length && Number.isFinite(p.quota.min_remaining_pct)) : [];
}
