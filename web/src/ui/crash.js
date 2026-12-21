/* Аварийный перехват: если отрисовка экрана упала, вместо белого листа — объяснение и три выхода.
   <CrashGuard resetKey={адрес}>…</CrashGuard>: при смене resetKey экран пробуется заново. */
import { html, useApp, useState, useRef, navigate } from './core.js';
import { t } from '../i18n/index.js';
import { safeReload } from '../services/env.js';
import { saveBackup } from './screens/backup.js';

function CrashScreen({ error, onHome }) {
  const app = useApp();
  const [msg, setMsg] = useState('');
  return html`<div class="wrap"><div class="card pad" role="alert">
    <h2>${t('data.crash.title')}</h2>
    <p class="hint">${t('data.crash.text')}</p>
    <p class="hint crash-e">${String((error && error.message) || error)}</p>
    <div class="stack">
      ${app && app.store ? html`<button class="primary" onClick=${async () => setMsg(await saveBackup(app.store))}>${t('backup.save')}</button>` : null}
      <button onClick=${onHome}>${t('data.crash.home')}</button>
      <button onClick=${() => { if (!safeReload()) setMsg(t('data.crash.reloadManual')); }}>${t('data.crash.reload')}</button>
    </div>
    ${msg ? html`<div class="hint io">${msg}</div>` : null}
  </div></div>`;
}

export function CrashGuard({ children, resetKey }) {
  const [crash, setCrash] = useState(null);
  const key = useRef(resetKey);
  key.current = resetKey;
  /* Компонента-класса в нашей сборке Preact нет, поэтому перехватчик вешаем на сам экземпляр:
     Preact вызывает функцию с this = экземпляр и ищет на нём componentDidCatch */
  if (this && !this.componentDidCatch) this.componentDidCatch = (error) => { console.error(error); setCrash({ error, key: key.current }); };
  if (!crash) return children;
  if (crash.key !== resetKey) { setCrash(null); return null; }
  return html`<${CrashScreen} error=${crash.error} onHome=${() => { setCrash(null); navigate('/'); }}/>`;
}
