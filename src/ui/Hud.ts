import type { ShipTelemetry } from '../ship/ShipPhysics';
import { settings } from './Settings';
import type { ShipStatus } from './shipStatus';

const CSS = `
#metrics { position: fixed; left: 12px; top: 12px; z-index: 5; width: 232px; padding: 8px 12px 9px; font-size: 12px; line-height: 1.42; transform: scale(var(--ui-scale,1)); transform-origin: 0 0; }
#metrics .top { display: grid; grid-template-columns: 1fr 1.2fr 1fr; gap: 8px; font: 18px/1.25 var(--ui-serif); color: var(--ui-bright); white-space: nowrap; }
#metrics .top small { display: block; font: 12px/1.3 var(--ui-font); color: var(--ui-brass); }
#metrics .grp { margin-top: 5px; padding-top: 5px; border-top: 1px solid var(--ui-line); }
#metrics .row span { color: var(--ui-dim); }
#metrics .row { display: flex; justify-content: space-between; gap: 14px; }
#metrics .row b { font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; }
#metrics .warn b { color: var(--ui-warn); }
#captions { position: fixed; left: 50%; bottom: calc(var(--helm-h, 250px) + 48px); transform: translateX(-50%); z-index: 7; display: flex; flex-direction: column; gap: 4px; align-items: center; pointer-events: none; }
#captions div { background: rgba(0,0,0,.75); color: #fff; font: 15px system-ui; padding: 3px 10px; border-radius: 4px; }
#toast { position: fixed; left: 50%; top: 134px; transform: translateX(-50%); z-index: 8; background: var(--ui-glass); border: 1px solid var(--ui-line); color: #fbeecf;
  font: 16px var(--ui-serif); padding: 7px 18px; border-radius: 6px; text-align: center; opacity: 0; transition: opacity .3s; pointer-events: none; }
`;

const fmtTime = (s: number | null) => {
  if (s === null) return '—';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(ss).padStart(2, '0')}s`;
};

/** Her state, always under the clock: green, amber, red. */
const STATUS_CSS = `
.status.ok, .status.held, .status.lost { margin: 5px 0 2px; padding: 4px 8px; border-radius: 4px; border-left: 3px solid; font-weight: 600; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.status.ok { color: #8fe08f; background: rgba(70,170,80,.14); }
.status.held { color: #f0c060; background: rgba(220,160,50,.14); }
.status.lost { color: #ff8a70; background: rgba(220,80,50,.18); }
#metrics .skip { display: block; width: 100%; margin: 3px 0 2px; padding: 4px 8px; pointer-events: auto; font: inherit; font-weight: 600; color: #f6e6c2; cursor: pointer;
  background: rgba(140,100,40,.6); border: 1px solid #e0b85a; border-radius: 4px; }
`;

/** Metrics overlay (M toggles), subtitles, and a toast line for mode changes. */
export class Hud {
  readonly metrics: HTMLDivElement;
  private captions: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer = 0;
  /** The button under her status was pressed. */
  onSkip: () => void = () => {};

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS + STATUS_CSS; document.head.appendChild(st);
    this.metrics = document.createElement('div'); this.metrics.id = 'metrics'; this.metrics.className = 'ui-panel';
    this.captions = document.createElement('div'); this.captions.id = 'captions';
    this.toastEl = document.createElement('div'); this.toastEl.id = 'toast';
    document.body.append(this.metrics, this.captions, this.toastEl);
    // (At the press: the panel is written again several times a second, and a click would lose its button.)
    this.metrics.addEventListener('pointerdown', (e) => {
      if (!(e.target as HTMLElement).closest('.skip')) return;
      e.preventDefault();
      this.onSkip();
    });
    settings.onChange((d) => this.metrics.style.setProperty('--ui-scale', String(d.accessibility.uiScale)));
  }

  set visible(v: boolean) { this.metrics.style.display = v ? '' : 'none'; }
  get visible() { return this.metrics.style.display !== 'none'; }

  caption(text: string, secs: number) {
    const d = document.createElement('div');
    d.textContent = text;
    this.captions.appendChild(d);
    while (this.captions.children.length > 3) this.captions.firstChild!.remove();
    setTimeout(() => d.remove(), secs * 1000);
  }

  toast(text: string) {
    this.toastEl.textContent = text;
    this.toastEl.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { this.toastEl.style.opacity = '0'; }, 1600 + 45 * Math.max(0, text.length - 20));
  }

  update(t: ShipTelemetry, extra: { status: ShipStatus; skip?: string | null; lat: number; lon: number; clock: string; sea: string; wind: string; camera: string; timeScale: number }) {
    if (!this.visible) return;
    const u = settings.data.interface.units;
    const spd = u === 'metric' ? `${(t.speedKn * 0.514444).toFixed(1)} m/s` : `${t.speedKn.toFixed(1)} kn`;
    const len = (m: number) => (u === 'imperial' ? `${(m / 0.3048).toFixed(1)} ft` : `${m.toFixed(2)} m`);
    const tons = (x: number) => (u === 'imperial' ? `${(x / 1.016047).toFixed(0)} tons` : `${x.toFixed(0)} t`);
    const lat = `${Math.abs(extra.lat).toFixed(3)}°${extra.lat >= 0 ? 'N' : 'S'}`;
    const lon = `${Math.abs(extra.lon).toFixed(3)}°${extra.lon >= 0 ? 'E' : 'W'}`;
    const row = (k: string, v: string, warn = false) => `<div class="row${warn ? ' warn' : ''}"><span>${k}</span><b>${v}</b></div>`;
    const grp = (...rows: string[]) => `<div class="grp">${rows.join('')}</div>`;
    const fast = Math.abs(extra.timeScale - 1) > 1e-6 ? ` ×${+extra.timeScale.toFixed(extra.timeScale < 10 ? 1 : 0)}` : '';
    this.metrics.innerHTML = `<div class="top"><div><small>Time${fast}</small>${extra.clock}</div><div><small>Speed</small>${spd}</div><div><small>Heading</small>${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°</div></div>`
      + `<div class="status ${extra.status.level}">${extra.status.text}</div>`
      + (extra.skip ? `<button type="button" class="skip">${extra.skip}</button>` : '')
      + grp(row('Heel', `${Math.abs(t.heelDeg).toFixed(1)}°${Math.abs(t.heelDeg) < 0.05 ? '' : t.heelDeg > 0 ? ' to starboard' : ' to port'}`, Math.abs(t.heelDeg) > 10),
        row('Trim', `${Math.abs(t.trimDeg).toFixed(2)}°${Math.abs(t.trimDeg) < 0.005 ? '' : t.trimDeg > 0 ? ' by the bow' : ' by the stern'}`, Math.abs(t.trimDeg) > 3),
        row('Draft fwd / aft', `${len(t.draftFwd)} / ${len(t.draftAft)}`), row('Stability (GM)', len(t.gm), t.gm < 0.15))
      + grp(row('Floodwater', tons(t.floodT), t.floodT > 1), row('Inflow', `${t.inflowTps.toFixed(1)} t/s`, t.inflowTps > 0.05),
        t.broken
        ? row('Hull girder', t.freed || t.pieces > 2 ? `BROKEN — ${t.pieces} pieces` : t.separated ? 'Torn — double bottom holding' : `FAILING — hinge ${t.hingeDeg.toFixed(1)}°`, true)
        : row(`Hull ${t.hogging ? 'hogging' : 'sagging'}`, `${(t.girderUtil * 100).toFixed(0)}% · deck ${t.deckStressMPa.toFixed(0)} MPa`, t.girderUtil > 0.8),
        t.sinceDamage !== null ? row('Since damage', fmtTime(t.sinceDamage)) : '', t.foundered ? row('Foundered after', fmtTime(t.founderedAt), true) : '')
      + grp(row('Sea', extra.sea), row('Wind', extra.wind), row('Position', `${lat} ${lon}`), row('Camera', extra.camera));
  }
}
