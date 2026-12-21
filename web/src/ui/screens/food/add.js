/* Добавление еды: одно поле поиска (свои продукты, рецепты и история — сразу; Open Food Facts и USDA — по Enter или кнопке),
   приём пищи и время чипами, «+» на строке записывает прошлую порцию сразу (с «Отменить»),
   карточка «КБЖУ на 100 г → граммы → записать», «тарелка» для нескольких продуктов,
   «Быстро» — свой продукт по названию (ИИ заполняет КБЖУ, правка, «Сохранить»), штрихкод, фото еды через ИИ. */
import { html, useApp, useData, useState, useEffect, useRef, navigate, goBack, todayYmd, takeKeyboard, keyboardSoon, setScreenTitle } from '../../core.js';
import { Sheet, Field, Toggle, SearchBox, Stepper, Segmented } from '../../kit.js';
import { Icon } from '../../icons.js';
import { t, fmtNum } from '../../../i18n/index.js';
import { useEnergy, num, nowTime, dayLabel, per100Text, macroLine, amountText, countText, perText, unitName, Spinner, MEALS, MEAL_KEY } from '../../food/parts.js';
import { usePlate, plate } from '../../food/plate.js';
import { dayBudget } from '../../food/budget.js';
import { dayPath } from './diary.js';
import { searchLocal, searchOnline, saveOnlineFood, recipeSummary, findBarcode, getUsdaKey, loadBasic, basicCache, searchBasic, saveBasicFood, savedBasicIds, basicToFood, matchDocs } from '../../../services/foodsearch/index.js';
import { foodNutrients, servingAmount, servingUnit, usableServings, baseUnit, foodFromBasis, recipePortion, dayTotals, recentItems, kcalFromMacros, quickFoodNutrients, hourlyGoTos, historyMatches, mealOf, mealDefaultTime, lastPortionOf, defaultPortion } from '../../../domain/nutrition.js';
import { addDays } from '../../../domain/calc/index.js';
import { formatClock } from '../../../domain/units.js';
import { scaleNutrients, roundNutrients } from '../../../data/models/nutrients.js';
import { uid } from '../../../data/ids.js';
import { aiFill, aiPhoto, aiErrorKey, aiReady } from '../../../services/ai-food.js';
import { isArtifact } from '../../../services/env.js';
import { artifactAiStatus } from '../../../services/ai-sample.js';
import { Scanner } from './scanner.js';
import { nutrientLabel, unitLabel, sourceLabel, periodLabel } from '../../food/labels.js';
import { NUTRIENT_UNITS } from '../../../data/models/nutrients.js';
import { toast } from '../../toast.js';

const FILTERS = [['all', 'food.tab.all'], ['fav', 'food.tab.fav'], ['mine', 'food.tab.mine'], ['recipes', 'food.tab.recipes']];

/* Запись дневника из элемента тарелки */
function entryFrom(item, date, time, meal) {
  return { id: uid(), date, time, meal: meal || null, ref: item.ref, name: item.name, amount: item.amount ?? null, unit: ['ml', 'piece'].includes(item.unit) ? item.unit : 'g', servingId: item.servingId || '', servingLabel: item.servingLabel || '', quantity: item.quantity ?? null, nutrients: roundNutrients(item.nutrients, 2) };
}

/* Записать элементы в дневник; возвращает id записей (для «Отменить») */
export async function logItems({ repos, store }, items, date, time, { meal = null } = {}) {
  const now = new Date().toISOString();
  const entries = items.map((it) => entryFrom(it, date, it.time || time, it.meal || meal));
  const ops = entries.map((e) => repos.foodEntry.putOp(e));
  const touched = new Set();
  items.forEach((it) => {
    if (!it.ref || !it.ref.id || touched.has(it.ref.kind + it.ref.id)) return;
    touched.add(it.ref.kind + it.ref.id);
    const repo = it.ref.kind === 'recipe' ? repos.recipe : it.ref.kind === 'food' ? repos.food : null;
    const doc = repo && repo.get(it.ref.id);
    if (doc) ops.push(repo.putOp(Object.assign({}, doc, { lastUsedAt: now })));
  });
  await store.batch(ops);
  return entries.map((e) => e.id);
}

/* Элемент тарелки для продукта или рецепта с порцией { servingId, quantity, amount } */
function portionItem(repos, kind, doc, portion) {
  if (kind === 'recipe') {
    const s = recipeSummary(repos, doc);
    const servings = portion.servingId === 'serving' || portion.amount == null;
    const v = servings ? (portion.quantity ?? 1) : portion.amount;
    const n = servings ? recipePortion(doc, s.totals, { servings: v }) : recipePortion(doc, s.totals, { grams: v });
    const amount = servings ? (s.totals.weight > 0 ? Math.round(s.totals.weight / (doc.servings || 1) * v) : null) : v;
    return { ref: { kind: 'recipe', id: doc.id }, name: doc.name, amount, servingId: servings ? 'serving' : '', quantity: servings ? v : null, nutrients: n };
  }
  const serving = usableServings(doc).find((s) => s.id === portion.servingId) || null;
  const amount = serving ? servingAmount(doc, serving.id, portion.quantity ?? 1) : (portion.amount ?? defaultPortion(doc).amount);
  return { ref: { kind: 'food', id: doc.id }, name: doc.name, amount, unit: baseUnit(doc), servingId: serving ? serving.id : '', servingLabel: serving ? serving.label : '', quantity: serving ? (portion.quantity ?? 1) : null, nutrients: foodNutrients(doc, amount) };
}

export function FoodAdd({ route }) {
  const app = useApp();
  const { repos, store } = app;
  useData(['foodItems', 'recipes', 'favorites', 'foodEntries']);
  const energy = useEnergy();
  setScreenTitle(t('food.add.title'));
  const date = route.query.d || todayYmd();
  const p = usePlate(date); /* у каждого дня своя тарелка */
  const today = date === todayYmd();
  const now = today ? nowTime() : null;
  const meal0 = route.query.m && MEAL_KEY[route.query.m] ? route.query.m : mealOf({ time: route.query.t || now || '12:00' });
  const [meal, setMeal] = useState(meal0);
  const [time, setTime] = useState(route.query.t || mealDefaultTime(meal0, now));
  const [filter, setFilter] = useState(route.query.tab === 'history' ? 'history' : 'all');
  const [q, setQ] = useState('');
  const [online, setOnline] = useState({ busy: false, off: [], usda: [], errors: {}, q: '' });
  const [item, setItem] = useState(null);
  const [quick, setQuick] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [scan, setScan] = useState(false);
  const [plateOpen, setPlateOpen] = useState(false);
  const [msg, setMsg] = useState('');
  const [notFound, setNotFound] = useState(null);
  const [draft, setDraft] = useState({ name: '', barcode: '' }); /* с чем открыть «Быстро»: название из поиска, штрихкод */
  const [done, setDone] = useState([]); /* записано на этом экране — для полоски «Готово» */
  const inputRef = useRef(null);
  /* k=1 — пришли с кнопки: поднимаем клавиатуру (на iOS это работает только через keyboardSoon в жесте) */
  useEffect(() => { if (route.query.k) takeKeyboard(inputRef.current); }, []);
  /* тот же экран открыли с другим приёмом, временем или днём — подставляем новые */
  useEffect(() => { setMeal(meal0); setTime(route.query.t || mealDefaultTime(meal0, now)); }, [route.query.m, route.query.t, date]);
  useEffect(() => { setDone([]); }, [date]);
  /* ?open=quick|photo|scan и ?tab= применяются и когда экран уже открыт, потом убираются из адреса */
  useEffect(() => {
    const o = route.query.open;
    if (o === 'quick') setQuick(true); else if (o === 'photo') setPhoto(true); else if (o === 'scan') setScan(true);
    if (route.query.tab) setFilter(route.query.tab === 'history' ? 'history' : 'all');
    if (o || route.query.tab) navigate('/food/add?m=' + meal + (today ? '' : '&d=' + date) + (route.query.t ? '&t=' + route.query.t : ''), { replace: true });
  }, [route.query.open, route.query.tab]);

  /* встроенная таблица базовых продуктов грузится один раз (в офлайн-кэше) */
  const [basicReady, setBasicReady] = useState(!!basicCache());
  useEffect(() => { if (!basicReady) loadBasic().then(() => setBasicReady(true)).catch(() => {}); }, []);
  /* поиск в интернете — только по Enter или кнопке (Open Food Facts: не чаще 8 раз в минуту); новый ввод сбрасывает выдачу */
  const netCtl = useRef(null);
  useEffect(() => { if (online.q && online.q !== q.trim()) setOnline({ busy: false, off: [], usda: [], errors: {} }); }, [q]);
  async function searchNet(text) {
    const s = String(text == null ? q : text).trim();
    if (s.length < 2) return;
    if (netCtl.current) netCtl.current.abort();
    const ctl = new AbortController();
    netCtl.current = ctl;
    setFilter('all');
    setOnline({ busy: true, off: [], usda: [], errors: {}, q: s });
    const r = await searchOnline(repos, s, { signal: ctl.signal });
    if (!ctl.signal.aborted) setOnline(Object.assign({ busy: false, q: s }, r));
  }
  useEffect(() => () => { if (netCtl.current) netCtl.current.abort(); }, []);

  async function pickOnline(food) {
    const saved = await saveOnlineFood(repos, food);
    setItem({ kind: 'food', doc: saved });
  }
  /* базовый продукт сохраняется в свои при первом выборе — дальше он ищется как свой */
  async function pickBasic(it, quick) {
    const saved = await saveBasicFood(repos, it);
    if (quick) quickLog({ kind: 'food', doc: saved }); else setItem({ kind: 'food', doc: saved });
  }

  async function onCode(code) {
    setScan(false);
    setMsg(t('food.scan.looking', { code }));
    try {
      const f = await findBarcode(repos, code);
      if (f) { setMsg(''); setItem({ kind: 'food', doc: f }); }
      else { setMsg(t('food.scan.notFound', { code })); setNotFound(code); }
    } catch (e) { setMsg(isArtifact() ? t('food.scan.errorArtifact') : t('food.scan.error')); }
  }

  /* записать и остаться: следующий продукт — без возврата в дневник; «Отменить» — в тосте */
  async function log(items) {
    let ids;
    try { ids = await logItems(app, items, date, time, { meal }); }
    catch (e) { toast({ text: t('food.logFailed') }); return false; }
    const kcal = items.reduce((a, x) => a + (x.nutrients.kcal || 0), 0);
    setDone((d) => d.concat([{ ids, n: items.length, kcal }]));
    toast({
      text: items.length === 1 ? t('food.logged', { m: t(MEAL_KEY[meal]).toLowerCase(), name: items[0].name, a: amountText(items[0]), k: energy.fmt(kcal), u: energy.unit }).replace(' ·  · ', ' · ') : t('food.loggedN', { count: items.length, m: t(MEAL_KEY[meal]).toLowerCase(), k: energy.fmt(kcal), u: energy.unit }),
      action: { label: t('common.undo'), run: () => { setDone((d) => d.filter((x) => x.ids !== ids)); return store.batch(ids.map((id) => repos.foodEntry.removeOp(id))); } }
    });
    setQ('');
    return true;
  }
  const finish = () => goBack(dayPath(date));

  const all = repos.foodEntry.list();
  /* элемент тарелки для строки выдачи: прошлая порция (или по умолчанию) */
  function itemFor(r) {
    if (r.kind === 'history') {
      const e = r.entry;
      const doc = e.ref && e.ref.kind === 'food' ? repos.food.get(e.ref.id) : e.ref && e.ref.kind === 'recipe' ? repos.recipe.get(e.ref.id) : null;
      if (doc) return portionItem(repos, e.ref.kind, doc, usePast(doc, e.ref.kind, e) ? { servingId: e.servingId, quantity: e.quantity, amount: e.amount } : defaultPortion(doc));
      return { ref: e.ref, name: e.name, amount: e.amount, unit: e.unit, servingId: e.servingId, quantity: e.quantity, nutrients: e.nutrients };
    }
    /* избранное хранит свою порцию; иначе — прошлая */
    const last = r.fav && usePast(r.doc, r.kind, Object.assign({ unit: baseUnit(r.doc) }, r.fav)) ? Object.assign({ unit: baseUnit(r.doc) }, r.fav) : lastPortionOf(all, { ref: { kind: r.kind, id: r.doc.id } });
    const portion = usePast(r.doc, r.kind, last) ? last : (r.kind === 'recipe' ? { servingId: 'serving', quantity: 1 } : defaultPortion(r.doc));
    return portionItem(repos, r.kind, r.doc, portion);
  }
  /* «+» на строке: записать сразу, остаться на экране, предложить отменить */
  async function quickLog(r) {
    const it = itemFor(r);
    if (it && it.nutrients) await log([it]);
  }
  /* что запишет «+»: «1 шт», «150 г» */
  function portionHint(r) {
    if (r.kind === 'basic') { const f = basicToFood(r.item), p = defaultPortion(f); return shortPortion({ amount: p.amount, unit: baseUnit(f), servingId: p.servingId, quantity: p.quantity, servingLabel: (usableServings(f).find((s) => s.id === p.servingId) || {}).label }); }
    return shortPortion(itemFor(r));
  }
  function openRow(r) {
    if (r.kind === 'history') {
      const e = r.entry;
      const doc = e.ref && e.ref.kind === 'food' ? repos.food.get(e.ref.id) : e.ref && e.ref.kind === 'recipe' ? repos.recipe.get(e.ref.id) : null;
      if (doc) setItem({ kind: e.ref.kind, doc, preset: { amount: e.amount, unit: e.unit, servingId: e.servingId, quantity: e.quantity } });
      else setItem({ kind: 'quick', entry: e });
      return;
    }
    setItem(r.fav ? { kind: r.kind, doc: r.doc, preset: Object.assign({ unit: baseUnit(r.doc) }, r.fav) } : r);
  }

  /* выдача */
  const s = q.trim();
  const key = (e) => (e.ref && e.ref.id ? e.ref.kind + ':' + e.ref.id : 'name:' + (e.name || '').toLowerCase());
  let blocks = [];
  if (filter === 'history') {
    const list = recentItems(all, { limit: 40 }).filter((e) => !s || (e.name || '').toLowerCase().includes(s.toLowerCase()));
    blocks = [{ title: t('food.tab.history'), rows: list.map((e) => ({ kind: 'history', entry: e })), empty: t('food.history.empty') }];
  } else if (filter === 'fav') {
    const rows = repos.favorite.list().sort((a, b) => a.order - b.order).map((f) => {
      const doc = f.ref.kind === 'recipe' ? repos.recipe.get(f.ref.id) : repos.food.get(f.ref.id);
      return doc && (!s || doc.name.toLowerCase().includes(s.toLowerCase())) ? { kind: f.ref.kind, doc, fav: f } : null;
    }).filter(Boolean);
    blocks = [{ title: t('food.tab.fav'), rows, empty: t('food.fav.empty') }];
  } else if (!s && (filter === 'mine' || filter === 'recipes')) {
    /* без запроса «Мои» и «Рецепты» — весь свой список, недавние сверху */
    const rows = searchLocal(repos, '', { limit: 60 }).filter((x) => (filter === 'recipes' ? x.kind === 'recipe' : x.kind === 'food'));
    blocks = [{ title: null, rows, empty: t(filter === 'recipes' ? 'food.recipes.none' : 'food.mine.none'), results: true }];
  } else if (!s) {
    const goTos = hourlyGoTos(all, { time, today: date, addDays });
    const seen = new Set(goTos.map(key));
    const recent = recentItems(all, { limit: 30 }).filter((e) => !seen.has(key(e))).slice(0, 15);
    blocks = [
      goTos.length ? { title: t('food.goTos'), rows: goTos.map((e) => ({ kind: 'history', entry: e })) } : null,
      { title: t('food.recent'), rows: recent.map((e) => ({ kind: 'history', entry: e })), empty: t('food.search.start') }
    ].filter(Boolean);
  } else {
    const hist = filter === 'all' ? historyMatches(all, s, { limit: 3, match: (l, x) => matchDocs(l, x, { limit: 1000, fuzzy: false }) }) : [];
    const inHist = new Set(hist.map((e) => e.ref && e.ref.id)); /* строка из истории уже есть выше */
    const rows = searchLocal(repos, s, { limit: 60 }).filter((x) => !inHist.has(x.doc.id)).filter((x) => filter === 'all' || (filter === 'recipes' ? x.kind === 'recipe' : x.kind === 'food'));
    const basic = filter === 'all' && basicReady ? searchBasic(s, { limit: 8, exclude: savedBasicIds(repos), fuzzy: !rows.length && !hist.length }).map((it) => ({ kind: 'basic', item: it })) : [];
    blocks = [
      hist.length ? { title: t('food.histBlock'), rows: hist.map((e) => ({ kind: 'history', entry: e })) } : null,
      { title: hist.length || basic.length ? t('food.fromLibrary') : null, rows, empty: null, results: true },
      basic.length ? { title: t('food.basic.title'), rows: basic, results: true } : null
    ].filter(Boolean).filter((b) => b.rows.length || b.empty);
  }

  return html`<div class="wrap page addpage">
    <div class="grab" aria-hidden="true"></div>
    <div class="addhead">
      <button class="ghost" aria-label=${t('common.close')} onClick=${() => goBack(dayPath(date))}><${Icon} name="close"/></button>
      <h1>${t('food.add.title')}${today ? null : html`<small>${dayLabel(date)}</small>`}</h1>
      <div class="addmeta">
        <label class="mealchip"><span>${t(MEAL_KEY[meal])}</span><${Icon} name="right" size=${14}/>
          <select value=${meal} aria-label=${t('food.meal')} onChange=${(e) => { const m = e.currentTarget.value; setMeal(m); setTime(mealDefaultTime(m, now)); }}>${MEALS.map(([m, label]) => html`<option value=${m}>${t(label)}</option>`)}</select></label>
        <label class="timechip"><span>${formatClock(Number(time.slice(0, 2)), Number(time.slice(3, 5)), energy.units.clock)}</span><input type="time" value=${time} aria-label=${t('food.time')} onInput=${(e) => setTime(e.currentTarget.value || time)}/></label>
      </div>
    </div>
    <${SearchBox} value=${q} onInput=${(v) => { setQ(v); if (filter === 'history') setFilter('all'); }} placeholder=${t('food.search.ph')} inputRef=${inputRef} onEnter=${searchNet}
      right=${html`<button class="sbar" type="button" aria-label=${t('food.sc.scan')} onClick=${() => setScan(true)}><${Icon} name="barcode"/></button>`}/>
    <div class="aibtns">
      <button class="aibtn" onClick=${() => setPhoto(true)}><span class="ai-i"><${Icon} name="camera"/></span><span class="ai-t"><b>${t('food.photo.title')}</b><small>${t('food.ai.photoSub')}</small></span></button>
      <button class="aibtn" onClick=${() => { keyboardSoon(); setDraft({ name: '', barcode: '' }); setQuick(true); }}><span class="ai-i"><${Icon} name="bolt"/></span><span class="ai-t"><b>${t('food.qa.quick')}</b><small>${t('food.ai.quickSub')}</small></span></button>
    </div>
    <div class="pills sub" role="radiogroup">${FILTERS.map(([k, l]) => html`<button role="radio" aria-checked=${(filter === 'history' ? 'all' : filter) === k} class=${'pill' + ((filter === 'history' ? 'all' : filter) === k ? ' on' : '')} onClick=${() => setFilter(k)}>${k === 'all' && !s ? t('food.tab.recent') : t(l)}</button>`)}</div>
    ${msg ? html`<div class="banner">${msg}</div>` : null}

    ${blocks.map((b) => html`${b.title ? html`<div class="ltitle">${b.title}</div>` : null}
      <div class=${'list' + (b.results ? ' results' : '')}>
        ${b.rows.length ? b.rows.map((r) => html`<${ResultRow} r=${r} portion=${portionHint(r)} energy=${energy} onTap=${() => (r.kind === 'basic' ? pickBasic(r.item, false) : openRow(r))} onQuick=${() => (r.kind === 'basic' ? pickBasic(r.item, true) : quickLog(r))}/>`) : html`<div class="empty">${b.empty || ''}</div>`}
      </div>`)}

    ${online.q && online.q === s ? html`<${OnlineResults} online=${online} energy=${energy} onPick=${pickOnline}/>` : null}

    ${s.length >= 2 ? html`<div class="srcs">
      ${blocks.length ? null : html`<p class="srcs-e">${t('food.search.none', { q: s })}</p>`}
      ${online.q === s ? null : html`<button class="netbtn" onClick=${() => searchNet()}><${Icon} name="globe" size=${18}/>${t('food.net.find')}</button>`}
      <button class="netbtn" onClick=${() => { keyboardSoon(); setDraft({ name: s, barcode: '' }); setQuick(true); }}><${Icon} name="plus" size=${18}/>${t('food.createNamed', { q: s })}</button>
    </div>` : html`<div class="hint" style="text-align:center">${t('food.addHint')}</div>`}

    ${p.items().length ? html`<button class="platebar" onClick=${() => setPlateOpen(true)}>
      <span class="pb-n">${p.items().length}</span>
      <span class="grow">${t('food.plate')} · ${energy.fmt(p.totals().kcal)} ${energy.unit}</span>
      <span class="pb-go">${t('food.plate.review')}</span>
    </button>` : done.length ? html`<button class="platebar" onClick=${finish}>
      <${Icon} name="check" size=${20}/>
      <span class="grow">${t('food.products', { count: done.reduce((a, x) => a + x.n, 0) })} · ${energy.fmt(done.reduce((a, x) => a + x.kcal, 0))} ${energy.unit}</span>
      <span class="pb-go">${t('common.done')}</span>
    </button>` : null}

    <${ProductSheet} item=${item} date=${date} meal=${meal} onClose=${() => setItem(null)} onLog=${async (it) => { if (await log([it])) setItem(null); }} onPlate=${(it) => { setItem(null); setQ(''); plate.add(it); }}/>
    <${FastSheet} open=${quick} draft=${draft} onClose=${() => setQuick(false)} onSaved=${(doc) => { setQuick(false); setItem({ kind: 'food', doc }); }}/>
    <${PhotoSheet} open=${photo} date=${date} onClose=${() => setPhoto(false)} onPlate=${(its) => { setPhoto(false); its.forEach((x) => plate.add(x)); }}/>
    <${PlateSheet} open=${plateOpen} date=${date} time=${time} meal=${meal} energy=${energy} onClose=${() => setPlateOpen(false)} onLog=${async () => { if (await log(plate.items())) { plate.clear(); setPlateOpen(false); finish(); } }}/>
    ${scan ? html`<${Scanner} onCode=${onCode} onClose=${() => setScan(false)}/>` : null}
    <${Sheet} open=${!!notFound} onClose=${() => setNotFound(null)} title=${t('food.scan.nfTitle')}>
      <p class="hint" style="margin:0 0 12px">${t('food.scan.nfText', { code: notFound })}</p>
      <div class="stack">
        <button class="primary" onClick=${() => { keyboardSoon(); setDraft({ name: '', barcode: notFound }); setNotFound(null); setMsg(''); setQuick(true); }}>${t('food.scan.create')}</button>
        <button onClick=${() => { setNotFound(null); setPhoto(true); }}>${t('food.scan.photoLabel')}</button>
      </div>
    <//>
  </div>`;
}

/* Строка выдачи: тело — карточка с граммами, «+» — записать прошлую порцию сразу */
function ResultRow({ r, portion, energy, onTap, onQuick }) {
  const { repos } = useApp();
  let name, sub, badge = null;
  if (r.kind === 'basic') {
    const it = r.item;
    name = it.n;
    sub = per100Text(it.nu, energy) + ' ' + (it.u === 'ml' ? t('food.per100ml') : t('food.per100'));
    badge = it.a ? '≈' : null;
  } else if (r.kind === 'history') {
    const e = r.entry;
    name = e.name || t('food.quick.name');
    sub = energy.fmt(e.nutrients.kcal) + ' ' + energy.unit + ' · ' + macroLine(e.nutrients);
    if (e.ref && e.ref.kind === 'recipe') badge = t('food.recipe.badge');
  } else {
    const doc = r.doc;
    name = doc.name;
    if (r.kind === 'recipe') {
      const s = recipeSummary(repos, doc);
      sub = s.per100.kcal != null ? per100Text(s.per100, energy) + ' ' + t('food.per100') : t('food.recipe.servingsN', { count: doc.servings || 1 });
      badge = t('food.recipe.badge');
    } else {
      sub = (doc.brand ? doc.brand + ' · ' : '') + per100Text(doc.nutrients, energy) + ' ' + perText(doc);
      if (doc.source && !['user', 'legacy', 'basic'].includes(doc.source)) badge = sourceLabel(doc.source);
    }
  }
  return html`<div class="lrow rrow">
    <button class="rbody" onClick=${onTap}><span class="ll">${name}${badge ? html` <span class="lbadge">${badge}</span>` : null}</span><span class="ls">${sub}</span></button>
    <button class="radd" aria-label=${t('food.quickLog', { name: portion ? name + ', ' + portion : name })} onClick=${onQuick}><${Icon} name="plus" size=${16}/>${portion ? html`<span>${portion}</span>` : null}</button>
  </div>`;
}

const COUNTRY = { 'en:armenia': 'food.country.am', 'en:russia': 'food.country.ru' };
function OnlineResults({ online, energy, onPick }) {
  const errText = (err) => (err.code === 'bad_key' ? t('food.online.badKey') : err.code === 'rate_limited' ? t('food.net.limit') : isArtifact() ? t('food.online.errorArtifact') : t('food.online.error'));
  const block = (list, label, err, foot) => html`<div class="ltitle row">${label}${online.busy ? html`<${Spinner}/>` : null}${!online.busy && online.cached && list.length ? html`<span class="lbadge">${t('food.net.cached')}</span>` : null}</div>
    ${err ? html`<div class="lfoot">${errText(err)}</div>` : null}
    ${list.length ? html`<div class="list results">${list.map((f) => {
      const country = (f.meta && f.meta.countries || []).map((c) => COUNTRY[c]).filter(Boolean).map((k) => t(k)).join(', ');
      return html`<div class="lrow rrow"><button class="rbody" onClick=${() => onPick(f)}>
        <span class="ll">${f.name}${f.check ? html` <span class="lbadge warn">${t('food.net.check')}</span>` : null}</span>
        <span class="ls">${[f.brand, country].filter(Boolean).join(' · ')}${f.brand || country ? ' · ' : ''}${per100Text(f.nutrients, energy)}</span></button></div>`;
    })}</div>` : (!online.busy && !err ? html`<div class="lfoot">${t('food.online.none')}</div>` : null)}
    ${foot ? html`<div class="lfoot">${foot}</div>` : null}`;
  return html`${block(online.off, t('food.online.off'), online.errors && online.errors.off, t('food.net.attrib'))}
    ${getUsdaKey() ? block(online.usda, t('food.online.usda'), online.errors && online.errors.usda) : html`<div class="lfoot">${t('food.online.usdaNoKey')}</div>`}`;
}

/* ---------- карточка продукта: КБЖУ на 100 г → граммы → записать ---------- */
const PRESETS = [50, 100, 150, 200, 250];
const COUNT_PRESETS = [0.5, 1, 2, 3, 4];

/* Прошлая порция годится, если продукт с тех пор меряется так же: иначе «150» граммов стали бы 150 штуками */
function usePast(doc, kind, p) {
  if (!p || !(p.amount || p.servingId)) return false;
  return kind === 'recipe' || (p.unit === 'piece') === (baseUnit(doc) === 'piece');
}

/* Коротко для кнопки «+»: «1 шт», «2 ломтик», «150 г» */
function shortPortion(it) {
  if (!it) return '';
  if (it.servingId === 'serving' && it.ref && it.ref.kind === 'recipe') return t('food.recipe.servingsN', { count: it.quantity || 1 });
  if (it.servingId && it.servingLabel) return countText(it.quantity ?? 1, it.servingLabel);
  return it.amount ? fmtNum(it.amount, it.unit === 'piece' ? 2 : 0) + ' ' + unitName(it.unit) : '';
}

export function ProductSheet({ item, date, meal, onClose, onLog, onPlate, pickOnly }) {
  const app = useApp();
  const { repos } = app;
  useData(['expenditureSettings', 'dayTargets', 'favorites']);
  const energy = useEnergy();
  const [servingId, setServingId] = useState('');
  const [qty, setQty] = useState(null);
  const [mode, setMode] = useState('servings');
  const [more, setMore] = useState(false);
  const last = item && item.kind !== 'quick' ? lastPortionOf(repos.foodEntry.list(), { ref: { kind: item.kind, id: item.doc.id } }) : null;
  useEffect(() => {
    if (!item) return;
    if (item.kind === 'quick') { setQty(item.entry.amount || null); setMore(false); return; }
    const doc = item.doc;
    const pr = [item.preset, last].find((x) => usePast(doc, item.kind, x)) || null;
    if (item.kind === 'recipe') {
      const servings = !pr || pr.servingId === 'serving' || pr.amount == null;
      setMode(servings ? 'servings' : 'grams'); setQty(servings ? (pr && pr.quantity != null ? pr.quantity : 1) : pr.amount); setServingId('');
    } else {
      const d = pr || defaultPortion(doc);
      const sid = usableServings(doc).some((s) => s.id === d.servingId) ? d.servingId : '';
      setServingId(sid); setQty(sid ? (d.quantity ?? 1) : (d.amount || defaultPortion(doc).amount));
    }
    setMore(false);
  }, [item]);
  if (!item) return null;
  const mealLabel = meal ? t(MEAL_KEY[meal]).toLowerCase() : '';
  const logLabel = pickOnly ? t('food.pick') : meal ? t('food.logTo', { m: mealLabel.toLowerCase() }) : t('food.logNow');

  if (item.kind === 'quick') {
    const e = item.entry;
    const scaled = e.amount > 0 && qty > 0 && qty !== e.amount ? roundNutrients(scaleNutrients(e.nutrients, qty / e.amount), 2) : e.nutrients;
    const it = { ref: { kind: 'quick', id: null }, name: e.name, nutrients: scaled, amount: e.amount ? qty : null, unit: e.unit };
    return html`<${Sheet} open=${true} onClose=${onClose} title=${e.name || t('food.quick.name')}>
      ${e.amount ? html`<${Stepper} big=${true} value=${qty} onChange=${setQty} step=${e.unit === 'piece' ? 1 : 10} digits=${e.unit === 'piece' ? 2 : 0} unit=${unitName(e.unit)} label=${e.unit === 'piece' ? t('food.qty') : t('food.grams')} onEnter=${() => onLog(it)}/>` : null}
      <div class="pcard"><div class="pc-k"><b>${energy.fmt(scaled.kcal)}</b><small>${energy.unit}</small></div><div class="pc-m">${macroLine(scaled)}</div></div>
      <button class="primary" style="width:100%;margin-top:12px" onClick=${() => onLog(it)}>${logLabel}</button>
      ${pickOnly ? null : html`<div class="linkrow"><button class="linkbtn" onClick=${() => onPlate(it)}>${t('food.toPlate')}</button></div>`}
    <//>`;
  }

  const doc = item.doc;
  const v = qty > 0 ? qty : 0;
  let it, per100, unit;
  if (item.kind === 'recipe') {
    const s = recipeSummary(repos, doc);
    it = portionItem(repos, 'recipe', doc, mode === 'grams' ? { servingId: '', amount: v } : { servingId: 'serving', quantity: v });
    per100 = s.per100.kcal != null ? s.per100 : recipePortion(doc, s.totals, { servings: 1 });
    unit = mode === 'grams' ? t('unit.g') : t('food.recipe.servings').toLowerCase();
  } else {
    it = portionItem(repos, 'food', doc, servingId ? { servingId, quantity: v } : { servingId: '', amount: v });
    per100 = doc.nutrients;
    unit = unitName(baseUnit(doc));
  }
  const n = it.nutrients;
  const servings = item.kind === 'food' ? usableServings(doc) : [];
  const serving = servings.find((s) => s.id === servingId) || null;
  /* считаем штуками (или порциями) или вес / объём */
  const counted = item.kind === 'recipe' ? mode !== 'grams' : !!serving || baseUnit(doc) === 'piece';
  const grams = !counted;
  const submit = () => { if (v > 0 && v <= (counted ? 100 : 5000)) onLog(it); };
  const fav = repos.favorite.list((f) => f.ref.id === doc.id && f.ref.kind === item.kind)[0];
  const toggleFav = () => (fav ? repos.favorite.remove(fav.id) : repos.favorite.create({ ref: { kind: item.kind, id: doc.id }, servingId: it.servingId || '', quantity: it.quantity ?? null, amount: it.amount, order: repos.favorite.count() }));
  const budget = date ? dayBudget(app, date) : { kcal: 0 };
  const eaten = date ? dayTotals(repos.foodEntry.byDate(date), repos.dayEntry.get(date)).kcal || 0 : 0;
  const after = budget.kcal ? budget.kcal - eaten - (n.kcal || 0) : null;
  const lastAmount = last && grams && (item.kind === 'food' ? !last.servingId && last.unit !== 'piece' && last.amount : last.servingId !== 'serving' && last.amount) ? last.amount : null;
  const presets = counted ? COUNT_PRESETS.map((x) => [String(x), x]) : [lastAmount ? ['last', lastAmount] : null].concat(PRESETS.filter((x) => x !== lastAmount).map((x) => [String(x), x])).filter(Boolean);
  const per100Label = item.kind === 'recipe' ? (recipeSummary(repos, doc).per100.kcal == null ? t('food.recipe.oneServing') : t('food.per100')) : perText(doc);
  const src = doc.source && doc.source !== 'user' && doc.source !== 'legacy' ? sourceLabel(doc.source) : null;
  /* у базовых продуктов в пометке — английское название из USDA: показываем только пояснение о приближении */
  const note = doc.source === 'basic' ? (/ · USDA: /.test(doc.note || '') ? doc.note.split(' · USDA: ')[0] : '') : doc.note;
  const limit = counted ? 100 : 5000, tooMuch = v > limit;
  const showOver = repos.dietProfile.get().showOverages;

  return html`<${Sheet} open=${true} onClose=${onClose} title=${doc.name}>
    ${doc.brand || src || note ? html`<div class="hint" style="margin:-8px 0 10px">${[doc.brand, src, note].filter(Boolean).join(' · ')}</div>` : null}
    <div class="per100"><span>${per100Label}</span><span><b>${energy.fmt(per100.kcal)}</b> ${energy.unit}</span>
      <span>${t('food.macro.p').slice(0, 1)} <b>${fmtNum(per100.protein || 0, 1)}</b></span><span>${t('food.macro.f').slice(0, 1)} <b>${fmtNum(per100.fat || 0, 1)}</b></span><span>${t('food.macro.c').slice(0, 1)} <b>${fmtNum(per100.carbs || 0, 1)}</b></span>${per100.fiber != null ? html`<span>${t('food.fibAbbr')} <b>${fmtNum(per100.fiber, 1)}</b></span>` : null}</div>
    ${item.kind === 'recipe' && recipeSummary(repos, doc).totals.weight > 0 ? html`<div class="pills" style="margin:0 0 12px">
        <button class=${'pill' + (mode === 'servings' ? ' on' : '')} onClick=${() => { setMode('servings'); setQty(1); }}>${t('food.recipe.servings')}</button>
        <button class=${'pill' + (mode === 'grams' ? ' on' : '')} onClick=${() => { setMode('grams'); setQty(100); }}>${t('food.recipe.grams')}</button>
      </div>`
      : servings.length ? html`<div class="chips" role="radiogroup" aria-label=${t('food.unitPick')}>
        ${servings.map((s) => html`<button role="radio" aria-checked=${servingId === s.id} class=${'chip' + (servingId === s.id ? ' on' : '')} onClick=${() => { if (servingId !== s.id) { setServingId(s.id); setQty(1); } }}>${s.label} · ${fmtNum(s.amount)} ${unit}</button>`)}
        <button role="radio" aria-checked=${!servingId} class=${'chip' + (!servingId ? ' on' : '')} onClick=${() => { if (servingId) { setServingId(''); setQty(it.amount || defaultPortion(doc).amount); } }}>${baseUnit(doc) === 'ml' ? t('food.inMl') : t('food.inGrams')}</button>
      </div>` : null}
    <${Stepper} big=${true} value=${qty} onChange=${setQty} step=${grams ? 10 : 1} min=${0} digits=${grams ? 0 : 2} unit=${grams ? unit : serving ? servingUnit(serving.label) : item.kind === 'recipe' ? t('food.recipe.srvShort') : unit} label=${grams ? t('food.grams') : t('food.qty')} onEnter=${submit}/>
    ${serving ? html`<div class="hint" style="text-align:center;margin-top:4px">= ${fmtNum(it.amount)} ${unit}</div>`
      : item.kind === 'recipe' && counted ? html`<div class="hint" style="text-align:center;margin-top:4px">${t('food.recipe.servingHint', { n: fmtNum(doc.servings) })}</div>`
      : counted ? html`<div class="hint" style="text-align:center;margin-top:4px">${t('food.pieceNoWeight')}</div>` : null}
    ${presets.length ? html`<div class="presets">${presets.map(([k, val]) => html`<button class=${'chip' + (qty === val ? ' on' : '')} onClick=${() => setQty(val)}>${k === 'last' ? t('food.preset.last', { v: fmtNum(val) }) : val === 0.5 ? '½' : fmtNum(val)}</button>`)}</div>` : null}
    <div class="pcard">
      <div class="pc-k"><b>${energy.fmt(n.kcal)}</b><small>${energy.unit}</small></div>
      <div class="pc-m">${macroLine(n)}</div>
      ${tooMuch ? html`<div class="pc-b over">${t('food.tooMuch', { v: fmtNum(limit), u: counted ? t('unit.pc') : unit })}</div>` : after != null ? html`<div class=${'pc-b' + (after < 0 && showOver ? ' over' : '')}>${after >= 0 ? t('food.after.left', { v: energy.fmt(after) }) + ' ' + energy.unit : showOver ? t('food.after.over', { v: energy.fmt(-after) }) + ' ' + energy.unit : t('food.after.reached')}</div>` : null}
    </div>
    <button class="primary" style="width:100%;margin-top:12px" disabled=${!(v > 0) || tooMuch} onClick=${submit}>${logLabel}</button>
    ${pickOnly ? null : html`<div class="grid2 pc-acts"><button disabled=${!(v > 0) || tooMuch} onClick=${() => onPlate(it)}>${t('food.toPlate')}</button>
      <button aria-pressed=${!!fav} onClick=${toggleFav}>${fav ? '★ ' + t('food.fav.on') : '☆ ' + t('food.fav.add')}</button></div>`}
    <div class="linkrow">
      <button class="linkbtn" onClick=${() => setMore(!more)}>${more ? t('food.lessNutrients') : t('food.moreNutrients')}</button>
      <button class="linkbtn" onClick=${() => { onClose(); navigate(item.kind === 'recipe' ? '/food/recipe/' + doc.id : '/food/item/' + doc.id); }}>${t('food.edit')}</button>
    </div>
    ${more ? html`<${NutrientTable} n=${n}/>` : null}
  <//>`;
}

/* Все нутриенты с подписями */
export function NutrientTable({ n }) {
  const keys = Object.keys(n).filter((k) => k !== 'kcal' && n[k] != null);
  if (!keys.length) return html`<div class="hint">${t('food.noMoreNutrients')}</div>`;
  return html`<div class="ntable">${keys.map((k) => html`<div class="kv"><span>${nutrientLabel(k)}</span><span>${fmtNum(n[k], 2)} ${unitLabel((NUTRIENT_UNITS[k] || {}).unit || '')}</span></div>`)}</div>`;
}

/* ---------- «Быстро»: свой продукт по названию — ИИ сам заполняет КБЖУ на 100 г, правка, «Сохранить» ---------- */
const FAST_KEYS = ['kcal', 'protein', 'fat', 'carbs', 'fiber'];
const FILL_PAUSE_MS = 1500; /* пауза в наборе названия, после которой ИИ заполняет значения */
const FILL_MIN_CHARS = 3;
const inputNum = (v) => String(Math.round(v * 10) / 10).replace('.', ',');

/* Сохраняет продукт в «Мои продукты» и отдаёт его в onSaved (дальше — карточка: граммы → записать).
   Пока значения не правили руками, каждое новое название после паузы заполняется заново;
   правка значений останавливает автозаполнение, вернуть его — «Заполнить заново». */
function FastSheet({ open, draft, onClose, onSaved }) {
  const { repos, store } = useApp();
  const [name, setName] = useState('');
  const [vals, setVals] = useState({});
  const [basis, setBasis] = useState('g'); /* на что указаны значения: 100 г, 100 мл или одна штука */
  const [pieceG, setPieceG] = useState(''); /* вес штуки, если известен */
  const aiRef = useRef(null); /* ответ ИИ на 100 г и вес штуки — чтобы пересчитать при смене «на 100 г / за 1 шт» */
  const [split, setSplit] = useState(null);
  const [ai, setAi] = useState({ busy: false, msg: '', filled: '' });
  const [manual, setManual] = useState(false);
  const [err, setErr] = useState('');
  const nameRef = useRef(null);
  const ctl = useRef(null);
  const basisRef = useRef('g');
  basisRef.current = basis;
  const q = name.trim();
  const ready = aiReady();

  /* значения ИИ в выбранной мере; без веса штуки пересчитать нечем — остаются на 100 г, а мера возвращается к граммам */
  function applyAi(b) {
    const a = aiRef.current;
    if (!a) return;
    const k = b === 'piece' ? (a.pieceGrams ? a.pieceGrams / 100 : null) : 1;
    if (k == null) { setBasis('g'); setPieceG(''); } else setPieceG(b === 'piece' ? inputNum(a.pieceGrams) : '');
    const v = {};
    FAST_KEYS.forEach((key) => { if (a.per100[key] != null) v[key] = inputNum(a.per100[key] * (k == null ? 1 : k)); });
    setVals(v);
  }
  function pickBasis(b) {
    setBasis(b); setErr('');
    if (aiRef.current && !manual && !(b === 'piece' && !aiRef.current.pieceGrams)) applyAi(b);
    else if (b === 'piece' && aiRef.current && !manual) { setVals({}); setPieceG(''); setManual(true); }
  }

  function stop() {
    if (!ctl.current) return;
    ctl.current.abort(); ctl.current = null;
    setAi((x) => Object.assign({}, x, { busy: false, msg: '' }));
  }

  async function fill(text) {
    const s = String(text || '').trim();
    if (!s) return;
    if (ctl.current) ctl.current.abort();
    const c = new AbortController();
    c.q = s; ctl.current = c;
    setErr('');
    setAi((x) => ({ busy: true, msg: t('food.fast.busy'), filled: x.filled }));
    try {
      const r = await aiFill(store, s, { signal: c.signal, today: todayYmd(), now: new Date().toISOString() });
      if (ctl.current !== c) return;
      aiRef.current = { per100: r.per100, pieceGrams: r.pieceGrams };
      applyAi(basisRef.current);
      setSplit(r.per100.protein_animal != null ? { protein_animal: r.per100.protein_animal, protein_plant: r.per100.protein_plant } : null);
      setManual(false);
      setAi({ busy: false, msg: r.note ? t('food.fast.doneNote', { note: r.note.replace(/[.\s]+$/, '') }) : t('food.fast.done'), filled: s });
    } catch (e) {
      if (ctl.current !== c) return;
      setAi({ busy: false, msg: e && e.code === 'cancelled' ? '' : t(aiErrorKey(e), { period: e && e.period ? periodLabel(e.period) : '', limit: e && e.limit }), filled: s });
    } finally { if (ctl.current === c) ctl.current = null; }
  }

  useEffect(() => {
    if (open) {
      setName(draft.name || ''); setVals({}); setBasis('g'); setPieceG(''); aiRef.current = null; setSplit(null); setAi({ busy: false, msg: '', filled: '' }); setManual(false); setErr('');
      takeKeyboard(nameRef.current);
    }
    return () => { if (ctl.current) { ctl.current.abort(); ctl.current = null; } };
  }, [open]);

  /* автозаполнение: новое название → прежний запрос отменяется, после паузы — новый */
  useEffect(() => {
    if (ctl.current && ctl.current.q !== q) stop();
    if (!open || !ready || manual || q.length < FILL_MIN_CHARS || q === ai.filled) return;
    const tm = setTimeout(() => fill(q), FILL_PAUSE_MS);
    return () => clearTimeout(tm);
  }, [open, q, manual]);

  if (!open) return null;
  const setV = (k, v) => { stop(); setVals((x) => Object.assign({}, x, { [k]: v })); setManual(true); setErr(''); };
  const macros = { protein: num(vals.protein) || 0, fat: num(vals.fat) || 0, carbs: num(vals.carbs) || 0 };
  const kcalHint = num(vals.kcal) == null && (macros.protein || macros.fat || macros.carbs) ? kcalFromMacros(macros) : null;

  async function save() {
    setErr('');
    if (!q) { setErr(t('food.editor.needName')); return; }
    const values = {};
    FAST_KEYS.forEach((k) => { values[k] = num(vals[k]); });
    const nutrients = quickFoodNutrients(values, split);
    if (!nutrients) { setErr(t('food.editor.needKcal')); return; }
    const g = basis === 'piece' ? num(pieceG) : basis === 'g' && aiRef.current ? aiRef.current.pieceGrams : null;
    const made = foodFromBasis({ basis, nutrients, pieceGrams: g });
    if (made.base.unit !== 'piece' && made.nutrients.kcal > 950) { setErr(t(basis === 'piece' ? 'food.fast.badWeight' : 'food.fast.badKcal')); return; }
    try {
      const doc = await repos.food.create(Object.assign({ name: q, source: 'user', barcode: draft.barcode || '' }, made));
      onSaved(doc);
    } catch (e) { setErr(t('food.editor.invalid')); }
  }

  const field = (k) => html`<${Field} label=${nutrientLabel(k) + ', ' + unitLabel(NUTRIENT_UNITS[k].unit)}>
    <input inputmode="decimal" value=${vals[k] ?? ''} placeholder=${k === 'kcal' && kcalHint != null ? fmtNum(kcalHint) : ''} onInput=${(e) => setV(k, e.currentTarget.value)}/><//>`;
  const artifact = isArtifact();
  const idle = ready ? t('food.fast.hint') : artifact ? t('ai.artifact.legacyFill') : t('food.photo.noKey');
  return html`<${Sheet} open=${true} onClose=${onClose} title=${t('food.fast.title')}>
    <${Field} label=${t('food.editor.name')}><input ref=${nameRef} value=${name} placeholder=${t('food.editor.namePh')} autocomplete="off" enterkeyhint="done"
      onInput=${(e) => { setName(e.currentTarget.value); setErr(''); }}
      onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); if (ready && q) fill(q); } }}/><//>
    <div class=${'hint fastst' + (ai.msg ? ' io' : '')} aria-live="polite">${ai.msg || idle}${ai.busy ? html`<${Spinner}/>` : null}</div>
    <${Segmented} value=${basis} onChange=${pickBasis} options=${[['g', t('food.editor.per100g')], ['ml', t('food.editor.per100ml')], ['piece', t('food.editor.perPiece')]]}/>
    <div class="grid2" style="margin-top:12px">${FAST_KEYS.map(field)}
      ${basis === 'piece' ? html`<${Field} label=${t('food.fast.pieceG')}><input inputmode="decimal" value=${pieceG} placeholder=${t('food.fast.pieceGPh')} onInput=${(e) => { setPieceG(e.currentTarget.value); setErr(''); }}/><//>` : null}</div>
    <div class="hint">${t(basis === 'piece' ? 'food.fast.perPieceHint' : 'food.fast.per100')}</div>
    ${err ? html`<div class="banner warnb">${err}</div>` : null}
    <button class="primary" style="width:100%;margin-top:12px" disabled=${ai.busy} onClick=${save}>${t('common.save')}</button>
    <div class="linkrow">
      ${ready ? (ai.busy ? html`<button class="linkbtn" onClick=${stop}>${t('food.photo.stop')}</button>`
        : html`<button class="linkbtn" disabled=${!q} onClick=${() => fill(q)}>${ai.filled ? t('food.fast.refill') : t('food.fast.fill')}</button>`)
      : artifact ? null : html`<button class="linkbtn" onClick=${() => { onClose(); navigate('/more/settings'); }}>${t('food.photo.toSettings')}</button>`}
    </div>
  <//>`;
}

/* ---------- фото еды через ИИ ---------- */
function PhotoSheet({ open, date, onClose, onPlate }) {
  const app = useApp();
  const { repos, store } = app;
  const energy = useEnergy();
  const [st, setSt] = useState({ busy: false, rows: [], msg: '', note: '' });
  const [saveLabel, setSaveLabel] = useState(true);
  const ctl = useRef(null);
  const cam = useRef(null), gal = useRef(null);
  useEffect(() => { if (!open) { if (ctl.current) ctl.current.abort(); setSt({ busy: false, rows: [], msg: '', note: '' }); } }, [open]);
  if (!open) return null;
  const hasKey = aiReady();
  const artifact = isArtifact();
  const noPhoto = artifact && artifactAiStatus().status === 'ready' && !artifactAiStatus().photo;

  async function analyze(file) {
    if (!file) return;
    if (ctl.current) ctl.current.abort();
    ctl.current = new AbortController();
    setSt({ busy: true, rows: [], msg: t('food.photo.busy'), note: '' });
    try {
      const r = await aiPhoto(store, file, { signal: ctl.current.signal, today: todayYmd(), now: new Date().toISOString() });
      setSt({ busy: false, rows: r.items.map((x, i) => Object.assign({ key: i, on: true }, x)), msg: r.items.length ? '' : t('food.photo.none'), note: r.note });
    } catch (e) {
      if (e && e.code === 'cancelled') { setSt({ busy: false, rows: [], msg: '', note: '' }); return; }
      setSt({ busy: false, rows: [], msg: t(aiErrorKey(e), { period: e && e.period ? periodLabel(e.period) : '', limit: e && e.limit }), note: '' });
    }
  }

  async function add() {
    const out = [];
    for (const r of st.rows.filter((x) => x.on)) {
      const grams = num(r.grams) || 0;
      const nutr = roundNutrients(scaleNutrients(r.per100, grams / 100), 2);
      if (r.src === 'label' && saveLabel) {
        const f = await repos.food.create({ name: r.name, source: 'ai', base: { amount: 100, unit: 'g' }, nutrients: r.per100 });
        out.push({ ref: { kind: 'food', id: f.id }, name: r.name, amount: grams, nutrients: nutr });
      } else out.push({ ref: { kind: 'quick', id: null }, name: r.name, amount: grams, nutrients: nutr });
    }
    onPlate(out);
  }

  const pick = (ref) => { const el = ref.current; if (el) { el.value = ''; el.click(); } };
  return html`<${Sheet} open=${true} onClose=${onClose} title=${t('food.photo.title')}>
    <input ref=${cam} type="file" accept="image/*" capture="environment" hidden onChange=${(e) => analyze(e.currentTarget.files[0])}/>
    <input ref=${gal} type="file" accept="image/*" hidden onChange=${(e) => analyze(e.currentTarget.files[0])}/>
    ${!hasKey && artifact ? html`<div class="banner">${t('ai.artifact.unavailable')}</div>`
    : noPhoto ? html`<div class="banner">${t('ai.err.images_unavailable')}</div>`
    : !hasKey ? html`<div class="banner">${t('food.photo.noKey')}</div><button class="primary" style="width:100%" onClick=${() => { onClose(); navigate('/more/settings'); }}>${t('food.photo.toSettings')}</button>` : html`
      <div class="hint" style="margin:0 0 10px">${t('food.photo.hint')}</div>
      <div class="grid2"><button class="ib" disabled=${st.busy} onClick=${() => pick(cam)}><${Icon} name="camera"/>${t('food.photo.camera')}</button><button class="ib" disabled=${st.busy} onClick=${() => pick(gal)}><${Icon} name="search"/>${t('food.photo.gallery')}</button></div>`}
    ${st.msg ? html`<div class="prev" style="margin-top:12px">${st.busy ? html`<${Spinner}/> ` : null}${st.msg}</div>` : null}
    ${st.busy ? html`<button style="width:100%;margin-top:8px" onClick=${() => ctl.current && ctl.current.abort()}>${t('food.photo.stop')}</button>` : null}
    ${st.rows.length ? html`<div class="photorows">${st.rows.map((r, i) => {
      const k = (num(r.grams) || 0) / 100;
      return html`<div class="prow3 row">
        <button class=${'ck' + (r.on ? ' on' : '')} aria-label=${r.name} onClick=${() => setSt(Object.assign({}, st, { rows: st.rows.map((x, j) => (j === i ? Object.assign({}, x, { on: !x.on }) : x)) }))}>${r.on ? html`<${Icon} name="check" size=${14}/>` : null}</button>
        <span class="grow"><b>${r.name}</b><small>${r.src === 'label' ? t('food.photo.label') : t('food.photo.estimate')} · ${energy.fmt((r.per100.kcal || 0) * k)} ${energy.unit}</small></span>
        <input class="gin" inputmode="decimal" value=${r.grams} aria-label=${t('food.grams')} onInput=${(e) => setSt(Object.assign({}, st, { rows: st.rows.map((x, j) => (j === i ? Object.assign({}, x, { grams: e.currentTarget.value }) : x)) }))}/><span class="gu">${t('unit.g')}</span>
      </div>`;
    })}</div>
    ${st.note ? html`<div class="hint">${st.note}</div>` : null}
    ${st.rows.some((r) => r.src === 'label') ? html`<${Toggle} on=${saveLabel} onChange=${setSaveLabel} label=${t('food.photo.saveLabel')}/>` : null}
    <button class="primary" style="width:100%;margin-top:12px" onClick=${add}>${t('food.photo.add', { count: st.rows.filter((r) => r.on).length })}</button>` : null}
  <//>`;
}

/* ---------- тарелка ---------- */
function PlateSheet({ open, date, time, meal, energy, onClose, onLog }) {
  const p = usePlate();
  if (!open) return null;
  const items = p.items();
  return html`<${Sheet} open=${true} onClose=${onClose} title=${t('food.plate.title', { count: items.length })}>
    ${items.map((x) => html`<div class="prow3 row">
      <span class="grow"><b>${x.name}</b><small>${x.amount || x.servingId ? amountText(x) + ' · ' : ''}${energy.fmt(x.nutrients.kcal)} ${energy.unit} · ${macroLine(x.nutrients)}</small></span>
      <button class="small icn danger" aria-label=${t('food.delete')} onClick=${() => p.remove(x.key)}><${Icon} name="close" size=${14}/></button>
    </div>`)}
    <div class="kv tot" style="margin-top:6px"><span>${t('food.plate.total')}</span><span>${energy.fmt(p.totals().kcal)} ${energy.unit}</span></div>
    <div class="hint">${t('food.plate.when', { d: t(MEAL_KEY[meal]), t: time })}</div>
    <div class="grid2" style="margin-top:12px"><button onClick=${() => { p.clear(); onClose(); }}>${t('food.plate.clear')}</button><button class="primary" disabled=${!items.length} onClick=${onLog}>${t('food.plate.log')}</button></div>
  <//>`;
}
