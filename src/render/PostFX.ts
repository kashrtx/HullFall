import * as THREE from 'three/webgpu';
import { Fn, If, pass, renderOutput, uniform, uv, float, floor, fract, sin, dot, clamp, smoothstep, vec2, vec3, vec4, min, max, mix, log, exp, abs, cos, atan, pow, step, select, rtt, int } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import { radialBlur } from 'three/addons/tsl/display/radialBlur.js';
import { ContactShade } from './ContactShade';
import { WaterShafts } from './WaterShafts';
import { LENS_K, lensWarp } from './LensWarp';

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
 *    one looks), a film's grading and grain, colour fringing toward the corners, a slight barrel distortion (see
 *    LensWarp: the tools aim through it), and lens flare: ghosts and a halo of every bright light (the sun, its glitter,
 *    the ship's lamps at night) strung through the centre of the frame, and a faint streak through the sun. Much of what is too clean or too
 *    plain in a model passes for a photograph behind these.
 *  - upscale: the scene and its effects are drawn smaller and brought up by AMD FSR 1 (edge-adaptive, then sharpened),
 *    the last touches of the lens at the screen's own resolution.
 *
 * To add an effect: give it a class with a `node` (its picture) and an `update`, draw it into an `rtt` of its own at the
 * resolution it needs, turn that off (`autoUpdate`) while it has nothing to show, and add it in to `hdr`.
 */
export type PostFxTier = 'off' | 'fast' | 'full';

/**
 * The picture's look: a film's grade and its flaws over the finished image. 'natural' leaves the picture as drawn.
 * mono: share of the colour taken out for a tinted monochrome; sat, contrast; lift (added to the shadows) and gain (multiplied
 * into the highlights); grain, scratches, dust specks and flicker (0…1 each, the film's own flaws); vig, the corners darkened; bars,
 * a 2.39:1 frame.
 */
export type PostLook = 'natural' | 'cinematic' | 'widescreen' | 'noir1912' | 'vintage';
interface LookSpec { mono: number; tint: [number, number, number]; sat: number; contrast: number; lift: [number, number, number]; gain: [number, number, number];
  grain: number; scratch: number; dust: number; flicker: number; vig: number; bars: boolean }
const NEUTRAL: LookSpec = { mono: 0, tint: [1, 1, 1], sat: 1, contrast: 1, lift: [0, 0, 0], gain: [1, 1, 1], grain: 0, scratch: 0, dust: 0, flicker: 0, vig: 0, bars: false };
const CINEMA: LookSpec = { ...NEUTRAL, sat: 1.06, contrast: 1.1, lift: [0, 0.012, 0.022], gain: [1.07, 1, 0.9], grain: 0.03, vig: 0.28 };
const LOOKS: Record<PostLook, LookSpec> = {
  natural: NEUTRAL,
  cinematic: CINEMA,
  widescreen: { ...CINEMA, bars: true },
  // Silent film: black and white with a warm silver in it, hard contrast, coarse grain, scratches, dust, a flickering lamp, dark corners.
  noir1912: { mono: 1, tint: [1.04, 0.985, 0.9], sat: 0, contrast: 1.3, lift: [0.02, 0.017, 0.012], gain: [1, 1, 1], grain: 0.11, scratch: 0.7, dust: 1, flicker: 1, vig: 0.6, bars: false },
  // An old colour print: faded, warm, a little dust.
  vintage: { mono: 0, tint: [1, 1, 1], sat: 0.78, contrast: 1.06, lift: [0.045, 0.03, 0], gain: [1.08, 1, 0.86], grain: 0.045, scratch: 0.06, dust: 0.5, flicker: 0.12, vig: 0.38, bars: false },
};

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
  private motionBlur = false;
  /** Motion blur: this frame's view space to the last frame's (what a pixel's own place became), the share of a frame's motion
   *  the shutter stays open for, the frustum's half height and which way up the picture's v runs. */
  private readonly reproj = uniform(new THREE.Matrix4());
  private readonly shutterOpen = uniform(0);
  private readonly tanHalf = uniform(0.5);
  private readonly ySign = uniform(1);
  private readonly noiseAt = uniform(0);
  private readonly lastInverse = new THREE.Matrix4();
  private lastFrame = 0;
  private frames = 0;
  // ---- The look (see PostLook): all of it uniforms, so changing it rebuilds nothing ----
  private look: PostLook = 'natural';
  private readonly lk = {
    mix: uniform(0), mono: uniform(0), tint: uniform(new THREE.Vector3(1, 1, 1)), sat: uniform(1), contrast: uniform(1),
    lift: uniform(new THREE.Vector3()), gain: uniform(new THREE.Vector3(1, 1, 1)), grain: uniform(0), scratch: uniform(0), dust: uniform(0),
    flicker: uniform(0), vig: uniform(0), bars: uniform(0), clock: uniform(0),
  };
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
  /** Lens flare: what is brighter than this (linear, after the cap) throws ghosts, and how strongly. */
  private readonly flareThr = uniform(2);
  private readonly flareGain = uniform(0.2);
  /** Strength of the sun's ghosts with the lens effects on. */
  private readonly ghostGain = uniform(0.14);
  private flareRt: any = null;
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

  /** Choose the look and how much of it, 0…1 (no shaders are rebuilt). */
  setLook(look: PostLook, strength = 1): void {
    this.look = LOOKS[look] ? look : 'natural';
    const s = LOOKS[this.look], k = this.lk;
    k.mix.value = this.look === 'natural' ? 0 : THREE.MathUtils.clamp(strength, 0, 1);
    k.mono.value = s.mono; k.tint.value.set(...s.tint); k.sat.value = s.sat; k.contrast.value = s.contrast;
    k.lift.value.set(...s.lift); k.gain.value.set(...s.gain);
    k.grain.value = s.grain; k.scratch.value = s.scratch; k.dust.value = s.dust; k.flicker.value = s.flicker; k.vig.value = s.vig;
  }

  /** Returns whether anything changed (the shaders are then built at the next draw). */
  setTier(tier: PostFxTier, ao = false, lens = false, upscale = false, motionBlur = false): boolean {
    upscale = upscale && tier !== 'off';
    if (tier === this.tier && ao === this.ao && lens === this.lens && upscale === this.upscale && motionBlur === this.motionBlur) return false;
    this.dispose();
    this.tier = tier;
    this.ao = ao;
    this.lens = lens;
    this.motionBlur = motionBlur;
    this.lastFrame = 0;
    this.upscale = upscale;
    lensWarp.k = lens && tier !== 'off' ? LENS_K : 0;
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
        // (The far distance softens only a little, and the sky not at all: smoke and spray draw no depth of their own, so they take
        // the blur of whatever is behind them, and all of it going soft with the sky made her funnel smoke a fuzzy blot.)
        const sky = step(0.99999, depth.sample(p).r);
        return clamp(max(r.sub(2.2).mul(0.16), float(0.6).sub(r).mul(0.16).mul(float(1).sub(sky))).mul(this.aperture), 0, 1);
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
    // Without the lens effects, three faint round ones. With them, the aperture's own six-sided shape, soft-edged and
    // brighter at the rim (or a ring), each in the tint its coating gives it.
    const hex = (q: any) => { const a: any = abs(q); return max(a.x.mul(0.866).add(a.y.mul(0.5)), a.y); };
    const ghost = (t: number, r: number, tint: [number, number, number], ring = false) => {
      const c = vec2(0.5, 0.5).add(vec2(0.5, 0.5).sub(this.sunUV).mul(t));
      const q = toSun(uv()).sub(toSun(c));
      if (!lens) return vec3(...tint).mul(smoothstep(r, r * 0.55, q.length()));
      const d = hex(q), disc = smoothstep(r, r * 0.82, d);
      return vec3(...tint).mul(ring ? disc.mul(smoothstep(r * 0.68, r * 0.92, d)) : disc.mul(smoothstep(r * 0.4, r, d).mul(0.5).add(0.5)));
    };
    const ghosts = lens
      ? ghost(0.3, 0.022, [1, 0.72, 0.42]).add(ghost(0.55, 0.05, [0.35, 0.55, 1])).add(ghost(0.8, 0.013, [1, 0.9, 0.7]))
        .add(ghost(1.1, 0.085, [0.45, 0.9, 0.62], true)).add(ghost(1.35, 0.03, [0.88, 0.5, 1])).add(ghost(1.7, 0.06, [0.4, 0.7, 1]))
        .add(ghost(2.1, 0.12, [1, 0.62, 0.38], true)).mul(this.ghostGain)
      : ghost(0.45, 0.035, [0.25, 0.18, 0.08]).add(ghost(0.95, 0.06, [0.08, 0.16, 0.22])).add(ghost(1.6, 0.025, [0.2, 0.1, 0.22])).mul(0.07);
    // A lens's horizontal streak through the sun (faint: a spherical lens has a little of it, in the haze of its coating).
    const streak = lens ? exp(abs(dv.y).mul(-170)).mul(exp(abs(dv.x).mul(-1.7))).mul(0.08) : float(0);
    const glare = this.sunCol.mul(halo.add(star).add(ghosts).add(streak)).mul(vis);

    // ---- Lens flare (screen space, after Chapman): every bright light seen again, mirrored through the centre ----
    let flare: any = vec3(0);
    if (lens) {
      // The source is the bloom's own picture: what is bright, already spread as wide as a defocused ghost of it would be.
      const bloomed: any = (glow as any).getTextureNode();
      const bright = { sample: (p: any) => max(bloomed.sample(p).rgb.sub(vec3(this.flareThr)), vec3(0)) };
      const tc = vec2(1).sub(uv()).toVar(), gv = vec2(0.5).sub(tc).mul(0.34).toVar();
      const within = (p: any) => step(0, p.x).mul(step(p.x, 1)).mul(step(0, p.y)).mul(step(p.y, 1));
      // (Each ghost's colours part along its line, as glass bends them.)
      const fringe = gv.mul(0.06).toVar();
      const tap = (p: any) => vec3(bright.sample(p.add(fringe)).r, bright.sample(p).g, bright.sample(p.sub(fringe)).b).mul(within(p));
      const fade = (p: any, e: number) => pow(clamp(float(1).sub(p.sub(0.5).length().div(0.7071)), 0, 1), float(e));
      let sum: any = vec3(0);
      const tints: [number, number, number][] = [[1, 0.82, 0.58], [0.5, 0.78, 1], [0.86, 0.58, 1], [0.58, 1, 0.74], [1, 0.66, 0.5]];
      tints.forEach((t, i) => { const p = tc.add(gv.mul(i + 1)).toVar(); sum = sum.add(tap(p).mul(vec3(...t)).mul(fade(p, 6))); });
      // The halo: a ring, wide as half the frame, round the centre on the far side of each light.
      const hp = tc.add(gv.div(max(gv.length(), 1e-4)).mul(0.42)).toVar();
      sum = sum.add(tap(hp).mul(vec3(0.75, 0.88, 1)).mul(fade(hp, 5)).mul(0.4));
      this.flareRt = sized(rtt(vec4(sum, 1), null, null, { resolutionScale: 0.25 }), 0.25);
      flare = this.flareRt.rgb.mul(this.flareGain);
    }

    const hdr = seen.add(glow).add(vec4(rays.add(glare).add(beams).add(flare), 0));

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
    if (lens || this.upscale || motionBlur) {
      // (FXAA is a pass of its own, so what it gives is drawn out before it is sampled again.)
      let shown: any = sized(rtt(final));
      // (The upscaler has nothing to reach for past the last pixels: those are taken from just inside.)
      const inside = (p: any) => (this.upscale ? clamp(p, this.outPx.mul(4), vec2(1).sub(this.outPx.mul(4))) : p);
      if (this.upscale) { this.upscaler = fsr1(shown, 0.85); shown = this.upscaler.getTextureNode(); }
      // Barrel distortion (see LensWarp): the corners stay put, the middle is drawn a little larger.
      const warp = (p: any) => {
        const q = p.sub(0.5), qa = q.mul(vec2(this.aspect, 1)), r2 = dot(qa, qa).div(this.aspect.mul(this.aspect).add(1).mul(0.25));
        return q.mul(float(1).add(r2.mul(LENS_K)).div(1 + LENS_K)).add(0.5);
      };
      const at: any = lens ? warp(uv()).toVar() : uv();
      final = shown.sample(inside(at));
      // What the shutter adds to the picture (nothing, unless the view is moving), carried through the lens's own touches below.
      let smear: any = null;
      if (motionBlur) {
        // Camera motion blur. Each pixel's own motion comes from where it was last frame: its place in the world is
        // known from its depth, and the last frame's view says where that was on the screen. (Everything near moves more
        // than the far sea; what the camera turns about stays sharp; the sky and the horizon streak with a pan.)
        // It is gathered along that line over the time the shutter is open, the taps staggered by a noise that is the
        // same from pixel to pixel but not frame to frame (so it averages out, instead of showing as stepped copies),
        // and what is nearer than the pixel itself is not gathered (the ship's rail never smears into the sea behind it).
        const centre = final.rgb;
        smear = Fn(() => {
          const delta = vec3(0).toVar();
          If(this.shutterOpen.greaterThan(0), () => {
            const rawDepth = (p: any) => depth.sample(clamp(p, 0, 1)).r;
            const here = viewZ(at), nx = at.x.mul(2).sub(1), ny = at.y.mul(2).sub(1).mul(this.ySign);
            const wide = this.tanHalf.mul(this.aspect);
            const was = this.reproj.mul(vec4(nx.mul(wide).mul(here), ny.mul(this.tanHalf).mul(here), here.negate(), 1));
            const ahead = max(was.z.negate(), 0.05);
            const before = vec2(was.x.div(ahead).div(wide).mul(0.5).add(0.5), was.y.div(ahead).div(this.tanHalf).mul(this.ySign).add(1).mul(0.5));
            const moved: any = at.sub(before).mul(this.shutterOpen).toVar();
            const reach = moved.length().toVar();
            const line = moved.mul(min(float(1), float(0.025).div(max(reach, 1e-6))));
            const px = floor(uv().div(this.outPx)).add(this.noiseAt);
            const jitter = fract(fract(dot(px, vec2(0.06711056, 0.00583715))).mul(52.9829189));
            const own = rawDepth(at);
            const TAPS = 12;
            let sum: any = centre, weight: any = float(1);
            for (let i = 0; i < TAPS; i++) {
              const p = at.add(line.mul(jitter.add(i).div(TAPS).sub(0.5)));
              const w = smoothstep(own.sub(0.02), own.sub(0.004), rawDepth(p));
              sum = sum.add(shown.sample(inside(p)).rgb.mul(w)); weight = weight.add(w);
            }
            delta.assign(sum.div(weight).sub(centre));
          });
          return delta;
        })();
      }
      if (lens) {
        // Colour fringing, growing toward the corners as a real lens's lateral chromatic aberration does.
        const q = at.sub(0.5), shift = q.mul(dot(q, q)).mul(0.007);
        let split: any = vec3(shown.sample(inside(at.sub(shift))).r, shown.sample(inside(at)).g, shown.sample(inside(at.add(shift))).b);
        if (smear) split = split.add(smear);
        const p = floor(uv().div(this.outPx)).add(this.grainAt), n = fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
        const l = clamp(dot(split, vec3(0.333)), 0, 1);
        final = vec4(split.add(n.mul(float(0.028).mul(float(1).sub(l)).add(0.006))), 1);
      } else if (smear) final = vec4(final.rgb.add(smear), 1);
    }

    // ---- The look: a film's grade and flaws over the finished picture ----
    {
      const k = this.lk, w = vec3(0.2126, 0.7152, 0.0722);
      // The natural look needs none of the projector, dust or scratch
      // calculations. Branch on the uniform so presets still switch live.
      const source = final;
      final = Fn(() => {
        const result = source.toVar();
        If(k.mix.greaterThan(0), () => {
          const hash = (p: any): any => fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));
          const px = floor(uv().div(this.outPx)), t = k.clock;   // (t: the frame of a 24-a-second film; it all changes with it)
          let c: any = source.rgb;
          // The projector's lamp: a little brighter or dimmer with every frame.
          c = c.mul(float(1).add(hash(vec2(t, 3.1)).sub(0.5).mul(k.flicker).mul(0.2)));
          let lum: any = dot(c, w);
          c = mix(vec3(lum), c, k.sat);
          c = mix(c, vec3(lum).mul(k.tint), k.mono);
          c = clamp(c.sub(0.5).mul(k.contrast).add(0.5), 0, 1);
          lum = dot(c, w);
          c = c.add(k.lift.mul(float(1).sub(lum))).mul(mix(vec3(1), k.gain, lum));
          // Grain: coarser than a pixel on a film, heavier in the shadows. (Two scales, so it is clumped rather than a fine hiss.)
          const fine = hash(px.add(vec2(t.mul(13.7), t.mul(7.1)))).sub(0.5);
          const coarse = hash(floor(px.div(2)).add(vec2(t.mul(5.3), t.mul(9.7)))).sub(0.5);
          c = c.add(fine.mul(0.6).add(coarse.mul(0.7)).mul(k.grain).mul(float(1.2).sub(lum)));
          // Scratches: thin vertical lines that last a frame or two, broken along their length, light and dark.
          for (let n = 0; n < 3; n++) {
            const x = hash(vec2(t, 11 + n * 3.7)), on = step(0.62, hash(vec2(t, 21 + n * 5.3)));
            const broken = step(0.3, hash(vec2(floor(uv().y.mul(7)), t.add(n))));
            const line = smoothstep(0.0016, 0.0, abs(uv().x.sub(x))).mul(on).mul(broken).mul(k.scratch);
            c = n % 2 ? c.sub(line.mul(0.35)) : c.add(line.mul(0.4));
          }
          // Dust: what lies on a real print is mostly tiny and ragged, the odd one a hair, and it is rare. It stays on the frame for a
          // few frames (not a new scatter every time: that is a swarm of insects), sized by the picture's height so it is the same at any
          // resolution, and a few are light (a speck on the negative), most dark.
          const scale = float(1).div(this.outPx.y.mul(1080)), pos = px.mul(scale);          // (pixels as at 1080 high)
          const stay = floor(t.div(3)), CELL = 18;
          const cell = floor(pos.div(CELL)), seed = cell.add(stay.mul(5.17));
          const own = hash(seed), r1 = hash(seed.add(3.3)), r2 = hash(seed.add(8.1)), r3 = hash(seed.add(21.7)), r4 = hash(seed.add(34.2));
          const here = pos.sub(cell.mul(CELL)), centre = vec2(r1, r2).mul(CELL * 0.8).add(CELL * 0.1);
          // A speck: an irregular blot a pixel or three across, its edge torn by noise, mostly a little long one way.
          const rag = hash(px.add(stay)).sub(0.5).mul(1.1), along = vec2(r3.mul(1.6).add(0.7), float(1));
          const blot = step(here.sub(centre).mul(along).length().add(rag), r4.mul(r4).mul(2.6).add(0.7));
          const speck = blot.mul(step(0.9984, own));
          // A hair: a short curved line, a pixel wide, of a dozen pixels or two.
          const hairOn = step(0.99935, hash(seed.add(55.5))), dir = vec2(r3.sub(0.5), r4.sub(0.5)).normalize().mul(r1.mul(14).add(8));
          const bend = vec2(dir.y, dir.x.negate()).mul(0.25), mid = centre.add(dir.mul(0.5)).add(bend);
          const toEnd = (q: any, a: any, b: any) => { const ab = b.sub(a), u = clamp(dot(q.sub(a), ab).div(max(dot(ab, ab), 1e-4)), 0, 1); return q.sub(a.add(ab.mul(u))).length(); };
          const hair = smoothstep(1.0, 0.35, min(toEnd(here, centre, mid), toEnd(here, mid, centre.add(dir)))).mul(hairOn);
          const light = step(0.82, hash(seed.add(77.7)));                                    // (one in six is light)
          const mark = speck.add(hair).mul(k.dust);
          c = c.add(mark.mul(light.mul(0.4)).sub(mark.mul(float(1).sub(light)).mul(0.5)));
          // The corners fall away.
          c = c.mul(float(1).sub(smoothstep(0.38, 1.1, uv().sub(0.5).length().mul(1.41)).mul(k.vig)));
          const bars = step(k.bars, uv().y).mul(step(uv().y, float(1).sub(k.bars)));
          result.assign(vec4(mix(source.rgb, clamp(c, 0, 1), k.mix).mul(bars), source.a));
        });
        return result;
      })();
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
    if (this.motionBlur) {
      const now = performance.now(), elapsed = now - this.lastFrame;
      cam.updateMatrixWorld();
      this.tanHalf.value = Math.tan(cam.getEffectiveFOV() * Math.PI / 360);
      this.ySign.value = (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? -1 : 1;
      this.noiseAt.value = (++this.frames * 7.13) % 61;
      let open = 0;
      if (grain && this.lastFrame && elapsed > 0 && elapsed < 100) {
        const m = this.reproj.value.multiplyMatrices(this.lastInverse, cam.matrixWorld), e = m.elements;
        // A cut (the camera put somewhere else, a floating-origin shift, a new view) is not motion: no streak across it.
        const cut = Math.hypot(e[12], e[13], e[14]) > 40 || e[0] + e[5] + e[10] < 2.4;
        // The shutter is open for a hundred-and-sixtieth of a second or so, however fast the frames come (the share of a
        // frame's motion): enough to take the edge off a pan, never enough to smear the picture.
        const moved = Math.abs(e[12]) + Math.abs(e[13]) + Math.abs(e[14]) > 1e-5
          || Math.abs(e[1]) + Math.abs(e[2]) + Math.abs(e[6]) > 1e-6;
        if (!cut && moved) open = Math.min(0.6, 6 / elapsed);
      }
      this.shutterOpen.value = open;
      this.lastInverse.copy(cam.matrixWorldInverse);
      this.lastFrame = now;
    }
    // The look: the film's frame clock (24 a second) and, for a 2.39:1 print, the bars the screen's shape leaves.
    this.lk.clock.value = Math.floor(performance.now() / (1000 / 24)) % 997;
    this.lk.bars.value = LOOKS[this.look].bars && this.lk.mix.value > 0 ? Math.max(0, (1 - (cam.aspect || 1.78) / 2.39) / 2) : 0;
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
      this.aperture.value = underwater ? 0 : (0.1 + 0.6 * (1 - THREE.MathUtils.smoothstep(f, 25, 150))) * (1 - THREE.MathUtils.smoothstep(f, 450, 900));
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
    // Lens flare: in air only; the lamps throw more of it at night, when they are what is bright.
    if (this.flareRt) this.flareRt.autoUpdate = !underwater && night < 0.6;
    // By day the bloom holds little but the sun and its glitter, faint (its strength is low): the flare is raised to show.
    // Gone by nightfall: then every lamp blooms, and with the night's exposure (and the red and green sidelights) even a
    // small share of it smeared coloured rings and blots across the frame. A lamp's ghost is too faint to see anyway.
    const day = Math.max(0, 1 - night / 0.6);
    this.flareGain.value = underwater ? 0 : 12 * day * day;
    this.under = underwater;
    const exposure = this.renderer.toneMappingExposure || 1;
    this.bloomNode.threshold.value = (1.6 - 0.9 * night) / exposure;
    this.cap.value = 4 / exposure;
    this.flareThr.value = 0.004;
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
    // Screen position, in the post-processing pass's own uv: y runs down the screen on WebGPU, up on WebGL. (Taken
    // as up everywhere, on WebGPU the sun's visibility was read from its mirror image, usually the sea: the glare and
    // rays were off, or drawn in the wrong place.)
    const down = !!(this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend;
    this.sunUV.value.set(p.x * 0.5 + 0.5, down ? 0.5 - p.y * 0.5 : p.y * 0.5 + 0.5);
    this.aspect.value = lensWarp.aspect = cam.aspect || 1;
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
    this.flareRt = null;
    this.rtts = { rays: [], shafts: null };
    this.bloomNode?.dispose();
    this.bloomNode = null;
    this.scenePass = null;
    this.pipeline?.dispose();
    this.pipeline = null;
  }
}
