import { G, RHO_SEA, rotate, v3, type Quat, type Vec3 } from '../core/math';
import { FloodingSystem } from './Flooding';
import { stillWater, type HydrostaticSolver } from './Hydrostatics';
import { MassModel, type WeightItem } from './MassModel';

/** What is to become of her: `secs` until she founders, counted from `at` (sim time). */
export interface Verdict { floats: boolean; secs: number; at: number }

/**
 * Seconds to a step and how many ahead it looks (help is there by then), and the water moved in pieces of so many: in
 * tens it sloshed to and fro between the holes of a torn bow and over a bulkhead that in truth holds.
 */
const STEP = 10, HORIZON = 10 * 3600, FLOW_STEP = 2;
/** She has settled when, for SETTLED (s), her water has changed less than SETTLED_WATER (m³) and none spills over a bulkhead. */
const SETTLED = 3600, SETTLED_WATER = 40;
/** Past saving: deeper by an end than this (rad), or further over. */
const LOST_TRIM = 0.2, LOST_HEEL = 1.05;
/** Steps toward her equilibrium each step of flooding, and the share of the way each goes. */
const SETTLE_STEPS = 6, RELAX = 0.65;
/** Waterplane area and its second moment lengthwise, as shares of L·B and L³·B (for how big a step to take, only). */
const PLANE_AREA = 0.8, PLANE_MOMENT = 0.05;
/** Righting arm per radian (m) that a step in heel is sized by. */
const ROLL_ARM = 2.5;

/** Where she has got to so many seconds on: her water, and how she lies in it. */
export interface Ahead { secs: number; water: number[]; y: number; trim: number; heel: number }

export interface Afloat {
  flooding: FloodingSystem;
  solver: HydrostaticSolver;
  base: MassModel['base'];
  items: readonly WeightItem[];
  length: number;
  beam: number;
  top(x: number): number;
  pos: Vec3;
  rot: Quat;
}

/**
 * The builder's sum, as Andrews did it that night: her flooding run on ahead of the clock on a copy, through the same
 * openings, doors, bulkhead tops and pumps as the real thing, with her lying at each moment where she floats in still
 * water (no momentum, no sea: that is what makes it quick). A few steps at a time, as the simulation goes on.
 */
export class Prognosis {
  result: Verdict | null = null;
  private readonly f: FloodingSystem;
  private readonly mass: MassModel;
  private y: number;
  private trim: number;
  private heel: number;
  private t = 0;
  private since = 0;
  private waterThen: number;

  constructor(private readonly s: Afloat, private readonly at: number) {
    const from = s.flooding, f = (this.f = new FloodingSystem(from.comps, from.bulkheads));
    f.openings = from.openings.map((o) => ({ ...o, pos: { ...o.pos } }));
    f.doors = from.doors.map((d) => ({ ...d }));
    f.damageTime = from.damageTime;
    f.pumps = from.pumps;
    f.pumpPick = from.pumpPick && [...from.pumpPick];
    f.wing.set(from.wing);
    f.state.forEach((c, i) => { c.volume = from.state[i].volume; c.source = from.state[i].source; c.drain = from.state[i].drain; });
    this.mass = new MassModel(s.base);
    this.mass.items = [...s.items];
    this.y = s.pos.y;
    this.trim = Math.asin(Math.max(-1, Math.min(1, rotate(s.rot, v3(1, 0, 0)).y)));
    this.heel = -Math.asin(Math.max(-1, Math.min(1, rotate(s.rot, v3(0, 0, 1)).y)));
    this.waterThen = f.totalWater;
  }

  /** Go on by so many steps. The verdict once it is reached, else null. */
  advance(steps: number): Verdict | null {
    for (let i = 0; i < steps && !this.result; i++) this.step();
    return this.result;
  }

  /**
   * Go on toward `secs` ahead by so many steps, whatever the verdict, to skip the time between: how she is then, 'lost'
   * if she has gone before that, or null while still on the way.
   */
  toward(secs: number, steps: number): Ahead | 'lost' | null {
    for (let i = 0; i < steps && this.t < secs; i++) {
      this.step();
      if (this.result?.floats === false) return 'lost';
      this.result = null;
    }
    return this.t < secs ? null : { secs: this.t, water: this.f.state.map((c) => c.volume), y: this.y, trim: this.trim, heel: this.heel };
  }

  private rot(): Quat {
    const cz = Math.cos(this.trim / 2), sz = Math.sin(this.trim / 2), cx = Math.cos(this.heel / 2), sx = Math.sin(this.heel / 2);
    return { x: cz * sx, y: sz * sx, z: sz * cx, w: cz * cx };
  }

  private settle() {
    const { length: L, beam: B, solver } = this.s, k = RHO_SEA * G;
    this.mass.dynamic = this.f.weights();
    const { mass, com } = this.mass.compute(), W = mass * G;
    for (let i = 0; i < SETTLE_STEPS; i++) {
      const rot = this.rot(), c = rotate(rot, com);
      const r = solver.compute({ pos: v3(0, this.y, 0), rot }, stillWater, v3(c.x, c.y + this.y, c.z));
      const dy = (RELAX * (r.force.y - W)) / (k * PLANE_AREA * L * B);
      const dTrim = (RELAX * r.torque.z) / (k * PLANE_MOMENT * L ** 3 * B), dHeel = (RELAX * r.torque.x) / (W * ROLL_ARM);
      this.y += Math.max(-2, Math.min(2, dy));
      this.trim += Math.max(-0.02, Math.min(0.02, dTrim));
      this.heel += Math.max(-0.02, Math.min(0.02, dHeel));
      if (Math.abs(dy) < 0.005 && Math.abs(dTrim) < 2e-5 && Math.abs(dHeel) < 2e-4) break;
    }
  }

  private under(): boolean {
    const rot = this.rot(), L = this.s.length;
    for (const x of [0, L / 2, L]) if (rotate(rot, v3(x, this.s.top(x), 0)).y + this.y > -2) return false;
    return true;
  }

  private step() {
    const pose = { pos: v3(0, this.y, 0), rot: this.rot() };
    for (let t = 0; t < STEP; t += FLOW_STEP) this.f.step(FLOW_STEP, pose, stillWater, this.t + t);
    this.settle();
    this.t += STEP;
    if (Math.abs(this.trim) > LOST_TRIM || Math.abs(this.heel) > LOST_HEEL || this.under()) {
      this.result = { floats: false, secs: this.t, at: this.at };
      return;
    }
    if (this.t - this.since >= SETTLED) {
      const water = this.f.totalWater;
      if (Math.abs(water - this.waterThen) < SETTLED_WATER && !this.f.state.some((c) => c.overtopping)) {
        this.result = { floats: true, secs: Infinity, at: this.at };
        return;
      }
      this.since = this.t;
      this.waterThen = water;
    }
    if (this.t >= HORIZON) this.result = { floats: true, secs: Infinity, at: this.at };
  }
}
