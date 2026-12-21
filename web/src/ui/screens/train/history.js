/* История тренировок: список по месяцам, карточка тренировки с итогами и рекордами, правка и удаление. */
import { html, useApp, useData, useState, useEffect, useRef, navigate, goBack, todayYmd } from '../../core.js';
import { Page, Card, Confirm, Field } from '../../kit.js';
import { Icon } from '../../icons.js';
import { t, fmtNum, fmtDate } from '../../../i18n/index.js';
import { sortLogs, workoutSummary, findRecords, cardioPace, legacyCardioType, blankSet, isEmptySet } from '../../../domain/workout.js';
import { isCardio } from '../../../domain/exercises.js';
import { uid } from '../../../data/ids.js';
import { ExercisePicker } from '../../train/picker.js';
import { toast } from '../../toast.js';
import { toDisplay, fromDisplay, unitKey } from '../../../domain/units.js';
import { useCatalog, exName, fmtSet, fmtDuration, recordLabel, weightUnit, fmtWeight, setTypeShort, cardioTypeLabel } from '../../train/catalog.js';
import { NumIn, CardioFields } from '../../train/inputs.js';
import { startWorkout } from './train.js';
import { StrengthKcalCard } from '../../train/zepp.js';

/* Строка тренировки в списке */
export function LogRow({ w, byId, units }) {
  const sum = workoutSummary(w);
  const cardio = (w.exercises || []).length && w.exercises.every((e) => e.cardio);
  const parts = [];
  if (w.durationSec) parts.push(fmtDuration(w.durationSec));
  if (cardio) {
    if (sum.distanceM) parts.push(fmtNum(Math.round(toDisplay('distance', sum.distanceM / 1000, units) * 100) / 100, 2) + ' ' + t(unitKey('distance', units)));
  } else {
    parts.push(t('train.sum.sets', { count: sum.sets }));
    if (sum.volumeKg) parts.push(fmtNum(Math.round(toDisplay('weight', sum.volumeKg, units))) + ' ' + weightUnit(units));
  }
  const name = w.name || (w.exercises[0] ? exName(w.exercises[0], byId) : t('train.session.untitled'));
  /* значок — буква шаблона («День A» → A), иначе первая буква названия; кардио — сердце */
  const last = name.trim().split(/\s+/).pop() || '';
  const letter = last.length <= 2 ? last.toUpperCase() : name.trim().charAt(0).toUpperCase();
  const dur = parts[0] && w.durationSec ? parts.shift() : null;
  return html`<button class="lrow wlog" type="button" onClick=${() => navigate('/train/log/' + w.id)}>
    <span class="wl-b" style=${'--cc:' + (cardio ? 'var(--k-steps)' : 'var(--k-str)')}>${cardio ? html`<${Icon} name="heart"/>` : letter}</span>
    <span class="ltext"><span class="ll">${name}</span><span class="ls">${fmtDate(w.date, 'wday')}${dur ? ' · ' + dur : ''}</span>${parts.length ? html`<span class="ls">${parts.join(' · ')}</span>` : null}</span>
    ${(w.records || []).length ? html`<span class="lbadge wk-pr">${t('train.pr.badge', { n: w.records.length })}</span>` : null}
  </button>`;
}

export function WorkoutHistory() {
  const { repos } = useApp();
  useData(['workoutLogs', 'profile']);
  const cat = useCatalog();
  const units = repos.profile.get().units;
  const logs = sortLogs(repos.workout.list());
  const months = [];
  logs.forEach((w) => { const m = w.date.slice(0, 7); let g = months[months.length - 1]; if (!g || g.m !== m) months.push(g = { m, items: [] }); g.items.push(w); });
  return html`<${Page} title=${t('train.history')} icon="cal" color="linear-gradient(135deg,#9B99FF,#5856D6)" back="/train" backLabel=${t('nav.train')}>
    ${!logs.length ? html`<div class="card empty">${t('train.history.empty')}</div>` : null}
    ${months.map((g) => html`<div class="ltitle">${fmtDate(g.m + '-01', 'month')} · ${g.items.length} ${t('train.week.workouts', { count: g.items.length })}</div>
      <div class="list">${g.items.map((w) => html`<${LogRow} w=${w} byId=${cat.byId} units=${units}/>`)}</div>`)}
  <//>`;
}

export function WorkoutLog({ route }) {
  const app = useApp();
  const { repos } = app;
  useData(['workoutLogs', 'profile', 'workoutSessions']);
  const cat = useCatalog();
  const units = repos.profile.get().units;
  const id = decodeURIComponent(route.parts[2] || '');
  const w = repos.workout.get(id);
  const [edit, setEdit] = useState(false);
  const [ask, setAsk] = useState(null);
  const [picker, setPicker] = useState(false);
  const added = useRef(new Set()); /* подходы, добавленные в этой правке: оставшиеся пустыми не сохраняются */
  const dropRef = useRef(null);
  dropRef.current = () => {
    const cur = repos.workout.get(id);
    if (!cur || !added.current.size) return;
    let changed = false;
    const exercises = cur.exercises.map((e) => {
      const sets = e.sets.filter((x) => !(added.current.has(x.id) && isEmptySet(x, { exercise: cat.byId[e.exerciseId] || null, entry: e })));
      if (sets.length === e.sets.length) return e;
      changed = true;
      return Object.assign({}, e, { sets });
    }).filter((e) => e.sets.length);
    added.current.clear();
    if (changed) repos.workout.update(id, { exercises });
  };
  useEffect(() => () => dropRef.current(), []);
  if (!w) return html`<${Page} title=${t('train.history')} back="/train/history" backLabel=${t('train.history')}><div class="card empty">${t('train.log.none')}</div><//>`;
  const sum = workoutSummary(w);
  const fresh = () => repos.workout.get(id);
  const upd = (patch) => repos.workout.update(w.id, patch);
  const updEx = (ei, fn) => upd({ exercises: fresh().exercises.map((e, i) => (i === ei ? fn(e) : e)) });
  const updSet = (ei, si, patch) => updEx(ei, (e) => Object.assign({}, e, { sets: e.sets.map((x, j) => (j === si ? Object.assign({}, x, patch) : x)) }));
  /* состав изменился — рекорды пересчитываются */
  const setExercises = (exercises) => {
    const cur = fresh();
    if (cur) upd({ exercises, records: findRecords(Object.assign({}, cur, { exercises }), repos.workout.list()) });
  };
  const newSet = (from) => {
    const x = Object.assign(blankSet(uid(), 'normal', null, from && from.perSide), { done: true });
    if (from) ['weight', 'assist', 'reps', 'timeSec', 'distanceM'].forEach((k) => { x[k] = from[k] ?? null; });
    added.current.add(x.id);
    return x;
  };
  const addSet = (ei) => updEx(ei, (e) => Object.assign({}, e, { sets: e.sets.concat([newSet(e.sets.filter((x) => x.type !== 'warmup').pop())]) }));
  function addExercise(ex) {
    setPicker(false);
    upd({ exercises: fresh().exercises.concat([{ id: uid(), exerciseId: ex.id, name: ex.name, planItemId: '', group: '', groupKind: null, target: null, sets: [newSet(null)], cardio: isCardio(ex) ? { inSteps: true } : null, notes: '', skipped: false }]) });
  }
  function removeExercise(ei) {
    const list = fresh().exercises, gone = list[ei];
    setExercises(list.filter((_, i) => i !== ei));
    toast({ text: t('train.log.exRemoved', { name: exName(gone, cat.byId) }), action: { label: t('common.undo'), run: () => {
      const cur = fresh();
      if (!cur) return;
      const back = cur.exercises.slice();
      back.splice(Math.min(ei, back.length), 0, gone);
      setExercises(back);
    } } });
  }
  function finishEdit() {
    dropRef.current();
    setExercises(fresh().exercises.filter((e) => e.sets.length));
    setEdit(false);
  }
  /* у записей, сохранённых раньше, нет «было» — берём из пересчёта */
  const records = (w.records || []).some((r) => r.prev == null) ? (() => {
    const again = findRecords(w, repos.workout.list());
    return w.records.map((r) => (r.prev != null ? r : Object.assign({}, r, { prev: (again.find((x) => x.exerciseId === r.exerciseId && x.kind === r.kind) || {}).prev })));
  })() : w.records || [];
  function repeat() {
    const plan = { id: null, name: w.name, programId: w.programId, sections: [{ id: 'm', kind: 'main', items: w.exercises.map((e) => ({ id: '', exerciseId: e.exerciseId, name: e.name, sets: e.sets.filter((x) => x.type !== 'warmup').length || 1, group: e.group, groupKind: e.groupKind })) }] };
    if (repos.workoutSession.get('current')) { navigate('/train/session'); return; }
    startWorkout(app, { plan, date: todayYmd(), catalog: cat.byId });
  }
  const done = route.query.done === '1';
  return html`<${Page} title=${w.name || t('train.session.untitled')} icon="train" color="linear-gradient(135deg,#9B99FF,#5856D6)" back="/train/history" backLabel=${t('train.history')}
      right=${html`<button class="small" onClick=${() => (edit ? finishEdit() : setEdit(true))}>${edit ? t('common.done') : t('common.edit')}</button>`}>
    ${done ? html`<div class="banner ok wk-saved"><${Icon} name="check"/>${t('train.log.saved')}</div>` : null}
    <div class="hint" style="margin:-6px 0 10px">${fmtDate(w.date, 'long')}${w.source === 'legacy' ? ' · ' + t('train.log.legacy') : ''}</div>
    <div class="wk-tiles">
      <div><small>${t('train.sum.duration')}</small><b>${w.durationSec ? fmtDuration(w.durationSec) : '—'}</b></div>
      <div><small>${t('train.sum.setsT')}</small><b>${sum.sets}</b></div>
      <div><small>${t('train.sum.volume')}</small><b>${sum.volumeKg ? fmtNum(Math.round(toDisplay('weight', sum.volumeKg, units))) : '—'}</b><em>${sum.volumeKg ? weightUnit(units) : ''}</em></div>
    </div>
    ${records.length ? html`<${Card} title=${t('train.pr.title')} icon="target" color="#FF9F0A">
      ${records.map((r) => html`<div class="kv"><span>${exName({ exerciseId: r.exerciseId }, cat.byId)} · ${recordLabel(r.kind)}</span><span><b>${fmtRecord(r.kind, r.value, units)}</b> <small class="hint">${t('train.pr.was', { v: fmtRecord(r.kind, r.prev, units) })}</small></span></div>`)}
    <//>` : null}

    ${w.exercises.map((e, ei) => html`<${LogExercise} key=${e.id || ei} e=${e} ei=${ei} edit=${edit} ex=${cat.byId[e.exerciseId]} byId=${cat.byId} units=${units}
      onSet=${updSet} onEx=${(patch) => updEx(ei, (x) => Object.assign({}, x, patch))} onAddSet=${() => addSet(ei)} onRemove=${() => removeExercise(ei)}
      onRemoveSet=${(si) => updEx(ei, (x) => Object.assign({}, x, { sets: x.sets.filter((_, j) => j !== si) }))}/>`)}
    ${edit ? html`<button class="primary wk-add" onClick=${() => setPicker(true)}><${Icon} name="plus"/>${t('train.ex.add')}</button>` : null}
    <${ExercisePicker} open=${picker} onClose=${() => setPicker(false)} onPick=${addExercise}/>

    ${!cardioOnly(w) ? html`<${StrengthKcalCard} log=${w} collapsed=${true} onStats=${(stats) => upd({ stats })}/>` : null}

    ${edit ? html`<div class="card pad">
      <${Field} label=${t('train.session.name')}><input value=${w.name} onInput=${(ev) => upd({ name: ev.currentTarget.value })}/><//>
      <${Field} label=${t('train.session.date')}><input type="date" value=${w.date} onChange=${(ev) => { const v = ev.currentTarget.value; if (v) upd({ date: v }); }}/><//>
      <div class="grid2">
        <label class="fld"><span class="lbl">${t('train.sum.durationMin')}</span><${NumIn} mode="numeric" value=${w.durationSec != null ? Math.round(w.durationSec / 60) : null} label=${t('train.sum.durationMin')} onCommit=${(v) => upd({ durationSec: v == null ? null : Math.round(v * 60) })}/></label>
      </div>
      <${Field} label=${t('train.session.notes')}><textarea value=${w.notes} onInput=${(ev) => upd({ notes: ev.currentTarget.value })}></textarea><//>
      <button class="danger" style="width:100%" onClick=${() => setAsk(true)}>${t('train.log.delete')}</button>
    </div>` : html`
      ${w.notes ? html`<${Card} title=${t('train.session.notes')} icon="list" color="#8E8E93"><p class="about-p">${w.notes}</p><//>` : null}
      ${statsLine(w) ? html`<div class="hint" style="margin:0 4px 12px">${statsLine(w)}</div>` : null}
      <button class="wk-more" onClick=${repeat}>${t('train.log.repeat')}</button>`}
    ${ask ? html`<${Confirm} text=${t('train.log.deleteAsk')} yes=${t('common.delete')} danger=${true} onNo=${() => setAsk(null)} onYes=${async () => { setAsk(null); await repos.workout.remove(w.id); goBack('/train/history'); }}/>` : null}
  <//>`;
}

/* Упражнение в записи: просмотр или правка. Номера подходов считают только рабочие. */
function LogExercise({ e, ei, edit, ex, byId, units, onSet, onEx, onAddSet, onRemove, onRemoveSet }) {
  const cardio = !!e.cardio;
  const metrics = (ex && ex.metrics) || ['weight', 'reps'];
  const only = (m) => metrics.includes(m) && !metrics.includes('reps');
  const load = metrics.includes('assist') ? 'assist' : 'weight';
  const second = (x) => (only('time') || (x.timeSec != null && x.reps == null) ? 'time' : only('distance') || (x.distanceM != null && x.reps == null) ? 'distance' : 'reps');
  const secondLabel = (k) => (k === 'time' ? t('train.col.sec') : k === 'distance' ? t('unit.m') : t('train.col.reps'));
  let work = 0;
  const num = (x) => { if (x.type !== 'warmup') work++; return x.type && x.type !== 'normal' ? setTypeShort(x.type) : work; };
  return html`<div class="card pad wk-logex">
    <div class="wk-exh"><button class="exn linkish grow" onClick=${() => e.exerciseId && navigate('/train/exercise/' + encodeURIComponent(e.exerciseId))}>${e.group ? html`<span class="wk-grp">${e.group}</span> ` : null}${exName(e, byId)}</button>
      ${edit ? html`<button class="small danger" onClick=${onRemove}>${t('common.delete')}</button>` : null}</div>
    ${edit && e.sets.length ? html`<div class="wk-edithead"><span>${t('train.col.set')}</span>${cardio
      ? html`<span>${t('train.col.min')}</span><span>${t(unitKey('distance', units))}</span><span></span>`
      : html`<span>${load === 'assist' ? t('train.col.assist') : weightUnit(units)}</span><span>${secondLabel(second(e.sets[e.sets.length - 1]))}</span><span>RIR</span>`}<span></span></div>` : null}
    ${e.sets.map((x, si) => {
      const n = num(x);
      if (!edit) return html`<div class="wk-logset"><span class="wk-sn">${n}</span><span>${fmtSet(x, units, { cardio })}</span>${x.rir != null ? html`<span class="hint">RIR ${fmtNum(x.rir)}</span>` : null}</div>`;
      const k = second(x);
      return html`<div class="wk-editset">
        <span class="wk-sn">${n}</span>
        ${cardio ? html`
          <${NumIn} value=${x.timeSec != null ? x.timeSec / 60 : null} digits=${1} label=${t('train.col.min')} onCommit=${(v) => onSet(ei, si, { timeSec: v == null ? null : Math.round(v * 60) })}/>
          <${NumIn} value=${x.distanceM != null ? toDisplay('distance', x.distanceM / 1000, units) : null} label=${t(unitKey('distance', units))} onCommit=${(v) => onSet(ei, si, { distanceM: v == null ? null : Math.round(fromDisplay('distance', v, units) * 1000) })}/>
          <span></span>` : html`
          <${NumIn} value=${toDisplay('weight', x[load], units)} label=${weightUnit(units)} onCommit=${(v) => onSet(ei, si, { [load]: v == null ? null : fromDisplay('weight', v, units) })}/>
          <${NumIn} mode="numeric" value=${k === 'time' ? x.timeSec : k === 'distance' ? x.distanceM : x.reps} label=${secondLabel(k)} onCommit=${(v) => onSet(ei, si, { [k === 'time' ? 'timeSec' : k === 'distance' ? 'distanceM' : 'reps']: v == null ? null : Math.round(v) })}/>
          <${NumIn} value=${x.rir} label="RIR" onCommit=${(v) => onSet(ei, si, { rir: v })}/>`}
        <button class="small icn danger" aria-label=${t('train.set.delete')} onClick=${() => onRemoveSet(si)}><${Icon} name="close" size=${14}/></button>
      </div>`;
    })}
    ${edit && !cardio ? html`<div class="acts wk-acts"><button class="small wk-addset" onClick=${onAddSet}>${t('train.set.add')}</button></div>` : null}
    ${cardio && edit ? html`<${CardioFields} e=${e} onEx=${onEx}/>` : null}
    ${cardio && !edit ? html`<div class="hint">${cardioLine(e, units)}</div>` : null}
    ${e.notes ? html`<div class="hint">${e.notes}</div>` : null}
  </div>`;
}

export function fmtRecord(kind, v, units) {
  if (v == null) return '—';
  if (kind === 'e1rm' || kind === 'weight') return fmtWeight(v, units) + ' ' + weightUnit(units);
  if (kind === 'volume') return fmtNum(Math.round(toDisplay('weight', v, units))) + ' ' + weightUnit(units);
  if (kind === 'timeSec') return fmtDuration(v) === '—' ? fmtNum(v) + ' ' + t('train.col.sec') : fmtDuration(v);
  if (kind === 'distanceM') return fmtNum(Math.round(toDisplay('distance', v / 1000, units) * 100) / 100, 2) + ' ' + t(unitKey('distance', units));
  return fmtNum(v);
}

function cardioLine(e, units) {
  const c = e.cardio || {}, s = e.sets[0] || {};
  const p = cardioPace(s, c);
  const parts = [cardioTypeLabel(legacyCardioType(e.exerciseId))];
  if (p.speedKmh) parts.push(fmtNum(Math.round(toDisplay('distance', p.speedKmh, units) * 10) / 10, 1) + ' ' + t('cardio.perHour', { u: t(unitKey('distance', units)) }));
  if (c.inclinePct != null) parts.push(t('cardio.inclineV', { v: fmtNum(c.inclinePct, 1) }));
  if (c.avgHr) parts.push(t('cardio.hrV', { v: c.avgHr }));
  if (c.kcalWatch) parts.push(t('cardio.kcalV', { v: fmtNum(c.kcalWatch) }));
  if (c.steps) parts.push(t('cardio.stepsV', { v: fmtNum(c.steps) }));
  return parts.join(' · ');
}

/* Только кардио: пульс и калории с часов показываются строкой; у силовой — карточка «Расход силовой» */
const cardioOnly = (w) => (w.exercises || []).length > 0 && w.exercises.every((e) => e.cardio);
function statsLine(w) {
  if (!cardioOnly(w)) return '';
  const st = w.stats || {}, parts = [];
  if (st.avgHr) parts.push(t('cardio.hrV', { v: st.avgHr }));
  if (st.kcalWatch) parts.push(t('cardio.kcalV', { v: fmtNum(st.kcalWatch) }));
  if (st.kcal) parts.push(t('train.stats.kcalV', { v: fmtNum(st.kcal) }));
  if (st.steps) parts.push(t('cardio.stepsV', { v: fmtNum(st.steps) }));
  return parts.join(' · ');
}
