import type { ScrewState } from '../render/cut/Screw';

export type Shaft = 'port' | 'centre' | 'starboard';
export type BladeState = Pick<ScrewState, 'left' | 'shaking' | 'imbalance' | 'share'>;

export function shaftReport(state: BladeState, driven: boolean, rpm: number) {
  const lost = state.left.filter(f => f <= 0.02).length;
  const motion = driven ? 'Engaged' : Math.abs(rpm) > 0.5 ? 'Coasting' : 'Idle';
  if (!state.share || lost === state.left.length) return { motion: 'No thrust', condition: 'Missing', level: 'danger' };
  const fault = lost ? (lost === 1 ? 'Blade lost' : lost + ' blades lost')
    : state.left.some(f => f < 0.985) || state.share < 0.999 ? 'Damaged' : '';
  const irregular = state.shaking ? 'Vibrating' : state.imbalance > 0.03 ? 'Unbalanced' : '';
  return {
    motion,
    condition: [fault, irregular].filter(Boolean).join(' · ') || 'Balanced',
    level: state.shaking ? 'danger' : fault || irregular ? 'caution' : driven ? 'running' : 'idle',
  };
}

/** A telltale for each shaft. The little brass blades show which sectors have
 * been torn away. Keep damage visible even when the engines have stopped. */
export class ShaftIndicator {
  private previous = '';
  constructor(private el: HTMLElement) {}

  update(state: BladeState, driven: boolean, rpm: number) {
    const { motion, condition, level } = shaftReport(state, driven, rpm);
    const blades = state.left.map(f => f <= 0.02 ? 'lost' : f < 0.985 ? 'torn' : 'whole');
    const key = [motion, condition, ...blades].join('|');
    if (key === this.previous) return;
    this.previous = key;
    this.el.dataset.level = level;
    this.el.querySelector('b')!.textContent = motion;
    this.el.querySelector('small')!.textContent = condition;
    const svg = this.el.querySelector('svg')!;
    svg.innerHTML = blades.map((status, i) => `<path class="${status}" transform="rotate(${i * 360 / blades.length})" d="M-2 0 Q-12 -15 -2 -15 Q8 -15 2 0Z"/>`).join('') + '<circle r="3.8" fill="#d8ad60" stroke="#40230d"/>';
  }
}

export const shaftFace = (key: Shaft) => `<div class="shaft" data-shaft="${key}" role="status">
  <svg viewBox="-18 -18 36 36" aria-hidden="true"></svg>
  <div><span>${key} screw</span><b></b><small></small></div>
</div>`;
