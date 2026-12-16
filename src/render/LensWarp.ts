/**
 * The lens's barrel distortion, shared by the post-processing (which draws it) and whatever turns a point on the
 * screen back into a ray into the scene (the tools' aim), so a click lands on what is drawn under the pointer.
 *
 * A point at screen offset q from the centre (uv − 0.5) shows what the undistorted picture has at
 *   q · (1 + k·r²) / (1 + k),   r² = |q·(aspect, 1)|² / |corner|²
 * so the corners stay where they are (no black border) and the middle is drawn a little larger.
 */
export const LENS_K = 0.035;

export const lensWarp = {
  /** Current strength (0: no distortion, as with the lens effects off) and the screen's aspect. */
  k: 0,
  aspect: 1,
};

/** Screen NDC (−1…1) → the NDC in the undistorted picture it shows (in place). */
export function sceneNdc(ndc: { x: number; y: number }): { x: number; y: number } {
  const k = lensWarp.k;
  if (!k) return ndc;
  const a = lensWarp.aspect, qx = ndc.x / 2, qy = ndc.y / 2;
  const r2 = ((qx * a) ** 2 + qy ** 2) / (0.25 * (a * a + 1));
  const f = (1 + k * r2) / (1 + k);
  ndc.x *= f; ndc.y *= f;
  return ndc;
}
