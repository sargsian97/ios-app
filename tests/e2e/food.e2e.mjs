/* Проверка питания в браузере (профиль iPhone): перенос дневника журнала, таймлайн, добавление,
   тарелка, «Быстро» (свой продукт: ИИ по названию), правка, копирование, отметки дня, свой продукт, рецепт, штрихкод.
   Запросы к Open Food Facts подменяются ответами из tests/fixtures, к Claude API — готовым ответом.
   Запуск: node tests/e2e/food.e2e.mjs [light|dark]; снимки — в .e2e-shots/ (или OUT). */
import { serve } from './serve.mjs';
import { mkdirSync, readFileSync } from 'node:fs';

async function loadPlaywright() {
  try { return await import('playwright'); } catch (e) { return import('/opt/node-tools/node_modules/playwright/index.mjs'); }
}
const { chromium, devices } = await loadPlaywright();
const SC = process.argv[2] || 'light';
const BACKUP = new URL('../fixtures/backup-sample.json', import.meta.url).pathname;
const OUT = process.env.OUT || new URL('../../.e2e-shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const fx = (n) => readFileSync(new URL('../fixtures/' + n, import.meta.url), 'utf8');

const PORT = 8775 + (SC === 'dark' ? 1 : 0);
const srv = await serve(PORT);
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], colorScheme: SC, locale: 'ru-RU', timezoneId: 'Asia/Yerevan' });
/* Search-a-licious: на «мацун» — выдача по Армении и России, на остальное — пусто (тогда идёт запасной путь search.pl с cc=am/ru) */
await ctx.route('**/search.openfoodfacts.org/**', (route) => {
  const q = decodeURIComponent(route.request().url());
  if (/мацун/.test(q)) return route.fulfill({ contentType: 'application/json', body: fx('off-sal.json') });
  return route.fulfill({ contentType: 'application/json', body: '{"hits":[]}' });
});
await ctx.route('**/world.openfoodfacts.org/**', (route) => {
  const u = route.request().url();
  if (u.includes('/api/v2/product/4607001771562')) return route.fulfill({ contentType: 'application/json', body: fx('off-product.json') });
  if (u.includes('/api/v2/product/')) return route.fulfill({ contentType: 'application/json', body: '{"status":0}' });
  return route.fulfill({ contentType: 'application/json', body: fx('off-search.json') });
});
/* Claude API: автозаполнение «Быстро» по названию (запросы считаются — проверяем паузу перед запросом) */
const aiCalls = [];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
await ctx.route('**/api.anthropic.com/**', (route) => {
  const rq = route.request();
  if (rq.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  const body = rq.postData() || '';
  aiCalls.push(body);
  const text = /гречк/i.test(body) ? '{"kcal":110,"p":4.2,"f":1.1,"c":21.3,"fib":2.7,"pa":0,"pv":4.2,"note":"гречка варёная на воде"}' : '{"kcal":0,"p":0,"f":0,"c":0,"fib":0,"pa":0,"pv":0,"note":""}';
  return route.fulfill({ headers: CORS, contentType: 'application/json',
    body: JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'test', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) });
});
const p = await ctx.newPage();
p.setDefaultTimeout(8000);
const errs = [];
p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
const shot = (name, full = true) => p.screenshot({ path: OUT + SC + '-food-' + name + '.png', fullPage: full });
const wait = (ms = 350) => p.waitForTimeout(ms);
const checks = [];
const check = (name, ok, info) => checks.push({ name, ok: !!ok, info });
const go = async (hash) => { await p.goto('http://localhost:' + PORT + '/' + hash); await wait(600); };
const idb = (path) => p.evaluate((path) => new Promise((r) => {
  const q = indexedDB.open('journal');
  q.onsuccess = () => { const g = q.result.transaction('docs').objectStore('docs').get(path); g.onsuccess = () => r(g.result && g.result.data); };
}), path);
const idbList = (col) => p.evaluate((col) => new Promise((r) => {
  const q = indexedDB.open('journal');
  q.onsuccess = () => { const g = q.result.transaction('docs').objectStore('docs').getAll(); g.onsuccess = () => r(g.result.filter((x) => x.col === col).map((x) => x.data)); };
}), col);

/* импорт копии журнала → миграция питания */
await go('');
await p.waitForSelector('.tabs');
const fc = p.waitForEvent('filechooser');
await p.getByRole('button', { name: 'Выбрать файл' }).click();
await (await fc).setFiles(BACKUP);
await p.waitForSelector('.modal .primary');
await p.click('.modal .primary');
await p.waitForLoadState('load');
await wait(1500);
const meta = await idb('meta/schema');
check('схема 3 (питание перенесено)', meta && meta.version >= 3, meta);
check('записи дневника перенесены', (await idbList('foodEntries')).length === 2);

/* дневник за 14.10: приёмы пищи, шапка «осталось / съедено» */
await go('#/food?d=2026-10-14');
await p.waitForSelector('.meal');
await shot('01-meals');
const meals = await p.locator('.wrap').innerText();
check('приёмы пищи: овсянка в завтраке, грудка в обеде', /Завтрак[\s\S]*Овсянка[\s\S]*Обед[\s\S]*Куриная грудка/.test(meals), meals.replace(/\s+/g, ' ').slice(0, 200));
check('карточки всех четырёх приёмов', await p.locator('.meal .mh').count() === 4);
const banner = await p.locator('.fbanner').innerText();
check('итог дня 379 ккал в шапке', /379/.test(banner), banner.replace(/\s+/g, ' ').slice(0, 160));
await p.locator('.fbanner').click(); await wait(500);
check('«Разбор дня»: БЖУ и заметка', await p.locator('.sheet .mac').count() === 4 && await p.locator('.sheet textarea').count() === 1);
await shot('02-review', false);
await p.keyboard.press('Escape'); await wait(300);

/* «как в прошлый раз»: на 15.10 завтрак пуст — повторяем завтрак 14.10 */
await go('#/food?d=2026-10-15');
await p.locator('.meal', { hasText: 'Завтрак' }).locator('.madd', { hasText: 'Как в прошлый раз' }).click(); await wait(600);
check('«как в прошлый раз» скопировал завтрак', (await idbList('foodEntries')).some((e) => e.date === '2026-10-15' && e.name === 'Овсянка' && e.meal === 'b'));
await p.locator('.toast .small', { hasText: 'Отменить' }).click(); await wait(400);
check('«Отменить» убрал копию', !(await idbList('foodEntries')).some((e) => e.date === '2026-10-15' && e.name === 'Овсянка'));

/* добавление из приёма «Ужин»: поиск своего продукта, карточка «на 100 г → граммы → записать» */
await go('#/food?d=2026-10-14');
await p.locator('.meal', { hasText: 'Ужин' }).locator('.madd', { hasText: 'Добавить' }).click();
await p.waitForSelector('.searchbox input');
check('приём и время из строки приёма', (await p.locator('.mealchip select').inputValue()) === 'd' && (await p.locator('.timechip input').inputValue()) === '19:00');
await shot('03-add-empty', false);
await p.fill('.searchbox input', 'овся');
await wait(900);
await shot('03-search');
await p.locator('.results .lrow', { hasText: 'Овсянка' }).first().locator('.rbody').click(); await wait(500);
check('карточка: КБЖУ на 100 г', /на 100 г/.test(await p.locator('.sheet .per100').innerText()));
await p.locator('.sheet .stepper2 input').fill('50');
await wait(200);
const pc = await p.locator('.pcard').innerText();
check('карточка: 50 г овсянки = 178 ккал', /178/.test(pc), pc.replace(/\s+/g, ' '));
await shot('04-product', false);
await p.locator('.sheet button.primary', { hasText: 'Записать в ужин' }).click();
await wait(700);
check('вернулись в дневник с записью в ужине', /Ужин[\s\S]*Овсянка/.test(await p.locator('.wrap').innerText()));
const dinner = (await idbList('foodEntries')).find((e) => e.date === '2026-10-14' && e.time === '19:00');
check('у записи приём «ужин»', dinner && dinner.meal === 'd' && dinner.amount === 50, dinner);

/* «+» на строке: запись прошлой порции сразу, тост с «Отменить» */
await go('#/food/add?d=2026-10-14&m=s&t=16:30');
await p.locator('.lrow', { hasText: 'Овсянка' }).first().locator('.radd').click(); await wait(500);
check('«+» записал овсянку прошлой порцией (50 г) в перекус', (await idbList('foodEntries')).some((e) => e.date === '2026-10-14' && e.time === '16:30' && e.meal === 's' && e.amount === 50));
check('тост «Записано в перекус» с порцией', /Записано в перекус[\s\S]*50 г/.test(await p.locator('.toast').innerText()));
await shot('04b-quick-toast', false);
await p.locator('.toast .small', { hasText: 'Отменить' }).click(); await wait(400);
check('«Отменить» убрал запись', !(await idbList('foodEntries')).some((e) => e.date === '2026-10-14' && e.time === '16:30'));

/* свайп влево — удалить с «Отменить» */
await go('#/food?d=2026-10-14');
const row = p.locator('.meal', { hasText: 'Ужин' }).locator('.swipe').first();
await row.evaluate((el) => el.scrollIntoView({ block: 'center' })); await wait(300);
const box = await row.boundingBox();
await p.mouse.move(box.x + box.width - 30, box.y + box.height / 2);
await p.mouse.down();
for (let i = 1; i <= 8; i++) await p.mouse.move(box.x + box.width - 30 - i * 25, box.y + box.height / 2);
await p.mouse.up(); await wait(500);
check('свайп удалил запись ужина', !(await idbList('foodEntries')).some((e) => e.date === '2026-10-14' && e.time === '19:00'));
check('тост «Удалено»', /Удалено/.test(await p.locator('.toast').innerText()));
await p.locator('.toast .small', { hasText: 'Отменить' }).click(); await wait(400);
check('«Отменить» вернул запись', (await idbList('foodEntries')).some((e) => e.date === '2026-10-14' && e.time === '19:00'));

/* вид «по часам» включается в настройках дневника */
await go('#/food/settings');
await p.getByRole('radio', { name: 'По часам' }).click(); await wait(300);
await go('#/food?d=2026-10-14');
await p.waitForSelector('.tl');
await shot('02b-timeline');
const tl = await p.locator('.tl').innerText();
check('таймлайн: овсянка в 08:00, грудка в 13:00, овсянка в 19:00', /08:00[\s\S]*Овсянка[\s\S]*13:00[\s\S]*Куриная грудка[\s\S]*19:00[\s\S]*Овсянка/.test(tl), tl.slice(0, 200));
await go('#/food/settings');
await p.getByRole('radio', { name: 'Приёмы пищи' }).click(); await wait(300);

/* базовые продукты офлайн: по-русски, по-армянски, латиницей; карточка с пометкой о приближении */
await go('#/food/add?d=2026-10-15&m=b&t=08:30');
await p.fill('.searchbox input', 'гречк'); await wait(400);
const basicRows = await p.locator('.results .lrow', { hasText: 'Гречка' }).allInnerTexts();
check('базовые продукты: гречка варёная и сухая без интернета', basicRows.some((x) => /Гречка варёная/.test(x)) && basicRows.some((x) => /Гречка сухая/.test(x)) && await p.locator('.ltitle', { hasText: 'Базовые продукты' }).count() === 1, basicRows);
await p.fill('.searchbox input', 'matsun'); await wait(400);
check('латиницей находится мацун', await p.locator('.results .lrow', { hasText: 'Мацун' }).count() === 1);
await p.fill('.searchbox input', 'մածուն'); await wait(400);
check('армянским письмом находится мацун', await p.locator('.results .lrow', { hasText: 'Мацун' }).count() === 1);
await p.fill('.searchbox input', 'мацун'); await wait(400);
await shot('04c-basic');
await p.locator('.results .lrow', { hasText: 'Мацун' }).locator('.rbody').click(); await wait(500);
const sheetText = await p.locator('.sheet').innerText();
check('карточка мацуна: на 100 г из USDA и пометка о приближении', /на 100 г/.test(sheetText) && /йогурт/.test(sheetText) && /61/.test(sheetText), sheetText.replace(/\s+/g, ' ').slice(0, 200));
await p.locator('.sheet .stepper2 input').fill('250');
await p.locator('.sheet button.primary').click(); await wait(600);
const mats = (await idbList('foodEntries')).find((e) => e.date === '2026-10-15' && e.name === 'Мацун');
check('мацун записан 250 г в завтрак, продукт сохранён как базовый', mats && mats.amount === 250 && mats.meal === 'b' && (await idbList('foodItems')).some((f) => f.source === 'basic' && f.sourceId === 'matsun'), mats);
await go('#/food/add?d=2026-10-15&m=b');
await p.fill('.searchbox input', 'мацун'); await wait(400);
check('сохранённый базовый продукт не дублируется в выдаче', await p.locator('.lrow', { hasText: 'Мацун' }).count() === 1 && await p.locator('.ltitle', { hasText: 'Базовые продукты' }).count() === 0);

/* Open Food Facts по Enter: местная выдача с синонимами, подпись о лицензии */
await p.press('.searchbox input', 'Enter'); await wait(1200);
const offRows = await p.locator('.results .lrow').allInnerTexts();
check('OFF по Enter: армянский мацун первым, страна в строке', /Мацун 3,2%/.test(offRows.find((x) => /Մարիաննա|Мариан/.test(x)) || '') && /Армения/.test(offRows.join(' ')), offRows.slice(0, 4));
check('OFF: несходящиеся калории помечены «проверь»', await p.locator('.results .lrow', { hasText: 'Кубанская' }).locator('.lbadge', { hasText: 'проверь' }).count() === 1);
check('подпись Open Food Facts, ODbL', /Open Food Facts/.test(await p.locator('.lfoot').first().innerText()) && /ODbL/.test(await p.locator('.wrap').innerText()));
await shot('04d-off-local');

/* поиск в интернете (подменённый Open Food Facts, запасной путь search.pl) и тарелка */
await go('#/food/add?d=2026-10-14&t=19:30');
await p.fill('.searchbox input', 'молоко');
await p.press('.searchbox input', 'Enter');
await wait(1500);
await shot('05-online');
check('выдача Open Food Facts (запасной путь search.pl)', await p.locator('.results .lrow', { hasText: 'Домик в деревне' }).count() > 0);
await p.locator('.results .lrow', { hasText: 'Домик в деревне' }).click(); await wait(500);
check('у молока порция 200 мл', await p.locator('.chip', { hasText: '200 мл' }).count() > 0);
await p.getByRole('button', { name: 'В тарелку' }).click(); await wait(300);
/* «Быстро» без ключа Claude: значения вручную → «Сохранить» → карточка продукта → в тарелку */
await p.locator('.aibtn', { hasText: 'Быстро' }).click(); await wait(400);
check('«Быстро» без ключа: подсказка про ключ, кнопка настроек', /ключом Claude/.test(await p.locator('.sheet').innerText()) && await p.locator('.sheet .linkbtn', { hasText: 'Открыть настройки' }).count() === 1);
await p.locator('.sheet input').first().fill('Тестовый перекус');
await p.locator('.sheet .fld', { hasText: 'Калории' }).locator('input').fill('250');
await p.locator('.sheet button.primary', { hasText: 'Сохранить' }).click(); await wait(500);
check('«Быстро»: после «Сохранить» — карточка продукта на 100 г', /Тестовый перекус/.test(await p.locator('.sheet').innerText()) && /250/.test(await p.locator('.sheet .pcard').innerText()));
await p.getByRole('button', { name: 'В тарелку' }).click(); await wait(300);
check('в тарелке 2 продукта', (await p.locator('.platebar .pb-n').innerText()).trim() === '2');
await p.locator('.platebar').click(); await wait(400);
await shot('06-plate', false);
await p.getByRole('button', { name: 'Записать всё' }).click(); await wait(800);
const day14 = (await idbList('foodEntries')).filter((e) => e.date === '2026-10-14');
check('тарелка записана (5 записей за день)', day14.length === 5, day14.map((e) => e.name + ' ' + e.time));
check('у записей с тарелки приём по времени (19:30 — ужин)', day14.filter((e) => e.time === '19:30').every((e) => e.meal === 'd'));
check('молоко сохранилось в свои продукты (OFF)', (await idbList('foodItems')).some((f) => f.source === 'off' && f.name === 'Молоко 3,2%'));

/* правка записи: граммы → калории */
await go('#/food?d=2026-10-14');
await p.locator('.erow', { hasText: 'Овсянка' }).first().click(); await wait(500);
await p.locator('.sheet input[inputmode=decimal]').first().fill('100');
await p.getByRole('button', { name: 'Сохранить' }).click(); await wait(500);
const oat = (await idbList('foodEntries')).find((e) => e.date === '2026-10-14' && e.time === '08:00');
check('правка: 60 → 100 г овсянки, калории пропорционально (≈357)', oat && Math.abs(oat.nutrients.kcal - 356.67) < 0.1 && oat.amount === 100, oat && oat.nutrients);

/* выделение и копирование на следующий день */
await p.getByRole('button', { name: 'Действия' }).click(); await wait(400);
await p.locator('.sheet .lrow', { hasText: 'Выбрать несколько' }).click(); await wait(300);
await p.locator('.erow', { hasText: 'Куриная грудка' }).click();
await shot('07-select', false);
await p.locator('.selbar button', { hasText: 'Копировать' }).click(); await wait(400);
await p.locator('.sheet button.primary', { hasText: 'Копировать' }).click(); await wait(600);
check('скопировано на 15.10', (await idbList('foodEntries')).some((e) => e.date === '2026-10-15' && e.name === 'Куриная грудка'));

/* отметки дня и ручной итог */
await p.locator('.fbanner').click(); await wait(500);
await p.locator('.sheet .dflags .chip', { hasText: 'Неполный день' }).click(); await wait(300);
check('отметка «неполный день»', (await idb('dayEntries/2026-10-14') || {}).partial === true);
check('отметка видна в шапке', /Неполный день/.test(await p.locator('.fbanner').innerText()));
await p.keyboard.press('Escape'); await wait(300);
await p.getByRole('button', { name: 'Действия' }).click(); await wait(400);
await p.locator('.sheet .lrow', { hasText: 'Ручной итог' }).click(); await wait(400);
await p.locator('.sheet input').first().fill('2100');
await p.getByRole('button', { name: 'Сохранить' }).click(); await wait(400);
check('ручной итог 2100 в баннере', /2\s?100/.test(await p.locator('.fbanner').innerText()));
await shot('08-flags');

/* свой продукт за 1 шт с известным весом */
await go('#/food/new-food');
await p.locator('input').first().fill('Тестовый батончик');
await p.getByRole('radio', { name: 'За 1 шт' }).click();
await p.locator('.fld', { hasText: 'Вес 1 шт' }).locator('input').fill('40');
await p.locator('.fld', { hasText: 'Калории' }).locator('input').fill('200');
await p.locator('.fld', { hasText: 'Белки, г' }).first().locator('input').fill('10');
await shot('09-editor');
await p.getByRole('button', { name: 'Сохранить' }).click(); await wait(500);
const bar = (await idbList('foodItems')).find((f) => f.name === 'Тестовый батончик');
check('свой продукт: 200 ккал за штуку 40 г → 500 на 100 г, порция 40 г', bar && bar.nutrients.kcal === 500 && bar.servings[0].amount === 40, bar && bar.nutrients);

/* рецепт из двух продуктов */
await go('#/food/recipe/new');
await p.locator('input').first().fill('Каша с молоком');
await p.getByRole('button', { name: '+ Ингредиент' }).click(); await wait(400);
await p.fill('.sheet .searchbox input', 'овся'); await wait(500);
await p.locator('.sheet .lrow', { hasText: 'Овсянка' }).first().click(); await wait(400);
await p.locator('.sheet .stepper2 input').fill('60');
await p.locator('.sheet button.primary', { hasText: 'Добавить' }).click(); await wait(400);
await p.getByRole('button', { name: '+ Ингредиент' }).click(); await wait(400);
await p.fill('.sheet .searchbox input', 'молоко'); await wait(500);
await p.locator('.sheet .lrow', { hasText: 'Молоко' }).first().click(); await wait(400);
await p.locator('.sheet .chip', { hasText: 'в мл' }).click();
await p.locator('.sheet .stepper2 input').fill('200');
await p.locator('.sheet button.primary', { hasText: 'Добавить' }).click(); await wait(400);
await shot('10-recipe');
const rt = await p.locator('.card', { hasText: 'Пищевая ценность' }).innerText();
check('рецепт: 60 г овсянки + 200 мл молока = 330 ккал', /330/.test(rt), rt.replace(/\s+/g, ' ').slice(0, 120));
await p.getByRole('button', { name: 'Сохранить' }).click(); await wait(500);
check('рецепт сохранён', (await idbList('recipes')).some((r) => r.name === 'Каша с молоком' && r.ingredients.length === 2));

/* штрихкод: ручной ввод → Open Food Facts → карточка */
await go('#/food/add?d=2026-10-16&open=scan');
await wait(500);
await p.locator('.scanner input[inputmode=numeric]').fill('4607001771562');
await p.locator('.scanner button[type=submit]').click();
await wait(1200);
check('штрихкод: найден творог из OFF', /Творог 5%/.test(await p.locator('.sheet').innerText()));
await shot('11-barcode', false);
await p.keyboard.press('Escape'); await wait(300);
check('внизу «Добавить еду» нет кнопок «Штрихкод / Быстро ккал / Фото / Свой продукт»', await p.locator('.srcs').count() === 0);
await p.locator('.sbar').click(); await wait(400);
await p.locator('.scanner input[inputmode=numeric]').fill('5901234123457');
await p.locator('.scanner button[type=submit]').click(); await wait(1000);
check('штрихкод: неизвестный код предлагает создать продукт', await p.getByRole('button', { name: 'Создать продукт с этим кодом' }).count() === 1);

/* «Быстро» с ключом Claude: название → после паузы ИИ заполняет КБЖУ → правка → «Сохранить» → граммы → запись в обед */
await p.evaluate(() => localStorage.setItem('journal.apiKey', 'sk-ant-test'));
await go('#/food?d=2026-10-16');
await p.locator('.qact', { hasText: 'Быстро' }).click(); await wait(600);
check('«Быстро» в «Питании» открывает шторку своего продукта', await p.locator('.sheet[aria-label="Свой продукт"]').count() === 1 && /food\/add/.test(p.url()));
check('поле названия в фокусе', await p.evaluate(() => !!(document.activeElement && document.activeElement.closest('.sheet') && document.activeElement.placeholder)));
await p.locator('.sheet input').first().pressSequentially('греч', { delay: 60 }); await wait(500);
await p.locator('.sheet input').first().pressSequentially('ка варёная', { delay: 60 });
check('пока пишешь название — запроса к ИИ нет', aiCalls.length === 0, aiCalls.length);
await wait(2600);
const fv = (label) => p.locator('.sheet .fld', { hasText: label }).first().locator('input').inputValue();
check('после паузы — один запрос по полному названию', aiCalls.length === 1 && /гречка варёная/.test(aiCalls[0]), aiCalls.length);
check('ИИ заполнил ккал и БЖУ', await fv('Калории') === '110' && await fv('Белки, г') === '4,2' && await fv('Углеводы, г') === '21,3', [await fv('Калории'), await fv('Белки, г')]);
check('подпись «Заполнено ИИ — проверь»', /Заполнено ИИ/.test(await p.locator('.sheet .fastst').innerText()));
await shot('11c-fast', false);
await p.locator('.sheet .fld', { hasText: 'Калории' }).locator('input').fill('115');
await p.locator('.sheet input').first().pressSequentially(' ', { delay: 60 }); await wait(2000);
check('после правки значений автозаполнение их не трогает', aiCalls.length === 1 && await fv('Калории') === '115');
await p.locator('.sheet button.primary', { hasText: 'Сохранить' }).click(); await wait(600);
const buck = (await idbList('foodItems')).find((f) => f.name === 'гречка варёная');
check('продукт сохранён в свои: 115 ккал на 100 г, белок растительный', buck && buck.source === 'user' && buck.nutrients.kcal === 115 && buck.nutrients.protein_plant === 4.2, buck && buck.nutrients);
await p.locator('.sheet .stepper2 input').fill('2500');
await p.locator('.sheet button.primary').click(); await wait(800);
check('записано: 2500 г, 2875 ккал', (await idbList('foodEntries')).some((e) => e.date === '2026-10-16' && e.name === 'гречка варёная' && e.amount === 2500 && Math.round(e.nutrients.kcal) === 2875));
await go('#/food?d=2026-10-16');
check('перебор по умолчанию не показывается', await p.locator('.fbanner .over, .fbanner .rover').count() === 0);
await shot('11b-no-overage');

/* поштучный продукт: вес неизвестен, считаем штуками */
await p.evaluate(() => localStorage.removeItem('journal.apiKey'));
await go('#/food/add?d=2026-10-17&m=l&open=quick');
await p.locator('.sheet input').first().fill('Самса с сыром');
await p.locator('.sheet').getByText('За 1 шт', { exact: true }).click(); await wait(200);
await p.locator('.sheet .fld', { hasText: 'Калории' }).locator('input').fill('320');
await p.locator('.sheet .fld', { hasText: 'Клетчатка' }).locator('input').fill('1,5');
await p.locator('.sheet button.primary', { hasText: 'Сохранить' }).click(); await wait(600);
await p.locator('.sheet .stepper2 input').fill('2');
await p.locator('.sheet button.primary').first().click(); await wait(700);
const piece = (await idbList('foodEntries')).find((e) => e.date === '2026-10-17' && e.name === 'Самса с сыром');
check('поштучно: 2 шт = 640 ккал и 3 г клетчатки, без граммов', piece && piece.unit === 'piece' && piece.amount === 2 && piece.nutrients.kcal === 640 && piece.nutrients.fiber === 3, piece && { u: piece.unit, a: piece.amount, n: piece.nutrients });
await go('#/food?d=2026-10-17');
check('в дневнике видно штуки и клетчатку', /2 шт/.test(await p.locator('.wrap').innerText()) && /Клетчатка/.test(await p.locator('.fbanner').innerText()));

/* история показывает еду выбранного дня */
await go('#/more/history?d=2026-10-16');
await wait(600);
const hist = await p.locator('.hist-day').innerText();
check('история показывает питание дня', /ккал/.test(hist) && !/еда не записана/.test(hist), hist.slice(0, 120));
await shot('12-history');

/* нутриенты: оценка полноты и строки по группам (день с записями из копии, а не «сегодня») */
await go('#/food/nutrients?d=2026-10-16');
check('нутриенты: есть оценка полноты', await p.locator('.nut-big b').count() === 1);
check('нутриенты: строки нутриентов', await p.locator('.nut-row').count() >= 4);
await p.locator('.nut-row').first().click();
await wait(200);
await shot('12b-nutrients');

/* библиотека и настройки ключей */
await go('#/food/library');
check('мои продукты: есть батончик', await p.locator('.lrow', { hasText: 'Тестовый батончик' }).count() === 1);
await go('#/more/settings');
check('настройки: ключи Claude и USDA', await p.locator('.card', { hasText: 'USDA FoodData Central' }).count() === 1 && await p.locator('.card', { hasText: 'Claude' }).count() >= 1);
await shot('13-keys');

const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check('нет горизонтальной прокрутки', !overflow);
check('нет ошибок в консоли', errs.length === 0, errs);
await browser.close();
srv.close();
const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ scheme: SC, passed: checks.length - failed.length, failed }, null, 1));
process.exit(failed.length ? 1 : 0);
