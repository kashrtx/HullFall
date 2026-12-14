import { G, RHO_SEA, rotate, rotateInv, v3, type Vec3 } from '../core/math';
import { solveLevel, type BulkheadGeom, type CompartmentGeom, type LevelSolution } from './Compartments';
import type { PressureField, Pose } from './Hydrostatics';
import type { WeightItem } from './MassModel';

export type OpeningKind = 'breach' | 'deck' | 'scuttle';

/** An opening between a compartment and the sea (hull breach, deck hatch, porthole…). */
export interface Opening {
  id: string;
  kind: OpeningKind;
  label: string;
  compartment: number;
  pos: Vec3;     // ship frame
  area: number;  // m²
  cd: number;    // discharge coefficient
  open: boolean;
}

/** Watertight door in a bulkhead at tank-top level. */
export interface Door {
  bulkhead: string;
  aft: number; fwd: number; // compartment indices either side
  pos: Vec3;
  area: number;
  open: boolean;
  /** Torn by damage (not a door): always open, removed by a repair. */
  rupture?: boolean;
}

export interface CompartmentState {
  volume: number;       // m³ of water
  sol: LevelSolution;
  netRate: number;      // m³/s, smoothed for display
  source: number;       // user flood tool rate m³/s
  drain: number;        // user drain tool rate m³/s
  overtopping: boolean; // water is spilling over one of its bulkheads
}

const WEIR_OPEN_FRACTION = 0.35; // share of the deck breadth open to flow over a bulkhead top (corridors, stairs, doors)
const DECK_OPENING_AREA = 2.5;   // m² per compartment: hatches, companionways, skylights, windows at the hull top
const DOOR_AREA = 1.6;           // m² — watertight door clear opening (estimate)
const CD_ORIFICE = 0.6;
const CD_WEIR = 0.6;
const LIMIT = 0.8;               // never move more than this share of the volume that would equalise heads in one step

/**
 * Progressive flooding network: compartments (nodes) joined by hull openings (to the sea),
 * weirs over bulkhead tops, and watertight doors. Flows use orifice (Torricelli) and
 * Villemonte submerged-weir equations with heads measured from world-level free surfaces.
 */
export class FloodingSystem {
  state: CompartmentState[];
  openings: Opening[] = [];
  doors: Door[] = [];
  damageTime: number | null = null;
  totalInflowRate = 0; // m³/s from the sea, net
  private delta: Float64Array;
  private massItems: WeightItem[];
  private seq = 0;
  private tick = 0;
  /**
   * After the hull breaks: which piece (index into the poses passed to step) each compartment is in.
   * Null while the hull is whole. Water no longer passes over a bulkhead between different pieces.
   */
  segOf: number[] | null = null;
  /** Per compartment: attitude and volume at its last full level solve (for the incremental update). */
  private solved: { ux: number; uy: number; uz: number; oy: number; vol: number; age: number }[] = [];

  constructor(readonly comps: CompartmentGeom[], readonly bulkheads: BulkheadGeom[]) {
    this.state = comps.map(() => ({
      volume: 0, netRate: 0, source: 0, drain: 0, overtopping: false,
      sol: { level: 0, cx: 0, cy: 0, cz: 0, surfaceArea: 0, minY: 0, maxY: 0 },
    }));
    this.delta = new Float64Array(comps.length);
    this.massItems = comps.map((c) => ({ id: `flood-${c.index}`, label: `Water: ${c.name}`, massKg: 0, pos: v3() }));

    // Downflooding paths at the top of the hull side (become active once the hull top goes under).
    for (const c of comps) {
      const xm = (c.xAft + c.xFwd) / 2;
      this.addOpening({
        kind: 'deck', label: `${c.name} deck openings`, compartment: c.index,
        pos: v3(xm, c.points.length ? topOf(c) - 0.3 : 0, 0), area: DECK_OPENING_AREA, cd: CD_ORIFICE, open: true,
      });
    }
    // Watertight doors (bulkheads D–O on the tank top). Closed from the bridge in 1912.
    for (let k = 0; k < bulkheads.length; k++) {
      const b = bulkheads[k];
      if (!b.door) continue;
      this.doors.push({ bulkhead: b.letter, aft: k, fwd: k + 1, pos: v3(b.x, b.floorY + 1.0, 0), area: DOOR_AREA, open: false });
    }
  }

  addOpening(o: Omit<Opening, 'id'>): Opening {
    const op = { ...o, id: `op${this.seq++}` };
    this.openings.push(op);
    return op;
  }

  addBreach(compartment: number, pos: Vec3, area: number, label: string, simTime: number) {
    this.damageTime ??= simTime;
    return this.addOpening({ kind: 'breach', label, compartment, pos, area, cd: CD_ORIFICE, open: true });
  }

  /**
   * Repairs all hull breaches and empties every compartment. `keep` lists openings that are part
   * of the ship's structure and survive a repair (the fracture of a broken hull); while any are
   * kept, the hull is still in pieces and `segOf` stays as it is.
   */
  reset(keep: readonly Opening[] = []) {
    const kept = new Set(keep);
    if (!kept.size) this.segOf = null;
    this.solved = [];
    this.openings = this.openings.filter((o) => o.kind !== 'breach' || kept.has(o));
    for (const s of this.state) { s.volume = 0; s.netRate = 0; s.source = 0; s.drain = 0; s.overtopping = false; }
    this.doors = this.doors.filter((d) => !d.rupture);
    this.totalInflowRate = 0;
    this.damageTime = null;
  }

  setDoors(open: boolean) { for (const d of this.doors) if (!d.rupture) d.open = open; }

  /**
   * A tear in bulkhead k (between compartments k and k+1) where damage reached it: grows if the
   * bulkhead is already torn on that side. Water flows through it like an open door.
   */
  addRupture(k: number, pos: Vec3, area: number, simTime: number) {
    if (k < 0 || k >= this.bulkheads.length) return;
    this.damageTime ??= simTime;
    const b = this.bulkheads[k];
    const r = this.doors.find((d) => d.rupture && d.bulkhead === b.letter && Math.sign(d.pos.z) === Math.sign(pos.z));
    if (r) { r.area = Math.min(25, r.area + area); r.pos.y = Math.min(r.pos.y, pos.y); return; }
    this.doors.push({ bulkhead: b.letter, aft: k, fwd: k + 1, pos: { ...pos }, area: Math.min(25, area), open: true, rupture: true });
  }

  get totalWater(): number { return this.state.reduce((a, s) => a + s.volume, 0); }

  /** Advance the flooding by dt seconds for the given ship pose. */
  step(dt: number, pose0: Pose, field: PressureField, simTime: number, poses: Pose[] = [pose0]) {
    const seg = this.segOf;
    const poseOf = (i: number) => (seg ? poses[seg[i]] : pose0);
    const ups = poses.map((p) => rotateInv(p.rot, v3(0, 1, 0)));
    const comps = this.comps, st = this.state, d = this.delta;
    // Dry compartments only need their extent (for flow limiting); refresh those occasionally.
    this.tick++;
    for (let i = 0; i < comps.length; i++) {
      const s = st[i];
      if (s.volume > 1e-6 || s.sol.maxY === s.sol.minY || (this.tick + i) % 30 === 0) {
        const ps = poseOf(i);
        const up = seg ? ups[seg[i]] : ups[0];
        // The level solve (binning the compartment's point cloud) is the costly part of flooding.
        // While the attitude is unchanged and the volume has moved little, advance the level by
        // ΔV / free-surface area instead, with a full solve at least every 12 steps.
        const c = (this.solved[i] ??= { ux: 0, uy: 0, uz: 0, oy: 0, vol: -1, age: 99 });
        const dV = s.volume - c.vol;
        const still = Math.abs(up.x - c.ux) + Math.abs(up.y - c.uy) + Math.abs(up.z - c.uz) < 2e-4 && Math.abs(ps.pos.y - c.oy) < 0.01;
        if (still && c.age < 12 && c.vol > 1e-6 && s.volume > 1e-6 && s.sol.surfaceArea > 1 && Math.abs(dV) < 0.01 * s.volume + 1) {
          s.sol.level += dV / s.sol.surfaceArea;
          c.vol = s.volume; c.age++;
          continue;
        }
        solveLevel(comps[i], s.volume, up, ps.pos.y, s.sol);
        c.ux = up.x; c.uy = up.y; c.uz = up.z; c.oy = ps.pos.y; c.vol = s.volume; c.age = 0;
      } else {
        s.sol.level = s.sol.minY;
      }
    }
    d.fill(0);

    const tmp = v3();
    let pose = pose0;
    const toWorld = (p: Vec3) => {
      rotate(pose.rot, p, tmp);
      tmp.x += pose.pos.x; tmp.y += pose.pos.y; tmp.z += pose.pos.z;
      return tmp;
    };
    const area = (i: number) => {
      const s = st[i].sol;
      return s.surfaceArea > 0 ? s.surfaceArea : comps[i].capacity / Math.max(1, s.maxY - s.minY);
    };
    // Availability includes transfers already booked this step, so water is never created or destroyed.
    const free = (i: number) => Math.max(0, comps[i].capacity - st[i].volume - d[i]);
    const avail = (i: number) => Math.max(0, st[i].volume + d[i]);
    const innerHead = (i: number, y: number) => {
      const s = st[i];
      if (s.volume <= 1e-6) return 0;
      return Math.max(0, s.sol.level - y);
    };

    // 1) Openings to the sea
    let seaIn = 0;
    for (const o of this.openings) {
      if (!o.open || o.area <= 0) continue;
      // Sidelights are shut at sea: the open or failed share only lets water in once the ship is damaged.
      if (o.kind === 'scuttle' && this.damageTime === null) continue;
      const i = o.compartment;
      pose = poseOf(i);
      const w = toWorld(o.pos);
      const out = Math.max(0, field.head(w.x, w.y, w.z));
      const inn = innerHead(i, w.y);
      const dh = out - inn;
      if (Math.abs(dh) < 1e-6) continue;
      let q = o.cd * o.area * Math.sign(dh) * Math.sqrt(2 * G * Math.abs(dh)) * dt;
      const eq = LIMIT * Math.abs(dh) * area(i);
      if (q > 0) q = Math.min(q, eq, free(i));
      else q = -Math.min(-q, eq, avail(i));
      if (q === 0) continue;
      d[i] += q;
      seaIn += q;
    }

    // 2) Weirs over bulkhead tops and 3) open watertight doors (compartment ↔ compartment)
    const transfer = (a: number, b: number, q: number) => { d[a] -= q; d[b] += q; };
    for (const s of st) s.overtopping = false;
    for (let k = 0; k < this.bulkheads.length; k++) {
      const b = this.bulkheads[k];
      const ia = k, ib = k + 1;
      if (seg && seg[ia] !== seg[ib]) continue;
      pose = poseOf(ia);
      // Lowest point of the crest (the low side when heeled)
      let crest = Infinity;
      for (const z of [-b.halfBreadthAtTop, 0, b.halfBreadthAtTop]) crest = Math.min(crest, toWorld(v3(b.x, b.topY, z)).y);
      const ha = st[ia].volume > 1e-6 ? st[ia].sol.level - crest : -1;
      const hb = st[ib].volume > 1e-6 ? st[ib].sol.level - crest : -1;
      if (ha <= 0 && hb <= 0) continue;
      const [up_, dn, hu, hd] = ha >= hb ? [ia, ib, ha, hb] : [ib, ia, hb, ha];
      const width = 2 * b.halfBreadthAtTop * WEIR_OPEN_FRACTION;
      let q = (2 / 3) * CD_WEIR * width * Math.sqrt(2 * G) * hu ** 1.5;
      if (hd > 0) q *= Math.pow(Math.max(0, 1 - (hd / hu) ** 1.5), 0.385);
      q *= dt;
      const lu = st[up_].sol.level, ld = st[dn].volume > 1e-6 ? st[dn].sol.level : crest;
      const au = area(up_), ad = area(dn);
      const eq = LIMIT * Math.max(0, lu - ld) * (au * ad) / (au + ad);
      q = Math.min(q, eq, avail(up_), free(dn));
      if (q > 0) {
        transfer(up_, dn, q);
        st[up_].overtopping = true;
      }
    }
    for (const door of this.doors) {
      if (!door.open) continue;
      if (seg && seg[door.aft] !== seg[door.fwd]) continue;
      pose = poseOf(door.aft);
      const w = toWorld(door.pos);
      const ha = innerHead(door.aft, w.y), hb = innerHead(door.fwd, w.y);
      const dh = ha - hb;
      if (Math.abs(dh) < 1e-6) continue;
      const [from, to] = dh > 0 ? [door.aft, door.fwd] : [door.fwd, door.aft];
      const af = area(from), at = area(to);
      let q = CD_ORIFICE * door.area * Math.sqrt(2 * G * Math.abs(dh)) * dt;
      q = Math.min(q, LIMIT * Math.abs(dh) * (af * at) / (af + at), avail(from), free(to));
      if (q > 0) transfer(from, to, q);
    }

    // 4) Sandbox flood / drain tools
    for (let i = 0; i < comps.length; i++) {
      const s = st[i];
      if (s.source > 0) d[i] += Math.min(s.source * dt, free(i));
      if (s.drain > 0) d[i] -= Math.min(s.drain * dt, avail(i));
    }

    // Apply simultaneously and clamp.
    for (let i = 0; i < comps.length; i++) {
      const s = st[i];
      const before = s.volume;
      s.volume = Math.min(comps[i].capacity, Math.max(0, s.volume + d[i]));
      const rate = (s.volume - before) / dt;
      s.netRate = s.netRate * 0.95 + rate * 0.05;
    }
    this.totalInflowRate = this.totalInflowRate * 0.95 + (seaIn / dt) * 0.05;
    if (this.damageTime === null && this.totalWater > 1) this.damageTime = simTime;
  }

  /** Floodwater as weights for the mass model (point masses at each compartment's water centroid). */
  weights(): WeightItem[] {
    for (let i = 0; i < this.comps.length; i++) {
      const s = this.state[i], w = this.massItems[i];
      w.massKg = s.volume * RHO_SEA;
      if (s.volume > 1e-6) { w.pos.x = s.sol.cx; w.pos.y = s.sol.cy; w.pos.z = s.sol.cz; }
    }
    return this.massItems;
  }
}

function topOf(c: CompartmentGeom): number {
  let top = -Infinity;
  for (let i = 1; i < c.points.length; i += 6) top = Math.max(top, c.points[i]);
  return top;
}
