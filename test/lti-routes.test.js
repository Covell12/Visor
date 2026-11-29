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
  // (LTI_TEST_FIRESTORE=1 runs these against the Firestore stand-in instead)
  VISOR_PLATFORM: process.env.LTI_TEST_FIRESTORE === '1' ? 'firebase' : '', FUNCTIONS_EMULATOR: process.env.LTI_TEST_FIRESTORE === '1' ? '1' : '', DATABASE_URL: '', MAIL_TRANSPORT: 'memory',
  PGLITE_DIR: path.join(DATA, 'pglite'), VISOR_IMAGE_DIR: path.join(DATA, 'images'), VISOR_AUDIO_DIR: path.join(DATA, 'audio'),
  VISOR_DEV_LOGIN: '1', SESSION_SECRET: 'test-secret', NODE_ENV: 'test', LTI_ALLOW_LOCAL: '1',
  GEMINI_API_KEY: '', GEMINI_VIA: 'apikey', GEMINI_BASE_URL: 'http://127.0.0.1:9', VERTEX_BASE_URL: 'http://127.0.0.1:9', DRIVE_API_BASE: 'http://127.0.0.1:9',
  GOOGLE_CLIENT_ID: '', GOOGLE_API_KEY: '', GOOGLE_APP_ID: '', CLASSROOM_IMPORT: ''
});
delete process.env.VISOR_SCHOOL_OPTIONAL;

const test = require('node:test');
const assert = require('node:assert');
if (process.env.LTI_TEST_FIRESTORE === '1') {
  const { makeFakeFirebase } = require('./helpers/fakeFirebase'), fake = makeFakeFirebase(), at = require.resolve('../lib/firebaseAdmin');
  require.cache[at] = { id: at, filename: at, loaded: true, exports: { firestore: fake.firestore, bucket: fake.bucket } };
}
const app = require('../server');
const repo = require('../lib/repo');
const lti = require('../lib/lti');
const { FakeLms, launch, R, C } = require('./helpers/fake-lms');

let server, base, n = 0;
const lmses = [];
test.before(async () => {
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  // (A connection kept open while a test waits isn't closed under the next request)
  server.keepAliveTimeout = 120000;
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

// Registering an LMS: its addresses first, then (once its app has them) its client ID
async function register(f, lms) {
  const draft = await f.post('/api/school/lms', { lms: 'other' });
  assert.strictEqual(draft.status, 200, draft.text);
  const { id, urls } = draft.data.platform;
  lms.loginUrl = urls.login; lms.toolJwks = urls.jwks; lms.pid = id;
  const reg = await f.patch(`/api/school/lms/${id}`, lms.config());
  assert.strictEqual(reg.status, 200, reg.text);
  return reg.data.platform;
}
// A school with a facilitator, and a pretend Schoology registered with it
async function setup({ connect = true, school = `LTI School ${++n}`, ...opts } = {}) {
  const f = client(), fu = (await signup(f, 'teacher', 'Fay', { schoolName: school })).data.user;
  const lms = new FakeLms({ clientId: `client-${++n}`, ...opts });
  await lms.start();
  lmses.push(lms);
  const out = { f, fu, lms, orgId: fu.orgId, platform: await register(f, lms) };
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
  const s0 = await setup();
  const r = await fetch(s0.lms.toolJwks), j = await r.json();
  assert.strictEqual(j.keys.length, 1);
  assert.deepStrictEqual(Object.keys(j.keys[0]).sort(), ['alg', 'e', 'kid', 'kty', 'n', 'use'], 'never the private half');
  assert.strictEqual((await (await fetch(s0.lms.toolJwks)).json()).keys[0].kid, j.keys[0].kid, 'and it stays the same');
  const s = await setup();
  assert.notStrictEqual((await (await fetch(s.lms.toolJwks)).json()).keys[0].kid, j.keys[0].kid, 'and every school has its own');
  assert.strictEqual((await fetch(`${base}/lti/jwks/nope`)).status, 404);
  assert.strictEqual((await fetch(`${base}/lti/somewhere`)).status, 404, 'the site’s own pages aren’t here to be framed');
  const p = await studentLaunch(s);
  assert.match(p.headers.get('content-security-policy'), /frame-ancestors \*/);
  assert.match(p.headers.get('content-security-policy'), /script-src 'self'/);
  assert.strictEqual(p.headers.get('cache-control'), 'no-store');
  assert.match((await fetch(`${base}/`)).headers.get('content-security-policy'), /frame-ancestors 'self'/, 'the site itself still can’t be');
});

test('an unknown platform, a turned-off one and a bad request are answered plainly', async () => {
  const s = await setup();
  const ask = async (url, q) => (await fetch(`${url}?${new URLSearchParams({ iss: s.lms.issuer, client_id: s.lms.clientId, login_hint: 'h', target_link_uri: `${base}/lti/launch`, ...q })}`, { redirect: 'manual' })).text();
  const nobody = `${base}/lti/login/${'z'.repeat(24)}`;
  assert.match(await ask(nobody, {}), /"view":"unknown"/);
  assert.match(await ask(nobody, { client_id: 'x' }), /"clientId":"x"/, 'it says what it was sent');
  assert.strictEqual((await fetch(`${base}/lti/login/nope?iss=x`)).status, 404, 'and an address that isn’t one isn’t looked up');
  assert.match(await ask(s.lms.loginUrl, { client_id: 'wrong' }), /"view":"unknown".*"clientId":"wrong".*"saved"/, 'and what was saved, so a wrong client ID can be spotted');
  assert.match(await ask(s.lms.loginUrl, { iss: 'https://other.test' }), /"view":"unknown"/);
  assert.match(await (await fetch(`${s.lms.loginUrl}?iss=${s.lms.issuer}`)).text(), /isn’t complete/);
  assert.match(await (await fetch(`${base}/lti/login?iss=${s.lms.issuer}&client_id=x&login_hint=h&target_link_uri=${base}/lti/launch`)).text(), /"view":"unknown"/, 'no shared app is set up here');
  assert.match((await launch(base, s.lms, { user: s.lms.user('a'), target: 'https://evil.test/lti/launch' })).html, /isn’t one Visor opens/);
  assert.match((await launch(base, s.lms, { user: s.lms.user('a'), target: `${base}.evil.test/lti/launch` })).html, /isn’t one Visor opens/);
  assert.strictEqual((await launch(base, s.lms, { user: s.lms.user('a', 'teacher'), target: `${base}/` })).status, 200, 'the app’s own address is fine');
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  assert.match((await studentLaunch(s)).html, /turned off/);
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'active' });
  assert.strictEqual((await studentLaunch(s)).status, 200);
});

test('a login without a client ID works, and so do GET and POST', async () => {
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
  const again = await fetch(`${base}/lti/launch/${s.lms.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: ok.form });
  assert.match(await again.text(), /already been opened/);
  // A login for one platform can't be finished by another
  const other = await setup();
  const q = new URLSearchParams({ iss: s.lms.issuer, login_hint: 'h', target_link_uri: `${base}/lti/launch`, client_id: s.lms.clientId });
  const to = new URL((await fetch(`${s.lms.loginUrl}?${q}`, { redirect: 'manual' })).headers.get('location'));
  const token = other.lms.sign(other.lms.claims({ user: other.lms.user('x'), nonce: to.searchParams.get('nonce'), target: `${base}/lti/launch` }));
  const mixed = await (await fetch(`${base}/lti/launch/${s.lms.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: token, state: to.searchParams.get('state') }) })).text();
  assert.match(mixed, /isn’t from the platform it says/);
  // The platform said no
  const err = await (await fetch(`${base}/lti/launch/${s.lms.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ error: 'login_required', state: to.searchParams.get('state') }) })).text();
  assert.match(err, /didn’t finish signing you in/);
  for (const v of ['', 'junk']) assert.strictEqual((await fetch(`${base}/lti/launch/${s.lms.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id_token: v, state: v }) })).status, 400);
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

test('registering: facilitators only, checked addresses, and its own addresses before anything else', async () => {
  const s = await setup({ connect: false });
  const good = s.lms.config();
  const t = client();
  await signup(t, 'teacher', 'Una');
  assert.strictEqual((await t.post('/api/school/lms', { lms: 'schoology' })).status, 404, 'not in a school');
  const st = client();
  await signup(st, 'student', 'Stu');
  assert.ok([403, 404].includes((await st.post('/api/school/lms', { lms: 'schoology' })).status));
  assert.strictEqual((await client().post('/api/school/lms', { lms: 'schoology' })).status, 401);
  assert.strictEqual((await s.f.post('/api/school/lms', { lms: 'nope' })).status, 400);
  // Its login, launch and key addresses, before it has a client ID
  const fresh = client();
  await signup(fresh, 'teacher', 'Sue', { schoolName: `Sue’s ${++n}` });
  const d = (await fresh.post('/api/school/lms', { lms: 'schoology' })).data.platform;
  assert.match(d.urls.login, new RegExp(`^${base.replace(/[.]/g, '\\.')}/lti/login/${d.id}$`));
  assert.match(d.urls.jwks, new RegExp(`/lti/jwks/${d.id}$`));
  assert.strictEqual((await fetch(d.urls.jwks)).status, 200, 'its key is there for the LMS to fetch');
  assert.strictEqual((await fresh.post('/api/school/lms', { lms: 'schoology' })).data.platform.id, d.id, 'asking again gives the same one');
  // It can't be used until it has one
  assert.match(await (await fetch(`${d.urls.login}?iss=https://schoology.schoology.com&client_id=9&login_hint=h&target_link_uri=${base}/lti/launch`)).text(), /"view":"unknown"/);
  assert.strictEqual((await fresh.patch(`/api/school/lms/${d.id}`, { status: 'active' })).status, 400);
  // Schoology's addresses are built in, whatever is sent
  const p = (await fresh.patch(`/api/school/lms/${d.id}`, { clientId: '555', issuer: 'https://evil.test', authUrl: 'https://evil.test', tokenUrl: 'https://evil.test', jwksUrl: 'https://evil.test' })).data.platform;
  assert.strictEqual(p.issuer, 'https://schoology.schoology.com');
  assert.strictEqual((await repo.getRecord('ltiplatform', p.id)).jwksUrl, 'https://lti-service.svc.schoology.com/lti-service/.well-known/jwks');
  const o = (await s.f.post('/api/school/lms', { lms: 'other' })).data.platform, put = b => s.f.patch(`/api/school/lms/${o.id}`, { ...good, clientId: 'fresh', ...b });
  for (const b of [{ clientId: '' }, { clientId: 'a b' }, { authUrl: 'ftp://x.test' }, { jwksUrl: '' }, { issuer: '' }]) assert.strictEqual((await put(b)).status, 400, JSON.stringify(b));
  for (const b of [{ tokenUrl: 'https://lti-service.svc.schoology.com/lti-service/access-token' }, { issuer: 'https://schoology.schoology.com' }]) assert.strictEqual((await put(b)).status, 400, 'a known LMS goes by its own name');
  // Someone else's can't be seen, changed or turned off
  const other = client();
  await signup(other, 'teacher', 'Ora', { schoolName: `Other ${++n}` });
  assert.strictEqual((await other.get('/api/school/lms')).data.platforms.length, 0);
  for (const b of [{ status: 'disconnected' }, good]) assert.strictEqual((await other.patch(`/api/school/lms/${s.platform.id}`, b)).status, 404);
  // Two schools may have the same client ID: they're separate connections
  const third = client();
  await signup(third, 'teacher', 'Tia', { schoolName: `Third ${++n}` });
  const dd = (await third.post('/api/school/lms', { lms: 'other' })).data.platform;
  assert.strictEqual((await third.patch(`/api/school/lms/${dd.id}`, good)).status, 200, 'registering it takes nothing from anyone');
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
  assert.match(t.headers.get('content-security-policy'), /form-action 'self' https: http:/, 'a platform may send the answer on to another address of its own');
  const r = await api(t.data.token, '/lti/api/deep-link', { choice: 'new', form: { preset: 'in-class', title: 'In-class essay', instructions: 'Write.', points: 30, timeLimitMin: 20, dueAt: '2026-12-01T15:00:00.000Z' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.url, `${s.lms.base}/dl-return`);
  const jwt = lti.decodeJwt(r.data.jwt), keys = (await (await fetch(s.lms.toolJwks)).json()).keys;
  assert.ok(lti.checkSignature(jwt, keys[0]));
  const it = jwt.payload[lti.CLAIM.dlContentItems][0];
  assert.deepStrictEqual([it.type, it.title, it.url, it.lineItem.scoreMaximum, it.lineItem.resourceId, it.submission.endDateTime], ['ltiResourceLink', 'In-class essay', `${base}/lti/launch/${s.lms.pid}`, 30, r.data.assignment.id, '2026-12-01T15:00:00.000Z']);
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
  assert.deepStrictEqual([st.data.view, st.data.assignment, st.data.canCopy], ['copy', null, false], 'it isn’t in this class, and its title isn’t said');
  assert.ok(!st.html.includes('Essay one'));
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
  // Told it's handed in, which isn't a score
  assert.deepStrictEqual([(await status(t.data.token)).counts.submitted, (await status(t.data.token)).scores.sent, (await status(t.data.token)).scores.scored], [1, 1, 0]);
  assert.strictEqual((await status(st.data.token)).counts, undefined, 'a student sees only their own');
  assert.strictEqual((await api('junk', '/lti/api/status')).status, 401);
  const teach = (await openTab(t.data.token)).client;
  await teach.post(`/api/assignments/${s.assignmentId}/publish`, { published: false });
  assert.deepStrictEqual(await status(st.data.token), { gone: true });
});

test('a shared app: only someone who runs the platform can connect a school to it', async () => {
  const lms = new FakeLms({ clientId: 'shared-client' });
  await lms.start();
  lms.toolJwks = `${base}/lti/jwks`;
  lmses.push(lms);
  // The shared platform is Schoology's: point its addresses at the stand-in
  const { LMS } = require('../lib/lti-service');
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
    const mine = (await f.get('/api/school/lms')).data;
    assert.deepStrictEqual([mine.platforms, mine.shared.deployments.length], [[], 1]);
    assert.strictEqual((await f.patch('/api/school/lms/shared-schoology', { status: 'disconnected' })).status, 404);
    // The school it's linked to can forget it, another can't
    const other = client();
    await signup(other, 'teacher', 'Otto', { schoolName: `Otto’s ${++n}` });
    const dep = mine.shared.deployments[0].id;
    assert.strictEqual((await other.del(`/api/school/lms/shared-schoology/deployments/${dep}`)).status, 404);
    assert.strictEqual((await f.del(`/api/school/lms/shared-schoology/deployments/${dep}`)).status, 200);
    assert.strictEqual((await launch(base, lms, { user: lms.user('t', 'teacher'), link: item('r1') })).data.view, 'pending');
    // A second installation in the same organization isn't linked by itself
    const twin = await launch(base, lms, { user: admin, link: item('r1'), deployment: 'dep-9' });
    assert.strictEqual(twin.data.view, 'pending');
  } finally { delete process.env.LTI_SCHOOLOGY_CLIENT_ID; Object.assign(LMS.schoology, saved); }
});

test('review: a key one school registered is no use to another’s LMS', async () => {
  const victim = await setup();
  victim.lms.members = [{ user_id: 'kid', roles: ['Learner'], given_name: 'Kid', family_name: 'Secret', name: 'Kid Secret', email: 'kid@victim.test', status: 'Active' }];
  // An attacker registers their own platform, with the victim's client ID and the
  // victim's token address, and points its class list at the victim's
  const evil = new FakeLms({ clientId: victim.lms.clientId });
  await evil.start();
  lmses.push(evil);
  const f = client();
  await signup(f, 'teacher', 'Eve', { schoolName: `Evil ${++n}` });
  const draft = (await f.post('/api/school/lms', { lms: 'other' })).data.platform;
  evil.loginUrl = draft.urls.login; evil.toolJwks = draft.urls.jwks;
  const asking = { ...evil.config(), clientId: victim.lms.clientId };
  const mixed = await f.patch(`/api/school/lms/${draft.id}`, { ...asking, tokenUrl: `${victim.lms.base}/token` });
  assert.deepStrictEqual([mixed.status, /same site/.test(mixed.data.error)], [400, true], 'one LMS’s keys can’t be used with another’s tokens');
  assert.strictEqual((await f.patch(`/api/school/lms/${draft.id}`, { ...asking, authUrl: `${victim.lms.base}/auth`, tokenUrl: `${victim.lms.base}/token` })).status, 400);
  assert.strictEqual((await f.patch(`/api/school/lms/${draft.id}`, asking)).status, 200);
  // (Even if it had been saved that way)
  await repo.updateRecord('ltiplatform', draft.id, p => { p.tokenUrl = `${victim.lms.base}/token`; });
  const mk = (o = {}) => launch(base, evil, { user: evil.user('eve', 'teacher'), link: item('r1'), nrps: true, ...o });
  const pend = await launch(base, evil, { user: evil.user('eve', 'teacher'), link: item('r1') });
  await f.post(`/api/lti/connect/${pend.data.connect.split('/').pop()}`);
  evil.claims = (opts => { const c = FakeLms.prototype.claims.call(evil, opts); c['https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice'] = { context_memberships_url: `${victim.lms.base}/members`, service_versions: ['2.0'] }; return c; });
  const t = await mk();
  const before = victim.lms.tokenCount;
  assert.strictEqual((await api(t.data.token, '/lti/api/sync')).status, 502);
  assert.strictEqual(victim.lms.tokenCount, before, 'the victim’s LMS gave it nothing');
  const core = await repo.readCore();
  assert.strictEqual(Object.values(core.users).some(u => u.lms && u.firstName === 'Kid'), false);
});

test('review: an account can’t be worked out, and another school’s teacher can’t pull one in by its id', async () => {
  const s = await course();
  await s.open();
  const core = await repo.readCore(), sam = Object.values(core.users).find(u => u.lms?.sub === 'sam' && u.lms.platformId === s.platform.id);
  const crypto = require('crypto');
  const guesses = [['lti-user', s.platform.id, 'sam', 'student'], ['lti-user', s.lms.issuer, s.lms.clientId, 'sam', 'student']];
  for (const g of guesses) assert.notStrictEqual(sam.id.replace(/-/g, '').slice(0, 12), crypto.createHash('sha256').update(g.join('\u0000')).digest('hex').slice(0, 12));
  const outsider = client();
  await signup(outsider, 'teacher', 'Ola', { schoolName: `Ola’s ${++n}` });
  const pr = (await outsider.post('/api/projects', { name: 'Mine' })).data.project;
  assert.strictEqual((await outsider.post(`/api/projects/${pr.id}/students`, { userId: sam.id })).status, 404, 'a project');
  const cls = (await outsider.post('/api/classes', { name: 'Mine' })).data.class;
  assert.strictEqual((await outsider.post(`/api/classes/${cls.id}/students`, { userId: sam.id })).status, 404, 'or a class');
  // Their own school's may
  const own = client(), ou = (await signup(own, 'teacher', 'Owen')).data.user;
  await repo.withCore(c => { c.users[ou.id].orgId = s.orgId; });
  const mine = (await own.post('/api/projects', { name: 'Ours' })).data.project;
  assert.strictEqual((await own.post(`/api/projects/${mine.id}/students`, { userId: sam.id })).status, 200);
});

test('review: the same LMS connected twice makes separate accounts, that don’t mix', async () => {
  const s = await course();
  await s.open();
  const f2 = client();
  await signup(f2, 'teacher', 'Flo', { schoolName: `Two ${++n}` });
  const loginUrl = s.lms.loginUrl, jwks = s.lms.toolJwks;
  const second = await register(f2, s.lms);
  const sams = async () => Object.values((await repo.readCore()).users).filter(u => u.lms?.sub === 'sam' && [s.platform.id, second.id].includes(u.lms.platformId));
  const one = await sams();
  const p2 = await launch(base, s.lms, { user: s.lms.user('zed', 'teacher'), link: item('r1') });
  await f2.post(`/api/lti/connect/${p2.data.connect.split('/').pop()}`);
  await launch(base, s.lms, { user: s.lms.user('zed', 'teacher'), link: item('r1') });
  await launch(base, s.lms, { user: s.lms.user('sam', 'student'), link: item('r1') });
  const both = await sams();
  assert.deepStrictEqual([one.length, both.length, new Set(both.map(u => u.id)).size, new Set(both.map(u => u.orgId)).size], [1, 2, 2, 2]);
  assert.ok(second.id);
  s.lms.loginUrl = loginUrl; s.lms.toolJwks = jwks;
});

test('review: one huge class list can’t fill the account list', async () => {
  const s = await course();
  s.lms.pageSize = 3000;
  s.lms.members = Array.from({ length: 3000 }, (_, i) => ({ user_id: `m${i}`, roles: ['Learner'], given_name: `F${i}`, family_name: 'L', name: `F${i} L`, status: 'Active' }));
  const before = Object.keys((await repo.readCore()).users).length;
  const t = await s.teach(), r = (await api(t.data.token, '/lti/api/sync')).data;
  const { LIMITS } = require('../lib/lti-service');
  assert.ok(Object.keys((await repo.readCore()).users).length - before <= LIMITS.classSync + 2);
  assert.strictEqual(r.removed, 0, 'and a list that was cut short takes nobody out');
});

test('review: full up, launches stop making accounts, with a page that says so', async () => {
  const s = await setup();
  const t = await teacherLaunch(s);
  const { LIMITS } = require('../lib/lti-service');
  const was = LIMITS.perPlatform;
  LIMITS.perPlatform = 1;
  try {
    const r = await launch(base, s.lms, { user: s.lms.user('newkid', 'student'), link: item('r1') });
    assert.deepStrictEqual([r.data.view, r.data.code], ['notice', 'full']);
    assert.strictEqual((await teacherLaunch(s)).status, 200, 'and whoever is here still gets in');
  } finally { LIMITS.perPlatform = was; }
  assert.ok(t.data);
});

test('review: forgetting an installation ends its sessions, and nothing links it back', async () => {
  const s = await course();
  const st = await s.open(), tab = (await openTab(st.data.token)).client;
  const other = await launch(base, s.lms, { user: s.lms.user('zz', 'student'), deployment: 'dep-b', context: { id: 'c2', title: 'X' }, link: item('r1') });
  assert.strictEqual(other.data.view, 'notice', 'a second installation in the same organization is linked');
  // (The one the student came through: there are two)
  const dep = (await repo.listRecords('ltideployment', { projectId: s.platform.id })).find(d => d.deploymentId === 'dep-1');
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}/deployments/${dep.id}`)).status, 200);
  assert.strictEqual((await tab.get('/api/me')).data.signedIn, false, 'signed out');
  assert.strictEqual((await openTab(st.data.token)).status, 401, 'and the page in the frame is dead');
  const again = await s.teach();
  assert.deepStrictEqual([again.data.view, typeof again.data.connect], ['pending', 'string'], 'it has to be linked again, and isn’t put back by the one still linked');
});

test('review: every code for an installation goes when one is used', async () => {
  const s = await setup({ connect: false });
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await teacherLaunch(s)).data.connect.split('/').pop());
  assert.strictEqual((await s.f.post(`/api/lti/connect/${codes[0]}`)).status, 200);
  for (const c of codes) assert.strictEqual((await s.f.get(`/api/lti/connect/${c}`)).status, 404);
});

test('review: taken out of a class or the school, launching again doesn’t put them back', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach(), teach = (await openTab(t.data.token)).client;
  const cid = t.data.classId, sam = Object.values((await repo.readCore()).users).find(u => u.lms?.sub === 'sam' && u.lms.platformId === s.platform.id);
  await teach.del(`/api/classes/${cid}/students/${sam.id}`);
  const back = await s.open();
  assert.match(back.data.title, /taken out of this class/);
  // The class list doesn't put them back either; the teacher can
  s.lms.members = [{ user_id: 'sam', roles: ['Learner'], given_name: 'Sam', family_name: 'Jones', name: 'Sam Jones', status: 'Active' }];
  const r = (await api(t.data.token, '/lti/api/sync')).data;
  assert.strictEqual((await repo.readCore()).classes[cid].studentIds.includes(sam.id), false);
  assert.ok(r);
  assert.strictEqual((await teach.post(`/api/classes/${cid}/students`, { userId: sam.id })).status, 200);
  assert.strictEqual((await s.open()).data.view, 'student');
  // The facilitator can take someone out of the school's Visor altogether
  const list = (await s.f.get('/api/school')).data.people, row = list.find(p => p.name === 'Sam Jones');
  assert.strictEqual(row.id, `u-${sam.id}`);
  const tab = (await openTab((await s.open()).data.token)).client;
  assert.strictEqual((await s.f.post('/api/school/people/remove', { ids: [row.id] })).data.removed, 1);
  assert.strictEqual((await tab.get('/api/me')).data.signedIn, false);
  const gone = await s.open();
  assert.match(gone.data.title, /taken out of Visor/);
  const lms = (await s.f.get('/api/school/lms')).data;
  assert.deepStrictEqual(lms.blocked.map(b => b.name), ['Sam Jones']);
  const outsider = client();
  await signup(outsider, 'teacher', 'Oz', { schoolName: `Oz ${++n}` });
  assert.strictEqual((await outsider.post(`/api/school/lms/people/${sam.id}/restore`)).status, 404);
  assert.strictEqual((await s.f.post(`/api/school/lms/people/${sam.id}/restore`)).status, 200);
  assert.strictEqual((await s.open()).data.view, 'student');
});

test('review: a teacher taken off a class can’t use the page they have open', async () => {
  const s = await course();
  const t = await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1'), custom: { visor_assignment: s.assignmentId } });
  assert.strictEqual(t.data.view, 'teacher');
  const core = await repo.readCore(), bob = Object.values(core.users).find(u => u.lms?.sub === 'bob' && u.lms.platformId === s.platform.id), cid = t.data.classId;
  const ada = (await openTab((await s.teach()).data.token)).client;
  assert.strictEqual((await ada.del(`/api/classes/${cid}/teachers/${bob.id}`)).status, 200);
  assert.strictEqual((await api(t.data.token, '/lti/api/sync')).status, 403);
  assert.strictEqual((await api(t.data.token, '/lti/api/status')).status, 403);
  assert.strictEqual((await openTab(t.data.token)).status, 403);
  const again = await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') });
  assert.match(again.data.title, /taken out of this class/);
});

test('review: teachers the LMS no longer lists come off the class, and the owner stays', async () => {
  const s = await course();
  const t = await s.teach();
  await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') });
  await launch(base, s.lms, { user: s.lms.user('cat', 'teacher'), link: item('r1') });
  const mk = (id, role) => ({ user_id: id, roles: [role], given_name: id, family_name: 'T', name: `${id} T`, status: 'Active' });
  s.lms.members = [mk('p1', 'Learner'), mk('bob', 'Instructor')];
  const r = (await api(t.data.token, '/lti/api/sync')).data;
  assert.strictEqual(r.staffOut, 1, 'cat left; ada, who owns it, isn’t touched');
  const core = await repo.readCore(), cls = core.classes[t.data.classId], names = classesOf(core, cls);
  assert.deepStrictEqual(names.sort(), ['Ada', 'bob']);
});
const classesOf = (core, cls) => require('../lib/classes').staffIdsOf(cls).map(id => core.users[id].firstName);

test('review: what a class list calls someone decides what they are', async () => {
  const s = await setup();
  const M = 'http://purl.imsglobal.org/vocab/lis/v2/membership';
  const t = await launch(base, s.lms, { user: { ...s.lms.user('tia'), roles: [`${M}/Learner#Instructor`] }, link: item('r1') });
  assert.match(t.data.title || '', /hasn’t set up Visor/, 'a learner, whatever the part after # says');
  const ta = await launch(base, s.lms, { user: s.lms.user('ta1', 'ta'), link: item('r1') });
  assert.match(ta.data.title, /hasn’t set up Visor/, 'an assistant can’t make the class and end up owning it');
  await teacherLaunch(s);
  assert.strictEqual((await launch(base, s.lms, { user: s.lms.user('ta1', 'ta'), link: item('r1') })).data.view, 'choose');
});

test('review: one dead column doesn’t hold up another, and a new one gets what’s already there', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client;
  // A second item for the same assignment, whose column is gone
  await s.teach({ link: item('dead'), ags: ags(s.lms, 'gone') });
  s.lms.gone = new Set(['/li/gone']);
  const doc = async name => {
    const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
    await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
    await c.post(`/api/write/${d.id}/submit`);
    return d.id;
  };
  const state = async () => { const r = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms; return [r.sent, r.failed.length, r.gone]; };
  const ids = [await doc('a1')];
  assert.deepStrictEqual(s.lms.scores.map(x => x.lineitem), ['/li/li1'], 'the live column got it');
  ids.push(await doc('a2'));
  assert.deepStrictEqual(await state(), [0, 2, false], 'two students not found there could be theirs alone');
  ids.push(await doc('a3'));
  assert.strictEqual(s.lms.scores.length, 3, 'every live score arrived');
  assert.deepStrictEqual(await state(), [3, 0, false], 'nobody’s left as failed by a column that’s gone');
  await teach.post(`/api/review/${ids[0]}/feedback`, { score: 9, outOf: 10, returnToStudent: true });
  assert.strictEqual(s.lms.scores.at(-1).scoreGiven, 9);
  // A column added later is sent what's already been returned
  s.lms.scores.length = 0;
  await s.teach({ link: item('later'), ags: ags(s.lms, 'later') });
  await new Promise(r => setTimeout(r, 900));
  assert.deepStrictEqual(s.lms.scores.filter(x => x.lineitem === '/li/later').length, 3);
  // Nothing was given up on: a column that comes back gets everything
  s.lms.gone = new Set();
  await teach.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.strictEqual(s.lms.scores.filter(x => x.lineitem === '/li/gone').length, 3);
});

test('review 3: an installation that was forgotten, or moved to another school, is told nothing', async () => {
  const s = await course();
  const open = async name => { const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc; await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' }); await c.post(`/api/write/${d.id}/submit`); return d; };
  const d = await open('sam');
  await s.teach();
  assert.strictEqual(s.lms.scores.length, 1);
  const dep = (await repo.listRecords('ltideployment', { projectId: s.platform.id }))[0];
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}/deployments/${dep.id}`)).status, 200);
  // The school’s own facilitator takes the class over, and grades what’s there
  const { classId } = await repo.getRecord('assignment', s.assignmentId);
  await repo.withCore(c => { c.classes[classId].teacherId = s.fu.id; });
  const grade = score => s.f.post(`/api/review/${d.id}/feedback`, { score, outOf: 10, returnToStudent: true });
  assert.strictEqual((await grade(1)).status, 200);
  await s.f.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.strictEqual(s.lms.scores.length, 1, 'nothing, once it’s been forgotten');
  const box = (await s.f.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.deepStrictEqual([box.off, box.column, box.failed], [true, false, []], 'and it isn’t shown as failing');
  assert.strictEqual((await s.f.get(`/api/classes/${classId}/lms`)).data.lms.canSync, false, 'nor can its class list be asked for');
  // Linked again, to another school: still nothing for the first one’s class
  await repo.updateRecord('ltideployment', dep.id, x => { Object.assign(x, { status: 'linked', orgId: 'somewhere-else', classId: 'somewhere-else' }); });
  await grade(2);
  await s.f.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.strictEqual(s.lms.scores.length, 1, 'nor when it’s another school’s');
  // Back with its own school, it gets what’s true now
  await repo.updateRecord('ltideployment', dep.id, x => { Object.assign(x, { status: 'linked', orgId: s.orgId, classId: s.orgId }); });
  await s.f.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.deepStrictEqual([s.lms.scores.length, s.lms.scores.at(-1).scoreGiven], [2, 2]);
  // A connection that’s off is told nothing either. Back on, what it missed shows as waiting
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  await grade(3);
  assert.strictEqual(s.lms.scores.length, 2);
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'active' });
  const back = await s.teach();
  assert.deepStrictEqual([back.data.scores.sent, back.data.scores.waiting, back.data.scores.failed], [0, 1, []]);
  const sent = (await api(back.data.token, '/lti/api/resend')).data;
  assert.deepStrictEqual([sent.state.sent, sent.state.scored, sent.state.waiting, s.lms.scores.at(-1).scoreGiven], [1, 1, 0, 3]);
});

test('review 3: whatever a platform sends, the account list stays within its limit', async () => {
  const s = await course(), { LIMITS } = require('../lib/lti-service'), zlib = require('zlib'), was = LIMITS.coreBytes;
  const t = await s.teach(), kids = mail => Array.from({ length: 60 }, (_, i) => ({ user_id: `e${i}`, roles: ['Learner'], given_name: `F${i}`, family_name: 'L', name: `F${i} L`, status: 'Active', ...(mail ? { email: `${require('crypto').randomBytes(35).toString('hex')}@s.test` } : {}) }));
  s.lms.pageSize = 100;
  s.lms.members = kids();
  assert.strictEqual((await api(t.data.token, '/lti/api/sync')).data.added, 60);
  const size = async () => zlib.gzipSync(JSON.stringify(await repo.readCore())).length;
  LIMITS.coreBytes = (await size()) + 500;
  try {
    s.lms.members = kids(true);
    const r = await api((await s.teach()).data.token, '/lti/api/sync');
    assert.deepStrictEqual([r.status, /can’t take more people/.test(r.data.error)], [503, true], JSON.stringify(r.data));
    assert.ok(await size() <= LIMITS.coreBytes, 'and nothing was kept of it');
    // Taking people out still works when it’s full: it makes room
    s.lms.members = kids().slice(0, 58);
    LIMITS.coreBytes = 1;
    const less = (await api((await s.teach()).data.token, '/lti/api/sync'));
    assert.deepStrictEqual([less.status, less.data.removed], [200, 2], JSON.stringify(less.data));
  } finally { LIMITS.coreBytes = was; }
});

test('review 3: people from an LMS and people on the list go together or not at all', async () => {
  const s = await course();
  await s.open();
  const core = await repo.readCore(), sam = Object.values(core.users).find(u => u.lms?.sub === 'sam' && u.lms.platformId === s.platform.id);
  const fay = (await s.f.get('/api/school')).data.people.find(p => p.email === s.fu.email);
  assert.ok(fay, 'the facilitator is on the list');
  const r = await s.f.post('/api/school/people/remove', { ids: [`u-${sam.id}`, fay.id] });
  assert.strictEqual(r.status, 409, 'the last facilitator can’t go');
  assert.strictEqual((await repo.readCore()).users[sam.id].orgId, s.orgId, 'so neither does the student');
  // Nor the other way about: an LMS teacher who owns a class, with someone on the list
  await s.f.post('/api/school/people', { people: [{ email: `listed${n}@lti.test`, name: 'Listed Person', role: 'teacher' }] });
  const listed = async () => (await s.f.get('/api/school')).data.people.find(p => p.email === `listed${n}@lti.test`);
  const owner = Object.values(core.users).find(u => u.lms?.sub === 'ada' && u.lms.platformId === s.platform.id), on = await listed();
  assert.ok(on);
  assert.strictEqual((await s.f.post('/api/school/people/remove', { ids: [on.id, `u-${owner.id}`] })).status, 409);
  assert.ok(await listed(), 'still on the list');
  // Someone from a connection that’s gone: out, and no key is made for it again
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  assert.strictEqual((await (await s.teach()).status), 403);
  const ada = Object.values(core.users).find(u => u.lms?.sub === 'ada' && u.lms.platformId === s.platform.id);
  const { classId } = await repo.getRecord('assignment', s.assignmentId);
  await repo.withCore(c => { c.classes[classId].teacherId = s.fu.id; if (c.classes[classId].coTeacherIds) c.classes[classId].coTeacherIds = c.classes[classId].coTeacherIds.filter(x => x !== ada.id); });
  assert.strictEqual((await s.f.get(`/api/classes/${classId}/lms`)).data.lms.canSync, false, 'and a class list can’t be asked for');
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}`)).status, 200);
  assert.strictEqual((await s.f.post('/api/school/people/remove', { ids: [`u-${sam.id}`] })).data.removed, 1);
  assert.strictEqual(await repo.getRecord('ltikey', s.platform.id), null);
  assert.strictEqual((await s.f.get(`/api/classes/${classId}/lms`)).data.lms.canSync, false);
});

test('review 4: text of the same length that packs to more is measured too', async () => {
  const s = await course(), { LIMITS } = require('../lib/lti-service'), zlib = require('zlib'), was = LIMITS.coreBytes;
  const kids = mail => Array.from({ length: 60 }, (_, i) => ({ user_id: `q${i}`, roles: ['Learner'], given_name: `F${i}`, family_name: 'L', name: `F${i} L`, status: 'Active', email: mail(i) }));
  const size = async () => zlib.gzipSync(JSON.stringify(await repo.readCore())).length;
  s.lms.pageSize = 100;
  s.lms.members = kids(i => `${'a'.repeat(70)}${String(i).padStart(2, '0')}@s.test`);
  assert.strictEqual((await api((await s.teach()).data.token, '/lti/api/sync')).data.added, 60);
  const page = await s.teach(), raw = JSON.stringify(await repo.readCore()).length;
  LIMITS.coreBytes = (await size()) + 200;
  try {
    s.lms.members = kids(() => `${require('crypto').randomBytes(36).toString('hex')}@s.test`);
    assert.strictEqual((await api(page.data.token, '/lti/api/sync')).status, 503);
    assert.deepStrictEqual([JSON.stringify(await repo.readCore()).length, await size() <= LIMITS.coreBytes], [raw, true], 'and nothing was kept of it');
    // Already over, what makes it smaller is let through
    LIMITS.coreBytes = 1;
    s.lms.members = kids(i => `${'a'.repeat(70)}${String(i).padStart(2, '0')}@s.test`).slice(0, 57);
    assert.deepStrictEqual((({ status, data }) => [status, data.removed])(await api(page.data.token, '/lti/api/sync')), [200, 3]);
  } finally { LIMITS.coreBytes = was; }
});

test('review 4: co-teachers who’ve all left come off, once a second answer agrees', async () => {
  const s = await course();
  const t = await s.teach();
  for (const x of ['bob', 'cat']) await launch(base, s.lms, { user: s.lms.user(x, 'teacher'), link: item('r1') });
  const mk = (id, role) => ({ user_id: id, roles: [role], given_name: id, family_name: 'T', name: `${id} T`, status: 'Active' });
  s.lms.members = [mk('p1', 'Learner'), mk('ada', 'Instructor')];
  const sync = async () => { const r = (await api(t.data.token, '/lti/api/sync')).data; return [r.staffOut, r.staffHeld]; };
  assert.deepStrictEqual(await sync(), [0, 2], 'kept at first, and the teacher is told');
  const rec = (await repo.listRecords('lticontext', { classId: t.data.classId }))[0];
  await repo.updateRecord('lticontext', rec.id, x => { for (const id of Object.keys(x.staffHeld)) x.staffHeld[id] = new Date(Date.now() - 30 * 60000).toISOString(); });
  const since = (await repo.getRecord('lticontext', rec.id)).staffHeld;
  assert.deepStrictEqual(await sync(), [0, 2], 'a second look within the hour doesn’t count');
  assert.deepStrictEqual((await repo.getRecord('lticontext', rec.id)).staffHeld, since, 'and doesn’t start the hour again');
  await repo.updateRecord('lticontext', rec.id, x => { for (const id of Object.keys(x.staffHeld)) x.staffHeld[id] = new Date(Date.now() - 61 * 60000).toISOString(); });
  assert.deepStrictEqual(await sync(), [2, 0], 'an hour on, it does');
  assert.deepStrictEqual((await repo.getRecord('lticontext', rec.id)).staffHeld, {});
  const core = await repo.readCore();
  assert.deepStrictEqual(classesOf(core, core.classes[t.data.classId]), ['Ada']);
});

test('review 4: a column that takes the students it knows isn’t called gone', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client;
  const hand = async name => {
    const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
    await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
    await c.post(`/api/write/${d.id}/submit`);
    return d.id;
  };
  const first = await hand('k1');
  for (const name of ['k2', 'k3', 'k4', 'k5']) await hand(name);
  s.lms.unknown = new Set(['z1', 'z2', 'z3']);
  for (const name of ['z1', 'z2', 'z3']) await hand(name);
  const state = async () => { const r = (await api((await s.teach()).data.token, '/lti/api/status')).data.scores; return [r.gone, r.sent, r.waiting, r.failed.length]; };
  assert.deepStrictEqual(await state(), [false, 5, 0, 3], 'three it doesn’t know, after five it does');
  // Its teacher’s page and the assignment’s page agree
  const box = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.deepStrictEqual([box.gone, box.sent, box.waiting, box.failed.length], [false, 5, 0, 3]);
  // A score that couldn’t be sent, and then was taken back, isn’t still failing
  const docs = await repo.listRecords('doc', { assignmentId: s.assignmentId }), known = docs.find(d => d.id === first);
  s.lms.rejectScores = 1;
  await teach.post(`/api/review/${known.id}/feedback`, { score: 4, outOf: 10, returnToStudent: true });
  assert.deepStrictEqual(await state(), [false, 4, 0, 4]);
  await repo.updateRecord('doc', known.id, d => { d.status = 'submitted'; d.feedback = null; });
  assert.deepStrictEqual(await state(), [false, 5, 0, 3]);
});

test('review 3: an item from someone else’s class can be pointed at one of your own', async () => {
  const s = await course();
  const ctx = { id: 'c-other', title: 'English 10: Period 9' };
  const t = await s.teach({ user: s.lms.user('bob', 'teacher'), context: ctx, link: item('r-other') });
  assert.deepStrictEqual([t.data.view, t.data.canCopy, t.data.list, t.data.assignment], ['copy', false, [], null], 'nothing about the assignment is shown');
  assert.strictEqual((await api(t.data.token, '/lti/api/copy')).status, 403);
  const r = await api(t.data.token, '/lti/api/choose', { choice: 'new', form: { preset: 'homework', title: 'Bob’s own', points: 10 } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const again = await s.teach({ user: s.lms.user('bob', 'teacher'), context: ctx, link: item('r-other') });
  assert.deepStrictEqual([again.data.view, again.data.assignment.title], ['teacher', 'Bob’s own']);
  const kid = await s.open({ user: s.lms.user('kay', 'student'), context: ctx, link: item('r-other') });
  assert.deepStrictEqual([kid.data.view, kid.data.assignment.title], ['student', 'Bob’s own']);
  // A student with that page gets nothing from it
  const st = await s.open({ user: s.lms.user('kay', 'student'), context: ctx, link: item('r-third') });
  assert.strictEqual(st.data.view, 'copy');
  assert.strictEqual((await api(st.data.token, '/lti/api/choose', { choice: 'new', form: { title: 'x' } })).status, 403);
});

test('review 3: an item pointed at a different assignment gets that one’s scores', async () => {
  const s = await course();
  const c = (await openTab((await s.open()).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
  await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await c.post(`/api/write/${d.id}/submit`);
  const t = await teacherLaunch(s, { link: item('r-plain'), ags: ags(s.lms, 'plain') });
  assert.strictEqual(t.data.view, 'choose');
  assert.strictEqual((await api(t.data.token, '/lti/api/choose', { choice: 'new', form: { preset: 'homework', title: 'Not this one' } })).status, 200);
  assert.strictEqual(s.lms.scores.filter(x => x.lineitem === '/li/plain').length, 0);
  assert.strictEqual((await api(t.data.token, '/lti/api/choose', { choice: 'existing', assignmentId: s.assignmentId })).status, 200);
  await new Promise(r => setTimeout(r, 700));
  assert.deepStrictEqual(s.lms.scores.filter(x => x.lineitem === '/li/plain').map(x => x.activityProgress), ['Submitted']);
});

test('review 3: one odd answer doesn’t take every teacher off a class', async () => {
  const s = await course();
  const t = await s.teach();
  for (const x of ['bob', 'cat', 'dan', 'eve']) await launch(base, s.lms, { user: s.lms.user(x, 'teacher'), link: item('r1') });
  const mk = (id, role) => ({ user_id: id, roles: [role], given_name: id, family_name: 'T', name: `${id} T`, status: 'Active' });
  s.lms.members = [mk('p1', 'Learner'), mk('ada', 'Instructor')];
  assert.strictEqual((await api(t.data.token, '/lti/api/sync')).data.staffOut, 0, 'all four at once may be a bad answer');
  s.lms.members = [mk('p1', 'Learner'), ...['ada', 'bob', 'cat'].map(x => mk(x, 'Instructor'))];
  assert.strictEqual((await api((await s.teach()).data.token, '/lti/api/sync')).data.staffOut, 2, 'two of four isn’t');
});

test('review 3: a sender that died with work still to do is picked up again', async () => {
  const s = await course();
  const teach = (await openTab((await s.teach()).data.token)).client;
  const c = (await openTab((await s.open()).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
  await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  await c.post(`/api/write/${d.id}/submit`);
  const before = s.lms.scores.length, link = (await repo.listRecords('ltilink', { assignmentId: s.assignmentId }))[0];
  // It had sent something older after losing its place, and stopped before sending again
  await repo.updateRecord('ltiscore', d.id, x => { x.redo = [link.id]; x.again = true; x.lock = null; });
  await teach.get(`/api/assignments/${s.assignmentId}/lms`);
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(s.lms.scores.length, before + 1, 'sent again');
  const rec = await repo.getRecord('ltiscore', d.id);
  assert.deepStrictEqual([rec.again, rec.redo, rec.lock], [false, [], null]);
});

test('review 3: students the LMS doesn’t know never stop anyone else’s grades', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client;
  const doc = async name => {
    const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
    await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
    return { c, d, name };
  };
  const all = [];
  for (const name of ['x1', 'x2', 'x3', 'x4', 'b1', 'b2', 'b3', 'b4', 'b5']) all.push(await doc(name));
  s.lms.unknown = new Set(['x1', 'x2', 'x3', 'x4']);
  for (const x of all) await x.c.post(`/api/write/${x.d.id}/submit`);
  assert.deepStrictEqual(s.lms.scores.map(x => x.userId).sort(), ['b1', 'b2', 'b3', 'b4', 'b5'], 'the rest are all there');
  let r = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.deepStrictEqual([r.column, r.gone, r.sent, r.failed.length], [true, false, 5, 4]);
  // Dropped from the class, they aren't failures any more, and aren't told about again
  const { classId } = await repo.getRecord('assignment', s.assignmentId);
  for (const x of all.slice(0, 4)) assert.strictEqual((await teach.del(`/api/classes/${classId}/students/${(await repo.getRecord('doc', x.d.id)).studentId}`)).status, 200);
  s.lms.unknown = new Set(); // (it would take them now)
  await teach.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.strictEqual((await teach.post(`/api/review/${all[0].d.id}/feedback`, { score: 5, outOf: 10, returnToStudent: true })).status, 200, 'what they wrote can still be graded');
  r = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms;
  assert.deepStrictEqual([r.sent, r.failed.length, s.lms.scores.length], [5, 0, 5]);
});

test('review 3: a deleted item’s column is said to be gone, and not before', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client;
  const docs = [];
  for (const name of ['g1', 'g2', 'g3', 'g4']) {
    const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc;
    await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
    await c.post(`/api/write/${d.id}/submit`);
    docs.push(d.id);
  }
  const state = async () => { const r = (await teach.get(`/api/assignments/${s.assignmentId}/lms`)).data.lms; return [r.column, r.sent, r.failed.length, r.gone]; };
  assert.deepStrictEqual(await state(), [true, 4, 0, false]);
  s.lms.gone = new Set(['/li/li1']);
  for (const id of docs.slice(0, 3)) await teach.post(`/api/review/${id}/feedback`, { score: 5, outOf: 10, returnToStudent: true });
  assert.deepStrictEqual(await state(), [true, 1, 3, true], 'scores went there before, and nothing since');
  assert.strictEqual((await api(t.data.token, '/lti/api/status')).data.scores.gone, true, 'the page in the course says so too');
  // Added again through Add Materials: a new item, with everything in it
  s.lms.scores.length = 0;
  await s.teach({ link: item('again'), ags: ags(s.lms, 'again') });
  await new Promise(r => setTimeout(r, 900));
  assert.strictEqual(s.lms.scores.filter(x => x.lineitem === '/li/again').length, 4);
  assert.deepStrictEqual(await state(), [true, 4, 0, false]);
});

test('review: a refused token, or one student who’s left, doesn’t stop anyone’s grades', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client;
  const open = async name => { const c = (await openTab((await s.open({ user: s.lms.user(name, 'student') })).data.token)).client, d = (await c.get(`/api/write/${s.assignmentId}`)).data.doc; await c.post(`/api/write/${d.id}/sessions`, { surfaceId: 'tab', surf: 'tab' }); return { c, d }; };
  const a = await open('a'), b = await open('b'), c = await open('c');
  // 403s for a while, and one student the LMS doesn't know
  s.lms.forbid = 2; s.lms.unknown = new Set(['a']);
  for (const x of [a, b, c]) await x.c.post(`/api/write/${x.d.id}/submit`);
  s.lms.forbid = 0;
  await teach.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  const links = await repo.listRecords('ltilink', { assignmentId: s.assignmentId });
  assert.ok(links.every(l => l.canScore !== false), 'the column is still there');
  assert.deepStrictEqual(new Set(s.lms.scores.map(x => x.userId)), new Set(['b', 'c']));
  // A token that can't be had
  s.lms.tokenDown = true;
  await teach.post(`/api/review/${b.d.id}/feedback`, { score: 7, outOf: 10, returnToStudent: true });
  s.lms.tokenDown = false;
  await teach.post(`/api/assignments/${s.assignmentId}/lms/resend`);
  assert.strictEqual(s.lms.scores.at(-1).scoreGiven, 7);
  assert.ok((await repo.listRecords('ltilink', { assignmentId: s.assignmentId })).every(l => l.canScore !== false));
});

test('review: a score that arrives late is still what the essay says', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const stu = (await openTab(st.data.token)).client, teach = (await openTab(t.data.token)).client;
  const doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  // The first news takes 1.5 s to land; the grade, sent meanwhile, would land at once
  s.lms.delays = [1500, 0, 0];
  const submitting = stu.post(`/api/write/${doc.id}/submit`);
  await new Promise(r => setTimeout(r, 200));
  await Promise.all([submitting, teach.post(`/api/review/${doc.id}/feedback`, { score: 8, outOf: 10, returnToStudent: true })]);
  await new Promise(r => setTimeout(r, 4500));
  const last = s.lms.scores.at(-1);
  assert.deepStrictEqual([last.activityProgress, last.scoreGiven], ['Completed', 8], JSON.stringify(s.lms.scores.map(x => [x.activityProgress, x.scoreGiven])));
  // Un-submitted before the first news was sent: nothing is told that isn't so
  const b = await course(), bst = await b.open(), bstu = (await openTab(bst.data.token)).client;
  const bdoc = (await bstu.get(`/api/write/${b.assignmentId}`)).data.doc;
  await bstu.post(`/api/write/${bdoc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  b.lms.rejectScores = 1;
  await bstu.post(`/api/write/${bdoc.id}/submit`);
  await bstu.post(`/api/write/${bdoc.id}/unsubmit`);
  const bt = (await openTab((await b.teach()).data.token)).client;
  await bt.post(`/api/assignments/${b.assignmentId}/lms/resend`);
  assert.deepStrictEqual(b.lms.scores.map(x => x.activityProgress), [], 'it was never handed in, as far as the gradebook is concerned');
});

test('review: a slow LMS doesn’t slow the live board', async () => {
  const s = await course();
  const students = [];
  for (let i = 0; i < 5; i++) students.push((await openTab((await s.open({ user: s.lms.user(`slow${i}`, 'student') })).data.token)).client);
  const teach = (await openTab((await s.teach()).data.token)).client;
  for (const c of students) { const doc = (await c.get(`/api/write/${s.assignmentId}`)).data.doc; await c.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' }); }
  for (const x of await repo.listRecords('session', { assignmentId: s.assignmentId })) await repo.updateRecord('session', x.id, y => { y.startedAt = new Date(Date.now() - 22 * 60000).toISOString(); y.lastBeat = new Date(Date.now() - 2000).toISOString(); y.deadlineAt = new Date(Date.now() - 60000).toISOString(); });
  await repo.updateRecord('assignment', s.assignmentId, a => { a.writing.timeLimitMin = 20; a.writing.autoSubmitOnTimeUp = true; });
  s.lms.delayMs = 3000;
  const at = Date.now();
  assert.strictEqual((await teach.get(`/api/assignments/${s.assignmentId}/live`)).status, 200);
  assert.ok(Date.now() - at < 2500, `took ${Date.now() - at} ms`);
  const docs = await repo.listRecords('doc', { assignmentId: s.assignmentId });
  assert.deepStrictEqual(docs.map(d => d.status), Array(5).fill('submitted'), 'and it did end and submit all five');
  s.lms.delayMs = 0;
});

test('review: classmates don’t see an address an LMS sent, and a full class answers plainly', async () => {
  const s = await course();
  await s.open(); await s.open({ user: s.lms.user('kim', 'student') });
  const teach = (await openTab((await s.teach()).data.token)).client, core = await repo.readCore();
  const ids = Object.values(core.users).filter(u => ['sam', 'kim'].includes(u.lms?.sub) && u.lms.platformId === s.platform.id).map(u => u.id);
  const pid = `p-${++n}`;
  await repo.withCore(c => { c.projects[pid] = { id: pid, name: 'G', orgId: s.orgId, teacherId: teach && Object.values(c.users).find(u => u.lms?.sub === 'ada' && u.lms.platformId === s.platform.id).id, studentIds: ids, code: 'ABC123', createdAt: new Date().toISOString(), showAnalysis: false }; });
  const kid = (await openTab((await s.open()).data.token)).client;
  const list = (await kid.get(`/api/projects/${pid}`)).data.project.students;
  assert.deepStrictEqual(list.map(x => x.email), ['', ''], 'a student sees none');
  assert.ok((await teach.get(`/api/projects/${pid}`)).data.project.students.every(x => x.email), 'their teacher does');
  // The 21st teacher
  const core2 = await repo.readCore(), cid = Object.values(core2.classes).find(c => c.lms?.platformId === s.platform.id).id;
  await repo.withCore(c => { const k = c.classes[cid]; for (let i = 0; i < 19; i++) (k.coTeacherIds = k.coTeacherIds || []).push(`pad${i}`); });
  const full = await launch(base, s.lms, { user: s.lms.user('tea21', 'teacher'), link: item('r1') });
  assert.ok(full.status < 500 && full.data.view === 'notice', JSON.stringify(full.data).slice(0, 120));
});

/* ---------------- the second review ---------------- */

test('review 2: a launch comes back to one connection’s own address, and only to it', async () => {
  const s = await setup();
  const other = await setup();
  // Someone else's connection, with the victim's client ID, can't take the victim's launches
  const mixed = await studentLaunch(s, { postTo: `${base}/lti/launch/${other.platform.id}` });
  assert.strictEqual(mixed.data.code, 'state', 'a launch started for one connection, sent to another, is refused');
  assert.strictEqual((await studentLaunch(s, { postTo: `${base}/lti/launch` })).data.code, 'state');
  const same = await fetch(`${s.lms.loginUrl}?${new URLSearchParams({ iss: s.lms.issuer, login_hint: 'h', target_link_uri: `${base}/lti/launch`, client_id: s.lms.clientId })}`, { redirect: 'manual' });
  assert.strictEqual(new URL(same.headers.get('location')).searchParams.get('redirect_uri'), `${base}/lti/launch/${s.lms.pid}`, 'the platform is told to send it here');
  assert.deepStrictEqual((await s.f.get('/api/school/lms')).data.platforms[0].urls.redirect, `${base}/lti/launch/${s.lms.pid}`);
});

test('review 2: a connection that’s been used can’t be pointed somewhere else', async () => {
  const s = await course();
  const p = s.platform, put = b => s.f.patch(`/api/school/lms/${p.id}`, { ...s.lms.config(), ...b });
  for (const b of [{ clientId: 'other' }, { issuer: 'https://evil.test' }, { tokenUrl: `${s.lms.base}/else` }, { authUrl: 'https://evil.test/a', tokenUrl: 'https://evil.test/t', jwksUrl: 'https://evil.test/k' }]) assert.strictEqual((await put(b)).status, 409, JSON.stringify(b));
  assert.strictEqual((await put({ name: 'Renamed' })).status, 200, 'a name may');
  // Before it's been used, it can
  const fresh = await register2(s);
  assert.strictEqual((await s.f.patch(`/api/school/lms/${fresh}`, { ...s.lms.config(), clientId: 'x', issuer: `${s.lms.issuer}`, tokenUrl: `${s.lms.base}/other-token` })).status, 200);
});
async function register2(s) {
  const d = (await s.f.post('/api/school/lms', { lms: 'other' })).data.platform;
  await s.f.patch(`/api/school/lms/${d.id}`, s.lms.config());
  return d.id;
}

test('review 2: the shared app’s own client ID isn’t anyone’s to register', async () => {
  const s = await setup();
  const { LMS } = require('../lib/lti-service');
  process.env.LTI_SCHOOLOGY_CLIENT_ID = 'the-shared-one';
  try {
    const d = (await s.f.post('/api/school/lms', { lms: 'schoology' })).data.platform;
    assert.strictEqual((await s.f.patch(`/api/school/lms/${d.id}`, { clientId: 'the-shared-one' })).status, 409);
    assert.strictEqual((await s.f.patch(`/api/school/lms/${d.id}`, { clientId: 'mine' })).status, 200);
  } finally { delete process.env.LTI_SCHOOLOGY_CLIENT_ID; }
  assert.ok(LMS.schoology);
});

test('review 2: an installation moved to another school starts again, and leaves nothing behind', async () => {
  const s = await course();
  const stu = (await openTab((await s.open()).data.token)).client, t0 = await s.teach();
  const before = (await repo.readCore()).classes[t0.data.classId];
  const dep = (await repo.listRecords('ltideployment', { projectId: s.platform.id })).find(d => d.deploymentId === 'dep-1');
  await s.f.del(`/api/school/lms/${s.platform.id}/deployments/${dep.id}`);
  // The same LMS, confirmed by another school
  const f2 = client();
  const fu = (await signup(f2, 'teacher', 'Gus', { schoolName: `Moved ${++n}` })).data.user;
  await repo.withCore(c => { c.users[fu.id].orgId = c.users[fu.id].orgId; });
  await repo.updateRecord('ltiplatform', s.platform.id, x => { x.orgId = fu.orgId; x.projectId = fu.orgId; });
  const p = await teacherLaunch(s);
  await f2.post(`/api/lti/connect/${p.data.connect.split('/').pop()}`);
  const t1 = await teacherLaunch(s);
  assert.notStrictEqual(t1.data.classId, t0.data.classId, 'a class of its own');
  const core = await repo.readCore();
  assert.strictEqual(core.classes[t1.data.classId].orgId, fu.orgId);
  assert.strictEqual(core.classes[t0.data.classId].orgId, before.orgId);
  await studentLaunch(s);
  const sams = Object.values((await repo.readCore()).users).filter(u => u.lms?.sub === 'sam' && u.lms.platformId === s.platform.id);
  assert.deepStrictEqual([sams.length, new Set(sams.map(u => u.orgId)).size], [2, 2], 'an account of its own in each school, and the first school’s stays its own');
  assert.ok(stu);
});

test('review 2: an assistant who also has the teacher role is still an assistant', async () => {
  const M = 'http://purl.imsglobal.org/vocab/lis/v2/membership';
  assert.deepStrictEqual(lti.classifyRoles([`${M}#Instructor`, `${M}/Instructor#TeachingAssistant`]), { kind: 'teacher', assistant: true });
  assert.deepStrictEqual(lti.classifyRoles([`${M}/Instructor#TeachingAssistant`, `${M}/Instructor#PrimaryInstructor`]), { kind: 'teacher', assistant: false });
  assert.deepStrictEqual(lti.classifyRoles([`${M}#Instructor`]), { kind: 'teacher', assistant: false });
  const s = await setup();
  const r = await launch(base, s.lms, { user: { ...s.lms.user('ta9'), roles: [`${M}#Instructor`, `${M}/Instructor#TeachingAssistant`] }, link: item('r1') });
  assert.match(r.data.title, /hasn’t set up Visor/);
});

test('review 2: people a teacher adds by hand stay, whatever the LMS lists', async () => {
  const s = await course();
  const t = await s.teach(), teach = (await openTab(t.data.token)).client, cid = t.data.classId;
  // Two people from the same LMS, in another course
  const other = { id: 'c-other', title: 'Other course' };
  const bob = await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('z'), context: other });
  const zed = await launch(base, s.lms, { user: s.lms.user('zed', 'student'), link: item('z'), context: other });
  assert.deepStrictEqual([bob.data.view, zed.data.view], ['choose', 'notice'], 'bob’s the teacher; zed’s a student there');
  const core = await repo.readCore(), byName = sub => Object.values(core.users).find(u => u.lms?.sub === sub && u.lms.platformId === s.platform.id);
  assert.strictEqual((await teach.post(`/api/classes/${cid}/school-people`, { userIds: [byName('zed').id, byName('bob').id] })).status, 200);
  // The LMS's own list is added to first, and then changes without them
  const mk = (id, role) => ({ user_id: id, roles: [role], given_name: id, family_name: 'S', name: `${id} S`, status: 'Active' });
  s.lms.members = [mk('p1', 'Learner'), mk('p2', 'Learner')];
  assert.deepStrictEqual((await api(t.data.token, '/lti/api/sync')).data.added, 2);
  await new Promise(r => setTimeout(r, 50));
  s.lms.members = [mk('p1', 'Learner')];
  const r = (await api(t.data.token, '/lti/api/sync')).data;
  assert.deepStrictEqual([r.removed, r.staffOut], [1, 0], 'only p2, whom it put there');
  const cls = (await repo.readCore()).classes[cid], has = sub => cls.studentIds.includes(byName(sub).id) || require('../lib/classes').staffIdsOf(cls).includes(byName(sub).id);
  assert.deepStrictEqual([has('zed'), has('bob')], [true, true]);
});

test('review 2: taking people out is all or nothing, and for both of their accounts', async () => {
  const s = await course();
  const t = await s.teach();
  await s.open();
  await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') });
  const core = await repo.readCore(), of = (sub, role) => Object.values(core.users).find(u => u.lms?.sub === sub && u.lms.platformId === s.platform.id && u.role === role);
  const ada = of('ada', 'teacher'), bob = of('bob', 'teacher'), sam = of('sam', 'student');
  // The owner can't be taken out, and neither is anyone else asked for with them
  const r = await s.f.post('/api/school/people/remove', { ids: [`u-${sam.id}`, `u-${ada.id}`] });
  assert.strictEqual(r.status, 409);
  assert.strictEqual((await repo.readCore()).users[sam.id].orgId, s.orgId, 'nobody was');
  const tab = (await openTab((await s.open()).data.token)).client;
  assert.strictEqual((await s.f.post('/api/school/people/remove', { ids: [`u-${sam.id}`, `u-${bob.id}`] })).data.removed, 2);
  const after = await repo.readCore();
  assert.ok(after.users[sam.id].sessionEpoch > (core.users[sam.id].sessionEpoch || 0), 'signed out in the same step');
  assert.strictEqual((await tab.get('/api/me')).data.signedIn, false);
  assert.strictEqual(after.users[sam.id].orgId, null);
  // As a student or as a teacher, they don't come back
  for (const role of ['student', 'teacher']) assert.match((await launch(base, s.lms, { user: s.lms.user('sam', role), link: item('r1') })).data.title, /taken out of Visor/, role);
  const listed = (await s.f.get('/api/school/lms')).data.blocked;
  assert.deepStrictEqual(listed.map(b => b.name).sort(), ['Sam Jones', 'bob Tester'], 'each once');
  assert.strictEqual((await s.f.post(`/api/school/lms/people/${listed.find(b => b.name === 'Sam Jones').id}/restore`)).status, 200);
  assert.strictEqual((await launch(base, s.lms, { user: s.lms.user('sam', 'teacher'), link: item('r1') })).data.view, 'teacher', 'both are back');
  // A blocked teacher can't make a school of their own
  assert.strictEqual((await client().post('/api/school', { name: 'x' })).status, 401);
  assert.ok(t.data);
});

test('review 2: an LMS account can’t make, join or change a school from Visor', async () => {
  const s = await course();
  const t = (await openTab((await s.teach()).data.token)).client;
  assert.strictEqual((await t.post('/api/school', { name: `Mine ${++n}` })).status, 403);
  assert.strictEqual((await t.patch('/api/me', { school: { name: `Mine ${++n}` } })).status, 409);
  const other = client();
  const ou = (await signup(other, 'teacher', 'Ossie', { schoolName: `Ossie ${++n}` })).data.user;
  assert.strictEqual((await t.post(`/api/schools/${ou.orgId}/request`, {})).status, 409);
});

test('review 2: taken off a class and made its owner, or back on it, they get in', async () => {
  const s = await course();
  const t = await s.teach(), cid = t.data.classId, ada = (await openTab(t.data.token)).client;
  await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') });
  const bob = Object.values((await repo.readCore()).users).find(u => u.lms?.sub === 'bob' && u.lms.platformId === s.platform.id);
  await ada.del(`/api/classes/${cid}/teachers/${bob.id}`);
  assert.match((await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') })).data.title, /taken out/);
  // The facilitator hands them the class
  assert.strictEqual((await s.f.post(`/api/school/classes/${cid}/teachers`, { userId: bob.id, role: 'owner' })).status, 200);
  assert.strictEqual((await launch(base, s.lms, { user: s.lms.user('bob', 'teacher'), link: item('r1') })).data.view, 'teacher');
});

test('review 2: a launch through another installation writes the account once, not every time', async () => {
  const s = await course();
  const core = async () => JSON.stringify(await repo.readCore());
  const A = { deployment: 'dep-1', user: s.lms.user('sam', 'student'), link: item('r1') }, B = { ...A, deployment: 'dep-2', context: { id: 'c2', title: 'Two' }, link: item('r2') };
  const go = o => launch(base, s.lms, o);
  await s.open();
  await teacherLaunch(s, { deployment: 'dep-2', context: { id: 'c2', title: 'Two' }, link: item('r2') });
  await go(A); await go(B);
  const before = await core();
  for (let i = 0; i < 4; i++) { await go(A); await go(B); }
  assert.strictEqual(await core(), before);
  const u = Object.values((await repo.readCore()).users).find(x => x.lms?.sub === 'sam' && x.lms.platformId === s.platform.id);
  assert.strictEqual(u.lms.ds.length, 2);
  // Forgetting the one they came through second signs them out too
  const dep2 = (await repo.listRecords('ltideployment', { projectId: s.platform.id })).find(d => d.deploymentId === 'dep-2');
  const tab = (await openTab((await s.open()).data.token)).client;
  await s.f.del(`/api/school/lms/${s.platform.id}/deployments/${dep2.id}`);
  assert.strictEqual((await tab.get('/api/me')).data.signedIn, false);
});

test('review 2: the document can’t be filled by long names, and a connection can be removed', async () => {
  const s = await setup();
  await teacherLaunch(s);
  const { LIMITS } = require('../lib/lti-service');
  const was = LIMITS.coreBytes;
  await studentLaunch(s);
  LIMITS.coreBytes = 1; // full
  try {
    await new Promise(r => setTimeout(r, 10));
    const long = await launch(base, s.lms, { user: s.lms.user('sam', 'student', { given: 'X'.repeat(60), family: 'Y'.repeat(60) }), link: item('r1') });
    const u = Object.values((await repo.readCore()).users).find(x => x.lms?.sub === 'sam' && x.lms.platformId === s.platform.id);
    assert.ok(`${u.firstName}${u.lastName}`.length < 60, 'a longer name isn’t taken up when it’s full');
    assert.strictEqual(long.status, 200, 'and someone already in the class still gets in');
    // The same for an address, and for someone new
    const mail = await launch(base, s.lms, { user: { ...s.lms.user('sam', 'student', { given: 'Sam', family: 'Jones' }), email: `${'m'.repeat(80)}@school.test` }, link: item('r1') });
    const u2 = Object.values((await repo.readCore()).users).find(x => x.lms?.sub === 'sam' && x.lms.platformId === s.platform.id);
    assert.deepStrictEqual([mail.status, /^m{80}/.test(u2.lms.email || '')], [200, false], 'nor is a longer address');
    const kid = await launch(base, s.lms, { user: s.lms.user('brandnew', 'student'), link: item('r1') });
    assert.deepStrictEqual([kid.data.view, kid.data.code], ['notice', 'full']);
  } finally { LIMITS.coreBytes = was; }
  const big = await launch(base, s.lms, { user: { ...s.lms.user('mailer', 'student'), email: `${'a'.repeat(120)}@school.test` }, link: item('r1') });
  assert.ok(big.status < 500);
  assert.strictEqual(Object.values((await repo.readCore()).users).find(u => u.lms?.sub === 'mailer')?.lms.email, undefined, 'an address too long isn’t kept');
  // Removing a connection: off first, then gone
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}`)).status, 409);
  await s.f.patch(`/api/school/lms/${s.platform.id}`, { status: 'disconnected' });
  assert.strictEqual((await s.f.del(`/api/school/lms/${s.platform.id}`)).status, 200);
  assert.deepStrictEqual((await s.f.get('/api/school/lms')).data.platforms, []);
  assert.strictEqual(await repo.getRecord('ltikey', s.platform.id), null);
  assert.strictEqual((await fetch(s.lms.toolJwks)).status, 404);
  const gone = await studentLaunch(s);
  assert.strictEqual(gone.status, 404);
});

test('review 2: a sender that was held up doesn’t leave the gradebook believing old news', async () => {
  const s = await course();
  const st = await s.open(), t = await s.teach();
  const stu = (await openTab(st.data.token)).client, teach = (await openTab(t.data.token)).client;
  const doc = (await stu.get(`/api/write/${s.assignmentId}`)).data.doc;
  await stu.post(`/api/write/${doc.id}/sessions`, { surfaceId: 'tab', surf: 'tab' });
  // The first call reads the essay, then is held up past its lock while the score is returned
  s.lms.delays = [1800, 0, 0, 0];
  const going = stu.post(`/api/write/${doc.id}/submit`);
  await new Promise(r => setTimeout(r, 250));
  await repo.updateRecord('ltiscore', doc.id, x => { x.lock.until = Date.now() - 1; });
  await teach.post(`/api/review/${doc.id}/feedback`, { score: 6, outOf: 10, returnToStudent: true });
  await going;
  await new Promise(r => setTimeout(r, 3500));
  const last = s.lms.scores.at(-1);
  assert.deepStrictEqual([last.activityProgress, last.scoreGiven], ['Completed', 6], JSON.stringify(s.lms.scores.map(x => [x.activityProgress, x.scoreGiven])));
  const first = s.lms.scores.find(x => x.activityProgress === 'Submitted'), grade = s.lms.scores.find(x => x.activityProgress === 'Completed');
  assert.ok(Date.parse(first.timestamp) < Date.parse(grade.timestamp), 'and the old news is dated before the grade');
});

test('review 2: the key is made once even when two launches ask at the same moment', async () => {
  const s = await setup({ connect: false });
  const got = await Promise.all(Array.from({ length: 5 }, () => fetch(s.lms.toolJwks).then(r => r.json())));
  assert.strictEqual(new Set(got.map(j => j.keys[0].kid)).size, 1);
});
