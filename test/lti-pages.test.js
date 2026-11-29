// The pages in the LMS's frame, as documents: what's in them is data, never markup,
// and what they may do is limited. Nothing here reaches the internet.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const pages = require('../lib/lti-pages');

function fakeRes() {
  const res = { headers: {}, statusCode: 200, body: '', set(h) { Object.assign(this.headers, h); return this; }, status(c) { this.statusCode = c; return this; }, type() { return this; }, send(b) { this.body = b; } };
  return res;
}
const dataOf = html => JSON.parse(/<script type="application\/json" id="lti-data">([\s\S]*?)<\/script>/.exec(html)[1]);

test('whatever is in a page’s data, it can’t close the script or open a tag', () => {
  const evil = { view: 'x', a: '</script><script>alert(1)</script>', b: '<!--', c: '<img src=x onerror=alert(1)>', d: '  ', e: "'\"&", n: { deep: ['</SCRIPT>'] } };
  const res = fakeRes();
  pages.page(res, evil, { title: '<b>"x"</b>' });
  const inside = /id="lti-data">([\s\S]*?)<\/script>/.exec(res.body)[1];
  assert.ok(!/[<>&]/.test(inside), 'no < > or & in the data itself');
  assert.deepStrictEqual(dataOf(res.body), evil, 'and it reads back the same');
  assert.ok(res.body.includes('<title>&lt;b&gt;&quot;x&quot;&lt;/b&gt; · Visor</title>'));
  assert.strictEqual((res.body.match(/<script/g) || []).length, 2, 'the data, and lti.js');
});

test('the frame’s pages run only our scripts, keep no cache, and any LMS may frame them', () => {
  const res = fakeRes();
  pages.page(res, { view: 'notice' }, { formTo: ['https:'] });
  const csp = res.headers['Content-Security-Policy'];
  for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "form-action 'self' https:", "base-uri 'none'", 'frame-ancestors *']) assert.ok(csp.includes(part), part);
  assert.ok(!/unsafe|'nonce|data:.*script/.test(csp.replace(/img-src[^;]*;/, '')));
  assert.strictEqual(res.headers['Cache-Control'], 'no-store');
  assert.strictEqual(res.headers['Referrer-Policy'], 'same-origin', 'no-referrer would make browsers hide the form’s Origin');
});
