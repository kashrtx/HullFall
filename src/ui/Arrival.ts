/**
 * The end of the night of 1912 for a ship that lives through it: the screen goes dark, and comes up on the morning she
 * makes New York, with a word on how she got there. From where the ice lay (41°46′N 50°14′W) it is some 1,060 miles
 * to the Ambrose light vessel; Titanic was due at Pier 59, North River, on Wednesday 17 April.
 */
const CSS = `
#arrival { position: fixed; inset: 0; z-index: 30; pointer-events: none; }
#arrival .black { position: absolute; inset: 0; background: #000; opacity: 0; transition: opacity 1.4s ease; }
#arrival .card { position: absolute; left: 50%; bottom: 12vh; transform: translate(-50%, 16px); width: min(620px, 88vw); padding: 22px 28px 20px;
  background: rgba(6,13,20,.82); border: 1px solid rgba(224,196,140,.35); border-radius: 6px; color: #e9e2d0; text-align: center;
  font: 15px/1.55 Georgia, serif; opacity: 0; transition: opacity 1.2s ease, transform 1.2s ease; pointer-events: auto; backdrop-filter: blur(4px); }
#arrival.up .card { opacity: 1; transform: translate(-50%, 0); }
#arrival .card small { display: block; font: italic 14px Georgia, serif; color: #d9b56e; letter-spacing: .04em; }
#arrival .card h2 { margin: 4px 0 10px; font: normal 34px/1.15 Georgia, serif; color: #fff6e0; letter-spacing: .03em; }
#arrival .card p { margin: 0 0 16px; }
#arrival .card button { font: 15px Georgia, serif; color: #f6e6c2; background: rgba(224,190,120,.14); border: 1px solid rgba(224,196,140,.35); border-radius: 4px; padding: 7px 18px; margin: 0 5px; cursor: pointer; }
#arrival .card button:hover { background: rgba(224,190,120,.28); }
#arrival .card button.go { background: rgba(140,100,40,.6); border-color: #e0b85a; }
`;

/** Miles from where the ice lay to the Ambrose light vessel, off New York. */
const MILES = 1060;
const NUM = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface Arrived {
  ship: string;
  /** Where she was bound: New York (1912), or Mudros, to embark the wounded (1916). Or who came to her: Carpathia, she still afloat but doomed. */
  place?: 'new-york' | 'mudros' | 'carpathia';
  /** She met the ice and lived (null: she missed it). The spaces opened, and those her inner skin kept dry. */
  damage: { opened: number; held: number } | null;
}

export class Arrival {
  private el = document.createElement('div');
  private coming = 0;
  onSailOn: () => void = () => {};
  onMenu: () => void = () => {};

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el.id = 'arrival';
    this.el.innerHTML = '<div class="black"></div>';
    document.body.appendChild(this.el);
  }

  /**
   * When she arrives: from 23:40 on Sunday 14 April at her speed, but not before the Wednesday morning she was due.
   * Returns the hour of the day she arrives (to light the scene by).
   */
  static when(damaged: boolean, place: 'new-york' | 'mudros' = 'new-york'): { date: Date; hour: number; knots: number } {
    // Undamaged she would have run on at about her service speed; down by the head, with her forward holds full, slowly.
    const knots = damaged ? 12 : place === 'mudros' ? 20 : 21;
    // (Mudros: some 170 miles on from the Kea Channel, from 08:12 on 21 November 1916.)
    const start = place === 'mudros' ? Date.UTC(1916, 10, 21, 8, 12) : Date.UTC(1912, 3, 14, 23, 40);
    const due = place === 'mudros' ? start : Date.UTC(1912, 3, 17, 7, 30);
    const date = new Date(Math.max(start + ((place === 'mudros' ? 170 : MILES) / knots) * 3600e3, due));
    return { date, hour: date.getUTCHours() + date.getUTCMinutes() / 60, knots };
  }

  /** Dark, `lightUp` while nothing can be seen (the morning set in), then the card. */
  show(a: Arrived, lightUp: (hour: number) => void) {
    const place = a.place ?? 'new-york', rescue = place === 'carpathia';
    const { date, hour, knots } = rescue ? { date: new Date(Date.UTC(1912, 3, 15, 4, 0)), hour: 4, knots: 0 } : Arrival.when(!!a.damage, place);
    const black = this.el.querySelector<HTMLElement>('.black')!;
    const day = `${DAYS[date.getUTCDay()]} ${date.getUTCDate()} ${place === 'mudros' ? 'November 1916' : 'April 1912'}`;
    const clock = `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
    const name = a.ship.replace(/^(RMS|HMHS) /, '');
    const text = rescue
      ? `She was past saving, but she stayed afloat long enough. Carpathia came up through the ice at four, 4 hours 20 minutes after the collision, and took off those still aboard and those in the boats. ${name} will not see New York: what is left is to watch her go.`
      : place === 'mudros'
      ? !a.damage
        ? `The mine lay off her track. ${name} steamed on up the Kea Channel and across the Aegean, and dropped anchor in Mudros harbour at nightfall, ready to take aboard the wounded of the Salonika front.`
        : `The sea had no way into her beyond the spaces the mine opened, and her bulkheads held. Down by the head, she made ${knots} knots for Mudros and came in under her own steam, to the cheers of the hospital ships at anchor.`
      : !a.damage
      ? `The ice went by close enough to touch. ${name} steamed on through the night and the days after, took on her pilot off Sandy Hook, and was warped in to Pier 59 on the North River as she was due. Nobody ashore knew how near it had been.`
      : a.damage.held
        ? `${NUM[a.damage.opened]} of her forward spaces stood open to the sea, but her inner skin kept ${a.damage.held === 1 ? 'one more' : `${NUM[a.damage.held].toLowerCase()} more`} dry and her bulkheads held. Down by the head, she made ${knots} knots for New York and came up the Narrows under her own steam, a day and more behind her time.`
        : `${NUM[a.damage.opened]} of her forward spaces stood open to the sea, and her bulkheads held. Down by the head, she made ${knots} knots for New York and came up the Narrows under her own steam, a day and more behind her time.`;
    // (One card at a time: with the last one still up, its buttons took the new one's place and the new one's were dead.)
    this.hide();
    this.el.style.pointerEvents = 'auto';
    black.style.opacity = '1';
    this.coming = window.setTimeout(() => {
      lightUp(hour);
      for (const old of this.el.querySelectorAll('.card')) old.remove();
      this.el.insertAdjacentHTML('beforeend', `<div class="card" role="dialog" aria-labelledby="arrival-h"><small>${day} · ${clock}</small><h2 id="arrival-h">${rescue ? `Carpathia reaches ${name}` : `${name} arrives at ${place === 'mudros' ? 'Mudros' : 'New York'}`}</h2><p>${text}</p><button class="go" data-a="sail">${rescue ? 'Stay with her' : 'Sail on'}</button><button data-a="menu">Main menu</button></div>`);
      const card = this.el.querySelector<HTMLElement>('.card')!;
      card.addEventListener('click', (e) => {
        const b = (e.target as HTMLElement).closest('button');
        if (!b) return;
        this.hide();
        if (b.dataset.a === 'menu') this.onMenu(); else this.onSailOn();
      });
      black.style.opacity = '0';
      this.el.style.pointerEvents = 'none';
      requestAnimationFrame(() => this.el.classList.add('up'));
    }, 1600);
  }

  /** Put away, or called off while it is still coming. */
  hide() {
    clearTimeout(this.coming);
    this.el.style.pointerEvents = 'none';
    this.el.querySelector<HTMLElement>('.black')!.style.opacity = '0';
    this.el.classList.remove('up');
    const cards = [...this.el.querySelectorAll<HTMLElement>('.card')];
    for (const card of cards) card.style.pointerEvents = 'none';
    setTimeout(() => { for (const card of cards) card.remove(); }, 1200);
  }
}
