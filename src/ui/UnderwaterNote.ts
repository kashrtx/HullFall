import { keyFor, settings } from './Settings';

/** How long the note stays (s), unless the mouse is on it; and how long above water before real darkness is let go of. */
const STAYS = 8, SURFACED = 3;

const CSS = `
#uw-note { position: fixed; left: 50%; bottom: 92px; transform: translateX(-50%); z-index: 9; box-sizing: border-box; max-width: calc(100vw - 24px);
  display: flex; align-items: center; flex-wrap: wrap; justify-content: center; gap: 4px 8px; padding: 5px 8px 5px 12px; font: 12px/1.4 var(--ui-font); transition: opacity .4s; }
#uw-note.off { opacity: 0; visibility: hidden; transition: opacity .4s, visibility 0s .4s; }
#uw-note button { all: unset; cursor: pointer; padding: 3px 9px; border-radius: 4px; color: var(--ui-brass); }
#uw-note button.main { background: var(--ui-btn); }
#uw-note button:hover, #uw-note button:focus-visible { background: var(--ui-btn-hover); }
#uw-note button.quiet { color: var(--ui-dim); }
`;

/**
 * Says, without getting in the way, that the water has been lightened to see by, and offers the true darkness for as
 * long as the camera stays under. It comes up once a visit, only where the lightening makes a difference (not by day in
 * the shallows), goes by itself, and can be turned off for good.
 */
export class UnderwaterNote {
  /** The true darkness is showing, until the camera surfaces. */
  realDark = false;
  private readonly el = document.createElement('div');
  private readonly text = document.createElement('span');
  private readonly main = document.createElement('button');
  private readonly never = document.createElement('button');
  private told = false;
  private left = 0;
  private dry = 0;
  private hover = false;
  private below = false;
  private showing = '';

  constructor() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.el.id = 'uw-note';
    this.el.className = 'ui-panel off';
    this.el.setAttribute('role', 'status');
    this.main.type = this.never.type = 'button';
    this.main.className = 'main';
    this.never.className = 'quiet';
    this.never.textContent = "Don't show again";
    this.main.addEventListener('click', () => { this.toggle(); this.main.blur(); });
    this.never.addEventListener('click', () => {
      settings.data.interface.underwaterNote = false;
      settings.commit();
      this.left = 0;
      this.hover = false;
    });
    this.el.addEventListener('pointerenter', () => { this.hover = true; });
    this.el.addEventListener('pointerleave', () => { this.hover = false; });
    this.el.append(this.text, this.main, this.never);
    document.body.append(this.el);
  }

  /** Real darkness on or off (under water only, and not where the realistic view is the setting anyway). */
  toggle() {
    if (!this.below || settings.data.graphics.underwaterView === 'realistic') return;
    this.realDark = !this.realDark;
    this.left = 0;
    this.hover = false;
  }

  /**
   * @param below the camera is under water
   * @param lightened how far the view is lighter than true just now (0…1)
   * @param shown the panels are up
   */
  update(dt: number, below: boolean, lightened: number, shown: boolean) {
    this.below = below;
    // (Waves at the lens don't count as surfacing.)
    this.dry = below ? 0 : this.dry + dt;
    if (this.dry > SURFACED) this.realDark = false;
    const offered = shown && below && settings.data.graphics.underwaterView !== 'realistic';
    if (offered && !this.told && lightened > 0.4 && settings.data.interface.underwaterNote) {
      this.told = true;
      this.left = STAYS;
    }
    if (!this.hover) this.left = Math.max(0, this.left - dt);
    const state = !offered ? '' : this.realDark ? 'dark' : this.left > 0 ? 'note' : '';
    if (state === this.showing) return;
    this.showing = state;
    this.el.classList.toggle('off', !state);
    if (!state) { this.hover = false; return; }
    const key = keyFor('realDark'), dark = state === 'dark';
    this.text.textContent = dark ? 'Real darkness, until you surface.' : 'Underwater is brightened so you can see.';
    this.main.textContent = `${dark ? 'Brighten again' : 'Show real darkness'} (${key})`;
    this.never.style.display = dark ? 'none' : '';
    // Above the wreck's camera bar and the helm's button, wherever they are.
    const helm = document.getElementById('helm-toggle')?.getBoundingClientRect();
    this.el.style.bottom = `${helm?.height ? Math.round(innerHeight - helm.top + 52) : 92}px`;
  }
}
