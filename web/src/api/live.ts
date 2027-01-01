import type { ActionResult, AddMilestoneBody, AddTaskBody, DataSource, EdgesResponse, FeedEvent, FireBody, MachineResponse, RunDetail, Series, Settings, ShippedItem, ShippedResponse, Snapshot } from '../types';

const url = (path: string) => `./api/${path}`;

async function errorText(r: Response): Promise<string> {
  const text = await r.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    if (j && typeof j.error === 'string') return j.error;
  } catch {
    /* not JSON */
  }
  return text.slice(0, 400) || `The server answered ${r.status}.`;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url(path), { signal, cache: 'no-store' });
  if (!r.ok) throw new Error(await errorText(r));
  // A static file server answers unknown paths with index.html. That is not the API.
  if (!(r.headers.get('content-type') ?? '').includes('json')) throw new Error('No Dais API at this address.');
  return r.json() as Promise<T>;
}

async function post(path: string, body: unknown): Promise<ActionResult> {
  const r = await fetch(url(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(await errorText(r));
  return r.json().catch(() => ({ ok: true }));
}

export function fetchSnapshot(timeoutMs = 4000): Promise<Snapshot> {
  return getJson<Snapshot>('snapshot', AbortSignal.timeout(timeoutMs));
}

/** True when there is nothing to look at: no project, or no task and no run in any project. */
export function isEmptySnapshot(s: Snapshot): boolean {
  if (!s.projects?.length) return true;
  const tasks = s.projects.some((p) => Object.values(p.tasks_by_status ?? {}).some((t) => t.length > 0));
  const runs = (s.recent_runs?.length ?? 0) > 0 || s.projects.some((p) => p.running?.length || p.recent_runs?.length);
  return !tasks && !runs;
}

/** Milliseconds until the next try, when the server did not send the shipped work. */
const SHIPPED_RETRY = 30_000;

export class LiveSource implements DataSource {
  readonly kind = 'live' as const;
  private es: EventSource | null = null;
  private poll = 0;
  private stopped = false;
  private done: { items?: ShippedItem[]; key: string; next: number } = { key: '', next: 0 };

  start(receive: (s: Snapshot) => void, onStatus: (ok: boolean) => void): void {
    this.stopped = false;
    const onSnapshot = (s: Snapshot) => {
      void this.pullShipped(s);
      receive(this.done.items ? { ...s, shipped: this.done.items } : s);
    };
    const es = new EventSource(url('events'));
    this.es = es;
    es.onmessage = (e) => {
      try {
        const s = JSON.parse(e.data) as Snapshot;
        if (!Array.isArray(s.projects)) return;
        onStatus(true);
        onSnapshot(s);
      } catch (err) {
        console.warn('dais: unreadable snapshot frame', err);
      }
    };
    es.onerror = () => {
      onStatus(false);
      // EventSource retries on its own unless the server refused the stream; then poll.
      if (es.readyState === EventSource.CLOSED && !this.poll && !this.stopped) {
        this.poll = window.setInterval(() => {
          fetchSnapshot().then(
            (s) => { if (!this.stopped) { onStatus(true); onSnapshot(s); } },
            () => { if (!this.stopped) onStatus(false); },
          );
        }, 3000);
      }
    };
  }

  stop(): void {
    this.stopped = true;
    this.es?.close();
    this.es = null;
    if (this.poll) clearInterval(this.poll);
    this.poll = 0;
  }

  edges(task: string) { return getJson<EdgesResponse>(`edges/${encodeURIComponent(task)}`); }
  machine(project: string) { return getJson<MachineResponse>(`machine/${encodeURIComponent(project)}`); }
  series(days: number) { return getJson<Series>(`series?days=${days}`); }
  settings() { return getJson<Settings>('settings'); }

  async getRunDetail(runId: number): Promise<RunDetail> {
    const d = await getJson<RunDetail>(`run/${encodeURIComponent(runId)}`);
    return { run: d.run, events: d.events ?? [], tasks: d.tasks ?? [], transitions: d.transitions ?? [] };
  }

  async feed(limit: number): Promise<FeedEvent[]> {
    return (await getJson<{ events: FeedEvent[] }>(`feed?limit=${limit}`)).events ?? [];
  }

  shipped(limit = 500) { return getJson<ShippedResponse>(`shipped?limit=${limit}`); }

  /** The list is long, so ask for it only when a total changes. The next snapshot carries it. An older server sends no totals. */
  private async pullShipped(s: Snapshot): Promise<void> {
    const key = s.projects.map((p) => `${p.name}:${p.shipped_total ?? ''}`).join('|');
    if (key === this.done.key || Date.now() < this.done.next || !s.projects.some((p) => p.shipped_total !== undefined)) return;
    this.done.next = Date.now() + SHIPPED_RETRY;
    try {
      const { items } = await this.shipped();
      this.done = { items: items ?? [], key, next: 0 };
    } catch (err) {
      console.warn('dais: no shipped work', err);
    }
  }

  async brief(task: string): Promise<string> {
    const r = await fetch(url(`brief/${encodeURIComponent(task)}`), { cache: 'no-store' });
    if (!r.ok) throw new Error(await errorText(r));
    const text = await r.text();
    try {
      // Tolerate a JSON envelope as well as the plain text packet.
      const j = JSON.parse(text);
      if (typeof j === 'string') return j;
      if (j && typeof (j.brief ?? j.text) === 'string') return j.brief ?? j.text;
    } catch {
      /* plain text */
    }
    return text;
  }

  fire(body: FireBody) { return post('fire', body); }
  addTask(body: AddTaskBody) { return post('task/add', body); }
  chatTask(task: string) { return post('task/chat', { task }); }
  loop(action: 'pause' | 'resume' | 'tick') { return post('loop', { action }); }
  addMilestone(body: AddMilestoneBody) { return post('milestones', body); }
  deleteMilestone(id: number) { return post('milestones/delete', { id }); }
  ackMilestone(key: string, company: string, label: string) { return post('milestones/ack', { key, company, label }); }
}
