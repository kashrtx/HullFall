import * as THREE from 'three/webgpu';
import { pass, renderOutput, uniform, uv, float, floor, fract, sin, dot, clamp, smoothstep, vec2, vec3, vec4, min, max, mix, log, exp, abs, cos, atan, pow, step, select, rtt, int } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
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
 * Two switches of their own, for either tier:
 *  - lens (High, Ultra): focus on what is being looked at (what is far nearer or farther softens, the more so the closer
 *    one looks), a film's grading and grain, a little colour fringing in the corners. Much of what is too clean or too
 *    plain in a model passes for a photograph behind these.
 *  - upscale: the scene and its effects are drawn smaller and brought up by AMD FSR 1 (edge-adaptive, then sharpened),
 *    the last touches of the lens at the screen's own resolution.
 *
 * To add an effect: give it a class with a `node` (its picture) and an `update`, draw it into an `rtt` of its own at the
 * resolution it needs, turn that off (`autoUpdate`) while it has nothing to show, and add it in to `hdr`.
 */
export type PostFxTier = 'off' | 'fast' | 'full';

/** Points of the aperture the soft parts of the picture are gathered over. */
const BOKEH = Array.from({ length: 14 }, (_, i) => { const r = Math.sqrt((i + 0.5) / 14), a = i * 2.399963; return [Math.cos(a) * r, Math.sin(a) * r] as const; });

export class PostFX {
  tier: PostFxTier = 'off';
  readonly vignette = uniform(0.3);
  /** Brightest value fed to the bloom (linear, before exposure). */
  private readonly cap = uniform(8);
  private scenePass: any = null;
  private ao = false;
  private lens = false;
  private upscale = false;
  /** Share of the canvas's pixels across that the scene is drawn at (upscale). */
  private scale = 1;
  private scaled: { node: any; of: number }[] = [];
  private upscaler: any = null;
  private defocus: any = null;
  private readonly focus = uniform(200);
  private readonly aperture = uniform(0);
  private readonly blurPx = uniform(new THREE.Vector2());
  private readonly outPx = uniform(new THREE.Vector2());
  private readonly grainAt = uniform(0);
  private readonly night = uniform(0);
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
  setTier(tier: PostFxTier, ao = false, lens = false, upscale = false): boolean {
    if (tier === this.tier && ao === this.ao && lens === this.lens && upscale === this.upscale) return false;
    this.dispose();
    this.tier = tier;
    this.ao = ao;
    this.lens = lens;
    this.upscale = upscale && tier !== 'off';
    const sized = (node: any, of = 1) => { this.scaled.push({ node, of }); node.setResolutionScale(of * (this.upscale ? this.scale : 1)); return node; };
    if (tier === 'off') return true;

    const scenePass = pass(this.scene, this.camera, { samples: tier === 'full' ? 4 : 0 });
    this.scenePass = sized(scenePass);
    const color = scenePass.getTextureNode('output');
    const depth: any = scenePass.getTextureNode('depth');
    const viewZ = (at: any): any => exp(depth.sample(at).r.mul(log(this.range.y.div(this.range.x)))).mul(this.range.x);
    // The sun's disc is ~10⁴ × the sky; capped before the bloom so it gives a glint, not a white-out.
    const capped = min(color, vec4(this.cap, this.cap, this.cap, 1));
    const glow = bloom(capped, this.strength, 0.55, 3.0);
    this.bloomNode = glow;

    // ---- Sun rays ----
    const toSun = (p: any) => p.sub(this.sunUV).mul(vec2(this.aspect, 1));
    const sky = step(0.99999, depth.r);                          // nothing drawn here but the sky
    const near = smoothstep(0.45, 0.0, toSun(uv()).length());     // only the sky round the sun emits
    const source = sized(rtt(vec4(capped.rgb.mul(sky).mul(near).mul(this.sunOn), 1), null, null, { resolutionScale: 0.25 }), 0.25);
    const shafts: any = sized(rtt(radialBlur(source, { center: this.sunUV, weight: float(0.9), decay: float(0.965), count: int(40), exposure: float(1.2) }),
      null, null, { resolutionScale: 0.25 }), 0.25);
    const rays = shafts.rgb.mul(this.rayStrength).mul(step(0.001, this.sunOn));

    // ---- Under water: shafts of light; contact shading anywhere ----
    const wet: any = sized(rtt(this.shafts.node(viewZ, this.openSea), null, null, { resolutionScale: 0.25 }), 0.25);
    // (Four by four of its pixels, wherever between them it is read: the steps' stagger averages out exactly.)
    let box: any = vec3(0);
    for (const a of [-1.5, -0.5, 0.5, 1.5]) for (const b of [-1.5, -0.5, 0.5, 1.5]) box = box.add(wet.sample(uv().add(vec2(this.halfPx.x.mul(2 * a), this.halfPx.y.mul(2 * b)))).rgb);
    const beams = select(this.shafts.on.greaterThan(0.5), box.div(16), vec3(0));
    this.rtts = { rays: [source, shafts], shafts: wet };
    let seen: any = color;
    if (ao) {
      const raw: any = sized(rtt(vec4(vec3(this.shade.node(viewZ, this.halfPx)), 1), null, null, { resolutionScale: 0.5 }), 0.5);
      // Four taps between its pixels are four by four of them; only those at this depth count.
      const corner = floor(uv().div(this.halfPx).add(0.5)).mul(this.halfPx), here = viewZ(uv()).toVar();
      let shadeSum: any = float(0), shadeWeight: any = float(0);
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const p = corner.add(vec2(this.halfPx.x.mul(a), this.halfPx.y.mul(b))), w = exp(abs(viewZ(p).sub(here)).div(here.mul(0.035).add(0.3)).negate()).add(0.001);
        shadeSum = shadeSum.add(raw.sample(p).r.mul(w)); shadeWeight = shadeWeight.add(w);
      }
      const shadeHere = shadeSum.div(shadeWeight);
      // (Lamps and the sun's glitter are not shaded: they give light.)
      const bright = smoothstep(0.8, 2.5, max(color.r, color.g));
      seen = vec4(color.rgb.mul(mix(shadeHere, 1, bright)), color.a);
    }
    if (lens) {
      // Out of focus: how far by where it stands to what is looked at, gathered at half size over the aperture.
      // (What is well this side of it goes first; beyond, only the far distance, and only just.)
      const coc = (p: any) => {
        const r = this.focus.div(max(viewZ(p), 0.5));
        return clamp(max(r.sub(2.2).mul(0.16), float(0.6).sub(r).mul(0.42)).mul(this.aperture), 0, 1);
      };
      const own = coc(uv()).toVar();
      let sum: any = min(color.rgb, vec3(this.cap.mul(3))).mul(0.15), weight: any = float(0.15);
      for (const [a, b] of BOKEH) {
        const p = uv().add(vec2(this.blurPx.x.mul(a), this.blurPx.y.mul(b)).mul(own)), w = coc(p).mul(own).add(0.04);
        sum = sum.add(min(color.sample(p).rgb, vec3(this.cap.mul(3))).mul(w)); weight = weight.add(w);
      }
      const blurred: any = this.defocus = sized(rtt(vec4(sum.div(weight), 1), null, null, { resolutionScale: 0.5 }), 0.5);
      seen = vec4(mix(seen.rgb, blurred.rgb, smoothstep(0.08, 0.4, coc(uv())).mul(step(0.001, this.aperture))), seen.a);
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
    let pic: any = mapped.rgb;
    if (lens) {
      // Graded as film is: a toe and a shoulder, shade a touch cool against warm lights, colour held back a little
      // where it is strongest (a game's blue sea and sky are most of what reads as plastic).
      const x: any = clamp(pic, 0, 1), s = x.mul(x).mul(float(3).sub(x.mul(2)));
      pic = mix(x, s, mix(0.07, 0.03, this.night));
      const lum: any = dot(pic, vec3(0.2126, 0.7152, 0.0722)), most = max(pic.r, max(pic.g, pic.b)), least = min(pic.r, min(pic.g, pic.b));
      pic = mix(vec3(lum), pic, float(0.98).sub(most.sub(least).mul(0.22)));
      pic = pic.mul(mix(vec3(0.975, 1, 1.02), vec3(1.035, 1.005, 0.955), smoothstep(0.12, 0.78, lum)));
    }
    let final: any = vec4(pic.mul(v), mapped.a);
    // (Its own picture at the scene's size: left to make one, it would make it the canvas's and draw the chain at that.)
    if (tier === 'fast') final = fxaa(sized(rtt(final)));
    if (lens || this.upscale) {
      // (FXAA is a pass of its own, so what it gives is drawn out before it is sampled again.)
      let shown: any = sized(rtt(final));
      // (The upscaler has nothing to reach for past the last pixels: those are taken from just inside.)
      const inside = (p: any) => (this.upscale ? clamp(p, this.outPx.mul(4), vec2(1).sub(this.outPx.mul(4))) : p);
      if (this.upscale) { this.upscaler = fsr1(shown, 0.85); shown = this.upscaler.getTextureNode(); }
      final = shown.sample(inside(uv()));
      if (lens) {
        const q = uv().sub(0.5), shift = q.mul(dot(q, q)).mul(0.0045);
        const split = vec3(shown.sample(inside(uv().sub(shift))).r, shown.sample(inside(uv())).g, shown.sample(inside(uv().add(shift))).b);
        const p = floor(uv().div(this.outPx)).add(this.grainAt), n = fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
        const l = clamp(dot(split, vec3(0.333)), 0, 1);
        final = vec4(split.add(n.mul(float(0.028).mul(float(1).sub(l)).add(0.006))), 1);
      }
    }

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
  update(night: number, underwater = false, clarity = 22, lookingAt = 200, grain = true): void {
    if (!this.bloomNode) return;
    const cam = this.camera as THREE.PerspectiveCamera;
    this.range.value.set(cam.near, cam.far);
    this.renderer.getDrawingBufferSize(this.size);
    const W = Math.max(1, this.size.x), H = Math.max(1, this.size.y), s = this.upscale ? this.scale : 1;
    this.halfPx.value.set(2 / Math.max(1, Math.floor(W * s)), 2 / Math.max(1, Math.floor(H * s)));
    this.outPx.value.set(1 / W, 1 / H);
    if (this.lens) {
      // The closer she is looked at, the shallower the focus, as a long lens has it; from across the water, all sharp
      // but the far distance, just.
      this.focus.value += (lookingAt - this.focus.value) * 0.12;
      const f = this.focus.value;
      this.aperture.value = underwater ? 0 : (0.1 + 0.9 * (1 - THREE.MathUtils.smoothstep(f, 25, 150))) * (1 - THREE.MathUtils.smoothstep(f, 450, 900));
      this.blurPx.value.set((0.006 * H) / W, 0.006);
      if (this.defocus) this.defocus.autoUpdate = this.aperture.value > 0;
      this.night.value = night;
      if (grain) this.grainAt.value = (this.grainAt.value + 17.31) % 997;
    }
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
  /** Whether the resolution is the scene's own, under the upscaler, rather than the canvas's. */
  get upscales(): boolean { return this.upscale && this.pipeline !== null; }

  setScale(scale: number): void {
    const s = THREE.MathUtils.clamp(scale, 0.4, 1);
    if (s === this.scale) return;
    this.scale = s;
    if (this.upscale) for (const { node, of } of this.scaled) node.setResolutionScale(of * s);
  }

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
    for (const r of new Set([...this.rtts.rays, this.rtts.shafts, ...this.scaled.map((e) => e.node).filter((n) => n !== this.scenePass)])) r?.dispose?.();
    this.scaled = [];
    this.upscaler?.dispose?.();
    this.upscaler = null;
    this.defocus = null;
    this.rtts = { rays: [], shafts: null };
    this.bloomNode?.dispose();
    this.bloomNode = null;
    this.scenePass = null;
    this.pipeline?.dispose();
    this.pipeline = null;
  }
}
