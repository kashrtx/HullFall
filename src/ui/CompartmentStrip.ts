import { RHO_SEA } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';

/**
 * Profile diagram of the 16 watertight compartments (stern left, bow right) showing water in each,
 * breaches, and water spilling over bulkheads. Click a compartment to target it with the flood/drain tools.
 */
export class CompartmentStrip {
  el: HTMLDivElement;
  selected: number;
  private cells: { root: HTMLDivElement; fill: HTMLDivElement; wt: HTMLDivElement; label: HTMLDivElement }[] = [];
  private info: HTMLDivElement;
  onSelect: (i: number) => void = () => {};

  constructor(private phys: ShipPhysics) {
    this.selected = Math.max(0, phys.compartments.findIndex((c) => c.name === 'Boiler room 6'));
    const el = (this.el = document.createElement('div'));
    el.id = 'compartments';
    el.innerHTML = `<style>
      #compartments{position:fixed;left:270px;right:344px;top:12px;max-width:980px;font:11px system-ui,sans-serif;color:#e8e2d0;
        background:rgba(10,18,26,.78);border:1px solid #3a4a58;border-radius:6px;padding:8px 10px 6px;user-select:none}
      #compartments .row{display:flex;gap:2px;height:64px;align-items:stretch}
      #compartments .c{position:relative;background:#1d2a35;border:1px solid #485a6a;cursor:pointer;overflow:hidden}
      #compartments .c.sel{outline:2px solid #ffd27a;outline-offset:-2px}
      #compartments .c.breach{border-color:#ff3b2f;box-shadow:inset 0 0 0 1px #ff3b2f}
      #compartments .c.spill .wt{background:#ff3b2f}
      #compartments .fill{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(#3aa0e8,#1b5f9a);transition:height .15s}
      #compartments .wt{position:absolute;left:0;right:0;height:2px;background:#ffd27a;opacity:.85}
      #compartments .lab{position:absolute;left:2px;right:2px;top:2px;font-size:9px;line-height:1.05;text-shadow:0 1px 2px #000;pointer-events:none}
      #compartments .info{margin-top:5px;min-height:14px;color:#cfd8e0}
      #compartments .hdr{display:flex;justify-content:space-between;margin-bottom:4px;color:#9fb0bf}
    </style>
    <div class="hdr"><span>◀ STERN</span><span>WATERTIGHT COMPARTMENTS — yellow line = top of bulkhead · click to select</span><span>BOW ▶</span></div>
    <div class="row"></div><div class="info"></div>`;
    const row = el.querySelector('.row') as HTMLDivElement;
    this.info = el.querySelector('.info') as HTMLDivElement;
    for (const c of phys.compartments) {
      const root = document.createElement('div');
      root.className = 'c';
      root.style.flex = `${Math.max(4, c.xFwd - c.xAft)} 1 0`;
      const fill = document.createElement('div'); fill.className = 'fill';
      const wt = document.createElement('div'); wt.className = 'wt';
      wt.style.bottom = `${(100 * c.watertightCapacity) / c.capacity}%`;
      const label = document.createElement('div'); label.className = 'lab';
      label.textContent = shortName(c.name);
      root.append(fill, wt, label);
      root.title = `${c.name}\n${c.contents}`;
      root.addEventListener('click', () => { this.selected = c.index; this.onSelect(c.index); this.update(); });
      row.appendChild(root);
      this.cells.push({ root, fill, wt, label });
    }
    document.body.appendChild(el);
  }

  set visible(v: boolean) { this.el.style.display = v ? '' : 'none'; }
  get visible() { return this.el.style.display !== 'none'; }

  update() {
    const f = this.phys.flooding;
    const breached = new Set(f.openings.filter((o) => o.kind === 'breach' && o.open).map((o) => o.compartment));
    this.phys.compartments.forEach((c, i) => {
      const s = f.state[i], cell = this.cells[i];
      cell.fill.style.height = `${Math.min(100, (100 * s.volume) / c.capacity)}%`;
      cell.root.classList.toggle('sel', i === this.selected);
      cell.root.classList.toggle('breach', breached.has(i));
      cell.root.classList.toggle('spill', s.overtopping);
    });
    const c = this.phys.compartments[this.selected], s = f.state[this.selected];
    const t = (s.volume * RHO_SEA) / 1000;
    const rate = (s.netRate * RHO_SEA) / 1000;
    this.info.textContent =
      `${c.name} — ${c.contents} · water ${t.toFixed(0)} t of ${((c.capacity * RHO_SEA) / 1000).toFixed(0)} t capacity` +
      ` · ${rate >= 0 ? '+' : ''}${rate.toFixed(2)} t/s` +
      (s.source > 0 ? ' · FLOODING (tool)' : '') + (s.drain > 0 ? ' · DRAINING (tool)' : '');
  }
}

function shortName(n: string) {
  return n
    .replace('Boiler room ', 'BR ')
    .replace('Reciprocating engine room', 'Recip. engines')
    .replace('Electric engine room', 'Electric')
    .replace('Turbine room', 'Turbine')
    .replace('No. ', '#');
}
