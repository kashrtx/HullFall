import { settings } from './Settings';

/** How long the slider stays out (s) before it tucks itself away into the moon button. */
const STAYS = 10;

const CSS = `
#night-light { position: fixed; right: 12px; bottom: 10px; z-index: 9; display: flex; align-items: center; gap: 8px; padding: 4px 6px; font: 12px/1.4 var(--ui-font); }
#night-light[hidden] { display: none; }
#night-light button { all: unset; cursor: pointer; width: 24px; height: 24px; border-radius: 4px; text-align: center; font-size: 16px; color: var(--ui-brass); }
#night-light button:hover, #night-light button:focus-visible { background: var(--ui-btn-hover); }
#night-light label { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
#night-light input { width: 140px; margin: 0; accent-color: #e6c27a; cursor: pointer; }
#night-light output { min-width: 4ch; padding-right: 4px; text-align: right; font-variant-numeric: tabular-nums; }
#night-light.tucked label { display: none; }
`;

/**
 * A slider for seeing in the dark, however moonless it is meant to be: the Night brightness setting, where it is
 * needed. It is there all night in the view above the water (under it there is the clear view, and real darkness),
 * damaged or not. It opens out at nightfall and again as she is first damaged, otherwise tucks itself away into a
 * moon button, and is not there by day.
 */
export class NightSlider {
  private readonly el = document.createElement('div');
  private readonly range = document.createElement('input');
  private readonly out = document.createElement('output');
  private readonly moon = document.createElement('button');
  private left = 0;
  private offered = false;
  private wasSinking = false;
  private hover = false;
  private tucked = false;

  /** @param live show a brightness at once, as it is dragged */
  constructor(private live: (v: number) => void) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.el.id = 'night-light';
    this.el.className = 'ui-panel';
    this.el.hidden = true;
    this.moon.type = 'button';
    this.moon.textContent = '☾';
    this.moon.title = 'Brightness in the dark';
    this.moon.setAttribute('aria-label', 'Brightness in the dark');
    this.moon.addEventListener('click', () => {
      this.left = this.tucked ? STAYS : 0;
      this.hover = false;
      this.moon.blur();
    });
    const r = this.range;
    r.type = 'range';
    r.min = '0'; r.max = '1'; r.step = '0.01';
    r.addEventListener('input', () => {
      settings.data.graphics.nightBrightness = Number(r.value);
      this.left = STAYS;
      this.label();
      this.live(settings.data.graphics.nightBrightness);
    });
    // (Saved once it is let go of: saving tells everything that follows the settings. The arrows go back to the camera.)
    r.addEventListener('change', () => { settings.commit(); r.blur(); });
    this.el.addEventListener('pointerenter', () => { this.hover = true; });
    this.el.addEventListener('pointerleave', () => { this.hover = false; });
    const label = document.createElement('label');
    label.append('Brightness', r, this.out);
    this.el.append(this.moon, label);
    document.body.append(this.el);
    settings.onChange((d) => { r.value = String(d.graphics.nightBrightness); this.label(); });
  }

  private label() { this.out.textContent = `${Math.round(Number(this.range.value) * 100)}%`; }

  /**
   * @param dark it is night
   * @param sinking she is damaged or going down (it opens out again then)
   * @param below the camera is under water (it is put away)
   * @param shown the panels are up
   */
  update(dt: number, dark: boolean, sinking: boolean, below: boolean, shown: boolean) {
    if (!dark) this.offered = false;
    if (!sinking) this.wasSinking = false;
    const there = shown && dark && !below;
    if (this.el.hidden === there) {
      this.el.hidden = !there;
      if (!there) this.hover = false;
    }
    if (!there) return;
    if (!this.offered || (sinking && !this.wasSinking)) this.left = STAYS;
    this.offered = true;
    this.wasSinking = sinking;
    if (!this.hover) this.left = Math.max(0, this.left - dt);
    const tuck = this.left <= 0 && !this.hover;
    if (tuck !== this.tucked) {
      this.tucked = tuck;
      this.el.classList.toggle('tucked', tuck);
    }
  }
}
