import { beforeAll, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { Quaternion, Vector3 } from 'three/webgpu';
import { contactShips, interactShips, screwsAgainst } from './ShipContact';
import { stillWater } from './Hydrostatics';

beforeAll(async () => { await RAPIER.init(); });

it('exchanges momentum, folds both bows and admits water without repeat impact damage at rest', () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    ship.body.setTranslation({ x: (i ? 1 : -1) * (titanic.lengthBP + 1), y: -titanic.designDraft, z: 0 }, true);
    if (i) ship.body.setRotation({ x: 0, y: 1, z: 0, w: 0 }, true);
    ship.propulsion.setImmediate('FULL_AHEAD');
    ship.setForwardSpeed(22);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  let hits = 0;
  for (let i = 0; i < 120; i++) {
    contactShips(a, b, i / 60, () => hits++);
    if (!i) expect(hits).toBe(0);
    for (const { world, ship } of pair) {
      ship.preStep(1 / 60, stillWater, i / 60);
      world.step(ship.events);
      ship.postStep(1 / 60, i / 60);
    }
  }
  expect(hits).toBe(1);
  for (const { ship } of pair) {
    expect(ship.damage.totalEnergy).toBeGreaterThan(1e8);
    expect(ship.damage.field.crumpled).toBe(true);
    expect(ship.flooding.state.some(c => c.volume > 0)).toBe(true);
    expect(Math.abs(ship.body.linvel().x)).toBeLessThan(4);
  }
  expect(Math.abs(a.body.linvel().x + b.body.linvel().x)).toBeLessThan(0.1);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});

it('finds a ship coming alongside (the broad phase never hides a real contact) and none passing well clear', () => {
  const run = (gap: number) => {
    const pair = [0, 1].map(i => {
      const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
      const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
      ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: i ? gap : 0 }, true);
      // Olympic drifts sideways onto Titanic's starboard side.
      if (i) ship.body.setLinvel({ x: 0, y: 0, z: -4 }, true);
      return { world, ship };
    });
    const [a, b] = pair.map(o => o.ship);
    let hits = 0;
    for (let i = 0; i < 240; i++) {
      contactShips(a, b, i / 60, () => hits++);
      for (const { world, ship } of pair) {
        ship.preStep(1 / 60, stillWater, i / 60);
        world.step(ship.events);
        ship.postStep(1 / 60, i / 60);
      }
    }
    const pushed = Math.abs(a.body.linvel().z);
    for (const { world, ship } of pair) { ship.events.free(); world.free(); }
    return { hits, pushed };
  };
  const alongside = run(40);
  expect(alongside.pushed).toBeGreaterThan(0.3);
  const clear = run(400);
  expect(clear.hits).toBe(0);
  expect(clear.pushed).toBeLessThan(0.05);
});

it("a bow at speed cuts metres into a ship's side and stays there: 45,000 tons does not bounce", () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    if (i) {
      // Olympic's stem 3 m off Titanic's starboard side amidships, heading straight for it at 22 knots.
      ship.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);   // bow toward −z
      ship.body.setTranslation({ x: titanic.lengthBP / 2, y: -titanic.designDraft, z: titanic.lengthBP + 14 + 3 }, true);
      ship.setForwardSpeed(22);
    } else ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: 0 }, true);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  // How far her stem is outside Titanic's starboard side (14 m off her centreline), Titanic being pushed along too.
  const stem = () => b.body.translation().z - titanic.lengthBP - (a.body.translation().z + 14);
  let deepest = Infinity;
  for (let i = 0; i < 300; i++) {
    contactShips(a, b, i / 60, () => {});
    for (const { world, ship } of pair) { ship.preStep(1 / 60, stillWater, i / 60); world.step(ship.events); ship.postStep(1 / 60, i / 60); }
    deepest = Math.min(deepest, stem());
  }
  const cut = -deepest;
  expect(cut).toBeGreaterThan(3);      // in, like a knife
  expect(cut).toBeLessThan(16);        // but the steel it crushes stops her
  expect(stem() - deepest).toBeLessThan(2.5);   // and she stays there: no rebound
  expect(a.damage.totalEnergy).toBeGreaterThan(1e8);
  expect(a.flooding.state.some(c => c.volume > 0)).toBe(true);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});

it('a bow kept driving at full ahead shoves the other ship sideways through the water and never passes through her', () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    if (i) {
      ship.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);   // bow toward −z
      ship.body.setTranslation({ x: titanic.lengthBP / 2, y: -titanic.designDraft, z: titanic.lengthBP + 14 + 3 }, true);
      ship.propulsion.setImmediate('FULL_AHEAD');
      ship.setForwardSpeed(22);
    } else ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: 0 }, true);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  const stem = () => b.body.translation().z - titanic.lengthBP - (a.body.translation().z + 14);
  let deepest = Infinity;
  for (let i = 0; i < 900; i++) {
    contactShips(a, b, i / 60, () => {});
    for (const { world, ship } of pair) { ship.preStep(1 / 60, stillWater, i / 60); world.step(ship.events); ship.postStep(1 / 60, i / 60); }
    deepest = Math.min(deepest, stem());
  }
  expect(-deepest).toBeLessThan(24);              // never through her (her beam is 28 m)
  expect(a.body.translation().z).toBeLessThan(-5); // shoved bodily sideways
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});

it("the bow never shows through the side it cut, from her forefoot to her forecastle head, even as she shoves the other along", () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    if (i) {
      ship.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
      ship.body.setTranslation({ x: titanic.lengthBP / 2, y: -titanic.designDraft, z: titanic.lengthBP + 14 + 3 }, true);
      ship.propulsion.setImmediate('FULL_AHEAD');
      ship.setForwardSpeed(22);
    } else ship.body.setTranslation({ x: 0, y: -titanic.designDraft, z: 0 }, true);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  // How far any point of Olympic's bow (as crumpled) is inside Titanic's side (as dented).
  const through = () => {
    const sb = b.segments[b.segments.length - 1], sa = a.segments[0];
    let worst = -Infinity;
    for (const y of [2, 6, 10, 14, 18, 22, 26]) for (const back of [0, 3, 6, 10]) {
      const x = Math.min(sb.xb, b.p.lengthBP) - back, p = { x, y, z: 0 }, d = { x: 0, y: 0, z: 0 };
      b.damage.field.folded(p, d);
      const l = new Vector3(p.x + d.x, p.y + d.y, p.z + d.z).applyQuaternion(new Quaternion().copy(sb.body.rotation())).add(sb.body.translation() as Vector3)
        .sub(sa.body.translation() as Vector3).applyQuaternion(new Quaternion().copy(sa.body.rotation()).invert());
      const side = Math.sign(l.z) || 1, hb = a.hull.halfBreadth(l.x, Math.max(0, l.y));
      if (hb <= 0) continue;
      const e = { x: 0, y: 0, z: 0 };
      a.damage.field.folded({ x: l.x, y: l.y, z: side * hb }, e);
      worst = Math.max(worst, hb + e.z * side - Math.abs(l.z));
    }
    return worst;
  };
  let worst = -Infinity;
  for (let i = 0; i < 600; i++) {
    contactShips(a, b, i / 60, () => {});
    for (const { world, ship } of pair) { ship.preStep(1 / 60, stillWater, i / 60); world.step(ship.events); ship.postStep(1 / 60, i / 60); }
    if (i % 60 === 59) worst = Math.max(worst, through());
  }
  expect(worst).toBeLessThan(1);
  // Her riveted seams have unzipped either side of the gash.
  const sprung = a.damage.cells.filter(c => c.seamGap > 0);
  expect(Math.max(...sprung.map(c => c.x1)) - Math.min(...sprung.map(c => c.x0))).toBeGreaterThan(15);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});

it("draws a slower ship on her quarter in (Olympic and Hawke, 1911), and her turning screws slice the plating they meet", () => {
  const pair = [0, 1].map(i => {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const ship = new ShipPhysics({ ...titanic, name: i ? 'RMS Olympic' : 'RMS Titanic' }, world, { renderMeshes: false });
    ship.body.setTranslation({ x: i ? -60 : 0, y: -titanic.designDraft, z: i ? 50 : 0 }, true);
    ship.propulsion.setImmediate(i ? 'HALF_AHEAD' : 'FULL_AHEAD');
    ship.setForwardSpeed(i ? 12 : 21);
    return { world, ship };
  });
  const [a, b] = pair.map(o => o.ship);
  let strikes = 0, slits = 0;
  a.damage.onVisual.push(v => { if (v.type === 'screw') strikes++; });
  b.damage.onVisual.push(v => { if (v.type === 'slit') slits++; });
  let closest = Infinity;
  for (let i = 0; i < 60 * 45; i++) {
    contactShips(a, b, i / 60, () => {});
    screwsAgainst(a, b, i / 60); screwsAgainst(b, a, i / 60);
    interactShips(a, b, 1 / 60); interactShips(b, a, 1 / 60);
    for (const { world, ship } of pair) { ship.preStep(1 / 60, stillWater, i / 60); world.step(ship.events); ship.postStep(1 / 60, i / 60); }
    closest = Math.min(closest, b.body.translation().z - a.body.translation().z);
  }
  expect(closest).toBeLessThan(32);   // drawn in from 50 m, alongside (her beam is 28 m)
  expect(strikes).toBeGreaterThan(0);
  expect(slits).toBeGreaterThan(0);
  for (const { world, ship } of pair) { ship.events.free(); world.free(); }
});
