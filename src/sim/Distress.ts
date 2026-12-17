import type { ShipTelemetry } from '../ship/ShipPhysics';

/** Estimate loss of freeboard from sustained changes in water load and attitude.
 * Two consecutive observation windows reject a sudden, contained inrush. */
export class Distress {
  ordered = false;
  elapsed = 0;
  previous = 0;
  lastMargin = 0;
  evidence = 0;
  steady = 0;

  observe(t: ShipTelemetry, broken: boolean, overtopping: boolean, dt: number) {
    const heel = Math.abs(t.heelDeg);
    const margin = 19 - Math.max(t.draftFwd, t.draftAft, t.draftMean + 14 * Math.sin((heel * Math.PI) / 180));
    const plunge = broken || t.foundered || (t.floodT > 1000 && (heel > 28 || margin < -5));
    if (plunge) return (this.ordered = true);
    this.elapsed += dt;
    if (this.elapsed < 10) return this.ordered;
    const gain = (t.floodT - this.previous) / this.elapsed;
    const loss = (this.lastMargin - margin) / this.elapsed;
    this.elapsed = 0;
    this.previous = t.floodT;
    this.lastMargin = margin;
    // Project the lower deck edge five minutes ahead, with progressive
    // overtopping or large sustained inflow as independent evidence.
    const advancing = gain > 1 && (t.inflowTps > 1 || overtopping);
    const danger =
      advancing &&
      t.floodT > 3000 &&
      ((margin < 3 && loss > 0 && loss * 300 > margin) ||
        (overtopping && margin < 2) ||
        (gain > 12 && margin < 5) ||
        (heel > 12 && gain > 4));
    this.evidence = danger ? this.evidence + 1 : 0;
    this.steady = advancing ? 0 : this.steady + 1;
    if (this.evidence >= 2) this.ordered = true;
    if (this.steady >= 3) this.ordered = false;
    return this.ordered;
  }
}
