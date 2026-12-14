import * as THREE from 'three/webgpu';
import { pass, renderOutput, uniform, uv, float, smoothstep, vec2, vec3, vec4, min, exp, abs, cos, atan, pow, step, rtt, int } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { radialBlur } from 'three/addons/tsl/display/radialBlur.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Post-processing tiers.
 *  - off:  the scene is drawn straight to the canvas (no extra passes; Low preset).
 *  - fast: scene without MSAA → sun rays + glare + bloom → tone map → vignette → FXAA.
 *  - full: scene with 4× MSAA → sun rays + glare + bloom → tone map → vignette.
 *
 * Bloom works on the linear HDR image before tone mapping, so only what is genuinely brighter
 * than white blooms: the sun's disc and its glitter on the water, and the ship's lamps, portholes
 * and deck lights at night.
 *
 * Sun rays (crepuscular rays): the open sky round the sun (where nothing has written depth) is
 * blurred radially away from the sun at quarter resolution, so the funnels, masts, rigging and the
 * hull cut shafts of light through the haze. Glare: a halo, a faint six-point starburst and three
 * lens ghosts, scaled by how much of the sun is actually in view (sampled from the depth buffer,
 * so it dims when the sun passes behind a funnel) and faded below the horizon and under cloud.
 *
 * Screen-space AO is left out on purpose: the renderer uses a logarithmic depth buffer (needed for a
 * 270 m ship next to a 60 km horizon), which GTAO/SSAO cannot reconstruct view positions from.
 */
export type PostFxTier = 'off' | 'fast' | 'full';

export class PostFX {
  tier: PostFxTier = 'off';
  readonly vignette = uniform(0.22);
  /** Brightest value fed to the bloom (linear, before exposure). */
  private readonly cap = uniform(8);
  private strength = 0.12;
  private pipeline: THREE.RenderPipeline | null = null;
  private bloomNode: ReturnType<typeof bloom> | null = null;

  // ---- Sun (screen position and strength), set each frame by setSun() ----
  private readonly sunUV = uniform(new THREE.Vector2(0.5, 0.5));
  private readonly sunCol = uniform(new THREE.Vector3(1, 1, 1));
  private readonly aspect = uniform(1);
  /** 0..1: sun on screen, above the horizon, not clouded over. */
  private readonly sunOn = uniform(0);
  private readonly rayStrength = uniform(0.5);
  private readonly glareStrength = uniform(1);
  private readonly tmp = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  constructor(private renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private camera: THREE.Camera) {}

  setTier(tier: PostFxTier): void {
    if (tier === this.tier) return;
    this.dispose();
    this.tier = tier;
    if (tier === 'off') return;

    const scenePass = pass(this.scene, this.camera, { samples: tier === 'full' ? 4 : 0 });
    const color = scenePass.getTextureNode('output');
    const depth: any = scenePass.getTextureNode('depth');
    // The sun's disc is ~10⁴ × the sky; capped before the bloom so it gives a glint, not a white-out.
    const capped = min(color, vec4(this.cap, this.cap, this.cap, 1));
    const glow = bloom(capped, this.strength, 0.4, 3.0);
    this.bloomNode = glow;

    // ---- Sun rays ----
    const toSun = (p: any) => p.sub(this.sunUV).mul(vec2(this.aspect, 1));
    const sky = step(0.99999, depth.r);                          // nothing drawn here but the sky
    const near = smoothstep(0.45, 0.0, toSun(uv()).length());     // only the sky round the sun emits
    const source = rtt(vec4(capped.rgb.mul(sky).mul(near).mul(this.sunOn), 1), null, null, { resolutionScale: 0.25 });
    const shafts: any = rtt(radialBlur(source, { center: this.sunUV, weight: float(0.9), decay: float(0.965), count: int(40), exposure: float(1.2) }),
      null, null, { resolutionScale: 0.25 });
    const rays = shafts.rgb.mul(this.rayStrength);

    // ---- Glare: how much of the sun is in view (5 depth taps round its centre) ----
    const o = 0.004;
    const tap = (dx: number, dy: number) => step(0.99999, depth.sample(this.sunUV.add(vec2(dx * o, dy * o))).r);
    const inView = tap(0, 0).add(tap(1, 0)).add(tap(-1, 0)).add(tap(0, 1)).add(tap(0, -1)).div(5);
    const vis = inView.mul(this.sunOn).mul(this.glareStrength);
    const dv = toSun(uv());
    const d = dv.length();
    const halo = exp(d.mul(-14)).mul(0.5).add(exp(d.mul(-3.5)).mul(0.12));
    const ang = atan(dv.y, dv.x);
    const star = pow(abs(cos(ang.mul(3))), float(60)).mul(exp(d.mul(-7))).mul(0.25);
    // Ghosts: reflections inside the lens, strung along the line from the sun through the centre.
    const ghost = (t: number, r: number, tint: [number, number, number]) => {
      const c = vec2(0.5, 0.5).add(vec2(0.5, 0.5).sub(this.sunUV).mul(t));
      const g = smoothstep(r, r * 0.55, toSun(uv()).sub(toSun(c)).length());
      return vec3(...tint).mul(g);
    };
    const ghosts = ghost(0.45, 0.035, [0.25, 0.18, 0.08]).add(ghost(0.95, 0.06, [0.08, 0.16, 0.22])).add(ghost(1.6, 0.025, [0.2, 0.1, 0.22])).mul(0.18);
    const glare = this.sunCol.mul(halo.add(star).add(ghosts)).mul(vis);

    const hdr = color.add(glow).add(vec4(rays.add(glare), 0));

    // Tone map + sRGB here (not in the pipeline) so the vignette and FXAA run on display colours.
    const mapped = renderOutput(hdr);
    // Soft optical vignette: darkens only the far corners.
    const dc = uv().sub(0.5).length().mul(1.41);
    const v = float(1).sub(smoothstep(0.55, 1.15, dc).mul(this.vignette));
    const shaded = vec4(mapped.rgb.mul(v), mapped.a);
    const final = tier === 'fast' ? fxaa(shaded) : shaded;

    const pp = new THREE.RenderPipeline(this.renderer);
    pp.outputColorTransform = false;
    pp.outputNode = final;
    this.pipeline = pp;
  }

  /**
   * Per frame. The scene is linear HDR before exposure, so the threshold follows the exposure:
   * only what ends up brighter than display white (sun, its glitter, lamps) blooms, never the
   * daylight sky or white paint. Lamps and portholes bloom more strongly at night (0..1).
   */
  update(night: number): void {
    if (!this.bloomNode) return;
    const exposure = this.renderer.toneMappingExposure || 1;
    this.bloomNode.threshold.value = (1.6 - 0.9 * night) / exposure;
    this.cap.value = 4 / exposure;
    this.bloomNode.strength.value = this.strength = 0.12 + 0.38 * night;
  }

  /**
   * Per frame: where the sun is on screen and how strong its rays and glare are.
   * @param dir unit vector toward the sun (world)
   * @param colour the sun light's colour (reddens near the horizon)
   * @param haze 0..1 (more haze, stronger shafts); cloud 0..1 (overcast hides them)
   */
  setSun(dir: THREE.Vector3, colour: THREE.Color, haze: number, cloud: number): void {
    if (!this.pipeline) return;
    const cam = this.camera as THREE.PerspectiveCamera;
    const p = this.tmp.copy(cam.position).addScaledVector(dir, 10000).project(cam);
    cam.getWorldDirection(this.fwd);
    const facing = this.fwd.dot(dir);
    // Screen position (uv y runs up the screen in the post-processing pass).
    this.sunUV.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
    this.aspect.value = cam.aspect || 1;
    // Fade as the sun leaves the screen (glare still spills in from just outside it), sets, or clouds over.
    const off = Math.max(Math.abs(p.x), Math.abs(p.y));
    const onScreen = facing > 0 ? 1 - THREE.MathUtils.smoothstep(off, 1.0, 1.6) : 0;
    const up = THREE.MathUtils.smoothstep(dir.y, -0.02, 0.06);
    this.sunOn.value = onScreen * up * (1 - 0.9 * Math.min(1, cloud * 1.2));
    const exposure = this.renderer.toneMappingExposure || 1;
    this.sunCol.value.set(colour.r, colour.g, colour.b).multiplyScalar(1.6 / exposure);
    this.rayStrength.value = 0.35 + 0.6 * haze;
    this.glareStrength.value = 1;
  }

  get enabled(): boolean { return this.pipeline !== null; }

  render(): void {
    if (this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  async compile(): Promise<void> {
    // Draw once so the pipeline's shaders are built behind the loading screen.
    this.render();
  }

  dispose(): void {
    this.bloomNode?.dispose();
    this.bloomNode = null;
    this.pipeline?.dispose();
    this.pipeline = null;
  }
}
