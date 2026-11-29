// The LTI protocol on its own: keys, signed launches, roles, deep linking answers,
// and the services. Nothing here reaches the internet.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const lti = require('../lib/lti');
const ltiHttp = require('../lib/lti-http');
const { R } = require('./helpers/fake-lms');
const { nameFor, standing, secretId, deploymentKey, contextKey, linkKey } = require('../lib/lti-service');
const { checkSignature } = lti;

const CL = lti.CLAIM;
const platform = { id: 'p1', issuer: 'https://lms.test', clientId: 'client-1', authUrl: 'https://lms.test/auth', tokenUrl: 'https://lms.test/token', jwksUrl: 'https://lms.test/jwks' };
const key = lti.newKey();
const keyFor = async () => key.publicJwk;
const base = over => ({ iss: platform.issuer, aud: platform.clientId, sub: 'user-1', nonce: 'n1', exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), [CL.version]: '1.3.0', [CL.messageType]: lti.MESSAGES.RESOURCE, [CL.deploymentId]: 'd1', [CL.targetLinkUri]: 'https://visor.test/lti/launch', [CL.roles]: R.teacher, ...over });
const check = (claims, opts = {}) => lti.checkLaunch({ idToken: lti.signJwt(claims, opts.key || key), platform, nonce: 'n1', keyFor, ...opts });
const refuses = (claims, code, opts) => assert.rejects(() => check(claims, opts), e => e instanceof lti.LtiError && e.code === code);

test('a good launch is accepted, and its claims come back', async () => {
  const c = await check(base());
  assert.strictEqual(c.sub, 'user-1');
  assert.strictEqual((await check(base({ aud: ['client-1'] }))).sub, 'user-1');
  assert.strictEqual((await check(base({ aud: ['client-1', 'other'], azp: 'client-1' }))).sub, 'user-1');
});

test('a launch that isn’t right is refused, and says which part', async () => {
  await refuses(base({ iss: 'https://evil.test' }), 'iss');
  await refuses(base({ aud: 'someone-else' }), 'aud');
  await refuses(base({ aud: ['client-1', 'other'] }), 'azp');
  await refuses(base({ azp: 'someone-else' }), 'azp');
  await refuses(base({ nonce: 'other' }), 'nonce');
  await refuses(base({ nonce: undefined }), 'nonce');
  await refuses(base({ exp: Math.floor(Date.now() / 1000) - 3600 }), 'expired');
  await refuses(base({ iat: Math.floor(Date.now() / 1000) - 3600 }), 'iat');
  await refuses(base({ iat: Math.floor(Date.now() / 1000) + 3600 }), 'iat');
  await refuses(base({ [CL.version]: '1.1' }), 'version');
  await refuses(base({ [CL.messageType]: 'Other' }), 'message');
  await refuses(base({ [CL.deploymentId]: '' }), 'deployment');
  await refuses(base({ sub: undefined }), 'anonymous');
  await refuses(base({ sub: 'x'.repeat(300) }), 'anonymous');
  await refuses(base(), 'signature', { key: lti.newKey() });
});

test('a token with no signature, the wrong algorithm or junk in it is refused', async () => {
  const make = (head, body) => `${Buffer.from(JSON.stringify(head)).toString('base64url')}.${Buffer.from(JSON.stringify(body)).toString('base64url')}.`;
  const none = make({ alg: 'none', kid: key.kid }, base());
  await assert.rejects(() => lti.checkLaunch({ idToken: none, platform, nonce: 'n1', keyFor }), e => e.code === 'alg');
  const hs = `${make({ alg: 'HS256', kid: key.kid }, base())}${Buffer.from('x').toString('base64url')}`;
  await assert.rejects(() => lti.checkLaunch({ idToken: hs, platform, nonce: 'n1', keyFor }), e => e.code === 'alg');
  for (const bad of ['', 'abc', 'a.b.c', 'x'.repeat(70000), null, undefined, 42]) await assert.rejects(() => lti.checkLaunch({ idToken: bad, platform, nonce: 'n1', keyFor }), e => e.code === 'token');
});

test('a key too weak to trust isn’t used', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  const jwk = publicKey.export({ format: 'jwk' }), body = 'a.b';
  const sig = crypto.sign('RSA-SHA256', Buffer.from(body), privateKey);
  assert.strictEqual(checkSignature({ signed: body, signature: sig }, jwk), false);
  assert.strictEqual(checkSignature({ signed: body, signature: sig }, { kty: 'oct', k: 'x' }), false);
  assert.strictEqual(checkSignature({ signed: body, signature: sig }, null), false);
});

test('public keys are kept, refetched for an unknown one, and not hammered', async () => {
  let calls = 0, t = 1000000, list = [key.publicJwk];
  const store = lti.keyStore({ getJson: async () => { calls++; return { data: { keys: list } }; }, now: () => t });
  assert.strictEqual((await store(platform, key.kid)).kid, key.kid);
  await store(platform, key.kid);
  assert.strictEqual(calls, 1);
  const second = lti.newKey();
  await assert.rejects(() => store(platform, second.kid), e => e.code === 'unknown-key');
  await assert.rejects(() => store(platform, second.kid), e => e.code === 'unknown-key');
  assert.strictEqual(calls, 1, 'an unknown key isn’t looked for again while the list is fresh');
  t += 61000;
  await assert.rejects(() => store(platform, second.kid), e => e.code === 'unknown-key');
  await assert.rejects(() => store(platform, second.kid), e => e.code === 'unknown-key');
  assert.strictEqual(calls, 2, 'and then once a minute at most');
  t += 61000; list = [key.publicJwk, second.publicJwk];
  assert.strictEqual((await store(platform, second.kid)).kid, second.kid, 'a rotated key is found');
  // An unreachable platform still works from what was kept
  t += 2 * 3600e3;
  let down = true;
  const flaky = lti.keyStore({ getJson: async () => { if (down && calls > 99) throw new Error('down'); calls++; return { data: { keys: list } }; }, now: () => t });
  await flaky(platform, key.kid);
  calls = 100; t += 2 * 3600e3;
  assert.strictEqual((await flaky(platform, key.kid)).kid, key.kid, 'the old list is used while it can’t be reached');
  await assert.rejects(() => flaky({ ...platform, jwksUrl: 'https://lms.test/other' }, key.kid), e => e.code === 'keys');
});

test('roles: the course decides, not the institution', () => {
  const kind = r => lti.classifyRoles(r).kind;
  assert.deepStrictEqual(lti.classifyRoles(R.teacher), { kind: 'teacher', assistant: false });
  assert.strictEqual(kind(R.student), 'student');
  assert.deepStrictEqual(lti.classifyRoles(R.ta), { kind: 'teacher', assistant: true });
  assert.strictEqual(kind(['http://purl.imsglobal.org/vocab/lis/v2/membership/Learner#Instructor']), 'student', 'the part before # is what it’s a kind of');
  assert.deepStrictEqual(lti.classifyRoles(['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator', 'http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor']), { kind: 'teacher', assistant: false, admin: true });
  assert.strictEqual(kind(R.mentor), 'mentor');
  assert.strictEqual(kind(R.admin), 'admin');
  assert.deepStrictEqual(lti.classifyRoles(['http://purl.imsglobal.org/vocab/lis/v2/membership#ContentDeveloper']), { kind: 'teacher', assistant: true });
  assert.strictEqual(kind(['Learner']), 'student', 'short names, as a class list may send them');
  assert.strictEqual(kind(['Instructor']), 'teacher');
  assert.strictEqual(kind(['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Student', 'http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator']), 'admin', 'being a student somewhere doesn’t make you one here');
  assert.strictEqual(kind(['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Faculty']), 'unknown');
  assert.strictEqual(kind([]), 'unknown');
  assert.strictEqual(kind('Instructor'), 'unknown');
  assert.strictEqual(kind([null, 5, {}]), 'unknown');
});

test('what a launch says is read, trimmed, and nothing else', () => {
  const l = lti.readLaunch(base({ given_name: '  Alex ', family_name: 'Adams', name: 'x'.repeat(500), email: 'Alex@School.Test', [CL.context]: { id: 'c1', title: ' English   10 ' }, [CL.resourceLink]: { id: 'r1', title: 'Essay' }, [CL.custom]: { Visor_Assignment: 'a1', Num: 5 }, [CL.toolPlatform]: { guid: 'g' }, [CL.ags]: { lineitem: 'https://lms.test/li/1', scope: ['s', 5] }, [CL.nrps]: { context_memberships_url: 'https://lms.test/m' } }));
  assert.deepStrictEqual([l.given, l.family, l.name.length, l.email], ['Alex', 'Adams', 120, 'alex@school.test']);
  assert.deepStrictEqual(l.context, { id: 'c1', title: 'English 10', label: '' });
  assert.strictEqual(l.custom.visor_assignment, 'a1', 'names lose their capitals, as Schoology does');
  assert.strictEqual(l.custom.num, undefined, 'only text');
  assert.deepStrictEqual(l.ags, { lineitem: 'https://lms.test/li/1', scopes: ['s'] });
  assert.deepStrictEqual(lti.readLaunch(base({ email: 'not an email' })).email, '');
  const bare = lti.readLaunch(base({ [CL.context]: 'x', [CL.resourceLink]: null, [CL.ags]: [] }));
  assert.deepStrictEqual([bare.context, bare.link, bare.ags, bare.nrps, bare.deep], [null, null, null, null, null]);
});

test('a sign-in address carries everything, and a platform’s own query', () => {
  const u = new URL(lti.loginUrl({ ...platform, authUrl: 'https://lms.test/auth?org=5' }, { loginHint: 'h', messageHint: 'm', redirectUri: 'https://visor.test/lti/launch', state: 's', nonce: 'n' }));
  assert.deepStrictEqual(Object.fromEntries(u.searchParams), { org: '5', scope: 'openid', response_type: 'id_token', response_mode: 'form_post', prompt: 'none', client_id: 'client-1', redirect_uri: 'https://visor.test/lti/launch', login_hint: 'h', lti_message_hint: 'm', state: 's', nonce: 'n' });
});

test('deep linking answers are signed for the platform, with the assignment in them', () => {
  const item = lti.contentItem({ title: 'Essay', url: 'https://visor.test/lti/launch', points: 50, dueAt: '2026-12-01T00:00:00.000Z', custom: { visor_assignment: 'a1' } });
  assert.deepStrictEqual(item.lineItem, { label: 'Essay', scoreMaximum: 50, resourceId: 'a1', tag: 'visor-assignment' });
  assert.deepStrictEqual(item.submission, { endDateTime: '2026-12-01T00:00:00.000Z' });
  assert.strictEqual(lti.contentItem({ title: 'D', url: 'u', lineItem: false }).lineItem, undefined);
  const jwt = lti.decodeJwt(lti.deepLinkJwt({ platform, deploymentId: 'd1', data: 'opaque', items: [item], key }));
  assert.ok(checkSignature(jwt, key.publicJwk));
  const c = jwt.payload;
  assert.deepStrictEqual([c.iss, c.aud, c[CL.messageType], c[CL.deploymentId], c[CL.dlData]], ['client-1', ['https://lms.test'], 'LtiDeepLinkingResponse', 'd1', 'opaque']);
  assert.strictEqual(c[CL.dlContentItems].length, 1);
  assert.ok(c.exp - c.iat <= 300);
});

test('the site’s addresses may not be ones a server shouldn’t reach', () => {
  const bad = ['http://lms.test/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/x', 'https://10.0.0.1/', 'https://u:p@lms.test/x', 'https://lms.test:8443/x', 'https://metadata.google.internal/x', 'https://intranet/x', 'ftp://lms.test/x', 'not a url', ''];
  for (const u of bad) assert.throws(() => ltiHttp.checkUrl(u), ltiHttp.LtiHttpError, u);
  assert.strictEqual(ltiHttp.checkUrl('https://lti-service.svc.schoology.com/x').hostname, 'lti-service.svc.schoology.com');
  assert.strictEqual(ltiHttp.checkUrl('http://127.0.0.1:5000/x', true).port, '5000', 'tests may');
});

test('a request can’t be redirected, and answers have a size limit', async () => {
  const http = require('http');
  const s = http.createServer((req, res) => { if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(5000)); } else { res.writeHead(302, { Location: 'http://127.0.0.1:1/' }); res.end(); } });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}`;
  try {
    await assert.rejects(() => ltiHttp.request(`${at}/r`, { allowPrivate: true }), /redirect/);
    await assert.rejects(() => ltiHttp.request(`${at}/big`, { allowPrivate: true, maxBytes: 1000 }), /too big/);
    await assert.rejects(() => ltiHttp.request(`${at}/r`), /scheme/, 'and never over http outside tests');
  } finally { s.close(); }
});

test('what a student’s work says, as the gradebook is told it', () => {
  const s = standing;
  assert.deepStrictEqual(s({ status: 'submitted' }), { activity: 'Submitted', grading: 'PendingManual' });
  assert.deepStrictEqual(s({ status: 'returned', feedback: { score: 43, outOf: 50 } }), { activity: 'Completed', grading: 'FullyGraded', given: 43, max: 50 });
  assert.deepStrictEqual(s({ status: 'returned', feedback: { score: 88, outOf: null } }, 90), { activity: 'Completed', grading: 'FullyGraded', given: 88, max: 90 }, 'out of the assignment’s points if the teacher didn’t say');
  assert.deepStrictEqual(s({ status: 'returned', feedback: { score: 0, outOf: 10 } }), { activity: 'Completed', grading: 'FullyGraded', given: 0, max: 10 }, 'a zero is a score');
  assert.deepStrictEqual(s({ status: 'returned', feedback: { score: null } }), { activity: 'Completed', grading: 'NotReady' });
  assert.strictEqual(s({ status: 'returned', reopened: true, feedback: { score: 9 } }), null, 'a reopened essay keeps the grade it has');
  assert.strictEqual(s({ status: 'in-progress' }), null);
  assert.deepStrictEqual(s({ status: 'in-progress' }, 100, { activity: 'Submitted' }), { activity: 'InProgress', grading: 'NotReady' }, 'taken back');
  assert.strictEqual(s({ status: 'in-progress' }, 100, { activity: 'Completed' }), null);
});

test('the class list stops at its limit, even inside one page', async () => {
  const page = { members: Array.from({ length: 50 }, (_, i) => ({ user_id: `u${i}`, roles: ['Learner'] })) };
  let calls = 0;
  const svc = lti.services({ http: { json: async (url, o) => { calls++; return url === 'https://t' ? { data: { access_token: 'x', expires_in: 3600 }, headers: {} } : { data: page, headers: { link: '<https://m/2>; rel="next"' } }; } }, getKey: async () => key });
  const r = await svc.members({ id: 'p', clientId: 'c', tokenUrl: 'https://t' }, 'https://m/1', { limit: 30 });
  assert.deepStrictEqual([r.members.length, r.complete], [30, false]);
  const pinned = await svc.members({ id: 'p', clientId: 'c', tokenUrl: 'https://t' }, 'https://m/1', { limit: 5000 });
  assert.ok(pinned.members.length <= 50 * 20, 'and the pages are counted');
  const away = lti.services({ http: { json: async url => (url === 'https://t' ? { data: { access_token: 'x' }, headers: {} } : { data: page, headers: { link: '<https://evil.test/2>; rel="next"' } }) }, getKey: async () => key });
  assert.deepStrictEqual((await away.members({ id: 'p', clientId: 'c', tokenUrl: 'https://t' }, 'https://m/1')).complete, false, 'another host is never followed');
});

test('names, with what the platform gives', () => {
  assert.deepStrictEqual(nameFor({ sub: 's', given: 'Alex', family: 'Adams' }, 'student'), { firstName: 'Alex', lastName: 'Adams', named: true });
  assert.deepStrictEqual(nameFor({ sub: 's', name: 'Ana María López' }, 'student'), { firstName: 'Ana María', lastName: 'López', named: true });
  assert.deepStrictEqual(nameFor({ sub: 's', name: 'Cher' }, 'student'), { firstName: 'Cher', lastName: '', named: true });
  const none = nameFor({ sub: 's' }, 'teacher');
  assert.strictEqual(none.named, false);
  assert.match(`${none.firstName} ${none.lastName}`, /^Teacher #[0-9a-f]{4}$/);
});

test('ids come from a secret and the person, so the same launch makes the same account', () => {
  const a = secretId('s1', 'lti-user', 'u', 'student');
  assert.strictEqual(a, secretId('s1', 'lti-user', 'u', 'student'));
  assert.notStrictEqual(a, secretId('s1', 'lti-user', 'u', 'teacher'), 'a student account and a teacher account are two');
  assert.notStrictEqual(a, secretId('s2', 'lti-user', 'u', 'student'), 'another connection’s user 1 is another person, and neither can be worked out');
  assert.notStrictEqual(secretId('s', 'k', 'a', 'bc'), secretId('s', 'k', 'ab', 'c'), 'parts can’t run into each other');
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notStrictEqual(deploymentKey('p', 'd'), contextKey('p', 'd', ''));
  assert.notStrictEqual(linkKey('p', 'd', 'c1', 'l'), linkKey('p', 'd', 'c', '1l'));
});
