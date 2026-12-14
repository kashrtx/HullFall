import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { G, rng, type Vec3 } from '../core/math';
import { WaveField } from './Waves';
import { staticWater } from './ShipWater';
import type { WaterSim } from './WaterSim';
import { foamMap, noiseMap, rippleNormalMap } from '../render/Textures';

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL's TypeScript typings fight generic shader code; the node graph is checked when it compiles.
const {
  Fn, If, Loop, abs, attribute, cameraPosition, clamp, cos, dot, exp, float, frontFacing, int, length, max, min, mix,
  normalize, positionGeometry, positionWorld, pow, reflector, select, sin, sqrt, smoothstep, step, texture,
  transformNormalToView, uniform, uniformArray, varying, vec2, vec3, vec4,
  viewportSharedTexture, viewportDepthTexture, logarithmicDepthToViewZ, screenUV, positionView, cameraNear, cameraFar,
  cameraViewMatrix, cameraProjectionMatrix, floor, fract, fwidth, reflect,
} = TSL as any;

const MAX_COMPONENTS = 64;
/** Wind-sea components added for the eye only (λ ≈ 3–48 m): too short to move a 269 m hull. */
const DETAIL_COMPONENTS = 22;
const FOAM_TILE_M = 41;
/**
 * Layers of short waves laid over the mesh: tile (m), angle off the wind, weight, and how far off it still shows.
 * Each runs at the speed waves of its own size have, so they pass through one another and the surface keeps changing,
 * where one sliding pattern looks like a moving carpet.
 */
const RIPPLES: { tile: number; ang: number; w: number; range?: number }[] = [
  { tile: 67, ang: 0.16, w: 0.85 },
  { tile: 29, ang: -0.33, w: 0.75 },
  { tile: 11.3, ang: 0.47, w: 0.6, range: 1400 },
  { tile: 3.7, ang: -0.21, w: 0.5, range: 260 },
];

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
 *  - layers of ripples (RIPPLES), stronger and weaker in patches as gusts touch the water;
 *  - waves too small or too far off to see one by one still roughen the sea (Cox & Munk's slopes for the wind): they
 *    stretch the sun's or moon's glitter into a path and keep the far sea darker than the sky over it.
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
  private readonly uRipple = uniform(0);                      // ripple steepness
  /** Map position of the world's origin for the ripples, and their drift: offsets (m) of each layer, in its own frame. */
  private readonly ripOff = RIPPLES.map(() => uniform(new THREE.Vector2()));
  private readonly uWindDir = uniform(new THREE.Vector2(1, 0));
  private readonly uGust = uniform(new THREE.Vector3());      // offset x, z (m), how uneven the wind is 0…1
  private readonly uRough = uniform(0.02);                    // mean square slope of the waves not drawn one by one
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
  /** Water clarity: the distance (m) at which a dark object under water fades into the blue (Secchi depth). */
  readonly clarity = uniform(22);

  /** Emissive node for the cutaway's faded copy of the sea (see CutawayView.addFade). */
  readonly cutawayEmissive: any;
  /** Planar reflection (rendered once per frame at reduced resolution; see setReflections). */
  readonly reflection: any;
  private reflScale = 0.5;
  private sim: WaterSim | null = null;
  private readonly noSim = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private readonly simTex: any = texture(this.noSim);
  private readonly uSim: any = uniform(new THREE.Vector3(0, 0, 0));   // middle x, z, side (0: none)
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
    const count_ = this.uCount, centre = this.uCentre;
    const rng_ = this.hullRange;
    const hullTex: any = texture(this.hullTex);

    // What has been drawn before the sea: one copy of it, however often it is looked at (`viewportDepthTexture(uv)`
    // each time would copy the whole image again for every use, and runs into the limit of 16 textures).
    const depthBuf = viewportDepthTexture(), colourBuf = viewportSharedTexture();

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
    // What a water simulation adds (see WaterSim), over the square it covers. Not looked at while there is none.
    const simUV = (x: any, z: any) => vec2(x.sub(this.uSim.x), z.sub(this.uSim.y)).div(this.uSim.z).add(0.5);
    const shipW: any = Fn(() => {
      const wx = positionGeometry.x.add(centre.x), wz = positionGeometry.z.add(centre.y);
      const e = 0.8;
      const h0 = shipWave(wx, wz);
      const hx = shipWave(wx.add(e), wz);
      const hz = shipWave(wx, wz.add(e));
      const w: any = vec3(h0, hx.sub(h0).div(e), hz.sub(h0).div(e)).toVar();
      If(this.uSim.z.greaterThan(1), () => {
        const tap = (x: any, z: any) => this.simTex.sample(simUV(x, z)).level(0).r, g = 1.2, s0 = tap(wx, wz);
        w.addAssign(vec3(s0, tap(wx.add(g), wz).sub(s0).div(g), tap(wx, wz.add(g)).sub(s0).div(g)));
      });
      return w;
    })();
    const vWave: any = varying(wave, 'vWave');
    const vShip: any = varying(shipW, 'vShip');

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
    const ripTex = rippleNormalMap(), wd = this.uWindDir;
    const rip = ({ tile, ang, w, range }: (typeof RIPPLES)[number], i: number) => {
      // Down the wind and across it, turned a little per layer.
      const c = Math.cos(ang), s = Math.sin(ang), ax = wd.x.mul(c).sub(wd.y.mul(s)), az = wd.y.mul(c).add(wd.x.mul(s));
      const p = positionWorld.xz, uv = vec2(p.x.mul(ax).add(p.y.mul(az)), p.y.mul(ax).sub(p.x.mul(az))).add(this.ripOff[i]).div(tile);
      const n = texture(ripTex, uv).xyz.mul(2).sub(1), gx = n.x.div(n.z), gz = n.y.div(n.z);
      const on = range ? smoothstep(range, range * 0.3, dist).mul(w) : float(w);
      return vec2(gx.mul(ax).sub(gz.mul(az)), gx.mul(az).add(gz.mul(ax))).mul(on);
    };
    // Gusts: patches of ruffled and of smoother water, wandering down the wind.
    const gp = positionWorld.xz.add(this.uGust.xy), g1 = texture(noiseMap(), gp.div(2900)).r, g2 = texture(noiseMap(), gp.yx.div(710)).g;
    const gust = mix(float(1), g1.mul(0.65).add(g2.mul(0.35)).mul(1.5).add(0.22), this.uGust.z).toVar();
    const slope = RIPPLES.map(rip).reduce((a, b) => a.add(b)).mul(this.uRipple).mul(gust);
    const sx = vWave.y.add(vShip.y).add(slope.x);
    const sz = vWave.z.add(vShip.z).add(slope.y);
    const N = normalize(vec3(sx.negate(), 1, sz.negate()));
    mat.normalNode = transformNormalToView(N);

    const V = normalize(cameraPosition.sub(positionWorld));
    const NdV = clamp(dot(N, V), 0, 1);
    // What the waves too far off to make out do: the steeper they are, the less the sea mirrors at a low angle (one sees
    // mostly the sides turned this way). Mean Fresnel reflectance of a rough sea after Bruneton, Neyret & Holzschuch 2010.
    const far01 = float(1).sub(exp(dist.div(-420))).toVar();
    const rough = this.uRough.mul(gust).mul(far01).toVar(), sig = sqrt(rough).toVar();
    const F = float(0.02).add(float(0.98).mul(pow(float(1).sub(NdV), exp(sig.mul(-2.69)).mul(5)).div(float(1).add(pow(sig, 1.5).mul(22.7)))));

    // Reflection: a mirror of the scene about the mean surface. Where the surface leans, the mirror is read where the ray it
    // really throws back would be seen (and, far off, higher up the sky: the sides seen are those leaning this way).
    const refl: any = reflector({ resolutionScale: this.reflScale, bounces: false, depth: true });
    refl.target.rotateX(-Math.PI / 2);
    {
      const Nr = normalize(N.add(vec3(V.x, 0, V.z).mul(sig.mul(0.45)))), R = reflect(V.negate(), Nr);
      const v = cameraViewMatrix.mul(vec4(R.x, abs(R.y).negate(), R.z, 0)).xyz, c = cameraProjectionMatrix.mul(vec4(v.xy, min(v.z, -0.05), 1));
      const at = vec2(c.x.div(c.w).mul(0.5).add(0.5), float(0.5).sub(c.y.div(c.w).mul(0.5))).sub(screenUV);
      // That is right for the sky. What stands just beyond the water moves less; and what stands this side of it (the ship, as
      // seen over her rail) is not mirrored here at all, however the wave leans: the mirror's own depth tells both.
      const flat = refl.uvNode, depths = refl.getDepthNode(), zAt = (uv: any) => logarithmicDepthToViewZ(depths.sample(uv).r, cameraNear, cameraFar).negate();
      const here = positionView.z.negate(), z0 = zAt(flat), k = clamp(z0.sub(here).div(max(z0, 1)), 0.03, 1);
      const off = clamp(at.mul(k), -0.4, 0.4), uv = flat.add(vec2(off.x.negate(), off.y)).toVar();
      refl.uvNode = select(zAt(uv).greaterThan(here.sub(1)), uv, flat);
    }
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
    const foamTex = foamMap();
    const fw = positionWorld.xz.add(this.uFoamOff);
    const fn1 = texture(foamTex, fw.div(FOAM_TILE_M)).r;
    const fb = texture(foamTex, vec2(fw.y, fw.x.negate()).div(FOAM_TILE_M * 0.27)), fn2 = fb.r;
    const fnoise = fn1.mul(0.6).add(fn2.mul(0.4));
    // Close to, foam is bubbles: holes open up in it as it thins.
    const bubbles = mix(float(0.75), texture(foamTex, fw.div(5.3)).g.mul(0.6).add(fb.g.mul(0.4)), smoothstep(160, 25, dist)).toVar();
    // Whitecaps on the steepest, highest crests; coverage by wind (none below ≈ 3 m/s).
    const wcCrest = clamp(vWave.x.div(max(this.uHs.mul(0.6), 0.08)), 0, 1.4).mul(0.55).add(tilt.mul(2.5));
    // Full only at the very top: down the wave's back it is torn to lace, with the dark water showing between.
    const cap = smoothstep(0.6, 1.25, wcCrest.add(fnoise.mul(0.55)).sub(0.25)).toVar();
    let foam: any = cap.mul(smoothstep(float(0.72).sub(cap.mul(0.6)), float(1.02).sub(cap.mul(0.45)), fn1.mul(0.45).add(fn2.mul(0.55)))).mul(this.uWhitecap);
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
    foam = max(foam, this.simTex.sample(simUV(positionWorld.x, positionWorld.z)).g.mul(step(1, this.uSim.z)).mul(smoothstep(0.1, 0.7, fnoise.add(0.25))));
    foam = clamp(foam, 0, 1).toVar();
    // Air beaten into the water whitens it from within, wider and longer than the foam lies on it.
    const aerated = foam;
    foam = smoothstep(0.02, 1, foam.mul(bubbles.mul(0.9).add(0.35))).toVar();

    // Looking into the water: what lies under the surface (the hull below the waterline, sinking
    // wreckage) shows through, bent by the waves and fading with the path length through the water.
    // Red is absorbed first (pure-water absorption ≈ 0.45 /m red, 0.07 green, 0.03 blue), and the
    // milky in-scattering of a clear ocean hides everything by about the Secchi depth.
    const viewZ = positionView.z;                       // negative, metres
    const uvR = screenUV.add(vec2(N.x, N.z).mul(0.035).mul(near));
    const zR = logarithmicDepthToViewZ(depthBuf.sample(uvR).x, cameraNear, cameraFar);
    // Never refract in something that sits in front of the water (it would smear above the surface).
    const uvT = select(zR.lessThan(viewZ), uvR, screenUV);
    const zT = logarithmicDepthToViewZ(depthBuf.sample(uvT).x, cameraNear, cameraFar);
    const path = max(viewZ.sub(zT), 0).div(max(NdV, 0.25));
    const k = float(1.7).div(max(this.clarity, 1));    // ≈ fully faded (e^-1.7) at the Secchi depth
    const absorb = exp(path.negate().mul(vec3(0.26, 0.06, 0.03).add(k)));
    const seen = colourBuf.sample(uvT).rgb.mul(absorb);
    const milk = vec3(0.10, 0.24, 0.25).mul(this.uSkyCol.mul(0.5).add(this.uSunCol.mul(sunUp.mul(0.2)))).mul(smoothstep(0.0, 0.7, aerated)).mul(0.75);
    const body = seen.add(upwell.mul(float(1).sub(exp(path.negate().mul(k))))).add(sss).add(milk);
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
    // (Its edge is as soft as the waves in one pixel are many.)
    const rim = max(fwidth(sin2), far01.mul(0.35)).add(0.015), through = smoothstep(float(1).add(rim), float(1).sub(rim), sin2).mul(float(1).sub(pow(float(1).sub(cosT), 5)));
    const toSun = max(dot(air, L), 0);
    const skyAbove = this.uSkyCol.mul(mix(vec3(0.85, 1.2, 1.3), vec3(0.3, 0.72, 1.0), sqrt(clamp(air.y, 0, 1))))
      .add(this.uSunCol.mul(pow(toSun, 900).mul(6).add(pow(toSun, 30).mul(0.25))));
    // (What is behind the surface has been drawn by now; the backdrop leaves no depth.) What the bent ray meets is found
    // by steps: as far along it as what stands behind the surface there, then again from where that is seen.
    const airV = cameraViewMatrix.mul(vec4(air, 0)).xyz.toVar(), fwd = max(airV.z.negate(), 0.12);
    const seenAt = (s: any) => { const c = cameraProjectionMatrix.mul(vec4(positionView.add(airV.mul(s)), 1)); return vec2(c.x.div(c.w).mul(0.5).add(0.5), float(0.5).sub(c.y.div(c.w).mul(0.5))); };
    const behind = (z: any) => select(z.greaterThan(-1500), clamp(viewZ.sub(z).div(fwd), 0.5, 400), float(60));
    let far: any = behind(zT).toVar();
    for (let i = 0; i < 4; i++) far = mix(far, behind(logarithmicDepthToViewZ(depthBuf.sample(seenAt(far)).x, cameraNear, cameraFar)), 0.55).toVar();
    const uv2 = seenAt(far).toVar(), z2 = logarithmicDepthToViewZ(depthBuf.sample(uv2).x, cameraNear, cameraFar).toVar();
    const inView = step(abs(uv2.x.sub(0.5)), 0.5).mul(step(abs(uv2.y.sub(0.5)), 0.5));
    const stands = step(-1500, z2).mul(step(z2, viewZ)).mul(inView);
    // Stars, on a clear night: the flat sea of 1912 had them all in its window.
    const cell = air.mul(95), id = floor(cell), h = fract(sin(dot(id, vec3(12.99, 78.23, 37.72))).mul(43758.5)), off = fract(cell).sub(0.5);
    const star = step(0.985, h).mul(smoothstep(0.22, 0.05, length(off))).mul(fract(h.mul(977)).mul(0.5).add(0.12)).mul(this.uStars);
    const above = mix(skyAbove.add(star), colourBuf.sample(uv2).rgb, stands);
    // The mirror shows the water below: darker the steeper the look, so the ripples show in it.
    const mirror = this.uBelow.mul(mix(1, 0.4, smoothstep(0.02, 0.6, along)));
    const under = mix(mirror, above, through).mul(float(1).sub(foam.mul(0.45)));
    mat.emissiveNode = select(frontFacing, water.mul(float(1).sub(foam)), under);
    // The cutaway's faded sea: no mirror or see-through pass (it is itself see-through).
    this.cutawayEmissive = select(frontFacing, upwell.add(sss).mul(float(1).sub(F)).add(this.uSkyCol.mul(F).mul(0.5)).mul(float(1).sub(foam)), under);
    // (Lit from above only: from below it is all in `under`.)
    mat.colorNode = select(frontFacing, vec3(0.85, 0.88, 0.9).mul(foam), vec3(0));
    // (Beckmann's m² is twice the mean square slope; three.js takes the fourth root of it.)
    mat.roughnessNode = mix(clamp(pow(rough.mul(2).add(0.00002), 0.25), 0.05, 0.6), float(0.85), foam);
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

  /** Shader: 1 where the sea's surface (world x, z) is open to the sky, 0 where a hull lies in it. */
  openSea(xz: any): any {
    const r = this.hullRange, tex: any = texture(this.hullTex);
    return this.hullInv.slice(0, 2).map((m, i) => {
      const p = (m as any).mul(vec4(xz.x, 0, xz.y, 1)), u = p.x.sub((r as any).x).div((r as any).y.sub((r as any).x)), v = p.y.div((r as any).z);
      const half = tex.sample(vec2(clamp(u, 0.0005, 0.9995), clamp(v, 0.01, 0.99))).level(0), hb = select(p.z.greaterThan(0), half.r, half.g).mul(16);
      const here = step(0, u).mul(step(u, 1)).mul(step(0, v)).mul(step(v, 1)).mul(step((this.hullX[i] as any).x, p.x)).mul(step(p.x, (this.hullX[i] as any).y)).mul(step(0.05, hb));
      return float(1).sub(smoothstep(hb.add(1.5), hb.sub(1), abs(p.z)).mul(here));
    }).reduce((a, b) => min(a, b)).mul(this.hullOn).add(float(1).sub(this.hullOn));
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

  /** Show a simulation of the water round the ship (null: back to the drawn-on bow wave and wake). */
  attach(sim: WaterSim | null): void {
    this.sim?.dispose();
    this.sim = sim;
    this.simTex.value = sim?.texture ?? this.noSim;
    staticWater.on = !sim;
    this.uSim.value.z = 0;
  }
  /** Once a frame, after setHullPose. */
  stepSim(dt: number, t: number): void {
    if (!this.sim) return;
    this.sim.step(dt, t, this.pieces);
    this.uSim.value.set(this.sim.centre.x, this.sim.centre.y, this.sim.size);
  }
  shiftOrigin(dx: number, dz: number): void { this.sim?.shiftOrigin(dx, dz); }
  private pieces: readonly { m: THREE.Matrix4; xa: number; xb: number }[] = [];

  /** Each frame: world matrices of the (interpolated) hull pieces, and where they part. */
  setHullPose(pieces: { m: THREE.Matrix4; xa: number; xb: number }[]) {
    this.pieces = pieces;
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
    const wind = Math.max(this.windSpeed, 0), o = this.waves.origin;
    // (The wind's own direction once there is one; on a calm sea that of the swell.)
    const wa = wind > 0.3 ? (this.windToDeg * Math.PI) / 180 : dir, wx = Math.cos(wa), wz = Math.sin(wa);
    this.uWindDir.value.set(wx, wz);
    RIPPLES.forEach(({ tile, ang }, i) => {
      // Fixed to the map across floating-origin shifts (mod one tile), and moving at the speed of its own waves (≈ a fifth of a tile long).
      const c = Math.cos(ang), s = Math.sin(ang), ax = wx * c - wz * s, az = wz * c + wx * s, v = Math.sqrt((G * tile) / 5 / (2 * Math.PI));
      this.ripOff[i].value.set((o.x * ax + o.z * az - v * t) % tile, (o.z * ax - o.x * az) % tile);
    });
    this.uGust.value.set((o.x - wx * t * (1 + wind * 0.4)) % (2900 * 710), (o.z - wz * t * (1 + wind * 0.4)) % (2900 * 710), 1 / (1 + wind * 0.045));
    this.uRipple.value = Math.min(0.9, 0.03 + wind * 0.05 + hs * 0.05);
    this.uRough.value = 0.0006 + 0.0032 * wind + 0.0015 * Math.min(hs, 4);
    this.uFoamOff.value.set(o.x % (FOAM_TILE_M * 100), o.z % (FOAM_TILE_M * 100));
    this.uHullFoam.value = !staticWater.on ? 0 : Math.min(1, 0.1 + Math.abs(this.shipSpeed) * 0.09 + hs * 0.1);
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
