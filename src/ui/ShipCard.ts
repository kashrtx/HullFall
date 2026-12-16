import * as THREE from 'three/webgpu';
import type { ShipEntity } from '../ship/ShipEntity';
import { sceneNdc } from '../render/LensWarp';
import { settings } from './Settings';

const CSS = `
#shipcard { position: fixed; z-index: 6; width: 236px; padding: 9px 12px 10px; font-size: 12px; line-height: 1.42; pointer-events: auto; display: none;
  transform: translate(-50%, calc(-100% - 18px)) scale(var(--ui-scale,1)); transform-origin: 50% 100%; transition: opacity .2s; }
#shipcard::after { content: ''; position: absolute; left: 50%; bottom: -7px; width: 12px; height: 12px; transform: translateX(-50%) rotate(45deg);
  background: inherit; border-right: 1px solid var(--ui-line); border-bottom: 1px solid var(--ui-line); }
#shipcard.edge::after { display: none; }
#shipcard h3 { margin: 0 18px 1px 0; font: 16px/1.25 var(--ui-serif); color: var(--ui-bright); font-weight: normal; }
#shipcard .state { font-size: 12px; color: var(--ui-brass); margin-bottom: 6px; }
#shipcard .state.bad { color: var(--ui-warn); }
#shipcard .x { position: absolute; right: 7px; top: 5px; border: 0; background: none; color: var(--ui-dim); font-size: 16px; cursor: pointer; padding: 2px 5px; }
#shipcard .x:hover { color: #fff; }
#shipcard .bar { margin: 3px 0 5px; }
#shipcard .bar .k { display: flex; justify-content: space-between; color: var(--ui-dim); }
#shipcard .bar .k b { color: #fff; font-weight: 600; font-variant-numeric: tabular-nums; }
#shipcard .bar .t { height: 5px; border-radius: 3px; background: rgba(255,255,255,.1); overflow: hidden; margin-top: 2px; }
#shipcard .bar .t i { display: block; height: 100%; border-radius: 3px; transition: width .3s, background-color .3s; }
#shipcard .grp { margin-top: 6px; padding-top: 5px; border-top: 1px solid var(--ui-line); }
#shipcard .row { display: flex; justify-content: space-between; gap: 12px; }
#shipcard .row span { color: var(--ui-dim); }
#shipcard .row b { font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; }
#shipcard .warn b { color: var(--ui-warn); }
`;

/** 0 … 1 from bad to good, as a colour: red, amber, green. */
const tint = (v: number) => `hsl(${Math.round(120 * Math.max(0, Math.min(1, v)) ** 1.3)}, 70%, 48%)`;
const fmtTime = (s: number) => {
  if (!isFinite(s)) return '—';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : m > 0 ? `${m} min` : `${Math.max(1, Math.floor(s))} s`;
};

/**
 * Click a ship (any of them, hers too) with no tool in hand: a card over her says how she is, at a glance (her
 * integrity, what buoyancy she has left, her plating and her hull girder) and in figures. Esc, ×, or a click on open
 * water puts it away.
 */
export class ShipCard {
  private el: HTMLDivElement;
  private ship: ShipEntity | null = null;
  private down: { x: number; y: number; t: number } | null = null;
  private every = 0;
  private readonly ray = new THREE.Raycaster();
  private readonly inv = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private readonly at = new THREE.Vector3();

  constructor(private camera: THREE.PerspectiveCamera, canvas: HTMLElement, private ships: () => ShipEntity[], private free: () => boolean, private simTime: () => number) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.id = 'shipcard'; this.el.className = 'ui-panel';
    document.body.appendChild(this.el);
    settings.onChange((d) => this.el.style.setProperty('--ui-scale', String(d.accessibility.uiScale)));
    this.el.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('.x')) this.show(null); });
    canvas.addEventListener('pointerdown', (e) => { this.down = e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null; });
    canvas.addEventListener('pointerup', (e) => {
      const d = this.down; this.down = null;
      // A click, not a drag of the view; and nothing else in hand.
      if (!d || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || performance.now() - d.t > 450 || !this.free()) return;
      const hit = this.pick(e.clientX, e.clientY, canvas.getBoundingClientRect());
      if (hit || this.ship) this.show(hit === this.ship ? null : hit);
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.ship) this.show(null); });
  }

  get shown() { return this.ship; }

  show(s: ShipEntity | null) {
    this.ship = s;
    this.el.style.display = s ? 'block' : 'none';
    this.every = Infinity;
  }

  /** The ship under a point on the screen, the nearest if more than one. */
  private pick(cx: number, cy: number, r: DOMRect): ShipEntity | null {
    const ndc = sceneNdc({ x: ((cx - r.left) / r.width) * 2 - 1, y: -((cy - r.top) / r.height) * 2 + 1 });
    this.ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.camera);
    let best: ShipEntity | null = null, bestT = Infinity;
    for (const s of this.ships()) {
      const L = s.phys.p.lengthBP;
      for (const sg of s.phys.segments) {
        const g = s.groupAt((Math.max(sg.xa, -s.phys.hull.counterLength) + Math.min(sg.xb, L)) / 2);
        this.inv.copy(g.matrixWorld).invert();
        const local = this.ray.ray.clone().applyMatrix4(this.inv);
        // Her hull and houses, and the narrower band her funnels and masts stand in (not the air beside them).
        this.box.min.set(Math.max(sg.xa, -s.phys.hull.counterLength), -2, -15);
        this.box.max.set(Math.min(sg.xb, L), s.phys.hull.top(L / 2) + 12, 15);
        let p = local.intersectBox(this.box, this.at);
        if (!p) { this.box.min.z = -5; this.box.max.z = 5; this.box.max.y = 60; p = local.intersectBox(this.box, this.at); }
        if (!p) continue;
        const t = p.applyMatrix4(g.matrixWorld).distanceTo(this.ray.ray.origin);
        if (t < bestT) { bestT = t; best = s; }
      }
    }
    return best;
  }

  /** Each frame: the card follows her on the screen; its figures change a few times a second. */
  update(dt: number) {
    const s = this.ship;
    if (!s) return;
    if (!this.ships().includes(s)) { this.show(null); return; }
    const L = s.phys.p.lengthBP, g = s.groupAt(L / 2);
    const p = g.localToWorld(this.at.set(L / 2, Math.min(60, s.phys.hull.top(L / 2) + 26), 0)).project(this.camera);
    const W = innerWidth, H = innerHeight, onScreen = p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
    let x = (p.x * 0.5 + 0.5) * W, y = (-p.y * 0.5 + 0.5) * H;
    const h = this.el.offsetHeight || 260;
    const edge = !onScreen || y - h - 24 < 8 || x < 130 || x > W - 130;
    if (!onScreen) { x = W - 140; y = h + 70; }
    x = Math.max(130, Math.min(W - 130, x)); y = Math.max(h + 30, Math.min(H - 20, y));
    this.el.style.left = `${x}px`; this.el.style.top = `${y}px`;
    this.el.classList.toggle('edge', edge);
    this.every += dt;
    if (this.every >= 0.25) { this.every = 0; this.fill(s); }
  }

  private fill(s: ShipEntity) {
    const ph = s.phys, t = ph.telemetry(this.simTime());
    // What buoyancy she has above her waterline as built (to her deck edge, about 0.8 of what she weighs), and how much of it the sea has taken.
    const reserve = 0.8 * t.massT, buoy = 1 - Math.min(1, t.floodT / reserve);
    let leak = 0;
    for (const c of ph.damage.cells) leak += ph.damage.leakArea(c);
    const plating = 1 - Math.min(1, leak / 15);
    const girder = t.broken ? 0 : 1 - Math.min(1, t.girderUtil);
    const screws = s.screws(), turning = screws.filter((w) => w.share > 0.5).length;
    const funnels = s.funnels.standing('funnel');
    // Open to the sea: if all of those compartments filled, would it be more than she can carry? (So she floats with
    // two of them full, and not with five forward.) Then about how long, at the rate it comes in now.
    const comps = ph.flooding.comps, st = ph.flooding.state;
    let open = 0, room = 0;
    st.forEach((c, i) => { if (c.volume > 50) { open++; room += comps[i].capacity; } });
    const fatal = (room * 1.025) > reserve;
    const ttl = fatal && t.inflowTps > 0.05 ? Math.max(0, reserve - t.floodT) / t.inflowTps : Infinity;
    const whole = Math.max(0, Math.min(fatal ? buoy * 0.6 : buoy, 0.35 + 0.65 * plating, girder + 0.15 * (1 - girder) * +!t.broken));
    const state = t.foundered ? 'Foundered' : t.broken ? `Broken in ${t.pieces > 2 ? t.pieces + ' pieces' : 'two'}` : ttl < Infinity ? `Sinking · afloat perhaps ${fmtTime(ttl)} more` : t.inflowTps > 0.05 ? 'Flooding, but she should float'
      : leak > 0.05 ? 'Holed, but holding' : t.floodT > 1 ? 'Water in her, steady' : whole > 0.98 ? 'Sound' : 'Damaged';
    const u = settings.data.interface.units;
    const tons = (x: number) => (u === 'imperial' ? `${(x / 1.016047).toFixed(0)} tons` : `${x.toFixed(0)} t`);
    const bar = (k: string, v: number, txt = `${Math.round(v * 100)}%`) => `<div class="bar"><div class="k"><span>${k}</span><b>${txt}</b></div><div class="t"><i style="width:${(v * 100).toFixed(1)}%;background:${tint(v)}"></i></div></div>`;
    const row = (k: string, v: string, warn = false) => `<div class="row${warn ? ' warn' : ''}"><span>${k}</span><b>${v}</b></div>`;
    this.el.innerHTML = `<button class="x" title="Close (Esc)">×</button><h3>${ph.p.name}</h3><div class="state${ttl < Infinity || t.broken || t.foundered ? ' bad' : ''}">${state}</div>`
      + bar('Integrity', whole) + bar('Buoyancy left', buoy) + bar('Plating', plating, leak > 0.01 ? `${leak.toFixed(1)} m² open` : 'Whole') + bar('Hull girder', girder, t.broken ? 'Broken' : `${Math.round(t.girderUtil * 100)}% loaded`)
      + `<div class="grp">${row('Speed', `${t.speedKn.toFixed(1)} kn`)}${row('Heel', `${Math.abs(t.heelDeg).toFixed(1)}°`, Math.abs(t.heelDeg) > 10)}${row('Trim', `${Math.abs(t.trimDeg).toFixed(1)}° by the ${t.trimDeg >= 0 ? 'bow' : 'stern'}`, Math.abs(t.trimDeg) > 3)}`
      + `${row('Floodwater', tons(t.floodT), t.floodT > 1)}${row('Inflow', `${t.inflowTps.toFixed(1)} t/s`, t.inflowTps > 0.05)}${row('Compartments open', `${open} of ${ph.flooding.state.length}`, open > 4)}`
      + `${row('Screws whole', `${turning} of 3`, turning < 3)}${row('Funnels standing', `${funnels.up} of ${funnels.n}`, funnels.up < funnels.n)}</div>`;
  }
}
