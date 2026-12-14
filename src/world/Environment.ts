import * as THREE from 'three/webgpu';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { clamp, smoothstep } from '../core/math';

export interface EnvSettings {
  /** Local apparent solar time, hours (0–24). The collision happened at 23:40 ship's time. */
  timeOfDay: number;
  /** Day of year (1–365). 14 April = 104. */
  dayOfYear: number;
  /** Latitude in degrees. Collision site ≈ 41.73° N. */
  latitude: number;
  /** 0–1 atmospheric haze (drives sky turbidity and fog). */
  haze: number;
  /** Visibility in km (fog distance). */
  visibilityKm: number;
  /** 0–1 cloud cover (overcast dims the sun and hides the stars). */
  cloudCover: number;
  /** 0–1 rain intensity. */
  rain: number;
  /** Wind speed m/s and the direction it blows from (deg true, 0 = north). */
  windSpeed: number;
  windFromDeg: number;
}

export const defaultEnv: EnvSettings = {
  timeOfDay: 16.5,
  dayOfYear: 104,
  latitude: 41.73,
  haze: 0.25,
  visibilityKm: 18,
  cloudCover: 0.2,
  rain: 0,
  windSpeed: 6,
  windFromDeg: 240,
};

/** The night of 14–15 April 1912: flat calm, no moon, clear sky, bitterly cold, exceptional visibility. */
export const night1912: Partial<EnvSettings> = {
  timeOfDay: 23.67, dayOfYear: 104, latitude: 41.73, haze: 0.05, visibilityKm: 30,
  cloudCover: 0, rain: 0, windSpeed: 0, windFromDeg: 0,
};

/** Physically placed sun, Preetham-style sky, lighting and fog. */
export class Environment {
  sky: SkyMesh;
  sun = new THREE.DirectionalLight(0xffffff, 3);
  hemi = new THREE.HemisphereLight(0xbfd8ff, 0x0b1c26, 0.6);
  sunDir = new THREE.Vector3();
  settings: EnvSettings;
  private envScene = new THREE.Scene();
  private envSky: SkyMesh;
  private pmrem: THREE.PMREMGenerator;
  private envTarget: THREE.RenderTarget | null = null;
  private dirty = true;
  /** Light of the sun and the sky at the surface; what reaches the depth looked at is `dim` of it. */
  sunLight = 0; skyLight = 0;
  dim = 1;
  /** 0 = full day, 1 = full night (after apply()). */
  night = 0;
  /** Graphics setting: sun shadows allowed at all. */
  private shadowsEnabled = true;

  private mirrorLight = 0.45;
  setShadows(on: boolean) {
    if (on === this.shadowsEnabled) return;
    this.shadowsEnabled = on;
    this.dirty = true;
  }

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGPURenderer, settings = defaultEnv) {
    this.settings = { ...settings };
    this.sky = new SkyMesh();
    this.sky.scale.setScalar(30000);
    scene.add(this.sky);

    // A second sky in its own scene is baked into an environment map for reflections (ocean, hull).
    this.envSky = new SkyMesh();
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    // The sun is lit by the directional light; baked into the reflection map as well, its disc
    // (≈10⁵ × the sky) smears across the blurred levels and turns every rough surface grey.
    this.envSky.showSunDisc.value = 0;
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -180; cam.right = 180; cam.top = 180; cam.bottom = -180; cam.near = 1; cam.far = 1200;
    this.sun.shadow.bias = -0.0005;
    scene.add(this.sun, this.sun.target, this.hemi);
    scene.fog = new THREE.Fog(0xa9c2d6, 500, 20000);
  }

  set(p: Partial<EnvSettings>) {
    Object.assign(this.settings, p);
    this.dirty = true;
  }

  /** Solar elevation/azimuth from latitude, day and local apparent time. */
  sunAngles() {
    const { timeOfDay, dayOfYear, latitude } = this.settings;
    const decl = (-23.44 * Math.PI / 180) * Math.cos((2 * Math.PI / 365) * (dayOfYear + 10));
    const lat = latitude * Math.PI / 180;
    const H = (timeOfDay - 12) * 15 * Math.PI / 180;
    const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
    const el = Math.asin(clamp(sinEl, -1, 1));
    const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(lat)) / (Math.cos(el) * Math.cos(lat));
    let az = Math.acos(clamp(cosAz, -1, 1)); // from north
    if (H > 0) az = 2 * Math.PI - az;
    return { elevation: el, azimuth: az };
  }

  /** Follow the focus point so shadows and sky stay centred on the action. */
  update(focus: THREE.Vector3, camera: THREE.Camera) {
    this.sky.position.copy(camera.position);
    if (this.dirty) this.apply();
    this.sun.intensity = this.sunLight * this.dim;
    this.hemi.intensity = this.skyLight * this.dim;
    this.scene.environmentIntensity = this.mirrorLight * this.dim;
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 600);
    this.sun.target.position.copy(focus);
  }

  private apply() {
    this.dirty = false;
    const { elevation, azimuth } = this.sunAngles();
    // World: +x = east... we treat +x as north for the map, +z as east.
    this.sunDir.set(
      Math.cos(elevation) * Math.cos(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.sin(azimuth),
    );
    const haze = this.settings.haze;
    const day = smoothstep(-0.12, 0.15, Math.sin(elevation));
    for (const s of [this.sky, this.envSky]) {
      s.sunPosition.value.copy(this.sunDir);
      // Kept moderate: stronger Mie scattering blows the whole sun side of the sky out to white,
      // hiding both the sun's disc and the clouds.
      s.turbidity.value = 1.5 + haze * 2;
      s.rayleigh.value = 0.6 + 1.2 * (1 - day * 0.5);
      s.mieCoefficient.value = 0.0015 + haze * 0.002;
      s.mieDirectionalG.value = 0.76;
      // Cloud cover 0 = clear sky; 0.2 = fair-weather cumulus; ≥ 0.4 = mostly cloudy; 1 = overcast.
      const cc = this.settings.cloudCover;
      s.cloudCoverage.value = cc > 0 ? Math.min(1, 0.15 + cc * 2.2) : 0;
      s.cloudDensity.value = 0.5 + cc * 0.5;
    }
    const elevDeg = elevation * 180 / Math.PI;
    const warm = smoothstep(25, 0, elevDeg);
    this.sun.color.setRGB(1, 1 - 0.35 * warm, 1 - 0.6 * warm);
    const overcast = this.settings.cloudCover;
    this.sunLight = 3.2 * smoothstep(-2, 8, elevDeg) * (1 - 0.75 * overcast * overcast);
    // No sun shadows under heavy overcast or once the sun is down (the map would render for nothing).
    // The light keeps its shadow in the shaders: taking it out rebuilds every lit material (a freeze of
    // up to a second at each dusk).
    this.sun.castShadow = this.shadowsEnabled;
    const shadows = overcast < 0.85 && elevDeg > -2;
    this.sun.shadow.autoUpdate = shadows;
    this.sun.shadow.intensity = shadows ? 1 : 0;
    // Night: starlight only (the night of the sinking was moonless).
    this.skyLight = 0.04 + (0.6 + 0.5 * overcast) * day;
    this.hemi.color.setRGB(0.55 + 0.2 * day, 0.65 + 0.2 * day, 0.85 + 0.15 * day);
    const fog = this.scene.fog as THREE.Fog;
    const night = 1 - day;
    fog.color.setRGB(0.66 * day + 0.01 * night, 0.76 * day + 0.015 * night, 0.84 * day + 0.03 * night);
    fog.far = this.settings.visibilityKm * 1000 * (1 - 0.6 * this.settings.rain);
    this.night = night;
    fog.near = Math.min(400, fog.far * 0.05);
    this.renderer.toneMappingExposure = 0.45 + 0.35 * night;

    // Re-render into the same target: a new texture each time would make every material in the scene
    // rebuild its bindings (a ≈300 ms freeze per relight, every few seconds at high time scales).
    const target = this.pmrem.fromScene(this.envScene as unknown as THREE.Scene, 0, 0.1, 100, this.envTarget ? { renderTarget: this.envTarget as THREE.CubeRenderTarget } : {});
    this.envTarget = target;
    if (this.scene.environment !== target.texture) this.scene.environment = target.texture;
    // Sky reflections balanced against the sun (the sky map's radiance runs high next to the direct light).
    this.mirrorLight = 0.1 + 0.35 * day;
  }
}
