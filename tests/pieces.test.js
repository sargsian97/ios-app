/* Поштучный учёт: продукт, у которого известны калории за штуку, а вес — нет */
import test from 'node:test';
import assert from 'node:assert/strict';
import { baseUnit, usableServings, servingAmount, servingUnit, isCounted, defaultPortion, foodFromBasis, foodNutrients, recipeTotals, recipePortion, recipePer100, lastPortionOf, explodeRecipeEntry } from '../web/src/domain/nutrition.js';
import { Food, FoodEntry } from '../web/src/data/models/nutrition.js';

const bun = { id: 'bun', name: 'Булочка', source: 'user', ...foodFromBasis({ basis: 'piece', nutrients: { kcal: 280, protein: 7, fat: 9, carbs: 42, fiber: 2 } }) };
const egg = { id: 'egg', name: 'Яйцо', source: 'basic', base: { amount: 100, unit: 'g' }, nutrients: { kcal: 143, protein: 12.6 }, servings: [{ id: 'p1', label: '1 шт', amount: 55, unit: 'piece' }] };

test('штука без веса: калории на штуку, количество — штуки', () => {
  assert.equal(baseUnit(bun), 'piece');
  assert.deepEqual(bun.base, { amount: 1, unit: 'piece' });
  assert.equal(foodNutrients(bun, 2).kcal, 560);
  assert.equal(foodNutrients(bun, 0.5).fiber, 1);
  assert.deepEqual(defaultPortion(bun), { servingId: '', quantity: null, amount: 1 });
  assert.deepEqual(usableServings(bun), []);
});

test('штука с известным весом: обычный продукт на 100 г с порцией «шт»', () => {
  const f = { source: 'user', ...foodFromBasis({ basis: 'piece', nutrients: { kcal: 210, protein: 20 }, pieceGrams: 60 }) };
  assert.equal(baseUnit(f), 'g');
  assert.equal(f.nutrients.kcal, 350);
  assert.equal(Math.round(foodNutrients(f, servingAmount(f, 'piece', 2)).kcal), 420);
  assert.deepEqual(defaultPortion(f), { servingId: 'piece', quantity: 1, amount: 60 });
});

test('на 100 г с весом штуки: значения не пересчитываются, порция добавляется', () => {
  const f = foodFromBasis({ basis: 'g', nutrients: { kcal: 89 }, pieceGrams: 120 });
  assert.equal(f.nutrients.kcal, 89);
  assert.deepEqual(f.servings, [{ id: 'piece', label: '1 шт', amount: 120, unit: 'piece' }]);
  assert.equal(foodFromBasis({ basis: 'ml', nutrients: { kcal: 40 } }).base.unit, 'ml');
  assert.deepEqual(foodFromBasis({ basis: 'g', nutrients: { kcal: 40 }, pieceGrams: 0 }).servings, []);
});

test('порция по умолчанию: яйцо — штукой, молоко — граммами первой порции', () => {
  assert.deepEqual(defaultPortion(egg), { servingId: 'p1', quantity: 1, amount: 55 });
  assert.deepEqual(defaultPortion({ source: 'basic', base: { amount: 100, unit: 'ml' }, servings: [{ id: 'p1', label: 'стакан', amount: 250 }] }), { servingId: '', quantity: null, amount: 250 });
  /* порция без веса не предлагается */
  assert.deepEqual(defaultPortion({ source: 'user', base: { amount: 100, unit: 'g' }, servings: [{ id: 'x', label: '1 шт', amount: null }] }), { servingId: '', quantity: null, amount: 100 });
});

test('названия порций', () => {
  assert.equal(servingUnit('1 шт'), 'шт');
  assert.equal(servingUnit('ломтик'), 'ломтик');
  assert.ok(isCounted({ label: '1 яйцо' }) && isCounted({ label: 'Ломтик' }));
  assert.ok(!isCounted({ label: 'стакан' }) && !isCounted({ label: 'ст. ложка' }) && !isCounted(null));
});

test('прошлая порция штучного продукта возвращается штуками', () => {
  const e = { date: '2026-12-20', time: '10:00', ref: { kind: 'food', id: 'bun' }, name: 'Булочка', amount: 3, unit: 'piece', nutrients: foodNutrients(bun, 3) };
  const p = lastPortionOf([e], { ref: e.ref });
  assert.equal(p.amount, 3); assert.equal(p.unit, 'piece');
});

test('рецепт со штучным ингредиентом: порции считаются, «на 100 г» — только с весом готового', () => {
  const r = { id: 'r', name: 'Бургер', servings: 2, ingredients: [{ ref: { kind: 'food', id: 'bun' }, name: 'Булочка', amount: 2 }, { ref: { kind: 'food', id: 'egg' }, name: 'Яйцо', amount: 110 }] };
  const resolve = (k, id) => ({ bun, egg }[id]);
  const t = recipeTotals(r, resolve);
  assert.equal(t.rawWeight, 110); assert.equal(t.weight, 0); assert.equal(t.unweighed, true);
  assert.equal(Math.round(recipePortion(r, t, { servings: 1 }).kcal), Math.round((560 + 157.3) / 2));
  assert.deepEqual(recipePer100(t), {});
  assert.ok(recipePer100(recipeTotals({ ...r, cookedWeight: 300 }, resolve)).kcal > 0);
  const parts = explodeRecipeEntry({ ref: { kind: 'recipe', id: 'r' }, nutrients: recipePortion(r, t, { servings: 1 }) }, (k, id) => (k === 'recipe' ? r : resolve(k, id)));
  assert.deepEqual(parts.map((x) => [x.amount, x.unit]), [[1, 'piece'], [55, 'g']]);
});

test('модели: штуки проходят проверку, старые записи читаются как были', () => {
  assert.deepEqual(Food.validate(Food.normalize({ id: 'a', ...bun })), []);
  const old = FoodEntry.normalize({ id: 'e', date: '2026-10-01', time: '09:00', ref: { kind: 'food', id: 'egg' }, name: 'Яйцо', amount: 110, unit: 'g', nutrients: { kcal: 157 } });
  assert.deepEqual(FoodEntry.validate(old), []);
  assert.equal(old.unit, 'g'); assert.equal(old.amount, 110); assert.equal(old.servingLabel, '');
  assert.equal(FoodEntry.normalize({ id: 'e', date: '2026-10-01', time: '09:00', amount: 2, unit: 'piece' }).unit, 'piece');
});

test('вложенный рецепт без веса входит порциями, а не нулём калорий', () => {
  const filling = { id: 'f', name: 'Начинка', servings: 2, ingredients: [{ ref: { kind: 'food', id: 'bun' }, name: 'Булочка', amount: 2 }] };
  const dish = { id: 'd', name: 'Блюдо', servings: 1, ingredients: [{ ref: { kind: 'recipe', id: 'f' }, name: 'Начинка', amount: 0, servingId: 'serving', quantity: 1 }, { ref: { kind: 'food', id: 'egg' }, name: 'Яйцо', amount: 55 }] };
  const resolve = (k, id) => ({ bun, egg, f: filling }[id]);
  const t = recipeTotals(dish, resolve);
  assert.equal(Math.round(t.nutrients.kcal), Math.round(280 + 78.65));
  assert.equal(t.unweighed, true); assert.equal(t.weight, 0);
  const parts = explodeRecipeEntry({ ref: { kind: 'recipe', id: 'd' }, nutrients: t.nutrients }, (k, id) => (id === 'd' ? dish : resolve(k, id)));
  assert.deepEqual(parts.map((x) => [x.name, x.amount, x.unit]), [['Булочка', 1, 'piece'], ['Яйцо', 55, 'g']]);
});
