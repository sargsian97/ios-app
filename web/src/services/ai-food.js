/* ИИ для питания через ключ Claude пользователя (в артефакте claude.ai — через аккаунт Claude, см. ai-sample.js): автозаполнение продукта по названию и распознавание фото
   (тарелка или этикетка). Перед запросом проверяются лимиты (config.js), после — счётчик +1.
   Остальные ИИ-функции спецификации (описание текстом, рецепт по ссылке, скан стека) — пока заглушки. */
import { usageStatus, recordUseOp } from './usage.js';
import { isArtifact, lsGet, lsSet, lsRemove } from './env.js';
import { getArtifactSample, artifactAiStatus } from './ai-sample.js';

const KEY_LS = 'journal.apiKey';
export function getClaudeKey() { return lsGet(KEY_LS) || ''; }
export function setClaudeKey(k) { if (k) lsSet(KEY_LS, k); else lsRemove(KEY_LS); }

/* В артефакте claude.ai ИИ идёт через аккаунт Claude (возможность sample), ключ не нужен */
if (isArtifact()) getArtifactSample();

/* Можно ли показывать кнопки ИИ: в артефакте — пока sample не оказался недоступен, иначе — есть ключ */
export function aiReady() {
  if (!isArtifact()) return !!getClaudeKey();
  const s = artifactAiStatus().status;
  return s !== 'unavailable' && s !== 'denied';
}

function err(code, extra) { return Object.assign(new Error(code), { code }, extra || {}); }

let cached = { key: null, sample: null };
async function sampleFor(key) {
  if (cached.key !== key) {
    const m = await import('../../ai.js');
    cached = { key, sample: m.createSample(key) };
  }
  return cached.sample;
}

export async function testClaudeKey(key) {
  const m = await import('../../ai.js');
  return m.testKey(key);
}

/* ---------- запросы ---------- */

export function fillPrompt(name, grams) {
  return 'Ты справочник по питательности продуктов. Дай значения на 100 г продукта по общеизвестным справочным данным (USDA, российские таблицы состава).\n'
    + 'Продукт: «' + name + '».' + (grams > 0 ? ' Порция: ' + grams + ' г.' : '') + '\n'
    + 'Если состояние не указано, считай продукт таким, каким его обычно едят или продают (орехи и семечки сухие). Если написано «варёный», «жареный», «запечённый» и т.п., учитывай это.\n'
    + 'pa — животный белок, pv — растительный белок на 100 г (pa+pv=p). Животный: мясо, птица, рыба, яйца, молочные продукты, сывороточный и казеиновый протеин. Растительный: крупы, бобовые, орехи, семена, хлеб, овощи, соя. Для смешанных блюд раздели по составу.\n'
    + 'pg — сколько граммов весит одна обычная штука, если продукт едят или продают поштучно (яйцо 55, банан 120, булочка 60, батончик 50, чебурек 150); иначе 0.\n'
    + 'Ответь ТОЛЬКО одним JSON-объектом без пояснений: {"kcal":число,"p":число,"f":число,"c":число,"fib":число,"pa":число,"pv":число,"pg":число,"note":"коротко, какое допущение сделал"}\n'
    + 'Все числа, кроме pg, — на 100 г: kcal в ккал, остальное в граммах.\n'
    + 'Пример: {"kcal":559,"p":30.2,"f":49,"c":10.7,"fib":6,"pa":0,"pv":30.2,"pg":0,"note":"семечки тыквенные сухие очищенные"}';
}

export const PHOTO_PROMPT = 'Ты помогаешь вести дневник питания. На фото еда или упаковка продукта.\n'
  + 'Задача: определить продукты на фото и оценить вес каждого в граммах (в том виде, как подано) и питательность.\n'
  + 'Правила:\n'
  + '- Если на фото таблица пищевой ценности с упаковки: возьми значения ТОЧНО с упаковки на 100 г (если есть только на порцию, пересчитай на 100 г), поставь "src":"label". Название — с упаковки. Вес — масса упаковки, если она видна, иначе 100.\n'
  + '- Иначе перечисли отдельные продукты или ингредиенты (не больше 8) и оцени вес по размеру порции, посуде и объёму. "src":"estimate".\n'
  + '- Питательность на 100 г бери по справочным данным (USDA, российские таблицы). pa — животный белок, pv — растительный белок на 100 г (pa+pv=p). Животный: мясо, птица, рыба, яйца, молочные продукты, сывороточный и казеиновый протеин. Растительный: крупы, бобовые, орехи, семена, хлеб, овощи, соя.\n'
  + 'Ответь ТОЛЬКО одним JSON-объектом без пояснений: {"items":[{"name":"название по-русски","grams":число,"kcal":число,"p":число,"f":число,"c":число,"fib":число,"pa":число,"pv":число,"src":"estimate или label","note":"коротко"}],"note":"общее замечание"}\n'
  + 'Числа kcal, p, f, c, fib, pa, pv — на 100 г продукта. grams — вес порции на фото. Если на фото нет еды, верни {"items":[],"note":"что на фото"}.\n'
  + 'Пример: {"items":[{"name":"Куриная грудка запечённая","grams":150,"kcal":165,"p":31,"f":3.6,"c":0,"fib":0,"pa":31,"pv":0,"src":"estimate","note":"кусок размером с ладонь"}],"note":"вес оценён по размеру тарелки"}';

export const ZEPP_PROMPT = 'На скриншоте (или нескольких) — итоги тренировки из приложения часов или браслета (Zepp / Amazfit и похожие). Интерфейс может быть на русском или английском.\n'
  + 'Найди и верни числа, которые видны на экране. Ничего не придумывай: если показателя нет — 0.\n'
  + '- durationMin: общая длительность тренировки в минутах («Время тренировки», «Длительность», «Total time», «Duration»; формат ч:мм:сс переведи в минуты с десятыми). Если есть и общее, и активное время — бери общее.\n'
  + '- avgHr: средний пульс, уд/мин. maxHr: максимальный пульс. minHr: минимальный пульс.\n'
  + '- kcal: калории, как показаны (общие, если есть выбор).\n'
  + '- vo2max: VO2 max (мл/кг/мин), только если он прямо показан.\n'
  + '- load: тренировочная нагрузка (Training load). teAer: аэробный тренировочный эффект (0–5). teAna: анаэробный тренировочный эффект (0–5).\n'
  + '- isWorkout: true, если это действительно итоги тренировки.\n'
  + 'Ответ — один JSON-объект без пояснений и без Markdown: {"isWorkout":true,"durationMin":0,"avgHr":0,"maxHr":0,"minHr":0,"kcal":0,"vo2max":0,"load":0,"teAer":0,"teAna":0}';

/* ---------- разбор ответов ---------- */

/* Белок по источникам: доли pa:pv, в сумме — весь белок */
export function splitProtein(p, pa, pv) {
  pa = Number(pa); pv = Number(pv);
  if (!(isFinite(pa) && isFinite(pv) && pa >= 0 && pv >= 0 && pa + pv > 0 && p > 0)) return {};
  const a = Math.round(pa / (pa + pv) * p * 100) / 100;
  return { protein_animal: a, protein_plant: Math.round((p - a) * 100) / 100 };
}

/* Нутриенты на 100 г из ответа модели; null — если значения неправдоподобны */
export function parsePer100(r) {
  if (!r) return null;
  const v = { kcal: Number(r.kcal), protein: Number(r.p), fat: Number(r.f), carbs: Number(r.c), fiber: Number(r.fib) };
  const ok = Object.values(v).every((x) => isFinite(x) && x >= 0) && v.kcal <= 950 && v.protein <= 100 && v.fat <= 100 && v.carbs <= 100 && v.fiber <= 100;
  if (!ok) return null;
  return Object.assign(v, splitProtein(v.protein, r.pa, r.pv));
}

/* Вес одной штуки из ответа модели, г; null — продукт не штучный или число неправдоподобно */
export function parsePieceGrams(r) {
  const g = Number(r && r.pg);
  return g >= 1 && g <= 2000 ? Math.round(g) : null;
}

export function parsePhoto(r) {
  const items = (r && Array.isArray(r.items) ? r.items : []).slice(0, 8).map((it) => {
    const name = String((it && it.name) || '').trim();
    const per100 = parsePer100(it);
    if (!name || !per100) return null;
    let g = Number(it.grams);
    if (!(g > 0 && g <= 3000)) g = 100;
    return { name, grams: Math.round(g), per100, src: it.src === 'label' ? 'label' : 'estimate', note: String(it.note || '') };
  }).filter(Boolean);
  return { items, note: String((r && r.note) || '') };
}

/* Итоги тренировки со скриншота часов → поля stats тренировки; неправдоподобное отбрасывается; null — не итоги тренировки */
const inRange = (x, lo, hi, int) => {
  const v = Number(x);
  if (x == null || x === '' || !isFinite(v) || v < lo || v > hi) return null;
  return int ? Math.round(v) : Math.round(v * 10) / 10;
};
export function parseZepp(r) {
  if (!r || typeof r !== 'object' || r.isWorkout === false) return null;
  const s = {
    durMin: inRange(r.durationMin, 5, 600), avgHr: inRange(r.avgHr, 50, 220, true), maxHr: inRange(r.maxHr, 60, 230, true), minHr: inRange(r.minHr, 30, 200, true),
    kcalWatch: inRange(r.kcal, 1, 10000, true), vo2max: inRange(r.vo2max, 15, 90), load: inRange(r.load, 1, 2000, true), teAer: inRange(r.teAer, 0.1, 5), teAna: inRange(r.teAna, 0.1, 5)
  };
  if (s.maxHr != null && s.avgHr != null && s.maxHr < s.avgHr) s.maxHr = null;
  const out = {};
  Object.keys(s).forEach((k) => { if (s[k] != null) out[k] = s[k]; });
  return out.durMin != null || out.avgHr != null ? out : null;
}

/* ---------- вызовы с лимитами ---------- */

async function run(store, feature, { today, now, limits, artifact = isArtifact(), getSample = getArtifactSample }, call) {
  const key = artifact ? null : getClaudeKey();
  if (!artifact && !key) throw err('no_key');
  const st = usageStatus(store, feature, today, limits);
  if (!st.allowed) throw err('limit', { period: st.blockedBy, limit: st.limit[st.blockedBy] });
  const sample = artifact ? await getSample() : await sampleFor(key);
  if (!sample) throw err('unavailable');
  const res = await call(sample);
  await store.batch([recordUseOp(store, feature, today, now)]);
  return res;
}

/* Питательность продукта по названию: { per100, pieceGrams, note } */
export async function aiFill(store, name, { grams, signal, today, now, limits, artifact, getSample } = {}) {
  const n = String(name || '').trim();
  if (!n) throw err('no_name');
  return run(store, 'ai_fill', { today, now, limits, artifact, getSample }, async (sample) => {
    const r = await sample.json(fillPrompt(n, Number(grams) || 0), { modelTier: 'quick', signal, schema: 'nutrition' });
    const per100 = parsePer100(r);
    if (!per100) throw err('unsure');
    return { per100, pieceGrams: parsePieceGrams(r), note: String((r && r.note) || '') };
  });
}

/* Продукты на фото: { items: [{ name, grams, per100, src, note }], note } */
export async function aiPhoto(store, file, { signal, today, now, limits, artifact, getSample } = {}) {
  if (!file) throw err('no_file');
  return run(store, 'ai_photo', { today, now, limits, artifact, getSample }, async (sample) => {
    const r = await sample.json(PHOTO_PROMPT, { images: file, modelTier: 'default', signal, schema: 'photo' });
    return parsePhoto(r);
  });
}

/* Итоги тренировки со скриншотов часов (до 3 файлов, один запрос ИИ на файл, лимит считается один раз): { durMin, avgHr, … } */
export async function aiZepp(store, files, { signal, today, now, limits, artifact, getSample } = {}) {
  const list = Array.from(files || []).slice(0, 3);
  if (!list.length) throw err('no_file');
  return run(store, 'ai_zepp', { today, now, limits, artifact, getSample }, async (sample) => {
    const data = {};
    for (const f of list) {
      const d = parseZepp(await sample.json(ZEPP_PROMPT, { images: f, modelTier: 'default', signal, schema: 'zepp' }));
      if (d) Object.keys(d).forEach((k) => { if (data[k] == null) data[k] = d[k]; });
    }
    if (!Object.keys(data).length) throw err('empty');
    return data;
  });
}

/* Ключ сообщения об ошибке для t(); в артефакте часть сообщений своя (нет ключа и счёта API) */
export const AI_ERR_CODES = Object.freeze(['no_key', 'limit', 'cancelled', 'bad_key', 'no_credit', 'network', 'rate_limited', 'invalid_json', 'image_rejected', 'refused', 'not_granted', 'unsure', 'no_name', 'images_unavailable', 'session_expired', 'unavailable']);
export const AI_ERR_ARTIFACT = Object.freeze(['limit', 'not_granted', 'no_key']);
export function aiErrorKey(e, artifact = isArtifact()) {
  const c = e && e.code;
  if (artifact && AI_ERR_ARTIFACT.includes(c)) return 'ai.err.artifact.' + c;
  return 'ai.err.' + (AI_ERR_CODES.includes(c) ? c : 'other');
}
