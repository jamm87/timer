'use strict';
// Comprobaciones de coherencia entre ficheros
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LANGS, STRINGS } = require('../i18n.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('todos los idiomas tienen los mismos textos y parámetros', () => {
  const params = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
  for (const code of Object.keys(LANGS)) {
    assert.deepEqual(Object.keys(STRINGS[code]).sort(), Object.keys(STRINGS.es).sort(), code);
    for (const [k, v] of Object.entries(STRINGS.es)) assert.equal(params(STRINGS[code][k]), params(v), `${code}: ${k}`);
  }
});

test('todos los textos usados existen', () => {
  const keys = [...read('index.html').matchAll(/data-i18n(?:-\w+)?="([^"]+)"/g)].map((m) => m[1]);
  for (const f of ['app.js', 'sync.js', 'backup.js']) {
    keys.push(...[...read(f).matchAll(/\bt\('([^']+)'/g)].map((m) => m[1]));
  }
  for (const k of keys) assert.ok(k in STRINGS.es, k);
});

test('el service worker guarda todos los ficheros que carga la página', () => {
  const html = read('index.html');
  const sw = read('sw.js');
  const files = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css)[^"]*)"/g)].map((m) => m[1]);
  assert.equal(files.length, 8);
  for (const f of files) {
    assert.match(f, /\?v=dev$/);
    assert.ok(sw.includes(`'${f}'`), f);
  }
});

test('todos los id que usa app.js existen en la página', () => {
  const html = read('index.html');
  for (const [, id] of read('app.js').matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});
