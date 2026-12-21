/* Запуск: хранилище → миграции → оболочка → офлайн-кэш */
import { defaultBackend, createStore, memoryBackend, openJournalDb } from './data/store.js';
import { artifactBackend } from './data/artifact-backend.js';
import { migrate } from './data/migrations.js';
import { createRepos } from './data/repos/index.js';
import { pickSyncProvider, connectTabs, watchReturn } from './services/sync.js';
import { setLang, t } from './i18n/index.js';
import { idbBlobs, memoryBlobs } from './data/store.js';
import { mountApp } from './ui/app.js';

const PREVIEW = window.JOURNAL_PREVIEW || null;
/* Внутри Artifact на claude.ai: данные в общей базе артефакта, без service worker */
const ARTIFACT = window.JOURNAL_ARTIFACT === true;
const root = document.getElementById('root');

function fail(text, { retry = false } = {}) {
  root.innerHTML = '<div class="wrap"><div class="card pad"><h2></h2><p></p></div></div>';
  root.querySelector('h2').textContent = t('boot.failTitle');
  root.querySelector('p').textContent = text;
  if (!retry) return;
  const b = document.createElement('button');
  b.className = 'primary';
  b.textContent = t('data.retry');
  b.addEventListener('click', () => location.reload());
  root.querySelector('.card').appendChild(b);
}

/* Обновления: новый service worker ждёт, пока пользователь нажмёт «Обновить» */
function setupUpdates(store) {
  const subs = new Set();
  const u = {
    waiting: null,
    listen(cb) { subs.add(cb); return () => subs.delete(cb); },
    apply() { if (u.waiting) u.waiting.postMessage({ type: 'SKIP_WAITING' }); }
  };
  function set(w) { u.waiting = w; subs.forEach((cb) => cb(w)); }
  if ('serviceWorker' in navigator && !PREVIEW && !ARTIFACT) {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      const watch = (w) => w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) set(w); });
      if (reg.waiting && navigator.serviceWorker.controller) set(reg.waiting);
      /* проверка обновления могла начаться раньше, чем мы подписались */
      if (reg.installing) watch(reg.installing);
      reg.addEventListener('updatefound', () => { if (reg.installing) watch(reg.installing); });
      /* проверяем обновление при каждом возвращении в приложение, не чаще раза в час */
      let checked = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - checked < 3600000) return;
        checked = Date.now();
        reg.update().catch(() => {});
      });
    }).catch(() => {});
    /* перезагружаемся только при смене уже работавшего воркера: при первой установке страница и так свежая из сети */
    let reloading = false;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || !hadController) return;
      reloading = true;
      store.flush().finally(() => setTimeout(() => location.reload(), 150));
    });
  }
  return u;
}

/* Ошибка записи: полоска поверх экрана, пока её не закроют */
function showWriteError(e, key = 'boot.writeFailed') {
  let el = document.getElementById('write-error');
  if (!el) {
    el = document.createElement('div');
    el.id = 'write-error';
    el.className = 'banner warnb';
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top) + 8px);z-index:1000;cursor:pointer;background:var(--card-solid);box-shadow:0 8px 24px rgba(0,0,0,.2)';
    el.addEventListener('click', () => el.remove());
    document.body.appendChild(el);
  }
  el.textContent = t(key, { e: (e && e.message) || String(e) });
}

/* База артефакта; null — открыто не из аккаунта Claude или база не ответила */
async function artifactStore() {
  let db = null;
  try { db = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch (e) { db = null; }
  if (!db) { fail(t('boot.artifactNoDb')); return null; }
  try { return await createStore(artifactBackend(db, { onError: showWriteError })); }
  catch (e) { console.error(e); fail(t('boot.artifactLoad', { e: (e && e.message) || String(e) }), { retry: true }); return null; }
}

/* Фото прогресса: IndexedDB, если песочница её даёт, иначе только в памяти */
async function pickBlobs() {
  if (PREVIEW && PREVIEW.memory) return memoryBlobs();
  if (!ARTIFACT) return idbBlobs();
  try { await openJournalDb(); return idbBlobs(); } catch (e) { return memoryBlobs(); }
}

async function boot() {
  let store;
  if (ARTIFACT) {
    /* никогда не подменяем пустым локальным хранилищем: это выглядело бы как потеря данных */
    store = await artifactStore();
    if (!store) return;
  } else {
    try {
      if (PREVIEW && PREVIEW.memory) store = await createStore(memoryBackend(PREVIEW.data || {}));
      else {
        const { backend, rows } = await defaultBackend();
        store = await createStore(backend, rows, { onError: (e) => showWriteError(e, 'data.writeFailed') });
      }
    } catch (e) {
      console.error(e);
      fail(t('boot.storage'), { retry: true });
      return;
    }
  }
  /* предпросмотр внутри Claude: данные журнала при первом открытии */
  if (!ARTIFACT && PREVIEW && PREVIEW.data && store.isEmpty()) { try { await store.importAll(PREVIEW.data); } catch (e) { /* пусто */ } }
  try { await migrate(store); } catch (e) { console.error(e); fail(t('boot.migrate', { e: (e && e.message) || String(e) })); return; }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* не страшно */ }

  const repos = createRepos(store);
  setLang(repos.profile.get().lang);

  const afterImport = () => migrate(store);
  /* второе окно и второе устройство: не затирать чужие записи своей копией в памяти */
  if (ARTIFACT) watchReturn(store);
  else if (!PREVIEW) connectTabs(store);

  const ctx = {
    store, repos, afterImport,
    blobs: await pickBlobs(),
    sync: pickSyncProvider(),
    updates: setupUpdates(store)
  };
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (!location.hash) history.replaceState(null, '', '#/');
  if (window.JOURNAL_DEBUG) window.__ctx = ctx; /* только для проверок в браузере (tests/e2e) */
  mountApp(root, ctx);
}

boot();
