import type { ShipTelemetry } from '../ship/ShipPhysics';
import { settings } from './Settings';

const CSS = `
#metrics { position: fixed; left: 12px; top: 12px; z-index: 5; min-width: 230px; padding: 8px 10px; border-radius: 8px;
  background: rgba(8,14,20,.72); color: #dfe8ee; font: 12px/1.45 system-ui, sans-serif; backdrop-filter: blur(4px);
  border: 1px solid rgba(255,255,255,.08); transform: scale(var(--ui-scale,1)); transform-origin: 0 0; }
#metrics h4 { margin: 0 0 4px; font: 600 11px system-ui; letter-spacing: .1em; text-transform: uppercase; color: #9fb7c8; }
#metrics .row { display: flex; justify-content: space-between; gap: 14px; }
#metrics .row b { font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; }
#metrics .warn b { color: #ff7a5a; }
#captions { position: fixed; left: 50%; bottom: 250px; transform: translateX(-50%); z-index: 7; display: flex; flex-direction: column; gap: 4px; align-items: center; pointer-events: none; }
#captions div { background: rgba(0,0,0,.75); color: #fff; font: 15px system-ui; padding: 3px 10px; border-radius: 4px; }
#toast { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); z-index: 8; background: rgba(0,0,0,.7); color: #fff;
  font: 13px system-ui; padding: 5px 14px; border-radius: 14px; opacity: 0; transition: opacity .3s; pointer-events: none; }
`;

const fmtTime = (s: number | null) => {
  if (s === null) return '—';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(ss).padStart(2, '0')}s`;
};

/** Metrics overlay (M toggles), subtitles, and a toast line for mode changes. */
export class Hud {
  readonly metrics: HTMLDivElement;
  private captions: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer = 0;

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.metrics = document.createElement('div'); this.metrics.id = 'metrics';
    this.captions = document.createElement('div'); this.captions.id = 'captions';
    this.toastEl = document.createElement('div'); this.toastEl.id = 'toast';
    document.body.append(this.metrics, this.captions, this.toastEl);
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
    this.toastTimer = window.setTimeout(() => { this.toastEl.style.opacity = '0'; }, 1600);
  }

  update(t: ShipTelemetry, extra: { lat: number; lon: number; clock: string; sea: string; wind: string; camera: string; timeScale: number }) {
    if (!this.visible) return;
    const u = settings.data.interface.units;
    const spd = u === 'metric' ? `${(t.speedKn * 0.514444).toFixed(1)} m/s` : `${t.speedKn.toFixed(1)} kn`;
    const len = (m: number) => (u === 'imperial' ? `${(m / 0.3048).toFixed(1)} ft` : `${m.toFixed(2)} m`);
    const tons = (x: number) => (u === 'imperial' ? `${(x / 1.016047).toFixed(0)} tons` : `${x.toFixed(0)} t`);
    const lat = `${Math.abs(extra.lat).toFixed(3)}°${extra.lat >= 0 ? 'N' : 'S'}`;
    const lon = `${Math.abs(extra.lon).toFixed(3)}°${extra.lon >= 0 ? 'E' : 'W'}`;
    const row = (k: string, v: string, warn = false) => `<div class="row${warn ? ' warn' : ''}"><span>${k}</span><b>${v}</b></div>`;
    this.metrics.innerHTML = `<h4>Ship's time ${extra.clock}${Math.abs(extra.timeScale - 1) > 1e-6 ? ` · ×${+extra.timeScale.toFixed(extra.timeScale < 10 ? 1 : 0)}` : ''}</h4>`
      + row('Speed', spd) + row('Heading', `${String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°`) + row('Position', `${lat} ${lon}`)
      + row('Heel', `${t.heelDeg.toFixed(1)}°`, Math.abs(t.heelDeg) > 10) + row('Trim (bow down +)', `${t.trimDeg.toFixed(2)}°`, Math.abs(t.trimDeg) > 3)
      + row('Draft fwd / aft', `${len(t.draftFwd)} / ${len(t.draftAft)}`)
      + row('Floodwater', tons(t.floodT), t.floodT > 1) + row('Inflow', `${t.inflowTps.toFixed(1)} t/s`, t.inflowTps > 0.05)
      + row('Intact GM', len(t.gm), t.gm < 0.15)
      + (t.broken
        ? row('Hull girder', t.freed || t.pieces > 2 ? `BROKEN — ${t.pieces} pieces` : t.separated ? 'Torn — double bottom holding' : `FAILING — hinge ${t.hingeDeg.toFixed(1)}°`, true)
        : row(`Hull ${t.hogging ? 'hogging' : 'sagging'}`, `${(t.girderUtil * 100).toFixed(0)}% · deck ${t.deckStressMPa.toFixed(0)} MPa`, t.girderUtil > 0.8))
      + row('Since damage', fmtTime(t.sinceDamage)) + (t.foundered ? row('Foundered after', fmtTime(t.founderedAt), true) : '')
      + row('Sea', extra.sea) + row('Wind', extra.wind) + row('Camera', extra.camera);
  }
}
