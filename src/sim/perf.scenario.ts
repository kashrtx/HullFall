/**
 * Physics cost per step, headless (npm run scenario). The budget is what is left of a 16.7 ms frame's worth
 * of simulated time on the physics worker: compare before and after any change to the simulation.
 */
import { it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { G, v3 } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { titanic } from '../ship/titanic/particulars';
import { WaveField, defaultSeaState } from '../world/Waves';
import { applyState, captureState } from './ShipState';

function cutThrough(ship: ShipPhysics, x: number, t: number) {
  const d = ship.damage, top = ship.hull.top(x), hb = ship.hull.halfBreadth(x, top - 0.1);
  for (const side of [1, -1]) d.cut(d.surfacePoint(x, 0.3, side), d.surfacePoint(x, top - 0.2, side), 0.02, t);
  d.cutDeck(v3(x, top, -hb), v3(x, top, hb), 0.02, t);
}

it('physics cost per step', async () => {
  await RAPIER.init();
  const rows: string[] = [];
  const cases: { name: string; hs: number; cuts: number[]; flood: boolean }[] = [
    { name: 'whole, calm', hs: 0, cuts: [], flood: false },
    { name: 'whole, Hs 2 m', hs: 2, cuts: [], flood: false },
    { name: 'flooding, Hs 2 m', hs: 2, cuts: [], flood: true },
    { name: '5 pieces, Hs 2 m', hs: 2, cuts: [50, 100, 150, 200], flood: true },
    { name: '12 pieces, Hs 2 m', hs: 2, cuts: [20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220], flood: true },
  ];
  for (const c of cases) {
    const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    const dt = 1 / 60;
    world.timestep = dt;
    const ship = new ShipPhysics(titanic, world, { renderMeshes: false });
    const waves = new WaveField({ ...defaultSeaState, significantHeight: c.hs });
    let t = 0;
    const field = { head: (x: number, y: number, z: number) => waves.pressureHead(x, y, z, t) };
    const step = () => { ship.preStep(dt, field, t); world.step(ship.events); ship.postStep(dt, t); t += dt; };
    for (let i = 0; i < 60; i++) step();
    if (c.flood) ship.applyIcebergDamage1912(t);
    for (const x of c.cuts) { cutThrough(ship, x, t); for (let i = 0; i < 20; i++) step(); }
    for (let i = 0; i < 240; i++) step();
    const ms: number[] = [];
    for (let i = 0; i < 600; i++) { const t0 = performance.now(); step(); ms.push(performance.now() - t0); }
    ms.sort((a, b) => a - b);
    const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
    // The state message: copied to the main thread after every batch.
    const N = 100;
    let t0 = performance.now();
    let msg = captureState(ship, false);
    for (let i = 0; i < N; i++) msg = structuredClone(captureState(ship, false));
    const send = (performance.now() - t0) / N;
    const mirror = new ShipPhysics(titanic, new RAPIER.World({ x: 0, y: -G, z: 0 }), { renderMeshes: false });
    const full = () => ({ type: 'state' as const, ack: 0, simTime: t, stepMs: 0, ...msg, events: { visuals: [], impacts: [], tears: [], blasts: [], ice: [], shatters: [] } });
    applyState(mirror, full());
    t0 = performance.now();
    for (let i = 0; i < N; i++) applyState(mirror, full());
    const apply = (performance.now() - t0) / N;
    rows.push(`${c.name.padEnd(20)} pieces ${String(ship.segments.length).padStart(2)}  mean ${mean.toFixed(2)} ms  p50 ${ms[300].toFixed(2)}  p99 ${ms[594].toFixed(2)}  message ${send.toFixed(3)} ms  apply ${apply.toFixed(3)} ms  openings ${ship.flooding.openings.length}`);
  }
  console.log('\n' + rows.join('\n'));
}, 600_000);
