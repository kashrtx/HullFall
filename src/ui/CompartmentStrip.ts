import { RHO_SEA } from '../core/math';
import type { ShipPhysics } from '../ship/ShipPhysics';
import type { Vec3 } from '../core/math';
import type { Inlet } from '../sim/FloodFlows';
import { StripWater, type Hole } from './StripWater';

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
    el.id = 'compartments'; el.className = 'ui-panel';
    el.innerHTML = `<style>
      #compartments{position:fixed;left:282px;right:344px;top:12px;max-width:980px;font-size:12px;padding:7px 10px 6px;user-select:none}
      #compartments .row{display:flex;gap:2px;height:58px;align-items:stretch;border-radius:8px 8px 14px 10px;overflow:hidden}
      #compartments .c{position:relative;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);cursor:pointer;overflow:hidden}
      #compartments .c.sel{outline:2px solid var(--ui-brass);outline-offset:-2px}
      #compartments .c.breach{border-color:#ff3b2f;box-shadow:inset 0 0 0 1px #ff3b2f}
      #compartments .c.spill .wt{background:#ff3b2f}
      #compartments .fill{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(#3aa0e8,#1b5f9a);transition:height .15s}
      #compartments .wt{position:absolute;left:0;right:0;height:2px;background:#ffd27a;opacity:.85}
      #compartments .lab{position:absolute;left:1px;right:1px;bottom:4px;z-index:1;font-size:10.5px;line-height:1.1;text-align:center;text-shadow:0 1px 2px #000;pointer-events:none;overflow-wrap:normal}
      @media (max-width:1320px){#compartments .lab{font-size:9.5px}}
      #compartments .row{container-type:inline-size}
      @container (max-width:570px){
        #compartments .row .c{min-width:0!important}
        #compartments .lab{font-size:0}
        #compartments .lab::before{content:attr(data-code);font-size:9px}
      }
      @container (max-width:390px){
        #compartments .row .c{flex:1 1 0!important}
        #compartments .lab::before{content:attr(data-index)}
      }
      #compartments .row.live{position:relative}
      #compartments .row.live .fill{display:none}
      #compartments .row.live .water{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}
      #compartments .row.live .wt,#compartments .row.live .lab{z-index:2}
      #compartments .row.live .c.sel::after{content:'';position:absolute;inset:0;z-index:2;box-shadow:inset 0 0 0 2px var(--ui-brass);pointer-events:none}
      #compartments .key{display:none;font-style:normal}
      #compartments.live .key{display:inline}
      #compartments .key em{font-style:normal;color:#ff8a5c}
      #compartments .info{margin-top:5px;min-height:14px;color:var(--ui-text)}
      #compartments .hdr{display:flex;justify-content:space-between;gap:12px;margin-bottom:5px;color:var(--ui-dim);white-space:nowrap} #compartments .hdr span{overflow:hidden;text-overflow:ellipsis} #compartments .hdr b{font-weight:normal;color:var(--ui-brass)}
    </style>
    <div class="hdr"><span>◀ Stern</span><span><b>Watertight compartments</b> · the line is the top of the bulkhead<i class="key"> · <em>✸</em> hole to starboard, <em>✧</em> to port</i> · click one to select it</span><span>Bow ▶</span></div>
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
      label.dataset.index = String(c.index + 1);
      label.dataset.code = shortName(c.name)
        .replace('Aft peak', 'AP').replace('Fore peak', 'FP')
        .replace('Tunnel (aft)', 'TA').replace('Tunnel (fwd)', 'TF')
        .replace('Electric', 'Elec').replace('Turbine', 'Turb').replace('Recip. engines', 'Recip')
        .replace(' hold', '').replace('BR\u00a0', 'B');
      // Never narrower than its longest word: the short end compartments clipped their names.
      root.style.minWidth = `${Math.max(...shortName(c.name).split(' ').map((w) => w.length)) * 5.2 + 5}px`;
      root.append(fill, wt, label);
      root.title = `${c.name}\n${c.contents}`;
      root.addEventListener('click', () => { this.selected = c.index; this.onSelect(c.index); this.update(); });
      row.appendChild(root);
      this.cells.push({ root, fill, wt, label });
    }
    document.body.appendChild(el);
    this.row = row;
    this.water = new StripWater(row, this.cells.map((c) => c.root), phys.compartments);
  }

  private row!: HTMLDivElement;
  private water!: StripWater;
  private wanted = false;
  private still = false;
  private live = false;
  /** Really moving water in the boxes (simulated water), or the plain bars. */
  setLive(on: boolean) { this.wanted = on; this.apply(); }
  /** Reduced motion: the plain bars whatever the water. */
  setStill(still: boolean) { this.still = still; this.apply(); }
  private apply() {
    const on = this.wanted && !this.still;
    if (on === this.live) return;
    this.live = on;
    this.row.classList.toggle('live', on);
    this.el.classList.toggle('live', on);
    this.water.attach(on);
  }
  /** Once a frame while live. */
  animate(dt: number, share: (c: number) => number, up: (c: number) => Vec3, inlets: readonly Inlet[], holes: readonly Hole[]) {
    if (this.live) this.water.update(dt, share, up, inlets, holes);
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
    .replace('No. ', '#')
    .replace('Afterpeak', 'Aft peak')
    .replace('Forepeak', 'Fore peak')
    .replace('BR ', 'BR\u00a0');
}
