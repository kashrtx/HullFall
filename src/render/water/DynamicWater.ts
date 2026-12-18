import { FlowSheets } from './FlowSheets';
import * as THREE from 'three/webgpu';
import { levelsOf, floodFlows, type Inlet } from '../../sim/FloodFlows';
import { FloodSurface } from '../../sim/FloodSurface';
import { WaveGrid } from '../../world/water/WaveGrid';
import type { ShipEntity } from '../../ship/ShipEntity';
import type { Ocean } from '../../world/Ocean';
import type { WaveField } from '../../world/Waves';
import type { Effects } from '../Effects';
import type { CompartmentStrip } from '../../ui/CompartmentStrip';
import { CavitationTrails } from './CavitationTrails';
import { FloodWater } from './FloodWater';
import { GashWater } from './GashWater';
import { DeckSheet } from './DeckSheet';
import { SpillFx } from './SpillFx';

/** How often where the water comes in is worked out again (real s). */
const FLOWS_EVERY = 0.1;

/**
 * The simulated water (PLAN.md, "Fluid water"), for the High and Ultra presets: the sea round her, the screws'
 * cavitation, water spilling into her and lying in her, and the compartment diagram's moving water. All of it is
 * for display. Deck runoff and flooding are solved independently in ShipPhysics at every graphics setting.
 */
export class DynamicWater {
  readonly group = new THREE.Group();
  on = false;
  /** Milliseconds of CPU it takes a frame, smoothed. */
  cpuMs = 0;
  sea: WaveGrid | null = null;
  private sheet: DeckSheet;
  private streamsView = new FlowSheets();
  readonly spill = new SpillFx();
  readonly trails = new CavitationTrails();
  readonly gash: GashWater;
  private readonly surface: FloodSurface;
  private readonly flood: FloodWater;
  private inlets: Inlet[] = [];
  /** The same streams where they are drawn: at the holes as the plating has been crushed. */
  private streams: Inlet[] = [];
  private readonly rushing: { x: number; z: number; q: number }[] = [];
  private flowsIn = 0;
  private building = false;
  private readonly v = new THREE.Vector3();

  constructor(private readonly renderer: THREE.WebGPURenderer, private readonly ship: ShipEntity, private readonly ocean: Ocean,
    private readonly waves: WaveField, private readonly effects: Effects, private readonly strip: CompartmentStrip) {
    const phys = ship.phys;
    this.surface = new FloodSurface(phys.compartments);
    this.flood = new FloodWater(phys.compartments, this.surface, phys.hull, (x, y, side) => ship.damageView.inwardAt(x, y, side));
    this.gash = new GashWater(phys, ship.damageView, ship.crumple);
    this.sheet = new DeckSheet(ship);
    this.group.add(this.streamsView.mesh, this.sheet.mesh, this.trails.mesh, this.spill.group, this.gash.mesh);
    this.group.visible = false;
    phys.damage.onVisual.push((v) => {
      if (v.type !== 'reset') return;
      this.surface.reset();
      this.rushing.length = 0;
      this.spill.clear();
      this.inlets = [];
      this.streams = [];
      this.flowsIn = 0;
    });
  }

  /** Only the wave grid requires WebGPU. */
  get possible() { return !!(this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend; }

  setOn(want: boolean) {
    const on = want;
    if (on === this.on) return;
    this.on = on;
    this.group.visible = on;
    this.ship.cutaway.setSurface(on ? this.flood : null);
    this.strip.setLive(on);
    if (on) { if (this.possible) void this.buildSea(); return; }
    this.surface.reset();
    this.rushing.length = 0;
    this.flowsIn = 0;
    this.spill.clear();
    this.inlets = [];
    this.streams = [];
    this.effects.onDisturb = null;
    if (this.sea) { this.ocean.attach(null); this.sea = null; }    // (attach disposes of it)
  }

  private async buildSea() {
    if (this.building || this.sea) return;
    this.building = true;
    try {
      const sea = await WaveGrid.create(this.renderer, this.waves, () => this.ocean.hullTable(), () => this.ship.screws());
      if (!sea) return;
      if (!this.on) { sea.dispose(); return; }
      this.sea = sea;
      this.ocean.attach(sea);
      this.effects.onDisturb = (x, z, radius, height) => sea.disturb(x, z, radius, height);
    } finally {
      this.building = false;
    }
  }

  shiftOrigin(dx: number, dz: number) { this.spill.shiftOrigin(dx, dz); this.trails.shiftOrigin(dx, dz); }

  /**
   * Once a frame, after Effects.update (whose view of the camera the particles use).
   * @param simDt simulated seconds this frame (0 while paused)
   * @param frameDt real seconds
   * @param light how light it is, 0…1
   */
  update(simDt: number, frameDt: number, renderT: number, camera: THREE.PerspectiveCamera, light: number) {
    if (!this.on) return;
    const t0 = performance.now(), phys = this.ship.phys, f = phys.flooding, segs = phys.segments, pieces = this.ship.pieceRefs();
    const levels = levelsOf(segs.map((s) => s.body)), v = this.v;
    const at = (c: number) => Math.min(f.segOf?.[c] ?? 0, levels.length - 1), up = (c: number) => levels[at(c)].up;
    const pieceOf = (c: number) => pieces[Math.min(at(c), pieces.length - 1)].g;
    if (f.damageTime !== null || f.totalWater > 0.01 || f.state.some((s) => s.source > 0)) {
      this.flowsIn -= frameDt;
      if (this.flowsIn <= 0) {
        this.flowsIn = FLOWS_EVERY;
        this.inlets = floodFlows(f, levels);
        const field = this.ship.crumple, d = { x: 0, y: 0, z: 0 };
        this.streams = !field.crumpled ? this.inlets : this.inlets.map((o) => {
          field.folded(o, d);
          return { ...o, x: o.x + d.x, y: o.y + d.y, z: o.z + d.z };
        });
        this.rushing.length = 0;
        for (const o of [...this.streams].sort((p, q) => q.q - p.q)) {
          if (o.kind !== 'sea' || this.rushing.length >= 5) continue;
          v.set(o.x, o.y, o.z - o.nz * 1.8).applyMatrix4(pieceOf(o.into).matrixWorld);
          // (Felt at the surface from a hole no deeper than a few metres.)
          const felt = Math.exp(-Math.max(0, -v.y) / 5);
          if (felt > 0.1) this.rushing.push({ x: v.x, z: v.z, q: o.q * felt });
        }
      }
    } else { this.inlets.length = 0; this.streams.length = 0; this.rushing.length = 0; }
    // Never retain a cached jet into a drained compartment between flow samples.
    for (let i = this.inlets.length - 1; i >= 0; i--) {
      if (f.state[this.inlets[i].into].volume > 0) continue;
      this.inlets.splice(i, 1);
      if (this.streams !== this.inlets) this.streams.splice(i, 1);
    }
    this.sheet.update();
    this.streamsView.update(simDt, this.streams, pieceOf);
    this.sea?.setInflows(this.rushing);
    if (this.sea) this.sea.rudder = (phys.propulsion.rudderAngle * Math.PI) / 180;

    if (simDt > 0) this.surface.update(simDt, (c) => f.state[c].volume, up, this.inlets);
    if (this.strip.visible) this.strip.animate(simDt > 0 ? frameDt : 0, (c) => f.state[c].volume / phys.compartments[c].capacity, up, this.inlets, f.openings);

    const frames = (x: number) => this.ship.groupAt(x), aft = segs[segs.length - 1].body.linvel();
    v.set(1, 0, 0).transformDirection(frames(2).matrixWorld);
    const speed = v.x * aft.x + v.y * aft.y + v.z * aft.z;
    this.trails.update(simDt, this.ship.screws(), frames, speed, camera.position, (x, z) => this.waves.height(x, z, renderT), light,
      { halfBreadth: (x, y) => phys.hull.halfBreadth(x, y), rudder: (phys.propulsion.rudderAngle * Math.PI) / 180 });

    // Falling water is shown at its own pace, but has to keep up with her at any time scale.
    const real = simDt > 0 ? Math.min(frameDt, 0.05) : 0, pace = real > 0 ? simDt / real : 0, main = phys.main.body.linvel();
    this.spill.update(real, this.streams, pieceOf, { x: main.x * pace, y: main.y * pace, z: main.z * pace }, this.effects.particleScale, light,
      (x, z) => this.waves.height(x, z, renderT) + this.ocean.shipWaveHeight(x, z), (c) => (f.state[c].volume > 1 ? f.state[c].sol.level : -Infinity));
    for (const p of this.spill.pools) this.effects.presentPool(p);
    this.gash.update(simDt, pieces, (x, z) => this.waves.height(x, z, renderT) + this.ocean.shipWaveHeight(x, z), light);
    this.cpuMs += (performance.now() - t0 - this.cpuMs) * 0.05;
  }
}
