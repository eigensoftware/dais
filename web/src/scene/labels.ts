import * as THREE from 'three';

export interface LabelOptions {
  anchor: () => THREE.Vector3;
  visible: () => boolean;
  /** A higher one gets its place first. */
  priority?: number;
  /** A pin joins the label to its point on the floor. */
  stem?: boolean;
  /** Hide the label when no free place is near. Other labels take the nearest free place, however far. */
  drop?: boolean;
}

/** The part of the picture that the HUD leaves free. */
export interface Frame { left: number; right: number; top: number; bottom: number }

interface Rect { x: number; y: number; w: number; h: number }

interface Label extends Required<LabelOptions> {
  el: HTMLElement;
  pin: HTMLElement | null;
  shown: number;
  /** Offset from the projected point, eased. */
  dx: number;
  dy: number;
  w: number;
  h: number;
  dir: number;
  dropped: boolean;
}

const GAP = 6;
/** How far a pinned label floats above its point. */
const LIFT = 16;
/** A label that may drop goes no farther than this from its place. */
const REACH = 96;
/** Up, left, right, down. */
const DIRS = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const;

const meets = (a: Rect, b: Rect, gap = GAP) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Crisp DOM labels for points in the world. Labels that would collide move apart. */
export class Labels {
  private items = new Map<string, Label>();
  private byEl = new Map<Element, Label>();
  private v = new THREE.Vector3();
  private sizes = new ResizeObserver((list) => {
    for (const { target } of list) {
      const item = this.byEl.get(target);
      if (item) [item.w, item.h] = [item.el.offsetWidth, item.el.offsetHeight];
    }
  });

  constructor(private root: HTMLElement) {}

  set(key: string, el: HTMLElement, o: LabelOptions): void {
    this.remove(key);
    let pin: HTMLElement | null = null;
    if (o.stem) {
      pin = document.createElement('i');
      pin.className = 'pin';
      const co = el.style.getPropertyValue('--co');
      if (co) pin.style.setProperty('--co', co);
      // Pins stay below all labels.
      this.root.prepend(pin);
    }
    this.root.append(el);
    const item: Label = { priority: 0, stem: false, drop: false, ...o, el, pin, shown: 0, dx: 0, dy: 0, w: 0, h: 0, dir: -1, dropped: false };
    this.items.set(key, item);
    this.byEl.set(el, item);
    this.sizes.observe(el);
  }

  private remove(key: string): void {
    const item = this.items.get(key);
    if (!item) return;
    this.sizes.unobserve(item.el);
    this.byEl.delete(item.el);
    this.items.delete(key);
    item.el.remove();
    item.pin?.remove();
  }

  clear(): void {
    for (const key of [...this.items.keys()]) this.remove(key);
  }

  /** The nearest free place, or null. */
  private place(item: Label, home: Rect, frame: Frame, placed: Rect[]): Rect | null {
    // A label that dropped needs a little more room to come back, so it does not flicker.
    const gap = item.dropped ? GAP + 8 : GAP;
    const hits = (r: Rect) => placed.find((p) => meets(r, p, gap));
    if (!hits(home)) {
      item.dir = -1;
      return home;
    }
    const inside = (r: Rect) => r.x >= frame.left && r.y >= frame.top && r.x + r.w <= frame.right && r.y + r.h <= frame.bottom;
    const cost = (r: Rect) => Math.abs(r.x - home.x) + Math.abs(r.y - home.y) * (r.y > home.y ? 1.4 : 1);
    let best: Rect | null = null;
    let least = item.drop ? REACH : Infinity;
    DIRS.forEach(([sx, sy], dir) => {
      const r = { ...home };
      for (let pass = 0; pass < 8; pass++) {
        const hit = hits(r);
        if (!hit) {
          // Prefer the side of the last frame, so an orbit does not make the label jump.
          const c = cost(r) - (dir === item.dir ? 30 : 0);
          if (c < least && inside(r)) [best, least, item.dir] = [r, c, dir];
          return;
        }
        if (sx) r.x = sx < 0 ? hit.x - r.w - gap - 0.5 : hit.x + hit.w + gap + 0.5;
        else r.y = sy < 0 ? hit.y - r.h - gap - 0.5 : hit.y + hit.h + gap + 0.5;
      }
    });
    if (best || item.drop) return best;
    // A crowded picture: look at every corner that the placed labels make.
    const xs = [home.x, ...placed.flatMap((p) => [p.x - home.w - gap - 0.5, p.x + p.w + gap + 0.5])];
    const ys = [home.y, ...placed.flatMap((p) => [p.y - home.h - gap - 0.5, p.y + p.h + gap + 0.5])];
    for (const x of xs) for (const y of ys) {
      const r = { ...home, x, y };
      const c = cost(r);
      if (c < least && inside(r) && !hits(r)) [best, least] = [r, c];
    }
    return best;
  }

  tick(dt: number, camera: THREE.PerspectiveCamera, size: { w: number; h: number }, frame: Frame): void {
    const placed: Rect[] = [];
    const list = [...this.items.values()].map((item) => {
      this.v.copy(item.anchor()).project(camera);
      return { item, x: (this.v.x * 0.5 + 0.5) * size.w, y: (-this.v.y * 0.5 + 0.5) * size.h, front: this.v.z < 1 };
    });
    // The label nearest to the bottom of the screen keeps its place; the others move.
    list.sort((a, b) => b.item.priority - a.item.priority || b.y - a.y);
    for (const { item, x, y, front } of list) {
      const lift = item.stem ? LIFT : 0;
      const inside = x > frame.left + 12 && x < frame.right - 12 && y > frame.top - (item.stem ? 10 : -item.h) && y < frame.bottom + (item.stem ? 0 : 6);
      let crossing = false;
      let on = front && inside && item.w > 0 && item.visible();
      if (on) {
        const home = {
          x: clamp(x - item.w / 2, frame.left, Math.max(frame.left, frame.right - item.w)), y: clamp(y - item.h - lift, frame.top, Math.max(frame.top, frame.bottom - item.h)), w: item.w, h: item.h,
        };
        const spot = this.place(item, home, frame, placed);
        item.dropped = !spot;
        if (spot) {
          placed.push(spot);
          const [dx, dy] = [spot.x - x, spot.y - y];
          const k = item.shown < 0.02 ? 1 : Math.min(1, dt * 15);
          item.dx += (dx - item.dx) * k;
          item.dy += (dy - item.dy) * k;
          // On its way to a new side, a label turns to glass while it crosses another one.
          const now = { ...spot, x: x + item.dx, y: y + item.dy };
          crossing = placed.some((p) => p !== spot && meets(now, p, -4));
        } else on = false;
      }
      item.shown += ((on ? (crossing ? 0.15 : 1) : 0) - item.shown) * Math.min(1, dt * (crossing ? 24 : 9));
      if (on && !crossing && item.shown > 0.985) item.shown = 1;
      const s = item.el.style;
      const live = item.shown >= 0.02;
      s.visibility = live ? 'visible' : 'hidden';
      if (item.pin) item.pin.style.visibility = s.visibility;
      if (!live) continue;
      s.opacity = item.shown.toFixed(2);
      // A label that fades out must not take a click.
      s.pointerEvents = on ? '' : 'none';
      const [left, top] = [x + item.dx, y + item.dy];
      s.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
      if (item.pin) {
        // From the point on the floor to the nearest edge of the label.
        const [ex, ey] = [clamp(x, left + 10, left + item.w - 10), clamp(y, top, top + item.h)];
        const p = item.pin.style;
        p.opacity = s.opacity;
        p.height = `${Math.hypot(ex - x, ey - y).toFixed(1)}px`;
        p.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${Math.atan2(x - ex, ey - y).toFixed(4)}rad)`;
      }
    }
  }
}
