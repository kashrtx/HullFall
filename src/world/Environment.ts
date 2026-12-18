import * as THREE from 'three/webgpu';
import { clamp, smoothstep } from '../core/math';
import { makeSky, SkyState } from './Sky';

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
  /** The moon's age as a share of its month: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  moonPhase: number;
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
  moonPhase: 0.46,
};

/**
 * The night of 14–15 April 1912: flat calm, no moon, clear sky, bitterly cold, exceptional visibility. (New moon was on
 * the 17th: the last thin crescent rose just before the sun, as the survivors in the boats saw.)
 */
export const night1912: Partial<EnvSettings> = {
  timeOfDay: 23.67, dayOfYear: 104, latitude: 41.73, haze: 0.05, visibilityKm: 30,
  cloudCover: 0, rain: 0, windSpeed: 0, windFromDeg: 0, moonPhase: 0.91,
};

/**
 * Sun, moon, sky, lighting and fog, all placed by the clock, the day and the latitude.
 * One directional light with one shadow map serves both: it is the sun's by day, and goes over to the moon while neither
 * gives any light (a second one would cost every lit material a second shadow lookup, day and night).
 */
export class Environment {
  sky: THREE.Mesh;
  readonly skyState = new SkyState();
  /** The light of the sun or the moon, whichever is up. */
  sun = new THREE.DirectionalLight(0xffffff, 3);
  hemi = new THREE.HemisphereLight(0xbfd8ff, 0x0b1c26, 0.6);
  sunDir = new THREE.Vector3();
  moonDir = new THREE.Vector3();
  /** Toward what `sun` (the light) stands for now: the sun, or at night the moon. */
  keyDir = new THREE.Vector3();
  /** Moonlight now, 0…1 (a full moon high in a clear sky). */
  moonlight = 0;
  /** Setting: how much lighter than true the night is shown, 0…1. */
  private nightLift = 0;
  /** Written to while no fog is in the scene, so apply() never fails. */
  private spareFog = new THREE.Fog(0xa9c2d6, 0, 20000);
  /** Exposure above water (under water it is taken from here too). */
  exposure = 0.5;
  settings: EnvSettings;
  private envScene = new THREE.Scene();
  private envSky: THREE.Mesh;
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
  private shadowsNow = true;
  setNightBrightness(v: number) {
    if (v === this.nightLift) return;
    this.nightLift = v;
    this.dirty = true;
  }
  setShadows(on: boolean) {
    if (on === this.shadowsEnabled) return;
    this.shadowsEnabled = on;
    this.dirty = true;
  }

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGPURenderer, settings = defaultEnv) {
    this.settings = { ...settings };
    this.sky = makeSky(this.skyState, 30000, true);
    this.sky.renderOrder = -2;
    scene.add(this.sky);

    // A second sky in its own scene is baked into an environment map for reflections (ocean, hull).
    this.envSky = makeSky(this.skyState, 1000, false);
    this.envScene.add(this.envSky);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.sun.castShadow = true;
    this.sun.shadow.autoUpdate = false;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -180; cam.right = 180; cam.top = 180; cam.bottom = -180; cam.near = 1; cam.far = 1200;
    this.sun.shadow.bias = -0.000065;
    this.sun.shadow.normalBias = 0.055;
    this.sun.shadow.radius = 2.2;
    scene.add(this.sun, this.sun.target, this.hemi);
    scene.fog = new THREE.Fog(0xa9c2d6, 500, 20000);
  }

  shadowDue = true;

  set(p: Partial<EnvSettings>) {
    Object.assign(this.settings, p);
    this.dirty = true;
  }

  /** Solar elevation/azimuth from latitude, day and local apparent time. */
  sunAngles() {
    const { timeOfDay, dayOfYear } = this.settings;
    return this.angles((-23.44 * Math.PI / 180) * Math.cos((2 * Math.PI / 365) * (dayOfYear + 10)), (timeOfDay - 12) * 15 * Math.PI / 180);
  }
  /** The moon goes round the same circle of the sky as the sun, its age ahead of it (so a full moon is highest at midnight). */
  moonAngles() {
    const { timeOfDay, dayOfYear, moonPhase } = this.settings, eps = 23.44 * Math.PI / 180;
    const sunLon = (2 * Math.PI / 365) * (dayOfYear - 80), lon = sunLon + 2 * Math.PI * moonPhase;
    const ra = (l: number) => Math.atan2(Math.cos(eps) * Math.sin(l), Math.cos(l));
    return this.angles(Math.asin(Math.sin(eps) * Math.sin(lon)), (timeOfDay - 12) * 15 * Math.PI / 180 + ra(sunLon) - ra(lon));
  }
  private angles(decl: number, H: number) {
    const lat = this.settings.latitude * Math.PI / 180;
    const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
    const el = Math.asin(clamp(sinEl, -1, 1));
    const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(lat)) / (Math.cos(el) * Math.cos(lat));
    let az = Math.acos(clamp(cosAz, -1, 1)); // from north
    if (Math.sin(H) > 0) az = 2 * Math.PI - az;
    return { elevation: el, azimuth: az };
  }

  /** Follow the focus point so shadows and sky stay centred on the action. */
  update(focus: THREE.Vector3, camera: THREE.Camera, dt = 0) {
    {
      // Clouds go with the wind, faster up there than at the sea.
      const a = ((this.settings.windFromDeg + 180) * Math.PI) / 180, v = (4 + 1.6 * this.settings.windSpeed) * 2e-5 * dt, d = this.skyState.drift.value;
      d.set((d.x - Math.cos(a) * v) % 100, (d.y - Math.sin(a) * v) % 100);
    }
    this.sky.position.copy(camera.position);
    if (this.dirty) { this.apply(); this.shadowDue = true; }
    this.sun.intensity = this.sunLight * this.dim;
    this.hemi.intensity = this.skyLight * this.dim;
    this.scene.environmentIntensity = this.mirrorLight * this.dim;
    // Drawn once a frame, when asked: left to itself it is drawn again for every view (the sea's mirror has its own camera).
    if (this.shadowsNow && this.shadowDue) this.sun.shadow.needsUpdate = true;
    // The shadow map is centred on the focus. Moved by any amount, every texel's coverage changes and the edges of all
    // that stands still crawl and flicker; moved in whole texels (in the light's own right and up) the same texel always
    // looks at the same piece of the world, so a shadow stays where it is while the ship and the camera move.
    const cam = this.sun.shadow.camera as THREE.OrthographicCamera, size = Math.max(1, this.sun.shadow.mapSize.x);
    const texel = (cam.right - cam.left) / size, k = this.keyDir;
    const right = this.snapRight.set(k.z, 0, -k.x), len = right.length();   // (up × toward the light, up being y)
    if (len > 1e-4) {
      right.divideScalar(len);
      const up = this.snapUp.crossVectors(k, right);
      const fx = focus.dot(right), fy = focus.dot(up);
      this.snapped.copy(focus)
        .addScaledVector(right, Math.round(fx / texel) * texel - fx)
        .addScaledVector(up, Math.round(fy / texel) * texel - fy);
    } else this.snapped.copy(focus);
    this.sun.position.copy(this.snapped).addScaledVector(this.keyDir, 600);
    this.sun.target.position.copy(this.snapped);
  }
  private readonly snapRight = new THREE.Vector3();
  private readonly snapUp = new THREE.Vector3();
  private readonly snapped = new THREE.Vector3();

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
    const day = smoothstep(-0.12, 0.15, Math.sin(elevation)), night = 1 - day;
    const elevDeg = elevation * 180 / Math.PI;
    const overcast = this.settings.cloudCover;
    const moon = this.moonAngles(), moonDeg = moon.elevation * 180 / Math.PI;
    this.moonDir.set(Math.cos(moon.elevation) * Math.cos(moon.azimuth), Math.sin(moon.elevation), Math.cos(moon.elevation) * Math.sin(moon.azimuth));
    // Light of the moon: far less than its lit share suggests until it is nearly full.
    const litShare = (1 - Math.cos(2 * Math.PI * this.settings.moonPhase)) / 2, up = litShare ** 1.6 * smoothstep(-1.5, 14, moonDeg);
    this.moonlight = up * smoothstep(-4, -10, elevDeg) * (1 - 0.88 * overcast * overcast);
    {
      const s = this.skyState;
      s.sunDir.value.copy(this.sunDir);
      s.moonDir.value.copy(this.moonDir);
      s.moon.value = up;
      s.night.value = night;
      s.airglow.value = 1 + 5 * this.nightLift;
      // Kept moderate: stronger Mie scattering blows the whole sun side of the sky out to white,
      // hiding both the sun's disc and the clouds.
      s.setAir(1.5 + haze * 2, 0.6 + 1.2 * (1 - day * 0.5), 0.0015 + haze * 0.002);
      // The share of the sky the clouds take up; toward 1 they close over and thicken.
      s.cover.value = overcast > 0 ? overcast * 0.86 + 0.06 + 0.4 * smoothstep(0.7, 1, overcast) : -1;
      s.density.value = 0.45 + overcast * 0.6;
    }
    const isSun = elevDeg > -3;
    this.keyDir.copy(isSun ? this.sunDir : this.moonDir);
    const warm = isSun ? smoothstep(25, 0, elevDeg) : 0.8 * smoothstep(16, 0, moonDeg);
    if (isSun) this.sun.color.setRGB(1, 0.96 - 0.4 * warm, 0.89 - 0.64 * warm);
    else this.sun.color.setRGB(0.66 + 0.3 * warm, 0.79 - 0.05 * warm, 1 - 0.45 * warm);
    this.sunLight = isSun ? 4.1 * smoothstep(-2, 8, elevDeg) * (1 - 0.75 * overcast * overcast) : 0.6 * this.moonlight;
    // No shadows under heavy overcast or while neither sun nor moon gives light (the map would render for nothing).
    // The light keeps its shadow in the shaders: taking it out rebuilds every lit material (a freeze of
    // up to a second at each dusk).
    this.sun.castShadow = this.shadowsEnabled;
    const shadows = overcast < 0.85 && this.sunLight > 0.015;
    this.shadowsNow = shadows;
    this.sun.shadow.intensity = shadows ? 1 : 0;
    // Night: starlight, and what comes of the moon by way of the sky. The brightness setting lifts this soft light, which
    // shows shapes everywhere, rather than only the exposure, which would burn out every lamp first.
    const lift = this.nightLift * night;
    this.skyLight = 0.04 + (0.56 + 0.5 * overcast) * day + 0.17 * this.moonlight + 0.34 * lift;
    // Open sky stays cool in cast shadows. Cloud diffusion neutralises the
    // blue, while the sea returns a soft turquoise fill under overhangs.
    const clear = day * (1 - overcast);
    this.hemi.color.setRGB(0.55 + 0.36 * day - 0.18 * clear, 0.65 + 0.28 * day - 0.08 * clear, 0.85 + 0.15 * day);
    const bounce = day * (0.6 + 0.4 * Math.max(0, this.sunDir.y));
    this.hemi.groundColor.setRGB(0.004 + 0.046 * bounce, 0.012 + 0.125 * bounce, 0.02 + 0.168 * bounce);
    // (A view that takes the fog away, e.g. the dev inspect view, must not stop the frame loop.)
    const fog = (this.scene.fog as THREE.Fog | null) ?? this.spareFog;
    // (Moonlit and brightened haze: the sky's own colour down at the horizon.)
    const g = 0.009 + 0.033 * this.moonlight + 0.04 * lift;
    const dull = overcast * overcast;   // under an overcast the haze is grey
    fog.color.setRGB((0.66 - 0.2 * dull) * day + 0.75 * g * night, (0.76 - 0.26 * dull) * day + 1.15 * g * night, (0.84 - 0.31 * dull) * day + 2.1 * g * night);
    fog.far = this.settings.visibilityKm * 1000 * (1 - 0.6 * this.settings.rain);
    this.night = night;
    // Haze from the eye outward (no clear band): her stern is a little paler than her bow, the
    // aerial perspective that tells the eye how long she is.
    fog.near = 0;
    this.exposure = 0.48 + (0.32 + 0.75 * this.nightLift) * night;
    this.renderer.toneMappingExposure = this.exposure;

    // Re-render into the same target: a new texture each time would make every material in the scene
    // rebuild its bindings (a ≈300 ms freeze per relight, every few seconds at high time scales).
    const target = this.pmrem.fromScene(this.envScene as unknown as THREE.Scene, 0, 0.1, 100, this.envTarget ? { renderTarget: this.envTarget as THREE.CubeRenderTarget } : {});
    this.envTarget = target;
    if (this.scene.environment !== target.texture) this.scene.environment = target.texture;
    // Sky reflections balanced against the sun (the sky map's radiance runs high next to the direct light).
    this.mirrorLight = 0.1 + 0.42 * day + 0.25 * Math.max(this.moonlight, this.nightLift) * night;
  }
}
