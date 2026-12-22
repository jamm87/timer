'use strict';

// Cálculo de jornadas. Funciones puras: no tocan el DOM ni el almacenamiento.

const HOUR = 3600000;
const MINUTE = 60000;
const EVENT_TYPES = ['in', 'pause', 'resume', 'out'];
const DAY_OFF_TYPES = ['holiday', 'vacation', 'other'];

// Jornada inicial en horas por día de la semana (0 = domingo ... 6 = sábado).
// Se cambia desde la app (sección «Jornada»).
const DEFAULT_HOURS = [0, 8.5, 8.5, 8.5, 8.5, 6, 0];

// Un turno sin salida se da por olvidado pasado este tiempo desde la entrada
const MAX_SHIFT = 16 * HOUR;

// Acciones posibles en cada estado
const ALLOWED = {
  off: ['in'],
  working: ['pause', 'out'],
  paused: ['resume', 'out'],
};

// ---------- Fechas ----------

const pad = (n) => String(n).padStart(2, '0');
const isDayKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k);

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return dayKey(d.getTime());
}

function timeOnDay(key, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = keyToDate(key);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

function weekKeys(key) {
  const monday = addDays(key, -((keyToDate(key).getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

// ---------- Jornada ----------

// schedules: { 'AAAA-MM-DD': { h: [7 horas] | null, u } }. Cada horario vale desde su fecha.
function hoursFor(key, schedules = {}) {
  let from = '';
  for (const k of Object.keys(schedules)) if (schedules[k].h && k <= key && k > from) from = k;
  return from ? schedules[from].h : DEFAULT_HOURS;
}

function scheduledTarget(key, schedules) {
  return Math.round((hoursFor(key, schedules)[keyToDate(key).getDay()] || 0) * 60) * MINUTE;
}

function targetFor(key, data) {
  return data.daysOff[key] ? 0 : scheduledTarget(key, data.schedules);
}

// ---------- Turnos ----------

const groupCache = new WeakMap();

// Agrupa los fichajes (ordenados) en turnos. Un turno pertenece al día en que empieza,
// aunque termine después de medianoche. Los fichajes que no encajan quedan en `ignored`.
function groupEvents(events) {
  if (groupCache.has(events)) return groupCache.get(events);
  const days = new Map();
  const ignored = new Set();
  const day = (key) => {
    if (!days.has(key)) days.set(key, { list: [], shifts: [] });
    return days.get(key);
  };
  let cur = null;

  for (const e of events) {
    if (cur && e.ts - cur.start > MAX_SHIFT) cur = null;
    if (e.type === 'in') {
      if (cur && dayKey(e.ts) === cur.key) {
        ignored.add(e.id);
      } else {
        cur = { key: dayKey(e.ts), start: e.ts, events: [], state: 'working' };
        day(cur.key).shifts.push(cur);
        cur.events.push(e);
      }
      day(cur.key).list.push(e);
      continue;
    }
    day(cur ? cur.key : dayKey(e.ts)).list.push(e);
    if (!cur || !ALLOWED[cur.state].includes(e.type)) {
      ignored.add(e.id);
      continue;
    }
    cur.events.push(e);
    cur.state = { pause: 'paused', resume: 'working', out: 'off' }[e.type];
    if (e.type === 'out') cur = null;
  }

  const result = { days, ignored, last: cur };
  groupCache.set(events, result);
  return result;
}

// Turno en marcha en este momento, o null
function currentShift(events, now) {
  const { last } = groupEvents(events);
  return last && now - last.start <= MAX_SHIFT ? last : null;
}

// Día que se muestra como jornada actual: el del turno en marcha o, si no hay, hoy
function activeKey(events, now) {
  const shift = currentShift(events, now);
  return shift ? shift.key : dayKey(now);
}

// data: { events, daysOff, schedules }
function computeDay(key, data, now) {
  const { days, ignored } = groupEvents(data.events);
  const { list, shifts } = days.get(key) || { list: [], shifts: [] };
  const live = currentShift(data.events, now);
  let state = 'off';
  let workedMs = 0;
  let pausedMs = 0;
  let firstIn = null;
  let lastOut = null;
  let forgotten = null;

  for (const s of shifts) {
    if (firstIn === null) firstIn = s.start;
    const evs = s.events;
    for (let i = 0; i < evs.length; i++) {
      if (evs[i].type === 'out') {
        lastOut = evs[i].ts;
        break;
      }
      const end = evs[i + 1] ? evs[i + 1].ts : s === live ? now : evs[i].ts;
      const ms = Math.max(end - evs[i].ts, 0);
      if (evs[i].type === 'pause') pausedMs += ms;
      else workedMs += ms;
    }
    if (s === live) state = s.state;
    else if (s.state !== 'off') forgotten = s;
  }

  // Minutos completos, para que trabajado + restante sumen siempre la jornada
  const whole = (ms) => Math.floor(ms / MINUTE) * MINUTE;
  const worked = whole(workedMs);
  const target = targetFor(key, data);
  // El día en curso no resta hasta que termina
  const inProgress = worked < target && (state !== 'off' || key === dayKey(now));
  const due = key > dayKey(now) || inProgress ? Math.min(worked, target) : target;

  return {
    key, list, state, firstIn, lastOut, forgotten, target, due, inProgress,
    workedMs, worked, pausedMs, paused: whole(pausedMs),
    balance: worked - due,
    dayOff: data.daysOff[key],
    missing: !shifts.length && target > 0 && key < dayKey(now),
    ignored: list.filter((e) => ignored.has(e.id)).length,
  };
}

// Primer día con fichajes: desde él se exige la jornada de cada día laborable
function trackingStart(events) {
  return events.length ? dayKey(events[0].ts) : null;
}

// Días que se muestran en un mes ('AAAA-MM') o en todo el historial (''):
// con fichajes, marcados, o laborables ya pasados sin fichar
function recordKeys(prefix, data, now) {
  const keys = new Set([...groupEvents(data.events).days.keys(), ...Object.keys(data.daysOff)]);
  const today = dayKey(now);
  const start = trackingStart(data.events);
  if (start) {
    const first = prefix && `${prefix}-01` > start ? `${prefix}-01` : start;
    for (let k = first; k < today && k.startsWith(prefix); k = addDays(k, 1)) {
      if (targetFor(k, data) > 0) keys.add(k);
    }
  }
  return [...keys].filter((k) => k.startsWith(prefix)).sort();
}

function totals(keys, data, now) {
  const sum = { worked: 0, due: 0, balance: 0 };
  for (const k of keys) {
    const d = computeDay(k, data, now);
    for (const f of Object.keys(sum)) sum[f] += d[f];
  }
  return sum;
}

// Turno reciente al que le falta la salida (el último), o null
function forgottenShift(data, now, maxDays = 14) {
  const min = addDays(dayKey(now), -maxDays);
  for (const key of [...groupEvents(data.events).days.keys()].sort().reverse()) {
    if (key < min) return null;
    const { forgotten } = computeDay(key, data, now);
    if (forgotten) return forgotten;
  }
  return null;
}

// Hora de salida que se propone: al completar la jornada, o el inicio de la pausa si quedó en pausa
function suggestedOut(shift, data, now) {
  const last = shift.events[shift.events.length - 1];
  if (shift.state === 'paused') return last.ts;
  const day = computeDay(shift.key, data, now);
  return Math.min(last.ts + Math.max(day.target - day.workedMs, 0), shift.start + MAX_SHIFT);
}

// Convierte la hora de salida escrita en un instante válido del turno, o null
function outTime(shift, hhmm, now, next = Infinity) {
  const last = shift.events[shift.events.length - 1];
  let ts = timeOnDay(shift.key, hhmm);
  if (Number.isNaN(ts)) return null;
  // Mismo minuto que el último fichaje: justo después
  if (Math.floor(ts / MINUTE) === Math.floor(last.ts / MINUTE)) ts = last.ts + 1000;
  if (ts <= last.ts) ts = timeOnDay(addDays(shift.key, 1), hhmm);
  return ts > last.ts && ts <= now && ts < next && ts - shift.start <= MAX_SHIFT ? ts : null;
}

// Días laborables de un rango a los que aplicar una marca (vacaciones no pisa festivos)
function rangeKeys(from, to, type, data) {
  const keys = [];
  if (!isDayKey(from) || !isDayKey(to)) return keys;
  for (let k = from, i = 0; k <= to && i < 366; k = addDays(k, 1), i++) {
    if (!type) {
      if (data.daysOff[k]) keys.push(k);
    } else if (scheduledTarget(k, data.schedules) > 0 && data.daysOff[k] !== type && !(type === 'vacation' && data.daysOff[k] === 'holiday')) {
      keys.push(k);
    }
  }
  return keys;
}

if (typeof module !== 'undefined') {
  module.exports = {
    HOUR, MINUTE, MAX_SHIFT, DEFAULT_HOURS, dayKey, addDays, timeOnDay, weekKeys, hoursFor, targetFor, groupEvents,
    currentShift, activeKey, computeDay, recordKeys, totals, forgottenShift, suggestedOut, outTime, rangeKeys,
  };
}
