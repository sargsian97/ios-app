/* Правки по ревью тренировок: схема не теряет поля, длительность забытой тренировки, подходы на время,
   суперсет с разминкой, замена упражнения, курсор, отдых, RIR, расписание программы, период «Уровней». */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSession, completeSet, uncompleteSet, completeWarmups, propagateEdit, finishSession, finishTiming, findRecords,
  fixCursor, isEmptySet, suggestPlan, groupPlans, targetFor, retargetEntry, workingProgress
} from '../web/src/domain/workout.js';
import { addWarmups, replaceExerciseIn } from '../web/src/domain/gym.js';
import { WorkoutSession, Workout, WorkoutPlan } from '../web/src/data/models/workout.js';
import { periodStart } from '../web/src/domain/calc/volume.js';

let n = 0;
const newId = () => 'x' + (++n);
const CAT = {
  db: { id: 'db', name: 'Гантели', type: 'isolation', metrics: ['weight', 'reps'], equipment: ['dumbbell'], primaryMuscles: ['biceps'] },
  cable: { id: 'cable', name: 'Блок', type: 'isolation', metrics: ['weight', 'reps'], equipment: ['cable'], primaryMuscles: ['triceps'] },
  press: { id: 'press', name: 'Жим', type: 'compound', metrics: ['weight', 'reps'], equipment: ['barbell'], primaryMuscles: ['chest'] },
  squat: { id: 'squat', name: 'Присед', type: 'compound', metrics: ['weight', 'reps'], equipment: ['barbell'], primaryMuscles: ['quads'] },
  plank: { id: 'plank', name: 'Планка', type: 'core', metrics: ['time'] }
};
const T0 = '2026-10-16T10:00:00.000Z';
const at = (sec) => new Date(Date.parse(T0) + sec * 1000).toISOString();
const PROFILE = { rest: { compound: 150, isolation: 90, afterWarmup: 60, betweenExercises: 120 } };
const item = (exerciseId, extra = {}) => Object.assign({ id: 'i-' + exerciseId, exerciseId, sets: 3, repMin: 8, repMax: 10, weight: 40 }, extra);
const plan = (...items) => ({ id: 'p1', name: 'A', sections: [{ id: 'm', kind: 'main', items }] });
const session = (p, logs = []) => buildSession({ plan: p, catalog: CAT, logs, date: '2026-10-16', now: T0, newId });
const tick = (s, ei, si, sec) => completeSet(s, ei, si, { now: at(sec), catalog: CAT, profile: PROFILE });
const warm = (e, k) => Object.assign({}, e, { sets: Array.from({ length: k }, () => ({ id: newId(), type: 'warmup', done: false, target: { weight: 20, reps: 8 } })).concat(e.sets) });

test('схема: pinned у цели и prev у рекорда переживают запись', () => {
  let s = session(plan(item('press')));
  s.exercises[0] = propagateEdit(Object.assign({}, s.exercises[0], { sets: s.exercises[0].sets.map((x, i) => (i ? x : Object.assign({}, x, { weight: 45 }))) }), 0, { weight: 45 });
  const saved = WorkoutSession.normalize(s);
  assert.deepEqual(saved.exercises[0].sets.slice(1).map((x) => [x.target.weight, x.target.pinned]), [[45, true], [45, true]]);
  const prog = { enabled: true, loadsFor: () => null };
  const history = Object.assign({}, saved.exercises[0], { target: { repMin: 8, repMax: 10 } });
  history.sets = history.sets.map((x, i) => (i ? x : Object.assign({}, x, { done: true, reps: 10, rir: 3 })));
  assert.deepEqual(retargetEntry(history, { exercise: CAT.press, progression: prog }).sets.slice(1).map((x) => x.target.weight), [45, 45]);
  const w = Workout.normalize({ id: 'w', date: '2026-10-16', records: [{ exerciseId: 'press', kind: 'weight', value: 45, prev: 40 }] });
  assert.equal(w.records[0].prev, 40);
  assert.equal(Workout.normalize({ id: 'w', records: [{ exerciseId: 'press', kind: 'weight', value: 45 }] }).records[0].prev, null, 'старая запись читается');
});

test('длительность: обычная, забытая, задним числом, через полночь', () => {
  let s = tick(session(plan(item('press'))), 0, 0, 3000);
  assert.deepEqual(finishTiming(s, { now: at(3300), startedOn: '2026-10-16' }), { durationSec: 3300, finishedAt: at(3300), why: null });
  assert.deepEqual(finishTiming(s, { now: at(14 * 3600), startedOn: '2026-10-16' }), { durationSec: 3300, finishedAt: at(3300), why: 'forgot' });
  assert.deepEqual(finishTiming(s, { now: at(3300), startedOn: '2026-10-17' }), { durationSec: null, finishedAt: at(3300), why: 'backdated' });
  assert.equal(finishTiming(s, { now: at(3300), startedOn: '2026-10-15' }).why, null);
  assert.equal(finishSession(s, { now: at(9000), durationSec: 1200 }).durationSec, 1200);
  assert.equal(finishSession(s, { now: at(9000), durationSec: null }).durationSec, null);
  assert.equal(finishSession(s, { now: at(9000) }).durationSec, 9000);
});

test('подход на время: секунды из замера; пустой подход не отмечается', () => {
  const s = session(plan({ id: 'i', exerciseId: 'plank', sets: 2 }));
  assert.equal(tick(s, 0, 0, 10), s, 'ни замера, ни ввода');
  const timed = tick(Object.assign({}, s, { workStart: at(10) }), 0, 0, 55);
  assert.deepEqual([timed.exercises[0].sets[0].timeSec, timed.exercises[0].sets[0].durSec, timed.exercises[0].sets[0].done], [45, 45, true]);
  const withTarget = session(plan({ id: 'i', exerciseId: 'plank', sets: 1, timeSec: 60 }));
  assert.equal(tick(Object.assign({}, withTarget, { workStart: at(10) }), 0, 0, 13).exercises[0].sets[0].timeSec, 3, 'замер важнее цели');
  assert.equal(tick(withTarget, 0, 0, 13).exercises[0].sets[0].timeSec, 60, 'без замера — цель');
  assert.equal(isEmptySet({ weight: 20 }, { exercise: CAT.press }), true);
  assert.equal(isEmptySet({ reps: 0 }, { exercise: CAT.press }), false);
  assert.equal(isEmptySet({ weight: 20 }, { exercise: { metrics: ['weight'] } }), false);
  assert.equal(isEmptySet({}, { exercise: null, entry: { cardio: { steps: 500, inSteps: true } } }), false);
  const noTarget = { exercises: [{ id: 'e', exerciseId: 'press', sets: [{ id: 'w', type: 'warmup', done: false, target: null }] }] };
  assert.equal(completeWarmups(noTarget, 0, { now: T0, catalog: CAT }), noTarget);
});

test('суперсет с разминкой: сначала вся разминка, потом круги по рабочим подходам', () => {
  let s = session(plan(item('db', { group: 'A' }), item('cable', { group: 'A' })));
  s.exercises = [s.exercises[0], warm(s.exercises[1], 3)];
  s = fixCursor(null, s, 0);
  assert.deepEqual(s.cursor, { ei: 1, si: 0 }, 'начинаем с разминки второго');
  s = completeWarmups(s, 1, { now: at(10), catalog: CAT, profile: PROFILE });
  assert.deepEqual(s.cursor, { ei: 0, si: 0 });
  s = tick(s, 0, 0, 100);
  assert.deepEqual(s.cursor, { ei: 1, si: 3 }, 'первый рабочий напарника, а не разминка');
  assert.equal(s.rest, null);
  s = tick(s, 1, 3, 160);
  assert.deepEqual(s.cursor, { ei: 0, si: 1 });

  /* разминку напарника не сделали: после рабочего подхода всё равно идём по кругу */
  let q = session(plan(item('db', { group: 'A' }), item('cable', { group: 'A' })));
  q.exercises = [q.exercises[0], warm(q.exercises[1], 2)];
  q = tick(q, 0, 0, 100);
  assert.deepEqual(q.cursor, { ei: 1, si: 2 });

  const added = addWarmups(session(plan(item('db', { group: 'A', weight: 10 }), item('press', { group: 'A', weight: 80 }))), { catalog: CAT, gym: null, newId });
  assert.equal(added.cursor.ei, 1);
  assert.equal(added.exercises[1].sets[added.cursor.si].type, 'warmup');
});

test('замена упражнения: цели заново, разминка пересобрана, сделанное остаётся на прежнем', () => {
  const logs = [{ id: 'w0', date: '2026-10-10', exercises: [{ exerciseId: 'squat', sets: [{ type: 'normal', weight: 100, reps: 8, done: true }] }] }];
  const prev = { sets: logs[0].exercises[0].sets };
  let s = session(plan(item('press', { weight: 60 })));
  s.exercises[0] = warm(s.exercises[0], 3);
  const r = replaceExerciseIn(s, 0, { exercise: CAT.squat, prev, newId, catalog: CAT });
  const e = r.exercises[0];
  assert.equal(e.exerciseId, 'squat');
  assert.deepEqual(e.sets.filter((x) => x.type !== 'warmup').map((x) => x.target.weight), [100, 100, 100]);
  const ws = e.sets.filter((x) => x.type === 'warmup').map((x) => x.target.weight);
  assert.ok(ws.length && ws.every((w) => w < 100), 'разминка легче рабочего: ' + ws);
  assert.deepEqual(r.cursor, { ei: 0, si: 0 });

  const done = tick(session(plan(item('press'))), 0, 0, 60);
  const split = replaceExerciseIn(done, 0, { exercise: CAT.squat, prev, newId, catalog: CAT });
  assert.deepEqual(split.exercises.map((x) => [x.exerciseId, x.sets.length]), [['press', 1], ['squat', 2]]);
  assert.deepEqual(split.cursor, { ei: 1, si: 0 });
});

test('курсор после правки состава: остаётся на своём подходе или идёт к несделанному', () => {
  let s = session(plan(item('press'), item('squat'), item('db')));
  s = tick(s, 0, 0, 60);
  const drop = (i) => Object.assign({}, s, { exercises: s.exercises.filter((_, k) => k !== i) });
  assert.deepEqual(fixCursor(s, drop(0), 0).cursor, { ei: 0, si: 0 }, 'удалили текущее');
  assert.deepEqual(fixCursor(s, drop(2), 2).cursor, { ei: 0, si: 1 }, 'удалили чужое');
  const swapped = Object.assign({}, s, { exercises: [s.exercises[1], s.exercises[0], s.exercises[2]] });
  assert.deepEqual(fixCursor(s, swapped, 0).cursor, { ei: 1, si: 1 }, 'переставили');
  const cut = Object.assign({}, s, { exercises: s.exercises.map((e, i) => (i ? e : Object.assign({}, e, { sets: e.sets.filter((_, j) => j !== 1) }))) });
  assert.deepEqual(fixCursor(s, cut, 0).cursor, { ei: 0, si: 1 });
  assert.equal(fixCursor(s, Object.assign({}, s, { exercises: [] }), 0).cursor, null);
});

test('снятие отметки останавливает отдых этой отметки, чужой не трогает', () => {
  let s = tick(session(plan(item('press'))), 0, 0, 60);
  assert.ok(s.rest);
  assert.equal(uncompleteSet(s, 0, 0).rest, null);
  s = tick(s, 0, 1, 200);
  assert.ok(uncompleteSet(s, 0, 0).rest);
});

test('RIR из цели не пишется в подход и не даёт рекорд; прогрессия его учитывает', () => {
  const s = tick(session(plan(item('press', { rir: 2 }))), 0, 0, 60);
  assert.equal(s.exercises[0].sets[0].rir, null);
  assert.equal(targetFor({}, s.exercises[0].sets[0]).rir, 2, 'цель следующего раза помнит запас');
  const history = [{ id: 'a', date: '2026-10-01', exercises: [{ exerciseId: 'press', sets: [{ weight: 40, reps: 10, done: true }] }] }];
  const w = Object.assign(finishSession(s, { now: at(100) }), { id: 'w' });
  assert.deepEqual(findRecords(w, history), []);
});

test('программа не «пропущена» раньше начала расписания', () => {
  const logs = [{ id: 'l', date: '2026-10-01' }];
  const p = { id: 'a', weekday: 2, programId: 'pg', since: '2026-12-22' }; /* среда */
  assert.equal(suggestPlan([p], logs, '2026-12-22').why, 'next');
  assert.equal(suggestPlan([Object.assign({}, p, { since: null, createdAt: '2026-12-22T12:00:00.000Z' })], logs, '2026-12-22').why, 'next');
  assert.equal(suggestPlan([Object.assign({}, p, { since: '2026-12-01' })], logs, '2026-12-22').why, 'missed');
  assert.equal(WorkoutPlan.normalize(p).since, '2026-12-22');
});

test('шаблоны по разделам: активная программа, прочие, свои', () => {
  const g = groupPlans([{ id: 1, programId: null }, { id: 2, programId: 'old' }, { id: 3, programId: 'new' }, { id: 4, programId: 'gone' }],
    [{ id: 'old', name: 'Старая', status: 'archived' }, { id: 'new', name: 'Новая', status: 'active' }, { id: 'empty', name: 'Пустая' }]);
  assert.deepEqual(g.map((x) => [x.programId, x.plans.map((p) => p.id)]), [['new', [3]], ['old', [2]], [null, [1, 4]]]);
});

test('начало периода для средних: не раньше первой тренировки и не короче недели', () => {
  const o = { from: '2026-09-23', to: '2026-12-21' };
  assert.equal(periodStart([], o), '2026-09-23');
  assert.equal(periodStart([{ date: '2026-12-07' }, { date: '2026-12-14' }], o), '2026-12-07');
  assert.equal(periodStart([{ date: '2026-12-20' }], o), '2026-12-15');
  assert.equal(periodStart([{ date: '2025-01-01' }], o), '2026-09-23');
  assert.equal(periodStart([{ date: '2026-12-21' }], { from: '2026-12-15', to: '2026-12-21' }), '2026-12-15');
});

test('курсор: после рабочего подхода к пропущенной разминке не возвращаем', () => {
  let s = session(plan(item('press'), item('db')));
  s = Object.assign({}, s, { exercises: s.exercises.map((e, i) => (i ? e : warm(e, 2))) });
  s = tick(s, 0, 2, 60); /* сразу первый рабочий, разминка не отмечена */
  assert.deepEqual(s.cursor, { ei: 0, si: 3 });
  s = tick(tick(s, 0, 3, 200), 0, 4, 400);
  assert.deepEqual(s.cursor, { ei: 1, si: 0 }); /* упражнение закончено, хотя разминка осталась пустой */
});

test('рабочий прогресс: разминка и пропущенные упражнения не считаются', () => {
  let s = session(plan(item('press'), item('db')));
  s = Object.assign({}, s, { exercises: s.exercises.map((e, i) => (i ? Object.assign({}, e, { skipped: true }) : warm(e, 2))) });
  assert.deepEqual(workingProgress(s), { done: 0, total: 3 });
  s = tick(tick(s, 0, 0, 30), 0, 2, 90);
  assert.deepEqual(workingProgress(s), { done: 1, total: 3 });
  assert.deepEqual(workingProgress({ exercises: [] }), { done: 0, total: 0 });
});
