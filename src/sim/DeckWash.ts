import { rotate } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { PressureField } from './Hydrostatics';

export const ACROSS = 9, ROWS = 91;
const N = ROWS * ACROSS;

// Small finite-volume sheet over the weather decks. Store cubic metres so
// narrowing down towards the stem cannot create water as it runs downhill.
export class DeckWash {
  readonly volume = new Float32Array(N);
  readonly cells;
  private elevation = new Float32Array(N);
  private pieces = new Int32Array(ROWS);
  private last = 0;
  private start: number;
  private dx: number;
  constructor(ship: ShipPhysics) {
    const { hull, profile, p } = ship;
    this.start = -hull.counterLength + 0.5;
    this.dx = (p.lengthBP - this.start - 0.5) / (ROWS - 1);
    this.cells = Array.from({ length: N }, (_, i) => {
      const x = this.start + Math.floor(i / ACROSS) * this.dx;
      const boat = p.exterior.boatDeck;
      const y = x >= boat.xAft && x < boat.xFwd ? profile.boatDeckY(x) : profile.deckY(x);
      const width = Math.max(0.2, profile.hb(x, p.exterior.deck.B) - 0.1);
      const z = width * (2 * (i % ACROSS) / (ACROSS - 1) - 1);
      return { x, y, z, area: this.dx * 2 * width / ACROSS, lip: Math.max(0, profile.topY(x) - y) };
    });
  }
  reset() { this.volume.fill(0); this.last = 0; }
  center(x: number) {
    return Math.min(ROWS - 1, Math.max(0, Math.round((x - this.start) / this.dx))) * ACROSS + 4;
  }
  depth(i: number) { return this.volume[i] / this.cells[i].area; }

  private exchange(i: number, j: number, dt: number) {
    const dh = this.elevation[i] + this.depth(i) - this.elevation[j] - this.depth(j);
    const a = dh > 0 ? i : j, b = dh > 0 ? j : i;
    if (this.volume[a] <= 0) return;
    const va = this.cells[a].area, vb = this.cells[b].area;
    const flux = Math.min(Math.abs(dh) / (1 / va + 1 / vb), this.volume[a] * Math.min(0.23, dt * Math.sqrt(19.62 * Math.abs(dh)) / this.dx));
    this.volume[a] -= flux;
    this.volume[b] += flux;
  }

  step(ship: ShipPhysics, field: PressureField, dt: number) {
    this.last += dt;
    if (this.last < 1 / 20) return;
    dt = Math.min(this.last, 0.25);
    this.last = 0;
    for (let r = 0; r < ROWS; r++) {
      const k = r * ACROSS, body = ship.segmentAt(this.cells[k].x).body;
      this.pieces[r] = ship.segments.findIndex(s => s.body === body);
      const rot = body.rotation(), pos = body.translation();
      const right = 1 - 2 * (rot.x ** 2 + rot.z ** 2);
      const first = rotate(rot, this.cells[k]), last = rotate(rot, this.cells[k + ACROSS - 1]);
      for (let j = 0; j < ACROSS; j++) {
        const i = k + j, c = this.cells[i], h = pos.y + first.y + (last.y - first.y) * j / (ACROSS - 1);
        this.elevation[i] = h;
        if (right < 0.3 || h < -4) { this.volume[i] = 0; continue; }
        if (j && j !== ACROSS - 1 && r && r !== ROWS - 1) continue;
        const w = j ? last : first;
        const sea = field.head(pos.x + w.x, h, pos.z + w.z);
        const d = this.depth(i), head = Math.max(sea, c.lip) - Math.max(d, c.lip);
        const change = Math.sign(head) * Math.min(Math.abs(head), dt * 1.6 * Math.abs(head) ** 1.5);
        this.volume[i] = c.area * Math.max(0, Math.min(3, d + change - dt * 0.03));
      }
    }
    for (let i = 0; i < N; i++) {
      if (i % ACROSS) this.exchange(i, i - 1, dt);
      const r = Math.floor(i / ACROSS);
      if (r && this.pieces[r] === this.pieces[r - 1]) this.exchange(i, i - ACROSS, dt);
    }
  }
}
