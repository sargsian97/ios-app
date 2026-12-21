/* Шаги: компактная карточка для «Тренировки» и шторка ввода за любой день (её же открывают «Сегодня» и «История»).
   Одна запись на дату; пустое поле удаляет запись. */
import { html, useApp, useData, useState, useEffect, useRef, todayYmd } from '../core.js';
import { Sheet } from '../kit.js';
import { Icon } from '../icons.js';
import { t, fmtNum, fmtDate } from '../../i18n/index.js';
import { addDays, stepsOn } from '../../data/journal.js';
import { wdShort } from './catalog.js';
import { weekdayOf } from '../../domain/calc/dates.js';

export function saveSteps(repos, date, steps) {
  if (steps == null) return repos.stepsEntry.get(date) ? repos.stepsEntry.remove(date) : null;
  const cur = repos.stepsEntry.get(date);
  return repos.stepsEntry.save(Object.assign({}, cur || { id: date, date, source: 'manual' }, { steps }));
}

/* Семь дней, заканчивая end: [{ date, steps }] */
export function stepsWeek(store, end) {
  return Array.from({ length: 7 }, (_, i) => { const date = addDays(end, i - 6); return { date, steps: stepsOn(store, date) }; });
}
/* Среднее по завершённым дням: сегодняшние шаги ещё идут */
export function stepsAverage(days, today) {
  const known = days.filter((d) => d.steps != null && d.date < today);
  return known.length ? Math.round(known.reduce((a, d) => a + d.steps, 0) / known.length) : null;
}

/* Столбики недели; onPick — день нажимается */
function Bars({ days, cur, onPick = null }) {
  const mx = Math.max(1, ...days.map((d) => d.steps || 0));
  return html`<span class="st-bars" role=${onPick ? 'radiogroup' : 'img'} aria-label=${t('steps.aria')}>${days.map((d) => {
    const inner = html`<i class=${d.steps ? '' : 'z'} style=${'--h:' + (d.steps ? Math.max(10, Math.round(d.steps / mx * 100)) : 0) + '%'}></i><small>${onPick ? wdShort(weekdayOf(d.date)) : Number(d.date.slice(8))}</small>`;
    return onPick ? html`<button type="button" role="radio" aria-checked=${d.date === cur} aria-label=${fmtDate(d.date, 'long') + ': ' + (d.steps != null ? fmtNum(d.steps) : t('steps.none'))} class=${d.date === cur ? 'cur' : ''} onClick=${() => onPick(d.date)}>${inner}</button>`
      : html`<span class=${d.date === cur ? 'cur' : ''}>${inner}</span>`;
  })}</span>`;
}

/* Карточка: число за день, среднее, неделя столбиками; вся нажимается — открывает ввод */
export function StepsCard({ date, onOpen }) {
  const { store } = useApp();
  useData(['stepsEntries']);
  const today = todayYmd();
  const days = stepsWeek(store, date);
  const v = days[6].steps, avg = stepsAverage(days, today);
  const missed = date === today && days[5].steps == null && days.slice(0, 5).some((d) => d.steps != null);
  return html`<button class="card stepsc" type="button" onClick=${() => onOpen(missed && v != null ? addDays(date, -1) : date)}>
    <span class="st-l">
      <span class="st-h"><${Icon} name="steps"/>${t('steps.title')}</span>
      <span class="st-v">${v != null ? fmtNum(v) : html`<em>${t('steps.add')}</em>`}</span>
      <span class="st-s">${missed ? t('steps.missedY') : avg != null ? t('steps.avg', { n: fmtNum(avg) }) : t('steps.sub')}</span>
    </span>
    <${Bars} days=${days} cur=${date}/>
  </button>`;
}

/* Ввод шагов: день выбирается столбиком или датой, число — крупным полем */
export function StepsSheet({ open, date, onClose }) {
  const { repos, store } = useApp();
  useData(['stepsEntries']);
  const today = todayYmd();
  const [day, setDay] = useState(date);
  const [v, setV] = useState(null);
  const ref = useRef(null);
  useEffect(() => { if (open) { setDay(date); setV(null); } }, [open, date]);
  if (!open) return null;
  /* неделя, в которой видно и выбранный день, и несколько следующих */
  const ahead = addDays(day, 3), end = ahead > today ? today : ahead;
  const cur = stepsOn(store, day);
  const text = v != null ? v : cur != null ? String(cur) : '';
  const n = Math.round(Number(String(text).replace(/\s/g, '')));
  const bad = String(text).trim() !== '' && !(isFinite(n) && n >= 0 && n <= 200000);
  const pick = (d) => { setDay(d); setV(null); };
  async function save() {
    if (bad) return;
    await saveSteps(repos, day, String(text).trim() === '' ? null : n);
    setV(null);
    onClose();
  }
  return html`<${Sheet} open=${true} onClose=${onClose} title=${t('steps.title')}>
    <div class="st-day"><${Bars} days=${stepsWeek(store, end)} cur=${day} onPick=${pick}/></div>
    <label class="st-date"><b>${day === today ? t('food.today') : day === addDays(today, -1) ? t('food.yesterday') : fmtDate(day, 'long')}</b><${Icon} name="cal" size=${18}/>
      <input type="date" max=${today} value=${day} aria-label=${t('food.pickDate')} onChange=${(e) => { const d = e.currentTarget.value; if (d && d <= today) pick(d); }}/></label>
    <input ref=${ref} class="bigin st-in" inputmode="numeric" enterkeyhint="done" placeholder="0" value=${text} aria-label=${t('steps.ph')} aria-invalid=${bad}
      onInput=${(e) => setV(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}/>
    <button class="primary" style="width:100%;margin-top:14px" disabled=${bad} onClick=${save}>${t('common.save')}</button>
    <div class="hint" style="text-align:center">${t('steps.hint')}</div>
  <//>`;
}
