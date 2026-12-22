'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = ['merge.js', 'calc.js', 'store.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');

function storage() {
  const m = new Map();
  return { m, fail: false, getItem: (k) => m.get(k) ?? null, setItem(k, v) { if (this.fail) throw new Error('quota'); m.set(k, v); } };
}

// Cada llamada es como abrir la app en otra pestaña con el mismo almacenamiento
function open(localStorage = storage()) {
  const ctx = vm.createContext({ localStorage, crypto });
  const { Store, parseSnapshot } = vm.runInContext(`${source}\n({ Store, parseSnapshot })`, ctx);
  return { Store, parseSnapshot, localStorage };
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const D = '2026-12-21';

test('dos pestañas no se pisan los cambios', () => {
  const a = open();
  a.Store.addTodo(D, { text: 'uno' });
  const b = open(a.localStorage);
  const id = b.Store.state.todos[D][0].id;
  a.Store.addTodo(D, { text: 'dos' });
  b.Store.updateTodo(D, id, { text: 'uno!' });
  assert.deepEqual(plain(open(a.localStorage).Store.state.todos[D].map((x) => x.text)), ['uno!', 'dos']);
});

test('si falla el guardado avisa y conserva los cambios para el siguiente intento', () => {
  const { Store, localStorage } = open();
  let warned = 0;
  Store.onSaveError = () => warned++;
  localStorage.fail = true;
  Store.addEvent('in', 1);
  localStorage.fail = false;
  Store.addEvent('out', 2);
  assert.equal(warned, 1);
  assert.equal(open(localStorage).Store.state.events.length, 2);
});

test('editar un fichaje deja el id antiguo como borrado', () => {
  const { Store } = open();
  const id = Store.addEvent('in', 10);
  const id2 = Store.editEvent(id, 'in', 5);
  assert.notEqual(id, id2);
  assert.ok(Store.state.meta.deleted[id]);
  assert.deepEqual(plain(Store.state.events), [{ id: id2, type: 'in', ts: 5 }]);
});

test('restaurar una copia antigua conserva los horarios y borra lo que no está en ella', () => {
  const { Store, parseSnapshot } = open();
  const id = Store.addEvent('in', 10);
  Store.setSchedule(D, [0, 7, 7, 7, 7, 7, 0]);
  Store.restore(parseSnapshot([{ id: 'viejo', type: 'in', ts: 1 }]));
  assert.deepEqual(plain(Store.state.events.map((e) => e.id)), ['viejo']);
  assert.ok(Store.state.meta.deleted[id]);
  assert.equal(Store.state.schedules[D].h[1], 7);
});

test('parseSnapshot rechaza lo que no es una copia', () => {
  const { parseSnapshot } = open();
  for (const bad of [null, {}, { events: 'x' }, 3]) assert.throws(() => parseSnapshot(bad));
});
