/**
 * One look for every panel: dark glass with brass lettering. The panels take their colours and type from these
 * variables, so a change here reaches all of them. (The helm is mahogany and brass of its own.)
 */
const CSS = `
:root {
  --ui-glass: rgba(9,17,25,.8); --ui-line: rgba(224,196,140,.2);
  --ui-text: #dde5ea; --ui-dim: #9db0be; --ui-bright: #fff; --ui-brass: #e6c27a; --ui-warn: #ff8a66;
  --ui-btn: rgba(224,190,120,.14); --ui-btn-hover: rgba(224,190,120,.28);
  --ui-font: 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif; --ui-serif: Georgia, 'Times New Roman', serif;
  --ui-radius: 8px; --ui-shadow: 0 4px 18px rgba(0,0,0,.35);
  --tp-base-background-color: var(--ui-glass); --tp-base-shadow-color: rgba(0,0,0,.35); --tp-base-font-family: var(--ui-font); --tp-base-border-radius: var(--ui-radius);
  --tp-blade-border-radius: 4px; --tp-blade-value-width: 168px; --tp-container-unit-size: 22px; --tp-container-unit-spacing: 4px;
  --tp-button-background-color: var(--ui-btn); --tp-button-background-color-hover: var(--ui-btn-hover); --tp-button-background-color-focus: var(--ui-btn-hover); --tp-button-background-color-active: rgba(224,190,120,.4); --tp-button-foreground-color: #f6e6c2;
  --tp-container-background-color: rgba(224,196,140,.07); --tp-container-background-color-hover: rgba(224,196,140,.14); --tp-container-background-color-focus: rgba(224,196,140,.14); --tp-container-background-color-active: rgba(224,196,140,.2); --tp-container-foreground-color: var(--ui-brass);
  --tp-input-background-color: rgba(255,255,255,.07); --tp-input-background-color-hover: rgba(255,255,255,.12); --tp-input-background-color-focus: rgba(255,255,255,.14); --tp-input-background-color-active: rgba(255,255,255,.18); --tp-input-foreground-color: #f2f5f7;
  --tp-label-foreground-color: #b9c8d2; --tp-monitor-background-color: rgba(0,0,0,.28); --tp-monitor-foreground-color: #d5e0e7; --tp-groove-foreground-color: rgba(224,196,140,.16);
}
.ui-panel { background: var(--ui-glass); border: 1px solid var(--ui-line); border-radius: var(--ui-radius); box-shadow: var(--ui-shadow); color: var(--ui-text); font-family: var(--ui-font); backdrop-filter: blur(5px); }
.tp-dfwv .tp-rotv { font-size: 12px; border: 1px solid var(--ui-line); backdrop-filter: blur(5px); }
.tp-dfwv .tp-rotv_t { font: 15px/24px var(--ui-serif); letter-spacing: .04em; color: var(--ui-brass); }
.tp-dfwv .tp-fldv_t { font-weight: 600; }
.tp-dfwv .tp-sldv_k::after { background: var(--ui-brass); }
.tp-dfwv .tp-ckbv_w { border: 1px solid rgba(224,196,140,.3); } .tp-dfwv .tp-ckbv_w path { stroke: #ffd98a; }
.tp-dfwv .tp-tbiv_t { font-size: 12px; opacity: .8; } .tp-dfwv .tp-tbiv-sel .tp-tbiv_t { opacity: 1; }
.tp-dfwv select option { color: #111; background: #fff; }
`;

export function installTheme(): void {
  if (document.getElementById('ui-theme')) return;
  const st = document.createElement('style');
  st.id = 'ui-theme';
  st.textContent = CSS;
  document.head.appendChild(st);
}
