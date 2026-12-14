import * as THREE from 'three/webgpu';
import { pass, renderOutput, uniform, uv, float, smoothstep, vec2, vec3, vec4, min, max, mix, log, exp, abs, cos, atan, pow, step, select, rtt, int } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { radialBlur } from 'three/addons/tsl/display/radialBlur.js';
import { ContactShade } from './ContactShade';
import { WaterShafts } from './WaterShafts';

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
 * Both belong to a lens in air: with the camera under water there are light shafts instead (WaterShafts).
 *
 * Contact shading (ambient occlusion, see ContactShade) is a switch of its own, for either tier.
 *
 * To add an effect: give it a class with a `node` (its picture) and an `update`, draw it into an `rtt` of its own at the
 * resolution it needs, turn that off (`autoUpdate`) while it has nothing to show, and add it in to `hdr`.
 */
export type PostFxTier = 'off' | 'fast' | 'full';

export class PostFX {
  tier: PostFxTier = 'off';
  readonly vignette = uniform(0.22);
  /** Brightest value fed to the bloom (linear, before exposure). */
  private readonly cap = uniform(8);
  private scenePass: any = null;
  private ao = false;
  private readonly shade = new ContactShade();
  private readonly shafts = new WaterShafts();
  /** What the hull keeps the light off, at a place on the sea's surface (from Ocean): 1 open water … 0 under her. */
  openSea: (xz: any) => any = () => float(1);
  private readonly range = uniform(new THREE.Vector2(0.5, 60000));   // the camera's near and far
  private readonly halfPx = uniform(new THREE.Vector2());
  private rtts: { rays: any[]; shafts: any | null } = { rays: [], shafts: null };
  private readonly size = new THREE.Vector2();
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
  private under = false;
  private readonly tmp = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  constructor(private renderer: THREE.WebGPURenderer, private scene: THREE.Scene, private camera: THREE.Camera) {}

  /** Returns whether anything changed (the shaders are then built at the next draw). */
  setTier(tier: PostFxTier, ao = false): boolean {
    if (tier === this.tier && ao === this.ao) return false;
    this.dispose();
    this.tier = tier;
    this.ao = ao;
    if (tier === 'off') return true;

    const scenePass = pass(this.scene, this.camera, { samples: tier === 'full' ? 4 : 0 });
    this.scenePass = scenePass;
    const color = scenePass.getTextureNode('output');
    const depth: any = scenePass.getTextureNode('depth');
    const viewZ = (at: any): any => exp(depth.sample(at).r.mul(log(this.range.y.div(this.range.x)))).mul(this.range.x);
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
    const rays = shafts.rgb.mul(this.rayStrength).mul(step(0.001, this.sunOn));

    // ---- Under water: shafts of light; contact shading anywhere ----
    const wet: any = rtt(this.shafts.node(viewZ, this.openSea), null, null, { resolutionScale: 0.25 });
    const soft = (t: any, r: number) => t.sample(uv().add(vec2(this.halfPx.x, this.halfPx.y).mul(r))).add(t.sample(uv().add(vec2(this.halfPx.x.negate(), this.halfPx.y).mul(r))))
      .add(t.sample(uv().add(vec2(this.halfPx.x, this.halfPx.y.negate()).mul(r)))).add(t.sample(uv().sub(vec2(this.halfPx.x, this.halfPx.y).mul(r)))).mul(0.25);
    const beams = select(this.shafts.on.greaterThan(0.5), soft(wet, 1.2).add(soft(wet, 3)).add(soft(wet, 5.2)).rgb.div(3), vec3(0));
    this.rtts = { rays: [source, shafts], shafts: wet };
    let seen: any = color;
    if (ao) {
      const raw: any = rtt(vec4(vec3(this.shade.node(viewZ, this.halfPx)), 1), null, null, { resolutionScale: 0.5 });
      // (Lamps and the sun's glitter are not shaded: they give light.)
      const bright = smoothstep(0.8, 2.5, max(color.r, color.g));
      seen = vec4(color.rgb.mul(mix(soft(raw, 1).r, 1, bright)), color.a);
    }

    // ---- Glare: how much of the sun is in view (5 depth taps round its centre) ----
    const o = 0.004;
    const tap = (dx: number, dy: number) => step(0.99999, depth.sample(this.sunUV.add(vec2(dx * o, dy * o))).r);
    const inView = tap(0, 0).add(tap(1, 0)).add(tap(-1, 0)).add(tap(0, 1)).add(tap(0, -1)).div(5);
    const vis = inView.mul(this.sunOn).mul(this.glareStrength);
    const dv = toSun(uv());
    const d = dv.length();
    const halo = exp(d.mul(-14)).mul(0.5).add(exp(d.mul(-3.5)).mul(0.12));
    const ang = atan(dv.y, dv.x);
    const star = pow(abs(cos(ang.mul(3))), float(60)).mul(exp(d.mul(-9))).mul(0.1);
    // Ghosts: reflections inside the lens, strung along the line from the sun through the centre.
    const ghost = (t: number, r: number, tint: [number, number, number]) => {
      const c = vec2(0.5, 0.5).add(vec2(0.5, 0.5).sub(this.sunUV).mul(t));
      const g = smoothstep(r, r * 0.55, toSun(uv()).sub(toSun(c)).length());
      return vec3(...tint).mul(g);
    };
    const ghosts = ghost(0.45, 0.035, [0.25, 0.18, 0.08]).add(ghost(0.95, 0.06, [0.08, 0.16, 0.22])).add(ghost(1.6, 0.025, [0.2, 0.1, 0.22])).mul(0.07);
    const glare = this.sunCol.mul(halo.add(star).add(ghosts)).mul(vis);

    const hdr = seen.add(glow).add(vec4(rays.add(glare).add(beams), 0));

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
    return true;
  }

  /**
   * Per frame. The scene is linear HDR before exposure, so the threshold follows the exposure:
   * only what ends up brighter than display white (sun, its glitter, lamps) blooms, never the
   * daylight sky or white paint. Lamps and portholes bloom more strongly at night (0..1).
   */
  update(night: number, underwater = false, clarity = 22): void {
    if (!this.bloomNode) return;
    const cam = this.camera as THREE.PerspectiveCamera;
    this.range.value.set(cam.near, cam.far);
    this.renderer.getDrawingBufferSize(this.size);
    this.halfPx.value.set(2 / Math.max(1, this.size.x), 2 / Math.max(1, this.size.y));
    this.shade.range.value = underwater ? 160 : 1100;
    this.shade.update(cam);
    this.shafts.update(cam, underwater, clarity);
    // Nothing is drawn for what is not to be seen.
    if (this.rtts.shafts) this.rtts.shafts.autoUpdate = underwater;
    this.under = underwater;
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
    this.sunOn.value = this.under ? 0 : onScreen * up * (1 - 0.9 * Math.min(1, cloud * 1.2));
    for (const r of this.rtts.rays) r.autoUpdate = this.sunOn.value > 0;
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

  /**
   * Build the shaders of all that now stands in the scene, in the background and several at once, as the scene's own pass
   * will want them. (The first draw afterwards builds the rest: shadows, the sea's mirror, the effects themselves.)
   */
  async compile(progress: (done: number) => void): Promise<void> {
    const r = this.renderer, was = r.getRenderTarget(), step = (e: ProgressEvent) => progress(e.total ? e.loaded / e.total : 1);
    const compile = (r as unknown as { compileAsync(s: THREE.Scene, c: THREE.Camera, t: null, p: (e: ProgressEvent) => void): Promise<void> }).compileAsync.bind(r);
    const p = this.scenePass;
    if (p) {
      p.renderTarget.samples = p.options.samples ?? 0;
      r.getDrawingBufferSize(this.size);
      p.setSize(this.size.x, this.size.y);
      r.setRenderTarget(p.renderTarget);
    }
    try { await compile(this.scene, this.camera, null, step); } finally { r.setRenderTarget(was); }
  }

  dispose(): void {
    for (const r of [...this.rtts.rays, this.rtts.shafts]) r?.dispose?.();
    this.rtts = { rays: [], shafts: null };
    this.bloomNode?.dispose();
    this.bloomNode = null;
    this.scenePass = null;
    this.pipeline?.dispose();
    this.pipeline = null;
  }
}
