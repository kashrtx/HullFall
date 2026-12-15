import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { rng } from '../core/math';
import type { Environment } from './Environment';
import { noiseMap } from '../render/Textures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { float, normalize, positionGeometry, texture, uniform, varying } = TSL as any;

/**
 * Sky and precipitation effects that follow the camera:
 *  - a star field (≈ 4,000 stars down to about magnitude 6, brightness by magnitude) that fades in
 *    after sunset and is hidden by cloud — the night of the sinking was moonless and exceptionally clear;
 *  - rain streaks around the camera, falling at ≈ 9 m/s and slanted by the wind.
 */

export class Weather {
  readonly stars: THREE.Points;
  readonly rain: THREE.LineSegments;
  private rainPos: Float32Array;
  private rainSeed: Float32Array;
  private readonly RAIN = 6000;
  private readonly BOX = 60;
  starsEnabled = true;
  private readonly starLight = uniform(0);

  constructor(scene: THREE.Scene, private env: Environment) {
    // ---- Stars ----
    const N = 4000, rand = rng(1912);
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      // Uniform on the sphere (upper hemisphere matters; keep a little below for horizon/heel).
      const u = rand() * 2 - 1, th = rand() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos.set([r * Math.cos(th) * 20000, Math.abs(u) * 20000 - 1500, r * Math.sin(th) * 20000], i * 3);
      // Magnitude distribution: many faint, few bright. Slight colour temperature spread.
      const b = Math.pow(rand(), 4) * 2.4 + 0.12;
      const t = rand();
      col.set([b * (0.85 + 0.15 * t), b * 0.92, b * (1.0 - 0.15 * t)], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const sm = new THREE.PointsNodeMaterial({ size: 1, sizeAttenuation: false, vertexColors: true, transparent: true, fog: false, depthWrite: false });
    {
      // Each star goes out as a cloud passes over it (looked up once a star, not once a pixel).
      const sky = env.skyState, dir = normalize(positionGeometry), one = (uv: any) => texture(noiseMap(), uv).level(0);
      sm.opacityNode = varying(float(1).sub(sky.solid(sky.cloud(dir, undefined, one), dir))).mul(this.starLight);
    }
    this.stars = new THREE.Points(sg, sm);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1;
    scene.add(this.stars);

    // ---- Rain ----
    this.rainPos = new Float32Array(this.RAIN * 6);
    this.rainSeed = new Float32Array(this.RAIN * 3);
    for (let i = 0; i < this.RAIN; i++) {
      this.rainSeed[i * 3] = rand() * this.BOX * 2 - this.BOX;
      this.rainSeed[i * 3 + 1] = rand() * this.BOX;
      this.rainSeed[i * 3 + 2] = rand() * this.BOX * 2 - this.BOX;
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaab8c4, transparent: true, opacity: 0.35, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
  }

  update(camera: THREE.Camera, t: number) {
    const s = this.env.settings;
    // Stars
    // (The moon's light drowns the faint ones.)
    const vis = this.env.night * (1 - 0.5 * s.haze) * (1 - 0.55 * this.env.moonlight) * (1 - 0.9 * Math.max(0, s.cloudCover - 0.7) / 0.3);
    this.starLight.value = vis;
    // (Under the sea they are only in the surface's window overhead, which the sea draws itself: none in the water.)
    const under = camera.position.y < 0;
    this.stars.visible = this.starsEnabled && vis > 0.01 && !under;
    this.stars.position.copy(camera.position);

    // Rain
    const amount = s.rain;
    this.rain.visible = amount > 0.01 && !under;
    if (!this.rain.visible) return;
    const n = Math.floor(this.RAIN * amount);
    this.rain.geometry.setDrawRange(0, n * 2);
    const fall = 9, B = this.BOX;
    const wd = (s.windFromDeg * Math.PI) / 180;
    const wx = -Math.cos(wd) * s.windSpeed, wz = -Math.sin(wd) * s.windSpeed;
    const len = 0.06; // streak = 60 ms of motion (camera exposure)
    const c = camera.position, P = this.rainPos, S = this.rainSeed;
    const wrap = (v: number, size: number) => ((v % size) + size) % size;
    for (let i = 0; i < n; i++) {
      const y = wrap(S[i * 3 + 1] - fall * t, B);
      const x = wrap(S[i * 3] + wx * t - c.x + B, 2 * B) - B + c.x;
      const z = wrap(S[i * 3 + 2] + wz * t - c.z + B, 2 * B) - B + c.z;
      const yy = c.y - B / 2 + y;
      P[i * 6] = x; P[i * 6 + 1] = yy; P[i * 6 + 2] = z;
      P[i * 6 + 3] = x - wx * len; P[i * 6 + 4] = yy + fall * len; P[i * 6 + 5] = z - wz * len;
    }
    (this.rain.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.rain.material as THREE.LineBasicMaterial).opacity = 0.2 + 0.25 * amount * (1 - this.env.night * 0.7);
  }
}
