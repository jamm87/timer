'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('../calc.js');

const H = c.HOUR;
const at = (key, hhmm) => c.timeOnDay(key, hhmm);
let n = 0;
const ev = (type, key, hhmm) => ({ id: `e${n++}`, type, ts: at(key, hhmm) });
const data = (events, extra = {}) => ({ events, daysOff: {}, schedules: {}, ...extra });
const MON = '2026-12-21';
const TUE = '2026-12-22';

test('jornada normal con pausa', () => {
  const d = c.computeDay(MON, data([ev('in', MON, '08:00'), ev('pause', MON, '14:00'), ev('resume', MON, '14:45'), ev('out', MON, '17:00')]), at(TUE, '10:00'));
  assert.equal(d.worked, 8.25 * H);
  assert.equal(d.paused, 0.75 * H);
  assert.equal(d.balance, -0.25 * H);
  assert.equal(d.forgotten, null);
});

test('un turno que pasa de medianoche cuenta en el día en que empieza', () => {
  const data1 = data([ev('in', MON, '22:00'), ev('pause', TUE, '01:00'), ev('resume', TUE, '01:30'), ev('out', TUE, '06:00')]);
  assert.equal(c.computeDay(MON, data1, at(TUE, '12:00')).worked, 7.5 * H);
  assert.equal(c.computeDay(TUE, data1, at(TUE, '12:00')).worked, 0);
});

test('un turno abierto sigue en marcha después de medianoche', () => {
  const d = data([ev('in', MON, '22:00')]);
  const now = at(TUE, '06:00');
  assert.equal(c.activeKey(d.events, now), MON);
  assert.equal(c.computeDay(MON, d, now).state, 'working');
  assert.equal(c.computeDay(MON, d, now).worked, 8 * H);
});

test('salida olvidada: se detecta y se propone una hora', () => {
  const d = data([ev('in', MON, '08:00'), ev('pause', MON, '14:00'), ev('resume', MON, '15:00')]);
  const now = at(TUE, '09:00');
  assert.equal(c.currentShift(d.events, now), null);
  const shift = c.forgottenShift(d, now);
  assert.equal(shift.key, MON);
  assert.equal(c.suggestedOut(shift, d, now), at(MON, '17:30'));
  assert.equal(c.outTime(shift, '17:30', now), at(MON, '17:30'));
  assert.equal(c.outTime(shift, '12:00', now), null); // sería a las 12:00 del martes
});

test('salida olvidada de un turno de noche: la hora cae en el día siguiente', () => {
  const d = data([ev('in', MON, '22:00')]);
  const shift = c.groupEvents(d.events).last;
  assert.equal(c.outTime(shift, '06:00', at(TUE, '20:00')), at(TUE, '06:00'));
});

test('fichar entrada al día siguiente no arrastra el turno olvidado', () => {
  const d = data([ev('in', MON, '20:00'), ev('in', TUE, '08:00')]);
  const now = at(TUE, '10:00');
  assert.equal(c.computeDay(TUE, d, now).worked, 2 * H);
  assert.equal(c.forgottenShift(d, now).key, MON);
});

test('los fichajes que no encajan se marcan y no cuentan', () => {
  const d = data([ev('in', MON, '08:00'), ev('resume', MON, '10:00'), ev('out', MON, '12:00'), ev('pause', MON, '13:00')]);
  const day = c.computeDay(MON, d, at(TUE, '10:00'));
  assert.equal(day.worked, 4 * H);
  assert.equal(day.ignored, 2);
});

test('un fichaje futuro nunca da tiempo negativo', () => {
  assert.equal(c.computeDay(MON, data([ev('in', MON, '20:00')]), at(MON, '10:00')).worked, 0);
});

test('trabajado y restante suman la jornada aunque haya segundos', () => {
  const d = c.computeDay(MON, data([ev('in', MON, '08:00')]), at(MON, '12:40') + 25000);
  assert.equal(d.worked + (d.target - d.worked), 8.5 * H);
  assert.equal(d.worked % c.MINUTE, 0);
});

test('los laborables sin fichar cuentan desde el primer día con fichajes; hoy no', () => {
  const events = [ev('in', '2026-12-17', '08:00'), ev('out', '2026-12-17', '16:30')]; // jueves
  const d = data(events, { daysOff: { [MON]: 'holiday' } });
  const now = at(TUE, '10:00');
  assert.deepEqual(c.recordKeys('2026-12', d, now), ['2026-12-17', '2026-12-18', MON]);
  assert.equal(c.totals(c.recordKeys('2026-12', d, now), d, now).balance, -6 * H); // el viernes 18
});

test('el día en curso no resta hasta que termina, pero sí suma las horas extra', () => {
  const d = data([ev('in', MON, '08:00')]);
  assert.equal(c.computeDay(MON, d, at(MON, '10:00')).balance, 0);
  assert.equal(c.computeDay(MON, d, at(MON, '18:00')).balance, 1.5 * H);
});

test('un cambio de jornada solo afecta desde su fecha', () => {
  const schedules = { [TUE]: { h: [0, 7, 7, 7, 7, 7, 0], u: 1 } };
  assert.equal(c.targetFor(MON, data([], { schedules })), 8.5 * H);
  assert.equal(c.targetFor(TUE, data([], { schedules })), 7 * H);
  assert.equal(c.targetFor(TUE, data([], { schedules: { [TUE]: { h: null, u: 2 } } })), 8.5 * H);
});

test('vacaciones por rango: salta fines de semana y festivos', () => {
  const d = data([], { daysOff: { '2026-12-25': 'holiday' } });
  assert.deepEqual(c.rangeKeys('2026-12-24', '2026-12-28', 'vacation', d), ['2026-12-24', '2026-12-28']);
  assert.deepEqual(c.rangeKeys('2026-12-24', '2026-12-28', null, d), ['2026-12-25']);
});
