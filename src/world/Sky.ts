import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { noiseMap } from '../render/Textures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const { abs, acos, cameraPosition, clamp, cos, dot, exp, float, max, min, mix, modelViewProjection, normalize, positionWorld, pow, smoothstep, sqrt, step, texture, uniform, vec2, vec3, vec4, Fn } = TSL as any;

/** Apparent radius of the moon (rad): about twice life, which is how big it feels in a picture. */
const MOON_RADIUS = 0.0095;

/**
 * What the sky shows, shared by every copy of it (the one drawn and the one baked into the reflection map).
 * Filled in by Environment.
 */
export class SkyState {
  readonly sunDir = uniform(new THREE.Vector3(0, 1, 0));
  readonly moonDir = uniform(new THREE.Vector3(0, -1, 0));
  /** Share of the moon's disc that is lit × how bright it stands (0: new moon, or below the horizon). */
  readonly moon = uniform(0);
  readonly night = uniform(0);
  /** Glow of the sky itself at night: starlight, and what the night-brightness setting adds. */
  readonly airglow = uniform(1);
  readonly cover = uniform(0.2);
  readonly density = uniform(0.6);
  /** Where the wind has carried the clouds to (in cloud tiles). */
  readonly drift = uniform(new THREE.Vector2());
  readonly mieG = uniform(0.76);
  readonly betaR = uniform(new THREE.Vector3());
  readonly betaM = uniform(new THREE.Vector3());
  readonly sunE = uniform(0);

  /** The daylight sky for this sun and this much haze (scattering after Preetham, Shirley & Smits 1999, as in three.js' SkyMesh). */
  setAir(turbidity: number, rayleigh: number, mie: number) {
    const y = THREE.MathUtils.clamp(this.sunDir.value.y, -1, 1);
    this.sunE.value = 1000 * Math.max(0, 1 - Math.exp(-((1.6110731556870734 - Math.acos(y)) / 1.5)));
    this.betaR.value.set(5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5).multiplyScalar(rayleigh);
    this.betaM.value.set(1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14).multiplyScalar(0.434 * 0.2 * turbidity * 1e-17 * mie);
  }

  /** Cloud in this direction: how much of it (0: none). `at` moves the look along the cloud layer. */
  cloud(dir: any, at: any = vec2(0), sample: (uv: any) => any = (uv) => texture(noiseMap(), uv)): any {
    // A layer over a curved sea: it closes up toward the horizon, but never without end.
    const p = dir.xz.div(max(dir.y, 0).add(0.07)).mul(0.075).add(at).add(this.drift);
    const big = sample(p), fine = sample(p.mul(3.7).add(this.drift.mul(1.3))), region = sample(p.mul(0.21)).b;
    const wisp = sample(p.mul(11.3).sub(this.drift.mul(2)));
    const n = big.r.mul(0.6).add(fine.g.mul(0.2)).add(fine.a.mul(0.1)).add(wisp.r.mul(0.1)).add(region.sub(0.5).mul(0.35));
    return max(n.sub(float(1).sub(this.cover)), 0);
  }
  /** How solid that cloud is, 0…1. */
  solid(depth: any, dir: any): any {
    // (Thin at the rim.)
    const d = depth.mul(depth).div(depth.add(0.07));
    return float(1).sub(exp(d.mul(this.density).mul(-13))).mul(max(smoothstep(0, 0.06, dir.y), smoothstep(0.85, 1.1, this.cover)));
  }
}

/**
 * The sky: daylight scattering, the sun's disc, the moon with its phase, the Milky Way, and a layer of cloud lit by
 * whichever of sun and moon is up (each cloud is sampled again toward the light, so it has a bright side and a dark one).
 * `discs` off for the copy baked into the reflection map: the sun and moon light rough surfaces directly, and their
 * tiny bright discs would only smear over it.
 */
export function makeSky(s: SkyState, scale: number, discs: boolean): THREE.Mesh {
  const mat = new THREE.NodeMaterial();
  mat.side = THREE.BackSide;
  mat.depthWrite = false;
  mat.fog = false;
  mat.vertexNode = Fn(() => { const p = modelViewProjection.toVar(); p.z.assign(p.w); return p; })();

  const dir = normalize(positionWorld.sub(cameraPosition)).toVar();
  const up = max(dir.y, 0);
  // ---- Daylight ----
  const zen = acos(up), air = float(1).div(cos(zen).add(pow(float(93.885).sub(zen.mul(180 / Math.PI)), -1.253).mul(0.15))).toVar();
  const Fex = exp(s.betaR.mul(air.mul(8400)).add(s.betaM.mul(air.mul(1250))).negate()).toVar();
  const cosS = dot(dir, s.sunDir).toVar(), c = cosS.mul(0.5).add(0.5);
  const hg = (g: any, cs: any) => float(1).sub(g.mul(g)).div(pow(float(1).add(g.mul(g)).sub(g.mul(cs).mul(2)), 1.5));
  const bR = s.betaR.mul(c.mul(c).add(1).mul(0.05968310365946075)), bM = s.betaM.mul(hg(s.mieG, cosS).mul(0.07957747154594767));
  const ratio = bR.add(bM).div(s.betaR.add(s.betaM)).mul(s.sunE);
  const dayRaw = pow(ratio.mul(vec3(1).sub(Fex)), vec3(1.5))
    .mul(mix(vec3(1), sqrt(ratio.mul(Fex)), clamp(pow(float(1).sub(s.sunDir.y), 5), 0, 1))).mul(0.04).toVar();
  // The model runs far too bright toward the horizon, which burnt out to plain white: held back as film would.
  const day = dayRaw.div(dot(dayRaw, vec3(0.25, 0.5, 0.25)).mul(0.42).add(1)).toVar();

  // ---- Night ----
  const cosM = dot(dir, s.moonDir).toVar(), low = pow(float(1).sub(up), 3);
  const haze = exp(vec3(0.02, 0.055, 0.13).mul(min(air, 14)).negate());   // reddens what stands low
  const moonlit = vec3(0.016, 0.027, 0.05).mul(low.mul(1.3).add(0.6)).add(vec3(0.02, 0.023, 0.027).mul(hg(float(0.86), cosM).mul(0.1))).mul(s.moon);
  // (The plane of the Galaxy stands well up in an April night.)
  const gal = dot(dir, vec3(0.42, -0.35, 0.837)), dust = texture(noiseMap(), dir.xz.mul(0.8).add(dir.y.mul(0.55))).toVar();
  const milky = exp(gal.mul(gal).mul(-22)).mul(smoothstep(0.1, 1.0, dust.r).mul(0.8).add(0.2)).mul(float(1).sub(smoothstep(0.35, 1.1, dust.g).mul(exp(gal.mul(gal).mul(-90))).mul(0.75)));
  const glow = vec3(0.0032, 0.0045, 0.0075).mul(low.mul(1.2).add(0.7)).add(vec3(0.0125, 0.0128, 0.0145).mul(milky).mul(float(1).sub(s.moon.mul(0.75)))).mul(s.airglow);
  const sky = day.add(glow.add(moonlit).mul(s.night)).add(vec3(0.0001, 0.0002, 0.0004)).toVar();

  // ---- Discs ----
  let bright: any = vec3(0);
  if (discs) {
    const sun = clamp(cosS.sub(0.9999566769464484).mul(50000), 0, 1).mul(step(-0.02, dir.y));
    bright = min(Fex.mul(s.sunE), 80).mul(760).mul(sun);
    // The moon is a ball: the part turned to the sun is bright, the rest shows faintly by the light of the earth.
    const mR = normalize(vec3(s.moonDir.z.negate(), 0, s.moonDir.x).add(vec3(1e-5, 0, 0))), mU = s.moonDir.cross(mR).negate();
    const q = vec2(dot(dir, mR), dot(dir, mU)).div(MOON_RADIUS).toVar(), r2 = dot(q, q);
    const n = mR.mul(q.x).add(mU.mul(q.y)).sub(s.moonDir.mul(sqrt(max(float(1).sub(r2), 0))));
    const lit = smoothstep(-0.06, 0.22, dot(n, s.sunDir)), face = texture(noiseMap(), q.mul(0.085).add(vec2(0.31, 0.62))).level(1.5);
    const maria = smoothstep(0.35, 0.75, face.r.mul(0.8).add(face.g.mul(0.2))).mul(0.45);
    const disc = smoothstep(1.03, 0.94, sqrt(r2)).mul(step(0, cosM)).mul(smoothstep(-0.02, 0.0, dir.y));
    bright = bright.add(vec3(1.5, 1.42, 1.25).mul(float(1).sub(maria)).mul(lit.mul(mix(0.22, 1, s.night)).add(s.night.mul(0.012))).mul(haze).mul(disc));
  }

  // ---- Clouds ----
  const tone = texture(noiseMap(), dir.xz.div(up.add(0.16)).mul(0.1).add(s.drift)).g;
  const depth = s.cloud(dir).toVar(), alpha = s.solid(depth, dir).toVar();
  const useMoon = step(s.sunDir.y, -0.05), L = normalize(mix(s.sunDir, s.moonDir, useMoon));
  // Toward the light along the layer: the lower it stands, the more cloud its light has come through.
  const toL = L.xz.div(abs(L.y).add(0.35)).mul(0.011);
  const inWay = s.cloud(dir, toL).add(s.cloud(dir, toL.mul(2.6)).mul(0.8));
  const lit = exp(inWay.mul(-5)).mul(0.72).add(exp(inWay.mul(-1.2)).mul(0.28));
  const base = float(1).sub(smoothstep(0.1, 0.75, depth).mul(0.55));      // thick cloud is dark underneath
  const edge = alpha.mul(float(1).sub(alpha)).mul(4);
  // (High sun, white cloud: only a low one reddens it.)
  const tint = mix(Fex, vec3(dot(Fex, vec3(0.2, 0.5, 0.3))).mul(vec3(1, 1, 0.98)), smoothstep(0.05, 0.4, s.sunDir.y).mul(0.95));
  const sunPart = tint.mul(s.sunE).mul(0.0088).mul(smoothstep(-0.06, 0.2, s.sunDir.y)).mul(lit.mul(base).add(clamp(hg(float(0.72), cosS), 0, 8).mul(edge.mul(0.16).add(0.03))));
  const moonPart = vec3(0.095, 0.113, 0.142).mul(s.moon).mul(sqrt(haze)).mul(lit.mul(base).add(clamp(hg(float(0.72), cosM), 0, 8).mul(edge.mul(0.3).add(0.06)))).mul(s.night);
  // Light that has found its way down through it, the same from all sides: all there is under an overcast, and without colour.
  const through = vec3(0.94, 0.98, 1).mul(s.sunE.mul(0.0088)).mul(exp(depth.mul(-1.5)).mul(0.24)).mul(smoothstep(-0.1, 0.25, s.sunDir.y)).mul(tone.add(0.5));
  const grey = smoothstep(0.75, 1.1, s.cover), dayAmbient = mix(dot(day, vec3(0.33)).mul(0.5).add(day.mul(0.35)).mul(base), vec3(dot(day, vec3(0.33))).mul(0.3), grey).add(through);
  // Under an unbroken overcast nothing of the blue sky is left to see, nor of its colour in between.
  const open = mix(sky, vec3(dot(day, vec3(0.33))).mul(vec3(0.5, 0.52, 0.54)).add(glow.add(moonlit).mul(s.night)), grey).toVar();
  const cloud = dayAmbient.add(sunPart).add(moonPart).add(glow.mul(s.night).mul(0.75));
  const behind = open.add(bright.mul(float(1).sub(alpha)));
  const seen = mix(behind, mix(open, cloud, Fex.mul(0.5).add(0.5).add(s.night).add(grey).min(1)), alpha);
  // What she mirrors from below the horizon is sea, not more sky: the dark under every curve that makes paint and steel read as solid.
  mat.colorNode = vec4(discs ? seen : mix(seen.mul(vec3(0.075, 0.115, 0.14)), seen, smoothstep(-0.14, 0.012, dir.y)), 1);

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  mesh.scale.setScalar(scale);
  mesh.frustumCulled = false;
  return mesh;
}
