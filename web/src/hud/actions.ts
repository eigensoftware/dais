import type { DataSource, Edge, EdgePrompt, FireBody } from '../types';
import type { Company } from '../model/company';
import { sentence, words } from '../model/format';
import { dialog, h, s, toast } from './dom';

/** Servers may send `typed` or `typed_confirm`, as an object or as a bare guard string. */
function normalize(p: EdgePrompt | string): EdgePrompt {
  if (typeof p !== 'string') return p.kind === 'typed_confirm' ? { ...p, kind: 'typed' } : p;
  if (p === 'typed_confirm') return { kind: 'typed' };
  if (p.startsWith('attest:')) return { kind: 'attest', fact: p.slice(7) };
  if (p.startsWith('verify:')) return { kind: 'verify', check: p.slice(7) };
  return { kind: p };
}

/** The dossier on the dais follows a held confirmation. */
export interface StampDesk {
  /** The request is out. Keep the dossier, also when a snapshot says that the task moved on. */
  hold(task: string): void;
  stamp(task: string, tone: StampTone): void;
  /** The server refused. */
  release(task: string): void;
}
export type StampTone = 'approved' | 'rejected';

/** Edges that end or refuse the work. The inspector shows them in red. */
export const isRefusal = (verb: string): boolean => /cancel|reject|abort|drop|give_up/.test(verb);

/**
 * Only a founder edge with nothing but `confirm` can be held. The raw guards count too, so a guard that this
 * form does not know, or a condition that the server lifted, falls back to the full form.
 */
function isHoldable(edge: Edge, prompts: EdgePrompt[]): boolean {
  return edge.human && prompts.length > 0 && prompts.every((p) => p.kind === 'confirm') && (edge.guards ?? []).every((g) => g === 'confirm');
}

/**
 * Ask for exactly what the edge needs, then fire it. The server enforces every guard again;
 * the form only stops a request that cannot succeed.
 */
export function openEdge(source: DataSource, task: string, title: string, edge: Edge, done: () => void, desk?: StampDesk): void {
  const prompts = (edge.prompts ?? []).map(normalize);
  const held = isHoldable(edge, prompts);
  const refusal = isRefusal(edge.verb) || isRefusal(edge.to);
  const verb = sentence(edge.verb);
  const fields: HTMLElement[] = [];
  const checks: { ok: () => boolean }[] = [];
  const fill: ((b: FireBody) => void)[] = [];
  const refresh = () => { submit.disabled = !checks.every((c) => c.ok()); };

  const tickbox = (label: string, hint: string, required: boolean, apply: (b: FireBody) => void) => {
    const input = h('input', { type: 'checkbox', onchange: refresh });
    fields.push(h('label', { class: 'check' }, input, h('span', {}, label, hint && h('small', {}, hint))));
    if (required) checks.push({ ok: () => input.checked });
    fill.push((b) => { if (input.checked) apply(b); });
  };

  let hasNote = false;
  for (const p of prompts) {
    if (held) fill.push((b) => { b.confirm = true; });
    else if (p.kind === 'confirm') {
      tickbox(`I want to ${words(edge.verb)} this task`, '', true, (b) => { b.confirm = true; });
    } else if (p.kind === 'attest') {
      tickbox(`I attest: ${words(p.fact)}`, 'The log records this under your name.', true, (b) => { (b.attest ??= []).push(p.fact!); });
    } else if (p.kind === 'verify') {
      tickbox(`I ran the check: ${words(p.check)}`, p.declared ? 'Leave this clear to let the machine run it.' : 'No command is declared for this check.', !p.declared, (b) => { (b.verify ??= []).push(p.check!); });
    } else if (p.kind === 'typed') {
      const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: task, oninput: refresh });
      fields.push(h('label', { class: 'field' }, h('span', {}, 'Type ', h('strong', {}, task), ' to confirm'), input));
      checks.push({ ok: () => input.value.trim() === task });
      fill.push((b) => { b.typed = input.value.trim(); });
    } else if (p.kind === 'note') hasNote = true;
  }
  const note = h('textarea', { rows: 3, placeholder: hasNote ? 'Write your direction for the team' : '', oninput: refresh });
  fields.push(h('label', { class: 'field' }, h('span', {}, hasNote ? 'Your note' : 'Note (optional)'), note));
  if (hasNote) checks.push({ ok: () => note.value.trim().length > 0 });
  fill.push((b) => { if (note.value.trim()) b.notes = note.value.trim(); });

  const error = h('p', { class: 'form-error', role: 'alert' });
  /** True when the server accepted it. */
  const fire = async (): Promise<boolean> => {
    const body: FireBody = { task, verb: edge.verb };
    fill.forEach((f) => f(body));
    error.textContent = '';
    if (held) desk?.hold(task);
    try {
      await source.fire(body);
    } catch (err) {
      const { message } = err as Error;
      if (held) desk?.release(task);
      error.textContent = message;
      // The founder can close the form before the answer arrives.
      if (!box.open) toast(message, 'bad');
      return false;
    }
    if (held) desk?.stamp(task, refusal ? 'rejected' : 'approved');
    toast(`${task}: ${words(edge.verb)}, now in ${words(edge.to)}`);
    box.close();
    done();
    return true;
  };

  const submit = h('button', { class: 'btn primary', type: 'submit' }, verb);
  const hold = held ? holdButton(fire, refusal) : null;
  const form = h('form', {
    onsubmit: async (e: Event) => {
      e.preventDefault();
      if (hold || submit.disabled) return;
      submit.disabled = true;
      submit.textContent = 'Working…';
      if (await fire()) return;
      submit.textContent = verb;
      refresh();
    },
  }, h('p', { class: 'modal-lead' }, title), h('p', { class: 'muted' }, `Moves ${task} to ${words(edge.to)}.`), ...fields, error,
  hold?.hint, h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel'), hold?.button ?? submit));
  const box = dialog(verb, [form]);
  box.addEventListener('close', () => hold?.stop());
  refresh();
  if (hold) hold.button.focus();
  else form.querySelector<HTMLElement>('input, textarea')?.focus();
}

const HOLD_MS = 600;
/** An early release empties the ring this many times faster than a hold fills it. */
const DRAIN = 3.5;
/** The pointer can leave the button by this many pixels. */
const SLACK = 14;
const RING = 2 * Math.PI * 8;

/**
 * Press and hold to confirm, with the pointer or with Enter. Two ways need no hold: a click from an assistive
 * tool, and the plain button that appears after a short press. With reduced motion there is only a plain button.
 */
function holdButton(fire: () => Promise<boolean>, danger: boolean): { button: HTMLButtonElement; hint: HTMLElement | null; stop(): void } {
  let busy = false;
  const label = h('span', {}, 'Hold to confirm');
  const run = async () => {
    if (busy) return;
    busy = true;
    const idle = label.textContent;
    label.textContent = 'Working…';
    // Not `disabled`: that would take the focus away, and a refusal needs a second try.
    button.setAttribute('aria-disabled', 'true');
    const ok = await fire();
    busy = ok;
    if (ok) return;
    label.textContent = idle;
    button.removeAttribute('aria-disabled');
    level = 0;
    paint();
  };

  const arc = s('circle', { cx: 10, cy: 10, r: 8, class: 'hold-arc', 'stroke-dasharray': RING, 'stroke-dashoffset': RING });
  const button = h('button', { class: `btn primary hold ${danger ? 'refuse' : ''}`, type: 'button' });
  let level = 0;
  const paint = () => {
    arc.setAttribute('stroke-dashoffset', String(RING * (1 - level)));
    button.style.setProperty('--hold', String(level));
  };

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    label.textContent = 'Confirm';
    button.append(label);
    button.addEventListener('click', () => void run());
    return { button, hint: null, stop: () => {} };
  }

  button.append(s('svg', { viewBox: '0 0 20 20', width: 20, height: 20, 'aria-hidden': 'true' }, s('circle', { cx: 10, cy: 10, r: 8, class: 'hold-track' }), arc), label);
  const hint = h('p', { class: 'hold-hint' }, h('span', {}, 'Keep the button down until the ring is full.'), h('button', { type: 'button', onclick: () => void run() }, 'Confirm without holding'));

  let down: 'pointer' | 'key' | null = null;
  let frame = 0;
  let last = 0;
  const tick = (now: number) => {
    const dt = now - last;
    last = now;
    level = Math.min(1, Math.max(0, level + (down ? dt : -dt * DRAIN) / HOLD_MS));
    paint();
    if (down && level >= 1) {
      if (down === 'key') swallowRepeats();
      down = null;
      frame = 0;
      button.classList.remove('held');
      void run();
    } else frame = down || level > 0 ? requestAnimationFrame(tick) : 0;
  };
  const start = (by: 'pointer' | 'key') => {
    if (busy || down) return;
    down = by;
    level = 0;
    last = performance.now();
    button.classList.add('held');
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
  };
  const cancel = () => {
    if (!down) return;
    down = null;
    button.classList.remove('held');
    hint.classList.add('shown');
  };

  button.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    button.setPointerCapture(e.pointerId);
    start('pointer');
  });
  button.addEventListener('pointermove', (e) => {
    if (down !== 'pointer') return;
    const r = button.getBoundingClientRect();
    if (e.clientX < r.left - SLACK || e.clientX > r.right + SLACK || e.clientY < r.top - SLACK || e.clientY > r.bottom + SLACK) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) button.addEventListener(type, cancel);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  button.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    // Without this the browser sends a click for each repeat. The press that opened the form also repeats: it does not count.
    e.preventDefault();
    if (!e.repeat) start('key');
  });
  button.addEventListener('keyup', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    cancel();
  });
  // Pointers and keys are handled above, so a click without a pointer comes from an assistive tool.
  button.addEventListener('click', (e) => { if (e.detail === 0) void run(); });
  return { button, hint, stop: () => { down = null; cancelAnimationFrame(frame); } };
}

/** The key is still down when the form closes. Its repeats must not press whatever gets the focus next. */
function swallowRepeats(): void {
  const eat = (e: KeyboardEvent) => {
    if (!e.repeat) return stop();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const stop = () => {
    removeEventListener('keydown', eat, true);
    removeEventListener('keyup', stop, true);
  };
  addEventListener('keydown', eat, true);
  addEventListener('keyup', stop, true);
}

export function openAddTask(source: DataSource, company: Company, project: string | null, done: () => void): void {
  const options = (wings: Company['wings']) => wings.map((w) => h('option', { value: w.name, selected: w.name === project }, w.name));
  const select = h('select', {}, ...(company.campus ? company.companies.map((g) => h('optgroup', { label: g.name }, ...options(g.wings))) : options(company.wings)));
  const title = h('input', { type: 'text', required: true, maxlength: 200, placeholder: 'What must be true when this is done?' });
  const priority = h('select', {}, ...['critical', 'high', 'medium', 'low'].map((p) => h('option', { value: p, selected: p === 'medium' }, sentence(p))));
  const notes = h('textarea', { rows: 4 });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Add task');
  const box = dialog('Add a task', [h('form', {
    onsubmit: async (e: Event) => {
      e.preventDefault();
      submit.disabled = true;
      error.textContent = '';
      try {
        const r = await source.addTask({ project: select.value, title: title.value.trim(), priority: priority.value, notes: notes.value.trim() });
        toast(typeof r.output === 'string' && r.output ? r.output.split('\n')[0] : `Task added to ${select.value}`);
        box.close();
        done();
      } catch (err) {
        error.textContent = (err as Error).message;
        submit.disabled = false;
      }
    },
  },
  h('label', { class: 'field' }, h('span', {}, 'Title'), title),
  h('div', { class: 'field-row' }, h('label', { class: 'field' }, h('span', {}, 'Department'), select), h('label', { class: 'field' }, h('span', {}, 'Priority'), priority)),
  h('label', { class: 'field' }, h('span', {}, 'Notes (optional)'), notes), error,
  h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel'), submit))]);
  title.focus();
}
