import { machinery, type OrderKey } from '../ship/titanic/machinery';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { EngineSide } from '../sim/Propulsion';
import { settings, keyFor } from './Settings';
import { clamp } from '../core/math';

/**
 * The bridge controls, styled on Titanic's fittings:
 *  - two J. W. Ray & Co. engine-order telegraphs (brass pedestal, 20-inch white enamel dial, eleven
 *    orders with Stop at the top and Stand By on both sides; the bridge handle sets the order, the
 *    reply pointer shows the engine room's answer, and a gong sounds on each);
 *  - the ship's wheel (≈ 4 turns lock to lock, 40° hard over) with a helm (rudder) indicator,
 *    helm orders shown in modern rudder sense or as the 1912 tiller orders;
 *  - steering compass, clinometer, revolution counters, steam, and the watertight-door switch.
 * Hideable (U); everything can be driven from the keyboard.
 */
const ORDERS = machinery.orders;
const STOP_IDX = ORDERS.findIndex((o) => o.key === 'STOP');
// Dial angle for each order (0 = top). Ahead to the right, astern to the left.
const dialAngle = (i: number) => (i - STOP_IDX) * 26;
const shortLabel = (k: OrderKey) => ({
  FULL_ASTERN: 'FULL', HALF_ASTERN: 'HALF', SLOW_ASTERN: 'SLOW', DEAD_SLOW_ASTERN: 'DEAD SLOW', STAND_BY_ASTERN: 'STAND BY',
  STOP: 'STOP', STAND_BY_AHEAD: 'STAND BY', DEAD_SLOW_AHEAD: 'DEAD SLOW', SLOW_AHEAD: 'SLOW', HALF_AHEAD: 'HALF', FULL_AHEAD: 'FULL',
}[k]);

const CSS = `
#bridge { position: fixed; left: 50%; bottom: 10px; transform: translateX(-50%) scale(var(--ui-scale,1)); transform-origin: 50% 100%;
  display: flex; gap: 10px; align-items: flex-end; padding: 10px 14px 8px; z-index: 6; user-select: none;
  background: linear-gradient(#3a2416, #22150c); border: 2px solid #8a6a3a; border-radius: 10px;
  box-shadow: 0 6px 24px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,220,160,.2); font-family: Georgia, 'Times New Roman', serif; color: #f3e6c8; }
#bridge .unit { display: flex; flex-direction: column; align-items: center; gap: 2px; }
#bridge .cap { font-size: 10px; letter-spacing: .12em; color: #d9c08a; text-transform: uppercase; }
#bridge .tele { cursor: pointer; }
#bridge .tele text { font-family: Georgia, serif; pointer-events: none; }
#bridge .sector:hover { fill: rgba(200,160,60,.25); }
#bridge .readout { font: 12px/1.2 'Courier New', monospace; color: #ffe6a8; background: #120c06; border: 1px solid #6b5230; border-radius: 3px; padding: 2px 6px; min-width: 64px; text-align: center; }
#bridge .order { font: italic 13px Georgia, serif; color: #ffe6a8; height: 16px; }
#bridge .btn { cursor: pointer; font: 11px Georgia, serif; color: #2a1a0c; background: linear-gradient(#e8c77a, #a8823c); border: 1px solid #5b4222; border-radius: 4px; padding: 3px 8px; }
#bridge .btn.on { background: linear-gradient(#ff9a7a, #c0442a); color: #fff; }
#bridge .instr { display: grid; grid-template-columns: auto auto; gap: 4px 8px; align-items: center; font-size: 11px; }
#bridge .lamp { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #3a2a1a; border: 1px solid #000; margin-right: 4px; vertical-align: middle; }
#bridge .lamp.red { background: #ff3a1a; box-shadow: 0 0 6px #ff3a1a; } #bridge .lamp.green { background: #4cff6a; box-shadow: 0 0 6px #4cff6a; }
#bridge .wheel { cursor: grab; touch-action: none; } #bridge .wheel:active { cursor: grabbing; }
`;

function telegraphSVG(id: string) {
  const R = 62;
  let sectors = '', labels = '';
  ORDERS.forEach((o, i) => {
    const a = dialAngle(i);
    const a0 = ((a - 13 - 90) * Math.PI) / 180, a1 = ((a + 13 - 90) * Math.PI) / 180;
    const p = (ang: number, r: number) => `${(70 + r * Math.cos(ang)).toFixed(1)},${(72 + r * Math.sin(ang)).toFixed(1)}`;
    sectors += `<path class="sector" data-i="${i}" d="M${p(a0, 22)} L${p(a0, R)} A${R},${R} 0 0 1 ${p(a1, R)} L${p(a1, 22)} A22,22 0 0 0 ${p(a0, 22)} Z" fill="transparent" stroke="#2b2b2b" stroke-width="0.5"/>`;
    const am = ((a - 90) * Math.PI) / 180;
    const lx = 70 + 44 * Math.cos(am), ly = 72 + 44 * Math.sin(am);
    const astern = o.rpm < 0 || o.key === 'STAND_BY_ASTERN';
    const rot = a > 90 || a < -90 ? a + 180 : a;
    labels += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-size="${o.key === 'STOP' ? 8.5 : 6.2}" text-anchor="middle" dominant-baseline="middle" fill="${astern ? '#a01010' : '#111'}" transform="rotate(${rot} ${lx.toFixed(1)} ${ly.toFixed(1)})" font-weight="bold">${shortLabel(o.key)}</text>`;
  });
  return `<svg class="tele" id="${id}" width="140" height="150" viewBox="0 0 140 150">
    <defs><radialGradient id="${id}-brass" cx="35%" cy="30%"><stop offset="0" stop-color="#ffe9a8"/><stop offset=".5" stop-color="#c9a24e"/><stop offset="1" stop-color="#6e4f1c"/></radialGradient>
    <radialGradient id="${id}-enamel" cx="40%" cy="35%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e6e0d2"/></radialGradient></defs>
    <rect x="60" y="130" width="20" height="20" fill="url(#${id}-brass)"/>
    <circle cx="70" cy="72" r="69" fill="url(#${id}-brass)" stroke="#3b2a10" stroke-width="1.5"/>
    <circle cx="70" cy="72" r="${R}" fill="url(#${id}-enamel)" stroke="#5a4316"/>
    <text x="38" y="20" font-size="6" fill="#a01010" text-anchor="middle" transform="rotate(-38 38 20)">ASTERN</text>
    <text x="102" y="20" font-size="6" fill="#111" text-anchor="middle" transform="rotate(38 102 20)">AHEAD</text>
    ${sectors}${labels}
    <text x="70" y="104" font-size="5" fill="#333" text-anchor="middle">J.W. RAY &amp; CO.</text>
    <text x="70" y="111" font-size="4.2" fill="#333" text-anchor="middle">LIVERPOOL</text>
    <g class="reply"><path d="M70,72 L67,30 L70,16 L73,30 Z" fill="#b01818" opacity=".9"/></g>
    <g class="handle"><rect x="67.5" y="6" width="5" height="66" rx="2" fill="url(#${id}-brass)" stroke="#3b2a10" stroke-width=".8"/><circle cx="70" cy="7" r="5.5" fill="#2a1a0c"/></g>
    <circle cx="70" cy="72" r="7" fill="url(#${id}-brass)" stroke="#3b2a10"/>
  </svg>`;
}

function wheelSVG() {
  let spokes = '';
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 * Math.PI) / 180;
    const x1 = 80 + 14 * Math.cos(a), y1 = 80 + 14 * Math.sin(a), x2 = 80 + 76 * Math.cos(a), y2 = 80 + 76 * Math.sin(a);
    spokes += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#5a2f14" stroke-width="6" stroke-linecap="round"/>`;
    const hx = 80 + 74 * Math.cos(a), hy = 80 + 74 * Math.sin(a);
    spokes += `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="5" fill="#7a4220"/>`;
  }
  return `<svg class="wheel" width="160" height="160" viewBox="0 0 160 160"><g class="rot">
    <circle cx="80" cy="80" r="58" fill="none" stroke="#6a3818" stroke-width="10"/>
    <circle cx="80" cy="80" r="58" fill="none" stroke="#8d5428" stroke-width="5"/>
    ${spokes}
    <circle cx="80" cy="80" r="15" fill="#c9a24e" stroke="#3b2a10"/>
    <rect x="77" y="14" width="6" height="12" fill="#e8d08a"/>
  </g></svg>`;
}

function helmIndicatorSVG() {
  let ticks = '';
  for (let d = -40; d <= 40; d += 10) {
    const a = ((d * 1.6 - 90) * Math.PI) / 180;
    ticks += `<line x1="${(80 + 40 * Math.cos(a)).toFixed(1)}" y1="${(52 + 40 * Math.sin(a)).toFixed(1)}" x2="${(80 + 47 * Math.cos(a)).toFixed(1)}" y2="${(52 + 47 * Math.sin(a)).toFixed(1)}" stroke="#ffe6a8" stroke-width="${d === 0 ? 2 : 1}"/>`;
    if (d !== 0 && Math.abs(d) % 20 === 0) ticks += `<text x="${(80 + 32 * Math.cos(a)).toFixed(1)}" y="${(52 + 32 * Math.sin(a) + 3).toFixed(1)}" font-size="7" fill="#d9c08a" text-anchor="middle">${Math.abs(d)}</text>`;
  }
  return `<svg width="160" height="58" viewBox="0 0 160 58">
    <path d="M24,52 A56,56 0 0 1 136,52" fill="#120c06" stroke="#6b5230"/>
    <path d="M80,52 L80,4" stroke="#1a1209"/>
    <text x="30" y="50" font-size="7" fill="#e25a3a">PORT</text><text x="108" y="50" font-size="7" fill="#4cd66a">STBD</text>
    ${ticks}
    <g class="cmd"><line x1="80" y1="52" x2="80" y2="12" stroke="#d9c08a" stroke-width="1.2" stroke-dasharray="2 2"/></g>
    <g class="act"><line x1="80" y1="52" x2="80" y2="14" stroke="#ffcf4a" stroke-width="2.5"/></g>
    <circle cx="80" cy="52" r="4" fill="#c9a24e"/>
  </svg>`;
}

export class Bridge {
  readonly el: HTMLDivElement;
  private tele: Record<EngineSide, { svg: SVGSVGElement; handle: SVGGElement; reply: SVGGElement; last: string; lastReply: string }>;
  private wheelRot: SVGGElement;
  private helmCmd: SVGGElement;
  private helmAct: SVGGElement;
  private orderText: HTMLDivElement;
  private compass: SVGGElement;
  private compassText: HTMLDivElement;
  private clino: SVGGElement;
  private readouts: Record<string, HTMLDivElement> = {};
  private doorBtn: HTMLButtonElement;
  private doorLamp: HTMLSpanElement;
  private whistleBtn: HTMLButtonElement;
  /** Callbacks wired by main. */
  onRing: ((side: EngineSide, answered: boolean) => void) | null = null;
  onWhistle: ((on: boolean) => void) | null = null;
  onDoors: ((open: boolean) => void) | null = null;
  getSimTime: () => number = () => 0;
  private dragging: { lastAng: number } | null = null;

  constructor(private phys: ShipPhysics) {
    if (!document.getElementById('bridge-css')) {
      const st = document.createElement('style'); st.id = 'bridge-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    const el = (this.el = document.createElement('div'));
    el.id = 'bridge';
    el.innerHTML = `
      <div class="unit"><div class="cap">Port engine</div>${telegraphSVG('tele-port')}<div class="readout" data-r="rpmP">0 rpm</div></div>
      <div class="unit">
        <div class="cap">Helm</div>${helmIndicatorSVG()}
        ${wheelSVG()}
        <div class="order">Midships</div>
      </div>
      <div class="unit"><div class="cap">Starboard engine</div>${telegraphSVG('tele-stbd')}<div class="readout" data-r="rpmS">0 rpm</div></div>
      <div class="unit" style="gap:5px">
        <div class="cap">Standard compass</div>
        <svg width="170" height="34" viewBox="0 0 170 34" style="background:#120c06;border:1px solid #6b5230;border-radius:3px">
          <defs><clipPath id="cclip"><rect x="0" y="0" width="170" height="34"/></clipPath></defs>
          <g clip-path="url(#cclip)"><g class="card"></g></g>
          <path d="M85,0 L81,7 L89,7 Z" fill="#ff5030"/>
        </svg>
        <div class="readout" data-r="hdg" style="min-width:90px">000°</div>
        <div class="instr">
          <span>Speed</span><div class="readout" data-r="spd">0.0 kn</div>
          <span>Turbine</span><div class="readout" data-r="rpmT">0 rpm</div>
          <span>Steam</span><div class="readout" data-r="steam">100 %</div>
        </div>
      </div>
      <div class="unit" style="gap:5px">
        <div class="cap">Clinometer</div>
        <svg width="110" height="62" viewBox="0 0 110 62">
          <path d="M8,10 A48,48 0 0 0 102,10" fill="#120c06" stroke="#6b5230"/>
          ${[-30, -20, -10, 0, 10, 20, 30].map((d) => { const a = ((90 + d) * Math.PI) / 180; return `<line x1="${(55 + 40 * Math.cos(a)).toFixed(1)}" y1="${(8 + 40 * Math.sin(a)).toFixed(1)}" x2="${(55 + 46 * Math.cos(a)).toFixed(1)}" y2="${(8 + 46 * Math.sin(a)).toFixed(1)}" stroke="#ffe6a8"/>`; }).join('')}
          <g class="pend"><line x1="55" y1="8" x2="55" y2="50" stroke="#ffcf4a" stroke-width="2"/><circle cx="55" cy="50" r="3" fill="#ffcf4a"/></g>
          <circle cx="55" cy="8" r="3" fill="#c9a24e"/>
        </svg>
        <div class="readout" data-r="heel">0.0°</div>
        <div class="cap" style="margin-top:4px">Watertight doors</div>
        <button class="btn" data-b="doors"><span class="lamp green"></span>Open</button>
        <button class="btn" data-b="whistle" title="Hold (keyboard: B)">Whistle</button>
      </div>`;
    document.body.appendChild(el);
    const q = <T extends Element>(s: string) => el.querySelector(s) as T;
    this.tele = {
      port: { svg: q('#tele-port'), handle: q('#tele-port .handle'), reply: q('#tele-port .reply'), last: '', lastReply: '' },
      starboard: { svg: q('#tele-stbd'), handle: q('#tele-stbd .handle'), reply: q('#tele-stbd .reply'), last: '', lastReply: '' },
    };
    for (const side of ['port', 'starboard'] as EngineSide[]) {
      const t = this.tele[side];
      t.svg.addEventListener('click', (e) => {
        const s = (e.target as Element).closest('.sector');
        if (s) this.ring(side, ORDERS[Number(s.getAttribute('data-i'))].key);
      });
      // One notch per deliberate scroll: trackpads send dozens of small events per swipe.
      let acc = 0, lastNotch = 0;
      t.svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        if (e.deltaY === 0) return;
        const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        if (Math.sign(dy) !== Math.sign(acc)) acc = 0;
        acc += dy;
        const now = performance.now();
        if (Math.abs(acc) < 60 || now - lastNotch < 180) return;
        this.notch(side, acc < 0 ? 1 : -1);
        acc = 0; lastNotch = now;
      }, { passive: false });
    }
    el.querySelectorAll('.readout').forEach((r) => { this.readouts[(r as HTMLElement).dataset.r!] = r as HTMLDivElement; });
    this.wheelRot = q('.wheel .rot');
    this.helmCmd = q('.cmd');
    this.helmAct = q('.act');
    this.orderText = q('.order');
    this.compass = q('.card');
    this.compassText = this.readouts.hdg;
    this.clino = q('.pend');
    // Compass card: ticks every 5°, labels every 30°.
    let card = '';
    for (let d = -360; d <= 720; d += 5) {
      const x = d * 2;
      const big = d % 30 === 0;
      card += `<line x1="${x}" y1="34" x2="${x}" y2="${big ? 20 : d % 10 === 0 ? 25 : 28}" stroke="#ffe6a8" stroke-width="${big ? 1.3 : 0.7}"/>`;
      if (big) {
        const n = ((d % 360) + 360) % 360;
        const lbl = ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[n] ?? String(n).padStart(3, '0');
        card += `<text x="${x}" y="16" font-size="${lbl.length === 1 ? 11 : 8}" fill="${lbl === 'N' ? '#ff5030' : '#ffe6a8'}" text-anchor="middle">${lbl}</text>`;
      }
    }
    this.compass.innerHTML = card;
    // Wheel drag
    const wheel = q<SVGSVGElement>('.wheel');
    const angOf = (e: PointerEvent) => { const r = wheel.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)); };
    wheel.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      wheel.setPointerCapture(e.pointerId);
      this.dragging = { lastAng: angOf(e) };
    });
    wheel.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const a = angOf(e);
      let d = a - this.dragging.lastAng;
      if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
      this.dragging.lastAng = a;
      // Wheel clockwise → bow to starboard. 720° of wheel = 40° of helm.
      this.setHelm(this.phys.propulsion.helmCommand + (d * 180) / Math.PI / 18);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) wheel.addEventListener(ev, () => { this.dragging = null; });
    wheel.addEventListener('dblclick', () => this.setHelm(0));
    this.doorBtn = q('[data-b="doors"]');
    this.doorLamp = this.doorBtn.querySelector('.lamp') as HTMLSpanElement;
    this.doorBtn.addEventListener('click', () => this.onDoors?.(!this.doorsOpen()));
    this.whistleBtn = q('[data-b="whistle"]');
    this.whistleBtn.addEventListener('pointerdown', () => this.onWhistle?.(true));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) this.whistleBtn.addEventListener(ev, () => this.onWhistle?.(false));
    settings.onChange((d) => {
      this.el.style.setProperty('--ui-scale', String(d.accessibility.uiScale * Math.min(1, window.innerWidth / 1100)));
      this.whistleBtn.title = `Hold (keyboard: ${keyFor('whistle')})`;
    });
    window.addEventListener('resize', () => this.el.style.setProperty('--ui-scale', String(settings.data.accessibility.uiScale * Math.min(1, window.innerWidth / 1100))));
  }

  private doorsOpen() { return this.phys.flooding.doors.some((d) => d.open && !d.rupture); }

  set visible(v: boolean) { this.el.style.display = v ? '' : 'none'; }
  get visible() { return this.el.style.display !== 'none'; }

  ring(side: EngineSide, order: OrderKey) {
    const e = this.phys.propulsion.engines[side];
    if (e.order === order) return;
    this.phys.propulsion.ring(side, order, this.getSimTime());
    this.onRing?.(side, false);
  }

  /** Move one notch toward ahead (+1) or astern (−1). */
  notch(side: EngineSide | 'both', dir: number) {
    const sides: EngineSide[] = side === 'both' ? ['port', 'starboard'] : [side];
    for (const s of sides) {
      const i = ORDERS.findIndex((o) => o.key === this.phys.propulsion.engines[s].order);
      const j = clamp(i + dir, 0, ORDERS.length - 1);
      this.ring(s, ORDERS[j].key);
    }
  }

  setHelm(deg: number) {
    this.phys.propulsion.helmCommand = clamp(deg, -machinery.rudder.maxAngleDeg, machinery.rudder.maxAngleDeg);
  }

  /** Helm order text: modern (rudder direction) or 1912 tiller orders (opposite words). */
  static helmOrder(deg: number, style: 'modern' | 'tiller1912') {
    const n = Math.round(Math.abs(deg));
    if (n < 1) return 'Midships';
    let side = deg > 0 ? 'starboard' : 'port';
    if (style === 'tiller1912') side = side === 'starboard' ? 'port' : 'starboard';
    const word = side[0].toUpperCase() + side.slice(1);
    if (n >= 35) return `Hard a-${side}${style === 'tiller1912' ? ' (tiller)' : ''}`;
    return `${word} ${n}°${style === 'tiller1912' ? ' (tiller)' : ''}`;
  }

  /**
   * Every frame, whether the panel is shown or not: the engine room's answer (and its gong) must
   * not depend on the helm being visible.
   */
  poll() {
    const pr = this.phys.propulsion;
    for (const side of ['port', 'starboard'] as EngineSide[]) {
      const t = this.tele[side], e = pr.engines[side];
      if (t.last !== e.order) { t.last = e.order; t.handle.setAttribute('transform', `rotate(${dialAngle(ORDERS.findIndex((o) => o.key === e.order))} 70 72)`); }
      if (t.lastReply !== e.answered) {
        const first = t.lastReply === '';
        t.lastReply = e.answered;
        t.reply.setAttribute('transform', `rotate(${dialAngle(ORDERS.findIndex((o) => o.key === e.answered))} 70 72)`);
        if (!first) this.onRing?.(side, true);
      }
    }
  }

  update(speedKn: number, headingDeg: number, heelDeg: number) {
    const pr = this.phys.propulsion;
    const wheelDeg = (pr.helmCommand / machinery.rudder.maxAngleDeg) * 720;
    this.wheelRot.setAttribute('transform', `rotate(${wheelDeg.toFixed(1)} 80 80)`);
    this.helmCmd.setAttribute('transform', `rotate(${(pr.helmCommand * 1.6).toFixed(1)} 80 52)`);
    this.helmAct.setAttribute('transform', `rotate(${(pr.rudderAngle * 1.6).toFixed(1)} 80 52)`);
    this.orderText.textContent = Bridge.helmOrder(pr.helmCommand, settings.data.physics.helmOrders);
    this.compass.setAttribute('transform', `translate(${(85 - headingDeg * 2).toFixed(1)} 0)`);
    this.compassText.textContent = `${String(Math.round(headingDeg) % 360).padStart(3, '0')}°`;
    this.clino.setAttribute('transform', `rotate(${clamp(heelDeg, -40, 40).toFixed(2)} 55 8)`);
    const r = this.readouts;
    r.heel.textContent = `${Math.abs(heelDeg).toFixed(1)}° ${heelDeg > 0.05 ? 'stbd' : heelDeg < -0.05 ? 'port' : ''}`;
    r.rpmP.textContent = `${pr.engines.port.rpm.toFixed(0)} rpm`;
    r.rpmS.textContent = `${pr.engines.starboard.rpm.toFixed(0)} rpm`;
    r.rpmT.textContent = `${pr.turbineRpm.toFixed(0)} rpm`;
    r.spd.textContent = `${speedKn.toFixed(1)} kn`;
    r.steam.textContent = `${(pr.steamAvailable * 100).toFixed(0)} %`;
    const open = this.doorsOpen();
    this.doorLamp.className = `lamp ${open ? 'green' : 'red'}`;
    this.doorBtn.lastChild!.textContent = open ? 'Open' : 'Closed';
  }
}
