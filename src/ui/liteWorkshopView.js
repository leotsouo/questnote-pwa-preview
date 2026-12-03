/**
 * Lite workshop page (spec: docs/lite-rest-spec.md C). Only shown while the lite home is active. 「製作」 and 「送禮」
 * drive the old tab through its own handler; a recipe's 「製作」 runs the old handler on the old 製作 x1 button, and
 * 「送禮」 shows the old gift UI in place. No writes of its own. No DOM access at import time; never imports ui.js.
 */
import { workshopCraftRows } from '../liteHomeCore.js';
import { escapeHtml } from '../uiHelpers.js';
import { trackUpdateActivity } from '../updateActivity.js';
import { getCraftingPreview, getEnabledCraftables, getItemInventory } from '../workshopService.js';
import { isLiteHomeActive } from './liteHomeView.js';
import { getWorkshopTab, handleWorkshopClick, handleWorkshopTabClick, renderWorkshopView } from './workshopView.js';

// Bound from src/ui.js by connectLiteWorkshopView() so this module never imports ui.js back.
let state;

export function connectLiteWorkshopView(deps) {
  ({ state } = deps);
  bindModeWatch();
}

const lwUi = { crafting: false, bound: false, watching: false, keys: new Map(), modeOn: false, origTab: null };
const LITE_TABS = ['craft', 'gift'];

const root = () => document.getElementById('lite-workshop');
const part = (name) => root()?.querySelector(`[data-lw="${name}"]`);
const oldTab = (tab) => document.querySelector(`#workshop-tabs [data-workshop-tab="${tab}"]`);
// The old 「製作 x1」 button; rendered (hidden by CSS) while the old tab is 製作.
const oldCraft = (id) => document.querySelector(`#workshop-content [data-action="craft-item"][data-item-id="${CSS.escape(id)}"][data-qty="1"]`);

/** Redraws a part only when its markup changed, and keeps keyboard focus on the same control. */
function setPart(name, html) {
  const el = part(name);
  if (!el || lwUi.keys.get(name) === html) return;
  lwUi.keys.set(name, html);
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.lwFocus : '';
  el.innerHTML = html;
  if (focused) el.querySelector(`[data-lw-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function craftRows() {
  const craftables = (state.craftablesCatalog || getEnabledCraftables()).filter((craftable) => craftable.enabled);
  return workshopCraftRows(craftables.map((craftable) => ({
    id: craftable.id, name: craftable.name, preview: getCraftingPreview(craftable.id, 1, state.wallet || {}),
  })));
}

function rowHtml(row) {
  return `<li class="lw-row"><span class="lw-text"><span class="lw-name">${escapeHtml(row.name)}</span><span class="lw-meta">${escapeHtml(row.text)}</span></span>
      <button type="button" class="lw-craft" data-lw-craft="${escapeHtml(row.id)}" data-lw-focus="craft-${escapeHtml(row.id)}" aria-label="製作 ${escapeHtml(row.name)}"${row.canCraft && !lwUi.crafting ? '' : ' disabled'}>製作</button></li>`;
}

function renderParts() {
  const tab = getWorkshopTab();
  root().querySelectorAll('[data-lw-tab]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.lwTab === tab)));
  root().classList.toggle('is-gift', tab === 'gift');
  const list = part('list');
  list.hidden = tab === 'gift';
  if (tab === 'gift') return;
  const rows = craftRows();
  setPart('list', rows.length ? rows.map(rowHtml).join('') : '<li class="lw-empty">目前沒有可製作的道具</li>');
}

async function craft(button) {
  const id = button.dataset.lwCraft;
  const old = oldCraft(id);
  if (lwUi.crafting || !old || old.disabled) return;
  // A second tap never reaches the handler; the old one crafts, refreshes and shows its toast.
  lwUi.crafting = true;
  const hadFocus = button.contains(document.activeElement);
  // The row can reorder or turn disabled; park focus on a stable control meanwhile.
  if (hadFocus) root().querySelector('[data-lw-tab="craft"]')?.focus({ preventScroll: true });
  button.disabled = true;
  const live = part('live');
  live.textContent = '';
  let before = 0;
  let name = '';
  try {
    before = getItemInventory(state.inventory)[id] || 0;
    name = craftRows().find((row) => row.id === id)?.name || '';
    await trackUpdateActivity(handleWorkshopClick)({ target: old });
  } finally {
    lwUi.crafting = false;
    button.disabled = false; // setPart skips identical markup, so a failed try would leave it disabled
    renderLiteWorkshop();
  }
  const again = part('list')?.querySelector(`[data-lw-craft="${CSS.escape(id)}"]:not(:disabled)`);
  if (hadFocus && again) again.focus({ preventScroll: true });
  const made = (getItemInventory(state.inventory)[id] || 0) > before;
  // Set on the next frame so a repeat of the same text is announced again.
  requestAnimationFrame(() => { live.textContent = made ? `已製作${name}` : ''; });
}

function onClick(event) {
  const craftButton = event.target.closest('[data-lw-craft]');
  if (craftButton) { void craft(craftButton); return; }
  const tab = event.target.closest('[data-lw-tab]')?.dataset.lwTab;
  const old = tab && tab !== getWorkshopTab() ? oldTab(tab) : null;
  if (old && !lwUi.crafting) {
    lwUi.origTab ??= getWorkshopTab();
    handleWorkshopTabClick({ target: old });
  }
}

function bind(section) {
  if (lwUi.bound) return;
  lwUi.bound = true;
  section.addEventListener('click', onClick);
}

/** True when the switch flipped since the last render. */
function liteWorkshopModeChanged() {
  const on = isLiteHomeActive();
  const changed = lwUi.modeOn !== on;
  lwUi.modeOn = on;
  return changed;
}

/** Switched off: the old page gets back the tab it had before the lite page moved it, whichever screen is open. */
function restoreOldTab() {
  const tab = lwUi.origTab;
  lwUi.origTab = null;
  const old = tab && tab !== getWorkshopTab() ? oldTab(tab) : null;
  if (!old) return;
  handleWorkshopTabClick({ target: old });
  // Refused while a gift is being sent; the redraw after it tries again.
  if (getWorkshopTab() !== tab) lwUi.origTab = tab;
}

/** Once, from initUI. The switch also flips from senior mode or the guided tour; redraw when that happens on the open page. */
function bindModeWatch() {
  if (lwUi.watching || typeof MutationObserver !== 'function' || !document.body) return;
  lwUi.watching = true;
  new MutationObserver(() => {
    if (!isLiteHomeActive()) restoreOldTab();
    if (document.getElementById('view-workshop')?.classList.contains('active') && liteWorkshopModeChanged()) renderWorkshopView();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
}

/** Called at the end of renderWorkshopView. */
export function renderLiteWorkshop() {
  const section = root();
  if (!section || !state) return;
  liteWorkshopModeChanged();
  const on = isLiteHomeActive();
  if (section.hidden === on) section.hidden = !on;
  if (!on) { restoreOldTab(); return; }
  bind(section);
  // The lite page has 製作 and 送禮 only: the old 材料 tab gives way to 製作 through the old tab handler, which redraws.
  // Only while the page is open, so the old page keeps its tab when the lite page was never visited.
  const open = document.getElementById('view-workshop')?.classList.contains('active');
  const old = open && !LITE_TABS.includes(getWorkshopTab()) ? oldTab('craft') : null;
  if (old) {
    lwUi.origTab ??= getWorkshopTab();
    handleWorkshopTabClick({ target: old });
    return;
  }
  try { renderParts(); } catch (err) { console.warn('[QuestNote] renderLiteWorkshop', err); }
}
