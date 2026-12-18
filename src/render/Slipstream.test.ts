import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Slipstream } from './Slipstream';
import type { ShipEntity } from '../ship/ShipEntity';

/** A ship at the origin heading +x, 270 m long, with a wing screw 4 m to starboard near the stern. */
function ship(thrust: number, speed = 11, hubY = -6): ShipEntity {
  const group = new THREE.Group();
  group.updateMatrixWorld(true);
  return {
    group, broken: false,
    groupAt: () => group,
    screws: () => [{ key: 'starboard', rpm: 75, omega: 8, angle: 0, load: 1, share: 1, torn: false, tips: [], at: { x: 4, y: hubY, z: 4, diameter: 6.4 } }],
    phys: {
      main: { body: { linvel: () => ({ x: speed, y: 0, z: 0 }) } },
      p: { lengthBP: 270 },
      propulsion: { thrust: { port: 0, starboard: thrust, centre: 0 } },
      hull: { halfBreadth: () => 14 },
    },
  } as unknown as ShipEntity;
}
const sea = () => 0;
const wash = (s: Slipstream, x: number, y: number, z: number) => { const v = new THREE.Vector3(); const any = s.at(x, y, z, v); return { v, any }; };

describe('Slipstream', () => {
  it('throws the race astern, strongest at the disc, and slows it with distance', () => {
    const s = new Slipstream();
    s.update(ship(1.2e6), sea);
    const near = wash(s, -6, -6, 4).v, far = wash(s, -80, -6, 4).v;
    expect(near.x).toBeLessThan(-1);                 // astern of the screw
    expect(Math.abs(far.x)).toBeLessThan(Math.abs(near.x));
    expect(Math.abs(far.x)).toBeGreaterThan(0.05);   // but still felt many boat-lengths back
  });

  it('draws water in toward the disc from the side, and the sea beside the jet in toward it', () => {
    const s = new Slipstream();
    s.update(ship(1.2e6, 0.1), sea);                 // (at rest: no pull along the hull to mix in)
    const side = wash(s, 8, -6, 30).v;               // abeam and ahead of the disc: drawn toward it (toward −z, and −x)
    expect(side.z).toBeLessThan(0);
    const beside = wash(s, -30, -6, 20).v;           // astern and to starboard of the jet: drawn in toward its axis
    expect(beside.z).toBeLessThan(0);
  });

  it('pulls what floats alongside toward the hull as she passes, and pushes it off the bow', () => {
    const s = new Slipstream();
    s.update(ship(0), sea);                          // no screws turning: only her passage
    const amidships = wash(s, 130, 0, 22).v;         // starboard side, a few metres off
    expect(amidships.z).toBeLessThan(0);             // toward her centreline
    const portSide = wash(s, 130, 0, -22).v;
    expect(portSide.z).toBeGreaterThan(0);
    const bow = wash(s, 265, 0, 22).v;
    expect(bow.z).toBeGreaterThan(0);                // pushed away
  });

  it('feels nothing far off, or from a ship that is not moving and has no screws turning', () => {
    const s = new Slipstream();
    s.update(ship(1.2e6), sea);
    expect(wash(s, -400, -6, 4).any).toBe(false);
    const still = new Slipstream();
    still.update(ship(0, 0), sea);
    expect(wash(still, 130, 0, 22).any).toBe(false);
  });

  it('strikes a boat that comes into shallow blades, not one that is alongside', () => {
    const s = new Slipstream();
    s.update(ship(1.2e6, 11, -2), sea);              // (a screw near the surface, as when she is light or her stern is lifted)
    expect(s.strikes(4.5, 0, 4)).toBe(true);
    expect(s.strikes(4.5, 0, 14)).toBe(false);
    const deep = new Slipstream();
    deep.update(ship(1.2e6), sea);                   // at her design draught the blades are well under a boat's keel
    expect(deep.strikes(4.5, 0, 4)).toBe(false);
  });
});
