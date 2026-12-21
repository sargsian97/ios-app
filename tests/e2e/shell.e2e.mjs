/* Проверка в браузере с профилем iPhone: оболочка, вкладки, профиль, настройки, импорт копии.
   Запуск: node tests/e2e/shell.e2e.mjs [light|dark]
   Переменные: BACKUP — свой файл копии (по умолчанию выдуманный tests/fixtures/backup-sample.json),
   OUT — папка для снимков экрана. */
import { serve } from './serve.mjs';
import { mkdirSync } from 'node:fs';

async function loadPlaywright() {
  try { return await import('playwright'); }
  catch (e) { return import('/opt/node-tools/node_modules/playwright/index.mjs'); }
}

const { chromium, devices } = await loadPlaywright();
const SC = process.argv[2] || 'light';
const BACKUP = process.env.BACKUP || new URL('../fixtures/backup-sample.json', import.meta.url).pathname;
const OUT = process.env.OUT || new URL('../../.e2e-shots/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const PORT = 8765 + (SC === 'dark' ? 1 : 0);
const srv = await serve(PORT);
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], colorScheme: SC, locale: 'ru-RU' });
const p = await ctx.newPage();
p.setDefaultTimeout(8000);
const errs = [];
p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

const shot = (name, full = true) => p.screenshot({ path: OUT + SC + '-' + name + '.png', fullPage: full });
const wait = (ms = 350) => p.waitForTimeout(ms);
const checks = [];
function check(name, ok, info) { checks.push({ name, ok: !!ok, info }); }

await p.goto('http://localhost:' + PORT + '/');
await p.waitForSelector('.tabs');
await wait(500);
await shot('01-welcome');
check('первый запуск: карточка переноса данных', await p.locator('.welcome').count() > 0);

/* импорт копии */
const fc = p.waitForEvent('filechooser');
await p.getByRole('button', { name: 'Выбрать файл' }).click();
await (await fc).setFiles(BACKUP);
await p.waitForSelector('.modal .primary');
await shot('02-confirm', false);
await p.click('.modal .primary');
await p.waitForLoadState('load');
await wait(1500);
await p.waitForSelector('.dgrid');
await shot('03-dashboard');
check('после импорта карточки переноса нет', await p.locator('.welcome:has-text("Перенести")').count() === 0);
check('сегодня: напоминание о резервной копии и карточка недели', await p.locator('.banner.bk').count() === 1 && await p.locator('.dtile').count() === 4);
const meta = await p.evaluate(() => new Promise((r) => {
  const q = indexedDB.open('journal');
  q.onsuccess = () => { const g = q.result.transaction('docs').objectStore('docs').get('meta/schema'); g.onsuccess = () => r(g.result && g.result.data); };
}));
check('схема данных обновлена', meta && meta.version >= 2, meta);

/* вкладки */
const tabs = [['Питание', '04-food', '.wrap h1'], ['Тренировка', '05-train', '.wrap h1'], ['Тело', '07-body', '.whero'], ['Ещё', '06-more', '.list']];
for (const [name, file, sel] of tabs) {
  await p.locator('.tabs .tab', { hasText: name }).click();
  await p.waitForSelector(sel); await wait();
  await shot(file);
}
await p.locator('.tabs .tab', { hasText: 'Тренировка' }).click(); await wait();
check('Тренировка: новый экран вкладки', await p.locator('.wk-today, .wk-active').count() === 1);

/* разделы «Ещё» */
const sub = [['История', '08-history'], ['Шаблоны тренировок', '09-templates'], ['Запасной расчёт цели', '10-journal-settings'], ['Резервная копия', '10b-backup'], ['О приложении', '11-about']];
for (const [name, file] of sub) {
  await p.locator('.tabs .tab', { hasText: 'Ещё' }).click(); await wait(200);
  await p.locator('.lrow', { has: p.locator('.ll', { hasText: new RegExp('^' + name + '$') }) }).first().click(); await wait();
  await shot(file);
  check('«Назад» есть: ' + name, await p.locator('.back').count() > 0 && (await p.locator('.wrap h1').first().innerText()).includes(name));
  await p.locator('.back').first().click(); await wait(200);
  check('«Назад» вернул в «Ещё»: ' + name, (await p.evaluate(() => location.hash)) === '#/more');
}

/* «назад» знает, откуда пришли */
await p.locator('.tabs .tab', { hasText: 'Тренировка' }).click(); await wait(300);
await p.locator('.lrow', { hasText: 'Калькулятор блинов' }).click(); await wait(300);
check('«назад» подписан экраном, с которого пришли', (await p.locator('.back').innerText()).trim() === 'Тренировка');
await p.locator('.back').click(); await wait(300);
check('«назад» вернул на «Тренировку»', (await p.evaluate(() => location.hash)) === '#/train');
await p.locator('.tabs .tab', { hasText: 'Ещё' }).click(); await wait(200);
await p.locator('.lrow', { hasText: 'История' }).first().click(); await wait(400);
await p.locator('.hist-day .lrow', { hasText: 'Питание' }).click(); await wait(400);
check('из «Истории» в день питания есть путь обратно', await p.locator('.back', { hasText: 'История' }).count() === 1);
await p.locator('.back').click(); await wait(300);
check('вернулись в «Историю»', (await p.evaluate(() => location.hash)).startsWith('#/more/history'));
await p.locator('.back').click(); await wait(300);
check('второй «назад» — в «Ещё»', (await p.evaluate(() => location.hash)) === '#/more');

/* профиль */
await p.locator('.lrow').first().click(); await wait();
await p.getByRole('radio', { name: 'Мужской' }).click();
await p.fill('input[type=date]', '1996-05-20');
await p.locator('input[type=date]').dispatchEvent('change');
await p.locator('input[inputmode=decimal]').fill('178');
await wait(500);
await shot('12-profile');
const prof = await p.evaluate(() => new Promise((r) => {
  const q = indexedDB.open('journal');
  q.onsuccess = () => { const g = q.result.transaction('docs').objectStore('docs').get('profile/me'); g.onsuccess = () => r(g.result && g.result.data); };
}));
check('профиль сохранён', prof && prof.sex === 'male' && prof.birthDate === '1996-05-20' && prof.heightCm === 178, prof);

/* настройки: тема и единицы */
await p.goto('http://localhost:' + PORT + '/#/more/settings'); await wait(600);
await p.getByRole('radio', { name: 'Тёмная' }).click(); await wait(200);
check('тема тёмная применилась', (await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
await p.getByRole('button', { name: 'Имперские' }).click(); await wait(300);
await shot('13-settings');
await p.locator('.tabs .tab', { hasText: 'Сегодня' }).click(); await wait(400);
const dashText = await p.locator('.dgrid').innerText();
check('обзор в имперских единицах', /фунт/.test(dashText), dashText.replace(/\s+/g, ' ').slice(0, 120));
await shot('14-dashboard-imperial');
await p.goto('http://localhost:' + PORT + '/#/more/settings'); await wait(500);
await p.getByRole('button', { name: 'Метрические' }).click();
await p.getByRole('radio', { name: 'Авто' }).click(); await wait(200);
check('тема снова системная', (await p.evaluate(() => document.documentElement.dataset.theme)) === undefined);

/* вкладка «Тело» и главная кнопка «Добавить еду» */
check('вкладок пять, без «+»', await p.locator('.tabs .tab').count() === 5 && await p.locator('.tabs .tab.plus').count() === 0);
await p.locator('.tabs .tab', { hasText: 'Тело' }).click(); await wait(400);
check('«Тело» — вкладка без «Назад»', (await p.evaluate(() => location.hash)) === '#/body' && await p.locator('.back').count() === 0);
await p.goto('http://localhost:' + PORT + '/#/more/body?open=weigh'); await wait(600);
check('старый адрес тела ведёт на вкладку и открывает взвешивание', (await p.evaluate(() => location.hash)) === '#/body' && await p.locator('.sheet').count() === 1);
await p.locator('.sheet-bg').click({ position: { x: 20, y: 20 } }); await wait(300);
await p.locator('.tabs .tab', { hasText: 'Питание' }).click(); await wait(400);
await p.locator('.fab').click(); await wait(600);
check('«Добавить еду» открывает поиск еды', await p.locator('.searchbox').count() > 0 && (await p.evaluate(() => location.hash)).startsWith('#/food/add'));
await shot('16-food-add', false);

/* после перезагрузки: офлайн-кэш и данные */
await p.reload(); await wait(1200);
const sw = await p.evaluate(() => (navigator.serviceWorker.controller ? 'controlled' : 'not controlled'));
check('service worker управляет страницей', sw === 'controlled', sw);
const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check('нет горизонтальной прокрутки', !overflow);
check('нет ошибок в консоли', errs.length === 0, errs);

await browser.close();
srv.close();
const failed = checks.filter((c) => !c.ok);
console.log(JSON.stringify({ scheme: SC, passed: checks.length - failed.length, failed }, null, 1));
process.exit(failed.length ? 1 : 0);
