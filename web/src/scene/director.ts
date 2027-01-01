import { companyOfProject, findTask, type Company } from '../model/company';
import { parseTs, roleName } from '../model/format';
import { MomentTracker, type Moment, type MomentBus, type TransitionMoment } from '../model/moments';
import type { FeedEvent } from '../types';
import type { Selection } from './world';

/** Seconds that each shot stands at least, after the flight. */
const HOLD = 8;
/** Seconds before the camera moves on when nothing new happens. */
const LINGER = 16;
/** News older than this many milliseconds is not news. */
const STALE = 45_000;
const WAITING = 6;
/** After this many pieces of news in a row, show the floor again, so the viewer knows the place. */
const STREAK = 4;
const MAX_STOPS = 5;

export interface Stop {
  at: Selection | 'overview';
  caption: string;
}

/** What the HUD shows. `step` counts from 1 and only a tour has it. */
export type DirectorView =
  | { mode: 'off' }
  | { mode: 'live'; caption: string }
  | { mode: 'tour'; caption: string; step: number; of: number };

/** The camera crew. `World` implements it. */
export interface Stage {
  /** Start a flight to the shot, or a soft cut when the viewer wants less motion. False when the place is gone. */
  film(at: Selection | 'overview'): boolean;
  /** A flight or a cut is on its way. */
  readonly filming: boolean;
  /** Give the camera back. It stands still at once, except when the last flight may `finish`. */
  release(finish?: boolean): void;
}

interface News extends Stop { weight: number; at_ms: number }

/**
 * Hands-free camera for a second screen. It listens to the moments, holds each shot, and goes round the floor
 * when nothing happens. It never changes the selection. Whoever touches the camera gets it at once.
 */
export class Director {
  private mode: 'off' | 'live' | 'tour' = 'off';
  private company: Company | null = null;
  private news: News[] = [];
  private stops: Stop[] = [];
  private step = 0;
  /** Live mode goes on after the tour. */
  private resume = false;
  private now: Stop | null = null;
  private held = 0;
  private streak = 0;
  private turn = 0;
  /** When the camera was last at each place. */
  private seen = new Map<string, number>();
  onChange: (v: DirectorView) => void = () => {};

  constructor(private stage: Stage) {}

  get active(): boolean {
    return this.mode !== 'off';
  }

  listen(bus: MomentBus): () => void {
    return bus.subscribe((m) => this.hear(m));
  }

  setCompany(c: Company | null): void {
    // Another data source: the old places are gone.
    if (!c) [this.news, this.now, this.held] = [[], null, LINGER];
    this.company = c;
  }

  start(): void {
    this.mode = 'live';
    [this.news, this.now, this.streak] = [[], null, 0];
    this.seen.clear();
    this.next();
  }

  /** Visit some places once, in this order. Then live mode goes on, or the camera goes home. */
  tour(stops: Stop[]): void {
    if (!stops.length) return;
    this.resume = this.mode === 'live';
    this.mode = 'tour';
    this.stops = stops.slice(0, MAX_STOPS);
    this.step = 0;
    this.next();
  }

  /** The viewer takes over. Returns the mode that ended. */
  stop(): 'off' | 'live' | 'tour' {
    const was = this.mode;
    if (was === 'off') return was;
    this.mode = 'off';
    this.stage.release();
    this.onChange({ mode: 'off' });
    return was;
  }

  tick(dt: number): void {
    if (this.mode === 'off' || !this.company || this.stage.filming) return;
    this.held += dt;
    if (this.held < HOLD) return;
    if (this.mode === 'tour' || this.held >= LINGER || this.fresh().length) this.next();
  }

  private next(): void {
    if (this.mode === 'tour') {
      while (this.step < this.stops.length) if (this.go(this.stops[this.step++])) return;
      if (this.resume) this.mode = 'live';
      else {
        this.mode = 'off';
        this.stage.film('overview');
        this.stage.release(true);
        this.onChange({ mode: 'off' });
        return;
      }
    }
    while (this.fresh().length) {
      const top = this.news.reduce((a, b) => (b.weight > a.weight ? b : a));
      if (this.streak >= STREAK && top.weight < 3) break;
      this.news.splice(this.news.indexOf(top), 1);
      if (this.go(top)) { this.streak++; return; }
    }
    this.streak = 0;
    const last = (s: Stop) => this.seen.get(placeOf(s)) ?? 0;
    for (const s of this.round().sort((a, b) => last(a) - last(b))) {
      if ((!this.now || placeOf(s) !== placeOf(this.now)) && this.go(s)) return;
    }
    // One place only: stay there.
    this.held = 0;
  }

  private go(s: Stop): boolean {
    if (!this.stage.film(s.at)) return false;
    this.now = s;
    this.held = 0;
    this.seen.set(placeOf(s), ++this.turn);
    this.onChange(this.mode === 'tour' ? { mode: 'tour', caption: s.caption, step: this.step, of: this.stops.length } : { mode: 'live', caption: s.caption });
    return true;
  }

  private fresh(): News[] {
    const from = Date.now() - STALE;
    return (this.news = this.news.filter((n) => n.at_ms >= from));
  }

  private hear(m: Moment): void {
    if (this.mode === 'off') return;
    const stop = this.company && newsOf(m, this.company);
    if (!stop) return;
    // The newest word about a place counts.
    this.news = [...this.news.filter((n) => placeOf(n) !== placeOf(stop)), { ...stop, at_ms: Date.now() }]
      .sort((a, b) => b.weight - a.weight || b.at_ms - a.at_ms).slice(0, WAITING);
  }

  /** The places to show when nothing happens: the floor, the founder, each company or department, and the people at work. */
  private round(): Stop[] {
    const c = this.company;
    if (!c) return [{ at: 'overview', caption: 'The whole floor' }];
    const waiting = c.gates.length + c.approvals.length;
    const atWork = (project: string): Stop[] => [...c.agents.values()].filter((a) => a.project === project && a.status === 'running')
      .map((a) => ({ at: { type: 'agent', key: a.key }, caption: `${roleName(a.role)} in ${project}: ${a.activity || 'working'}` }));
    return [
      { at: 'overview', caption: `${c.running} running on the floor` },
      ...(waiting ? [{ at: { type: 'dais' } as const, caption: waiting === 1 ? '1 decision waits for you' : `${waiting} decisions wait for you` }] : []),
      ...(c.campus
        ? c.companies.flatMap((g): Stop[] => [{ at: { type: 'company', company: g.name }, caption: `${g.name}: ${g.running} running` }, ...g.wings.flatMap((w) => atWork(w.name)).slice(0, 2)])
        : c.wings.flatMap((w): Stop[] => [{ at: { type: 'wing', project: w.name }, caption: `${w.name}: ${w.project.running?.length ?? 0} running` }, ...atWork(w.name).slice(0, 2)])),
    ];
  }
}

const placeOf = (s: Stop): string => {
  if (s.at === 'overview') return 'overview';
  // All decisions are at the founder, so they share one shot.
  return s.at.type === 'task' || s.at.type === 'dais' ? 'dais' : JSON.stringify(s.at);
};

/** Which moments are worth a shot, and how much. Steps and ticks are too many. */
function newsOf(m: Moment, c: Company): (Stop & { weight: number }) | null {
  const title = 'task' in m && m.task ? `: ${m.task.title}` : '';
  const agent = (weight: number, text: string) =>
    (m.agent && c.agents.has(m.agent) ? { at: { type: 'agent', key: m.agent } as const, caption: `${roleName(c.agents.get(m.agent)!.role)} in ${m.project} ${text}`, weight } : null);
  const wing = (weight: number, text: string) => (m.project ? { at: { type: 'wing', project: m.project } as const, caption: `${text} in ${m.project}${title}`, weight } : null);
  switch (m.kind) {
    case 'gate-opened':
      return { at: m.taskId && findTask(c, m.taskId) ? { type: 'task', task: m.taskId } : { type: 'dais' }, caption: m.approval ? `A run in ${m.project} needs your permission` : `New decision in ${m.project}${title}`, weight: 3 };
    case 'release-failed': return wing(3, 'A release failed');
    case 'shipped': return wing(2, 'Shipped');
    case 'greenlit': return wing(2, 'Greenlit');
    case 'run-started': {
      const task = m.taskId ? findTask(c, m.taskId)?.task.title : null;
      return agent(1, task ? `started: ${task}` : 'started a run');
    }
    case 'run-ok': return agent(1, 'finished a run');
    case 'run-failed': return agent(1, 'had a run that failed');
    case 'capped': return agent(1, 'reached the quota');
    default: return null;
  }
}

// ------------------------------------------------------------------ while you were away
/**
 * What the founder missed since `since`: failed releases, shipped work and decisions that still wait. `feed` is newest
 * first. `count` counts the tasks; a stop can cover more than one of them. The moment tracker reads the feed twice,
 * up to the last visit and then to the end, so that a "shipped" here is the same as a "shipped" in the live view.
 */
export function missed(c: Company, feed: FeedEvent[], since: number): { count: number; stops: Stop[] } {
  const until = (list: FeedEvent[]): Company => ({ ...c, snapshot: { ...c.snapshot, recent_feed: list } });
  const before = until(feed.filter((e) => (parseTs(e.ts) ?? 0) <= since));
  const tracker = new MomentTracker();
  tracker.ingest(null, before);

  // The last word about each task. A decision that somebody took in the meantime is not news.
  const last = new Map<string, { kind: 'failed' | 'shipped' | 'gate'; m: Moment & { taskId: string | null }; ts: string }>();
  for (const m of tracker.ingest(before, until(feed))) {
    if (m.kind !== 'release-failed' && m.kind !== 'shipped' && m.kind !== 'gate-opened') continue;
    if (!m.taskId || (m.kind === 'gate-opened' && m.task?.status !== m.state)) continue;
    // A failed release also opens a gate in the same event. The failure says more.
    const was = last.get(m.taskId);
    if (m.kind === 'gate-opened' && was?.kind === 'failed' && was.ts === m.ts) continue;
    last.set(m.taskId, { kind: m.kind === 'release-failed' ? 'failed' : m.kind === 'shipped' ? 'shipped' : 'gate', m, ts: m.ts });
  }

  const groups = new Map<string, TransitionMoment[]>();
  for (const { kind, m } of last.values()) {
    const key = kind === 'gate' ? 'gate' : `${kind}|${m.project}`;
    groups.set(key, [...(groups.get(key) ?? []), m as TransitionMoment]);
  }
  const rank = (key: string) => ['failed', 'gate', 'shipped'].indexOf(key.split('|')[0]);
  const stops = [...groups].sort(([a], [b]) => rank(a) - rank(b)).slice(0, MAX_STOPS)
    // End at the founder, where the next step is.
    .sort(([a], [b]) => Number(a === 'gate') - Number(b === 'gate'))
    .map(([key, list]): Stop => {
      const [{ project, task, taskId }] = list;
      const n = list.length;
      const one = n === 1 ? `: ${task?.title ?? taskId}` : '';
      if (key === 'gate') return { at: n === 1 && task ? { type: 'task', task: task.id } : { type: 'dais' }, caption: n === 1 ? `New decision in ${project}${one}` : `${n} new decisions wait for you` };
      const where = companyOfProject(c, project) ? project : 'the workspace';
      const what = key.startsWith('failed') ? (n === 1 ? 'A release failed' : `${n} releases failed`) : n === 1 ? 'Shipped' : `${n} shipped`;
      return { at: { type: 'wing', project }, caption: `${what} in ${where}${one}` };
    });
  return { count: last.size, stops };
}
