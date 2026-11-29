// The LTI records on Firestore (a stand-in for it), where a transaction can run its
// function more than once. Nothing here reaches the internet.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadFirestoreRepo } = require('./helpers/fakeFirebase');
const { sign, verify } = require('../lib/session');
const { createLti } = require('../lib/lti-service');
const lti = require('../lib/lti');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
function make() {
  const { repo } = loadFirestoreRepo();
  const svc = createLti({
    repo, sign, verify, getSecret: async () => 'test-secret', siteUrl: () => 'https://visor.test', HttpError,
    fullName: u => `${u.firstName} ${u.lastName}`, classMaterials: async () => ({ folders: [], assignments: [] }), termForClass: () => 't1', endClassSessions: async () => {}
  });
  return { repo, svc };
}
const launchOf = (sub, kind, over = {}) => ({
  type: lti.MESSAGES.RESOURCE, sub, deploymentId: 'd1', targetLinkUri: 'https://visor.test/lti/launch', roles: { kind, assistant: false }, given: sub, family: 'T', name: `${sub} T`, email: `${sub}@school.test`,
  context: { id: 'c1', title: 'English', label: '' }, link: { id: 'r1', title: 'Essay' }, custom: {}, platform: { guid: 'g1', name: 'Sch', family: '' }, ags: null, nrps: null, deep: null, ...over
});

test('firestore: the key is made once, even when asked for at the same moment', async () => {
  const { repo, svc } = make();
  const all = await Promise.all(Array.from({ length: 6 }, () => svc.toolKeys('p1')));
  assert.strictEqual(new Set(all.map(k => k.keys[0].kid)).size, 1);
  assert.strictEqual(new Set(all.map(k => k.idSecret)).size, 1);
  assert.strictEqual((await repo.listRecords('ltikey', {})).length, 1);
});

test('firestore: a nonce works once, however many times it is tried at once', async () => {
  const { svc } = make();
  const p = { id: 'p1' };
  const results = await Promise.all(Array.from({ length: 8 }, () => svc.useNonce(p, 'n1')));
  assert.strictEqual(results.filter(Boolean).length, 1);
  assert.strictEqual(await svc.useNonce(p, 'n1'), false);
  assert.strictEqual(await svc.useNonce(p, 'n2'), true);
  assert.strictEqual(await svc.useNonce({ id: 'p2' }, 'n1'), true, 'another platform’s nonce is another nonce');
});

test('firestore: a whole class opening Visor at once makes one class and one account each', async () => {
  const { repo, svc } = make();
  const platform = { id: 'pa', orgId: 'o1', lms: 'other', name: 'Sch', status: 'active' };
  await repo.putRecord('ltiplatform', platform);
  await repo.withCore(c => { c.orgs.o1 = { id: 'o1', name: 'School', facilitatorIds: ['f'] }; });
  // Linked the way a facilitator does it
  const pending = await svc.openLaunch(platform, launchOf('t', 'teacher'));
  assert.strictEqual(pending.view, 'pending');
  await svc.linkDeployment(pending.dep.id, 'o1', 'f');
  const teacher = await svc.openLaunch(platform, launchOf('t', 'teacher'));
  assert.strictEqual(teacher.view, 'open');
  const students = await Promise.all(Array.from({ length: 30 }, (_, i) => svc.openLaunch(platform, launchOf(`s${i}`, 'student'))));
  assert.ok(students.every(s => s.view === 'open' && s.cls.id === teacher.cls.id));
  const core = await repo.readCore();
  assert.deepStrictEqual([Object.keys(core.classes).length, core.classes[teacher.cls.id].studentIds.length, Object.keys(core.users).length], [1, 30, 31]);
  assert.strictEqual((await repo.listRecords('lticontext', {})).length, 1);
  // Coming back changes nothing
  const before = JSON.stringify(await repo.readCore());
  await Promise.all([svc.openLaunch(platform, launchOf('s1', 'student')), svc.openLaunch(platform, launchOf('t', 'teacher'))]);
  assert.strictEqual(JSON.stringify(await repo.readCore()), before);
});

test('firestore: a score is told once, and kept for later when it can’t be', async () => {
  const { repo, svc } = make();
  const platform = { id: 'pb', orgId: 'o1', lms: 'other', name: 'Sch', status: 'active', tokenUrl: 'https://lms.test/t', clientId: 'c2' };
  await repo.putRecord('ltiplatform', platform);
  await repo.withCore(c => { c.users.u1 = { id: 'u1', firstName: 'A', lastName: 'B', role: 'student', lms: { platformId: platform.id, sub: 'sam' } }; c.classes.k1 = { id: 'k1', orgId: 'o1', studentIds: ['u1'] }; });
  await repo.putRecord('ltideployment', { id: 'dp1', platformId: platform.id, orgId: 'o1', status: 'linked' });
  await repo.putRecord('assignment', { id: 'a1', classId: 'k1', lmsPoints: 50 });
  await repo.putRecord('ltilink', { id: 'l1', platformId: platform.id, depId: 'dp1', assignmentId: 'a1', classId: 'k1', lineitem: 'https://lms.test/li', canScore: true });
  await repo.putRecord('doc', { id: 'd1', assignmentId: 'a1', classId: 'k1', studentId: 'u1', status: 'submitted' });
  let posts = 0, fail = false;
  svc.services.postScore = async () => { posts++; if (fail) throw new Error('down'); };
  await svc.docChanged('d1');
  await svc.docChanged('d1');
  assert.strictEqual(posts, 1);
  assert.strictEqual((await repo.getRecord('ltiscore', 'd1')).status, 'sent');
  fail = true;
  await repo.updateRecord('doc', 'd1', d => { d.status = 'returned'; d.feedback = { score: 45, outOf: 50 }; });
  await svc.docChanged('d1');
  const waiting = await repo.getRecord('ltiscore', 'd1'), col = waiting.columns.l1;
  assert.deepStrictEqual([waiting.status, col.attempts, col.error, col.sent.activity], ['failed', 1, 'down', 'Submitted']);
  fail = false;
  assert.deepStrictEqual(await svc.resend('a1'), { tried: 1, sent: 1 });
  assert.strictEqual((await repo.getRecord('ltiscore', 'd1')).status, 'sent');
});

test('firestore: what’s told is dated when the essay was read, not when it was sent', async () => {
  const { repo, svc } = make();
  await repo.putRecord('ltiplatform', { id: 'pc', orgId: 'o1', status: 'active' });
  await repo.withCore(c => { c.users.u1 = { id: 'u1', firstName: 'A', lastName: 'B', role: 'student', lms: { platformId: 'pc', sub: 'sam' } }; c.classes.k1 = { id: 'k1', orgId: 'o1', studentIds: ['u1'] }; });
  await repo.putRecord('ltideployment', { id: 'dp1', platformId: 'pc', orgId: 'o1', status: 'linked' });
  await repo.putRecord('assignment', { id: 'a1', classId: 'k1', lmsPoints: 50 });
  await repo.putRecord('ltilink', { id: 'l1', platformId: 'pc', depId: 'dp1', assignmentId: 'a1', classId: 'k1', lineitem: 'https://lms.test/li', canScore: true });
  await repo.putRecord('doc', { id: 'd1', assignmentId: 'a1', classId: 'k1', studentId: 'u1', status: 'submitted' });
  // The call stalls after reading the essay: Cloud Run can stop it here
  const list = repo.listRecords, posted = [];
  let links = 0; // (the first look only decides whether there's anything to do)
  repo.listRecords = async (kind, ...rest) => { const out = await list(kind, ...rest); if (kind === 'ltilink' && ++links === 2) await new Promise(r => setTimeout(r, 500)); return out; };
  svc.services.postScore = async (platform, lineitem, score) => { posted.push({ at: score.at, now: Date.now() }); };
  await svc.docChanged('d1', { wait: 5000 });
  repo.listRecords = list;
  assert.ok(posted.length === 1 && posted[0].now - posted[0].at >= 450, `sent ${posted[0]?.now - posted[0]?.at} ms after the essay was read`);
});
