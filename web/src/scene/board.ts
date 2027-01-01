import * as THREE from 'three';
import { allTasks, bandTasks, byPriority, kindLabel, type Wing, type WingKind } from '../model/company';
import { clock, duration, hash, parseTs, roleName, sentence, wingLabel, words } from '../model/format';
import { canvas, FONT, rng, toTexture } from './textures';
import type { TaskItem, ThemeName } from '../types';

const W = 1280;
const H = 512;

export type RunTone = 'good' | 'bad' | 'cap' | 'live';

/** A capped or interrupted run stopped before its end. It is not a failure of the work. */
export const runTone = (status: string): RunTone =>
  (status === 'succeeded' || status === 'ok' ? 'good' : status === 'running' ? 'live' : status === 'failed' ? 'bad' : 'cap');

/** The colors of a run, on the wall display and on the server racks. */
export const runColors = (theme: ThemeName): Record<RunTone, string> => (theme === 'loft'
  ? { good: '#4f9a5b', bad: '#cf4a32', cap: '#d79a2b', live: '#2b8aa3' }
  : { good: '#36d08e', bad: '#ff6257', cap: '#ffb43c', live: '#3fc8f4' });

/** Newest first, with the live runs in front. The server also puts a live run in `recent_runs`, but Demo mode does not. */
export function runHistory(wing: Wing): { id: string; tone: RunTone }[] {
  const { running, recent_runs } = wing.project;
  const live = new Set(running.map((r) => r.run_id));
  return [
    ...running.map((r) => ({ id: `${r.run_id}`, tone: 'live' as const })),
    ...recent_runs.filter((r) => r.id == null || !live.has(r.id)).map((r) => ({ id: `${r.id ?? r.started_at}`, tone: runTone(r.status) })),
  ];
}

// ------------------------------------------------------------------ privacy
const DEPARTMENTS: Record<WingKind, string> = { coding: 'Engineering', marketing: 'Creative', support: 'Support', ops: 'Operations', advisory: 'Strategy', gm: 'Command' };
const CHORES = [
  'Improve the main flow', 'Review the next release', 'Prepare the weekly update', 'Tidy up the backlog',
  'Check the numbers', 'Draft the next version', 'Fix a small issue', 'Plan the next step',
];

/** The real company names in portfolio order while names are hidden, or else null. */
let hidden: string[] | null = null;
/** How to draw each sign again. A sign leaves the list when its texture is disposed. */
const signs = new Set<() => void>();

function sign(texture: THREE.Texture, redraw: () => void): void {
  signs.add(redraw);
  texture.addEventListener('dispose', () => signs.delete(redraw));
}

/**
 * Put neutral text on every sign and display, or put the real text back. It draws on the same canvases,
 * so it makes no new texture. A company that is not in the list still gets a neutral name.
 */
export function setPrivacyMode(on: boolean, companies: string[] = []): void {
  if (!on && !hidden) return;
  hidden = on ? companies : null;
  for (const redraw of [...signs]) redraw();
}

/** `Company A` for the first company of the portfolio. */
export function neutralCompany(name: string, companies: string[]): string {
  const i = companies.indexOf(name);
  return i < 0 ? 'Company' : `Company ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;
}

export const neutralDepartment = (kind: WingKind): string => DEPARTMENTS[kind];

/** The same department with the same numbers and states, but without its names, task titles and task ids. */
function neutralWing(wing: Wing): Wing {
  const p = wing.project;
  const tasks = new Map(allTasks(p).map((t, i) => [t, { ...t, id: `Task ${i + 1}`, title: CHORES[i % CHORES.length] }]));
  const ids = new Map([...tasks].map(([t, neutral]) => [t.id, neutral.id]));
  const swap = (list: TaskItem[]) => list.map((t) => tasks.get(t) ?? { ...t, id: 'Task', title: CHORES[0] });
  return {
    ...wing, name: neutralDepartment(wing.kind), gates: swap(wing.gates),
    project: {
      ...p, name: neutralDepartment(wing.kind),
      tasks_by_status: Object.fromEntries(Object.entries(p.tasks_by_status ?? {}).map(([state, list]) => [state, swap(list)])),
      running: p.running.map((r) => ({ ...r, task_id: r.task_id ? ids.get(r.task_id) ?? 'Task' : r.task_id })),
    },
  };
}

/**
 * The big display on the back wall of a wing. It draws the real board: counts, recent runs and
 * the work in progress. Each department has its own layout.
 */
export class WallBoard {
  readonly texture: THREE.CanvasTexture;
  private g: CanvasRenderingContext2D;
  private signature = '';
  private real: Wing | null = null;

  constructor(private theme: ThemeName, private accent: string) {
    const [c, g] = canvas(W, H);
    this.g = g;
    this.texture = toTexture(c);
    sign(this.texture, () => { if (this.real) this.draw(this.real); });
  }

  draw(real: Wing, force = false): void {
    this.real = real;
    const wing = hidden ? neutralWing(real) : real;
    const p = wing.project;
    const title = hidden ? p.name : wingLabel(p.name, wing.company);
    const queued = bandTasks(p, 'QUEUED');
    const archive = wing.kind === 'marketing' ? bandTasks(p, 'ARCHIVE') : [];
    const runs = p.recent_runs.slice(0, 40);
    // Everything that the layouts below draw, and nothing else.
    const brief = (list: TaskItem[]) => [list.length, list.slice(0, 5 + p.running.length).map((t) => [t.id, t.title, t.status])];
    const sig = JSON.stringify([
      title, brief(wing.gates), brief(queued), brief(archive), p.running.map((r) => [r.agent, r.task_id]), runs.map((r) => [r.id, r.status, r.dur_min, r.started_at]),
    ]);
    if (sig === this.signature && !force) return;
    this.signature = sig;
    const { g } = this;
    const loft = this.theme === 'loft';
    const ink = loft ? '#33291f' : '#e9f2ff';
    const soft = loft ? 'rgba(51,41,31,.62)' : 'rgba(200,220,245,.66)';
    const panel = loft ? 'rgba(120,90,50,.09)' : 'rgba(130,170,220,.1)';
    g.clearRect(0, 0, W, H);
    g.fillStyle = loft ? '#fdf8ee' : '#07111d';
    g.fillRect(0, 0, W, H);
    g.textBaseline = 'alphabetic';

    const text = (s: string, x: number, y: number, size: number, weight = 500, color = ink, max = 9999) => {
      g.font = `${weight} ${size}px ${FONT}`;
      g.fillStyle = color;
      let t = s;
      while (t.length > 2 && g.measureText(t).width > max) t = `${t.slice(0, -2).trimEnd()}…`;
      g.fillText(t, x, y);
      return g.measureText(t).width;
    };
    const card = (x: number, y: number, w: number, h: number, fill: string, r = 14) => {
      g.fillStyle = fill;
      g.beginPath();
      g.roundRect(x, y, w, h, r);
      g.fill();
    };

    text(title, 44, 78, 46, 680);
    g.fillStyle = this.accent;
    g.fillRect(44, 100, 84, 6);

    const counts: [string, number, string][] = [
      ['Running', p.running.length, loft ? '#2f8a4c' : '#45e0a0'],
      ['Queued', queued.length, soft],
      ['Needs you', wing.gates.length, wing.gates.length ? (loft ? '#d07a00' : '#ffb43c') : soft],
    ];
    counts.forEach(([label, n, color], i) => {
      const x = 700 + i * 190;
      text(String(n), x, 84, 62, 680, n ? color : soft);
      text(label, x, 116, 22, 500, soft);
    });

    const hues = runColors(this.theme);
    const { good, cap } = hues;
    const color = (s: string) => hues[runTone(s)];

    if (wing.kind === 'marketing') {
      const papers = loft ? ['#cf5f3c', '#f0c987', '#5b7fae', '#8ba884', '#e7a48c'] : ['#ff6f91', '#7a5cff', '#ffb765', '#2fb7c9', '#4d5f86'];
      const items = [...wing.gates, ...queued, ...archive].slice(0, 5);
      items.forEach((t, i) => {
        const x = 44 + i * 242;
        const r = rng(t.id.length * 17 + i * 91);
        card(x, 150, 222, 208, papers[i % papers.length]);
        g.save();
        g.beginPath(); g.roundRect(x, 150, 222, 208, 14); g.clip();
        g.fillStyle = 'rgba(255,255,255,.28)';
        g.beginPath(); g.arc(x + 60 + r() * 110, 230 + r() * 50, 46 + r() * 34, 0, 7); g.fill();
        g.fillStyle = 'rgba(20,14,40,.2)';
        g.beginPath(); g.moveTo(x, 358); g.lineTo(x + 100 + r() * 60, 270); g.lineTo(x + 222, 358); g.fill();
        g.restore();
        text(t.title, x, 394, 24, 600, ink, 220);
        text(sentence(t.status), x, 424, 20, 500, soft, 220);
      });
      if (!items.length) text('The wall is empty. Add a task to begin.', 44, 260, 32, 500, soft);
    } else if (wing.kind === 'ops') {
      const ended = runs.filter((r) => runTone(r.status) !== 'live');
      const right = (s: string, x: number, y: number, size: number, weight = 500, c = ink) => {
        g.textAlign = 'right';
        text(s, x, y, size, weight, c);
        g.textAlign = 'left';
      };
      const chart = (i: number, title: string, value: string) => {
        const x = 44 + i * 402;
        card(x, 150, 382, 196, panel);
        text(title, x + 20, 186, 24, 600, soft);
        right(value, x + 362, 187, 28, 680);
        return x + 20;
      };
      const inner = 342;
      const foot = 332;

      // How long each run took, oldest first.
      const timed = ended.filter((r) => r.dur_min != null).slice(0, 18).reverse();
      const mins = timed.map((r) => r.dur_min!).sort((a, b) => a - b);
      const span = (m: number) => (m < 1 ? '<1m' : duration(m * 60));
      let x = chart(0, 'Run duration', mins.length ? `${span(median(mins))} median` : 'n/a');
      const longest = Math.max(1, ...mins);
      const step = inner / Math.max(8, timed.length);
      timed.forEach((r, k) => {
        const h = Math.max(4, (r.dur_min! / longest) * 98);
        card(x + k * step, 304 - h, step - 6, h, color(r.status), 4);
      });
      if (mins.length) {
        text('Oldest to newest', x, foot, 20, 500, soft);
        right(`${span(mins[mins.length - 1])} longest`, x + inner, foot, 20, 500, soft);
      } else text('No finished runs yet', x, 262, 24, 500, soft);

      // How the same runs ended.
      const tally = (tone: RunTone) => ended.filter((r) => runTone(r.status) === tone).length;
      x = chart(1, 'Outcomes', ended.length ? `${Math.round((tally('good') / ended.length) * 100)}% succeeded` : 'n/a');
      ([['Succeeded', 'good'], ['Failed', 'bad'], ['Stopped', 'cap']] as const).forEach(([label, tone], k) => {
        const y = 212 + k * 42;
        const n = tally(tone);
        text(label, x, y + 23, 22, 500, n ? ink : soft);
        card(x + 122, y + 4, 176, 24, panel, 6);
        if (n) card(x + 122, y + 4, Math.max(10, (176 * n) / ended.length), 24, hues[tone], 6);
        right(String(n), x + inner, y + 24, 24, 680, n ? ink : soft);
      });

      // When the runs started. The axis ends at the newest run, so the picture changes only with the data.
      const starts = runs.map((r) => parseTs(r.started_at)).filter((t): t is number => t !== null).sort((a, b) => a - b);
      const [from, to] = [starts[0] ?? 0, starts[starts.length - 1] ?? 0];
      x = chart(2, 'Throughput', !starts.length ? 'n/a' : `${starts.length} ${starts.length === 1 ? 'run' : 'runs'}${to > from ? ` in ${duration((to - from) / 1000)}` : ''}`);
      const slots = new Array<number>(10).fill(0);
      for (const t of starts) slots[to > from ? Math.min(9, Math.floor(((t - from) / (to - from)) * 10)) : 9]++;
      const peak = Math.max(...slots);
      slots.forEach((n, k) => {
        const h = n ? (n / peak) * 80 : 3;
        card(x + k * 34.2, 304 - h, 28, h, n ? this.accent : soft, Math.min(4, h / 2));
        if (n) {
          g.textAlign = 'center';
          text(String(n), x + k * 34.2 + 14, 298 - h, 18, 600, soft);
          g.textAlign = 'left';
        }
      });
      if (starts.length) {
        text(moment(from, to - from), x, foot, 20, 500, soft);
        right(moment(to, to - from), x + inner, foot, 20, 500, soft);
      }
      runStrip(runs, 384);
    } else if (wing.kind === 'support') {
      const items = [...wing.gates, ...queued].slice(0, 4);
      items.forEach((t, i) => {
        const y = 142 + i * 66;
        card(44, y, 1192, 56, panel, 12);
        g.fillStyle = wing.gates.includes(t) ? cap : this.accent;
        g.beginPath(); g.arc(74, y + 28, 9, 0, 7); g.fill();
        text(t.title, 102, y + 37, 27, 540, ink, 800);
        text(sentence(t.status), 960, y + 37, 23, 500, soft, 260);
      });
      if (!items.length) text('The queue is clear.', 44, 240, 34, 500, soft);
      runStrip(runs, 432);
    } else {
      // Engineering and strategy: who is on what, then the run history as a CI strip.
      const rows = [
        ...p.running.map((r) => ({ a: roleName(r.agent), b: r.task_id ?? 'working', live: true })),
        ...queued.filter((t) => !p.running.some((r) => r.task_id === t.id)).map((t) => ({ a: words(t.status), b: t.title, live: false })),
      ].slice(0, 4);
      rows.forEach((row, i) => {
        const y = 142 + i * 58;
        card(44, y, 1192, 48, panel, 10);
        g.fillStyle = row.live ? good : soft;
        g.beginPath(); g.arc(72, y + 24, row.live ? 9 : 6, 0, 7); g.fill();
        text(sentence(row.a), 100, y + 33, 25, 620, ink, 220);
        text(row.b, 340, y + 33, 25, 480, row.live ? ink : soft, 870);
      });
      if (!rows.length) text('Nothing in the queue.', 44, 240, 34, 500, soft);
      runStrip(runs, 400);
    }
    this.texture.needsUpdate = true;

    function runStrip(list: typeof runs, y: number) {
      text('Recent runs', 44, y + 26, 22, 500, soft);
      list.slice(0, 18).forEach((run, i) => card(190 + i * 58, y, 46, 36, color(run.status), 8));
      if (!list.length) text('none yet', 190, y + 26, 22, 500, soft);
    }
  }
}

/** The middle value of a sorted list. */
const median = (sorted: number[]) => (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;

/** The local time, or the date when the axis is longer than a day. */
const moment = (t: number, span: number) =>
  (span < 86_400_000 ? clock(new Date(t).toISOString(), false) : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }));

const NOTES_W = 1024;
const NOTES_H = 746;

interface NoteColumn {
  title: string;
  tone: 'gate' | 'live' | 'queue' | 'wait';
  tasks: TaskItem[];
}

/** The open tasks of a department, by what they wait for. */
function openTasks(wing: Wing): NoteColumn[] {
  const p = wing.project;
  const busy = new Set(p.running.map((r) => r.task_id).filter(Boolean));
  const bands = Object.keys(p.bands ?? {}).filter((b) => b !== 'ARCHIVE');
  const out: Record<NoteColumn['tone'], TaskItem[]> = { gate: [], live: [], queue: [], wait: [] };
  for (const band of bands) for (const t of bandTasks(p, band)) {
    // A blocked task stays in the QUEUED band, but no agent can start it.
    out[busy.has(t.id) ? 'live' : band === 'NEEDS YOU' ? 'gate' : band === 'QUEUED' && !t.blocked ? 'queue' : 'wait'].push(t);
  }
  return ([['Needs you', 'gate'], ['Running', 'live'], ['Queued', 'queue'], ['Waiting', 'wait']] as const)
    .map(([title, tone]) => ({ title, tone, tasks: out[tone].sort(byPriority) }));
}

/** The sprint whiteboard of an engineering department: one note per open task. */
export class NoteBoard {
  readonly texture: THREE.CanvasTexture;
  private g: CanvasRenderingContext2D;
  private signature = '';
  private real: Wing | null = null;

  constructor(private theme: ThemeName) {
    const [c, g] = canvas(NOTES_W, NOTES_H);
    this.g = g;
    this.texture = toTexture(c);
    sign(this.texture, () => { if (this.real) this.draw(this.real); });
  }

  draw(real: Wing, force = false): void {
    this.real = real;
    const rows = 4;
    const columns = openTasks(hidden ? neutralWing(real) : real);
    const sig = JSON.stringify(columns.map((c) => [c.tasks.length, c.tasks.slice(0, rows).map((t) => [t.id, t.title])]));
    if (sig === this.signature && !force) return;
    this.signature = sig;
    const { g } = this;
    const loft = this.theme === 'loft';
    const paper = loft
      ? { gate: '#f7c24a', live: '#9fd0a2', queue: '#9dbcec', wait: '#dfd8ca' }
      : { gate: '#ffb43c', live: '#38dca0', queue: '#35c2f5', wait: '#75849c' };
    const ink = loft ? '#33291f' : '#e9f2ff';
    const soft = loft ? 'rgba(51,41,31,.6)' : 'rgba(200,220,245,.62)';
    g.fillStyle = loft ? '#fffdf8' : '#0a131f';
    g.fillRect(0, 0, NOTES_W, NOTES_H);
    g.textBaseline = 'alphabetic';
    const pitch = 246;
    const w = 230;
    const h = 134;
    columns.forEach(({ title, tone, tasks }, i) => {
      const x = 24 + i * pitch;
      g.font = `660 28px ${FONT}`;
      g.fillStyle = tasks.length ? ink : soft;
      g.fillText(title, x, 52);
      g.textAlign = 'right';
      g.fillText(String(tasks.length), x + w, 52);
      g.textAlign = 'left';
      g.fillStyle = paper[tone];
      g.fillRect(x, 66, w, 5);
      tasks.slice(0, rows).forEach((t, k) => {
        g.save();
        g.translate(x + w / 2, 90 + k * 150 + h / 2);
        // Paper notes hang a little askew. The angle comes from the task, so a note does not move.
        if (loft) g.rotate((rng(hash(t.id))() - 0.5) * 0.05);
        g.beginPath();
        g.roundRect(-w / 2, -h / 2, w, h, loft ? 3 : 10);
        g.globalAlpha = loft ? 1 : 0.2;
        g.fillStyle = paper[tone];
        g.fill();
        g.globalAlpha = 1;
        if (!loft) g.fillRect(-w / 2, -h / 2 + 10, 5, h - 20);
        g.font = `560 25px ${FONT}`;
        g.fillStyle = ink;
        wrapText(g, t.title, w - 32, 4).forEach((line, n) => g.fillText(line, -w / 2 + 18, -h / 2 + 33 + n * 28));
        g.restore();
      });
      if (tasks.length > rows) {
        g.font = `560 24px ${FONT}`;
        g.fillStyle = soft;
        g.fillText(`${tasks.length - rows} more`, x, 720);
      }
    });
    this.texture.needsUpdate = true;
  }
}

/** Break a text into at most `max` lines. The last line gets an ellipsis when the text is longer. */
function wrapText(g: CanvasRenderingContext2D, s: string, width: number, max: number): string[] {
  const fits = (t: string) => g.measureText(t).width <= width;
  const cut = (t: string) => {
    let out = t;
    while (out.length > 1 && !fits(`${out}…`)) out = out.slice(0, -1).trimEnd();
    return `${out}…`;
  };
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && !fits(next)) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, max).map((l) => (fits(l) ? l : cut(l)));
  if (lines.length > max) shown[max - 1] = cut(lines[max - 1]);
  return shown;
}

/** A sign of 1024 by 128. It draws itself again when the names are hidden or come back. */
function engrave(draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 128);
  const texture = toTexture(c);
  const redraw = () => {
    g.clearRect(0, 0, 1024, 128);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowBlur = 0;
    draw(g);
    texture.needsUpdate = true;
  };
  redraw();
  sign(texture, redraw);
  return texture;
}

/** Department name, engraved along the front arc of the platform. `sub` is the label of its kind. */
export function nameplate(name: string, sub: string, theme: ThemeName, accent: string): THREE.CanvasTexture {
  const loft = theme === 'loft';
  const kind = (Object.keys(kindLabel) as WingKind[]).find((k) => kindLabel[k] === sub);
  return engrave((g) => {
    const shown = hidden ? (kind ? neutralDepartment(kind) : 'Department') : name;
    let size = 74;
    g.font = `720 ${size}px ${FONT}`;
    try { (g as any).fontStretch = 'expanded'; } catch { /* Safari has no canvas fontStretch */ }
    while (g.measureText(shown).width > 900 && size > 30) g.font = `720 ${(size -= 4)}px ${FONT}`;
    if (!loft) { g.shadowColor = accent; g.shadowBlur = 16; }
    g.fillStyle = loft ? accent : '#f2f8ff';
    g.fillText(shown, 512, 46);
    g.shadowBlur = 0;
    g.font = `540 28px ${FONT}`;
    g.fillStyle = loft ? 'rgba(70,52,34,.8)' : 'rgba(190,212,240,.8)';
    g.fillText(sub, 512, 104);
  });
}

/** Company name for the rim of a deck. Lit letters in one theme, inlaid ones in the other. */
export function companyPlate(name: string, theme: ThemeName, accent: string): THREE.CanvasTexture {
  const loft = theme === 'loft';
  return engrave((g) => {
    const shown = hidden ? neutralCompany(name, hidden) : name;
    let size = 104;
    g.font = `800 ${size}px ${FONT}`;
    try { (g as any).fontStretch = 'expanded'; } catch { /* Safari has no canvas fontStretch */ }
    while (g.measureText(shown).width > 860 && size > 34) g.font = `800 ${(size -= 4)}px ${FONT}`;
    const w = g.measureText(shown).width;
    if (!loft) { g.shadowColor = accent; g.shadowBlur = 22; }
    g.fillStyle = loft ? accent : '#f4faff';
    g.fillText(shown, 512, 68);
    // A rule on both sides, like the edge of an engraved sign.
    g.fillStyle = accent;
    for (const s of [-1, 1]) g.fillRect(s < 0 ? 512 - w / 2 - 96 : 512 + w / 2 + 36, 62, 60, 9);
  });
}
