/* Поиск продуктов: свои (продукты, рецепты) + Open Food Facts + USDA, объединённая выдача.
   Найденное в интернете сохраняется в свои продукты при выборе (кэш). */
import { offSearchLocal, offProduct, stripMeta } from './off.js';
import { usdaSearch } from './usda.js';
import { cachedJson, offBudget } from './cache.js';
import { rankOff } from './rank.js';
import { synonymsFor, basicKey } from './basic.js';
import { prepare, rank } from './match.js';
import { recipeTotals, recipePer100 } from '../../domain/nutrition.js';
import { barcodeVariants } from '../barcode.js';

const USDA_KEY = 'journal.usdaKey';
export function getUsdaKey() { try { return localStorage.getItem(USDA_KEY) || ''; } catch (e) { return ''; } }
export function setUsdaKey(k) { try { if (k) localStorage.setItem(USDA_KEY, k); else localStorage.removeItem(USDA_KEY); } catch (e) { /* приватный режим */ } }

/* Ключи поиска по документу: документы неизменяемые, поэтому ключ считается один раз; у базовых продуктов — с синонимами таблицы */
const keys = new WeakMap();
function keyOf(doc) {
  const full = doc.source === 'basic' && basicKey(doc.sourceId);
  if (full) return full;
  if (!keys.has(doc)) keys.set(doc, prepare({ name: doc.name, other: doc.brand ? [doc.brand] : [] }));
  return keys.get(doc);
}
/* Подбор документов с названием по формам слов: «яйца» находит «Яйцо куриное» */
export function matchDocs(docs, q, opts) { return rank(docs.map((doc) => ({ key: keyOf(doc), doc })), q, opts).map((x) => x.doc); }

/* Свои продукты и рецепты, подходящие под запрос; пустой запрос — недавние */
export function searchLocal(repos, q, { limit = 40 } = {}) {
  const all = repos.food.list((f) => !f.archived).map((doc) => ({ kind: 'food', doc })).concat(repos.recipe.list((r) => !r.archived).map((doc) => ({ kind: 'recipe', doc })));
  const recent = (a, b) => (b.doc.lastUsedAt || '').localeCompare(a.doc.lastUsedAt || '') || a.doc.name.localeCompare(b.doc.name);
  if (!String(q || '').trim()) return all.sort(recent).slice(0, limit);
  return rank(all.map((x) => Object.assign({ key: keyOf(x.doc) }, x)), q, { limit: 1000 }).sort((a, b) => b.score - a.score || recent(a, b)).slice(0, limit).map(({ kind, doc }) => ({ kind, doc }));
}

/* Рецепт как строка выдачи: ккал на 100 г готового */
export function recipeSummary(repos, recipe) {
  const resolve = (kind, id) => (kind === 'recipe' ? repos.recipe.get(id) : repos.food.get(id));
  try { const t = recipeTotals(recipe, resolve); return { totals: t, per100: recipePer100(t) }; }
  catch (e) { return { totals: { nutrients: {}, weight: 0, missing: [] }, per100: {}, error: e.message }; }
}

async function getJson(url, { fetch: f = fetch, signal } = {}) {
  const r = await f(url, { signal, headers: { Accept: 'application/json' } });
  if (!r.ok) throw Object.assign(new Error('OFF ' + r.status), { code: r.status === 429 ? 'rate_limited' : 'http' });
  return r.json();
}

/* Поиск в интернете по кнопке: Open Food Facts (Армения и Россия, названия по-русски и по-армянски, синонимы из
   встроенной таблицы, ответы кэшируются на 7 дней, не больше 8 запросов в минуту) и USDA (со своим ключом).
   { off: [...], usda: [...], errors: { off?, usda? }, cached, strategy }; уже сохранённые продукты — отбрасываются. */
export async function searchOnline(repos, q, { usdaKey = getUsdaKey(), signal, fetch: f, budget = offBudget, cache = cachedJson, terms } = {}) {
  const have = new Set(repos.food.list().filter((x) => x.sourceId).map((x) => x.source + ':' + x.sourceId));
  const opts = { signal, fetch: f };
  let cached = true;
  const load = async (url) => {
    const r = await cache(url, (u) => {
      if (!budget.allow('off')) throw Object.assign(new Error('OFF: слишком много запросов'), { code: 'rate_limited' });
      return getJson(u, opts);
    });
    if (!r.cached) cached = false;
    return r.data;
  };
  const synonyms = terms || synonymsFor(q);
  const [off, usda] = await Promise.allSettled([offSearchLocal(q, Object.assign({ terms: synonyms, load }, opts)), usdaKey ? usdaSearch(q, Object.assign({ key: usdaKey }, opts)) : Promise.resolve([])]);
  const fresh = (list) => list.filter((x) => !have.has(x.source + ':' + x.sourceId));
  return {
    off: off.status === 'fulfilled' ? rankOff(fresh(off.value.items), q) : [],
    usda: usda.status === 'fulfilled' ? fresh(usda.value) : [],
    errors: { off: off.status === 'rejected' ? off.reason : null, usda: usda.status === 'rejected' ? usda.reason : null },
    cached: off.status === 'fulfilled' && cached,
    strategy: off.status === 'fulfilled' ? off.value.strategy : null
  };
}

/* Сохранить найденный продукт в свои (или вернуть уже сохранённый) */
export async function saveOnlineFood(repos, food) {
  const same = repos.food.list((x) => x.source === food.source && x.sourceId && x.sourceId === food.sourceId)[0];
  if (same) return same;
  return repos.food.create(Object.assign(stripMeta(food), { lastUsedAt: new Date().toISOString() }));
}
export { loadBasic, basicCache, searchBasic, saveBasicFood, savedBasicIds, basicToFood } from './basic.js';

/* Продукт по штрихкоду: свой → Open Food Facts (с сохранением) → null */
export async function findBarcode(repos, code, opts = {}) {
  const vs = barcodeVariants(code);
  if (!vs.length) return null;
  for (const c of vs) { const own = repos.food.byBarcode(c); if (own) return own; }
  for (const c of vs) {
    const off = await offProduct(c, opts);
    if (off) return saveOnlineFood(repos, off);
  }
  return null;
}
