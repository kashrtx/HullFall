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
  readonly rain: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>;
  private readonly drift = uniform(new THREE.Vector3());
  private readonly wind = uniform(new THREE.Vector3());
  private lastRain = 0;
  private readonly RAIN = 11500;
  private readonly BOX = 28;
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
    // One immutable seed per drop. Wrap the volume in world space so wind
    // changes and camera movement never drag every drop across the screen.
    const rg = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    rg.setIndex(quad.index);
    for (const [name, attr] of Object.entries(quad.attributes)) rg.setAttribute(name, attr);
    const seeds = Float32Array.from({ length: this.RAIN * 4 }, () => rand());
    rg.setAttribute('drop', new THREE.InstancedBufferAttribute(seeds, 4));
    const mat = new THREE.MeshBasicNodeMaterial({ color: 0xc9dcea, transparent: true,
      depthWrite: false, side: THREE.DoubleSide });
    mat.forceSinglePass = true;
    const { attribute, cameraPosition, fract, cross, vec3, uv, smoothstep, abs, length } = TSL as any;
    const seed = attribute('drop', 'vec4'), size = seed.w;
    const span = vec3(this.BOX * 2, this.BOX, this.BOX * 2);
    const movement = vec3(this.drift.x, this.drift.y.mul(size.mul(0.35).add(0.8)), this.drift.z);
    const rel = fract(seed.xyz.add(movement.sub(cameraPosition).div(span))).sub(0.5).mul(span);
    const dist = length(rel);
    const wide = normalize(cross(rel, this.wind).add(vec3(0.0001, 0, 0)));
    const width = dist.mul(0.0011).add(0.012).mul(size.mul(0.6).add(0.7));
    const tail = this.wind.mul(positionGeometry.y.mul(size.mul(0.016).add(0.012)));
    mat.positionNode = rel.add(cameraPosition).add(wide.mul(width.mul(positionGeometry.x))).add(tail);
    const fade = smoothstep(0.6, 3, dist).mul(float(1).sub(smoothstep(13, this.BOX, dist)))
      .mul(smoothstep(-0.1, 0.4, rel.y.add(cameraPosition.y))).mul(size.mul(0.55).add(0.45));
    const v = uv().y;
    const edge = abs(uv().x.sub(0.5)).div(v.mul(0.26).add(0.24));
    mat.opacityNode = varying(fade).mul(float(1).sub(smoothstep(0, 1, edge)))
      .mul(smoothstep(0, 0.75, v)).mul(float(1).sub(smoothstep(0.78, 1, v)));
    this.rain = new THREE.Mesh(rg, mat);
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
    this.rain.geometry.instanceCount = n;
    const wd = (s.windFromDeg * Math.PI) / 180;
    const flow = this.wind.value.set(-Math.cos(wd) * s.windSpeed * 0.67, -9, -Math.sin(wd) * s.windSpeed * 0.67);
    this.drift.value.addScaledVector(flow, Math.max(0, Math.min(t - this.lastRain, 0.1)));
    this.lastRain = t;
    this.rain.material.opacity = (0.38 + 0.36 * amount) * (1 - this.env.night * 0.72);
  }
}
