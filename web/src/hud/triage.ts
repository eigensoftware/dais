import { findTask, visitKey, type Company } from '../model/company';
import { duration, parseTs, roleName } from '../model/format';
import { sameTarget, type Selection } from '../scene/world';
import { h, setText } from './dom';

/** One thing that waits for the founder: a task at a gate, or a permission prompt in T3. */
export interface Decision {
  /** It changes when the task leaves the gate and comes back. */
  id: string;
  title: string;
  /** What the inspector shows for it, and whose envoy gets the light. */
  at: Selection;
  critical: boolean;
  since: number | null;
  /** Null for a permission prompt. */
  task: string | null;
  /** Where T3 asks the question. Only a permission prompt has it. */
  link: string | null;
}

/** Critical work first, then whatever waits longest. */
export function decisionsOf(c: Company): Decision[] {
  const gates = c.gates.map(({ task: t }): Decision => ({
    id: visitKey(t), title: t.title, at: { type: 'task', task: t.id }, critical: t.priority === 'critical',
    since: parseTs(t.state_entered_at ?? t.updated_at), task: t.id, link: null,
  }));
  const prompts = c.approvals.map((a): Decision => {
    const key = `${a.project}/${a.agent}`;
    return {
      id: `permission|${a.request_id || `${a.run_id}|${a.kind}|${a.since}`}`,
      title: `${a.agent ? roleName(a.agent) : 'An agent'} needs ${a.kind === 'command' ? 'command approval' : 'permission'} in T3`,
      at: c.agents.has(key) ? { type: 'agent', key } : { type: 'dais' },
      critical: !!a.task_id && findTask(c, a.task_id)?.task.priority === 'critical',
      since: parseTs(a.since), task: null, link: a.thread_link ?? null,
    };
  });
  return [...gates, ...prompts].sort((a, b) => Number(b.critical) - Number(a.critical) || (a.since ?? Infinity) - (b.since ?? Infinity) || a.id.localeCompare(b.id));
}

export interface TriageHost {
  company(): Company | null;
  selection(): Selection | null;
  /** Show a decision in the panels and on the dais. Null closes it. */
  go(d: Decision | null): void;
  /** The round is over: put the lights back. */
  leave(): void;
  /** Start the primary action. It asks for every guard of the edge. */
  decide(d: Decision): void;
}

const GOODBYE = 2600;

/** A round through the waiting decisions with the keyboard, and the pill that says how far it is. */
export class Triage {
  private readonly place = h('b', {});
  private readonly wait = h('span', {});
  private readonly title = h('span', { class: 'sr' });
  private readonly keys = h('span', { class: 'triage-keys', 'aria-hidden': 'true' }, h('kbd', {}, 'J'), h('kbd', {}, 'K'), h('kbd', {}, '↵'));
  readonly el = h('div', { class: 'triage', role: 'status', hidden: true }, this.place, this.wait, this.title, this.keys);
  private current: Decision | null = null;
  private index = 0;
  /** The server accepted these, but a snapshot can still show them for a moment. */
  private settled = new Set<string>();
  private timer = 0;

  constructor(private host: TriageHost) {}

  get active(): boolean { return this.current !== null; }

  /** True while the founder still looks at the decision of this round. */
  owns(s: Selection | null): boolean {
    return !!this.current && sameTarget(this.current.at, s);
  }

  /** `J` goes forward and `K` goes back. A round can start at the decision that is open already. */
  step(by: 1 | -1): void {
    const list = this.queue();
    if (!list.length) return this.finish('Nothing waits for you.');
    const open = this.host.selection();
    const at = list.findIndex((d) => (this.current ? d.id === this.current.id : sameTarget(d.at, open)));
    this.focus(list, at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length);
  }

  open(): void {
    if (this.current) this.host.decide(this.current);
  }

  /**
   * The server took the decision on this task. Go on at once: the stamp and the gesture play behind the next one.
   * `visit` names the gate that closed, because the task can already wait at another one.
   */
  accepted(task: string, visit: string): void {
    this.settled.add(visit);
    if (this.current?.task === task) this.next();
  }

  /** New data. Somebody else, or yolo mode, can also close a decision. */
  refresh(): void {
    const c = this.host.company();
    if (!c) return;
    const all = new Set(c.gates.map((g) => visitKey(g.task)));
    for (const id of this.settled) if (!all.has(id)) this.settled.delete(id);
    // Nothing moves behind an open form.
    if (!this.current || document.querySelector('dialog[open]')) return;
    const list = this.queue();
    const at = list.findIndex((d) => d.id === this.current!.id);
    if (at < 0) return this.next();
    this.index = at;
    this.current = list[at];
    this.paint(list);
  }

  /** The founder looks at something else now. */
  end(): void {
    if (!this.current) return;
    this.current = null;
    this.hide();
    this.host.leave();
  }

  private queue(): Decision[] {
    const c = this.host.company();
    return c ? decisionsOf(c).filter((d) => !this.settled.has(d.id)) : [];
  }

  /** The next decision moves up into the place of the closed one. */
  private next(): void {
    const list = this.queue();
    if (list.length) this.focus(list, this.index < list.length ? this.index : 0);
    else this.finish('All clear. Nothing waits for you.');
  }

  private focus(list: Decision[], index: number): void {
    this.index = index;
    this.current = list[index];
    this.paint(list);
    this.host.go(this.current);
  }

  private finish(text: string): void {
    const was = this.current;
    this.current = null;
    if (was) { this.host.go(null); this.host.leave(); }
    this.show(true);
    setText(this.place, text);
    setText(this.wait, '');
    setText(this.title, '');
    this.timer = window.setTimeout(() => this.hide(), GOODBYE);
  }

  private paint(list: Decision[]): void {
    const since = Math.min(...list.map((d) => d.since ?? Infinity));
    this.show(false);
    setText(this.place, `${this.index + 1} of ${list.length}`);
    setText(this.wait, Number.isFinite(since) ? `· oldest waited ${duration((Date.now() - since) / 1000)}` : '');
    setText(this.title, `, ${this.current!.title}`);
  }

  private show(clear: boolean): void {
    clearTimeout(this.timer);
    this.el.hidden = false;
    this.keys.hidden = clear;
    this.el.classList.toggle('clear', clear);
    this.el.classList.remove('gone');
  }

  private hide(): void {
    clearTimeout(this.timer);
    this.el.classList.add('gone');
    this.timer = window.setTimeout(() => { this.el.hidden = true; }, 260);
  }
}
