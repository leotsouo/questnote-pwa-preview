/**
 * Pure logic for the lite home: quick-add parsing, today list composition, content split/join,
 * status texts, the partner page's row words, notice and nav selection, the collection search and the summon page's
 * pity line, buttons and pool list. No DOM, no storage, no writes. Reuses the existing date and section helpers.
 */
import { isDemonFinalTask } from './demonFinalTaskCore.js';
import { isCompletedToday as isHabitCompletedToday } from './habitService.js';
import { shiftDate } from './reminderRules.js';
import { getTodayViewSections } from './taskFilterService.js';
import { getTodayDailyHabits } from './todayHabitsView.js';

export const UNDO_COMPLETE_TEXT = '已改回未完成，領到的星塵會留著。';
export const UNDO_HABIT_TEXT = '已取消今天的完成，領到的獎勵會留著。';

const PREFIX = /^(明天|今天)(?:\s|[,，])*/;

/**
 * @param {string} text raw input
 * @param {string} today 'YYYY-MM-DD'
 * @returns {null | { content: string, date: string, when: 'today'|'tomorrow', strippedPrefix: boolean, original: string }}
 */
export function parseQuickAdd(text, today) {
  const original = String(text ?? '').trim();
  if (!original) return null;
  const match = original.match(PREFIX);
  const rest = match ? original.slice(match[0].length).trim() : '';
  // A bare 「明天」 stays as the task text for today instead of becoming an empty task.
  if (!rest) return { content: original, date: today, when: 'today', strippedPrefix: false, original };
  const tomorrow = match[1] === '明天';
  return { content: rest, date: tomorrow ? shiftDate(today, 1) : today,
    when: tomorrow ? 'tomorrow' : 'today', strippedPrefix: true, original };
}

function taskItem(task, today, done) {
  const demon = isDemonFinalTask(task);
  const overdue = !done && !task.completed && Boolean(task.dueDate) && task.dueDate < today;
  return {
    kind: 'task', id: task.id, title: task.title, overdue, done,
    mark: overdue ? '逾期' : (task.plannedTime || ''),
    canUndoComplete: !task.isTutorial && !demon, canDelete: !demon, canEdit: true, source: task,
  };
}

function habitItem(habit, done) {
  return { kind: 'habit', id: habit.id, title: habit.name, mark: '習慣', overdue: false, done,
    canUndoComplete: true, canDelete: false, canEdit: false, source: habit };
}

/** Same batch of data as the old today tab, flattened: overdue, planned, due today, starts today, then habits. */
export function buildLiteTodayList({ tasks = [], habits = [], today }) {
  const sections = getTodayViewSections(tasks, today);
  const started = tasks.filter((task) => !task.completed && task.startDate === today
    && task.plannedDate !== today && task.dueDate !== today);
  const seen = new Set();
  const pending = [];
  for (const task of [...sections.overdue, ...sections.plannedIncomplete, ...sections.dueToday, ...started]) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    pending.push(taskItem(task, today, false));
  }
  const daily = getTodayDailyHabits(habits, today);
  for (const habit of daily) if (!isHabitCompletedToday(habit, today)) pending.push(habitItem(habit, false));
  const done = [...sections.plannedCompletedToday, ...sections.completedToday].map((task) => taskItem(task, today, true));
  for (const habit of daily) if (isHabitCompletedToday(habit, today)) done.push(habitItem(habit, true));
  return { pending, done };
}

/** First line is the title; everything after it (trimmed) is the note. */
export function splitContent(content) {
  const text = String(content ?? '');
  const index = text.indexOf('\n');
  if (index < 0) return { title: text.trim(), note: '' };
  return { title: text.slice(0, index).trim(), note: text.slice(index + 1).trim() };
}

export function joinContent(title, note) {
  const head = String(title ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const body = String(note ?? '').trim();
  return body ? `${head}\n${body}` : head;
}

/** Built only from the real toggleTaskComplete result ({ reward: { amount, energy } | null }). */
export function completionStatusText(result, encounterGain = 0) {
  const parts = [];
  if (result?.reward?.amount > 0) parts.push(`+${result.reward.amount} 星塵`);
  if (result?.reward?.energy > 0) parts.push(`+${result.reward.energy} 能量`);
  if (encounterGain > 0) parts.push(`+${encounterGain} 相遇碎片`);
  return parts.length ? `完成了。${parts.join('、')}` : '完成了。';
}

/** Built only from the real completeHabitToday result, the same facts as the old habit toast. */
export function habitStatusText(result, encounterGain = 0) {
  const parts = [];
  if (encounterGain > 0) parts.push(`+${encounterGain} 相遇碎片`);
  if (result?.stardustGiven > 0) parts.push(`+${result.stardustGiven} 星塵`);
  if (result?.energyGiven > 0) parts.push(`+${result.energyGiven} 能量`);
  if (result?.bondGiven > 0) parts.push('+1 親密度');
  const base = parts.length ? `習慣完成了。${parts.join('、')}` : '習慣完成了。';
  return result?.stardustCapped ? `${base}今天的習慣星塵已達上限。` : base;
}

export const CALM_LINE = '慢慢來，一件一件就好。';

/** The strip's line: the companion's own idle/normal lines, one per day (stable across re-renders); never a system hint. */
export function pickCompanionLine(companion, today) {
  const pool = [companion?.dialogues?.idle, companion?.dialogues?.normal]
    .map((lines) => (Array.isArray(lines) ? lines.filter((line) => typeof line === 'string' && line.trim()) : []))
    .find((lines) => lines.length);
  if (!pool) return CALM_LINE;
  let hash = 0;
  for (const char of String(today)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return pool[hash % pool.length].trim();
}

const WEEKDAYS =['日', '一', '二', '三', '四', '五', '六'];

function localParts(dateString) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  return { month, day, weekday: new Date(year, month - 1, day).getDay() };
}

/** '2026-11-28' -> '11月28日 週六' (local date, no UTC conversion). */
export function formatLiteDate(dateString) {
  const { month, day, weekday } = localParts(dateString);
  return `${month}月${day}日 週${WEEKDAYS[weekday]}`;
}

/** '2026-12-03' -> '12月3日' */
export function formatShortDate(dateString) {
  const { month, day } = localParts(dateString);
  return `${month}月${day}日`;
}

/* ---------- Partner page (spec: docs/lite-partner-spec.md) ---------- */

const isCount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** 'away' | 'returned' | 'idle' from the unclaimed expedition record (null = none); '' when unknown. */
export function expeditionPhase(expedition, now = Date.now()) {
  if (expedition === undefined) return '';
  if (!expedition || expedition.claimed) return 'idle';
  const ends = new Date(expedition.endsAt).getTime();
  if (!Number.isFinite(ends)) return '';
  return now >= ends ? 'returned' : 'away';
}

/**
 * One real word per row; a fact that could not be read leaves its word empty.
 * @param {{ gacha?: { stardust: number, singleCost: number } | null, collection?: { owned: number, total: number } | null,
 *   expedition?: object | null, workshop?: { canCraft: boolean } | null, achievements?: { claimable: number } | null, now?: number }} facts
 */
export function partnerRowWords({ gacha, collection, expedition, workshop, achievements, now = Date.now() } = {}) {
  const phase = expeditionPhase(expedition, now);
  return {
    gacha: isCount(gacha?.stardust) && isCount(gacha?.singleCost) && gacha.singleCost > 0
      ? (gacha.stardust >= gacha.singleCost ? '可以召喚' : '星塵還不夠') : '',
    collection: isCount(collection?.owned) && isCount(collection?.total) && collection.total > 0
      ? `${collection.owned} / ${collection.total}` : '',
    expedition: { away: '探險中', returned: '有人回來了', idle: '隊伍待命' }[phase] || '',
    workshop: typeof workshop?.canCraft === 'boolean' ? (workshop.canCraft ? '可以製作' : '材料還不夠') : '',
    achievements: isCount(achievements?.claimable) ? (achievements.claimable > 0 ? '有可以領取的' : '慢慢來') : '',
  };
}

/** At most one line, only when something can be done now. Today only: a returned expedition. It only navigates. */
export function partnerNotice({ expedition, now = Date.now() } = {}) {
  return expeditionPhase(expedition, now) === 'returned'
    ? { text: '探險隊回來了', action: '去看看', goto: 'expedition' } : null;
}

/** Which of the two bottom entries is selected: 今天 only on the lite home itself, 夥伴 everywhere else. */
export function liteNavTarget(viewName, dailyPeek = false) {
  return viewName === 'tasks' && !dailyPeek ? 'tasks' : 'partner';
}

/* ---------- Collection page (spec: docs/lite-collection-spec.md) ---------- */

const RARITIES = ['n', 'r', 'sr', 'ssr', 'ur'];

/** Same key the old collection filters by series with. */
export function petSeriesKey(pet) {
  return (typeof pet?.seriesId === 'string' && pet.seriesId.trim()) ? pet.seriesId.trim() : 'legacy';
}

/**
 * The one search box: a whole-string rarity filters by rarity, anything else is a substring of the name or the series name.
 * A pet that is not met yet never matches by name (its name stays hidden), only by rarity or series.
 */
export function matchesCollectionQuery(pet, query, seriesName = '') {
  const text = String(query ?? '').trim().toLowerCase();
  if (!text) return true;
  if (RARITIES.includes(text)) return String(pet?.rarity ?? '').toLowerCase() === text;
  const fields = [seriesName];
  if (pet?.owned) fields.push(pet.displayName, pet.name, pet.originalName, pet.nickname);
  return fields.some((field) => typeof field === 'string' && field.toLowerCase().includes(text));
}

/** Keeps the collection's own order. `unmetTotal` ignores the query: it is the number the last row announces. */
export function groupCollection(pets, query = '', seriesNames = {}) {
  const list = Array.isArray(pets) ? pets : [];
  const matches = (pet) => matchesCollectionQuery(pet, query, seriesNames[petSeriesKey(pet)] || '');
  const metTotal = list.filter((pet) => pet?.owned).length;
  return {
    met: list.filter((pet) => pet?.owned && matches(pet)),
    unmet: list.filter((pet) => pet && !pet.owned && matches(pet)),
    metTotal, unmetTotal: list.length - metTotal, total: list.length,
  };
}

/** The milestone row: null without data; `word` only when something can be claimed. */
export function collectionMilestoneLine(summary) {
  if (!isCount(summary?.total) || summary.total <= 0 || !isCount(summary?.metCount)) return null;
  const claimable = isCount(summary.claimableCount) && summary.claimableCount > 0;
  return { text: `里程碑 ${summary.metCount} / ${summary.total}`, word: claimable ? '有可以領取的' : '', claimable };
}

/* ---------- Summon page (spec: docs/lite-summon-spec.md) ---------- */

/**
 * 「再 N 次必得 SSR · 再 M 次必得 UR」 from the pool's pity limits and the current counters; a missing limit drops its part.
 * The draw made when a counter sits at limit - 1 is the guaranteed one, so at least one draw is always left.
 */
export function summonPityLine(pity, counters) {
  const part = (limit, count, label) => (isCount(limit) && limit > 0
    ? `再 ${Math.max(1, limit - (isCount(count) ? count : 0))} 次必得 ${label}` : '');
  return [part(pity?.ssr, counters?.ssrPity, 'SSR'), part(pity?.ur, counters?.urPity, 'UR')].filter(Boolean).join(' · ');
}

/** The two summon buttons' text and whether the wallet allows them; the old lock is applied on top by the view. */
export function summonButtons({ stardust, singleCost, tenCost } = {}) {
  const have = isCount(stardust) ? stardust : 0;
  const one = (label, shortLabel, cost) => {
    if (!isCount(cost) || cost <= 0) return { text: label, enabled: false };
    return have >= cost ? { text: `${label} · ${cost} 星塵`, enabled: true } : { text: `${shortLabel} ${cost - have} 星塵`, enabled: false };
  };
  return { single: one('召喚一次', '還差', singleCost), ten: one('召喚十次', '十次還差', tenCost) };
}

/** The pool list: the same pools as the old switcher, with the encounter page's own words for them. */
export function summonPoolRows(pools, selectedId, featuredId = null) {
  return (Array.isArray(pools) ? pools : []).filter((pool) => pool?.active === true && typeof pool.id === 'string')
    .map((pool) => ({ id: pool.id, name: String(pool.name || pool.id), word: pool.id === featuredId ? '最新登場' : '持續開放', current: pool.id === selectedId }));
}

/* ---------- Expedition page (spec: docs/lite-rest-spec.md A) ---------- */

/** 「還要 12 分鐘」; a part minute counts as a whole one, so it never reads zero before the team is back. */
export function expeditionRemainingText(ms) {
  const minutes = Math.max(1, Math.ceil((Number.isFinite(ms) ? ms : 0) / 60000));
  if (minutes < 60) return `還要 ${minutes} 分鐘`;
  const rest = minutes % 60;
  return `還要 ${Math.floor(minutes / 60)} 小時${rest ? ` ${rest} 分` : ''}`;
}

/** The line under the energy: away shows the time left, back offers 領取. */
export function expeditionTeamLine({ areaName = '', remainingMs = 0, complete = false } = {}) {
  const name = String(areaName || '隊伍');
  return complete ? { text: `${name}回來了`, claim: true } : { text: `${name} · ${expeditionRemainingText(remainingMs)}`, claim: false };
}

/** The area row's word, in the old card's order: locked, then a team away, then short of energy. `ready` gets the accent. */
export function expeditionAreaWord({ locked = false, hasActive = false, activeHere = false, lowEnergy = false } = {}) {
  if (locked) return { word: '未解鎖', ready: false };
  if (activeHere) return { word: '探險中', ready: false };
  if (hasActive) return { word: '隊伍在外', ready: false };
  if (lowEnergy) return { word: '能量不足', ready: false };
  return { word: '可派遣', ready: true };
}

/* ---------- Workshop and achievements (spec: docs/lite-rest-spec.md C) ---------- */

/** 「材料：月光露 2/3 · 星砂 5/5」 from the old crafting preview's materials; empty without a recipe. */
export function workshopMaterialsText(materials) {
  const parts = (Array.isArray(materials) ? materials : []).map((m) => `${m.name} ${m.have}/${m.need}`);
  return parts.length ? `材料：${parts.join(' · ')}` : '';
}

/** Craft rows from { id, name, preview } (the old getCraftingPreview): craftable first, each group in catalog order. */
export function workshopCraftRows(entries) {
  const rows = (Array.isArray(entries) ? entries : []).map(({ id, name, preview }) => ({
    id, name: String(name || id), text: workshopMaterialsText(preview?.materials), canCraft: preview?.canCraft === true,
  }));
  return [...rows.filter((row) => row.canCraft), ...rows.filter((row) => !row.canCraft)];
}

/** The lite toggle's values, which are the old filter values with the same meaning. */
export const LITE_ACHIEVEMENT_FILTERS = ['all', 'claimable', 'done'];
const ACHIEVEMENT_FILTER_STATUS = { claimable: 'claimable', done: 'claimed' };

/** Achievement rows under the old filter's meaning: claimable first, then 「3 / 10」 or 「已完成」. */
export function achievementRows(items, filter = 'all') {
  const want = ACHIEVEMENT_FILTER_STATUS[filter] || null;
  const rows = (Array.isArray(items) ? items : []).filter((item) => item?.achievement && (!want || item.status === want))
    .map(({ achievement, progress, target, status }) => {
      const goal = isCount(target) ? target : 0;
      return {
        id: achievement.id, name: String(achievement.name || achievement.id), claimable: status === 'claimable',
        text: status === 'claimed' ? '已完成' : `${Math.min(isCount(progress) ? progress : 0, goal)} / ${goal}`,
      };
    });
  return [...rows.filter((row) => row.claimable), ...rows.filter((row) => !row.claimable)];
}

const LITE_VIEW_ROOTS = {
  tasks: '#lite-home', partner: '#view-partner', collection: '#lite-collection .lc-body', gacha: '#lite-gacha',
  expedition: '#lite-expedition', workshop: '#lite-workshop', achievements: '#lite-achievements',
};

/**
 * Lite-page selectors to frame when a lesson's old selector points at something the lite page hides, best first.
 * Always ends with the screen's lite container. The old 材料 tab has no lite page, so it frames the whole workshop.
 * @param {string} oldSelector the lesson's selector for the old page
 * @param {string} view the screen name (the part after `view-`)
 * @returns {string[]}
 */
export function liteTargetSelectors(oldSelector, view) {
  const craft = String(oldSelector ?? '').match(/\[data-action="craft-item"\]\[data-item-id="([^"]+)"\]/);
  const own = craft ? [`#lite-workshop [data-lw-craft="${craft[1]}"]`] : [];
  return LITE_VIEW_ROOTS[view] ? [...own, LITE_VIEW_ROOTS[view]] : own;
}
