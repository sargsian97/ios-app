/* Service worker: приложение открывается из кэша своей версии, сеть — только если в кэше его нет */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');

function worker(cache) {
  const on = {}, log = { fetched: [], opened: [] };
  const ctx = vm.createContext({
    URL, Request: class {}, Response: { error: () => 'error' },
    self: { location: new URL('https://x.test/app/sw.js'), addEventListener: (k, f) => { on[k] = f; } },
    caches: { open: async (name) => { log.opened.push(name); return { match: async (w) => cache[typeof w === 'string' ? w : new URL(w.url).pathname] }; } },
    fetch: async (req) => { log.fetched.push(req.url); if (cache.offline) throw new Error('offline'); return 'network'; }
  });
  vm.runInContext(SRC, ctx);
  const get = (path, mode = 'navigate') => { let res; on.fetch({ request: { method: 'GET', mode, url: 'https://x.test' + path }, respondWith: (p) => { res = p; } }); return res; };
  return { get, log };
}

test('sw: переход в приложение — из кэша текущей версии без сети', async () => {
  const w = worker({ 'index.html': 'cached' });
  assert.equal(await w.get('/app/'), 'cached');
  assert.equal(await w.get('/app/index.html?x=1'), 'cached');
  assert.deepEqual(w.log.fetched, []);
  assert.match(w.log.opened[0], /^journal-\d{4}-\d{2}-\d{2}\.\d+$/);
});

test('sw: в кэше нет — из сети; чужая страница в области — сеть, офлайн — приложение', async () => {
  assert.equal(await worker({}).get('/app/'), 'network');
  assert.equal(await worker({ 'index.html': 'cached' }).get('/app/data/x.json'), 'network');
  assert.equal(await worker({ 'index.html': 'cached', offline: true }).get('/app/other'), 'cached');
});
