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
  /** Fitted to how fast she is known to have filled that day, her pumps going: what they threw out is in it already. */
  calibrated?: boolean;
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
  /** Wrenched by a blast so that it will not close from the bridge (the door of 1916); a repair frees it. */
  jammed?: boolean;
}

export interface CompartmentState {
  volume: number;       // m³ of water
  sol: LevelSolution;
  netRate: number;      // m³/s, smoothed for display
  source: number;       // user flood tool rate m³/s
  drain: number;        // user drain tool rate m³/s
  pumped: number;       // what her pumps are drawing from it, m³/s, smoothed for display
  overtopping: boolean; // water is spilling over one of its bulkheads
}

const WEIR_OPEN_FRACTION = 0.35; // share of the deck breadth open to flow over a bulkhead top (corridors, stairs, doors)
const DECK_OPENING_AREA = 2.5;   // m² per compartment: hatches, companionways, skylights, windows at the hull top
const DOOR_AREA = 1.6;           // m² — watertight door clear opening (estimate)
const CD_ORIFICE = 0.6;
const CD_WEIR = 0.6;
/** The most one compartment's suctions can draw (m³/s): two of her larger pumps on it [E]. */
const PUMP_SUCTION = 0.14;
/**
 * Holed wider than this (m²), a compartment is the sea's and pumping it is pumping the sea: some 6 m under, such a
 * hole lets in three times what its suctions draw. Pumped all the same, the sea stood centimetres lower in her five
 * open compartments forward, and that alone kept it from going over bulkhead E, as it must [E].
 */
const PUMP_HOLE = 0.05;
/** Up to this hole (m²) pumping still tells: it lets in twice what all her pumps throw out, and they slow it by as much as they draw [E]. */
const PUMP_SLOWS = 0.15;
/** The most one compartment can have with every suction that reaches it on it, through the bilge main (m³/s) [E]. */
const PUMP_MAIN = 0.28;
/**
 * The margin line: 3 in (m) under the deck her bulkheads reach. With the sea that near the top of the bulkhead that
 * bounds what is open to it, she is past what she was built to float with and pumps do not save her: five open forward
 * leave bulkhead E 4 cm, and the sidelights over it do the rest.
 */
const MARGIN_LINE = 0.076;
const LIMIT = 0.8;               // never move more than this share of the volume that would equalise heads in one step

/**
 * Progressive flooding network: compartments (nodes) joined by hull openings (to the sea),
 * weirs over bulkhead tops, and watertight doors. Flows use orifice (Torricelli) and
 * Villemonte submerged-weir equations with heads measured from world-level free surfaces.
 */
export class FloodingSystem {
  // Accepted positive transfers only, after capacity, equalisation and supply limits.
  // The renderer consumes the same records locally or through the worker mirror.
  flows: Array<{ into: number; from: number; kind: 'sea' | 'door' | 'weir' | 'tool';
    x: number; y: number; z: number; q: number; speed: number; width: number; vertical: number }> = [];
  state: CompartmentState[];
  wash?: import('./DeckWash').DeckWash;
  openings: Opening[] = [];
  doors: Door[] = [];
  damageTime: number | null = null;
  totalInflowRate = 0; // m³/s from the sea, net
  /** What her pumps can throw out just now, all told (m³/s). */
  pumps = 0;
  /** The compartments the player has put the pumps on, first served first; null: sent where they are needed. */
  pumpPick: number[] | null = null;
  /** The sea is up to the margin line: no pumping saves her now. */
  beaten = false;
  private delta: Float64Array;
  private massItems: WeightItem[];
  /**
   * Water held to one side of a compartment (m the centre of its weight stands off the centreline, + to starboard): the
   * wing bunkers and side passages a blast floods first, which the water in the main space does not reach to level
   * out. Set by a calibrated damage pattern (the mine of 1916); cleared with the damage.
   */
  readonly wing: Float64Array;
  /** Number of the next opening (its id). */
  nextId = 0;
  /**
   * After the hull breaks: which piece (index into the poses passed to step) each compartment is in.
   * Null while the hull is whole. Water no longer passes over a bulkhead between different pieces.
   */
  segOf: number[] | null = null;

  constructor(readonly comps: CompartmentGeom[], readonly bulkheads: BulkheadGeom[]) {
    this.state = comps.map(() => ({
      volume: 0, netRate: 0, source: 0, drain: 0, pumped: 0, overtopping: false,
      sol: { level: 0, cx: 0, cy: 0, cz: 0, surfaceArea: 0, minY: 0, maxY: 0 },
    }));
    this.delta = new Float64Array(comps.length);
    this.massItems = comps.map((c) => ({ id: `flood-${c.index}`, label: `Water: ${c.name}`, massKg: 0, pos: v3() }));
    this.wing = new Float64Array(comps.length);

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
    const op = { ...o, id: `op${this.nextId++}` };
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
    this.openings = this.openings.filter((o) => o.kind !== 'breach' || kept.has(o));
    for (const s of this.state) { s.volume = 0; s.netRate = 0; s.source = 0; s.drain = 0; s.pumped = 0; s.overtopping = false; }
    this.pumpPick = null;
    this.beaten = false;
    this.doors = this.doors.filter((d) => !d.rupture);
    for (const d of this.doors) d.jammed = false;
    this.flows.length = 0;
    this.totalInflowRate = 0;
    this.damageTime = null;
    this.wing.fill(0);
  }

  setDoors(open: boolean) { for (const d of this.doors) if (!d.rupture && !d.jammed) d.open = open; }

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

  /** Why her pumps cannot work compartment i, or null: they can. */
  pumpBar(i: number): string | null {
    if (this.openings.some((o) => o.calibrated)) return 'historical flooding: pumping is already counted';
    if (this.pumps <= 0) return 'pumps stopped';
    if (this.beaten) return 'sea at the bulkhead tops: pumps cannot save her';
    let area = 0;
    for (const o of this.openings) if (o.kind === 'breach' && o.open && o.compartment === i) area += o.area;
    return area > PUMP_SLOWS ? `hole too big to pump (${area.toFixed(2)} m²)` : null;
  }
  /** Put the pumps on compartment i, ahead of the others chosen, or take them off it. */
  togglePump(i: number) {
    const on = this.pumpPick ?? [];
    this.pumpPick = on.includes(i) ? on.filter((c) => c !== i) : [i, ...on];
  }

  get totalWater(): number { return this.state.reduce((a, s) => a + s.volume, 0); }

  /** Advance the flooding by dt seconds for the given ship pose. */
  step(dt: number, pose0: Pose, field: PressureField, simTime: number, poses: Pose[] = [pose0]) {
    const seg = this.segOf;
    const poseOf = (i: number) => (seg ? poses[seg[i]] : pose0);
    const ups = poses.map((p) => rotateInv(p.rot, v3(0, 1, 0)));
    const comps = this.comps, st = this.state, d = this.delta;
    for (let i = 0; i < comps.length; i++) solveLevel(comps[i], st[i].volume, seg ? ups[seg[i]] : ups[0], poseOf(i).pos.y, st[i].sol);
    d.fill(0);
    this.flows.length = 0;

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
      const sea = Math.max(0, field.head(w.x, w.y, w.z));
      // A passing crest can leave a pool over a hatch after the sea falls away.
      const sheet = o.kind === 'deck' && !sea ? this.wash : undefined;
      const cell = sheet?.center(o.pos.x) ?? 0;
      const out = sheet ? sheet.depth(cell) : sea;
      const inn = innerHead(i, w.y);
      const dh = out - inn;
      if (Math.abs(dh) < 1e-6) continue;
      let q = o.cd * o.area * Math.sign(dh) * Math.sqrt(2 * G * Math.abs(dh)) * dt;
      const eq = LIMIT * Math.abs(dh) * area(i);
      if (q > 0) q = Math.min(q, eq, free(i));
      else q = -Math.min(-q, eq, avail(i));
      if (sheet && q > 0) {
        q = Math.min(q, sheet.volume[cell]);
        sheet.volume[cell] -= q;
      }
      if (q === 0) continue;
      d[i] += q;
      seaIn += q;
      if (q > 0) {
        const { x, y, z } = o.pos;
        const vertical = o.kind === 'deck' ? -1 : Math.abs(z) <= 1.5 || (y < 1.6 && Math.abs(z) < 11) ? 1 : 0;
        this.flows.push({ into: i, from: -1, kind: 'sea', x, y, z, q: q / dt,
          speed: Math.sqrt(2 * G * dh), width: Math.sqrt(o.area), vertical });
      }
    }

    // 2) Weirs over bulkhead tops and 3) open watertight doors (compartment ↔ compartment)
    const transfer = (a: number, b: number, q: number) => { d[a] -= q; d[b] += q; };
    for (const s of st) s.overtopping = false;
    const holed = new Float64Array(st.length);
    let marginUnder = false;
    if (this.pumps > 0) for (const o of this.openings) if (o.kind === 'breach' && o.open) holed[o.compartment] += o.area;
    for (let k = 0; k < this.bulkheads.length; k++) {
      const b = this.bulkheads[k];
      const ia = k, ib = k + 1;
      if (seg && seg[ia] !== seg[ib]) continue;
      pose = poseOf(ia);
      // Lowest point of the crest (the low side when heeled)
      let crest = Infinity, lowZ = 0;
      for (const z of [0, -b.halfBreadthAtTop, b.halfBreadthAtTop]) {
        const y = toWorld(v3(b.x, b.topY, z)).y;
        if (y < crest) { crest = y; lowZ = z; }
      }
      if (crest < MARGIN_LINE && (holed[ia] > PUMP_HOLE) !== (holed[ib] > PUMP_HOLE)) marginUnder = true;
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
        this.flows.push({ into: dn, from: up_, kind: 'weir', x: b.x, y: b.topY, z: lowZ / 2,
          q: q / dt, speed: Math.sqrt(G * hu), width, vertical: 0 });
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
      if (q > 0) {
        transfer(from, to, q);
        this.flows.push({ into: to, from, kind: 'door', ...door.pos, q: q / dt,
          speed: Math.sqrt(2 * G * Math.abs(dh)), width: Math.sqrt(door.area), vertical: 0 });
      }
    }

    // 4) Sandbox flood / drain tools
    for (let i = 0; i < comps.length; i++) {
      const s = st[i];
      if (s.source > 0) {
        const q = Math.min(s.source * dt, free(i)), x = (comps[i].xAft + comps[i].xFwd) / 2;
        d[i] += q;
        if (q > 0) this.flows.push({ into: i, from: -1, kind: 'tool', x, y: comps[i].floorY(x) + 4,
          z: 0, q: q / dt, speed: 3, width: 1, vertical: -1 });
      }
      if (s.drain > 0) d[i] -= Math.min(s.drain * dt, avail(i));
    }

    // 5) Her pumps: where the most water is that pumping can still do something about (or where they have been put).
    // Two suctions to each in turn, then what is left over on the first of them.
    for (const s of st) s.pumped *= 0.95;
    this.beaten = marginUnder;
    if (this.pumps > 0 && this.damageTime !== null && !marginUnder) {
      let left = this.pumps * dt;
      const can = (i: number) => holed[i] <= PUMP_SLOWS && avail(i) > 1e-6;
      const on = this.pumpPick?.filter(can) ?? st.map((_, i) => i).filter(can).sort((a, b) => st[b].volume - st[a].volume);
      for (const most of [PUMP_SUCTION, PUMP_MAIN - PUMP_SUCTION]) {
        for (const i of on) {
          const q = Math.min(left, most * dt, avail(i));
          d[i] -= q;
          st[i].pumped += (0.05 * q) / dt;
          if ((left -= q) <= 0) break;
        }
        if (left <= 0) break;
      }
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
      if (s.volume > 1e-6) { w.pos.x = s.sol.cx; w.pos.y = s.sol.cy; w.pos.z = s.sol.cz + this.wing[i]; }
    }
    return this.massItems;
  }
}

function topOf(c: CompartmentGeom): number {
  let top = -Infinity;
  for (let i = 1; i < c.points.length; i += 6) top = Math.max(top, c.points[i]);
  return top;
}
