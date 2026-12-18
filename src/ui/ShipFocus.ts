/**
 * Which ship the camera is on, when there is another ship at sea to look at (near or far). A small pill on the bottom row, beside the Menu and Keys chips ("Ships · 2"), shut by
 * default so it is not in the way (and not where the system's own notices appear); it opens into a list (your own ship first, then the others with how far off each is, the one looked
 * at marked) on hover or a click, and for a few seconds whenever the camera is put on a ship. A click on a line puts the camera on it;
 * Tab does the same ship by ship (Shift+Tab the other way). It is not shown at all when there is no other ship at sea.
 */
const CSS = `
#shipfocus { position: fixed; left: 214px; bottom: 10px; z-index: 15; display: none; flex-direction: column-reverse; align-items: flex-start; gap: 6px;
  font: 13px var(--ui-font, system-ui); color: #d8e1e8; user-select: none; }
#shipfocus.on { display: flex; }
#shipfocus .pill { cursor: pointer; padding: 5px 12px; border-radius: 999px; background: rgba(11,19,27,.78); border: 1px solid rgba(224,196,140,.35);
  color: #cdb27a; font: 600 12px var(--ui-font, system-ui); letter-spacing: .06em; backdrop-filter: blur(4px); }
#shipfocus .pill small { color: #7f95a5; font-weight: 400; margin-left: 6px; letter-spacing: 0; }
#shipfocus .pill:hover, #shipfocus.open .pill { border-color: #e0b85a; color: #f3dfaa; }
#shipfocus .list { display: none; flex-direction: column; gap: 3px; min-width: 210px; padding: 8px 8px 6px;
  background: rgba(11,19,27,.86); border: 1px solid rgba(224,196,140,.35); border-radius: 8px; box-shadow: 0 6px 20px rgba(0,0,0,.45); backdrop-filter: blur(4px); }
#shipfocus.open .list, #shipfocus:hover .list { display: flex; }
#shipfocus .head { color: #cdb27a; font: 600 11px var(--ui-font, system-ui); letter-spacing: .12em; text-transform: uppercase; padding: 0 4px 3px; }
#shipfocus .list button { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; width: 100%; text-align: left; cursor: pointer; padding: 5px 8px;
  background: transparent; border: 1px solid transparent; border-radius: 5px; color: inherit; font: inherit; }
#shipfocus .list button:hover { background: rgba(255,255,255,.07); }
#shipfocus .list button.on { background: rgba(90,64,24,.7); border-color: #e0b85a; color: #fff; }
#shipfocus .list button small { color: #98adbb; font-size: 12px; white-space: nowrap; } #shipfocus .list button.on small { color: #e7d6b0; }
#shipfocus .hint { color: #7f95a5; font-size: 11px; padding: 3px 4px 0; }
`;

export interface FocusEntry { label: string; detail: string; active: boolean }

export class ShipFocus {
  readonly el = document.createElement('div');
  /** A line was clicked (its place in the list: 0 is her own ship). */
  onPick: (index: number) => void = () => {};
  private shown = '';
  private wanted = true;
  private count = 0;
  private pinned = false;
  private timer = 0;

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el.id = 'shipfocus';
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', 'Which ship the camera is on');
    this.el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const b = t.closest('.list button') as HTMLElement | null;
      if (b) { this.onPick(Number(b.dataset.i)); return; }
      // The pill: kept open until it is clicked again.
      if (t.closest('.pill')) { this.pinned = !this.pinned; window.clearTimeout(this.timer); this.el.classList.toggle('open', this.pinned); }
    });
    document.body.appendChild(this.el);
  }

  /** Shown or put away with the rest of the screen's panels (the menu, the designer, "hide all"). */
  set visible(on: boolean) { this.wanted = on; this.el.classList.toggle('on', on && this.count > 1); }

  /** Open the list for a few seconds (the camera has just been put on a ship), then shut it again, unless it was kept open. */
  expand(ms = 5000) {
    this.el.classList.add('open');
    window.clearTimeout(this.timer);
    if (!this.pinned) this.timer = window.setTimeout(() => this.el.classList.remove('open'), ms);
  }

  /** The ships there are now; the list is rebuilt only when it has changed. */
  update(entries: readonly FocusEntry[], key: string) {
    // (A ship has come out to sea: the list is opened for a moment, so that it is seen to be there.)
    if (entries.length > this.count && this.count > 0) this.expand(6000);
    this.count = entries.length;
    this.el.classList.toggle('on', this.wanted && entries.length > 1);
    if (key === this.shown) return;
    this.shown = key;
    const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
    this.el.innerHTML = `<button class="pill" aria-label="Ships: choose which the camera is on">Ships · ${entries.length - 1}<small>Tab</small></button>
      <div class="list"><div class="head">Camera on</div>${entries.map((e, i) =>
      `<button data-i="${i}" class="${e.active ? 'on' : ''}" aria-pressed="${e.active}"><span>${esc(e.label)}</span><small>${esc(e.detail)}</small></button>`).join('')}
      <div class="hint">Tab: next ship · Shift+Tab: back</div></div>`;
  }
}
