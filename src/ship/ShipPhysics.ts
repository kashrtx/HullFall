import RAPIER from '@dimforge/rapier3d-compat';
import { G, RHO_SEA, rng, rotate, rotateInv, smoothstep, v3, type Quat, type Vec3 } from '../core/math';
import { ParametricHull, type FormHydrostatics } from './HullForm';
import { HullProfile } from './HullProfile';
import { buildHullMeshes, buildSegmentMesh, signedVolume, type TriMesh } from './HullMesh';
import { DeckWash } from '../sim/DeckWash';
import { Anchor } from '../sim/Anchor';
import type { ShipParticulars } from './titanic/particulars';
import { DAMAGE_1912, DAMAGE_1916, titanicSubdivision } from './titanic/subdivision';
import { HydrostaticSolver, type HydroResult, type PressureField, type Pose, type StationBins } from '../sim/Hydrostatics';
import { Hydrodynamics, type HydroDynParams } from '../sim/Hydrodynamics';
import { MassModel, type MassProperties, type WeightItem } from '../sim/MassModel';
import { buildCompartments } from '../sim/Compartments';
import { FloodingSystem, type Opening } from '../sim/Flooding';
import { HullGirder, TITANIC_GIRDER } from '../sim/HullGirder';
import { Propulsion } from '../sim/Propulsion';
import { HullDamage } from '../sim/HullDamage';
import { crushDepth } from '../sim/CrumpleField';
import { Obstacles, type ObstacleSpec } from '../sim/Obstacles';
import { applyState, type ShipStateMsg } from '../sim/ShipState';
import { GroundContact, type Touch } from './GroundContact';
import { FLAT_TERRAIN, Ground, Terrain, type TerrainSettings } from '../world/Terrain';
import { mountsFor } from './titanic/machinery';
import { surfaceLoss } from '../sim/Cavitation';
import { Prognosis, type Ahead, type Verdict } from '../sim/Prognosis';
import { mulQ } from '../core/math';


export const SCREW_KEYS = ['port', 'starboard', 'centre'] as const;

/** A rope/crane pull on a hull point (the Pull tool). */
export interface Pull {
  id: number;
  local: Vec3;        // attachment, ship frame
  target: Vec3;       // world point the rope is hauled toward
  maxForce: number;   // N — winch limit
  force: number;      // N, last applied (display)
  /** Last applied force, world frame (N). */
  F?: Vec3;
  /** Clamped on (pliers): the grip holds, so the hull bends and breaks instead of the plating tearing out. */
  clamp?: boolean;
}

/**
 * Clarke, Gedling & Hine (1983) regressions for the linear sway/yaw derivatives
 * (standard axes, non-dimensional, about midship).
 */
export function clarkeDerivatives(L: number, B: number, T: number, cb: number) {
  const k = Math.PI * (T / L) ** 2;
  return {
    yv: -k * (1 + 0.4 * (cb * B) / T),
    yr: -k * (-0.5 + 2.2 * (B / L) - 0.08 * (B / T)),
    nv: -k * (0.5 + 2.4 * (T / L)),
    nr: -k * (0.25 + 0.039 * (B / T) - 0.56 * (B / L)),
  };
}

/** One floating piece of the hull: the whole ship, or the bow / stern after she breaks. */
/** Share of the sidelights' area open to the sea once they are under (open ports, failed glass) [E]. */
const SIDELIGHT_OPEN_FRACTION = 0.0015;

/** Slowest approach (m/s) of a hull piece into the seabed that counts as a strike. */
const STRIKE_MIN_SPEED = 0.5;
/**
 * The same for a piece already lying on the bottom (in contact within the last LYING seconds): the solver can
 * lose a contact for a step, and the weight falling free for that step is not the wreck being dropped again.
 */
const STRIKE_LYING_SPEED = 1.5, LYING = 2;

export interface HullSegment {
  name: 'ship' | 'bow' | 'stern' | 'piece';
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  /** Her upper works, as other pieces of her meet them (the sea floor does not: they fold under her). */
  upper: RAPIER.Collider | null;
  mesh: TriMesh;
  solver: HydrostaticSolver;
  dyn: Hydrodynamics;
  mass: MassModel;
  massProps: MassProperties;
  last: HydroResult | null;
  /** Volume inside its buoyancy hull (m³). */
  enclosed: number;
  /** Ship-frame x range of the piece. */
  xa: number; xb: number;
  /**
   * A slice too short to hold any compartment of its own (both cuts in one compartment) is open at both
   * ends: the sea runs straight in. Water it holds (m³) and the most it can.
   */
  ends: { volume: number; capacity: number; water: WeightItem } | null;
}

/** The hull failure: a plastic hinge that tears open until the two halves come apart. */
export interface HullBreak {
  x: number;
  bulkhead: string;
  time: number;
  /** Hogging (deck tore first, hinge on the keel) or sagging (bottom tore, hinge at the deck). */
  hog: boolean;
  hingeY: number;
  joint: RAPIER.ImpulseJoint | null;
  /** Hinge angle (°), + = ends drooping (hog). */
  angle: number;
  /** Bending moment the torn section still carries (N·m). */
  residual: number;
  /** The upper hull (decks, sides) has torn through; only the double bottom still joins the halves. */
  separated: boolean;
  separatedAt: number | null;
  /** The double bottom has parted too: bow and stern are free of each other. */
  freed: boolean;
  freedAt: number | null;
  openings: Opening[];
  /** Share of the section already cut away by tools when she broke (0–1): the gap starts that wide. */
  sev: number;
  /** Share of the section cut by tools when she broke (0–1), not torn: a clean cut is open, not choked with wreckage. */
  cut: number;
  /** ∫ (double-bottom pull / capacity) dt so far (s). */
  dbOverload: number;
}

/** Utilisation at which a crack starts at the critical section (estimate: rivet holes and hatch corners). */
const CRACK_ONSET = 0.92;
/** Utilisation below which an existing crack stops growing. */
const CRACK_GROW = 0.85;
/** Crack growth rate at full capacity (m/s through the section): ≈ 1 min to run 20 m (estimate). */
const CRACK_RATE = 0.35;
/** Fraction of the section depth the crack must run through before the hull parts. */
const CRACK_BREAK = 0.45;
/** Sustained overload that breaks the hull outright (a crack would not have time to start). */
const GROSS_OVERLOAD = 1.35;
/** Depth (m, of its middle) past which a falling piece is also turned deck up (see fallOver). */
const DECK_UP_DEPTH = 400, DECK_UP_FROM = 150;
/** The blow of the mine of 1916 on her hull (N·s): her bow heaved up and she rolls away from it, then settles. */
const MINE_1916_JOLT = 8e7;
/** Radius of the hole the mine of 1916 tore in her plating (m, as drawn). */
const MINE_1916_HOLE = 2.8;
/** Crack length between shell tears (m), about one strake. */
const CRACK_TEAR_STEP = 1.8;

/** Seconds for the Pull tool's winch to take up its full force. */
const WINCH_RAMP = 2;
/** Fastest the Pull tool's winch reels in (m/s). */
const WINCH_SPEED = 20;
/** Seconds for a slice open at both ends to fill to the sea around it (estimate). */
const OPEN_END_FILL = 4;
/** Share of an open slice's volume the sea can fill (the rest is steel and fittings). */
const OPEN_END_PERMEABILITY = 0.95;
/** Head of water (m) over a space still holding air that its decks, hatches and casings cannot bear (estimate: built for a few metres). */
const DECK_COLLAPSE_HEAD = 15;
/** Added mass of a piece right under, as a share of the water it displaces (an average over its directions of motion). */
const ADDED_MASS = 0.5;
/**
 * Height (m) of what little buoyancy a flooded wreck's steel and fittings have over their weight: boilers, engines and
 * double bottom lie low, joinery and deckhouses high. This is what lands her on her bottom [E].
 */
const WRECK_BG = 3;
/** Damping of her roll and of her pitch about that, as shares of critical [E]. */
const WRECK_ROLL_DAMPING = 0.6, WRECK_PITCH_DAMPING = 0.35;
/** Share of flooding from which a piece under water begins to behave as a wreck, and by which it wholly does. */
const WRECK_FLOODED = [0.55, 0.9] as const;
/**
 * How far nose down (°) each half hangs about that: as it goes under, and deep down once the wreckage trailing from the
 * torn end has been stripped away (over DIVE_EASES m). The bow dives steeply, then eases to a slant and keeps it to the
 * bottom (it ploughed in forefoot first); the stern's engines are at its torn end [E].
 */
const BOW_TRIM = [72, 33] as const, STERN_TRIM = [60, 9] as const, DIVE_EASES = 900;
/**
 * The sinking stern's spin about the vertical for each m/s it falls (rad/m: with her own sideslip added, a turn in ≈ 90 s), how slowly
 * it takes it up (s), and how many times its decks and sides tear on the way down.
 */
const STERN_SPIN = 0.0085, STERN_SPIN_TIME = 25, STERN_TEARS = 14;
/** Ground less deep than this (m) is a shore to run up on, not the sea floor. */
export const SHORE_DEPTH = 40;
/**
 * Wrecked ashore: a piece lying on a shore, its fastest point slower than BEACH_STILL (m/s; up to BEACH_STILL_MOST the
 * longer it has lain, BEACH_LAIN s), is planted there for good once it has been so for BEACH_TIME (s) if she is broken,
 * for BEACH_HARD_TIME if she is whole and the ground bears BEACH_BORNE of her weight or more. (Only touching, she can
 * still back off, and has that long to try.) [E]
 */
const BEACH_STILL = 0.5, BEACH_STILL_MOST = 1.2, BEACH_DRY = 0.9, BEACH_LAIN = 120, BEACH_TIME = 20, BEACH_HARD_TIME = 60, BEACH_BORNE = 0.1;
/** Torn ends this near each other (m) are still one wreck: a piece afloat off one planted ashore is hung up on it. */
const HUNG_GAP = 30;
/** A mine this near (m, along her) where that of 1916 went off does to her what that did. */
const MINE_1916_REACH = 28;
/** Her eight bilge and ballast pumps, all going: 1,700 tons an hour (m³/s). They want steam. */
const PUMPS = 1700e3 / 3600 / RHO_SEA;
/** The builder's sum (sim/Prognosis): how long after the blow it begins, how often it is done again (s), steps of it to one of physics. */
const SOUND_AFTER = 15, SOUND_AGAIN = 300, SOUND_STEPS = 2;
/** Shortest piece (m) that falls as one of the two halves of her do, not as a fragment. */
const MAIN_HALF = 50;
/** Arm (m) by which a wreck standing on end topples, as the torn or crumpled end under it gives way (estimate). */
const WRECK_TOPPLE = 30;
/** Top of the deckhouses (m over the keel), and what her upper works run into: each other and hulls, not the sea floor (group 4). */
const UPPER_TOP = 26, UPPER_GROUPS = 0x0002_0003, BED_GROUPS = 0x0004_0001;
/**
 * A wreck lying across a hollow does not span it stiffly: with her girder broken in the impact, what hangs over more
 * than SAG_GAP (m) of nothing bends down onto the ground under its own weight, a little each SAG_EVERY (s), up to
 * SAG_MOST (m) [E].
 */
const SAG_GAP = 1.6, SAG_EVERY = 1, SAG_STEP = 0.5, SAG_MOST = 9, SAG_STATIONS = 9;
/** How far (rad) the two sides of a fracture can be pressed together before the plating there has crumpled solid. */
const CRUSH_SHUT = 0.07;
/** With the middle of both halves this far under (m), a broken hull's last hold on itself goes within this many seconds (estimate). */
const KEEL_PARTS_DEPTH = 18, KEEL_PARTS_TIME = 6;
/** Force (N) two pieces of her bear against each other before their ends and sides crumple, how much more for each metre already crushed, and the most they crumple in a step (m). */
const PIECE_CRUSH = 6e7, PIECE_CRUSH_FOLDED = 0.5, PIECE_CRUSH_STEP = 0.15, PIECE_CRUSH_MOST = 7;
/** How far (m) a piece's collider stops short of a fracture. */
const FRACTURE_TRIM = 2;
/** Deceleration (in g) past which a hard stop on the ground brings her decks down on each other, and how far, at most (share of her depth). */
const PANCAKE_G = 1.2, PANCAKE_MOST = 0.35;
/** Most pieces the hull can be in (each is a rigid body with its own buoyancy and drawing). */
export const MAX_PIECES = 24;
/** Shortest piece (m) a break can leave. */
const MIN_PIECE = 6;

/** A section cut this far through (share of its lever-weighted plating) parts at once. */
const SEVER_BREAK = 0.85;
/** Running up a shore: least and most force of ploughing in (N), how far she may ride up on her way (m), and how fast (m/s). */
const GROUND_MIN = 4e7, GROUND_MAX = 3.5e8, GROUND_RISE = 2.5, GROUND_LIFT = 1.2;
/** Lateral bending capacity relative to vertical (the hull is wider than it is deep; estimate). */
const LATERAL_CAPACITY = 1.6;

/** Opening (m²) in each compartment wrecked around a full break (≈ 30 m either side). */
const BREAK_ZONE_AREA = 30;
/** Share of the torn section open to the sea on the stern's side: most of it is choked by wreckage. */
const STERN_CHOKE = 0.03;
/** The same for the spaces wrecked round the break on the stern's side: they fill through that wreckage. */
const STERN_ZONE_CHOKE = 0.12;
/** Seconds over which a torn-through section falls open to the sea, its decks folding down out of the way [E]. */
const TEAR_OPENS = 30;
/** Seconds for a space stove in by the pressure to fill, at 15 m of head [E]. */
const STOVE_IN_FILL = 35;
/** How far (m) either side a full structural break wrecks the hull. */
const BREAK_ZONE = 30;
/** With this much of the section cut by the tools, the break follows the cut and wrecks nothing around it. */
const CLEAN_CUT = 0.5;
/** A break this close (m) to a bulkhead goes at the bulkhead; one made by a cut only if it is right on it. */
const BULKHEAD_SNAP = 2, BULKHEAD_SNAP_CUT = 0.6;

/** Hinge angle at which the decks and sides have torn right through (estimate). */
const SEPARATION_ANGLE = 16;
/**
 * Fastest the break opens (rad/s) while her upper hull is still tearing through, and then while the double bottom
 * folds: decks, shell and tank top tear and crush at a finite speed, taking up the work of it. Unchecked, she
 * went from whole to a bow hanging at 58° in sixteen seconds. A section cut clean by the tools has nothing to tear.
 */
const TEAR_RATE = 0.7 * (Math.PI / 180), FOLD_RATE = 0.75 * (Math.PI / 180);
/**
 * The double bottom (inner and outer bottom plating, keel and floors) outlasts the rest of the section:
 * the sinking bow hangs from it and drags the stern's broken end down, levering the stern up towards
 * the vertical, until it folds through (angle) or tears in tension (the bow's sinking pull). Estimates:
 * ≈ 1 m² of outer and inner bottom plating × ≈ 400 MPa × ≈ 0.6 riveted-joint efficiency.
 */
const DOUBLE_BOTTOM_FOLD_ANGLE = 70;
const DOUBLE_BOTTOM_TENSION = 2.4e8;
/**
 * Rivets shear and plates tear progressively under the hanging bow: the bottom lets go once
 * ∫ (pull / capacity) dt reaches this many seconds: some 10–15 s once she breaks. The bow tears away near the surface,
 * and the stern, let go, settles back nearly level and floats on its own for a minute or two before it rises on end
 * and goes (as survivors described; an estimate). Held longer, the bow would drag it under like a submarine.
 */
const DOUBLE_BOTTOM_ENDURANCE = 5;

/** Water (m) over the engine-room floor that stops the engines, and cosine of the tilt at which they stop [E]. */
const ENGINE_DROWNED = 4.5, MACHINERY_TILT = 0.5;

export interface ShipTelemetry {
  speedKn: number;
  headingDeg: number;
  heelDeg: number;     // + = starboard down
  trimDeg: number;     // + = bow down
  draftFwd: number;
  draftAft: number;
  draftMean: number;
  massT: number;
  buoyancyT: number;
  floodT: number;
  inflowTps: number;   // tonnes per second from the sea
  kg: number;
  gm: number;          // intact upright GM for the current weights (floodwater excluded)
  sinceDamage: number | null;
  foundered: boolean;
  /** Wrecked ashore. */
  beached: boolean;
  founderedAt: number | null;
  /** Hull girder: peak bending moment / strength (1 = failure), stresses at that section. */
  girderUtil: number;
  girderX: number;
  deckStressMPa: number;
  keelStressMPa: number;
  hogging: boolean;
  broken: boolean;
  /** Hull pieces (1 while whole). */
  pieces: number;
  hingeDeg: number;
  separated: boolean;
  /** Fatigue crack at the most-stressed section before the break: depth (m), 0 = none. */
  crackDepth: number;
  /** Peak permanent hinge rotation of the hull (°). */
  plasticDeg: number;
  freed: boolean;
}

/**
 * Physics of one ship, independent of rendering: Rapier body, pressure integration, hydrodynamics,
 * mass model and the flooding network. Runs in the browser or headless (tests, future worker).
 */
export class ShipPhysics {
  readonly hull: ParametricHull;
  readonly design: FormHydrostatics;
  readonly closedMesh: TriMesh;
  readonly renderMeshes: { shell: TriMesh; deck: TriMesh };
  /** Visible deck-edge line (well decks, islands) for the render shell. */
  readonly profile: HullProfile;
  readonly flooding: FloodingSystem;
  readonly propulsion: Propulsion;
  /** Floating pieces: [ship] while whole, [bow, stern] after the break. */
  segments: HullSegment[] = [];
  readonly girder: HullGirder;
  private bins: StationBins;
  /** Every fracture so far, in the order they happened. */
  breaks: HullBreak[] = [];
  /** The first fracture (the one the girder made, or the first the tools did). */
  get hullBreak(): HullBreak | null { return this.breaks[0] ?? null; }
  /** Fired when the hull fails (hinge forms) and when the halves separate. */
  onBreak: ((b: HullBreak, stage: 'hinge' | 'separate' | 'free') => void)[] = [];
  /** Allow the girder to fail (sandbox toggle). */
  breakable = true;
  /**
   * Boiler steam pressure as a share of working pressure. Fires go out as water reaches the
   * furnaces (steamAvailable); the stored heat in the boiler water keeps steam up for a while after
   * (time constant ≈ 15 min, estimate). The steam pipes part when the hull breaks.
   */
  boilerPressure = 1;
  /** Electric lighting (0–1): dynamos need steam and a dry dynamo room (electric engine room). */
  lights = 1;
  /**
   * Depth of the sea floor (m). Titanic lies at ≈ 3,800 m; the sandbox can set it shallow so the
   * wreck can be watched striking the bottom.
   */
  seabedDepth = 3800;
  private readonly seabed: RAPIER.Collider;
  /** Shape of the sea floor and the land (see setTerrain). */
  private terrain: TerrainSettings = FLAT_TERRAIN;
  readonly ground = new Ground(FLAT_TERRAIN, 3800);
  private bedY = -3800;
  /**
   * Height of the sea floor in use (m, world), the plain its hills stand on. Follows seabedDepth, except that it
   * never rises above a wreck that is already deeper (picking a shallow depth after she has sunk past it).
   */
  get seabedY() { return this.bedY; }
  set seabedY(y: number) {
    this.bedY = y;
    if (this.ground.set(this.terrain, -y)) this.invalidateGround();
  }

  /** Both constraints and the cached safe travel distance refer to the old bottom. */
  private invalidateGround() {
    this.release();
    this.contact = null;
    this.aground.clear();
    this.beachedAt = null;
    for (const b of this.obstacles.bergs) b.aground = false;
  }
  /** Height of the ground at a world position (m). */
  groundY(x: number, z: number) { return this.ground.at(x, z); }
  /** Icebergs and mines. */
  readonly obstacles: Obstacles;
  /** Contact events from Rapier (pass to world.step, then call postStep). */
  readonly events = new RAPIER.EventQueue(true);
  /** Fired when a hull piece strikes the seabed hard: world point, energy absorbed (J). */
  onSeabedImpact: ((worldPos: Vec3, energy: number) => void)[] = [];
  /** Velocity of each hull piece at the end of preStep (before the rigid-body step). */
  /** When each piece last pressed on the sea floor. */
  private readonly touched = new WeakMap<HullSegment, number>();
  /** Work done on each piece by dragging it along the ground since it last tore something (J). */
  private readonly scraped = new WeakMap<HullSegment, number>();
  private preStepVel = new WeakMap<HullSegment, { lin: Vec3; ang: Vec3 }>();
  /** User weights (ship frame), shared out between the pieces after a break. */
  items: WeightItem[] = [];
  private baseMass: { mass: number; com: Vec3; gyration: Vec3 };
  private addedInertia: Vec3;
  private dynParams: HydroDynParams;
  private tick = 0;
  /** Damage changed since the strength was last worked out (recompute next step, not in 30 ticks). */
  private strengthDirty = false;
  /** How much of her after and fore end has been folded up by running into something (m; see Obstacles). */
  folded: [number, number] = [0, 0];
  /** Share of each girder station's section cut away by tools (holes, cuts, deck damage), 0–1. */
  private toolSev = new Float64Array(0);   // filled by updateStrengthFromDamage
  /** The same from the tools alone, without what working back and forth has cracked. */
  private cutSev = new Float64Array(0);
  readonly damage: HullDamage;
  pulls: Pull[] = [];
  private pullSeq = 0;
  /** Fired when a pull tears its plate out (the rope comes away with it). */
  onPullTear: ((p: Pull, worldPos: Vec3) => void) | null = null;
  /** True wind: speed m/s, direction it blows FROM (degrees, 0 = north = +x, 90 = east = +z). */
  wind = { speed: 0, fromDeg: 0 };
  founderedAt: number | null = null;
  /** Whether she will float, worked out ahead of the clock (see sim/Prognosis); null: not holed, or still being worked out. */
  verdict: Verdict | null = null;
  private sounding: Prognosis | null = null;
  private sounded = { holes: -1, at: -Infinity };
  /** The pumps as they were set when the sum was begun. */
  private soundedPumps = '';
  /** When she was wrecked ashore (see BEACH_STILL), or null. */
  beachedAt: number | null = null;
  private gmCache = { key: '', gm: 0 };

  readonly mounts: ReturnType<typeof mountsFor>;
  constructor(readonly p: ShipParticulars, private world: RAPIER.World, opts: { renderMeshes?: boolean } = {}) {
    this.hull = ParametricHull.fitted(p);
    this.design = this.hull.hydrostatics(p.designDraft);
    this.profile = new HullProfile(this.hull, p.exterior);
    const coarse = buildHullMeshes(this.hull.toOffsets(90, 22)); // physics (~8k triangles)
    this.closedMesh = coarse.closed;
    this.renderMeshes = opts.renderMeshes === false ? coarse : buildHullMeshes(this.profile.visualOffsets()) /* visible deck-edge line; fine enough to show dents */;

    // Loaded condition: weight = published displacement, LCG over LCB (level trim), KG from target GM.
    const kg = this.design.kb + this.design.bmt - p.targetGM;
    this.baseMass = {
      mass: p.displacementKg,
      com: v3(this.design.lcb, kg, 0),
      gyration: v3(p.rollGyrationFactor * p.beam, p.yawGyrationFactor * p.lengthBP, p.pitchGyrationFactor * p.lengthBP),
    };
    this.addedInertia = v3(p.addedInertia.roll, p.addedInertia.yaw, p.addedInertia.pitch);
    const mass = new MassModel(this.baseMass, this.addedInertia);
    mass.items = this.items;

    // Hull girder over the whole length; the lightship weight curve follows the immersed sections.
    const hull = this.hull, T0 = p.designDraft;
    const sectionArea = (x: number) => {
      const yb = hull.bottom(x);
      if (yb >= T0) return 0;
      let a = 0;
      const n = 16, dy = (T0 - yb) / n;
      for (let k = 0; k < n; k++) a += 2 * hull.halfBreadth(x, yb + (k + 0.5) * dy) * dy;
      return a;
    };
    this.girder = new HullGirder({ ...TITANIC_GIRDER, x0: -hull.counterLength, x1: p.lengthBP }, p.displacementKg, this.design.lcb, sectionArea);
    this.bins = { x0: this.girder.p.x0, dx: this.girder.dx, out: this.girder.buoyancy };

    const sub = titanicSubdivision(p.lengthBP, -this.hull.counterLength, p.lengthBP);
    // Post-disaster subdivision approximation. Extend the forward transverse
    // barriers through the sixth space and the after machinery boundary.
    if (p.name === 'HMHS Britannic') for (const b of sub.bulkheads) {
      if ('BCDEFK'.includes(b.letter)) b.reaches = 'C';
    }
    const geom = buildCompartments(this.hull, sub.compartments, sub.bulkheads);
    this.flooding = new FloodingSystem(geom.compartments, geom.bulkheads);
    const at = (name: string) => geom.compartments.find((c) => c.name === name)!;
    const er = at('Reciprocating engine room'), dy = at('Electric engine room');
    this.plant = { boilersFwd: at('Boiler room 6').xFwd, engineX: (er.xAft + er.xFwd) / 2, dynamoX: (dy.xAft + dy.xFwd) / 2 };
    this.wash = new DeckWash(this);
    this.flooding.wash = this.wash;
    this.addSidelightOpenings();
    this.setWardPorts(!!p.portsOpen);
    this.damage = new HullDamage(this.hull, this.flooding, geom.compartments);
    this.damage.onVisual.push(() => { this.strengthDirty = true; });
    this.obstacles = new Obstacles(this);
    mass.dynamic = this.flooding.weights();

    const T = p.designDraft;
    this.dynParams = {
      lengthBP: p.lengthBP,
      draft: T,
      xMin: -this.hull.counterLength * 0.2,
      xMax: p.lengthBP,
      wettedSurface: 1.7 * p.lengthBP * T + this.design.volume / T, // Denny–Mumford
      designVolume: this.design.volume,
      ct: 0.0026,
      cdLateral: 0.1, // at small drift; rises to ≈0.9 beam-on (see Hydrodynamics)
      zeta: { heave: 0.25, roll: 0.05, pitch: 0.25 },
      stiffness: {
        heave: RHO_SEA * G * this.design.awp,
        roll: p.displacementKg * G * p.targetGM,
        pitch: RHO_SEA * G * this.design.il,
      },
      clarke: clarkeDerivatives(p.lengthBP, p.beam, T, this.design.cb),
      // Calibrated against Halpern's "Two Points in 37 Seconds" turning analysis (maneuvering.scenario.ts).
      clarkeScale: 0.45,
      swayAddedMass: 0,
      lateralForceY: T / 2,
    };
    this.mounts = mountsFor(p.name);
    this.propulsion = new Propulsion(p.name);
    this.propulsion.fault = () => this.engineFault();

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(-p.lengthBP / 2, -T, 0)
      .setCanSleep(false)
      .setLinearDamping(0)
      .setAngularDamping(0);
    const body = world.createRigidBody(desc);
    // Sea floor: a flat static slab kept under the ship (the floating origin moves the ship, not it). Where the
    // ground is not flat, its own triangles are laid over it (layBed) and the slab waits below them.
    this.seabed = world.createCollider(
      RAPIER.ColliderDesc.cuboid(30000, 50, 30000).setTranslation(0, -this.seabedDepth - 50, 0).setCollisionGroups(BED_GROUPS).setFriction(0.8).setRestitution(0),
    );
    this.segments = [this.makeSegment('ship', body, coarse.closed, -hull.counterLength, p.lengthBP, mass, new Hydrodynamics(this.dynParams))];
    this.applyMassProps();
  }

  private makeSegment(name: HullSegment['name'], body: RAPIER.RigidBody, mesh: TriMesh, xa: number, xb: number, mass: MassModel, dyn: Hydrodynamics): HullSegment {
    // (Her steel runs to the fracture, though what keeps her afloat may stop at the bulkhead before it.)
    // What other pieces of her meet stops short of a fracture: the torn end is ragged and folds up where it is pressed (it
    // is drawn crushed back), and two halves lying end to end must not lock together by faces that are not there.
    const L = this.p.lengthBP, trim = Math.min(FRACTURE_TRIM, (xb - xa) / 4);
    const ca = xa > -this.hull.counterLength + 0.01 ? xa + trim : xa, cb = xb < L - 0.01 ? xb - trim : xb;
    const solid = name === 'ship' ? mesh.positions : buildSegmentMesh(this.hull.toOffsets(40, 12, undefined, [], [ca, cb])).positions;
    let houses: Float32Array | null = null;
    if (name !== 'ship') {
      const pts: number[] = [];
      const x0 = Math.max(xa, 40), x1 = Math.min(xb, 205);
      if (x1 - x0 > 4) for (let i = 0; i <= 8; i++) {
        const x = x0 + ((x1 - x0) * i) / 8, y = this.hull.top(x) - 1, h = this.hull.halfBreadth(x, y);
        for (const z of [h, -h]) pts.push(x, y, z, x, Math.max(this.profile.topY(x), UPPER_TOP), z * 0.92);
      }
      if (pts.length) houses = new Float32Array(pts);
    }
    const sg: HullSegment = { name, body, collider: null!, upper: null, mesh, solver: new HydrostaticSolver(mesh), dyn, mass, massProps: mass.compute(), last: null, enclosed: signedVolume(mesh), xa, xb, ends: null };
    this.shapes.set(sg, { solid: name === 'ship' ? null : solid, houses, version: -1 });
    this.fitColliders(sg, solid, houses);
    return sg;
  }

  /** Each piece's shape as built (for its colliders), and the crushing it was last fitted to. */
  private shapes = new WeakMap<HullSegment, { solid: Float32Array | null; houses: Float32Array | null; version: number }>();
  private fittedAt = -Infinity;

  /** (Re)make a piece's colliders around these points (ship frame). */
  private fitColliders(sg: HullSegment, solid: Float32Array, houses: Float32Array | null) {
    if (sg.collider) this.world.removeCollider(sg.collider, false);
    if (sg.upper) this.world.removeCollider(sg.upper, false);
    const cd = RAPIER.ColliderDesc.convexHull(solid) ?? RAPIER.ColliderDesc.cuboid((sg.xb - sg.xa) / 2, 10, this.p.beam / 2);
    // (Steel on steel, scraping: pieces slide off one another rather than stick.)
    cd.setDensity(0).setFriction(0.3).setRestitution(0)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(1e6);
    sg.collider = this.world.createCollider(cd, sg.body);
    sg.upper = null;
    const ud = houses ? RAPIER.ColliderDesc.convexHull(houses) : null;
    if (ud) sg.upper = this.world.createCollider(ud.setDensity(0).setFriction(0.3).setRestitution(0).setCollisionGroups(UPPER_GROUPS)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(1e6), sg.body);
  }

  /**
   * Pieces of her meet one another as they are now, not as they were built: once she is crushed somewhere, the colliders
   * of the pieces are made again around their crushed shape (every half second at most, and only if something changed).
   */
  private refitColliders(simTime: number) {
    const f = this.damage.field;
    if (this.segments.length < 2 || !f.crumpled || (simTime - this.fittedAt < 0.5 && simTime >= this.fittedAt)) return;
    this.fittedAt = simTime;
    const d = v3(), q = v3();
    const crushed = (src: Float32Array) => {
      const out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i += 3) {
        q.x = src[i]; q.y = src[i + 1]; q.z = src[i + 2];
        f.at(q, d);
        out[i] = q.x + d.x; out[i + 1] = q.y + d.y; out[i + 2] = q.z + d.z;
      }
      return out;
    };
    for (const sg of this.segments) {
      const k = this.shapes.get(sg);
      if (!k?.solid || k.version === f.version) continue;
      k.version = f.version;
      this.fitColliders(sg, crushed(k.solid), k.houses && crushed(k.houses));
    }
  }

  get compartments() { return this.flooding.comps; }
  /** The ship, or the bow section once she has broken (keeps the original rigid body). */
  get body() { return this.segments[0].body; }
  /**
   * The piece that is "the ship" to her instruments, the sea and the map: all of her while whole; then the longest
   * still afloat, or the longest when none is. (Not the foremost: that may be a scrap of her bow on the bottom.)
   */
  get main(): HullSegment {
    if (this.segments.length === 1) return this.segments[0];
    let best = this.segments[0], most = -1;
    for (const sg of this.segments) {
      const len = sg.xb - sg.xa, v = len + (len > 25 && this.worldCom(sg).y > -35 ? 1000 : 0);
      if (v > most) { most = v; best = sg; }
    }
    return best;
  }
  get massProps() { return this.segments[0].massProps; }
  get last() { return this.segments[0].last; }
  get broken() { return this.segments.length > 1; }

  /** The piece that holds ship-frame x. */
  segmentAt(x: number): HullSegment {
    // Pieces run bow first: the first whose after end is at or aft of x holds it.
    for (const sg of this.segments) if (x >= sg.xa) return sg;
    return this.segments[this.segments.length - 1];
  }

  applyMassProps() {
    for (const sg of this.segments) {
      const mp = (sg.massProps = sg.mass.compute());
      sg.body.setAdditionalMassProperties(mp.mass + sg.mass.added, mp.com, mp.inertia, { x: 0, y: 0, z: 0, w: 1 }, true);
    }
  }

  /**
   * Downflooding through the rows of sidelights (portholes) and windows in the shell. Each row is
   * split into runs of about 15 m per side, each an opening at its true height (with sheer) into the
   * compartment behind it. A run takes water only once it is under the surface, so as the bow
   * settles row after row goes under and the inflow climbs steeply — as in 1912, when the sinking
   * sped up once the forward E and D decks reached the water.
   * Most sidelights were shut; SIDELIGHT_OPEN_FRACTION of their area counts as open or failed
   * (estimate: survivors saw open ports on E and D decks; glass and frames gave way under head).
   */
  private wardPorts: { opening: { area: number }; shut: number }[] = [];

  setWardPorts(open: boolean) {
    // Closed ward ports on Britannic seal the lower decks. Retain the
    // calibrated failed-glass allowance on the older sisters.
    const fraction = open ? 0.25 : this.p.name === 'HMHS Britannic' ? 0 : SIDELIGHT_OPEN_FRACTION;
    for (const port of this.wardPorts) port.opening.area = port.shut * (fraction / SIDELIGHT_OPEN_FRACTION);
    this.sounding = this.verdict = null;
    this.sounded.holes = -1;
  }

  /**
   * Put her back as she was when a voyage was saved (see Voyage): where she lay and how, her pieces, every hole and
   * dent, the water in her, the strain in her girder, her engines; and the ice and mines about her. Runs here and, as a
   * command, in the physics worker, which takes the same state onto the real simulation.
   */
  restoreVoyage(s: ShipStateMsg, obstacles: ObstacleSpec[] | null, crush?: { at: number[]; by: number[] }) {
    this.release();
    if (crush) { this.damage.field.load(crush); this.strengthDirty = true; }
    const saved = s.flood.openings ?? [], fitted = (label: string) => label.startsWith('Iceberg damage') || label.startsWith('Mine damage —');
    for (const o of saved) if (fitted(o.label)) o.calibrated = true;
    this.sounding = null;
    this.sounded = { holes: -1, at: -Infinity };
    if (obstacles) this.obstacles.set(obstacles);
    applyState(this, s, true);
    if (saved.some(o => o.label.startsWith('Mine damage —'))) {
      if (!s.flood.wing) this.restoreMineList();
      // Older voyages recorded only the door's open position.
      if (!s.flood.jammed) for (const door of this.flooding.doors) {
        if (!door.rupture && door.bulkhead === DAMAGE_1916.jammedDoor && door.open) door.jammed = true;
      }
    }
    if (!s.obstacles?.met) this.obstacles.remember(this.flooding.openings.some((o) => o.label.startsWith('Iceberg damage')), s.flood.damageTime !== null, s.simTime);
    // She is not where she was: how long the ground could safely go unchecked was measured there. (Kept, it let a ship
    // put back ashore sink into the land, which then drove her up the hill and broke her in two.)
    this.contact = null;
    this.anchor.deployed = s.ship.anchors?.[0].deployed ?? false;
    this.starboardAnchor.deployed = s.ship.anchors?.[1].deployed ?? false;
  }

  private addSidelightOpenings() {
    const runLen = 15;
    for (const row of this.p.exterior.portholes) {
      const holeArea = row.h ? row.d * row.h : Math.PI * (row.d / 2) ** 2;
      for (const [x0, x1] of row.x) {
        for (const c of this.compartments) {
          const a = Math.max(x0, c.xAft), b = Math.min(x1, c.xFwd);
          if (b - a < 1) continue;
          const runs = Math.max(1, Math.round((b - a) / runLen));
          for (let k = 0; k < runs; k++) {
            const xa = a + ((b - a) * k) / runs, xb = a + ((b - a) * (k + 1)) / runs;
            const x = (xa + xb) / 2;
            const y = row.y + this.profile.sheer(x);
            if (y > this.hull.top(x) - 0.2) continue; // above the hull the compartments reach
            const n = (xb - xa) / row.spacing;          // ports in this run, each side
            const area = n * holeArea * SIDELIGHT_OPEN_FRACTION;
            for (const side of [1, -1]) {
              const opening = this.flooding.addOpening({
                kind: 'scuttle', label: `${row.name} deck sidelights (${side > 0 ? 'stbd' : 'port'})`, compartment: c.index,
                pos: v3(x, y, side * this.hull.halfBreadth(x, y)), area, cd: 0.6, open: true,
              });
              // (Britannic's ward ports; on the night of 1916 any of the sisters may have hers so.)
              if (['E', 'F'].includes(row.name)) this.wardPorts.push({ opening, shut: area });
            }
          }
        }
      }
    }
  }

  /** Share user weights and floodwater out between the pieces. */
  private distributeWeights() {
    const fw = this.flooding.weights();
    if (this.segments.length === 1) {
      this.segments[0].mass.items = this.items;
      this.segments[0].mass.dynamic = fw;
      return;
    }
    const seg = this.flooding.segOf!;
    this.segments.forEach((sg, k) => {
      sg.mass.items = this.items.filter((it) => this.segmentAt(it.pos.x) === sg);
      sg.mass.dynamic = fw.filter((_, i) => seg[i] === k);
      if (sg.ends) { sg.ends.water.massKg = sg.ends.volume * RHO_SEA; sg.mass.dynamic.push(sg.ends.water); }
    });
  }

  addWeight(w: WeightItem) { this.items.push(w); this.distributeWeights(); this.applyMassProps(); }
  clearWeights() { this.items.length = 0; this.distributeWeights(); this.applyMassProps(); }

  addPull(local: Vec3, target: Vec3, maxForce: number, clamp = true): Pull {
    const p: Pull = { id: this.pullSeq++, local, target, maxForce, force: 0, clamp };
    this.pulls.push(p);
    return p;
  }

  /** Impulse (N·s) at a ship-frame point along a ship-frame direction (explosions, blows). */
  applyImpulseAt(local: Vec3, dirLocal: Vec3, impulse: number) {
    const body = this.segmentAt(local.x).body;
    const rot = body.rotation() as Quat, pos = body.translation();
    const d = rotate(rot, dirLocal), P = rotate(rot, local);
    body.applyImpulseAtPoint({ x: d.x * impulse, y: d.y * impulse, z: d.z * impulse }, { x: P.x + pos.x, y: P.y + pos.y, z: P.z + pos.z }, true);
  }

  /** Set the ship moving ahead at this speed along her heading (sandbox shortcut; only while her engines could drive her). */
  setForwardSpeed(knots: number) {
    if (this.engineFault()) return;
    this.release(this.main);
    const body = this.main.body, r = body.rotation();
    const fx = 1 - 2 * (r.y * r.y + r.z * r.z), fz = 2 * (r.x * r.z - r.w * r.y);
    const l = Math.hypot(fx, fz) || 1, v = knots * 0.514444;
    body.setLinvel({ x: (fx / l) * v, y: 0, z: (fz / l) * v }, true);
  }

  /**
   * Momentum given her by another ship's hull since last asked (N·s, world x and z; see ShipContact). The main
   * thread's own reckoning, for what feels the jolt (the funnels' guys): not part of her simulated state.
   */
  readonly contactImpulse = { x: 0, z: 0 };

  /** Put her, whole and at rest, at a pose (a ship sent out by Fleet: a command, so her physics worker does it too). */
  placeAt(pos: Vec3, rot: Quat) {
    this.release();
    this.contact = null;
    this.aground.clear();
    this.beachedAt = null;
    this.body.setTranslation(pos, true);
    this.body.setRotation(rot, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Floating origin: move the ship by (−dx, −dz) without disturbing its motion. */
  shiftOrigin(dx: number, dz: number) {
    for (const sg of this.segments) {
      const t = sg.body.translation();
      sg.body.setTranslation({ x: t.x - dx, y: t.y, z: t.z - dz }, false);
    }
    for (const p of this.pulls) { p.target.x -= dx; p.target.z -= dz; }
    this.ground.origin.x += dx; this.ground.origin.z += dz;
    this.obstacles.shiftOrigin(dx, dz);
  }

  /** Change the shape of the sea floor and the land. Whatever the new ground would bury is set down on top of it. */
  setTerrain(s: TerrainSettings) {
    this.terrain = { ...s };
    // (Held where the old ground was, she would hang over the new.)
    if (this.ground.set(this.terrain, -this.bedY)) this.invalidateGround();
    let lift = 0;
    for (const sg of this.segments) lift = Math.max(lift, this.buried(sg));
    if (lift > 0.5) for (const sg of this.segments) {
      const t = sg.body.translation();
      sg.body.setTranslation({ x: t.x, y: t.y + lift, z: t.z }, true);
      sg.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  /** How far a piece is into the ground (m): its keel and its deck, along its length. */
  private buried(sg: HullSegment): number {
    const t = sg.body.translation(), r = sg.body.rotation() as Quat;
    let deep = 0;
    for (let i = 0; i <= 12; i++) {
      const x = sg.xa + ((sg.xb - sg.xa) * i) / 12, hb = this.hull.halfBreadth(Math.max(0, Math.min(this.p.lengthBP, x)), 8);
      for (const [y, z] of [[0, 0], [2, hb], [2, -hb], [18, hb], [18, -hb]]) { const w = rotate(r, v3(x, y, z)); deep = Math.max(deep, this.ground.at(w.x + t.x, w.z + t.z) - w.y - t.y); }
    }
    return deep;
  }

  /** The ground is GroundContact's, flat or not; the engine's floor follows her far below it, only lest anything ever got through. */
  private layBed() {
    const t = this.segments[0].body.translation();
    // The safety slab extends 30 km in every direction. Leave the fixed collider
    // out of the broad-phase update until the depth or origin moves appreciably.
    const bed = this.seabed.translation(), y = this.bedY - 2000;
    if (Math.abs(bed.y - y) > 0.01 || Math.abs(t.x - bed.x) > 5000 || Math.abs(t.z - bed.z) > 5000)
      this.seabed.setTranslation({ x: t.x, y, z: t.z });
  }

  readonly wash: DeckWash;
  readonly anchor = new Anchor(-1);
  readonly starboardAnchor = new Anchor(1);

  reset(depth = this.seabedDepth) {
    // The worker receives reset before the next controls packet.
    this.seabedDepth = depth;
    this.groundDrag = null;
    this.bowStrike1916 = false;
    this.wash.reset();
    this.anchor.reset(); this.starboardAnchor.reset();
    const T = this.p.designDraft;
    this.mend();
    this.clearWear();
    this.underSince = null;
    this.screw.clear();
    this.boilerPressure = 1;
    this.propulsion.fires = [1, 1, 1];
    this.lights = 1;
    this.seabedY = -this.seabedDepth;
    this.flooding.reset();
    this.setWardPorts(!!this.p.portsOpen);
    this.girder.resetStrength();
    this.damage.reset();
    this.pulls = [];
    this.founderedAt = null;
    this.obstacles.reset();
    this.contact = null;
    this.verdict = this.sounding = null;
    this.sounded = { holes: -1, at: -Infinity };
    this.release();
    this.beachedAt = null;
    this.fittedAt = -Infinity;
    this.borne = 0;
    this.body.setTranslation({ x: -this.p.lengthBP / 2, y: -T, z: 0 }, true);
    this.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.propulsion.setImmediate('STOP');
    this.propulsion.helmCommand = this.propulsion.rudderAngle = 0;
    this.applyMassProps();
  }

  /**
   * Sandbox "repair": closes every hull breach, pumps the ship dry and clears the plate damage.
   * Restore a split hull upright at the largest surviving section. Keep the surrounding world.
   */
  repairHull(rejoin = true) {
    if (rejoin && this.broken) {
      const s = this.main, r = s.body.rotation(), t = s.body.translation();
      const f = rotate(r, v3(1, 0, 0)), yaw = Math.atan2(-f.z, f.x);
      const x = (s.xa + s.xb) / 2;
      this.mend();
      this.placeAt(v3(t.x + x * (f.x - Math.cos(yaw)), -this.p.designDraft, t.z + x * (f.z + Math.sin(yaw))),
        { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
      this.propulsion.setImmediate('STOP');
      this.propulsion.helmCommand = this.propulsion.rudderAngle = 0;
      this.boilerPressure = this.lights = 1;
      this.propulsion.fires = [1, 1, 1];
      this.anchor.reset(); this.starboardAnchor.reset();
      this.wash.reset();
      this.groundDrag = null;
      this.bowStrike1916 = false;
      this.fittedAt = -Infinity;
      this.borne = 0;
    }
    this.verdict = this.sounding = null;
    this.sounded = { holes: -1, at: -Infinity };
    this.release();
    this.beachedAt = null;
    this.flooding.reset(this.breaks.flatMap(b => b.openings));
    this.damage.reset();
    this.obstacles.mend();
    this.clearWear();
    if (!this.broken) { this.girder.resetStrength(); this.applyMassProps(); }
    this.pulls = [];
    this.underSince = null;
    this.founderedAt = null;
  }

  /** Forget the crack, the fatigue and what the tools had cut away (the plating is new again). */
  private clearWear() {
    this.pancaked = new WeakMap();
    this.endLoad = new WeakMap();
    this.pressed = new WeakMap();
    this.buckled = new WeakSet();
    this.lies = null;
    this.borne = 0;
    this.crack = null;
    this.toolSev.fill(0);
    this.cutSev.fill(0);
    this.girder.fatigue.fill(0);
    this.strengthDirty = true;
  }

  /**
   * Opens the 1912 iceberg damage on the starboard side. The same ice does the same to her sisters' outer plating:
   * Olympic as built in 1911 was Titanic's twin below the waterline. Britannic, built after the disaster, had an inner
   * skin some 0.9 m inboard of the shell along her boiler and engine rooms: sprung seams flood only the space between
   * the two there, and the rooms themselves stay dry.
   * @param only that one of the six openings, counted from the bow (all of them otherwise).
   * @param pierce the same openings driven through any inner skin as well (a test of her subdivision alone).
   */
  applyIcebergDamage1912(simTime: number, only?: number, pierce = false) {
    for (const dmg of only === undefined ? DAMAGE_1912 : DAMAGE_1912.slice(only, only + 1)) {
      const c = this.compartments.find((cc) => cc.name === dmg.compartment);
      if (!c) continue;
      // Boiler room 5 was holed just aft of bulkhead E; elsewhere use the middle of the compartment.
      const x = dmg.compartment === 'Boiler room 5' ? c.xFwd - 0.8 : (c.xAft + c.xFwd) / 2;
      const z = this.hull.halfBreadth(x, dmg.height);
      if (pierce || !this.innerSkinHolds1912(c.name)) this.flooding.addBreach(c.index, v3(x, dmg.height, z), dmg.area, `Iceberg damage — ${c.name}`, simTime).calibrated = true;
      // Visual: the sprung seams along the starboard side (the breach areas themselves are calibrated).
      const x0 = dmg.compartment === 'Boiler room 5' ? c.xFwd - 2 : c.xAft + 1;
      this.damage.markSeam(x0, c.xFwd - 0.5, dmg.height, 1);
    }
  }

  /**
   * The mine of 1916 against her starboard bow (DAMAGE_1916): a blast on the plating, the spaces it opened, the jammed
   * door, and water held to starboard. Her ports are as they are (open them for 1916 as her nurses had them). From
   * now on her stem striking the bottom while she is still afloat aft bends her bow, as Britannic's was.
   */
  /** Whether a mine against her at p (ship frame) has her where that of 1916 did: starboard, about holds 2 and 3. */
  takesMineAsIn1916(p: Vec3): boolean {
    const at = (name: string) => this.compartments.find((c) => c.name === name), h2 = at('No. 2 hold'), h3 = at('No. 3 hold');
    return !!h2 && !!h3 && p.z > 0 && Math.abs(p.x - (h2.xAft + h3.xFwd) / 2) < MINE_1916_REACH;
  }
  applyMineDamage1916(simTime: number) {
    const d = DAMAGE_1916, at = (name: string) => this.compartments.find((c) => c.name === name);
    const h2 = at('No. 2 hold'), h3 = at('No. 3 hold');
    if (h2 && h3) {
      // The blast itself: plating holed and dented, her side pushed in (the flooding below is set down, calibrated).
      const x = (h2.xAft + h3.xFwd) / 2, y = d.blastHeight, z = this.hull.halfBreadth(x, y);
      this.damage.crush({ x, y, z, dx: 0, dy: 0, dz: -1, depth: 1.6, radius: 6 });
      // Torn open, the plating blown in round it and blackened (what came in through it is set down below).
      this.damage.markHole(x, y, 1, MINE_1916_HOLE);
      this.damage.markSeam(x - 12, x - MINE_1916_HOLE, y - 1.5, 1);
      this.damage.markSeam(x + MINE_1916_HOLE, x + 12, y + 1, 1);
      // And the whole of her shaken by it: thrown up and away to port at the bow, so she lurches, rolls and settles
      // (a mine's gas bubble under the plating heaves a ship as much as it holes her).
      this.applyImpulseAt(v3(x, y, z), v3(0, 0.8, -0.6), MINE_1916_JOLT);
    }
    for (const b of d.breaches) {
      const c = at(b.compartment);
      if (!c) continue;
      const x = b.at === 'aft' ? c.xAft + 1 : b.at === 'fwd' ? c.xFwd - 1 : (c.xAft + c.xFwd) / 2;
      this.flooding.addBreach(c.index, v3(x, b.height, this.hull.halfBreadth(x, b.height)), b.area, `Mine damage — ${c.name}`, simTime).calibrated = true;
    }
    for (const door of this.flooding.doors) if (door.bulkhead === d.jammedDoor) { door.open = true; door.jammed = true; }
    this.restoreMineList();
    this.bowStrike1916 = true;
  }

  private restoreMineList() {
    for (const [name, z] of DAMAGE_1916.wing) {
      const c = this.compartments.find(room => room.name === name);
      if (c) this.flooding.wing[c.index] = z;
    }
  }
  /** Armed by the mine of 1916: her stem has yet to strike the bottom. */
  bowStrike1916 = false;

  /**
   * Her stem on the bottom while she is still afloat aft (she was 269 m long; the Kea Channel is 120 m deep): the bow
   * takes her weight and bends and buckles just forward of the well deck, as Britannic's wreck shows, though she does
   * not break.
   */
  private bendBowOnBottom() {
    if (!this.bowStrike1916) return;
    if (![...this.aground].some(([piece, on]) => piece.xb >= this.p.lengthBP - 4 &&
      on.x.some(x => x > this.p.lengthBP - 45))) return;
    this.bowStrike1916 = false;
    this.endLoad.set(this.segmentAt(this.p.lengthBP), 2);
    const L = this.p.lengthBP, xs = L - 30, top = this.hull.top(xs);
    // Driven up and back from the stem, folding at the forward well deck; plating split along the fold.
    this.damage.crush({ x: L - 4, y: 4, z: 0, dx: -0.6, dy: 0.8, dz: 0, depth: 5, radius: 9, reach: 7 });
    this.damage.crush({ x: xs, y: top, z: 0, dx: 0, dy: -1, dz: 0.3, depth: 2.4, radius: 10, bend: true });
    for (const s of [1, -1]) this.damage.markSeam(xs - 6, xs + 6, top - 3, s);
  }

  /** The 1912 damage to a compartment is stopped by her inner skin (Britannic's machinery spaces). */
  innerSkinHolds1912(compartment: string) {
    return this.p.name === 'HMHS Britannic' && /boiler room|engine room/i.test(compartment);
  }

  /** Which compartments the 1912 iceberg damage opens to the sea in her. */
  opened1912(): string[] {
    return DAMAGE_1912.map((d) => d.compartment).filter((n) => !this.innerSkinHolds1912(n));
  }

  worldCom(sg: HullSegment = this.segments[0]): Vec3 {
    const t = sg.body.translation(), r = sg.body.rotation();
    const c = rotate(r, sg.massProps.com);
    return v3(c.x + t.x, c.y + t.y, c.z + t.z);
  }

  private poseOf(sg: HullSegment): Pose {
    return { pos: sg.body.translation(), rot: sg.body.rotation() as Quat };
  }

  /**
   * Air does not hold a sunken ship up for long. Once the sea stands this high over a space still holding some, its decks
   * and hatches are stove in and it fills within seconds (as the stern of 1912 did on her way down).
   */
  private stoveIn(simTime: number) {
    const fl = this.flooding;
    this.compartments.forEach((c, i) => {
      if (fl.state[i].volume > 0.97 * c.capacity) return;
      const sg = this.segments[fl.segOf?.[i] ?? 0], x = (c.xAft + c.xFwd) / 2, top = this.hull.top(x) - 0.5;
      const p = sg.body.translation(), y = rotate(sg.body.rotation() as Quat, v3(x, top, 0)).y + p.y;
      const label = `Stove in by the pressure: ${c.name}`;
      if (-y < DECK_COLLAPSE_HEAD || fl.openings.some((o) => o.label === label)) return;
      fl.addBreach(i, v3(x, top, 0), Math.max(4, c.capacity / (10 * STOVE_IN_FILL)), label, simTime);
      this.damage.crush({ x, y: top, z: 0, dx: 0, dy: -1, dz: 0, depth: 2.2, radius: Math.min(9, (c.xFwd - c.xAft) / 2) });
    });
  }

  /** How far a piece is wholly under (0…1), by the share of its hull that displaces water. */
  private immersion(sg: HullSegment) {
    return smoothstep(0.88, 0.995, (sg.last?.volume ?? 0) / sg.enclosed);
  }

  /**
   * What holds a flooded wreck keel down as it falls. Pressure over a hull that is full of water makes a couple that is
   * none of the wreck's: the model spreads her steel evenly and leaves what can't flood (the packed holds low in her) as
   * buoyancy, so full she was top-heavy. As she fills, that couple gives way to a wreck's own: her weight low and what
   * little buoyancy she has above it, a little toward the after end so that she hangs by the nose. It is a pendulum:
   * whatever attitude she went under in, she comes round deck up.
   */
  private keelDown(sg: HullSegment, r: HydroResult, com: Vec3, under: number, swirl: number) {
    let water = 0, room = sg.ends?.capacity ?? 0;
    for (const w of sg.mass.dynamic) water += w.massKg / RHO_SEA;
    this.compartments.forEach((c, i) => { if (this.segments[this.flooding.segOf?.[i] ?? 0] === sg) room += c.capacity; });
    const k = under * smoothstep(WRECK_FLOODED[0], WRECK_FLOODED[1], water / Math.max(1, room));
    if (k <= 0) return;
    let lean = 0;
    const trim = sg.xb - sg.xa < MAIN_HALF ? null : sg.name === 'bow' ? BOW_TRIM : sg.name === 'stern' ? STERN_TRIM : null;
    if (trim) lean = Math.tan(((trim[1] + (trim[0] - trim[1]) * Math.exp(com.y / DIVE_EASES)) * Math.PI) / 180);
    const q = sg.body.rotation() as Quat, F = sg.mass.base.mass * G, I = sg.massProps.inertia, stiff = F * WRECK_BG;
    // Arm × (0, F, 0): buoyancy pushing up at the point above her weight.
    const arm = rotate(q, v3(-lean * WRECK_BG, WRECK_BG, 0)), av = sg.body.angvel(), w = rotateInv(q, v3(av.x, av.y - swirl, av.z));
    let tx = -arm.z * F, tz = arm.x * F;
    const u = rotate(q, v3(0, 1, 0)), f = rotate(q, v3(1, 0, 0));
    // The swing round deck up takes a long fall (her pieces of 1912 came round on the way down 3,800 m). Going down
    // over on her side in shallow water she has no room for it, and lies on that side (Britannic, 1916, in 120 m): the
    // roll of it comes in with depth.
    const deep = smoothstep(0, 1, (-com.y - DECK_UP_FROM) / (DECK_UP_DEPTH - DECK_UP_FROM)), fl = Math.hypot(f.x, f.z);
    if (deep < 1 && fl > 1e-3) { const roll = (tx * f.x + tz * f.z) / (fl * fl); tx -= (1 - deep) * roll * f.x; tz -= (1 - deep) * roll * f.z; }
    // (Dead on her back nothing turns her: she falls off it to one side.)
    if (u.y < -0.99) { tx += 0.05 * stiff * f.x; tz += 0.05 * stiff * f.z; }
    const damp = rotate(q, v3(-2 * WRECK_ROLL_DAMPING * Math.sqrt(stiff * I.x) * w.x, 0, -2 * WRECK_PITCH_DAMPING * Math.sqrt(stiff * I.z) * w.z));
    const t = r.torque;
    sg.body.addTorque({ x: k * (tx + damp.x - t.x), y: k * (damp.y - t.y), z: k * (tz + damp.z - t.z) }, true);
  }

  /**
   * A wreck under water, `weight` (N) heavier than what it displaces, standing on the sea floor on one end does not stay
   * there: what it stands on folds up, and it comes down.
   */
  private fallOver(sg: HullSegment, com: Vec3, weight: number) {
    if (weight <= 0) return;
    const r = sg.body.rotation() as Quat, f = rotate(r, v3(1, 0, 0)), u = rotate(r, v3(0, 1, 0));
    const ax = -u.z, az = u.x;
    const steep = Math.min(1, Math.max(0, (Math.abs(f.y) - 0.25) / 0.35)), l = Math.hypot(ax, az), L = (sg.xb - sg.xa) / 2;
    if (steep > 0 && l > 1e-3 && L > 15) {
      const low = com.y - L * Math.abs(f.y) - this.p.hullSideTop * 0.5 * Math.abs(u.y);
      // (Or on another piece of her.)
      const v = sg.body.linvel();
      // (Stalled near the surface she is still floating on end, as the stern of 1912 did: that is not standing on anything.)
      if (low < this.groundY(com.x, com.z) + 8 || (com.y < -60 && Math.hypot(v.x, v.y, v.z) < 1.5)) {
        const t = (weight * WRECK_TOPPLE * steep) / l;
        // Laid down along her length always; brought round deck up as well only on a long fall (her pieces of 1912
        // came round on the way down 3,800 m). In shallow water a ship already over on her side stays there: Britannic
        // of 1916 lies on her starboard side in 120 m, her bow struck on the bottom (righted, she broke in two).
        let tx = ax * t, tz = az * t;
        if (com.y > -DECK_UP_DEPTH) {
          const px = -f.z, pz = f.x, pl = Math.hypot(px, pz);
          if (pl > 1e-3) { const d = (tx * px + tz * pz) / (pl * pl); tx = d * px; tz = d * pz; }
        }
        sg.body.addTorque({ x: tx, y: 0, z: tz }, true);
      }
    }
  }

  /**
   * The stern on its way down. Blunt, torn open at one end, with its rudder and screws at the other, it does not fall
   * cleanly as the bow does: the water spills off it unevenly and turns it, so it spins slowly as it goes and its glide
   * winds round into a corkscrew. Air still trapped in it bursts out through its decks and sides, and the rush of water
   * tears at its upper works: it reaches the bottom far more broken than the bow (as the stern of 1912 did).
   */
  private corkscrew(sg: HullSegment, under: number, dt: number, simTime: number): number {
    if (sg.xb - sg.xa < MAIN_HALF) return 0;
    if (this.aground.has(sg)) {
      const spin = this.screw.get(sg);
      if (spin) spin.rate = 0;
      return 0;
    }
    const v = sg.body.linvel(), fall = Math.max(0, Math.min(1, (-v.y - 1.5) / 4));
    let k = this.screw.get(sg);
    if (!k) { k = { sign: this.spinSense(sg), next: simTime + 4, torn: 0, rate: 0, rand: rng(1912) }; this.screw.set(sg, k); }
    // The water turns it in step with its fall, gathering slowly. (It was a torque about the vertical sized for one axis,
    // which on a tilted stern went mostly into roll, where she has a thirtieth of the inertia: it threw her on her back.)
    k.rate += (k.sign * STERN_SPIN * fall * under * Math.max(0, -v.y) - k.rate) * Math.min(1, dt / STERN_SPIN_TIME);
    // Torn apart as it goes: deck pressed in from above, sides burst outward, here and there along it.
    if (fall > 0.3 && simTime >= k.next && k.torn < STERN_TEARS) {
      k.next = simTime + 3 + 5 * k.rand();
      k.torn++;
      const x = sg.xa + 8 + (sg.xb - sg.xa - 16) * k.rand(), top = this.hull.top(Math.max(0, x)), side = k.rand() < 0.5 ? -1 : 1;
      if (k.rand() < 0.5) this.damage.crush({ x, y: top, z: side * 3 * k.rand(), dx: 0, dy: -1, dz: 0, depth: 1.5 + 2 * k.rand(), radius: 5 + 4 * k.rand(), xa: sg.xa, xb: sg.xb });
      else {
        const y = top - 2 - 6 * k.rand(), half = this.hull.halfBreadth(Math.max(0, x), y);
        this.damage.crush({ x, y, z: side * (half - 6), dx: 0, dy: 0, dz: side, depth: 1 + 1.5 * k.rand(), radius: 4 + 3 * k.rand(), xa: sg.xa, xb: sg.xb });
      }
    }
    return k.rate;
  }
  /**
   * Which way round she winds: the way she was already swinging as she went under, else by her list (her low side leads),
   * else (dead upright and still, when either would do) clockwise seen from above.
   */
  private spinSense(sg: HullSegment): number {
    const w = sg.body.angvel().y, list = rotate(sg.body.rotation() as Quat, v3(0, 0, 1)).y;
    if (Math.abs(w) > 0.002) return Math.sign(w);
    if (Math.abs(list) > 0.005) return Math.sign(list);
    return -1;
  }
  private screw = new Map<HullSegment, { sign: number; next: number; torn: number; rate: number; rand: () => number }>();

  /** One physics step's worth of fluid work: flooding, mass update, loads. Call before world.step(). */
  preStep(dt: number, field: PressureField, simTime: number) {
    this.tick++;
    {
      const want = -this.seabedDepth;
      if (want < this.seabedY) this.seabedY = want;
      else if (want > this.seabedY && this.segments.every((sg) => this.worldCom(sg).y > want + 15)) {
        // (Not up through a wreck lying where the new hills would be.)
        const next = this.ground.flat ? null : new Terrain(this.terrain, -want), o = this.ground.origin;
        if (!next || this.segments.every((sg) => { const c = this.worldCom(sg); return c.y > next.height(c.x + o.x, c.z + o.z) + 15; })) this.seabedY = want;
      }
      this.layBed();
    }
    this.obstacles.step(dt, simTime);
    const poses = this.segments.map((sg) => this.poseOf(sg));
    if (this.flooding.damageTime !== null && this.tick % 10 === 0) this.stoveIn(simTime);
    this.wash.step(this, field, dt);
    // (The wounds of 1912 and 1916 were fitted to what happened with them running: those are not pumped again.)
    this.flooding.pumps = this.flooding.damageTime !== null && !this.broken && this.beachedAt === null
      && this.steamAvailable() >= 0.02 && !this.flooding.openings.some((o) => o.calibrated) ? PUMPS : 0;
    this.flooding.step(dt, poses[0], field, simTime, poses);
    this.sound(poses[0], simTime);
    for (const sg of this.segments) {
      if (!sg.ends) continue;
      // Open-ended: it fills as fast as it is under, and drains when lifted clear.
      const under = Math.max(0, Math.min(1, (sg.last?.volume ?? 0) / sg.ends.capacity));
      sg.ends.volume += (sg.ends.capacity * under - sg.ends.volume) * Math.min(1, dt / OPEN_END_FILL);
    }
    this.distributeWeights();
    // Right under, a piece drags the water round it along: added mass, about half its displaced water (a long hull's is
    // about all of it broadside and a few per cent end on). It goes with her: heavy, ponderous, never floaty.
    for (const sg of this.segments) {
      const s = (sg.last?.volume ?? 0) / sg.dyn.p.designVolume, deep = Math.max(0, Math.min(1, (s - 1) / 0.5));
      sg.mass.added = ADDED_MASS * RHO_SEA * (sg.last?.volume ?? 0) * deep;
    }
    this.applyMassProps();

    const whole = this.segments.length === 1;
    for (const sg of this.segments) {
      const pose = this.poseOf(sg);
      const com = this.worldCom(sg);
      const r = (sg.last = sg.solver.compute(pose, field, com, whole ? this.bins : undefined));
      const mp = sg.massProps, under = this.immersion(sg);
      const swirl = sg.name === 'stern' && com.y < -20 ? this.corkscrew(sg, under, dt, simTime) : 0;
      // Keep full resistance during the hinge and initial tumble, while
      // the torn end is still obstructed by the other part of the hull.
      const freeFall = sg.name === 'bow' && this.breaks.every(b => b.freed)
        ? smoothstep(this.p.lengthBP, 2 * this.p.lengthBP, -com.y) : 0;
      const d = sg.dyn.compute(sg.body.linvel(), sg.body.angvel(), pose.rot, mp.com, mp.mass, mp.inertia, r.volume / sg.dyn.p.designVolume, dt, under, swirl, freeFall);
      sg.body.resetForces(false);
      sg.body.resetTorques(false);
      // (The added mass weighs nothing: hold it up.)
      sg.body.addForce({ x: r.force.x + d.force.x, y: r.force.y + d.force.y + sg.mass.added * G, z: r.force.z + d.force.z }, true);
      sg.body.addTorque({ x: r.torque.x + d.torque.x, y: r.torque.y + d.torque.y, z: r.torque.z + d.torque.z }, true);
      if (under > 0) this.keelDown(sg, r, com, under, swirl);
      if (com.y < -12) this.fallOver(sg, com, mp.mass * G - r.force.y);
    }

    // Longitudinal strength: shear, bending and stress along the hull; failure forms a hinge.
    if (this.tick % 30 === 0 || this.strengthDirty) { this.strengthDirty = false; this.updateStrengthFromDamage(); }
    // (Planted ashore she is borne all along by what she lies in: it bends her no further.)
    if (whole && !this.held.size) {
      const up = rotate(poses[0].rot, v3(0, 1, 0));
      // Ropes bend her like any other load (the inertia relief is in the girder's own balance).
      const rot0 = poses[0].rot;
      const ext = this.pulls.filter((p) => p.F).map((p) => ({ x: p.local.x, fy: rotateInv(rot0, p.F!).y }));
      this.girder.update(G * up.y, this.items, this.compartments, this.flooding.state, ext, dt);
    }
    // Cut (almost) right through by the tools, anywhere, whole or already in pieces: nothing holds
    // her together there any more.
    if (this.breakable && this.segments.length < MAX_PIECES) {
      const g = this.girder;
      let ks = -1, xs = 0;
      // One damaged stretch parts once: a run of severed stations that already holds a fracture (a
      // crater many stations wide) does not part again a few metres along.
      const parted = (k: number) => {
        let a = k, b = k;
        while (a > 0 && (this.toolSev[a - 1] ?? 0) >= SEVER_BREAK) a--;
        while (b < g.n && (this.toolSev[b + 1] ?? 0) >= SEVER_BREAK) b++;
        const xa = g.p.x0 + (a - 1) * g.dx, xb = g.p.x0 + (b + 1) * g.dx;
        return this.breaks.some((hb) => hb.x >= xa && hb.x <= xb);
      };
      for (let k = 0; k <= g.n; k++) {
        const sv = this.toolSev[k] ?? 0;
        if (!(sv >= SEVER_BREAK) || (ks >= 0 && sv <= this.toolSev[ks]) || parted(k)) continue;
        // Where the blade went, not the nearest station (a cut already parted is not parted again).
        const x = this.cutCentre(g.p.x0 + k * g.dx), sg = this.segmentAt(x);
        if (x - sg.xa >= MIN_PIECE && sg.xb - x >= MIN_PIECE) { ks = k; xs = x; }
      }
      if (ks >= 0) this.breakHull(simTime, xs, whole ? g.moment[ks] >= 0 : true, this.toolSev[ks]);
    }
    if (whole && !this.broken && !this.held.size) {
      // Overload bends the hull for good, then a crack starts where the load peaks and runs through
      // the section, tearing plating (and letting the sea in) as it goes; it decides where she breaks.
      this.girder.yieldStep(dt);
      if (this.girder.fatigueChanged) { this.girder.fatigueChanged = false; if (this.tick % 5 === 0) this.strengthDirty = true; }
      if (this.breakable) this.growCrack(dt, simTime);
      // She parts once the crack has run through the deck and the upper side (the bottom still holds,
      // as a hinge), or under a gross overload that no crack has had time to start.
      if (this.breakable && ((this.crack && this.crack.depth >= CRACK_BREAK * (this.hull.top(this.crack.x) - this.hull.bottom(this.crack.x)))
        || this.girder.sustainedUtilisation >= GROSS_OVERLOAD)) this.breakHull(simTime);
    } else {
      this.stepHinge(dt, simTime);
    }

    this.anchor.step(this, dt); this.starboardAnchor.step(this, dt);

    // Windage on hull, superstructure and funnels (relative wind; also gives air drag under way).
    // After the break each piece catches the wind on its own share of the length.
    {
      const wd = (this.wind.fromDeg * Math.PI) / 180;
      const q = 0.5 * 1.225;
      const total = this.p.lengthBP + this.hull.counterLength;
      for (const sg of this.segments) {
        const b = sg.body, pos = b.translation(), rot = b.rotation() as Quat;
        const lvW = b.linvel();
        const rel = rotateInv(rot, v3(-Math.cos(wd) * this.wind.speed - lvW.x, 0, -Math.sin(wd) * this.wind.speed - lvW.z));
        // (No wind under water.)
        const dry = 1 - this.immersion(sg);
        if (dry <= 0) continue;
        const share = whole ? 1 : Math.max(0, Math.min(1, (sg.xb - sg.xa) / total));
        const latArea = 5000 * share, frontArea = 600;
        const fwx = q * 0.8 * frontArea * rel.x * Math.abs(rel.x);
        const fwz = q * 1.0 * latArea * rel.z * Math.abs(rel.z);
        const Fw = rotate(rot, v3(fwx * dry, 0, fwz * dry));
        const Pw = rotate(rot, v3(whole ? this.p.lengthBP * 0.47 : (sg.xa + sg.xb) / 2, 20, 0));
        b.addForceAtPoint(Fw, { x: Pw.x + pos.x, y: Pw.y + pos.y, z: Pw.z + pos.z }, true);
      }
    }

    // Pull tool: soft rope (reaches the winch limit at 20 m of stretch), damped along the rope.
    // Work out every rope's pull first; the hull (as a whole) may be wrenched apart by it before any
    // grip tears out of the plating, as pliers would.
    const hauls: { pl: Pull; F: Vec3; wp: Vec3 }[] = [];
    for (const pl of this.pulls) {
      const sg = this.segmentAt(pl.local.x), b = sg.body;
      const sp = b.translation(), sr = b.rotation() as Quat;
      const P = rotate(sr, pl.local);
      const wp = v3(P.x + sp.x, P.y + sp.y, P.z + sp.z);
      const lvP = b.linvel(), avP = b.angvel();
      const Pc = rotate(sr, sg.massProps.com), rx = P.x - Pc.x, ry = P.y - Pc.y, rz = P.z - Pc.z;
      const vp = v3(lvP.x + avP.y * rz - avP.z * ry, lvP.y + avP.z * rx - avP.x * rz, lvP.z + avP.x * ry - avP.y * rx);
      const k = pl.maxForce / 20;
      const c = 2 * Math.sqrt(k * sg.massProps.mass) * 0.3;
      let F = v3(k * (pl.target.x - wp.x) - c * vp.x, k * (pl.target.y - wp.y) - c * vp.y, k * (pl.target.z - wp.z) - c * vp.z);
      let mag = Math.hypot(F.x, F.y, F.z);
      // The winch takes up load over ≈ 2 s (no instant jerk to full force), and lets go as fast.
      const lim = Math.min(pl.maxForce, pl.force + (pl.maxForce * dt) / WINCH_RAMP);
      if (mag > lim) { const f = lim / mag; F = v3(F.x * f, F.y * f, F.z * f); mag = lim; }
      // A winch reels in only so fast, and a light piece answers a big one within the step: never pull
      // it past the line speed, nor past where the rope is hauled to.
      if (mag > 1) {
        const ux = F.x / mag, uy = F.y / mag, uz = F.z / mag;
        const ax = ry * uz - rz * uy, ay = rz * ux - rx * uz, az = rx * uy - ry * ux;     // r × u
        const al = rotateInv(sr, v3(ax, ay, az)), I = sg.massProps.inertia;
        const mEff = 1 / (1 / sg.massProps.mass + (al.x * al.x) / I.x + (al.y * al.y) / I.y + (al.z * al.z) / I.z);
        const along = vp.x * ux + vp.y * uy + vp.z * uz;
        const gap = Math.max(0, (pl.target.x - wp.x) * ux + (pl.target.y - wp.y) * uy + (pl.target.z - wp.z) * uz);
        const most = (mEff * Math.max(0, Math.min(WINCH_SPEED, (0.5 * gap) / dt) - along)) / dt + sg.massProps.mass * G;
        if (mag > most) { const f = most / mag; F = v3(F.x * f, F.y * f, F.z * f); mag = most; }
      }
      pl.force = mag;
      pl.F = F;
      hauls.push({ pl, F, wp });
    }
    const ripped = hauls.length > 0 && this.breakable && this.segments.length < MAX_PIECES && this.pullRip(simTime);
    for (const { pl, F, wp } of hauls) {
      const cap = this.damage.pullCapacity(pl.local);
      if (!ripped && !pl.clamp && pl.force > cap) {
        // The grip tears out a piece of shell the size of what it was holding (more for a bigger winch).
        this.damage.tear(pl.local, Math.min(12, 3 * pl.force / cap), simTime);
        this.pulls = this.pulls.filter((q) => q !== pl);
        this.onPullTear?.(pl, wp);
        continue;
      }
      this.segmentAt(pl.local.x).body.addForceAtPoint(F, wp, true);
    }

    // Engines, propellers and rudder (on the stern piece). Screws lose grip as the stern lifts clear.
    const pr = this.propulsion;
    this.updateSteam(dt);
    pr.steamAvailable = this.boilerPressure;
    // Each funnel's fires: out as the water reaches its furnaces (over half a minute, as the stokers draw them).
    const fires = this.funnelFires();
    for (let i = 0; i < 3; i++) pr.fires[i] += (fires[i] - pr.fires[i]) * Math.min(1, dt / 30);
    pr.step(dt, simTime);
    // The shafts run from the engine room aft to the screws: cut her between them and nothing turns them.
    if (this.segmentAt(0) === this.segmentAt(this.plant.engineX)) {
      const sg = this.segmentAt(0), b = sg.body;
      const sr = b.rotation() as Quat, sp = b.translation();
      const lv = rotateInv(sr, b.linvel()), av = rotateInv(sr, b.angvel());
      const sternImmersion = Math.max(0, Math.min(1, (-(rotate(sr, v3(0, 6, 0)).y + sp.y)) / 6 + 0.5));
      // Each screw draws air and races as it nears the surface.
      const covered = (p: { x: number; y: number; z: number; diameter: number }) => surfaceLoss(-(rotate(sr, v3(p.x, p.y, p.z)).y + sp.y), p.diameter / 2);
      const P3 = pr.screws;
      const loads = pr.loads(lv.x, lv.z, av.y, sg.massProps.com.x, sternImmersion, { port: covered(P3.port), starboard: covered(P3.starboard), centre: covered(P3.centre) });
      for (const L of loads.forces) {
        const F = rotate(sr, v3(L.fx, L.fy, L.fz));
        const P = rotate(sr, v3(L.px, L.py, L.pz));
        b.addForceAtPoint(F, { x: P.x + sp.x, y: P.y + sp.y, z: P.z + sp.z }, true);
      }
      this.screwStrikes(sr, sp, simTime);
    }

    // Foundered: the highest point of every piece has gone under.
    if (this.founderedAt === null && this.flooding.damageTime !== null) {
      let highest = -Infinity;
      for (const sg of this.segments) {
        const r = sg.body.rotation() as Quat, t = sg.body.translation();
        // Keel and bilges too: a capsized hull floats bottom up.
        for (const x of [sg.xa, (sg.xa + sg.xb) / 2, sg.xb]) {
          const xc = Math.max(-this.hull.counterLength, Math.min(this.p.lengthBP, x)), top = this.hull.top(xc), mid = (top + this.hull.bottom(xc)) / 2;
          const hb = this.hull.halfBreadth(xc, mid);
          for (const [y, z] of [[top, 0], [this.hull.bottom(xc), 0], [mid, hb], [mid, -hb]]) highest = Math.max(highest, rotate(r, v3(x, y, z)).y + t.y);
        }
      }
      // Must stay under (a stern dragged under by the bow can bob back up when it tears free).
      if (highest < -2) {
        this.underSince ??= simTime;
        if (simTime - this.underSince >= 20) this.founderedAt = this.underSince;
      } else this.underSince = null;
    }

    // Each piece's motion going into the step (how fast it is driven into the seabed, if at all).
    for (const sg of this.segments) {
      const l = sg.body.linvel(), a = sg.body.angvel();
      let m = this.preStepVel.get(sg);
      if (!m) this.preStepVel.set(sg, (m = { lin: v3(), ang: v3() }));
      m.lin.x = l.x; m.lin.y = l.y; m.lin.z = l.z; m.ang.x = a.x; m.ang.y = a.y; m.ang.z = a.z;
    }
    this.groundDrag = null;
    this.aground.clear();
    this.contact ??= new GroundContact(this.hull, this.ground, this.p.lengthBP, this.damage.field,
      (x) => (x > 40 && x < 205 ? Math.max(this.profile.topY(x), UPPER_TOP) : 0), (c) => this.damage.crush(c));
    for (const sg of this.segments) {
      if (this.held.has(sg.body.handle)) {
        sg.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        sg.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        continue;
      }
      const t = this.contact.solve(sg, dt);
      if (t) this.aground.set(sg, t);
    }
    if (this.aground.size || this.hung.size || this.held.size || this.ground.terrain.s.land !== 'off') this.settleAshore(dt, simTime);
    if (this.bowStrike1916) this.bendBowOnBottom();
    else for (const [sg, t] of this.aground) this.bendLoadedEnd(sg, t, dt);
  }

  /**
   * After world.step(this.events): seabed strikes. The impulse of the contact this step gives the energy
   * the hull absorbs (J²/2m, all of the normal motion stopped by plating and frames), shared between
   * the contact points as blows to the shell — dents, sprung seams and tears as for any other impact.
   */
  postStep(dt: number, simTime: number) {
    this.lastDt = dt;
    this.pressing = 0;
    this.events.drainContactForceEvents((e) => {
      const h1 = e.collider1(), h2 = e.collider2();
      if (h1 !== this.seabed.handle && h2 !== this.seabed.handle) { this.piecesPress(h1, h2, e.totalForceMagnitude()); return; }
      const sg = this.segments.find((g) => g.collider.handle === h1 || g.collider.handle === h2);
      if (!sg) return;
      const pts: Vec3[] = [];
      this.world.contactPair(this.seabed, sg.collider, (m) => {
        for (let i = 0; i < m.numSolverContacts(); i++) {
          const p = m.solverContactPoint(i);
          if (p) pts.push(v3(p.x, p.y, p.z));
        }
      });
      if (pts.length) this.struckGround(sg, pts, e.totalForceMagnitude() * dt, v3(0, 1, 0), simTime);
    });
    for (const [sg, t] of this.aground) {
      this.pressing = t.J / dt;
      // (Rough ground touches her in many places at once: a dozen of them tell.)
      const k = Math.max(1, t.pts.length / 12), pts = t.pts.filter((_, i) => Math.floor(i / k) !== Math.floor((i - 1) / k));
      if (t.J / dt > 1e6) { const pre = this.preStepVel.get(sg); if (pre) this.runAground(sg, pts, t.up, pre.lin, dt, simTime); this.struckGround(sg, pts, t.J, t.up, simTime, t); }
    }
    this.collectSeabedSupport(dt);
    for (const [sg, t] of this.aground) this.sag(sg, t, simTime);
    this.refitColliders(simTime);
  }
  private pieceOf(h: number) {
    for (const sg of this.segments) if (sg.collider.handle === h || sg.upper?.handle === h) return sg;
    return null;
  }
  /** Crushing owed to the drawing where pieces of her press on one another (per piece). */
  private pressed = new WeakMap<HullSegment, { x: number; y: number; z: number; dx: number; dy: number; dz: number; depth: number }>();
  /**
   * Two pieces of her pressing on each other harder than torn ends and plating bear (one come down on the other, or rolled
   * against it): both crumple where they meet, the more the harder, and fold up stiffer as they go. With their colliders
   * fitted to what is left, they settle into one another rather than stand on each other like blocks.
   */
  private piecesPress(h1: number, h2: number, F: number) {
    if (F < PIECE_CRUSH * 0.1) return;
    const A = this.pieceOf(h1), B = this.pieceOf(h2);
    if (!A || !B || A === B) return;
    const c1 = this.world.getCollider(h1), c2 = this.world.getCollider(h2);
    const at = v3(), n = v3();
    let k = 0;
    this.world.contactPair(c1, c2, (m, flipped) => {
      const c = m.numSolverContacts();
      if (!c) return;
      const q = m.normal(), s = flipped ? -1 : 1;
      n.x += q.x * s * c; n.y += q.y * s * c; n.z += q.z * s * c;
      for (let i = 0; i < c; i++) { const p = m.solverContactPoint(i); if (p) { at.x += p.x; at.y += p.y; at.z += p.z; k++; } }
    });
    const nl = Math.hypot(n.x, n.y, n.z);
    if (!k || nl < 1e-6) return;
    at.x /= k; at.y /= k; at.z /= k;
    // (n points from A to B: A is pushed in along -n, B along +n.)
    for (const [sg, s] of [[A, -1], [B, 1]] as [HullSegment, number][]) {
      const pos = sg.body.translation(), rot = sg.body.rotation() as Quat;
      const l = rotateInv(rot, v3(at.x - pos.x, at.y - pos.y, at.z - pos.z)), dir = rotateInv(rot, v3((s * n.x) / nl, (s * n.y) / nl, (s * n.z) / nl));
      // Crushed so far there: the field where the steel now at l was built (found by stepping back along it).
      const fl = this.damage.field, done = fl.at(l, v3());
      for (let i = 0; i < 2; i++) fl.at(v3(l.x - done.x, l.y - done.y, l.z - done.z), done);
      // Deckhouses under a falling section give way before the hull shell.
      const below = s * n.y / nl < -0.5;
      const upper = sg.upper?.handle === (sg === A ? h1 : h2);
      const capacity = below && upper ? PIECE_CRUSH * 0.1 : PIECE_CRUSH;
      const c = Math.hypot(done.x, done.y, done.z), Fc = capacity * (1 + PIECE_CRUSH_FOLDED * c);
      // (Folded up solid past a few metres: what is left is the hull itself, which does not give way to another piece of her.)
      if (F <= Fc || c > PIECE_CRUSH_MOST) continue;
      // At 60× the solver takes much longer steps. A sustained stack must
      // compress at the same rate per second. A short blow still dents both.
      const rate = (below ? 1.5 : 1) * Math.max(0, F / Fc - 1);
      const by = Math.min(PIECE_CRUSH_MOST - c, PIECE_CRUSH_STEP * Math.max(1, this.lastDt * 10), rate * this.lastDt);
      let o = this.pressed.get(sg);
      if (!o) this.pressed.set(sg, (o = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0, depth: 0 }));
      Object.assign(o, { x: l.x, y: l.y, z: l.z, dx: dir.x, dy: dir.y, dz: dir.z });
      o.depth += by;
      if (o.depth >= 0.25) { this.damage.crush({ ...o, radius: 6, xa: sg.xa, xb: sg.xb }); o.depth = 0; }
    }
  }

  private endLoad = new WeakMap<HullSegment, number>();
  /** A steeply trimmed hull can be supported at one end while the other is
   * still out of the water. Accumulate bearing load, not solver iterations.
   * This is local buckling. The girder still decides whether she separates. */
  private bendLoadedEnd(sg: HullSegment, t: Touch, dt: number) {
    const len = sg.xb - sg.xa;
    if (len < MAIN_HALF || !t.x.length || !this.breakable || dt <= 0) return;
    const r = sg.body.rotation() as Quat, rise = rotate(r, v3(1, 0, 0)).y;
    if (Math.abs(rise) < 0.14) return;
    const sign = rise < 0 ? 1 : -1, tip = sign > 0 ? sg.xb : sg.xa;
    const far = tip - sign * len;
    if (sg.body.translation().y + rotate(r, v3(far, this.hull.top(Math.max(0, far)), 0)).y < 0) return;
    let load = 0;
    for (let i = 0; i < t.x.length; i++) if (Math.abs(t.x[i] - tip) < Math.min(38, len * 0.25)) load += t.f[i];
    const ratio = load / (sg.massProps.mass * G);
    if (ratio < 0.06) return;
    const before = this.endLoad.get(sg) ?? 0;
    if (before >= 2) return;
    const after = Math.min(2, before + dt * Math.min(0.85, (ratio - 0.06) * 2.5) * Math.abs(rise));
    this.endLoad.set(sg, after);
    const steps = Math.floor(after * 4) - Math.floor(before * 4);
    if (!steps) return;
    const x = tip - sign * Math.min(18, len * 0.16), top = this.hull.top(x);
    const dir = rotateInv(r, v3(0, 1, 0));
    this.damage.crush({ x, y: this.hull.bottom(x) + 2, z: 0, dx: dir.x, dy: dir.y, dz: dir.z,
      depth: steps / 4, radius: 16, bend: true, xa: sg.xa, xb: sg.xb });
    if (before < 1 && after >= 1) for (const side of [-1, 1]) this.damage.markSeam(x - 4, x + 4, top - 3, side);
  }

  private sagged = new WeakMap<HullSegment, number>();
  /** A piece come to rest on the sea floor settles onto it along the whole of her (see SAG_GAP). */
  private sag(sg: HullSegment, on: Touch, simTime: number) {
    const last = this.sagged.get(sg) ?? -Infinity;
    if (simTime >= last && simTime < last + SAG_EVERY) return;
    this.sagged.set(sg, simTime);
    const b = sg.body, v = b.linvel(), w = b.angvel(), len = sg.xb - sg.xa;
    if (len < MAIN_HALF || !on.pts.length || Math.hypot(v.x, v.y, v.z) > 1.2 || Math.hypot(w.x, w.y, w.z) > 0.03) return;
    if (this.worldCom(sg).y > -2 * this.p.hullSideTop) return;   // (a ship run ashore is held up by her own strength and the sea)
    const r = b.rotation() as Quat, p = b.translation(), down = rotateInv(r, v3(0, -1, 0));
    if (down.y > -0.7) return;                                  // (not on her side)
    const f = this.damage.field, L = this.p.lengthBP, d = v3(), q = v3();
    let most = 0, at = 0, y = 0;
    for (let i = 0; i < SAG_STATIONS; i++) {
      const x = Math.min(L - 8, Math.max(0, sg.xa + (len * (i + 0.5)) / SAG_STATIONS));   // (the cut-up forefoot is meant to stand clear)
      q.x = x; q.y = this.hull.bottom(x); q.z = 0;
      f.at(q, d);
      const o = rotate(r, v3(x + d.x, q.y + d.y, d.z)), over = o.y + p.y - this.groundY(o.x + p.x, o.z + p.z);
      if (over > most && Math.hypot(d.x, d.y, d.z) < SAG_MOST) { most = over; at = x; y = q.y; }
    }
    if (most > SAG_GAP) this.damage.crush({ x: at, y, z: 0, dx: down.x, dy: down.y, dz: down.z, depth: Math.min(SAG_STEP, most / 2), radius: 22, bend: true, xa: sg.xa, xb: sg.xb });
  }

  /** Work out, a little each step, whether she will float. */
  private sound(pose: { pos: Vec3; rot: Quat }, simTime: number) {
    const fl = this.flooding, since = fl.damageTime;
    if (since === null) { this.verdict = this.sounding = null; this.sounded.holes = -1; return; }
    if (this.foundered() || this.broken) {
      this.sounding = null;
      this.verdict = this.beachedAt === null ? (this.verdict?.floats === false ? this.verdict : { floats: false, secs: 0, at: simTime }) : null;
      return;
    }
    if (this.beachedAt !== null || simTime - since < SOUND_AFTER) return;
    let holes = 0;
    for (const o of fl.openings) if (o.kind === 'breach') holes++;
    const set = this.flooding.pumpPick?.join() ?? 'auto', reset = set !== this.soundedPumps;
    const fresh = holes !== this.sounded.holes || reset;
    // (Pumps put elsewhere: the sum begun is not hers any more.)
    if (reset) { this.sounding = null; this.soundedPumps = set; }
    // (A new hole: the last answer is no longer one.)
    if (fresh && this.verdict?.floats) this.verdict = null;
    if (!this.sounding && (fresh || simTime - this.sounded.at >= SOUND_AGAIN || simTime < this.sounded.at)) {
      this.sounded = { holes, at: simTime };
      const sg = this.main;
      this.sounding = new Prognosis({ flooding: fl, solver: sg.solver, base: sg.mass.base, items: this.items, length: this.p.lengthBP, beam: this.p.beam,
        top: (x) => this.hull.top(x), pos: v3(pose.pos.x, pose.pos.y, pose.pos.z), rot: pose.rot }, simTime);
    }
    const v = this.sounding?.advance(SOUND_STEPS);
    if (v) { this.verdict = v; this.sounding = null; }
  }
  private foundered() { return this.founderedAt !== null; }
  /** The sum run on from now, for skipping ahead (see jumpAhead). */
  lookAhead(simTime: number): Prognosis {
    const sg = this.main, t = sg.body.translation();
    return new Prognosis({ flooding: this.flooding, solver: sg.solver, base: sg.mass.base, items: this.items, length: this.p.lengthBP, beam: this.p.beam,
      top: (x) => this.hull.top(x), pos: v3(t.x, t.y, t.z), rot: sg.body.rotation() as Quat }, simTime);
  }
  /**
   * The time between skipped: she is as the sum has her then, where she was and heading as she was, stopped. (A
   * command. The clock does not jump: what happened is that much longer ago instead.)
   */
  jumpAhead(a: Ahead) {
    this.release();
    const fl = this.flooding, b = this.main.body, r = b.rotation() as Quat, f = rotate(r, v3(1, 0, 0)), h = -Math.atan2(f.z, f.x) / 2;
    fl.state.forEach((c, i) => { c.volume = a.water[i]; c.netRate = 0; });
    if (fl.damageTime !== null) fl.damageTime -= a.secs;
    if (this.obstacles.struck1912 !== null) this.obstacles.struck1912 -= a.secs;
    if (this.verdict) this.verdict = { ...this.verdict, at: this.verdict.at - a.secs };
    this.sounding = null;
    this.sounded = { holes: -1, at: -Infinity };
    const cz = Math.cos(a.trim / 2), sz = Math.sin(a.trim / 2), cx = Math.cos(a.heel / 2), sx = Math.sin(a.heel / 2);
    b.setRotation(mulQ({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) }, { x: cz * sx, y: sz * sx, z: sz * cx, w: cz * cx }), true);
    const t = b.translation();
    b.setTranslation({ x: t.x, y: a.y, z: t.z }, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Bodies planted ashore. */
  private held = new Set<number>();
  /** Afloat, but hung up on a piece planted ashore: she may settle, pitch and roll, not travel. */
  private hung = new Set<number>();
  private lain = new WeakMap<HullSegment, { still: number; lain: number }>();
  private release(sg?: HullSegment) {
    for (const s of sg ? [sg] : this.segments) {
      this.lain.delete(s);
      const was = this.held.delete(s.body.handle);
      if (!this.hung.delete(s.body.handle) && !was) continue;
      // (Axis by axis, as they were locked: a body hung on the bed has only sideways travel and yaw locked, and "unlock all" lets
      // go of a lock on all axes and nothing else, so she was left unable to answer any force sideways. Moving still, she then
      // carried on at her last speed for ever, whatever the water did to her, and the next ship put in her place did the same.)
      s.body.setEnabledTranslations(true, true, true, true);
      s.body.setEnabledRotations(true, true, true, true);
    }
  }
  // A stern resting on a grounded bow may never touch the soil itself.
  private supportedByWreck(sg: HullSegment): boolean {
    for (const base of this.segments) {
      if (base === sg || !this.aground.has(base) || !this.hung.has(base.body.handle)) continue;
      if (base.body.worldCom().y >= sg.body.worldCom().y) continue;
      let bearing = false;
      for (const a of [sg.collider, sg.upper]) for (const b of [base.collider, base.upper]) {
        if (a && b) this.world.contactPair(a, b, m => {
          if (m.numSolverContacts() && Math.abs(m.normal().y) > 0.35) bearing = true;
        });
        if (bearing) return true;
      }
    }
    return false;
  }
  private hangsOn(sg: HullSegment): boolean {
    for (const hb of this.breaks) {
      if (Math.abs(hb.x - sg.xa) > 0.01 && Math.abs(hb.x - sg.xb) > 0.01) continue;
      const other = this.segmentAt(Math.abs(hb.x - sg.xa) < 0.01 ? hb.x - 0.02 : hb.x + 0.02);
      if (other === sg || !this.held.has(other.body.handle)) continue;
      const end = (s: HullSegment) => { const p = rotate(s.body.rotation() as Quat, v3(hb.x, 8, 0)), t = s.body.translation(); return v3(p.x + t.x, p.y + t.y, p.z + t.z); };
      const a = end(sg), b = end(other);
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < HUNG_GAP) return true;
    }
    return false;
  }
  /**
   * Run up on a shore and come to rest, she is a wreck and stays where she lies. (Left to the solver she never quite
   * rested: its impulses go in at the start of a step and the loads through it, and at 60× time, in quarter-second
   * steps, the difference walked a broken ship a hundred metres over the land.)
   */
  private settleAshore(dt: number, simTime: number) {
    for (const sg of this.segments) {
      if (this.pulls.some((p) => this.segmentAt(p.local.x) === sg)) { this.release(sg); continue; }
      if (this.held.has(sg.body.handle)) continue;
      if (this.beachedAt !== null && !this.hung.has(sg.body.handle) && this.hangsOn(sg)) {
        const v = this.preStepVel.get(sg)!.lin;
        if (Math.hypot(v.x, v.y, v.z) < BEACH_STILL) {
          const b = sg.body, l = b.linvel(), w = b.angvel();
          b.setEnabledTranslations(false, true, false, true);
          b.setEnabledRotations(true, false, true, true);
          b.setLinvel({ x: 0, y: l.y, z: 0 }, true);
          b.setAngvel({ x: w.x, y: 0, z: w.z }, true);
          this.hung.add(b.handle);
        }
      }
      if (this.hung.has(sg.body.handle)) {
        // (Locked that way, what was left of its speed would still carry it.)
        const b = sg.body, l = b.linvel(), w = b.angvel();
        b.setLinvel({ x: 0, y: l.y, z: 0 }, true);
        b.setAngvel({ x: w.x, y: 0, z: w.z }, true);
      }
      const t = this.aground.get(sg);
      let k = this.lain.get(sg);
      // (Rocking, she is off it for a step now and then: that is not having left it.)
      // (Sunk is not beached, however near the land: foundered, or this piece of her all under with none of her yet ashore.)
      const sunk = this.beachedAt === null && (this.founderedAt !== null || this.underSince !== null || this.immersion(sg) > BEACH_DRY);
      // A buried keel resists sliding and yaw. Keep heave, roll and pitch
      // free so the bed still carries the girder and a tilted wreck can topple.
      if (sunk) {
        const b = sg.body, { lin, ang } = this.preStepVel.get(sg)!;
        const stacked = !t && this.hung.size > 0 && this.supportedByWreck(sg);
        if (!t && !stacked) {
          if (k && (k.still -= dt) <= 0) this.release(sg);
          continue;
        }
        if (this.hung.has(b.handle) && k) {
          k.still = 2;
          // Even with yaw locked, alternating pitch and roll can walk the
          // heading around at coarse timesteps. Bed down once both settle.
          if (k.lain < 12) {
            k.lain = Math.hypot(ang.x, ang.z) < 0.012 && Math.abs(lin.y) < 0.5 ? k.lain + dt : 0;
            if (k.lain >= 12) b.lockRotations(true, true);
          }
          if (k.lain >= 12) b.setAngvel({ x: 0, y: 0, z: 0 }, true);
          continue;
        }
        if (!k) this.lain.set(sg, (k = { still: 0, lain: 0 }));
        const slide = Math.hypot(lin.x, lin.z) + Math.abs(ang.y) * (sg.xb - sg.xa) / 2;
        const supported = (stacked || (t && t.J > 0)) && Math.abs(lin.y) < 1;
        k.lain = supported ? k.lain + dt : Math.max(0, k.lain - dt);
        k.still = supported && slide < Math.min(1, 0.25 + k.lain / 90)
          ? k.still + dt : Math.max(0, k.still - dt);
        if (k.still >= 8) {
          b.setEnabledTranslations(false, true, false, true);
          b.setEnabledRotations(true, false, true, true);
          this.hung.add(b.handle);
          k.lain = 0;
          k.still = 2;
        }
        continue;
      }
      if (!t || !t.pts.some((p) => p.y > -SHORE_DEPTH)) {
        if (k) k.still = Math.max(0, k.still - dt);
        continue;
      }
      if (!k) this.lain.set(sg, (k = { still: 0, lain: 0 }));
      k.lain += dt;
      // (As she came out of the last step. The solver's impulses are in her velocity by now, ahead of the loads they
      // answer: at 60× time that alone looked like a metre a second.)
      const b = sg.body, { lin: v, ang: w } = this.preStepVel.get(sg)!;
      const fastest = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) * ((sg.xb - sg.xa) / 2);
      const fast = fastest > Math.min(BEACH_STILL_MOST, BEACH_STILL * (1 + k.lain / BEACH_LAIN));
      const hard = this.broken || t.J / dt >= BEACH_BORNE * sg.massProps.mass * G;
      k.still = !fast && hard ? k.still + dt : Math.max(0, k.still - 2 * dt);
      if (k.still < (this.broken ? BEACH_TIME : BEACH_HARD_TIME)) continue;
      this.held.add(b.handle);
      b.lockTranslations(true, true);
      b.lockRotations(true, true);
      b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.beachedAt ??= simTime;
    }
  }

  /** Pieces touching hilly ground this step. */
  private aground = new Map<HullSegment, Touch>();
  private contact: GroundContact | null = null;

  /** A piece has been pushed by the ground at these points (world), all together by J (N·s) along `up`. */
  /** `ground`: the contact solver's own account of it, which has crushed her structure already as it gave way. */
  private struckGround(sg: HullSegment, pts: Vec3[], J: number, up: Vec3, simTime: number, ground?: Touch) {
      const since = simTime - (this.touched.get(sg) ?? Infinity), lying = since >= 0 && since < LYING;
      this.touched.set(sg, simTime);
      const mass = sg.massProps.mass, rot = sg.body.rotation() as Quat, pos = sg.body.translation();
      // The contact impulse also carries the static support of a wreck lying on the bottom, which
      // grows with the step (dt² in J²/2m): at high time scales a resting wreck would "strike" every
      // step. Cap it by the kinetic energy of the fastest contact point going down before the step.
      const pre = this.preStepVel.get(sg);
      let vDown = 0;
      if (pre) {
        const c = this.worldCom(sg);
        for (const p of pts) {
          const rx = p.x - c.x, ry = p.y - c.y, rz = p.z - c.z;
          const vx = pre.lin.x + pre.ang.y * rz - pre.ang.z * ry, vy = pre.lin.y + pre.ang.z * rx - pre.ang.x * rz, vz = pre.lin.z + pre.ang.x * ry - pre.ang.y * rx;
          vDown = Math.max(vDown, -(vx * up.x + vy * up.y + vz * up.z));
        }
        // Dragged along the bottom: the friction tears at her plating as she goes.
        const slide = Math.hypot(pre.lin.x, pre.lin.z);
        if (slide > 0.15) {
          const g = (this.scraped.get(sg) ?? 0) + 0.1 * J * slide * Math.min(1, slide / 0.7);
          this.scraped.set(sg, g);
          if (g > 3e6) {
            this.scraped.set(sg, 0);
            const p = pts[this.tick % pts.length], l = rotateInv(rot, v3(p.x - pos.x, p.y - pos.y, p.z - pos.z));
            const x = Math.max(sg.xa, Math.min(sg.xb - 2, l.x)), y = Math.max(0.3, Math.min(this.damage.yMax - 0.3, l.y)), s = Math.sign(l.z || 1);
            this.damage.rub(v3(x, y, s * this.hull.halfBreadth(x, y)), v3(x + 2, y, s * this.hull.halfBreadth(x + 2, y)), g / 2, 1, simTime);
          }
        }
      }
      // What the plating takes: all of a blow on the engine's hard floor; on the ground, the work of crushing her and some of
      // the work of ploughing into it (her bottom plating is what ploughs).
      const E = ground ? ground.crushWork + 0.25 * (ground.work - ground.crushWork) : Math.min((J * J) / (2 * mass), 0.5 * mass * vDown * vDown);
      if (ground) this.pancake(sg, pts, up, J, ground.work);
      // Settling, rocking or sliding on the bottom is not a strike (a wreck at rest still moves a
      // few cm/s at large time steps, which for 50,000 t is megajoules spread over the whole bottom).
      if (E < 5e5 || vDown < (lying ? STRIKE_LYING_SPEED : STRIKE_MIN_SPEED)) return;
      for (const p of pts) {
        const local = rotateInv(rot, v3(p.x - pos.x, p.y - pos.y, p.z - pos.z));
        // Contact points on the convex hull: pull them onto the shell (inside the plating cells' range).
        local.x = Math.max(sg.xa, Math.min(sg.xb, local.x));
        local.y = Math.max(0.2, Math.min(this.damage.yMax - 0.2, local.y));
        const hbw = this.hull.halfBreadth(local.x, local.y);
        local.z = Math.sign(local.z || 1) * hbw;
        this.damage.impact(local, E / pts.length, 3, simTime);
      }
      // The structure behind the contact is driven in, along the push of the sea floor.
      let x0 = Infinity, x1 = -Infinity;
      const mid = v3(0, 0, 0);
      for (const p of pts) {
        const l = rotateInv(rot, v3(p.x - pos.x, p.y - pos.y, p.z - pos.z));
        mid.x += l.x / pts.length; mid.y += l.y / pts.length; mid.z += l.z / pts.length;
        x0 = Math.min(x0, l.x); x1 = Math.max(x1, l.x);
      }
      const into = rotateInv(rot, up), depth = crushDepth(E, x1 - x0);
      // A fast bow strike buckles the forefoot behind the local plating dents.
      if (sg.name === 'bow' && mid.x > sg.xb - 35 && vDown > 6 && E > 1e7 && !this.buckled.has(sg)) {
        this.buckled.add(sg);
        this.damage.crush({ x: sg.xb - 18, y: 3, z: 0, dx: -0.35, dy: 1, dz: 0,
          depth: Math.min(2.4, depth * 0.5, (vDown - 6) * 0.32), radius: 17, bend: true, xa: sg.xa, xb: sg.xb });
      }
      if (depth > 0.1 && !ground) this.damage.crush({ x: mid.x, y: mid.y, z: mid.z, dx: into.x, dy: into.y, dz: into.z, depth: Math.min(depth, 12), radius: 5 + (x1 - x0) / 2, xa: sg.xa, xb: sg.xb });
      for (const f of this.onSeabedImpact) f(pts[0], E);
      // No double bottom holds two halves of a ship together through a blow like that.
      if (E > 5e8) for (const b of this.breaks) if (b.joint && (Math.abs(b.x - sg.xa) < 0.01 || Math.abs(b.x - sg.xb) < 0.01)) b.dbOverload = Infinity;
  }
  private lastDt = 0;
  private buckled = new WeakSet<HullSegment>();
  /** Decks driven down onto each other so far, and owed to the drawing, for each piece (m). */
  private pancaked = new WeakMap<HullSegment, { done: number; owed: number; x: number; z: number; len: number; dir: Vec3 }>();
  /**
   * Stopped hard by the ground, her bottom stops first and her decks, houses and the weight they carry come on after it: past
   * a deceleration her pillars and bulkheads were never built for, the decks over the contact come down on each other (the
   * stern of 1912 lies with its decks pancaked flat). That takes a share of the ground's work this step, more the harder the stop.
   */
  private pancake(sg: HullSegment, pts: Vec3[], up: Vec3, J: number, work: number) {
    const m = sg.massProps.mass + sg.mass.added, dt = this.lastDt, a = dt > 0 ? J / (m * dt) : 0, share = Math.min(0.6, Math.max(0, (a / G - PANCAKE_G) / 3));
    let k = this.pancaked.get(sg);
    if (share > 0 && work > 0) {
      const rot = sg.body.rotation() as Quat, pos = sg.body.translation();
      let x0 = Infinity, x1 = -Infinity, x = 0, z = 0;
      for (const p of pts) { const l = rotateInv(rot, v3(p.x - pos.x, p.y - pos.y, p.z - pos.z)); x += l.x / pts.length; z += l.z / pts.length; x0 = Math.min(x0, l.x); x1 = Math.max(x1, l.x); }
      const dir = rotateInv(rot, v3(-up.x, -up.y, -up.z)), most = PANCAKE_MOST * this.p.hullSideTop;
      if (!k) this.pancaked.set(sg, (k = { done: 0, owed: 0, x, z, len: 0, dir }));
      const by = Math.min(crushDepth(share * work, x1 - x0), most - k.done - k.owed);
      if (by > 0) { k.owed += by; k.x = x; k.z = z; k.len = Math.max(k.len, x1 - x0); k.dir = dir; }
    }
    // Drawn a few decimetres at a time (and whatever is left once the blow is over).
    if (k && (k.owed >= 0.3 || (k.owed > 0.02 && share <= 0))) {
      const x = Math.max(sg.xa + 2, Math.min(sg.xb - 2, k.x)), top = this.hull.top(Math.max(-this.hull.counterLength, Math.min(this.p.lengthBP, x)));
      // From over the contact, down through the hull towards the ground (the bottom, on the ground, stays where it is).
      const y = (top + this.hull.bottom(x)) / 2 - k.dir.y * (top - this.hull.bottom(x)) / 2, z = k.z * 0.3 - k.dir.z * this.p.beam / 2;
      this.damage.crush({ x: x - k.dir.x * 5, y, z, dx: k.dir.x, dy: k.dir.y, dz: k.dir.z, depth: k.owed, radius: 6 + k.len / 2, reach: k.done + k.owed, xa: sg.xa, xb: sg.xb });
      k.done += k.owed; k.owed = 0;
    }
  }
  /** Force between the (whole) hull and rough ground this step (N), and as the girder feels it. */
  groundDrag: { at: Vec3; speed: number; load: number; left: Vec3; right: Vec3; yaw: number } | null = null;
  private pressing = 0;
  private borne = 0;
  private lies: Touch | null = null;
  /** Work done on each piece by running it aground since it was last told of (J). */
  private ploughed = new WeakMap<HullSegment, number>();

  /**
   * Run up a shore at speed, she does not ride it like a ramp: her forefoot ploughs into it and folds, and that is where
   * her way goes. The steeper the shore the sooner she is stopped; what lift is left is a few metres.
   */
  private runAground(sg: HullSegment, pts: Vec3[], up: Vec3, v: Vec3, dt: number, simTime: number) {
    const way = Math.hypot(v.x, v.z), climb = way > 0.1 ? -(v.x * up.x + v.z * up.z) / way / Math.max(0.2, up.y) : 0;
    const mass = sg.massProps.mass, b = sg.body, at = v3();
    for (const p of pts) { at.x += p.x / pts.length; at.y += p.y / pts.length; at.z += p.z / pts.length; }
    if (way > 0.08 && this.pressing > (this.groundDrag?.load ?? 0)) {
      // Outermost bearing points across the track, including when sliding broadside.
      const across = (p: Vec3) => v.x * p.z - v.z * p.x;
      let left = pts[0], right = left;
      for (const p of pts) {
        if (across(p) < across(left)) left = p;
        if (across(p) > across(right)) right = p;
      }
      this.groundDrag = { at, speed: way, load: this.pressing, left, right, yaw: Math.atan2(-v.z, v.x) };
    }
    if (way < 0.4 || climb < 0.01 || -v.y > way) return;
    const F = Math.min(GROUND_MAX, Math.max(GROUND_MIN * Math.min(1, (way / 4) ** 2) * Math.min(1, climb / 0.1), (0.5 * mass * way * way * climb) / GROUND_RISE)), J = Math.min(F * dt, 0.5 * mass * way);
    // (The push is against her whole length, near enough level with her middle: it stops her, it does not trip her up.)
    const c = this.worldCom(sg);
    b.applyImpulseAtPoint({ x: (-v.x / way) * J, y: 0, z: (-v.z / way) * J }, { x: at.x, y: c.y, z: at.z }, true);
    // What is driven up faster than this has ground and plating giving way under it instead.
    const l = b.linvel(), a = b.angvel(), rx = at.x - c.x, rz = at.z - c.z, vy = l.y + a.z * rx - a.x * rz;
    if (vy > GROUND_LIFT) {
      const q = rotateInv(b.rotation() as Quat, v3(-rz, 0, rx)), I = sg.massProps.inertia;
      const inv = 1 / mass + (q.x * q.x) / I.x + (q.y * q.y) / I.y + (q.z * q.z) / I.z;
      b.applyImpulseAtPoint({ x: 0, y: -(vy - GROUND_LIFT) / inv, z: 0 }, { x: at.x, y: c.y, z: at.z }, true);
    }
    const W = (this.ploughed.get(sg) ?? 0) + J * way;
    this.ploughed.set(sg, W);
    if (W < 1.2e8) return;
    this.ploughed.set(sg, 0);
    const pos = b.translation(), rot = b.rotation() as Quat, p = rotateInv(rot, v3(at.x - pos.x, at.y - pos.y, at.z - pos.z));
    const d = rotateInv(rot, v3((-v.x / way) * 0.8, 0.6, (-v.z / way) * 0.8));
    // Her bottom takes it: driven up and back where it bears, scraped bare and sprung along what slides over the ground.
    let x0 = Infinity, x1 = -Infinity;
    const on = pts.map((w) => { const l = rotateInv(rot, v3(w.x - pos.x, w.y - pos.y, w.z - pos.z)); x0 = Math.min(x0, l.x); x1 = Math.max(x1, l.x); return l; });
    this.damage.crush({ x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z, depth: Math.min(2.5, (0.45 * W) / F), radius: 7 + Math.min(15, (x1 - x0) / 2), xa: sg.xa, xb: sg.xb });
    for (const l of on.slice(0, 6)) for (const s of Math.abs(l.z) < 0.5 ? [-1, 1] : [Math.sign(l.z)]) {
      const a = Math.max(sg.xa + 0.2, l.x - 7), e = Math.min(sg.xb - 0.2, l.x + 3), y = Math.max(0.3, Math.min(12, l.y + 0.4));
      if (e > a) this.damage.rub(v3(a, y, s * this.hull.halfBreadth(a, y)), v3(e, y, s * this.hull.halfBreadth(e, y)), (0.015 * W) / 10 / Math.min(6, on.length), 1.2, simTime);
    }
    for (const f of this.onSeabedImpact) f(at, 0.3 * W);
  }

  /**
   * Seabed support for the hull girder: what the ground bears of the (whole) hull this step, as forces at their
   * ship-frame x. It also covers a wreck lying still on the bottom (no strike events then).
   */
  private readonly supportPts: { x: number; f: number }[] = [];
  private collectSeabedSupport(dt: number) {
    if (this.segments.length !== 1 || dt <= 0) return;
    const sg = this.segments[0];
    const pts = this.supportPts;
    pts.length = 0;
    // (A blow of a few hundredths of a second does not bend a ship: she feels what she is left lying on.)
    this.borne += (Math.min(this.pressing, 4e8) - this.borne) * Math.min(1, dt / 1.5);
    const t = (this.lies = this.aground.get(sg) ?? (this.borne > 1e6 ? this.lies : null)), all = t ? t.f.reduce((a, b) => a + b, 0) : 0;
    // (Along her own up axis, as her weight is taken: lying over on her side, the ground holds her up across her
    // beam, not against her keel. Taken whole, it threw a ship heeled over on the bottom into two pieces.)
    const r = sg.body.rotation() as Quat, upY = Math.max(0, 1 - 2 * (r.x * r.x + r.z * r.z));
    if (t && all > 0) t.x.forEach((x, i) => pts.push({ x, f: (t.f[i] * this.borne * upY) / all }));
    // Filter the distribution too: adjacent clay contacts trade impulses even
    // with zero motion. A bedded hull should not feel them as alternating bends.
    const resting = this.hung.has(sg.body.handle) && (this.lain.get(sg)?.lain ?? 0) >= 12;
    this.girder.setSupport(pts, 6, -Math.expm1(-dt / (resting ? 8 : 0.55)));
  }

  /** The crack running through the hull girder before the break (null while none has started). */
  crack: { x: number; hog: boolean; depth: number; torn: number; startedAt: number } | null = null;

  /** Peak permanent hinge rotation along the girder (°): plastic curvature × station length. */
  plasticDeg() {
    const g = this.girder;
    let mx = 0;
    for (let k = 0; k <= g.n; k++) mx = Math.max(mx, Math.abs(g.plastic[k]) * g.dx);
    return (mx * 180) / Math.PI;
  }

  /**
   * Crack growth. Starts at the critical section once the moment passes CRACK_ONSET of its capacity:
   * in the deck and sheer strake when hogging, in the bottom when sagging. It then runs through the
   * section at a rate that rises steeply with the overload, tearing the shell plating on both sides
   * every CRACK_TEAR_STEP m (holes: flooding, and the plating drawn torn), and taking that part of the
   * section's strength with it, which raises the stress on what is left: the failure runs away.
   */
  private growCrack(dt: number, simTime: number) {
    const g = this.girder, hull = this.hull;
    if (!this.crack) {
      if (g.utilisation < CRACK_ONSET) return;
      this.crack = { x: g.criticalX, hog: g.hogging, depth: 0, torn: 0, startedAt: simTime };
    }
    const c = this.crack;
    const k = Math.max(1, Math.min(g.n - 1, Math.round((c.x - g.p.x0) / g.dx)));
    const u = g.utilisationAt(k);
    const top = hull.top(c.x), bot = hull.bottom(c.x), depth = top - bot;
    const over = Math.min(3, Math.max(0, (u - CRACK_GROW) / (1 - CRACK_GROW)));
    c.depth = Math.min(depth, c.depth + CRACK_RATE * over * over * dt);
    // Where the tools have already cut the section, the crack has that much less to run.
    if (u >= CRACK_GROW) c.depth = Math.max(c.depth, Math.min(depth, (this.toolSev[k] ?? 0) * depth));
    while (c.torn + CRACK_TEAR_STEP <= c.depth) {
      c.torn += CRACK_TEAR_STEP;
      const y = c.hog ? top - c.torn : bot + c.torn;
      for (const side of [1, -1]) {
        const xj = c.x + Math.sin(c.torn * 7.3 + side) * 0.6;   // the crack wanders across the plates
        const hb = hull.halfBreadth(xj, Math.max(0.5, Math.min(top - 0.3, y)));
        this.damage.tear(v3(xj, Math.max(0.3, Math.min(this.damage.yMax - 0.2, y)), side * hb), 0.35, simTime);
      }
    }
    this.applyCrackStrength();
  }

  /** Strength left at the cracked section: the torn part of the section no longer carries load. */
  private applyCrackStrength() {
    const c = this.crack;
    if (!c) return;
    const g = this.girder, hull = this.hull;
    const frac = c.depth / Math.max(1, hull.top(c.x) - hull.bottom(c.x));
    // The deck (or the bottom) is most of the section modulus: losing it costs far more than its share.
    const keep = Math.max(0.15, 1 - 1.3 * frac);
    for (let k = 0; k <= g.n; k++) {
      const f = Math.max(0, 1 - Math.abs(g.p.x0 + k * g.dx - c.x) / 6);
      if (f > 0) g.strength[k] = Math.min(g.strength[k], 1 - (1 - keep) * f);
    }
  }

  /** Share of the section cut away by tools at x (0–1). */
  private sevAt(x: number) {
    const g = this.girder;
    const k = Math.round((x - g.p.x0) / g.dx);
    return k >= 0 && k < this.toolSev.length ? this.toolSev[k] : 0;
  }

  /** Share of the section cut away near x by the tools (not by a crack or by fatigue). */
  private cutShare(x: number) {
    const g = this.girder, k = Math.round((x - g.p.x0) / g.dx);
    let s = 0;
    for (let i = k - 1; i <= k + 1; i++) s = Math.max(s, this.cutSev[i] ?? 0);
    return s;
  }

  /** Middle of the cuts through the side shell around x (x itself if there are none). */
  private cutCentre(x: number) {
    let w = 0, wx = 0;
    for (const c of this.damage.sectionCuts) {
      if (Math.abs(c.x - x) > 1.5 * this.girder.dx) continue;
      w += c.dy; wx += c.dy * c.x;
    }
    if (w < 3) return x;   // a nick: nothing to follow
    // Two cuts near each other: the one that has gone further, not the plating between them.
    const m = wx / w;
    let best = m, bw = 0;
    for (const x0 of [m, x]) {
      let v = 0, vx = 0;
      for (const c of this.damage.sectionCuts) if (Math.abs(c.x - x0) <= 2.5) { v += c.dy; vx += c.dy * c.x; }
      if (v > bw) { bw = v; best = vx / v; }
    }
    return best;
  }

  /**
   * Pull tool as pliers: the rope's pull bends the hull girder (a point load on a free beam, held by
   * the ship's own inertia). Where that, on top of the sea's bending, beats what the section can
   * carry, she is wrenched apart there.
   */
  private pullRip(simTime: number): boolean {
    const g = this.girder, p = g.p, whole = !this.broken;
    let worst = 0, kw = -1, Mw = 0;
    for (const sg of this.segments) {
      const mine = this.pulls.filter((pl) => pl.F && this.segmentAt(pl.local.x) === sg);
      if (!mine.length) continue;
      // This piece as a free beam from its after end (s = 0) to its fore end (s = Lb).
      const rot = sg.body.rotation() as Quat;
      const x0 = Math.max(p.x0, sg.xa), Lb = Math.min(p.x0 + g.n * g.dx, sg.xb) - x0;
      if (Lb < 2 * MIN_PIECE) continue;
      const k0 = Math.ceil((x0 + MIN_PIECE - p.x0) / g.dx), k1 = Math.floor((x0 + Lb - MIN_PIECE - p.x0) / g.dx);
      if (k1 < k0) continue;
      const mv = new Float64Array(k1 - k0 + 1), mh = new Float64Array(k1 - k0 + 1);
      for (const pl of mine) {
        const Fl = rotateInv(rot, pl.F!);
        const a = Math.max(0, Math.min(Lb, pl.local.x - x0));
        // Whole, the girder already carries the vertical pull (and yields and cracks under it).
        for (const [P, out, sign] of [[whole ? 0 : Fl.y, mv, -1], [Fl.z, mh, 1]] as [number, Float64Array, number][]) {
          if (Math.abs(P) < 1) continue;
          const al = (12 * P * (a - Lb / 2)) / (Lb * Lb * Lb);
          for (let k = k0; k <= k1; k++) {
            const x = p.x0 + k * g.dx - x0, D = Lb - x, c = x - Lb / 2;
            // Upward pull at an end sags her (+ moment here = sagging, so hogging = −M).
            out[k - k0] += sign * (P * Math.max(0, a - x) - (P / Lb) * D * D / 2 - al * (D * D * D / 3 + c * D * D / 2));
          }
        }
      }
      for (let k = k0; k <= k1; k++) {
        // The sea's bending is only known for the whole ship; a piece carries the pull alone.
        const M = (whole ? g.moment[k] : 0) + mv[k - k0];
        const capV = p.yieldStress * p.zDeck * (M >= 0 ? p.ultimateHog : p.ultimateSag) * g.strength[k];
        const u = Math.max(Math.abs(M) / Math.max(1, capV), Math.abs(mh[k - k0]) / Math.max(1, capV * LATERAL_CAPACITY));
        if (u > worst) { worst = u; kw = k; Mw = M; }
      }
    }
    if (worst < 1 || kw < 0) return false;
    const n = this.segments.length;
    // Wrenched apart: the section tears open at once (well past what a slow crack would show).
    this.breakHull(simTime, p.x0 + kw * g.dx, Mw >= 0, Math.max(this.toolSev[kw] ?? 0, Math.min(0.8, 0.45 + 0.2 * (worst - 1))));
    return this.segments.length > n;
  }

  /**
   * Remaining girder strength from shell damage: holes remove plating; deep dents buckle it so it
   * carries little compression. Plating far from the neutral axis (sheer strake, bilge, keel) counts most.
   */
  private updateStrengthFromDamage() {
    const g = this.girder, na = 8.5, depth = this.p.hullSideTop;
    const loss = new Float64Array(g.n + 1), tot = new Float64Array(g.n + 1);
    for (const c of this.damage.cells) {
      const ym = (c.y0 + c.y1) / 2;
      const lever = 0.3 + Math.abs(ym - na) / (depth - na);
      const area = (c.x1 - c.x0) * (c.y1 - c.y0);
      // A cut across the plate severs it however narrow the slit is.
      const lost = Math.min(1, c.holeArea / area + c.cutY / (c.y1 - c.y0) + 0.5 * Math.min(1, c.dent / 0.4) + Math.min(1, c.seamGap / 0.02) * 0.2);
      const k0 = Math.max(0, Math.floor((c.x0 - g.p.x0) / g.dx)), k1 = Math.min(g.n, Math.ceil((c.x1 - g.p.x0) / g.dx));
      for (let k = k0; k <= k1; k++) { tot[k] += lever; loss[k] += lever * lost; }
    }
    // The cells are the shell; the decks (top flange) still carry their share when the side is stove in:
    // a side lost over its whole depth leaves her about half her strength there, not cut through.
    for (let k = 0; k <= g.n; k++) g.strength[k] = tot[k] > 0 ? Math.max(0.1, 1 - loss[k] / tot[k]) : 1;
    // Cuts through the side shell, at the stations they cross (not smeared over the plate): the
    // share of the section's lever-weighted plating they sever, both sides together.
    const cuts = this.damage.sectionCuts;
    if (cuts.length) {
      const lever = (y: number) => 0.3 + Math.abs(y - na) / (depth - na);
      let T = 0;
      for (let y = 0.25; y < depth; y += 0.5) T += lever(y) * 0.5;
      const sev = new Float64Array(g.n + 1);
      for (const c of cuts) {
        const k = Math.round((c.x - g.p.x0) / g.dx);
        if (k < 0 || k > g.n) continue;
        sev[k] += (lever(c.y) * c.dy) / (2 * T);
      }
      for (let k = 0; k <= g.n; k++) {
        // A severed section can't carry load across a station's length either side of it.
        const s = Math.max(sev[k], k > 0 ? sev[k - 1] * 0.5 : 0, k < g.n ? sev[k + 1] * 0.5 : 0);
        if (s > 0) g.strength[k] = Math.min(g.strength[k], Math.max(0.1, 1 - 1.1 * Math.min(1, s)));
      }
    }
    // Deck and superstructure damage (charges and cuts from above): the top flange.
    for (const h of this.damage.deckHits) {
      for (let k = 0; k <= g.n; k++) {
        const f = 1 - Math.abs(g.p.x0 + k * g.dx - h.x) / h.reach;
        if (f > 0) g.strength[k] = Math.max(0.08, g.strength[k] * (1 - h.loss * Math.min(1, f * 1.5)));
      }
    }
    // An end folded up against something is crumpled steel, not cut steel: it holds together.
    for (let k = 0; k <= g.n; k++) {
      const x = g.p.x0 + k * g.dx;
      // (So is any part of her crushed in, by the sea floor or anything else: dented, holed and torn, but not cut through.)
      if (x < g.p.x0 + this.folded[0] || x > g.p.x1 - this.folded[1] || this.damage.field.buckledAt(x) > 0.5) g.strength[k] = Math.max(g.strength[k], 0.45);
    }
    if (this.cutSev.length !== g.n + 1) this.cutSev = new Float64Array(g.n + 1);
    for (let k = 0; k <= g.n; k++) this.cutSev[k] = Math.max(0, Math.min(1, (1 - g.strength[k]) / 0.9));
    // Worked back and forth past yield, the plating and rivets crack (low-cycle fatigue).
    for (let k = 0; k <= g.n; k++) g.strength[k] *= g.fatigueFactor(k);
    if (this.toolSev.length !== g.n + 1) this.toolSev = new Float64Array(g.n + 1);
    for (let k = 0; k <= g.n; k++) this.toolSev[k] = Math.max(0, Math.min(1, (1 - g.strength[k]) / 0.9));
    // Sawing on through what still holds a fracture together.
    for (const hb of this.breaks) if (hb.joint) hb.sev = Math.max(hb.sev, this.cutSev[Math.round((hb.x - g.p.x0) / g.dx)] ?? 0);
    this.applyCrackStrength();
  }

  /**
   * Split the hull at x into two pieces, held by a hinge at the keel (hogging) or deck (sagging) that
   * tears open as the angle grows. The first break is where the girder failed (or where the tools
   * cut or wrenched her); after that any piece can be cut, torn or wrenched apart again, as often as
   * you like, down to pieces of MIN_PIECE metres. The piece forward of each new fracture keeps its
   * rigid body; the after part gets a new one.
   */
  breakHull(simTime: number, atX?: number, hogging?: boolean, severed?: number, exact = false) {
    if (this.segments.length >= MAX_PIECES) return;
    if (this.broken && atX === undefined) return;   // only the first break picks its own place
    const g = this.girder, L = this.p.lengthBP, hull = this.hull;
    // Where the load broke her: at the crack if one has run, else at the critical section. Not snapped
    // to a bulkhead (Titanic parted between them, near the after expansion joint). A place picked by
    // the tools (a cut, a pull) may be anywhere along her.
    let want = atX !== undefined
      ? Math.max(-hull.counterLength + MIN_PIECE, Math.min(L - MIN_PIECE, atX))
      : Math.max(0.2 * L, Math.min(0.8 * L, this.crack?.x ?? g.criticalX));
    // Sawn most of the way through, what is left tears along the cut.
    const cut = this.cutShare(want);
    if (atX === undefined && cut >= CLEAN_CUT) want = Math.max(-hull.counterLength + MIN_PIECE, Math.min(L - MIN_PIECE, this.cutCentre(want)));
    const bh = this.flooding.bulkheads.reduce((a, b) => (Math.abs(b.x - want) < Math.abs(a.x - want) ? b : a));
    // Within a couple of metres of a bulkhead it goes at the bulkhead (keeps compartments whole).
    // (`exact`: the place has been settled already, by the physics this ship is the picture of.)
    const xb = !exact && Math.abs(bh.x - want) < (cut >= CLEAN_CUT ? BULKHEAD_SNAP_CUT : BULKHEAD_SNAP) ? bh.x : want;
    const S = this.segmentAt(xb);
    if (xb - S.xa < MIN_PIECE || S.xb - xb < MIN_PIECE) return;
    const hog = hogging ?? (atX !== undefined ? true : this.crack?.hog ?? g.hogging);
    const whole = !this.broken;

    this.release(S);
    const body = S.body;
    const comOld = this.worldCom(S);
    const v0 = body.linvel(), w0 = body.angvel();
    const pos = body.translation(), rot = body.rotation() as Quat;

    this.world.removeCollider(S.collider, false);
    if (S.upper) this.world.removeCollider(S.upper, false);
    const aftBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(rot).setCanSleep(false),
    );
    const iS = this.segments.indexOf(S);
    // Placeholders with the new ranges first (meshes and ownership depend on every piece's range).
    this.segments.splice(iS, 1, { ...S, xa: xb }, { ...S, body: aftBody, xb });
    const segOf = this.compartments.map((c) => { const m = (c.xAft + c.xFwd) / 2; return this.segments.indexOf(this.segmentAt(m)); });
    this.flooding.segOf = segOf;
    const fore = this.buildPiece(iS, body, segOf);
    const aft = this.buildPiece(iS + 1, aftBody, segOf);
    this.segments[iS] = fore;
    this.segments[iS + 1] = aft;
    this.distributeWeights();
    this.applyMassProps();

    // Keep each piece moving with the velocity its new centre of mass had on the old one.
    for (const sg of [fore, aft]) {
      const c = this.worldCom(sg);
      const rx = c.x - comOld.x, ry = c.y - comOld.y, rz = c.z - comOld.z;
      sg.body.setLinvel({ x: v0.x + w0.y * rz - w0.z * ry, y: v0.y + w0.z * rx - w0.x * rz, z: v0.z + w0.x * ry - w0.y * rx }, true);
      sg.body.setAngvel(w0, true);
    }
    // The old piece's after fracture now joins the new after part, not the body that kept the front.
    for (const b of this.breaks) {
      if (!b.joint || Math.abs(b.x - S.xa) > 0.01) continue;
      this.world.removeImpulseJoint(b.joint, true);
      b.joint = this.makeHingeJoint(b.x, b.hingeY, b.hog);
    }

    const hingeY = hog ? hull.bottom(xb) : hull.top(xb);
    const joint = this.makeHingeJoint(xb, hingeY, hog);

    // The tear lets the sea into the compartments either side of the break.
    const iBow = this.compartments.findIndex((c) => c.xAft <= xb + 0.01 && c.xFwd > xb + 0.01);
    const iStern = this.compartments.findIndex((c) => c.xAft < xb - 0.01 && c.xFwd >= xb - 0.01);
    const openings: Opening[] = [];
    const yTear = hog ? hull.top(xb) - 1 : hull.bottom(xb) + 2;
    for (const [i, dx] of (iBow === iStern ? [[iBow, 0]] : [[iBow, 0.6], [iStern, -0.6]]) as [number, number][]) {
      if (i < 0) continue;
      openings.push(this.flooding.addBreach(i, v3(xb + dx, yTear, 0), 2, `Hull fracture — ${this.compartments[i].name}`, simTime));
    }
    // The permanent bend stays in each piece; at the fracture itself the hinge takes over.
    g.clearPlastic(xb, 6);
    if (whole) { g.elastic = false; g.solveDeflection(); }
    const hb: HullBreak = {
      x: xb, bulkhead: xb === bh.x ? bh.letter : `${bh.letter} (${(xb - bh.x).toFixed(0)} m ${xb > bh.x ? 'fwd' : 'aft'})`, time: simTime, hog, hingeY, joint, angle: 0,
      residual: this.p.displacementKg > 0 ? g.p.yieldStress * g.p.zDeck * (hog ? g.p.ultimateHog : g.p.ultimateSag) : 0,
      separated: false, separatedAt: null, freed: false, freedAt: null, openings,
      // How far the section is already open: cut by tools, or the crack that broke her (it has run
      // through the deck and upper side, so that gap is there from the first moment).
      cut: Math.min(1, severed ?? this.sevAt(xb)),
      sev: severed ?? Math.max(this.sevAt(xb), whole && this.crack ? Math.min(0.6, this.crack.depth / Math.max(1, hull.top(xb) - hull.bottom(xb))) : 0),
      dbOverload: 0,
    };
    this.breaks.push(hb);
    // The structure around the fracture starts tearing as soon as she breaks (opened further as the
    // hinge folds, below): no waiting for the hinge to reach full separation. A cut leaves it whole: only
    // the compartment the blade went through is open, and the bulkheads either side of it hold.
    const torn = BREAK_ZONE * Math.max(0, 1 - Math.max(cut / CLEAN_CUT, hb.sev >= SEVER_BREAK ? 1 : 0));
    if (torn > 1) this.tearOpenBreakZone(hb, torn, simTime);
    if (this.steamCut()) this.lights = 0;
    for (const f of this.onBreak) f(hb, 'hinge');
  }

  /** Rebuild piece i (its range already set) on `body`: buoyancy hull, mass, hydrodynamics, collider. */
  private buildPiece(i: number, body: RAPIER.RigidBody, segOf: number[]): HullSegment {
    const g = this.girder, L = this.p.lengthBP, hull = this.hull;
    const { xa, xb } = this.segments[i];
    // A break through a compartment: the piece that does not keep that compartment has only torn,
    // open plating between its last bulkhead and the fracture, which floods at once. Its buoyancy
    // hull stops at that bulkhead (its steel still runs to the fracture: mass and visuals).
    let lo = xa, hi = xb;
    for (const [k, c] of this.compartments.entries()) {
      if (c.xAft < xa - 0.01 && c.xFwd > xa + 0.01 && segOf[k] !== i) lo = Math.max(lo, c.xFwd);
      if (c.xAft < xb - 0.01 && c.xFwd > xb + 0.01 && segOf[k] !== i) hi = Math.min(hi, c.xAft);
    }
    if (hi - lo < 3) { lo = xa; hi = xb; }
    const s = g.segmentOf(xa, xb);
    const mass = new MassModel({ mass: s.mass, com: v3(s.lcg, this.baseMass.com.y, 0), gyration: v3(
      this.baseMass.gyration.x,
      // kyy counts the length alone. Breadth and depth add to the yaw and pitch inertia: little for half
      // a ship, but nearly all of it for a slice a few metres long (which spun like a top without it).
      Math.hypot(s.kyy, this.p.beam / Math.sqrt(12)), Math.hypot(s.kyy, this.p.hullSideTop / Math.sqrt(12)),
    ) }, this.addedInertia);
    const f = (xb - xa) / (L + hull.counterLength);
    const P = this.dynParams, plan = this.enclosed(xa, xb);
    const dyn = new Hydrodynamics({
      // Its whole length: the counter hangs clear of the sea on a floating ship, not on a broken-off stern.
      ...P, xMin: xa, xMax: xb,
      wettedSurface: P.wettedSurface * f,
      // What this piece displaces at the design draft, and its own breadth: the ends are far finer than
      // the middle, and judged by an average slice a severed bow would count as barely wet when right under.
      designVolume: Math.max(0.4 * this.enclosed(lo, hi).volume, this.enclosed(lo, hi, P.draft).volume, 1), breadth: plan.breadth, planX: plan.planX,
      stiffness: { heave: P.stiffness.heave * f, roll: P.stiffness.roll * f, pitch: P.stiffness.pitch * f ** 3 },
      clarkeScale: 0, swayAddedMass: 0,
      torn: [xa > -hull.counterLength + 0.01, xb < L - 0.01],
    });
    const mesh = buildSegmentMesh(hull.toOffsets(Math.max(10, Math.round((90 * (hi - lo)) / (L + hull.counterLength))), 22, undefined, [], [lo, hi]));
    const name: HullSegment['name'] = i === 0 ? 'bow' : xa <= -hull.counterLength + 0.01 ? 'stern' : 'piece';
    const sg = this.makeSegment(name, body, mesh, xa, xb, mass, dyn);
    if (!segOf.includes(i)) {
      // Keeps what it has already shipped when a neighbour is cut again.
      const inside = this.enclosed(lo, hi), was = this.segments[i].ends;
      const capacity = inside.volume * OPEN_END_PERMEABILITY;
      sg.ends = { capacity, volume: Math.min(capacity, was?.volume ?? 0), water: { id: 'open-ends', label: 'Water in an open slice', massKg: 0, pos: inside.centre } };
    }
    return sg;
  }

  /** Volume (m³), centre and mean breadth of the hull between two stations, up to `yMax` (else the hull top). */
  private enclosed(xa: number, xb: number, yMax = Infinity) {
    const N = 12, M = 12;
    let V = 0, vx = 0, vy = 0, breadth = 0, plan = 0;
    for (let i = 0; i < N; i++) {
      const x = xa + ((i + 0.5) * (xb - xa)) / N, y0 = this.hull.bottom(x), dy = Math.max(0, Math.min(yMax, this.hull.top(x)) - y0) / M;
      let widest = 0;
      for (let k = 0; k < M; k++) {
        const y = y0 + (k + 0.5) * dy, hb = this.hull.halfBreadth(x, y), dV = 2 * hb * dy * ((xb - xa) / N);
        widest = Math.max(widest, hb);
        V += dV; vx += dV * x; vy += dV * y;
      }
      breadth += (2 * widest) / N;
      plan += widest * x;
    }
    return { volume: V, centre: v3(vx / Math.max(1e-6, V), vy / Math.max(1e-6, V), 0), breadth, planX: plan / Math.max(1e-6, (breadth * N) / 2) };
  }

  /** Hinge between the pieces either side of x (their frames are both the ship's frame). */
  private makeHingeJoint(x: number, y: number, hog: boolean) {
    const fore = this.segmentAt(x + 0.01), aft = this.segmentAt(x - 0.01);
    const anchor = { x, y, z: 0 };
    const j = this.world.createImpulseJoint(RAPIER.JointData.revolute(anchor, anchor, { x: 0, y: 0, z: 1 }), fore.body, aft.body, true);
    j.setContactsEnabled(false);
    // The cut faces stand against each other: it opens, but shuts no further than plating crumples. (+ is the after end down.)
    (j as RAPIER.RevoluteImpulseJoint).setLimits(hog ? -CRUSH_SHUT : -2.6, hog ? 2.6 : CRUSH_SHUT);
    return j;
  }

  /** Plastic hinges: each torn section resists bending with a moment that fades as it opens. */
  private stepHinge(dt: number, simTime: number) {
    let dbPull = 0;
    for (const hb of this.breaks) dbPull = Math.max(dbPull, this.stepOneHinge(hb, dt, simTime));
    this.dbPull = dbPull;
  }

  private stepOneHinge(hb: HullBreak, dt: number, simTime: number): number {
    const bow = this.segmentAt(hb.x + 0.01), stern = this.segmentAt(hb.x - 0.01);
    const qb = bow.body.rotation() as Quat, qs = stern.body.rotation() as Quat;
    // Relative rotation fore⁻¹·aft about the ship's z axis: + turns the after end down relative to the fore (hog).
    const rz = qb.w * qs.z - qs.w * qb.z - qb.x * qs.y + qb.y * qs.x;
    const rw = qb.w * qs.w + qb.x * qs.x + qb.y * qs.y + qb.z * qs.z;
    hb.angle = (2 * Math.atan2(rz, rw) * 180) / Math.PI;
    // A section the tools had already cut gapes from the start (no waiting for the hinge to open).
    const open = Math.min(1, Math.max(hb.sev, Math.abs(hb.angle) / SEPARATION_ANGLE));
    const hull = this.hull;
    const depth = hull.top(hb.x) - hull.bottom(hb.x);
    const beam = 2 * hull.halfBreadth(hb.x, hull.top(hb.x) - 1);
    // Torn structure either side of the break opens with the hinge.
    // (Torn through, it goes on falling open for a while. A clean cut has no wreckage in the way and is open at once.)
    const since = hb.separatedAt === null ? 0 : Math.max(0, simTime - hb.separatedAt);
    const gape = hb.cut + (1 - hb.cut) * (1 - Math.exp(-since / TEAR_OPENS));
    for (const o of hb.openings.slice(2)) {
      const choke = o.pos.x < hb.x ? STERN_ZONE_CHOKE + (1 - STERN_ZONE_CHOKE) * hb.cut : 1;
      o.area = choke * BREAK_ZONE_AREA * (hb.separated ? open * open + (1 - open * open) * gape : open * open);
    }
    for (const o of hb.openings.slice(0, 2)) {
      // The crack runs down (hog) or up (sag) the section; its gap widens with the angle. Into the stern the way is choked
      // by what fell into it (decks, boilers, machinery): it fills over a minute or two, standing on end before it goes.
      // (Not where the tools cut her clean through: that is open.)
      const choke = o.pos.x < hb.x ? STERN_CHOKE + (1 - STERN_CHOKE) * hb.cut : 1;
      const tearing = 2 + beam * depth * 0.35 * open * open;
      o.area = choke * (hb.separated ? tearing + (beam * depth * 0.5 - tearing) * gape : tearing);
      o.pos.y = hb.hog ? hull.top(hb.x) - 1 - depth * 0.8 * open : hull.bottom(hb.x) + 2 + depth * 0.8 * open;
    }
    if (!hb.joint) return 0;

    // Both halves under: each goes down its own way, tumbling and flooding, and what still joins them is worried through.
    if (this.worldCom(bow).y < -KEEL_PARTS_DEPTH && this.worldCom(stern).y < -KEEL_PARTS_DEPTH) {
      hb.sev = Math.min(1, hb.sev + dt / KEEL_PARTS_TIME);
      hb.dbOverload += (DOUBLE_BOTTOM_ENDURANCE * dt) / KEEL_PARTS_TIME;
    }
    const g = this.girder;
    const axis = rotate(qb, v3(0, 0, 1));
    /** The torque that takes off what the pieces turn about the hinge faster than `most` (never more: it only brakes). */
    const brake = (most: number) => {
      const wb = bow.body.angvel(), ws = stern.body.angvel();
      const wrel = (ws.x - wb.x) * axis.x + (ws.y - wb.y) * axis.y + (ws.z - wb.z) * axis.z, over = Math.abs(wrel) - most / Math.max(1 - hb.cut, 1e-3);
      // (Only as it opens: closing again, or pushed apart where the pieces meet, nothing is being torn.)
      if (over <= 0 || wrel * hb.angle < 0) return 0;
      const Ib = bow.massProps.inertia.z, Is = stern.massProps.inertia.z;
      return (-Math.sign(wrel) * over * ((Ib * Is) / (Ib + Is))) / dt;
    };
    if (!hb.separated) {
      const mu = g.p.yieldStress * g.p.zDeck * (hb.hog ? g.p.ultimateHog : g.p.ultimateSag);
      hb.residual = mu * 0.6 * Math.max(0, 1 - open) ** 1.5;
      const wb = bow.body.angvel(), ws = stern.body.angvel();
      const wrel = (ws.x - wb.x) * axis.x + (ws.y - wb.y) * axis.y + (ws.z - wb.z) * axis.z;
      // Tearing steel soaks up motion, it can't throw the pieces back: at most it stops them this step
      // (a short slice is light enough for the damper to overshoot otherwise).
      const Ib = bow.massProps.inertia.z, Is = stern.massProps.inertia.z;
      const stop = (0.9 * Math.abs(wrel) * ((Ib * Is) / (Ib + Is))) / dt;
      const slow = brake(TEAR_RATE);
      const tq = -Math.sign(wrel) * Math.max(Math.min(hb.residual, (Math.abs(wrel) / 0.03) * hb.residual, stop), Math.abs(slow));
      stern.body.addTorque({ x: axis.x * tq, y: axis.y * tq, z: axis.z * tq }, true);
      bow.body.addTorque({ x: -axis.x * tq, y: -axis.y * tq, z: -axis.z * tq }, true);
      if (Math.abs(hb.angle) >= SEPARATION_ANGLE || hb.sev >= SEVER_BREAK) {
        hb.separated = true;
        hb.separatedAt = simTime;
        hb.residual = 0;
        for (const f of this.onBreak) f(hb, 'separate');
      }
      return 0;
    }

    {
      const tq = brake(FOLD_RATE);
      if (tq) {
        stern.body.addTorque({ x: axis.x * tq, y: axis.y * tq, z: axis.z * tq }, true);
        bow.body.addTorque({ x: -axis.x * tq, y: -axis.y * tq, z: -axis.z * tq }, true);
      }
    }
    // Only the double bottom holds: a hinge at the keel. It lets go when it has folded right
    // over, or when the hanging fore piece pulls on it harder than the bottom plating can carry...
    const bl = bow.last;
    // ...plus anyone hauling on either piece with the Pull tool.
    const onThese = this.pulls.filter((p) => { const sg = this.segmentAt(p.local.x); return sg === bow || sg === stern; });
    // A rope prises the pieces apart about the keel hinge, with the depth of the hull as its lever.
    const pull = (bl ? bow.massProps.mass * G - bl.force.y : 0) + 3 * onThese.reduce((a, p) => a + p.force, 0);
    hb.dbOverload += Math.max(0, pull / DOUBLE_BOTTOM_TENSION) * dt;
    // A clean cut by the tools went through the bottom too: nothing holds once it gapes.
    if (Math.abs(hb.angle) >= DOUBLE_BOTTOM_FOLD_ANGLE || pull > DOUBLE_BOTTOM_TENSION || hb.dbOverload > DOUBLE_BOTTOM_ENDURANCE || hb.sev >= 0.97) {
      this.releaseHinge(hb);
      hb.freed = true;
      hb.freedAt = simTime;
      for (const f of this.onBreak) f(hb, 'free');
    }
    return pull;
  }

  private underSince: number | null = null;
  /** Net sinking pull on the double bottom (N, the largest of the hinges), for display/diagnostics. */
  dbPull = 0;

  /**
   * The parting wrecks the structure either side of the break (the wreck's stern section is
   * collapsed for ≈ 30 m aft of the fracture): every compartment reaching within `torn` metres is torn open.
   */
  private tearOpenBreakZone(hb: HullBreak, torn: number, simTime: number) {
    this.compartments.forEach((c, i) => {
      if (hb.openings.some((o) => o.compartment === i)) return;
      if (c.xFwd < hb.x - torn || c.xAft > hb.x + torn) return;
      const xm = c.xFwd <= hb.x + 0.01 ? c.xFwd - 1 : c.xAft + 1;
      hb.openings.push(this.flooding.addBreach(i, v3(xm, this.hull.bottom(xm) + 3, 0), 0.5, `Hull fracture — ${c.name}`, simTime));
    });
  }

  /** Drop a hinge joint (the double bottom has parted); the first break's if none is given. */
  releaseHinge(hb: HullBreak | null = this.hullBreak) {
    if (!hb?.joint) return;
    this.world.removeImpulseJoint(hb.joint, true);
    hb.joint = null;
  }

  /** Put the ship back together (reset). */
  mend() {
    if (!this.broken) return;
    this.release();
    for (const hb of this.breaks) if (hb.joint) this.world.removeImpulseJoint(hb.joint, true);
    for (const sg of this.segments.slice(1)) this.world.removeRigidBody(sg.body);
    const bow = this.segments[0];
    this.world.removeCollider(bow.collider, false);
    if (bow.upper) this.world.removeCollider(bow.upper, false);
    const mass = new MassModel(this.baseMass, this.addedInertia);
    this.segments = [this.makeSegment('ship', bow.body, this.closedMesh, -this.hull.counterLength, this.p.lengthBP, mass, new Hydrodynamics(this.dynParams))];
    this.breaks = [];
    this.clearWear();
    this.girder.elastic = true;
    this.flooding.segOf = null;
    this.distributeWeights();
  }

  /** Where the machinery is (ship-frame x): boilers forward, engines, dynamos aft. */
  private readonly plant: { boilersFwd: number; engineX: number; dynamoX: number };

  /** A break between the foremost boiler room and the dynamos parts the steam pipes; one clear of them doesn't. */
  private steamCut() {
    const m = this.plant;
    return this.breaks.some((b) => b.x < m.boilersFwd - 0.5 && b.x > m.dynamoX);
  }

  /** Ship-frame range still joined to the dynamos: only lamps in it can burn. */
  poweredRange(): { xa: number; xb: number } {
    if (!this.broken) return { xa: -Infinity, xb: Infinity };
    const sg = this.segmentAt(this.plant.dynamoX);
    return { xa: sg.xa, xb: sg.xb };
  }

  /**
   * Why her machinery can't drive her, or null if it can. From what the bridge's copy of the ship also has (breaks,
   * poses, floodwater), so an order is refused alike on both sides. Stored steam keeps the lights up for a while after
   * the fires are out (updateSteam); it doesn't drive 46,000 tons.
   */
  engineFault(): string | null {
    if (this.beachedAt !== null) return 'She lies wrecked ashore';
    const { engineX } = this.plant, sg = this.segmentAt(engineX);
    if (this.steamCut()) return 'The steam pipes parted when she broke';
    if (this.segmentAt(0) !== sg) return 'The propeller shafts have parted';
    const r = sg.body.rotation() as Quat, deck = rotate(r, v3(engineX, this.hull.top(engineX), 0)).y + sg.body.translation().y;
    if (deck < 0) return 'The engines are under water';
    if (rotate(r, v3(0, 1, 0)).y < MACHINERY_TILT) return 'She lies too far over for the machinery to run';
    const er = this.compartments.find((c) => engineX >= c.xAft && engineX < c.xFwd)!, st = this.flooding.state[er.index];
    if (st.volume > 1e-3 && st.sol.level - st.sol.minY > ENGINE_DROWNED) return 'The engine room is flooded';
    if (this.steamAvailable() < 0.02) return 'Every boiler fire is out';
    return null;
  }

  /** Use the crack growth law to anticipate failure of the steam main. */
  lampLevel(time: number, steady = false) {
    if (steady || this.lights <= 0) return this.lights;
    const c = this.crack;
    if (this.breakable && !this.broken && c && c.x > this.plant.dynamoX && c.x < this.plant.boilersFwd) {
      const over = Math.min(3, Math.max(0, (this.girder.utilisation - CRACK_GROW) / (1 - CRACK_GROW)));
      const left = CRACK_BREAK * (this.hull.top(c.x) - this.hull.bottom(c.x)) - c.depth;
      if (over > 0 && left < CRACK_RATE * over * over * 0.65) {
        const seconds = left / (CRACK_RATE * over * over);
        return this.lights * (seconds < 0.16 ? 0 : seconds < 0.37 ? 0.82 : 0.22);
      }
    }
    return this.lights >= 0.98 ? this.lights :
      this.lights * (0.78 + 0.22 * Math.sin(time * 16) * Math.sin(time * 7));
  }

  private updateSteam(dt: number) {
    const cut = this.steamCut();
    const firing = cut ? 0 : this.steamAvailable();
    const tau = cut ? 15 : firing < this.boilerPressure ? 900 : 1800;
    this.boilerPressure += (firing - this.boilerPressure) * Math.min(1, dt / tau);
    const er = this.compartments.find((c) => c.name === 'Electric engine room');
    let dry = 1;
    if (er) {
      const st = this.flooding.state[er.index];
      const depth = st.volume > 1e-3 ? st.sol.level - st.sol.minY : 0;
      dry = Math.max(0, Math.min(1, 1 - (depth - 1.5) / 1.0));
    }
    // Lights hold full brightness down to ≈ 25 % pressure, then dim and fail.
    if (cut) { this.lights = 0; return; }
    const want = Math.min(dry, Math.max(0, Math.min(1, (this.boilerPressure - 0.08) / 0.17)));
    this.lights += (want - this.lights) * Math.min(1, dt / 2);
  }

  /**
   * Share of boiler power still available: the six boiler rooms (29 boilers) lose their fires as
   * water reaches the furnaces (≈ 2.5 m above the tank top).
   */
  steamAvailable(): number {
    const boilers: Record<string, number> = { 'Boiler room 1': 5, 'Boiler room 2': 5, 'Boiler room 3': 5, 'Boiler room 4': 5, 'Boiler room 5': 5, 'Boiler room 6': 4 };
    let total = 0, live = 0;
    for (const c of this.compartments) {
      const n = boilers[c.name];
      if (!n) continue;
      total += n;
      const st = this.flooding.state[c.index];
      const depth = st.volume > 1e-3 ? st.sol.level - st.sol.minY : 0;
      live += n * Math.max(0, Math.min(1, 1 - (depth - 1.5) / 1.5));
    }
    return total ? live / total : 1;
  }

  /**
   * Fires still burning under each of funnels 1–3. The uptakes ran in pairs: funnel 1 from boiler rooms 6 and 5, funnel 2
   * from 4 and 3, funnel 3 from 2 and 1. A break through the boiler rooms parts the uptakes from the ones aft of it.
   */
  private funnelFires(): number[] {
    const rooms = [['Boiler room 6', 'Boiler room 5'], ['Boiler room 4', 'Boiler room 3'], ['Boiler room 2', 'Boiler room 1']];
    return rooms.map((pair) => {
      let total = 0, live = 0;
      for (const name of pair) {
        const c = this.compartments.find((k) => k.name === name);
        if (!c) continue;
        const n = name === 'Boiler room 6' ? 4 : 5, st = this.flooding.state[c.index];
        const depth = st.volume > 1e-3 ? st.sol.level - st.sol.minY : 0;
        total += n;
        live += n * Math.max(0, Math.min(1, 1 - (depth - 1.5) / 1.5));
      }
      return total ? live / total : 1;
    });
  }

  /** Intact upright GM for the current loading, ignoring floodwater (solves draft on the form). */
  private intactGM(): number {
    let m = this.baseMass.mass, my = this.baseMass.mass * this.baseMass.com.y;
    for (const it of this.items) { m += it.massKg; my += it.massKg * it.pos.y; }
    const kg = my / m;
    const key = `${m.toFixed(0)}|${kg.toFixed(3)}`;
    if (key === this.gmCache.key) return this.gmCache.gm;
    const V = m / RHO_SEA;
    let lo = 0.5, hi: number = this.p.hullSideTop;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (this.hull.hydrostatics(mid, 160, 40).volume < V) lo = mid; else hi = mid;
    }
    const hs = this.hull.hydrostatics((lo + hi) / 2, 240, 60);
    this.gmCache = { key, gm: hs.kb + hs.bmt - kg };
    return this.gmCache.gm;
  }

  /**
   * Her screws, turning, against what they pass through: the seabed under her stern, ice, a mine. A blade that meets
   * rock or ice is torn back from its tip (bronze bends and breaks; Olympic lost a blade so on a wreck in 1912), and the
   * screw runs on out of balance. (Against another ship's plating: ShipContact.)
   */
  private screwStrikes(r: Quat, t: Vec3, simTime: number) {
    const pr = this.propulsion;
    for (const key of SCREW_KEYS) {
      const rpm = key === 'centre' ? pr.turbineRpm : pr.engines[key].rpm;
      if (Math.abs(rpm) < 5 || pr.intact[key] <= 0 || simTime - this.screwHit[key] < 0.4) continue;
      const s = this.mounts[key], w = rotate(r, v3(s.x, s.y, s.z));
      w.x += t.x; w.y += t.y; w.z += t.z;
      const ground = Math.min(s.diameter / 2, this.groundY(w.x, w.z) - (w.y - s.diameter / 2));
      const ice = this.obstacles.screwIn(w, s.diameter / 2, simTime);
      const depth = Math.max(ground, ice);
      if (depth < 0.05) continue;
      this.screwHit[key] = simTime;
      this.damage.screwStrike(key, depth, ice > ground ? 'ice' : 'ground');
    }
  }
  private readonly screwHit = { port: -Infinity, starboard: -Infinity, centre: -Infinity };

  telemetry(simTime: number): ShipTelemetry {
    const sg = this.main, rot = sg.body.rotation() as Quat;
    const t = sg.body.translation();
    const xAxis = rotate(rot, v3(1, 0, 0));
    const zAxis = rotate(rot, v3(0, 0, 1));
    const keelAt = (x: number) => -(rotate(rot, v3(x, 0, 0)).y + t.y);
    const v = sg.body.linvel();
    const draftFwd = keelAt(Math.min(sg.xb, this.p.lengthBP)), draftAft = keelAt(Math.max(sg.xa, 0));
    const f = this.flooding;
    return {
      speedKn: Math.hypot(v.x, v.z) / 0.514444,
      // (Standing nearly on end, her length points nowhere on the compass; which way her beam lies still tells.)
      headingDeg: (((Math.hypot(xAxis.x, xAxis.z) > 0.35 ? Math.atan2(xAxis.z, xAxis.x) : Math.atan2(-zAxis.x, zAxis.z)) * 180) / Math.PI + 360) % 360,
      heelDeg: (-Math.asin(Math.max(-1, Math.min(1, zAxis.y))) * 180) / Math.PI,
      trimDeg: (-Math.asin(Math.max(-1, Math.min(1, xAxis.y))) * 180) / Math.PI,
      draftFwd, draftAft, draftMean: (draftFwd + draftAft) / 2,
      massT: sg.massProps.mass / 1000,
      buoyancyT: sg.last ? sg.last.force.y / G / 1000 : 0,
      floodT: (f.totalWater * RHO_SEA) / 1000,
      inflowTps: (f.totalInflowRate * RHO_SEA) / 1000,
      kg: sg.massProps.com.y,
      gm: this.intactGM(),
      sinceDamage: f.damageTime === null ? null : simTime - f.damageTime,
      foundered: this.founderedAt !== null,
      beached: this.beachedAt !== null && this.founderedAt === null,
      founderedAt: this.founderedAt === null || f.damageTime === null ? null : this.founderedAt - f.damageTime,
      girderUtil: this.broken ? 1 : this.girder.utilisation,
      girderX: this.hullBreak?.x ?? this.girder.criticalX,
      freed: this.hullBreak?.freed ?? false,
      deckStressMPa: this.girder.deckStress / 1e6,
      keelStressMPa: this.girder.keelStress / 1e6,
      hogging: this.hullBreak?.hog ?? this.girder.hogging,
      broken: this.broken,
      pieces: this.segments.length,
      hingeDeg: this.hullBreak?.angle ?? 0,
      separated: this.hullBreak?.separated ?? false,
      crackDepth: this.crack?.depth ?? 0,
      plasticDeg: this.plasticDeg(),
    };
  }
}
