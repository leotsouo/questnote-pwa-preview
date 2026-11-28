/**
 * Lite partner page and the two bottom entries (spec: docs/lite-partner-spec.md). Only reachable while the lite
 * home is active. It reads existing state and only navigates or opens existing screens: no writes, no rewards.
 * The 「每日」 screen is the old home's #home-hub shown through body[data-lite-peek="daily"] (CSS only).
 * No DOM access at import time; never imports ui.js.
 */
import { getPetImageSrc } from '../imagePreloadService.js';
import { liteNavTarget, partnerNotice, partnerRowWords } from '../liteHomeCore.js';
import { escapeHtml } from '../uiHelpers.js';
import { hasCraftableMaterials } from '../workshopService.js';
import { openPetDetailModal } from './collectionView.js';
import { getGachaAffordability } from './gachaView.js';
import { isLiteHomeActive } from './liteHomeView.js';

// Bound from src/ui.js by connectLitePartnerView() so this module never imports ui.js back.
let openDailyBlessingHub, state, switchView, syncNavSelection;

export function connectLitePartnerView(deps) {
  ({ openDailyBlessingHub, state, switchView, syncNavSelection } = deps);
}

/** Views whose existing 返回 (to 更多) goes back to the partner page when they were opened from it. */
const BACK_VIEWS = ['workshop', 'achievements'];
const ROWS = ['gacha', 'collection', 'expedition', 'workshop', 'achievements'];
const partnerUi = { bound: false, viewBound: false, heroKey: '', labels: null };

const liteOn = () => document.body?.dataset.liteHome === 'on';

/* ---------- 「每日」 screen ---------- */

export function isDailyPeekOpen() {
  return document.body?.dataset.litePeek === 'daily';
}

export function clearDailyPeek() {
  if (document.body) delete document.body.dataset.litePeek;
}

/** From 更多: the tasks view showing only #home-hub, the daily blessing tab open. Falls back to the plain tasks view. */
export function openDailyPeek() {
  switchView('tasks');
  if (!isLiteHomeActive()) return;
  document.body.dataset.litePeek = 'daily';
  openDailyBlessingHub();
  syncNavSelection();
  document.getElementById('lite-peek-back')?.focus({ preventScroll: true });
}

/* ---------- Navigation ---------- */

/** The bottom entry to select while the lite home is active; null otherwise (the old mapping applies). */
export function liteNavItem(viewName) {
  return isLiteHomeActive() ? liteNavTarget(viewName, isDailyPeekOpen()) : null;
}

function setBack(view, target) {
  const button = document.querySelector(`#view-${view} .page-back-btn[data-goto]`);
  if (!button) return;
  button.dataset.goto = target;
  button.setAttribute('aria-label', target === 'partner' ? '返回夥伴' : '返回更多');
}

/** Called by switchView before it switches: workshop and achievements opened from the partner page go back there. */
export function syncPartnerBack(fromView, toView) {
  if (!BACK_VIEWS.includes(toView) || fromView === toView) return;
  setBack(toView, fromView === 'partner' && isLiteHomeActive() ? 'partner' : 'more');
}

/** Labels that read differently on the lite home: the tasks entry is 「今天」, the 更多 daily row names both panels. */
function syncLabels(on) {
  const navItem = document.querySelector('.bottom-nav .nav-item[data-view="tasks"]');
  const navLabel = navItem?.querySelector('.nav-label');
  const dailyLabel = document.querySelector('#view-more [data-scroll-daily-blessing] .more-menu-label');
  if (!partnerUi.labels) {
    partnerUi.labels = { nav: navLabel?.textContent, navAria: navItem?.getAttribute('aria-label'), daily: dailyLabel?.textContent };
  }
  const { nav, navAria, daily } = partnerUi.labels;
  if (navLabel) navLabel.textContent = on ? '今天' : nav;
  if (navItem && navAria) navItem.setAttribute('aria-label', on ? '今天' : navAria);
  if (dailyLabel) dailyLabel.textContent = on ? '每日祝福與冒險任務' : daily;
}

/** Follows body[data-lite-home]: labels, nav selection, and leaving lite-only screens when it switches off. */
function syncLiteChrome() {
  const on = liteOn();
  syncLabels(on);
  if (!on) {
    for (const view of BACK_VIEWS) setBack(view, 'more');
    const peek = isDailyPeekOpen();
    clearDailyPeek();
    if (peek || document.getElementById('view-partner')?.classList.contains('active')) {
      switchView('tasks');
      return;
    }
  }
  syncNavSelection();
}

/** Once, from initUI. The switch can change from settings, senior mode or the guided tour; all of them set this attribute. */
export function bindLitePartner() {
  if (partnerUi.bound || typeof document === 'undefined' || !document.body) return;
  partnerUi.bound = true;
  document.getElementById('lite-peek-back')?.addEventListener('click', () => switchView('more'));
  if (typeof MutationObserver === 'function') {
    new MutationObserver((records) => {
      if (records.some((record) => record.oldValue !== document.body.getAttribute('data-lite-home'))) syncLiteChrome();
    }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'], attributeOldValue: true });
  }
  syncLiteChrome();
}

/* ---------- Partner page ---------- */

/** Each fact on its own: one that cannot be read is undefined and leaves only its word empty. */
function readFacts() {
  const read = (fn) => { try { return fn(); } catch { return undefined; } };
  return {
    gacha: read(() => {
      const { pool, stardust, singleCost } = getGachaAffordability();
      return pool ? { stardust, singleCost } : undefined;
    }),
    collection: read(() => state.collectionProgress),
    expedition: read(() => state.activeExpedition),
    workshop: read(() => (state.craftablesCatalog?.length ? { canCraft: hasCraftableMaterials(state.wallet, state.craftablesCatalog) } : undefined)),
    achievements: read(() => (state.achievementSummary?.catalogLoaded ? { claimable: state.achievementSummary.claimable ?? 0 } : undefined)),
  };
}

function heroHtml() {
  const companion = state.companion;
  if (!companion) {
    return `<div class="lp-hero-empty"><p class="lp-name">還沒有同行的夥伴</p>
      <button type="button" class="lp-link" data-action="empty-go-collection">去圖鑑選一位<span class="lp-chevron" aria-hidden="true">›</span></button></div>`;
  }
  const name = escapeHtml(companion.displayName || companion.name || '夥伴');
  const src = getPetImageSrc(companion, 'stage');
  const art = src
    ? `<img class="lp-art" src="${escapeHtml(src)}" alt="" decoding="async">`
    : `<span class="lp-art lp-letter" aria-hidden="true">${escapeHtml(String(companion.displayName || companion.name || '夥').slice(0, 1))}</span>`;
  return `<button type="button" class="lp-art-button" data-action="companion-view-detail" data-pet-id="${escapeHtml(companion.id)}" aria-label="${name}的詳情">${art}</button>
    <h1 class="lp-name">${name}</h1>
    <p class="lp-bond">親密度 Lv.${escapeHtml(String(companion.bondLevel ?? 1))}</p>`;
}

function noticeHtml(notice) {
  if (!notice) return '';
  return `<p class="lp-notice-text">${escapeHtml(notice.text)}</p>
    <button type="button" class="lp-notice-action" data-lh-go="${escapeHtml(notice.goto)}">${escapeHtml(notice.action)}</button>`;
}

function onPartnerClick(event) {
  const action = event.target.closest('[data-action]');
  if (action?.dataset.action === 'companion-view-detail') {
    const petId = action.dataset.petId || state?.companion?.id;
    if (petId) openPetDetailModal(petId);
    return;
  }
  if (action?.dataset.action === 'empty-go-collection') {
    switchView('collection');
    return;
  }
  const go = event.target.closest('[data-lh-go]')?.dataset.lhGo;
  if (go) switchView(go);
}

/** Redraws the hero only when it changed, so the art does not flicker on every refresh. */
export function renderLitePartner() {
  const view = document.getElementById('view-partner');
  if (!view || !state) return;
  if (!partnerUi.viewBound) {
    partnerUi.viewBound = true;
    view.addEventListener('click', onPartnerClick);
    view.addEventListener('error', (event) => {
      if (event.target.classList?.contains('lp-art')) event.target.hidden = true;
    }, true);
  }
  const hero = view.querySelector('[data-lh="partner-hero"]');
  const html = heroHtml();
  if (hero && html !== partnerUi.heroKey) {
    partnerUi.heroKey = html;
    hero.innerHTML = html;
  }
  const facts = readFacts();
  const notice = view.querySelector('[data-lh="partner-notice"]');
  if (notice) {
    const noticeMarkup = noticeHtml(partnerNotice({ expedition: facts.expedition }));
    if (notice.innerHTML !== noticeMarkup) notice.innerHTML = noticeMarkup;
    notice.hidden = !noticeMarkup;
  }
  const words = partnerRowWords(facts);
  for (const row of ROWS) {
    const word = view.querySelector(`[data-lh-word="${row}"]`);
    if (word) word.textContent = words[row];
  }
}
