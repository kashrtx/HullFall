// The sea round her: linear water waves on a square, solved exactly in wavenumber (see SeaCompute.ts).
//   h_t = |k| phi,  phi_t = -g h      so every wave runs at its own speed, omega^2 = g |k|, at any time step.
// One step: prep → FFT (x, z) → propagate → inverse FFT (x, z) → finish → probe.

override N: u32 = 512;
override LOG_N: u32 = 9;
override INVERSE: bool = false;
override ALONG_Z: bool = false;

const G = 9.81;
const PI = 3.14159265358979;
// Depths at which the hull's section is taken, the thickness each stands for, and the depth each group pushes from.
const DEPTH = array<f32, 10>(0.5, 1.5, 2.5, 3.5, 5.0, 7.0, 9.0, 11.0, 13.5, 17.5);
const THICK = array<f32, 10>(1.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0, 2.0, 3.0, 5.0);
const SHALLOW = 4u;
// Share of a wave's height that comes back off her side.
const REFLECTED = 0.7;
const Z_SHALLOW = 1.8;
const Z_DEEP = 7.0;

struct Piece { inv: mat4x4<f32>, span: vec4<f32> }
struct Race { ends: vec4<f32>, kind: vec4<f32> }     // x0 z0 x1 z1; radius, foam/s, milk/s, pull (m of head: then foam is a level)
struct Wave { a: vec4<f32>, b: vec4<f32> }           // amp, k, dirX, dirZ; phase at the middle, omega
struct Params {
  centre: vec2<f32>, size: f32, dt: f32,
  moved: vec2<f32>, restart: f32, reflect: f32,
  hull: vec4<f32>,                                   // table's x min, x max, y max
  count: vec4<f32>,                                  // pieces, races, impulses, waves
  count2: vec4<f32>,                                 // probes
  pieces: array<Piece, 4>,
  races: array<Race, 8>,
  impulses: array<vec4<f32>, 16>,                    // x, z, radius, height
  waves: array<Wave, 16>,
  probes: array<vec4<f32>, 48>,
}

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> field: array<vec4<f32>>;    // h, phi; hull sources while a step runs
@group(0) @binding(2) var<storage, read_write> work: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> kept: array<vec4<f32>>;     // foam, milk, hull shallow and deep (m)
@group(0) @binding(4) var<storage, read_write> next: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> hullTable: array<vec2<f32>>;      // reach to starboard and to port, signed
@group(0) @binding(6) var output: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var<storage, read_write> probed: array<vec4<f32>>;

fn at(x: i32, z: i32) -> u32 {
  let last = i32(N) - 1;
  return u32(clamp(z, 0, last)) * N + u32(clamp(x, 0, last));
}

// The sea's slow eddies (the same field as SurfaceFlow.ts, which the foam and spray particles use): m/s.
fn surfaceFlow(w: vec2<f32>, T: f32) -> vec2<f32> {
  return 0.22 * vec2<f32>(sin(0.043 * w.y + 0.37 * T) + 0.6 * sin(0.113 * w.x - 0.29 * T + 2.0),
                          cos(0.051 * w.x - 0.41 * T) + 0.6 * cos(0.127 * w.y + 0.33 * T + 1.0));
}

fn worldAt(id: vec2<u32>) -> vec2<f32> {
  return P.centre + (vec2<f32>(id) + 0.5 - f32(N) * 0.5) * (P.size / f32(N));
}

const TW = 512;
const TH = 64;
fn breadths(u: f32, v: f32) -> vec2<f32> {
  let fx = clamp(u * f32(TW) - 0.5, 0.0, f32(TW - 1));
  let fy = clamp(v * f32(TH) - 0.5, 0.0, f32(TH - 1));
  let i = i32(fx); let j = i32(fy);
  let i1 = min(i + 1, TW - 1); let j1 = min(j + 1, TH - 1);
  return mix(mix(hullTable[j * TW + i], hullTable[j * TW + i1], fx - f32(i)),
             mix(hullTable[j1 * TW + i], hullTable[j1 * TW + i1], fx - f32(i)), fy - f32(j));
}

/// How much hull stands in the column of sea here, shallow and deep (m), and the share of it at the surface.
fn hullColumn(w: vec2<f32>) -> vec3<f32> {
  var sum = vec3<f32>(0.0);
  let cell = P.size / f32(N);
  for (var p = 0u; p < u32(P.count.x); p++) {
    let piece = P.pieces[p];
    let o = (piece.inv * vec4<f32>(w.x, 0.0, w.y, 1.0)).xyz;
    let down = -(piece.inv * vec4<f32>(0.0, 1.0, 0.0, 0.0)).xyz;
    // Nowhere near her along 20 m of depth: most of the sea.
    let reach = abs(down) * 20.0 + cell;
    if (o.x < piece.span.x - reach.x || o.x > piece.span.y + reach.x || abs(o.z) > 16.0 + reach.z
        || o.y < -reach.y || o.y > P.hull.z + reach.y) { continue; }
    for (var k = 0u; k < 10u; k++) {
      let q = o + down * DEPTH[k];
      if (q.y < 0.0 || q.y > P.hull.z) { continue; }
      let ends = clamp((q.x - piece.span.x) / cell + 0.5, 0.0, 1.0) * clamp((piece.span.y - q.x) / cell + 0.5, 0.0, 1.0);
      if (ends <= 0.0) { continue; }
      let both = breadths((q.x - P.hull.x) / (P.hull.y - P.hull.x), q.y / P.hull.z);
      if (both.x + both.y <= 0.04) { continue; }
      let share = ends * clamp((min(q.z + 0.5 * cell, both.x) - max(q.z - 0.5 * cell, -both.y)) / cell, 0.0, 1.0);
      if (k < SHALLOW) { sum.x += share * THICK[k]; } else { sum.y += share * THICK[k]; }
      if (k == 0u) { sum.z += share; }
    }
  }
  return sum;
}

@compute @workgroup_size(8, 8)
fn prep(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.xy;
  let i = id.y * N + id.x;
  let w = worldAt(id);
  let cell = P.size / f32(N);
  let hull = hullColumn(w);
  if (P.restart > 0.5) {
    work[i] = vec4<f32>(0.0);
    next[i] = vec4<f32>(0.0, 0.0, hull.xy);
    return;
  }
  // The square has moved on by whole cells: take what was here in the world.
  let s = vec2<i32>(id) + vec2<i32>(P.moved);
  let inside = all(s >= vec2<i32>(0)) && all(s < vec2<i32>(i32(N)));
  var h = 0.0; var phi = 0.0; var slope = 0.0;
  var old = vec4<f32>(0.0, 0.0, hull.xy);
  // What the four cells about it hold of the aerated water (the wake's body), for it to spread into.
  var around = 0.0;
  if (inside) {
    let j = at(s.x, s.y);
    let here = field[j].xy;
    old = kept[j];
    // The foam and the aerated water are carried by the sea's surface (wind, swell and its eddies), looked for where the water
    // now here was a moment ago: a wake drifts, meanders and tears into patches as it ages, and is no ruler-straight lane.
    let carried = vec2<f32>(P.count2.y, P.count2.z) + surfaceFlow(w, P.count2.w);
    let back = vec2<f32>(s) - carried * (P.dt / cell);
    let b0 = vec2<i32>(floor(back)); let bf = back - vec2<f32>(b0);
    let adv = mix(mix(kept[at(b0.x, b0.y)], kept[at(b0.x + 1, b0.y)], bf.x), mix(kept[at(b0.x, b0.y + 1)], kept[at(b0.x + 1, b0.y + 1)], bf.x), bf.y);
    old = vec4<f32>(adv.x, adv.y, old.z, old.w);
    around = 0.25 * (kept[at(s.x - 1, s.y)].y + kept[at(s.x + 1, s.y)].y + kept[at(s.x, s.y - 1)].y + kept[at(s.x, s.y + 1)].y);
    let l = field[at(s.x - 1, s.y)].xy; let r = field[at(s.x + 1, s.y)].xy;
    let d = field[at(s.x, s.y - 1)].xy; let u = field[at(s.x, s.y + 1)].xy;
    slope = length(vec2<f32>(r.x - l.x, u.x - d.x)) / (2.0 * cell);
    // Too steep to stand: it breaks, and loses what made it so.
    let breaking = smoothstep(0.32, 0.65, slope) * min(1.0, P.dt * 4.0);
    h = mix(here.x, 0.25 * (l.x + r.x + d.x + u.x), breaking);
    phi = mix(here.y, 0.25 * (l.y + r.y + d.y + u.y), breaking);
  }
  h = clamp(h, -7.0, 7.0);

  let pushed = hull.xy - old.zw;
  // The sea's own waves cannot go through her: inside, this is drawn toward what cancels them, and the same comes
  // off her side. Drawn toward, never pushed by their rate of rise: that fed her whole length in step with them and
  // heaped water metres high beside her in a moderate sea. But it soaks up what she pushes aside as well, so only as
  // far as there is a sea, and as she lies still (P.reflect): under way, her own waves are the ones to keep.
  if (hull.z > 0.001 && P.count.w > 0.5) {
    var there = 0.0; var all = 0.0;
    for (var k = 0u; k < u32(P.count.w); k++) {
      let v = P.waves[k];
      there += v.a.x * cos(v.a.y * dot(v.a.zw, w - P.centre) + v.b.x);
      all += v.a.x;
    }
    h = mix(h, -there * REFLECTED, hull.z * min(1.0, all) * P.reflect * (1.0 - exp(-P.dt * 2.0)));
  }
  for (var k = 0u; k < u32(P.count.z); k++) {
    let im = P.impulses[k];
    let q = (w - im.xy) / im.z;
    let r2 = dot(q, q);
    if (r2 < 9.0) { h += im.w * (1.0 - r2) * exp(-r2); }
  }

  var foam = old.x * exp(-P.dt / 8.0);
  // The wake's aerated water lasts the better part of a minute, and spreads as it goes (turbulence: ≈ 1.6 m²/s, so the lane a
  // screw leaves a few metres wide is twice that a minute on, and thinner), and so it dies away by degrees.
  var milk = mix(old.y, around, min(0.6, 4.0 * 1.6 * P.dt / (cell * cell))) * exp(-P.dt / 75.0);
  foam += smoothstep(0.17, 0.36, slope) * smoothstep(-0.2, 0.5, h) * P.dt * 1.6;
  // Water thrown against her plating.
  let thrown = max(pushed.x, 0.0) / max(P.dt, 0.001);
  foam += smoothstep(0.5, 3.0, thrown) * P.dt * 1.5;
  for (var k = 0u; k < u32(P.count.y); k++) {
    let race = P.races[k];
    let a = race.ends.xy; let b = race.ends.zw - a;
    let t = clamp(dot(w - a, b) / max(dot(b, b), 0.01), 0.0, 1.0);
    let off = length(w - a - b * t) / race.kind.x;
    if (off < 1.6) {
      let e = exp(-2.2 * off * off);
      milk += race.kind.z * e * P.dt;
      if (race.kind.w > 0.0) {
        // Drawn down as by that much less pressure: a hollow that stands, and cannot grow.
        phi -= G * race.kind.w * e * P.dt;
        foam = max(foam, race.kind.y * e);
      } else {
        foam += race.kind.y * e * P.dt;
      }
    }
  }

  // The last tenth is let die away, so nothing comes round from the far side.
  let from_edge = min(vec2<f32>(id) + 0.5, vec2<f32>(f32(N)) - vec2<f32>(id) - 0.5) / f32(N);
  let edge = smoothstep(0.0, 0.1, min(from_edge.x, from_edge.y));
  let keep = exp(-(1.0 - edge) * P.dt * 3.0) * smoothstep(0.0, 0.012, min(from_edge.x, from_edge.y));

  work[i] = vec4<f32>(h * keep, phi * keep, pushed * edge);
  next[i] = vec4<f32>(min(foam, 1.2) * keep, min(milk, 1.0) * keep, hull.xy);
}

fn cmul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return vec2<f32>(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
fn conjugate(a: vec2<f32>) -> vec2<f32> { return vec2<f32>(a.x, -a.y); }

// A whole row or column in the workgroup's own memory, so an axis costs one dispatch rather than one a stage.
var<workgroup> line: array<vec4<f32>, N>;

@compute @workgroup_size(64)
fn fft(@builtin(local_invocation_index) me: u32, @builtin(workgroup_id) group: vec3<u32>) {
  let each = N / 64u;
  let stride = select(1u, N, ALONG_Z);
  let start = select(group.x * N, group.x, ALONG_Z);
  for (var k = 0u; k < each; k++) {
    let i = me * each + k;
    let src = start + i * stride;
    var v: vec4<f32>;
    if (INVERSE) { v = field[src]; } else { v = work[src]; }
    line[reverseBits(i) >> (32u - LOG_N)] = v;
  }
  workgroupBarrier();
  let sign = select(-1.0, 1.0, INVERSE);
  for (var stage = 0u; stage < LOG_N; stage++) {
    let half = 1u << stage;
    for (var k = 0u; k < each / 2u; k++) {
      let b = me * (each / 2u) + k;
      let j = b & (half - 1u);
      let p = ((b >> stage) << (stage + 1u)) + j;
      let angle = sign * PI * f32(j) / f32(half);
      let tw = vec2<f32>(cos(angle), sin(angle));
      let a = line[p];
      let o = line[p + half];
      let t = vec4<f32>(cmul(o.xy, tw), cmul(o.zw, tw));
      line[p] = a + t;
      line[p + half] = a - t;
    }
    workgroupBarrier();
  }
  for (var k = 0u; k < each; k++) {
    let i = me * each + k;
    let dst = start + i * stride;
    if (INVERSE) { field[dst] = line[i]; } else { work[dst] = line[i]; }
  }
}

@compute @workgroup_size(8, 8)
fn propagate(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.xy;
  let other = (vec2<u32>(N) - id) % vec2<u32>(N);
  let a = work[id.y * N + id.x];
  let b = work[other.y * N + other.x];
  let bz = conjugate(b.xy); let bs = conjugate(b.zw);
  // h and phi went through as one complex field, the two layers of hull source as another: part them again.
  var h = 0.5 * (a.xy + bz);
  let d = 0.5 * (a.xy - bz);
  var phi = vec2<f32>(d.y, -d.x);
  let shallow = 0.5 * (a.zw + bs);
  let e = 0.5 * (a.zw - bs);
  let deep = vec2<f32>(e.y, -e.x);

  let m = vec2<f32>(vec2<i32>(id) - vec2<i32>(i32(N)) * vec2<i32>(id >= vec2<u32>(N / 2u)));
  let k = length(m) * 2.0 * PI / P.size;
  var out = vec2<f32>(0.0);
  if (k > 0.0) {
    let w = sqrt(G * k);
    let c = cos(w * P.dt); let s = sin(w * P.dt);
    let src = shallow * exp(-k * Z_SHALLOW) + deep * exp(-k * Z_DEEP);
    let hm = h + 0.5 * src;                      // half the push before the waves run, half after
    let h1 = hm * c + phi * (k / w) * s + 0.5 * src;
    let p1 = phi * c - hm * (G / w) * s;
    // The shortest waves the grid holds are smoothed away before they can ring.
    let q = k * (P.size / f32(N)) / PI;
    let kept_share = exp(-P.dt * (0.004 + 2.5 * q * q * q * q));
    out = (h1 + vec2<f32>(-p1.y, p1.x)) * kept_share;
  }
  field[id.y * N + id.x] = vec4<f32>(out, 0.0, 0.0);
}

@compute @workgroup_size(8, 8)
fn finish(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.xy;
  let i = id.y * N + id.x;
  let f = field[i].xy / f32(N * N);
  // (The other cells are still unscaled, or already scaled, as the invocations fall: so the work buffer carries h out.)
  work[i] = vec4<f32>(f, 0.0, 0.0);
  kept[i] = next[i];
}

@compute @workgroup_size(8, 8)
fn publish(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = vec2<i32>(gid.xy);
  let i = at(id.x, id.y);
  let cell = P.size / f32(N);
  let here = work[i];
  field[i] = here;
  let sx = (work[at(id.x + 1, id.y)].x - work[at(id.x - 1, id.y)].x) / (2.0 * cell);
  let sz = (work[at(id.x, id.y + 1)].x - work[at(id.x, id.y - 1)].x) / (2.0 * cell);
  let k = kept[i];
  textureStore(output, id, vec4<f32>(here.x, max(min(k.x, 1.0), k.y * 0.72), sx, sz));
}

@compute @workgroup_size(48)
fn probe(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= u32(P.count2.x)) { return; }
  let w = P.probes[gid.x].xy;
  let f = (w - P.centre) / (P.size / f32(N)) + f32(N) * 0.5 - 0.5;
  let a = vec2<i32>(floor(f));
  let t = f - floor(f);
  let h = mix(mix(work[at(a.x, a.y)].x, work[at(a.x + 1, a.y)].x, t.x), mix(work[at(a.x, a.y + 1)].x, work[at(a.x + 1, a.y + 1)].x, t.x), t.y);
  probed[gid.x] = vec4<f32>(h, kept[at(a.x, a.y)].x, w);
}
