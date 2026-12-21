/* «Тарелка»: переживает перезагрузку и не показывается в другом дне */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const m = new Map();
globalThis.sessionStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };

test('тарелка: своя у каждой даты, сохраняется, ключи не повторяются после перезагрузки', async () => {
  const { plate } = await import('../web/src/ui/food/plate.js');
  plate.forDate('2026-12-20').add({ name: 'Овсянка', nutrients: { kcal: 200 } });
  assert.equal(plate.totals().kcal, 200);
  assert.deepEqual(plate.forDate('2026-12-21').items(), []);
  assert.equal(plate.totals().kcal || 0, 0);
  plate.add({ name: 'Суп', nutrients: { kcal: 100 } });
  plate.clear();
  assert.equal(plate.forDate('2026-12-20').items().length, 1);

  const again = (await import('../web/src/ui/food/plate.js?reload')).plate.forDate('2026-12-20');
  assert.equal(again.items()[0].name, 'Овсянка');
  again.add({ name: 'Чай', nutrients: {} });
  assert.equal(new Set(again.items().map((x) => x.key)).size, 2);
});
