import type { CompanyGroup, Wing } from '../model/company';
import { headlines, queued, statsOf, ticker } from '../model/metrics';
import { h, icon } from '../hud/dom';
import { bandStrip, kpiChip, kpiGrid } from '../hud/kpi';

/** The stat plates over the map. Each one renders again only when its content changed. */
class Plate {
  readonly el: HTMLButtonElement;
  private signature = '';

  constructor(cls: string, color: string, onActivate: () => void) {
    this.el = h('button', { class: `plate ${cls}`, type: 'button', tabindex: -1, style: { '--co': color } });
    // The world handles the pointer, so that a drag which starts here still turns the camera.
    // This listener serves clicks without a pointer, as from a screen reader.
    this.el.addEventListener('click', (e) => { if (e.detail === 0) onActivate(); });
  }

  protected render(data: unknown, nodes: () => (Node | null)[]): void {
    const signature = JSON.stringify(data);
    if (signature === this.signature) return;
    this.signature = signature;
    this.el.replaceChildren(...nodes().filter((n): n is Node => !!n));
  }
}

export class CompanyPlate extends Plate {
  constructor(color: string, onActivate: () => void) {
    super('company-plate', color, onActivate);
  }

  update(g: CompanyGroup): void {
    const kpis = headlines(g.wings, 2);
    const bands = { running: g.running, gates: g.gates.length, queued: g.wings.reduce((n, w) => n + queued(w).length, 0), spend: statsOf(g.wings) };
    this.render([g.name, bands, kpis], () => [
      h('span', { class: 'plate-top' }, h('i', { class: 'swatch' }), h('b', {}, g.name)),
      bandStrip(bands, true),
      kpis.length ? kpiGrid(kpis) : null,
    ]);
  }
}

export class WingPlate extends Plate {
  private text = '';

  constructor(color: string, onActivate: () => void) {
    super('wing-plate', color, onActivate);
  }

  update(w: Wing): void {
    const [kpi] = headlines([w], 1, true);
    const now = ticker(w);
    const bands = { running: w.project.running?.length ?? 0, gates: w.gates.length, queued: queued(w).length };
    this.render([w.name, w.kind, bands, now, kpi], () => {
      const text = now.who ? `${now.who}: ${now.text}` : now.text;
      const fresh = !!this.text && text !== this.text;
      this.text = text;
      return [
        h('span', { class: 'plate-top' }, h('i', { class: 'kind' }, icon(w.kind === 'ops' ? 'pulse' : w.kind, 13)), h('b', {}, w.name), bandStrip(bands)),
        h('span', { class: `now-line ${now.kind} ${fresh ? 'swap' : ''}` }, now.who && h('b', {}, `${now.who}: `), now.text),
        kpi ? kpiChip(kpi) : null,
      ];
    });
  }
}
