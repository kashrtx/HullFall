/**
 * The GPU half of the simulated sea: the passes of sea.wgsl on a WebGPU device, recorded as one compute pass a step.
 * It knows nothing of three.js (WaveGrid puts it into the game), so it can be measured by itself.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
// (WebGPU's typings are not a dependency of the project.)
type GPU = any;

export const MAX = { pieces: 4, races: 8, impulses: 16, waves: 16, probes: 48 } as const;
/** The hull table's size: Ocean.setHullMask's. */
export const TABLE = { w: 512, h: 64 } as const;

// Where each array begins in Params (floats).
const HEAD = 20, PIECES = HEAD, RACES = PIECES + MAX.pieces * 20, IMPULSES = RACES + MAX.races * 8, WAVES = IMPULSES + MAX.impulses * 4, PROBES = WAVES + MAX.waves * 8;
const FLOATS = PROBES + MAX.probes * 4;
const BUF = { STORAGE: 0x80, UNIFORM: 0x40, COPY_DST: 0x8, COPY_SRC: 0x4, MAP_READ: 0x1 };

export interface SeaStep {
  x: number; z: number;
  /** Whole cells the square has moved since the last step. */
  moveX: number; moveZ: number;
  dt: number;
  restart: boolean;
  /** How fully the sea's waves are held off her and thrown back, 0…1. */
  reflect: number;
  /** World → ship matrices (column major) and the part of her length each is. */
  pieces: readonly { inv: ArrayLike<number>; xa: number; xb: number }[];
  races: readonly { x0: number; z0: number; x1: number; z1: number; radius: number; foam: number; milk: number; pull?: number }[];
  impulses: readonly { x: number; z: number; radius: number; height: number }[];
  /** The sea's waves: `phase` is the whole argument at (x, z) now. */
  waves: readonly { amp: number; k: number; dx: number; dz: number; phase: number; omega: number }[];
  probes: readonly { x: number; z: number }[];
  /** The surface's drift (m/s: wind and swell) and the clock of its eddies (s, wrapped): what carries foam. */
  driftX?: number; driftZ?: number; clock?: number;
}

export class SeaCompute {
  /** Where she is at the probes, a frame or two late: h, foam, x, z of each. */
  probed = new Float32Array(0);
  /** Milliseconds of GPU the last measured step took (when the device can tell). */
  gpuMs = 0;
  readonly cell: number;
  private readonly params = new Float32Array(FLOATS);
  private readonly uniforms: GPU;
  private readonly table: GPU;
  private readonly buffers: GPU[] = [];
  private readonly reads: { buf: GPU; busy: boolean }[] = [];
  private readonly probeBuf: GPU;
  private passes: { pipe: GPU; group: GPU; x: number; y: number }[] = [];
  private time: { set: GPU; resolve: GPU; read: GPU; busy: boolean } | null = null;
  private dead = false;

  private constructor(private readonly device: GPU, readonly n: number, readonly size: number) {
    this.cell = size / n;
    const make = (bytes: number, usage: number) => { const b = device.createBuffer({ size: bytes, usage }); this.buffers.push(b); return b; };
    this.uniforms = make(FLOATS * 4, BUF.UNIFORM | BUF.COPY_DST);
    this.table = make(TABLE.w * TABLE.h * 8, BUF.STORAGE | BUF.COPY_DST);
    this.probeBuf = make(MAX.probes * 16, BUF.STORAGE | BUF.COPY_SRC);
    for (let i = 0; i < 3; i++) this.reads.push({ buf: make(MAX.probes * 16, BUF.MAP_READ | BUF.COPY_DST), busy: false });
    if (device.features.has('timestamp-query')) {
      this.time = { set: device.createQuerySet({ type: 'timestamp', count: 2 }), resolve: make(16, 0x200 | BUF.COPY_SRC), read: make(16, BUF.MAP_READ | BUF.COPY_DST), busy: false };
    }
  }

  /**
   * @param code sea.wgsl
   * @param output an rgba16float texture of n × n that storage writes may go to
   */
  static async create(device: GPU, code: string, n: number, size: number, output: GPU): Promise<SeaCompute> {
    const s = new SeaCompute(device, n, size);
    try { await s.build(code, output); } catch (e) { s.dispose(); throw e; }
    return s;
  }

  private async build(code: string, output: GPU) {
    const d = this.device, n = this.n, cells = n * n * 16;
    const store = () => { const b = d.createBuffer({ size: cells, usage: BUF.STORAGE }); this.buffers.push(b); return b; };
    const [field, work, kept, next] = [store(), store(), store(), store()];
    const module = d.createShaderModule({ code });
    const bad = (await module.getCompilationInfo()).messages.filter((m: any) => m.type === 'error');
    if (bad.length) throw new Error(`sea.wgsl: ${bad.map((m: any) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; ')}`);
    const res: Record<number, GPU> = {
      0: { buffer: this.uniforms }, 1: { buffer: field }, 2: { buffer: work }, 3: { buffer: kept }, 4: { buffer: next },
      5: { buffer: this.table }, 6: output.createView(), 7: { buffer: this.probeBuf },
    };
    const pass = async (entryPoint: string, uses: number[], constants: Record<string, number>, x: number, y: number) => {
      const pipe = await d.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint, constants } });
      const group = d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: uses.map((binding) => ({ binding, resource: res[binding] })) });
      return { pipe, group, x, y };
    };
    const g = Math.ceil(n / 8), N = { N: n }, F = { N: n, LOG_N: Math.log2(n) };
    this.passes = await Promise.all([
      pass('prep', [0, 1, 2, 3, 4, 5], N, g, g),
      pass('fft', [1, 2], { ...F, INVERSE: 0, ALONG_Z: 0 }, n, 1),
      pass('fft', [1, 2], { ...F, INVERSE: 0, ALONG_Z: 1 }, n, 1),
      pass('propagate', [0, 1, 2], N, g, g),
      pass('fft', [1, 2], { ...F, INVERSE: 1, ALONG_Z: 0 }, n, 1),
      pass('fft', [1, 2], { ...F, INVERSE: 1, ALONG_Z: 1 }, n, 1),
      pass('finish', [1, 2, 3, 4], N, g, g),
      pass('publish', [0, 1, 2, 3, 6], N, g, g),
      pass('probe', [0, 2, 3, 7], N, 1, 1),
    ]);
  }

  /** How far the hull reaches to starboard and to port (m, signed), TABLE.w along by TABLE.h up, and the box it spans. */
  setHull(breadths: Float32Array, xMin: number, xMax: number, yMax: number) {
    this.device.queue.writeBuffer(this.table, 0, breadths);
    this.params.set([xMin, xMax, yMax, 0], 8);
  }

  step(s: SeaStep) {
    if (this.dead || !this.passes.length) return;
    const P = this.params, d = this.device;
    P.set([s.x, s.z, this.size, s.dt, s.moveX, s.moveZ, s.restart ? 1 : 0, s.reflect], 0);
    const np = Math.min(s.pieces.length, MAX.pieces), nr = Math.min(s.races.length, MAX.races), ni = Math.min(s.impulses.length, MAX.impulses);
    const nw = Math.min(s.waves.length, MAX.waves), nq = Math.min(s.probes.length, MAX.probes);
    P.set([np, nr, ni, nw, nq, s.driftX ?? 0, s.driftZ ?? 0, s.clock ?? 0], 12);
    for (let i = 0; i < np; i++) { const p = s.pieces[i], o = PIECES + i * 20; P.set(p.inv, o); P[o + 16] = p.xa; P[o + 17] = p.xb; }
    for (let i = 0; i < nr; i++) { const r = s.races[i]; P.set([r.x0, r.z0, r.x1, r.z1, r.radius, r.foam, r.milk, r.pull ?? 0], RACES + i * 8); }
    for (let i = 0; i < ni; i++) { const m = s.impulses[i]; P.set([m.x, m.z, m.radius, m.height], IMPULSES + i * 4); }
    for (let i = 0; i < nw; i++) { const w = s.waves[i]; P.set([w.amp, w.k, w.dx, w.dz, w.phase, w.omega, 0, 0], WAVES + i * 8); }
    for (let i = 0; i < nq; i++) { P[PROBES + i * 4] = s.probes[i].x; P[PROBES + i * 4 + 1] = s.probes[i].z; }
    d.queue.writeBuffer(this.uniforms, 0, P);

    const enc = d.createCommandEncoder();
    const t = this.time && !this.time.busy ? this.time : null;
    const cp = enc.beginComputePass(t ? { timestampWrites: { querySet: t.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
    this.passes.forEach((p, i) => {
      if (i === this.passes.length - 1 && !nq) return;
      cp.setPipeline(p.pipe);
      cp.setBindGroup(0, p.group);
      cp.dispatchWorkgroups(p.x, p.y);
    });
    cp.end();
    if (t) { enc.resolveQuerySet(t.set, 0, 2, t.resolve, 0); enc.copyBufferToBuffer(t.resolve, 0, t.read, 0, 16); }
    const r = nq ? this.reads.find((q) => !q.busy) : undefined;
    if (r) enc.copyBufferToBuffer(this.probeBuf, 0, r.buf, 0, nq * 16);
    d.queue.submit([enc.finish()]);
    if (t) this.collect(t, 16, (m) => { const v = new BigUint64Array(m); this.gpuMs = Number(v[1] - v[0]) / 1e6; });
    if (r) this.collect({ read: r.buf, set busy(b: boolean) { r.busy = b; } }, nq * 16, (m) => { this.probed = new Float32Array(m); });
  }

  private collect(q: { read: GPU; busy: boolean }, bytes: number, take: (copy: ArrayBuffer) => void) {
    q.busy = true;
    q.read.mapAsync(1, 0, bytes).then(() => {
      if (!this.dead) { take(q.read.getMappedRange(0, bytes).slice(0)); q.read.unmap(); }
      q.busy = false;
    }, () => { q.busy = false; });   // (torn down meanwhile)
  }

  dispose() {
    this.dead = true;
    for (const b of this.buffers) b.destroy();
    this.time?.set.destroy();
    this.passes = [];
  }
}
