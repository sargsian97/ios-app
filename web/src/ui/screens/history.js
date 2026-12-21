/* История: календарь месяца с отметками (еда, тренировка, взвешивание), сводка выбранного дня со ссылками,
   средние за 7 дней и за месяц, «Удалить день». Заменяет экран истории старого журнала. */
import { html, useApp, useData, useState, navigate, todayYmd } from '../core.js';
import { Page, Card, Confirm } from '../kit.js';
import { Icon } from '../icons.js';
import { t, fmtNum, fmtSigned, fmtDate } from '../../i18n/index.js';
import { addDays, workoutsBetween, stepsOn } from '../../data/journal.js';
import { dayTotals } from '../../domain/nutrition.js';
import { workoutSummary, sortLogs } from '../../domain/workout.js';
import { dayBudget, weekStats } from '../food/budget.js';
import { burnFor } from '../food/burn.js';
import { isFoodDay } from '../../domain/expenditure.js';
import { dayPath } from './food/diary.js';
import { useCatalog, exName, wdShort, weightUnit, fmtWeight } from '../train/catalog.js';
import { useEnergy } from '../food/parts.js';
import { StepsSheet } from '../train/steps.js';
import { toDisplay } from '../../domain/units.js';

const COLS = ['macroPrograms', 'dietProfile', 'goals', 'microGoals', 'foodEntries', 'dayEntries', 'workoutLogs', 'scaleEntries', 'stepsEntries', 'expenditureSettings', 'dayTargets', 'profile'];
const monthOf = (ymd) => ymd.slice(0, 7);
const pad = (n) => String(n).padStart(2, '0');

function shiftMonth(ym, k) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1);
}

export function History({ route }) {
  const app = useApp();
  const { repos, store } = app;
  useData(COLS);
  const cat = useCatalog();
  const energy = useEnergy();
  const today = todayYmd();
  const [sel, setSel] = useState(route.query.d || today);
  const [month, setMonth] = useState(monthOf(route.query.d || today));
  const [ask, setAsk] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const units = repos.profile.get().units;
  const toE = (kcal) => toDisplay('energy', kcal || 0, units);

  /* отметки месяца */
  const [y, m] = month.split('-').map(Number);
  const first = month + '-01', dim = new Date(Date.UTC(y, m, 0)).getUTCDate(), last = month + '-' + pad(dim);
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  /* день с едой — и тот, где вместо записей введён ручной итог */
  const foodDays = new Set(repos.foodEntry.dates().concat(repos.dayEntry.list((d) => isFoodDay([], d)).map((d) => d.id)).filter((d) => d >= first && d <= last));
  const trainDays = new Set(workoutsBetween(store, first, last).map((w) => w.date));
  const weighDays = new Set(repos.scaleEntry.between(first, last).map((s) => s.date));

  /* выбранный день */
  const entries = repos.foodEntry.byDate(sel);
  const dayDoc = repos.dayEntry.get(sel);
  const totals = dayTotals(entries, dayDoc);
  const hasFood = isFoodDay(entries, dayDoc);
  const marks = !!(dayDoc && (dayDoc.fasting || dayDoc.partial || dayDoc.manualTotals || dayDoc.note));
  const logs = sortLogs(workoutsBetween(store, sel, sel));
  const weigh = repos.scaleEntry.byDate(sel).slice(-1)[0] || null;
  const steps = stepsOn(store, sel);
  const budget = dayBudget(app, sel);
  const burn = burnFor(app, sel, today);
  const week = weekStats(app, sel, today);

  /* месяц: завершённые дни с едой (без неполных), средние, баланс к расходу */
  let mn = 0, mEat = 0, mBurn = 0;
  for (let d = first; d <= last && d < today; d = addDays(d, 1)) {
    const doc = repos.dayEntry.get(d);
    if (!foodDays.has(d) || (doc && doc.partial)) continue;
    mn++; mEat += dayTotals(repos.foodEntry.byDate(d), doc).kcal || 0; mBurn += burnFor(app, d, today).kcal;
  }

  /* без программы и без единой записи еды цель и расход были бы числами «из головы» */
  const known = budget.source !== 'none';

  async function deleteDay() {
    setAsk(false);
    await store.batch(['foodEntries', 'workoutLogs', 'stepsEntries'].flatMap((col) => store.list(col).filter((d) => d.date === sel).map((d) => ({ op: 'remove', col, id: d.id })))
      .concat(dayDoc ? [repos.dayEntry.removeOp(sel)] : []));
  }
  const pick = (d) => { setSel(d); navigate('/more/history?d=' + d, { replace: true }); };

  return html`<${Page} title=${t('hist.title')} back="/more" backLabel=${t('nav.more')}>
    <div class="card pad hist-cal">
      <div class="calh">
        <div class="calt">${fmtDate(first, 'month')}</div>
        <div class="calnav">
          <button class="small" onClick=${() => { setMonth(monthOf(today)); pick(today); }}>${t('hist.today')}</button>
          <button class="small icn" aria-label=${t('hist.prevMonth')} onClick=${() => setMonth(shiftMonth(month, -1))}><${Icon} name="left"/></button>
          <button class="small icn" aria-label=${t('hist.nextMonth')} onClick=${() => setMonth(shiftMonth(month, 1))}><${Icon} name="right"/></button>
        </div>
      </div>
      <div class="cal2">
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => html`<div class=${'cw' + (i > 4 ? ' we' : '')}>${wdShort(i)}</div>`)}
        ${Array.from({ length: offset }, () => html`<div></div>`)}
        ${Array.from({ length: dim }, (_, i) => {
          const d = month + '-' + pad(i + 1);
          return html`<button type="button" class=${'cell' + (d > today ? ' fut' : '') + (d === today ? ' tod' : '') + (d === sel ? ' sel' : '')} aria-pressed=${d === sel} onClick=${() => pick(d)}>
            <span class="cc"><span class="cn">${i + 1}</span></span>
            <span class="cdots">${foodDays.has(d) ? html`<i class="d-food"></i>` : null}${trainDays.has(d) ? html`<i class="d-train"></i>` : null}${weighDays.has(d) ? html`<i class="d-weight"></i>` : null}</span>
          </button>`;
        })}
      </div>
      <div class="legend"><span><i class="d-food"></i>${t('hist.legend.food')}</span><span><i class="d-train"></i>${t('hist.legend.train')}</span><span><i class="d-weight"></i>${t('hist.legend.weight')}</span></div>
    </div>

    <div class="card pad hist-day">
      <div class="rl">${fmtDate(sel, 'full')}</div>
      <div class="list" style="margin-top:8px">
        <button class="lrow" type="button" onClick=${() => navigate(dayPath(sel, 'history'))}>
          <span class="lico" style="--cc:var(--k-food)"><${Icon} name="food"/></span>
          <span class="ltext"><span class="ll">${t('hist.food')}</span><span class="ls">${entries.length ? t('hist.foodV', { kcal: energy.fmt(totals.kcal), u: energy.unit, entries: t('food.days.entries', { count: entries.length }) }) : hasFood ? energy.fmt(totals.kcal) + ' ' + energy.unit + ' · ' + t('food.flag.manual') : t('hist.noFood')}</span></span>
          <${Icon} name="right" cls="chev"/></button>
        ${logs.length ? logs.map((w) => { const sum = workoutSummary(w); return html`<button class="lrow" type="button" onClick=${() => navigate('/train/log/' + w.id)}>
          <span class="lico" style="--cc:var(--k-str)"><${Icon} name="train"/></span>
          <span class="ltext"><span class="ll">${w.name || (w.exercises[0] ? exName(w.exercises[0], cat.byId) : t('train.session.untitled'))}</span><span class="ls">${t('train.sum.sets', { count: sum.sets })}${sum.volumeKg ? ' · ' + fmtWeight(sum.volumeKg, units, 0) + ' ' + weightUnit(units) : ''}</span></span>
          <${Icon} name="right" cls="chev"/></button>`; }) : html`<button class="lrow" type="button" onClick=${() => navigate('/train?d=' + sel)}>
          <span class="lico" style="--cc:var(--k-str)"><${Icon} name="train"/></span>
          <span class="ltext"><span class="ll">${t('hist.train')}</span><span class="ls">${t('hist.noTrain')}</span></span>
          <${Icon} name="right" cls="chev"/></button>`}
        <button class="lrow" type="button" onClick=${() => navigate('/body/history')}>
          <span class="lico" style="--cc:var(--k-body)"><${Icon} name="scale"/></span>
          <span class="ltext"><span class="ll">${t('hist.weight')}</span></span>
          <span class="lv">${weigh ? fmtWeight(weigh.weightKg, units) + ' ' + weightUnit(units) : '—'}</span>
          <${Icon} name="right" cls="chev"/></button>
        <button class="lrow" type="button" onClick=${() => setStepsOpen(true)}>
          <span class="lico" style="--cc:var(--k-steps)"><${Icon} name="steps"/></span>
          <span class="ltext"><span class="ll">${t('hist.steps')}</span></span>
          <span class="lv">${steps != null ? fmtNum(steps) : '—'}</span>
          <${Icon} name="right" cls="chev"/></button>
      </div>
      ${known ? html`<div class="kv" style="margin-top:10px"><span>${t('hist.target')} · ${t(budget.source === 'program' ? 'hist.src.program' : 'hist.src.journal')}</span><span>${budget.kcal ? energy.fmt(budget.kcal) + ' ' + energy.unit : '—'}</span></div>
      <div class="kv"><span>${t('hist.burned')}</span><span>${energy.fmt(burn.kcal)} ${energy.unit}</span></div>
      ${hasFood ? (sel < today ? html`<div class="kv tot"><span>${t('hist.balance')}</span><span>${fmtSigned(toE(totals.kcal) - toE(burn.kcal))} ${energy.unit}</span></div>` : html`<div class="hint">${t('hist.openDay')}</div>`) : null}
      <div class="hint" style="margin-top:8px">${t('hist.week', { d: fmtDate(week.from) + ' – ' + fmtDate(week.to) })}: ${week.n ? t('hist.weekV', { e: energy.fmt(week.eat), b: energy.fmt(week.bur), w: week.w1 != null ? fmtWeight(week.w1, units) + (week.w0 != null ? ' (' + fmtSigned(week.w1 - week.w0, 1) + ')' : '') : '—' }) : t('hist.weekNone')}</div>` : html`<div class="hint" style="margin-top:10px">${t('hist.unknown')}</div>`}
      ${entries.length || logs.length || steps != null || marks ? html`<button class="danger" style="width:100%;margin-top:12px" onClick=${() => setAsk(true)}>${t('hist.delete')}</button>` : null}
    </div>

    <${Card} title=${t('hist.month')}>
      ${mn ? html`<div class="kv"><span>${t('tdee.avgIntake')}</span><span>${energy.fmt(mEat / mn)} ${energy.unit}</span></div>
        <div class="kv"><span>${t('tdee.avgTdee')}</span><span>${energy.fmt(mBurn / mn)} ${energy.unit}</span></div>
        <div class="kv tot"><span>${t('tdee.avgBalance')}</span><span>${fmtSigned(toE(mEat / mn) - toE(mBurn / mn))} ${energy.unit}</span></div>
        <div class="hint">${t('tdee.daysCounted', { count: mn })}</div>` : html`<div class="hint">${t('hist.monthNone')}</div>`}
    <//>
    <${StepsSheet} open=${stepsOpen} date=${sel} onClose=${() => setStepsOpen(false)}/>
    ${ask ? html`<${Confirm} text=${t('hist.deleteAsk', { d: fmtDate(sel, 'long') })} yes=${t('common.delete')} danger=${true} onNo=${() => setAsk(false)} onYes=${deleteDay}/>` : null}
  <//>`;
}
