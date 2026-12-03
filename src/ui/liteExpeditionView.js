/**
 * Lite expedition page (spec: docs/lite-rest-spec.md A). Only shown while the lite home is active. It reads the
 * expedition state: an area row opens the old dispatch window (openExpeditionDispatchModal), 「領取」 runs the old
 * handler on the old claim button, and 「更多探險」 shows the old camp, exploration and archive sections in place.
 * No writes of its own. The open state lives in memory only. No DOM access at import time; never imports ui.js.
 */
import { getDispatchTerms } from '../expeditionGameplay.js';
import { checkAreaUnlock, getRemainingMs, isExpeditionTimeComplete } from '../expeditionService.js';
import { expeditionAreaWord, expeditionTeamLine } from '../liteHomeCore.js';
import { escapeHtml } from '../uiHelpers.js';
import { trackUpdateActivity } from '../updateActivity.js';
import { expeditionAreaImageUrl, formatDuration, handleExpeditionClick, openExpeditionDispatchModal, renderExpeditionView } from './expeditionView.js';
import { isLiteHomeActive } from './liteHomeView.js';

// Bound from src/ui.js by connectLiteExpeditionView() so this module never imports ui.js back.
let state, switchView;

export function connectLiteExpeditionView(deps) {
  ({ state, switchView } = deps);
  bindModeWatch();
}

const leUi = { moreOpen: false, claiming: false, bound: false, watching: false, keys: new Map(), modeOn: false };

const root = () => document.getElementById('lite-expedition');
const part = (name) => root()?.querySelector(`[data-le="${name}"]`);
// The old 「閱讀報告並領獎」 button; rendered (hidden by CSS) whenever a team is back.
const oldClaim = () => document.querySelector('#expedition-active [data-action="claim-expedition"]');

/** Redraws a part only when its markup changed, and keeps keyboard focus on the same control. */
function setPart(name, html) {
  const el = part(name);
  if (!el || leUi.keys.get(name) === html) return;
  leUi.keys.set(name, html);
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.leFocus : '';
  el.innerHTML = html;
  if (focused) el.querySelector(`[data-le-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function teamHtml() {
  const active = state.activeExpedition;
  if (!active) return '';
  const area = (state.expeditionAreas || []).find((entry) => entry.id === active.areaId);
  const line = expeditionTeamLine({ areaName: area?.name, remainingMs: getRemainingMs(active), complete: isExpeditionTimeComplete(active) });
  if (!line.claim) return `<p class="le-team">${escapeHtml(line.text)}</p>`;
  return `<p class="le-team"><span class="le-team-text">${escapeHtml(line.text)}</span>
      <button type="button" class="le-claim" data-le-action="claim" data-le-focus="claim"${leUi.claiming ? ' disabled' : ''}>領取</button></p>`;
}

function areaHtml(area, { energy, hasActive, ownedPets }) {
  const terms = getDispatchTerms(area, state.firstJourneyAvailable && area.id === 'mist_forest');
  const { word, ready } = expeditionAreaWord({
    locked: !checkAreaUnlock(area, ownedPets).unlocked,
    hasActive,
    activeHere: hasActive && state.activeExpedition.areaId === area.id,
    lowEnergy: energy < terms.energyCost,
  });
  const meta = `${formatDuration(terms.durationMinutes)} · 能量 ${terms.energyCost}${terms.firstJourney ? ' · 首次' : ''}`;
  return `<li><button type="button" class="le-area" data-le-area="${escapeHtml(area.id)}" data-le-focus="area-${escapeHtml(area.id)}">
      <img class="le-thumb" src="${escapeHtml(expeditionAreaImageUrl(area.id))}" alt="" width="56" height="56" loading="lazy" decoding="async">
      <span class="le-area-text"><span class="le-area-name">${escapeHtml(area.name)}</span><span class="le-area-meta">${escapeHtml(meta)}</span></span>
      <span class="le-area-word${ready ? ' is-ready' : ''}">${escapeHtml(word)}</span>
    </button></li>`;
}

function renderParts() {
  const energy = state.wallet?.adventureEnergy ?? 0;
  part('energy').textContent = `冒險能量 ${energy}`;
  setPart('team', teamHtml());
  const ownedPets = (state.enrichedCollection || []).filter((pet) => pet.owned);
  const facts = { energy, hasActive: Boolean(state.activeExpedition), ownedPets };
  setPart('areas', (state.expeditionAreas || []).map((area) => areaHtml(area, facts)).join(''));
  const more = part('more');
  more.setAttribute('aria-expanded', String(leUi.moreOpen));
  more.querySelector('.le-chevron').textContent = leUi.moreOpen ? '⌃' : '⌄';
  root().classList.toggle('is-more-open', leUi.moreOpen);
}

async function claim(button) {
  const old = oldClaim();
  if (leUi.claiming || !old) return;
  // A second tap never reaches the handler; it is the old one, which refreshes and opens the report.
  leUi.claiming = true;
  // The claim button disappears; park focus on a stable row so the report modal returns focus there.
  if (button.contains(document.activeElement)) part('more')?.focus({ preventScroll: true });
  button.disabled = true;
  const live = part('live');
  live.textContent = '';
  try {
    await trackUpdateActivity(handleExpeditionClick)({ target: old });
  } finally {
    leUi.claiming = false;
    button.disabled = false; // setPart skips identical markup, so a failed try would leave it disabled
    renderLiteExpedition();
  }
  // Set on the next frame so a repeat of the same text is announced again.
  requestAnimationFrame(() => { live.textContent = state.activeExpedition ? '' : '已領取探險收穫'; });
}

function onClick(event) {
  const areaId = event.target.closest('[data-le-area]')?.dataset.leArea;
  if (areaId) { openExpeditionDispatchModal(areaId); return; }
  const button = event.target.closest('[data-le-action]');
  const action = button?.dataset.leAction;
  if (action === 'back') switchView('partner');
  else if (action === 'claim') void claim(button);
  else if (action === 'more') { leUi.moreOpen = !leUi.moreOpen; renderParts(); }
}

function bind(section) {
  if (leUi.bound) return;
  leUi.bound = true;
  section.addEventListener('click', onClick);
}

/** True when the switch flipped since the last render; 「更多探險」 starts folded again. */
function liteExpeditionModeChanged() {
  const on = isLiteHomeActive();
  const changed = leUi.modeOn !== on;
  leUi.modeOn = on;
  if (changed) leUi.moreOpen = false;
  return changed;
}

/** Once, from initUI. The switch also flips from senior mode or the guided tour; redraw when that happens on the open page. */
function bindModeWatch() {
  if (leUi.watching || typeof MutationObserver !== 'function' || !document.body) return;
  leUi.watching = true;
  new MutationObserver(() => {
    if (document.getElementById('view-expedition')?.classList.contains('active') && liteExpeditionModeChanged()) renderExpeditionView();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-lite-home'] });
}

/** Called at the end of renderExpeditionView and on each tick of the old countdown timer. */
export function renderLiteExpedition() {
  const section = root();
  if (!section || !state) return;
  liteExpeditionModeChanged();
  const on = isLiteHomeActive();
  if (section.hidden === on) section.hidden = !on;
  if (!on) return;
  bind(section);
  try { renderParts(); } catch (err) { console.warn('[QuestNote] renderLiteExpedition', err); }
}
