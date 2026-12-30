import type { DataSource, Edge, EdgePrompt, FireBody } from '../types';
import type { Company } from '../model/company';
import { sentence, words } from '../model/format';
import { dialog, h, toast } from './dom';

/** Servers may send `typed` or `typed_confirm`, as an object or as a bare guard string. */
function normalize(p: EdgePrompt | string): EdgePrompt {
  if (typeof p !== 'string') return p.kind === 'typed_confirm' ? { ...p, kind: 'typed' } : p;
  if (p === 'typed_confirm') return { kind: 'typed' };
  if (p.startsWith('attest:')) return { kind: 'attest', fact: p.slice(7) };
  if (p.startsWith('verify:')) return { kind: 'verify', check: p.slice(7) };
  return { kind: p };
}

/**
 * Ask for exactly what the edge needs, then fire it. The server enforces every guard again;
 * the form only stops a request that cannot succeed.
 */
export function openEdge(source: DataSource, task: string, title: string, edge: Edge, done: () => void): void {
  const prompts = (edge.prompts ?? []).map(normalize);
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
    if (p.kind === 'confirm') {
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
  const submit = h('button', { class: 'btn primary', type: 'submit' }, verb);
  const form = h('form', {
    onsubmit: async (e: Event) => {
      e.preventDefault();
      if (submit.disabled) return;
      const body: FireBody = { task, verb: edge.verb };
      fill.forEach((f) => f(body));
      submit.disabled = true;
      submit.textContent = 'Working…';
      error.textContent = '';
      try {
        await source.fire(body);
        toast(`${task}: ${words(edge.verb)}, now in ${words(edge.to)}`);
        box.close();
        done();
      } catch (err) {
        error.textContent = (err as Error).message;
        submit.textContent = verb;
        refresh();
      }
    },
  }, h('p', { class: 'modal-lead' }, title), h('p', { class: 'muted' }, `Moves ${task} to ${words(edge.to)}.`), ...fields, error,
  h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel'), submit));
  const box = dialog(verb, [form]);
  refresh();
  form.querySelector<HTMLElement>('input, textarea')?.focus();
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
