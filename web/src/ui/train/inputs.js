/* Поля ввода тренировки: число с запятой (текст хранится, пока поле в фокусе), шкала RIR, настройки подхода. */
import { html, useState, useEffect, useRef, registerFlush } from '../core.js';
import { toast } from '../toast.js';
import { setActiveField, clearActiveField } from './keybar.js';
import { Sheet } from '../kit.js';
import { t, fmtNum } from '../../i18n/index.js';
import { SET_TYPES } from '../../data/models/workout.js';
import { setTypeLabel } from './catalog.js';
import { BarPreview } from './bar.js';

export function parseNum(s) {
  const v = String(s == null ? '' : s).trim().replace(/\s/g, '').replace(',', '.');
  if (v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

/* Число: value — число или null; onCommit(число|null) на каждый ввод.
   bar — описание для панели над клавиатурой: { kind, step, stepLabel, onStep(dir), onNext, onPlates } */
export function NumIn({ value, onCommit, placeholder, mode = 'decimal', label, digits = 2, cls, bar = null }) {
  const [text, setText] = useState(null);
  const fmt = (v) => (v == null ? '' : fmtNum(Math.round(v * 10 ** digits) / 10 ** digits, digits).replace(/\s/g, ''));
  const shown = text != null ? text : fmt(value);
  /* значение поменяли снаружи (кнопки −/+), пока поле в фокусе — показываем новое */
  useEffect(() => { if (text != null && parseNum(text) !== value) setText(fmt(value)); }, [value]);
  return html`<input class=${cls || ''} inputmode=${mode} value=${shown} placeholder=${placeholder == null ? '' : placeholder} aria-label=${label}
    onFocus=${(e) => { setText(shown); if (bar) setActiveField(Object.assign({ input: e.target }, bar)); setTimeout(() => { try { e.target.select(); } catch (x) { /* iOS */ } }, 0); }}
    onInput=${(e) => { const v = e.currentTarget.value; setText(v); onCommit(parseNum(v)); }}
    onBlur=${(e) => { setText(null); if (bar) clearActiveField(e.target); }}/>`;
}

const RIR = [[0, 'train.rir.0'], [1, 'train.rir.1'], [2, 'train.rir.2'], [3, 'train.rir.3'], [4, 'train.rir.4'], [5, 'train.rir.5']];

/* Шкала RIR: сколько повторов осталось в запасе */
export function RirSheet({ open, value, target, onPick, onClose }) {
  return html`<${Sheet} open=${open} onClose=${onClose} title=${t('train.rir.title')}>
    <p class="hint" style="margin:0 0 10px">${t('train.rir.hint')}</p>
    <div class="list">${RIR.map(([v, k]) => html`<button class=${'lrow' + (value === v ? ' sel' : '')} type="button" onClick=${() => onPick(v)}>
      <span class="wk-rirn">${v === 5 ? '5+' : v}</span><span class="ltext"><span class="ll">${t(k)}</span>${target === v ? html`<span class="ls">${t('train.rir.target')}</span>` : null}</span>
      ${value === v ? html`<span class="lv">✓</span>` : null}</button>`)}</div>
    <button style="width:100%;margin-top:10px" onClick=${() => onPick(null)}>${t('train.rir.clear')}</button>
  <//>`;
}

/* Настройки подхода: тип, сторона, частичные повторы, удаление */
export function SetSheet({ open, set, onChange, onDelete, onClose, loadout = null, units = null }) {
  if (!open || !set) return null;
  return html`<${Sheet} open=${open} onClose=${onClose} title=${t('train.set.title')}>
    ${loadout && !loadout.belowBar ? html`<div class="ss-plates">
      <${BarPreview} items=${loadout.items} mode="per_side"/>
      <div class="hint">${loadout.items.length ? t('plates.perSide') + ': ' + loadout.items.map((p) => fmtNum(p.label, 2)).join(' · ') : t('plates.barOnly')}${loadout.exact ? '' : ' · ' + t('plates.closest', { w: fmtNum(loadout.total, 2) })}</div>
    </div>` : null}
    <div class="ltitle">${t('train.set.type')}</div>
    <div class="list">${SET_TYPES.map((k) => html`<button class=${'lrow' + (set.type === k ? ' sel' : '')} type="button" onClick=${() => onChange({ type: k })}>
      <span class="ltext"><span class="ll">${setTypeLabel(k)}</span></span>${set.type === k ? html`<span class="lv">✓</span>` : null}</button>`)}</div>
    <div class="ltitle">${t('train.set.side')}</div>
    <div class="pills" role="radiogroup">${['both', 'left', 'right'].map((k) => html`<button role="radio" aria-checked=${(set.side || 'both') === k} class=${'pill' + ((set.side || 'both') === k ? ' on' : '')} onClick=${() => onChange({ side: k })}>${k === 'both' ? t('side.both') : k === 'left' ? t('side.left') : t('side.right')}</button>`)}</div>
    <div class="grid2" style="margin-top:12px">
      <label class="fld"><span class="lbl">${t('train.set.partials')}</span><${NumIn} mode="numeric" value=${set.partials} onCommit=${(v) => onChange({ partials: v == null ? null : Math.max(0, Math.round(v)) })} label=${t('train.set.partials')}/></label>
      <label class="fld"><span class="lbl">${t('train.set.perSide')}</span><button class=${'sw' + (set.perSide ? ' on' : '')} role="switch" aria-checked=${!!set.perSide} aria-label=${t('train.set.perSide')} onClick=${() => onChange({ perSide: !set.perSide })}><i></i></button></label>
    </div>
    <button class="danger" style="width:100%;margin-top:14px" onClick=${onDelete}>${t('train.set.delete')}</button>
  <//>`;
}

/* Автосохранение черновика редактора: queue(doc) — записать с задержкой, flush() — сразу, drop() — забыть
   (перед удалением). Уход с экрана и сворачивание приложения записывают сами. */
const AUTOSAVE_MS = 400;
export function useAutosave(save) {
  const ref = useRef(null);
  if (!ref.current) {
    const box = { doc: null, timer: null, save };
    box.flush = () => {
      clearTimeout(box.timer);
      const doc = box.doc;
      box.doc = null;
      return doc ? Promise.resolve(box.save(doc)).catch(() => toast({ text: t('train.autosave.fail') })) : Promise.resolve();
    };
    box.queue = (doc) => { box.doc = doc; clearTimeout(box.timer); box.timer = setTimeout(box.flush, AUTOSAVE_MS); };
    box.drop = () => { clearTimeout(box.timer); box.doc = null; };
    ref.current = box;
  }
  ref.current.save = save;
  useEffect(() => { const off = registerFlush(ref.current.flush); return () => { off(); ref.current.flush(); }; }, []);
  return ref.current;
}

/* Кардио в тренировке и в истории: скорость, наклон, пульс, калории с часов и свои, шаги */
export function CardioFields({ e, onEx }) {
  const c = e.cardio || {};
  const set = (k, v) => onEx({ cardio: Object.assign({ inSteps: true }, c, { [k]: v }) });
  const F = [['speedKmh', 'cardio.speed', 1], ['inclinePct', 'cardio.incline', 1], ['avgHr', 'cardio.avgHr', 0], ['maxHr', 'cardio.maxHr', 0], ['kcalWatch', 'cardio.kcalWatch', 0], ['kcal', 'cardio.kcal', 0], ['steps', 'cardio.steps', 0]];
  return html`<div class="grid2 wk-cardio">
    ${F.map(([k, l, d]) => html`<label class="fld"><span class="lbl">${t(l)}</span><${NumIn} mode=${d ? 'decimal' : 'numeric'} digits=${d} value=${c[k]} label=${t(l)} onCommit=${(v) => set(k, v == null ? null : d ? v : Math.round(v))}/></label>`)}
    <label class="fld"><span class="lbl">${t('cardio.inSteps')}</span><button class=${'sw' + (c.inSteps !== false ? ' on' : '')} role="switch" aria-checked=${c.inSteps !== false} aria-label=${t('cardio.inSteps')} onClick=${() => set('inSteps', c.inSteps === false)}><i></i></button></label>
  </div>`;
}
