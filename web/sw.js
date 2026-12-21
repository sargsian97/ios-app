/* Service worker: приложение открывается без интернета.
   При каждом выпуске новой версии меняй VERSION — тогда телефон предложит обновиться. */
const VERSION = '2026-12-21.1';
const CACHE = 'journal-' + VERSION;
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'ai.js',
  'manifest.webmanifest',
  'data/exercise-guides.json',
  'data/exercises.json',
  'data/foods-basic.json',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'liquid-glass-pro.css',
  'src/config.js',
  'src/main.js',
  'src/version.js',
  'src/data/artifact-backend.js',
  'src/data/ids.js',
  'src/data/journal.js',
  'src/data/legacy-migrate.js',
  'src/data/migrations.js',
  'src/data/repo.js',
  'src/data/schema.js',
  'src/data/store.js',
  'src/domain/body.js',
  'src/domain/checkin.js',
  'src/domain/exercises.js',
  'src/domain/expenditure.js',
  'src/domain/gym.js',
  'src/domain/nutrition.js',
  'src/domain/program.js',
  'src/domain/training-program.js',
  'src/domain/units.js',
  'src/domain/workout.js',
  'src/i18n/index.js',
  'src/i18n/ru-data.js',
  'src/i18n/ru-gym.js',
  'src/i18n/ru-train.js',
  'src/i18n/ru.js',
  'src/services/ai-food.js',
  'src/services/ai-planned.js',
  'src/services/ai-sample.js',
  'src/services/ai-schemas.js',
  'src/services/barcode.js',
  'src/services/env.js',
  'src/services/exercise-library.js',
  'src/services/sync.js',
  'src/services/usage.js',
  'src/ui/app.js',
  'src/ui/chart.js',
  'src/ui/core.js',
  'src/ui/crash.js',
  'src/ui/icons.js',
  'src/ui/kit.js',
  'src/ui/toast.js',
  'src/ui/viz.js',
  'src/data/models/body.js',
  'src/data/models/nutrients.js',
  'src/data/models/nutrition.js',
  'src/data/models/profile.js',
  'src/data/models/service.js',
  'src/data/models/workout.js',
  'src/data/repos/index.js',
  'src/domain/calc/bmr.js',
  'src/domain/calc/body_fat.js',
  'src/domain/calc/checkin.js',
  'src/domain/calc/constants.js',
  'src/domain/calc/cycle.js',
  'src/domain/calc/dates.js',
  'src/domain/calc/e1rm.js',
  'src/domain/calc/index.js',
  'src/domain/calc/journal_burn.js',
  'src/domain/calc/macros.js',
  'src/domain/calc/micro_goals.js',
  'src/domain/calc/periodization.js',
  'src/domain/calc/plate_calculator.js',
  'src/domain/calc/progression.js',
  'src/domain/calc/strength_kcal.js',
  'src/domain/calc/tdee.js',
  'src/domain/calc/trend_weight.js',
  'src/domain/calc/util.js',
  'src/domain/calc/volume.js',
  'src/domain/calc/warmup.js',
  'src/services/foodsearch/basic.js',
  'src/services/foodsearch/cache.js',
  'src/services/foodsearch/index.js',
  'src/services/foodsearch/match.js',
  'src/services/foodsearch/off.js',
  'src/services/foodsearch/rank.js',
  'src/services/foodsearch/usda.js',
  'src/ui/food/budget.js',
  'src/ui/food/burn.js',
  'src/ui/food/energy-balance.js',
  'src/ui/food/expenditure.js',
  'src/ui/food/labels.js',
  'src/ui/food/parts.js',
  'src/ui/food/plate.js',
  'src/ui/screens/backup.js',
  'src/ui/screens/checkin.js',
  'src/ui/screens/dashboard.js',
  'src/ui/screens/expenditure.js',
  'src/ui/screens/goal.js',
  'src/ui/screens/history.js',
  'src/ui/screens/keys.js',
  'src/ui/screens/more.js',
  'src/ui/screens/onboarding.js',
  'src/ui/screens/profile.js',
  'src/ui/screens/program-options.js',
  'src/ui/screens/settings.js',
  'src/ui/train/bar.js',
  'src/ui/train/catalog.js',
  'src/ui/train/inputs.js',
  'src/ui/train/keybar.js',
  'src/ui/train/muscle-map.js',
  'src/ui/train/picker.js',
  'src/ui/train/steps.js',
  'src/ui/train/timer.js',
  'src/ui/train/zepp.js',
  'src/ui/screens/body/body.js',
  'src/ui/screens/body/cycle.js',
  'src/ui/screens/body/history.js',
  'src/ui/screens/body/labels.js',
  'src/ui/screens/body/photos.js',
  'src/ui/screens/body/sheets.js',
  'src/ui/screens/food/add.js',
  'src/ui/screens/food/diary.js',
  'src/ui/screens/food/editor.js',
  'src/ui/screens/food/library.js',
  'src/ui/screens/food/nutrients.js',
  'src/ui/screens/food/recipes.js',
  'src/ui/screens/food/scanner.js',
  'src/ui/screens/train/gyms.js',
  'src/ui/screens/train/history.js',
  'src/ui/screens/train/levels.js',
  'src/ui/screens/train/library.js',
  'src/ui/screens/train/plans.js',
  'src/ui/screens/train/plates.js',
  'src/ui/screens/train/programs.js',
  'src/ui/screens/train/session.js',
  'src/ui/screens/train/settings.js',
  'src/ui/screens/train/train.js',
  'vendor/anthropic-0.131.0.mjs',
  'vendor/preact-htm-10.29.8.mjs',
  'vendor/zxing-upcean-0.23.0.mjs'
];

self.addEventListener('install', (e) => {
  /* новая версия ждёт, пока пользователь нажмёт «Обновить» (SKIP_WAITING); при первой установке ждать некого */
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('journal-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; /* api.anthropic.com идёт мимо кэша */
  /* только свой кэш: пока новая версия ждёт кнопки «Обновить», рядом лежит и её кэш */
  const cached = (what, opts) => caches.open(CACHE).then((c) => c.match(what, opts));
  if (req.mode === 'navigate') {
    /* само приложение — из кэша своей версии: открывается сразу даже при плохой связи, и HTML всегда
       от той же версии, что и код. Новая версия приходит через обновление service worker. */
    const home = new URL('./', self.location).pathname;
    const isApp = url.pathname === home || url.pathname === home + 'index.html';
    e.respondWith(isApp
      ? cached('index.html').then((hit) => hit || fetch(req, { cache: 'no-store' }))
      : fetch(req, { cache: 'no-store' }).catch(() => cached('index.html')));
    return;
  }
  e.respondWith(cached(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).catch(() => Response.error())));
});
