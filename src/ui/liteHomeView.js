/**
 * Lite home (spec: docs/lite-home-spec.md): an opt-in flat today list with an in-place editor, a bottom
 * quick add and one status line with undo. Every write goes through the existing services; the switch
 * lives in localStorage only (src/liteHome.js). No DOM access at import time.
 */
import { isDemonFinalTask } from '../demonFinalTaskCore.js';
import { isGuidedOnboardingActive } from '../guidedOnboardingController.js';
import { getPetImageSrc } from '../imagePreloadService.js';
import { isLiteHomeAvailable, readLiteHomeFlag, writeLiteHomeFlag, shouldUseLiteHome } from '../liteHome.js';
import {
  parseQuickAdd, buildLiteTodayList, splitContent, joinContent, completionStatusText, habitStatusText,
  formatLiteDate, formatShortDate, pickCompanionLine, UNDO_COMPLETE_TEXT, UNDO_HABIT_TEXT,
} from '../liteHomeCore.js';
import { buildMailboxViewModel, getGlobalMailboxState } from '../mailboxService.js';
import { getBondUpLine } from '../companionService.js';
import { recordOnboardingEvent } from '../onboardingController.js';
import { shiftDate } from '../reminderRules.js';
import { isSeniorMode } from '../seniorModeController.js';
import { getTodayDateString } from '../taskFilterService.js';
import { createTask, deleteTask, importTasks, toggleSubtaskComplete, toggleTaskComplete, updateTask } from '../taskService.js';
import { escapeHtml } from '../uiHelpers.js';
import { trackUpdateActivity } from '../updateActivity.js';
import { APP_VERSION } from '../version.js';
import { handleAchievementCheckAfterAction } from './achievementsView.js';
import { trackQuest } from './dailyBlessingView.js';
import { getMailboxPayload, openGlobalMailbox } from './mailboxView.js';
import { openQuickVoice } from './quickVoiceView.js';
import { openTaskForm } from './taskFormView.js';

// Bound from src/ui.js by connectLiteHomeView() so this module never imports ui.js back.
let handleHabitCompletion, notifyBondUnlocks, onRefresh, showBondLevelUpToast, state;

export function connectLiteHomeView(deps) {
  ({ handleHabitCompletion, notifyBondUnlocks, onRefresh, showBondLevelUpToast, state } = deps);
}

const SETTLE_MS = 450;
const REACT_MS = 700;
const ACTION_MS = 5000;
const PLAIN_MS = 2500;
const ERROR_MS = 6000;
const EXTRA_WAITING_MAX = 2;
const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12.5 4 4 8-9"/></svg>';

/** Memory only: which row is open, its unsaved draft, rows settling into 「已完成」 and the quick-add date pick. */
const liteUi = {
  expandedId: null, expandedIndex: 0, original: null, draft: null, commit: Promise.resolve(),
  doneOpen: false, settling: new Map(), busy: new Set(), pick: null, adding: false,
  lineOverride: null, stripKey: '', mailCount: 0, statusTimer: 0, bound: false, guidedBound: false,
  live: false, routed: null, extra: null, extraQueue: [], extraTimer: 0,
};

const root = () => document.getElementById('lite-home');
const part = (name) => root()?.querySelector(`[data-lh="${name}"]`);
const findTask = (id) => (state?.tasks || []).find((task) => task.id === id);
const rowSelector = (id) => `[data-id="${CSS.escape(String(id))}"]`;

function reducedMotion() {
  return document.body.classList.contains('reduce-motion') || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/* ---------- Switch ---------- */

export function isLiteHomeActive() {
  return shouldUseLiteHome({ available: isLiteHomeAvailable(), flag: readLiteHomeFlag(),
    senior: isSeniorMode(), guided: isGuidedOnboardingActive() });
}

/** Sets body[data-lite-home] and the section's hidden attribute; CSS switches the homes on that attribute only. */
export function applyLiteHomeToDocument() {
  if (typeof document === 'undefined' || !document.body) return false;
  if (!liteUi.guidedBound && isLiteHomeAvailable()) {
    liteUi.guidedBound = true;
    // The guided record loads after the first render; follow it so a resumed tour never runs over a hidden home.
    document.addEventListener('questnote:guided-state-change', () => {
      if (isLiteHomeActive() !== (document.body.dataset.liteHome === 'on')) renderLiteHome();
    });
  }
  const on = isLiteHomeActive();
  if (on) document.body.dataset.liteHome = 'on';
  else {
    delete document.body.dataset.liteHome;
    // An editor left open would later write its old draft over edits made on the old home.
    if (liteUi.expandedId) void queueWrite(finishEditor);
  }
  const section = root();
  if (section) {
    section.hidden = !on;
    if (on) bindLiteHome(section);
  }
  return on;
}

/** Settings card: removed from the DOM where the switch is unavailable, disabled while senior mode is on. */
export function renderLiteHomeSetting() {
  const card = document.getElementById('lite-home-setting');
  if (!card) return;
  if (!isLiteHomeAvailable()) {
    card.remove();
    return;
  }
  const toggle = document.getElementById('lite-home-toggle');
  if (!toggle) return;
  const senior = isSeniorMode();
  toggle.checked = readLiteHomeFlag();
  toggle.disabled = senior;
  const note = document.getElementById('lite-home-senior-note');
  if (note) note.hidden = !senior;
  toggle.onchange = () => {
    writeLiteHomeFlag(toggle.checked);
    renderLiteHome();
  };
}

/* ---------- Status line ---------- */

function clearStatus() {
  clearTimeout(liteUi.statusTimer);
  liteUi.live = false;
  liteUi.routed = null;
  const text = document.getElementById('lite-status-text');
  const action = document.getElementById('lite-status-action');
  if (!text || !action) return;
  if (document.activeElement === action) root()?.focus({ preventScroll: true });
  text.textContent = '';
  text.closest('.lh-status')?.classList.remove('has-text', 'is-error');
  action.hidden = true;
  action.onclick = null;
}

function showMain(message, { actionLabel, onAction, ms, type } = {}) {
  const text = document.getElementById('lite-status-text');
  const action = document.getElementById('lite-status-action');
  if (!text || !action) return false;
  clearStatus();
  text.textContent = String(message ?? '');
  text.closest('.lh-status')?.classList.add('has-text');
  text.closest('.lh-status')?.classList.toggle('is-error', type === 'error');
  if (actionLabel) {
    // Screen readers hear that the line offers an action; sighted users see the button.
    const hint = document.createElement('span');
    hint.className = 'lh-sr';
    hint.textContent = `（可${actionLabel}）`;
    text.append(hint);
    liteUi.live = true;
    action.textContent = actionLabel;
    action.hidden = false;
    action.onclick = trackUpdateActivity(async () => {
      clearStatus();
      await onAction?.();
    });
  }
  const duration = type === 'error' ? Math.max(ms ?? 0, ERROR_MS) : ms ?? (actionLabel ? ACTION_MS : PLAIN_MS);
  liteUi.statusTimer = setTimeout(clearStatus, duration);
  return true;
}

/** The quieter second line: one message showing, at most two waiting (the oldest waiting one gives way). */
function queueExtra(entry) {
  if (!liteUi.extra) {
    showExtra(entry);
    return;
  }
  liteUi.extraQueue.push(entry);
  if (liteUi.extraQueue.length > EXTRA_WAITING_MAX) liteUi.extraQueue.shift();
}

function showExtra(entry) {
  clearTimeout(liteUi.extraTimer);
  const line = document.getElementById('lite-status-extra');
  liteUi.extra = line && entry ? entry : null;
  if (!line) return;
  line.textContent = entry ? String(entry.message ?? '') : '';
  line.classList.toggle('is-error', entry?.type === 'error');
  if (entry) liteUi.extraTimer = setTimeout(() => showExtra(liteUi.extraQueue.shift() || null), entry.ms);
}

/**
 * The lite home's own actions. A newer action replaces an older one (and its 復原); a routed message that
 * was still on the main line moves to the second line instead of disappearing.
 */
export function liteStatus(message, options = {}) {
  const routed = liteUi.routed;
  if (showMain(message, options) && routed) queueExtra(routed);
}

/** Messages from showToast. They never replace a live 復原: then they go to the second line. */
export function liteNotify(message, type = 'info', duration = PLAIN_MS) {
  const ms = type === 'error' ? Math.max(duration || 0, ERROR_MS) : duration || PLAIN_MS;
  const entry = { message, type, ms };
  if (liteUi.live) {
    queueExtra(entry);
    return;
  }
  if (showMain(message, { type, ms })) liteUi.routed = entry;
}

/* ---------- Render ---------- */

function moveTo(list, id, index) {
  const at = list.findIndex((item) => item.id === id);
  if (at < 0) return null;
  const [item] = list.splice(at, 1);
  list.splice(Math.min(index, list.length), 0, item);
  return item;
}

/** The shared today list, plus rows that are still settling and the open row even after its date moved. */
function composeList(today) {
  const tasks = (state.tasks || []).map((task) => (task.id === liteUi.expandedId && !task.completed
    ? { ...task, plannedDate: today } : task));
  const { pending, done } = buildLiteTodayList({ tasks, habits: state.habits || [], today });
  const progress = { done: done.length, total: pending.length + done.length };
  for (const [id, entry] of liteUi.settling) {
    const at = done.findIndex((item) => item.id === id);
    if (at >= 0) pending.splice(Math.min(entry.index, pending.length), 0, ...done.splice(at, 1));
  }
  if (liteUi.expandedId && !moveTo(pending, liteUi.expandedId, liteUi.expandedIndex)) closeEditor();
  return { pending, done, progress };
}

export function renderLiteHome() {
  if (!applyLiteHomeToDocument() || !state) return;
  const section = root();
  if (!section) return;
  const today = getTodayDateString();
  const list = composeList(today);
  paintStrip(section, today, list.progress);
  paintNotice();
  paintList(section, list, today);
}

function stripMainHtml(today) {
  const [day, weekday] = formatLiteDate(today).split(' ');
  const date = `<p class="lh-date"><span class="lh-day">${escapeHtml(day)}</span><span class="lh-weekday">${escapeHtml(weekday)}</span></p>`;
  const companion = state.companion;
  if (!companion) {
    return `<div class="lh-strip-text">${date}<p class="lh-line">還沒有同行的夥伴</p>
      <button type="button" class="lh-link" data-action="empty-go-collection">去圖鑑找一位<span class="lh-chevron" aria-hidden="true">›</span></button></div>`;
  }
  const name = escapeHtml(companion.displayName || companion.name || '夥伴');
  const src = getPetImageSrc(companion, 'stage');
  const line = liteUi.lineOverride?.petId === companion.id ? liteUi.lineOverride.text : pickCompanionLine(companion, today);
  return `${src ? `<img class="lh-art" src="${escapeHtml(src)}" alt="" decoding="async">` : ''}
    <div class="lh-strip-text">${date}
      <button type="button" class="lh-pet" data-action="companion-view-detail" data-pet-id="${escapeHtml(companion.id)}">
        <span class="lh-pet-name">${name}<span class="lh-chevron" aria-hidden="true">›</span></span>
        ${line ? `<span class="lh-line">${escapeHtml(line)}</span>` : ''}
      </button>
    </div>`;
}

/** The art is only rebuilt when the companion, date or line changes, so it does not flicker on every refresh. */
function paintStrip(section, today, progress) {
  const host = section.querySelector('[data-lh="strip"]');
  const main = stripMainHtml(today);
  if (main !== liteUi.stripKey) {
    liteUi.stripKey = main;
    host.innerHTML = `${main}<div class="lh-progress" data-lh="progress">
      <span class="lh-progress-track" aria-hidden="true"><span class="lh-progress-fill"></span></span>
      <span class="lh-progress-num"></span></div>`;
  }
  const box = host.querySelector('[data-lh="progress"]');
  box.hidden = progress.total === 0;
  box.querySelector('.lh-progress-fill').style.transform = `scaleX(${progress.total ? progress.done / progress.total : 0})`;
  const num = box.querySelector('.lh-progress-num');
  num.textContent = `${progress.done} / ${progress.total}`;
  num.setAttribute('aria-label', `今天完成 ${progress.done} 件，共 ${progress.total} 件`);
}

function paintNotice() {
  const host = part('notice');
  if (!host) return;
  const html = liteUi.mailCount > 0
    ? `<button type="button" class="lh-mail" data-lh="mailbox"><span class="lh-mail-dot" aria-hidden="true"></span>信箱有 ${liteUi.mailCount} 封新信<span class="lh-chevron" aria-hidden="true">›</span></button>`
    : '';
  if (host.innerHTML !== html) host.innerHTML = html;
}

/** Unread or claimable messages, the same view model as the hidden header's mailbox badge. */
async function refreshMailCount() {
  try {
    const mailState = await getGlobalMailboxState();
    const vm = buildMailboxViewModel(getMailboxPayload(), mailState, { filter: 'all', appVersion: APP_VERSION });
    const count = vm.allVisible.filter((message) => message.status?.unread || message.status?.claimable).length;
    if (count === liteUi.mailCount) return;
    liteUi.mailCount = count;
    paintNotice();
  } catch { /* The line just stays as it was. */ }
}

function editorHtml(item, today) {
  const task = findTask(item.id);
  if (!task || !liteUi.draft) return '';
  const id = escapeHtml(task.id);
  const tomorrow = shiftDate(today, 1);
  const date = task.plannedDate;
  const custom = Boolean(date) && date !== today && date !== tomorrow;
  const pressed = (on) => `aria-pressed="${on}"`;
  const subs = (task.subtasks || []).map((sub) => `<li class="lh-sub">
      <label class="lh-sub-label"><input type="checkbox" data-lh="sub-toggle" data-sub="${escapeHtml(sub.id)}"${sub.completed ? ' checked' : ''}><span>${escapeHtml(sub.text)}</span></label>
      <button type="button" class="lh-sub-remove" data-lh="sub-remove" data-sub="${escapeHtml(sub.id)}" aria-label="移除小步驟：${escapeHtml(sub.text)}">×</button>
    </li>`).join('');
  return `<div class="lh-editor" id="lh-edit-${id}">
    <label class="lh-field"><span class="lh-label">名稱</span><input type="text" class="lh-input" data-lh="edit-title" value="${escapeHtml(liteUi.draft.title)}" maxlength="200" autocomplete="off" enterkeyhint="done"></label>
    <div class="lh-field" role="group" aria-labelledby="lh-when-${id}"><span class="lh-label" id="lh-when-${id}">什麼時候</span>
      <div class="lh-choices">
        <button type="button" class="lh-chip" data-lh="when" data-when="today" ${pressed(date === today)}>今天</button>
        <button type="button" class="lh-chip" data-lh="when" data-when="tomorrow" ${pressed(date === tomorrow)}>明天</button>
        <label class="lh-chip lh-chip-date${custom ? ' is-on' : ''}"><span>${custom ? escapeHtml(formatShortDate(date)) : '選日期'}</span><input type="date" data-lh="edit-date" value="${custom ? escapeHtml(date) : ''}" min="${today}" aria-label="選日期"></label>
      </div>
    </div>
    <label class="lh-field"><span class="lh-label">備註</span><textarea class="lh-input" data-lh="edit-note" rows="3">${escapeHtml(liteUi.draft.note)}</textarea></label>
    <div class="lh-field"><span class="lh-label" id="lh-subs-${id}">小步驟</span>
      ${subs ? `<ul class="lh-subs" aria-labelledby="lh-subs-${id}">${subs}</ul>` : ''}
      <input type="text" class="lh-input" data-lh="sub-add" placeholder="加一個小步驟" aria-label="加一個小步驟" value="${escapeHtml(liteUi.draft.sub)}" enterkeyhint="done" autocomplete="off" maxlength="200">
    </div>
    <div class="lh-editor-actions">
      ${item.canDelete ? '<button type="button" class="lh-text-button lh-danger" data-lh="delete">刪除</button>' : ''}
      <button type="button" class="lh-text-button" data-lh="more">更多設定</button>
      <button type="button" class="lh-button" data-lh="collapse">收起</button>
    </div>
  </div>`;
}

function rowHtml(item, today) {
  const id = escapeHtml(item.id);
  const expanded = liteUi.expandedId === item.id;
  const settling = liteUi.settling.has(item.id);
  const done = item.done || settling;
  const title = expanded && liteUi.draft ? (liteUi.draft.title.trim() || liteUi.original.title) : item.title;
  const name = escapeHtml(title);
  const locked = item.done && !item.canUndoComplete;
  const titleHtml = item.kind === 'task' && item.canEdit && !done
    ? `<button type="button" class="lh-title" data-lh="expand" aria-expanded="${expanded}" aria-controls="lh-edit-${id}">${name}</button>`
    : `<span class="lh-title">${name}</span>`;
  const mark = item.mark && !done
    ? `<span class="lh-mark${item.overdue ? ' is-overdue' : ''}">${escapeHtml(item.mark)}</span>` : '';
  return `<li class="lh-row${done ? ' is-done' : ''}${expanded ? ' is-open' : ''}" data-id="${id}" data-kind="${item.kind}">
    <button type="button" class="lh-check" data-lh="check" aria-pressed="${done}" aria-label="完成：${name}"${locked ? ' disabled' : ''}><span class="lh-dot">${CHECK_SVG}</span></button>
    ${titleHtml}${mark}${expanded ? editorHtml(item, today) : ''}
  </li>`;
}

function focusKey(element) {
  return {
    id: element.closest('[data-id]')?.dataset.id,
    lh: element.dataset.lh,
    extra: element.dataset.when || element.dataset.sub || '',
    start: typeof element.selectionStart === 'number' ? element.selectionStart : null,
    end: typeof element.selectionEnd === 'number' ? element.selectionEnd : null,
  };
}

function findControl(host, key) {
  if (!key.lh) return null;
  const scope = key.id ? host.querySelector(rowSelector(key.id)) : host;
  return [...(scope?.querySelectorAll(`[data-lh="${key.lh}"]`) || [])]
    .find((el) => (el.dataset.when || el.dataset.sub || '') === key.extra) || null;
}

/** A rebuild drops the focused element; put keyboard and screen-reader users back on the same control. */
function paintList(section, { pending, done }, today) {
  const host = section.querySelector('[data-lh="list"]');
  const active = document.activeElement;
  const key = active && host.contains(active) ? focusKey(active) : null;
  let html;
  if (pending.length) {
    html = `<ul class="lh-rows" aria-label="今天要做的事">${pending.map((item) => rowHtml(item, today)).join('')}</ul>`;
  } else {
    html = done.length
      ? '<p class="lh-empty">今天的事都做完了</p><p class="lh-empty-hint">想到什麼，再加一件就好。</p>'
      : '<p class="lh-empty">今天還沒有要做的事</p><p class="lh-empty-hint">在下面打一件事，按 Enter 就加好了。</p>';
  }
  if (done.length) {
    html += `<details class="lh-done" data-lh="done"${liteUi.doneOpen ? ' open' : ''}><summary data-lh="done-summary">已完成 ${done.length}</summary>
      <ul class="lh-rows">${done.map((item) => rowHtml(item, today)).join('')}</ul></details>`;
  }
  host.innerHTML = html;
  if (!key) return;
  const target = findControl(host, key);
  if (!target) {
    section.focus({ preventScroll: true });
    return;
  }
  target.focus({ preventScroll: true });
  if (key.start !== null && typeof target.setSelectionRange === 'function') {
    try { target.setSelectionRange(key.start, key.end); } catch { /* not a text field */ }
  }
}

function pendingIndex(id) {
  const rows = [...(part('list')?.querySelectorAll(':scope > .lh-rows > .lh-row') || [])];
  return Math.max(0, rows.findIndex((row) => row.dataset.id === id));
}

function focusRow(id, lh) {
  const target = part('list')?.querySelector(`${rowSelector(id)} [data-lh="${lh}"]`);
  target?.focus({ preventScroll: true });
  return Boolean(target);
}

/** Falls back to the section, not the input, so a phone keyboard does not pop up uninvited. */
function focusPendingAt(index) {
  const checks = part('list')?.querySelectorAll(':scope > .lh-rows > .lh-row > .lh-check') || [];
  (checks[Math.min(index, checks.length - 1)] || root())?.focus({ preventScroll: true });
}

/* ---------- Companion reaction ---------- */

function reactCompanion() {
  const companion = state.companion;
  const section = root();
  if (!companion || !section) return;
  const praise = companion.dialogues?.praise?.[0];
  if (praise) {
    liteUi.lineOverride = { petId: companion.id, text: praise };
    renderLiteHome();
  }
  const art = section.querySelector('.lh-art');
  if (!art || reducedMotion()) return;
  art.classList.remove('is-reacting');
  void art.offsetWidth;
  art.classList.add('is-reacting');
  setTimeout(() => art.classList.remove('is-reacting'), REACT_MS);
}

/* ---------- Complete ---------- */

function clearSettle(id) {
  clearTimeout(liteUi.settling.get(id)?.timer);
  liteUi.settling.delete(id);
}

/** The row stays where it was, checked and struck through, then settles into 「已完成」. */
function settleLater(id) {
  const entry = liteUi.settling.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    liteUi.settling.delete(id);
    const row = part('list')?.querySelector(rowSelector(id));
    const active = document.activeElement;
    const refocus = !active || active === document.body || Boolean(row?.contains(active));
    renderLiteHome();
    if (refocus) focusPendingAt(entry.index);
  }, reducedMotion() ? 0 : SETTLE_MS);
}

function markDone(row) {
  row?.classList.add('is-done');
  row?.querySelector('[data-lh="check"]')?.setAttribute('aria-pressed', 'true');
  navigator.vibrate?.(20);
}

/**
 * Every write runs after the previous one and reads state.tasks when its turn comes. A failed link shows an
 * error and never blocks the next one. Code inside a link calls the unqueued helpers (saveDraft): waiting on the chain from inside it never ends.
 */
function queueWrite(work) {
  liteUi.commit = liteUi.commit.then(work).catch((error) => {
    liteStatus(error?.message || '沒有存到，請再試一次。', { type: 'error' });
  });
  return liteUi.commit;
}

/** 復原 shows before the completing write ends; run after it, or the busy guard drops the tap. Never call inside a link. */
function afterWrites(work) {
  return liteUi.commit.then(work);
}

/** Same side effects, in the same order, as the old home's toggle (src/ui.js, action === 'toggle'). */
function toggleTask(id, row = null) {
  const tapped = findTask(id);
  if (!tapped || liteUi.busy.has(id)) return Promise.resolve();
  // Busy from the tap itself, so a second tap or a 刪除 tap cannot slip in while the draft is saved.
  liteUi.busy.add(id);
  if (!tapped.completed) {
    liteUi.settling.set(id, { index: pendingIndex(id) });
    markDone(row);
  }
  return queueWrite(async () => {
    try {
      const taskBefore = findTask(id);
      if (!taskBefore) throw new Error('這件事已經不在了。');
      const isCompleting = !taskBefore.completed;
      if (!isCompleting) clearSettle(id);
      const encounterDateBefore = state.encounterEconomy?.dailyReceipt?.date;
      if (liteUi.expandedId === id) {
        await finishEditor();
      }
      const result = await toggleTaskComplete(id);

      if (isCompleting && !taskBefore.isTutorial) await trackQuest('complete_task');
      await onRefresh();

      const receipt = state.encounterEconomy?.dailyReceipt;
      const encounterGain = isCompleting && receipt?.source === 'task' && receipt.sourceId === id && receipt.date !== encounterDateBefore ? receipt.amount : 0;
      if (isCompleting) {
        settleLater(id);
        const canUndo = !taskBefore.isTutorial && !isDemonFinalTask(taskBefore);
        liteStatus(completionStatusText(result, encounterGain), canUndo ? {
          actionLabel: '復原',
          onAction: () => afterWrites(() => { clearSettle(id); return toggleTask(id); }),
        } : {});
        reactCompanion();
      } else {
        liteStatus(UNDO_COMPLETE_TEXT);
        focusRow(id, 'check');
      }

      if (result.reward?.bond?.leveledUp) {
        const bondLine = getBondUpLine(state.companion);
        showBondLevelUpToast(result.reward.bond.newLevel, bondLine);
      }
      if (result.reward?.bond) {
        await notifyBondUnlocks(state.companion?.id);
      }
      await handleAchievementCheckAfterAction();
      if (isCompleting && result.justCompleted) {
        void recordOnboardingEvent('task-completed', { taskId: id });
      }
    } catch (error) {
      // Never leave a row stuck half-way: drop the settle state and redraw from what is saved.
      clearSettle(id);
      try { await onRefresh(); } catch { /* renderLiteHome below still draws from state */ }
      renderLiteHome();
      liteStatus(error?.message || '任務未能儲存，請再試一次。', { type: 'error' });
    } finally { liteUi.busy.delete(id); }
  });
}

/** All side effects come from the shared handleHabitCompletion; only the message goes to the status line. */
function toggleHabit(id, completing, row = null) {
  if (liteUi.busy.has(id)) return Promise.resolve();
  liteUi.busy.add(id);
  if (completing) {
    liteUi.settling.set(id, { index: pendingIndex(id) });
    markDone(row);
  }
  return queueWrite(async () => {
    let notified = false;
    try {
      await handleHabitCompletion(completing ? 'habit-complete' : 'habit-uncomplete', id, null, ({ completing: done, result, encounterGain }) => {
        notified = true;
        if (!done) {
          liteStatus(UNDO_HABIT_TEXT);
          return;
        }
        settleLater(id);
        liteStatus(habitStatusText(result, encounterGain), {
          actionLabel: '復原',
          onAction: () => afterWrites(() => { clearSettle(id); return toggleHabit(id, false); }),
        });
        reactCompanion();
      });
    } finally {
      liteUi.busy.delete(id);
      if (completing && !notified) {
        clearSettle(id);
        renderLiteHome();
      }
    }
  });
}

function toggleRow(row) {
  const { id, kind } = row.dataset;
  if (liteUi.settling.has(id) || liteUi.busy.has(id)) return;
  const done = row.classList.contains('is-done');
  if (kind === 'habit') return toggleHabit(id, !done, row);
  return toggleTask(id, row);
}

/* ---------- Quick add ---------- */

function syncAdd() {
  const input = part('add-input');
  if (!input) return;
  const typing = Boolean(input.value.trim());
  part('add').hidden = !typing;
  part('add-when').hidden = !typing;
  part('voice').hidden = typing;
  if (!typing) liteUi.pick = null;
  part('pick-tomorrow').setAttribute('aria-pressed', String(liteUi.pick === 'tomorrow'));
  const dateInput = part('pick-date');
  const custom = Boolean(liteUi.pick) && liteUi.pick !== 'tomorrow';
  dateInput.min = getTodayDateString();
  dateInput.closest('.lh-chip').classList.toggle('is-on', custom);
  dateInput.previousElementSibling.textContent = custom ? formatShortDate(liteUi.pick) : '選日期';
  if (!custom) dateInput.value = '';
}

function scheduledText(date, today) {
  if (date === today) return '加進今天了';
  return date === shiftDate(today, 1) ? '排到明天了' : `排到${formatShortDate(date)}了`;
}

function addTask() {
  const input = part('add-input');
  const today = getTodayDateString();
  const submitted = input?.value ?? '';
  const parsed = parseQuickAdd(submitted, today);
  if (!parsed || liteUi.adding) return Promise.resolve();
  const date = liteUi.pick === 'tomorrow' ? shiftDate(today, 1) : liteUi.pick || parsed.date;
  liteUi.adding = true;
  return queueWrite(async () => {
    let task;
    try { task = await createTask({ content: parsed.content, planToday: date === today, plannedDate: date }); }
    catch (error) {
      liteStatus(error?.message || '沒有加進去，請再試一次。', { type: 'error' });
      return;
    } finally { liteUi.adding = false; }
    // Only the submitted text goes; anything typed while it was saving stays in the box.
    input.value = input.value.startsWith(submitted) ? input.value.slice(submitted.length).trimStart() : input.value;
    syncAdd();
    await onRefresh();
    await handleAchievementCheckAfterAction();
    void recordOnboardingEvent('task-created', { taskId: task.id });
    input.focus({ preventScroll: true });
    part('list')?.querySelector(rowSelector(task.id))?.scrollIntoView({ block: 'nearest' });
    liteStatus(scheduledText(date, today), {
      actionLabel: '復原',
      // A task this new has no reward claimed yet, so removing it is safe.
      onAction: () => queueWrite(async () => {
        try { await deleteTask(task.id); }
        catch (error) {
          liteStatus(error?.message || '沒有收回，請再試一次。', { type: 'error' });
          return;
        }
        await onRefresh();
        if (parsed.strippedPrefix && !input.value.trim()) {
          input.value = parsed.original;
          syncAdd();
          input.focus({ preventScroll: true });
        }
        liteStatus('收回了。');
      }),
    });
  });
}

/* ---------- Edit in place ---------- */

function closeEditor() {
  liteUi.expandedId = null;
  liteUi.draft = null;
  liteUi.original = null;
}

/** Writes name + note as content, only when the draft differs from the saved task. Runs inside a write link. */
async function saveDraft() {
  const id = liteUi.expandedId;
  const task = findTask(id);
  if (!task || !liteUi.draft) return;
  const saved = splitContent(task.content);
  if (liteUi.draft.title === saved.title && liteUi.draft.note === saved.note) return;
  const content = joinContent(liteUi.draft.title.trim() || liteUi.original.title, liteUi.draft.note);
  if (content === task.content) return;
  try {
    await updateTask(id, { content });
    await onRefresh();
  } catch (error) {
    liteStatus(error?.message || '沒有存到，請再試一次。', { type: 'error' });
  }
}

/** Saves the draft and a small step typed without Enter, then closes the editor. Runs inside a write link. */
async function finishEditor() {
  const id = liteUi.expandedId;
  await saveDraft();
  const text = liteUi.draft?.sub.trim();
  const task = findTask(id);
  if (text && task) {
    try {
      await updateTask(id, { subtasks: [...(task.subtasks || []), { text }] });
      liteUi.draft.sub = '';
      await onRefresh();
    } catch (error) {
      liteStatus(error?.message || '小步驟沒有存到，請再試一次。', { type: 'error' });
    }
  }
  closeEditor();
}

function commitDraft() {
  return queueWrite(saveDraft);
}

async function expand(id) {
  if (liteUi.expandedId === id) return collapse();
  if (liteUi.expandedId) await collapse({ focus: false });
  const task = findTask(id);
  if (!task) return;
  const { title, note } = splitContent(task.content);
  liteUi.expandedIndex = pendingIndex(id);
  liteUi.expandedId = id;
  liteUi.original = { title: task.title, date: task.plannedDate ?? null };
  liteUi.draft = { title, note, sub: '' };
  renderLiteHome();
  focusRow(id, 'expand');
}

async function collapse({ focus = true } = {}) {
  const id = liteUi.expandedId;
  if (!id) return;
  const original = liteUi.original;
  const index = liteUi.expandedIndex;
  await queueWrite(finishEditor);
  renderLiteHome();
  if (focus && !focusRow(id, 'expand')) focusPendingAt(index);
  const task = findTask(id);
  const today = getTodayDateString();
  // A past date also leaves today's list, so it gets the same line and 復原 instead of vanishing silently.
  if (!task || task.completed || !task.plannedDate || task.plannedDate === today || task.plannedDate === original.date) return;
  liteStatus(scheduledText(task.plannedDate, today), {
    actionLabel: '復原',
    onAction: () => queueWrite(async () => {
      try { await updateTask(id, { isPlannedToday: original.date === today, plannedDate: original.date }); }
      catch (error) {
        liteStatus(error?.message || '沒有改回，請再試一次。', { type: 'error' });
        return;
      }
      await onRefresh();
      focusRow(id, 'expand');
    }),
  });
}

function setTaskDate(id, date) {
  return queueWrite(async () => {
    const today = getTodayDateString();
    try { await updateTask(id, { isPlannedToday: date === today, plannedDate: date }); }
    catch (error) {
      liteStatus(error?.message || '沒有改到日期，請再試一次。', { type: 'error' });
      return;
    }
    await onRefresh();
  });
}

/** `change` gets the task's current subtasks when the link runs, so quick successive edits all land. */
function saveSubtasks(id, change, focusAdd) {
  return queueWrite(async () => {
    const task = findTask(id);
    if (!task) return;
    try { await updateTask(id, { subtasks: change(task.subtasks || []) }); }
    catch (error) {
      liteStatus(error?.message || '小步驟沒有存到，請再試一次。', { type: 'error' });
      return;
    }
    await onRefresh();
    if (focusAdd) focusRow(id, 'sub-add');
  });
}

function addSubtask(input) {
  const id = liteUi.expandedId;
  const text = input.value.trim();
  if (!id || !text) return Promise.resolve();
  input.value = '';
  liteUi.draft.sub = '';
  return saveSubtasks(id, (subtasks) => [...subtasks, { text }], true);
}

function removeSubtask(id, subtaskId) {
  return saveSubtasks(id, (subtasks) => subtasks.filter((sub) => sub.id !== subtaskId), true);
}

function toggleSubtask(id, subtaskId) {
  return queueWrite(async () => {
    try { await toggleSubtaskComplete(id, subtaskId); }
    catch (error) {
      liteStatus(error?.message || '小步驟沒有存到，請再試一次。', { type: 'error' });
      return;
    }
    await onRefresh();
    await handleAchievementCheckAfterAction();
  });
}

/* ---------- Delete ---------- */

function removeTask(id) {
  // A tap on the check of this row is still in flight (or settling): deleting now could undo into a stale record.
  if (!id || liteUi.busy.has(id) || liteUi.settling.has(id)) return Promise.resolve();
  liteUi.busy.add(id);
  // Queued, so a name or note save started by the blur that preceded this click lands first.
  return queueWrite(async () => {
    try {
      const task = findTask(id);
      if (!task || isDemonFinalTask(task)) return;
      // The full saved record: undo puts this exact task back (same id, times, rewardClaimed, subtasks).
      const snapshot = structuredClone(task);
      const index = pendingIndex(id);
      try { await deleteTask(id); }
      catch (error) {
        liteStatus(error?.message || '沒有刪掉，請再試一次。', { type: 'error' });
        return;
      }
      closeEditor();
      await onRefresh();
      focusPendingAt(index);
      liteStatus(`刪掉了「${snapshot.title}」`, { actionLabel: '復原', onAction: () => undoDelete(snapshot) });
    } finally { liteUi.busy.delete(id); }
  });
}

function undoDelete(snapshot) {
  return queueWrite(async () => {
    try { await importTasks([snapshot]); }
    catch (error) {
      liteStatus(error?.message || '沒有放回來，請再試一次。', { type: 'error' });
      return;
    }
    await onRefresh();
    if (!focusRow(snapshot.id, 'expand')) focusRow(snapshot.id, 'check');
    liteStatus('放回來了。');
  });
}

/* ---------- Events ---------- */

async function onClick(event) {
  // The two shared entries (companion detail, go to collection) belong to the #view-tasks delegate.
  if (event.target.closest('[data-action]')) return;
  const control = event.target.closest('[data-lh]');
  if (!control) return;
  if (control.matches('input[type="date"]')) {
    try { control.showPicker?.(); } catch { /* Some browsers refuse; the native field still works. */ }
    return;
  }
  const row = control.closest('[data-id]');
  const id = row?.dataset.id;
  const today = getTodayDateString();
  switch (control.dataset.lh) {
    case 'check': if (!control.disabled) await toggleRow(row); break;
    case 'expand': await expand(id); break;
    case 'collapse': await collapse(); break;
    case 'delete': await removeTask(id); break;
    case 'more': await collapse({ focus: false }); openTaskForm(id); break;
    case 'when': await setTaskDate(id, control.dataset.when === 'tomorrow' ? shiftDate(today, 1) : today); break;
    case 'sub-remove': await removeSubtask(id, control.dataset.sub); break;
    case 'add': await addTask(); break;
    case 'voice': openQuickVoice(); break;
    case 'pick-tomorrow':
      liteUi.pick = liteUi.pick === 'tomorrow' ? null : 'tomorrow';
      syncAdd();
      break;
    case 'mailbox': await openGlobalMailbox(); break;
    default: break;
  }
}

function onInput(event) {
  const target = event.target;
  const lh = target.dataset?.lh;
  if (lh === 'add-input') syncAdd();
  else if (lh === 'edit-title' && liteUi.draft) {
    liteUi.draft.title = target.value;
    const title = target.closest('.lh-row')?.querySelector('.lh-title');
    if (title) title.textContent = target.value.trim() || liteUi.original.title;
  } else if (lh === 'edit-note' && liteUi.draft) liteUi.draft.note = target.value;
  else if (lh === 'sub-add' && liteUi.draft) liteUi.draft.sub = target.value;
}

async function onChange(event) {
  const target = event.target;
  const lh = target.dataset?.lh;
  const id = target.closest('[data-id]')?.dataset.id;
  if (lh === 'edit-title' || lh === 'edit-note') await commitDraft();
  else if (lh === 'edit-date' && target.value && id) await setTaskDate(id, target.value);
  else if (lh === 'sub-toggle' && id) await toggleSubtask(id, target.dataset.sub);
  else if (lh === 'pick-date') {
    liteUi.pick = target.value || null;
    syncAdd();
  }
}

function onKeydown(event) {
  const lh = event.target.dataset?.lh;
  if (event.key === 'Escape' && !event.isComposing && liteUi.expandedId && event.target.closest('.lh-row.is-open')) {
    event.preventDefault();
    void trackUpdateActivity(collapse)();
    return;
  }
  // An IME Enter only picks characters; it must not submit.
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  if (lh === 'add-input') {
    event.preventDefault();
    void trackUpdateActivity(addTask)();
  } else if (lh === 'sub-add') {
    event.preventDefault();
    void trackUpdateActivity(addSubtask)(event.target);
  } else if (lh === 'edit-title') {
    event.preventDefault();
    void trackUpdateActivity(collapse)();
  }
}

function bindLiteHome(section) {
  if (liteUi.bound) return;
  liteUi.bound = true;
  section.addEventListener('click', trackUpdateActivity(onClick));
  section.addEventListener('input', onInput);
  section.addEventListener('change', trackUpdateActivity(onChange));
  section.addEventListener('keydown', onKeydown);
  section.addEventListener('toggle', (event) => {
    if (event.target.dataset?.lh === 'done') liteUi.doneOpen = event.target.open;
  }, true);
  section.addEventListener('error', (event) => {
    if (event.target.classList?.contains('lh-art')) event.target.hidden = true;
  }, true);
  const dock = section.querySelector('[data-lh="dock"]');
  if (dock && typeof ResizeObserver === 'function') {
    new ResizeObserver(() => section.style.setProperty('--lh-dock-h', `${dock.offsetHeight}px`)).observe(dock);
  }
  // The header mailbox badge is hidden on the lite home; follow its updates to keep the notice line current.
  const mailButton = document.getElementById('btn-global-mailbox');
  if (mailButton && typeof MutationObserver === 'function') {
    new MutationObserver(() => void refreshMailCount()).observe(mailButton, { attributes: true, attributeFilter: ['aria-label'] });
  }
  void refreshMailCount();
}
