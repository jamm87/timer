'use strict';

// Interfaz: reloj, botones, tabla, tareas, ajustes y avisos.
// El cálculo está en calc.js y los datos en store.js.

const CLOCK_KEY = 'fichaje.clock';
const ALERTS_KEY = 'fichaje.alerts';
const DISMISSED_KEY = 'fichaje.forgot';

const $ = (id) => document.getElementById(id);
const data = Store.state;
const typeLabel = (type) => t(`type.${type}`);
const dayOffLabel = (type) => t(`dayoff.${type}`);

// Crea un elemento. Las claves que empiezan por «on» son manejadores de eventos.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function readPref(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

// ---------- Formato ----------

function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Hora con la marca de día siguiente si el turno pasa de medianoche
function fmtTimeIn(ts, key) {
  return fmtTime(ts) + (dayKey(ts) > key ? ' +1' : '');
}

function fmtDur(ms) {
  const totalMin = Math.floor(Math.abs(ms) / MINUTE);
  return (ms < 0 && totalMin ? '-' : '') + t('dur', { h: Math.floor(totalMin / 60), m: pad(totalMin % 60) });
}

function fmtClock(ms) {
  const s = Math.floor(Math.max(ms, 0) / 1000);
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

const fmtSigned = (ms) => (ms > 0 ? '+' : '') + fmtDur(ms);

function shortDate(key) {
  const date = keyToDate(key);
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(date);
  return `${weekday} ${pad(date.getDate())}/${pad(date.getMonth() + 1)}`;
}

const fullDate = (key) => keyToDate(key).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- Aviso inferior con «Deshacer» ----------

let toastTimer;

function toast(text, undo) {
  const box = $('toast');
  box.replaceChildren(
    el('span', {}, text),
    ...(undo ? [el('button', { type: 'button', onclick: () => { hideToast(); undo(); } }, t('undo'))] : [])
  );
  box.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 7000);
}

function hideToast() {
  $('toast').classList.add('hidden');
}

// ---------- Acciones ----------

let lastPunch = 0;

function punch(type) {
  const now = Date.now();
  // Al fichar, otro botón ocupa el mismo sitio: un doble clic no debe pulsarlo
  if (now - lastPunch < 700) return;
  Store.load();
  const shift = currentShift(data.events, now);
  if (!ALLOWED[shift ? shift.state : 'off'].includes(type)) return;
  lastPunch = now;
  const id = Store.addEvent(type, now);
  toast(t('toast.punched', { type: typeLabel(type), time: fmtTime(now) }), () => Store.removeEvent(id));
}

function deleteEntry(id) {
  const e = Store.removeEvent(id);
  if (e) toast(t('toast.entryDeleted'), () => Store.addEvent(e.type, e.ts));
}

// Avisa si un fichaje recién guardado no encaja en la secuencia del día
function warnIfIgnored(id) {
  if (groupEvents(data.events).ignored.has(id)) toast(t('entry.ignored'));
}

// ---------- Pintado ----------

function render() {
  renderToday();
  renderForgotten();
  renderTable();
  renderTodos();
  renderDayOffForm();
  renderHours();
}

// 'countdown' (tiempo que falta) o 'worked' (tiempo trabajado)
let clockMode = localStorage.getItem(CLOCK_KEY) === 'worked' ? 'worked' : 'countdown';

function renderToday() {
  const now = Date.now();
  const key = activeKey(data.events, now);
  const day = computeDay(key, data, now);

  $('today-label').textContent = new Date(now).toLocaleDateString(locale(), {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  $('day-name').textContent = key === dayKey(now) ? t('dayToday') : shortDate(key);

  const status = $('status');
  status.className = `status status-${day.state}`;
  status.textContent = t(`status.${day.state}`);

  // Solo se muestran los botones que se pueden usar
  const hadFocus = $('actions').contains(document.activeElement);
  for (const type of EVENT_TYPES) $(`btn-${type}`).classList.toggle('hidden', !ALLOWED[day.state].includes(type));
  if (hadFocus && document.activeElement.classList.contains('hidden')) $('actions').querySelector('.btn:not(.hidden)').focus();

  const { target, worked } = day;
  const left = target - worked;
  const leftMs = target - day.workedMs;

  // Reloj principal: cuenta atrás hasta completar la jornada, o tiempo trabajado
  let clock = fmtClock(day.workedMs);
  let clockLabel = t('workedToday');
  if (clockMode === 'countdown' && target > 0) {
    clock = leftMs >= 0 ? fmtClock(Math.ceil(leftMs / 1000) * 1000) : `+${fmtClock(-leftMs)}`;
    clockLabel = leftMs >= 0 ? t('clock.left') : t('clock.extra');
  }
  $('worked-live').textContent = clock;
  $('worked-live').classList.toggle('overtime', target > 0 && leftMs < 0);
  $('clock-label').textContent = clockLabel;

  $('day-target').textContent = day.dayOff
    ? dayOffLabel(day.dayOff)
    : target ? t('target', { d: fmtDur(target) }) : t('nonWorkingDay');
  renderBar('day', worked, target);

  let eta = '';
  if (target && left > 0) {
    const pct = Math.floor((worked / target) * 100);
    if (day.state === 'working') eta = t('eta.working', { time: fmtTime(now + leftMs), pct });
    else if (day.state === 'paused') eta = t('eta.paused', { time: fmtTime(currentShift(data.events, now).events.at(-1).ts), pct });
    else if (worked > 0) eta = t('eta.pct', { pct });
  } else if (target) {
    eta = t('eta.done');
  }
  $('day-eta').textContent = eta;

  // Semana del día en curso
  const week = weekKeys(key).map((k) => computeDay(k, data, now));
  const weekTarget = week.reduce((s, d) => s + d.target, 0);
  $('week-target').textContent = t('target', { d: fmtDur(weekTarget) });
  renderBar('week', week.reduce((s, d) => s + d.worked, 0), weekTarget);

  document.title = day.state === 'off' ? t('appName') : `${clock} · ${t('appName')}`;
  checkAlerts(day, now);
}

// Barra de progreso: si te pasas, se reparte entre la jornada y el exceso
function renderBar(name, done, target) {
  const over = done > target;
  const fill = over ? (target / done) * 100 : target ? (done / target) * 100 : 0;
  $(`${name}-fill`).style.width = `${fill}%`;
  $(`${name}-extra`).style.width = `${over ? 100 - fill : 0}%`;
  $(`${name}-bar`).setAttribute('aria-valuenow', target ? Math.floor(Math.min(done / target, 1) * 100) : 0);
  $(`${name}-done`).textContent = fmtDur(done);
  $(`${name}-left`).textContent = fmtDur(Math.abs(target - done));
  $(`${name}-left-label`).textContent = over ? t('extra') : t('remaining');
}

// ---------- Salida olvidada ----------

function renderForgotten() {
  const now = Date.now();
  const box = $('forgot');
  const shift = forgottenShift(data, now);
  const id = shift ? shift.events[0].id : '';
  if (!shift || readPref(DISMISSED_KEY, null) === id) {
    box.classList.add('hidden');
    box.dataset.id = '';
    return;
  }
  // No se redibuja mientras se escribe la hora
  const shape = `${id}|${shift.events.length}|${lang}`;
  if (box.dataset.id === shape) return;
  box.dataset.id = shape;

  const time = el('input', { type: 'time', required: true, value: fmtTime(suggestedOut(shift, data, now)), 'aria-label': t('type.out') });
  const error = el('p', { className: 'form-error hidden', role: 'alert' });
  box.replaceChildren(
    el('form', {
      className: 'forgot-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const next = data.events.find((e) => e.type === 'in' && e.ts > shift.events.at(-1).ts);
        const ts = outTime(shift, time.value, Date.now(), next ? next.ts : Infinity);
        if (!ts) {
          error.textContent = t('forgot.invalid', { time: fmtTime(shift.events.at(-1).ts) });
          error.classList.remove('hidden');
          return;
        }
        const added = Store.addEvent('out', ts);
        toast(t('toast.punched', { type: typeLabel('out'), time: fmtTime(ts) }), () => Store.removeEvent(added));
      },
    },
      el('span', { className: 'forgot-text' }, t('forgot.text', { date: shortDate(shift.key) })),
      time,
      el('button', { type: 'submit', className: 'btn btn-small' }, t('entry.save')),
      el('button', {
        type: 'button',
        className: 'ghost',
        onclick: () => {
          writePref(DISMISSED_KEY, id);
          renderForgotten();
        },
      }, t('forgot.dismiss'))
    ),
    error
  );
  box.classList.remove('hidden');
}

// ---------- Tabla ----------

const expanded = new Set();

function toggleDay(key) {
  expanded.has(key) ? expanded.delete(key) : expanded.add(key);
  renderTable();
}

function renderTable() {
  const now = Date.now();
  const keys = recordKeys($('month').value, data, now).reverse();
  const body = $('records-body');
  // Se repinta cada minuto: conserva el foco del teclado
  const focused = body.contains(document.activeElement) ? document.activeElement.dataset.focus : null;

  body.replaceChildren(...keys.flatMap((key) => {
    const d = computeDay(key, data, now);
    return expanded.has(key) ? [dayRow(d), detailRow(d)] : [dayRow(d)];
  }));
  if (focused) body.querySelector(`[data-focus="${focused}"]`)?.focus();

  const sum = totals(keys, data, now);
  $('records-foot').replaceChildren(...(keys.length ? [el('tr', {},
    el('td', {}, t('total')),
    el('td', { className: 'wide' }), el('td', { className: 'wide' }), el('td', { className: 'wide' }),
    el('td', {}, fmtDur(sum.worked)),
    el('td', { className: 'wide' }, fmtDur(sum.due)),
    balanceCell(sum.balance))] : []));
  $('records-empty').classList.toggle('hidden', keys.length > 0);

  const start = data.events.length ? dayKey(data.events[0].ts) : null;
  const all = start ? totals(recordKeys('', data, now), data, now).balance : 0;
  $('balance-total').replaceChildren(...(start
    ? [t('balance.total', { date: fullDate(start) }), ' ', el('strong', { className: all >= 0 ? 'pos' : 'neg' }, fmtSigned(all))]
    : []));
}

const balanceCell = (ms) => el('td', { className: ms >= 0 ? 'pos' : 'neg' }, fmtSigned(ms));

function dayRow(d) {
  const { key } = d;
  const out = d.lastOut && d.state === 'off' && !d.forgotten ? fmtTimeIn(d.lastOut, key) : null;
  const warn = d.forgotten ? t('noExit') : d.missing ? t('missing') : d.ignored ? t('entry.ignoredShort') : '';

  const tag = d.dayOff && el('span', { className: `tag ${d.dayOff}` },
    dayOffLabel(d.dayOff),
    el('button', {
      type: 'button',
      className: 'tag-del',
      title: t('dayoff.remove'),
      'aria-label': `${t('dayoff.remove')}: ${shortDate(key)}`,
      'data-focus': `tag-${key}`,
      onclick: (ev) => {
        ev.stopPropagation();
        Store.setDaysOff([key], null);
      },
    }, '✕'));

  return el('tr', { className: 'day' + (key === dayKey(Date.now()) ? ' today' : ''), onclick: () => toggleDay(key) },
    el('td', {},
      el('button', {
        type: 'button',
        className: 'day-toggle',
        'aria-expanded': String(expanded.has(key)),
        'data-focus': `day-${key}`,
      }, shortDate(key)),
      tag,
      warn && el('span', { className: 'warn' }, `⚠ ${warn}`),
      // En el móvil las horas van debajo de la fecha en vez de en columnas
      d.firstIn && el('span', { className: 'times muted' },
        `${fmtTime(d.firstIn)} – ${out || '…'}${d.paused ? ` · ${t('type.pause')} ${fmtDur(d.paused)}` : ''}`)),
    el('td', { className: 'wide' }, d.firstIn ? fmtTime(d.firstIn) : '—'),
    el('td', { className: 'wide' }, out || '—'),
    el('td', { className: 'wide' }, d.paused ? fmtDur(d.paused) : '—'),
    el('td', {}, fmtDur(d.worked)),
    el('td', { className: 'wide' }, fmtDur(d.target)),
    d.inProgress ? el('td', { className: 'muted' }, t('inProgress')) : balanceCell(d.balance));
}

function detailRow(d) {
  const { ignored } = groupEvents(data.events);
  const chips = d.list.map((e) => el('button', {
    type: 'button',
    className: `chip ${e.type}` + (ignored.has(e.id) ? ' ignored' : ''),
    title: t('entry.edit'),
    'data-focus': `chip-${e.id}`,
    onclick: () => openEntry(e),
  }, `${typeLabel(e.type)} ${fmtTimeIn(e.ts, d.key)}${ignored.has(e.id) ? ` · ${t('entry.ignoredShort')}` : ''} ✎`));

  const marks = d.dayOff
    ? [[null, 'dayoff.remove']]
    : [['holiday', 'dayoff.markHoliday'], ['vacation', 'dayoff.markVacation'], ['other', 'dayoff.markOther']];
  const actions = marks.map(([type, label]) => el('button', {
    type: 'button',
    className: 'ghost',
    'data-focus': `mark-${type}-${d.key}`,
    onclick: () => Store.setDaysOff([d.key], type),
  }, t(label)));
  if (d.key <= dayKey(Date.now())) {
    actions.unshift(el('button', {
      type: 'button',
      className: 'ghost',
      'data-focus': `add-${d.key}`,
      onclick: () => openEntry(null, d.key),
    }, `+ ${t('entry.add')}`));
  }

  return el('tr', { className: 'detail' },
    el('td', { colSpan: 7 },
      chips.length > 0 && el('div', { className: 'events' }, ...chips),
      el('div', { className: 'day-off-actions' }, ...actions)));
}

// ---------- Diálogo de fichaje (crear o editar) ----------

let editing = null;

function openEntry(e, key) {
  editing = e;
  const now = Date.now();
  $('entry-title').textContent = t(e ? 'entry.edit' : 'entry.add');
  $('entry-date').value = e ? dayKey(e.ts) : key;
  $('entry-time').value = e ? fmtTime(e.ts) : key === dayKey(now) ? fmtTime(now) : '';
  $('entry-type').value = e ? e.type : 'in';
  $('entry-delete').classList.toggle('hidden', !e);
  $('entry-error').classList.add('hidden');
  $('entry-dialog').showModal();
}

function submitEntry(ev) {
  ev.preventDefault();
  const type = $('entry-type').value;
  let ts = timeOnDay($('entry-date').value, $('entry-time').value);
  // Si no cambia el minuto se conservan los segundos del fichaje original
  if (editing && Math.floor(ts / MINUTE) === Math.floor(editing.ts / MINUTE)) ts = editing.ts;
  if (!(ts <= Date.now())) {
    $('entry-error').textContent = t('entry.future');
    $('entry-error').classList.remove('hidden');
    return;
  }
  $('entry-dialog').close();
  if (editing && editing.ts === ts && editing.type === type) return;
  warnIfIgnored(editing ? Store.editEvent(editing.id, type, ts) : Store.addEvent(type, ts));
}

// ---------- Tareas ----------

// Desplazamiento en días respecto a hoy del día que se muestra en la lista de tareas
let todoOffset = 0;
let todosPending = false;

const todoKey = () => addDays(dayKey(Date.now()), todoOffset);
const typingTodo = () => !!document.activeElement && document.activeElement.classList.contains('todo-text');

// Último día anterior a `key` con tareas sin hacer
function previousPending(key) {
  for (const k of Object.keys(data.todos).filter((x) => x < key).sort().reverse()) {
    const n = data.todos[k].filter((x) => !x.done).length;
    if (n) return { key: k, n };
  }
  return null;
}

function removeTodo(key, id) {
  const removed = Store.removeTodo(key, id);
  renderTodos(true);
  if (removed && removed.item.text.trim()) toast(t('toast.todoDeleted'), () => Store.addTodo(key, removed.item, removed.index));
}

function renderTodos(force = false) {
  const key = todoKey();
  renderTodoFoot(key);
  // Mientras se escribe en una tarea no se rehace la lista: se hace al terminar
  if (typingTodo() && !force) {
    todosPending = true;
    return;
  }
  todosPending = false;
  const list = data.todos[key] || [];
  const focused = $('todo-list').contains(document.activeElement) ? document.activeElement.dataset.focus : null;
  $('todo-day').textContent = todoOffset === 0 ? `${t('todo.today')} · ${shortDate(key)}` : shortDate(key);
  $('todo-list').replaceChildren(...list.map((item) => todoRow(key, item)));
  if (focused) $('todo-list').querySelector(`[data-focus="${focused}"]`)?.focus();
  $('todo-empty').classList.toggle('hidden', list.length > 0);
}

function todoRow(key, item) {
  // El texto se edita en el sitio y se guarda mientras se escribe
  const text = el('input', {
    type: 'text',
    className: 'todo-text',
    value: item.text,
    maxLength: 200,
    'aria-label': item.text,
    oninput: () => Store.updateTodo(key, item.id, { text: text.value }),
    onkeydown: (ev) => ev.key === 'Enter' && text.blur(),
    onblur: () => {
      if (!text.value.trim()) removeTodo(key, item.id);
    },
  });
  return el('li', { className: 'todo-item' + (item.done ? ' done' : '') },
    el('label', { className: 'todo-check' },
      el('input', {
        type: 'checkbox',
        checked: item.done,
        'aria-label': item.text,
        'data-focus': `check-${item.id}`,
        onchange: (ev) => Store.updateTodo(key, item.id, { done: ev.target.checked }),
      })),
    text,
    el('button', {
      type: 'button',
      className: 'todo-del',
      title: t('todo.delete'),
      'aria-label': `${t('todo.delete')}: ${item.text}`,
      onclick: () => removeTodo(key, item.id),
    }, '✕'));
}

function renderTodoFoot(key) {
  const list = data.todos[key] || [];
  $('todo-count').textContent = list.length ? t('todo.count', { done: list.filter((x) => x.done).length, total: list.length }) : '';
  const from = todoOffset >= 0 ? previousPending(key) : null;
  $('todo-carry').classList.toggle('hidden', !from);
  if (from) $('todo-carry').textContent = t('todo.carry', { n: from.n, date: shortDate(from.key) });
}

function moveTodoDay(offset) {
  todoOffset = offset;
  renderTodos(true);
}

// ---------- Festivos y vacaciones ----------

const isRange = () => $('dayoff-to').value > $('dayoff-date').value && !!$('dayoff-date').value;

// Un solo día: el selector muestra su marca y se guarda al cambiarlo.
// Un rango: se elige el tipo y se aplica con el botón.
function renderDayOffForm() {
  if (!isRange()) $('dayoff-type').value = data.daysOff[$('dayoff-date').value] || '';
  renderRangeButton();
}

function renderRangeButton() {
  const n = isRange() ? rangeKeys($('dayoff-date').value, $('dayoff-to').value, $('dayoff-type').value, data).length : 0;
  $('dayoff-apply').classList.toggle('hidden', !isRange());
  $('dayoff-apply').disabled = n === 0;
  $('dayoff-apply').textContent = t('dayoff.apply', { n });
}

let savedTimer;

function applyDayOff() {
  const from = $('dayoff-date').value;
  const type = $('dayoff-type').value || null;
  if (!from) return;
  const keys = isRange() ? rangeKeys(from, $('dayoff-to').value, type, data) : [from];
  $('dayoff-to').value = '';
  $('month').value = from.slice(0, 7);
  Store.setDaysOff(keys, type);
  $('dayoff-saved').classList.remove('hidden');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => $('dayoff-saved').classList.add('hidden'), 2000);
}

// ---------- Jornada ----------

const weekHours = (hours) => fmtDur(hours.reduce((a, b) => a + b, 0) * HOUR);

function renderHours() {
  if ($('hours-form').contains(document.activeElement)) return;
  const from = $('hours-from').value || dayKey(Date.now());
  const hours = hoursFor(from, data.schedules);
  const name = new Intl.DateTimeFormat(locale(), { weekday: 'short' });
  // De lunes a domingo. El 1 de enero de 2024 fue lunes.
  $('hours-days').replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((day, i) => el('label', { className: 'field' },
    name.format(new Date(2024, 0, i + 1)),
    el('input', { type: 'number', min: 0, max: 24, step: 0.25, required: true, inputMode: 'decimal', value: hours[day], 'data-day': day }))));

  const active = Object.keys(data.schedules).filter((k) => data.schedules[k].h).sort();
  $('hours-list').replaceChildren(
    el('li', {}, t('hours.initial', { d: weekHours(DEFAULT_HOURS) })),
    ...active.map((k) => el('li', {},
      el('span', {}, t('hours.item', { date: fullDate(k), d: weekHours(data.schedules[k].h) })),
      el('button', { type: 'button', className: 'ghost', onclick: () => Store.setSchedule(k, null) }, t('hours.remove')))));
}

function submitHours(ev) {
  ev.preventDefault();
  const hours = Array(7).fill(0);
  for (const input of $('hours-days').querySelectorAll('input')) hours[Number(input.dataset.day)] = Number(input.value);
  document.activeElement?.blur();
  Store.setSchedule($('hours-from').value, hours);
  toast(t('saved'));
}

// ---------- Avisos ----------

let alerts = { done: false, breakOn: false, breakMin: 30, ...readPref(ALERTS_KEY, {}) };

async function notify(body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const options = { body, icon: 'icons/icon-192.png', tag: 'fichaje' };
  try {
    // En Android solo se puede a través del service worker
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(t('appName'), options);
    else new Notification(t('appName'), options);
  } catch {}
}

// Avisa una sola vez por jornada y por pausa, aunque haya varias pestañas
function checkAlerts(day, now) {
  const once = (kind, id, body) => {
    const sent = readPref(`${ALERTS_KEY}.${kind}`, null);
    if (sent === id) return;
    writePref(`${ALERTS_KEY}.${kind}`, id);
    notify(body);
  };
  // Si se abre la app mucho después, ya no tiene sentido avisar
  const recent = (ms) => ms >= 0 && ms < 10 * MINUTE;
  if (alerts.done && day.state === 'working' && day.target && recent(day.workedMs - day.target)) {
    once('done.sent', day.key, t('eta.done'));
  }
  if (alerts.breakOn && day.state === 'paused') {
    const start = currentShift(data.events, now).events.at(-1);
    if (recent(now - start.ts - alerts.breakMin * MINUTE)) once('break.sent', start.id, t('alerts.breakBody', { n: alerts.breakMin }));
  }
}

function renderAlerts() {
  $('alert-done').checked = alerts.done;
  $('alert-break').checked = alerts.breakOn;
  $('alert-break-min').value = alerts.breakMin;
  const blocked = (alerts.done || alerts.breakOn) && (!('Notification' in window) || Notification.permission === 'denied');
  $('alert-denied').classList.toggle('hidden', !blocked);
}

async function changeAlerts() {
  alerts = {
    done: $('alert-done').checked,
    breakOn: $('alert-break').checked,
    breakMin: Math.min(Math.max(Math.round(Number($('alert-break-min').value)) || 30, 1), 480),
  };
  writePref(ALERTS_KEY, alerts);
  if ((alerts.done || alerts.breakOn) && 'Notification' in window && Notification.permission === 'default') {
    await Notification.requestPermission();
  }
  renderAlerts();
}

// ---------- Exportar / importar ----------

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv() {
  const month = $('month').value;
  const now = Date.now();
  const rows = [['date', 'type', 'in', 'out', 'pauses', 'worked', 'target', 'balance', 'events'].map((c) => t(`col.${c}`))];
  for (const key of recordKeys(month, data, now)) {
    const d = computeDay(key, data, now);
    rows.push([
      key,
      d.dayOff ? dayOffLabel(d.dayOff) : d.missing ? t('missing') : t('workday'),
      d.firstIn ? fmtTime(d.firstIn) : '',
      d.forgotten ? t('noExit') : d.lastOut && d.state === 'off' ? fmtTimeIn(d.lastOut, key) : '',
      fmtDur(d.paused),
      fmtDur(d.worked),
      fmtDur(d.target),
      d.inProgress ? t('inProgress') : fmtSigned(d.balance),
      d.list.map((e) => `${typeLabel(e.type)} ${fmtTimeIn(e.ts, key)}`).join(' | '),
    ]);
  }
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  download(`fichajes-${month}.csv`, '\ufeff' + csv, 'text/csv;charset=utf-8');
}

function exportJson() {
  download(`fichajes-backup-${dayKey(Date.now())}.json`, JSON.stringify(Store.snapshot(), null, 2), 'application/json');
}

async function importJson(file) {
  try {
    const snap = parseSnapshot(JSON.parse(await file.text()));
    if (!confirm(t('confirmImport', { n: snap.events.length, d: Object.keys(snap.daysOff).length }))) return;
    Store.restore(snap);
  } catch {
    alert(t('importError'));
  }
}

// ---------- Inicio ----------

function refreshLanguage() {
  $('lang').value = lang;
  applyTranslations();
  render();
  renderTodos(true);
  renderAlerts();
}

function init() {
  for (const [code, info] of Object.entries(LANGS)) $('lang').add(new Option(info.name, code));

  const isExtension = location.protocol === 'chrome-extension:';
  if (new URLSearchParams(location.search).has('popup')) {
    document.body.classList.add('popup');
    if (isExtension) {
      $('open-tab').classList.remove('hidden');
      $('open-tab').addEventListener('click', () => {
        chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
        window.close();
      });
    }
  }

  let today = dayKey(Date.now());
  $('month').value = today.slice(0, 7);
  $('manual-time').value = fmtTime(Date.now());
  const dateInputs = ['manual-date', 'dayoff-date', 'hours-from'].map($);
  for (const input of dateInputs) input.value = today;

  $('lang').addEventListener('change', () => {
    setLang($('lang').value);
    refreshLanguage();
    FileBackup.renderStatus();
    CloudSync.renderStatus();
  });
  $('clock').addEventListener('click', () => {
    clockMode = clockMode === 'countdown' ? 'worked' : 'countdown';
    try {
      localStorage.setItem(CLOCK_KEY, clockMode);
    } catch {}
    renderToday();
  });
  for (const type of EVENT_TYPES) $(`btn-${type}`).addEventListener('click', () => punch(type));

  $('month').addEventListener('change', () => {
    if (!$('month').value) $('month').value = dayKey(Date.now()).slice(0, 7);
    renderTable();
  });

  $('entry-form').addEventListener('submit', submitEntry);
  $('entry-cancel').addEventListener('click', () => $('entry-dialog').close());
  $('entry-delete').addEventListener('click', () => {
    $('entry-dialog').close();
    deleteEntry(editing.id);
  });

  $('manual-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const ts = timeOnDay($('manual-date').value, $('manual-time').value);
    const valid = ts <= Date.now();
    $('manual-error').classList.toggle('hidden', valid);
    if (!valid) return;
    const type = $('manual-type').value;
    $('month').value = dayKey(ts).slice(0, 7);
    const id = Store.addEvent(type, ts);
    toast(t('toast.punched', { type: typeLabel(type), time: `${fmtTime(ts)} (${shortDate(dayKey(ts))})` }), () => Store.removeEvent(id));
    warnIfIgnored(id);
  });

  $('dayoff-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (isRange()) applyDayOff();
  });
  $('dayoff-date').addEventListener('change', renderDayOffForm);
  $('dayoff-to').addEventListener('change', renderDayOffForm);
  $('dayoff-type').addEventListener('change', () => (isRange() ? renderRangeButton() : applyDayOff()));

  $('hours-form').addEventListener('submit', submitHours);
  for (const id of ['alert-done', 'alert-break', 'alert-break-min']) $(id).addEventListener('change', changeAlerts);

  $('todo-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = $('todo-input').value.trim();
    if (!text) return;
    $('todo-input').value = '';
    Store.addTodo(todoKey(), { text });
  });
  $('todo-prev').addEventListener('click', () => moveTodoDay(todoOffset - 1));
  $('todo-next').addEventListener('click', () => moveTodoDay(todoOffset + 1));
  $('todo-day').addEventListener('click', () => moveTodoDay(0));
  $('todo-carry').addEventListener('click', () => {
    const from = previousPending(todoKey());
    if (from) Store.moveTodos(from.key, todoKey());
  });
  // Con un pequeño margen, para no quitar el botón ✕ mientras se está pulsando
  $('todo-list').addEventListener('focusout', () => setTimeout(() => todosPending && renderTodos(), 300));

  $('export-csv').addEventListener('click', exportCsv);
  $('export-json').addEventListener('click', exportJson);
  $('import-json').addEventListener('change', (ev) => {
    if (ev.target.files[0]) importJson(ev.target.files[0]);
    ev.target.value = '';
  });

  // Cambios hechos desde otra pestaña
  window.addEventListener('storage', (ev) => {
    if (ev.key === LANG_KEY && STRINGS[ev.newValue]) {
      lang = ev.newValue;
      refreshLanguage();
    } else if (ev.key === null || Object.values(KEYS).includes(ev.key)) {
      Store.load();
      render();
    }
  });

  Store.onChange = render;
  Store.onSaveError = () => $('save-error').classList.remove('hidden');

  refreshLanguage();
  setInterval(renderToday, 1000);
  setInterval(() => {
    const now = dayKey(Date.now());
    if (now !== today) {
      // Cambio de día: lo que mostraba el día o el mes actual pasa al nuevo
      for (const input of dateInputs) if (input.value === today && input !== document.activeElement) input.value = now;
      if ($('month').value === today.slice(0, 7)) $('month').value = now.slice(0, 7);
      today = now;
      render();
      return;
    }
    renderTable();
    renderForgotten();
  }, 60000);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
