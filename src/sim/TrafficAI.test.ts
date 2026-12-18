import { describe, expect, it } from 'vitest';
import { cpa, followStation, FORMATIONS, freeDistance, interceptPoint, KNOT, nextWaypoint, pickSpawn, steer, steerRam, canReach, stoppingDistance, type Agent, type Mover, type Self } from './TrafficAI';

const open = () => true;
const deg = Math.PI / 180;
/** A ship at (x, z) heading h making `knots`. */
const ship = (x: number, z: number, h: number, knots: number, length = 269): Self => ({ x, z, heading: h, vx: Math.cos(h) * knots * KNOT, vz: Math.sin(h) * knots * KNOT, length });
const mover = (s: Self): Mover => s;
const agent = (route: { x: number; z: number }[], cruise = 16): Agent => ({ route, leg: 0, cruise, hold: 0, clearHeading: 0, mode: 'cruise' });
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

describe('cpa', () => {
  it('finds when and how near two ships on crossing courses come', () => {
    const a = ship(0, 0, 0, 20), b = ship(2000, -2000, Math.PI / 2, 20);
    const c = cpa(a, b);
    expect(c.tcpa).toBeGreaterThan(0);
    expect(c.dcpa).toBeLessThan(10);                     // (a collision course)
    expect(cpa(a, ship(2000, 3000, 0, 20)).dcpa).toBeGreaterThan(2900);
  });
  it('knows ships drawing apart', () => {
    const c = cpa(ship(0, 0, 0, 20), ship(-1000, 500, Math.PI, 20));
    expect(c.tcpa).toBeLessThan(0);
  });
});

describe('freeDistance', () => {
  it('runs to the shore, and not past it', () => {
    const deep = (x: number, _z: number) => x < 2000;
    expect(freeDistance(deep, 0, 0, 0, 5000)).toBeGreaterThan(1900);
    expect(freeDistance(deep, 0, 0, 0, 5000)).toBeLessThanOrEqual(2000);
    expect(freeDistance(deep, 0, 0, Math.PI, 5000)).toBe(5000);
  });
  it('is stopped by a shoal she would only brush with her side', () => {
    const deep = (x: number, z: number) => !(x > 1000 && x < 1100 && z > 30 && z < 200);
    expect(freeDistance(deep, 0, 0, 0, 3000, 50, 40)).toBeLessThan(1100);
    expect(freeDistance(deep, 0, 0, 0, 3000, 50, 0)).toBe(3000);
  });
});

describe('steer: open water', () => {
  it('heads for her mark at her cruising speed', () => {
    const a = agent([{ x: 5000, z: 2000 }]);
    const d = steer(a, ship(0, 0, 0, 16), [], open, 1);
    expect(d.mode).toBe('cruise');
    expect(d.knots).toBe(16);
    expect(d.heading).toBeCloseTo(Math.atan2(2000, 5000), 3);
  });
  it('goes on to the next mark when she is at this one', () => {
    const a = agent([{ x: 100, z: 0 }, { x: 0, z: 5000 }]);
    const d = steer(a, ship(0, 0, 0, 16), [], open, 1);
    expect(a.leg).toBe(1);
    expect(d.heading).toBeCloseTo(Math.PI / 2, 3);
  });
  it('finds a new mark in water with room, within the run the water gives', () => {
    const deep = (x: number, _z: number) => x < 3000;
    const w = nextWaypoint({ x: 0, z: 0 }, 0, deep, seeded(7));
    expect(deep(w.x, w.z)).toBe(true);
  });
});

describe('steer: land and shoals', () => {
  const deep = (x: number, _z: number) => x < 2500;                 // a shore across her way
  it('turns away from a shore ahead, and slows', () => {
    const a = agent([{ x: 9000, z: 600 }]);
    const d = steer(a, ship(1800, 0, 0, 16), [], deep, 1);     // (16 knots is 8 m/s: she looks 730 m ahead, needs 560 m to stop, and has 700 m)
    expect(d.mode).toBe('shoal');
    expect(Math.abs(d.heading)).toBeGreaterThan(15 * deg);
    expect(d.knots).toBeLessThan(16);
  });
  it('stops, and goes astern, when she has no room to stop in', () => {
    const a = agent([{ x: 9000, z: 0 }]);
    const stop = steer(a, ship(2300, 0, 0, 12), [], deep, 1);     // 200 m of sea, and 320 m needed to stop
    expect(['stop', 'astern']).toContain(stop.mode);
    expect(stop.knots).toBeLessThanOrEqual(0);
    const astern = steer(a, ship(2400, 0, 0, 12), [], deep, 1);
    expect(astern.mode).toBe('astern');
    expect(astern.knots).toBeLessThan(0);
  });
  it('needs a mile to stop from 22 knots', () => {
    expect(stoppingDistance(22 * KNOT)).toBeGreaterThan(900);
    expect(stoppingDistance(22 * KNOT)).toBeLessThan(1300);
  });
});

describe('steer: other ships', () => {
  it('gives way to a ship on her starboard bow: turns to starboard and slows', () => {
    const me = ship(0, 0, 0, 16);
    const other = ship(1500, 1500, -Math.PI / 2, 16);       // on her starboard bow, crossing from starboard to port
    const d = steer(agent([{ x: 8000, z: 0 }]), me, [mover(other)], open, 1);
    expect(d.mode).toBe('avoid');
    expect(d.heading).toBeGreaterThan(20 * deg);              // to starboard
    expect(d.knots).toBeLessThanOrEqual(12);
  });
  it('stands on, holding course and speed, for a ship on her port bow that will clear her', () => {
    const me = ship(0, 0, 0, 16);
    const other = ship(2500, -2000, Math.PI / 2, 8);        // crosses ahead of her, from port, passing well in front
    const d = steer(agent([{ x: 8000, z: 0 }]), me, [mover(other)], open, 1);
    expect(d.mode).toBe('cruise');
    expect(d.heading).toBeCloseTo(0, 3);
    expect(d.knots).toBe(16);
  });
  it('both turn to starboard when they meet head-on', () => {
    const a = ship(0, 0, 0, 16), b = ship(3000, 40, Math.PI, 16);
    const da = steer(agent([{ x: 9000, z: 0 }]), a, [mover(b)], open, 1);
    const db = steer(agent([{ x: -6000, z: 0 }]), b, [mover(a)], open, 1);
    expect(da.heading).toBeGreaterThan(20 * deg);
    // (Her starboard is the other way about: a heading of π turned to starboard is more than π.)
    expect(Math.sin(db.heading)).toBeLessThan(-0.3);
  });
  it('stops, then goes astern, with another ship nearly on her', () => {
    const me = ship(0, 0, 0, 10);
    const near = steer(agent([{ x: 8000, z: 0 }]), me, [mover(ship(400, 30, Math.PI, 4))], open, 1);
    expect(near.knots).toBeLessThanOrEqual(0);
    const close = steer(agent([{ x: 8000, z: 0 }]), me, [mover(ship(220, 10, Math.PI, 4))], open, 1);
    expect(close.mode).toBe('astern');
    expect(close.knots).toBeLessThan(0);
  });
  it('keeps clear for a while once the danger has passed, then resumes', () => {
    const me = ship(0, 0, 0, 16), a = agent([{ x: 8000, z: 0 }]);
    steer(a, me, [mover(ship(1500, 1500, -Math.PI / 2, 16))], open, 1);
    const later = steer(a, me, [], open, 10);
    expect(later.mode).toBe('avoid');
    steer(a, me, [], open, 25);
    expect(steer(a, me, [], open, 1).mode).toBe('cruise');
  });
  it('ignores a ship far off and one going away', () => {
    const me = ship(0, 0, 0, 16);
    expect(steer(agent([{ x: 8000, z: 0 }]), me, [mover(ship(9000, 100, Math.PI, 16))], open, 1).mode).toBe('cruise');
    expect(steer(agent([{ x: 8000, z: 0 }]), me, [mover(ship(-1500, 900, Math.PI, 16))], open, 1).mode).toBe('cruise');
  });
});

describe('pickSpawn', () => {
  it('puts a ship in deep water, at a distance, bound to pass the player', () => {
    const deep = (x: number, z: number) => Math.hypot(x, z) < 30000 && !(x > 1500 && x < 2600);   // a bar of shallows
    const rng = seeded(3);
    for (let i = 0; i < 30; i++) {
      const s = pickSpawn({ x: 0, z: 0 }, deep, rng);
      expect(s).not.toBeNull();
      expect(deep(s!.x, s!.z)).toBe(true);
      const range = Math.hypot(s!.x, s!.z);
      expect(range).toBeGreaterThan(3900);
      expect(range).toBeLessThan(7100);
      expect(freeDistance(deep, s!.x, s!.z, s!.heading, 2500, 100)).toBe(2500);
    }
  });
  it('returns nothing when the sea is all shoal', () => {
    expect(pickSpawn({ x: 0, z: 0 }, () => false, seeded(1))).toBeNull();
  });
});

describe('followStation', () => {
  const leader = ship(0, 0, 0, 16);
  const slot = { back: 800, side: 500 };
  it('quickens when she is astern of her slot and eases when she is ahead of it', () => {
    const astern = followStation(leader, ship(-1500, 500, 0, 16), slot);
    const ahead = followStation(leader, ship(-200, 500, 0, 16), slot);
    expect(astern.knots).toBeGreaterThan(16);
    expect(ahead.knots).toBeLessThan(16);
    expect(followStation(leader, ship(-800, 500, 0, 16), slot).knots).toBeCloseTo(16, 0);
  });
  it('holds the leader\'s course on station, and turns toward the slot when she is off the line', () => {
    expect(followStation(leader, ship(-800, 500, 0, 16), slot).heading).toBeCloseTo(0, 2);
    expect(followStation(leader, ship(-800, 0, 0, 16), slot).heading).toBeGreaterThan(20 * deg);        // slot is to starboard of her
    expect(followStation(leader, ship(-800, 1000, 0, 16), slot).heading).toBeLessThan(-20 * deg);
  });
  it('knows where the slot is, whichever way the leader points', () => {
    const north = followStation(ship(0, 0, 0, 16), ship(0, 0, 0, 0), { back: 800, side: 500 }).slot;
    expect(north.x).toBeCloseTo(-800, 3); expect(north.z).toBeCloseTo(500, 3);
    const east = followStation(ship(0, 0, Math.PI / 2, 16), ship(0, 0, 0, 0), { back: 800, side: 500 }).slot;
    expect(east.z).toBeCloseTo(-800, 3); expect(east.x).toBeCloseTo(-500, 3);
  });
  it('stops with the leader stopped and her at her station, and never goes astern', () => {
    const still = ship(0, 0, 0, 0);
    expect(followStation(still, ship(-790, 505, 0, 3), slot).knots).toBe(0);
    expect(followStation(still, ship(100, 500, 0, 8), slot).knots).toBe(0);
  });
  it('heads for her slot itself when she is far from it', () => {
    const f = followStation(leader, ship(-4000, 0, 0, 16), slot);
    expect(f.heading).toBeGreaterThan(0);                                   // toward it, and a little to starboard of ahead
    expect(f.heading).toBeLessThan(15 * deg);
  });
});

describe('followStation: turns', () => {
  it('turns ahead of her leader when he is turning to starboard, and to port when he turns to port', () => {
    const base = ship(0, 0, 0, 16), slot = { back: 800, side: -500 };
    const still = followStation(base, ship(-800, -500, 0, 16), slot).heading;
    const right = followStation({ ...base, rate: 0.01 }, ship(-800, -500, 0, 16), slot).heading;
    const left = followStation({ ...base, rate: -0.01 }, ship(-800, -500, 0, 16), slot).heading;
    expect(right).toBeGreaterThan(still + 0.1);
    expect(left).toBeLessThan(still - 0.1);
  });
});

describe('interceptPoint', () => {
  const hunter = ship(0, 0, 0, 20);
  it('is the target\'s place when he is not moving', () => {
    const p = interceptPoint(hunter, ship(3000, 1000, 0, 0), 10);
    expect(p.x).toBeCloseTo(3000, 3); expect(p.z).toBeCloseTo(1000, 3);
  });
  it('leads a target that is crossing her way: ahead of him along his course, and met at the same moment', () => {
    const target = ship(4000, -2000, Math.PI / 2, 16);          // heading east at 8 m/s across her bow
    const speed = 22 * KNOT, p = interceptPoint(hunter, target, speed);
    expect(p.z).toBeGreaterThan(-2000);                          // ahead of him along his course
    const tHunt = Math.hypot(p.x, p.z) / speed, tTarget = Math.hypot(p.x - target.x, p.z - target.z) / Math.hypot(target.vx, target.vz);
    expect(tHunt).toBeCloseTo(tTarget, 1);
  });
  it('gives his place now when she cannot catch him', () => {
    const p = interceptPoint(hunter, ship(2000, 0, 0, 30), 5);   // he is faster and going away
    expect(p.x).toBeCloseTo(2000, 3);
  });
});

describe('FORMATIONS', () => {
  it('give each ship a place, and no two places are near each other', () => {
    for (const f of Object.values(FORMATIONS)) {
      expect(f.slots.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < f.slots.length; i++) for (let j = i + 1; j < f.slots.length; j++) {
        expect(Math.hypot(f.slots[i].back - f.slots[j].back, f.slots[i].side - f.slots[j].side)).toBeGreaterThan(600);
      }
      // (And none so near the leader that a ship would lie on his hull.)
      for (const s of f.slots) expect(Math.hypot(s.back, s.side)).toBeGreaterThan(500);
    }
  });
  it('puts echelons on the side they are named for, and the line astern behind', () => {
    expect(FORMATIONS.echelonStarboard.slots.every((s) => s.side > 0 && s.back > 0)).toBe(true);
    expect(FORMATIONS.echelonPort.slots.every((s) => s.side < 0 && s.back > 0)).toBe(true);
    expect(FORMATIONS.astern.slots.every((s) => s.side === 0 && s.back > 0)).toBe(true);
    expect(FORMATIONS.abreast.slots.map((s) => s.side).sort((a, b) => a - b)[0]).toBeLessThan(0);
  });
});

describe('steer: which way to turn', () => {
  it('turns to port, away from a ship that is nearly head-on but already off to her starboard', () => {
    const me = ship(0, 0, 0, 16);
    const other = ship(2000, 150, Math.PI, 16);            // ahead, a little to starboard (+z), coming at her
    const d = steer(agent([{ x: 9000, z: 0 }]), me, [mover(other)], open, 1);
    expect(d.mode).toBe('avoid');
    expect(d.heading).toBeLessThan(-15 * deg);              // to port: away from him
  });
  it('turns to starboard when the other ship is to port, or dead ahead', () => {
    const me = ship(0, 0, 0, 16);
    expect(steer(agent([{ x: 9000, z: 0 }]), me, [mover(ship(2000, -150, Math.PI, 16))], open, 1).heading).toBeGreaterThan(15 * deg);
    expect(steer(agent([{ x: 9000, z: 0 }]), me, [mover(ship(2000, 0, Math.PI, 16))], open, 1).heading).toBeGreaterThan(15 * deg);
  });
});

describe('canReach and steerRam', () => {
  it('can reach a place straight ahead, not one just abeam', () => {
    expect(canReach(ship(0, 0, 0, 20), { x: 3000, z: 0 })).toBe(true);
    expect(canReach(ship(0, 0, 0, 20), { x: 0, z: 600 })).toBe(false);
    expect(canReach(ship(0, 0, 0, 20), { x: -1500, z: 0 })).toBe(true);
  });
  it('runs in when he is far ahead', () => {
    const r = steerRam({ phase: 'run' }, ship(0, 0, 0, 20), mover(ship(6000, 800, Math.PI, 0)));
    expect(r.phase).toBe('run');
    expect(r.knots).toBe(22);
  });
  it('backs off instead of circling when he lies abeam and close', () => {
    const state = { phase: 'run' as 'run' | 'reposition' };
    const r = steerRam(state, ship(0, 0, 0, 20), mover(ship(0, 600, 0, 0)));
    expect(r.phase).toBe('reposition');
    // Draws away from him: he is to starboard (+z), so she heads away from +z.
    expect(Math.sin(r.heading)).toBeLessThan(0);
  });
  it('goes astern when he is close ahead', () => {
    const r = steerRam({ phase: 'reposition' }, ship(0, 0, 0, 5), mover(ship(300, 0, 0, 0)));
    expect(r.knots).toBe(-5);
  });
  it('comes back to the run once there is room, not before', () => {
    const state = { phase: 'reposition' as 'run' | 'reposition' };
    expect(steerRam(state, ship(0, 0, 0, 10), mover(ship(0, 600, 0, 0))).phase).toBe('reposition');
    expect(steerRam(state, ship(0, 0, 0, 10), mover(ship(5000, 100, 0, 0))).phase).toBe('run');
  });
});
