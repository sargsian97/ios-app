/* Поиск по своим продуктам: формы слов, синонимы базовых, опечатки — только когда точных совпадений нет */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { searchLocal } from '../web/src/services/foodsearch/index.js';
import { setTable, searchBasic, basicToFood } from '../web/src/services/foodsearch/basic.js';

const data = JSON.parse(readFileSync(new URL('../web/data/foods-basic.json', import.meta.url), 'utf8'));
const own = (names) => names.map((n, i) => Object.assign({ id: 'f' + i, brand: '', lastUsedAt: '2026-12-' + String(10 + i).padStart(2, '0') }, basicToFood(data.items.find((x) => x.n === n))));
const reposOf = (foods) => ({ food: { list: (f) => foods.filter(f || (() => true)) }, recipe: { list: () => [] } });
const names = (r) => r.map((x) => x.doc.name);

test('свои продукты находятся по формам слова', () => {
  setTable(data);
  const r = reposOf(own(['Яйцо куриное', 'Помидор', 'Банан', 'Гречка варёная']));
  assert.ok(names(searchLocal(r, 'яйца')).includes('Яйцо куриное'));
  assert.deepEqual(names(searchLocal(r, 'помидоры')), ['Помидор']);
  assert.deepEqual(names(searchLocal(r, 'банана')), ['Банан']);
  assert.deepEqual(names(searchLocal(r, 'гречк')), ['Гречка варёная']);
});

test('пустой запрос — недавние сверху', () => {
  const r = reposOf(own(['Яйцо куриное', 'Банан']));
  assert.deepEqual(names(searchLocal(r, '')), ['Банан', 'Яйцо куриное']);
});

test('«банан» не приводит фарш бараний, «сыр» — сырую грудку', () => {
  setTable(data);
  assert.ok(searchBasic('банан').every((x) => !/бараний/i.test(x.n)));
  assert.ok(searchBasic('банана').every((x) => !/бараний/i.test(x.n)));
  const cheese = searchBasic('сыр', { limit: 40 }).map((x) => x.n);
  assert.ok(cheese.some((n) => /^Сыр/.test(n)));
  assert.ok(cheese.every((n) => !/сыр(ая|ой|ое|ые)/i.test(n)), cheese.join(', '));
});

test('опечатка прощается, когда точных совпадений нет', () => {
  setTable(data);
  assert.ok(searchBasic('гречька').some((x) => /Гречка/.test(x.n)));
  assert.equal(searchBasic('гречька', { fuzzy: false }).length, 0);
});
