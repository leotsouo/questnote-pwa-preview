/**
 * Lite collection page (spec: docs/lite-collection-spec.md). Only shown while the lite home is active. It reads the
 * collection state and opens the existing detail window; milestones stay the old panel (#collection-milestones-panel,
 * claims are the old handler). No writes, no rewards. Search text and the two open states live in memory only.
 * No DOM access at import time; never imports ui.js.
 */
import { collectionMilestoneLine, groupCollection } from '../liteHomeCore.js';
import { escapeHtml } from '../uiHelpers.js';
import { openPetDetailModal } from './collectionView.js';
import { isLiteHomeActive } from './liteHomeView.js';

// Bound from src/ui.js by connectLiteCollectionView() so this module never imports ui.js back.
let petDisplayName, petImageHtml, renderCollectionView, state, switchView;

export function connectLiteCollectionView(deps) {
  ({ petDisplayName, petImageHtml, renderCollectionView, state, switchView } = deps);
  bindModeWatch();
}

const EAGER_COUNT = 12;
const lcUi = { query: '', milestonesOpen: false, unmetOpen: false, bound: false, watching: false, keys: new Map(), modeOn: false };

const root = () => document.getElementById('lite-collection');
const part = (name) => root()?.querySelector(`[data-lc="${name}"]`);

/** Redraws a part only when its markup changed, and keeps keyboard focus on the same control. */
function setPart(name, html) {
  const el = part(name);
  if (!el || lcUi.keys.get(name) === html) return;
  lcUi.keys.set(name, html);
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.lcFocus : '';
  el.innerHTML = html;
  if (focused) el.querySelector(`[data-lc-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function seriesNames() {
  const names = {};
  for (const series of state?.seriesCatalog?.series || []) if (series?.id) names[series.id] = series.name || '';
  return names;
}

function cellHtml(pet, index) {
  const owned = Boolean(pet.owned);
  const name = owned ? petDisplayName(pet) : '???';
  const art = petImageHtml(pet, owned
    ? { size: 'md', loading: index < EAGER_COUNT ? 'eager' : 'lazy', eager: index < EAGER_COUNT }
    : { size: 'md', preview: true, loading: 'lazy' });
  const mark = owned && pet.isCompanion ? '<span class="lc-mark">陪伴中</span>' : '';
  const label = owned ? `${name}${pet.isCompanion ? '，陪伴中' : ''}` : `??? 未遇見，${pet.rarity}`;
  return `<button type="button" class="lc-cell${owned ? '' : ' is-unmet'}" data-lc-pet="${escapeHtml(pet.id)}" data-lc-focus="pet-${escapeHtml(pet.id)}" aria-label="${escapeHtml(label)}">
    <span class="lc-art">${art}</span>
    <span class="lc-name"><span class="lc-name-text">${escapeHtml(name)}</span>${mark}</span>
  </button>`;
}

const gridHtml = (pets) => `<div class="lc-grid">${pets.map(cellHtml).join('')}</div>`;

function headHtml(met, total) {
  const line = collectionMilestoneLine(state.collectionMilestoneSummary);
  const row = line ? `<button type="button" class="lc-row" data-lc-action="milestones" data-lc-focus="milestones" aria-expanded="${lcUi.milestonesOpen}" aria-controls="collection-milestones-panel">
      <span class="lc-row-name">${escapeHtml(line.text)}</span>
      ${line.word ? `<span class="lc-row-word is-accent">${escapeHtml(line.word)}</span>` : ''}
      <span class="lc-chevron" aria-hidden="true">${lcUi.milestonesOpen ? '⌃' : '⌄'}</span>
    </button>` : '';
  return `<button type="button" class="lc-back" data-lc-action="back" aria-label="返回夥伴"><span aria-hidden="true">‹</span> 夥伴</button>
    <h1 class="lc-title">圖鑑</h1>
    <p class="lc-count">已遇見 ${met} / ${total}</p>${row}`;
}

function metHtml(groups) {
  if (groups.metTotal === 0) {
    return `<div class="lc-empty"><p class="lc-empty-text">還沒有遇見的夥伴，去召喚看看</p>
      <button type="button" class="lc-link" data-action="empty-go-gacha">去召喚<span class="lc-chevron" aria-hidden="true">›</span></button></div>`;
  }
  return groups.met.length ? gridHtml(groups.met) : '<p class="lc-empty-text">找不到符合的夥伴</p>';
}

function unmetHtml(groups) {
  if (groups.unmetTotal === 0) return '';
  const open = lcUi.unmetOpen;
  const body = open ? (groups.unmet.length ? gridHtml(groups.unmet) : '<p class="lc-empty-text">找不到符合的夥伴</p>') : '';
  return `<button type="button" class="lc-row" data-lc-action="unmet" data-lc-focus="unmet" aria-expanded="${open}">
      <span class="lc-row-name">還有 ${groups.unmetTotal} 位沒遇見</span><span class="lc-chevron" aria-hidden="true">${open ? '⌃' : '⌄'}</span>
    </button>${body}`;
}

/** The old panel keeps its own expanded state; while our row is open its content must be open too (never re-click an open one). */
function openOldMilestones() {
  const toggle = document.querySelector('#collection-milestones-panel [data-collection-milestone-action="toggle"]');
  if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
}

function renderParts() {
  if (lcUi.milestonesOpen) openOldMilestones();
  const groups = groupCollection(state.enrichedCollection, lcUi.query, seriesNames());
  setPart('head', headHtml(groups.metTotal, groups.total));
  setPart('met', metHtml(groups));
  setPart('unmet', unmetHtml(groups));
  const live = part('live');
  if (live) live.textContent = lcUi.query.trim() ? (groups.met.length + groups.unmet.length ? `找到 ${groups.met.length + groups.unmet.length} 位` : '找不到符合的夥伴') : '';
  root()?.classList.toggle('is-ms-open', lcUi.milestonesOpen);
}

function onClick(event) {
  const action = event.target.closest('[data-lc-action]')?.dataset.lcAction;
  if (action === 'milestones') {
    lcUi.milestonesOpen = !lcUi.milestonesOpen;
    renderParts();
    return;
  }
  if (action === 'back') {
    switchView('partner');
    return;
  }
  if (action === 'unmet') {
    lcUi.unmetOpen = !lcUi.unmetOpen;
    renderParts();
    return;
  }
  const petId = event.target.closest('[data-lc-pet]')?.dataset.lcPet;
  if (petId) openPetDetailModal(petId);
}

function bind(section) {
  if (lcUi.bound) return;
  lcUi.bound = true;
  section.addEventListener('click', onClick);
  // Typing redraws the grids only; the input itself is static markup, so it never loses focus.
  section.querySelector('#lite-collection-search')?.addEventListener('input', (event) => {
    lcUi.query = event.target.value;
    renderParts();
  });
}

/** True when the switch flipped since the last time the collection view was opened (it then needs a fresh render). */
export function liteCollectionModeChanged() {
  const on = isLiteHomeActive();
  const changed = lcUi.modeOn !== on;
  lcUi.modeOn = on;
  if (changed) Object.assign(lcUi, { milestonesOpen: false, unmetOpen: false });
  return changed;
}

/** Once, from initUI. The switch also flips from senior mode or the guided tour; redraw when that happens on the open page. */
function bindModeWatch() {
  if (lcUi.watching || typeof MutationObserver !== 'function' || !document.body) return;
  lcUi.watching = true;
  new MutationObserver(() => {
    if (document.getElementById('view-collection')?.classList.contains('active') && liteCollectionModeChanged()) renderCollectionView();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
}

/** Called at the end of renderCollectionView and when the collection view opens. */
export function renderLiteCollection() {
  const section = root();
  if (!section || !state) return;
  const on = isLiteHomeActive();
  section.hidden = !on;
  if (!on) return;
  // An earlier encounter render marks every child hidden; the old milestone panel is shown through our row.
  const panel = document.getElementById('collection-milestones-panel');
  if (panel) panel.hidden = false;
  bind(section);
  renderParts();
}
