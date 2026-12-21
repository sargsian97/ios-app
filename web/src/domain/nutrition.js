/* Питание: чистые функции для порций, рецептов, записей дневника и итогов дня.
   Нутриенты продукта хранятся на food.base.amount (обычно 100 г); запись дневника — снимок итога. */
import { scaleNutrients, addNutrients, roundNutrients } from '../data/models/nutrients.js';
import { KCAL_PER_G } from './calc/constants.js';

/* В чём меряется продукт: 'g', 'ml' или 'piece' (калории известны на штуку, вес — нет) */
export function baseUnit(food) {
  const u = food && food.base && food.base.unit;
  return u === 'ml' || u === 'piece' ? u : 'g';
}

/* Порции, которыми можно пользоваться: с известным весом. У штучного продукта порций нет — он сам порция. */
export function usableServings(food) {
  if (!food || baseUnit(food) === 'piece') return [];
  return (food.servings || []).filter((s) => s && s.id && s.amount > 0);
}

/* Сколько базовых единиц (г, мл или штук) в выбранной порции: servingId '' или 'g'/'ml' — сами единицы.
   Порция без веса ничего не весит: раньше «2 шт» неизвестного веса молча превращались в 2 грамма. */
export function servingAmount(food, servingId, quantity) {
  const q = Number(quantity);
  if (!(q >= 0)) return 0;
  if (!servingId || servingId === 'g' || servingId === 'ml') return q;
  const s = usableServings(food).find((x) => x.id === servingId);
  return s ? s.amount * q : 0;
}

/* Название порции без единицы в начале: «1 шт» → «шт», «1 яйцо» → «яйцо» */
export function servingUnit(label) {
  return String(label || '').trim().replace(/^1\s+/, '');
}

/* Порция, которую считают штуками: «1 шт», «ломтик», «зубчик»… Стаканы, ложки и тарелки — это объём, их удобнее в граммах. */
const COUNTED = /^(1\s|шт|штук|ломтик|кусок|кусоч|долька|зубчик|лист|шарик|батончик|плитка|банка|бутылк|пачка|стебель|блин|яйц)/i;
export function isCounted(serving) {
  return !!serving && COUNTED.test(String(serving.label || '').trim());
}

/* Нутриенты продукта на количество в базовых единицах */
export function foodNutrients(food, amount) {
  const base = food && food.base && food.base.amount > 0 ? food.base.amount : 100;
  const a = Number(amount);
  if (!(a >= 0) || !food) return {};
  return roundNutrients(scaleNutrients(food.nutrients || {}, a / base), 2);
}

/* Итог рецепта: { nutrients, rawWeight, weight } — weight = вес готового (если указан) или сырой.
   resolve(kind, id) возвращает продукт или рецепт; вложенные рецепты считаются рекурсивно,
   цикл (рецепт в самом себе через другие) — ошибка. */
export function recipeTotals(recipe, resolve, seen = new Set()) {
  if (!recipe) return { nutrients: {}, rawWeight: 0, weight: 0, missing: [] };
  if (seen.has(recipe.id)) throw new Error('рецепт входит сам в себя: ' + recipe.name);
  const path = new Set(seen); path.add(recipe.id);
  let nutrients = {}, rawWeight = 0, unweighed = false;
  const missing = [];
  (recipe.ingredients || []).forEach((ing) => {
    const amount = Number(ing.amount) || 0;
    const doc = ing.ref && ing.ref.id ? resolve(ing.ref.kind, ing.ref.id) : null;
    /* штучный ингредиент: калории известны, вес — нет, поэтому вес блюда без «веса готового» посчитать нельзя.
       Так же с вложенным рецептом, который записан порциями (amount пуст) */
    const portions = doc && ing.ref.kind === 'recipe' && !(amount > 0) ? Number(ing.quantity) || 0 : 0;
    if (doc && ing.ref.kind === 'food' && baseUnit(doc) === 'piece' || portions) unweighed = true; else rawWeight += amount;
    if (!doc) { missing.push(ing.name || (ing.ref && ing.ref.id) || '?'); return; }
    if (ing.ref.kind === 'recipe') {
      const sub = recipeTotals(doc, resolve, path);
      missing.push(...sub.missing);
      if (portions) nutrients = addNutrients(nutrients, recipePortion(doc, sub, { servings: portions }));
      else if (sub.weight > 0) nutrients = addNutrients(nutrients, scaleNutrients(sub.nutrients, amount / sub.weight));
    } else {
      nutrients = addNutrients(nutrients, foodNutrients(doc, amount));
    }
  });
  const weight = recipe.cookedWeight > 0 ? recipe.cookedWeight : unweighed ? 0 : rawWeight;
  return { nutrients: roundNutrients(nutrients, 2), rawWeight, weight, missing, unweighed };
}

/* Нутриенты части рецепта: по порциям (servings) или по граммам готового блюда (grams) */
export function recipePortion(recipe, totals, { servings, grams } = {}) {
  if (grams != null) {
    if (!(totals.weight > 0)) return {};
    return roundNutrients(scaleNutrients(totals.nutrients, Number(grams) / totals.weight), 2);
  }
  const per = recipe.servings > 0 ? recipe.servings : 1;
  return roundNutrients(scaleNutrients(totals.nutrients, (Number(servings) || 0) / per), 2);
}

/* Рецепт как продукт на 100 г готового — для поиска и карточки */
export function recipePer100(totals) {
  if (!(totals.weight > 0)) return {};
  return roundNutrients(scaleNutrients(totals.nutrients, 100 / totals.weight), 2);
}

/* Итог дня. Ручной итог (dayEntry.manualTotals) заменяет сумму записей по тем ключам, что заданы. */
export function dayTotals(entries, dayEntry) {
  let sum = {};
  (entries || []).forEach((e) => { sum = addNutrients(sum, e.nutrients); });
  sum = roundNutrients(sum, 2);
  const manual = dayEntry && dayEntry.manualTotals;
  if (manual && Object.keys(manual).length) return Object.assign({}, sum, manual, { manual: true });
  return sum;
}

/* Час записи (0–23) по времени 'ЧЧ:ММ' */
export function entryHour(e) {
  const h = Number(String(e && e.time || '12:00').slice(0, 2));
  return h >= 0 && h <= 23 ? h : 12;
}

/* Приём пищи по времени: до 4 утра — перекус, завтрак до 11, обед до 16, ужин до 21, иначе перекус. Явный meal важнее. */
export function mealOf(e) {
  if (e && ['b', 'l', 'd', 's'].includes(e.meal)) return e.meal;
  const h = entryHour(e);
  return h < 4 ? 's' : h < 11 ? 'b' : h < 16 ? 'l' : h < 21 ? 'd' : 's';
}

/* Часы для таймлайна: видимый диапазон плюс часы, где есть записи; hideEmpty — только с записями */
export function timelineHours(entries, { startHour = 6, endHour = 23, hideEmpty = false } = {}) {
  const busy = new Set((entries || []).map(entryHour));
  const hours = [];
  for (let h = 0; h < 24; h++) {
    const inRange = startHour <= endHour ? h >= startHour && h <= endHour : h >= startHour || h <= endHour;
    if (busy.has(h) || (!hideEmpty && inRange)) hours.push(h);
  }
  return hours.map((h) => ({ hour: h, entries: (entries || []).filter((e) => entryHour(e) === h) }));
}

/* Записи для копирования на другие даты: новые id, та же еда; time — новое время или прежнее */
export function copyEntries(entries, dates, { time, newId }) {
  const out = [];
  [].concat(dates).forEach((date) => {
    entries.forEach((e) => {
      const c = Object.assign({}, e, { id: newId(), date, time: time || e.time });
      delete c.createdAt; delete c.updatedAt;
      out.push(c);
    });
  });
  return out;
}

/* Перенос: та же запись, новая дата и/или время */
export function moveEntries(entries, date, { time } = {}) {
  return entries.map((e) => Object.assign({}, e, { date: date || e.date, time: time || e.time }));
}

/* Последние уникальные продукты из дневника (для «Истории»): по ссылке, с последним количеством */
export function recentItems(entries, { limit = 30 } = {}) {
  const seen = new Map();
  entries.slice().sort((a, b) => (b.date + b.time + (b.createdAt || '')).localeCompare(a.date + a.time + (a.createdAt || ''))).forEach((e) => {
    const key = e.ref && e.ref.id ? e.ref.kind + ':' + e.ref.id : 'name:' + e.name;
    if (!seen.has(key)) seen.set(key, e);
  });
  return [...seen.values()].slice(0, limit);
}

/* Время приёма пищи по умолчанию; now — 'ЧЧ:ММ' сейчас: если оно попадает в этот приём (перекус — всегда), берём его */
const minutes = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const entryKey = (e) => (e.ref && e.ref.id ? e.ref.kind + ':' + e.ref.id : 'name:' + (e.name || '').trim().toLowerCase());

export const MEAL_TIMES = { b: '08:00', l: '13:00', d: '19:00', s: '16:00' };
export function mealDefaultTime(meal, now) {
  if (now && (meal === 's' || mealOf({ time: now }) === meal)) return now;
  return MEAL_TIMES[meal] || MEAL_TIMES.l;
}

const stamp = (e) => e.date + (e.time || '') + (e.createdAt || '');

/* «Как в прошлый раз»: записи этого приёма в последний день до before (не включая), не старше days дней.
   Возвращает { date, entries } или null. */
export function lastMeal(entries, meal, { before, days = 30, addDays } = {}) {
  const from = addDays && before ? addDays(before, -days) : null;
  let best = null;
  (entries || []).forEach((e) => {
    if (before && e.date >= before) return;
    if (from && e.date < from) return;
    if (mealOf(e) !== meal) return;
    if (!best || e.date > best) best = e.date;
  });
  if (!best) return null;
  return { date: best, entries: entries.filter((e) => e.date === best && mealOf(e) === meal).sort((a, b) => stamp(a).localeCompare(stamp(b))) };
}

/* Прошлая порция продукта или рецепта (по ref; для «быстрых» записей — по названию): последняя запись или null */
export function lastPortionOf(entries, { ref, name } = {}) {
  const key = ref && ref.id ? ref.kind + ':' + ref.id : 'name:' + String(name || '').trim().toLowerCase();
  let best = null;
  (entries || []).forEach((e) => {
    if (entryKey(e) !== key) return;
    if (!best || stamp(e) > stamp(best)) best = e;
  });
  return best ? { amount: best.amount ?? null, unit: best.unit || 'g', servingId: best.servingId || '', quantity: best.quantity ?? null, nutrients: best.nutrients || {} } : null;
}

/* Порция по умолчанию: штучное — 1 штука (яйцо, банан, ломтик, свой продукт со своей порцией),
   остальное — в граммах: вес первой порции, иначе базовое количество (обычно 100 г). */
export function defaultPortion(food) {
  if (baseUnit(food) === 'piece') return { servingId: '', quantity: null, amount: 1 };
  const s = usableServings(food)[0];
  if (s && (isCounted(s) || ['user', 'ai'].includes(food.source))) return { servingId: s.id, quantity: 1, amount: s.amount };
  return { servingId: '', quantity: null, amount: s ? s.amount : (food && food.base && food.base.amount) || 100 };
}

/* Продукт из формы: калории на 100 г / 100 мл или на одну штуку (порцию).
   Вес штуки известен → обычный продукт на 100 г с порцией «шт»; неизвестен → base { 1, 'piece' }.
   basis: 'g' | 'ml' | 'piece'; возвращает { base, nutrients, servings, labelFormat }. */
export function foodFromBasis({ basis, nutrients, pieceGrams = null, pieceLabel = '1 шт' }) {
  const g = Number(pieceGrams);
  const serving = g > 0 ? [{ id: 'piece', label: pieceLabel, amount: g, unit: 'piece' }] : [];
  if (basis === 'piece' && g > 0) return { base: { amount: 100, unit: 'g' }, nutrients: perServingTo100(nutrients, g), servings: serving, labelFormat: 'perServing' };
  if (basis === 'piece') return { base: { amount: 1, unit: 'piece' }, nutrients: roundNutrients(nutrients, 2), servings: [], labelFormat: 'perServing' };
  return { base: { amount: 100, unit: basis === 'ml' ? 'ml' : 'g' }, nutrients: roundNutrients(nutrients, 2), servings: serving, labelFormat: 'per100' };
}

/* Перевод нутриентов с этикетки «на порцию» в «на 100 г» */
export function perServingTo100(nutrients, servingGrams) {
  const g = Number(servingGrams);
  if (!(g > 0)) return {};
  return roundNutrients(scaleNutrients(nutrients, 100 / g), 2);
}

/* Калории из БЖУ по Атуотеру — подсказка, если калории не указаны */
export function kcalFromMacros(n) {
  const p = Number(n.protein) || 0, f = Number(n.fat) || 0, c = Number(n.carbs) || 0, a = Number(n.alcohol) || 0;
  return Math.round(p * KCAL_PER_G.protein + f * KCAL_PER_G.fat + c * KCAL_PER_G.carbs + a * KCAL_PER_G.alcohol);
}

/* Нутриенты своего продукта из формы «Быстро» (на 100 г). values — { ключ: число | null }, берутся числа ≥ 0;
   без калорий они считаются из БЖУ. split — животный и растительный белок, которые предложил ИИ: доля
   сохраняется и раскладывается на итоговый белок (если белок правили руками). null — калорий нет. */
export function quickFoodNutrients(values, split) {
  const n = {};
  Object.keys(values || {}).forEach((k) => {
    const v = values[k];
    if (typeof v === 'number' && isFinite(v) && v >= 0) n[k] = v;
  });
  if (n.kcal == null && (n.protein || n.fat || n.carbs || n.alcohol)) n.kcal = kcalFromMacros(n);
  if (n.kcal == null) return null;
  const a = split ? Number(split.protein_animal) : NaN, pl = split ? Number(split.protein_plant) : NaN;
  if (n.protein > 0 && a >= 0 && pl >= 0 && a + pl > 0) {
    n.protein_animal = Math.round(a / (a + pl) * n.protein * 100) / 100;
    n.protein_plant = Math.round((n.protein - n.protein_animal) * 100) / 100;
  }
  return n;
}


/* «Обычно в это время»: что чаще всего записывалось в окне ± windowMin минут от time за последние days дней
   до today; не меньше minCount раз. Возвращает последние записи этих продуктов, по убыванию частоты. */
export function hourlyGoTos(entries, { time, today, days = 60, windowMin = 90, minCount = 2, limit = 6, addDays } = {}) {
  const t0 = minutes(time);
  if (t0 == null) return [];
  const from = addDays ? addDays(today, -days) : null;
  const stat = new Map();
  (entries || []).forEach((e) => {
    if (from && e.date < from) return;
    if (today && e.date > today) return;
    const m = minutes(e.time);
    if (m == null) return;
    const d = Math.min(Math.abs(m - t0), 1440 - Math.abs(m - t0));
    if (d > windowMin) return;
    const k = entryKey(e);
    const s = stat.get(k) || { n: 0, last: null };
    s.n++;
    if (!s.last || (e.date + e.time) > (s.last.date + s.last.time)) s.last = e;
    stat.set(k, s);
  });
  return [...stat.values()].filter((s) => s.n >= minCount).sort((a, b) => b.n - a.n || (b.last.date + b.last.time).localeCompare(a.last.date + a.last.time)).slice(0, limit).map((s) => s.last);
}

/* Поиск по истории: match(документы с name, запрос) — подбор по названию (services/foodsearch), последние записи выше */
export function historyMatches(entries, query, { limit = 5, match }) {
  if (!String(query || '').trim()) return [];
  const list = recentItems(entries, { limit: 1000 });
  const hit = new Set(match(list, query));
  return list.filter((e) => hit.has(e)).slice(0, limit);
}

/* Разложить запись-рецепт на записи ингредиентов той же доли (без вложенных рецептов — они тоже раскладываются).
   resolve(kind, id) → продукт или рецепт. Возвращает [{ ref, name, amount, unit, nutrients }] или [] (нельзя). */
export function explodeRecipeEntry(entry, resolve, seen = new Set()) {
  if (!entry || !entry.ref || entry.ref.kind !== 'recipe') return [];
  const recipe = resolve('recipe', entry.ref.id);
  if (!recipe || seen.has(recipe.id)) return [];
  const totals = recipeTotals(recipe, resolve);
  const kcalAll = totals.nutrients.kcal || 0;
  const share = kcalAll > 0 ? (entry.nutrients && entry.nutrients.kcal || 0) / kcalAll : (totals.weight > 0 && entry.amount ? entry.amount / totals.weight : 0);
  if (!(share > 0)) return [];
  const out = [];
  (recipe.ingredients || []).forEach((ing) => {
    const amount = Math.round((Number(ing.amount) || 0) * share * 10) / 10;
    if (ing.ref.kind === 'recipe') {
      const sub = resolve('recipe', ing.ref.id);
      if (!sub) return;
      const st = recipeTotals(sub, resolve);
      const portions = !(ing.amount > 0) && ing.quantity > 0 ? ing.quantity * share : 0; /* записан порциями, без веса */
      const fake = { ref: ing.ref, amount, nutrients: portions ? recipePortion(sub, st, { servings: portions }) : st.weight > 0 ? roundNutrients(scaleNutrients(st.nutrients, amount / st.weight), 2) : {} };
      out.push(...explodeRecipeEntry(fake, resolve, new Set([...seen, recipe.id])));
      return;
    }
    const food = resolve('food', ing.ref.id);
    if (!food) return;
    out.push({ ref: { kind: 'food', id: food.id }, name: food.name, amount, unit: baseUnit(food), nutrients: foodNutrients(food, amount) });
  });
  return out;
}

/* Отчёт по нутриентам за период: среднее в день по дням с записями, цели (min / target / max), статус
   и топ-3 источника (по сумме за период). goals — { ключ: { min, target, max } }; keys — какие нутриенты.
   Возвращает { days, rows: [{ key, value, min, target, max, pct, status: 'low' | 'ok' | 'high' | 'none', top: [{ name, value, share }] }] } */
export function nutrientReport(entries, goals, keys, { days = null } = {}) {
  const list = entries || [];
  const nDays = days || new Set(list.map((e) => e.date)).size || 1;
  const rows = keys.map((key) => {
    const by = new Map();
    let sum = 0;
    list.forEach((e) => {
      const v = Number(e.nutrients && e.nutrients[key]) || 0;
      if (!v) return;
      sum += v;
      const k = entryKey(e);
      const cur = by.get(k) || { name: e.name, value: 0 };
      cur.value += v;
      by.set(k, cur);
    });
    const value = sum / nDays;
    const g = (goals && goals[key]) || {};
    const min = g.min > 0 ? g.min : null, target = g.target > 0 ? g.target : null, max = g.max > 0 ? g.max : null;
    const status = max != null && value > max ? 'high' : (min != null && value < min) || (min == null && target != null && value < target) ? 'low' : target != null || min != null ? 'ok' : 'none';
    const top = [...by.values()].sort((a, b) => b.value - a.value).slice(0, 3).map((x) => ({ name: x.name, value: x.value / nDays, share: sum ? x.value / sum : 0 }));
    return { key, value, min, target, max, pct: target ? value / target : null, status, top };
  });
  return { days: nDays, rows };
}

/* Оценка полноты рациона, 0–100: среднее по нутриентам с целью доли min(1, значение / цель).
   Своё определение (точная формула оригинальных приложений не опубликована). */
export function completenessScore(report) {
  const r = (report && report.rows || []).filter((x) => x.target > 0);
  if (!r.length) return null;
  return Math.round(r.reduce((a, x) => a + Math.min(1, x.value / x.target), 0) / r.length * 100);
}
