import type { GateStat, MachineResponse, Series, SeriesRun } from '../types';
import { compact, duration, parseTs, roleName, sentence, words } from '../model/format';
import { h, s } from './dom';
import { runTone } from './inspector';

let tip: HTMLElement | null = null;
/** One shared tooltip for every mark. */
function hover(el: Element, content: () => (Node | string)[]): void {
  const show = (x: number, y: number) => {
    const host = el.closest('dialog') ?? document.body;
    tip ??= h('div', { class: 'chart-tip', role: 'tooltip' });
    if (tip.parentElement !== host) host.append(tip);
    tip.replaceChildren(...content());
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(innerWidth - w - 12, Math.max(12, x - w / 2))}px`;
    tip.style.top = `${Math.max(8, y - tip.offsetHeight - 14)}px`;
  };
  const hide = () => { if (tip) tip.hidden = true; };
  el.addEventListener('pointermove', (e) => show((e as PointerEvent).clientX, (e as PointerEvent).clientY));
  el.addEventListener('pointerleave', hide);
  el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); show(r.left + r.width / 2, r.top); });
  el.addEventListener('blur', hide);
}

const niceMax = (v: number) => {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((k) => k * p >= v)! * p;
};
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function legend(items: [string, string][]): HTMLElement {
  return h('div', { class: 'legend' }, ...items.map(([label, cls]) => h('span', {}, h('i', { class: cls }), label)));
}

/** Prompt tokens per day, stacked by role. Trims empty leading days so bars fill the plot cleanly. */
export function tokensChart(d: Series): HTMLElement {
  const W = 640;
  const H = 214;
  const left = 44;
  const bottom = 24;
  const roles = Object.keys(d.spend_by_role).sort((a, b) => Number(a === 'other') - Number(b === 'other'));
  const fullTotals = d.days.map((_, i) => roles.reduce((n, r) => n + (d.spend_by_role[r][i] ?? 0), 0));
  const firstNonZero = fullTotals.findIndex((v) => v > 0);
  if (firstNonZero === -1) return h('p', { class: 'empty' }, 'No tokens in this period.');
  // Start directly at the first active day (keep >= 4 days so bars stay well-proportioned with no empty left void).
  const startIdx = Math.max(0, Math.min(firstNonZero, d.days.length - 4));
  const days = d.days.slice(startIdx);
  const totals = fullTotals.slice(startIdx);
  const max = niceMax(Math.max(...totals));
  const y = (v: number) => (H - bottom) - (v / max) * (H - bottom - 12);
  const slot = (W - left) / days.length;
  const bw = Math.min(54, slot * 0.56);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Daily tokens by role' });
  for (const k of [0, 0.5, 1]) {
    svg.append(s('line', { x1: left, x2: W, y1: y(max * k), y2: y(max * k), class: 'grid' }), s('text', { x: left - 8, y: y(max * k) + 4, class: 'axis end' }, k ? compact(max * k) : '0'));
  }
  const step = days.length <= 8 ? 1 : Math.ceil(days.length / 7);
  days.forEach((day, i) => {
    const orig = startIdx + i;
    const x = left + slot * i + (slot - bw) / 2;
    let base = H - bottom;
    const parts = roles.map((r, k) => ({ r, k, v: d.spend_by_role[r][orig] ?? 0 })).filter((p) => p.v > 0);
    const g = s('g', { class: 'col', tabindex: 0, role: 'img', 'aria-label': `${dayLabel(day)}: ${compact(totals[i])} tokens` });
    parts.forEach((p, j) => {
      const full = (p.v / max) * (H - bottom - 12);
      const last = j === parts.length - 1;
      const hgt = Math.max(1, full - (last ? 0 : 2));
      const r = last ? Math.min(4, hgt, bw / 2) : 0;
      const top = base - full + (last ? 0 : 2);
      g.append(s('path', { d: `M${x} ${top + hgt}V${top + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${top + hgt}z`, class: `s${p.k + 1}` }));
      base -= full;
    });
    g.append(s('rect', { x: left + slot * i, y: 0, width: slot, height: H - bottom, fill: 'transparent' }));
    hover(g, () => [h('b', {}, `${dayLabel(day)}, ${compact(totals[i])}`), ...parts.slice().reverse().map((p) => h('span', {}, h('i', { class: `s${p.k + 1}` }), roleName(p.r), h('em', {}, compact(p.v))))]);
    svg.append(g);
    if (i % step === (days.length - 1) % step) svg.append(s('text', { x: x + bw / 2, y: H - 6, class: 'axis mid' }, dayLabel(day)));
  });
  const table = h('details', { class: 'as-table' }, h('summary', {}, 'Show as a table'), h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Day'), ...roles.map((r) => h('th', {}, roleName(r))), h('th', {}, 'Total'))),
    h('tbody', {}, ...days.map((day, i) => h('tr', {}, h('td', {}, dayLabel(day)), ...roles.map((r) => h('td', {}, compact(d.spend_by_role[r][startIdx + i] ?? 0))), h('td', {}, compact(totals[i])))).reverse())));
  return h('div', {}, legend(roles.map((r, i) => [roleName(r), `s${i + 1}`])), svg, table);
}

/** Pick the tightest clean default window (1h, 3h, or 24h) focused on where the bulk of recent activity is. */
export function defaultTimelineWindow(runs: SeriesRun[]): 1 | 3 | 24 {
  if (!runs.length) return 24;
  const now = Date.now();
  const times = runs.map((r) => parseTs(r.ended_at) ?? parseTs(r.started_at) ?? now);
  const in1h = times.filter((t) => now - t <= 3_600_000).length;
  if (in1h > 0 && in1h / times.length >= 0.6) return 1;
  const in3h = times.filter((t) => now - t <= 10_800_000).length;
  if (in3h > 0 && in3h / times.length >= 0.6) return 3;
  return 24;
}

/** Every run in the selected window, one lane per role, in a fixed-height scrollable grid with a pinned axis. */
export function timeline(
  runs: SeriesRun[],
  winHours: 1 | 3 | 24 = defaultTimelineWindow(runs),
  onLane?: (project: string, agent: string) => void,
): HTMLElement {
  if (!runs.length) return h('p', { class: 'empty' }, 'No runs in the last 24 hours.');
  const now = Date.now();
  const spanMs = winHours * 3_600_000;
  const from = now - spanMs;
  const visible = runs.filter((r) => (parseTs(r.ended_at) ?? parseTs(r.started_at) ?? now) >= from);
  const activeRuns = visible.length ? visible : runs;
  const lanes = [...new Set(activeRuns.map((r) => `${r.project}/${r.agent}`))].sort();
  const pct = (t: number) => ((Math.min(now, Math.max(from, t)) - from) / spanMs) * 100;
  const fmtTick = (t: number) => new Date(t).toLocaleTimeString('en-US', winHours <= 3 ? { hour: 'numeric', minute: '2-digit' } : { hour: 'numeric' });

  const byLane = new Map<string, SeriesRun[]>();
  for (const r of activeRuns) {
    const k = `${r.project}/${r.agent}`;
    (byLane.get(k) ?? (byLane.set(k, []), byLane.get(k)!)).push(r);
  }

  const rows = lanes.map((lane) => {
    const [project, role] = lane.split('/');
    const laneRuns = byLane.get(lane) ?? [];
    const track = h('div', { class: 'tl-track' },
      ...([0, 25, 50, 75, 100]).map((p) => h('i', { class: 'tl-grid', style: { left: `${p}%` } })),
      ...laneRuns.map((r) => {
        const a = parseTs(r.started_at) ?? from;
        const b = parseTs(r.ended_at) ?? now;
        const leftPct = Math.min(99.2, pct(a));
        const widthPct = Math.max(0.55, Math.min(100 - leftPct, pct(b) - leftPct));
        const tone = runTone(r.status);
        const bar = h('span', {
          class: `tl-bar run-${tone}`,
          tabindex: 0,
          role: 'img',
          'aria-label': `${roleName(role)}, ${project}, ${words(r.status)}, ${duration((b - a) / 1000)}`,
          style: { left: `${leftPct}%`, width: `${widthPct}%` },
        });
        hover(bar, () => [
          h('b', {}, `${roleName(role)}, ${project}`),
          h('span', {}, h('i', { class: `run-${tone}` }), sentence(r.status), h('em', {}, duration((b - a) / 1000))),
          r.input_tokens != null ? h('span', {}, 'Tokens', h('em', {}, compact(r.input_tokens))) : '',
        ]);
        return bar;
      }),
    );
    const label = onLane
      ? h('button', { class: 'tl-label', type: 'button', title: `${roleName(role)} · ${project}`, onclick: () => onLane(project, role) },
        h('b', {}, roleName(role)), h('span', {}, project))
      : h('div', { class: 'tl-label', title: `${roleName(role)} · ${project}` },
        h('b', {}, roleName(role)), h('span', {}, project));
    return h('div', { class: 'tl-row' }, label, track);
  });

  const ticks = Array.from({ length: 5 }, (_, k) => {
    const t = from + (k * spanMs) / 4;
    const align = k === 0 ? 'start' : k === 4 ? 'end' : 'mid';
    return h('span', { class: `tl-tick ${align}`, style: { left: `${k * 25}%` } }, k === 4 ? 'now' : fmtTick(t));
  });

  const leg = legend([['Succeeded', 'run-good'], ['Failed', 'run-bad'], ['Capped', 'run-warn'], ['Running', 'run-live']]);
  leg.append(h('span', { class: 'tl-count' }, `${lanes.length} ${lanes.length === 1 ? 'agent' : 'agents'} · ${activeRuns.length} ${activeRuns.length === 1 ? 'run' : 'runs'}`));

  return h('div', { class: 'tl' },
    leg,
    h('div', { class: 'tl-lanes', role: 'region', 'aria-label': `Runs in the last ${winHours} hours` }, ...rows),
    h('div', { class: 'tl-axis' }, h('div', { class: 'tl-axis-pad' }), h('div', { class: 'tl-axis-ticks' }, ...ticks)),
  );
}

export function gatesTable(gates: GateStat[]): HTMLElement {
  if (!gates.length) return h('p', { class: 'empty' }, 'No founder decisions in the last 30 days.');
  return h('div', { class: 'gates-scroll' }, h('table', { class: 'gates' },
    h('thead', {}, h('tr', {}, ...['Gate', 'Approved', 'Count', 'Wait', ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, ...[...gates].sort((a, b) => b.n - a.n).map((g) => h('tr', {},
      h('td', {}, h('b', {}, sentence(g.state)), h('small', {}, g.project)),
      h('td', { class: 'gate-pct' }, h('span', { class: 'meter' }, h('i', { style: { width: `${g.pct}%` } })), `${g.pct}%`),
      h('td', { class: 'num' }, g.n), h('td', { class: 'num' }, duration(g.wait_median_s)),
      h('td', {}, g.candidate && h('span', { class: 'chip good', title: 'At least 10 decisions, and at least 90% approved unchanged' }, 'Yolo')))))));
}

/** The state machine of one project, in layers from its entry states. */
export function machineDiagram(m: MachineResponse, onState: (state: string) => void): HTMLElement {
  const states = Object.keys(m.states);
  const edges = m.edges.filter((e) => m.states[e.from] && m.states[e.to] && e.from !== e.to);
  const depth = new Map<string, number>();
  let front = states.filter((st) => m.states[st].initial);
  if (!front.length) front = states.slice(0, 1);
  const terminal = (st: string) => !!m.states[st].terminal;
  for (let d = 0; front.length; d++) {
    const next: string[] = [];
    for (const st of front) if (!depth.has(st)) {
      depth.set(st, d);
      next.push(...edges.filter((e) => e.from === st && !depth.has(e.to)).map((e) => e.to));
    }
    front = next;
  }
  states.forEach((st) => { if (!depth.has(st)) depth.set(st, 1); });
  const lastCol = Math.max(...states.filter((x) => !terminal(x)).map((x) => depth.get(x)!)) + 1;
  states.filter(terminal).forEach((st) => depth.set(st, lastCol));
  const cols: string[][] = [];
  for (const st of states) (cols[depth.get(st)!] ??= []).push(st);
  const layers = cols.filter(Boolean);
  // Two sweeps that pull each state toward the average row of its neighbours.
  const row = new Map<string, number>();
  layers.forEach((c) => c.forEach((st, i) => row.set(st, i - (c.length - 1) / 2)));
  for (let k = 0; k < 4; k++) for (const c of layers) {
    const want = (st: string) => { const n = edges.filter((e) => e.from === st || e.to === st).map((e) => row.get(e.from === st ? e.to : e.from)!); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : row.get(st)!; };
    c.sort((a, b) => want(a) - want(b)).forEach((st, i) => row.set(st, i - (c.length - 1) / 2));
  }
  const BW = 124;
  const BH = 38;
  const GX = 62;
  const GY = 22;
  const tall = Math.max(...layers.map((c) => c.length));
  const W = layers.length * (BW + GX) - GX + 8;
  const H = tall * (BH + GY) + 44;
  const at = (st: string) => { const c = layers.findIndex((l) => l.includes(st)); return { x: 4 + c * (BW + GX), y: H / 2 - 12 + row.get(st)! * (BH + GY) - BH / 2, c }; };
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart machine', role: 'group', 'aria-label': `State machine of ${m.name}`, style: { 'min-width': `${W * 0.86}px` } });
  svg.append(s('defs', {}, ...['agent', 'founder', 'system'].map((k) => s('marker', { id: `arrow-${k}`, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0.6 7.4 4 0 7.4z', class: `head-${k}` })))));
  const wires: { el: SVGElement; from: string; to: string }[] = [];
  const info = h('p', { class: 'machine-info muted' }, 'Point at a state to see its steps. Select it to see its tasks.');
  for (const e of edges) {
    const a = at(e.from);
    const b = at(e.to);
    const who = e.by === 'founder' ? 'founder' : e.by === 'system' ? 'system' : 'agent';
    let d: string;
    if (b.c > a.c) {
      const x1 = a.x + BW; const y1 = a.y + BH / 2; const x2 = b.x - 1; const y2 = b.y + BH / 2;
      const k = Math.max(26, (x2 - x1) * 0.45);
      d = `M${x1} ${y1}C${x1 + k} ${y1} ${x2 - k} ${y2} ${x2} ${y2}`;
    } else if (b.c === a.c) {
      const down = b.y > a.y;
      const x = a.x + BW / 2 + (down ? 14 : -14);
      d = `M${x} ${down ? a.y + BH : a.y}C${x + (down ? 20 : -20)} ${(a.y + b.y) / 2 + BH / 2} ${x + (down ? 20 : -20)} ${(a.y + b.y) / 2 + BH / 2} ${x} ${down ? b.y - 1 : b.y + BH + 1}`;
    } else {
      const x1 = a.x + BW / 2; const x2 = b.x + BW / 2;
      const low = Math.max(a.y, b.y) + BH + 14 + (a.c - b.c) * 5;
      d = `M${x1} ${a.y + BH}C${x1} ${low + 10} ${x2} ${low + 10} ${x2} ${b.y + BH + 1}`;
    }
    const el = s('path', { d, class: `wire ${who}`, 'marker-end': `url(#arrow-${who})` });
    wires.push({ el, from: e.from, to: e.to });
    svg.append(el);
  }
  for (const st of states) {
    const p = at(st);
    const n = m.counts?.[st] ?? 0;
    const gate = m.bands?.['NEEDS YOU']?.includes(st);
    const g = s('g', { class: `node ${gate ? 'gate' : ''} ${terminal(st) ? 'terminal' : ''} ${n ? 'has' : ''}`, tabindex: 0, role: 'button', 'aria-label': `${words(st)}, ${n} tasks`, transform: `translate(${p.x} ${p.y})` },
      s('rect', { width: BW, height: BH, rx: terminal(st) ? 19 : 9 }), s('text', { x: 12, y: 24 }, sentence(st)), n > 0 && s('text', { x: BW - 11, y: 24, class: 'n' }, n));
    const on = () => {
      svg.classList.add('focus');
      wires.forEach((w) => w.el.classList.toggle('on', w.from === st || w.to === st));
      const outs = edges.filter((e) => e.from === st);
      info.replaceChildren(h('b', {}, sentence(st)), outs.length ? ` leads to ${outs.map((e) => `${words(e.to)} (${roleName(e.by)}: ${words(e.verb)})`).join(', ')}.` : ' is an end state.');
    };
    const off = () => { svg.classList.remove('focus'); wires.forEach((w) => w.el.classList.remove('on')); };
    g.addEventListener('pointerenter', on);
    g.addEventListener('pointerleave', off);
    g.addEventListener('focus', on);
    g.addEventListener('blur', off);
    g.addEventListener('click', () => onState(st));
    g.addEventListener('keydown', (e) => { if (['Enter', ' '].includes((e as KeyboardEvent).key)) { e.preventDefault(); onState(st); } });
    svg.append(g);
  }
  return h('div', {}, legend([['Agent step', 'wire-agent'], ['Your decision', 'wire-founder'], ['System step', 'wire-system']]), h('div', { class: 'machine-scroll' }, svg), info);
}
