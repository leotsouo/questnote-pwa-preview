/**
 * Lite achievements page (spec: docs/lite-rest-spec.md C). Only shown while the lite home is active. The toggle sets
 * the old filter, 「領取」 runs the old claim handler on the old 領取獎勵 button, and 稱號管理 opens the old modal.
 * No writes of its own. No DOM access at import time; never imports ui.js.
 */
import { LITE_ACHIEVEMENT_FILTERS, achievementRows } from '../liteHomeCore.js';
import { escapeHtml } from '../uiHelpers.js';
import { trackUpdateActivity } from '../updateActivity.js';
import { getAchievementFilter, openTitleManagementModal, renderAchievementsView, setAchievementFilter } from './achievementsView.js';
import { isLiteHomeActive } from './liteHomeView.js';

// Bound from src/ui.js by connectLiteAchievementsView() so this module never imports ui.js back.
let claimAllButtonHtml, handleAchievementClaim, state;

export function connectLiteAchievementsView(deps) {
  ({ claimAllButtonHtml, handleAchievementClaim, state } = deps);
  bindModeWatch();
}

const laUi = { claiming: false, bound: false, watching: false, keys: new Map(), modeOn: false, origFilter: null };

const root = () => document.getElementById('lite-achievements');
const part = (name) => root()?.querySelector(`[data-la="${name}"]`);
// The old 「領取獎勵」 button; rendered (hidden by CSS) whenever the old filter lists a claimable achievement.
const oldClaim = (id) => document.querySelector(`#achievement-list [data-action="claim-achievement"][data-id="${CSS.escape(id)}"]`);

/** Redraws a part only when its markup changed, and keeps keyboard focus on the same control. */
function setPart(name, html) {
  const el = part(name);
  if (!el || laUi.keys.get(name) === html) return;
  laUi.keys.set(name, html);
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.laFocus : '';
  el.innerHTML = html;
  if (focused) el.querySelector(`[data-la-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function rowHtml(row) {
  const action = row.claimable
    ? `<button type="button" class="la-claim" data-la-claim="${escapeHtml(row.id)}" data-la-focus="claim-${escapeHtml(row.id)}" aria-label="領取 ${escapeHtml(row.name)}"${laUi.claiming ? ' disabled' : ''}>領取</button>`
    : '';
  return `<li class="la-row${row.claimable ? ' is-claimable' : ''}"><span class="la-text"><span class="la-name">${escapeHtml(row.name)}</span><span class="la-meta">${escapeHtml(row.text)}</span></span>${action}</li>`;
}

function renderParts() {
  const filter = getAchievementFilter();
  root().querySelectorAll('[data-la-filter]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.laFilter === filter)));
  const summary = state.achievementSummary;
  if (!summary?.catalogLoaded) {
    setPart('list', '<li class="la-empty">成就資料無法載入，請確認網路連線後再試。</li>');
    return;
  }
  // The existing 一鍵領取 button; the document-level claim-all listener in ui.js handles it and redraws.
  setPart('claimAll', claimAllButtonHtml?.('achievements', summary.claimable) || '');
  const rows = achievementRows(summary.items, filter);
  setPart('list', rows.length ? rows.map(rowHtml).join('') : '<li class="la-empty">沒有符合的成就</li>');
}

async function claim(button) {
  const id = button.dataset.laClaim;
  const old = oldClaim(id);
  if (laUi.claiming || !old || old.disabled) return;
  // A second tap never reaches the handler; the old one claims, refreshes and shows its toast.
  laUi.claiming = true;
  // The row leaves the claimable group; park focus on a stable control so it is not lost.
  if (button.contains(document.activeElement)) part('titles')?.focus({ preventScroll: true });
  button.disabled = true;
  const live = part('live');
  live.textContent = '';
  try {
    await trackUpdateActivity(handleAchievementClaim)(old);
  } finally {
    laUi.claiming = false;
    button.disabled = false; // setPart skips identical markup, so a failed try would leave it disabled
    renderLiteAchievements();
  }
  const item = (state.achievementSummary?.items || []).find((entry) => entry.achievement?.id === id);
  // Set on the next frame so a repeat of the same text is announced again.
  requestAnimationFrame(() => { live.textContent = item?.status === 'claimed' ? `已領取：${item.achievement.name}` : ''; });
}

function onClick(event) {
  const claimButton = event.target.closest('[data-la-claim]');
  if (claimButton) { void claim(claimButton); return; }
  const filter = event.target.closest('[data-la-filter]')?.dataset.laFilter;
  if (filter && filter !== getAchievementFilter()) {
    laUi.origFilter ??= getAchievementFilter();
    setAchievementFilter(filter);
    renderAchievementsView();
    return;
  }
  if (event.target.closest('[data-la-action="titles"]')) openTitleManagementModal();
}

function bind(section) {
  if (laUi.bound) return;
  laUi.bound = true;
  section.addEventListener('click', onClick);
}

/** True when the switch flipped since the last render. */
function liteAchievementsModeChanged() {
  const on = isLiteHomeActive();
  const changed = laUi.modeOn !== on;
  laUi.modeOn = on;
  return changed;
}

/** Switched off: the old page gets back the filter it had before the lite page reset it, whichever screen is open. */
function restoreOldFilter() {
  const filter = laUi.origFilter;
  laUi.origFilter = null;
  if (!filter || filter === getAchievementFilter()) return;
  setAchievementFilter(filter);
  renderAchievementsView();
}

/** Once, from initUI. The switch also flips from senior mode or the guided tour; redraw when that happens on the open page. */
function bindModeWatch() {
  if (laUi.watching || typeof MutationObserver !== 'function' || !document.body) return;
  laUi.watching = true;
  new MutationObserver(() => {
    if (!isLiteHomeActive()) restoreOldFilter();
    if (document.getElementById('view-achievements')?.classList.contains('active') && liteAchievementsModeChanged()) renderAchievementsView();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
}

/** Called at the end of renderAchievementsView. */
export function renderLiteAchievements() {
  const section = root();
  if (!section || !state) return;
  liteAchievementsModeChanged();
  const on = isLiteHomeActive();
  if (section.hidden === on) section.hidden = !on;
  if (!on) return;
  bind(section);
  // The toggle has 全部 / 可領取 / 已完成 only: any other old filter (a category, 未完成) gives way to 全部 and redraws.
  const open = document.getElementById('view-achievements')?.classList.contains('active');
  if (open && !LITE_ACHIEVEMENT_FILTERS.includes(getAchievementFilter())) {
    laUi.origFilter ??= getAchievementFilter();
    setAchievementFilter('all');
    renderAchievementsView();
    return;
  }
  try { renderParts(); } catch (err) { console.warn('[QuestNote] renderLiteAchievements', err); }
}
