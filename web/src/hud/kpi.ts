import { spendLabel, tone } from '../model/metrics';
import { compact, money } from '../model/format';
import type { MetricItem, ProjectStatsToday } from '../types';
import { h, icon } from './dom';

/** The same few parts tell the numbers on the map, in the quick peek and in the inspector. */

export const delta = (m: MetricItem): HTMLElement | null => (m.delta ? h('em', { class: `delta ${tone(m)}` }, m.delta) : null);

/** `MRR $6,420 +14%` on one line. */
export const kpiChip = (m: MetricItem): HTMLElement =>
  h('span', { class: 'kpi-chip' }, h('span', {}, m.label), h('b', {}, m.value), delta(m));

export const kpiGrid = (items: MetricItem[]): HTMLElement =>
  h('dl', { class: 'kpis' }, ...items.map((m) => h('div', { title: `${m.label}: ${m.value}${m.delta ? ` (${m.delta})` : ''}` }, h('dt', {}, m.label), h('dd', {}, h('b', {}, m.value), delta(m)))));

const passFail = (s: ProjectStatsToday) => h('span', { class: 'passfail' },
  h('span', { class: 'ok' }, icon('end', 12), h('b', {}, s.succeeded), h('span', { class: 'sr' }, ' passed')),
  h('span', { class: s.failed ? 'bad' : '' }, icon('close', 11), h('b', {}, s.failed), h('span', { class: 'sr' }, ' failed')));

/** Today in the inspector: four numbers in one row. */
export const opsRow = (s: ProjectStatsToday): HTMLElement =>
  h('dl', { class: 'ops-row' }, ...([
    ['Runs', String(s.runs)], ['Tokens', compact(s.tokens)], ['Cost', s.cost_usd === null ? 'n/a' : money(s.cost_usd)], ['Pass / fail', passFail(s)],
  ] as [string, string | HTMLElement][]).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));

/** Running, decisions and queue. A zero says nothing, so leave it out. `long` adds the words. */
export function bandStrip(o: { running: number; gates: number; queued: number; spend?: ProjectStatsToday | null }, long = false): HTMLElement {
  const part = (cls: string, ic: string, n: number, word: string, title: string) =>
    n > 0 && h('span', { class: cls, title }, icon(ic, 11), h('b', {}, n), long && word);
  const spend = spendLabel(o.spend ?? null);
  return h('span', { class: 'bands' },
    part('run', 'play', o.running, 'active', `${o.running} running`),
    part('gate', 'gate', o.gates, o.gates === 1 ? 'gate' : 'gates', `${o.gates} need you`),
    part('queue', 'queue', o.queued, 'queued', `${o.queued} in the queue`),
    spend && h('span', { class: 'spent', title: 'Today' }, spend));
}
