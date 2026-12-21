/* История тела: взвешивания и замеры по дням, правка и удаление. */
import { html, useApp, useData, useState } from '../../core.js';
import { Page, Empty } from '../../kit.js';
import { Icon } from '../../icons.js';
import { t, fmtNum, fmtDate } from '../../../i18n/index.js';
import { toDisplay, unitKey } from '../../../domain/units.js';
import { WeighSheet, MeasureSheet } from './sheets.js';
import { measureLabel } from './labels.js';

export function BodyHistory() {
  const { repos } = useApp();
  useData(['scaleEntries', 'bodyEntries', 'profile']);
  const units = repos.profile.get().units;
  const [limit, setLimit] = useState(40);
  const [sheet, setSheet] = useState(null);
  const days = {};
  repos.scaleEntry.list().forEach((s) => { (days[s.date] = days[s.date] || { scale: [], body: null }).scale.push(s); });
  repos.bodyEntry.list().forEach((b) => { (days[b.date] = days[b.date] || { scale: [], body: null }).body = b; });
  const dates = Object.keys(days).sort().reverse();
  const wu = t(unitKey('weight', units)), lu = t(unitKey('length', units));
  const months = [];
  dates.slice(0, limit).forEach((d) => { const m = d.slice(0, 7); let g = months[months.length - 1]; if (!g || g.m !== m) months.push(g = { m, days: [] }); g.days.push(d); });
  const weighRow = (d, s) => html`<button class="lrow" onClick=${() => setSheet({ kind: 'weigh', entry: s })}>
    <span class="lico" style="--cc:var(--k-body)"><${Icon} name="scale"/></span>
    <span class="ltext"><span class="ll">${fmtDate(d, 'wday')}</span><span class="ls">${[s.time, s.bodyFatPct != null ? t('body.fatShort', { v: fmtNum(s.bodyFatPct, 1) }) : null, s.source === 'legacy' ? t('food.src.legacy') : null].filter(Boolean).join(' · ') || t('body.weighing')}</span></span>
    <span class="lv"><b>${fmtNum(toDisplay('weight', s.weightKg, units), 2)}</b> ${wu}</span></button>`;
  const measureRow = (d, b) => {
    const keys = Object.keys(b.measurements).filter((k) => b.measurements[k] != null);
    const head = keys.slice(0, 3).map((k) => measureLabel(k) + ' ' + fmtNum(toDisplay('length', b.measurements[k], units), 1)).join(' · ');
    return html`<button class="lrow" onClick=${() => setSheet({ kind: 'measure', date: d })}>
      <span class="lico" style="--cc:var(--k-cal)"><${Icon} name="ruler"/></span>
      <span class="ltext"><span class="ll">${fmtDate(d, 'wday')}</span><span class="ls">${head ? head + ' ' + lu + (keys.length > 3 ? ' · ' + t('body.moreN', { n: keys.length - 3 }) : '') : b.bodyFatPct != null ? t('body.fatShort', { v: fmtNum(b.bodyFatPct, 1) }) : t('body.measures')}</span></span>
      <span class="lv">${t('body.measuresN', { count: keys.length })}</span></button>`;
  };
  return html`<${Page} title=${t('body.history')} back="/body" backLabel=${t('body.title')}>
    ${months.length ? months.map((g) => html`<div class="ltitle">${fmtDate(g.m + '-01', 'month')}</div>
      <div class="list">${g.days.map((d) => html`${days[d].scale.sort((a, b) => (b.time || '').localeCompare(a.time || '')).map((s) => weighRow(d, s))}${days[d].body ? measureRow(d, days[d].body) : null}`)}</div>`)
      : html`<${Empty} icon="scale" text=${t('body.noWeight')}><button class="primary" onClick=${() => setSheet({ kind: 'weigh' })}>${t('body.weighIn')}</button><//>`}
    ${dates.length > limit ? html`<button style="width:100%" onClick=${() => setLimit(limit + 40)}>${t('body.more')}</button>` : null}
    <${WeighSheet} open=${sheet && sheet.kind === 'weigh'} entry=${sheet && sheet.entry} onClose=${() => setSheet(null)}/>
    <${MeasureSheet} open=${sheet && sheet.kind === 'measure'} date=${sheet && sheet.date} onClose=${() => setSheet(null)}/>
  <//>`;
}
