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
  // Smoothed rate of loss of the lowest deck edge. Ignore a single wave
  // or instantaneous change in trim when estimating time left to lower.
  lossRate = 0;
  gainRate = 0;
  secondsLeft = 3600;

  observe(t: ShipTelemetry, broken: boolean, overtopping: boolean, dt: number) {
    const heel = Math.abs(t.heelDeg);
    const margin = 19 - Math.max(t.draftFwd, t.draftAft, t.draftMean + 14 * Math.sin((heel * Math.PI) / 180));
    if (t.foundered || t.beached || broken) {
      this.secondsLeft = 0;
      return (this.ordered = true);
    }
    if (t.floodT < 1) {
      this.elapsed = this.evidence = this.steady = this.gainRate = this.lossRate = 0;
      this.previous = 0;
      this.lastMargin = margin;
      this.secondsLeft = 3600;
      return (this.ordered = false);
    }
    if (t.floodT > 1000 && (heel > 28 || margin < -5) && t.inflowTps > 1) {
      this.secondsLeft = 60;
      this.ordered = true;
    }
    this.elapsed += dt;
    if (this.elapsed < 10) return this.ordered;
    const gain = (t.floodT - this.previous) / this.elapsed;
    const loss = (this.lastMargin - margin) / this.elapsed;
    const blend = 1 - Math.exp(-this.elapsed / 35);
    if (this.previous > 0) {
      this.lossRate += (loss - this.lossRate) * blend;
      this.gainRate += (gain - this.gainRate) * blend;
      const deck = Math.max(0, margin + 9) / Math.max(0.0001, this.lossRate);
      const load = Math.max(0, 0.8 * (t.massT - t.floodT) - t.floodT) / Math.max(0.01, this.gainRate);
      this.secondsLeft = Math.min(3600, deck, load);
    }
    this.elapsed = 0;
    this.previous = t.floodT;
    this.lastMargin = margin;
    // Project the lower deck edge five minutes ahead, with progressive
    // overtopping or large sustained inflow as independent evidence.
    const advancing = gain > 0.15 && (t.inflowTps > 0.15 || overtopping || this.gainRate > 1);
    const receding = gain < -0.5 || (!advancing && !overtopping);
    const danger =
      advancing &&
      t.floodT > 3000 &&
      ((gain > 1 && margin < 3 && this.lossRate > 0 && this.lossRate * 300 > margin) ||
        (overtopping && margin < 2 && (gain > 1 || gain > this.gainRate * 1.1)) ||
        (gain > 12 && margin < 5) ||
        (heel > 12 && gain > 4));
    this.evidence = danger ? this.evidence + 1 : 0;
    this.steady = receding ? this.steady + 1 : 0;
    if (this.evidence >= 2) this.ordered = true;
    if (this.steady >= 3 && heel < 25 && (margin > -5 || gain < -0.5)) this.ordered = false;
    return this.ordered;
  }
}
