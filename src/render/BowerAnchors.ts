import * as T from 'three/webgpu';
import { Emitter, type AudioEngine } from '../audio/AudioEngine';
import type { ShipEntity } from '../ship/ShipEntity';

export function bowerAnchors(ship: ShipEntity, audio: AudioEngine, scene: T.Scene, splash: (p: T.Vector3) => void) {
  const iron = new T.MeshStandardMaterial({ color: 0x383536, roughness: 0.65, metalness: 0.4 });
  const gears = ship.fittings.bowerAnchors().map(({ at, geometry, show }) => {
    const anchor = at.z < 0 ? ship.phys.anchor : ship.phys.starboardAnchor;
    const head = new T.Mesh(geometry, iron);
    const links = new T.InstancedMesh(new T.TorusGeometry(0.085, 0.025, 5, 9).scale(1, 1.75, 1), iron, 1700);
    links.frustumCulled = false;
    const group = new T.Group();
    group.add(head, links);
    scene.add(group);
    group.visible = false;
    const sound = new Emitter(audio, 'engines', { refDistance: 40 });
    audio.recordings.bed('grind', sound.input, 0.23, 1.3);
    audio.recordings.bed('return', sound.input, 0.18, 1.6);
    let previous = 0,
      wet = false;
    const link = new T.Object3D(),
      up = new T.Vector3(0, 1, 0);
    const end = new T.Vector3(),
      axis = new T.Vector3(),
      rotation = new T.Quaternion();
    return (eye: T.Vector3, dt: number, paused: boolean, visible: boolean, sea: (x: number, z: number) => number) => {
      const { length, bed } = anchor;
      const moving = length !== previous;
      previous = length;
      group.visible = show(length > 0) && visible;
      if (!group.visible) {
        sound.setLevel(0);
        wet = false;
        return;
      }
      const frame = ship.groupAt(at.x),
        start = frame.localToWorld(at.clone());
      sound.setPosition(start, eye);
      sound.setLevel(!paused && (moving || anchor.status === 'Dragging') ? 1 : 0);
      const { origin } = ship.phys.ground;
      end.copy(start);
      end.y -= length;
      if (bed) end.set(bed.x - origin.x, -bed.depth + 0.45, bed.z - origin.z);
      if (anchor.status === 'Weighing' && wet) {
        const delta = end.clone().sub(head.position);
        end
          .copy(head.position)
          .add(delta.clampLength(0, paused ? 0 : Math.max(2 * dt, delta.length() * (1 - Math.exp(-dt)))));
      }
      end.y = Math.max(end.y, ship.phys.groundY(end.x, end.z) + 0.45);
      head.position.copy(end);
      head.quaternion.copy(frame.quaternion);
      const submerged = end.y < sea(end.x, end.z);
      if (!paused && wet !== submerged) splash(end.clone());
      wet = submerged;
      axis.subVectors(end, start);
      links.count = Math.min(1700, Math.floor(axis.length() / 0.2));
      if (links.count) {
        // The suspended part of the cable straightens as the bow takes up slack.
        const sag = bed ? Math.min(12, Math.max(0, length - axis.length()) * 0.4) : 0;
        rotation.setFromUnitVectors(up, axis.normalize());
        for (let i = 0; i < links.count; i++) {
          link.position.lerpVectors(start, end, i / links.count);
          if (sag) {
            const u = i / links.count;
            link.position.y = Math.max(-bed!.depth + 0.15, link.position.y - 4 * sag * u * (1 - u));
          }
          link.quaternion.copy(rotation);
          if (i % 2) link.rotateY(Math.PI / 2);
          link.updateMatrix();
          links.setMatrixAt(i, link.matrix);
        }
        links.instanceMatrix.needsUpdate = true;
      }
    };
  });
  return (...args: Parameters<(typeof gears)[number]>) => {
    for (const update of gears) update(...args);
  };
}
