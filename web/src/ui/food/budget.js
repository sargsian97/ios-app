/* Цель дня по еде: из программы (этап 5), иначе — расход «по журналу» (domain/calc/journal_burn.js) по настройкам expenditureSettings.
   Расчёт по журналу собирает данные новой модели (шаги, тренировки, кардио, вес) и кэшируется, пока данные не изменились. */
import { KCAL_PER_G, JOURNAL_DEFAULTS, journalBurn, journalWeightOn, strengthForDay, journalWeek, microGoals, ageOn, addDays } from '../../domain/calc/index.js';
import { weekdayOf } from '../../domain/calc/dates.js';
import { daysByDate, strengthByDate } from '../../data/journal.js';
import { dayTotals } from '../../domain/nutrition.js';
import { isFoodDay } from '../../domain/expenditure.js';
import { burnFor } from './burn.js';
import { todayYmd } from '../core.js';

const COLS = ['expenditureSettings', 'profile', 'scaleEntries', 'workoutLogs', 'stepsEntries', 'foodEntries', 'dayTargets', 'microGoals'];
let cache = { key: null, days: null, workouts: null, burn: new Map(), budget: new Map() };

function ensure(store, today) {
  const key = COLS.map((c) => store.version(c)).join('|') + '|' + today;
  if (cache.key !== key) cache = { key, days: null, workouts: null, burn: new Map(), budget: new Map() };
  return cache;
}

/* Расход «по журналу» на дату (с protein/fat/fiber из настроек); считается лениво и кэшируется */
export function journalBurnFor({ store, repos }, date, today = todayYmd()) {
  const c = ensure(store, today);
  if (c.burn.has(date)) return c.burn.get(date);
  if (!c.days) { c.days = daysByDate(store, today); c.workouts = strengthByDate(store); }
  const settings = repos.expenditureSettings.get();
  const profile = repos.profile.get();
  const weightKg = journalWeightOn(repos.scaleEntry.list(), date);
  const day = c.days[date] || { date, lifted: false };
  const strength = day.lifted ? strengthForDay(c.workouts[date], { weightKg, age: profile.birthDate ? ageOn(profile.birthDate, date) : null, sex: profile.sex || 'male', base: settings.baseKcal }) : null;
  const b = journalBurn({ settings, day, strength, weightKg, heightCm: profile.heightCm });
  c.burn.set(date, b);
  return b;
}

/* Нормы нутриентов: сохранённые (в том числе поправленные руками), остальные — по профилю на лету; без профиля — только сохранённые */
export function microTargets({ repos }, date, kcal = null) {
  const out = {};
  const p = repos.profile.get();
  if (p.sex && p.birthDate) { try { Object.assign(out, microGoals({ sex: p.sex, ageYears: ageOn(p.birthDate, date), kcal })); } catch (e) { /* возраст вне таблиц — без норм */ } }
  repos.microGoal.list().forEach((g) => { out[g.id] = g; });
  return out;
}

/* Цель по клетчатке — одна для дневника, «Сегодня» и нутриентов: своя → из настроек журнала → норма по профилю → по умолчанию */
export function fiberTarget(app, date) {
  const own = app.repos.microGoal.get('fiber');
  if (own && own.auto === false && own.target > 0) return own.target;
  const set = app.repos.expenditureSettings.get().fiberG;
  if (set > 0) return set;
  const g = microTargets(app, date).fiber;
  return g && g.target > 0 ? g.target : JOURNAL_DEFAULTS.fiber;
}

/* В запасном расчёте задано хоть одно своё число (пустые поля — значения по умолчанию) */
function hasOwnSettings(repos) {
  const s = repos.expenditureSettings.get();
  return ['baseKcal', 'trainKcal', 'gymSteps', 'kcalPer1000Steps', 'corrPct', 'offsetKcal', 'proteinG', 'fatG', 'fiberG', 'stepLenM'].some((k) => s[k] != null);
}

/* Цель дня: { source: 'program' | 'journal' | 'none', kcal, protein, fat, carbs, fiber, journal? } */
export function dayBudget(app, date) {
  const { store, repos } = app;
  const c = ensure(store, todayYmd());
  if (c.budget.has(date)) return c.budget.get(date);
  let out;
  const dt = repos.dayTarget.on(date, weekdayOf(date));
  const fiber = fiberTarget(app, date);
  if (!(dt && dt.kcal) && !repos.foodEntry.list().length && !hasOwnSettings(repos)) {
    /* ни программы, ни еды, ни своих настроек: цель была бы числом из головы */
    out = { source: 'none', kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };
  } else if (dt && dt.kcal) {
    out = { source: 'program', kcal: dt.kcal, protein: dt.protein, fat: dt.fat, carbs: dt.carbs, fiber };
  } else {
    const b = journalBurnFor(app, date);
    const carbs = Math.max(0, (b.goal - b.protein * KCAL_PER_G.protein - b.fat * KCAL_PER_G.fat) / KCAL_PER_G.carbs);
    out = { source: 'journal', kcal: b.goal, protein: b.protein, fat: b.fat, carbs, fiber, journal: b };
  }
  c.budget.set(date, out);
  return out;
}

/* Средние за 7 завершённых дней (съедено, расход, средний вес за эту и прошлую неделю): сегодняшний день ещё идёт
   и в средние не входит — после завтрака они бы проваливались. Неполные дни тоже не считаются. */
export function weekStats(app, date, today = todayYmd()) {
  const { repos } = app;
  const end = date >= today ? addDays(today, -1) : date;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(end, -i);
    const entries = repos.foodEntry.byDate(d), day = repos.dayEntry.get(d);
    return { date: d, eaten: isFoodDay(entries, day) && !(day && day.partial) ? dayTotals(entries, day).kcal || 0 : null, burned: burnFor(app, d, today).kcal };
  });
  return Object.assign({ from: addDays(end, -6), to: end }, journalWeek({ end, days, weights: repos.scaleEntry.list(), addDays }));
}
