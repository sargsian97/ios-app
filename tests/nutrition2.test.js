import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourlyGoTos, historyMatches, explodeRecipeEntry, kcalFromMacros, recipeTotals } from '../web/src/domain/nutrition.js';
import { matchDocs } from '../web/src/services/foodsearch/index.js';
import { addDays } from '../web/src/domain/calc/index.js';

const e = (id, date, time, name, ref = null) => ({ id, date, time, name, ref: ref || { kind: 'quick', id: null }, nutrients: { kcal: 100 } });

test('калории: алкоголь 7 ккал/г', () => {
  assert.equal(kcalFromMacros({ protein: 10, fat: 10, carbs: 10, alcohol: 14 }), 40 + 90 + 40 + 98);
});

test('«обычно в это время»: частые записи в окне ± 90 минут', () => {
  const list = [
    e('1', '2026-10-10', '08:10', 'Овсянка', { kind: 'food', id: 'oat' }), e('2', '2026-10-12', '07:50', 'Овсянка', { kind: 'food', id: 'oat' }),
    e('3', '2026-10-13', '08:30', 'Кофе'), e('4', '2026-10-14', '08:00', 'кофе'),
    e('5', '2026-10-11', '13:00', 'Суп'), e('6', '2026-10-12', '13:10', 'Суп'),
    e('7', '2026-10-01', '08:00', 'Йогурт')
  ];
  const r = hourlyGoTos(list, { time: '08:15', today: '2026-10-16', addDays });
  assert.deepEqual(r.map((x) => x.name.toLowerCase()), ['кофе', 'овсянка']);
  assert.deepEqual(hourlyGoTos(list, { time: '13:05', today: '2026-10-16', addDays }).map((x) => x.name), ['Суп']);
  assert.deepEqual(hourlyGoTos(list, { time: '23:30', today: '2026-10-16', addDays }), []);
  assert.deepEqual(hourlyGoTos(list, { time: 'xx', today: '2026-10-16', addDays }), []);
});

test('поиск по истории: начала слов, ё = е, без повторов', () => {
  const list = [e('1', '2026-10-10', '08:00', 'Творог 5 %'), e('2', '2026-10-11', '08:00', 'Творог 5 %'), e('3', '2026-10-12', '09:00', 'Мёд')];
  const opts = { match: (docs, q) => matchDocs(docs, q, { limit: 1000, fuzzy: false }) };
  assert.equal(historyMatches(list, 'твор', opts).length, 1);
  assert.deepEqual(historyMatches(list, 'мед', opts).map((x) => x.name), ['Мёд']);
  assert.deepEqual(historyMatches(list, '', opts), []);
  /* формы слова и порядок: последние выше */
  assert.deepEqual(historyMatches(list, 'творога', opts).map((x) => x.id), ['2']);
});

test('разложить рецепт на продукты в той же доле', () => {
  const foods = { rice: { id: 'rice', name: 'Рис', base: { amount: 100, unit: 'g' }, nutrients: { kcal: 350, carbs: 78 } }, oil: { id: 'oil', name: 'Масло', base: { amount: 100, unit: 'g' }, nutrients: { kcal: 900, fat: 100 } } };
  const rec = { id: 'r', name: 'Плов', servings: 2, ingredients: [{ ref: { kind: 'food', id: 'rice' }, amount: 200 }, { ref: { kind: 'food', id: 'oil' }, amount: 20 }] };
  const resolve = (k, id) => (k === 'recipe' ? (id === 'r' ? rec : null) : foods[id]);
  const tot = recipeTotals(rec, resolve);
  const half = { ref: { kind: 'recipe', id: 'r' }, nutrients: { kcal: tot.nutrients.kcal / 2 } };
  const parts = explodeRecipeEntry(half, resolve);
  assert.deepEqual(parts.map((p) => [p.name, p.amount]), [['Рис', 100], ['Масло', 10]]);
  assert.equal(Math.round(parts.reduce((a, p) => a + p.nutrients.kcal, 0)), Math.round(tot.nutrients.kcal / 2));
  assert.deepEqual(explodeRecipeEntry({ ref: { kind: 'food', id: 'rice' } }, resolve), []);
});

test('отчёт по нутриентам: среднее в день, статусы, топ-3 источника, полнота', async () => {
  const { nutrientReport, completenessScore } = await import('../web/src/domain/nutrition.js');
  const es = [
    { date: 'a', name: 'Творог', ref: { kind: 'food', id: 't' }, nutrients: { calcium: 600, iron: 1 } },
    { date: 'a', name: 'Молоко', ref: { kind: 'food', id: 'm' }, nutrients: { calcium: 300 } },
    { date: 'b', name: 'Творог', ref: { kind: 'food', id: 't' }, nutrients: { calcium: 600, iron: 1 } },
    { date: 'b', name: 'Шпинат', ref: { kind: 'food', id: 's' }, nutrients: { iron: 3, sodium: 6000 } }
  ];
  const goals = { calcium: { min: 800, target: 1000, max: 2500 }, iron: { min: 7, target: 8, max: 45 }, sodium: { target: 1500, max: 2300 } };
  const r = nutrientReport(es, goals, ['calcium', 'iron', 'sodium', 'vitamin_c']);
  const by = Object.fromEntries(r.rows.map((x) => [x.key, x]));
  assert.equal(r.days, 2);
  assert.equal(by.calcium.value, 750);
  assert.equal(by.calcium.status, 'low');
  assert.deepEqual(by.calcium.top.map((x) => x.name), ['Творог', 'Молоко']);
  assert.equal(Math.round(by.calcium.top[0].share * 100), 80);
  assert.equal(by.sodium.status, 'high');
  assert.equal(by.vitamin_c.status, 'none');
  assert.equal(completenessScore(r), Math.round(((750 / 1000) + (2.5 / 8) + 1) / 3 * 100));
  assert.equal(completenessScore({ rows: [] }), null);
});

test('«Быстро»: нутриенты своего продукта из формы', async () => {
  const { quickFoodNutrients } = await import('../web/src/domain/nutrition.js');
  /* как заполнил ИИ: белок по источникам остаётся */
  assert.deepEqual(quickFoodNutrients({ kcal: 110, protein: 4, fat: 1, carbs: 21, fiber: 2 }, { protein_animal: 0, protein_plant: 4 }),
    { kcal: 110, protein: 4, fat: 1, carbs: 21, fiber: 2, protein_animal: 0, protein_plant: 4 });
  /* белок поправили руками: доля животного и растительного та же */
  const n = quickFoodNutrients({ kcal: 200, protein: 20 }, { protein_animal: 3, protein_plant: 1 });
  assert.equal(n.protein_animal, 15);
  assert.equal(n.protein_plant, 5);
  /* без калорий — из БЖУ */
  assert.equal(quickFoodNutrients({ kcal: null, protein: 10, fat: 10, carbs: 10 }).kcal, 170);
  /* нулевые калории — можно (вода, чай) */
  assert.deepEqual(quickFoodNutrients({ kcal: 0, protein: 0, fat: 0, carbs: 0 }), { kcal: 0, protein: 0, fat: 0, carbs: 0 });
  /* пусто или только нули без калорий — нечего сохранять */
  assert.equal(quickFoodNutrients({}), null);
  assert.equal(quickFoodNutrients(null), null);
  assert.equal(quickFoodNutrients({ kcal: null, protein: 0, fat: 0 }), null);
  /* отрицательные и нечисловые значения отбрасываются */
  assert.deepEqual(quickFoodNutrients({ kcal: 50, protein: -3, fat: NaN, carbs: '7' }), { kcal: 50 });
  /* без белка или без доли ИИ — разбивки нет */
  assert.equal(quickFoodNutrients({ kcal: 50, protein: 0 }, { protein_animal: 1, protein_plant: 1 }).protein_animal, undefined);
  assert.equal(quickFoodNutrients({ kcal: 50, protein: 5 }, { protein_animal: 0, protein_plant: 0 }).protein_animal, undefined);
  assert.equal(quickFoodNutrients({ kcal: 50, protein: 5 }, null).protein_plant, undefined);
});
