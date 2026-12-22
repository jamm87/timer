'use strict';

// Copia automática en un fichero del ordenador (File System Access API).
// Cada cambio se escribe también en el fichero, así los datos sobreviven
// aunque el navegador borre su almacenamiento.
const FileBackup = (() => {
  const supported = 'showSaveFilePicker' in window && 'indexedDB' in window;
  const FILE_TYPES = [{ description: 'JSON', accept: { 'application/json': ['.json'] } }];

  let handle = null;
  // none | ok | paused (falta permiso) | error | corrupt (el fichero no se puede leer)
  let status = 'none';
  // true hasta que se lee bien el fichero vinculado: mientras tanto no se escribe en él
  let unread = false;
  let lastSaved = null;
  let notice = '';
  let timer = null;

  // ---- IndexedDB: guarda la referencia al fichero entre sesiones ----
  function db() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('fichaje', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function kv(mode, fn) {
    const conn = await db();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    });
  }

  // ---- Lectura / escritura ----
  // null = fichero vacío. Lanza un error si no se puede leer o no es una copia válida.
  async function readFile(h) {
    const text = await (await h.getFile()).text();
    return text.trim() ? parseSnapshot(JSON.parse(text)) : null;
  }

  async function write() {
    if (!handle || unread) return;
    try {
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify(Store.snapshot(), null, 2));
      await writable.close();
      status = 'ok';
      lastSaved = Date.now();
    } catch (err) {
      status = err && err.name === 'NotAllowedError' ? 'paused' : 'error';
    }
    renderStatus();
  }

  // Fusiona lo que hay en el fichero con lo de este navegador y guarda el resultado
  async function sync() {
    let file;
    try {
      unread = true;
      file = await readFile(handle);
      unread = false;
    } catch (err) {
      // No se escribe encima de algo que no se ha podido leer
      if (err instanceof SyntaxError || err.message === 'formato') status = 'corrupt';
      else status = err.name === 'NotAllowedError' ? 'paused' : 'error';
      renderStatus();
      return;
    }
    status = 'ok';
    if (file) {
      Store.load();
      const local = Store.snapshot();
      const merged = mergeSnapshots(local, file);
      if (!sameData(merged, local)) {
        if (!Store.hasData()) notice = t('backup.restored', { name: handle.name });
        Store.apply({ ...merged, updatedAt: Math.max(local.updatedAt, file.updatedAt) });
        if (typeof CloudSync !== 'undefined') CloudSync.schedule();
      }
    }
    await write();
  }

  function schedule() {
    if (!handle) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      write();
    }, 300);
  }

  async function link(newHandle) {
    handle = newHandle;
    unread = false;
    await kv('readwrite', (s) => s.put(handle, 'fileHandle'));
  }

  // ---- Acciones del usuario ----
  async function create() {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: 'fichaje-datos.json', types: FILE_TYPES });
      await link(h);
      status = 'ok';
      await write();
    } catch (err) {
      if (err.name !== 'AbortError') fail();
    }
  }

  async function open() {
    try {
      const [h] = await window.showOpenFilePicker({ types: FILE_TYPES });
      if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return;
      let file;
      try {
        file = await readFile(h);
      } catch {
        alert(t('importError'));
        return;
      }
      if (file && Store.hasData() && !confirm(t('backup.confirmLoad', { n: file.events.length }))) return;
      await link(h);
      status = 'ok';
      if (file) {
        Store.restore(file);
        notice = t('backup.restored', { name: h.name });
      }
      await write();
    } catch (err) {
      if (err.name !== 'AbortError') fail();
    }
  }

  async function resume() {
    try {
      if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') return;
      await sync();
    } catch {
      fail();
    }
  }

  // Sustituye un fichero ilegible por los datos de este navegador
  async function overwrite() {
    if (!confirm(t('confirmOverwrite'))) return;
    unread = false;
    await write();
  }

  async function unlink() {
    handle = null;
    status = 'none';
    notice = '';
    await kv('readwrite', (s) => s.delete('fileHandle'));
    renderStatus();
  }

  function fail() {
    status = handle ? 'error' : 'none';
    renderStatus();
  }

  // ---- Interfaz ----
  function renderStatus() {
    const box = document.getElementById('backup');
    if (!box) return;
    box.className = `backup backup-${supported ? status : 'unsupported'}`;
    box.innerHTML = '';
    const text = document.createElement('span');
    const button = (key, fn) => {
      const b = document.createElement('button');
      b.className = 'ghost small';
      b.textContent = t(key);
      b.addEventListener('click', fn);
      return b;
    };
    const buttons = [];

    if (!supported && CloudSync.connected()) {
      box.className = 'backup hidden';
      return;
    } else if (!supported) {
      text.textContent = t('backup.unsupported');
    } else if (status === 'none' && CloudSync.connected()) {
      // Con la sincronización activa los datos ya tienen copia fuera del navegador
      box.className = 'backup hidden';
      return;
    } else if (status === 'none') {
      text.textContent = t('backup.warn');
      // El selector de ficheros cerraría el panel de la extensión: se abre en pestaña
      const inPopup = document.body.classList.contains('popup') && location.protocol === 'chrome-extension:';
      const act = (fn) => (inPopup ? () => chrome.tabs.create({ url: chrome.runtime.getURL('index.html') }) : fn);
      buttons.push(button('backup.create', act(create)), button('backup.open', act(open)));
    } else if (status === 'paused') {
      text.textContent = t('backup.paused', { name: handle.name });
      buttons.push(button('backup.resume', resume));
    } else if (status === 'corrupt') {
      text.textContent = t('backup.corrupt', { name: handle.name });
      buttons.push(button('backup.retry', resume), button('overwrite', overwrite), button('backup.unlink', unlink));
    } else if (status === 'error') {
      text.textContent = t('backup.error', { name: handle.name });
      buttons.push(button('backup.retry', resume), button('backup.unlink', unlink));
    } else {
      text.textContent =
        (notice ? notice + ' ' : '') + t('backup.ok', { name: handle.name, time: lastSaved ? fmtTime(lastSaved) : '—' });
      buttons.push(button('backup.unlink', unlink));
    }
    box.append(text, ...buttons);
  }

  async function init() {
    // Pide al navegador que no borre los datos por falta de espacio
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (supported) {
      try {
        handle = (await kv('readonly', (s) => s.get('fileHandle'))) || null;
        unread = !!handle;
        if (handle) {
          const permission = await handle.queryPermission({ mode: 'readwrite' });
          if (permission === 'granted') {
            await sync();
          } else {
            status = 'paused';
          }
        }
      } catch {
        handle = null;
      }
    }
    renderStatus();
    // Asegura la escritura pendiente al ocultar o cerrar la pestaña
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && timer) {
        clearTimeout(timer);
        timer = null;
        write();
      }
    });
  }

  return { init, schedule, renderStatus };
})();

FileBackup.init();
