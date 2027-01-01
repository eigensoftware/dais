import type { CompanyGroup, Wing } from '../model/company';
import { headlines, queued, statsOf, ticker } from '../model/metrics';
import { h, icon } from '../hud/dom';
import { bandStrip, kpiChip, kpiGrid } from '../hud/kpi';
import { neutralDepartment } from './board';

/** The stat plates over the map. Each one renders again only when its content changed. */
abstract class Plate<T> {
  readonly el: HTMLButtonElement;
  private signature = '';
  private last: T | null = null;
  protected masked = false;

  constructor(cls: string, color: string, onActivate: () => void) {
    this.el = h('button', { class: `plate ${cls}`, type: 'button', tabindex: -1, style: { '--co': color } });
    // The world handles the pointer, so that a drag which starts here still turns the camera.
    // This listener serves clicks without a pointer, as from a screen reader.
    this.el.addEventListener('click', (e) => { if (e.detail === 0) onActivate(); });
  }

  update(data: T): void {
    this.last = data;
    this.paint(data);
  }

  /** Neutral text instead of the names, the task lines and the business numbers. */
  setPrivacyMode(on: boolean): void {
    if (on === this.masked) return;
    this.masked = on;
    if (this.last) this.paint(this.last);
  }

  protected abstract paint(data: T): void;

  protected render(data: unknown, nodes: () => (Node | null)[]): void {
    const signature = JSON.stringify(data);
    if (signature === this.signature) return;
    this.signature = signature;
    this.el.replaceChildren(...nodes().filter((n): n is Node => !!n));
  }
}

export class CompanyPlate extends Plate<CompanyGroup> {
  /** `alias` is what the plate shows while names are hidden. */
  constructor(color: string, private alias: string, onActivate: () => void) {
    super('company-plate', color, onActivate);
  }

  protected paint(g: CompanyGroup): void {
    const name = this.masked ? this.alias : g.name;
    const kpis = this.masked ? [] : headlines(g.wings, 2);
    const bands = { running: g.running, gates: g.gates.length, queued: g.wings.reduce((n, w) => n + queued(w).length, 0), spend: statsOf(g.wings) };
    this.render([name, bands, kpis], () => [
      h('span', { class: 'plate-top' }, h('i', { class: 'swatch' }), h('b', {}, name)),
      bandStrip(bands, true),
      kpis.length ? kpiGrid(kpis) : null,
    ]);
  }
}

export class WingPlate extends Plate<Wing> {
  private text = '';

  constructor(color: string, onActivate: () => void) {
    super('wing-plate', color, onActivate);
  }

  override setPrivacyMode(on: boolean): void {
    // The text only changes its words, so it must not slide in like news.
    if (on !== this.masked) this.text = '';
    super.setPrivacyMode(on);
  }

  protected paint(w: Wing): void {
    const { masked } = this;
    const name = masked ? neutralDepartment(w.kind) : w.name;
    const [kpi] = masked ? [] : headlines([w], 1, true);
    const real = ticker(w);
    const now = masked && real.kind !== 'idle' ? { ...real, text: real.kind === 'run' ? 'Working' : 'A decision' } : real;
    const bands = { running: w.project.running?.length ?? 0, gates: w.gates.length, queued: queued(w).length };
    this.render([name, w.kind, bands, now, kpi], () => {
      const text = now.who ? `${now.who}: ${now.text}` : now.text;
      const fresh = !!this.text && text !== this.text;
      this.text = text;
      return [
        h('span', { class: 'plate-top' }, h('i', { class: 'kind' }, icon(w.kind === 'ops' ? 'pulse' : w.kind, 13)), h('b', {}, name), bandStrip(bands)),
        h('span', { class: `now-line ${now.kind} ${fresh ? 'swap' : ''}` }, now.who && h('b', {}, `${now.who}: `), now.text),
        kpi ? kpiChip(kpi) : null,
      ];
    });
  }
}
