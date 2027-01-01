import type { T3ProviderQuota, T3UsageBudget, T3UsageProvider, T3UsageSnapshot } from '../types';
import { compact, modelName, money } from '../model/format';
import { withQuota } from '../model/quota';
import { h, icon } from './dom';

/** What each provider has left. The analytics drawer and the panel of the espresso bar show the same cards. */

function countdown(sec: number | null | undefined): string {
  if (sec == null) return '';
  if (sec <= 0) return 'resetting';
  const d = Math.floor(sec / 86400);
  const hr = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `resets in ${d}d ${hr}h`;
  if (hr > 0) return `resets in ${hr}h ${m}m`;
  return `resets in ${Math.max(1, m)}m`;
}

function quotaBars(q: T3ProviderQuota | null | undefined, providerId: string): HTMLElement | null {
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
      const cd = bk.expired ? 'window reset' : countdown(bk.reset_in_s);
      return h('div', { class: `t3-qbar ${bk.status}` },
        h('div', { class: 't3-bbar-top' },
          h('span', {}, `${bk.label} remaining`, cd ? h('em', { class: 't3-reset' }, ` · ${cd}`) : ''),
          h('b', {}, `${Math.round(left)}%`)),
        h('div', { class: 't3-qbar-track', title: floor ? `Safety pause floor: ${floor}% remaining` : undefined },
          h('i', { style: { width: `${left}%` } }),
          floor > 0 && h('span', { class: 't3-qbar-floor', style: { left: `${floor}%` } })));
    }));
}

export function budgetBar(label: string, b: T3UsageBudget | null): HTMLElement | null {
  if (!b) return null;
  const pct = Math.min(100, b.pct);
  const usd = b.unit === 'usd';
  return h('div', { class: `t3-bbar ${b.status}` },
    h('div', { class: 't3-bbar-top' },
      h('span', {}, label),
      h('b', {}, `${usd ? money(b.spent) : compact(b.spent)} / ${usd ? money(b.limit) : compact(b.limit)} (${Math.round(b.pct)}%)`)),
    h('div', { class: 't3-bbar-track' }, h('i', { style: { width: `${pct}%` } })));
}

export function providerCard(p: T3UsageProvider): HTMLElement {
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
    quotaBars(p.quota, p.id),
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
    budgetBar('5h cap', p.w5h.budget),
    budgetBar('Daily cap', p.today.budget),
    models.length > 0 && h('div', { class: 't3-models' },
      ...models.map((m) => h('span', { class: 't3-model-chip', title: `${m.model}: ${compact(m.tokens)} tokens · ${money(m.cost_usd)}` },
        modelName(m.model) || m.model, ' ', h('em', {}, compact(m.tokens))))));
}

/** What the panel shows, without the seconds that change in each snapshot. */
export function quotaKey(u: T3UsageSnapshot | null | undefined): unknown {
  return u && { ...u, updated_at: null, providers: u.providers.map((p) => ({ ...p, quota: p.quota && { ...p.quota, updated_at: null, groups: null, buckets: p.quota.buckets.map((b) => ({ ...b, reset_in_s: b.reset_in_s === null ? null : Math.floor(b.reset_in_s / 60) })) } })) };
}

/** The panel of the espresso bar. */
export function quotaPanel(u: T3UsageSnapshot | null | undefined, analytics: () => void): Node[] {
  const jars = withQuota(u);
  const rest = u?.available ? u.providers.filter((p) => !jars.includes(p)) : [];
  const active = u?.available ? u.active_turns ?? 0 : 0;
  const cards = (title: string, list: T3UsageProvider[]) => h('section', {}, h('h3', {}, title), h('div', { class: 't3-cards' }, ...list.map(providerCard)));
  return [
    h('header', { class: 'insp-head' }, h('h2', {}, 'Provider quotas'),
      h('p', { class: 'muted' }, jars.length ? 'Each jar on the espresso bar is one provider. The beans show the lowest quota that remains.' : 'The jars on the espresso bar fill when a provider reports its quota.'),
      h('div', { class: 'chips' }, h('span', { class: `chip ${active ? 'good' : 'quiet'}` }, `${active} active ${active === 1 ? 'turn' : 'turns'}`))),
    ...(jars.length ? [cards('In the jars', jars)] : []),
    ...(rest.length ? [cards('No quota reported', rest)] : []),
    ...(!jars.length && !rest.length ? [h('p', { class: 'empty' }, u?.available ? 'No T3 turns in the last 7 days.' : 'This server reports no provider usage.')] : []),
    h('button', { class: 'btn wide', type: 'button', 'data-k': 'analytics', onclick: analytics }, icon('chart', 14), 'Open the analytics'),
  ];
}
