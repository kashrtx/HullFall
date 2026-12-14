import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ShipEntity } from '../ship/ShipEntity';
import type { Pull } from '../ship/ShipPhysics';
import type { WaveField } from '../world/Waves';
import type { Effects } from '../render/Effects';
import type { WorldSounds } from '../audio/WorldSounds';
import { DEFAULT_ICE_ENERGY_PER_M } from '../sim/HullDamage';
import { v3 } from '../core/math';

export type ToolId = 'none' | 'hammer' | 'slicer' | 'explosion' | 'ice' | 'flood' | 'drain' | 'pull';
export const TOOL_ORDER: ToolId[] = ['none', 'hammer', 'slicer', 'explosion', 'ice', 'flood', 'drain', 'pull'];
const TOOL_INFO: Record<ToolId, { icon: string; name: string; help: string }> = {
  none: { icon: '🖐', name: 'Camera', help: 'No tool — drag to orbit.' },
  hammer: { icon: '🔨', name: 'Hammer', help: 'Click the hull to strike; hold to keep hitting. Dents first, then rivet seams spring, then the plate tears. Batter a funnel or mast and it comes off.' },
  slicer: { icon: '✂', name: 'Slicer', help: 'Cuts as you drag, wherever the blade goes: along the hull it cuts a slit (across a bulkhead it cuts into both compartments). Drag across the deck to sever it; cut deck and sides through and she parts there at once. Drag across a funnel or mast to cut it down.' },
  explosion: { icon: '💥', name: 'Explosion', help: 'Click to detonate a charge on (or off) the hull, on the deck or on a funnel or mast. Below the waterline it acts like a mine or torpedo. It dents and tears the plating, blows holes in the deck, weakens the hull girder (big enough, and she breaks) and throws off funnels and masts nearby.' },
  ice: { icon: '🧊', name: 'Ice', help: 'Drag along the hull: an iceberg spur grinding past, springing seams along its track (the 1912 damage mode).' },
  flood: { icon: '🌊', name: 'Flood', help: 'Click the hull to pour water into that compartment; click again to stop.' },
  drain: { icon: '🪣', name: 'Drain', help: 'Click the hull to pump that compartment out; click again to stop.' },
  pull: { icon: '🪝', name: 'Pull', help: 'Pliers on a winch: grab the hull (any piece of it), a funnel or a mast and drag. Lift her by the bow and the weight aft bends the whole hull; past yield it stays bent, and working it up and down fatigues the steel until it cracks and snaps. Grab a sliced-off piece to lift it out and set it down elsewhere (Keep rope fast to leave it hanging). Funnels and masts are torn off.' },
};

const CSS = `
#tools { position: fixed; left: 12px; top: 240px; z-index: 6; display: flex; gap: 8px; align-items: flex-start; font: 12px system-ui, sans-serif; color: #e8eef2; }
#tools .bar { display: grid; grid-auto-flow: column; grid-template-rows: repeat(var(--tool-rows, 8), auto); gap: 4px; background: rgba(8,14,20,.72); border: 1px solid rgba(255,255,255,.08); border-radius: 8px; padding: 5px; }
#tools .bar button { width: 46px; height: 42px; border-radius: 6px; border: 1px solid transparent; background: rgba(255,255,255,.04); color: #fff; cursor: pointer; font-size: 18px; line-height: 1; position: relative; }
#tools .bar button small { display: block; font-size: 8.5px; color: #9fb7c8; margin-top: 2px; }
#tools .bar button kbd { position: absolute; right: 3px; top: 2px; font: 8px monospace; color: #7f93a3; }
#tools .bar button.on { background: rgba(224,184,90,.25); border-color: #e0b85a; }
#tools .opts { background: rgba(8,14,20,.8); border: 1px solid rgba(255,255,255,.08); border-radius: 8px; padding: 8px 10px; width: 230px; display: none; max-height: var(--tool-max-h, none); overflow-y: auto; scrollbar-width: thin; }
#tools .opts.show { display: block; }
#tools .opts h4 { margin: 0 0 4px; font-size: 13px; }
#tools .opts p { margin: 0 0 6px; color: #9fb7c8; line-height: 1.35; }
#tools .opts label { display: block; margin: 6px 0 2px; color: #cfdbe4; }
#tools .opts input[type=range] { width: 150px; vertical-align: middle; }
#tools .opts .v { display: inline-block; width: 64px; text-align: right; font-variant-numeric: tabular-nums; color: #fff; }
#tools .opts .stat { margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,.08); color: #cfdbe4; }
#tooltip { position: fixed; z-index: 9; pointer-events: none; background: rgba(0,0,0,.75); color: #fff; font: 12px system-ui; padding: 3px 8px; border-radius: 4px; display: none; white-space: nowrap; }
`;

interface Param { key: string; label: string; min: number; max: number; log?: boolean; step?: number; fmt: (v: number) => string }
const fmtE = (j: number) => (j >= 1e6 ? `${(j / 1e6).toFixed(j >= 1e7 ? 0 : 1)} MJ` : `${(j / 1e3).toFixed(0)} kJ`);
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
  pull: [{ key: 'pullForce', label: 'Winch force', min: 0.1e6, max: 600e6, log: true, fmt: (v) => `${(v / 1e6).toFixed(v < 1e6 ? 2 : 1)} MN` }],
};

/** What the pointer is on: the hull side, the deck (or the houses on it), or a funnel or mast. */
interface Hit { world: THREE.Vector3; local: THREE.Vector3; normal: THREE.Vector3; normalLocal: THREE.Vector3; side: number; kind: 'hull' | 'deck' | 'part'; part: number; dist: number }

/** Damage tools: toolbar + hull picking + actions. Everything goes through ShipPhysics/HullDamage. */
export class Tools {
  tool: ToolId = 'none';
  params: Record<string, number> = {
    hammerEnergy: 3e5, hammerRadius: 0.5, slitWidth: 0.05, charge: 200, standoff: 0,
    iceEnergy: DEFAULT_ICE_ENERGY_PER_M, iceRadius: 0.6, floodRate: 2, drainRate: 2, pullForce: 100e6,
  };
  keepRope = false;
  /** Pliers clamp: the grip never tears out, so the hull bends, yields and snaps instead. */
  clampGrip = true;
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
  /** Pliers on a funnel or mast: grip point and where the rope is hauled. */
  private partPull: { i: number; grip: Hit; target: THREE.Vector3 } | null = null;
  /** Slicer: where the blade last cut to (it cuts continuously as you drag). */
  private sliceLast: Hit | null = null;
  private sliceSoundAt = 0;
  private pullPlane = new THREE.Plane();
  private cursor: THREE.Mesh;
  private slitLine: THREE.Line;
  private ropes = new THREE.Group();
  private statEl: HTMLDivElement | null = null;
  private iceSound = 0;
  /** Marks on the deck (blast holes, cuts): they ride with the ship. */
  private readonly deckMarks = new THREE.Group();
  private readonly markMat = new THREE.MeshBasicMaterial({ color: 0x0b0908, transparent: true, opacity: 0.88, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  onToolChange: ((t: ToolId) => void) | null = null;
  listener: () => THREE.Vector3 = () => new THREE.Vector3();

  constructor(
    private ship: ShipEntity, private camera: THREE.PerspectiveCamera, private controls: OrbitControls,
    private dom: HTMLElement, scene: THREE.Scene, private waves: WaveField, private effects: Effects, private sounds: WorldSounds,
    private simTime: () => number,
  ) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.id = 'tools';
    this.el.innerHTML = `<div class="bar">${TOOL_ORDER.map((t, i) => `<button data-t="${t}" title="${TOOL_INFO[t].name} (${i})"><kbd>${i}</kbd>${TOOL_INFO[t].icon}<small>${TOOL_INFO[t].name}</small></button>`).join('')}</div><div class="opts"></div>`;
    document.body.appendChild(this.el);
    this.opts = this.el.querySelector('.opts')!;
    this.el.querySelector('.bar')!.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) this.select(b.dataset.t as ToolId);
    });
    this.tooltip = document.createElement('div'); this.tooltip.id = 'tooltip'; document.body.appendChild(this.tooltip);

    this.cursor = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffd060, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
    this.cursor.renderOrder = 10;
    this.cursor.visible = false;
    scene.add(this.cursor);
    this.slitLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xff5040, depthTest: false }));
    this.slitLine.renderOrder = 10;
    this.slitLine.visible = false;
    scene.add(this.slitLine, this.ropes);

    dom.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    this.ship.phys.onPullTear = (_p, w) => {
      this.sounds.impact(w, 5e7, 'steel', this.listener());
      this.sounds.audio.caption('[Plating tears away — rope parts]', 2.5);
    };
    // Deck marks ride with the bow piece; cleared when the hull is repaired or the ship reset.
    this.ship.group.add(this.deckMarks);
    const warm = new THREE.Mesh(new THREE.CircleGeometry(0.01, 6), this.markMat);   // compiled up front, not at the first blast
    warm.position.set(0, -50, 0);
    this.deckMarks.add(warm);
    this.ship.phys.damage.onVisual.push((v) => {
      if (v.type !== 'reset') return;
      for (const m of [...this.deckMarks.children]) if (m !== warm) { m.removeFromParent(); (m as THREE.Mesh).geometry.dispose(); }
      for (const m of this.pieceMarks) { m.removeFromParent(); m.geometry.dispose(); }
      this.pieceMarks = [];
    });
    this.select('none');
  }

  /** The piece of the ship carrying ship-frame x. */
  private pieceAt(x: number): THREE.Object3D { return this.ship.groupAt(x); }

  /** The piece group an object hangs under (the ship's own group if none). */
  private pieceOf(o: THREE.Object3D | null): THREE.Object3D {
    const groups = new Set<THREE.Object3D>(this.ship.pieceRefs().map((p) => p.g));
    for (; o; o = o.parent) if (groups.has(o)) return o;
    return this.ship.group;
  }

  /** A dark mark lying on the deck at ship-frame p (a blast hole) or along a → b (a cut). */
  private markDeck(a: THREE.Vector3, b: THREE.Vector3 | null, size: number) {
    let g: THREE.BufferGeometry;
    if (b) {
      const len = a.distanceTo(b);
      g = new THREE.PlaneGeometry(len, Math.max(0.08, size), 1, 1).rotateX(-Math.PI / 2).rotateY(-Math.atan2(b.z - a.z, b.x - a.x));
      g.translate((a.x + b.x) / 2, Math.max(a.y, b.y) + 0.06, (a.z + b.z) / 2);
    } else {
      g = new THREE.CircleGeometry(size, 24).rotateX(-Math.PI / 2).translate(a.x, a.y + 0.06, a.z);
    }
    // On the piece carrying it (each piece has its own frame once she is in pieces).
    const m = new THREE.Mesh(g, this.markMat);
    const piece = this.pieceAt(b ? (a.x + b.x) / 2 : a.x);
    if (piece === this.ship.group) this.deckMarks.add(m);
    else { piece.add(m); this.pieceMarks.push(m); }
  }
  /** Deck marks made on pieces other than the bow (removed on reset, like `deckMarks`). */
  private pieceMarks: THREE.Mesh[] = [];

  set visible(v: boolean) { this.el.style.display = v ? '' : 'none'; }

  select(t: ToolId) {
    this.tool = t;
    this.el.querySelectorAll('.bar button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.t === t));
    // With a tool, the left button is the tool: orbit with the right button, pan with the middle.
    const M = THREE.MOUSE;
    this.controls.mouseButtons = t === 'none'
      ? { LEFT: M.ROTATE, MIDDLE: M.DOLLY, RIGHT: M.PAN }
      : { LEFT: null as unknown as THREE.MOUSE, MIDDLE: M.PAN, RIGHT: M.ROTATE };
    this.renderOpts();
    this.cursor.visible = false;
    this.onToolChange?.(t);
  }

  private renderOpts() {
    const t = this.tool;
    if (t === 'none') { this.opts.classList.remove('show'); return; }
    this.opts.classList.add('show');
    const info = TOOL_INFO[t];
    this.opts.innerHTML = `<h4>${info.icon} ${info.name}</h4><p>${info.help}</p>`;
    for (const p of PARAMS[t] ?? []) {
      const lab = document.createElement('label'); lab.textContent = p.label;
      const inp = document.createElement('input'); inp.type = 'range';
      const toSlider = (v: number) => (p.log ? (Math.log(v) - Math.log(p.min)) / (Math.log(p.max) - Math.log(p.min)) : (v - p.min) / (p.max - p.min));
      const fromSlider = (s: number) => (p.log ? Math.exp(Math.log(p.min) + s * (Math.log(p.max) - Math.log(p.min))) : p.min + s * (p.max - p.min));
      inp.min = '0'; inp.max = '1'; inp.step = '0.001';
      inp.value = String(toSlider(this.params[p.key]));
      const val = document.createElement('span'); val.className = 'v'; val.textContent = p.fmt(this.params[p.key]);
      inp.addEventListener('input', () => {
        let v = fromSlider(Number(inp.value));
        if (p.step) v = Math.round(v / p.step) * p.step;
        this.params[p.key] = v; val.textContent = p.fmt(v);
      });
      this.opts.append(lab, inp, val);
    }
    if (t === 'pull') {
      const l = document.createElement('label');
      l.innerHTML = `<input type="checkbox" ${this.keepRope ? 'checked' : ''}> Keep rope fast after release`;
      l.querySelector('input')!.addEventListener('change', (e) => { this.keepRope = (e.target as HTMLInputElement).checked; });
      const c = document.createElement('label');
      c.innerHTML = `<input type="checkbox" ${this.clampGrip ? 'checked' : ''}> Clamp grip (never tears out; off: plating rips out past its strength)`;
      c.querySelector('input')!.addEventListener('change', (e) => { this.clampGrip = (e.target as HTMLInputElement).checked; });
      this.opts.append(c);
      const b = document.createElement('button'); b.textContent = 'Cast off all ropes';
      b.style.marginTop = '6px';
      b.addEventListener('click', () => { this.ship.phys.pulls = []; });
      this.opts.append(l, b);
    }
    this.statEl = document.createElement('div'); this.statEl.className = 'stat';
    this.opts.append(this.statEl);
  }

  // ---- picking ----
  /**
   * What is under the pointer: the hull side (its mesh), a funnel or mast (their meshes), or the
   * deck, found by marching the ray through the ship's frame against her deck surface (the boat
   * deck over the superstructure): cheap enough to run on every mouse move.
   */
  private pick(e: PointerEvent): Hit | null {
    const r = this.dom.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const ship = this.ship, ff = ship.funnels;
    let best: Hit | null = null;
    // Every piece's hull (rays ignore the clip planes: a hit counts only inside that piece's length).
    for (const hp of ship.hullPicks()) {
      if (!hp.g.visible) continue;
      for (const h of this.ray.intersectObject(hp.mesh, false)) {
        if (!h.face || (best && h.distance >= best.dist)) break;
        const local = hp.g.worldToLocal(h.point.clone());
        if (local.x < hp.xa || local.x >= hp.xb) continue;
        const normalLocal = h.face.normal.clone();
        // Faces seen from inside (through a hole) — flip to the outward normal.
        if (normalLocal.z * local.z < 0 && Math.abs(local.z) > 1) normalLocal.negate();
        const normal = normalLocal.clone().transformDirection(hp.g.matrixWorld);
        best = { world: h.point.clone(), local, normal, normalLocal, side: local.z >= 0 ? 1 : -1, kind: 'hull', part: -1, dist: h.distance };
        break;
      }
    }
    const parts = ff.pickables().filter((o) => o.visible && o.parent?.visible !== false);
    for (const ph of this.ray.intersectObjects(parts, true)) {
      if (!(ph.object as THREE.Mesh).isMesh || (best && ph.distance >= best.dist)) continue;
      const i = ff.partOf(ph.object);
      if (i < 0) continue;
      const piece = this.pieceOf(ph.object);
      const local = piece.worldToLocal(ph.point.clone());
      const n = ph.face ? ph.face.normal.clone().transformDirection(ph.object.matrixWorld) : this.ray.ray.direction.clone().negate();
      best = { world: ph.point.clone(), local, normal: n, normalLocal: n.clone().transformDirection(piece.matrixWorld.clone().invert()), side: local.z >= 0 ? 1 : -1, kind: 'part', part: i, dist: ph.distance };
      break;
    }
    // Deck: first point along the ray that is below the deck surface and inside the ship's breadth,
    // in each piece's own frame and length.
    const sh = ff.shape;
    for (const hp of ship.hullPicks()) {
      const inv = hp.g.matrixWorld.clone().invert();
      const o = this.ray.ray.origin.clone().applyMatrix4(inv), d = this.ray.ray.direction.clone().transformDirection(inv);
      const tMax = Math.min(best ? best.dist : 3000, 3000);
      const x0 = Math.max(sh.xMin, hp.xa), x1 = Math.min(sh.xMax, hp.xb);
      let prevAbove = true;
      for (let tt = 0, step = 0.6; tt < tMax; tt += step) {
        const x = o.x + d.x * tt, y = o.y + d.y * tt, z = o.z + d.z * tt;
        step = Math.max(0.4, tt * 0.004);
        if (x < x0 || x > x1) { prevAbove = true; continue; }
        const top = sh.deckTop(x);
        const inside = y <= top && Math.abs(z) <= sh.halfBreadth(x, Math.min(y, top));
        if (inside && prevAbove && y > top - 1.5) {
          const local = new THREE.Vector3(x, top, z);
          if (best && tt > best.dist - 0.5) break;
          const world = hp.g.localToWorld(local.clone());
          const normalLocal = new THREE.Vector3(0, 1, 0);
          best = { world, local, normal: normalLocal.clone().transformDirection(hp.g.matrixWorld), normalLocal, side: z >= 0 ? 1 : -1, kind: 'deck', part: -1, dist: tt };
          break;
        }
        prevAbove = !inside;
      }
    }
    return best;
  }

  private toV3(v: THREE.Vector3) { return v3(v.x, v.y, v.z); }

  private onDown(e: PointerEvent) {
    if (this.tool === 'none' || e.button !== 0) return;
    const hit = this.pick(e);
    if (!hit) return;
    e.preventDefault();
    this.down = { hit, t: performance.now() };
    this.last = hit;
    const phys = this.ship.phys;
    if (this.tool === 'pull' && hit.kind === 'part' && this.ship.funnels.isUp(hit.part)) {
      this.pullPlane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), hit.world);
      this.partPull = { i: hit.part, grip: hit, target: hit.world.clone() };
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
      case 'slicer': this.sliceLast = hit; break;
    }
  }

  private onMove(e: PointerEvent) {
    if (this.tool === 'none') { this.tooltip.style.display = 'none'; return; }
    if (this.dragPull) {
      const r = this.dom.getBoundingClientRect();
      this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.ray.setFromCamera(this.ndc, this.camera);
      const p = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
      if (p) this.dragPull.target = this.toV3(p);
    }
    if (this.partPull) this.haulPart(e);
    const hit = this.pick(e);
    this.hover = hit;
    this.updateTooltip(e, hit);
    if (!this.down || !hit) return;
    if (this.tool === 'slicer') this.sliceTo(hit, 0.8);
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

  private onUp(e: PointerEvent) {
    if (e.button !== 0) return;
    if (this.down && this.tool === 'slicer' && this.hover) this.sliceTo(this.hover, 0.2);
    this.sliceLast = null;
    if (this.partPull) { this.partPull = null; this.slitLine.visible = false; }
    if (this.dragPull && !this.keepRope) this.ship.phys.pulls = this.ship.phys.pulls.filter((p) => p !== this.dragPull);
    this.dragPull = null;
    this.down = null;
    this.last = null;
  }

  /**
   * Slicer: cut from where the blade last was to `hit`, as you drag (like a knife through fruit).
   * Along the shell it follows the plating; across the deck it severs the deck; through a funnel
   * or mast it cuts it off at the base and it falls the way you are cutting.
   */
  private sliceTo(hit: Hit, minLen: number) {
    const a = this.sliceLast;
    if (!a) return;
    const ff = this.ship.funnels, phys = this.ship.phys;
    const dir = hit.world.clone().sub(a.world).setY(0);
    let cutAt: Hit | null = null;
    if (hit.kind === 'part' && ff.isUp(hit.part)) {
      ff.knock(hit.part, this.pieceAt(hit.local.x), dir.lengthSq() > 0.01 ? dir.normalize().multiplyScalar(2.5) : dir, 'cut through at its base');
      cutAt = hit;
    } else if (a.kind === 'hull' && hit.kind === 'hull' && hit.side === a.side) {
      const d = hit.local.distanceTo(a.local);
      if (d < minLen) return;
      if (d < 60) {
        const path = this.surfacePath(a, hit);
        for (let i = 1; i < path.length; i++) phys.damage.cut(this.toV3(path[i - 1]), this.toV3(path[i]), this.params.slitWidth, this.simTime());
        cutAt = hit;
      }
    } else if (a.kind === 'deck' && hit.kind === 'deck') {
      const d = hit.local.distanceTo(a.local);
      if (d < minLen) return;
      if (d < 60) {
        phys.damage.cutDeck(this.toV3(a.local), this.toV3(hit.local), this.params.slitWidth, this.simTime());
        this.markDeck(a.local, hit.local, Math.max(0.12, this.params.slitWidth * 2));
        cutAt = hit;
      }
    }
    this.sliceLast = hit;   // a jump (other side, hull to deck, too far) starts a new cut from here
    if (!cutAt) return;
    const now = performance.now();
    if (now < this.sliceSoundAt) return;   // sparks and sound a few times a second, not every move
    this.sliceSoundAt = now + 120;
    this.sounds.cutting(cutAt.world, this.listener());
    this.effects.burst('cut', cutAt.world, 1, false, cutAt.normal);
  }

  /**
   * Hauling on a funnel or mast: the rope stretches as you drag (full winch force at 20 m, like a hull
   * pull); once its pull beats what the base and stays hold, the part is torn off toward you.
   */
  private haulPart(e: PointerEvent) {
    const pp = this.partPull!;
    const r = this.dom.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const p = this.ray.ray.intersectPlane(this.pullPlane, new THREE.Vector3());
    if (!p) return;
    pp.target.copy(p);
    const ff = this.ship.funnels;
    if (!ff.isUp(pp.i)) { this.partPull = null; this.slitLine.visible = false; return; }
    const g = this.slitLine.geometry as THREE.BufferGeometry;
    g.setFromPoints([pp.grip.world, p]);
    this.slitLine.visible = true;
    const stretch = p.distanceTo(pp.grip.world);
    const force = Math.min(this.params.pullForce, (this.params.pullForce * stretch) / 20);
    // Base and guys hold ≈ 3 MN at the rope for a funnel (more for a mast: its strength factor).
    const hold = 3e6 * ff.strengthOf(pp.i);
    if (this.statEl) this.statEl.textContent = `Rope load ${(force / 1e6).toFixed(1)} MN of ${(hold / 1e6).toFixed(1)} MN to tear it off`;
    if (force < hold) return;
    const dir = p.clone().sub(pp.grip.world);
    const piece = this.pieceAt(pp.grip.local.x);
    ff.knock(pp.i, piece, dir.normalize().multiplyScalar(Math.min(10, 2 + force / hold)), 'torn off by the winch');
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
      // Batter a funnel or mast: its base and stays give way after enough blows.
      const off = this.ship.funnels.batter(hit.part, E, this.ray.ray.direction, this.pieceAt(hit.local.x));
      if (off) this.sounds.audio.caption(`[${this.ship.funnels.label(hit.part)} breaks away]`, 2);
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
    } else {
      // On the deck, or on a funnel or mast (the charge goes off at its foot, on the deck).
      const at = hit.kind === 'part' ? new THREE.Vector3(hit.local.x, this.ship.funnels.shape.deckTop(hit.local.x), hit.local.z * 0.3) : hit.local.clone();
      const r = phys.damage.explodeTop(this.toV3(at), kg, this.simTime());
      phys.applyImpulseAt(this.toV3(at), v3(0, -1, 0), 4e3 * Math.pow(kg, 0.8));
      this.markDeck(at, null, Math.max(0.4, r.holeRadius));
    }
    // Funnels and masts within reach of the blast are thrown off, away from it.
    const ff = this.ship.funnels;
    for (const { i, d, at } of ff.near(charge, 1.3 * W3 + 1, this.ship.pieceRefs())) {
      // Thrown away from the charge (a charge on the part itself: along the line you fired it), and up.
      const away = i === hit.part ? this.ray.ray.direction.clone() : at.clone().sub(charge);
      away.setY(0);
      if (away.lengthSq() < 1e-4) away.copy(hit.normal).setY(0);
      const dir = away.normalize().add(new THREE.Vector3(0, 0.6, 0)).normalize();
      const speed = Math.min(30, (6 * W3) / (1 + d * 0.5));
      ff.knock(i, this.pieceAt(hit.local.x), dir.multiplyScalar(speed), `blown off by ${kg < 10 ? kg.toFixed(1) : kg.toFixed(0)} kg of TNT`);
    }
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
    let txt = hit.kind === 'part' ? `${this.ship.funnels.label(hit.part)}`
      : hit.kind === 'deck' ? `Deck over ${c.name} · ${hit.side > 0 ? 'starboard' : 'port'} side`
      : `${c.name} · ${hit.side > 0 ? 'starboard' : 'port'} · ${hit.local.y.toFixed(1)} m above keel`;
    const bh = phys.flooding.bulkheads.find((b) => Math.abs(b.x - hit.local.x) < 1);
    if (hit.kind === 'hull' && bh) txt += ` · on bulkhead ${bh.letter}`;
    if (cell) txt += ` · plate ${(cell.thickness * 1000).toFixed(0)} mm, ${cell.wroughtRivets ? 'iron' : 'steel'} rivets`;
    if (cell && cell.dent > 0.01) txt += ` · dent ${(cell.dent * 100).toFixed(0)} cm`;
    if (this.tool === 'flood') txt += s.source > 0 ? ' — click to stop flooding' : ` — click to flood at ${this.params.floodRate.toFixed(1)} m³/s`;
    if (this.tool === 'drain') txt += s.drain > 0 ? ' — click to stop pumps' : ` — click to pump at ${this.params.drainRate.toFixed(1)} m³/s`;
    if (this.tool === 'pull') txt += ` · tear-out ≈ ${(phys.damage.pullCapacity(this.toV3(hit.local)) / 1e6).toFixed(0)} MN`;
    this.tooltip.textContent = txt;
    this.tooltip.style.display = 'block';
    this.tooltip.style.left = `${e.clientX + 14}px`;
    this.tooltip.style.top = `${e.clientY + 14}px`;
    // Cursor ring sized to the tool's reach.
    const rad = this.tool === 'hammer' ? this.params.hammerRadius
      : this.tool === 'ice' ? this.params.iceRadius
      : this.tool === 'explosion' ? Math.max(0.5, 0.55 * Math.cbrt(this.params.charge) * Math.max(0, 1 - this.params.standoff / (1.5 * Math.cbrt(this.params.charge))))
      : 0.6;
    this.cursor.visible = true;
    this.cursor.position.copy(hit.world).addScaledVector(hit.normal, 0.1);
    this.cursor.lookAt(hit.world.clone().add(hit.normal));
    this.cursor.scale.setScalar(rad);
  }

  update() {
    const now = performance.now();
    if (this.down && this.tool === 'hammer' && now > this.nextHammer && this.hover) {
      this.hammer(this.hover);
      this.nextHammer = now + 330;
    }
    // Ropes
    const pulls = this.ship.phys.pulls;
    while (this.ropes.children.length < pulls.length) {
      this.ropes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xe8d07a })));
    }
    this.ropes.children.forEach((l, i) => {
      const line = l as THREE.Line;
      line.visible = i < pulls.length;
      if (!line.visible) return;
      const p = pulls[i];
      const a = this.ship.groupAt(p.local.x).localToWorld(new THREE.Vector3(p.local.x, p.local.y, p.local.z));
      (line.geometry as THREE.BufferGeometry).setFromPoints([a, new THREE.Vector3(p.target.x, p.target.y, p.target.z)]);
      const strain = p.force / this.ship.phys.damage.pullCapacity(p.local);
      (line.material as THREE.LineBasicMaterial).color.setRGB(0.9, 0.82 * (1 - strain) + 0.1, 0.45 * (1 - strain));
    });
    // Ice grinding sound decays when the drag stops.
    this.iceSound *= 0.85;
    if (this.hover) this.sounds.scrape('ice-tool', this.hover.world, this.tool === 'ice' && this.down ? this.iceSound : 0);
    // Live stat line
    if (this.statEl) {
      const d = this.ship.phys.damage;
      let txt = `Hull leaks: ${d.totalLeakArea().toFixed(2)} m² · energy absorbed ${fmtE(d.totalEnergy)}`;
      if (this.tool === 'pull' && pulls.length) txt += ` · rope load ${(Math.max(...pulls.map((p) => p.force)) / 1e6).toFixed(1)} MN`;
      this.statEl.textContent = txt;
    }
  }
}
