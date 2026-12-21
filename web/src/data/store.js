/* Хранилище документов на телефоне.
   Коллекции { id: документ } живут в памяти, диск (IndexedDB, иначе localStorage) догоняет.
   Новый код пользуется get / list / put / remove / batch / subscribe,
   старый журнал (web/app.js) — doc(path).set/delete и collection(col).onSnapshot. */

import { MODELS } from './repos/index.js';
import { SCHEMA_VERSION } from './migrations.js';
import { t } from '../i18n/index.js';

const DB_NAME = 'journal';
const OS = 'docs';
const LS_KEY = 'journal.docs.v1';

/* Коллекции старого журнала: их показывает окно восстановления копии */
export const LEGACY_COLLECTIONS = ['workouts', 'body', 'templates', 'days', 'food', 'foods', 'settings', 'i18n'];

function clone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }

function freeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.keys(o).forEach((k) => freeze(o[k]));
  }
  return o;
}

/* ---------- места хранения ---------- */

/* Одна база на всё: документы (docs) и файлы — фото прогресса (blobs). Версия 2 добавила blobs. */
const DB_VERSION = 2;
const BLOBS = 'blobs';
const opened = {};
export function openJournalDb(name = DB_NAME) {
  if (opened[name]) return opened[name];
  opened[name] = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
    let rq;
    try { rq = indexedDB.open(name, DB_VERSION); }
    catch (e) { delete opened[name]; reject(e); return; }
    rq.onupgradeneeded = () => {
      const db = rq.result;
      if (!db.objectStoreNames.contains(OS)) db.createObjectStore(OS, { keyPath: 'path' });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
    };
    rq.onsuccess = () => {
      const db = rq.result;
      /* новая версия приложения в другой вкладке обновляет базу — освобождаем её */
      db.onversionchange = () => { db.close(); delete opened[name]; };
      /* система закрыла соединение (iOS после долгого фона) — при следующем обращении откроем заново */
      db.onclose = () => { delete opened[name]; };
      resolve(db);
    };
    rq.onerror = () => { delete opened[name]; reject(rq.error); };
    rq.onblocked = () => { delete opened[name]; reject(new Error('blocked')); };
  });
  return opened[name];
}

/* Соединение порвано или транзакция прервана системой: имеет смысл открыть базу заново и повторить */
const BROKEN = ['InvalidStateError', 'UnknownError', 'AbortError', 'TransactionInactiveError'];

/* fn(db) с одной повторной попыткой на новом соединении. Транзакция атомарна, повтор безопасен. */
async function withDb(name, fn) {
  const first = openJournalDb(name);
  const db = await first;
  try { return await fn(db); }
  catch (e) {
    if (!e || !BROKEN.includes(e.name)) throw e;
    if (opened[name] === first) delete opened[name];
    try { db.close(); } catch (x) { /* уже закрыта */ }
    return fn(await openJournalDb(name));
  }
}

function aborted(tx) { return tx.error || Object.assign(new Error('aborted'), { name: 'AbortError' }); }

/* Одна транзакция: fn получает objectStore, результат — после её завершения */
function inTx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(aborted(tx));
  });
}

export function idbBackend(name = DB_NAME) {
  return {
    kind: 'indexeddb',
    async load() {
      const rows = await withDb(name, (db) => inTx(db, OS, 'readonly', (os) => os.getAll()));
      return rows || [];
    },
    /* Отдельные документы — чтобы подхватить записанное другим окном; чего нет в ответе, то удалено */
    read(paths) {
      return withDb(name, (db) => {
        const out = [];
        return inTx(db, OS, 'readonly', (os) => {
          paths.forEach((p) => { const rq = os.get(p); rq.onsuccess = () => { if (rq.result) out.push(rq.result); }; });
          return out;
        });
      });
    },
    write(puts, dels, clearFirst) {
      return withDb(name, (db) => inTx(db, OS, 'readwrite', (os) => {
        if (clearFirst) os.clear();
        dels.forEach((p) => os.delete(p));
        puts.forEach((r) => os.put(r));
      }));
    }
  };
}

/* Файлы (фото): put / get / remove по id. В резервную копию не попадают. */
export function idbBlobs(name = DB_NAME) {
  const run = (mode, fn) => withDb(name, (db) => new Promise((resolve, reject) => {
    const tx = db.transaction(BLOBS, mode);
    const rq = fn(tx.objectStore(BLOBS));
    tx.oncomplete = () => resolve(rq && rq.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(aborted(tx));
  }));
  return {
    persistent: true,
    put: (id, blob) => run('readwrite', (os) => os.put(blob, id)).then(() => id),
    get: (id) => run('readonly', (os) => os.get(id)).then((b) => b || null),
    remove: (id) => run('readwrite', (os) => os.delete(id)),
    keys: () => run('readonly', (os) => os.getAllKeys())
  };
}

export function memoryBlobs() {
  const m = new Map();
  return {
    persistent: false,
    put: async (id, blob) => { m.set(id, blob); return id; },
    get: async (id) => m.get(id) || null,
    remove: async (id) => { m.delete(id); },
    keys: async () => [...m.keys()]
  };
}

export function localStorageBackend(key = LS_KEY) {
  let mem = {};
  const fetchAll = () => { const raw = localStorage.getItem(key); mem = raw ? JSON.parse(raw) : {}; };
  const rowOf = (col, id) => ({ path: col + '/' + id, col, id, data: mem[col][id] });
  const split = (p) => { const i = p.indexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  return {
    kind: 'localstorage',
    async load() {
      fetchAll();
      const rows = [];
      Object.keys(mem).forEach((col) => Object.keys(mem[col] || {}).forEach((id) => rows.push(rowOf(col, id))));
      return rows;
    },
    async read(paths) {
      fetchAll();
      return paths.map(split).filter(([c, id]) => mem[c] && Object.prototype.hasOwnProperty.call(mem[c], id)).map(([c, id]) => rowOf(c, id));
    },
    async write(puts, dels, clearFirst) {
      if (clearFirst) mem = {};
      dels.forEach((p) => { const [c, id] = split(p); if (mem[c]) delete mem[c][id]; });
      puts.forEach((r) => { (mem[r.col] = mem[r.col] || {})[r.id] = r.data; });
      localStorage.setItem(key, JSON.stringify(mem));
    }
  };
}

/* Для тестов и предпросмотра: всё только в памяти */
export function memoryBackend(initial = {}) {
  const rows = [];
  Object.keys(initial).forEach((col) => Object.keys(initial[col] || {}).forEach((id) => rows.push({ path: col + '/' + id, col, id, data: clone(initial[col][id]) })));
  return {
    kind: 'memory',
    writes: 0,
    async load() { return rows; },
    async write() { this.writes++; }
  };
}

/* Отметка «IndexedDB на этом телефоне работала»: после неё старые данные запасного хранилища уже неактуальны */
const IDB_OK = 'journal.idbOk';

function hasFallbackData() {
  try {
    if (localStorage.getItem(IDB_OK)) return false;
    const o = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    return !!o && Object.keys(o).some((c) => o[c] && Object.keys(o[c]).length);
  } catch (e) { return false; }
}

/* Открыть хранилище телефона. Разовый сбой IndexedDB не должен показать пустой журнал:
   пробуем несколько раз, а на localStorage переходим, только если IndexedDB нет совсем или данные уже там.
   Иначе — ошибка (экран с кнопкой «Повторить»). */
export async function defaultBackend({ pauses = [200, 600], idb = () => idbBackend(), hasIdb = typeof indexedDB !== 'undefined' } = {}) {
  let error = new Error('no indexedDB');
  for (let i = 0; hasIdb && i <= pauses.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, pauses[i - 1]));
    try {
      const backend = idb(), rows = await backend.load();
      try { localStorage.setItem(IDB_OK, '1'); } catch (e) { /* не страшно */ }
      return { backend, rows };
    } catch (e) { error = e; }
  }
  if (hasIdb && !hasFallbackData()) throw error;
  const backend = localStorageBackend();
  return { backend, rows: await backend.load() };
}

/* ---------- само хранилище ---------- */

/* onError(e) — запись на диск не удалась (в памяти изменение остаётся, его можно сохранить копией) */
export async function createStore(backend, preloaded, { onError = null } = {}) {
  const rows = preloaded || await backend.load();
  const mem = {};
  rows.forEach((r) => { (mem[r.col] = mem[r.col] || {})[r.id] = freeze(r.data); });

  const subs = new Set();
  const versions = {};
  let pending = null;
  let chain = Promise.resolve();

  function notify(cols) {
    if (!pending) {
      pending = new Set();
      setTimeout(() => {
        const changed = pending; pending = null;
        subs.forEach((s) => {
          if (!s.cols || s.cols.some((c) => changed.has(c))) {
            try { s.cb(changed); } catch (e) { console.error(e); }
          }
        });
      }, 0);
    }
    cols.forEach((c) => { pending.add(c); versions[c] = (versions[c] || 0) + 1; });
  }

  const commits = new Set();
  const failed = new Set();   /* пути, не дошедшие до диска: чтение с диска их не затирает */
  const watching = new Set(); /* изменения за время чтения с диска */
  let frozen = false;

  function emit(msg) { commits.forEach((cb) => { try { cb(msg); } catch (e) { console.error(e); } }); }

  /* Записи на диск идут строго по очереди */
  function persist(puts, dels, clearFirst) {
    const paths = puts.map((r) => r.path).concat(dels);
    watching.forEach((set) => paths.forEach((x) => set.add(x)));
    const p = chain.then(() => (frozen ? undefined : backend.write(puts, dels, clearFirst)));
    chain = p.then(() => {
      if (clearFirst) failed.clear(); else paths.forEach((x) => failed.delete(x));
      if (!frozen) emit(clearFirst ? { replaced: true } : { paths });
    }, (e) => {
      if (clearFirst) return; /* о неудачном восстановлении копии сообщает вызвавший */
      paths.forEach((x) => failed.add(x));
      if (onError) { try { onError(e); } catch (x) { console.error(x); } }
    });
    return p;
  }

  /* Заменить в памяти то, что на диске изменил кто-то другой. read() → [{ path, data }] или null («не верить»).
     paths == null — сверить всё. Свои свежие и не сохранившиеся изменения не трогаем. */
  function pull(read, paths) {
    const touched = new Set();
    watching.add(touched);
    return chain.then(read).then((rows) => {
      if (!rows || frozen) return [];
      const disk = new Map(rows.map((r) => [r.path, r.data]));
      let all = paths;
      if (!all) {
        all = new Set(disk.keys());
        Object.keys(mem).forEach((c) => Object.keys(mem[c]).forEach((id) => all.add(c + '/' + id)));
      }
      const cols = new Set();
      all.forEach((path) => {
        if (touched.has(path) || failed.has(path)) return;
        const i = path.indexOf('/'), c = path.slice(0, i), id = path.slice(i + 1);
        const cur = store.get(c, id), next = disk.get(path);
        if (next === undefined) { if (cur === null) return; delete mem[c][id]; }
        else {
          if (cur !== null && JSON.stringify(cur) === JSON.stringify(next)) return;
          (mem[c] = mem[c] || {})[id] = freeze(clone(next));
        }
        cols.add(c);
      });
      if (cols.size) notify([...cols]);
      return [...cols];
    }).finally(() => watching.delete(touched));
  }

  function applyOps(ops) {
    const puts = [], dels = [], cols = new Set();
    ops.forEach((o) => {
      if (!o.col || o.id == null || String(o.id) === '') throw new Error('store: нужна коллекция и id');
      const id = String(o.id), path = o.col + '/' + id;
      cols.add(o.col);
      if (o.op === 'remove') {
        if (mem[o.col]) delete mem[o.col][id];
        dels.push(path);
      } else {
        const data = clone(o.data);
        (mem[o.col] = mem[o.col] || {})[id] = freeze(clone(data));
        puts.push({ path, col: o.col, id, data });
      }
    });
    notify([...cols]);
    return persist(puts, dels, false);
  }

  const store = {
    kind: backend.kind,
    get(col, id) { const m = mem[col]; return m && Object.prototype.hasOwnProperty.call(m, id) ? m[id] : null; },
    /* Документы коллекции (замороженные объекты — менять через копию) */
    map(col) { return mem[col] || {}; },
    list(col) { const m = mem[col] || {}; return Object.keys(m).map((id) => m[id]); },
    ids(col) { return Object.keys(mem[col] || {}); },
    /* Растёт при каждом изменении коллекции — для кэширования индексов */
    version(col) { return versions[col] || 0; },
    collections() { return Object.keys(mem).filter((c) => Object.keys(mem[c]).length); },
    put(col, id, data) { return applyOps([{ op: 'put', col, id, data }]); },
    remove(col, id) { return applyOps([{ op: 'remove', col, id }]); },
    batch(ops) { return ops.length ? applyOps(ops) : Promise.resolve(); },
    /* cb(changedCols) вызывается один раз за такт после изменений */
    subscribe(cols, cb) {
      const s = { cols: cols == null ? null : [].concat(cols), cb };
      subs.add(s);
      return () => subs.delete(s);
    },
    flush() { return chain; },
    /* cb({ paths } | { replaced: true }) — после удачной записи на диск */
    onCommit(cb) { commits.add(cb); return () => commits.delete(cb); },
    /* Перечитать документы, записанные другим окном */
    refresh(paths) { return backend.read ? pull(() => backend.read(paths), paths) : Promise.resolve([]); },
    /* Перечитать всё хранилище (артефакт после паузы); при неполном или неподтверждённом чтении не меняем ничего */
    reload() {
      return pull(() => backend.load().then((rows) => (backend.unconfirmed || (backend.truncated && backend.truncated.length) ? null : rows)), null);
    },
    /* Данные заменены в другом окне: до перезагрузки это окно ничего не пишет */
    freeze() { frozen = true; },
    unconfirmed() { return !!backend.unconfirmed; },
    /* Всё содержимое без копирования — только читать */
    snapshot() { return mem; },
    isEmpty(cols = ['workouts', 'body', 'templates', 'days', 'food', 'foods', 'foodEntries', 'foodItems', 'scaleEntries', 'workoutLogs', 'workoutPlans', 'stepsEntries']) {
      return cols.every((c) => !Object.keys(mem[c] || {}).length);
    },
    counts(data, cols = LEGACY_COLLECTIONS) {
      const d = data || mem, o = {};
      cols.forEach((c) => { o[c] = d[c] ? Object.keys(d[c]).length : 0; });
      return o;
    },
    /* Резервная копия: { app, format, schema, exportedAt, data: { col: { id: doc } } } */
    exportAll() {
      const data = {};
      Object.keys(mem).forEach((c) => { if (Object.keys(mem[c]).length) data[c] = clone(mem[c]); });
      const meta = mem.meta && mem.meta.schema;
      return { app: 'journal', format: 2, schema: meta ? meta.version : 1, exportedAt: new Date().toISOString(), data };
    },
    /* Заменяет всё содержимое. Повреждённые документы пропускаются (raw: true — без проверки, для отката). */
    async importAll(data, { raw = false } = {}) {
      const clean = raw ? { data: data || {}, skipped: 0 } : cleanBackup(data);
      const puts = [], cols = new Set(Object.keys(mem)), before = Object.assign({}, mem);
      Object.keys(mem).forEach((c) => { mem[c] = {}; });
      Object.keys(clean.data).forEach((col) => {
        const m = clean.data[col];
        if (!m || typeof m !== 'object' || Array.isArray(m)) return;
        Object.keys(m).forEach((id) => {
          if (!m[id] || typeof m[id] !== 'object') return;
          (mem[col] = mem[col] || {})[id] = freeze(clone(m[id]));
          puts.push({ path: col + '/' + id, col, id, data: clone(m[id]) });
          cols.add(col);
        });
      });
      notify([...cols]);
      try { await persist(puts, [], true); }
      catch (e) {
        /* на телефоне запись атомарна — на диске всё по-старому, возвращаем и в памяти.
           В артефакте часть документов уже могла записаться, там память не откатываем. */
        if (backend.kind !== 'artifact') {
          Object.keys(mem).forEach((c) => { delete mem[c]; });
          Object.assign(mem, before);
          notify([...cols]);
        }
        throw e;
      }
      return { skipped: clean.skipped };
    }
  };
  return store;
}

/* ---------- резервная копия ---------- */

const BY_COLLECTION = new Map(MODELS.map((m) => [m.collection, m]));
const SERVICE = ['meta', '_sys'];

/* Документ известной коллекции: годный — как есть; с неверными или пропущенными полями — исправляем
   только эти поля; не поддающийся исправлению (или без даты, по которой всё сортируется) — null */
function repair(model, raw, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    for (const k of ['date', 'validFrom']) {
      const fl = model.fields[k];
      if (fl && fl.validate(null) && fl.validate(raw[k])) return null;
    }
    const norm = model.normalize(Object.assign({}, raw, { id: raw.id || id }));
    const doc = Object.assign({}, raw);
    Object.keys(model.fields).forEach((k) => {
      if (raw[k] === undefined ? norm[k] != null : model.fields[k].validate(raw[k])) doc[k] = norm[k];
    });
    return model.validate(doc).length ? null : doc;
  } catch (e) { return null; }
}

/* { data, skipped }: известные коллекции проверены моделями, неизвестные сохраняются как есть */
export function cleanBackup(data) {
  const out = {};
  let skipped = 0;
  Object.keys(data || {}).forEach((col) => {
    const m = data[col], model = BY_COLLECTION.get(col);
    if (!m || typeof m !== 'object' || Array.isArray(m)) { skipped++; return; }
    Object.keys(m).forEach((id) => {
      const doc = model ? repair(model, m[id], id) : (m[id] && typeof m[id] === 'object' ? m[id] : null);
      if (doc) (out[col] = out[col] || {})[id] = doc; else skipped++;
    });
  });
  return { data: out, skipped };
}

export function hasRecords(data) {
  return Object.keys(data || {}).some((c) => !SERVICE.includes(c) && data[c] && Object.keys(data[c]).length > 0);
}

/* Понятные числа для окна восстановления: тренировки, дни питания, взвешивания и замеры, продукты.
   После миграций верим новым коллекциям, в копии старого журнала — прежним. */
export function summarize(data) {
  const d = data || {};
  const ids = (c) => Object.keys(d[c] || {});
  const migrated = !!(d.meta && d.meta.schema);
  const pick = (fresh, old) => (migrated ? fresh : old || fresh);
  const days = new Set(ids('foodEntries').map((id) => d.foodEntries[id].date));
  return {
    workouts: pick(ids('workoutLogs').length, ids('workouts').length),
    foodDays: pick(days.size, ids('food').length),
    body: pick(ids('scaleEntries').length + ids('bodyEntries').length, ids('body').length),
    products: pick(ids('foodItems').length, ids('foods').length)
  };
}

/* Проверка файла резервной копии; возвращает data или бросает понятную ошибку */
export function parseBackup(text) {
  let o;
  try { o = JSON.parse(text); } catch (e) { throw new Error(t('data.notJson')); }
  const data = o && o.app === 'journal' && o.data ? o.data : null;
  if (!data || typeof data !== 'object') throw new Error(t('data.noData'));
  const meta = data.meta && data.meta.schema;
  if (Math.max(Number(o.schema) || 0, Number(meta && meta.version) || 0) > SCHEMA_VERSION) throw new Error(t('data.newer'));
  if (!hasRecords(data)) throw new Error(t('data.empty'));
  return data;
}

/* Всё, что нужно окну восстановления: проверенные данные, число пропущенных записей и дата копии */
export function readBackup(text) {
  const { data, skipped } = cleanBackup(parseBackup(text));
  if (!hasRecords(data)) throw new Error(t('data.empty'));
  const at = Date.parse(JSON.parse(text).exportedAt);
  return { data, skipped, exportedAt: isFinite(at) ? new Date(at) : null };
}
