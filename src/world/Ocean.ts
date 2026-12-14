import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { G, rng, type Vec3 } from '../core/math';
import { WaveField } from './Waves';
import { staticWater } from './ShipWater';

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL's TypeScript typings fight generic shader code; the node graph is checked when it compiles.
const {
  Fn, Loop, abs, attribute, cameraPosition, clamp, cos, dot, exp, float, frontFacing, int, length, max, min, mix,
  normalize, positionGeometry, positionWorld, pow, reflector, select, sin, sqrt, smoothstep, step, texture,
  transformNormalToView, uniform, uniformArray, varying, vec2, vec3, vec4,
  viewportSharedTexture, viewportDepthTexture, logarithmicDepthToViewZ, screenUV, positionView, cameraNear, cameraFar,
  cameraViewMatrix, cameraProjectionMatrix, floor, fract,
} = TSL as any;

const MAX_COMPONENTS = 64;
/** Wind-sea components added for the eye only (λ ≈ 3–48 m): too short to move a 269 m hull. */
const DETAIL_COMPONENTS = 22;
const RIPPLE_TILE_M = 24;
const FOAM_TILE_M = 41;

/**
 * Camera-centred ocean surface, displaced and shaded on the GPU.
 *
 * Geometry (vertex shader):
 *  - the shared WaveField swell, exactly the sum the hull's hydrostatics use, so the water you see is
 *    the water the ship floats in;
 *  - a render-only wind sea (λ ≈ 3–48 m, from the wind speed) that breaks up the regular swell;
 *  - the ship's own waves: the bow wave piled against the stem, the shoulder trough, the diverging
 *    Kelvin arms and the stern wave, all ∝ U²/2g. A CPU copy (`shipWaveHeight`) keeps the spray on it.
 *
 * Shading (fragment shader), instead of a generic glossy material:
 *  - Fresnel blend of the reflection (a planar mirror of the scene, distorted by the wave normals, so
 *    the hull, the sky and at night every lit porthole shimmer on the water) and the light scattered up
 *    out of the water body;
 *  - sun light through thin wave crests (subsurface scattering, the green-blue glow of a backlit crest);
 *  - whitecaps by wind speed (Monahan's coverage law), foam where the sea meets the hull (stronger with
 *    speed and sea state) and the propellers' wake astern;
 *  - three ripple normal maps at unrelated scales and angles, so no tile repeat shows.
 * The physically based sun glint and shadows still come from the lit material.
 */
/** Hull pieces the sea surface is kept out of (the longest ones once she is in many pieces). */
const OCEAN_PIECES = 4;

export class Ocean {
  mesh: THREE.Mesh;
  private readonly fineSpacing: number;
  private readonly compA: THREE.Vector4[] = [];  // amp, k, dx, dz
  private readonly compP: THREE.Vector4[] = [];  // reduced phase
  private readonly uCount = uniform(0, 'int');
  private readonly uCentre = uniform(new THREE.Vector2());
  private readonly uRipple = uniform(new THREE.Vector3()); // uv offset x, z, normal strength
  private readonly uFoamOff = uniform(new THREE.Vector2());
  /**
   * Hull mask: the sea surface is not drawn inside the hull (it would show through the open decks,
   * holes and the cutaway). World → ship-frame matrices for up to OCEAN_PIECES pieces of hull (the longest), and the ship-frame
   * x where they part (−∞ while whole).
   */
  readonly hullInv = Array.from({ length: OCEAN_PIECES }, () => uniform(new THREE.Matrix4()));
  /** Ship-frame x range of each masked piece ([0, 0] for an unused slot). */
  readonly hullX = Array.from({ length: OCEAN_PIECES }, () => uniform(new THREE.Vector2(-1e9, 1e9)));
  private readonly hullOn = uniform(0);
  private readonly hullRange = uniform(new THREE.Vector3(0, 1, 1)); // xMin, xMax, yMax
  private readonly hullTex = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private halfBreadth: ((x: number, y: number) => number) | null = null;
  private readonly stemX = uniform(0);
  private readonly sternX = uniform(0);

  // ---- Light and sea, set each frame from the environment (see setLight / setShip / setWind) ----
  private readonly uSunDir = uniform(new THREE.Vector3(0, 1, 0));
  private readonly uSunCol = uniform(new THREE.Vector3(1, 1, 1));
  private readonly uSkyCol = uniform(new THREE.Vector3(0.3, 0.4, 0.5));
  private readonly uStars = uniform(0);
  private readonly uHs = uniform(1);
  private readonly uWhitecap = uniform(0);
  private readonly uShipH = uniform(0);       // ship-wave height scale U²/2g · k (m)
  /** Colour of the water about the camera when it is under the surface (which mirrors it). */
  readonly uBelow = uniform(new THREE.Color(0, 0, 0));
  private readonly uHullFoam = uniform(0.2);
  private readonly uWake = uniform(0);
  private readonly uWakeLen = uniform(200);
  /** Broken water along a shore and round icebergs (0: none about). */
  readonly surf = uniform(0);
  private readonly uPlanar = uniform(1);
  private readonly uDistort = uniform(0.04);
  /** Water clarity: the distance (m) at which a dark object under water fades into the blue (Secchi depth). */
  readonly clarity = uniform(22);

  /** Emissive node for the cutaway's faded copy of the sea (see CutawayView.addFade). */
  readonly cutawayEmissive: any;
  /** Planar reflection (rendered once per frame at reduced resolution; see setReflections). */
  readonly reflection: any;
  private reflScale = 0.5;
  private windSpeed = -1;
  private windToDeg = 0;
  private detail: { amp: number; k: number; omega: number; dx: number; dz: number; phase: number }[] = [];

  private radius: number;
  private resolution = 0;
  private shipSpeed = 0;
  private readonly inv0 = new THREE.Matrix4();
  private readonly tmpV = new THREE.Vector3();

  /** Camera-centred grid: dense near the camera, stretching to the horizon. */
  private static grid(n: number, R: number, fine: number): THREE.BufferGeometry {
    const du = 2 / (n - 1);
    const c = fine / (R * du); // linear share so the centre cell == fineSpacing
    const map = (u: number) => Math.sign(u) * R * (c * Math.abs(u) + (1 - c) * Math.abs(u) ** 5);
    const dmap = (u: number) => R * (c + 5 * (1 - c) * Math.abs(u) ** 4) * du;
    const count = n * n;
    const pos = new Float32Array(count * 3);
    const cell = new Float32Array(count);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const u = -1 + i * du, v = -1 + j * du;
        const k = j * n + i;
        pos[k * 3] = map(u);
        pos[k * 3 + 2] = map(v);
        cell[k] = Math.max(dmap(u), dmap(v));
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let p = 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, d = a + n, e = d + 1;
        idx[p++] = a; idx[p++] = d; idx[p++] = b;
        idx[p++] = b; idx[p++] = d; idx[p++] = e;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('cell', new THREE.BufferAttribute(cell, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R * 1.5);
    return geo;
  }

  /** Change the ocean mesh density (graphics setting). Keeps the fine spacing near the camera at its finest. */
  setResolution(n: number) {
    if (n === this.resolution) return;
    this.resolution = n;
    const old = this.mesh.geometry;
    // Same near-field spacing (the grid snaps to it) and horizon; extra vertices go to the middle distance.
    this.mesh.geometry = Ocean.grid(n, this.radius, this.fineSpacing);
    old.dispose();
  }

  constructor(private waves: WaveField, opts: { resolution?: number; radius?: number; fineSpacing?: number } = {}) {
    const n = opts.resolution ?? 256;
    const R = opts.radius ?? 16000;
    const fine = (this.fineSpacing = opts.fineSpacing ?? 2.5);
    const geo = Ocean.grid(n, R, fine);
    this.radius = R;
    this.resolution = n;

    for (let i = 0; i < MAX_COMPONENTS; i++) { this.compA.push(new THREE.Vector4()); this.compP.push(new THREE.Vector4()); }
    const A: any = uniformArray(this.compA, 'vec4');
    const P: any = uniformArray(this.compP, 'vec4');
    const count_ = this.uCount, centre = this.uCentre, ripple = this.uRipple;
    const rng_ = this.hullRange;
    const hullTex: any = texture(this.hullTex);

    // ---------- Vertex stage ----------
    // Wave sum: height and slopes (h, ∂h/∂x, ∂h/∂z) at this vertex.
    const wave: any = Fn(() => {
      const bx = positionGeometry.x, bz = positionGeometry.z;
      const minLen = attribute('cell', 'float').mul(3);
      const acc: any = vec3(0).toVar();
      Loop({ start: int(0), end: count_, type: 'int', condition: '<' }, ({ i }: any) => {
        const a = A.element(i), ph = P.element(i).x;
        const len = float(2 * Math.PI).div(a.y);
        const w = clamp(len.sub(minLen).div(minLen), 0, 1);
        const arg: any = a.y.mul(a.z.mul(bx).add(a.w.mul(bz))).add(ph);
        const amp: any = w.mul(a.x);
        const d: any = amp.mul(a.y).mul(sin(arg)).negate();
        acc.addAssign(vec3(amp.mul(cos(arg)), d.mul(a.z), d.mul(a.w)));
      });
      return acc;
    })();

    // The ship's own waves, in the bow piece's frame (x aft→fwd from the AP, z across).
    // Height in units of uShipH (≈ U²/2g scaled): bow crest, shoulder trough, Kelvin arms, stern wave.
    const shipWave = (wx: any, wz: any): any => {
      const p = this.hullInv[0].mul(vec4(wx, 0, wz, 1));
      const u = clamp(p.x.sub(rng_.x).div(rng_.y.sub(rng_.x)), 0.0005, 0.9995);
      const v = clamp(p.y.div(rng_.z), 0.01, 0.99);
      const half = hullTex.sample(vec2(u, v)).level(0), hb = select(p.z.greaterThan(0), half.r, half.g).mul(16);
      const d = max(abs(p.z).sub(hb), 0);
      const xs = this.stemX.sub(p.x);                       // metres aft of the stem (negative ahead)
      const r = length(vec2(d, min(xs, 0)));
      const crest = exp(r.negate().div(5)).mul(exp(max(xs.sub(3), 0).div(16).pow(2).negate()));
      const trough = exp(d.negate().div(14)).mul(exp(xs.sub(60).div(26).pow(2).negate())).mul(-0.45);
      const sArm = xs.sub(8).mul(0.354);                    // Kelvin angle 19.47°
      const arm = exp(d.sub(sArm).div(xs.mul(0.05).add(2.5)).pow(2).negate())
        .mul(exp(xs.negate().div(220))).mul(step(8, xs)).mul(0.32);
      const xa = p.x.sub(this.sternX);
      const stern = exp(d.negate().div(7)).mul(exp(xa.add(7).div(10).pow(2).negate())).mul(0.3);
      return crest.add(trough).add(arm).add(stern).mul(this.uShipH);
    };
    const shipW: any = Fn(() => {
      const wx = positionGeometry.x.add(centre.x), wz = positionGeometry.z.add(centre.y);
      const e = 0.8;
      const h0 = shipWave(wx, wz);
      const hx = shipWave(wx.add(e), wz);
      const hz = shipWave(wx, wz.add(e));
      return vec3(h0, hx.sub(h0).div(e), hz.sub(h0).div(e));
    })();
    const vWave: any = varying(wave, 'vWave');
    const vShip: any = varying(shipW, 'vShip');
    const vUV = varying(vec2(positionGeometry.x.add(centre.x).add(ripple.x), positionGeometry.z.add(centre.y).add(ripple.y)), 'vRippleXZ');

    const mat = new THREE.MeshPhysicalNodeMaterial({
      color: 0x000000,
      roughness: 0.06,
      metalness: 0.0,
      ior: 1.333,
      envMapIntensity: 0,
      specularIntensity: 1,
    });
    mat.positionNode = vec3(positionGeometry.x.add(centre.x), wave.x.add(shipW.x), positionGeometry.z.add(centre.y));

    // ---------- Fragment stage ----------
    const dist = length(cameraPosition.sub(positionWorld));
    const near = clamp(float(1).sub(dist.div(900)), 0, 1);
    // Three ripple layers at unrelated scales and angles: no visible tile.
    const ripTex = rippleNormalMap();
    const rip = (scale: number, ang: number, w: any) => {
      const c = Math.cos(ang), s = Math.sin(ang);
      const uv = vec2(vUV.x.mul(c).sub(vUV.y.mul(s)), vUV.x.mul(s).add(vUV.y.mul(c))).div(scale);
      const n = texture(ripTex, uv).xyz.mul(2).sub(1);
      // Rotate the slope back into world axes.
      const gx = n.x.div(n.z), gz = n.y.div(n.z);
      return vec2(gx.mul(c).add(gz.mul(s)), gz.mul(c).sub(gx.mul(s))).mul(w);
    };
    const slope = rip(RIPPLE_TILE_M * 2.5, 0.7, float(0.8))
      .add(rip(RIPPLE_TILE_M, 0, float(0.7)))
      .add(rip(RIPPLE_TILE_M * 0.3125, 2.1, near.mul(0.6)))
      .mul(ripple.z);
    const sx = vWave.y.add(vShip.y).add(slope.x);
    const sz = vWave.z.add(vShip.z).add(slope.y);
    const N = normalize(vec3(sx.negate(), 1, sz.negate()));
    mat.normalNode = transformNormalToView(N);

    const V = normalize(cameraPosition.sub(positionWorld));
    const NdV = clamp(dot(N, V), 0, 1);
    const F = float(0.02).add(float(0.98).mul(pow(float(1).sub(NdV), 5)));

    // Reflection: a mirror of the scene about the mean surface, bent by the wave slopes.
    const refl: any = reflector({ resolutionScale: this.reflScale, bounces: false });
    refl.target.rotateX(-Math.PI / 2);
    refl.uvNode = refl.uvNode.add(vec2(N.x, N.z).mul(this.uDistort));
    this.reflection = refl;
    const reflCol = refl.rgb.mul(this.uPlanar);

    // Light scattered up out of the water body (deep North-Atlantic blue), and through thin crests.
    const deep = vec3(0.0035, 0.014, 0.022), scatter = vec3(0.016, 0.075, 0.07);
    const sunUp = max(this.uSunDir.y, 0);
    const upwell = deep.mul(this.uSkyCol.mul(1.6).add(this.uSunCol.mul(sunUp.mul(0.25))));
    const L = this.uSunDir;
    const back = pow(clamp(dot(V, vec3(L.x.negate(), 0.15, L.z.negate()).normalize()), 0, 1), 4);
    const crest = clamp(vWave.x.add(vShip.x).div(max(this.uHs.mul(0.5), 0.25)), 0, 1.5);
    const tilt = float(1).sub(N.y);
    const sss = scatter.mul(this.uSunCol).mul(back.mul(crest.mul(0.7).add(tilt.mul(3))).add(sunUp.mul(0.12)));

    // ---- Foam ----
    const foamTex = foamNoiseMap();
    const fw = positionWorld.xz.add(this.uFoamOff);
    const fn1 = texture(foamTex, fw.div(FOAM_TILE_M)).r;
    const fn2 = texture(foamTex, vec2(fw.y, fw.x.negate()).div(FOAM_TILE_M * 0.27)).r;
    const fnoise = fn1.mul(0.6).add(fn2.mul(0.4));
    // Whitecaps on the steepest, highest crests; coverage by wind (none below ≈ 3 m/s).
    const wcCrest = clamp(vWave.x.div(max(this.uHs.mul(0.6), 0.08)), 0, 1.4).mul(0.55).add(tilt.mul(2.5));
    let foam: any = smoothstep(0.62, 0.9, wcCrest.add(fnoise.mul(0.55)).sub(0.25)).mul(this.uWhitecap);
    // This pixel in each hull piece's frame, and the hull's half-breadth there. Computed once per pixel
    // and shared by the hull foam and the hull mask below (each used to do its own transform + lookup).
    const hullFrame = (inv: any) => {
      const p = inv.mul(vec4(positionWorld, 1)).toVar();
      const u = p.x.sub(rng_.x).div(rng_.y.sub(rng_.x)).toVar();
      const v = p.y.div(rng_.z).toVar();
      const half = hullTex.sample(vec2(clamp(u, 0.0005, 0.9995), clamp(v, 0.01, 0.99)));
      const hb = select(p.z.greaterThan(0), half.r, half.g).mul(16).toVar();   // each side has its own: she may be stove in
      return { p, u, v, hb };
    };
    const hulls = this.hullInv.map((m) => hullFrame(m));
    // Where the sea meets the hull, and astern of her.
    const hullFoam = (h: any, i: number) => {
      const { p, u, v, hb } = h;
      const fwd = i === 0;
      // Only where the piece meets the surface: a sunken (or lifted) piece leaves no foam above it.
      const inX = step(0, u).mul(step(u, 1)).mul(step(-0.15, v)).mul(step(v, 1.15));
      const side = step(this.hullX[i].x, p.x).mul(step(p.x, this.hullX[i].y));
      const d = max(abs(p.z).sub(hb), 0);
      const band = exp(d.negate().div(1.6)).mul(inX).mul(side)
        // Nothing is left to break on where she has been crushed away.
        .mul(max(step(this.uCrushed, 0.5), step(0.02, hb)));
      const bowBoost = smoothstep(0.75, 0.97, u).mul(1.5).add(1);
      let f: any = smoothstep(0.25, 0.7, fnoise.add(band.mul(0.35))).mul(band).mul(this.uHullFoam).mul(bowBoost);
      if (fwd) {
        // Wake: a widening, fading lane of broken water from the screws.
        const xa = this.sternX.sub(p.x);
        const width = xa.mul(0.13).add(13);
        const lane = smoothstep(width, width.mul(0.35), abs(p.z)).mul(smoothstep(-2, 10, xa))
          .mul(exp(xa.negate().div(this.uWakeLen))).mul(this.uWake);
        f = max(f, smoothstep(0.3, 0.75, fnoise.add(lane.mul(0.3))).mul(lane));
      }
      return f;
    };
    foam = max(foam, hulls.map((h, i) => hullFoam(h, i)).reduce((a: any, b: any) => max(a, b)).mul(this.hullOn));
    // The bow wave breaks white along its crest.
    foam = max(foam, smoothstep(0.45, 0.8, vShip.x.div(max(this.uShipH, 0.05)).add(fnoise.mul(0.35)).sub(0.1))
      .mul(smoothstep(0.15, 0.6, this.uShipH)));
    foam = clamp(foam, 0, 1);

    // Looking into the water: what lies under the surface (the hull below the waterline, sinking
    // wreckage) shows through, bent by the waves and fading with the path length through the water.
    // Red is absorbed first (pure-water absorption ≈ 0.45 /m red, 0.07 green, 0.03 blue), and the
    // milky in-scattering of a clear ocean hides everything by about the Secchi depth.
    const viewZ = positionView.z;                       // negative, metres
    const uvR = screenUV.add(vec2(N.x, N.z).mul(0.035).mul(near));
    const zR = logarithmicDepthToViewZ(viewportDepthTexture(uvR).x, cameraNear, cameraFar);
    // Never refract in something that sits in front of the water (it would smear above the surface).
    const uvT = select(zR.lessThan(viewZ), uvR, screenUV);
    const zT = logarithmicDepthToViewZ(viewportDepthTexture(uvT).x, cameraNear, cameraFar);
    const path = max(viewZ.sub(zT), 0).div(max(NdV, 0.25));
    const k = float(1.7).div(max(this.clarity, 1));    // ≈ fully faded (e^-1.7) at the Secchi depth
    const absorb = exp(path.negate().mul(vec3(0.26, 0.06, 0.03).add(k)));
    const seen = viewportSharedTexture(uvT).rgb.mul(absorb);
    const body = seen.add(upwell.mul(float(1).sub(exp(path.negate().mul(k))))).add(sss);
    // Where what stands in the water comes up through it, the sea breaks white.
    const shoal = path.mul(NdV).mul(NdV).div(this.uHs.mul(0.45).add(0.35)), breaks = exp(shoal.negate()).mul(step(dist, 5000));
    const surf = smoothstep(0.35, 0.8, fnoise.mul(0.75).add(breaks.mul(0.55)).sub(0.1)).mul(smoothstep(0.02, 0.5, breaks)).mul(this.surf);
    const water = mix(body.mul(float(1).sub(F)).add(reflCol.mul(F)), this.uSkyCol.mul(0.3).add(this.uSunCol.mul(sunUp.mul(0.22))), surf);
    // From below: Snell's window. Within 48.6° of straight up the line of sight is bent out into the air (the whole
    // sky, the sun and whatever stands above the water are squeezed into that circle, its edge broken up by the
    // waves); outside it the surface is a mirror of the dark water.
    const I = V.negate(), along = dot(I, N);
    const tan = I.sub(N.mul(along)).mul(1.333), sin2 = dot(tan, tan);
    const cosT = sqrt(max(float(1).sub(sin2), 0));
    const air = tan.add(N.mul(cosT));
    const through = step(sin2, 1).mul(float(1).sub(pow(float(1).sub(cosT), 5)));
    const toSun = max(dot(air, L), 0);
    const skyAbove = this.uSkyCol.mul(mix(vec3(0.85, 1.2, 1.3), vec3(0.3, 0.72, 1.0), sqrt(clamp(air.y, 0, 1))))
      .add(this.uSunCol.mul(pow(toSun, 900).mul(6).add(pow(toSun, 30).mul(0.25))));
    // (What is behind the surface has been drawn by now; the backdrop leaves no depth.) What the bent ray meets is found
    // by steps: as far along it as what stands behind the surface there, then again from where that is seen.
    const airV = cameraViewMatrix.mul(vec4(air, 0)).xyz.toVar(), fwd = max(airV.z.negate(), 0.12);
    const seenAt = (s: any) => { const c = cameraProjectionMatrix.mul(vec4(positionView.add(airV.mul(s)), 1)); return vec2(c.x.div(c.w).mul(0.5).add(0.5), float(0.5).sub(c.y.div(c.w).mul(0.5))); };
    const behind = (z: any) => select(z.greaterThan(-1500), clamp(viewZ.sub(z).div(fwd), 0.5, 400), float(60));
    let far: any = behind(zT).toVar();
    for (let i = 0; i < 4; i++) far = mix(far, behind(logarithmicDepthToViewZ(viewportDepthTexture(seenAt(far)).x, cameraNear, cameraFar)), 0.55).toVar();
    const uv2 = seenAt(far).toVar(), z2 = logarithmicDepthToViewZ(viewportDepthTexture(uv2).x, cameraNear, cameraFar).toVar();
    const inView = step(abs(uv2.x.sub(0.5)), 0.5).mul(step(abs(uv2.y.sub(0.5)), 0.5));
    const stands = step(-1500, z2).mul(step(z2, viewZ)).mul(inView);
    // Stars, on a clear night: the flat sea of 1912 had them all in its window.
    const cell = air.mul(95), id = floor(cell), h = fract(sin(dot(id, vec3(12.99, 78.23, 37.72))).mul(43758.5)), off = fract(cell).sub(0.5);
    const star = step(0.985, h).mul(smoothstep(0.22, 0.05, length(off))).mul(fract(h.mul(977)).mul(0.5).add(0.12)).mul(this.uStars);
    const above = mix(skyAbove.add(star), viewportSharedTexture(uv2).rgb, stands);
    // The mirror shows the water below: darker the steeper the look, so the ripples show in it.
    const mirror = this.uBelow.mul(mix(1, 0.4, smoothstep(0.02, 0.6, along)));
    const under = mix(mirror, above, through).mul(float(1).sub(foam.mul(0.45)));
    mat.emissiveNode = select(frontFacing, water.mul(float(1).sub(foam)), under);
    // The cutaway's faded sea: no mirror or see-through pass (it is itself see-through).
    this.cutawayEmissive = select(frontFacing, upwell.add(sss).mul(float(1).sub(F)).add(this.uSkyCol.mul(F).mul(0.5)).mul(float(1).sub(foam)), under);
    // (Lit from above only: from below it is all in `under`.)
    mat.colorNode = select(frontFacing, vec3(0.85, 0.88, 0.9).mul(foam), vec3(0));
    mat.roughnessNode = mix(float(0.05).add(float(1).sub(near).mul(0.08)), float(0.85), foam);
    mat.specularIntensityNode = select(frontFacing, float(1).sub(foam), float(0));
    {
      const inside = (h: any, i: number) => {
        const { p, u, v, hb } = h;
        const inX = u.greaterThan(0).and(u.lessThan(1)).and(v.greaterThan(0)).and(v.lessThan(1));
        const side = p.x.greaterThanEqual(this.hullX[i].x).and(p.x.lessThan(this.hullX[i].y));
        return inX.and(side).and(abs(p.z).lessThan(hb.sub(0.03)));
      };
      const any = hulls.map((h, i) => inside(h, i)).reduce((a: any, b: any) => a.or(b));
      mat.maskNode = any.and(this.hullOn.greaterThan(float(0.5))).not();
    }
    // Drawn after the opaque scene, so it can see (refract) what is under the surface.
    mat.transparent = true;
    mat.depthWrite = true;
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = -1;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.add(refl.target);
  }

  /**
   * Planar reflections: 0 = off (sky reflection from the environment map instead), otherwise the
   * reflection buffer's size as a fraction of the screen.
   */
  setReflections(scale: number) {
    const on = scale > 0;
    this.reflScale = scale;
    this.reflection.reflector.resolutionScale = on ? scale : 0.05;
    this.uPlanar.value = on ? 1 : 0;
    (this.mesh.material as THREE.MeshPhysicalMaterial).envMapIntensity = on ? 0 : 1;
    // Turned away from every camera, the mirror skips its render pass entirely.
    this.reflection.target.rotation.set(on ? -Math.PI / 2 : Math.PI / 2, 0, 0);
  }

  /** Light from the environment: sun direction and colour (× intensity), sky light, night 0…1. */
  setLight(sunDir: THREE.Vector3, sun: THREE.Color, sunIntensity: number, sky: THREE.Color, skyIntensity: number, stars = 0) {
    this.uStars.value = stars;
    this.uSunDir.value.copy(sunDir);
    this.uSunCol.value.set(sun.r, sun.g, sun.b).multiplyScalar(sunIntensity);
    this.uSkyCol.value.set(sky.r, sky.g, sky.b).multiplyScalar(skyIntensity);
  }

  /**
   * The ship's speed through the water (m/s, + ahead) and how far she is still a ship under way
   * (1 whole and on an even keel … 0 broken, or standing on end). Her own waves and the wake are
   * drawn in the whole ship's frame, so a broken or upended hull must not have them: they would lie
   * on open water where her bow or stern used to be.
   */
  setShip(speed: number, underWay: number, dt: number) {
    if (!staticWater.on) underWay = 0;
    this.shipSpeed = speed;
    const U = Math.max(0, speed);
    const ease = 1 - Math.exp(-dt / 1.5);
    const to = (u: { value: number }, v: number) => { u.value += (v - u.value) * ease; };
    // Bow-wave height ≈ 0.4 · U²/2g (≈ 2.6 m at 22 kn).
    to(this.uShipH, underWay * 0.4 * (U * U) / (2 * G));
    // The wake trails astern of a ship going ahead; going astern the wash runs forward along her sides (see Effects).
    to(this.uWake, underWay * Math.min(1, U / 3));
    this.uWakeLen.value = 40 + 22 * U;
  }

  /** Wind (m/s and the direction it blows toward, degrees clockwise from +x): wind sea and whitecaps. */
  setWind(speed: number, towardDeg: number) {
    const U = Math.max(0, speed);
    // Whitecap coverage (Monahan & O'Muircheartaigh 1980): W = 3.84·10⁻⁶ U^3.41 — 1 % at 10 m/s.
    const W = 3.84e-6 * Math.pow(U, 3.41);
    this.uWhitecap.value = Math.min(1, W * 40);
    if (Math.abs(U - this.windSpeed) < 0.25 && Math.abs(towardDeg - this.windToDeg) < 3) return;
    this.windSpeed = U;
    this.windToDeg = towardDeg;
    this.detail = [];
    if (U < 0.3) return;
    // Pierson–Moskowitz wind sea for this wind, kept to the short end (λ 3–48 m).
    const rand = rng(77);
    const wp = (0.877 * G) / U;
    const S = (w: number) => ((0.0081 * G * G) / w ** 5) * Math.exp(-1.25 * (wp / w) ** 4);
    const kMin = (2 * Math.PI) / 48, kMax = (2 * Math.PI) / 3;
    const ratio = Math.pow(kMax / kMin, 1 / DETAIL_COMPONENTS);
    for (let i = 0; i < DETAIL_COMPONENTS; i++) {
      const k0 = kMin * ratio ** i, k1 = k0 * ratio;
      const k = Math.sqrt(k0 * k1) * (0.95 + 0.1 * rand());
      const w0 = Math.sqrt(G * k0), w1 = Math.sqrt(G * k1), w = Math.sqrt(G * k);
      // Steepness capped so short waves never fold over.
      const amp = Math.min(Math.sqrt(2 * S(w) * (w1 - w0)), 0.06 / k);
      const dir = ((towardDeg + (rand() * 2 - 1) * 55) * Math.PI) / 180;
      this.detail.push({ amp, k, omega: w, dx: Math.cos(dir), dz: Math.sin(dir), phase: rand() * Math.PI * 2 });
    }
  }

  /** Hull half-breadth table (x × y) for the mask; halfBreadth in metres (< 16). */
  setHullMask(halfBreadth: (x: number, y: number) => number, xMin: number, xMax: number, yMax: number) {
    const W = 512, H = 64;
    const data = new Uint8Array(W * H * 4);
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const x = xMin + ((i + 0.5) / W) * (xMax - xMin), y = ((j + 0.5) / H) * yMax;
        const v = Math.max(0, Math.min(255, Math.round((halfBreadth(x, y) / 16) * 255)));
        data[(j * W + i) * 4] = data[(j * W + i) * 4 + 1] = v; data[(j * W + i) * 4 + 3] = 255;
      }
    }
    this.hullTex.image = { data, width: W, height: H };
    this.hullTex.magFilter = this.hullTex.minFilter = THREE.LinearFilter;
    this.hullTex.needsUpdate = true;
    this.hullRange.value.set(xMin, xMax, yMax);
    this.hullOn.value = 1;
    this.halfBreadth = halfBreadth;
    this.stemX.value = xMax - 2;
    this.sternX.value = xMin + 1;
    this.asBuilt = data.slice();
  }
  private asBuilt: Uint8Array | null = null;
  private readonly uCrushed = uniform(0);
  private maskFor = 0;
  private maskAt = 0;

  /** The sea closes in where she has been crushed (a few times a second while it goes on). */
  followCrush(c: { version: number; crumpled: boolean; at(p: Vec3, out: Vec3): Vec3 }) {
    if (c.version === this.maskFor || !this.asBuilt || !this.halfBreadth || performance.now() - this.maskAt < 250) return;
    this.maskFor = c.version;
    this.maskAt = performance.now();
    const { data, width: W, height: H } = this.hullTex.image as unknown as { data: Uint8Array; width: number; height: number };
    const { x: x0, y: x1, z: yMax } = this.hullRange.value, p = { x: 0, y: 0, z: 0 }, u = { x: 0, y: 0, z: 0 };
    let stem = x1 - 2;
    if (!c.crumpled) data.set(this.asBuilt);
    else {
      for (let i = 0; i < data.length; i += 4) data[i] = data[i + 1] = 0;
      stem = x0;
      // Every bit of the side, put where it has been pushed to.
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const hb = (this.asBuilt[(j * W + i) * 4] / 255) * 16;
        if (hb <= 0) continue;
        for (let side = 0; side < 2; side++) {
          p.x = x0 + ((i + 0.5) / W) * (x1 - x0); p.y = ((j + 0.5) / H) * yMax; p.z = side ? -hb : hb;
          c.at(p, u);
          const z = side ? hb - u.z : hb + u.z, fi = ((p.x + u.x - x0) / (x1 - x0)) * W - 0.5, fj = ((p.y + u.y) / yMax) * H - 0.5;
          if (z <= 0) continue;
          if (p.y > 8 && p.y < 12) stem = Math.max(stem, p.x + u.x);
          const v = Math.min(255, Math.round((z / 16) * 255));
          // (Where it has not moved fi and fj are whole: one place. Elsewhere, all it lies between, so no gaps open.)
          for (let a = Math.floor(fj + 1e-3); a <= Math.ceil(fj - 1e-3); a++) for (let b = Math.floor(fi + 1e-3); b <= Math.ceil(fi - 1e-3); b++) {
            if (a < 0 || a >= H || b < 0 || b >= W) continue;
            const o = (a * W + b) * 4 + side;
            if (data[o] < v) data[o] = v;
          }
        }
      }
    }
    this.uCrushed.value = c.crumpled ? 1 : 0;
    this.stemX.value = Math.min(stem, x1 - 2);
    this.hullTex.needsUpdate = true;
  }

  /** Each frame: world matrices of the (interpolated) hull pieces, and where they part. */
  setHullPose(pieces: { m: THREE.Matrix4; xa: number; xb: number }[]) {
    // The bow-most piece (the whole ship before she breaks) always; then the longest of the rest.
    const rest = pieces.slice(1).sort((a, b) => (b.xb - b.xa) - (a.xb - a.xa));
    const shown = [pieces[0], ...rest].slice(0, OCEAN_PIECES);
    const one = pieces.length === 1;
    for (let i = 0; i < OCEAN_PIECES; i++) {
      const pc = shown[i];
      this.hullInv[i].value.copy((pc ?? pieces[0]).m).invert();
      // The ends of the ship reach past her range (stem, counter): open-ended there.
      if (!pc) this.hullX[i].value.set(0, 0);
      else this.hullX[i].value.set(one || pc.xa <= this.sternX.value ? -1e9 : pc.xa, one || pc === pieces[0] ? 1e9 : pc.xb);
    }
    this.inv0.copy(this.hullInv[0].value);
  }

  /** CPU copy of the ship-wave height the vertex shader adds at world (x, z) (for spray and foam). */
  shipWaveHeight(x: number, z: number): number {
    const H = this.uShipH.value;
    if (H < 0.01 || !this.halfBreadth) return 0;
    const p = this.tmpV.set(x, 0, z).applyMatrix4(this.inv0);
    const r = this.hullRange.value;
    const px = Math.min(Math.max(p.x, r.x), r.y), py = Math.min(Math.max(p.y, 0), r.z);
    const d = Math.max(Math.abs(p.z) - this.halfBreadth(px, py), 0);
    const xs = this.stemX.value - p.x;
    const rr = Math.hypot(d, Math.min(xs, 0));
    const crest = Math.exp(-rr / 5) * Math.exp(-((Math.max(xs - 3, 0) / 16) ** 2));
    const trough = -0.45 * Math.exp(-d / 14) * Math.exp(-(((xs - 60) / 26) ** 2));
    const sArm = (xs - 8) * 0.354;
    const arm = xs >= 8 ? 0.32 * Math.exp(-(((d - sArm) / (xs * 0.05 + 2.5)) ** 2)) * Math.exp(-xs / 220) : 0;
    const xa = p.x - this.sternX.value;
    const stern = 0.3 * Math.exp(-d / 7) * Math.exp(-(((xa + 7) / 10) ** 2));
    return (crest + trough + arm + stern) * H;
  }

  update(cameraX: number, cameraZ: number, t: number) {
    const s = this.fineSpacing;
    const cx = Math.round(cameraX / s) * s;
    const cz = Math.round(cameraZ / s) * s;
    this.uCentre.value.set(cx, cz);
    // Ripple detail drifts with the waves; strength follows the wind and the sea state.
    const hs = this.waves.state.significantHeight;
    this.uHs.value = hs;
    const dir = (this.waves.state.directionDeg * Math.PI) / 180;
    const drift = t * 0.6;
    const ox = Math.cos(dir) * drift, oz = Math.sin(dir) * drift;
    // Keep the ripple and foam textures fixed to the map across floating-origin shifts (mod one tile).
    const o = this.waves.origin;
    const rox = o.x % (RIPPLE_TILE_M * 100), roz = o.z % (RIPPLE_TILE_M * 100);
    const wind = Math.max(this.windSpeed, 0);
    const ns = Math.min(0.9, 0.03 + wind * 0.05 + hs * 0.05);
    this.uRipple.value.set(rox - ox, roz - oz, ns);
    this.uFoamOff.value.set(o.x % (FOAM_TILE_M * 100), o.z % (FOAM_TILE_M * 100));
    this.uHullFoam.value = !staticWater.on ? 0 : Math.min(1, 0.1 + Math.abs(this.shipSpeed) * 0.09 + hs * 0.1);
    // Wave slopes bend the mirror image more when the sea is rough.
    this.uDistort.value = 0.025 + Math.min(0.05, hs * 0.012 + wind * 0.002);
    const comps = this.waves.comps;
    const nc = Math.min(MAX_COMPONENTS, comps.length);
    const TWO_PI = Math.PI * 2;
    for (let i = 0; i < nc; i++) {
      const c = comps[i];
      this.compA[i].set(c.amp, c.k, c.dx, c.dz);
      // Same argument as WaveField.height(): k(dx·x + dz·z) − ωt + φ, with x = cx + local.
      this.compP[i].x = (c.k * (c.dx * cx + c.dz * cz) - c.omega * t + c.phase) % TWO_PI;
    }
    // Render-only wind sea, fixed to the map (the origin enters its phase explicitly).
    let m = nc;
    for (const c of this.detail) {
      if (m >= MAX_COMPONENTS) break;
      this.compA[m].set(c.amp, c.k, c.dx, c.dz);
      this.compP[m].x = (c.k * (c.dx * (cx + o.x) + c.dz * (cz + o.z)) - c.omega * t + c.phase) % TWO_PI;
      m++;
    }
    this.uCount.value = m;
  }
}

/**
 * Seamlessly tiling normal map of short wind ripples (capillary/gravity waves under ~5 m),
 * the waves too short for the displaced grid. Built from integer wave vectors so it tiles exactly.
 */
function rippleNormalMap(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const waves: { kx: number; kz: number; a: number; p: number }[] = [];
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 90; i++) {
    const m = 1 + Math.floor(rand() * 22);
    const ang = rand() * Math.PI * 2;
    const kx = Math.round(Math.cos(ang) * m), kz = Math.round(Math.sin(ang) * m);
    if (kx === 0 && kz === 0) continue;
    const kmag = Math.hypot(kx, kz);
    waves.push({ kx, kz, a: 0.9 / kmag ** 1.6, p: rand() * Math.PI * 2 });
  }
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = (i / size) * Math.PI * 2, v = (j / size) * Math.PI * 2;
      let sx = 0, sz = 0;
      for (const w of waves) {
        const c = Math.cos(w.kx * u + w.kz * v + w.p) * w.a;
        sx += -w.kx * c * 0.22;
        sz += -w.kz * c * 0.22;
      }
      const il = 1 / Math.sqrt(sx * sx + sz * sz + 1);
      const o = (j * size + i) * 4;
      data[o] = Math.round((sx * il * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((sz * il * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((il * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Tiling foam pattern: ridged value-noise octaves (streaky, cellular-looking), 0…1. */
function foamNoiseMap(size = 256): THREE.DataTexture {
  const rand = rng(4242);
  const lattice = (n: number) => {
    const g = new Float32Array(n * n);
    for (let i = 0; i < g.length; i++) g[i] = rand();
    return (x: number, y: number) => {
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const at = (a: number, b: number) => g[(((b % n) + n) % n) * n + (((a % n) + n) % n)];
      return (at(xi, yi) * (1 - sx) + at(xi + 1, yi) * sx) * (1 - sy) + (at(xi, yi + 1) * (1 - sx) + at(xi + 1, yi + 1) * sx) * sy;
    };
  };
  const octaves = [4, 8, 16, 32, 64].map((n) => ({ n, f: lattice(n) }));
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let v = 0, w = 0, a = 1;
      for (const o of octaves) {
        const s = o.f((i / size) * o.n, (j / size) * o.n);
        v += (1 - Math.abs(s * 2 - 1)) * a; // ridged: thin bright filaments like foam lacing
        w += a; a *= 0.55;
      }
      const c = Math.round(Math.max(0, Math.min(1, (v / w - 0.35) * 1.8)) * 255);
      const o = (j * size + i) * 4;
      data[o] = data[o + 1] = data[o + 2] = c; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
