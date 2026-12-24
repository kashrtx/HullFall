import type { Quat, Vec3 } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { HydroResult } from './Hydrostatics';
import type { MassProperties } from './MassModel';
import type { Door, Opening } from './Flooding';
import type { DamageVisual } from './HullDamage';
import type { SeaState } from '../world/Waves';
import type { EngineState } from './Propulsion';
import type { ObstacleState } from './Obstacles';

/**
 * Physics in a Web Worker: the worker owns the real simulation; the main thread keeps a mirror
 * ShipPhysics (never stepped) that every panel, tool and renderer reads as before. These are the
 * messages between them and the code that copies the worker's state onto the mirror.
 */

/** Settings the main thread owns, sent with every frame. */
export interface Controls {
  timeScale: number;
  paused: boolean;
  breakable: boolean;
  seabedDepth: number;
  wind: { speed: number; fromDeg: number };
  instantResponse: boolean;
  anchorDown: boolean; starboardDown: boolean;
  helmCommand: number;
  waterTempC: number;
  source: number[];
  drain: number[];
  pumpPick: number[] | null;
  pulls: { id: number; local: Vec3; target: Vec3; maxForce: number; clamp?: boolean }[];
  sea: SeaState;
  origin: { x: number; z: number };
  /** Another ship's simulation keeps to the player's clock (so she rides the same waves): its sim time now. */
  clock?: number;
}

/** A method call on the physics made from the main thread (tools, bridge, panel). */
export interface Command { path: string; args: unknown[] }

export interface ToWorker { cmds: Command[]; seq: number; controls: Controls }

interface SegState {
  pos: Vec3; rot: Quat; lin: Vec3; ang: Vec3;
  massProps: MassProperties; last: HydroResult | null;
}

interface CellState {
  energy: number; span: number; dent: number; strain: number;
  seamLen: number; seamGap: number; holeArea: number; cutY: number;
  opening: string | null; leakPos: Vec3 | null;
}

export interface ShipStateMsg {
  type: 'state';
  /** Last command sequence number the worker has carried out. */
  ack: number;
  simTime: number;
  stepMs: number;
  /** Worker diagnostics: share of wall time busy, ms per state message, cells sent. */
  diag?: { busy: number; capMs: number; cells: boolean };
  segs: SegState[];
  /** Every fracture, in the order they happened (the mirror replays them in that order). */
  brks: { x: number; hog: boolean; angle: number; residual: number; separated: boolean; separatedAt: number | null; freed: boolean; freedAt: number | null; openings: string[]; sev: number }[];
  flood: {
    wing?: number[];
    flows?: ShipPhysics['flooding']['flows'];
    vol: Float64Array; net: Float64Array; over: boolean[];
    sol: Float64Array; // 7 per compartment: level cx cy cz surfaceArea minY maxY
    /** Only sent when they have changed (a hull in many pieces has hundreds). */
    openings: Opening[] | null;
    /** The ship's own doors (open?), then the bulkheads torn by damage. */
    doors: boolean[]; jammed?: boolean[]; ruptures: Door[];
    /** Numbering of the next opening, so both sides name new ones alike. */
    seq: number; damageTime: number | null; inflow: number; segOf: number[] | null;
  };
  cells: CellState[] | null;
  totalEnergy: number;
  girder: Record<string, number | boolean | Float64Array>;
  prop: { engines: Record<string, EngineState>; turbineRpm: number; rudderAngle: number; steamAvailable: number; fires: number[]; thrust: { port: number; starboard: number; centre: number } };
  ship: { anchors?: ReturnType<ShipPhysics['anchor']['snapshot']>[]; bowStrike1916?: boolean; groundDrag: ShipPhysics['groundDrag']; deckWater?: Float32Array; rode: number; anchorStatus: string; boilerPressure: number; lights: number; founderedAt: number | null; beachedAt?: number | null; verdict?: ShipPhysics['verdict']; pumps?: number; pumped?: number[]; beaten?: boolean; dbPull: number; seabedY: number; crack: ShipPhysics['crack'] };
  pullForces: [number, number][];
  /** Icebergs and mines (null: there are none). */
  obstacles: ObstacleState | null;
  /** Things that happened in the worker's steps since the last message. */
  events: {
    visuals: DamageVisual[];
    impacts: { pos: Vec3; energy: number }[];
    tears: { id: number; pos: Vec3 }[];
    blasts: { pos: Vec3; kg: number; id: string }[];
    ice: { pos: Vec3; energy: number; slide: number; deck: boolean }[];
    shatters: { pos: Vec3; size: number }[];
  };
}

export type FromWorker = ShipStateMsg | { type: 'ready' } | { type: 'error'; message: string };

const GIRDER_SCALARS = ['utilisation', 'criticalX', 'deckStress', 'keelStress', 'hogging', 'uFilt', 'elastic'];
const GIRDER_ARRAYS = ['buoyancy', 'mass', 'load', 'shear', 'moment', 'deflection', 'strength', 'plastic', 'support'];

const vec = (v: { x: number; y: number; z: number }): Vec3 => ({ x: v.x, y: v.y, z: v.z });

/** Fingerprint of the shell damage, so the cell table is only sent when it has changed. */
export function damagePrint(phys: ShipPhysics): number {
  let f = phys.damage.totalEnergy;
  for (const c of phys.damage.cells) f += c.holeArea * 7 + c.cutY * 5 + c.seamGap * 1013 + c.seamLen * 3 + c.dent * 17 + c.span * 0.01;
  return f;
}

/** Fingerprint of the openings, likewise. */
export function openingsPrint(phys: ShipPhysics): number {
  let f = phys.flooding.openings.length, k = 1;
  for (const o of phys.flooding.openings) { f += (o.area * 31 + o.pos.x + o.pos.y * 3 + o.pos.z * 7 + (o.open ? 11 : 0)) * k; k = k * 1.0137 % 97; }
  return f;
}

/** Worker side: everything the mirror needs to look and read like the real thing. */
export function captureState(phys: ShipPhysics, withCells: boolean, withOpenings = true): Omit<ShipStateMsg, 'type' | 'ack' | 'simTime' | 'stepMs' | 'events'> {
  const f = phys.flooding, n = f.state.length;
  const vol = new Float64Array(n), net = new Float64Array(n), sol = new Float64Array(n * 7);
  f.state.forEach((s, i) => {
    vol[i] = s.volume; net[i] = s.netRate;
    const o = s.sol, k = i * 7;
    sol[k] = o.level; sol[k + 1] = o.cx; sol[k + 2] = o.cy; sol[k + 3] = o.cz; sol[k + 4] = o.surfaceArea; sol[k + 5] = o.minY; sol[k + 6] = o.maxY;
  });
  const g = phys.girder as unknown as Record<string, number | boolean | Float64Array>;
  const girder: Record<string, number | boolean | Float64Array> = {};
  for (const k of GIRDER_SCALARS) girder[k] = g[k];
  for (const k of GIRDER_ARRAYS) girder[k] = (g[k] as Float64Array).slice();
  const pr = phys.propulsion;
  const doors: boolean[] = [], ruptures: Door[] = [];
  let jammed: boolean[] | undefined;
  for (const d of f.doors) {
    if (d.rupture) { ruptures.push(d); continue; }
    if (d.jammed) (jammed ??= [])[doors.length] = true;
    doors.push(d.open);
  }
  return {
    segs: phys.segments.map((sg) => ({
      pos: vec(sg.body.translation()), rot: { ...(sg.body.rotation() as Quat) },
      lin: vec(sg.body.linvel()), ang: vec(sg.body.angvel()),
      massProps: sg.massProps, last: sg.last,
    })),
    brks: phys.breaks.map((hb) => ({
      x: hb.x, hog: hb.hog, angle: hb.angle, residual: hb.residual, separated: hb.separated, separatedAt: hb.separatedAt,
      freed: hb.freed, freedAt: hb.freedAt, openings: hb.openings.map((o) => o.id), sev: hb.sev,
    })),
    flood: {
      wing: Array.from(f.wing), flows: f.flows.slice(), vol, net, sol, over: f.state.map((s) => s.overtopping),
      openings: withOpenings ? f.openings : null, doors, jammed, ruptures, seq: f.nextId, damageTime: f.damageTime, inflow: f.totalInflowRate, segOf: f.segOf,
    },
    cells: withCells ? phys.damage.cells.map((c) => ({
      energy: c.energy, span: c.span, dent: c.dent, strain: c.strain, seamLen: c.seamLen, seamGap: c.seamGap,
      holeArea: c.holeArea, cutY: c.cutY, opening: c.opening?.id ?? null, leakPos: c.leakPos,
    })) : null,
    totalEnergy: phys.damage.totalEnergy,
    girder,
    prop: { engines: pr.engines, turbineRpm: pr.turbineRpm, rudderAngle: pr.rudderAngle, steamAvailable: pr.steamAvailable, fires: [...pr.fires], thrust: pr.thrust },
    ship: { anchors: [phys.anchor.snapshot(),phys.starboardAnchor.snapshot()], bowStrike1916: phys.bowStrike1916, groundDrag: phys.groundDrag, deckWater: phys.wash.volume.some(v => v > 0) ? phys.wash.volume.slice() : undefined, rode: phys.anchor.length, anchorStatus: phys.anchor.status, boilerPressure: phys.boilerPressure, lights: phys.lights, founderedAt: phys.founderedAt, beachedAt: phys.beachedAt, verdict: phys.verdict, pumps: phys.flooding.pumps, pumped: phys.flooding.state.map((c) => c.pumped), beaten: phys.flooding.beaten, dbPull: phys.dbPull, seabedY: phys.seabedY, crack: phys.crack && { ...phys.crack } },
    pullForces: phys.pulls.map((p) => [p.id, p.force]),
    obstacles: phys.obstacles.state(),
  };
}

/**
 * Main side: copy a worker state onto the mirror, in place (panels and tools hold references to
 * its objects). Fires the mirror's break callbacks when the worker's hull fails or parts.
 * @param settled false while damage commands given here have not reached the worker yet: the ship
 *   moves and floods as the worker says, but the damage just done here is left alone (the worker's
 *   older list would undo it for a moment).
 */
export function applyState(phys: ShipPhysics, s: ShipStateMsg, settled = true) {
  // Structure first: break or mend the mirror to match.
  const mine = phys.breaks;
  if (mine.length > s.brks.length || mine.some((b, i) => Math.abs(b.x - s.brks[i].x) > 0.01)) phys.mend();
  for (let i = phys.breaks.length; i < s.brks.length; i++) {
    const b = s.brks[i];
    const n = phys.breaks.length;
    phys.breakHull(s.simTime, b.x, b.hog, b.sev, true);
    if (phys.breaks.length === n) break;   // refused (should not happen: same rules both sides)
  }

  phys.segments.forEach((sg, i) => {
    const d = s.segs[i];
    if (!d) return;
    sg.body.setTranslation(d.pos, false);
    sg.body.setRotation(d.rot, false);
    sg.body.setLinvel(d.lin, false);
    sg.body.setAngvel(d.ang, false);
    sg.massProps = d.massProps;
    sg.last = d.last;
  });

  // Flooding: openings by id (keep the objects the mirror already has).
  const f = phys.flooding, fl = s.flood;
  const fresh = settled && !!fl.openings;
  if (fresh) {
    const have = new Map(f.openings.map((o) => [o.id, o]));
    f.openings = fl.openings!.map((o) => {
      const m = have.get(o.id);
      if (!m) return o;
      Object.assign(m, o);
      return m;
    });
  }
  if (settled) f.nextId = fl.seq;
  const byId = fresh || (settled && s.cells) ? new Map(f.openings.map((o) => [o.id, o])) : null;
  f.state.forEach((st, i) => {
    st.volume = fl.vol[i]; st.netRate = fl.net[i]; st.overtopping = fl.over[i];
    const k = i * 7, o = st.sol;
    o.level = fl.sol[k]; o.cx = fl.sol[k + 1]; o.cy = fl.sol[k + 2]; o.cz = fl.sol[k + 3]; o.surfaceArea = fl.sol[k + 4]; o.minY = fl.sol[k + 5]; o.maxY = fl.sol[k + 6];
  });
  if (settled) {
    const own = f.doors.filter((d) => !d.rupture);
    own.forEach((d, i) => { d.open = fl.doors[i] ?? d.open; d.jammed = fl.jammed?.[i] ?? false; });
    if (fl.ruptures.length || own.length !== f.doors.length) f.doors = [...own, ...fl.ruptures];
  }
  if (fl.wing) f.wing.set(fl.wing);
  f.flows = fl.flows ?? [];
  f.damageTime = fl.damageTime;
  f.totalInflowRate = fl.inflow;
  f.segOf = fl.segOf;

  phys.breaks.forEach((hb, i) => {
    const b = s.brks[i];
    if (!b) return;
    const wasSep = hb.separated, wasFree = hb.freed;
    hb.angle = b.angle; hb.residual = b.residual; hb.sev = b.sev;
    hb.separated = b.separated; hb.separatedAt = b.separatedAt;
    hb.freed = b.freed; hb.freedAt = b.freedAt;
    if (fresh) hb.openings = b.openings.map((id) => byId!.get(id)).filter((o): o is Opening => !!o);
    if (hb.separated && !wasSep) for (const cb of phys.onBreak) cb(hb, 'separate');
    if (hb.freed && !wasFree) {
      phys.releaseHinge(hb);
      for (const cb of phys.onBreak) cb(hb, 'free');
    }
  });

  if (settled && s.cells) {
    const cells = phys.damage.cells;
    s.cells.forEach((c, i) => {
      const m = cells[i];
      if (!m) return;
      m.energy = c.energy; m.span = c.span; m.dent = c.dent; m.strain = c.strain;
      m.seamLen = c.seamLen; m.seamGap = c.seamGap; m.holeArea = c.holeArea; m.cutY = c.cutY;
      m.opening = c.opening ? byId!.get(c.opening) ?? null : null;
      m.leakPos = c.leakPos;
    });
  }
  if (settled) phys.damage.totalEnergy = s.totalEnergy;

  const g = phys.girder as unknown as Record<string, number | boolean | Float64Array>;
  for (const k of GIRDER_SCALARS) g[k] = s.girder[k];
  for (const k of GIRDER_ARRAYS) (g[k] as Float64Array).set(s.girder[k] as Float64Array);

  const pr = phys.propulsion;
  for (const side of Object.keys(pr.engines) as (keyof typeof pr.engines)[]) Object.assign(pr.engines[side], s.prop.engines[side]);
  pr.turbineRpm = s.prop.turbineRpm; pr.rudderAngle = s.prop.rudderAngle; pr.steamAvailable = s.prop.steamAvailable; pr.fires = s.prop.fires;
  Object.assign(pr.thrust, s.prop.thrust);

  phys.boilerPressure = s.ship.boilerPressure;
  phys.lights = s.ship.lights;
  if (s.ship.deckWater) phys.wash.volume.set(s.ship.deckWater); else phys.wash.volume.fill(0);
  [phys.anchor,phys.starboardAnchor].forEach((anchor,i) => {
    const a = s.ship.anchors?.[i];
    anchor.length = a?.length ?? 0;
    anchor.status = a?.status ?? 'Stowed';
    anchor.bed = a?.bed ? {...a.bed} : null;
  });
  phys.anchor.length = s.ship.rode;
  phys.anchor.status = s.ship.anchorStatus;
  phys.founderedAt = s.ship.founderedAt;
  phys.seabedY = s.ship.seabedY;
  phys.beachedAt = s.ship.beachedAt ?? null;
  phys.verdict = s.ship.verdict ?? null;
  f.pumps = s.ship.pumps ?? 0;
  f.beaten = s.ship.beaten ?? false;
  f.state.forEach((c, i) => { c.pumped = s.ship.pumped?.[i] ?? 0; });
  phys.dbPull = s.ship.dbPull;
  phys.groundDrag = s.ship.groundDrag;
  phys.bowStrike1916 = s.ship.bowStrike1916 ?? false;
  phys.obstacles.apply(s.obstacles, settled);
  phys.crack = s.ship.crack ? { ...s.ship.crack } : null;
  const forces = new Map(s.pullForces);
  for (const p of phys.pulls) { const fv = forces.get(p.id); if (fv !== undefined) p.force = fv; }
}

/** Main side: the controls this frame. */
export function readControls(phys: ShipPhysics, timeScale: number, paused: boolean, sea: SeaState, origin: { x: number; z: number }, clock?: number): Controls {
  return {
    clock,
    timeScale, paused,
    breakable: phys.breakable,
    seabedDepth: phys.seabedDepth,
    wind: { ...phys.wind },
    instantResponse: phys.propulsion.instantResponse,
    anchorDown: phys.anchor.deployed, starboardDown: phys.starboardAnchor.deployed,
    helmCommand: phys.propulsion.helmCommand,
    waterTempC: phys.damage.waterTempC,
    source: phys.flooding.state.map((s) => s.source),
    drain: phys.flooding.state.map((s) => s.drain),
    pumpPick: phys.flooding.pumpPick && [...phys.flooding.pumpPick],
    pulls: phys.pulls.map((p) => ({ id: p.id, local: p.local, target: p.target, maxForce: p.maxForce, clamp: p.clamp })),
    sea: { ...sea },
    origin: { ...origin },
  };
}

/** Worker side: take the main thread's controls. */
export function applyControls(phys: ShipPhysics, c: Controls, torn: Set<number>) {
  phys.breakable = c.breakable;
  phys.seabedDepth = c.seabedDepth;
  phys.wind.speed = c.wind.speed; phys.wind.fromDeg = c.wind.fromDeg;
  phys.propulsion.instantResponse = c.instantResponse;
  phys.anchor.deployed = c.anchorDown; phys.starboardAnchor.deployed = c.starboardDown;
  phys.propulsion.helmCommand = c.helmCommand;
  phys.damage.waterTempC = c.waterTempC;
  phys.flooding.pumpPick = c.pumpPick ?? null;
  phys.flooding.state.forEach((s, i) => { s.source = c.source[i] ?? 0; s.drain = c.drain[i] ?? 0; });
  const have = new Map(phys.pulls.map((p) => [p.id, p]));
  phys.pulls = c.pulls.filter((p) => !torn.has(p.id)).map((p) => {
    const m = have.get(p.id);
    if (m) { m.local = p.local; m.target = p.target; m.maxForce = p.maxForce; m.clamp = p.clamp; return m; }
    return { ...p, force: 0 };
  });
}

/** Physics methods the main thread may call; each runs on the mirror and is sent to the worker. */
export const COMMAND_PATHS = [
  'reset', 'restoreVoyage', 'placeAt', 'setWardPorts', 'repairHull', 'breakHull', 'addWeight', 'clearWeights', 'applyImpulseAt', 'applyIcebergDamage1912', 'applyMineDamage1916', 'shiftOrigin', 'setForwardSpeed',
  'damage.impact', 'damage.rub', 'damage.cut', 'damage.explode', 'damage.explodeTop', 'damage.cutDeck', 'damage.tear', 'damage.reset', 'damage.markSeam', 'damage.crush',
  'setTerrain', 'jumpAhead', 'obstacles.set', 'obstacles.add', 'obstacles.remove', 'obstacles.move', 'obstacles.push', 'obstacles.detonate', 'obstacles.blast', 'obstacles.chip', 'obstacles.split',
  'flooding.setDoors', 'flooding.reset', 'flooding.addBreach',
  'propulsion.ring', 'propulsion.setImmediate', 'propulsion.wreck',
] as const;

/** Commands that move or rebuild the ship: no state from before them may be shown after them. */
export const BARRIERS: ReadonlySet<string> = new Set(['setTerrain', 'jumpAhead', 'reset', 'restoreVoyage', 'placeAt', 'repairHull', 'breakHull', 'shiftOrigin', 'setForwardSpeed', 'clearWeights', 'damage.reset', 'flooding.reset']);

/** Resolve "a.b" to [object, method name] on the physics. */
export function resolvePath(phys: ShipPhysics, path: string): [Record<string, unknown>, string] {
  const parts = path.split('.');
  let o = phys as unknown as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] as Record<string, unknown>;
  return [o, parts[parts.length - 1]];
}
