/** Fraction of a rotating disk below the local sea plane at its hub. */
export function wetDisk(depth: number, verticalRadius: number) {
  const h = depth / Math.max(0.01, verticalRadius);
  if (h <= -1) return 0;
  if (h >= 1) return 1;
  return (Math.acos(-h) + h * Math.sqrt(1 - h * h)) / Math.PI;
}
