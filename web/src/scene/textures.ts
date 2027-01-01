import * as THREE from 'three';
import type { WingKind } from '../model/company';

/** Every texture is drawn at run time. The bundle ships no image files. */

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const FONT = "'Archivo Variable', 'Helvetica Neue', Arial, sans-serif";

export function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

export function toTexture(c: HTMLCanvasElement, repeat = false, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

export function gradientBackground(stops: [string, string, string]): THREE.CanvasTexture {
  const [c, g] = canvas(8, 512);
  const l = g.createLinearGradient(0, 0, 0, 512);
  l.addColorStop(0, stops[0]);
  l.addColorStop(0.5, stops[1]);
  l.addColorStop(1, stops[2]);
  g.fillStyle = l;
  g.fillRect(0, 0, 8, 512);
  return toTexture(c);
}

function grain(g: CanvasRenderingContext2D, r: () => number, x: number, y: number, w: number, h: number, base: [number, number, number]) {
  const k = 0.88 + r() * 0.2;
  const [cr, cg, cb] = base.map((v) => Math.min(255, v * k));
  g.fillStyle = `rgb(${cr},${cg},${cb})`;
  g.fillRect(x, y, w, h);
  const along = w > h;
  const n = 9;
  for (let i = 0; i < n; i++) {
    g.strokeStyle = `rgba(${cr * 0.62},${cg * 0.55},${cb * 0.45},${0.05 + r() * 0.13})`;
    g.lineWidth = 0.6 + r() * 1.8;
    g.beginPath();
    const o = r() * (along ? h : w);
    const amp = r() * 3;
    if (along) {
      g.moveTo(x, y + o);
      g.bezierCurveTo(x + w * 0.3, y + o + amp, x + w * 0.6, y + o - amp, x + w, y + o);
    } else {
      g.moveTo(x + o, y);
      g.bezierCurveTo(x + o + amp, y + h * 0.3, x + o - amp, y + h * 0.6, x + o, y + h);
    }
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.beginPath();
    if (along) {
      g.moveTo(x, y + o);
      g.bezierCurveTo(x + w * 0.3, y + o + amp, x + w * 0.6, y + o - amp, x + w, y + o);
    } else {
      g.moveTo(x + o, y);
      g.bezierCurveTo(x + o + amp, y + h * 0.3, x + o - amp, y + h * 0.6, x + o, y + h);
    }
    g.stroke();
    g.restore();
  }
  g.strokeStyle = 'rgba(86,56,26,0.42)';
  g.lineWidth = 1.6;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

/** Tileable herringbone oak. The lattice (W,W) and (L,-L) repeats every 2L. */
export function herringbone(): THREE.CanvasTexture {
  const S = 1024;
  const L = S / 2;
  const n = 5;
  const W = L / n;
  const [c, g] = canvas(S, S);
  const base: [number, number, number] = [226, 187, 138];
  for (let i = -2 * n; i < 4 * n; i++) {
    for (let j = -2; j <= 2; j++) {
      const ox = i * W + j * L;
      const oy = i * W - j * L;
      // Seed by the position inside the tile, so both edges of the tile draw the same plank.
      const key = (v: number) => Math.round((((v % S) + S) % S) / W);
      const r1 = rng(key(ox) * 91 + key(oy) * 1013 + 7);
      const r2 = rng(key(ox) * 131 + key(oy) * 733 + 77);
      if (ox < S && ox + L > 0 && oy < S && oy + W > 0) grain(g, r1, ox, oy, L, W, base);
      if (ox < S && ox + W > 0 && oy + W < S && oy + W + L > 0) grain(g, r2, ox, oy + W, W, L, base);
    }
  }
  return toTexture(c, true);
}

/** Straight planks for furniture. Nearly white, so the vertex color sets the species. */
export function plankGrain(): THREE.CanvasTexture {
  const [c, g] = canvas(512, 512);
  const r = rng(5);
  for (let i = 0; i < 4; i++) grain(g, r, 0, i * 128, 512, 128, [250, 246, 240]);
  return toTexture(c, true);
}

export function terrazzo(): THREE.CanvasTexture {
  const S = 1024;
  const [c, g] = canvas(S, S);
  g.fillStyle = '#efe7da';
  g.fillRect(0, 0, S, S);
  const r = rng(42);
  const chips = ['#d9c4a8', '#c98f6e', '#b9c3ab', '#ffffff', '#a9b6c4', '#8d8478', '#e3d5bf', '#cfa35c'];
  for (let i = 0; i < 900; i++) {
    const x = r() * S;
    const y = r() * S;
    const s = 3 + r() ** 2.4 * 19;
    const pts = Array.from({ length: 5 + Math.floor(r() * 3) }, (_, k, ) => {
      const a = (k / 6) * Math.PI * 2 + r() * 0.6;
      const d = s * (0.6 + r() * 0.5);
      return [Math.cos(a) * d, Math.sin(a) * d];
    });
    g.fillStyle = chips[Math.floor(r() * chips.length)];
    g.globalAlpha = 0.75;
    for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
      if (x + dx < -30 || x + dx > S + 30 || y + dy < -30 || y + dy > S + 30) continue;
      g.beginPath();
      pts.forEach(([px, py], k) => (k ? g.lineTo(x + dx + px, y + dy + py) : g.moveTo(x + dx + px, y + dy + py)));
      g.closePath();
      g.fill();
    }
  }
  g.globalAlpha = 1;
  return toTexture(c, true);
}

/** Honed stone: mottled value and fine veins, used as both color and roughness. */
export function slate(): { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const S = 1024;
  const make = (lo: number, hi: number, tint: [number, number, number], seams: string) => {
    const [c, g] = canvas(S, S);
    const r = rng(9);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const v = lo + r() * (hi - lo);
      g.fillStyle = `rgb(${v * tint[0]},${v * tint[1]},${v * tint[2]})`;
      g.fillRect(x * 256, y * 256, 256, 256);
    }
    for (let i = 0; i < 2600; i++) {
      const v = r() > 0.5 ? 255 : 0;
      g.fillStyle = `rgba(${v},${v},${v},${r() * 0.035})`;
      const s = 2 + r() * 34;
      g.beginPath();
      g.ellipse(r() * S, r() * S, s, s * 0.4, r() * 3, 0, 7);
      g.fill();
    }
    g.strokeStyle = seams;
    g.lineWidth = 3;
    for (let i = 0; i <= 4; i++) {
      g.beginPath(); g.moveTo(i * 256, 0); g.lineTo(i * 256, S); g.stroke();
      g.beginPath(); g.moveTo(0, i * 256); g.lineTo(S, i * 256); g.stroke();
    }
    return c;
  };
  return {
    map: toTexture(make(40, 52, [0.8, 0.98, 1.25], '#0a0e15'), true),
    rough: toTexture(make(88, 128, [1, 1, 1], '#e0e0e0'), true, false),
  };
}

/** Soft round falloff in the alpha channel: contact shadows, light pools, halos. */
export function radial(power = 1): THREE.CanvasTexture {
  const S = 128;
  const [c, g] = canvas(S, S);
  const d = g.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const v = Math.max(0, 1 - Math.hypot(x - 63.5, y - 63.5) / 63.5);
    const s = Math.pow(v * v * (3 - 2 * v), power);
    d.data.set([255, 255, 255, s * 255], (y * S + x) * 4);
  }
  g.putImageData(d, 0, 0);
  return toTexture(c);
}

/** Alpha fades from the bottom of the cylinder to its top. */
export function beam(): THREE.CanvasTexture {
  const [c, g] = canvas(4, 256);
  const l = g.createLinearGradient(0, 256, 0, 0);
  l.addColorStop(0, 'rgba(255,255,255,.85)');
  l.addColorStop(0.25, 'rgba(255,255,255,.32)');
  l.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = l;
  g.fillRect(0, 0, 4, 256);
  return toTexture(c);
}

// ------------------------------------------------------------------ workstation screens
/** The content of a desk monitor. It tiles vertically, so a running agent's screen can scroll. */
export function screenTexture(kind: WingKind, accent: string, light: boolean): THREE.CanvasTexture {
  const W = 512;
  const H = 320;
  const [c, g] = canvas(W, H);
  const r = rng(kind.length * 77 + 3);
  g.fillStyle = light ? '#1d2b3f' : '#071522';
  g.fillRect(0, 0, W, H);
  const soft = 'rgba(214,232,250,.72)';
  const dim = 'rgba(160,190,220,.34)';
  if (kind === 'coding') {
    for (let i = 0; i < 16; i++) {
      let x = 26 + Math.floor(r() * 4) * 22;
      const y = 9 + i * 20;
      g.fillStyle = dim;
      g.fillRect(8, y, 9, 7);
      for (let k = 0; k < 2 + r() * 4; k++) {
        const w = 24 + r() * 84;
        g.fillStyle = [accent, soft, '#ffb45c', '#7ce0a8', soft][Math.floor(r() * 5)];
        if (x + w > W - 20) break;
        g.fillRect(x, y, w, 9);
        x += w + 11;
      }
    }
  } else if (kind === 'marketing') {
    const cols = ['#ff8f70', accent, '#ffd27a', '#86b8ff', '#b7e0a8', '#f3e6d8'];
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) {
      const px = 14 + x * 164;
      const py = 12 + y * 160;
      g.fillStyle = cols[(x + y * 3) % cols.length];
      g.fillRect(px, py, 150, 96);
      g.fillStyle = 'rgba(255,255,255,.35)';
      g.beginPath();
      g.arc(px + 40 + r() * 70, py + 50, 20 + r() * 18, 0, 7);
      g.fill();
      g.fillStyle = soft;
      g.fillRect(px, py + 106, 128, 9);
      g.fillStyle = dim;
      g.fillRect(px, py + 122, 86, 8);
    }
  } else if (kind === 'support') {
    for (let i = 0; i < 5; i++) {
      const mine = i % 2;
      const w = 210 + r() * 120;
      const x = mine ? W - w - 20 : 20;
      g.fillStyle = mine ? accent : 'rgba(190,212,236,.26)';
      g.beginPath();
      g.roundRect(x, 9 + i * 64, w, 46, 14);
      g.fill();
      g.fillStyle = mine ? 'rgba(6,22,20,.62)' : soft;
      g.fillRect(x + 18, 21 + i * 64, w - 50, 8);
      g.fillRect(x + 18, 36 + i * 64, (w - 50) * 0.6, 8);
    }
  } else if (kind === 'ops') {
    for (let k = 0; k < 4; k++) {
      const x0 = 14 + (k % 2) * 250;
      const y0 = 10 + Math.floor(k / 2) * 160;
      g.fillStyle = 'rgba(150,180,220,.1)';
      g.fillRect(x0, y0, 236, 142);
      g.strokeStyle = [accent, '#5fe0b0', '#ffb45c', '#6fb8ff'][k];
      g.lineWidth = 5;
      g.beginPath();
      for (let i = 0; i <= 14; i++) {
        const y = y0 + 80 + Math.sin(i * 0.9 + k * 2) * 26 - r() * 20;
        if (i) g.lineTo(x0 + 10 + i * 15.4, y);
        else g.moveTo(x0 + 10, y);
      }
      g.stroke();
    }
  } else if (kind === 'gm') {
    // Strategic funnel + goal progress bars and radial target ring.
    g.strokeStyle = accent;
    g.lineWidth = 4;
    for (const rRing of [30, 56, 82]) {
      g.globalAlpha = rRing === 82 ? 0.45 : 0.72;
      g.beginPath();
      g.arc(118, 160, rRing, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.fillStyle = accent;
    g.beginPath();
    g.arc(118, 160, 10, 0, Math.PI * 2);
    g.fill();
    for (let i = 0; i < 5; i++) {
      const y = 34 + i * 54;
      const fill = 120 + Math.round((0.35 + r() * 0.55) * 140);
      g.fillStyle = 'rgba(160,190,220,.18)';
      g.fillRect(232, y, 256, 26);
      g.fillStyle = i === 0 ? accent : i % 2 ? '#5fe0b0' : soft;
      g.fillRect(232, y, fill, 26);
      g.fillStyle = dim;
      g.fillRect(232, y + 32, 95 + r() * 90, 7);
    }
  } else {
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 3 === 0 ? accent : soft;
      g.fillRect(30, 16 + i * 53, 180 + r() * 230, i % 3 === 0 ? 14 : 9);
      g.fillStyle = dim;
      g.fillRect(30, 40 + i * 53, 120 + r() * 250, 7);
    }
  }
  const t = toTexture(c, true);
  t.wrapS = THREE.ClampToEdgeWrapping;
  return t;
}
