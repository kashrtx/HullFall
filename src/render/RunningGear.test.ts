import { describe, expect, it } from 'vitest';
import { ParametricHull } from '../ship/HullForm';
import { HullProfile } from '../ship/HullProfile';
import { FT } from '../core/math';
import { mountsFor } from '../ship/titanic/machinery';
import { Propulsion } from '../sim/Propulsion';
import { titanic } from '../ship/titanic/particulars';
import { inAperture, propBladeGeometry, screwMounts } from './ShipVisuals';

describe('Titanic running gear', () => {
  const hull = ParametricHull.fitted(titanic);
  const profile = new HullProfile(hull, titanic.exterior);
  it('rounds the sole below the centre screw without moving the hydrostatic datum', () => {
    const { sections } = profile.visualOffsets();
    const bottom = (x: number) => sections.find(s => Math.abs(s.x - x) < 0.021)!.y[0];
    expect(bottom(-1)).toBeGreaterThan(bottom(0));
    expect(bottom(0)).toBeGreaterThan(bottom(1.375));
    expect(bottom(1.375)).toBeLessThan(bottom(3));
    expect(bottom(3)).toBeLessThan(bottom(5));
    expect(hull.bottom(1.375)).toBe(0);
    const beam = 2 * Math.max(...sections.map(s => Math.max(...s.hb)));
    expect(beam).toBeCloseTo(titanic.beam, 3);
  });

  it.each([
    ['RMS Titanic', 3, 17, 35],
    ['RMS Olympic', 4, 16.5, 33],
  ] as const)('%s uses its own running gear and clears the shell', (name, blades, diameter, pitch) => {
    const mounts = mountsFor(name), drive = new Propulsion(name);
    expect(mounts.centre.blades).toBe(blades);
    expect(mounts.centre.diameter).toBeCloseTo(diameter * FT);
    expect(drive.screws.centre).toEqual(mounts.centre);
    for (const side of ['port', 'starboard'] as const) {
      expect(mounts[side].blades).toBe(3);
      expect(mounts[side].pitch).toBeCloseTo(pitch * FT);
      expect(drive.screws[side].pitch).toBe(mounts[side].pitch);
    }
    for (const spec of Object.values(mounts)) {
      const blade = propBladeGeometry(spec.diameter / 2, spec.pitch, spec.z >= 0 ? 1 : -1);
      const points = blade.getAttribute('position');
      let radius = 0, contacts = 0;
      for (let i = 0; i < points.count; i++) {
        const x = spec.x + points.getX(i), r = Math.hypot(points.getY(i), points.getZ(i));
        radius = Math.max(radius, r);
        for (let j = 0; j < 360; j += 2) {
          const a = j * Math.PI / 180;
          const y = spec.y + r * Math.cos(a), z = spec.z + r * Math.sin(a);
          if (y <= 0 || (Math.abs(z) <= profile.hb(x, y) && !inAperture(x, y))) contacts++;
        }
      }
      expect(contacts).toBe(0);
      expect(2 * radius).toBeCloseTo(spec.diameter, 5);
    }
  });

  it('mirrors the pitch of the two wing screws', () => {
    const spec = screwMounts.port;
    const [left, right] = [-1, 1].map(hand => propBladeGeometry(spec.diameter / 2, spec.pitch, hand).getAttribute('position'));
    for (let i = 0; i < left.count; i++) {
      expect(left.getX(i)).toBe(right.getX(i));
      expect(left.getY(i)).toBe(right.getY(i));
      expect(left.getZ(i)).toBe(-right.getZ(i));
    }
  });
});
