type Child = Node | string | number | null | undefined | false;
type Props = Record<string, any>;

/** Build an element. Text always goes in as a text node, so agent output cannot inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  setProps(el, props);
  add(el, children);
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
export function s(tag: string, props: Props = {}, ...children: (Child | Child[])[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  setProps(el, props);
  add(el, children);
  return el;
}

function setProps(el: Element, props: Props): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) (el as HTMLElement).style.setProperty(p, String(x));
    else if (k === 'value') (el as HTMLInputElement).value = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function add(el: Element, children: (Child | Child[])[]): void {
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
}

export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

const PATHS: Record<string, string> = {
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5v15l12-7.5z',
  tick: 'M5 12h11M12 6.5 17.5 12 12 17.5M20 6v12',
  chart: 'M4 20V11M10 20V4M16 20v-7M21 20H3',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  sun: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  open: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  back: 'M15 5l-7 7 7 7',
  ops: 'M4 6h10M4 12h16M4 18h7M18.5 4.5v3M15 16.5v3',
  chevron: 'M9 6l6 6-6 6',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20',
  start: 'M8 5.5v13l10-6.5z',
  activity: 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  fire: 'M4 12h14M13 6.5 18.5 12 13 17.5',
  transition: 'M4 12h14M13 6.5 18.5 12 13 17.5',
  end: 'M5 12.5l4.5 4.5L19 7.5',
  learn: 'M12 4l2.2 5.8L20 12l-5.8 2.2L12 20l-2.2-5.8L4 12l5.8-2.2z',
  layers: 'M12 4 21 9l-9 5-9-5zM4 14l8 4.5 8-4.5',
  coding: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5',
  marketing: 'M4 10v4h3.5L17 19V5L7.5 10zM20.5 10v4',
  support: 'M4 5h16v11h-8.5L7 20v-4H4z',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  advisory: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.5 8.5l-2 5-5 2 2-5z',
  gm: 'M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5M12 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  queue: 'M4 6.5h16M4 12h16M4 17.5h9',
  gate: 'M12 3.5 20.5 12 12 20.5 3.5 12z',
};

export function icon(name: string, size = 16): SVGElement {
  return s('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, s('path', { d: PATHS[name] }));
}

export function toast(text: string, tone: 'ok' | 'bad' = 'ok'): void {
  let root = document.getElementById('toasts');
  if (!root) {
    root = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(root);
  }
  const el = h('div', { class: `toast ${tone}` }, text);
  root.append(el);
  setTimeout(() => el.classList.add('gone'), 4200);
  setTimeout(() => el.remove(), 4600);
}

/**
 * A container that is rebuilt while people use it. It waits for a pressed pointer to lift, so a
 * refresh never swallows a click, and it keeps the scroll position and the focused `data-k` element.
 */
export function liveSlot(root: HTMLElement): (nodes: () => Node[], pinned?: boolean) => void {
  let down = false;
  let pending: (() => void) | null = null;
  root.addEventListener('pointerdown', () => { down = true; });
  const lift = () => {
    if (!down) return;
    // The click event comes right after this one.
    setTimeout(() => { down = false; const run = pending; pending = null; run?.(); });
  };
  addEventListener('pointerup', lift);
  addEventListener('pointercancel', lift);
  return (nodes, pinned = false) => {
    const run = () => {
      const [top, height] = [root.scrollTop, root.scrollHeight];
      const active = document.activeElement;
      const key = active instanceof HTMLElement && root.contains(active) ? active.dataset.k : undefined;
      root.replaceChildren(...nodes());
      // A pinned list grows at the top, so move with the entry that the reader looks at.
      root.scrollTop = pinned && top > 4 ? top + root.scrollHeight - height : top;
      if (key) root.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    };
    if (down) pending = run;
    else run();
  };
}

/** Mark the ends of a sideways strip that hide more content. */
export function fadeEnds(el: HTMLElement): void {
  el.classList.add('fades');
  const mark = () => {
    el.classList.toggle('more-l', el.scrollLeft > 3);
    el.classList.toggle('more-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 3);
  };
  el.addEventListener('scroll', mark, { passive: true });
  new ResizeObserver(mark).observe(el);
  new MutationObserver(mark).observe(el, { childList: true });
}

/** A modal dialog on the native element: focus trap, Escape and backdrop come with it. */
export function dialog(title: string, body: (Node | string)[], className = ''): HTMLDialogElement {
  const el = h('dialog', { class: `modal ${className}`, 'aria-label': title },
    h('header', {}, h('h2', {}, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => el.close() }, icon('close'))),
    ...body);
  el.addEventListener('click', (e) => { if (e.target === el) el.close(); });
  el.addEventListener('close', () => el.remove());
  document.body.append(el);
  el.showModal();
  return el;
}
