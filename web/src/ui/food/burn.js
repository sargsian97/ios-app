/* Расход за день — одно число для всех экранов. С программой питания это оценка по весу и еде (calc/tdee),
   без неё — расчёт «по журналу» (база + шаги + тренировки), от которого тогда считается и цель дня. */
import { todayYmd } from '../core.js';
import { computeExpenditure } from './expenditure.js';
import { journalBurnFor, dayBudget } from './budget.js';

/* { kcal, source: 'data' | 'journal' | 'none', journal } — journal (разбивка) только у расчёта по журналу */
export function burnFor(app, date, today = todayYmd()) {
  if (app.repos.macroProgram.active()) {
    const ex = computeExpenditure(app, today);
    const row = ex && (date === today ? ex.current : ex.byDate.get(date));
    if (row) return { kcal: Math.round(row.tdee), source: 'data', journal: null };
  }
  if (dayBudget(app, date).source === 'none') return { kcal: 0, source: 'none', journal: null };
  const b = journalBurnFor(app, date, today);
  return { kcal: b.burned, source: 'journal', journal: b };
}
