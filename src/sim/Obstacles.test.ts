import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, rotate, v3, type Quat } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { DEFAULT_TERRAIN } from '../world/Terrain';
import { stillWater } from './Hydrostatics';
import { BERG_1912, Night1912 } from './Night1912';
import type { BergSpec, MineSpec } from './Obstacles';

beforeAll(async () => { await RAPIER.init(); });

const dt = 1 / 60;
function sea() {
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  world.timestep = dt;
  const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
  let t = 0;
  const run = (s: number, each?: (t: number) => void) => { for (const end = t + s; t < end; t += dt) { each?.(t); ship.preStep(dt, stillWater, t); world.step(ship.events); ship.postStep(dt, t); } };
  return { ship, run, now: () => t };
}
const berg = (o: Partial<BergSpec> = {}): BergSpec => ({ id: 'b1', kind: 'berg', x: 300, z: 0, ice: 'pinnacle', height: 30, yaw: 0.4, seed: 5, ...o });
const fullAhead = (s: ShipPhysics) => { s.propulsion.setImmediate('FULL_AHEAD'); s.setForwardSpeed(22); };
const wet = (s: ShipPhysics) => s.flooding.state.filter((c) => c.volume > 400).length;

describe('icebergs', () => {
  it('end on at full speed: her bow folds up, three to five compartments fill, the ice breaks, and she stays afloat in one piece', () => {
    const { ship, run } = sea();
    ship.flooding.setDoors(false);
    ship.obstacles.add([berg()]);
    const b = ship.obstacles.bergs[0], before = b.shape.bulk();
    fullAhead(ship);
    run(35);
    expect(ship.telemetry(0).speedKn).toBeLessThan(5);
    expect(ship.telemetry(0).speedKn * Math.sign(ship.body.linvel().x)).toBeGreaterThan(-1);   // she does not bounce off
    ship.propulsion.setImmediate('STOP');
    run(260);
    expect(wet(ship)).toBeGreaterThanOrEqual(3);
    expect(wet(ship)).toBeLessThanOrEqual(5);
    expect(ship.segments.length).toBe(1);
    expect(ship.founderedAt).toBeNull();
    expect(b.shape.bulk()).toBeLessThan(before);
    expect(ship.obstacles.bergs.length).toBeGreaterThan(1);
  }, 120_000);

  it('a small one is broken up, and she goes on', () => {
    const { ship, run } = sea();
    ship.obstacles.add([berg({ height: 6, x: 220 })]);
    fullAhead(ship);
    run(20);
    expect(ship.obstacles.bergs.some((b) => b.spec.id === 'b1')).toBe(false);
    expect(ship.telemetry(0).speedKn).toBeGreaterThan(19);
  }, 60_000);

  it('tools take ice off it until it falls apart, and the drawing side is told', () => {
    const { ship } = sea(), mirror = sea().ship, at = v3(300 - 20, 4, 0);
    for (const s of [ship, mirror]) s.obstacles.add([berg()]);
    ship.obstacles.chip('b1', at, 6, 5);
    const b = ship.obstacles.bergs[0];
    expect(b.shape.bulk()).toBeLessThan(b.whole);
    mirror.obstacles.apply(ship.obstacles.state(), true);
    expect(mirror.obstacles.bergs[0].shape.bulk()).toBeCloseTo(b.shape.bulk(), 5);
    ship.obstacles.split('b1', at);
    expect(ship.obstacles.bergs.length).toBeGreaterThanOrEqual(3);
    mirror.obstacles.apply(ship.obstacles.state(), true);
    expect(mirror.obstacles.bergs.map((o) => o.spec.id)).toEqual(ship.obstacles.bergs.map((o) => o.spec.id));
    ship.obstacles.reset();
    expect(ship.obstacles.bergs.map((o) => o.spec.id)).toEqual(['b1']);
  });

  it('the night of 1912: she turns away, is opened along six compartments on the starboard side, and steams on', () => {
    const { ship, run, now } = sea(), night = new Night1912(ship), seen: string[] = [];
    ship.obstacles.add([BERG_1912]);
    night.onEvent = (e) => seen.push(e);
    night.start(0);
    run(90, () => night.update(now()));
    expect(seen.slice(0, 4)).toEqual(['sighted', 'order', 'port', 'struck']);
    expect(new Set(ship.flooding.openings.filter((o) => /Iceberg/.test(o.label)).map((o) => o.compartment)).size).toBe(6);
    expect(ship.segments.length).toBe(1);
    expect(ship.telemetry(0).speedKn).toBeGreaterThan(5);
  }, 60_000);

  for (const [how, z] of [['left to run on into it', BERG_1912.z], ['driven at the middle of it', 0]] as const) {
    it(`the berg of 1912 rammed (${how}) crushes her bow like any other`, () => {
      const { ship, run } = sea(), night = new Night1912(ship);
      ship.obstacles.add([{ ...BERG_1912, z }]);
      night.start(0);
      night.stop();
      run(85);
      expect(ship.damage.field.crumpled).toBe(true);
      expect(ship.folded[1]).toBeGreaterThan(20);
      expect(ship.damage.totalLeakArea()).toBeGreaterThan(3);
      expect(ship.obstacles.struck1912).toBeNull();
    }, 90_000);
  }
});

it('a mine goes off against her and opens her; the ones near by follow', () => {
  const { ship, run } = sea(), mine = (id: string, x: number): MineSpec => ({ id, kind: 'mine', x, z: 0, depth: 4, charge: 300, trigger: 0 });
  ship.obstacles.add([mine('m1', 200), mine('m2', 218), mine('m3', 600)]);
  fullAhead(ship);
  run(12);
  expect(ship.obstacles.mines.map((m) => m.spec.id)).toEqual(['m3']);
  expect(ship.damage.totalLeakArea()).toBeGreaterThan(3);
}, 60_000);

it('run ashore at full speed she ploughs in and stops: her bow is not thrown up, and she lies still', () => {
  const { ship, run } = sea();
  ship.seabedDepth = 400; ship.seabedY = -400;
  ship.setTerrain({ ...DEFAULT_TERRAIN, land: 'islands', landBearing: 0, landDistance: 2200 });
  let shore = 300;
  while (ship.groundY(shore, 0) < 0 && shore < 6000) shore += 10;
  expect(shore).toBeLessThan(6000);
  ship.body.setTranslation({ x: shore - 440, y: ship.body.translation().y, z: 0 }, true);
  const bow = () => rotate(ship.body.rotation() as Quat, v3(260, 0, 0)).y + ship.body.translation().y, y0 = bow();
  fullAhead(ship);
  let top = 0;
  run(40, () => { top = Math.max(top, bow() - y0); });
  expect(ship.telemetry(0).speedKn).toBeLessThan(0.5);
  expect(top).toBeLessThan(7);
  ship.propulsion.setImmediate('STOP');
  let lo = 99, hi = -99;
  run(40, () => { lo = Math.min(lo, bow()); hi = Math.max(hi, bow()); });
  expect(hi - lo).toBeLessThan(1);
  expect(ship.damage.totalLeakArea()).toBeGreaterThan(0.5);
  expect(ship.segments.length).toBe(1);
}, 60_000);

it('with her bow broken off, the instruments go by what is left of her', () => {
  const { ship, run, now } = sea();
  fullAhead(ship);
  run(2);
  const was = ship.telemetry(0);
  ship.breakHull(now(), 225, true, 1);
  expect(ship.segments.length).toBe(2);
  expect(ship.main).toBe(ship.segmentAt(100));
  let prev = was.headingDeg, jump = 0;
  run(30, () => { const h = ship.telemetry(0).headingDeg, d = Math.abs(((h - prev + 540) % 360) - 180); jump = Math.max(jump, d); prev = h; });
  expect(jump).toBeLessThan(0.5);
  expect(ship.telemetry(0).speedKn).toBeGreaterThan(5);
}, 60_000);
