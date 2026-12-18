import * as THREE from 'three/webgpu';
import { rng } from '../core/math';

/**
 * Generated, seamlessly tiling textures shared by the sky, the sea and the ship. Each is made once, on first use:
 * nothing is downloaded, and a new material gets its detail by asking for one of these.
 */

const made = new Map<string, THREE.DataTexture>();
function tile(key: string, size: number, fill: (data: Uint8Array, size: number) => void): THREE.DataTexture {
  const had = made.get(key);
  if (had) return had;
  const data = new Uint8Array(size * size * 4);
  fill(data, size);
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 16;
  t.needsUpdate = true;
  made.set(key, t);
  return t;
}

/** Smooth value noise on an n × n lattice that repeats, over 0…1. */
function lattice(n: number, rand: () => number) {
  const g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  return (u: number, v: number) => {
    const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10), sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = xi % n, b = (a + 1) % n, c = (yi % n) * n, d = ((yi + 1) % n) * n;
    return (g[c + a] * (1 - sx) + g[c + b] * sx) * (1 - sy) + (g[d + a] * (1 - sx) + g[d + b] * sx) * sy;
  };
}

/**
 * Four unrelated cloud-like patterns (fractal noise) in R, G, B, A, evened out so every value 0…1 is equally common:
 * "noise > 1 − c" covers just the share c.
 */
export const noiseMap = () => tile('noise', 512, (data, size) => {
  const sums = new Float32Array(size * size), order = new Uint32Array(4097);
  for (let ch = 0; ch < 4; ch++) {
    const rand = rng(911 + ch * 77), oct = [5, 10, 20, 40, 80, 160].map((n) => lattice(n + (ch & 1), rand));
    for (let j = 0, k = 0; j < size; j++) for (let i = 0; i < size; i++, k++) {
      let v = 0, a = 0.5;
      for (const o of oct) { v += a * o(i / size, j / size); a *= 0.52; }
      sums[k] = v;
    }
    order.fill(0);
    for (const v of sums) order[1 + Math.min(4095, (v * 4096) | 0)]++;
    for (let i = 1; i <= 4096; i++) order[i] += order[i - 1];
    for (let k = 0; k < sums.length; k++) data[k * 4 + ch] = (order[Math.min(4095, (sums[k] * 4096) | 0)] / sums.length) * 255;
  }
});

/**
 * Normal map of short wind waves, those too short for the displaced grid. Built from whole wave numbers, so it tiles
 * exactly; more of them run along +x than across it, so a layer can be laid down the wind.
 */
export const rippleNormalMap = () => tile('ripples', 512, (data, size) => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sx = new Float32Array(size * size), sz = new Float32Array(size * size), row = new Float32Array(size);
  for (let n = 0; n < 130; n++) {
    const m = 1.5 * Math.pow(34, rand()), ang = rand() * Math.PI * 2;
    const kx = Math.round(Math.cos(ang) * m), kz = Math.round(Math.sin(ang) * m), p = rand() * Math.PI * 2;
    if (!kx && !kz) continue;
    const k = Math.hypot(kx, kz), a = (0.105 * (0.3 + 0.7 * (kx / k) ** 2)) / k ** 0.5;
    for (let i = 0; i < size; i++) row[i] = Math.cos((i / size) * Math.PI * 2 + p) * a;
    for (let j = 0, o = 0; j < size; j++) for (let i = 0; i < size; i++, o++) {
      const c = row[(((kx * i + kz * j) % size) + size) % size];
      sx[o] -= (kx / k) * c; sz[o] -= (kz / k) * c;
    }
  }
  for (let o = 0; o < sx.length; o++) {
    const il = 1 / Math.sqrt(sx[o] * sx[o] + sz[o] * sz[o] + 1);
    data[o * 4] = Math.round((sx[o] * il * 0.5 + 0.5) * 255);
    data[o * 4 + 1] = Math.round((sz[o] * il * 0.5 + 0.5) * 255);
    data[o * 4 + 2] = Math.round((il * 0.5 + 0.5) * 255);
    data[o * 4 + 3] = 255;
  }
});

/** Foam: R lacing of thin bright threads, G finer bubbles (closed cells). */
export const foamMap = () => tile('foam', 512, (data, size) => {
  const rand = rng(4242), oct = [4, 8, 16, 32, 64].map((n) => lattice(n, rand)), cells = worley(34, rng(99)), warp = lattice(9, rand);
  for (let j = 0, o = 0; j < size; j++) for (let i = 0; i < size; i++, o += 4) {
    const u = i / size, v = j / size;
    let s = 0, w = 0, a = 1;
    for (const f of oct) { s += (1 - Math.abs(f(u, v) * 2 - 1)) * a; w += a; a *= 0.6; }
    const c = cells(u + 0.03 * warp(u, v), v + 0.03 * warp(v, u));
    data[o] = Math.max(0, Math.min(1, (s / w - 0.35) * 1.8)) * 255;
    data[o + 1] = Math.max(0, Math.min(1, 1 - (c[1] - c[0]) * 1.9)) * 255;
    data[o + 2] = 0; data[o + 3] = 255;
  }
});

/** Distance to the nearest and second nearest of n × n scattered points, in cells. */
function worley(n: number, rand: () => number) {
  const px = new Float32Array(n * n), py = new Float32Array(n * n), out: [number, number] = [0, 0];
  for (let i = 0; i < px.length; i++) { px[i] = rand(); py[i] = rand(); }
  return (u: number, v: number) => {
    const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y);
    let a = 9, b = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const k = (((yi + dj) % n) + n) % n * n + (((xi + di) % n) + n) % n, d = Math.hypot(xi + di + px[k] - x, yi + dj + py[k] - y);
      if (d < a) { b = a; a = d; } else if (d < b) b = d;
    }
    out[0] = a; out[1] = b;
    return out;
  };
}

/** The net of light that waves throw on what is under them (or beside them): bright lines between dark cells. */
export const causticMap = () => tile('caustics', 256, (data, size) => {
  const rand = rng(31), cells = worley(7, rand), wx = lattice(5, rand), wy = lattice(5, rand);
  for (let j = 0, o = 0; j < size; j++) for (let i = 0; i < size; i++, o += 4) {
    const u = i / size, v = j / size, c = cells(u + 0.12 * wx(u, v), v + 0.12 * wy(u, v));
    const d = Math.max(0, 1 - (c[1] - c[0]) * 1.5);
    data[o] = data[o + 1] = data[o + 2] = d * d * 255; data[o + 3] = 255;
  }
});
