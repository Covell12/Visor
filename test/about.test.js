'use strict';
// visor-ed.com/about: a page of its own, for people who haven't signed in.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the about page loads nothing from anywhere else', () => {
  const html = read('public/about.html'), all = html + read('public/about.css') + read('public/about.js');
  assert.deepStrictEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(u => !/^(\/|#|mailto:)/.test(u)), []);
  assert.ok(!/https?:\/\/|@import|url\((?!["']?(?:data:|#))/.test(all));
  assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|localStorage|document\.cookie/.test(all), 'nothing is sent or kept');
});
test('it’s served at /about, before the catch-all, and linked from signing in', () => {
  const rules = JSON.parse(read('firebase.json')).hosting.rewrites, at = rules.findIndex(r => r.source === '/about');
  assert.strictEqual(rules[at].destination, '/about.html');
  assert.ok(at < rules.findIndex(r => r.source === '**'));
  assert.ok(read('public/index.html').includes('href="/about"'));
});
test('it makes no claim to detect AI', () => {
  const words = read('public/about.html').replace(/<[^>]+>/g, ' ');
  assert.ok(!/AI[- ]generated|detect|probability|% AI/i.test(words));
});
