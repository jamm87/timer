'use strict';

// Datos de la app: carga, guardado, copias y restauración. Sin interfaz.
// Avisa de los cambios con Store.onChange (repintar) y Store.onSaveError.

const KEYS = {
  events: 'fichaje.events.v1',
  daysOff: 'fichaje.daysoff.v1',
  todos: 'fichaje.todos.v1',
  schedules: 'fichaje.schedules.v1',
  meta: 'fichaje.meta.v1',
};
const UPDATED_KEY = 'fichaje.updated.v1';
const SNAPSHOT_VERSION = 5;

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

// ---------- Validación ----------

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

const CLEAN = {
  events: (data) =>
    (Array.isArray(data) ? data : [])
      .filter((e) => e && Number.isFinite(e.ts) && EVENT_TYPES.includes(e.type))
      .map((e) => ({ id: e.id || newId(), type: e.type, ts: e.ts }))
      .sort((a, b) => a.ts - b.ts),

  // { 'AAAA-MM-DD': 'holiday' | 'vacation' | 'other' }
  daysOff: (data) =>
    Object.fromEntries(Object.entries(isObject(data) ? data : {}).filter(([k, v]) => isDayKey(k) && DAY_OFF_TYPES.includes(v))),

  // { 'AAAA-MM-DD': [{ id, text, done, u }] }
  todos: (data) => {
    const out = {};
    for (const [k, list] of Object.entries(isObject(data) ? data : {})) {
      if (!isDayKey(k) || !Array.isArray(list)) continue;
      const items = list
        .filter((x) => x && typeof x.text === 'string')
        .map((x) => ({ id: x.id || newId(), text: x.text, done: !!x.done, u: Number(x.u) || 0 }));
      if (items.length) out[k] = items;
    }
    return out;
  },

  // { 'AAAA-MM-DD': { h: [7 horas] | null, u } }  null = horario quitado
  schedules: (data) => {
    const out = {};
    for (const [k, s] of Object.entries(isObject(data) ? data : {})) {
      if (!isDayKey(k) || !isObject(s)) continue;
      const ok = Array.isArray(s.h) && s.h.length === 7 && s.h.every((h) => Number.isFinite(h) && h >= 0 && h <= 24);
      if (ok || s.h === null) out[k] = { h: ok ? [...s.h] : null, u: Number(s.u) || 0 };
    }
    return out;
  },

  // Qué se ha borrado y cuándo se cambió la marca de cada día (ver merge.js)
  meta: (data) => {
    const out = emptyMeta();
    for (const field of Object.keys(out)) {
      const src = data && data[field];
      if (!isObject(src)) continue;
      for (const [k, ts] of Object.entries(src)) if (typeof ts === 'number') out[field][k] = ts;
    }
    return out;
  },
};

// Valida una copia. Acepta las antiguas (solo lista de fichajes). Lanza un error si no lo es.
function parseSnapshot(data) {
  const full = Array.isArray(data) ? { events: data } : data;
  if (!full || !Array.isArray(full.events)) throw new Error('formato');
  const snap = { updatedAt: Number(full.updatedAt) || 0 };
  for (const f of Object.keys(KEYS)) snap[f] = CLEAN[f](full[f]);
  // Las copias anteriores a la versión 5 no llevan horarios: no deben borrar los actuales
  snap.hasSchedules = isObject(full.schedules);
  return snap;
}

// ---------- Estado ----------

const Store = (() => {
  const state = {};
  const api = { state, onChange: () => {}, onSaveError: () => {} };

  // Si un guardado falla, lo que hay en memoria es lo único completo: no se recarga encima
  let unsaved = false;

  function load() {
    if (unsaved) return;
    for (const [field, key] of Object.entries(KEYS)) {
      let data = null;
      try {
        data = JSON.parse(localStorage.getItem(key));
      } catch {}
      state[field] = CLEAN[field](data);
    }
  }

  function persist(updatedAt) {
    try {
      for (const [field, key] of Object.entries(KEYS)) localStorage.setItem(key, JSON.stringify(state[field]));
      localStorage.setItem(UPDATED_KEY, String(updatedAt));
      unsaved = false;
    } catch {
      unsaved = true;
      api.onSaveError();
    }
  }

  function scheduleCopies() {
    if (typeof FileBackup !== 'undefined') FileBackup.schedule();
    if (typeof CloudSync !== 'undefined') CloudSync.schedule();
  }

  // Todo cambio pasa por aquí. Parte siempre de lo último guardado, para no pisar
  // lo que se haya cambiado desde otra pestaña.
  function change(fn) {
    load();
    const result = fn(state);
    for (const k of Object.keys(state.todos)) if (!state.todos[k].length) delete state.todos[k];
    persist(Date.now());
    scheduleCopies();
    api.onChange();
    return result;
  }

  const byTime = (a, b) => a.ts - b.ts;

  function addEvent(type, ts) {
    const id = newId();
    change((s) => {
      s.events = [...s.events, { id, type, ts }].sort(byTime);
    });
    return id;
  }

  function removeEvent(id) {
    return change((s) => {
      const e = s.events.find((x) => x.id === id);
      s.events = s.events.filter((x) => x.id !== id);
      s.meta.deleted[id] = Date.now();
      return e;
    });
  }

  // Editar = borrar + crear con otro id, así la fusión con otros dispositivos no lo deshace
  function editEvent(id, type, ts) {
    return change((s) => {
      if (!s.events.some((x) => x.id === id)) return null;
      const e = { id: newId(), type, ts };
      s.events = [...s.events.filter((x) => x.id !== id), e].sort(byTime);
      s.meta.deleted[id] = Date.now();
      return e.id;
    });
  }

  function setDaysOff(keys, type) {
    change((s) => {
      for (const k of keys) {
        if (type) s.daysOff[k] = type;
        else delete s.daysOff[k];
        s.meta.daysOff[k] = Date.now();
      }
    });
  }

  function setSchedule(from, hours) {
    change((s) => {
      s.schedules[from] = { h: hours, u: Date.now() };
    });
  }

  function addTodo(key, item, index = Infinity) {
    change((s) => {
      (s.todos[key] ||= []).splice(index, 0, { id: newId(), text: item.text, done: !!item.done, u: Date.now() });
    });
  }

  function updateTodo(key, id, changes) {
    change((s) => {
      const item = (s.todos[key] || []).find((x) => x.id === id);
      if (item) Object.assign(item, changes, { u: Date.now() });
    });
  }

  function removeTodo(key, id) {
    return change((s) => {
      const index = (s.todos[key] || []).findIndex((x) => x.id === id);
      if (index < 0) return null;
      s.meta.deleted[id] = Date.now();
      return { index, item: s.todos[key].splice(index, 1)[0] };
    });
  }

  // Mueve las tareas sin hacer de un día a otro
  function moveTodos(from, to) {
    change((s) => {
      const now = Date.now();
      const pending = (s.todos[from] || []).filter((x) => !x.done);
      s.todos[from] = (s.todos[from] || []).filter((x) => x.done);
      (s.todos[to] ||= []).push(...pending.map((x) => ({ ...x, u: now })));
    });
  }

  // ---------- Copias ----------

  function snapshot() {
    return { version: SNAPSHOT_VERSION, updatedAt: Number(localStorage.getItem(UPDATED_KEY)) || 0, ...state };
  }

  function hasData() {
    return state.events.length > 0 || Object.keys(state.daysOff).length > 0 || Object.keys(state.todos).length > 0;
  }

  function apply(snap) {
    for (const f of Object.keys(KEYS)) state[f] = CLEAN[f](snap[f]);
    persist(snap.updatedAt || Date.now());
    api.onChange();
  }

  // Restaura una copia elegida a mano de forma que gane también en los demás dispositivos:
  // lo que había y no está en la copia queda borrado, y lo que estaba borrado vuelve con id nuevo
  function restore(snap) {
    load();
    const now = Date.now();
    const deleted = { ...state.meta.deleted };
    const allIds = (s) => [...s.events, ...Object.values(s.todos).flat()].map((x) => x.id);
    const kept = new Set(allIds(snap));
    for (const id of allIds(state)) if (!kept.has(id)) deleted[id] = now;
    const revive = (x) => (deleted[x.id] ? { ...x, id: newId() } : x);
    const stamp = (keys) => Object.fromEntries(keys.map((k) => [k, now]));
    const schedules = snap.hasSchedules ? {} : state.schedules;
    if (snap.hasSchedules) {
      for (const k of Object.keys({ ...state.schedules, ...snap.schedules })) {
        schedules[k] = { h: snap.schedules[k] ? snap.schedules[k].h : null, u: now };
      }
    }
    apply({
      updatedAt: now,
      events: snap.events.map(revive),
      daysOff: snap.daysOff,
      todos: Object.fromEntries(Object.entries(snap.todos).map(([k, list]) => [k, list.map((x) => ({ ...revive(x), u: now }))])),
      schedules,
      meta: { deleted, daysOff: stamp(Object.keys({ ...state.daysOff, ...snap.daysOff, ...state.meta.daysOff })) },
    });
    scheduleCopies();
  }

  load();
  return Object.assign(api, {
    load, addEvent, removeEvent, editEvent, setDaysOff, setSchedule,
    addTodo, updateTodo, removeTodo, moveTodos, snapshot, hasData, apply, restore,
  });
})();
