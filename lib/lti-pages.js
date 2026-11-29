// The pages an LMS shows in its frame: built here, drawn by public/lti.js. No
// cookies and no inline script: the page's data is JSON in the document, and a
// token in it (an hour old at most) is all it needs. Nothing here may be framed
// by another page with someone's session on it, because there is no session.
'use strict';

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// JSON for a <script type="application/json">: nothing in it can close the tag
const json = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// Headers for everything under /lti. `formTo`: where the page's forms may go.
function headers(res, { formTo = [] } = {}) {
  res.set({
    'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self' ${formTo.join(' ')}; base-uri 'none'; frame-ancestors *`.replace(/\s+/g, ' ').trim(),
    // (Not no-referrer: that makes the browser send a form's Origin as null)
    'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff', 'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
  });
}

// data: what public/lti.js draws. title: the document's.
function page(res, data, { title = 'Visor', status = 200, formTo } = {}) {
  headers(res, { formTo });
  res.status(status).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Visor</title>
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/classroom.css"><link rel="stylesheet" href="/lti.css"></head>
<body class="lti"><main id="lti" class="lti-page"><noscript><p>Visor needs JavaScript. Turn it on, then reload this page.</p></noscript></main>
<script type="application/json" id="lti-data">${json(data)}</script><script src="/lti.js"></script></body></html>`);
}

const notice = (title, body, extra = {}) => ({ view: 'notice', title, body, ...extra });

module.exports = { page, headers, notice, esc, json };
