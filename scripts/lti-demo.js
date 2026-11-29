// A pretend Schoology on your computer, for trying Visor's LTI side without one:
//
//   node scripts/lti-demo.js
//
// It starts Visor (http://localhost:4173, its data in a temp folder that's thrown
// away) and the pretend LMS (http://127.0.0.1:4174, a different site, so frames and
// cookies behave the way they do inside a real one). The LMS is test/helpers/fake-lms.js
// with pages on top: two courses (one can be copied into the other), "Add Materials",
// deleting an item, a gradebook and a class list. Open http://127.0.0.1:4174 and choose
// who you are. Never use this for real people.
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const TOOL = 'http://localhost:4173', LMS_PORT = 4174;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'visor-lti-demo-'));
const { FakeLms } = require('../test/helpers/fake-lms');
const lti = require('../lib/lti');

const PEOPLE = {
  ada: { role: 'teacher', given: 'Ada', family: 'Lovelace' }, bob: { role: 'teacher', given: 'Bob', family: 'Ray' },
  sam: { role: 'student', given: 'Sam', family: 'Jones' }, kim: { role: 'student', given: 'Kim', family: 'Park' }, nia: { role: 'student', given: 'Nia', family: 'Cole' },
  pat: { role: 'mentor', given: 'Pat', family: 'Parent' }, sys: { role: 'admin', given: 'Sys', family: 'Admin' }
};
const COURSES = { c1: 'English 10: Period 3', c2: 'English 10: Period 4' };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class DemoLms extends FakeLms {
  constructor(o) { super(o); this.items = []; this.made = 0; this.due = null; this.gone = new Set(); }
  async handle(req, res) {
    const u = new URL(req.url, this.base);
    const html = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset=utf-8><title>Pretend Schoology</title><style>body{font:15px/1.5 system-ui;margin:0;color:#1b2b38}header{background:#1a3e6f;color:#fff;padding:12px 20px;display:flex;gap:14px;align-items:center}header a{color:#fff}main{padding:18px 20px;max-width:1080px;margin:0 auto}iframe{width:100%;height:560px;border:1px solid #ccd6df;border-radius:6px}button,select{font:inherit;padding:7px 12px}table{border-collapse:collapse}td,th{border:1px solid #ccd6df;padding:6px 10px;text-align:left}.row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}</style>${body}`); };
    const who = u.searchParams.get('as') || 'ada', course = COURSES[u.searchParams.get('course')] ? u.searchParams.get('course') : 'c1', q0 = `as=${who}${course === 'c1' ? '' : `&course=${course}`}`;
    const teaches = PEOPLE[who]?.role === 'teacher', go = to => { res.writeHead(303, { Location: to }); res.end(); };
    const nav = `<header><b>Pretend Schoology</b><select aria-label=Course onchange="location='/?as=${who}&course='+this.value">${Object.entries(COURSES).map(([k, t]) => `<option value="${k}" ${k === course ? 'selected' : ''}>${t}</option>`).join('')}</select><a href="/?${q0}">Course</a><a href="/grades?${q0}">Gradebook</a><a href="/people?${q0}">People</a><span style="margin-left:auto">You are <select onchange="location='?course=${course}&as='+this.value">${Object.entries(PEOPLE).map(([k, p]) => `<option value="${k}" ${k === who ? 'selected' : ''}>${p.given} (${p.role})</option>`).join('')}</select></span></header>`;
    // The iframe starts a launch by going to Visor's login address
    const start = (extra) => `${this.loginUrl}?${new URLSearchParams({ iss: this.issuer, client_id: this.clientId, login_hint: Buffer.from(JSON.stringify({ as: who, course, ...extra })).toString('base64url'), target_link_uri: `${TOOL}/lti/launch`, lti_message_hint: 'x' })}`;
    if (u.pathname === '/') {
      const open = u.searchParams.get('open'), dl = u.searchParams.get('dl');
      const src = dl ? start({ deep: 1 }) : open ? start({ link: open, custom: this.items.find(i => i.id === open)?.custom || {}, title: this.items.find(i => i.id === open)?.title || 'Link' }) : '';
      const mine = this.items.filter(i => i.course === course), other = course === 'c1' ? 'c2' : 'c1';
      return html(`${nav}<main><div class=row>${teaches ? `<a href="/?${q0}&dl=1"><button>Add Materials → Visor</button></a>` : ''}<a href="/?${q0}&open=plain-${course}"><button>Open a plain Visor link</button></a>${teaches && this.items.some(i => i.course === other) ? `<a href="/copy?${q0}"><button>Copy everything from ${COURSES[other].split(': ')[1]}</button></a>` : ''}</div>
        <h3>Materials</h3><ul>${mine.map(i => `<li><a href="/?${q0}&open=${i.id}">${esc(i.title)}</a>${teaches ? ` <small><a href="/delete?${q0}&item=${i.id}">delete</a></small>` : ''}</li>`).join('') || '<li>Nothing yet</li>'}</ul>
        ${src ? `<p><small>The frame below is Visor, at another address.</small></p><iframe src="${esc(src)}" title="Visor"></iframe>` : ''}</main>`);
    }
    if (u.pathname === '/grades') return html(`${nav}<main><h3>Gradebook</h3><table><tr><th>Student</th><th>Item</th><th>Score</th><th>Status</th></tr>${this.scores.map(s => `<tr><td>${esc(s.userId)}</td><td>${esc(s.lineitem)}</td><td>${s.scoreGiven == null ? '–' : `${s.scoreGiven} / ${s.scoreMaximum}`}</td><td>${esc(s.activityProgress)}, ${esc(s.gradingProgress)}</td></tr>`).join('') || '<tr><td colspan=4>Nothing yet</td></tr>'}</table></main>`);
    // A copied course's items are new ones, that still say which assignment they were
    if (u.pathname === '/copy' && teaches) { for (const i of this.items.filter(x => x.course !== course)) this.items.push({ ...i, id: `item${++this.made}`, course }); return go(`/?${q0}`); }
    // A deleted item's column goes with it
    if (u.pathname === '/delete' && teaches) { const id = u.searchParams.get('item'); this.items = this.items.filter(i => i.id !== id); this.gone.add(`/li/${id}`); this.scores = this.scores.filter(s => s.lineitem !== `/li/${id}`); return go(`/?${q0}`); }
    if (u.pathname === '/people') return html(`${nav}<main><h3>People</h3><p>${Object.values(PEOPLE).filter(p => p.role === 'student').map(p => esc(`${p.given} ${p.family}`)).join(', ')}</p></main>`);
    if (u.pathname === '/auth') {
      // The platform's own sign-in: it knows who this is (the hint), and posts the signed launch back
      const q = u.searchParams, hint = JSON.parse(Buffer.from(q.get('login_hint') || '', 'base64url').toString('utf8') || '{}'), p = PEOPLE[hint.as] || PEOPLE.ada;
      const user = this.user(hint.as, p.role, { given: p.given, family: p.family });
      const opts = { user, nonce: q.get('nonce'), target: q.get('redirect_uri'), context: { id: hint.course || 'c1', title: COURSES[hint.course] || COURSES.c1 } };
      if (hint.deep) Object.assign(opts, { type: 'LtiDeepLinkingRequest', deep: { accept_multiple: false, deep_link_return_url: `${this.base}/dl-return?as=${hint.as}&course=${hint.course || 'c1'}` }, link: null });
      else Object.assign(opts, { link: { id: hint.link || 'plain', title: hint.title || 'Plain Visor link' }, custom: hint.custom || {}, ags: { scope: [lti.SCOPE.score], lineitem: `${this.base}/li/${hint.link || 'plain'}`, lineitems: `${this.base}/li` } });
      const token = this.sign(this.claims(opts));
      return html(`<form id=f method=post action="${esc(q.get('redirect_uri'))}"><input type=hidden name=id_token value="${esc(token)}"><input type=hidden name=state value="${esc(q.get('state'))}"></form><script>document.getElementById('f').submit()</script>`);
    }
    if (u.pathname === '/dl-return' && req.method === 'POST') {
      let body = '';
      for await (const c of req) body += c;
      const jwt = lti.decodeJwt(new URLSearchParams(body).get('JWT')), keys = (await (await fetch(this.toolJwks)).json()).keys;
      if (!lti.checkSignature(jwt, keys[0])) return html('<main><h3>That answer wasn’t signed by Visor.</h3></main>', 400);
      for (const it of jwt.payload[lti.CLAIM.dlContentItems]) {
        const custom = { ...it.custom };
        if (this.due) custom.visor_due = this.due;
        this.items.push({ id: `item${++this.made}`, course, title: it.title, custom });
      }
      return html(`${nav}<main><h3>Added to the course.</h3><p><a href="/?${q0}" target=_top>Back to the course</a></p></main>`);
    }
    return super.handle(req, res);
  }
}

(async () => {
  const lms = new DemoLms({ clientId: 'demo-client', deploymentId: 'demo-deployment' });
  lms.members = Object.entries(PEOPLE).filter(([, p]) => p.role === 'student').map(([id, p]) => ({ user_id: id, roles: ['Learner'], given_name: p.given, family_name: p.family, name: `${p.given} ${p.family}`, email: `${id}@pretend.school`, status: 'Active' }));
  lms.pageSize = 50;
  lms.server = require('http').createServer((req, res) => lms.handle(req, res).catch(e => { res.writeHead(500); res.end(e.message); }));
  await new Promise(r => lms.server.listen(LMS_PORT, '127.0.0.1', r));
  lms.base = `http://127.0.0.1:${LMS_PORT}`; lms.issuer = lms.base;

  const visor = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: '4173', PUBLIC_URL: TOOL, MAIL_TRANSPORT: 'memory', PGLITE_DIR: path.join(DATA, 'db'), VISOR_AUDIO_DIR: path.join(DATA, 'audio'), VISOR_IMAGE_DIR: path.join(DATA, 'img'), VISOR_DEV_LOGIN: '1', VISOR_PLATFORM: 'local', DATABASE_URL: '', GEMINI_API_KEY: '', GEMINI_VIA: 'apikey', LTI_ALLOW_LOCAL: '1', NODE_ENV: 'development', SESSION_SECRET: 'demo-only' } });
  const stop = () => { visor.kill(); lms.server.close(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${TOOL}/api/config`)).ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
  // A school whose facilitator has registered the pretend LMS. Its installation is
  // linked the real way: open Visor from a course and follow the link it shows.
  const jar = { cookie: '' };
  const call = async (method, url, body) => { const r = await fetch(TOOL + url, { method, headers: { 'Content-Type': 'application/json', ...(jar.cookie ? { Cookie: jar.cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); const set = r.headers.get('set-cookie'); if (set) jar.cookie = set.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; };
  const signed = await call('POST', '/api/auth/signup', { email: 'facilitator@demo.test', password: 'demo-only-1', firstName: 'Fay', lastName: 'Facilitator', role: 'teacher', schoolName: 'Demo School' });
  // Its addresses first, then (as in a real LMS, once the app has them) its client ID
  const draft = (await call('POST', '/api/school/lms', { lms: 'other' })).data?.platform;
  if (draft) { lms.loginUrl = draft.urls.login; lms.toolJwks = draft.urls.jwks; }
  const reg = draft ? await call('PATCH', `/api/school/lms/${draft.id}`, lms.config()) : { status: 0 };
  if (signed.status !== 200 || reg.status !== 200) { console.error('setup failed', signed.data, reg.data); return stop(); }
  console.log(`\n  Pretend Schoology: http://127.0.0.1:${LMS_PORT}\n  Visor:             ${TOOL}\n  Facilitator:       facilitator@demo.test / demo-only-1\n\n  Open the pretend Schoology as Ada (a teacher). Visor shows a link: open it signed in as the\n  facilitator (in another browser window, ${TOOL}) and confirm. Then go back and open it again.\n  Ctrl+C stops everything and deletes the demo's data.\n`);
})();
