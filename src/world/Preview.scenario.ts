import { it, expect, vi } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Group, Vector3, PerspectiveCamera } from 'three/webgpu';
import { ShipEntity } from '../ship/ShipEntity';
import { titanic } from '../ship/titanic/particulars';
import { Fleet } from './Fleet';
import { WaveField } from './Waves';

vi.mock('../render/Effects', () => ({ Effects: class { group = new Group(); reset() {} } }));

it('keeps screws on a crushed stern and previews a clean liner without moving either wreck', async () => {
  await RAPIER.init();
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({
    fillRect() {}, fillText() {}, measureText: () => ({ width: 10 }),
  }) }) });
  const ship = new ShipEntity(titanic, new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
  const fleet = new Fleet(ship, new WaveField());
  const m = ship.phys.mounts.port;
  ship.crumple.crush({ x: m.x, y: m.y, z: m.z, dx: 0, dy: 1, dz: 0, radius: 9, depth: 4 });
  ship.syncVisual(0);
  expect(ship.props.port.position.y).toBeGreaterThan(m.y + 1);
  const socket = new Vector3(m.x + 0.9, m.y, m.z);
  const shift = new Vector3();
  ship.crumple.folded(socket, shift);
  expect(ship.props.port.position.distanceTo(new Vector3().copy(m).add(shift))).toBeLessThan(1e-5);
  ship.phys.breakHull(1, 120);
  ship.syncVisual(1);
  const stern = ship.groupAt(m.x);
  expect(stern).not.toBe(ship.group);
  const bearing = stern.getObjectByProperty('geometry', (ship.props.port.children[0] as import('three/webgpu').Mesh).geometry);
  expect(bearing?.parent?.position.distanceTo(ship.props.port.position)).toBeLessThan(1e-5);
  expect(fleet.place('RMS Olympic', 500, 500, 0, 0, null)).toBeNull();
  await vi.waitFor(() => expect(fleet.ships).toHaveLength(1));
  const npc = fleet.ships[0];
  const at = new Vector3(240, 0, -700);
  const camera = new PerspectiveCamera();
  camera.position.set(240, 60, -380);
  for (const s of [ship, npc]) {
    s.group.position.y = -200;
    s.phys.founderedAt = 1;
    fleet.preview(s.p.name, at);
    fleet.posePreview(camera, 10, 1);
    const preview = fleet.previewShip!;
    expect(preview).not.toBe(s);
    expect(preview.group.visible).toBe(true);
    expect(preview.group.localToWorld(new Vector3(s.p.lengthBP / 2, s.p.designDraft, 0)).distanceTo(at)).toBeLessThan(0.01);
    expect(s.group.position.y).toBe(-200);
  }
  fleet.preview(null);
  expect(fleet.previewing).toBe(false);
  expect(npc.group.parent?.parent).toBe(fleet.group);
  ship.reset();
  expect(ship.props.port.position.y).toBe(m.y);
  const f = ship.fittings, pieces = ship.pieceRefs();
  for (const key of ['port', 'starboard', 'centre'] as const) {
    const shaft = f.parts.find(p => p.label.toLowerCase() === key + ' shaft bossing')!;
    const g = f['groupsOf'](shaft)[0];
    const x = key === 'centre' ? 2.6 : 12;
    const plane = { x: 1, y: 0, z: 0, d: x };
    const cut = f['cutGroup'](g, [{ ...plane, d: x + 0.1 }, { ...plane, x: -1, d: -x + 0.1 }], plane, shaft.anchor)!;
    f['settle'](shaft, g, cut.groups, pieces[0], null);
    expect(ship.phys.propulsion.intact[key], key).toBe(0);
  }
  const screws = f.debris.bodies.filter(b => b.heavy);
  expect(screws).toHaveLength(3);
  for (let i = 0; i < 800; i++) f.debris.update(0.25, pieces, () => -500);
  for (const b of screws) {
    expect(f.debris.bodies.includes(b)).toBe(true);
    expect(b.C.y).toBeLessThan(-493);
    expect(b.C.y).toBeGreaterThan(-501);
  }
  ship.reset();
  expect(ship.phys.propulsion.intact.port).toBe(1);
  expect(f.debris.bodies).toHaveLength(0);
  vi.unstubAllGlobals();
}, 60000);
