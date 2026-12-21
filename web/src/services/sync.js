import { safeReload } from './env.js';

/* Синхронизация между устройствами. Пока только локальный режим: всё живёт на телефоне.
   Чтобы подключить облако (Firebase, Supabase и т.п.), нужно реализовать тот же интерфейс
   и вернуть его из pickSyncProvider().

   interface SyncProvider {
     id: string;                         // 'local' | 'supabase' | ...
     available(): boolean;               // можно ли включить на этом устройстве
     account(): { email?: string } | null;
     signIn(): Promise<void>;
     signOut(): Promise<void>;
     push(changes: { col, id, data | null }[]): Promise<void>;
     pull(since: string | null): Promise<{ changes, cursor }>;
   } */

export const localProvider = Object.freeze({
  id: 'local',
  available: () => true,
  account: () => null,
  async signIn() { throw new Error('Вход появится, когда будет подключена синхронизация.'); },
  async signOut() {},
  async push() {},
  async pull() { return { changes: [], cursor: null }; }
});

export function pickSyncProvider() {
  return localProvider;
}

/* Два окна одного приложения: каждое держит копию данных в памяти. После записи сообщаем соседу пути,
   он перечитывает их с диска; после восстановления копии сосед перестаёт писать и перезагружается. */
export function connectTabs(store, { Channel = globalThis.BroadcastChannel, reload = safeReload, delay = 1500 } = {}) {
  if (!Channel) return () => {};
  const ch = new Channel('journal');
  const off = store.onCommit((msg) => { try { ch.postMessage(msg); } catch (e) { console.error(e); } });
  ch.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.replaced) {
      store.freeze();
      setTimeout(reload, delay); /* то окно сначала дописывает миграции */
    } else if (msg.paths) store.refresh(msg.paths).catch((x) => console.error(x));
  };
  return () => { off(); ch.close(); };
}

/* Артефакт открывают и на телефоне, и на компьютере: вернувшись после долгой паузы, перечитываем базу.
   Не вышло прочитать — остаёмся на том, что есть. */
export function watchReturn(store, { doc = globalThis.document, now = Date.now, away = 60000 } = {}) {
  if (!doc) return () => {};
  let hiddenAt = null, busy = false;
  function on() {
    if (doc.visibilityState === 'hidden') { if (hiddenAt == null) hiddenAt = now(); return; }
    const gone = hiddenAt == null ? 0 : now() - hiddenAt;
    hiddenAt = null;
    if (gone < away || busy) return;
    busy = true;
    store.reload().catch((e) => console.warn('journal: не удалось перечитать данные', e)).finally(() => { busy = false; });
  }
  doc.addEventListener('visibilitychange', on);
  return () => doc.removeEventListener('visibilitychange', on);
}
