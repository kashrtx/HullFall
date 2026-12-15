/**
 * Standalone ship designer (dev only, /designer.html): the ship's visual model and the reference drawings,
 * nothing else. No physics worker, sea, sky, weather, sound or post-processing, so it opens in seconds and
 * Vite's reload after an edit to the ship's data or builders is quick. Driven by coding agents through
 * window.__designer (the same ShipDesigner API as window.__sim.designer in the game).
 */
import * as THREE from 'three/webgpu';
import { titanic } from '../ship/titanic/particulars';
import { ParametricHull } from '../ship/HullForm';
import { HullProfile } from '../ship/HullProfile';
import { buildHullMeshes } from '../ship/HullMesh';
import { buildShipVisuals } from '../render/ShipVisuals';
import { darkness, shipLights } from '../render/ship/ShipMaterials';
import { ShipDesigner } from '../ui/ShipDesigner';

async function start() {
  const renderer = new THREE.WebGPURenderer({ antialias: true, logarithmicDepthBuffer: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.getElementById('app')!.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 1, 1e6);
  // Even daylight: a sky/sea hemisphere and a high sun from the viewer's side (every view is flat-on).
  const hemi = new THREE.HemisphereLight(0xdfe8f2, 0x6d665c, 1.6);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(0.3, 1, 0.6).multiplyScalar(1000);
  scene.add(hemi, sun);

  // Her visual model exactly as the game builds it (no damage map, no interior).
  const hull = ParametricHull.fitted(titanic);
  const profile = new HullProfile(hull, titanic.exterior);
  const shell = buildHullMeshes(hull.toOffsets(360, 56, (x) => profile.topY(x), profile.steps())).shell;
  const vis = buildShipVisuals(titanic, hull, profile, shell);
  const ship = vis.group;
  scene.add(ship);
  ship.updateMatrixWorld(true);
  const shipToWorld = (p: number[]) => new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(ship.matrixWorld).toArray();

  let edges: THREE.Object3D[] = [];
  const swapped = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  let paper: THREE.MeshBasicMaterial | null = null;

  const designer = new ShipDesigner({
    ship: () => ship,
    profile,
    xMin: -hull.counterLength, xMax: hull.LBP,
    enter: () => {},
    exit: () => { setTimeout(() => designer.open(), 0); },   // nothing to go back to: stay in the designer
    setLook: (look, withEdges, bg) => {
      for (const [m, mat] of swapped) m.material = mat;
      swapped.clear();
      for (const e of edges) e.removeFromParent();
      edges = [];
      const light = bg !== 0x14181d;
      scene.background = new THREE.Color().setHex(bg, THREE.SRGBColorSpace);
      if (look === 'line') {
        paper ??= new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        paper.color.set(light ? 0xffffff : 0x3a424d);
        ship.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh) return;
          swapped.set(m, m.material);
          m.material = paper!;
        });
      }
      renderer.toneMapping = look === 'line' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
      const night = look === 'night';
      darkness.value = night ? 1 : 0;
      shipLights.value = 1;
      hemi.intensity = night ? 0.08 : 1.6;
      sun.intensity = night ? 0.05 : 2.2;
      if (withEdges) {
        const lineMat = new THREE.LineBasicMaterial({ color: light ? 0xd0281e : 0xff6a5a });   // red: the model; the drawings' ink is black
        ship.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.geometry || (m as unknown as THREE.InstancedMesh).isInstancedMesh || m.geometry.getAttribute('position')?.count > 400_000) return;
          const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), lineMat);
          l.raycast = () => {};
          m.add(l);
          edges.push(l);
        });
      }
    },
    freshShip: () => {},
  });
  designer.open();

  /** A free perspective camera for 3D checks, in ship metres (x from the AP, y up from the keel, z to starboard): __eye([x,y,z],[tx,ty,tz],fov), __eye(null) to leave. */
  let eye: number[] | null = null;
  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (renderer.domElement.width !== Math.round(window.innerWidth * renderer.getPixelRatio())) {
      renderer.setSize(window.innerWidth, window.innerHeight);
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
    }
    if (eye) { camera.position.set(eye[0], eye[1], eye[2]); camera.fov = eye[6]; camera.near = 0.5; camera.far = 5e4; camera.updateProjectionMatrix(); camera.lookAt(eye[3], eye[4], eye[5]); }
    else designer.cinema(dt, camera);
    renderer.render(scene, camera);
  });
  /** One call to frame a comparison for a screenshot (the panel hidden): __view('overlay', 'Full side view (Brady)', x, y, span). */
  const view = async (compare: 'overlay' | 'side' | 'model' | 'drawing', ref: string, x: number, y: number, span: number,
    look: 'line' | 'shaded' | 'night' = 'shaded', withEdges = false, opacity = 1, panel = false) => {
    designer.setLook(look, withEdges, false);
    designer.setCompare(compare, ref, opacity);
    designer.showOpenings = false;
    designer.setView('starboard', x, y, span);
    document.querySelector<HTMLElement>('#designer')?.style.setProperty('display', panel ? '' : 'none');
    await new Promise((r) => setTimeout(r, 600));
  };
  Object.assign(window, { __eye: async (p: number[] | null, t: number[] = [0, 10, 0], fov = 35) => { eye = p ? [...shipToWorld(p), ...shipToWorld(t), fov] : null; if (p) designer.setLook('shaded', false, false); for (const q of ['#designer', 'canvas.dz-canvas']) document.querySelector<HTMLElement>(q)?.style.setProperty('display', p ? 'none' : ''); await new Promise((r) => setTimeout(r, 500)); }, __designer: designer, __view: view, __designerScene: { scene, ship, profile, renderer, camera } });
}

start();
