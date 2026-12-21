/* Резервная копия: сохранить в файл и восстановить из файла. Перед заменой нынешние данные
   откладываются в хранилище файлов — их можно вернуть. */
import { html, useApp, useData, useState, useEffect, todayYmd } from '../core.js';
import { Card, Confirm } from '../kit.js';
import { t, fmtDate } from '../../i18n/index.js';
import { readBackup, summarize } from '../../data/store.js';
import { isArtifact, claudeUse, lsGet, lsSet, safeReload } from '../../services/env.js';

const WELCOME_KEY = 'journal.welcomeDone';
const LAST_KEY = 'journal.lastBackupAt';
export const PRE_IMPORT_KEY = 'pre-import';
export const BACKUP_DUE_DAYS = 7;

/* Когда сохранялась последняя копия (ISO) или null */
export function lastBackupAt() { return lsGet(LAST_KEY) || null; }
/* Пора напомнить о копии: её не было или она старше days дней */
export function backupDue(lastIso, now = Date.now(), days = BACKUP_DUE_DAYS) {
  if (!lastIso) return true;
  const at = Date.parse(lastIso);
  if (!isFinite(at)) return true;
  return now - at >= days * 86400000;
}
function friendly(msg) { return Object.assign(new Error(msg), { friendly: true }); }

/* Сохранение через возможность downloads артефакта claude.ai.
   { status: 'saved' | 'declined' | 'unavailable' | 'failed' } — никогда не бросает */
export async function saveViaDownloads(name, json, use = claudeUse) {
  const d = await use('downloads');
  if (!d || typeof d.save !== 'function') return { status: 'unavailable' };
  try {
    await d.save({ filename: name, data: json });
    return { status: 'saved' };
  } catch (e) {
    const c = e && e.code;
    if (c === 'declined') return { status: 'declined' };
    if (c === 'rate_limited') return { status: 'failed', code: c };
    if (['unavailable', 'not_granted', 'capability_disabled', 'capability_removed'].includes(c)) return { status: 'unavailable', code: c };
    return { status: 'failed', code: c || 'unknown' };
  }
}

/* Имя сохранённого файла; null — пользователь отменил; бросает Error(понятное сообщение), если сохранить нельзя */
export async function exportBackup(store) {
  const json = JSON.stringify(store.exportAll(), null, 1);
  const name = 'journal-backup-' + todayYmd() + '.json';
  /* В артефакте ссылка-скачивание молча не срабатывает (песочница), поэтому сначала downloads */
  if (isArtifact()) {
    const r = await saveViaDownloads(name, json);
    if (r.status === 'saved') return name;
    if (r.status === 'declined') return null;
    if (r.status === 'failed') throw friendly(t('backup.downloadFailed'));
  }
  let file = null;
  try { file = new File([json], name, { type: 'application/json' }); } catch (e) { /* старый Safari */ }
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    return name;
  }
  function fallback() {
    try { return download(); } catch (e) { throw friendly(t('backup.downloadFailed')); }
  }
  let canShare = false;
  try { canShare = !!(file && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { /* нет Web Share */ }
  if (canShare) {
    try {
      await navigator.share({ files: [file], title: t('backup.shareTitle') });
      return name;
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
      return fallback();
    }
  }
  return fallback();
}

/* Сохранить копию и запомнить дату; возвращает сообщение для экрана ('' — пользователь отменил) */
export async function saveBackup(store) {
  try {
    const name = await exportBackup(store);
    if (!name) return '';
    lsSet(LAST_KEY, new Date().toISOString());
    return isArtifact() ? t('backup.downloadSaved', { name }) : t('backup.saved', { name });
  } catch (e) { return e && e.friendly ? e.message : t('backup.failed', { e: (e && e.message) || String(e) }); }
}

/* Отложенные перед заменой данные: { text, data, at } или null */
export async function keptBackup(blobs) {
  try {
    const text = await blobs.get(PRE_IMPORT_KEY);
    const o = text ? JSON.parse(text) : null;
    return o && o.data ? { text, data: o.data, at: new Date(o.exportedAt) } : null;
  } catch (e) { return null; }
}

/* Отложить нынешние данные. Пустым журналом уже отложенное не затираем. */
export async function keepCurrent(store, blobs) {
  if (store.isEmpty() && await keptBackup(blobs)) return;
  await blobs.put(PRE_IMPORT_KEY, JSON.stringify(store.exportAll()));
}

/* Заменить всё, отложив нынешнее. raw — возврат отложенного: без проверки, байт в байт.
   Возвращает { skipped }; ошибка с keep: true — отложить не удалось, ничего не менялось. */
export async function replaceData({ store, blobs, afterImport }, data, { raw = false } = {}) {
  const prev = await keptBackup(blobs);
  try { await keepCurrent(store, blobs); }
  catch (e) {
    /* без IndexedDB откладывать некуда — об этом сказано в окне подтверждения, восстановлению не мешаем */
    if (store.kind !== 'localstorage') throw Object.assign(new Error((e && e.message) || String(e)), { keep: true });
  }
  let res;
  try { res = await store.importAll(data, { raw }); }
  catch (e) {
    /* возврат не удался: отложенное не должно пропасть */
    if (raw && prev) await blobs.put(PRE_IMPORT_KEY, prev.text).catch(() => {});
    throw e;
  }
  await afterImport();
  return res;
}

const dateOf = (d) => (d && isFinite(d.getTime()) ? fmtDate(todayYmd(d), 'full') : t('backup.undated'));
const numbers = (data) => { const c = summarize(data); return { w: c.workouts, f: c.foodDays, b: c.body, p: c.products }; };

function pickFile() {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'application/json,.json'; inp.hidden = true;
    document.body.appendChild(inp);
    inp.addEventListener('change', () => { const f = inp.files && inp.files[0]; inp.remove(); resolve(f || null); });
    inp.addEventListener('cancel', () => { inp.remove(); resolve(null); });
    try { inp.click(); } catch (e) { inp.remove(); resolve(null); }
  });
}

/* Общая логика восстановления: выбрать файл → подтвердить → заменить данные → миграции → перезапуск */
function useRestore() {
  const app = useApp();
  const { store, blobs } = app;
  const [ask, setAsk] = useState(null);
  const [msg, setMsg] = useState('');
  async function start() {
    setMsg('');
    const f = await pickFile();
    if (!f) return;
    let text, copy;
    try { text = await f.text(); } catch (e) { setMsg(t('backup.readFailed')); return; }
    try { copy = readBackup(text); } catch (e) { setMsg(e.message); return; }
    const skipped = copy.skipped ? t('data.skipped', { count: copy.skipped }) : '';
    setAsk({
      data: copy.data, skipped, yes: t('backup.restore'),
      text: html`${t('backup.confirm', Object.assign({ d: dateOf(copy.exportedAt) }, numbers(copy.data)))}<br/><br/>
        ${t('backup.counts', numbers(store.snapshot()))}<br/><br/>
        ${skipped ? html`${skipped}.<br/><br/>` : null}${t('backup.replaces')}${blobs.persistent === false || store.kind === 'localstorage' ? ' ' + t('data.noUndo') : ''}`
    });
  }
  async function undo(kept) {
    setMsg('');
    setAsk({ data: kept.data, raw: true, skipped: '', yes: t('data.undo.yes'), text: t('data.undo.confirm', { d: dateOf(kept.at) }) });
  }
  async function confirm() {
    const { data, raw, skipped } = ask; setAsk(null);
    try {
      await replaceData(app, data, { raw });
      lsSet(WELCOME_KEY, '1');
      setMsg(t('backup.done') + (skipped ? ' ' + skipped + '.' : ''));
      setTimeout(() => { if (!safeReload()) setMsg(t('backup.reloadManual')); }, 600);
    } catch (e) {
      const m = (e && e.message) || String(e);
      setMsg(e && e.keep ? t('data.keepFailed', { e: m }) : t('backup.failed', { e: m }));
    }
  }
  const dialog = ask ? html`<${Confirm} text=${ask.text} yes=${ask.yes} onYes=${confirm} onNo=${() => setAsk(null)}/>` : null;
  return { start, undo, msg, dialog };
}

/* Карточка на дашборде при первом запуске, если данных ещё нет */
export function ImportCard() {
  const { store } = useApp();
  useData(['workouts', 'body', 'food', 'foods', 'templates', 'days', 'foodEntries', 'scaleEntries', 'workoutLogs']);
  const [skipped, setSkipped] = useState(lsGet(WELCOME_KEY) === '1');
  const r = useRestore();
  if (skipped || !store.isEmpty()) return null;
  /* окно — вне карточки: у неё backdrop-filter, и position:fixed внутри считался бы от неё */
  return html`<${Card} cls="welcome" title=${t('backup.welcome.title')} icon="save" color="var(--k-plan)">
    <div class="hint" style="margin:0 0 12px">${t('backup.welcome.text')}</div>
    <div class="grid2">
      <button class="primary" onClick=${r.start}>${t('backup.pick')}</button>
      <button onClick=${() => { lsSet(WELCOME_KEY, '1'); setSkipped(true); }}>${t('backup.welcome.skip')}</button>
    </div>
    ${r.msg ? html`<div class="hint io">${r.msg}</div>` : null}
  <//>${r.dialog}`;
}

/* Карточка в настройках */
export function BackupCard() {
  const { store, blobs } = useApp();
  useData(null);
  const r = useRestore();
  const [msg, setMsg] = useState('');
  const [kept, setKept] = useState(null);
  useEffect(() => { let live = true; keptBackup(blobs).then((k) => { if (live) setKept(k); }); return () => { live = false; }; }, []);
  async function save() {
    setMsg('');
    setMsg(await saveBackup(store));
  }
  return html`<${Card} title=${t('backup.title')} icon="save" color="var(--k-cal)">
    <div class="hint" style="margin:0 0 12px">${t('backup.text')}</div>
    <div class="stack"><button onClick=${save}>${t('backup.save')}</button><button onClick=${r.start}>${t('backup.load')}</button>
      ${kept ? html`<button onClick=${() => r.undo(kept)}>${t('data.undo', { d: dateOf(kept.at) })}</button>` : null}</div>
    ${msg || r.msg ? html`<div class="hint io">${msg || r.msg}</div>` : null}
    <div class="hint">${t('backup.counts', numbers(store.snapshot()))}${lastBackupAt() ? ' · ' + t('backup.last', { d: fmtDate(lastBackupAt().slice(0, 10), 'full') }) : ''}</div>
  <//>${r.dialog}`;
}
