import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ShipEntity } from '../ship/ShipEntity';
import type { Pull } from '../ship/ShipPhysics';
import type { WaveField } from '../world/Waves';
import type { Effects } from '../render/Effects';
import type { WorldSounds } from '../audio/WorldSounds';
import { DEFAULT_ICE_ENERGY_PER_M } from '../sim/HullDamage';
import { v3 } from '../core/math';
import type { FittingHit } from '../render/cut/Fittings';
import { Thrown, type Ball } from '../render/Thrown';
import { inAperture } from '../render/ShipVisuals';
import { sceneNdc } from '../render/LensWarp';
import type { ObstacleView } from '../render/ObstacleView';
import type { ObjectParams, WorldObjects } from '../world/WorldObjects';
import type { Fleet } from '../world/Fleet';
import type { Liner } from '../ship/titanic/particulars';

export type ToolId = 'none' | 'hammer' | 'slicer' | 'explosion' | 'ice' | 'flood' | 'drain' | 'pull' | 'throw' | 'place';
export const TOOL_ORDER: ToolId[] = ['none', 'hammer', 'slicer', 'explosion', 'ice', 'flood', 'drain', 'pull', 'throw', 'place'];
const TOOL_INFO: Record<ToolId, { icon: string; name: string; help: string }> = {
  none: { icon: '<path d="M4 8h3.5l2-3h5l2 3H20v11H4z"/><circle cx="12" cy="13" r="3.4"/>', name: 'Camera', help: 'No tool — drag to orbit; click any ship to see her condition.' },
  hammer: { icon: '<path d="M11 5l3-2.500 7.500 7.500L19 13zM14.500 8.500L4 19l1.500 1.500L16 10"/>', name: 'Hammer', help: 'Click the hull to strike; hold to keep hitting. Dents first, then rivet seams spring, then the plate tears. Boats, ventilators, davits and the like are knocked off; batter a funnel or mast and it comes down.' },
  slicer: { icon: '<circle cx="6" cy="6" r="2.700"/><circle cx="6" cy="18" r="2.700"/><path d="M8.300 7.500L21 17M8.300 16.500L21 7"/>', name: 'Slicer', help: 'Cuts everything the blade crosses as you drag: hull plating (across a bulkhead it opens both compartments), decks, deckhouses, boats, cranes, rails, wires, funnels, masts, the screws and the rudder. What is left hanging falls. Cut deck and both sides through and she parts there at once. Click a small fitting to snip it off.' },
  explosion: { icon: '<path d="M12 2l2 5.500L19.500 5l-2 5.500 4.500 2.700-5.200 1.300.7 6-4.700-3.500L8 21.500l-.5-6.200-5.500-.8 4.500-3.500L4 5.500l5.500 2z"/>', name: 'Explosion', help: 'Click to detonate a charge on (or off) the hull, on the deck or on a funnel or mast. Below the waterline it acts like a mine or torpedo. It dents and tears the plating, blows holes in the decks and houses, weakens the hull girder (big enough, and she breaks) and throws off whatever stands nearby.' },
  ice: { icon: '<path d="M4 14L8.500 5l3.500 3 3-4.500L20 14zM2 18h20M5 21h3M11 21h3M17 21h3"/>', name: 'Ice spur', help: 'Drag along the hull: an iceberg spur grinding past, springing seams along its track (the 1912 damage mode).' },
  flood: { icon: '<path d="M12 2.500v8M8.500 7.500l3.500 3.500 3.500-3.500M3 16c3-2.500 6 2.500 9 0s6 2.500 9 0M3 20.500c3-2.500 6 2.500 9 0s6 2.500 9 0"/>', name: 'Flood', help: 'Click the hull to pour water into that compartment; click again to stop.' },
  drain: { icon: '<path d="M12 11V3M8.500 6L12 2.500 15.500 6M3 16c3-2.500 6 2.500 9 0s6 2.500 9 0M3 20.500c3-2.500 6 2.500 9 0s6 2.500 9 0"/>', name: 'Drain', help: 'Click the hull to pump that compartment out; click again to stop.' },
  pull: { icon: '<circle cx="13" cy="4.500" r="2"/><path d="M13 6.500V15a5 5 0 0 1-10 0v-3l3 2.500"/>', name: 'Pull', help: 'Pliers on a winch: grab the hull (any piece of it) or anything on it and drag. Lift her by the bow and the weight aft bends the whole hull; past yield it stays bent, and working it up and down fatigues the steel until it cracks and snaps. Grab a sliced-off piece to lift it out and set it down elsewhere (Keep rope fast to leave it hanging). Funnels, masts, boats and fittings are torn off. Grab a thrown steel ball, even one lodged in her, and swing it: a wrecking ball.' },
  throw: { icon: '<circle cx="15.500" cy="12" r="5.700"/><path d="M3 7.500h5M2 12h5M3 16.500h5"/>', name: 'Throw', help: 'Click anywhere on her to throw a solid steel ball there along your line of sight; drag to turn the view. The plating crumples round it, everything built on it goes with it, she heels from the blow, and torn plates let the sea in. Into the bow, the side, a deck or a funnel: heavier and faster goes deeper. Icebergs and mines can be hit too.' },
  place: { icon: '<circle cx="12" cy="12" r="5"/><path d="M12 7V3M12 21v-4M7 12H3M21 12h-4M8.500 8.500L5.700 5.700M18.300 18.300l-2.800-2.800M15.500 8.500l2.800-2.800M5.700 18.300l2.800-2.800"/>', name: 'Place', help: 'Icebergs, mines and ships. Ships: click the sea and drag the way her bow is to point; drag a ship at sea to move her; click one to choose her, then set her speed and course. Icebergs and mines: Click the sea to put one there, drag one to move it, click one to take it away. Or have it put ahead of her, or a lot of them scattered about. They stay between visits. (Hammer, slicer, explosives, winch and thrown balls all work on ice.)' },
};

const CSS = `
#tools { position: fixed; left: 12px; top: 240px; z-index: 6; display: flex; gap: 8px; align-items: flex-start; font: 12px var(--ui-font); color: var(--ui-text); }
#tools .bar { display: grid; grid-auto-flow: column; grid-template-rows: repeat(var(--tool-rows, 10), auto); gap: 3px; padding: 5px; }
#tools .bar button { width: 62px; height: 43px; padding: 0; border-radius: 6px; border: 1px solid transparent; background: none; color: #e9dcc0; cursor: pointer; font-family: inherit; line-height: 1; position: relative; }
#tools .bar button:hover { background: var(--ui-btn); } #tools .bar button:focus-visible { outline: 2px solid var(--ui-brass); }
#tools .bar svg { display: block; width: 22px; height: 22px; margin: 0 auto; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linejoin: round; stroke-linecap: round; }
#tools .bar button small { display: block; font-size: 11px; color: var(--ui-text); margin-top: 3px; }
#tools .bar button kbd { position: absolute; right: 4px; top: 3px; font: 10px var(--ui-font); color: var(--ui-dim); }
#tools .bar button.on { background: rgba(224,184,90,.25); border-color: #e0b85a; color: #ffd98a; }
#tools .opts { padding: 9px 12px; width: 240px; display: none; max-height: var(--tool-max-h, none); overflow-y: auto; scrollbar-width: thin; }
#tools .opts.show { display: block; position: relative; }
#tools .opts.show.folded { display: none; }
#tools .opts .hd { position: absolute; top: 6px; display: flex; gap: 2px; right: 6px; }
#tools .opts .hd button { margin: 0; padding: 0; width: 22px; height: 22px; line-height: 20px; font-size: 15px; background: none; border-color: transparent; color: var(--ui-dim); }
#tools .opts .hd button:hover { color: #fff; background: var(--ui-btn); border-color: var(--ui-line); }
#tools .opts h4 { padding-right: 50px; }
#tools .bar button.on.folded::after { content: ''; position: absolute; left: 5px; top: 5px; width: 5px; height: 5px; border-radius: 50%; background: #e0b85a; }
#tools .opts h4 { margin: 0 0 4px; font: 17px var(--ui-serif); color: var(--ui-brass); }
#tools .opts p { margin: 0 0 6px; color: #b4c4cf; line-height: 1.4; }
#tools .opts label { display: block; margin: 6px 0 2px; color: #cfdbe4; }
#tools .opts input[type=range] { width: 150px; vertical-align: middle; }
#tools .opts .v { display: inline-block; width: 64px; text-align: right; font-variant-numeric: tabular-nums; color: #fff; }
#tools .opts input { accent-color: #e0b85a; }
#tools .opts button { background: var(--ui-btn); color: #f6e6c2; border: 1px solid var(--ui-line); border-radius: 5px; padding: 4px 8px; margin: 6px 4px 0 0; cursor: pointer; font: inherit; }
#tools .opts button:hover { background: var(--ui-btn-hover); }
#tools .opts .seg { display: flex; gap: 4px; }
#tools .opts .seg button { flex: 1; margin-right: 0; }
#tools .opts .seg button.on { background: rgba(224,184,90,.25); border-color: #e0b85a; }
#tools .opts select { background: #1d2833; color: #fff; border: 1px solid #39495a; border-radius: 4px; padding: 3px 6px; font: inherit; width: 100%; }
#tools .opts h5 { margin: 10px 0 0; font-size: 12px; color: var(--ui-brass); }
#tools .opts .stat { margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,.08); color: #cfdbe4; }
#tooltip { position: fixed; z-index: 9; pointer-events: none; background: rgba(6,12,18,.88); border: 1px solid var(--ui-line); color: #fff; font: 13px var(--ui-font); padding: 4px 9px; border-radius: 4px; display: none; white-space: nowrap; }
`;

interface Param { key: string; label: string; min: number; max: number; log?: boolean; step?: number; fmt: (v: number) => string }
const fmtE = (j: number) => (j >= 1e6 ? `${(j / 1e6).toFixed(j >= 1e7 ? 0 : 1)} MJ` : `${(j / 1e3).toFixed(0)} kJ`);
const fmtMass = (kg: number) => (kg >= 1e9 ? `${(kg / 1e9).toFixed(1)} million t` : `${Math.round(kg / 1e3).toLocaleString('en')} t`);
const fmtM = (m: number) => (m < 0.1 ? `${(m * 1000).toFixed(0)} mm` : `${m.toFixed(2)} m`);
const PARAMS: Partial<Record<ToolId, Param[]>> = {
  hammer: [
    { key: 'hammerEnergy', label: 'Blow energy', min: 1e3, max: 1e8, log: true, fmt: fmtE },
    { key: 'hammerRadius', label: 'Head radius', min: 0.2, max: 4, step: 0.05, fmt: fmtM },
  ],
  slicer: [{ key: 'slitWidth', label: 'Slit width', min: 0.002, max: 2, log: true, fmt: fmtM }],
  explosion: [
    { key: 'charge', label: 'Charge (TNT)', min: 0.5, max: 2000, log: true, fmt: (v) => `${v < 10 ? v.toFixed(1) : v.toFixed(0)} kg` },
    { key: 'standoff', label: 'Standoff from hull', min: 0, max: 25, step: 0.5, fmt: (v) => `${v.toFixed(1)} m` },
  ],
  ice: [
    { key: 'iceEnergy', label: 'Contact severity (energy/m)', min: 1e4, max: 5e6, log: true, fmt: (v) => `${fmtE(v)}/m` },
    { key: 'iceRadius', label: 'Spur size', min: 0.2, max: 3, step: 0.05, fmt: fmtM },
  ],
  flood: [{ key: 'floodRate', label: 'Inflow', min: 0.05, max: 60, log: true, fmt: (v) => `${v.toFixed(2)} m³/s` }],
  drain: [{ key: 'drainRate', label: 'Pump rate', min: 0.05, max: 60, log: true, fmt: (v) => `${v.toFixed(2)} m³/s` }],
  throw: [
    { key: 'throwMass', label: 'Weight', min: 1e4, max: 2e7, log: true, fmt: (v) => `${v < 1e6 ? (v / 1e3).toFixed(0) : (Math.round(v / 1e5) * 100).toLocaleString('en')} t` },
    { key: 'throwSpeed', label: 'Speed', min: 5, max: 150, log: true, fmt: (v) => `${v.toFixed(0)} m/s` },
  ],
  pull: [{ key: 'pullForce', label: 'Winch force', min: 0.1e6, max: 600e6, log: true, fmt: (v) => `${(v / 1e6).toFixed(v < 1e6 ? 2 : 1)} MN` }],
};

/** What the pointer is on: the shell plating, a deck, or anything else on the ship (or cut off it). */
interface Hit { world: THREE.Vector3; local: THREE.Vector3; normal: THREE.Vector3; normalLocal: THREE.Vector3; side: number; kind: 'hull' | 'deck' | 'part'; part: FittingHit | null; dist: number }
/** Nothing on the ship is picked further off than this (m). */
const FAR = 3000;

/** Damage tools: toolbar + hull picking + actions. Everything goes through ShipPhysics/HullDamage. */
export class Tools {
  tool: ToolId = 'none';
  params: Record<string, number> = {
    hammerEnergy: 3e5, hammerRadius: 0.5, slitWidth: 0.05, charge: 200, standoff: 0,
    iceEnergy: DEFAULT_ICE_ENERGY_PER_M, iceRadius: 0.6, floodRate: 2, drainRate: 2, pullForce: 100e6,
    throwMass: 2e6, throwSpeed: 35,
  };
  keepRope = false;
  /** Pliers clamp: the grip never tears out, so the hull bends, yields and snaps instead. */
  clampGrip = true;
  private readonly player: ShipEntity;
  private readonly launchers = new Map<ShipEntity, Thrown>();
  private get thrown() { return this.launcher(this.ship); }

  private launcher(ship: ShipEntity) {
    let t = this.launchers.get(ship);
    if (!t) {
      t = new Thrown(ship, this.waves, this.effects, this.simTime, r => this.hitAlong(r, false, undefined, ship));
      t.onHit = (at, energy, what) => {
        this.sounds.impact(at, energy, what ?? 'steel', this.listener());
        if (energy > 2e7 && !what) this.sounds.audio.caption('[Steel crumples]', 2);
      };
      this.launchers.set(ship, t);
      this.scene.add(t.group);
    }
    return t;
  }

  private pickBall(far: number) {
    let best: ReturnType<Thrown['pick']> = null;
    for (const [ship, launcher] of this.launchers) {
      const hit = launcher.pick(this.ray.ray, far);
      if (hit && hit.dist < far) {
        far = hit.dist;
        best = hit;
        this.ship = ship;
      }
    }
    return best;
  }

  updateThrown(dt: number) { for (const t of this.launchers.values()) t.update(dt); }
  shiftOrigin(dx: number, dz: number) { for (const t of this.launchers.values()) t.shiftOrigin(dx, dz); }
  forget(ship: ShipEntity) {
    if (this.shipSel === ship) {
      this.shipSel = null;
      if (this.shipMode && this.tool === 'place') this.renderOpts();
    }
    if (ship === this.ship) {
      this.letGo();
      this.hover = null;
      this.cursor.visible = false;
      this.ship = this.player;
    }
    this.launchers.get(ship)?.clear();
  }
  readonly el: HTMLDivElement;
  private opts: HTMLDivElement;
  private tooltip: HTMLDivElement;
  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private down: { hit: Hit; t: number } | null = null;
  private last: Hit | null = null;
  private hover: Hit | null = null;
  private nextHammer = 0;
  private dragPull: Pull | null = null;
  /** Pliers on something that stands on her: grip point and where the rope is hauled. */
  private partPull: { grip: Hit; target: THREE.Vector3 } | null = null;
  /** Slicer: where the blade last cut to (it cuts continuously as you drag), and last met a deck. */
  private sliceLast: Hit | null = null;
  private sliceDeck: Hit | null = null;
  /** The blade: the line of sight it last cut along, how far off the plating is there, how far it has come (px). */
  private blade: { ray: THREE.Ray; far: number; x: number; y: number; moved: number; cut: boolean; screw: boolean } | null = null;
  /** Distance to the shell plating along the last pick. */
  private hullFar = FAR;
  /** Blows taken by things the hammer has not knocked off yet (J). */
  private battered = new WeakMap<object, number>();
  private sliceSoundAt = 0;
  private pullPlane = new THREE.Plane();
  private cursor: THREE.Mesh;
  private slitLine: THREE.Line;
  private ropes = new THREE.Group();
  private statEl: HTMLDivElement | null = null;
  private iceSound = 0;
  onToolChange: ((t: ToolId) => void) | null = null;
  listener: () => THREE.Vector3 = () => new THREE.Vector3();

  constructor(
    private ship: ShipEntity, private camera: THREE.PerspectiveCamera, private controls: OrbitControls,
    private dom: HTMLElement, private scene: THREE.Scene, private waves: WaveField, private effects: Effects, private sounds: WorldSounds,
    private simTime: () => number, private objects: WorldObjects, private obstacles: ObstacleView, private traffic: ShipEntity[] = [],
  ) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.id = 'tools';
    this.el.innerHTML = `<div class="bar ui-panel">${TOOL_ORDER.map((t, i) => `<button data-t="${t}" title="${TOOL_INFO[t].name} (${i})"><kbd>${i}</kbd><svg viewBox="0 0 24 24" aria-hidden="true">${TOOL_INFO[t].icon}</svg><small>${TOOL_INFO[t].name}</small></button>`).join('')}</div><div class="opts ui-panel"></div>`;
    document.body.appendChild(this.el);
    this.opts = this.el.querySelector('.opts')!;
    this.el.querySelector('.bar')!.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      // The tool in hand, clicked again: its options folded away, or back (the tool stays in hand).
      if (b.dataset.t === this.tool && this.tool !== 'none') this.fold(!this.folded);
      else this.select(b.dataset.t as ToolId);
    });
    this.opts.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('.hd button') as HTMLElement | null;
      if (!b) return;
      if (b.dataset.do === 'fold') this.fold(true); else this.select('none');
    });
    this.tooltip = document.createElement('div'); this.tooltip.id = 'tooltip'; document.body.appendChild(this.tooltip);

    this.cursor = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffd060, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
    this.cursor.renderOrder = 10;
    this.cursor.visible = false;
    scene.add(this.cursor);
    this.slitLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xff5040, depthTest: false }));
    this.slitLine.renderOrder = 10;
    this.slitLine.visible = false;
    this.player = ship;
    this.launcher(ship);
    scene.add(this.slitLine, this.ropes);

    // (Before the camera's own handler: it is told here whether this press is its.)
    dom.addEventListener('pointerdown', (e) => this.onDown(e), { capture: true });
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    window.addEventListener('pointercancel', () => this.letGo());
    window.addEventListener('blur', () => this.letGo());
    this.ship.phys.onPullTear = (_p, w) => {
      this.sounds.impact(w, 5e7, 'steel', this.listener());
      this.sounds.audio.caption('[Plating tears away — rope parts]', 2.5);
    };
    this.select('none');
  }

  /** The left button, pressed now, turns the view (no tool, a tool that works by a click, or nothing there to work on). */
  leftTurns = true;
  /** Pressed with a tool that works by a click: it works if the button comes up again in the same place. */
  /** The thrown ball on the winch, and the plane it is hauled about in. */
  private ballPull: Ball | null = null;
  /** A tool at work on an iceberg: which, where last, how far the blade has come, when next. */
  private ice: { id: string; at: THREE.Vector3; cut: number; next: number; to: THREE.Vector3 | null } | null = null;
  private press: { e: PointerEvent; x: number; y: number } | null = null;
  private static readonly CLICK: readonly ToolId[] = ['explosion', 'flood', 'drain', 'throw', 'place'];
  /** Place: the iceberg or mine under the button, and how far off its middle it was taken hold of. */
  private carry: { id: string; dx: number; dz: number; moved: boolean; x: number; y: number } | null = null;
  /** The other ships, for the placing tool's ships (set by main). */
  fleet: Fleet | null = null;
  /** Placing ships rather than ice and mines. */
  private shipMode = false;
  private shipName: Liner | null = null;
  private shipKnots = 12;
  /** The ship at sea the speed and course apply to. */
  private shipSel: ShipEntity | null = null;
  /** A ship being put down (new: from where the press was, its heading follows the drag) or moved. */
  private shipDrag: { kind: 'new' | 'move'; at: THREE.Vector3; heading: number; ship: ShipEntity | null; dx: number; dz: number; x: number; y: number; moved: boolean } | null = null;
  /** Her outline on the water, and an arrow the way she will steam. */
  private ghost: THREE.LineSegments | null = null;
  /** Hand this press of the left button to the camera, or keep it. */
  private giveLeft(turn: boolean) {
    this.leftTurns = turn;
    this.controls.mouseButtons.LEFT = turn ? THREE.MOUSE.ROTATE : (null as unknown as THREE.MOUSE);
  }

  set visible(v: boolean) { this.el.style.display = v ? '' : 'none'; }

  /** The options of the tool in hand folded away (the tool still works; click it again, or choose it, to see them). */
  private folded = false;
  fold(f: boolean) {
    this.folded = f && this.tool !== 'none';
    this.opts.classList.toggle('folded', this.folded);
    this.el.querySelectorAll('.bar button').forEach((b) => b.classList.toggle('folded', this.folded && (b as HTMLElement).dataset.t === this.tool));
  }

  select(t: ToolId) {
    if (t !== this.tool) { this.letGo(); this.shipDrag = null; this.showGhost(null); }
    if (t !== this.tool || t === 'none') this.fold(false);
    this.tool = t;
    this.el.querySelectorAll('.bar button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.t === t));
    // With a tool, the left button is the tool (dragged with one that works by a click, or off the ship, it still
    // turns the view: see onDown): orbit with the right button, pan with the middle.
    const M = THREE.MOUSE;
    this.controls.mouseButtons = t === 'none'
      ? { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN }
      : { LEFT: null as unknown as THREE.MOUSE, MIDDLE: M.PAN, RIGHT: M.ROTATE };
    this.leftTurns = t === 'none';
    this.renderOpts();
    this.obstacles.preview(null);
    this.tooltip.style.display = 'none';
    this.cursor.visible = false;
    this.onToolChange?.(t);
  }

  private renderOpts() {
    const t = this.tool;
    if (t === 'none') { this.opts.classList.remove('show'); return; }
    this.opts.classList.add('show');
    const info = TOOL_INFO[t];
    this.opts.innerHTML = `<div class="hd"><button data-do="fold" title="Hide these options (the tool stays in hand; click it again to see them)">–</button><button data-do="close" title="Put the tool away (0)">×</button></div><h4>${info.icon} ${info.name}</h4><p>${info.help}</p>`;
    if (t === 'place') { this.placeOpts(); return; }
    for (const p of PARAMS[t] ?? []) this.range(p, () => this.params[p.key], (v) => { this.params[p.key] = v; });
    if (t === 'pull') {
      const l = document.createElement('label');
      l.innerHTML = `<input type="checkbox" ${this.keepRope ? 'checked' : ''}> Keep rope fast after release`;
      l.querySelector('input')!.addEventListener('change', (e) => { this.keepRope = (e.target as HTMLInputElement).checked; });
      const c = document.createElement('label');
      c.innerHTML = `<input type="checkbox" ${this.clampGrip ? 'checked' : ''}> Clamp grip (never tears out; off: plating rips out past its strength)`;
      c.querySelector('input')!.addEventListener('change', (e) => { this.clampGrip = (e.target as HTMLInputElement).checked; });
      this.opts.append(c);
      const b = document.createElement('button'); b.textContent = 'Cast off all ropes';
      b.addEventListener('click', () => { for (const [s, t] of this.launchers) { s.phys.pulls = []; t.castOffAll(); } });
      this.opts.append(l, b);
    }
    this.statLine();
  }
  private statLine() {
    this.statEl = document.createElement('div'); this.statEl.className = 'stat';
    this.opts.append(this.statEl);
  }

  /** A slider in the tool's options. */
  private range(p: Param, get: () => number, set: (v: number) => void) {
      const lab = document.createElement('label'); lab.textContent = p.label;
      const inp = document.createElement('input'); inp.type = 'range';
      const toSlider = (v: number) => (p.log ? (Math.log(v) - Math.log(p.min)) / (Math.log(p.max) - Math.log(p.min)) : (v - p.min) / (p.max - p.min));
      const fromSlider = (s: number) => (p.log ? Math.exp(Math.log(p.min) + s * (Math.log(p.max) - Math.log(p.min))) : p.min + s * (p.max - p.min));
      inp.min = '0'; inp.max = '1'; inp.step = '0.001';
      inp.value = String(toSlider(get()));
      const val = document.createElement('span'); val.className = 'v'; val.textContent = p.fmt(get());
      inp.addEventListener('input', () => {
        let v = fromSlider(Number(inp.value));
        if (p.step) v = Math.round(v / p.step) * p.step;
        set(v); val.textContent = p.fmt(v);
      });
      this.opts.append(lab, inp, val);
  }

  private placeOpts() {
    const o = this.objects, P = o.params, berg = P.what === 'berg';
    const head = (s: string) => { const h = document.createElement('h5'); h.textContent = s; this.opts.append(h); };
    const num = (key: keyof ObjectParams, p: Omit<Param, 'key'>) => this.range({ key, ...p }, () => P[key] as number, (v) => { (P as unknown as Record<string, number>)[key] = v; o.save(); });
    const buttons = (...b: [string, () => void, boolean?][]) => {
      const d = document.createElement('div');
      for (const [text, f, on] of b) { const e = document.createElement('button'); e.textContent = text; if (on) e.className = 'on'; e.addEventListener('click', () => { f(); e.blur(); }); d.append(e); }
      this.opts.append(d);
      return d;
    };
    const choose = (key: keyof ObjectParams, label: string, all: [string, string][]) => {
      const l = document.createElement('label'); l.textContent = label;
      const s = document.createElement('select');
      for (const [v, t] of all) s.append(new Option(t, v, false, P[key] === v));
      s.addEventListener('change', () => { (P as unknown as Record<string, string>)[key] = s.value; o.save(); s.blur(); });
      this.opts.append(l, s);
    };
    const what = (w: ObjectParams['what']) => () => { P.what = w; o.save(); this.shipMode = false; this.renderOpts(); };
    buttons(['🧊 Iceberg', what('berg'), berg && !this.shipMode], ['💣 Mine', what('mine'), !berg && !this.shipMode], ['🚢 Ship', () => { this.shipMode = true; this.renderOpts(); }, this.shipMode]).className = 'seg';
    if (this.shipMode) { this.shipOpts(head, buttons); return; }
    const m = (v: number) => `${v.toFixed(0)} m`;
    if (berg) {
      choose('ice', 'Shape', [['any', 'Any'], ['pinnacle', 'Pinnacle'], ['dome', 'Dome'], ['tabular', 'Tabular (flat top)']]);
      num('height', { label: 'Height over the water', min: 2, max: 80, log: true, fmt: (v) => `${v.toFixed(v < 10 ? 1 : 0)} m` });
      num('shelf', { label: 'Ledges under water', min: 0, max: 1, step: 0.1, fmt: (v) => (v < 0.05 ? 'none' : v < 0.35 ? 'short' : v < 0.7 ? 'wide' : 'very wide') });
    } else {
      num('charge', { label: 'Charge (TNT)', min: 20, max: 1000, log: true, fmt: (v) => `${v.toFixed(0)} kg` });
      num('depth', { label: 'Depth under the surface', min: 0, max: 30, step: 0.5, fmt: (v) => `${v.toFixed(1)} m` });
      num('trigger', { label: 'Goes off at a distance of', min: 0, max: 20, step: 0.5, fmt: (v) => (v ? `${v.toFixed(1)} m` : 'contact') });
    }
    head('Ahead of her');
    num('ahead', { label: 'Distance from her bow', min: 60, max: 3000, log: true, fmt: m });
    num('offset', { label: 'To one side (+ starboard)', min: -200, max: 200, step: 5, fmt: (v) => (v ? m(v) : 'dead ahead') });
    buttons(['Put it ahead', () => o.placeAhead()]);
    head('At random');
    num('bergs', { label: 'Icebergs', min: 0, max: 40, step: 1, fmt: (v) => v.toFixed(0) });
    num('mines', { label: 'Mines', min: 0, max: 150, step: 1, fmt: (v) => v.toFixed(0) });
    num('radius', { label: 'Within', min: 500, max: 6000, step: 100, fmt: (v) => `${(v / 1000).toFixed(1)} km` });
    buttons(['Scatter', () => o.scatter(true)], ['Add to these', () => o.scatter(false)]);
    choose('field', 'More turn up ahead as she steams', [['off', 'No'], ['ice', 'Icebergs'], ['mines', 'Mines'], ['both', 'Icebergs and mines']]);
    head('Between visits and resets');
    choose('start', '', [['keep', 'Keep them where I put them'], ['scatter', 'Scatter new ones'], ['clear', 'Start with open water']]);
    buttons(['Clear ice', () => o.clear('berg')], ['Clear mines', () => o.clear('mine')]);
    this.statLine();
  }

  // ---- Ships (the placing tool) ----

  syncShipChoice() {
    const f = this.fleet;
    if (!f || this.shipDrag) return;
    this.shipName = f.options.liner;
    this.shipSel = f.ships.find(s => s.p.name === this.shipName) ?? null;
    if (this.shipSel) this.shipKnots = Math.round(f.course(this.shipSel)?.knots ?? 0);
    if (this.shipMode && this.tool === 'place') this.renderOpts();
  }

  private shipOpts(head: (s: string) => void, buttons: (...b: [string, () => void, boolean?][]) => HTMLElement) {
    const f = this.fleet;
    if (!f) return;
    const names = f.available;
    if (!this.shipName || !names.includes(this.shipName)) this.shipName = f.options.liner;
    if (this.shipSel && !f.ships.includes(this.shipSel)) this.shipSel = null;
    const l = document.createElement('label'); l.textContent = 'Ship to put down';
    const s = document.createElement('select');
    for (const n of names) s.append(new Option(n, n, false, n === this.shipName));
    s.addEventListener('change', () => { this.shipName = s.value as Liner;
      f.options.liner = this.shipName;
      s.blur();
      f.save(); f.selectionChanged(); });
    this.opts.append(l, s);
    const kn = (v: number) => (v < -0.5 ? `${(-v).toFixed(0)} kn astern` : v < 0.5 ? 'stopped' : `${v.toFixed(0)} kn`);
    this.range({ key: 'shipKnots', label: 'Her speed', min: -10, max: 23, step: 1, fmt: kn }, () => this.shipKnots, (v) => {
      this.shipKnots = v;
      if (this.shipSel) { f.manual(this.shipSel); f.order(this.shipSel, { knots: v }); }
    });
    const sel = this.shipSel, now = sel ? f.course(sel) : null;
    head(sel && now ? `${sel.p.name}` : 'No ship chosen');
    if (sel && now) {
      const p = document.createElement('p');
      p.textContent = `The telegraphs use the nearest engine order. Allow time to change speed and course.`;
      this.opts.append(p);
      const deg = ((now.heading * 180) / Math.PI + 360) % 360;
      this.range({ key: 'shipCourse', label: 'Her course', min: 0, max: 359, step: 1, fmt: (v) => `${v.toFixed(0).padStart(3, '0')}°` }, () => deg, (v) => { f.manual(sel); f.order(sel, { heading: (v * Math.PI) / 180 }); });
      buttons(['Take her away', () => { f.removeShip(sel); this.shipSel = null; this.renderOpts(); }]);
    } else {
      const p = document.createElement('p');
      p.textContent = 'Click a ship at sea to choose her: then her speed and course are yours to set.';
      this.opts.append(p);
    }
    buttons(['Clear all traffic', () => { f.remove(true); this.shipSel = null; this.renderOpts(); }]);
    this.statLine();
  }

  /** Her middle in the world, and the way she points (radians from +x toward +z). */
  private shipPose(ship: ShipEntity) {
    const g = ship.group, mid = g.localToWorld(new THREE.Vector3(ship.p.lengthBP / 2, 0, 0)), f = new THREE.Vector3(1, 0, 0).applyQuaternion(g.quaternion);
    return { mid, heading: Math.atan2(f.z, f.x) };
  }

  /** The outline of a ship lying with her middle at `at`, heading so (green: she can go there; red: not). */
  private showGhost(at: THREE.Vector3 | null, heading = 0, ok = true) {
    if (!at) { if (this.ghost) this.ghost.visible = false; return; }
    if (!this.ghost) {
      const L = 269, B = 14, pts: number[] = [];
      const seg = (a: [number, number], b: [number, number]) => pts.push(a[0], 0, a[1], b[0], 0, b[1]);
      const hull: [number, number][] = [[-L / 2, -B * 0.8], [-L / 2 + 25, -B], [L / 2 - 35, -B], [L / 2, 0], [L / 2 - 35, B], [-L / 2 + 25, B], [-L / 2, B * 0.8]];
      hull.forEach((p, i) => seg(p, hull[(i + 1) % hull.length]));
      seg([L / 2 + 8, 0], [L / 2 + 90, 0]); seg([L / 2 + 90, 0], [L / 2 + 72, -10]); seg([L / 2 + 90, 0], [L / 2 + 72, 10]);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.ghost = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x7dffb0, transparent: true, opacity: 0.95, depthTest: false }));
      this.ghost.renderOrder = 11;
      this.ghost.frustumCulled = false;
      this.scene.add(this.ghost);
    }
    this.ghost.visible = true;
    this.ghost.position.set(at.x, this.waves.height(at.x, at.z, this.simTime()) + 0.6, at.z);
    this.ghost.rotation.set(0, -heading, 0);
    (this.ghost.material as THREE.LineBasicMaterial).color.setHex(ok ? 0x7dffb0 : 0xff6a5a);
  }

  /** A ship at sea under the pointer (one of the others), or null. */
  private shipUnder(e: PointerEvent): ShipEntity | null {
    const hit = this.pick(e);
    return hit && this.ship !== this.player && this.fleet?.ships.includes(this.ship) ? this.ship : null;
  }

  private shipDown(e: PointerEvent) {
    const f = this.fleet;
    if (!f) return;
    const on = this.shipUnder(e), sea = this.seaPoint();
    if (on) {
      const { mid, heading } = this.shipPose(on);
      this.shipSel = on;
      this.shipName = f.options.liner = on.p.name;
      this.shipKnots = Math.round(f.course(on)?.knots ?? 0);
      f.selectionChanged();
      this.shipDrag = { kind: 'move', at: mid.clone(), heading, ship: on, dx: mid.x - (sea?.x ?? mid.x), dz: mid.z - (sea?.z ?? mid.z), x: e.clientX, y: e.clientY, moved: false };
      this.renderOpts();
    } else if (sea && this.shipName) {
      // (Pointing the way the ship in command does, until the drag says otherwise.)
      const heading = this.shipPose(this.player).heading;
      this.shipDrag = { kind: 'new', at: sea.clone(), heading, ship: null, dx: 0, dz: 0, x: e.clientX, y: e.clientY, moved: false };
    } else return;
    this.giveLeft(false);
    e.preventDefault();
  }

  private shipMove(e: PointerEvent) {
    const f = this.fleet, tell = (t: string) => { this.tooltip.textContent = t; this.tooltip.style.display = 'block'; this.tooltip.style.left = `${e.clientX + 14}px`; this.tooltip.style.top = `${e.clientY + 14}px`; };
    if (!f) return;
    this.aim(e);
    const sea = this.seaPoint(), d = this.shipDrag;
    const bearing = (h: number) => `${(((h * 180) / Math.PI + 360) % 360).toFixed(0).padStart(3, '0')}°`;
    if (d) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) d.moved = true;
      if (sea && d.kind === 'new' && Math.hypot(sea.x - d.at.x, sea.z - d.at.z) > 12) d.heading = Math.atan2(sea.z - d.at.z, sea.x - d.at.x);
      if (sea && d.kind === 'move' && d.moved) d.at.set(sea.x + d.dx, 0, sea.z + d.dz);
      const name = d.kind === 'new' ? this.shipName! : (d.ship!.p.name as Liner), no = f.blocked(name, d.at.x, d.at.z, d.heading);
      this.showGhost(d.at, d.heading, !no);
      tell(no ? `Not there: ${no}` : d.kind === 'new' ? `${name} · heading ${bearing(d.heading)} · drag to aim her bow, let go to send her out` : `${name} · let go to put her here`);
      return;
    }
    if (e.buttons) { this.showGhost(null); this.tooltip.style.display = 'none'; return; }
    const on = this.shipUnder(e);
    if (on) {
      const c = f.course(on);
      this.showGhost(null);
      tell(`${on.p.name} · ${c ? `${c.knots.toFixed(0)} kn, course ${bearing(c.heading)}` : ''} · click to choose her, drag to move her`);
      return;
    }
    if (!sea || !this.shipName) { this.showGhost(null); this.tooltip.style.display = 'none'; return; }
    const heading = this.shipPose(this.player).heading, no = f.blocked(this.shipName, sea.x, sea.z, heading);
    this.showGhost(sea, heading, !no);
    tell(no ? `Not here: ${no}` : `${this.shipName} · click to put her here, or press and drag to aim her`);
  }

  private shipUp() {
    const f = this.fleet, d = this.shipDrag;
    this.shipDrag = null;
    this.showGhost(null);
    this.tooltip.style.display = 'none';
    if (!f || !d) return;
    if (d.kind === 'new' && this.shipName) {
      if (!f.place(this.shipName, d.at.x, d.at.z, d.heading, this.shipKnots)) this.shipSel = f.ships.find((s) => s.p.name === this.shipName) ?? null;
    } else if (d.kind === 'move' && d.ship && d.moved) {
      const c = f.course(d.ship);
      if (!f.place(d.ship.p.name as Liner, d.at.x, d.at.z, d.heading, c ? c.knots : this.shipKnots)) this.shipSel = d.ship;
    }
    this.renderOpts();
  }

  /** Where the line of sight meets the sea (or land in front of it). */
  private seaPoint(): THREE.Vector3 | null {
    const { origin, direction } = this.ray.ray, t = -origin.y / direction.y;
    if (!(t > 0) || t > 9000) return null;
    const at = new THREE.Vector3(), step = Math.max(8, t / 60);
    if (origin.y > 0) for (let s = step; s < t; s += step) { this.ray.ray.at(s, at); if (this.player.phys.groundY(at.x, at.z) > at.y) return at; }
    return this.ray.ray.at(t, at);
  }

  private placeMove(e: PointerEvent) {
    const tell = (t: string) => { this.tooltip.textContent = t; this.tooltip.style.display = 'block'; this.tooltip.style.left = `${e.clientX + 14}px`; this.tooltip.style.top = `${e.clientY + 14}px`; };
    this.aim(e);
    const o = this.objects, org = this.player.phys.ground.origin, sea = this.seaPoint(), c = this.carry;
    if (c) {
      if (Math.hypot(e.clientX - c.x, e.clientY - c.y) > 5) c.moved = true;
      this.obstacles.preview(null);
      if (!c.moved || !sea) return;
      const s = o.specs.find((q) => q.id === c.id), x = sea.x + c.dx, z = sea.z + c.dz;
      const no = s ? o.blocked({ ...s, x: x + org.x, z: z + org.z }) : null;
      if (!no) this.player.phys.obstacles.move(c.id, x + org.x, z + org.z);
      tell(no ? `Not there: ${no}` : `${Math.round(Math.hypot(x - this.player.group.position.x, z - this.player.group.position.z))} m from her`);
      return;
    }
    if (e.buttons && !this.press) { this.obstacles.preview(null); this.tooltip.style.display = 'none'; return; }
    const hit = this.pick(e), on = this.obstacles.pick(this.ray.ray, hit?.dist ?? 12000);
    if (on) {
      const b = on.berg, m = this.player.phys.obstacles.mines.find((q) => q.spec.id === on.id);
      this.obstacles.preview(null);
      tell(`${b ? `Iceberg · ${b.spec.height.toFixed(0)} m high, ${Math.round(b.shape.draught * b.size)} m deep, ${fmtMass(b.mass)}${b.aground ? ', aground' : ''}` : m ? `Mine · ${m.spec.charge.toFixed(0)} kg of TNT, ${m.spec.depth.toFixed(1)} m down` : ''} · drag to move, click to take away`);
      return;
    }
    if (!sea || (hit && hit.dist < sea.distanceTo(this.ray.ray.origin))) { this.obstacles.preview(null); this.tooltip.style.display = 'none'; return; }
    const s = o.draft(sea.x, sea.z), no = o.blocked(s);
    this.obstacles.preview(s, sea.x, sea.z, !no);
    tell(no ? `Not here: ${no}` : `${s.kind === 'berg' ? `Iceberg, ${s.height.toFixed(0)} m high` : `Mine, ${s.charge.toFixed(0)} kg`} · water ${Math.round(-this.player.phys.groundY(sea.x, sea.z))} m deep · click to put it here`);
  }

  // ---- picking ----
  /** Line of sight through the pointer (in `this.ray`). */
  private aim(e: PointerEvent) {
    const r = this.dom.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    // Through the lens's distortion, to what is drawn under the pointer.
    sceneNdc(this.ndc);
    this.ray.setFromCamera(this.ndc, this.camera);
  }

  /** What is under the pointer: the shell plating, or whatever stands in front of it. `thin`: railings too. */
  private strokeTarget = false;
  private pick(e: PointerEvent, thin = false): Hit | null {
    this.aim(e);
    this.hullFar = FAR;
    // Keep drag coordinates in the original ship frame until release.
    if (this.down || this.partPull || this.dragPull || this.ballPull || (this.blade && this.strokeTarget))
      return this.hitAlong(this.ray, thin, d => { this.hullFar = d; });
    let nearest: Hit | null = null;
    this.ship = this.player;
    for (const ship of [this.player, ...this.traffic]) {
      let far = FAR;
      const h = this.hitAlong(this.ray, thin, d => { far = d; }, ship);
      if (h && (!nearest || h.dist < nearest.dist)) {
        nearest = h;
        this.ship = ship;
        this.hullFar = far;
      }
    }
    if (this.blade && nearest) {
      this.strokeTarget = true;
      this.ship.fittings.beginStroke();
    }
    return nearest;
  }

  /** The first thing of the ship (or come off her) along a ray. */
  private hitAlong(ray: THREE.Raycaster, thin = false, hull?: (dist: number) => void, ship = this.ship): Hit | null {
    let best: Hit | null = null, gap: { at: number; wall: number } | null = null;
    // Every piece's hull (rays ignore the clip planes: a hit counts only inside that piece's length).
    for (const hp of ship.hullPicks()) {
      if (!hp.g.visible) continue;
      const lr = new THREE.Ray().copy(ray.ray).applyMatrix4(new THREE.Matrix4().copy(hp.mesh.matrixWorld).invert());
      hp.sorted.raycast(hp.mesh, ray, lr, hp.xa, hp.xb, (h) => {
        if (!h.face) return false;
        if (best && h.distance >= best.dist) return true;
        const local = hp.g.worldToLocal(h.point.clone());
        if (local.x < hp.xa || local.x >= hp.xb) return false;
        if (inAperture(local.x, local.y)) {
          // Through the screw's opening to the open sea beyond, or to the plating round the opening.
          if (!gap || h.distance < gap.at) {
            const d = ray.ray.direction.clone().transformDirection(new THREE.Matrix4().copy(hp.g.matrixWorld).invert());
            const t = d.z * local.z < 0 ? (-2 * local.z) / d.z : 0;
            const open = inAperture(local.x + d.x * t, local.y + d.y * t);
            gap = { at: h.distance, wall: open ? Infinity : h.distance + Math.min(t, 8) };
          }
          return false;
        }
        const normalLocal = h.face.normal.clone();
        // Faces seen from inside (through a hole) — flip to the outward normal.
        if (normalLocal.z * local.z < 0 && Math.abs(local.z) > 1) normalLocal.negate();
        const normal = normalLocal.clone().transformDirection(hp.g.matrixWorld);
        best = { world: h.point.clone(), local, normal, normalLocal, side: local.z >= 0 ? 1 : -1, kind: 'hull', part: null, dist: h.distance };
        return true;
      });
    }
    let far = best ? (best as Hit).dist : FAR;
    const wall = (gap as { wall: number } | null)?.wall ?? Infinity;
    // (That plating can't be worked on, and what is inside her behind it is out of sight.)
    if (wall < far) { far = wall; best = null; }
    hull?.(far);
    const h = ship.fittings.pick(ray.ray, ship.pieceRefs(), far, thin);
    if (h) {
      const deck = h.kind === 'deck' && !h.body;
      best = { world: h.world, local: h.local, normal: h.normal, normalLocal: h.normalLocal, side: h.local.z >= 0 ? 1 : -1, kind: deck ? 'deck' : 'part', part: h, dist: h.t };
    }
    return best;
  }

  private toV3(v: THREE.Vector3) { return v3(v.x, v.y, v.z); }

  private onDown(e: PointerEvent) {
    if (this.tool === 'none' || e.button !== 0) return;
    if (this.tool === 'place' && this.shipMode) { this.shipDown(e); return; }
    if (this.tool === 'place') {
      const hit = this.pick(e), on = this.obstacles.pick(this.ray.ray, hit?.dist ?? 12000), sea = this.seaPoint();
      if (on) {
        const b = on.berg ?? this.player.phys.obstacles.mines.find((q) => q.spec.id === on.id)!;
        // Taken hold of where its middle meets the line of sight, so a high peak does not jump to the pointer.
        this.carry = { id: on.id, dx: b.x - (sea?.x ?? b.x), dz: b.z - (sea?.z ?? b.z), moved: false, x: e.clientX, y: e.clientY };
        this.giveLeft(false);
        e.preventDefault();
        return;
      }
    }
    if (Tools.CLICK.includes(this.tool)) { this.press = { e, x: e.clientX, y: e.clientY }; this.giveLeft(true); return; }
    this.use(e);
  }

  private use(e: PointerEvent) {
    const hit = this.pick(e);
    const ball = this.tool === 'pull' ? this.pickBall(hit?.dist ?? Infinity) : null;
    const onIce = !ball && (this.tool === 'hammer' || this.tool === 'slicer' || this.tool === 'pull') ? this.obstacles.pick(this.ray.ray, hit?.dist ?? FAR) : null;
    if (!Tools.CLICK.includes(this.tool)) this.giveLeft(!hit && !ball && !onIce && this.tool !== 'slicer');
    if (onIce?.berg) {
      this.ship = this.player;
      e.preventDefault();
      this.ice = { id: onIce.id, at: onIce.at.clone(), cut: 0, next: 0, to: null };
      this.pullPlane.set(new THREE.Vector3(0, 1, 0), -onIce.at.y);
      this.workIce();
      return;
    }
    if (ball) {
      e.preventDefault();
      this.ballPull = ball.ball;
      this.pullPlane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), ball.ball.p);
      this.thrown.haul(ball.ball, ball.ball.p, this.params.pullForce);
      return;
    }
    if (this.tool === 'slicer') {
      this.strokeTarget = !!hit;
      // The blade can come down on nothing at all: wires are cut against the sky.
      this.ship.fittings.beginStroke();
      this.blade = { ray: this.ray.ray.clone(), far: this.hullFar, x: e.clientX, y: e.clientY, moved: 0, cut: false, screw: false };
    }
    if (this.tool === 'place') {
      const sea = this.seaPoint();
      if (sea && !(hit && hit.dist < sea.distanceTo(this.ray.ray.origin))) this.objects.placeAt(sea.x, sea.z);
      return;
    }
    const berg = this.tool === 'throw' || this.tool === 'explosion' ? this.obstacles.pick(this.ray.ray, hit?.dist ?? FAR) : null;
    if (berg) this.ship = this.player;
    if (this.tool === 'throw') {
      const { origin, direction } = this.ray.ray, at = berg?.at ?? hit?.world ?? origin.clone().addScaledVector(direction, 200);
      this.thrown.throwAt(at, direction, origin, this.params.throwMass, this.params.throwSpeed, !berg);
      return;
    }
    if (berg) {
      // A charge on an iceberg, or on a mine (which goes off with it).
      const kg = this.params.charge, at = berg.at, under = at.y < -0.5, obs = this.player.phys.obstacles;
      if (!berg.berg) obs.detonate(berg.id, this.simTime());
      obs.blast(this.toV3(at), kg);
      this.ship.fittings.blast(at, kg, this.ship.pieceRefs());
      this.effects.burst('explosion', at, kg, under, berg.normal);
      if (berg.berg) this.effects.burst('ice', at, 14, false, berg.normal);
      this.sounds.explosion(at, kg, under, this.listener());
      return;
    }
    if (!hit) return;
    e.preventDefault();
    this.down = { hit, t: performance.now() };
    this.last = hit;
    const phys = this.ship.phys;
    if (this.tool === 'pull' && hit.kind === 'part') {
      this.pullPlane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), hit.world);
      this.partPull = { grip: hit, target: hit.world.clone() };
      return;
    }
    if (hit.kind !== 'hull' && !['hammer', 'explosion', 'slicer'].includes(this.tool)) { this.down = null; return; }
    switch (this.tool) {
      case 'hammer': this.hammer(hit); this.nextHammer = performance.now() + 350; break;
      case 'explosion': this.explode(hit); this.down = null; break;
      case 'flood':
      case 'drain': {
        const ci = phys.damage.compartmentAt(hit.local.x);
        const s = phys.flooding.state[ci];
        const c = phys.compartments[ci];
        if (this.tool === 'flood') { s.source = s.source > 0 ? 0 : this.params.floodRate; this.sounds.audio.caption(s.source > 0 ? `[Water pouring into ${c.name}]` : `[${c.name}: inflow stopped]`, 2); }
        else { s.drain = s.drain > 0 ? 0 : this.params.drainRate; this.sounds.audio.caption(s.drain > 0 ? `[Pumps running — ${c.name}]` : `[${c.name}: pumps stopped]`, 2); }
        this.down = null;
        break;
      }
      case 'pull': {
        this.pullPlane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), hit.world);
        this.dragPull = phys.addPull(this.toV3(hit.local), this.toV3(hit.world), this.params.pullForce, this.clampGrip);
        break;
      }
      case 'ice':
        this.effects.burst('ice', hit.world, 1, false, hit.normal);
        break;
      case 'slicer': this.sliceLast = hit; this.sliceDeck = hit.kind === 'deck' ? hit : null; break;
    }
  }

  private onMove(e: PointerEvent) {
    if (this.tool === 'none') { this.tooltip.style.display = 'none'; return; }
    if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 5) this.press = null;
    if (this.tool === 'place' && this.shipMode) { if (this.shipDrag || e.target === this.dom) this.shipMove(e); else { this.showGhost(null); this.tooltip.style.display = 'none'; } return; }
    if (this.tool === 'place') { if (this.carry || e.target === this.dom) this.placeMove(e); else { this.obstacles.preview(null); this.tooltip.style.display = 'none'; } return; }
    // The view is being turned: no aiming meanwhile.
    if (e.buttons && !this.press && !this.down && !this.blade && !this.dragPull && !this.partPull && !this.ballPull && !this.ice) {
      this.hover = null;
      this.cursor.visible = false;
      this.tooltip.style.display = 'none';
      return;
    }
    if (this.ice) {
      this.aim(e);
      this.cursor.visible = false;
      this.tooltip.style.display = 'none';
      if (this.tool === 'pull') this.ice.to = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
      else if (this.tool === 'slicer') this.workIce();
      return;
    }
    if (this.ballPull) {
      this.aim(e);
      const p = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
      if (p) this.thrown.haul(this.ballPull, p, this.params.pullForce);
      this.cursor.visible = false;
      this.tooltip.style.display = 'none';
      return;
    }
    if (this.dragPull) {
      this.aim(e);
      const p = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
      if (p) this.dragPull.target = this.toV3(p);
    }
    if (this.partPull) this.haulPart(e);
    const hit = this.pick(e);
    this.hover = hit;
    const over = this.tool === 'pull' && !this.down && !this.ballPull && !this.partPull && !this.dragPull ? this.pickBall(hit?.dist ?? Infinity) : null;
    if (over) {
      this.hover = null;
      this.cursor.visible = false;
      this.tooltip.textContent = `Steel ball · ${Math.round(over.ball.m / 1e3).toLocaleString('en')} t · drag to haul it out and swing it`;
      this.tooltip.style.display = 'block';
      this.tooltip.style.left = `${e.clientX + 14}px`;
      this.tooltip.style.top = `${e.clientY + 14}px`;
      return;
    }
    this.updateTooltip(e, hit);
    if (this.blade) this.sweep(e, hit, 0.8, 0.0015);
    if (!this.down || !hit) return;
    if (this.tool === 'ice' && this.last && hit.side === this.last.side) {
      const d = hit.local.distanceTo(this.last.local);
      if (d > 0.3 && d < 40) {
        const r = this.ship.phys.damage.rub(this.toV3(this.last.local), this.toV3(hit.local), this.params.iceEnergy, this.params.iceRadius, this.simTime());
        this.effects.burst('ice', hit.world, 1, false, hit.normal);
        this.iceSound = Math.min(1.5, 0.3 + d * 0.15 + (r.seamOpened ? 0.5 : 0));
        this.last = hit;
      }
    }
  }

  /** Hammer and slicer on ice: where the pointer is now. */
  private workIce() {
    const w = this.ice!, obs = this.player.phys.obstacles, on = this.obstacles.pick(this.ray.ray, FAR);
    if (!on?.berg || on.id !== w.id) return;
    const R = on.berg.shape.waist * on.berg.size;
    if (this.tool === 'hammer') {
      const E = this.params.hammerEnergy, s = Math.cbrt(E / 3e5);
      w.next = performance.now() + 330;
      obs.chip(w.id, this.toV3(on.at), 2.8 * s + this.params.hammerRadius, 2.2 * s);
      this.effects.burst('ice', on.at, Math.min(14, 3 * s), false, on.normal);
      this.sounds.iceCrunch(on.at, E, false, this.listener());
    } else if (this.tool === 'slicer') {
      const d = on.at.distanceTo(w.at);
      if (w.cut && d < 0.06 * R) return;
      // All along the way since last time, however fast the pointer went.
      const n = w.cut ? Math.min(8, Math.ceil(d / (0.1 * R))) : 1, from = w.at.clone();
      w.cut += Math.max(d, 0.01);
      for (let i = 1; i <= n; i++) obs.chip(w.id, this.toV3(from.clone().lerp(on.at, i / n)), Math.max(2, 0.05 * R), 0.22 * R);
      this.sounds.cutting(on.at, this.listener());
      this.effects.burst('ice', on.at, 4, false, on.normal);
      // Across most of it: it comes apart along the cut.
      if (w.cut > 1.3 * R) { obs.split(w.id, this.toV3(on.at)); this.ice = null; }
    }
    if (this.ice) w.at.copy(on.at);
  }

  private onUp(e: PointerEvent) {
    if (e.button !== 0) return;
    if (this.shipDrag) { this.shipUp(); return; }
    if (this.carry) {
      if (this.carry.moved) this.objects.save(); else this.objects.remove(this.carry.id);
      this.tooltip.style.display = 'none';
    }
    if (this.press) { this.press = null; this.use(e); }
    if (this.blade) {
      const b = this.blade;
      if (b.moved < 5 && !b.cut) this.snip(e);
      else {
        this.sweep(e, this.pick(e), 0.2, 1e-4);
        const res = this.ship.fittings.endStroke();
        if (res.cuts.length) this.sparks(res.cuts[0], this.ray.ray.direction.clone().negate());
      }
    }
    this.letGo();
  }

  /** Whatever the tool was doing with the button down is over. */
  private letGo() {
    this.press = null;
    this.carry = null;
    if (this.ice && this.tool === 'pull') this.slitLine.visible = false;
    this.ice = null;
    if (this.ballPull && !this.keepRope) this.thrown.castOff(this.ballPull);
    this.ballPull = null;
    this.blade = null;
    this.sliceLast = this.sliceDeck = null;
    if (this.partPull) { this.partPull = null; this.slitLine.visible = false; }
    if (this.dragPull && !this.keepRope) this.ship.phys.pulls = this.ship.phys.pulls.filter((p) => p !== this.dragPull);
    this.dragPull = null;
    this.down = null;
    this.last = null;
  }

  /**
   * Slicer: the blade is the plane through your eye and the line you draw. It cuts everything it meets
   * on the way to the shell plating (cut/Fittings.ts) and, along the plating and the decks, the hull itself.
   */
  private sweep(e: PointerEvent, hit: Hit | null, minLen: number, minAngle: number) {
    const b = this.blade!, ray = this.ray.ray;
    b.moved = Math.max(b.moved, Math.hypot(e.clientX - b.x, e.clientY - b.y));
    if (b.ray.direction.angleTo(ray.direction) >= minAngle) {
      const res = this.ship.fittings.sweep(b.ray, ray, this.ship.pieceRefs(), b.far, this.hullFar, this.params.slitWidth);
      b.ray.copy(ray); b.far = this.hullFar;
      if (res.screw) b.screw = true;
      if (res.cuts.length) { b.cut = true; this.sparks(res.cuts[res.cuts.length - 1], ray.direction.clone().negate()); }
    }
    if (!hit) return;
    // At work on a screw: the plating seen past and between its blades is not slit (that flooded the afterpeak).
    if (hit.kind !== 'part' && (b.screw || this.ship.fittings.screwAlong(ray, this.ship.pieceRefs(), 1.25) < hit.dist)) { this.sliceLast = this.sliceDeck = null; return; }
    this.sliceTo(hit, minLen);
  }

  /** A click with the slicer: a small fitting (up to a boat or a screw blade to blade) comes right off. */
  private snip(e: PointerEvent) {
    let h = this.pick(e);
    if (!h || h.kind !== 'part') h = this.pick(e, true);
    if (!h?.part || h.kind !== 'part' || h.part.size > 12 || (h.part.funnel >= 0)) return;
    if (this.ship.fittings.knock(h.part, null)) this.sparks(h.world, h.normal);
  }

  /** Sparks and sound where the blade is, a few times a second, not every move. */
  private sparks(at: THREE.Vector3, normal: THREE.Vector3) {
    const now = performance.now();
    if (now < this.sliceSoundAt) return;
    this.sliceSoundAt = now + 120;
    this.sounds.cutting(at, this.listener());
    this.effects.burst('cut', at, 1, false, normal);
  }

  /** The blade along the hull: the shell follows the plating, a deck is severed (for her strength too). */
  private sliceTo(hit: Hit, minLen: number) {
    const a = this.sliceLast ?? hit, phys = this.ship.phys;
    if (hit.kind === 'hull' && a.kind === 'hull' && hit.side === a.side && hit !== a) {
      const d = hit.local.distanceTo(a.local);
      if (d < minLen) return;
      if (d < 60) {
        const path = this.surfacePath(a, hit);
        for (let i = 1; i < path.length; i++) phys.damage.cut(this.toV3(path[i - 1]), this.toV3(path[i]), this.params.slitWidth, this.simTime());
        this.blade!.cut = true;
        this.sparks(hit.world, hit.normal);
      }
    } else if (hit.kind === 'deck') {
      // Houses and boats in the way of the blade don't end the cut in the deck under them.
      const k = this.sliceDeck, d = k ? hit.local.distanceTo(k.local) : 0;
      if (k && d < minLen) { this.sliceLast = hit; return; }
      if (k && d < 40 && k.part?.piece.g === hit.part?.piece.g) phys.damage.cutDeck(this.toV3(k.local), this.toV3(hit.local), this.params.slitWidth, this.simTime());
      this.sliceDeck = hit;
    }
    this.sliceLast = hit;   // a jump (other side, hull to deck, too far) starts a new cut from here
  }

  /**
   * Hauling on something that stands on her: the rope stretches as you drag (full winch force at 20 m, like
   * a hull pull); once its pull beats what holds the part, it is torn off toward you.
   */
  private haulPart(e: PointerEvent) {
    const pp = this.partPull!, h = pp.grip.part!, ff = this.ship.funnels;
    this.aim(e);
    const p = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
    if (!p) return;
    pp.target.copy(p);
    (this.slitLine.geometry as THREE.BufferGeometry).setFromPoints([pp.grip.world, p]);
    this.slitLine.geometry.computeBoundingSphere();
    this.slitLine.visible = true;
    const stretch = p.distanceTo(pp.grip.world);
    const force = Math.min(this.params.pullForce, (this.params.pullForce * stretch) / 20);
    // Base and guys hold ≈ 3 MN at the rope for a funnel (more for a mast); bolts and seams hold the rest by their size.
    const whole = h.funnel >= 0 && ff.isUp(h.funnel), hold = h.body ? 1e4 : whole ? 3e6 * ff.strengthOf(h.funnel) : 2e4 * Math.max(0.5, h.size) ** 2;
    if (this.statEl) this.statEl.textContent = `Rope load ${(force / 1e6).toFixed(2)} MN of ${(hold / 1e6).toFixed(2)} MN to tear it off`;
    if (force < hold) return;
    const v = p.clone().sub(pp.grip.world).normalize().multiplyScalar(Math.min(10, 2 + force / hold));
    if (whole) ff.knock(h.funnel, h.piece.g, v, 'torn off by the winch');
    else this.ship.fittings.knock(h, v);
    this.sounds.cutting(pp.grip.world, this.listener());
    this.effects.burst('cut', pp.grip.world, 1, false, pp.grip.normal);
    this.partPull = null;
    this.slitLine.visible = false;
  }

  /** Points along the hull surface between two hits (ship frame), so a slit follows the plating. */
  private surfacePath(a: Hit, b: Hit) {
    const n = Math.max(2, Math.ceil(a.local.distanceTo(b.local) / 1));
    const hull = this.ship.phys.hull, side = a.side;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = a.local.x + (b.local.x - a.local.x) * t, y = a.local.y + (b.local.y - a.local.y) * t;
      pts.push(new THREE.Vector3(x, y, side * hull.halfBreadth(x, y)));
    }
    return pts;
  }

  private hammer(hit: Hit) {
    const E = this.params.hammerEnergy;
    this.sounds.impact(hit.world, E, 'steel', this.listener());
    this.effects.burst('hammer', hit.world, E, false, hit.normal);
    if (hit.kind === 'part') {
      const h = hit.part!, ff = this.ship.funnels, dir = this.ray.ray.direction;
      let off = false;
      // Batter a funnel or mast: its base and stays give way after enough blows.
      if (h.funnel >= 0 && ff.isUp(h.funnel)) off = ff.batter(h.funnel, E, dir, h.piece.g, hit.local, this.params.hammerRadius);
      else {
        // Anything else by its size: a ventilator at a blow, a deckhouse hardly ever.
        const key = h.body ?? h.group ?? h.part!, took = (this.battered.get(key) ?? 0) + E, size = Math.max(0.4, h.size);
        this.battered.set(key, took);
        if (h.body || took > 2.5e3 * size ** 3) {
          off = this.ship.fittings.knock(h, dir.clone().setY(Math.max(dir.y, 0.25)).normalize().multiplyScalar(Math.min(14, Math.sqrt((2 * E) / (60 * size ** 2.2))))) && !h.body;
        }
      }
      if (off) this.sounds.audio.caption(`[${h.label} breaks away]`, 2);
      return;
    }
    if (hit.kind === 'deck') return;   // the deck plating shrugs off a hammer: sparks only
    const r = this.ship.phys.damage.impact(this.toV3(hit.local), E, this.params.hammerRadius, this.simTime());
    // The blow's momentum (a 50 t ram at the same energy) — tiny for a 52,000 t ship, but honest.
    this.ship.phys.applyImpulseAt(this.toV3(hit.local), this.toV3(hit.normalLocal.clone().negate()), Math.sqrt(2 * 5e4 * E));
    if (r.tore) this.sounds.audio.caption('[Plate tears open]', 2);
    else if (r.seamOpened) this.sounds.audio.caption('[Rivets pop — seam springs]', 2);
  }

  private explode(hit: Hit) {
    const kg = this.params.charge, s = this.params.standoff;
    const W3 = Math.cbrt(Math.max(kg, 0.01));
    const charge = hit.world.clone().addScaledVector(hit.normal, hit.kind === 'hull' ? s : 0.5);
    const surf = this.waves.height(charge.x, charge.z, this.simTime());
    const underwater = charge.y < surf - 0.5;
    const phys = this.ship.phys;
    if (hit.kind === 'hull') {
      const r = phys.damage.explode(this.toV3(hit.local), kg, s, underwater, this.simTime());
      phys.applyImpulseAt(this.toV3(hit.local), this.toV3(hit.normalLocal.clone().negate()), r.impulse);
    } else if (!hit.part?.body) {
      const { x, y, z } = hit.local, deck = this.ship.phys.profile.deckY(x);
      if (y < deck - 3) {
        // Under her counter or down her side (a screw, the rudder, a bossing): the nearest plating takes the blast from there.
        const hb = phys.hull.halfBreadth(x, y), at = v3(x, y, hit.side * hb);
        const r = phys.damage.explode(at, kg, Math.max(0, Math.abs(z) - hb), underwater, this.simTime());
        phys.applyImpulseAt(at, v3(0, 0, -hit.side), r.impulse);
      } else {
        // On a deck, or on something standing on it: the further up, the less of it the deck feels.
        const top = hit.kind === 'deck' ? y : Math.min(y, this.ship.funnels.shape.deckTop(x)), hb = phys.profile.hb(x, top);
        const at = v3(x, top, THREE.MathUtils.clamp(z, -hb, hb)), felt = kg / (1 + (y - top) / W3) ** 3;
        phys.damage.explodeTop(at, felt, this.simTime());
        phys.applyImpulseAt(at, v3(0, -1, 0), 4e3 * Math.pow(felt, 0.8));
      }
    }
    // Funnels and masts within reach of the blast are thrown off, away from it.
    const ff = this.ship.funnels;
    for (const { i, d, at } of ff.near(charge, 1.3 * W3 + 1, this.ship.pieceRefs())) {
      // Thrown away from the charge (a charge on the part itself: along the line you fired it), and up.
      const away = i === hit.part?.funnel ? this.ray.ray.direction.clone() : at.clone().sub(charge);
      away.setY(0);
      if (away.lengthSq() < 1e-4) away.copy(hit.normal).setY(0);
      const dir = away.normalize().add(new THREE.Vector3(0, 0.6, 0)).normalize();
      const speed = Math.min(30, (6 * W3) / (1 + d * 0.5));
      if (ff.canBend(i)) {
        // The side towards it is blown in; a small charge leaves it folded over there, a big one takes it off as well.
        const g = this.ship.groupAt(ff.xOf(i)), dl = dir.clone().setY(0).normalize().transformDirection(g.matrixWorld.clone().invert());
        const on = i === hit.part?.funnel ? hit.local.clone() : g.worldToLocal(at.clone()).addScaledVector(dl, -ff.widthAlong(i, dl) / 2);
        ff.dent(i, on, dl, 0.6 * W3 + 0.5, 0.3 * speed);
        if (speed < 14 && !ff.isFolded(i)) { if (speed > 5) ff.collapse(i, on, dl.clone().negate(), 'blown in, and folded over'); continue; }
        ff.wrap(i, on, dl.clone().negate(), Math.min(4, speed / 7), 1.4);
      }
      ff.knock(i, this.ship.groupAt(ff.xOf(i)), dir.multiplyScalar(speed), `blown off by ${kg < 10 ? kg.toFixed(1) : kg.toFixed(0)} kg of TNT`);
    }
    this.ship.fittings.blast(charge, kg, this.ship.pieceRefs());
    const obstacles = this.player.phys.obstacles;
    if (obstacles.mines.length || obstacles.bergs.length) obstacles.blast(this.toV3(charge), kg);
    this.effects.burst('explosion', charge, kg, underwater, hit.normal);
    this.sounds.explosion(charge, kg, underwater, this.listener());
  }

  private updateTooltip(e: PointerEvent, hit: Hit | null) {
    if (!hit) { this.tooltip.style.display = 'none'; this.cursor.visible = false; return; }
    const phys = this.ship.phys;
    const ci = phys.damage.compartmentAt(hit.local.x);
    const c = phys.compartments[ci];
    const cell = hit.kind === 'hull' ? phys.damage.cellAt(hit.local.x, hit.local.y, hit.side) : null;
    const s = phys.flooding.state[ci];
    let txt = hit.kind === 'part' ? hit.part!.label
      : hit.kind === 'deck' ? `Deck over ${c.name} · ${hit.side > 0 ? 'starboard' : 'port'} side`
      : `${c.name} · ${hit.side > 0 ? 'starboard' : 'port'} · ${hit.local.y.toFixed(1)} m above keel`;
    const bh = phys.flooding.bulkheads.find((b) => Math.abs(b.x - hit.local.x) < 1);
    if (hit.kind === 'hull' && bh) txt += ` · on bulkhead ${bh.letter}`;
    if (cell) txt += ` · plate ${(cell.thickness * 1000).toFixed(0)} mm, ${cell.wroughtRivets ? 'iron' : 'steel'} rivets`;
    if (cell && cell.dent > 0.01) txt += ` · dent ${(cell.dent * 100).toFixed(0)} cm`;
    if (this.tool === 'flood' && hit.kind === 'hull') txt += s.source > 0 ? ' — click to stop flooding' : ` — click to flood at ${this.params.floodRate.toFixed(1)} m³/s`;
    if (this.tool === 'drain' && hit.kind === 'hull') txt += s.drain > 0 ? ' — click to stop pumps' : ` — click to pump at ${this.params.drainRate.toFixed(1)} m³/s`;
    if (this.tool === 'pull' && hit.kind === 'hull') txt += ` · tear-out ≈ ${(phys.damage.pullCapacity(this.toV3(hit.local)) / 1e6).toFixed(0)} MN`;
    this.tooltip.textContent = txt;
    this.tooltip.style.display = 'block';
    this.tooltip.style.left = `${e.clientX + 14}px`;
    this.tooltip.style.top = `${e.clientY + 14}px`;
    // Cursor ring sized to the tool's reach.
    const rad = this.tool === 'hammer' ? this.params.hammerRadius
      : this.tool === 'throw' ? Thrown.radius(this.params.throwMass)
      : this.tool === 'ice' ? this.params.iceRadius
      : this.tool === 'explosion' ? Math.max(0.5, 0.55 * Math.cbrt(this.params.charge) * Math.max(0, 1 - this.params.standoff / (1.5 * Math.cbrt(this.params.charge))))
      : 0.6;
    this.cursor.visible = true;
    this.cursor.position.copy(hit.world).addScaledVector(hit.normal, 0.1);
    this.cursor.lookAt(hit.world.clone().add(hit.normal));
    this.cursor.scale.setScalar(rad);
  }

  private hauledAt = 0;
  update() {
    const now = performance.now();
    if (this.ice && this.tool === 'hammer' && now > this.ice.next) this.workIce();
    if (this.ice && this.tool === 'pull') {
      // The winch on a berg: it comes slowly, but it comes.
      const w = this.ice, b = this.player.phys.obstacles.bergs.find((o) => o.spec.id === w.id), t = this.simTime(), dt = Math.min(0.5, Math.max(0, t - this.hauledAt));
      this.hauledAt = t;
      if (!b) { this.letGo(); } else if (w.to) {
        const dx = w.to.x - b.x, dz = w.to.z - b.z, l = Math.hypot(dx, dz) || 1, F = this.params.pullForce * Math.min(1, l / 20);
        if (dt > 0) this.player.phys.obstacles.push(w.id, v3(b.x, 0, b.z), ((F * dx) / l) * dt, ((F * dz) / l) * dt);
        (this.slitLine.geometry as THREE.BufferGeometry).setFromPoints([new THREE.Vector3(b.x, w.at.y, b.z), w.to]);
        this.slitLine.geometry.computeBoundingSphere();
        this.slitLine.visible = true;
      }
    }
    if (this.down && this.tool === 'hammer' && now > this.nextHammer && this.hover) {
      this.hammer(this.hover);
      this.nextHammer = now + 330;
    }
    // Ropes
    const pulls = this.traffic.length
      ? [this.player, ...this.traffic].flatMap(ship => ship.phys.pulls.map(p => ({ ship, p })))
      : this.player.phys.pulls.map(p => ({ ship: this.player, p }));
    while (this.ropes.children.length < pulls.length) {
      this.ropes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xe8d07a })));
    }
    this.ropes.children.forEach((l, i) => {
      const line = l as THREE.Line;
      line.visible = i < pulls.length;
      if (!line.visible) return;
      const { p, ship } = pulls[i];
      const a = ship.groupAt(p.local.x).localToWorld(new THREE.Vector3(p.local.x, p.local.y, p.local.z));
      (line.geometry as THREE.BufferGeometry).setFromPoints([a, new THREE.Vector3(p.target.x, p.target.y, p.target.z)]);
      line.geometry.computeBoundingSphere();
      const strain = Math.min(1, p.force / ship.phys.damage.pullCapacity(p.local));
      (line.material as THREE.LineBasicMaterial).color.setRGB(0.9, 0.82 * (1 - strain) + 0.1, 0.45 * (1 - strain));
    });
    // Ice grinding sound decays when the drag stops.
    this.iceSound *= 0.85;
    if (this.hover) this.sounds.scrape('ice-tool', this.hover.world, this.tool === 'ice' && this.down ? this.iceSound : 0);
    else this.sounds.stopScrape('ice-tool');
    // Live stat line
    if (this.statEl) {
      const d = this.ship.phys.damage;
      if (this.tool === 'place' && this.shipMode) {
        const course = this.shipSel && this.fleet?.course(this.shipSel);
        const text = course ? `${this.shipSel!.p.name} · ${course.knots.toFixed(1)} kn` : 'Click water and drag to set heading';
        if (this.statEl.textContent !== text) this.statEl.textContent = text;
        return;
      }
      if (this.tool === 'place') { const b = this.objects.count('berg'), m = this.objects.count('mine'); this.statEl.textContent = `${b} iceberg${b === 1 ? '' : 's'} and ${m} mine${m === 1 ? '' : 's'} in the sea`; return; }
      let txt = `${this.ship.p.name} · Hull leaks: ${d.totalLeakArea().toFixed(2)} m² · energy absorbed ${fmtE(d.totalEnergy)}`;
      if (this.tool === 'pull' && pulls.length) txt += ` · rope load ${(Math.max(...pulls.map(({ p }) => p.force)) / 1e6).toFixed(1)} MN`;
      this.statEl.textContent = txt;
    }
  }
}
