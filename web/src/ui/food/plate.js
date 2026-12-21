/* «Тарелка»: несколько продуктов, которые записываются в дневник разом.
   Хранится в sessionStorage (переживает перезагрузку страницы) с датой, на которую собрана:
   тарелка одного дня не показывается в другом. */
import { useEffect, useReducer } from '../core.js';
import { addNutrients, roundNutrients } from '../../data/models/nutrients.js';

const KEY = 'journal.plate';
const NONE = [];

function load() {
  try {
    const o = JSON.parse(sessionStorage.getItem(KEY));
    if (o && o.byDate) return o.byDate;
  } catch (e) { /* нет sessionStorage или мусор */ }
  return {};
}

const byDate = load();
let day = ''; /* '' — дата не названа */
const subs = new Set();
let seq = Object.values(byDate).flat().reduce((m, x) => Math.max(m, Number(String(x.key).slice(1)) || 0), 0);
const current = () => byDate[day] || NONE;
function set(list) {
  if (list.length) byDate[day] = list; else delete byDate[day];
  try { sessionStorage.setItem(KEY, JSON.stringify({ byDate })); } catch (e) { /* останется в памяти */ }
  subs.forEach((f) => f());
}

export const plate = {
  /* Дальше все действия — с тарелкой этого дня. Вызывается при отрисовке, подписчиков не будит */
  forDate(date) { day = date || ''; return plate; },
  items: current,
  add(item) { set(current().concat([Object.assign({}, item, { key: 'p' + (++seq) })])); },
  update(key, patch) { set(current().map((x) => (x.key === key ? Object.assign({}, x, patch) : x))); },
  remove(key) { set(current().filter((x) => x.key !== key)); },
  clear() { set([]); },
  totals() { let n = {}; current().forEach((x) => { n = addNutrients(n, x.nutrients); }); return roundNutrients(n, 1); }
};

export function usePlate(date) {
  if (date !== undefined) plate.forDate(date);
  const [, bump] = useReducer((x) => x + 1, 0);
  useEffect(() => { subs.add(bump); return () => subs.delete(bump); }, []);
  return plate;
}
