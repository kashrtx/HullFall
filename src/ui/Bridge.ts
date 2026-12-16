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
const SPAN = 30;
const dialAngle = (i: number) => (i - STOP_IDX) * SPAN;
/** On the dial, in one line or two; and in words. */
const ORDER_TEXT: Record<OrderKey, [string[], string]> = {
  FULL_ASTERN: [['FULL'], 'Full astern'], HALF_ASTERN: [['HALF'], 'Half astern'], SLOW_ASTERN: [['SLOW'], 'Slow astern'],
  DEAD_SLOW_ASTERN: [['DEAD', 'SLOW'], 'Dead slow astern'], STAND_BY_ASTERN: [['STAND', 'BY'], 'Stand by'], STOP: [['STOP'], 'Stop'],
  STAND_BY_AHEAD: [['STAND', 'BY'], 'Stand by'], DEAD_SLOW_AHEAD: [['DEAD', 'SLOW'], 'Dead slow ahead'], SLOW_AHEAD: [['SLOW'], 'Slow ahead'],
  HALF_AHEAD: [['HALF'], 'Half ahead'], FULL_AHEAD: [['FULL'], 'Full ahead'],
};

const CSS = `
#bridge { position: fixed; left: 50%; bottom: 10px; transform: translateX(-50%) scale(var(--ui-scale,1)); transform-origin: 50% 100%;
  display: flex; gap: 18px; align-items: stretch; padding: 12px 18px; z-index: 6; user-select: none; box-sizing: border-box;
  background: radial-gradient(120% 90% at 50% 0, rgba(255,190,110,.13), transparent 60%), repeating-linear-gradient(91deg, rgba(0,0,0,.1) 0 2px, transparent 2px 9px, rgba(255,200,130,.025) 9px 12px), linear-gradient(#41281a, #22140b);
  border: 2px solid #94733f; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.6), inset 0 0 0 1px rgba(0,0,0,.55), inset 0 1px 0 2px rgba(255,220,160,.13); font-family: Georgia, 'Times New Roman', serif; color: #f3e6c8; }
#bridge .unit { display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 6px; }
#bridge .cap { font-size: 14px; color: #e2c98f; white-space: nowrap; }
#bridge svg { display: block; }
#bridge .tele { cursor: pointer; }
#bridge .tele text { font-family: Georgia, serif; pointer-events: none; }
#bridge .sector { fill: transparent; transition: fill .15s; } #bridge .sector:hover { fill: rgba(200,160,60,.28); } #bridge .sector.ordered { fill: #f3c65c; }
#bridge .said { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; width: 100%; box-sizing: border-box; padding: 4px 10px; background: #120c06; border: 1px solid #6b5230; border-radius: 4px; font-size: 14px; color: #ffe6a8; white-space: nowrap; }
#bridge .said b { font-weight: normal; } #bridge .said.wait b { color: #ff9a6a; }
#bridge .said span, #bridge .readout { font-variant-numeric: tabular-nums; }
#bridge .said span { font-size: 13px; color: #d9c08a; }
#bridge .order { justify-content: center; }
#bridge .instr { width: 262px; display: flex; flex-direction: column; gap: 8px; justify-content: space-between; padding-left: 18px; border-left: 1px solid rgba(226,201,143,.25); }
#bridge .hdg { display: flex; justify-content: space-between; align-items: baseline; } #bridge .hdg .readout { font-size: 18px; color: #ffe6a8; }
#bridge .two { display: grid; grid-template-columns: 118px 1fr; gap: 14px; align-items: center; }
#bridge .two .unit { gap: 2px; } #bridge .two .unit .readout { font-size: 14px; color: #ffe6a8; }
#bridge dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 8px; margin: 0; font-size: 14px; color: #d9c08a; } #bridge dd { margin: 0; text-align: right; color: #ffe6a8; }
#bridge .btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
#bridge .btn { cursor: pointer; font: 14px/1.2 Georgia, serif; color: #2a1a0c; background: linear-gradient(#efd08a, #b08a42); border: 1px solid #5b4222; border-radius: 5px; padding: 7px 4px; box-shadow: inset 0 1px 0 rgba(255,255,255,.4), 0 1px 3px rgba(0,0,0,.5); touch-action: none; white-space: nowrap; }
#bridge .btn small { display: block; font-size: 12px; color: #4b3214; }
#bridge .btn:hover { background: linear-gradient(#f8dc9c, #bd964c); } #bridge .btn:active { background: linear-gradient(#b08a42, #d9b568); box-shadow: inset 0 2px 4px rgba(0,0,0,.4); }
#bridge .btn:focus-visible { outline: 2px solid #fff0c8; outline-offset: 2px; }
#bridge .lamp { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #3a2a1a; border: 1px solid #000; margin-right: 5px; }
#bridge .lamp.red { background: #ff3a1a; box-shadow: 0 0 6px #ff3a1a; } #bridge .lamp.green { background: #4cff6a; box-shadow: 0 0 6px #4cff6a; }
#bridge .wheel { cursor: grab; touch-action: none; } #bridge .wheel:active { cursor: grabbing; }
`;

/** The dial's middle, its white face, and the ring the pointers turn in. */
const C = 108, FACE = 98, RING = 58;

function telegraphSVG(id: string) {
  const at = (deg: number, r: number) => { const a = ((deg - 90) * Math.PI) / 180; return `${(C + r * Math.cos(a)).toFixed(1)},${(C + r * Math.sin(a)).toFixed(1)}`; };
  let sectors = '', labels = '';
  ORDERS.forEach((o, i) => {
    const a = dialAngle(i), [lines] = ORDER_TEXT[o.key];
    sectors += `<path class="sector" data-i="${i}" d="M${at(a - SPAN / 2, RING)} L${at(a - SPAN / 2, FACE)} A${FACE},${FACE} 0 0 1 ${at(a + SPAN / 2, FACE)} L${at(a + SPAN / 2, RING)} A${RING},${RING} 0 0 0 ${at(a - SPAN / 2, RING)} Z" stroke="#2b2b2b" stroke-width=".9"><title>${ORDER_TEXT[o.key][1]}</title></path>`;
    const astern = o.rpm < 0 || o.key === 'STAND_BY_ASTERN';
    // Along the rim, and never upside down.
    const turned = Math.abs(a) > 100, [x, y] = at(a, 78).split(',');
    const size = o.key === 'STOP' ? 14 : lines.length > 1 ? 10 : 12;
    labels += `<g transform="translate(${x} ${y}) rotate(${turned ? a + 180 : a})" font-size="${size}" font-weight="bold" text-anchor="middle" fill="${astern ? '#a01010' : '#15110c'}">${
      lines.map((t, k) => `<text y="${((k - (lines.length - 1) / 2) * size * 1.02 + size * 0.35).toFixed(1)}">${t}</text>`).join('')}</g>`;
  });
  return `<svg class="tele" id="${id}" width="208" height="208" viewBox="0 0 216 216" role="img" aria-label="Engine telegraph">
    <defs><radialGradient id="${id}-brass" cx="35%" cy="30%"><stop offset="0" stop-color="#ffe9a8"/><stop offset=".5" stop-color="#c9a24e"/><stop offset="1" stop-color="#6e4f1c"/></radialGradient>
    <radialGradient id="${id}-enamel" cx="40%" cy="35%"><stop offset="0" stop-color="#fffdf6"/><stop offset="1" stop-color="#e9e2d0"/></radialGradient>
    <path id="${id}-l" d="M${at(-128, 45)} A45,45 0 0 1 ${at(-12, 45)}"/><path id="${id}-r" d="M${at(12, 45)} A45,45 0 0 1 ${at(128, 45)}"/></defs>
    <circle cx="${C}" cy="${C}" r="107" fill="url(#${id}-brass)" stroke="#3b2a10" stroke-width="1.5"/>
    <circle cx="${C}" cy="${C}" r="${FACE}" fill="url(#${id}-enamel)" stroke="#5a4316" stroke-width="1.5"/>
    ${sectors}${labels}
    <g font-size="10.5" letter-spacing="1.6" text-anchor="middle"><text fill="#a01010"><textPath href="#${id}-l" startOffset="50%">ASTERN</textPath></text><text fill="#15110c"><textPath href="#${id}-r" startOffset="50%">AHEAD</textPath></text></g>
    <g class="reply"><path d="M${C - 4},${C} L${C - 4},62 L${C},51 L${C + 4},62 L${C + 4},${C} Z" fill="#b01818" stroke="#5c0808" stroke-width=".6"/></g>
    <g class="handle"><path d="M${C - 3},${C} L${C - 2},64 L${C},54 L${C + 2},64 L${C + 3},${C} Z" fill="url(#${id}-brass)" stroke="#3b2a10" stroke-width=".8"/><circle cx="${C}" cy="6" r="5.5" fill="#2a1a0c" stroke="#c9a24e"/></g>
    <circle cx="${C}" cy="${C}" r="13" fill="url(#${id}-brass)" stroke="#3b2a10"/>
  </svg>`;
}

function wheelSVG() {
  const spokes = [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<g transform="rotate(${a})"><path fill="url(#hw)" d="M-3.4-18L-5-34L-3-40L-5.2-50H5.2L3-40L5-34L3.4-18Z"/><path fill="${a ? 'url(#hw)' : '#e8d08a'}" d="M-4-64H4L3-69C7-74 6.4-84 4-91C3-95-3-95-4-91C-6.4-84-7-74-3-69Z"/></g>`).join('');
  return `<svg class="wheel" width="152" height="152" viewBox="-96 -96 192 192" role="img" aria-label="Ship's wheel"><defs>
    <linearGradient id="hw" x2="0" y2="1"><stop stop-color="#b9743a"/><stop offset=".5" stop-color="#85491f"/><stop offset="1" stop-color="#532b11"/></linearGradient>
    <radialGradient id="hb" cx=".35" cy=".3"><stop stop-color="#fff0c2"/><stop offset=".5" stop-color="#d9a94f"/><stop offset="1" stop-color="#8a5f20"/></radialGradient></defs>
    <circle r="95" fill="transparent"/>
    <g class="rot"><circle r="57" fill="none" stroke="#2e1708" stroke-width="17"/><circle r="57" fill="none" stroke="#8d5128" stroke-width="14.5"/>
      <circle r="63.5" fill="none" stroke="#e2b865" stroke-width="1.6"/><circle r="50.5" fill="none" stroke="#e2b865" stroke-width="1.6"/>${spokes}<circle r="20" fill="url(#hb)" stroke="#5d3c12" stroke-width="1.5"/></g></svg>`;
}

function helmIndicatorSVG() {
  let ticks = '';
  for (let d = -40; d <= 40; d += 10) {
    const a = ((d * 1.6 - 90) * Math.PI) / 180;
    ticks += `<line x1="${(80 + 40 * Math.cos(a)).toFixed(1)}" y1="${(52 + 40 * Math.sin(a)).toFixed(1)}" x2="${(80 + 47 * Math.cos(a)).toFixed(1)}" y2="${(52 + 47 * Math.sin(a)).toFixed(1)}" stroke="#ffe6a8" stroke-width="${d === 0 ? 2 : 1}"/>`;
    if (d !== 0 && Math.abs(d) % 20 === 0) ticks += `<text x="${(80 + 32 * Math.cos(a)).toFixed(1)}" y="${(52 + 32 * Math.sin(a) + 3).toFixed(1)}" font-size="9.5" fill="#e2c98f" text-anchor="middle">${Math.abs(d)}</text>`;
  }
  return `<svg width="160" height="58" viewBox="0 0 160 58">
    <path d="M24,52 A56,56 0 0 1 136,52" fill="#120c06" stroke="#6b5230"/>
    <path d="M80,52 L80,4" stroke="#1a1209"/>
    <text x="29" y="49" font-size="9" fill="#ff7a5a">Port</text><text x="131" y="49" font-size="9" text-anchor="end" fill="#5fe07c">Stbd</text>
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
  private said: Record<EngineSide, HTMLElement>;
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
    const tele = (name: string, id: string, r: string) => `<div class="unit"><div class="cap">${name} engine</div>${telegraphSVG(id)}<div class="said" data-o="${id}"><b>Stop</b><span class="readout" data-r="${r}">0 rpm</span></div></div>`;
    el.innerHTML = `
      ${tele('Port', 'tele-port', 'rpmP')}
      <div class="unit">
        <div class="cap">Helm</div>${helmIndicatorSVG()}
        ${wheelSVG()}
        <div class="said order">Midships</div>
      </div>
      ${tele('Starboard', 'tele-stbd', 'rpmS')}
      <div class="instr">
        <div class="hdg"><span class="cap">Compass</span><span class="readout" data-r="hdg">000°</span></div>
        <svg width="260" height="40" viewBox="0 0 221 34" style="background:#120c06;border:1px solid #6b5230;border-radius:4px;box-sizing:border-box">
          <g class="card"></g>
          <path d="M110.5,0 L106.5,7 L114.5,7 Z" fill="#ff5030"/>
        </svg>
        <div class="two">
          <div class="unit"><div class="cap">List</div>
            <svg width="118" height="62" viewBox="0 0 110 58">
              <path d="M8,8 A48,48 0 0 0 102,8 Z" fill="#120c06" stroke="#6b5230"/>
              ${[-30, -20, -10, 0, 10, 20, 30].map((d) => { const a = ((90 + d) * Math.PI) / 180; return `<line x1="${(55 + 40 * Math.cos(a)).toFixed(1)}" y1="${(8 + 40 * Math.sin(a)).toFixed(1)}" x2="${(55 + 46 * Math.cos(a)).toFixed(1)}" y2="${(8 + 46 * Math.sin(a)).toFixed(1)}" stroke="#ffe6a8"/>`; }).join('')}
              <g class="pend"><line x1="55" y1="8" x2="55" y2="46" stroke="#ffcf4a" stroke-width="2"/><circle cx="55" cy="45" r="3.4" fill="#ffcf4a"/></g>
              <circle cx="55" cy="8" r="3" fill="#c9a24e"/>
            </svg>
            <div class="readout" data-r="heel">0.0°</div></div>
          <dl><dt>Speed</dt><dd class="readout" data-r="spd">0.0 kn</dd><dt>Turbine</dt><dd class="readout" data-r="rpmT">0 rpm</dd><dt>Steam</dt><dd class="readout" data-r="steam">100 %</dd></dl>
        </div>
        <div class="btns">
          <button class="btn" data-b="doors">Watertight doors<small><span class="lamp green"></span><span class="st">Open</span></small></button>
          <button class="btn" data-b="whistle">Sound the horn<small></small></button>
        </div>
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
        card += `<text x="${x}" y="16" font-size="${lbl.length === 1 ? 13 : 10}" fill="${lbl === 'N' ? '#ff5030' : '#ffe6a8'}" text-anchor="middle">${lbl}</text>`;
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
    this.said = { port: q('[data-o="tele-port"]'), starboard: q('[data-o="tele-stbd"]') };
    this.doorBtn = q('[data-b="doors"]');
    this.doorLamp = this.doorBtn.querySelector('.lamp') as HTMLSpanElement;
    this.doorBtn.addEventListener('click', () => this.onDoors?.(!this.doorsOpen()));
    this.whistleBtn = q('[data-b="whistle"]');
    this.whistleBtn.addEventListener('pointerdown', () => this.onWhistle?.(true));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) this.whistleBtn.addEventListener(ev, () => this.onWhistle?.(false));
    const fit = () => this.el.style.setProperty('--ui-scale', (settings.data.accessibility.uiScale * Math.min(1, window.innerWidth / 1010, Math.max(0.75, window.innerHeight / 720))).toFixed(3));
    settings.onChange(() => { fit(); this.whistleBtn.lastElementChild!.textContent = `Hold, or hold ${keyFor('whistle')}`; });
    window.addEventListener('resize', fit);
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
      if (t.last !== e.order) {
        t.last = e.order;
        const i = ORDERS.findIndex((o) => o.key === e.order);
        t.handle.setAttribute('transform', `rotate(${dialAngle(i)} ${C} ${C})`);
        t.svg.querySelectorAll('.sector').forEach((s, k) => s.classList.toggle('ordered', k === i));
        this.said[side].firstElementChild!.textContent = ORDER_TEXT[e.order][1];
      }
      this.said[side].classList.toggle('wait', e.order !== e.answered);
      if (t.lastReply !== e.answered) {
        const first = t.lastReply === '';
        t.lastReply = e.answered;
        t.reply.setAttribute('transform', `rotate(${dialAngle(ORDERS.findIndex((o) => o.key === e.answered))} ${C} ${C})`);
        if (!first) this.onRing?.(side, true);
      }
    }
  }

  update(speedKn: number, headingDeg: number, heelDeg: number) {
    const pr = this.phys.propulsion;
    const wheelDeg = (pr.helmCommand / machinery.rudder.maxAngleDeg) * 720;
    this.wheelRot.setAttribute('transform', `rotate(${wheelDeg.toFixed(1)})`);
    this.helmCmd.setAttribute('transform', `rotate(${(pr.helmCommand * 1.6).toFixed(1)} 80 52)`);
    this.helmAct.setAttribute('transform', `rotate(${(pr.rudderAngle * 1.6).toFixed(1)} 80 52)`);
    this.orderText.textContent = Bridge.helmOrder(pr.helmCommand, settings.data.physics.helmOrders);
    this.compass.setAttribute('transform', `translate(${(110.5 - headingDeg * 2).toFixed(1)} 0)`);
    this.compassText.textContent = `${String(Math.round(headingDeg) % 360).padStart(3, '0')}°`;
    this.clino.setAttribute('transform', `rotate(${clamp(heelDeg, -40, 40).toFixed(2)} 55 8)`);
    const r = this.readouts;
    r.heel.textContent = `${Math.abs(heelDeg).toFixed(1)}° ${heelDeg > 0.05 ? 'stbd' : heelDeg < -0.05 ? 'port' : ''}`;
    r.rpmP.textContent = `${pr.engines.port.rpm.toFixed(0)} rpm`;
    r.rpmS.textContent = `${pr.engines.starboard.rpm.toFixed(0)} rpm`;
    r.rpmT.textContent = `${pr.turbineRpm.toFixed(0)} rpm`;
    r.spd.textContent = `${speedKn.toFixed(1)} kn`;
    r.steam.textContent = pr.fault() ? 'None' : `${(pr.steamAvailable * 100).toFixed(0)} %`;
    const open = this.doorsOpen();
    this.doorLamp.className = `lamp ${open ? 'green' : 'red'}`;
    this.doorBtn.querySelector('.st')!.textContent = open ? 'Open' : 'Closed';
  }
}
