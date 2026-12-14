import { G, rng } from '../core/math';

/**
 * Linear (Airy) deep-water wave field built from a Pierson–Moskowitz spectrum.
 * The SAME function drives the rendered ocean and the hydrostatic pressure on the hull,
 * so what you see is exactly what the ship feels.
 * (M3 replaces this with a GPU FFT ocean plus a matching CPU sampler.)
 */
export interface WaveComponent {
  amp: number;   // m
  k: number;     // rad/m
  omega: number; // rad/s
  dx: number;    // unit direction
  dz: number;
  phase: number;
}

export interface SeaState {
  /** Significant wave height Hs (m). 0 = flat calm (the night of 14 April 1912). */
  significantHeight: number;
  /** Direction waves travel TOWARD, degrees clockwise from +x (ship's initial heading). */
  directionDeg: number;
  /** Directional spread, degrees either side. */
  spreadDeg: number;
  components: number;
  seed: number;
}

export const defaultSeaState: SeaState = {
  significantHeight: 1.2,
  directionDeg: 60,
  spreadDeg: 35,
  components: 12,
  seed: 1912,
};

const INV_TAU = 1 / (2 * Math.PI);
/**
 * cos(2π·q) to 6·10⁻⁸. The wave sums are the hottest code in the game (every hull vertex, every step),
 * and Math.cos costs several times this.
 */
function cosTurns(q: number): number {
  q -= Math.floor(q + 0.5);
  const s = 0.25 - (q < 0 ? -q : q), x = s * 6.283185307179586, x2 = x * x;
  return x * (1 + x2 * (-1.6666666666666666e-1 + x2 * (8.333333333333333e-3 + x2 * (-1.984126984126984e-4 + x2 * (2.7557319223985893e-6 - x2 * 2.505210838544172e-8)))));
}
/** e^(−u) for u = i / DECAY_N, read with linear interpolation (relative error < 2·10⁻⁶). */
const DECAY_N = 256, DECAY_MAX = 16;
const DECAY = Float64Array.from({ length: DECAY_N * DECAY_MAX + 2 }, (_, i) => Math.exp(-i / DECAY_N));

export class WaveField {
  comps: WaveComponent[] = [];
  /** The components in flat arrays, in turns instead of radians: wavenumber along x and z, phase at `atT`. */
  private a = new Float64Array(0); private k = new Float64Array(0);
  private kx = new Float64Array(0); private kz = new Float64Array(0); private ph = new Float64Array(0);
  private atT = NaN;
  private kMin = 0;
  /** Σ|amp|: no crest can rise above this (fast path for points clear of the water). */
  private maxAmp = 0;
  state: SeaState;
  /** Floating origin: world coordinates are relative to this map position (m, +x north, +z east). */
  origin = { x: 0, z: 0 };

  constructor(state: SeaState = defaultSeaState) {
    this.state = { ...state };
    this.rebuild();
  }

  set(state: Partial<SeaState>) {
    Object.assign(this.state, state);
    this.rebuild();
  }

  rebuild() {
    this.build();
    this.maxAmp = this.comps.reduce((a, c) => a + Math.abs(c.amp), 0);
    const cs = this.comps;
    this.a = Float64Array.from(cs, (c) => c.amp);
    this.k = Float64Array.from(cs, (c) => c.k);
    this.kx = Float64Array.from(cs, (c) => c.k * c.dx * INV_TAU);
    this.kz = Float64Array.from(cs, (c) => c.k * c.dz * INV_TAU);
    this.ph = new Float64Array(cs.length);
    this.kMin = cs.reduce((m, c) => Math.min(m, c.k), Infinity);
    this.atT = NaN;
  }

  /** Phases at time t (kept until the time or the waves change). */
  private phases(t: number) {
    this.atT = t;
    this.comps.forEach((c, i) => { const q = (c.phase - c.omega * t) * INV_TAU; this.ph[i] = q - Math.floor(q); });
  }

  private build() {
    const { significantHeight: hs, directionDeg, spreadDeg, components: n, seed } = this.state;
    this.comps = [];
    if (hs <= 0.001) return;
    const rand = rng(seed);
    // Pierson–Moskowitz: Hs = 0.21 U²/g, ωp = 0.877 g/U
    const U = Math.sqrt((hs * G) / 0.21);
    const wp = (0.877 * G) / U;
    const alpha = 0.0081;
    const spectrum = (w: number) => ((alpha * G * G) / w ** 5) * Math.exp(-1.25 * (wp / w) ** 4);
    const wMin = 0.65 * wp, wMax = 3.2 * wp;
    // Geometric spacing gives more resolution near the peak.
    const ratio = Math.pow(wMax / wMin, 1 / n);
    let sumVar = 0;
    for (let i = 0; i < n; i++) {
      const w0 = wMin * ratio ** i, w1 = w0 * ratio;
      const w = Math.sqrt(w0 * w1) * (0.97 + 0.06 * rand());
      const S = spectrum(w);
      const amp = Math.sqrt(2 * S * (w1 - w0));
      sumVar += (amp * amp) / 2;
      const dir = ((directionDeg + (rand() * 2 - 1) * spreadDeg) * Math.PI) / 180;
      this.comps.push({ amp, k: (w * w) / G, omega: w, dx: Math.cos(dir), dz: Math.sin(dir), phase: rand() * Math.PI * 2 });
    }
    // Rescale so the discrete set reproduces the requested Hs exactly (Hs = 4√m0).
    const scale = hs / (4 * Math.sqrt(sumVar));
    for (const c of this.comps) {
      c.amp *= scale;
      c.phase += c.k * (c.dx * this.origin.x + c.dz * this.origin.z);
    }
  }

  /**
   * Move the floating origin by (dx, dz): local coordinates shrink by that much, so each component's
   * phase absorbs the shift and the sea surface stays exactly where it was on the map.
   */
  shiftOrigin(dx: number, dz: number) {
    this.origin.x += dx;
    this.origin.z += dz;
    for (const c of this.comps) c.phase += c.k * (c.dx * dx + c.dz * dz);
    this.atT = NaN;
  }

  /** Surface elevation at world (x, z) and time t. */
  height(x: number, z: number, t: number, fade = 1): number {
    if (t !== this.atT) this.phases(t);
    const { a, kx, kz, ph } = this;
    let h = 0;
    for (let i = 0; i < a.length; i++) h += a[i] * cosTurns(kx[i] * x + kz[i] * z + ph[i]);
    return h * fade;
  }

  /**
   * Pressure head (p / ρg, metres) at a world point, including wave pressure.
   * Below mean level: hydrostatic + linear Froude–Krylov wave pressure decaying as e^{ky}.
   * Inside a crest (above mean level): hydrostatic from the local surface.
   * Positive ⇔ the point is under water.
   */
  pressureHead(x: number, y: number, z: number, t: number): number {
    // Above every possible crest (most of a floating hull): dry, no wave sum needed.
    if (y > this.maxAmp) return -y;
    if (y > 0) return this.height(x, z, t) - y;
    let h = -y;
    if (-y * this.kMin > 10) return h; // deeper than any of the waves reach
    if (t !== this.atT) this.phases(t);
    const { a, k, kx, kz, ph } = this;
    for (let i = 0; i < a.length; i++) {
      const u = -k[i] * y * DECAY_N;
      if (u >= DECAY_N * DECAY_MAX) continue;
      const j = u | 0, e = DECAY[j];
      const amp = a[i] * (e + (DECAY[j + 1] - e) * (u - j));
      if (amp < 1e-4) continue; // short waves die out with depth
      h += amp * cosTurns(kx[i] * x + kz[i] * z + ph[i]);
    }
    return h;
  }

  /** Height plus slope (∂h/∂x, ∂h/∂z) for normals. */
  sample(x: number, z: number, t: number, fade: number, out: { h: number; sx: number; sz: number }) {
    let h = 0, sx = 0, sz = 0;
    const cs = this.comps;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const a = c.k * (c.dx * x + c.dz * z) - c.omega * t + c.phase;
      const s = Math.sin(a);
      h += c.amp * Math.cos(a);
      const d = -c.amp * c.k * s;
      sx += d * c.dx;
      sz += d * c.dz;
    }
    out.h = h * fade; out.sx = sx * fade; out.sz = sz * fade;
    return out;
  }

  /** Peak period in seconds (for display). */
  peakPeriod(): number {
    const hs = this.state.significantHeight;
    if (hs <= 0.001) return 0;
    const U = Math.sqrt((hs * G) / 0.21);
    return (2 * Math.PI) / ((0.877 * G) / U);
  }
}

/** Beaufort-ish label for a significant wave height (open-ocean, fully developed). */
export function seaStateLabel(hs: number): string {
  const table: [number, string][] = [
    [0.05, 'Glassy calm (Beaufort 0)'], [0.2, 'Calm, rippled (1)'], [0.6, 'Smooth (2)'],
    [1.0, 'Slight (3)'], [2.0, 'Moderate (4)'], [3.0, 'Rough (5)'], [4.0, 'Very rough (6)'],
    [5.5, 'High (7)'], [7.5, 'Very high (8)'], [10, 'Very high (9)'], [12.5, 'Phenomenal (10)'],
  ];
  for (const [h, l] of table) if (hs <= h) return l;
  return 'Phenomenal (11–12)';
}
