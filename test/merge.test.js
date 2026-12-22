'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mergeSnapshots, sameData, emptyMeta } = require('../merge.js');

const NOW = 1e12;
const snap = (x = {}) => ({ events: [], daysOff: {}, todos: {}, schedules: {}, meta: emptyMeta(), ...x });
const e = (id, ts) => ({ id, type: 'in', ts });
const D = '2026-12-21';

test('une los fichajes de los dos dispositivos', () => {
  const m = mergeSnapshots(snap({ events: [e('a', 1)] }), snap({ events: [e('b', 2), e('a', 1)] }), NOW);
  assert.deepEqual(m.events.map((x) => x.id), ['a', 'b']);
});

test('un fichaje borrado no vuelve', () => {
  const a = snap({ meta: { deleted: { x: NOW - 1 }, daysOff: {} } });
  assert.equal(mergeSnapshots(a, snap({ events: [e('x', 1)] }), NOW).events.length, 0);
});

test('en las marcas gana el último cambio, también si es quitarla', () => {
  const a = snap({ meta: { deleted: {}, daysOff: { [D]: 20 } } });
  const b = snap({ daysOff: { [D]: 'holiday' }, meta: { deleted: {}, daysOff: { [D]: 10 } } });
  assert.deepEqual(mergeSnapshots(a, b, NOW).daysOff, {});
  assert.deepEqual(mergeSnapshots(b, a, NOW).daysOff, {});
});

test('en las tareas gana la versión más reciente y no se duplican al moverlas de día', () => {
  const a = snap({ todos: { [D]: [{ id: 't', text: 'x', done: false, u: 1 }] } });
  const b = snap({ todos: { '2026-12-22': [{ id: 't', text: 'y', done: true, u: 2 }] } });
  assert.deepEqual(mergeSnapshots(a, b, NOW).todos, b.todos);
});

test('en los horarios gana el más reciente y se respetan los quitados', () => {
  const h = [0, 8, 8, 8, 8, 8, 0];
  const a = snap({ schedules: { [D]: { h: null, u: 5 } } });
  const b = snap({ schedules: { [D]: { h, u: 3 }, '2027-01-01': { h, u: 1 } } });
  const m = mergeSnapshots(a, b, NOW);
  assert.equal(m.schedules[D].h, null);
  assert.deepEqual(m.schedules['2027-01-01'].h, h);
});

test('fusionar es estable: los dos lados acaban igual', () => {
  const a = snap({ events: [e('a', 5)], todos: { [D]: [{ id: '1', text: 'a', done: false, u: 1 }] } });
  const b = snap({ events: [e('b', 5)], todos: { [D]: [{ id: '2', text: 'b', done: false, u: 1 }] } });
  const m = mergeSnapshots(a, b, NOW);
  assert.ok(sameData(mergeSnapshots(b, m, NOW), m));
  assert.ok(sameData(mergeSnapshots(a, m, NOW), m));
});

test('acepta copias de versiones anteriores sin horarios', () => {
  const old = snap();
  delete old.schedules;
  assert.deepEqual(mergeSnapshots(old, old, NOW).schedules, {});
});
