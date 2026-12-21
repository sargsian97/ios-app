/* Таймеры тренировки: тик раз в секунду, звук и вибрация в конце отдыха, «не гасить экран».
   Фоновые уведомления в PWA на iPhone недоступны: таймер считается по времени начала и верно
   показывает остаток, когда приложение снова открыто. */
import { html, useState, useEffect, useRef } from '../core.js';
import { t } from '../../i18n/index.js';
import { Ring } from '../viz.js';
import { Icon } from '../icons.js';
import { fmtClock } from './catalog.js';

/* Текущее время, обновляется раз в секунду, пока active */
export function useNow(active = true, ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ms);
    const vis = () => { if (document.visibilityState === 'visible') setNow(Date.now()); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', vis); };
  }, [active, ms]);
  return now;
}

let audio = null;
/* Звук можно включить только после касания экрана — вызываем при отметке подхода */
export function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audio) audio = new AC();
    if (audio.state === 'suspended') audio.resume();
  } catch (e) { /* без звука */ }
}

export function beep() {
  try {
    if (!audio) return;
    const t0 = audio.currentTime;
    [0, 0.25, 0.5].forEach((d, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine';
      o.frequency.value = i === 2 ? 1320 : 880;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
      o.connect(g); g.connect(audio.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.2);
    });
  } catch (e) { /* без звука */ }
}

export function vibrate() { try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) { /* нет вибрации */ } }

/* Не гасить экран, пока идёт тренировка (Screen Wake Lock; где не поддерживается — ничего не делает) */
export function useWakeLock(on) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock = null, alive = true;
    const req = () => { try { if (document.visibilityState === 'visible' && !lock) navigator.wakeLock.request('screen').then((l) => { if (!alive) { l.release(); return; } lock = l; l.addEventListener('release', () => { lock = null; }); }).catch(() => {}); } catch (e) { /* песочница или нет поддержки */ } };
    req();
    const vis = () => req();
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; document.removeEventListener('visibilitychange', vis); if (lock) { try { lock.release().catch(() => {}); } catch (e) { /* уже снят */ } } };
  }, [on]);
}

/* Плавающая панель отдыха (стекло): кольцо отдыха, остаток крупно, что дальше, +15 / −15 с, «Пропустить» и «Начать подход»;
   по окончании — звук и вибрация. work — время нажатия «Начать подход»: тогда вместо отдыха идёт таймер подхода;
   workTarget — сколько секунд держать (подход на время); canStart/onStart — кнопка «Начать подход»; next — подпись следующего подхода («70 кг × 12»). */
export function RestBar({ rest, work = null, workTarget = null, canStart = false, next = null, sound, vibration, onChange, onStart = null }) {
  const now = useNow(!!rest || !!work, 500);
  const fired = useRef(null);
  const elapsed = rest ? (now - Date.parse(rest.startedAt)) / 1000 : 0;
  const left = rest ? rest.targetSec - elapsed : 0;
  const over = !!rest && left <= 0;
  useEffect(() => {
    if (!over || fired.current === rest.startedAt) return;
    fired.current = rest.startedAt;
    if (elapsed - rest.targetSec < 5) { if (sound) beep(); if (vibration) vibrate(); } /* не пищим, если отдых кончился, пока приложение было свёрнуто */
  }, [over, rest && rest.startedAt]);
  const startBtn = onStart ? html`<button class="primary wr-go" aria-label=${t('train.rest.start')} onClick=${onStart}>${rest ? t('train.start') : t('train.rest.start')}</button>` : null;
  /* подход на время: сигнал, когда вышла цель (планка 45 с) */
  const w = !rest && work ? Math.max(0, (now - Date.parse(work)) / 1000) : 0;
  const hit = workTarget > 0 && w >= workTarget;
  useEffect(() => {
    if (!hit || fired.current === work) return;
    fired.current = work;
    if (w - workTarget < 5) { if (sound) beep(); if (vibration) vibrate(); }
  }, [hit, work]);
  if (!rest && work) {
    return html`<div class="wk-rest work" role="timer"><div class="wr-top">
      <div class="wk-rest-t"><small>${t('train.rest.work')} · ${t('train.rest.workHint')}</small><b class=${hit ? 'hit' : ''}>${fmtClock(w)}${workTarget > 0 ? html`<em> / ${fmtClock(workTarget)}</em>` : null}</b></div>
    </div></div>`;
  }
  if (!rest) {
    if (!canStart || !startBtn) return null;
    return html`<div class="wk-rest"><div class="wr-top">
      <div class="wk-rest-t"><small>${t('train.rest.ready')}</small>${next ? html`<b class="wr-sm">${next}</b>` : null}</div>${startBtn}
    </div></div>`;
  }
  const share = Math.max(0, Math.min(1, elapsed / Math.max(1, rest.targetSec)));
  const adj = (d) => onChange(Object.assign({}, rest, { targetSec: Math.max(5, Math.round(rest.targetSec + d)) }));
  /* одна строка: кольцо пропускает отдых, рядом время и следующий подход, ±15 с, «Начать» */
  return html`<div class=${'wk-rest' + (over ? ' over' : '')} role="timer">
    <button class="wr-ring" aria-label=${over ? t('train.rest.over') : t('train.rest.skip')} onClick=${() => onChange(null)}><${Ring} share=${share} size=${48} width=${4}><${Icon} name=${over ? 'check' : 'skip'}/><//></button>
    <div class="wk-rest-t"><b>${over ? '+' + fmtClock(-left) : fmtClock(left)}</b><small>${next || (over ? t('train.rest.over') : t('train.rest.title'))}</small></div>
    <div class="wr-adj">
      <button class="small" onClick=${() => adj(-15)} aria-label=${t('train.rest.minus')}>−15</button>
      <button class="small" onClick=${() => adj(15)} aria-label=${t('train.rest.plus')}>+15</button>
    </div>
    ${startBtn}
  </div>`;
}
