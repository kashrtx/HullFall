import { ShaftIndicator, shaftFace, type BladeState, type Shaft } from './ShaftIndicator';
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

/** Mahogany for the panel: grain drawn by the browser, once. */
const WOOD = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='640' height='260'><filter id='g' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='0.00625 0.1077' numOctaves='4' seed='7' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0.42  0 0 0 0 0.2  0 0 0 0 0.09  0.9 0.5 0 0 -0.28'/></filter><rect width='100%' height='100%' fill='#3a1d0f'/><rect width='100%' height='100%' filter='url(#g)'/></svg>`)}")`;

const CSS = `
#bridge { position: fixed; left: 50%; bottom: 10px; transform: translateX(-50%) scale(var(--ui-scale,1)); transform-origin: 50% 100%;
  display: grid; grid-template-columns: 212px 206px 212px 296px; grid-template-rows: auto 51px; column-gap: 12px; row-gap: 11px;
  width: max-content; padding: 17px 22px; z-index: 6; user-select: none; box-sizing: border-box;
  background: radial-gradient(ellipse at 50% 0%,#a866382e,transparent 62%),linear-gradient(#200b04a8,#100502db), ${WOOD} center / 460px 360px;
  border: 1px solid #100804; border-radius: 15px;
  box-shadow: 0 12px 32px #000c, inset 0 0 0 2px #513412, inset 0 0 0 3px #ffe4a0, inset 0 0 0 5px #88602f,
   inset 0 0 0 7px #230e07, inset 0 0 0 8px #ab864d, inset 0 0 22px 9px #000a;
  font-family: Georgia, 'Times New Roman', serif; color: #f3e6c8; }
#bridge::before, #bridge::after { content: ''; position: absolute; top: 9px; bottom: 9px; width: 7px; pointer-events: none;
  background: radial-gradient(circle at 50% 3.5px, #f7e3a8 0 1.2px, #a57e36 1.3px 3.2px, rgba(0,0,0,.55) 3.3px 4px, transparent 4.1px), radial-gradient(circle at 50% calc(100% - 3.5px), #f7e3a8 0 1.2px, #a57e36 1.3px 3.2px, rgba(0,0,0,.55) 3.3px 4px, transparent 4.1px); }
#bridge::before { left: 9px; } #bridge::after { right: 9px; }
#bridge .unit { display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 5px; }
#bridge .cap { font: bold 12px Georgia, serif; letter-spacing: .15em; text-transform: uppercase; color: #e8cf96; white-space: nowrap; text-shadow: 0 1px 0 rgba(0,0,0,.8), 0 -1px 0 rgba(255,235,190,.12); }
#bridge svg { display: block; overflow: visible; }
#bridge .tele { cursor: pointer; filter: drop-shadow(0 5px 6px rgba(0,0,0,.6)); }
#bridge .tele text { font-family: Georgia, 'Times New Roman', serif; pointer-events: none; }
#bridge .tele .glass, #bridge .tele .handle, #bridge .tele .reply, #bridge .tele .boss { pointer-events: none; }
#bridge .sector { fill: transparent; transition: fill .2s; } #bridge .sector:hover { fill: rgba(190,140,40,.24); } #bridge .sector.ordered { fill: url(#tele-lit); }
#bridge .tele .handle, #bridge .tele .reply { transition: transform .32s cubic-bezier(.3,1.5,.5,1); }
#bridge .said, #bridge .shaft, #bridge .instr {
  background: linear-gradient(115deg,#223634,#0b1a1a 65%,#132928);
  border-radius: 6px; box-shadow: 0 1px 0 #ecc78b61, 0 -1px 3px #000, inset 0 0 0 1px #120c06, inset 0 0 0 2px #bc9558, inset 0 0 8px 3px #0008;
}
#bridge .said { display: flex; justify-content: space-between; align-items: baseline; width: 100%; box-sizing: border-box; padding: 6px 10px;
  font-size: 14px; white-space: nowrap; color: #fff2d4; text-shadow: 0 1px 1px #000; }
#bridge .said b { font-weight: normal; } #bridge .said.wait b { color: #ffbd6d; }
#bridge .said.wait b:before { content: '◷ '; }
#bridge .said span, #bridge .readout { font-variant-numeric: tabular-nums; }
#bridge .said span { font-size: 13px; color: #efd09c; }
#bridge .order { justify-content: center; }
#bridge .instr { grid-column: 4; grid-row: 1/3; display: flex; flex-direction: column; gap: 8px; justify-content: space-between; padding: 10px 13px 13px; }
#bridge .plate { color: #f6d696; text-align: center; font: bold 15px Georgia,serif; letter-spacing: .18em; text-shadow: 0 2px 1px #000; padding: 0 0 6px; border-bottom: 3px double #b79254; }
#bridge .plate i { color: #d8b374; font-style: normal; font-size: 12px; }
#bridge .cap { display: flex; align-items: center; justify-content: center; gap: 6px; }
#bridge > .unit > .cap:before, #bridge > .unit > .cap:after { content: ''; height: 1px; width: 17px; background: #b08b51; box-shadow: 0 1px #000a; }
#bridge .shaft { display: flex; align-items: center; padding: 0 8px; gap: 7px; color: #f4dfb4; }
#bridge .shaft svg { width: 28px; fill: #cda258; flex-shrink: 0; filter: drop-shadow(0 2px 1px #000); }
#bridge .shaft .lost { fill: none; stroke: #ff8b72; stroke-dasharray: 2 2; }
#bridge .shaft .torn { fill: #df773e; }
#bridge .shaft div { flex: 1; display: grid; grid-template-columns: auto auto; align-items: baseline; gap: 3px 0; }
#bridge .shaft span { text-transform: uppercase; font: bold 10px Georgia,serif; letter-spacing: .06em; }
#bridge .shaft b { text-align: right; font: 12px Georgia,serif; color: #f6ead3; }
#bridge .shaft small { grid-column: 1/3; font: 12px Georgia,serif; white-space: nowrap; color: #d8d6c5; }
#bridge .shaft small:before { content: ''; display: inline-block; margin-right: 6px; width: 6px; height: 6px; border-radius: 50%; background: currentColor; box-shadow: 0 0 5px currentColor; }
#bridge [data-level="running"] small { color: #acf2c4; }
#bridge [data-level="caution"] small { color: #ffca72; }
#bridge [data-level="danger"] small { color: #ff9c82; }
#bridge [data-level="danger"] { background: linear-gradient(#441e17,#210d0a); }
#bridge .hdg { display: flex; justify-content: space-between; align-items: baseline; } #bridge .hdg .readout { font-size: 18px; color: #ffe9b4; text-shadow: 0 1px 0 #000; }
#bridge .gauge { border-radius: 5px; box-sizing: border-box; border: 1px solid #1c1206; background: linear-gradient(#f6efdc, #e2d7ba);
  box-shadow: 0 0 0 2px #b9914a, 0 0 0 3px #f0d79a, 0 0 0 4px #5b3f17, 0 3px 6px 4px rgba(0,0,0,.45), inset 0 3px 6px rgba(60,40,10,.45), inset 0 -1px 0 rgba(255,255,255,.6); margin: 4px; }
#bridge .two { display: grid; grid-template-columns: 108px 1fr; gap: 9px; align-items: center; }
#bridge .two .unit { gap: 3px; } #bridge .two .unit .readout { font-size: 13px; color: #ffe9b4; text-shadow: 0 1px 0 #000; }
#bridge dl { display: grid; grid-template-columns: auto 1fr; gap: 5px 8px; margin: 0; font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #dcc58e; align-items: center; }
#bridge dd { white-space: nowrap; margin: 0; text-align: right; font-size: 14px; letter-spacing: 0; text-transform: none; color: #201508; padding: 1px 7px; border-radius: 2px; border: 1px solid #2a1a0a; background: linear-gradient(#f4ecd6, #ddd1b2); box-shadow: inset 0 1px 0 rgba(255,255,255,.7), 0 1px 3px rgba(0,0,0,.5); }
#bridge .btns { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
#bridge .btn { cursor: pointer; font: 14px/1.2 Georgia, serif; color: #2a1a0c; text-shadow: 0 1px 0 rgba(255,240,200,.55); border: 1px solid #3d2a10; border-radius: 4px; padding: 7px 4px 6px; touch-action: none; white-space: nowrap;
  background: linear-gradient(175deg, #f6dfa0, #d4ae5e 38%, #b58f45 62%, #8f6c2e); box-shadow: inset 0 1px 0 rgba(255,250,225,.75), inset 0 -2px 3px rgba(70,45,10,.5), 0 2px 0 #4a3414, 0 4px 7px rgba(0,0,0,.55); }
#bridge .btn small { display: block; font-size: 12px; color: #4b3214; }
#bridge .btn.anchor { display:grid; justify-items:center; padding:2px; font-size:13px; }
#bridge .btn:hover { filter: brightness(1.07); } #bridge .btn:active { transform: translateY(2px); box-shadow: inset 0 2px 5px rgba(50,30,5,.6), 0 0 0 #4a3414, 0 1px 2px rgba(0,0,0,.5); }
#bridge .btn:focus-visible { outline: 2px solid #fff0c8; outline-offset: 2px; }
#bridge .lamp { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #3a2a1a; border: 1px solid #1a0f04; margin-right: 5px; vertical-align: -1px; box-shadow: inset 0 1px 1px rgba(255,255,255,.5); }
#bridge .lamp.red { background: radial-gradient(circle at 35% 30%, #ffb09a, #f02a10 55%, #8a1004); box-shadow: 0 0 7px #ff3a1a; } #bridge .lamp.green { background: radial-gradient(circle at 35% 30%, #d2ffd8, #2fd650 55%, #0d7a25); box-shadow: 0 0 7px #4cff6a; }
#bridge .wheel { cursor: grab; touch-action: none; filter: drop-shadow(0 5px 5px rgba(0,0,0,.6)); } #bridge .wheel:active { cursor: grabbing; }
@media (prefers-reduced-motion: reduce) { #bridge .tele .handle, #bridge .tele .reply { transition: none; } }
`;

/** The dial's middle, its white face, and the ring the pointers turn in. */
const C = 108, FACE = 96, RING = 58;

function telegraphSVG(id: string) {
  const at = (deg: number, r: number) => { const a = ((deg - 90) * Math.PI) / 180; return `${(C + r * Math.cos(a)).toFixed(1)},${(C + r * Math.sin(a)).toFixed(1)}`; };
  let sectors = '', labels = '', screws = '';
  ORDERS.forEach((o, i) => {
    const a = dialAngle(i), [lines] = ORDER_TEXT[o.key];
    sectors += `<path class="sector" data-i="${i}" d="M${at(a - SPAN / 2, RING)} L${at(a - SPAN / 2, FACE)} A${FACE},${FACE} 0 0 1 ${at(a + SPAN / 2, FACE)} L${at(a + SPAN / 2, RING)} A${RING},${RING} 0 0 0 ${at(a - SPAN / 2, RING)} Z" stroke="#443627" stroke-width=".7"><title>${ORDER_TEXT[o.key][1]}</title></path>`;
    const astern = o.rpm < 0 || o.key === 'STAND_BY_ASTERN';
    // Along the rim, and never upside down.
    const turned = Math.abs(a) > 100, [x, y] = at(a, 78).split(',');
    const size = o.key === 'STOP' ? 12 : lines.length > 1 ? 9.2 : 10.7;
    labels += `<g transform="translate(${x} ${y}) rotate(${turned ? a + 180 : a})" font-size="${size}" font-weight="bold" letter-spacing=".3" text-anchor="middle" fill="${astern ? '#9a0e0e' : '#14100b'}">${
      lines.map((t, k) => `<text y="${((k - (lines.length - 1) / 2) * size * 1.02 + size * 0.35).toFixed(1)}">${t}</text>`).join('')}</g>`;
  });
  for (const a of [15, 45, 75, 105, 135, 165, 195, 225, 255, 285, 315, 345]) {
    const [x, y] = at(a, 102).split(',');
    screws += `<g transform="translate(${x} ${y}) rotate(${a * 1.7})"><circle r="2.6" fill="url(#${id}-boss)" stroke="#3b2a10" stroke-width=".5"/><path d="M-2,0H2" stroke="#3b2a10" stroke-width=".8"/></g>`;
  }
  const lit = id === 'tele-port' ? `<radialGradient id="tele-lit" gradientUnits="userSpaceOnUse" cx="${C}" cy="${C}" r="${FACE}"><stop offset=".55" stop-color="#ffe8a1"/><stop offset="1" stop-color="#e9bf61"/></radialGradient>` : '';
  return `<svg class="tele" id="${id}" tabindex="0" width="212" height="212" viewBox="0 0 216 216" role="slider" aria-valuemin="0" aria-valuemax="10" aria-label="${id === 'tele-port' ? 'Port' : 'Starboard'} engine telegraph" >
    <defs>${lit}
    <linearGradient id="${id}-rim" x1=".2" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".22" stop-color="#d9b25c"/><stop offset=".5" stop-color="#9c7630"/><stop offset=".72" stop-color="#c79f4c"/><stop offset="1" stop-color="#5a3f14"/></linearGradient>
    <linearGradient id="${id}-bevel" x1=".2" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#4a3410"/><stop offset=".5" stop-color="#a8833a"/><stop offset="1" stop-color="#ffeeb8"/></linearGradient>
    <radialGradient id="${id}-boss" cx="35%" cy="30%"><stop offset="0" stop-color="#fff2c0"/><stop offset=".5" stop-color="#cba452"/><stop offset="1" stop-color="#6e4f1c"/></radialGradient>
    <radialGradient id="${id}-enamel" cx="50%" cy="46%" r="56%"><stop offset="0" stop-color="#fffef8"/><stop offset=".7" stop-color="#f3eddc"/><stop offset="1" stop-color="#cfc5a8"/></radialGradient>
    <linearGradient id="${id}-lever" x1="0" x2="1"><stop offset="0" stop-color="#7a5a22"/><stop offset=".35" stop-color="#ffeeb8"/><stop offset=".6" stop-color="#c79f4c"/><stop offset="1" stop-color="#5a3f14"/></linearGradient>
    <radialGradient id="${id}-knob" cx="38%" cy="30%"><stop offset="0" stop-color="#a8683a"/><stop offset=".6" stop-color="#4a2410"/><stop offset="1" stop-color="#1f0d04"/></radialGradient>
    <linearGradient id="${id}-shine" x1=".15" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".4" stop-color="#fff" stop-opacity=".07"/><stop offset=".62" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <filter id="${id}-drop" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="1.2" dy="2.2" stdDeviation="1.4" flood-color="#000" flood-opacity=".5"/></filter>
    <path id="${id}-l" d="M${at(-130, 43)} A43,43 0 0 1 ${at(-15, 43)}"/><path id="${id}-r" d="M${at(15, 43)} A43,43 0 0 1 ${at(130, 43)}"/></defs>
    <circle cx="${C}" cy="${C}" r="107" fill="url(#${id}-rim)" stroke="#2c1e08" stroke-width="1.2"/>
    <circle cx="108" cy="108" r="104" fill="none" stroke="url(#${id}-bevel)" stroke-width="3.5"/>
    <circle cx="108" cy="108" r="106" fill="none" stroke="#fff0b5" stroke-width=".6"/>
    <circle cx="${C}" cy="${C}" r="105.4" fill="none" stroke="#3a2a0e" stroke-opacity=".55" stroke-width="1.6" stroke-dasharray="1 1.6"/>
    <circle cx="${C}" cy="${C}" r="${FACE + 2.2}" fill="url(#${id}-bevel)"/>
    <circle cx="${C}" cy="${C}" r="${FACE}" fill="url(#${id}-enamel)" stroke="#231808" stroke-width="1.2"/>
    <path d="M108 12 A96 96 0 0 0 83.15 200.73 L92.99 164.02 A58 58 0 0 1 108 50Z" fill="#a3402910"/>
    ${sectors}
    <g pointer-events="none">${labels}</g>
    <circle cx="108" cy="108" r="100" stroke="#fff2c2" fill="none" stroke-opacity=".7" stroke-width=".8"/>
    <circle cx="108" cy="108" r="55.7" stroke="#58452b" fill="none" stroke-width=".65"/>
    <circle cx="108" cy="108" r="53.8" stroke="#655643" fill="none" stroke-width=".7" stroke-dasharray=".6 2.22"/>
    <path d="M72.53 137.76 A46.3 46.3 0 0 1 96.02 63.28" fill="none" stroke="#92251c" stroke-width="13"/>
    <path d="M119.98 63.28 A46.3 46.3 0 0 1 143.47 137.76" fill="none" stroke="#182420" stroke-width="13"/>
    <circle cx="108" cy="108" r="38" fill="none" stroke="#866438" stroke-width=".65"/>
    <circle cx="108" cy="108" r="36.6" fill="none" stroke="#866438" stroke-width=".4"/>
    <path d="M108 173l2.7 8.2h8.6l-7 5 2.7 8.2-7-5.1-7 5.1 2.7-8.2-7-5h8.6Z" fill="#993022"/>
    <circle cx="${C}" cy="${C}" r="${RING}" fill="none" stroke="#1d1a16" stroke-width="1.6"/>
    <g font-size="9.5" font-weight="bold" letter-spacing="1.7" text-anchor="middle"><text fill="#fff8e8"><textPath href="#${id}-l" startOffset="50%">ASTERN</textPath></text><text fill="#fff8e8"><textPath href="#${id}-r" startOffset="50%">AHEAD</textPath></text></g>
    <text x="${C}" y="133" font-size="5.8" letter-spacing=".5" text-anchor="middle" fill="#3a3226">J. W. RAY &amp; CO.</text><text x="108" y="140" font-size="4.6" letter-spacing="1.2" text-anchor="middle">LIVERPOOL</text>
    ${screws}
    <g class="reply" style="transform-origin:108px 108px" filter="url(#${id}-drop)">
      <path d="M105 110L105 69L98 69L108 47L118 69L111 69L111 110Z" fill="#a01b15" stroke="#4c0606" stroke-width=".7"/>
    </g>
    <g class="handle" style="transform-origin:108px 108px" filter="url(#${id}-drop)">
      <path d="M102 115L104 57L93 50L82 15L99 9H117L134 15L123 50L112 57L114 115Z M94.5 48H121.5L130 16H86Z" fill-rule="evenodd" fill="url(#${id}-lever)" stroke="#3b2a10" stroke-width=".7"/>
      <path d="M108 10V1" stroke="#513715" stroke-width="9"/>
      <rect x="95" y="-4" width="26" height="11" rx="5" fill="url(#${id}-knob)" stroke="#1e0d04"/>
      <path d="M99 -1H117" stroke="#f4d8aa" stroke-opacity=".5" stroke-linecap="round" stroke-width="1.5"/>
      <rect x="102" y="8" width="12" height="6" rx="1" fill="url(#${id}-lever)" stroke="#422a0d"/>
    </g>
    <g class="boss"><circle cx="${C}" cy="${C}" r="14.5" fill="url(#${id}-rim)" stroke="#2c1e08"/><circle cx="${C}" cy="${C}" r="9.5" fill="url(#${id}-boss)" stroke="#4a3410" stroke-width=".8"/><path d="M${C - 5},${C - 2.5} L${C + 5},${C + 2.5}" stroke="#3b2a10" stroke-width="1.5"/></g>
    <path class="glass" d="M${at(-78, FACE - 2)} A${FACE - 2},${FACE - 2} 0 0 1 ${at(62, FACE - 2)} A150,150 0 0 0 ${at(-78, FACE - 2)} Z" fill="url(#${id}-shine)"/>
  </svg>`;
}

function wheelSVG() {
  const spokes = [0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<g transform="rotate(${a})"><path fill="url(#hw)" stroke="#2a1206" stroke-width=".6" d="M-3.4-18L-5-34L-3-40L-5.2-50H5.2L3-40L5-34L3.4-18Z"/><path fill="${a ? 'url(#hw)' : 'url(#hk)'}" stroke="#2a1206" stroke-width=".6" d="M-4-64H4L3-69C7-74 6.4-84 4-91C3-95-3-95-4-91C-6.4-84-7-74-3-69Z"/><path d="M-1.6-72C-3-78-2.6-85-1.2-90" stroke="#fff" stroke-opacity=".28" stroke-width="1.1" fill="none"/></g>`).join('');
  return `<svg class="wheel" width="144" height="144" viewBox="-96 -96 192 192" role="img" aria-label="Ship's wheel"><defs>
    <linearGradient id="hw" x1="0" x2="1"><stop stop-color="#4a230d"/><stop offset=".3" stop-color="#b9743a"/><stop offset=".55" stop-color="#8c4f24"/><stop offset="1" stop-color="#3d1c0a"/></linearGradient>
    <linearGradient id="hk" x1="0" x2="1"><stop stop-color="#8a6a26"/><stop offset=".3" stop-color="#fff0c2"/><stop offset=".6" stop-color="#d9a94f"/><stop offset="1" stop-color="#6e4f1c"/></linearGradient>
    <radialGradient id="hr" r=".5"><stop offset=".76" stop-color="#3d1c0a"/><stop offset=".84" stop-color="#a8683a"/><stop offset=".9" stop-color="#c98a52"/><stop offset=".96" stop-color="#8c4f24"/><stop offset="1" stop-color="#3d1c0a"/></radialGradient>
    <radialGradient id="hb" cx=".35" cy=".3"><stop stop-color="#fff4cc"/><stop offset=".5" stop-color="#d9a94f"/><stop offset="1" stop-color="#7a5318"/></radialGradient></defs>
    <circle r="95" fill="transparent"/>
    <g class="rot"><path fill="url(#hr)" fill-rule="evenodd" stroke="#241005" stroke-width=".8" d="M-65.5,0a65.5,65.5 0 1,0 131,0a65.5,65.5 0 1,0 -131,0Z M-48.5,0a48.5,48.5 0 1,1 97,0a48.5,48.5 0 1,1 -97,0Z"/>
      <circle r="63" fill="none" stroke="#f0cf82" stroke-width="1.7"/><circle r="51" fill="none" stroke="#f0cf82" stroke-width="1.7"/><circle r="57" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="3"/>${spokes}
      <circle r="21" fill="url(#hk)" stroke="#4a3410" stroke-width="1"/><circle r="16.5" fill="url(#hb)" stroke="#5d3c12" stroke-width="1"/><circle r="5" fill="url(#hk)" stroke="#4a3410" stroke-width=".7"/></g></svg>`;
}

function helmIndicatorSVG() {
  let ticks = '';
  for (let d = -40; d <= 40; d += 5) {
    const a = ((d * 1.6 - 90) * Math.PI) / 180, big = d % 10 === 0;
    ticks += `<line x1="${(80 + (big ? 39 : 42.5) * Math.cos(a)).toFixed(1)}" y1="${(52 + (big ? 39 : 42.5) * Math.sin(a)).toFixed(1)}" x2="${(80 + 47 * Math.cos(a)).toFixed(1)}" y2="${(52 + 47 * Math.sin(a)).toFixed(1)}" stroke="#1c1610" stroke-width="${d === 0 ? 2 : big ? 1.1 : 0.6}"/>`;
    if (d !== 0 && Math.abs(d) % 20 === 0) ticks += `<text x="${(80 + 31 * Math.cos(a)).toFixed(1)}" y="${(52 + 31 * Math.sin(a) + 3).toFixed(1)}" font-size="9.5" font-weight="bold" fill="#1c1610" text-anchor="middle">${Math.abs(d)}</text>`;
  }
  const arc = (r: number) => `M${80 - r},52 A${r},${r} 0 0 1 ${80 + r},52`;
  return `<svg width="160" height="58" viewBox="0 0 160 58"><defs>
    <linearGradient id="hi-rim" x1=".2" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".4" stop-color="#b9914a"/><stop offset="1" stop-color="#5a3f14"/></linearGradient>
    <radialGradient id="hi-face" cx=".5" cy="1" r="1"><stop offset="0" stop-color="#fffef8"/><stop offset="1" stop-color="#ddd3b6"/></radialGradient></defs>
    <path d="${arc(59)} Z" fill="url(#hi-rim)" stroke="#2c1e08" filter="drop-shadow(0 2px 2px rgba(0,0,0,.5))"/>
    <path d="${arc(54.5)} Z" fill="url(#hi-face)" stroke="#231808"/>
    <path d="M27,52 A53,53 0 0 1 80,-1" fill="none" stroke="#b01818" stroke-opacity=".5" stroke-width="2.5"/><path d="M80,-1 A53,53 0 0 1 133,52" fill="none" stroke="#17803a" stroke-opacity=".55" stroke-width="2.5"/>
    <text x="31" y="49" font-size="8.5" font-weight="bold" fill="#9a0e0e">PORT</text><text x="129" y="49" font-size="8.5" font-weight="bold" text-anchor="end" fill="#0f6a2c">STBD</text>
    ${ticks}
    <g class="cmd"><line x1="80" y1="52" x2="80" y2="10" stroke="#6b5a3a" stroke-width="1.2" stroke-dasharray="2 2"/></g>
    <g class="act" filter="drop-shadow(1px 1.5px 1px rgba(0,0,0,.45))"><path d="M78.4,52 L80,11 L81.6,52 Z" fill="#14100b"/></g>
    <circle cx="80" cy="52" r="4.6" fill="url(#hi-rim)" stroke="#2c1e08" stroke-width=".7"/>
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
  private anchorBtns: HTMLButtonElement[];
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

  private fit = () => {
    const { offsetWidth: width, offsetHeight: height } = this.el;
    if (width && height) {
      const scale = Math.min(settings.data.accessibility.uiScale, (window.innerWidth - 12) / width, (window.innerHeight - 48) / height);
      this.el.style.setProperty('--ui-scale', String(Math.max(0.1, scale)));
    }
  };
  private shafts: Record<Shaft, ShaftIndicator>;

  constructor(private phys: ShipPhysics, private screw: (key: Shaft) => BladeState) {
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
        <div class="plate"><i>✦</i> ${phys.p.name.replace('RMS ', 'R.M.S. ').toUpperCase()} <i>✦</i></div>
        <div class="hdg"><span class="cap">Compass</span><span class="readout" data-r="hdg">000°</span></div>
        <svg class="gauge" width="262" height="40" viewBox="0 0 221 34" style="overflow:hidden">
          <g class="card"></g>
          <path d="M110.5,34 V9" stroke="#b01818" stroke-width="1"/><path d="M110.5,9 L106.2,0 L114.8,0 Z" fill="#b01818"/>
        </svg>
        <div class="two">
          <div class="unit"><div class="cap">List</div>
            <svg width="108" height="57" viewBox="0 0 110 58">
              <path d="M3,6 A52,52 0 0 0 107,6 Z" fill="url(#hi-rim)" stroke="#2c1e08" filter="drop-shadow(0 2px 2px rgba(0,0,0,.5))"/><path d="M7.5,8 A47.5,47.5 0 0 0 102.5,8 Z" fill="#f1ead6" stroke="#231808"/>
              ${[-30, -20, -10, 0, 10, 20, 30].map((d) => { const a = ((90 + d) * Math.PI) / 180; return `<line x1="${(55 + 40 * Math.cos(a)).toFixed(1)}" y1="${(8 + 40 * Math.sin(a)).toFixed(1)}" x2="${(55 + 46 * Math.cos(a)).toFixed(1)}" y2="${(8 + 46 * Math.sin(a)).toFixed(1)}" stroke="#1c1610" stroke-width="${d ? 0.9 : 1.8}"/>`; }).join('')}
              <g class="pend" filter="drop-shadow(1px 1.5px 1px rgba(0,0,0,.4))"><line x1="55" y1="8" x2="55" y2="40" stroke="#6e4f1c" stroke-width="1.6"/><circle cx="55" cy="42" r="4.4" fill="url(#hb)" stroke="#4a3410" stroke-width=".7"/></g>
              <circle cx="55" cy="8" r="3.4" fill="url(#hi-rim)" stroke="#2c1e08" stroke-width=".6"/>
            </svg>
            <div class="readout" data-r="heel">0.0°</div></div>
          <dl><dt>Speed</dt><dd class="readout" data-r="spd">0.0 kn</dd><dt>Turbine</dt><dd class="readout" data-r="rpmT">0 rpm</dd><dt>Steam</dt><dd class="readout" data-r="steam">100 %</dd></dl>
        </div>
        <div class="btns"><button class="btn anchor portAnchor" title="Port anchor · stops both engines · 330 m chain"><span>Drop port</span><small>Stowed</small></button><button class="btn anchor starAnchor" title="Starboard anchor · stops both engines · 330 m chain"><span>Drop stbd</span><small>Stowed</small></button></div>
        <div class="btns">
          <button class="btn" data-b="doors">Watertight doors<small><span class="lamp green"></span><span class="st">Open</span></small></button>
          <button class="btn" data-b="whistle">Steam whistle<small></small></button>
        </div>
      </div>
      ${shaftFace('port')}${shaftFace('centre')}${shaftFace('starboard')}`;
    document.body.appendChild(el);
    const q = <T extends Element>(s: string) => el.querySelector(s) as T;
    this.shafts = {
      port: new ShaftIndicator(q('[data-shaft="port"]')),
      centre: new ShaftIndicator(q('[data-shaft="centre"]')),
      starboard: new ShaftIndicator(q('[data-shaft="starboard"]')),
    };
    this.tele = {
      port: { svg: q('#tele-port'), handle: q('#tele-port .handle'), reply: q('#tele-port .reply'), last: '', lastReply: '' },
      starboard: { svg: q('#tele-stbd'), handle: q('#tele-stbd .handle'), reply: q('#tele-stbd .reply'), last: '', lastReply: '' },
    };
    for (const side of ['port', 'starboard'] as EngineSide[]) {
      const t = this.tele[side];
      t.svg.addEventListener('keydown', e => {
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Home') this.ring(side, 'STOP');
        else this.notch(side, e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1);
      });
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
      card += `<line x1="${x}" y1="34" x2="${x}" y2="${big ? 20 : d % 10 === 0 ? 25 : 28}" stroke="#1c1610" stroke-width="${big ? 1.3 : 0.7}"/>`;
      if (big) {
        const n = ((d % 360) + 360) % 360;
        const lbl = ({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' } as Record<number, string>)[n] ?? String(n).padStart(3, '0');
        card += `<text x="${x}" y="16" font-size="${lbl.length === 1 ? 13 : 10}" font-weight="bold" fill="${lbl === 'N' ? '#b01818' : '#1c1610'}" text-anchor="middle">${lbl}</text>`;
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
    this.anchorBtns = [q('.portAnchor'),q('.starAnchor')];
    this.anchorBtns.forEach((btn,i) => btn.onclick = () => {
      const a = i ? this.phys.starboardAnchor : this.phys.anchor;
      a.deployed = !a.deployed;
      if (a.deployed) { this.ring('port', 'STOP'); this.ring('starboard', 'STOP'); }
    });
    this.doorBtn = q('[data-b="doors"]');
    this.doorLamp = this.doorBtn.querySelector('.lamp') as HTMLSpanElement;
    this.doorBtn.addEventListener('click', () => this.onDoors?.(!this.doorsOpen()));
    this.whistleBtn = q('[data-b="whistle"]');
    this.whistleBtn.addEventListener('pointerdown', () => this.onWhistle?.(true));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) this.whistleBtn.addEventListener(ev, () => this.onWhistle?.(false));
    settings.onChange(() => { this.fit(); this.whistleBtn.lastElementChild!.textContent = `Hold or press ${keyFor('whistle')}`; });
    window.addEventListener('resize', this.fit);
  }

  private doorsOpen() { return this.phys.flooding.doors.some((d) => d.open && !d.rupture); }

  set visible(v: boolean) { this.el.style.display = v ? '' : 'none'; if (v) this.fit(); }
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
        t.svg.setAttribute('aria-valuenow', String(i));
        t.svg.setAttribute('aria-valuetext', ORDER_TEXT[e.order][1]);
        t.handle.style.transform = `rotate(${dialAngle(i)}deg)`;
        t.svg.querySelectorAll('.sector').forEach((s, k) => s.classList.toggle('ordered', k === i));
        this.said[side].firstElementChild!.textContent = ORDER_TEXT[e.order][1];
      }
      this.said[side].classList.toggle('wait', e.order !== e.answered);
      if (t.lastReply !== e.answered) {
        const first = t.lastReply === '';
        t.lastReply = e.answered;
        t.reply.style.transform = `rotate(${dialAngle(ORDERS.findIndex((o) => o.key === e.answered))}deg)`;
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
    const fault = pr.fault();
    for (const key of ['port', 'centre', 'starboard'] as const) {
      const rpm = key === 'centre' ? pr.turbineRpm : pr.engines[key].rpm;
      const driven = key === 'centre' ? pr.turbineEngaged : !fault && Math.abs(rpm) > 0.5 && !!ORDERS.find(o => o.key === pr.engines[key].answered)?.rpm;
      this.shafts[key].update(this.screw(key), driven, rpm);
    }
    r.steam.textContent = fault ? 'None' : `${(pr.steamAvailable * 100).toFixed(0)} %`;
    this.anchorBtns.forEach((btn,i) => {
    const a = i ? this.phys.starboardAnchor : this.phys.anchor;
    btn.firstElementChild!.textContent = (a.deployed ? 'Weigh ' : 'Drop ') + (i ? 'stbd' : 'port');
    const state = a.deployed && a.status === 'Stowed' ? 'Lowering' : !a.deployed && a.length ? 'Weighing' : a.status;
    btn.lastElementChild!.textContent = state + (a.length ? ' · ' + Math.round(a.length) + ' m' : '');
    });
    const open = this.doorsOpen();
    this.doorLamp.className = `lamp ${open ? 'green' : 'red'}`;
    this.doorBtn.querySelector('.st')!.textContent = open ? 'Open' : 'Closed';
  }
}
