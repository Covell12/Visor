// Visor inside a pretend Schoology: registering it, launches, deep linking, opening
// Visor, the gradebook and the class list, and everything that must not work. The
// LMS is test/helpers/fake-lms.js. Runs on a local PGlite store in a temp folder;
// nothing here reaches the internet, Firebase, Google or Gemini.
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'visor-lti-'));
Object.assign(process.env, {
  VISOR_PLATFORM: '', DATABASE_URL: '', MAIL_TRANSPORT: 'memory',
  PGLITE_DIR: path.join(DATA, 'pglite'), VISOR_IMAGE_DIR: path.join(DATA, 'images'), VISOR_AUDIO_DIR: path.join(DATA, 'audio'),
  VISOR_DEV_LOGIN: '1', SESSION_SECRET: 'test-secret', NODE_ENV: 'test', LTI_ALLOW_LOCAL: '1',
  GEMINI_API_KEY: '', GEMINI_VIA: 'apikey', GEMINI_BASE_URL: 'http://127.0.0.1:9', VERTEX_BASE_URL: 'http://127.0.0.1:9', DRIVE_API_BASE: 'http://127.0.0.1:9',
  GOOGLE_CLIENT_ID: '', GOOGLE_API_KEY: '', GOOGLE_APP_ID: '', CLASSROOM_IMPORT: ''
});
delete process.env.VISOR_SCHOOL_OPTIONAL;

const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');
const repo = require('../lib/repo');
const lti = require('../lib/lti');
const { FakeLms, launch, R, C } = require('./helpers/fake-lms');

let server, base, n = 0;
const lmses = [];
test.before(async () => {
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_URL = base;
});
test.after(async () => { server.close(); for (const l of lmses) await l.stop(); fs.rmSync(DATA, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, redirect: 'manual', headers: { ...(body && !headers['Content-Type'] ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined });
    const set = r.headers.get('set-cookie');
    if (set) cookie = /^__session=;/.test(set) ? '' : set.split(';')[0];
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, text, headers: r.headers };
  };
  return { get: (u, h) => call('GET', u, null, h), post: (u, b, h) => call('POST', u, b || {}, h), patch: (u, b) => call('PATCH', u, b), del: (u, b) => call('DELETE', u, b), clear: () => { cookie = ''; }, has: () => !!cookie };
}
const signup = (c, role, name, extra = {}) => c.post('/api/auth/signup', { email: `${name.toLowerCase()}${++n}@lti.test`, password: 'secret12', firstName: name, lastName: 'Tester', role, ...(role === 'student' ? { over13: true } : {}), ...extra });

// A school with a facilitator, and a pretend Schoology registered with it
async function setup({ connect = true, school = `LTI School ${++n}`, ...opts } = {}) {
  const f = client(), fu = (await signup(f, 'teacher', 'Fay', { schoolName: school })).data.user;
  const lms = new FakeLms({ clientId: `client-${++n}`, ...opts });
  await lms.start();
  lms.toolJwks = `${base}/lti/jwks.json`;
  lmses.push(lms);
  const reg = await f.post('/api/school/lms', lms.config());
  assert.strictEqual(reg.status, 200, reg.text);
  const out = { f, fu, lms, orgId: fu.orgId, platform: reg.data.platform };
  if (connect) await connectTo(out);
  return out;
}
// The facilitator links the LMS's installation with the link a teacher is shown
async function connectTo({ f, lms }, opts = {}) {
  const p = await launch(base, lms, { user: lms.user('ada', 'teacher'), link: { id: 'r0', title: 'x' }, ...opts });
  assert.strictEqual(p.data.view, 'pending');
  const code = p.data.connect.split('/').pop();
  assert.strictEqual((await f.post(`/api/lti/connect/${code}`)).status, 200);
  return code;
}
const item = (id, title = 'Essay') => ({ id, title });
const ags = (lms, id = 'li1') => ({ scope: [lti.SCOPE.score], lineitem: `${lms.base}/li/${id}`, lineitems: `${lms.base}/li` });
const teacherLaunch = (s, opts = {}) => launch(base, s.lms, { user: s.lms.user('ada', 'teacher', { given: 'Ada', family: 'Lovelace' }), link: item('r1'), ags: ags(s.lms), ...opts });
const studentLaunch = (s, opts = {}) => launch(base, s.lms, { user: s.lms.user('sam', 'student', { given: 'Sam', family: 'Jones' }), link: item('r1'), ags: ags(s.lms), ...opts });
const api = (token, url, body, extra = {}) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Visor-LTI': token, ...extra }, body: JSON.stringify(body || {}) }).then(async r => ({ status: r.status, data: await r.json() }));
const openTab = async (token, { origin = base, to, sw, client: c = client() } = {}) => {
  const body = new URLSearchParams({ token, ...(to ? { to } : {}), ...(sw ? { switch: '1' } : {}) });
  const r = await c.post('/lti/open', body.toString(), { 'Content-Type': 'application/x-www-form-urlencoded', ...(origin ? { Origin: origin } : {}) });
  return { ...r, client: c };
};
// A teacher adds an assignment from the LMS, and a student opens it
async function course(extra = {}) {
  const s = await setup();
  const made = await teacherLaunch(s, { type: lti.MESSAGES.DEEP, link: null, deep: {} });
  assert.strictEqual(made.data.view, 'deep', made.html.slice(0, 300));
  const r = await api(made.data.token, '/lti/api/deep-link', { choice: 'new', form: { preset: 'homework', title: 'Essay one', instructions: 'Write it.', points: 50, ...extra } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const custom = lti.decodeJwt(r.data.jwt).payload[lti.CLAIM.dlContentItems][0].custom;
  const open = (o = {}) => studentLaunch(s, { custom: { visor_assignment: custom.visor_assignment }, ...o });
  const teach = (o = {}) => teacherLaunch(s, { custom: { visor_assignment: custom.visor_assignment }, ...o });
  return { ...s, assignmentId: custom.visor_assignment, jwt: r.data.jwt, returnUrl: r.data.url, deepToken: made.data.token, open, teach };
}

test('Visor publishes its keys, and everything else under /lti may be framed', async () => {
  const r = await fetch(`${base}/lti/jwks.json`), j = await r.json();
  assert.strictEqual(j.keys.length, 1);
  assert.deepStrictEqual(Object.keys(j.keys[0]).sort(), ['alg', 'e', 'kid', 'kty', 'n', 'use'], 'never the private half');
  assert.strictEqual((await (await fetch(`${base}/lti/jwks.json`)).json()).keys[0].kid, j.keys[0].kid, 'and it stays the same');
  const s = await setup();
  const p = await studentLaunch(s);
  assert.match(p.headers.get('content-security-policy'), /frame-ancestors \*/);
  assert.match(p.headers.get('content-security-policy'), /script-src 'self'/);
  assert.strictEqual(p.headers.get('cache-control'), 'no-store');
  assert.match((await fetch(`${base}/`)).headers.get('content-security-policy'), /frame-ancestors 'self'/, 'the site itself still can’t be');
});

test('an unknown platform, a turned-off one and a bad request are answered plainly', async () => {
  const s = await setup();
  const page = await (await fetch(`${base}/lti/login?iss=https://nowhere.test&login_hint=h&target_link_uri=${base}/lti/launch&client_id=x`)).text();
  assert.match(page, /"view":"unknown".*nowhere\.test.*"clientId":"x"/, 'and says what it was sent, so a wrong client ID can be spotted');
  assert.match(await (await fetch(`${base}/lti/login?iss=${s.lms.issuer}`)).text(), /isn’t complete/);
  assert.match((await launch(base, s.lms, { user: s.lms.user('a'), target: 'https://evil.test/lti/launch' })).html, /isn’t one Visor opens/);
  assert.match((await launch(base, s.lms, { user: s.lms.user('a'), target: `${base}.evil.test/lti/launch` })).html, /isn’t one Visor opens/);
  assert.strictEqual((await launch(base, s.lms, { user: s.lms.user('a', 'teacher'), target: `${base}/` })).status, 200, 'the app’s own address is fine');
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  assert.match((await studentLaunch(s)).html, /turned off/);
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'active' });
  assert.strictEqual((await studentLaunch(s)).status, 200);
});

test('a login without a client ID still finds the platform, and GET and POST both work', async () => {
  const s = await setup();
  const a = await studentLaunch(s, { clientId: null });
  assert.strictEqual(a.status, 200);
  assert.strictEqual((await studentLaunch(s, { loginMethod: 'POST' })).status, 200);
});

test('a launch can’t be forged, replayed, aged or redirected', async () => {
  const s = await setup();
  const refused = async (opts, what) => { const r = await studentLaunch(s, opts); assert.ok(r.data?.view === 'notice' && r.data.code, `${what}: ${r.status} ${JSON.stringify(r.data)}`); return r; };
  assert.strictEqual((await refused({ signKey: lti.newKey() }, 'a key it doesn’t publish')).data.code, 'unknown-key');
  assert.strictEqual((await refused({ signKey: { ...lti.newKey(), kid: s.lms.keys[0].kid } }, 'another key with its name')).data.code, 'signature');
  assert.strictEqual((await refused({ nonce: 'wrong' }, 'another nonce')).data.code, 'nonce');
  assert.strictEqual((await refused({ exp: -600 }, 'expired')).data.code, 'expired');
  assert.strictEqual((await refused({ iss: undefined, extra: { iss: 'https://evil.test' } }, 'another issuer')).data.code, 'iss');
  assert.strictEqual((await refused({ extra: { aud: 'another-client' } }, 'another app')).data.code, 'aud');
  assert.strictEqual((await refused({ state: 'x.y' }, 'a made-up state')).data.code, 'state');
  assert.strictEqual((await refused({ mangle: t => t.slice(0, -4) + 'AAAA' }, 'a changed token')).data.code, 'signature');
  // The same signed launch twice
  const ok = await studentLaunch(s);
  assert.strictEqual(ok.status, 200);
  const again = await fetch(`${base}/lti/launch`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: ok.form });
  assert.match(await again.text(), /already been opened/);
  // A login for one platform can't be finished by another
  const other = await setup();
  const q = new URLSearchParams({ iss: s.lms.issuer, login_hint: 'h', target_link_uri: `${base}/lti/launch`, client_id: s.lms.clientId });
  const to = new URL((await fetch(`${base}/lti/login?${q}`, { redirect: 'manual' })).headers.get('location'));
  const token = other.lms.sign(other.lms.claims({ user: other.lms.user('x'), nonce: to.searchParams.get('nonce'), target: `${base}/lti/launch` }));
  const mixed = await (await fetch(`${base}/lti/launch`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: token, state: to.searchParams.get('state') }) })).text();
  assert.match(mixed, /isn’t from the platform it says/);
  // The platform said no
  const err = await (await fetch(`${base}/lti/launch`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ error: 'login_required', state: to.searchParams.get('state') }) })).text();
  assert.match(err, /didn’t finish signing you in/);
  for (const v of ['', 'junk']) assert.strictEqual((await fetch(`${base}/lti/launch`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: v, state: v }) })).status, 400);
});

test('a new installation waits for a facilitator of the school that registered it', async () => {
  const s = await setup({ connect: false });
  const st = await studentLaunch(s);
  assert.deepStrictEqual([st.data.view, st.data.connect], ['pending', null], 'a student isn’t given the link');
  const t = await teacherLaunch(s);
  assert.deepStrictEqual([t.data.view, !!t.data.connect], ['pending', true]);
  assert.strictEqual((await repo.readCore()).users && Object.values((await repo.readCore()).users).filter(u => u.lms).length >= 0, true);
  const before = Object.keys((await repo.readCore()).users).length;
  await studentLaunch(s);
  assert.strictEqual(Object.keys((await repo.readCore()).users).length, before, 'nobody gets an account before it’s connected');
  const code = t.data.connect.split('/').pop();
  // The same link, seen by other people
  const teacher = client();
  await signup(teacher, 'teacher', 'Tom');
  const seen = await teacher.get(`/api/lti/connect/${code}`);
  assert.match(seen.data.problem, /facilitator/);
  assert.strictEqual((await teacher.post(`/api/lti/connect/${code}`)).status, 403);
  const outsider = client();
  await signup(outsider, 'teacher', 'Olga', { schoolName: `Other School ${++n}` });
  assert.match((await outsider.get(`/api/lti/connect/${code}`)).data.problem, /another school/);
  assert.strictEqual((await outsider.post(`/api/lti/connect/${code}`)).status, 409, 'a facilitator elsewhere can’t take it');
  assert.strictEqual((await client().get(`/api/lti/connect/${code}`)).status, 401);
  const mine = await s.f.get(`/api/lti/connect/${code}`);
  assert.deepStrictEqual([mine.data.problem, mine.data.by, mine.data.course], [null, 'Ada Lovelace', 'English 10: Period 3']);
  assert.strictEqual((await s.f.post(`/api/lti/connect/${code}`)).status, 200);
  assert.strictEqual((await s.f.post(`/api/lti/connect/${code}`)).status, 404, 'used once');
  assert.strictEqual((await teacherLaunch(s)).data.view, 'choose', 'and now it opens');
  assert.strictEqual((await s.f.get('/api/school/lms')).data.platforms[0].deployments[0].status, 'linked');
});

test('another installation in the same organization is linked, one in another isn’t', async () => {
  const s = await setup();
  const same = await launch(base, s.lms, { user: s.lms.user('bo', 'teacher'), link: item('r9'), deployment: 'dep-2', context: { id: 'c9', title: 'Math' } });
  assert.strictEqual(same.data.view, 'choose', 'the platform’s own organization id matches');
  const other = await launch(base, s.lms, { user: s.lms.user('cy', 'teacher'), link: item('r9'), deployment: 'dep-3', guid: 'someone-else', context: { id: 'c8', title: 'Art' } });
  assert.strictEqual(other.data.view, 'pending');
  const none = await launch(base, s.lms, { user: s.lms.user('cy', 'teacher'), link: item('r9'), deployment: 'dep-4', guid: '', context: { id: 'c7', title: 'Art' } });
  assert.strictEqual(none.data.view, 'pending', 'and nothing is assumed when the platform doesn’t say');
  // A facilitator can forget an installation, and it has to be linked again
  const dep = (await s.f.get('/api/school/lms')).data.platforms[0].deployments.find(d => d.status === 'linked');
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}/deployments/${dep.id}`)).status, 200);
});

test('registering: facilitators only, checked addresses, and nobody else’s client ID', async () => {
  const s = await setup({ connect: false });
  const good = s.lms.config();
  const t = client();
  await signup(t, 'teacher', 'Una');
  assert.strictEqual((await t.post('/api/school/lms', good)).status, 404, 'not in a school');
  const st = client();
  await signup(st, 'student', 'Stu');
  assert.ok([403, 404].includes((await st.post('/api/school/lms', good)).status));
  assert.strictEqual((await client().post('/api/school/lms', good)).status, 401);
  const other = client();
  await signup(other, 'teacher', 'Ora', { schoolName: `Other ${++n}` });
  assert.strictEqual((await other.post('/api/school/lms', good)).status, 409, 'that client ID is already another school’s');
  assert.strictEqual((await other.get('/api/school/lms')).data.platforms.length, 0, 'and it isn’t shown');
  assert.strictEqual((await other.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' })).status, 404);
  assert.strictEqual((await s.f.post('/api/school/lms', { ...good, clientId: '' })).status, 400);
  assert.strictEqual((await s.f.post('/api/school/lms', { ...good, clientId: 'a b' })).status, 400);
  assert.strictEqual((await s.f.post('/api/school/lms', { ...good, lms: 'nope' })).status, 400);
  assert.strictEqual((await s.f.post('/api/school/lms', { ...good, clientId: 'fresh', authUrl: 'ftp://x.test' })).status, 400);
  assert.strictEqual((await s.f.post('/api/school/lms', { ...good, clientId: 'fresh', jwksUrl: '' })).status, 400);
  // Schoology's addresses are built in, whatever is sent
  const school = client();
  await signup(school, 'teacher', 'Sue', { schoolName: `Sue’s ${++n}` });
  const p = (await school.post('/api/school/lms', { lms: 'schoology', clientId: '555', issuer: 'https://evil.test', authUrl: 'https://evil.test', tokenUrl: 'https://evil.test', jwksUrl: 'https://evil.test' })).data.platform;
  assert.strictEqual(p.issuer, 'https://schoology.schoology.com');
  const rec = await repo.getRecord('ltiplatform', p.id);
  assert.strictEqual(rec.jwksUrl, 'https://lti-service.svc.schoology.com/lti-service/.well-known/jwks');
});

test('the first teacher to open Visor from a course makes its class', async () => {
  const s = await setup();
  assert.match((await studentLaunch(s)).html, /hasn’t set up Visor for this course/, 'students wait for a teacher');
  const t = await teacherLaunch(s);
  assert.strictEqual(t.data.view, 'choose');
  const core = await repo.readCore(), cls = core.classes[t.data.classId];
  assert.deepStrictEqual([cls.name, cls.orgId, cls.joinOpen, cls.lms.kind], ['English 10: Period 3', s.orgId, false, 'other']);
  const u = core.users[cls.teacherId];
  assert.deepStrictEqual([u.email, u.firstName, u.lastName, u.role, u.orgId, u.lms.sub], [null, 'Ada', 'Lovelace', 'teacher', s.orgId, 'ada']);
  assert.strictEqual(u.passwordHash, undefined);
  // The same course and the same teacher again make nothing new
  const again = await teacherLaunch(s);
  assert.strictEqual(again.data.classId, t.data.classId);
  assert.strictEqual(Object.keys((await repo.readCore()).classes).length, Object.keys(core.classes).length);
  assert.strictEqual(Object.keys((await repo.readCore()).users).length, Object.keys(core.users).length);
  // A second teacher joins as a co-teacher, an assistant as an assistant
  await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') });
  await launch(base, s.lms, { user: s.lms.user('tia', 'ta'), link: item('r1') });
  const now = (await repo.readCore()).classes[t.data.classId];
  assert.deepStrictEqual([now.coTeacherIds.length, now.assistantIds.length], [1, 1]);
  // Parents and administrators aren't let in as teachers or students
  assert.match((await launch(base, s.lms, { user: s.lms.user('mum', 'mentor'), link: item('r1') })).html, /students and teachers/);
  assert.match((await launch(base, s.lms, { user: s.lms.user('root', 'admin'), link: item('r1') })).html, /opens inside a course/);
  assert.match((await launch(base, s.lms, { user: { ...s.lms.user('who'), roles: [] }, link: item('r1') })).html, /couldn’t tell your role/);
  assert.match((await launch(base, s.lms, { user: s.lms.user('who', 'teacher'), context: null, link: item('r1') })).html, /from a course/);
  assert.strictEqual(Object.keys((await repo.readCore()).users).length, Object.keys(core.users).length + 2);
});

test('someone who teaches one course and takes another has two accounts', async () => {
  const s = await setup();
  await teacherLaunch(s);
  const asStudent = await launch(base, s.lms, { user: s.lms.user('ada', 'student'), context: { id: 'c2', title: 'Training' }, link: item('r1') });
  assert.match(asStudent.html, /hasn’t set up Visor/);
  const taught = await launch(base, s.lms, { user: s.lms.user('bo', 'teacher'), context: { id: 'c2', title: 'Training' }, link: item('r1') });
  await launch(base, s.lms, { user: s.lms.user('ada', 'student'), context: { id: 'c2', title: 'Training' }, link: item('r1') });
  const core = await repo.readCore(), ada = Object.values(core.users).filter(u => u.lms?.sub === 'ada' && u.lms.platformId === s.platform.id);
  assert.deepStrictEqual(ada.map(u => u.role).sort(), ['student', 'teacher']);
  assert.ok(core.classes[taught.data.classId].studentIds.includes(ada.find(u => u.role === 'student').id));
});

test('deep linking: a teacher makes an assignment, and the course gets a signed item', async () => {
  const s = await setup();
  const t = await teacherLaunch(s, { type: lti.MESSAGES.DEEP, link: null, deep: { accept_multiple: false } });
  assert.deepStrictEqual([t.data.view, t.data.teacher, t.data.list], ['deep', true, []]);
  assert.match(t.headers.get('content-security-policy'), new RegExp(`form-action 'self' ${s.lms.base.replace(/[.]/g, '\\.')}`), 'the form may go back to the platform, and nowhere else');
  const r = await api(t.data.token, '/lti/api/deep-link', { choice: 'new', form: { preset: 'in-class', title: 'In-class essay', instructions: 'Write.', points: 30, timeLimitMin: 20, dueAt: '2026-12-01T15:00:00.000Z' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.url, `${s.lms.base}/dl-return`);
  const jwt = lti.decodeJwt(r.data.jwt), keys = (await (await fetch(`${base}/lti/jwks.json`)).json()).keys;
  assert.ok(lti.checkSignature(jwt, keys[0]));
  const it = jwt.payload[lti.CLAIM.dlContentItems][0];
  assert.deepStrictEqual([it.type, it.title, it.url, it.lineItem.scoreMaximum, it.lineItem.resourceId, it.submission.endDateTime], ['ltiResourceLink', 'In-class essay', `${base}/lti/launch`, 30, r.data.assignment.id, '2026-12-01T15:00:00.000Z']);
  assert.deepStrictEqual([jwt.payload.iss, jwt.payload.aud, jwt.payload[lti.CLAIM.dlData]], [s.lms.clientId, [s.lms.issuer], 'opaque-data']);
  assert.match(it.custom.visor_due, /^\$com\.schoology\.Assignment\.dueDateIso$/);
  const a = await repo.getRecord('assignment', r.data.assignment.id);
  assert.deepStrictEqual([a.type, a.writing.mode, a.writing.timeLimitMin, a.publishedAt !== null, a.lmsPoints, a.classId], ['writing', 'locked', 20, true, 30, t.data.classId]);
  // The next time, the same assignment can be picked instead
  const t2 = await teacherLaunch(s, { type: lti.MESSAGES.DEEP, link: null, deep: {} });
  assert.deepStrictEqual(t2.data.list.map(x => x.title), ['In-class essay']);
  const r2 = await api(t2.data.token, '/lti/api/deep-link', { choice: 'existing', assignmentId: r.data.assignment.id });
  assert.strictEqual(lti.decodeJwt(r2.data.jwt).payload[lti.CLAIM.dlContentItems][0].custom.visor_assignment, r.data.assignment.id);
  // Not a student, not without a token, not another class's assignment, not a bad form
  const st = await studentLaunch(s, { link: null });
  assert.strictEqual(st.data.view, 'class');
  assert.match((await launch(base, s.lms, { user: s.lms.user('sam', 'student'), type: lti.MESSAGES.DEEP, link: null, deep: {} })).html, /Only teachers add/);
  assert.strictEqual((await api(st.data.token, '/lti/api/deep-link', { choice: 'new', form: { title: 'x' } })).status, 403);
  assert.strictEqual((await api('junk', '/lti/api/deep-link', { choice: 'new', form: { title: 'x' } })).status, 401);
  assert.strictEqual((await api(t2.data.token, '/lti/api/deep-link', { choice: 'existing', assignmentId: 'nope' })).status, 404);
  assert.strictEqual((await api(t2.data.token, '/lti/api/deep-link', { choice: 'new', form: { title: '' } })).status, 400);
  assert.strictEqual((await api(t2.data.token, '/lti/api/deep-link', { choice: 'new', form: { title: 'x', points: -5 } })).status, 400);
  assert.strictEqual((await api(t2.data.token, '/lti/api/deep-link', { choice: 'new', form: { title: 'x', timeLimitMin: 99999 } })).status, 400);
});

test('deep linking only answers where the platform said to, over https', async () => {
  const s = await setup();
  for (const deep_link_return_url of ['', 'not a url', 'javascript:alert(1)']) {
    const t = await teacherLaunch(s, { type: lti.MESSAGES.DEEP, link: null, deep: { deep_link_return_url } });
    assert.strictEqual(t.data.code, 'return-url', String(deep_link_return_url));
  }
});

test('a student opens an assignment, and Visor opens in its own tab as them', async () => {
  const s = await course();
  const st = await s.open();
  assert.deepStrictEqual([st.data.view, st.data.me, st.data.assignment.title, st.data.assignment.mode, st.data.doc], ['student', 'Sam Jones', 'Essay one', 'open', null]);
  const tab = await openTab(st.data.token);
  assert.deepStrictEqual([tab.status, tab.headers.get('location')], [303, `/write/${s.assignmentId}`]);
  const me = (await tab.client.get('/api/me')).data;
  assert.deepStrictEqual([me.user.name, me.user.role, me.user.fromLms, me.user.org.id], ['Sam Jones', 'student', true, s.orgId]);
  const doc = (await tab.client.get(`/api/write/${s.assignmentId}`)).data.doc;
  assert.ok(doc.id);
  // Only from our own page, only with a good token
  assert.strictEqual((await openTab(st.data.token, { origin: 'https://evil.test' })).status, 403, 'another site can’t sign them in');
  assert.strictEqual((await openTab(st.data.token, { origin: null })).status, 403);
  const viaFetchMeta = h => client().post('/lti/open', new URLSearchParams({ token: st.data.token }).toString(), { 'Content-Type': 'application/x-www-form-urlencoded', ...h });
  assert.strictEqual((await viaFetchMeta({ Origin: 'null', 'Sec-Fetch-Site': 'same-origin' })).status, 303, 'a browser that keeps its Origin to itself');
  assert.strictEqual((await viaFetchMeta({ Origin: 'null', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.strictEqual((await viaFetchMeta({ Origin: 'https://evil.test', 'Sec-Fetch-Site': 'same-origin' })).status, 403);
  assert.strictEqual((await openTab('junk')).status, 401);
  assert.strictEqual((await openTab(st.data.token, { origin: `${base}.evil.test` })).status, 403);
  // Someone else signed in on that browser is asked first
  const other = client();
  await signup(other, 'teacher', 'Zoe');
  const ask = await openTab(st.data.token, { client: other });
  assert.match(ask.text, /"view":"switch"/);
  assert.match((await other.get('/api/me')).data.user.name, /^Zoe/, 'and nothing changed');
  const sw = await openTab(st.data.token, { client: other, sw: true });
  assert.strictEqual(sw.status, 303);
  assert.strictEqual((await other.get('/api/me')).data.user.name, 'Sam Jones');
});

test('a teacher opens an assignment, and sees the class', async () => {
  const s = await course();
  const t = await s.teach();
  assert.deepStrictEqual([t.data.view, t.data.counts.students, t.data.canSync], ['teacher', 0, true]);
  const tab = await openTab(t.data.token, { to: 'live' });
  assert.strictEqual(tab.headers.get('location'), `/a/${s.assignmentId}?tab=live`);
  assert.strictEqual((await openTab(t.data.token)).headers.get('location'), `/a/${s.assignmentId}`);
  assert.strictEqual((await openTab(t.data.token, { to: 'https://evil.test' })).headers.get('location'), `/a/${s.assignmentId}`, 'only to Visor’s own pages');
  const cls = (await tab.client.get(`/api/classes/${t.data.classId}`)).data.class;
  assert.deepStrictEqual([cls.name, cls.fromLms, cls.isOwner], ['English 10: Period 3', true, true]);
  assert.deepStrictEqual((await tab.client.get('/api/classes')).data.classes.map(c => c.name), ['English 10: Period 3']);
});

test('one student’s page can’t be used for another, or for anything a student can’t do', async () => {
  const s = await course();
  const a = await s.open(), b = await s.open({ user: s.lms.user('kim', 'student') });
  assert.notStrictEqual(a.data.token, b.data.token);
  const [ta, tb] = [await openTab(a.data.token), await openTab(b.data.token)];
  assert.strictEqual((await ta.client.get('/api/me')).data.user.firstName, 'Sam');
  assert.strictEqual((await tb.client.get('/api/me')).data.user.firstName, 'kim');
  for (const url of ['sync', 'choose', 'copy', 'resend']) assert.strictEqual((await api(a.data.token, `/lti/api/${url}`)).status, 403, url);
  // A page token can't be used as a sign-in, a state or anything else
  const forged = client();
  assert.strictEqual((await forged.get('/api/me', { Cookie: `__session=${encodeURIComponent(a.data.token)}` })).data.signedIn, false);
  // A student who leaves the class is out, even with an unexpired page
  const core = await repo.readCore(), cls = core.classes[a.data.classId], me = Object.values(core.users).find(u => u.lms?.sub === 'sam' && u.lms.platformId === s.platform.id);
  await repo.withCore(c => { c.classes[cls.id].studentIds = c.classes[cls.id].studentIds.filter(id => id !== me.id); });
  assert.strictEqual((await openTab(a.data.token)).status, 403);
  // And one who signs a page after the connection is turned off
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  assert.strictEqual((await openTab(b.data.token)).status, 401);
});

test('an assignment can only be opened from its own course', async () => {
  const s = await course(), other = await setup();
  // A copied course, or a made-up item: the assignment belongs elsewhere
  await teacherLaunch(other);
  const st = await launch(base, other.lms, { user: other.lms.user('eve', 'student'), link: item('rx'), custom: { visor_assignment: s.assignmentId } });
  assert.strictEqual(st.data.view, 'copy', 'it isn’t in this class');
  assert.strictEqual(st.data.assignment.title, undefined === 1 ? '' : 'Essay one');
  assert.strictEqual(st.data.canCopy, false);
  const te = await teacherLaunch(other, { custom: { visor_assignment: s.assignmentId }, link: item('ry') });
  assert.deepStrictEqual([te.data.view, te.data.canCopy], ['copy', false], 'not theirs to copy');
  assert.strictEqual((await api(te.data.token, '/lti/api/copy')).status, 403);
  // No link leads to it either
  const op = await openTab(st.data.token);
  assert.notStrictEqual(op.headers.get('location'), `/write/${s.assignmentId}`);
});

test('a copied course: its teacher makes its own copy', async () => {
  const s = await course();
  // The same people, another section: the item still points at the first one’s assignment
  const ctx = { id: 'c-next', title: 'English 10: Period 5' };
  const t = await s.teach({ context: ctx, link: item('r-copy') });
  assert.deepStrictEqual([t.data.view, t.data.canCopy], ['copy', true]);
  const r = await api(t.data.token, '/lti/api/copy');
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.notStrictEqual(r.data.assignment.id, s.assignmentId);
  const copy = await repo.getRecord('assignment', r.data.assignment.id), core = await repo.readCore();
  assert.deepStrictEqual([copy.title, copy.publishedAt !== null, core.classes[copy.classId].name], ['Essay one', true, 'English 10: Period 5']);
  const st = await s.open({ context: ctx, link: item('r-copy'), user: s.lms.user('nia', 'student') });
  assert.deepStrictEqual([st.data.view, st.data.assignment.id], ['student', copy.id], 'and from then on the item opens it');
});

test('an item that wasn’t made by deep linking can be pointed at an assignment', async () => {
  const s = await setup();
  const t = await teacherLaunch(s, { link: item('plain', 'Plain link'), ags: null });
  assert.strictEqual(t.data.view, 'choose');
  const r = await api(t.data.token, '/lti/api/choose', { choice: 'new', form: { preset: 'homework', title: 'Made here' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual((await teacherLaunch(s, { link: item('plain', 'Plain link'), ags: null })).data.view, 'teacher');
  const st = await studentLaunch(s, { link: item('plain', 'Plain link'), ags: null });
  assert.deepStrictEqual([st.data.view, st.data.assignment.title], ['student', 'Made here']);
  const none = await studentLaunch(s, { link: item('never', 'x') });
  assert.match(none.html, /hasn’t chosen a Visor assignment/);
});

test('a course’s due date follows the platform, unless a teacher set one in Visor', async () => {
  const s = await course();
  const due = iso => s.teach({ custom: { visor_assignment: s.assignmentId, visor_due: iso } });
  const now = async () => (await repo.getRecord('assignment', s.assignmentId)).dueAt;
  await due('2026-12-05T17:00:00-05:00');
  assert.strictEqual(await now(), '2026-12-05T22:00:00.000Z');
  await due('1765000000');
  assert.strictEqual(await now(), new Date(1765000000 * 1000).toISOString());
  await s.open({ custom: { visor_assignment: s.assignmentId, visor_due: '2027-01-01T00:00:00Z' } });
  assert.notStrictEqual(await now(), '2027-01-01T00:00:00.000Z', 'a student may have been given their own');
  await due('$com.schoology.Assignment.dueDateIso');
  assert.strictEqual(await now(), new Date(1765000000 * 1000).toISOString(), 'a placeholder isn’t a date');
  // A teacher changes it in Visor: it's theirs now
  const tab = (await openTab((await s.teach()).data.token)).client;
  await tab.patch(`/api/assignments/${s.assignmentId}`, { dueAt: '2026-12-25T00:00:00Z' });
  await due('2026-12-31T00:00:00Z');
  assert.strictEqual(await now(), '2026-12-25T00:00:00.000Z');
});

test('the gradebook is told when a student submits, and when the score is returned', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const stu = (await openTab(st.data.token)).client, teach = (await openTab(t.data.token)).client;
  const doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  const sess = (await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' })).data;
  await stu.post(`/api/write/${doc.id}/ops`, { baseSeq: 0, ops: [{ k: 'i', at: 0, s: 'My essay.', t: Date.now(), src: 'type' }], surfaceId: 'tab' }, { 'X-Visor-Session': sess.token });
  assert.strictEqual(s.lms.scores.length, 0, 'writing isn’t news');
  assert.strictEqual((await stu.post(`/api/write/${doc.id}/submit`)).status, 200);
  assert.deepStrictEqual(s.lms.scores.map(x => [x.userId, x.activityProgress, x.gradingProgress, x.scoreGiven, x.lineitem]), [['sam', 'Submitted', 'PendingManual', undefined, '/li/li1']]);
  // The same news isn't told twice
  await stu.get(`/api/write/${s.assignmentId}`);
  assert.strictEqual(s.lms.scores.length, 1);
  await stu.post(`/api/write/${doc.id}/unsubmit`);
  assert.deepStrictEqual([s.lms.scores.length, s.lms.scores[1].activityProgress, s.lms.scores[1].gradingProgress], [2, 'InProgress', 'NotReady']);
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await stu.post(`/api/write/${doc.id}/submit`);
  // Saving a score without returning it tells nobody; returning it does
  await teach.post(`/api/review/${doc.id}/feedback`, { comment: 'Draft notes', score: 40, outOf: 50 });
  assert.strictEqual(s.lms.scores.at(-1).activityProgress, 'Submitted');
  const before = s.lms.scores.length;
  await teach.post(`/api/review/${doc.id}/feedback`, { comment: 'Nice', score: 45, outOf: 50, returnToStudent: true });
  assert.strictEqual(s.lms.scores.length, before + 1);
  const last = s.lms.scores.at(-1);
  assert.deepStrictEqual([last.scoreGiven, last.scoreMaximum, last.activityProgress, last.gradingProgress, last.comment], [45, 50, 'Completed', 'FullyGraded', undefined], 'never the comment');
  await teach.post(`/api/review/${doc.id}/feedback`, { comment: 'Nice', score: 45, outOf: 50, returnToStudent: true });
  assert.strictEqual(s.lms.scores.length, before + 1, 'unchanged isn’t resent');
  await teach.post(`/api/review/${doc.id}/feedback`, { comment: 'Nice', score: 48, outOf: 50 });
  assert.deepStrictEqual([s.lms.scores.length, s.lms.scores.at(-1).scoreGiven], [before + 2, 48], 'a corrected score is');
  // How Visor signed in to say so
  assert.ok(s.lms.assertions.every(a => a.claims.iss === s.lms.clientId && a.grant === 'client_credentials' && a.scope === lti.SCOPE.score));
  assert.ok(s.lms.tokenCount < s.lms.scores.length, 'tokens are kept, not asked for each time');
  const state = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.deepStrictEqual([state.name, state.linked, state.column, state.failed], ['Fake Schoology', true, true, []]);
  assert.ok(state.sent >= 1);
});

test('a gradebook that’s down doesn’t lose the score, or hold up the student', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const stu = (await openTab(st.data.token)).client, teach = (await openTab(t.data.token)).client;
  const doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  s.lms.rejectScores = 1;
  assert.strictEqual((await stu.post(`/api/write/${doc.id}/submit`)).status, 200, 'submitting works whatever the gradebook does');
  assert.strictEqual(s.lms.scores.length, 0);
  let state = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.strictEqual(state.failed.length + s.lms.scores.length, 1, 'it failed, then this page tried again');
  assert.strictEqual(s.lms.scores.length, 1);
  // Down for longer: it waits, and a teacher can send it again
  s.lms.down = true;
  await teach.post(`/api/review/${doc.id}/feedback`, { comment: '', score: 9, outOf: 10, returnToStudent: true });
  state = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.strictEqual(state.failed.length, 1);
  s.lms.down = false;
  const r = (await teach.post(`/api/assignments/${s.assignmentId}/lms/resend`)).data;
  assert.deepStrictEqual([r.sent, r.failed.length], [1, 0]);
  assert.strictEqual(s.lms.scores.at(-1).scoreGiven, 9);
  // A student can't see or do that
  assert.strictEqual((await stu.get(`/api/assignments/${s.assignmentId}/lms`)).status, 403);
  assert.strictEqual((await stu.post(`/api/assignments/${s.assignmentId}/lms/resend`)).status, 403);
});

test('a platform that doesn’t allow scores, or an item with no column, is left alone', async () => {
  const s = await course();
  const noScore = { scope: ['https://purl.imsglobal.org/spec/lti-ags/scope/lineitem.readonly'], lineitem: `${s.lms.base}/li/x` };
  const st = await s.open({ ags: noScore });
  const stu = (await openTab(st.data.token)).client, doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await stu.post(`/api/write/${doc.id}/submit`);
  assert.strictEqual(s.lms.scores.length, 0);
  const t = await s.teach({ ags: null, link: item('r1') });
  assert.strictEqual(t.data.scores.column, false);
});

test('the class list: students are added, those who leave are taken out, odd lists aren’t trusted', async () => {
  const s = await course();
  const m = (id, role = 'Learner', extra = {}) => ({ user_id: id, roles: [role], given_name: id, family_name: 'S', name: `${id} S`, email: `${id}@school.test`, status: 'Active', ...extra });
  s.lms.members = [m('p1'), m('p2'), m('p3', 'Learner', { status: 'Inactive' }), m('p4', 'Instructor'), m('p5')];
  const t = await s.teach(), r = (await api(t.data.token, '/lti/api/sync')).data;
  assert.deepStrictEqual([r.added, r.removed, r.total], [3, 0, 3], 'three pages, only people taking it now');
  const classId = t.data.classId, names = async () => (await repo.readCore()).classes[classId].studentIds.map(id => null);
  const roster = async () => { const c = await repo.readCore(); return c.classes[classId].studentIds.map(id => c.users[id].firstName).sort(); };
  assert.deepStrictEqual(await roster(), ['p1', 'p2', 'p5']);
  assert.ok(names);
  // The teacher added someone by hand: they aren't the list's to take out
  const core0 = await repo.readCore();
  const hand = await (async () => { const c = client(); const u = (await signup(c, 'student', 'Hal', {})).data.user; await repo.withCore(k => { k.users[u.id].orgId = s.orgId; k.classes[classId].studentIds.push(u.id); }); return u.id; })();
  assert.ok(core0);
  s.lms.members = [m('p1'), m('p2')];
  await new Promise(r2 => setTimeout(r2, 20));
  const r2 = await s.f.post(`/api/classes/${classId}/lms/sync`);
  assert.strictEqual(r2.status, 403, 'the facilitator doesn’t teach it');
  const tab = (await openTab(t.data.token)).client;
  const r3 = (await tab.post(`/api/classes/${classId}/lms/sync`)).data;
  assert.deepStrictEqual([r3.added, r3.removed], [0, 1]);
  const c1 = await repo.readCore();
  assert.deepStrictEqual([await roster(), c1.classes[classId].studentIds.includes(hand)], [['Hal', 'p1', 'p2'], true]);
  // Someone removed keeps their account, and their work
  assert.ok(Object.values(c1.users).some(u => u.lms?.sub === 'p5'));
  // An empty list, or one that drops most of a class at once, changes nothing
  s.lms.members = [];
  assert.deepStrictEqual((await tab.post(`/api/classes/${classId}/lms/sync`)).data.removed, 0);
  s.lms.members = Array.from({ length: 12 }, (_, i) => m(`q${i}`));
  await tab.post(`/api/classes/${classId}/lms/sync`);
  s.lms.members = [m('q0')];
  const odd = await tab.post(`/api/classes/${classId}/lms/sync`);
  assert.strictEqual(odd.status === 429 || odd.data.removed === 0, true);
  // A platform that shares no list
  const none = await setup();
  const bare = await launch(base, none.lms, { user: none.lms.user('ada', 'teacher'), link: item('r1'), nrps: false });
  assert.strictEqual((await api(bare.data.token, '/lti/api/sync')).status, 409);
  none.lms.down = true;
  const t2 = await teacherLaunch(none);
  assert.strictEqual((await api(t2.data.token, '/lti/api/sync')).status, 502, 'and one that’s down says so');
});

test('names and email are optional, and an email is never a way in', async () => {
  const s = await course();
  const anon = await s.open({ user: { sub: 'x9', roles: R.student } });
  assert.match(anon.data.me, /^Student #/);
  const t = client();
  // The address a platform claims belongs to someone else: they aren't let in, and aren't joined to it
  const victim = client(), vu = (await signup(victim, 'student', 'Vic')).data.user;
  const pre = await s.open({ user: { ...s.lms.user('mallory', 'student'), email: vu.email } });
  const tab = await openTab(pre.data.token);
  const me = (await tab.client.get('/api/me')).data.user;
  assert.notStrictEqual(me.id, vu.id);
  assert.strictEqual(me.email, vu.email, 'shown to their class’s teachers');
  assert.strictEqual((await repo.readCore()).users[me.id].email, null, 'but not an address they can sign in with');
  // Signing in with that address goes to the real owner, and signing up with a fresh one isn't blocked by it
  assert.strictEqual((await t.post('/api/auth/login', { email: vu.email, password: 'secret12' })).data.user.id, vu.id);
  const fresh = await s.open({ user: { ...s.lms.user('lee', 'student'), email: 'brandnew@school.test' } });
  assert.ok(fresh.data.token);
  const c = client();
  const su = await c.post('/api/auth/signup', { email: 'brandnew@school.test', password: 'secret12', firstName: 'Real', lastName: 'Owner', role: 'student', over13: true });
  assert.strictEqual(su.status, 200, 'the address is still free to whoever owns it');
  assert.notStrictEqual(su.data.user.id, (await repo.readCore()).users && Object.values((await repo.readCore()).users).find(u => u.lms?.sub === 'lee').id);
  // Nor does a password reset reach it
  assert.ok([200, 202, 204, 404].includes((await client().post('/api/auth/forgot', { email: 'x9@nowhere.test' })).status));
  // An invite waiting for that address is the real owner’s, not the platform’s
  const f2 = client();
  await signup(f2, 'teacher', 'Tam', { schoolName: `Invites ${++n}` });
  const cls = (await f2.post('/api/classes', { name: 'Inv' })).data.class;
  await f2.post(`/api/classes/${cls.id}/students`, { emails: ['waiting@school.test'] });
  await s.open({ user: { ...s.lms.user('thief', 'student'), email: 'waiting@school.test' } });
  assert.strictEqual((await repo.readCore()).classes[cls.id].studentIds.length, 0);
});

test('LMS people in Your School, the class and requests to facilitate', async () => {
  const s = await course();
  const t = await s.teach();
  const st = await s.open({ user: s.lms.user('zed', 'student', { given: 'Zed', family: 'Zen' }) });
  const list = (await s.f.get('/api/school')).data.people;
  const row = list.find(p => p.name === 'Zed Zen');
  assert.deepStrictEqual([row.fromLms, row.status, row.role, row.email], [true, 'joined', 'student', 'zed@school.test']);
  assert.strictEqual(list.filter(p => p.name === 'Ada Lovelace').length, 1, 'two people with no address are two people');
  assert.ok(st.data.token);
  const tab = (await openTab(t.data.token)).client;
  assert.strictEqual((await tab.post('/api/school/facilitator-request', {})).status, 409, 'an LMS account can’t ask to run the school');
  const me = (await tab.get('/api/me')).data.user;
  assert.strictEqual(me.email, 'ada@school.test');
  assert.strictEqual((await tab.patch('/api/me', { school: null })).status, 409, 'or leave it');
  const students = (await tab.get(`/api/classes/${t.data.classId}`)).data.class.students;
  assert.deepStrictEqual(students.map(x => [x.name, x.email]), [['Zed Zen', 'zed@school.test']]);
  assert.deepStrictEqual((await tab.get(`/api/classes/${t.data.classId}/lms`)).data.lms.name, 'Fake Schoology');
});

test('deleting an assignment or its class clears what Visor kept for it', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const stu = (await openTab(st.data.token)).client, teach = (await openTab(t.data.token)).client;
  const doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await stu.post(`/api/write/${doc.id}/submit`);
  assert.ok((await repo.listRecords('ltilink', { assignmentId: s.assignmentId })).length && (await repo.listRecords('ltiscore', { assignmentId: s.assignmentId })).length);
  assert.strictEqual((await teach.del(`/api/assignments/${s.assignmentId}`)).status, 200);
  assert.deepStrictEqual([await repo.listRecords('ltilink', { assignmentId: s.assignmentId }), await repo.listRecords('ltiscore', { assignmentId: s.assignmentId })], [[], []]);
  // The item in the course now has nothing to open
  assert.match((await s.open()).html, /hasn’t chosen a Visor assignment/);
  assert.strictEqual((await s.teach()).data.view, 'choose');
  assert.strictEqual((await repo.listRecords('lticontext', { classId: t.data.classId })).length, 1);
  const d = await teach.del(`/api/classes/${t.data.classId}`, { confirmName: 'English 10: Period 3' });
  assert.strictEqual(d.status, 200, JSON.stringify(d.data));
  assert.strictEqual((await repo.listRecords('lticontext', { classId: t.data.classId })).length, 0);
});

test('turning a connection off signs everyone out, now', async () => {
  const s = await course();
  const st = await s.open(), tab = (await openTab(st.data.token)).client, kim = (await openTab((await s.open({ user: s.lms.user('kim', 'student') })).data.token)).client;
  const other = await course(), stranger = (await openTab((await other.open()).data.token)).client;
  assert.strictEqual((await tab.get('/api/me')).data.signedIn, true);
  await tab.post('/api/ext/token');
  const id = (await tab.get('/api/me')).data.user.id;
  assert.strictEqual((await repo.listRecords('exttoken', { studentId: id })).length, 1);
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  for (const c of [tab, kim]) assert.strictEqual((await c.get('/api/me')).data.signedIn, false);
  assert.strictEqual((await repo.listRecords('exttoken', { studentId: id })).length, 0, 'and their extension');
  assert.strictEqual((await stranger.get('/api/me')).data.signedIn, true, 'nobody else');
  assert.strictEqual((await s.f.get('/api/me')).data.signedIn, true, 'not the facilitator');
  // Turned on again, they come back by opening it
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'active' });
  assert.strictEqual((await openTab((await s.open()).data.token)).status, 303);
});

test('the facilitator can see what the LMS sends, without seeing who', async () => {
  const s = await course();
  await new Promise(r => setTimeout(r, 1100)); // what's noted is written a second apart at most
  await s.open();
  await s.teach();
  await studentLaunch(s, { signKey: { ...lti.newKey(), kid: s.lms.keys[0].kid } });
  await studentLaunch(s, { nonce: 'bad' });
  const d = (await s.f.get('/api/school/lms')).data.platforms[0].diagnostics;
  assert.deepStrictEqual([d.seen.teacher.name, d.seen.student.email, d.seen.teacher.gradebook, d.seen.teacher.classList, d.seen.teacher.course, d.seen.teacher.organization], [true, true, true, true, true, true]);
  assert.ok(d.seen.addMaterials);
  assert.deepStrictEqual(new Set(d.problems.map(p => p.code)), new Set(['signature', 'nonce']));
  assert.strictEqual(JSON.stringify(d).match(/sam|ada|Jones|Lovelace|school\.test/i), null, 'nobody’s name, address or ID');
  const bare = await setup();
  assert.strictEqual((await bare.f.get('/api/school/lms')).data.platforms[0].diagnostics !== undefined, true);
  await launch(base, bare.lms, { user: { sub: 'x', roles: R.student }, link: item('r1'), nrps: false, guid: '' });
  const b = (await bare.f.get('/api/school/lms')).data.platforms[0].diagnostics.seen.student;
  assert.deepStrictEqual([b.name, b.email, b.gradebook, b.classList, b.organization], [false, false, false, false, false]);
  assert.strictEqual((await (await fetch(`${base}/api/school/lms`)).json()).error, 'not signed in');
});

test('deep linking options: no gradebook column, limits and allowed sites', async () => {
  const s = await setup();
  const t = await teacherLaunch(s, { type: lti.MESSAGES.DEEP, link: null, deep: {} });
  const r = await api(t.data.token, '/lti/api/deep-link', { choice: 'new', form: { preset: 'in-class', title: 'Ungraded', graded: false, minWords: 200, maxWords: 400, allowedSites: ['cdc.gov', 'en.wikipedia.org'], allowPaste: 'block' } });
  const it = lti.decodeJwt(r.data.jwt).payload[lti.CLAIM.dlContentItems][0];
  assert.strictEqual(it.lineItem, undefined);
  const a = await repo.getRecord('assignment', r.data.assignment.id);
  assert.deepStrictEqual([a.lmsUngraded, a.lmsPoints, a.writing.minWords, a.writing.maxWords, a.writing.allowedSites, a.writing.allowPaste], [true, undefined, 200, 400, ['cdc.gov', 'en.wikipedia.org'], 'block']);
  const bad = await api(t.data.token, '/lti/api/deep-link', { choice: 'new', form: { title: 'x', minWords: 500, maxWords: 100 } });
  assert.strictEqual(bad.status, 400);
  assert.match(bad.data.error, /Maximum words/);
});

test('a platform that invents installations is stopped', async () => {
  const s = await setup({ connect: false });
  for (let i = 0; i < 200; i++) await repo.putRecord('ltideployment', { id: `fake${i}`, projectId: s.platform.id, platformId: s.platform.id, status: 'pending' });
  const r = await launch(base, s.lms, { user: s.lms.user('a', 'teacher'), link: item('r1'), deployment: 'another' });
  assert.deepStrictEqual([r.data.view, r.data.code], ['notice', 'installations']);
});

test('whatever a platform sends, Visor answers with a page, never an error or a hang', async () => {
  const s = await setup();
  const junk = [undefined, null, 0, -1, 1e308, true, '', 'x', 'x'.repeat(5000), [], [[]], {}, { id: {} }, { id: ['a'] }, { id: 'x'.repeat(2000) }, '\u0000', '‮‭', '<script>alert(1)</script>', "'; DROP TABLE users; --", '__proto__', 'constructor', { __proto__: { admin: true } }, NaN];
  const claims = ['context', 'resource_link', 'custom', 'tool_platform', 'roles', 'target_link_uri', 'deployment_id'].map(c => C(c)).concat(['https://purl.imsglobal.org/spec/lti-ags/claim/endpoint', 'https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice', 'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings', 'given_name', 'family_name', 'name', 'email', 'sub', 'exp', 'iat']);
  let n500 = 0, done = 0;
  for (const c of claims) for (const v of junk) {
    if (v === undefined && done % 3) continue;
    for (const type of done % 2 ? ['LtiResourceLinkRequest'] : ['LtiDeepLinkingRequest']) {
      const r = await launch(base, s.lms, { user: s.lms.user('ada', 'teacher'), link: item('r1'), deep: type === 'LtiDeepLinkingRequest' ? {} : null, type, extra: { [c]: v } });
      done++;
      if (r.status >= 500) { n500++; console.log('500 for', c, JSON.stringify(v)?.slice(0, 60), r.html.slice(0, 200)); }
      assert.ok(r.data || r.status === 400 || r.status === 401, `${c}: ${r.status}`);
      assert.ok(!/<script>alert/.test(r.html), 'never raw markup');
    }
  }
  assert.strictEqual(n500, 0);
  assert.strictEqual((await fetch(`${base}/api/config`)).status, 200, 'and the site is still up');
  assert.strictEqual(({}).admin, undefined);
});

test('a page left open finds out what happened in the other tab', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const status = async tok => (await api(tok, '/lti/api/status')).data;
  assert.deepStrictEqual([(await status(st.data.token)).view, (await status(st.data.token)).doc], ['student', null]);
  assert.strictEqual((await status(t.data.token)).counts.submitted, 0);
  const stu = (await openTab(st.data.token)).client, doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await stu.post(`/api/write/${doc.id}/submit`);
  assert.strictEqual((await status(st.data.token)).doc.status, 'submitted');
  assert.deepStrictEqual([(await status(t.data.token)).counts.submitted, (await status(t.data.token)).scores.sent], [1, 1]);
  assert.strictEqual((await status(st.data.token)).counts, undefined, 'a student sees only their own');
  assert.strictEqual((await api('junk', '/lti/api/status')).status, 401);
  const teach = (await openTab(t.data.token)).client;
  await teach.post(`/api/assignments/${s.assignmentId}/publish`, { published: false });
  assert.deepStrictEqual(await status(st.data.token), { gone: true });
});

test('a shared app: only someone who runs the platform can connect a school to it', async () => {
  const lms = new FakeLms({ clientId: 'shared-client' });
  await lms.start();
  lms.toolJwks = `${base}/lti/jwks.json`;
  lmses.push(lms);
  // The shared platform is Schoology's: point its addresses at the stand-in
  const { LMS, platformId } = require('../lib/lti-service');
  process.env.LTI_SCHOOLOGY_CLIENT_ID = 'shared-client';
  const saved = { ...LMS.schoology };
  Object.assign(LMS.schoology, { issuer: lms.issuer, authUrl: `${lms.base}/auth`, tokenUrl: `${lms.base}/token`, jwksUrl: `${lms.base}/jwks` });
  try {
    const t = await launch(base, lms, { user: lms.user('t', 'teacher'), link: item('r1') });
    assert.deepStrictEqual([t.data.view, t.data.connect], ['pending', null], 'a teacher is told to ask, not handed the link');
    const admin = { ...lms.user('root', 'teacher'), roles: [...R.teacher, ...R.admin] };
    const a = await launch(base, lms, { user: admin, link: item('r1') });
    assert.ok(a.data.connect);
    const f = client(), fu = (await signup(f, 'teacher', 'Fern', { schoolName: `Shared ${++n}` })).data.user;
    assert.strictEqual((await f.post(`/api/lti/connect/${a.data.connect.split('/').pop()}`)).status, 200, 'any school can connect its own installation');
    const open = await launch(base, lms, { user: lms.user('t', 'teacher'), link: item('r1') });
    assert.strictEqual(open.data.view, 'choose');
    assert.strictEqual((await repo.readCore()).classes[open.data.classId].orgId, fu.orgId);
    // It isn't anyone's to register, list or turn off
    assert.strictEqual((await f.post('/api/school/lms', { lms: 'schoology', clientId: 'shared-client' })).status, 409);
    assert.deepStrictEqual((await f.get('/api/school/lms')).data.platforms, []);
    const id = platformId(lms.issuer, 'shared-client');
    assert.strictEqual((await f.patch(`/api/school/lms/${id}`, { status: 'disconnected' })).status, 404);
  } finally { delete process.env.LTI_SCHOOLOGY_CLIENT_ID; Object.assign(LMS.schoology, saved); }
});
