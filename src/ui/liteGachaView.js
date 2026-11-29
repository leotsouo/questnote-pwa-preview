/**
 * Lite summon page (spec: docs/lite-summon-spec.md). Only shown while the lite home is active. It simplifies the page
 * before a draw: the two buttons call the injected handlePull / handleTenPull (the old draw, reveal and result path),
 * the pool list goes through the injected handleGachaPoolSelectChange, and 「機率與詳情」 shows the old rate, details and
 * awakening pieces of #gacha-panel. No writes of its own. Open states live in memory only.
 * No DOM access at import time; never imports ui.js.
 */
import { poolCandidates } from '../encounterViewModel.js';
import { getPoolPityCounters } from '../gachaTransactionCore.js';
import { getPetImageSrc } from '../imagePreloadService.js';
import { summonButtons, summonPityLine, summonPoolRows } from '../liteHomeCore.js';
import { initialAwakeningPortrait } from '../petAwakeningView.js';
import { poolNavigation } from '../poolDirectory.js';
import { escapeHtml } from '../uiHelpers.js';
import { trackUpdateActivity } from '../updateActivity.js';
import { getGachaAffordability, getUnlockEntryForPool, maybePlayPoolDebut, renderGachaView, shouldShowAwakenedPresentation } from './gachaView.js';
import { isLiteHomeActive } from './liteHomeView.js';

// Bound from src/ui.js by connectLiteGachaView() so this module never imports ui.js back.
let handleGachaPoolSelectChange, handlePull, handleTenPull, state, switchView;

export function connectLiteGachaView(deps) {
  ({ handleGachaPoolSelectChange, handlePull, handleTenPull, state, switchView } = deps);
  bindModeWatch();
}

// A pool switch is in flight (its debut may play); the old select is locked meanwhile, so are we.
let switching = false;
// The old path's own busy test: a pool debut that is still playing blocks draws and switches too.
const drawBusy = () => switching || Boolean(maybePlayPoolDebut._inflight);

const lgUi = { poolsOpen: false, detailsOpen: false, bound: false, watching: false, keys: new Map(), modeOn: false };

const root = () => document.getElementById('lite-gacha');
const part = (name) => root()?.querySelector(`[data-lg="${name}"]`);
const control = (action, count = '') => root()?.querySelector(`[data-lg-action="${action}"]${count ? `[data-lg-count="${count}"]` : ''}`);
// The encounter page's own 「夥伴一覽」 dialog; the surface stays rendered (hidden) while the lite page is on.
const previewEntry = () => document.querySelector('#view-gacha .identity-surface [data-identity-action="preview"]');

/** Redraws a part only when its markup changed, and keeps keyboard focus on the same control. */
function setPart(name, html) {
  const el = part(name);
  if (!el || lgUi.keys.get(name) === html) return;
  lgUi.keys.set(name, html);
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.lgFocus : '';
  el.innerHTML = html;
  if (focused) el.querySelector(`[data-lg-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function poolHtml(pool) {
  if (!pool) return '<p class="lg-pool-name">目前沒有可用的召喚卡池</p>';
  const rows = summonPoolRows(state.poolsData?.pools, pool.id, poolNavigation((state.poolsData?.pools || []).filter((row) => row?.active === true)).featured?.id);
  if (rows.length < 2) return `<p class="lg-pool-name">${escapeHtml(pool.name)}</p>`;
  const busy = Boolean(document.getElementById('gacha-pool-select')?.disabled) || drawBusy();
  const open = lgUi.poolsOpen;
  const list = open ? `<ul class="lg-pools" id="lite-gacha-pools">${rows.map((row) => `<li>
      <button type="button" class="lg-pool-row" data-lg-pool="${escapeHtml(row.id)}" data-lg-focus="pool-${escapeHtml(row.id)}"${row.current ? ' aria-current="true"' : ''}${busy ? ' disabled' : ''}>
        <span class="lg-row-name">${escapeHtml(row.name)}</span><span class="lg-row-word${row.current ? ' is-current' : ''}">${row.current ? '✓ 目前' : escapeHtml(row.word)}</span>
      </button></li>`).join('')}</ul>` : '';
  return `<button type="button" class="lg-pool" data-lg-action="pools" data-lg-focus="pools" aria-expanded="${open}"${open ? ' aria-controls="lite-gacha-pools"' : ''}${busy ? ' disabled' : ''}>
      <span class="lg-pool-text">${escapeHtml(pool.name)} · 換卡池</span><span class="lg-chevron" aria-hidden="true">${open ? '⌃' : '⌄'}</span>
    </button>${list}`;
}

/** The same partner the encounter stage shows; the standard pool keeps its grey, nameless preview for one not met yet. */
function heroModel(pool) {
  const expanded = shouldShowAwakenedPresentation(getUnlockEntryForPool(pool.id));
  const pets = (state.allPets || []).map((pet) => initialAwakeningPortrait(pet, state.awakeningCatalog));
  const presentation = expanded && pool.unlockExpansion ? { ...pool.presentation, ...pool.unlockExpansion.presentation } : pool.presentation || {};
  const list = poolCandidates(pets, pool, expanded);
  const hero = pets.find((pet) => pet.id === presentation.heroPetId) || list.find((pet) => pet.rarity === 'UR') || list[0];
  const met = Boolean(hero && state.enrichedCollection?.some((pet) => pet.id === hero.id && pet.owned));
  return { hero, line: hero?.title || presentation.tagline || '', silhouette: pool.id === 'standard' && !met };
}

const absolute = (src) => (src ? new URL(src, document.baseURI).href : '');

function heroHtml(pool) {
  const { hero, line, silhouette } = heroModel(pool);
  const src = absolute(getPetImageSrc(hero, 'stage'));
  if (!hero || !src) return '';
  const caption = silhouette
    ? (hero.title ? `<span class="lg-hero-line">${escapeHtml(hero.title)}</span>` : '')
    : `<span class="lg-hero-name">${escapeHtml(hero.name)}</span>${line ? `<span class="lg-hero-line">${escapeHtml(line)}</span>` : ''}`;
  const alt = silhouette ? `${hero.title || hero.rarity || ''} 黑白預覽`.trim() : '';
  // data-fallback: the encounter page's document-level error handler swaps in the original image.
  return `<figure class="lg-hero">
      <img class="lg-art${silhouette ? ' is-silhouette' : ''}" src="${escapeHtml(src)}" data-fallback="${escapeHtml(absolute(getPetImageSrc(hero)))}" alt="${escapeHtml(alt)}" width="260" height="260" decoding="async">
      ${caption ? `<figcaption>${caption}</figcaption>` : ''}
    </figure>`;
}

/** Our button follows the wallet and, on top of it, the old button's lock (a draw or reveal in progress). */
function syncPull(count, label, legacyId) {
  const button = control('pull', count);
  if (!button) return;
  if (button.textContent !== label.text) button.textContent = label.text;
  button.disabled = !label.enabled || Boolean(document.getElementById(legacyId)?.disabled) || drawBusy();
}

function renderParts() {
  const section = root();
  const { pool, singleCost, tenCost, stardust } = getGachaAffordability();
  setPart('pool', poolHtml(pool));
  setPart('hero', pool ? heroHtml(pool) : '');
  const labels = summonButtons({ stardust, singleCost, tenCost });
  syncPull('1', labels.single, 'btn-pull');
  syncPull('10', labels.ten, 'btn-pull-ten');
  part('wallet').textContent = `現有 ${Number(stardust || 0).toLocaleString('zh-TW')} 星塵`;
  part('pity').textContent = pool ? summonPityLine(pool.pity || { ssr: 30, ur: 100 }, getPoolPityCounters(state.gachaStats || {}, pool.id)) : '';
  const details = control('details');
  details.setAttribute('aria-expanded', String(lgUi.detailsOpen));
  details.querySelector('.lg-chevron').textContent = lgUi.detailsOpen ? '⌃' : '⌄';
  control('preview').hidden = !lgUi.detailsOpen || !previewEntry();
  section.classList.toggle('is-details-open', lgUi.detailsOpen);
  // The old awakening panel names the partners a locked pool has not revealed yet; CSS hides that part while this is set.
  section.dataset.awakeningLocked = String(Boolean(pool?.unlockExpansion) && !shouldShowAwakenedPresentation(getUnlockEntryForPool(pool.id)));
}

async function pull(button) {
  if (button.disabled || drawBusy()) return;
  // A second tap before the old lock lands never reaches the handler; the handler has its own lock as well.
  for (const each of root().querySelectorAll('[data-lg-action="pull"]')) each.disabled = true;
  try {
    await trackUpdateActivity(button.dataset.lgCount === '10' ? handleTenPull : handlePull)();
  } finally {
    renderLiteGacha();
    if (!document.activeElement || document.activeElement === document.body) {
      // The page may have been redrawn with the button off (short of stardust): fall back to the next control.
      const next = button.disabled ? (control('pools') || control('details') || control('back')) : button;
      next?.focus({ preventScroll: true });
    }
  }
}

async function choosePool(id) {
  lgUi.poolsOpen = false;
  const select = document.getElementById('gacha-pool-select');
  const current = getGachaAffordability().pool?.id;
  renderParts();
  control('pools')?.focus({ preventScroll: true });
  if (!select || !id || id === current || drawBusy()) return;
  switching = true;
  try {
    // The same path as changing the old select: a pool seen for the first time still plays its debut.
    select.value = id;
    await trackUpdateActivity(handleGachaPoolSelectChange)({ target: select });
  } finally {
    switching = false;
    renderLiteGacha();
  }
  const now = getGachaAffordability().pool;
  if (now?.id === id) part('live').textContent = `已換到${now.name}`;
}

function onClick(event) {
  const poolId = event.target.closest('[data-lg-pool]')?.dataset.lgPool;
  if (poolId) { void choosePool(poolId); return; }
  const button = event.target.closest('[data-lg-action]');
  const action = button?.dataset.lgAction;
  if (action === 'back') switchView('partner');
  else if (action === 'pull') void pull(button);
  else if (action === 'pools') { lgUi.poolsOpen = !lgUi.poolsOpen; renderParts(); }
  else if (action === 'details') { lgUi.detailsOpen = !lgUi.detailsOpen; renderParts(); }
  else if (action === 'preview') previewEntry()?.click();
}

function bind(section) {
  if (lgUi.bound) return;
  lgUi.bound = true;
  section.addEventListener('click', onClick);
}

/** True when the switch flipped since the last render; the open states start folded again. */
function liteGachaModeChanged() {
  const on = isLiteHomeActive();
  const changed = lgUi.modeOn !== on;
  lgUi.modeOn = on;
  if (changed) Object.assign(lgUi, { poolsOpen: false, detailsOpen: false });
  return changed;
}

/** Once, from initUI. The switch also flips from senior mode or the guided tour; redraw when that happens on the open page. */
function bindModeWatch() {
  if (lgUi.watching || typeof MutationObserver !== 'function' || !document.body) return;
  lgUi.watching = true;
  new MutationObserver(() => {
    if (!document.getElementById('view-gacha')?.classList.contains('active') || !liteGachaModeChanged()) return;
    renderGachaView();
    renderLiteGacha();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
}

/** Called at the end of renderGachaView and updateGachaAffordability. */
export function renderLiteGacha() {
  const section = root();
  if (!section || !state) return;
  liteGachaModeChanged();
  const on = isLiteHomeActive();
  section.hidden = !on;
  if (!on) return;
  bind(section);
  try { renderParts(); } catch (err) { console.warn('[QuestNote] renderLiteGacha', err); }
}
