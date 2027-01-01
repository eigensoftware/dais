import type { Company } from '../model/company';
import { bandTasks } from '../model/company';
import { parseTs } from '../model/format';
import { statsOf } from '../model/metrics';
import { FONT } from '../scene/textures';
import type { ThemeName } from '../types';
import { dialog, h, toast } from './dom';

const W = 1600;
const H = 1000;
/** Where the picture of the floor goes. */
const PHOTO = { x: 56, y: 56, w: W - 112, h: 792 };

export interface PostcardHost {
  company(): Company | null;
  theme(): ThemeName;
  /** The floor without labels. The caller decides if the real names show. */
  capture(w: number, h: number, hideNames: boolean): HTMLCanvasElement | null;
}

const isToday = (ts: string | null | undefined, now: Date): boolean => {
  const t = parseTs(ts);
  return t !== null && new Date(t).toDateString() === now.toDateString();
};

/**
 * Tasks that reached their end today over an edge that ships something. `stats_today` counts runs only, so this
 * number comes from the board. An edge ships when its script works on the outside, as for the `shipped` moment.
 */
function shippedToday(c: Company, now: Date): number {
  return c.wings.reduce((n, { project: p }) => {
    const ends = new Set((p.machine?.edges ?? []).filter((e) => e.effect?.script?.outward || e.verb === 'shipped').map((e) => e.to));
    return n + bandTasks(p, 'ARCHIVE').filter((t) => ends.has(t.status) && isToday(t.state_entered_at, now)).length;
  }, 0);
}

/** `Dec 31 · 6 shipped · 31 runs`. It never has a name in it, and it leaves out what nobody measured. */
export function captionOf(c: Company, now = new Date()): string {
  const stats = statsOf(c.wings);
  const shipped = shippedToday(c, now);
  return [
    now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    shipped > 0 && `${shipped} shipped`,
    stats && `${stats.runs} ${stats.runs === 1 ? 'run' : 'runs'}`,
    !shipped && !!stats?.succeeded && `${stats.succeeded} succeeded`,
  ].filter(Boolean).join(' · ');
}

function frame(g: CanvasRenderingContext2D, photo: HTMLCanvasElement, caption: string, theme: ThemeName, now: Date): void {
  const loft = theme === 'loft';
  const ink = loft ? '#3b2f25' : '#e6eefa';
  const { x, y, w, h: tall } = PHOTO;
  g.clearRect(0, 0, W, H);
  g.fillStyle = loft ? '#f7efdf' : '#0c1118';
  g.fillRect(0, 0, W, H);

  // The outer line: brushed metal on the dark print, a thin brown rule on the cream one.
  const metal = g.createLinearGradient(0, 0, W, H);
  for (const [at, color] of (loft ? [[0, '#c9ab7f'], [1, '#c9ab7f']] : [[0, '#8f9db1'], [0.3, '#3f4a5b'], [0.55, '#aab6c8'], [0.8, '#465264'], [1, '#8f9db1']]) as [number, string][]) metal.addColorStop(at, color);
  g.strokeStyle = metal;
  g.lineWidth = loft ? 2 : 3;
  g.strokeRect(24, 24, W - 48, H - 48);
  g.drawImage(photo, x, y, w, tall);
  g.lineWidth = 1.5;
  g.strokeStyle = loft ? 'rgba(92,66,40,.45)' : 'rgba(170,186,208,.5)';
  g.strokeRect(x - 0.5, y - 0.5, w + 1, tall + 1);

  const base = y + tall + 76;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillStyle = ink;
  g.font = `600 38px ${FONT}`;
  g.fillText(caption, x + 4, base);
  if (loft) return postmark(g, W - 196, H - 148, now);
  g.textAlign = 'right';
  g.font = `740 26px ${FONT}`;
  g.fillText('DAIS HQ', W - x - 4, base - 3);
  mark(g, W - x - 4 - g.measureText('DAIS HQ').width - 40, base - 13, '#ffb53d');
}

/** The Dais mark: a disc above a ring. */
function mark(g: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  g.fillStyle = g.strokeStyle = color;
  g.lineWidth = 3;
  g.beginPath();
  g.ellipse(x, y + 4, 17, 7.5, 0, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.ellipse(x, y - 5, 9, 4.5, 0, 0, Math.PI * 2);
  g.fill();
}

function postmark(g: CanvasRenderingContext2D, x: number, y: number, now: Date): void {
  const color = '#8a4a34';
  g.save();
  g.translate(x, y);
  g.rotate(-0.16);
  // Cancel lines, left of the stamp. They stay below the picture.
  g.globalAlpha = 0.38;
  g.strokeStyle = color;
  g.lineWidth = 2.5;
  for (let i = 0; i < 4; i++) {
    g.beginPath();
    for (let k = 0; k <= 40; k++) g.lineTo(-262 + k * 4, 8 + i * 15 + Math.sin(k * 0.55) * 4);
    g.stroke();
  }
  // Paper below the ink keeps the stamp readable where it lies on the picture.
  g.globalAlpha = 0.9;
  g.fillStyle = '#f7efdf';
  g.beginPath();
  g.arc(0, 0, 97, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 0.82;
  g.lineWidth = 3;
  for (const r of [91, 62]) {
    g.beginPath();
    g.arc(0, 0, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `700 20px ${FONT}`;
  const ring = (s: string, middle: number, flip: boolean) => [...s].forEach((ch, i) => {
    const a = middle + (flip ? -1 : 1) * (i - (s.length - 1) / 2) * 0.215;
    g.save();
    g.rotate(a);
    g.translate(0, -77);
    if (flip) g.rotate(Math.PI);
    g.fillText(ch, 0, 0);
    g.restore();
  });
  ring('DAIS HQ', 0, false);
  ring('THE OFFICE', Math.PI, true);
  g.font = `720 30px ${FONT}`;
  g.fillText(now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase(), 0, -9);
  g.font = `600 20px ${FONT}`;
  g.fillText(String(now.getFullYear()), 0, 20);
  g.restore();
}

/** Preview and save. Nothing leaves this computer. Null when there is nothing to show. */
export function openPostcard(host: PostcardHost): HTMLDialogElement | null {
  const company = host.company();
  if (!company) {
    toast('The floor has no data yet.', 'bad');
    return null;
  }
  const now = new Date();
  const text = captionOf(company, now);
  const card = h('canvas', { class: 'postcard-view', width: W, height: H, role: 'img', 'aria-label': `Postcard: ${text}` });
  const paint = (): boolean => {
    const photo = host.capture(PHOTO.w, PHOTO.h, hide.checked);
    if (photo) frame(card.getContext('2d')!, photo, text, host.theme(), now);
    return !!photo;
  };
  const save = h('button', { class: 'btn primary', type: 'button', onclick: () => {
    card.toBlob((blob) => {
      if (!blob) return toast('The browser could not make the picture.', 'bad');
      const url = URL.createObjectURL(blob);
      const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      h('a', { href: url, download: `dais-postcard-${day}.png` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      box.close();
      toast(hide.checked ? 'Postcard saved without real names.' : 'Postcard saved with real names.');
    }, 'image/png');
  } }, 'Save PNG');
  // The safe choice each time. Nobody remembers the setting of last week.
  const hide = h('input', { type: 'checkbox', checked: true, onchange: () => {
    // Never leave a picture that does not match the box.
    save.disabled = !paint();
  } });
  if (!paint()) {
    toast('This browser cannot draw the floor.', 'bad');
    return null;
  }
  const box = dialog('Postcard from the office', [
    card,
    h('label', { class: 'check' }, hide, h('span', {}, 'Hide real names', h('small', {}, 'Companies, departments and tasks get neutral names in the picture.'))),
    h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel'), save),
  ], 'postcard');
  save.focus();
  return box;
}
