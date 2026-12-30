import type { FeedEvent, RunStep } from '../types';
import { feedOf, findTask, newestFirst, type Company } from '../model/company';
import { clock, parseTs, roleName, sentence, words } from '../model/format';
import type { Selection } from '../scene/world';
import { h, icon } from './dom';

const KEEP = 240;

/** The events of all companies. Snapshots bring the last few; this keeps the longer story. */
export class FeedLog {
  private seen = new Map<string, FeedEvent>();
  /** Newest first. */
  events: FeedEvent[] = [];

  add(list: FeedEvent[]): void {
    const before = this.seen.size;
    for (const e of list) {
      const key = e.id != null ? `#${e.id}` : `${e.ts}|${e.project}|${e.agent}|${e.message}`;
      if (!this.seen.has(key)) this.seen.set(key, e);
    }
    if (this.seen.size === before) return;
    const kept = [...this.seen.entries()].sort(([, a], [, b]) => newestFirst(a, b)).slice(0, KEEP);
    this.seen = new Map(kept);
    this.events = kept.map(([, e]) => e);
  }

  receive(c: Company): void {
    this.add(feedOf(c));
  }

  clear(): void {
    this.seen.clear();
    this.events = [];
  }
}

/** Where a click on an entry leads: a state change to its task, everything else to the agent. */
export function feedTarget(e: FeedEvent, c: Company): Selection | null {
  const task: Selection | null = e.task_id && findTask(c, e.task_id) ? { type: 'task', task: e.task_id } : null;
  if (task && (e.kind === 'fire' || e.kind === 'transition')) return task;
  const key = `${e.project}/${e.agent}`;
  if (c.agents.has(key)) return { type: 'agent', key };
  return task ?? (c.wings.some((w) => w.name === e.project) ? { type: 'wing', project: e.project } : null);
}

/** The server logs a state change as `id: from --verb--> to`. Say it in words. */
function say(message: string): string {
  const m = /^(?:\S+: )?(\S*) --(\S+?)--> (\S+)$/.exec(message);
  return m ? `${words(m[2])}: ${m[1] && m[1] !== 'None' ? words(m[1]) : 'new'} → ${words(m[3])}` : message;
}

const KINDS: Record<string, string> = { start: 'Started', activity: 'Step', fire: 'Moved a task', transition: 'Moved a task', end: 'Finished', learn: 'Learned' };
const glyph = (kind: string, bad = false) => icon(bad ? 'close' : KINDS[kind] ? kind : 'activity', 12);
/** A run that ended without success must not get the green mark. */
const failed = (kind: string, status?: string) => kind === 'end' && !!status && !/succ|ok|done/.test(status);

export function feedRow(e: FeedEvent, c: Company, go: (s: Selection) => void, color: (company?: string) => string, fresh = false): HTMLElement {
  const to = feedTarget(e, c);
  const bad = failed(e.kind, e.run_id != null ? c.agents.get(`${e.project}/${e.agent}`)?.runs.find((r) => r.id === e.run_id)?.status : undefined);
  return h('button', {
    class: `event ${fresh ? 'fresh' : ''}`, type: 'button', 'data-kind': bad ? 'failed' : e.kind, 'data-k': `e${e.id ?? e.ts + e.message}`, disabled: !to, title: to?.type === 'task' ? 'Open the task' : 'Go to this agent',
    onclick: () => { if (to) go(to); },
  },
  h('span', { class: 'glyph', title: KINDS[e.kind] ?? sentence(e.kind) }, glyph(e.kind, bad)),
  h('span', { class: 'event-main' },
    h('span', { class: 'event-who' }, h('b', {}, roleName(e.agent)), h('i', { class: 'swatch', style: { '--co': color(e.company) } }), h('span', {}, e.project)),
    h('span', { class: 'event-text' }, say(e.message))),
  h('time', { title: e.ts }, clock(e.ts, false)));
}

/** The steps of one run. A live run shows the newest first; a finished one reads from start to end. */
export function stepList(events: RunStep[], live: boolean, limit = Infinity, status?: string): HTMLElement {
  const sorted = [...events].sort((a, b) => newestFirst(b, a));
  const start = parseTs(sorted[0]?.ts);
  const shown = live ? sorted.reverse().slice(0, limit) : sorted;
  const since = (ts: string) => {
    const t = parseTs(ts);
    if (t === null || start === null) return '';
    const s = Math.max(0, Math.round((t - start) / 1000));
    return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  return h('ol', { class: `steps ${live ? 'live' : ''}` }, ...shown.map((e) => h('li', { 'data-kind': failed(e.kind, status) ? 'failed' : e.kind },
    h('span', { class: 'glyph', title: KINDS[e.kind] ?? sentence(e.kind) }, glyph(e.kind, failed(e.kind, status))),
    h('span', { class: 'step-text' }, say(e.message)),
    h('time', { title: `${e.ts} UTC, ${since(e.ts)} into the run` }, clock(e.ts)))));
}
