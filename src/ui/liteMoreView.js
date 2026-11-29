/**
 * Lite 更多 and 設定 (spec: docs/lite-rest-spec.md B). CSS groups and orders both pages; this module only keeps
 * 「教學與支援」 open while the lite home is on (its rows join the 其他 group) and folds 設定 behind 「進階」.
 * No writes; the open state lives in memory only. No DOM access at import time; never imports ui.js.
 */

const lmUi = { advancedOpen: false, supportWasOpen: null, bound: false, modeOn: null };

const liteOn = () => document.body?.dataset.liteHome === 'on';
const settings = () => document.getElementById('view-settings');
const advancedRow = () => document.querySelector('#lite-settings-advanced [data-ls-action="advanced"]');

function renderAdvanced() {
  const row = advancedRow();
  if (!row) return;
  row.setAttribute('aria-expanded', String(lmUi.advancedOpen));
  row.querySelector('.ls-chevron').textContent = lmUi.advancedOpen ? '⌃' : '⌄';
  settings()?.classList.toggle('is-advanced-open', lmUi.advancedOpen);
}

function toggleAdvanced() {
  lmUi.advancedOpen = !lmUi.advancedOpen;
  renderAdvanced();
  const live = document.querySelector('#lite-settings-advanced [data-ls="live"]');
  if (live) live.textContent = lmUi.advancedOpen ? '已展開進階設定' : '已收起進階設定';
}

/**
 * 易讀模式 and 美術風格 sit above the first layer in the DOM; while lite is on they move after 「進階」 so focus
 * and reading order match the screen. Lite off puts them back exactly where they were.
 */
function placeAdvancedSections(on) {
  const view = settings();
  const advanced = document.getElementById('lite-settings-advanced');
  const reading = view?.querySelector(':scope > .settings-reading-mode');
  const theme = view?.querySelector(':scope > .settings-theme');
  if (!advanced || !reading || !theme) return;
  if (on) {
    advanced.after(reading, theme);
  } else {
    view.querySelector(':scope > .settings-lite-home')?.before(reading);
    view.querySelector(':scope > .settings-backup')?.before(theme);
  }
}

/** On a switch flip: 「進階」 folds again, and 「教學與支援」 is held open while on and restored when off. */
export function syncLiteMore() {
  const on = liteOn();
  if (lmUi.modeOn === on) return;
  lmUi.modeOn = on;
  lmUi.advancedOpen = false;
  renderAdvanced();
  placeAdvancedSections(on);
  const support = document.querySelector('#view-more .more-support');
  if (!support) return;
  if (on) {
    lmUi.supportWasOpen = support.open;
    support.open = true;
  } else if (lmUi.supportWasOpen !== null) {
    support.open = lmUi.supportWasOpen;
    lmUi.supportWasOpen = null;
  }
}

/** Once, from initUI (later runs only re-sync). The switch also flips from senior mode or the guided tour. */
export function connectLiteMoreView() {
  if (!lmUi.bound && document.body) {
    lmUi.bound = true;
    advancedRow()?.addEventListener('click', toggleAdvanced);
    if (typeof MutationObserver === 'function') {
      new MutationObserver(syncLiteMore).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
    }
  }
  syncLiteMore();
}
