import * as THREE from 'three';
import { bandTasks, type Wing } from '../model/company';
import { roleName, sentence, words } from '../model/format';
import { canvas, FONT, rng, toTexture } from './textures';
import type { ThemeName } from '../types';

const W = 1280;
const H = 512;

/**
 * The big display on the back wall of a wing. It draws the real board: counts, recent runs and
 * the work in progress. Each department has its own layout.
 */
export class WallBoard {
  readonly texture: THREE.CanvasTexture;
  private g: CanvasRenderingContext2D;
  private signature = '';

  constructor(private theme: ThemeName, private accent: string) {
    const [c, g] = canvas(W, H);
    this.g = g;
    this.texture = toTexture(c);
  }

  draw(wing: Wing, force = false): void {
    const p = wing.project;
    const sig = JSON.stringify([
      Object.entries(p.tasks_by_status).map(([s, t]) => [s, t.length]), p.recent_runs.map((r) => [r.id, r.status]), p.running.map((r) => [r.agent, r.task_id]),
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

    text(sentence(p.name.replace(/-/g, ' ')), 44, 78, 46, 680);
    g.fillStyle = this.accent;
    g.fillRect(44, 100, 84, 6);

    const queued = bandTasks(p, 'QUEUED');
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

    const runs = p.recent_runs.slice(0, 40);
    const good = loft ? '#4f9a5b' : '#36d08e';
    const bad = loft ? '#cf4a32' : '#ff6257';
    const cap = loft ? '#d79a2b' : '#ffb43c';
    const color = (s: string) => (s === 'succeeded' || s === 'ok' ? good : s === 'capped' ? cap : s === 'running' ? this.accent : bad);

    if (wing.kind === 'marketing') {
      const hues = loft ? ['#cf5f3c', '#f0c987', '#5b7fae', '#8ba884', '#e7a48c'] : ['#ff6f91', '#7a5cff', '#ffb765', '#2fb7c9', '#4d5f86'];
      const items = [...wing.gates, ...queued, ...bandTasks(p, 'ARCHIVE')].slice(0, 5);
      items.forEach((t, i) => {
        const x = 44 + i * 242;
        const r = rng(t.id.length * 17 + i * 91);
        card(x, 150, 222, 208, hues[i % hues.length]);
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
      const r = rng(p.name.length * 7);
      ['Latency p95', 'Error rate', 'Throughput'].forEach((_, i) => {
        const x = 44 + i * 402;
        card(x, 150, 382, 196, panel);
        g.strokeStyle = [this.accent, good, cap][i];
        g.lineWidth = 6;
        g.lineJoin = 'round';
        g.beginPath();
        for (let k = 0; k <= 22; k++) {
          const y = 270 + Math.sin(k * 0.55 + i * 2) * 26 - r() * 34;
          if (k) g.lineTo(x + 22 + k * 15.4, y); else g.moveTo(x + 22, y);
        }
        g.stroke();
      });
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

/** Department name, engraved along the front arc of the platform. */
export function nameplate(name: string, sub: string, theme: ThemeName, accent: string): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 128);
  const loft = theme === 'loft';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 74;
  g.font = `720 ${size}px ${FONT}`;
  try { (g as any).fontStretch = 'expanded'; } catch { /* Safari has no canvas fontStretch */ }
  while (g.measureText(name).width > 900 && size > 30) g.font = `720 ${(size -= 4)}px ${FONT}`;
  if (!loft) { g.shadowColor = accent; g.shadowBlur = 16; }
  g.fillStyle = loft ? accent : '#f2f8ff';
  g.fillText(name, 512, 46);
  g.shadowBlur = 0;
  g.font = `540 28px ${FONT}`;
  g.fillStyle = loft ? 'rgba(70,52,34,.8)' : 'rgba(190,212,240,.8)';
  g.fillText(sub, 512, 104);
  return toTexture(c);
}

/** Company name for the rim of a deck. Lit letters in one theme, inlaid ones in the other. */
export function companyPlate(name: string, theme: ThemeName, accent: string): THREE.CanvasTexture {
  const [c, g] = canvas(1024, 128);
  const loft = theme === 'loft';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 104;
  g.font = `800 ${size}px ${FONT}`;
  try { (g as any).fontStretch = 'expanded'; } catch { /* Safari has no canvas fontStretch */ }
  while (g.measureText(name).width > 860 && size > 34) g.font = `800 ${(size -= 4)}px ${FONT}`;
  const w = g.measureText(name).width;
  if (!loft) { g.shadowColor = accent; g.shadowBlur = 22; }
  g.fillStyle = loft ? accent : '#f4faff';
  g.fillText(name, 512, 68);
  // A rule on both sides, like the edge of an engraved sign.
  g.fillStyle = accent;
  for (const s of [-1, 1]) g.fillRect(s < 0 ? 512 - w / 2 - 96 : 512 + w / 2 + 36, 62, 60, 9);
  return toTexture(c);
}
