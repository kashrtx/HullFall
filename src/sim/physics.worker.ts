/// <reference lib="webworker" />
/**
 * The ship simulation on its own CPU core. Runs the same fixed-step loop the main thread used to
 * (pressure integration, flooding, girder, Rapier), paced by wall-clock time × time scale, and posts
 * the resulting state after each batch of steps. The renderer no longer waits on the physics.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { G } from '../core/math';
import { ShipPhysics } from '../ship/ShipPhysics';
import { linerSpec } from '../ship/titanic/particulars';
import { WaveField } from '../world/Waves';
import type { PressureField } from './Hydrostatics';
import type { DamageVisual } from './HullDamage';
import {
  applyControls, captureState, damagePrint, openingsPrint, resolvePath,
  type Controls, type FromWorker, type ShipStateMsg, type ToWorker,
} from './ShipState';

const FIXED_DT = 1 / 60;
const MAX_DT = 0.25;
/** Wall time one batch may spend stepping before the state is posted (ms). */
const BATCH_MS = 14;
/** Never fall further behind than this (sim seconds): beyond it the backlog is dropped. */
const MAX_BACKLOG = 1;

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

async function start() {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -G, z: 0 });
  world.timestep = FIXED_DT;
  const phys = new ShipPhysics(linerSpec(self.name.split('|')[0], self.name.endsWith('|open')), world, { renderMeshes: false });
  const waves = new WaveField();
  let simTime = 0;
  const field: PressureField = { head: (x, y, z) => waves.pressureHead(x, y, z, simTime) };

  let controls: Controls | null = null;
  let ack = 0;
  const inbox: ToWorker[] = [];
  const torn = new Set<number>();
  let seaKey = '';

  // Events raised by the simulation itself (not by a command, which the main thread already ran).
  const ev: ShipStateMsg['events'] = { visuals: [], impacts: [], tears: [], blasts: [], ice: [], shatters: [] };
  let inCommand = false;
  phys.damage.onVisual.push((v: DamageVisual) => { if (!inCommand) ev.visuals.push(v); });
  phys.onSeabedImpact.push((pos, energy) => ev.impacts.push({ pos, energy }));
  phys.obstacles.onBlast.push((pos, kg, id) => { if (!inCommand) ev.blasts.push({ pos, kg, id }); });
  phys.obstacles.onIce.push((pos, energy, slide, deck) => { if (ev.ice.length < 40) ev.ice.push({ pos, energy, slide, deck }); });
  phys.obstacles.onShatter.push((pos, size) => { if (!inCommand) ev.shatters.push({ pos, size }); });
  phys.onPullTear = (p, pos) => { torn.add(p.id); ev.tears.push({ id: p.id, pos }); };

  // The main thread sends controls every rendered frame. If they stop (tab hidden, window
  // minimised, page stalled), the simulation holds, as it did when it ran on the main thread.
  let lastMsgT = performance.now();
  const HEARTBEAT_MS = 1000;
  let sleeping = false;
  self.onmessage = (e: MessageEvent<ToWorker>) => {
    inbox.push(e.data);
    lastMsgT = performance.now();
    // Pooled ships without controls sleep until their next launch.
    if (sleeping) {
      sleeping = false;
      last = lastMsgT;
      yieldNow.postMessage(0);
    }
  };
  let failed = false;

  let busy = 0, busyAcc = 0, wallAcc = 0, lastBusyT = performance.now(), capMs = 0;
  let diag: ShipStateMsg['diag'];
  let lastPrint = NaN, lastOpen = NaN, stepMs = 0, acc = 0, last = performance.now();

  const tick = () => {
    if (failed) return;
    try { tickBody(); } catch (err) {
      failed = true;
      console.error('physics worker stopped', err);
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };
  const tickBody = () => {
    const t0 = performance.now();
    const wall = Math.min((t0 - last) / 1000, 0.25);
    last = t0;
    // A state goes out when there is something new in it: steps taken, or commands carried out.
    let dirty = false, commanded = false;
    const told = inbox.length > 0;

    for (const m of inbox.splice(0)) {
      for (const c of m.cmds) {
        const [obj, name] = resolvePath(phys, c.path);
        inCommand = true;
        try { (obj[name] as (...a: unknown[]) => unknown).apply(obj, c.args); }
        catch (err) { console.error('physics command failed', c.path, err); }
        finally { inCommand = false; }
        if (c.path === 'reset') { torn.clear(); acc = 0; for (const events of Object.values(ev)) events.length = 0; }
      }
      if (m.cmds.length || m.seq !== ack) dirty = true;
      // Telegraph orders cannot change damage. Repeated course corrections
      // should not serialize hundreds of cells and openings.
      if (m.cmds.some(c => c.path !== 'propulsion.ring' && c.path !== 'propulsion.setImmediate')) commanded = true;
      ack = m.seq;
      controls = m.controls;
    }
    if (controls && told) {
      applyControls(phys, controls, torn);
      // (Another ship's simulation: kept to the player's clock, so the waves under her are the ones drawn.)
      if (controls.clock !== undefined && Math.abs(controls.clock - simTime) > 0.25) { simTime = controls.clock; acc = 0; dirty = true; }
      const key = JSON.stringify(controls.sea) + `|${controls.origin.x}|${controls.origin.z}`;
      if (key !== seaKey) {
        seaKey = key;
        waves.origin.x = controls.origin.x; waves.origin.z = controls.origin.z;
        Object.assign(waves.state, controls.sea);
        waves.rebuild();
      }
    }

    const live = t0 - lastMsgT < HEARTBEAT_MS;
    if (controls && !controls.paused && live) {
      const stepDt = Math.min(MAX_DT, FIXED_DT * Math.max(1, controls.timeScale / 4));
      world.timestep = stepDt;
      acc += wall * controls.timeScale;
      let steps = 0;
      while (acc >= stepDt && performance.now() - t0 < BATCH_MS) {
        phys.preStep(stepDt, field, simTime);
        world.step(phys.events);
        phys.postStep(stepDt, simTime);
        simTime += stepDt;
        acc -= stepDt;
        steps++;
      }
      acc = Math.min(acc, Math.max(stepDt, MAX_BACKLOG));
      if (steps) {
        stepMs = stepMs * 0.8 + ((performance.now() - t0) / steps) * 0.2;
        dirty = true;
      }
    }

    if (dirty) {
      const tc = performance.now();
      // After a structural command always in full: the main thread ran it too and may have come out differently.
      const print = damagePrint(phys), open = openingsPrint(phys);
      const withCells = commanded || print !== lastPrint, withOpenings = commanded || open !== lastOpen;
      lastPrint = print; lastOpen = open;
      const msg: ShipStateMsg = { type: 'state', ack, simTime, stepMs, diag, ...captureState(phys, withCells, withOpenings), events: { visuals: ev.visuals.splice(0), impacts: ev.impacts.splice(0), tears: ev.tears.splice(0), blasts: ev.blasts.splice(0), ice: ev.ice.splice(0), shatters: ev.shatters.splice(0) } };
      const transfer: Transferable[] = [msg.flood.vol.buffer, msg.flood.net.buffer, msg.flood.sol.buffer];
      // captureState slices these arrays, so the solver retains its own buffers.
      for (const v of Object.values(msg.girder)) if (v instanceof Float64Array) transfer.push(v.buffer);
      if (msg.ship.deckWater) transfer.push(msg.ship.deckWater.buffer);
      post(msg, transfer);
      capMs = capMs * 0.9 + (performance.now() - tc) * 0.1;
      msg.diag = undefined;
      diag = { busy, capMs, cells: withCells };
    }
    {
      const now = performance.now();
      busyAcc += now - t0; wallAcc += now - lastBusyT; lastBusyT = now;
      if (wallAcc > 500) { busy = busyAcc / wallAcc; busyAcc = wallAcc = 0; }
    }
    // Behind (high time scale): yield only long enough to take messages, then carry on stepping.
    // setTimeout(0) is clamped to ≥ 4 ms when chained, a MessageChannel post is not.
    const stepDt = controls ? Math.min(MAX_DT, FIXED_DT * Math.max(1, controls.timeScale / 4)) : FIXED_DT;
    if (!live || !controls || controls.paused) sleeping = true;
    else if (acc >= stepDt) yieldNow.postMessage(0);
    else setTimeout(tick, Math.max(0, 4 - (performance.now() - t0)));
  };
  const chan = new MessageChannel();
  const yieldNow = chan.port2;
  chan.port1.onmessage = () => tick();

  post({ type: 'ready' });
  tick();
}

start().catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
