/**
 * Pure logic for the lite home: quick-add parsing, today list composition, content split/join and
 * status texts. No DOM, no storage, no writes. Reuses the existing date and section helpers.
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
