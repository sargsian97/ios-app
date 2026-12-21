/* Сохранность данных: проверка копии, отложенные данные, сбои записи и открытия, два окна */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStore, memoryBackend, memoryBlobs, idbBackend, defaultBackend, parseBackup, readBackup, cleanBackup, summarize } from '../../web/src/data/store.js';
import { migrate, SCHEMA_VERSION } from '../../web/src/data/migrations.js';
import { createRepos } from '../../web/src/data/repos/index.js';
import { replaceData, keptBackup, keepCurrent, PRE_IMPORT_KEY } from '../../web/src/ui/screens/backup.js';
import { connectTabs, watchReturn } from '../../web/src/services/sync.js';

const SAMPLE = JSON.parse(readFileSync(new URL('../fixtures/backup-sample.json', import.meta.url), 'utf8'));
const file = (data, extra = {}) => JSON.stringify(Object.assign({ app: 'journal', format: 2, data }, extra));
const tick = () => new Promise((r) => setTimeout(r, 30));

/* Настоящий набор документов приложения: журнал после миграций плюс записи через репозитории */
async function fullStore(backend = memoryBackend(SAMPLE.data)) {
  const s = await createStore(backend);
  await migrate(s, { now: '2026-10-20T00:00:00.000Z' });
  const repos = createRepos(s);
  await repos.profile.update({ heightCm: 178 });
  await repos.dayEntry.save({ id: '2026-10-14', note: 'ок' });
  await repos.progressPhoto.save({ date: '2026-10-14', blobId: 'b1' });
  return s;
}

/* ---------- копия ---------- */

test('копия: всё, что пишет приложение, проходит проверку без единого изменения', async () => {
  const s = await fullStore();
  const exp = JSON.stringify(s.exportAll());
  const r = readBackup(exp);
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.data, JSON.parse(exp).data);
});

test('копия: старый журнал грузится как раньше', () => {
  const r = readBackup(JSON.stringify(SAMPLE));
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.data, SAMPLE.data);
  assert.equal(r.exportedAt.toISOString(), '2026-10-15T10:00:00.000Z');
});

test('копия: повреждённые записи пропускаются, исправимые поля чинятся, незнакомое сохраняется', () => {
  const { data, skipped } = cleanBackup({
    scaleEntries: {
      nodate: { id: 'nodate', weightKg: 80 },
      noweight: { id: 'noweight', date: '2026-01-02' },
      str: { id: 'str', date: '2026-01-03', weightKg: '82,4', extra: 'остаётся' },
      bad: null,
      text: 'строка'
    },
    workoutLogs: { w: { id: 'w', date: '2026-01-01' }, x: { id: 'x' } },
    brandNew: { a: { anything: [1] } },
    broken: 5
  });
  assert.deepEqual(Object.keys(data.scaleEntries), ['str']);
  assert.equal(data.scaleEntries.str.weightKg, 82.4);
  assert.equal(data.scaleEntries.str.extra, 'остаётся');
  assert.deepEqual(data.workoutLogs.w.exercises, [], 'тренировка без упражнений больше не роняет экран');
  assert.equal(data.workoutLogs.x, undefined);
  assert.deepEqual(data.brandNew, { a: { anything: [1] } });
  assert.equal(skipped, 6);
});

test('копия: пустая, только служебная, целиком битая и из новой версии — отклоняются', () => {
  assert.throws(() => parseBackup(file({})), /нет записей/);
  assert.throws(() => parseBackup(file({ meta: { schema: { version: 2 } } })), /нет записей/);
  assert.throws(() => readBackup(file({ scaleEntries: { a: { weightKg: 1 } } })), /нет записей/);
  assert.throws(() => parseBackup(file({ body: { d: {} } }, { schema: SCHEMA_VERSION + 1 })), /более новой/);
  assert.throws(() => parseBackup(file({ meta: { schema: { version: SCHEMA_VERSION + 1 } }, body: { d: {} } })), /более новой/);
  assert.ok(parseBackup(file({ body: { d: {} } }, { schema: SCHEMA_VERSION })));
});

test('копия: числа для окна восстановления — по новым коллекциям, в старой копии — по прежним', async () => {
  assert.deepEqual(summarize(SAMPLE.data), { workouts: 2, foodDays: 1, body: 3, products: 1 });
  const s = await fullStore();
  const c = summarize(s.snapshot());
  assert.equal(c.foodDays, 1);
  assert.equal(c.workouts, s.ids('workoutLogs').length);
  assert.equal(c.body, s.ids('scaleEntries').length + s.ids('bodyEntries').length);
  assert.ok(c.body >= 3);
  /* миграции прошли, пользователь всё удалил — прежние коллекции не выдаём за нынешние */
  assert.equal(summarize({ meta: { schema: {} }, workouts: { a: {} } }).workouts, 0);
});

test('importAll: повреждённое не попадает в хранилище, при сбое записи всё остаётся как было', async () => {
  const b = memoryBackend({ body: { d1: { weight: 80 } } });
  const s = await createStore(b);
  const r = await s.importAll({ scaleEntries: { a: { weightKg: 80 }, b: { date: '2026-01-01', weightKg: 80 } } });
  assert.equal(r.skipped, 1);
  assert.deepEqual(s.ids('scaleEntries'), ['b']);
  b.write = async () => { throw new Error('quota'); };
  await assert.rejects(s.importAll({ body: { d2: { weight: 1 } } }), /quota/);
  assert.equal(s.get('body', 'd2'), null);
  assert.deepEqual(s.ids('scaleEntries'), ['b']);
});

test('замена данных: нынешние откладываются, «Вернуть как было» возвращает их точно и обратимо', async () => {
  const s = await fullStore();
  const app = { store: s, blobs: memoryBlobs(), afterImport: () => migrate(s) };
  const mine = s.exportAll().data;
  await replaceData(app, { body: { '2030-01-01': { weight: 70 } } });
  const kept = await keptBackup(app.blobs);
  assert.deepEqual(kept.data, mine);
  await replaceData(app, kept.data, { raw: true });
  assert.deepEqual(s.exportAll().data, mine);
  assert.ok((await keptBackup(app.blobs)).data.body['2030-01-01'], 'можно вернуться и к загруженному');
});

test('замена данных: не удалось отложить — ничего не меняется; пустой журнал не затирает отложенное', async () => {
  const s = await createStore(memoryBackend({ body: { d1: { weight: 80 } } }));
  const blobs = memoryBlobs();
  const put = blobs.put;
  blobs.put = async () => { throw new Error('quota'); };
  await assert.rejects(replaceData({ store: s, blobs, afterImport: async () => {} }, { body: { d2: {} } }), (e) => e.keep === true);
  assert.ok(s.get('body', 'd1'));
  /* на запасном localStorage откладывать некуда — восстановление копии всё равно работает */
  const ls = await createStore(Object.assign(memoryBackend({ body: { d1: {} } }), { kind: 'localstorage' }));
  await replaceData({ store: ls, blobs, afterImport: async () => {} }, { body: { d2: {} } });
  assert.ok(ls.get('body', 'd2'));
  blobs.put = put;
  await keepCurrent(s, blobs);
  const before = await blobs.get(PRE_IMPORT_KEY);
  await s.remove('body', 'd1');
  await keepCurrent(s, blobs);
  assert.equal(await blobs.get(PRE_IMPORT_KEY), before);
});

/* ---------- сбои записи, два окна ---------- */

/* «Диск», общий для двух окон */
function disk(initial = {}) {
  const rows = new Map(Object.entries(initial));
  const row = (path, data) => ({ path, col: path.split('/')[0], id: path.split('/')[1], data: JSON.parse(JSON.stringify(data)) });
  return {
    rows, fail: false, kind: 'memory',
    async load() { return [...rows].map(([p, d]) => row(p, d)); },
    async read(paths) { return paths.filter((p) => rows.has(p)).map((p) => row(p, rows.get(p))); },
    async write(puts, dels, clearFirst) {
      if (this.fail) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      if (clearFirst) rows.clear();
      dels.forEach((p) => rows.delete(p));
      puts.forEach((r) => rows.set(r.path, r.data));
    }
  };
}

test('сбой записи: onError вызван, изменение остаётся в памяти и не затирается чтением с диска', async () => {
  const d = disk({ 'days/a': { n: 1 } });
  const errors = [], commits = [];
  const s = await createStore(d, null, { onError: (e) => errors.push(e.message) });
  s.onCommit((m) => commits.push(m));
  d.fail = true;
  await assert.rejects(s.put('days', 'a', { n: 2 }));
  await s.flush();
  assert.deepEqual(errors, ['full']);
  assert.deepEqual(commits, []);
  await s.refresh(['days/a']);
  await s.reload();
  assert.equal(s.get('days', 'a').n, 2, 'из памяти не пропало — можно сохранить копию');
  d.fail = false;
  await s.put('days', 'a', { n: 3 });
  await s.flush();
  assert.deepEqual(commits, [{ paths: ['days/a'] }]);
});

/* Пара каналов вместо BroadcastChannel */
function channels() {
  const all = [];
  return class { constructor() { all.push(this); } postMessage(m) { all.filter((c) => c !== this).forEach((c) => setTimeout(() => c.onmessage({ data: structuredClone(m) }), 0)); } close() {} };
}

test('два окна: записанное в одном видно в другом и не затирается; после замены данных второе не пишет', async () => {
  const d = disk({ 'dayEntries/x': { note: '' } });
  const Channel = channels();
  const a = await createStore(d), b = await createStore(d);
  let reloads = 0;
  connectTabs(a, { Channel, reload: () => {}, delay: 0 });
  connectTabs(b, { Channel, reload: () => { reloads++; }, delay: 0 });
  let seen = 0;
  b.subscribe('dayEntries', () => { seen++; });
  await a.put('dayEntries', 'x', { note: 'обед' });
  await tick();
  assert.equal(b.get('dayEntries', 'x').note, 'обед');
  assert.equal(seen, 1);
  await b.put('dayEntries', 'x', Object.assign({}, b.get('dayEntries', 'x'), { fasting: true }));
  await tick();
  assert.deepEqual(d.rows.get('dayEntries/x'), { note: 'обед', fasting: true });
  await a.remove('dayEntries', 'x');
  await tick();
  assert.equal(b.get('dayEntries', 'x'), null);
  await a.importAll({ body: { d: { weight: 1 } } });
  await tick(); await tick();
  assert.equal(reloads, 1);
  await b.put('dayEntries', 'old', { note: 'черновик' });
  assert.equal(d.rows.has('dayEntries/old'), false);
});

test('возвращение после паузы: перечитываем, только если прошло больше минуты', async () => {
  const d = disk({ 'days/a': { n: 1 }, 'days/gone': { n: 1 } });
  const s = await createStore(d);
  let time = 0, on;
  const doc = { visibilityState: 'visible', addEventListener: (k, f) => { on = f; }, removeEventListener() {} };
  watchReturn(s, { doc, now: () => time });
  const cycle = async (ms) => { doc.visibilityState = 'hidden'; on(); time += ms; doc.visibilityState = 'visible'; on(); await tick(); };
  d.rows.set('days/a', { n: 2 }); d.rows.delete('days/gone'); d.rows.set('days/new', { n: 3 });
  await cycle(30000);
  assert.equal(s.get('days', 'a').n, 1);
  await cycle(61000);
  assert.equal(s.get('days', 'a').n, 2);
  assert.equal(s.get('days', 'gone'), null);
  assert.equal(s.get('days', 'new').n, 3);
});

test('перечитывание не откатывает то, что записано, пока шло чтение', async () => {
  const d = disk({ 'days/a': { n: 1 } });
  const s = await createStore(d);
  let release;
  const load = d.load.bind(d);
  d.load = async () => { const old = await load(); await new Promise((r) => { release = r; }); return old; };
  const p = s.reload();
  await tick();
  await s.put('days', 'a', { n: 5 });
  await s.put('days', 'b', { n: 6 });
  release(); await p;
  assert.equal(s.get('days', 'a').n, 5);
  assert.equal(s.get('days', 'b').n, 6);
});

/* ---------- открытие базы ---------- */

function fakeLocalStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('открытие: разовый сбой переживаем повтором, постоянный — ошибка, а не пустой журнал', async () => {
  globalThis.localStorage = fakeLocalStorage();
  try {
    let n = 0;
    const flaky = () => ({ kind: 'indexeddb', load: async () => { if (++n < 3) throw new Error('нет'); return [{ path: 'days/a', col: 'days', id: 'a', data: {} }]; } });
    const r = await defaultBackend({ pauses: [0, 0], idb: flaky, hasIdb: true });
    assert.equal(r.backend.kind, 'indexeddb');
    assert.equal(r.rows.length, 1);
    const dead = () => ({ load: async () => { throw new Error('сломано'); } });
    await assert.rejects(defaultBackend({ pauses: [0, 0], idb: dead, hasIdb: true }), /сломано/);
    /* IndexedDB уже работала: старое запасное хранилище неактуально */
    localStorage.setItem('journal.docs.v1', JSON.stringify({ days: { z: {} } }));
    await assert.rejects(defaultBackend({ pauses: [], idb: dead, hasIdb: true }), /сломано/);
  } finally { delete globalThis.localStorage; }
});

test('открытие: localStorage — только без IndexedDB или если данные уже там', async () => {
  try {
    const dead = () => ({ load: async () => { throw new Error('сломано'); } });
    globalThis.localStorage = fakeLocalStorage({ 'journal.docs.v1': JSON.stringify({ days: { z: { n: 1 } } }) });
    assert.equal((await defaultBackend({ pauses: [], idb: dead, hasIdb: true })).rows.length, 1);
    globalThis.localStorage = fakeLocalStorage();
    assert.equal((await defaultBackend({ hasIdb: false })).backend.kind, 'localstorage');
  } finally { delete globalThis.localStorage; }
});

test('IndexedDB: порванное соединение открывается заново, запись повторяется один раз', async () => {
  const stored = new Map();
  const conns = [];
  let breakNext = 0;
  globalThis.indexedDB = {
    open() {
      const rq = {};
      setTimeout(() => {
        const db = {
          closed: false, close() { this.closed = true; },
          transaction() {
            if (this.closed || breakNext-- > 0) throw Object.assign(new Error('The database connection is closing'), { name: 'InvalidStateError' });
            const tx = {};
            tx.objectStore = () => ({ put: (r) => stored.set(r.path, r), delete: (p) => stored.delete(p), clear: () => stored.clear() });
            setTimeout(() => tx.oncomplete(), 0);
            return tx;
          }
        };
        conns.push(db); rq.result = db; rq.onsuccess();
      }, 0);
      return rq;
    }
  };
  try {
    const b = idbBackend('fake');
    const put = (id) => b.write([{ path: 'days/' + id, data: {} }], [], false);
    await put('a');
    conns[0].close();
    await put('b');
    assert.equal(conns.length, 2);
    conns[1].onclose();
    await put('c');
    assert.equal(conns.length, 3);
    assert.deepEqual([...stored.keys()], ['days/a', 'days/b', 'days/c']);
    breakNext = 2; /* не помогло и со второго раза — ошибка вызывающему */
    await assert.rejects(put('d'), /closing/);
  } finally { delete globalThis.indexedDB; }
});

test('артефакт: после паузы видны правки и удаления с другого устройства', async () => {
  const { artifactBackend } = await import('../../web/src/data/artifact-backend.js');
  const cols = new Map([['days', new Map([['a', { n: 1 }], ['b', { n: 1 }]])]]);
  const snap = (id, d) => ({ id, exists: d != null, data: () => d });
  const db = { collection: (c) => ({
    doc: (id) => ({ get: async () => snap(id, cols.get(c) && cols.get(c).get(id)) }),
    limit: () => ({ get: async () => ({ docs: [...(cols.get(c) || [])].map(([id, d]) => snap(id, d)) }) })
  }) };
  const s = await createStore(artifactBackend(db, { retryDelay: 0 }));
  cols.get('days').set('a', { n: 2 });
  cols.get('days').delete('b');
  assert.deepEqual(await s.reload(), ['days']);
  assert.equal(s.get('days', 'a').n, 2);
  assert.equal(s.get('days', 'b'), null);
});
