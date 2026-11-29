// Visor as an LTI tool: the part that knows about Visor. lib/lti.js is the
// protocol (launches, signed messages, the gradebook and class list services) and
// lib/lti-pages.js draws the pages that show inside the platform's frame.
//
// How it fits together
//   A platform (Schoology, Canvas, …) is registered by a school's facilitator. Each
//   registration is its own: its own login address (/lti/login/<id>), its own
//   signing key and key address (/lti/jwks/<id>), and it works for that school and
//   no other. Nothing is looked up by a client ID, so registering someone else's
//   client ID gets nothing: their LMS never calls our address for it, and a key of
//   ours it doesn't publish is no use to its gradebook.
//
//   Records
//     ltikey        a registration's signing key (its public half is /lti/jwks/<id>)
//                   and the secret its account ids are made with
//     ltiplatform   a registration, owned by a school (or shared, from the environment)
//     ltideployment an installation of Visor in that platform. A facilitator links
//                   it to their school once, with a code shown inside the platform.
//     lticontext    a course in that platform, and the Visor class it became
//     ltilink       an item in a course, and the assignment it opens
//     ltiscore      what a student's work says now, and what each gradebook column
//                   was told
//     ltideep, lticode, ltinonce, ltidiag   short-lived, or for whoever sets it up
//
//   Accounts are made by launching. They belong to the platform, not to an email
//   address: the account's id comes from a secret, the platform and the person's id
//   there, it has no password and no sign-in email, and it's never matched to
//   another account by email. (An email the platform sends is kept only to show to
//   the class's teachers: what a school's platform says about an address isn't proof
//   of anything.) Someone who studies in one course and teaches another has two.
//
//   Being in a linked school's platform counts as being in the school, the same
//   way an invite from its facilitator does. A facilitator or teacher who takes
//   someone out of a school or class here stays in charge of that: launching again
//   doesn't put them back.
//
// Nothing here uses the sign-in cookie inside the frame, where browsers block it.
// The pages carry a short-lived token instead; Visor itself opens in its own tab.
'use strict';
const crypto = require('crypto');
const zlib = require('zlib');
const lti = require('./lti');
const ltiHttp = require('./lti-http');
const classesLib = require('./classes');
const assignmentsLib = require('./assignments');
const materials = require('./materials');
const { IS_PROD } = require('./platform');

const { LtiError } = lti;
const now = () => new Date().toISOString();
const HOUR = 36e5, DAY = 864e5;
const own = (obj, key) => (key != null && Object.prototype.hasOwnProperty.call(obj, String(key)) ? obj[String(key)] : undefined);
const oneLine = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const STATE_MS = 10 * 60 * 1000, PAGE_MS = HOUR, CODE_DAYS = 7;
const PURPOSE = { state: 'lti-state', page: 'lti-page' };
const SHARED = 'shared-schoology';
// How much of one school's people Visor will hold, and how full the document every
// account lives in may get (it can hold 1,000 KB) before launches stop making more
const LIMITS = { deployments: 200, classSync: 400, perPlatform: 4000, coreBytes: 850 * 1024, emailMax: 100 };

/* ---------------- platforms Visor knows ---------------- */

// Schoology's addresses are the same for every school. Others are typed in.
const LMS = {
  schoology: {
    label: 'Schoology', issuer: 'https://schoology.schoology.com',
    authUrl: 'https://lti-service.svc.schoology.com/lti-service/authorize-redirect',
    tokenUrl: 'https://lti-service.svc.schoology.com/lti-service/access-token',
    jwksUrl: 'https://lti-service.svc.schoology.com/lti-service/.well-known/jwks'
  },
  other: { label: 'Other LTI 1.3 platform' }
};

const key40 = (...parts) => sha(parts.join('\u0000')).slice(0, 40);
const deploymentKey = (pid, deploymentId) => key40('deployment', pid, deploymentId);
const contextKey = (pid, deploymentId, contextId) => key40('context', pid, deploymentId, contextId);
const linkKey = (pid, deploymentId, contextId, linkId) => key40('link', pid, deploymentId, contextId, linkId);
// A uuid-shaped id made with a secret only the server has, so it can't be worked out
// from what's public, and the same person always gets the same one
const secretId = (secret, kind, ...parts) => {
  const h = crypto.createHmac('sha256', secret).update([kind, ...parts].join('\u0000')).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const s = h.toString('hex');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

// What to call someone the platform named, or hasn't
function nameFor(who, kind) {
  const given = oneLine(who.given, 60), family = oneLine(who.family, 60), whole = oneLine(who.name, 120);
  if (given || family) return { firstName: given || family, lastName: given ? family : '', named: true };
  if (whole) { const i = whole.lastIndexOf(' '); return { firstName: i > 0 ? whole.slice(0, i).slice(0, 60) : whole.slice(0, 60), lastName: i > 0 ? whole.slice(i + 1).slice(0, 60) : '', named: true }; }
  return { firstName: kind === 'teacher' ? 'Teacher' : 'Student', lastName: `#${sha(`name|${who.sub}`).slice(0, 4)}`, named: false };
}

/* ---------------- what the gradebook is told ---------------- */

// A document, as one student's standing on its assignment, or null to leave the
// gradebook as it is. `sent`: what it was told last.
function standing(doc, points, sent) {
  if (doc.status === 'submitted') return { activity: 'Submitted', grading: 'PendingManual' };
  if (doc.status === 'returned' && !doc.reopened) {
    const f = doc.feedback || {};
    return f.score != null && f.score >= 0 ? { activity: 'Completed', grading: 'FullyGraded', given: f.score, max: f.outOf || points || 100 } : { activity: 'Completed', grading: 'NotReady' };
  }
  // Taken back to keep writing: no longer "submitted", and no score was sent
  if (doc.status === 'in-progress' && sent?.activity === 'Submitted') return { activity: 'InProgress', grading: 'NotReady' };
  return null;
}
const hashOf = want => (want ? sha(JSON.stringify(want)).slice(0, 24) : '');

/* ---------------- the service ---------------- */

function createLti(deps) {
  const { repo, sign, verify, getSecret, siteUrl, HttpError, classMaterials, termForClass, endClassSessions } = deps;
  const allowLocal = () => !IS_PROD && process.env.LTI_ALLOW_LOCAL === '1';
  const http = { json: (url, opts = {}) => ltiHttp.json(url, { ...opts, allowPrivate: allowLocal() }) };
  const keyFor = lti.keyStore({ getJson: url => http.json(url, { maxBytes: 200 * 1024 }) });

  /* ---- each registration's key ---- */
  // { keys, idSecret }, made the first time it's needed
  const keyCache = new Map();
  async function toolKeys(pid) {
    const hit = keyCache.get(pid);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.value;
    let saved = await repo.getRecord('ltikey', pid);
    if (!saved) {
      // Made before the transaction (which may run again), and off the main thread
      const fresh = { id: pid, keys: [await lti.newKeyAsync()], idSecret: crypto.randomBytes(32).toString('base64url'), updatedAt: now() };
      saved = await repo.withRecords(async t => {
        const r = await t.get('ltikey', pid);
        if (r) return r;
        t.put('ltikey', fresh);
        return fresh;
      });
    }
    if (keyCache.size > 500) keyCache.clear();
    keyCache.set(pid, { at: Date.now(), value: saved });
    return saved;
  }
  // (Without making one: a removed connection has none, and shouldn't again)
  const keysIfAny = pid => keyCache.get(pid)?.value || repo.getRecord('ltikey', pid);
  const signingKey = async pid => (await toolKeys(pid)).keys[0];
  const idSecret = async pid => (await toolKeys(pid)).idSecret;
  // (The school is part of both: an installation that moves to another school starts
  // again there, and leaves nothing of one in the other)
  const accountId = (secret, orgId, sub, kind) => secretId(secret, 'lti-user', orgId, sub, kind);
  const classIdFor = (secret, orgId, ctxKey) => secretId(secret, 'lti-class', orgId, ctxKey);
  const services = lti.services({ http, getKey: platform => signingKey(platform.id) });

  /* ---- short-lived signed tokens ---- */
  const seal = async (payload, purpose, ms) => sign(await getSecret(), { ...payload, exp: Date.now() + ms }, purpose);
  const unseal = async (token, purpose) => { const d = verify(await getSecret(), token, purpose); return d && d.exp > Date.now() ? d : null; };

  // True the first time a nonce is used. What's expired is cleared now and then.
  let cleanRuns = 0;
  async function useNonce(platform, nonce) {
    if (++cleanRuns % 40 === 0) {
      await Promise.all([['ltinonce', 2 * STATE_MS], ['lticode', (CODE_DAYS + 1) * DAY], ['ltideep', 3 * HOUR]]
        .map(([kind, ms]) => repo.deleteRecords(kind, {}, { updatedBefore: new Date(Date.now() - ms).toISOString() }).catch(() => {})));
    }
    const id = key40('nonce', platform.id, nonce);
    return repo.withRecords(async t => {
      if (await t.get('ltinonce', id)) return false;
      t.put('ltinonce', { id, updatedAt: now() });
      return true;
    });
  }

  /* ---- platforms ---- */
  // A shared platform (no school) can come from the environment, for an app that's
  // listed for every school rather than registered by one: LTI_SCHOOLOGY_CLIENT_ID.
  function sharedPlatform() {
    const clientId = (process.env.LTI_SCHOOLOGY_CLIENT_ID || '').trim();
    return clientId ? { id: SHARED, orgId: null, lms: 'schoology', name: LMS.schoology.label, ...LMS.schoology, clientId, status: 'active', shared: true } : null;
  }
  const platformById = async id => (id === SHARED ? sharedPlatform() : repo.getRecord('ltiplatform', id));
  // (`projectId` is one of the few fields records can be listed by; here it holds
  // the platform's id on a deployment, and the school's on a platform. `classId`
  // holds a deployment's school, so a shared platform's can be listed by school.)
  const deploymentsOf = pid => repo.listRecords('ltideployment', { projectId: pid });
  const deploymentsFor = orgId => repo.listRecords('ltideployment', { classId: orgId });
  const platformsOf = orgId => repo.listRecords('ltiplatform', { projectId: orgId });
  const linkDeployment = (id, orgId, by) => repo.updateRecord('ltideployment', id, x => { x.orgId = orgId; x.classId = orgId; x.status = 'linked'; x.linkedBy = by; x.linkedAt = now(); x.updatedAt = now(); });

  // The first verified launch settles what a connection is: from then on its addresses
  // and client ID can't change (lti-routes.js), because its key, the secret its
  // accounts are made with and its linked installations were made for them.
  async function markVerified(platform) {
    if (!platform.shared && !platform.verifiedAt) await repo.updateRecord('ltiplatform', platform.id, x => { x.verifiedAt = x.verifiedAt || now(); });
  }
  // A connection that's off is removed: its people can't sign in, its installations
  // and codes go. Its classes and essays stay.
  async function removePlatform(p) {
    await signOutPlatform(p.id);
    for (const d of await deploymentsOf(p.id)) { await repo.deleteRecords('lticode', { docId: d.id }); await repo.deleteRecord('ltideployment', d.id); }
    for (const kind of ['ltiplatform', 'ltidiag', 'ltikey']) await repo.deleteRecord(kind, p.id);
    keyCache.delete(p.id);
  }
  // Which installation a launch is from. A new one waits for a facilitator, unless
  // another installation in the same organization (the platform's own id for it) is
  // already linked. Not on a shared platform, where an organization's id would be
  // the only thing between two unrelated districts; nor for one a facilitator forgot.
  const touched = new Map();
  const due = (map, key, ms) => { const t = Date.now(); if (t - (map.get(key) || 0) < ms) return false; if (map.size > 5000) map.clear(); map.set(key, t); return true; };
  async function deploymentFor(platform, launch) {
    const id = deploymentKey(platform.id, launch.deploymentId), at = now(), guid = launch.platform.guid;
    const found = await repo.getRecord('ltideployment', id);
    if (found) {
      const twin = found.status === 'pending' && guid && !platform.shared ? await twinOf(platform, id, guid) : null;
      const moved = guid && guid !== found.guid;
      // Nothing here is worth holding up a class of launches for
      if (twin || moved || due(touched, id, HOUR)) {
        const changed = await repo.updateRecord('ltideployment', id, x => {
          x.lastLaunchAt = at; x.updatedAt = at;
          if (guid) x.guid = guid;
          if (launch.platform.name) x.lmsName = launch.platform.name;
          if (twin && x.status === 'pending') { x.orgId = twin.orgId; x.classId = twin.orgId; x.status = 'linked'; x.linkedBy = 'same-organization'; x.linkedAt = at; }
        }).catch(err => { console.warn('lti deployment:', err.message); return null; });
        return changed || found;
      }
      return found;
    }
    const all = await deploymentsOf(platform.id);
    // A platform that keeps inventing installations isn't kept for long
    if (!platform.shared && all.filter(d => d.status === 'pending').length >= LIMITS.deployments) throw new LtiError(429, 'installations', 'This LMS has too many unfinished connections. Ask your school’s Visor facilitator to check it.');
    const twin = guid && !platform.shared ? all.find(d => d.status === 'linked' && d.guid && d.guid === guid) || null : null;
    const d = { id, projectId: platform.id, platformId: platform.id, deploymentId: launch.deploymentId, orgId: twin ? twin.orgId : null, classId: twin ? twin.orgId : null, status: twin ? 'linked' : 'pending', guid, lmsName: launch.platform.name, firstSeenAt: at, lastLaunchAt: at, updatedAt: at, ...(twin ? { linkedBy: 'same-organization', linkedAt: at } : {}) };
    await repo.putRecord('ltideployment', d);
    return d;
  }
  const twinOf = async (platform, id, guid) => (await deploymentsOf(platform.id)).find(d => d.id !== id && d.status === 'linked' && d.guid && d.guid === guid) || null;
  // The school a launch opens into: its installation is linked to one that still exists
  const orgOf = (core, dep) => (dep?.status === 'linked' && dep.orgId ? own(core.orgs, dep.orgId) || null : null);

  /* ---- accounts and classes ---- */
  // Whether an account already matches what the platform says about someone
  function accountCurrent(core, secret, org, dep, who, kind) {
    const u = own(core.users, accountId(secret, org.id, who.sub, kind));
    if (!u || u.orgId !== org.id || !u.lms || !(u.lms.ds || []).includes(dep.id)) return null;
    const named = nameFor(who, kind);
    if (named.named && (u.firstName !== named.firstName || u.lastName !== named.lastName)) return null;
    return (emailFor(who) || '') === (u.lms.email || '') || !emailFor(who) ? u : null;
  }
  const emailFor = who => (who.email && who.email.length <= LIMITS.emailMax ? who.email : '');
  // Every account lives in one document, and it can only hold so much. A change made
  // by a platform (accounts, names, addresses, classes) is measured once, when it's
  // made, and refused if it would fill the document: no platform can take the room
  // that everyone else's accounts need, whatever it sends.
  const FULL = 'Visor can’t take more people from your school right now. Ask your school’s Visor facilitator to get in touch.';
  // (Packed, as it's kept: the same length of text can pack to a very different size.)
  function fits(before, core) {
    const after = JSON.stringify(core);
    if (after === before) return;
    const size = zlib.gzipSync(after).length;
    if (size > LIMITS.coreBytes && size > zlib.gzipSync(before).length) throw new LtiError(503, 'full', FULL);
  }
  const ltiCore = fn => repo.withCore(async c => {
    const before = JSON.stringify(c), out = await fn(c);
    fits(before, c);
    return out;
  });
  const roomFor = (core, platform) => Object.values(core.users).reduce((n, u) => n + (u.lms?.platformId === platform.id ? 1 : 0), 0) < LIMITS.perPlatform;
  // Finds or makes the account for someone in the platform, admitted to `org`.
  // Only ever called inside withCore.
  function accountIn(core, secret, platform, org, dep, who, kind) {
    const id = accountId(secret, org.id, who.sub, kind), named = nameFor(who, kind);
    let u = own(core.users, id);
    if (!u) {
      if (!roomFor(core, platform)) throw new LtiError(503, 'full', FULL);
      u = { id, email: null, firstName: named.firstName, lastName: named.lastName, role: kind === 'teacher' ? 'teacher' : 'student', orgId: org.id, lms: { platformId: platform.id, sub: who.sub, ds: [] }, tutorialSeen: true, createdAt: now() };
      core.users[id] = u;
    } else if (named.named) { u.firstName = named.firstName; u.lastName = named.lastName; }
    u.orgId = org.id;
    u.lms.ds = u.lms.ds?.includes(dep.id) ? u.lms.ds : [...(u.lms.ds || []), dep.id].slice(-20);
    delete u.schoolRequest;
    if (emailFor(who)) u.lms.email = emailFor(who);
    return u;
  }
  // Everyone the platform puts in a class, so only they can be taken out by it
  const mark = (cls, field, id) => { if (!(cls[field] || []).includes(id)) cls[field] = [...(cls[field] || []), id]; };
  const unmark = (cls, field, id) => { if (cls[field]?.includes(id)) cls[field] = cls[field].filter(x => x !== id); };

  // Someone a facilitator took out of the school's Visor, or a teacher out of a class.
  // Launching again doesn't put them back.
  const blockedIn = (org, ...ids) => ids.some(id => !!(org.lmsBlocked && own(org.lmsBlocked, id)));
  const outOf = (cls, id) => !!(cls.lmsOut && cls.lmsOut.includes(id));

  // The class a course became: made the first time one of its teachers opens it.
  // (An assistant can't make one: whoever makes a class owns it.)
  function classIn(core, secret, platform, org, launch, teacher, assistant, ctx) {
    const id = classIdFor(secret, org.id, ctx);
    let cls = own(core.classes, id);
    if (!cls) {
      if (!teacher || assistant) return null;
      cls = classesLib.createClass(core, teacher, launch.context.title || launch.context.label || 'Class');
      delete core.classes[cls.id];
      Object.assign(cls, { id, joinOpen: false, lms: { platformId: platform.id, kind: platform.lms, context: ctx, title: launch.context.title } });
      cls.termId = termForClass(teacher);
      core.classes[id] = cls;
    } else if (teacher && !classesLib.staffRole(cls, teacher.id) && !outOf(cls, teacher.id)) {
      classesLib.assignTeacher(cls, teacher.id, assistant ? 'assistant' : 'teacher');
      mark(cls, 'lmsStaff', teacher.id);
    }
    return cls;
  }

  /* ---- courses, items and launches ---- */
  // The course's record, written only when something about it changed
  async function courseRecord(platform, dep, launch, classId) {
    const id = contextKey(platform.id, dep.deploymentId, launch.context.id), want = { title: launch.context.title, label: launch.context.label, nrpsUrl: launch.nrps?.url };
    const found = await repo.getRecord('lticontext', id);
    const stale = !found || (classId && found.classId !== classId) || (want.title && want.title !== found.title) || (want.nrpsUrl && want.nrpsUrl !== found.nrpsUrl) || found.depId !== dep.id;
    if (!stale) return found;
    const at = now();
    return repo.withRecords(async t => {
      const r = (await t.get('lticontext', id)) || { id, platformId: platform.id, deploymentId: dep.deploymentId, contextId: launch.context.id, classId: null, createdAt: at };
      for (const k of ['title', 'label', 'nrpsUrl']) if (want[k]) r[k] = want[k];
      if (classId) r.classId = classId;
      r.depId = dep.id;
      r.updatedAt = at;
      t.put('lticontext', r);
      return r;
    });
  }
  // The item in a course someone launched: which assignment it opens, and where its
  // gradebook column is. Only launches tell Visor the column, so it's kept.
  const canScoreWith = ags => !!ags?.lineitem && (!ags.scopes.length || ags.scopes.includes(lti.SCOPE.score));
  async function rememberLink(platform, dep, launch, assignment) {
    const id = linkKey(platform.id, dep.deploymentId, launch.context.id, launch.link.id), lineitem = launch.ags?.lineitem || null, at = now();
    const found = await repo.getRecord('ltilink', id), wantScore = canScoreWith(launch.ags);
    if (found && found.assignmentId === assignment.id && found.depId === dep.id && (!lineitem || (found.lineitem === lineitem && found.canScore === wantScore))) return found;
    const saved = await repo.withRecords(async t => {
      const r = (await t.get('ltilink', id)) || { id, platformId: platform.id, deploymentId: dep.deploymentId, contextId: launch.context.id, linkId: launch.link.id, createdAt: at };
      Object.assign(r, { assignmentId: assignment.id, classId: assignment.classId, depId: dep.id, title: launch.link.title || r.title || '', updatedAt: at });
      if (lineitem) Object.assign(r, { lineitem, canScore: wantScore });
      t.put('ltilink', r);
      return r;
    });
    // A new column, or another assignment for it: what's already been handed in or
    // returned goes there too
    if (lineitem && saved.canScore && (found?.lineitem !== lineitem || found.assignmentId !== assignment.id)) resend(assignment.id, { all: true }).catch(err => console.warn('lti new column:', err.message));
    return saved;
  }
  const findLink = (platform, dep, launch) => (launch.link ? repo.getRecord('ltilink', linkKey(platform.id, dep.deploymentId, launch.context.id, launch.link.id)) : null);

  const notice = (title, body) => ({ view: 'notice', title, body });

  // A launch, admitted: the person's account, the class their course became, and
  // what they're doing there. Or a page saying why not.
  async function openLaunch(platform, launch) {
    const [core, dep, secret] = await Promise.all([repo.readCore(), deploymentFor(platform, launch), idSecret(platform.id)]);
    const org = orgOf(core, dep), { kind, assistant } = launch.roles;
    // Who's shown the link that connects it. An app shared by every school (no owner
    // of its own) can only be connected by someone who runs the platform: any teacher
    // could otherwise tie their whole district to a school of theirs.
    if (!org) return { view: 'pending', dep, canConnect: platform.orgId ? kind === 'teacher' || kind === 'admin' : !!launch.roles.admin };
    if (kind === 'mentor') return notice('Visor is for students and teachers', 'Open the assignment from a teacher or student account. Parents and observers can ask the teacher to show them the work.');
    if (kind === 'admin') return notice('Visor opens inside a course', 'You’re an administrator here, not a teacher or student of this course. Open Visor as someone who teaches it or takes it.');
    if (kind === 'unknown') return notice('Visor couldn’t tell your role', 'Your platform didn’t say whether you teach this course or take it. Open Visor from inside the course, or ask your administrator.');
    if (!launch.context) return notice('Open Visor from a course', 'Visor needs to know which course it’s in. Open it from a course’s materials.');
    const teacher = kind === 'teacher', ctx = contextKey(platform.id, dep.deploymentId, launch.context.id), cid = classIdFor(secret, org.id, ctx);
    const uid = accountId(secret, org.id, launch.sub, teacher ? 'teacher' : 'student'), other = accountId(secret, org.id, launch.sub, teacher ? 'student' : 'teacher');
    if (blockedIn(org, uid, other)) return notice('You’ve been taken out of Visor', `${org.name}’s Visor facilitator took you out. Ask them about it.`);
    // Most launches change nothing, so they don't write to the account list
    const known = accountCurrent(core, secret, org, dep, launch, teacher ? 'teacher' : 'student'), had = own(core.classes, cid);
    const inClass = known && had && (teacher ? !!classesLib.staffRole(had, known.id) : had.studentIds.includes(known.id));
    if (had && !inClass && outOf(had, uid)) return notice('You’ve been taken out of this class', teacher ? 'Someone who runs this class in Visor took you off it. Ask them to add you again.' : 'Your teacher took you out of this class in Visor. Ask them to add you again.');
    let user = known, cls = had || null;
    if (!known || (!cls && teacher && !assistant) || (cls && !cls.archived && !inClass)) {
      let out;
      try {
        out = await ltiCore(c => {
        const orgNow = own(c.orgs, org.id);
        if (!orgNow) throw new HttpError(404, 'That school isn’t on Visor anymore.');
        if (blockedIn(orgNow, uid, other)) throw new HttpError(403, 'You’ve been taken out of Visor.');
        const u = accountIn(c, secret, platform, orgNow, dep, launch, teacher ? 'teacher' : 'student');
        const k = classIn(c, secret, platform, orgNow, launch, teacher ? u : null, assistant, ctx);
        if (k && !teacher && !k.archived && !outOf(k, u.id) && !k.studentIds.includes(u.id)) { classesLib.enroll(k, u.id); mark(k, 'lmsIn', u.id); }
        return { user: u, cls: k };
      });
      } catch (err) {
        // Full: someone who's already here, and already in the class, still gets in
        const here = own(core.users, uid);
        if (err.code !== 'full' || !here || here.orgId !== org.id || !had || !(teacher ? classesLib.staffRole(had, uid) : had.studentIds.includes(uid))) throw err;
        out = { user: here, cls: had };
      }
      user = out.user; cls = out.cls;
    }
    const record = await courseRecord(platform, dep, launch, cls?.id);
    if (!cls) return notice('Your teacher hasn’t set up Visor for this course yet', assistant ? 'Ask a teacher of this course to open Visor here once. Then you’ll be able to come back.' : 'Ask them to open Visor from this course once. Then you’ll be able to come back here.');
    if (cls.archived) return notice('This class is archived', teacher ? 'Open Visor in its own tab to restore it.' : 'Your teacher has put this class away.');
    return { view: 'open', platform, dep, org, user, cls, record, teacher };
  }

  // Whether someone teaches the class an assignment belongs to
  const teachesFor = (core, a, userId) => { const c = own(core.classes, a.classId); return !!c && classesLib.isClassTeacher(c, userId); };

  // The due date set in the platform, when it sends one: an assignment whose due
  // date came from there (or that has none) follows it. Only a teacher's launch
  // counts, since a student may have been given a date of their own.
  async function followDue(a, launch, teacher) {
    const raw = launch.custom.visor_due;
    if (!teacher || !raw || raw.startsWith('$')) return a;
    const t = /^\d{9,11}$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw);
    if (!Number.isFinite(t)) return a;
    const iso = new Date(t).toISOString();
    if (a.dueAt === iso || (a.dueAt && !a.dueFromLms)) return a;
    return (await repo.updateRecord('assignment', a.id, x => { x.dueAt = iso; x.dueFromLms = true; x.updatedAt = now(); })) || a;
  }

  // What a launch should show once it's been admitted
  async function itemView(launch, opened) {
    const { platform, dep, user, cls, teacher } = opened;
    if (launch.type === lti.MESSAGES.DEEP) return teacher ? { view: 'deep' } : notice('Only teachers add Visor assignments', 'Ask your teacher to add it to the course.');
    if (!launch.link) return { view: 'class' };
    const link = await findLink(platform, dep, launch), wanted = link?.assignmentId || oneLine(launch.custom.visor_assignment, 60);
    const a = wanted ? await repo.getRecord('assignment', wanted) : null;
    if (!a) return teacher ? { view: 'choose', gone: !!wanted } : { view: 'missing' };
    // An item that came along with a copied course: its assignment belongs to
    // another class. Nobody sees it from here; its teacher may copy it across. (Its
    // title is only for that teacher: an item can name any assignment.)
    if (a.classId !== cls.id) {
      const canCopy = teacher && teachesFor(await repo.readCore(), a, user.id);
      return { view: 'copy', assignment: canCopy ? a : null, teacher, canCopy };
    }
    await rememberLink(platform, dep, launch, a);
    if (!teacher && !a.publishedAt) return notice('This assignment isn’t open yet', 'Your teacher has put it away for now.');
    return { view: 'assignment', assignment: await followDue(a, launch, teacher) };
  }

  /* ---- signing people out ---- */
  // Everyone these ids belong to is signed out of Visor, everywhere, and their
  // extensions disconnected. Used when a school turns a platform off, forgets an
  // installation, or takes someone out.
  async function signOut(pick) {
    const ids = await repo.withCore(c => {
      const list = Object.values(c.users).filter(u => u.lms && pick(u));
      for (const u of list) u.sessionEpoch = (u.sessionEpoch || 0) + 1;
      return list.map(u => u.id);
    });
    await dropTokens(ids);
    return ids.length;
  }
  async function dropTokens(ids) {
    for (let i = 0; i < ids.length; i += 20) await Promise.all(ids.slice(i, i + 20).map(id => repo.deleteRecords('exttoken', { studentId: id }).catch(() => {})));
  }
  const signOutPlatform = pid => signOut(u => u.lms.platformId === pid);
  const signOutDeployment = (pid, depId) => signOut(u => u.lms.platformId === pid && (u.lms.ds || []).includes(depId));
  async function forgetDeployment(d) {
    await repo.updateRecord('ltideployment', d.id, x => { x.status = 'forgotten'; x.orgId = null; x.classId = null; x.linkedBy = null; x.updatedAt = now(); });
    await repo.deleteRecords('lticode', { docId: d.id });
    await signOutDeployment(d.platformId, d.id);
  }
  // A facilitator takes people out of the school's Visor, or lets them back. Everything
  // about it happens together: either they're all out and signed out, or nothing is.
  function checkBlock(c, orgId, ids) {
    for (const id of ids) {
      const u = own(c.users, id);
      if (!u?.lms || u.orgId !== orgId) continue;
      if (Object.values(c.classes).some(k => k.orgId === orgId && k.teacherId === u.id && !k.archived)) throw new HttpError(409, `${`${u.firstName} ${u.lastName}`.trim()} owns a class here. Give it to someone else first.`);
    }
  }
  async function blockPeople(orgId, ids, by) {
    if (!ids.length) return 0;
    const core = await repo.readCore(), secrets = new Map();
    for (const id of ids) { const u = own(core.users, id); if (u?.lms && !secrets.has(u.lms.platformId)) secrets.set(u.lms.platformId, (await keysIfAny(u.lms.platformId))?.idSecret || null); }
    const out = await repo.withCore(c => {
      const org = own(c.orgs, orgId), list = [];
      if (!org) return list;
      checkBlock(c, org.id, ids);
      for (const id of ids) {
        const u = own(c.users, id);
        if (!u?.lms || u.orgId !== org.id) continue;
        const secret = secrets.get(u.lms.platformId), name = `${u.firstName} ${u.lastName}`.trim(), at = now();
        // Both of their accounts: someone taken out as a student isn't let back as a teacher
        // (A connection that's been removed has no secret, and lets nobody in)
        const both = secret ? ['teacher', 'student'].map(kind => accountId(secret, org.id, u.lms.sub, kind)) : [u.id];
        org.lmsBlocked = { ...(org.lmsBlocked || {}) };
        for (const x of both) org.lmsBlocked[x] = { name, at, by, person: both[0] };
        const left = [];
        for (const k of Object.values(c.classes)) {
          if (k.orgId !== org.id) continue;
          if (k.studentIds.includes(u.id)) { classesLib.removeStudent(k, u.id); left.push(k.id); for (const p of Object.values(c.projects)) if (p.classId === k.id) p.studentIds = p.studentIds.filter(x => x !== u.id); }
          if (classesLib.staffRole(k, u.id) && k.teacherId !== u.id) classesLib.removeTeacher(k, u.id);
          unmark(k, 'lmsIn', u.id); unmark(k, 'lmsStaff', u.id);
        }
        u.orgId = null;
        u.sessionEpoch = (u.sessionEpoch || 0) + 1;
        list.push({ id: u.id, left });
      }
      return list;
    });
    // They're out already; what's left is tidying
    for (const x of out) for (const k of x.left) await endClassSessions(x.id, k).catch(err => console.warn('lti block:', err.message));
    await dropTokens(out.map(x => x.id));
    return out.length;
  }
  const blockPerson = (orgId, userId, by) => blockPeople(orgId, [userId], by).then(n => n > 0);
  const unblockPerson = (orgId, userId) => repo.withCore(c => { const org = own(c.orgs, orgId), person = org?.lmsBlocked?.[userId]?.person; if (org?.lmsBlocked) for (const [id, b] of Object.entries(org.lmsBlocked)) if (id === userId || (person && b.person === person)) delete org.lmsBlocked[id]; });

  /* ---- pages inside the frame ---- */
  // What one page may do: the launch it came from, for an hour
  const pageToken = (opened, extra = {}) => seal({ u: opened.user.id, t: opened.teacher ? 1 : 0, p: opened.platform.id, d: opened.dep.id, c: opened.cls.id, x: opened.record.id, ...extra }, PURPOSE.page, PAGE_MS);
  const EXPIRED = 'This page has expired. Open it again from your course.';
  async function fromToken(raw) {
    const t = await unseal(raw, PURPOSE.page);
    if (!t) throw new HttpError(401, EXPIRED);
    const core = await repo.readCore(), user = own(core.users, t.u), cls = own(core.classes, t.c);
    const [platform, dep] = [await platformById(t.p), await repo.getRecord('ltideployment', t.d)], org = orgOf(core, dep);
    if (!user?.lms || user.lms.platformId !== t.p || !platform || platform.status !== 'active' || dep?.status !== 'linked' || !cls || !org || cls.orgId !== org.id || user.orgId !== org.id || blockedIn(org, user.id)) throw new HttpError(401, EXPIRED);
    if (t.t && !classesLib.isClassTeacher(cls, user.id)) throw new HttpError(403, 'You don’t teach this class anymore.');
    if (!t.t && !cls.studentIds.includes(user.id)) throw new HttpError(403, 'You aren’t in this class anymore.');
    return { token: t, core, user, cls, dep, platform, record: await repo.getRecord('lticontext', t.x), teacher: !!t.t };
  }
  const teacherToken = async raw => { const got = await fromToken(raw); if (!got.teacher) throw new HttpError(403, 'Only teachers can do that.'); return got; };

  /* ---- making assignments from inside a platform ---- */
  // The form a teacher filled in, as a writing assignment
  const PRESET_WRITING = { 'in-class': assignmentsLib.PRESETS['in-class'].writing, homework: assignmentsLib.PRESETS.homework.writing };
  async function makeAssignment(cls, user, form = {}) {
    const preset = own(PRESET_WRITING, form.preset) ? form.preset : 'homework', writing = { ...PRESET_WRITING[preset] };
    if (form.timeLimitMin !== undefined) writing.timeLimitMin = form.timeLimitMin;
    if (form.blockAiSites !== undefined) writing.blockAiSites = !!form.blockAiSites;
    if (form.minWords !== undefined) writing.minWords = form.minWords;
    if (form.maxWords !== undefined) writing.maxWords = form.maxWords;
    if (form.allowedSites !== undefined) writing.allowedSites = form.allowedSites;
    if (form.allowPaste !== undefined) writing.allowPaste = form.allowPaste;
    // Points make the gradebook column; without one, scores stay in Visor
    const graded = form.graded !== false, points = form.points === '' || form.points == null ? 100 : Number(form.points);
    if (!Number.isFinite(points) || points <= 0 || points > 10000) throw new HttpError(400, 'Points must be between 1 and 10,000.');
    const a = assignmentsLib.createAssignment(cls, { type: 'writing', title: form.title, instructions: form.instructions, dueAt: form.dueAt || null, writing }, user.id);
    a.publishedAt = now(); a.publishedBy = user.id; a.dueFromLms = true;
    if (graded) a.lmsPoints = points;
    else a.lmsUngraded = true;
    const { folders, assignments: list } = await classMaterials(cls.id);
    a.folderId = null;
    a.position = materials.topPosition(materials.levelItems(folders, list, null));
    await repo.putRecord('assignment', a);
    return a;
  }
  // Copy an assignment into the class of a copied course, and point the item at it
  async function copyAssignment(got, a) {
    const copy = assignmentsLib.duplicateAssignment(a, got.cls, got.user.id);
    Object.assign(copy, { title: a.title, publishedAt: now(), publishedBy: got.user.id, dueFromLms: true });
    if (a.lmsPoints) copy.lmsPoints = a.lmsPoints;
    const { folders, assignments: list } = await classMaterials(got.cls.id);
    copy.folderId = null;
    copy.position = materials.topPosition(materials.levelItems(folders, list, null));
    await repo.putRecord('assignment', copy);
    return copy;
  }

  // What a course can be given for an assignment: an item that opens it
  function itemFor(a, url) {
    const graded = a.type === 'writing' && !a.lmsUngraded;
    return lti.contentItem({
      title: a.title, url, points: graded ? a.lmsPoints || 100 : null, lineItem: graded, dueAt: a.dueAt,
      // Schoology fills in the last one, with the due date set there, at every launch
      custom: { visor_assignment: a.id, visor_due: '$com.schoology.Assignment.dueDateIso' }
    });
  }

  /* ---- the gradebook ---- */
  // Each student's work is told to each gradebook column on its own, worked out from
  // the work as it is at that moment, and by one call at a time per student: so what
  // arrives last is what's true, and one broken column doesn't hold up another.
  //
  // A link is only used while its platform is on and its installation is still linked
  // to the school its class is in: one that was forgotten, or that moved to another
  // school, is told nothing more.
  async function usable(links, cls) {
    const out = [];
    for (const l of cls ? links : []) {
      if (!l.lineitem || l.canScore === false || !l.depId) continue;
      const [platform, dep] = await Promise.all([platformById(l.platformId), repo.getRecord('ltideployment', l.depId)]);
      if (platform?.status === 'active' && dep?.status === 'linked' && dep.platformId === platform.id && dep.orgId === cls.orgId) out.push({ ...l, platform });
    }
    return out;
  }
  // Those a student's work goes to: their own platform's, and only while they're in the
  // class (someone who has left isn't the gradebook's business any more)
  const columnsOf = (live, u, cls) => (u?.lms && cls?.studentIds.includes(u.id) ? live.filter(l => l.platformId === u.lms.platformId) : []);
  const LOCK_MS = 20 * 1000;
  // The lock is held by one call per student. Held longer each time it's checked.
  const hold = (docId, mine) => repo.withRecords(async t => {
    const r = await t.get('ltiscore', docId);
    if (!r || r.lock?.id !== mine) return false;
    r.lock.until = Date.now() + LOCK_MS;
    t.put('ltiscore', r);
    return true;
  });
  async function tell(docId, depth = 0) {
    const mine = crypto.randomUUID(), first = await repo.getRecord('doc', docId);
    if (!first) return;
    const claimed = await repo.withRecords(async t => {
      const had = await t.get('ltiscore', docId);
      if (had?.lock && had.lock.until > Date.now()) { had.again = true; t.put('ltiscore', had); return false; }
      const r = had || { id: docId, docId, columns: {}, createdAt: now() };
      Object.assign(r, { assignmentId: first.assignmentId, classId: first.classId, studentId: first.studentId, lock: { id: mine, until: Date.now() + LOCK_MS }, updatedAt: now() });
      t.put('ltiscore', r);
      return true;
    });
    if (!claimed) return; // someone else is on it, and will look again when they're done
    const elsewhere = () => (depth < 3 ? tell(docId, depth + 1) : undefined);
    for (let pass = 0; pass < 5; pass++) {
      const start = await repo.withRecords(async t => {
        const r = await t.get('ltiscore', docId);
        if (!r || r.lock?.id !== mine) return null;
        const redo = r.redo || [];
        Object.assign(r, { again: false, redo: [] });
        r.lock.until = Date.now() + LOCK_MS;
        t.put('ltiscore', r);
        return { columns: r.columns || {}, redo };
      });
      if (!start) return;
      const readAt = Date.now(); // what's told is as true as this, and is dated then
      const doc = await repo.getRecord('doc', docId), a = doc && await repo.getRecord('assignment', doc.assignmentId);
      const links = a && a.classId === doc.classId ? await repo.listRecords('ltilink', { assignmentId: a.id }) : [];
      const core = doc ? await repo.readCore() : null, u = doc ? own(core.users, doc.studentId) : null, cls = a ? own(core.classes, a.classId) : null;
      const live = columnsOf(u?.lms ? await usable(links, cls) : [], u, cls);
      const columns = { ...start.columns }, changed = new Set();
      for (const id of start.redo) if (columns[id]) columns[id] = { ...columns[id], hash: '' };
      let lost = false;
      for (const l of live) {
        const before = columns[l.id] || {}, want = standing(doc, a.lmsPoints, before.sent);
        if (!want || hashOf(want) === before.hash) continue;
        if (!(await hold(docId, mine))) { lost = true; break; }
        try {
          await services.postScore(l.platform, l.lineitem, { userId: u.lms.sub, activity: want.activity, grading: want.grading, given: want.given, max: want.max, at: readAt });
          columns[l.id] = { hash: hashOf(want), sent: want, sentAt: now(), attempts: 0 };
        } catch (err) {
          // (One student an LMS doesn't know says nothing about anyone else's column.
          // Whether a column is gone is worked out when it's shown, not decided here.)
          columns[l.id] = { ...before, attempts: (before.attempts || 0) + 1, error: String(err.code || err.reason || err.message).slice(0, 120), errorAt: (before.error && before.errorAt) || now() };
        }
        changed.add(l.id);
        // Sent while the lock was somebody else's: what's there now may be older than
        // what they sent. They're told to send it again.
        if (!(await hold(docId, mine))) {
          lost = true;
          await repo.updateRecord('ltiscore', docId, x => { x.redo = [...new Set([...(x.redo || []), l.id])]; x.again = true; });
          break;
        }
      }
      if (lost) return elsewhere();
      const ok = live.every(l => !columns[l.id]?.error || !standing(doc, a.lmsPoints, columns[l.id].sent));
      const done = await repo.withRecords(async t => {
        const r = await t.get('ltiscore', docId);
        if (!r) return true; // its assignment was deleted
        if (r.lock?.id !== mine) return null;
        r.columns = { ...(r.columns || {}) };
        for (const id of changed) r.columns[id] = columns[id];
        Object.assign(r, { status: ok ? 'sent' : 'failed', updatedAt: now() });
        const again = r.again || (r.redo || []).length;
        if (again) r.lock.until = Date.now() + LOCK_MS; else r.lock = null;
        // Nothing to keep for a student whose work was never told to anyone
        if (!again && !Object.keys(r.columns).length) t.del('ltiscore', docId); else t.put('ltiscore', r);
        return !again;
      });
      if (done === null) return elsewhere();
      if (done) return;
    }
    await repo.updateRecord('ltiscore', docId, x => { if (x.lock?.id === mine) x.lock = null; });
  }
  // Called after anything that changes what a student's work says. Never throws:
  // what couldn't be sent waits, and is tried again from the teacher's page or at
  // the next change. `wait`: how long to hold up the request that asked.
  async function docChanged(docId, { wait = 2500 } = {}) {
    try {
      const doc = await repo.getRecord('doc', docId);
      if (!doc) return;
      const links = await repo.listRecords('ltilink', { assignmentId: doc.assignmentId });
      if (!links.length) return;
      const core = await repo.readCore(), u = own(core.users, doc.studentId), cls = own(core.classes, doc.classId);
      if (!u?.lms || !columnsOf(await usable(links, cls), u, cls).length) return;
      const going = tell(docId).catch(err => console.warn('lti score:', err.message));
      await Promise.race([going, new Promise(r => setTimeout(r, wait))]);
    } catch (err) { console.warn('lti score:', err.message); }
  }
  // Tries again what hasn't been sent for an assignment, worked out from the work as
  // it is now: every handed-in or returned essay without its current standing, to
  // every column. (all: including what has been tried many times)
  async function resend(assignmentId, { all = false, limit = 80 } = {}) {
    const [docs, scores, links, core] = await Promise.all([repo.listRecords('doc', { assignmentId }), repo.listRecords('ltiscore', { assignmentId }), repo.listRecords('ltilink', { assignmentId }), repo.readCore()]);
    const a = await repo.getRecord('assignment', assignmentId), byDoc = new Map(scores.map(s => [s.docId, s]));
    const cls = a ? own(core.classes, a.classId) : null, live = await usable(links, cls), due2 = [];
    for (const d of docs) {
      const u = own(core.users, d.studentId), s = byDoc.get(d.id);
      const mine = columnsOf(live, u, cls);
      if (!mine.length) continue;
      // (A call that died with its work unfinished leaves the record asking for another)
      const asked = s && (s.again || s.redo?.length) && !(s.lock?.until > Date.now());
      if (asked || mine.some(l => {
        const c = s?.columns?.[l.id] || {}, want = standing(d, a?.lmsPoints, c.sent);
        return want && hashOf(want) !== c.hash && (all || (c.attempts || 0) < 5);
      })) due2.push(d);
      if (due2.length >= limit) break;
    }
    let sent = 0;
    for (let i = 0; i < due2.length; i += 4) {
      const before = due2.slice(i, i + 4);
      await Promise.all(before.map(d => tell(d.id).catch(err => console.warn('lti score:', err.message))));
      const after = await Promise.all(before.map(d => repo.getRecord('ltiscore', d.id)));
      sent += after.filter(r => r?.status === 'sent').length;
    }
    return { tried: due2.length, sent };
  }
  // Where an assignment stands in the platform, for its teacher: worked out from the
  // essays, so that one nobody was told about (the connection was off, say) shows too.
  async function scoreState(assignmentId, docs = null) {
    const [essays, all, links, core, a] = await Promise.all([docs || repo.listRecords('doc', { assignmentId }), repo.listRecords('ltiscore', { assignmentId }), repo.listRecords('ltilink', { assignmentId }), repo.readCore(), repo.getRecord('assignment', assignmentId)]);
    // Only who's in the class now, and only columns that are still told anything
    const cls = a ? own(core.classes, a.classId) : null, live = await usable(links, cls), byDoc = new Map(all.map(r => [r.docId, r]));
    const rows = essays.map(d => ({ d, r: byDoc.get(d.id), mine: columnsOf(live, own(core.users, d.studentId), cls) })).filter(x => x.mine.length);
    const at = (x, l) => x.r?.columns?.[l.id] || {}, told = l => rows.filter(x => x.mine.includes(l)).map(x => at(x, l));
    // "Not found" for several students, with nothing sent there since it began: the item,
    // or its column, has gone from the platform. Not if it's only ever been students the
    // platform doesn't know, when there are others it does. Said, not acted on, and not
    // counted against students whose scores have another column to go to.
    const dead = live.filter(l => {
      const cols = told(l), last = cols.reduce((t, c) => (!c.error && c.sentAt > t ? c.sentAt : t), '');
      const missed = cols.filter(c => /answered 4(04|10)$/.test(c.error || '') && (c.errorAt || '') > last);
      return missed.length >= 3 && (!cols.some(c => c.hash) || missed.filter(c => c.hash).length >= 2);
    });
    const counted = dead.length < live.length ? live.filter(l => !dead.includes(l)) : live;
    let sent = 0, scored = 0, waiting = 0; // (sent counts those only told it's handed in)
    const failed = [];
    for (const x of rows) {
      const cols = x.mine.filter(l => counted.includes(l)).map(l => { const c = at(x, l), want = standing(x.d, a.lmsPoints, c.sent); return { c, due: !!want && hashOf(want) !== c.hash }; });
      const bad = cols.filter(k => k.due && k.c.error);
      if (bad.length) failed.push({ studentId: x.d.studentId, error: bad[0].c.error, attempts: Math.max(0, ...bad.map(k => k.c.attempts || 0)) });
      else if (cols.some(k => k.due)) waiting += 1;
      else if (cols.some(k => k.c.hash)) sent += 1;
      if (cols.some(k => k.c.hash && !k.due && k.c.sent?.given != null)) scored += 1;
    }
    return { linked: links.length > 0, column: live.length > 0, off: !live.length && links.some(l => l.lineitem && l.canScore !== false), gone: live.length > 0 && dead.length === live.length, sent, scored, waiting, failed };
  }

  /* ---- the class list ---- */
  // Adds the course's students to its class, and takes out those the platform no
  // longer lists (only people it put there). Teachers who left the course are taken
  // off the class too. Needs the names and roles service.
  async function syncRoster(core, platform, dep, record, cls) {
    if (!record?.nrpsUrl) throw new HttpError(409, 'Your platform isn’t sharing class lists with Visor. Turn on “Names and Roles” for it, then open Visor again from the course.');
    const org = own(core.orgs, cls.orgId);
    if (!org) throw new HttpError(409, 'This class isn’t in a school.');
    if (dep?.orgId !== org.id) throw new HttpError(409, 'This class isn’t in the school this LMS is connected to.');
    const secret = await idSecret(platform.id);
    let list;
    try { list = await services.members(platform, record.nrpsUrl, { limit: LIMITS.classSync * 2 }); } catch (err) { throw new HttpError(502, 'Visor couldn’t read the class list from your platform just now. Try again in a moment.'); }
    const learners = list.members.filter(m => m.active && m.roles.kind === 'student').slice(0, LIMITS.classSync);
    const staff = new Set(list.members.filter(m => m.active && m.roles.kind === 'teacher').map(m => accountId(secret, org.id, m.id, 'teacher')));
    const cut = list.members.filter(m => m.active && m.roles.kind === 'student').length > LIMITS.classSync || !list.complete;
    const out = await ltiCore(c => {
      const orgNow = own(c.orgs, org.id), k = own(c.classes, cls.id);
      if (!orgNow || !k) return null;
      const keep = new Set();
      let added = 0;
      for (const m of learners) {
        const id = accountId(secret, org.id, m.id, 'student'), as = accountId(secret, org.id, m.id, 'teacher');
        if (blockedIn(orgNow, id, as)) continue;
        keep.add(id);
        if (outOf(k, id)) continue;
        const u = accountIn(c, secret, platform, orgNow, dep, { sub: m.id, given: m.given, family: m.family, name: m.name, email: m.email }, 'student');
        if (!k.studentIds.includes(u.id)) { classesLib.enroll(k, u.id); mark(k, 'lmsIn', u.id); added += 1; }
      }
      // Only people the platform put in, and no longer lists. Someone added here by hand
      // stays. And not if the list was cut short, is empty, or drops most of them at once:
      // that's more likely a bad answer.
      const mine = (k.lmsIn || []).filter(id => k.studentIds.includes(id)), gone = mine.filter(id => !keep.has(id));
      const strange = gone.length > 5 && gone.length > mine.length / 2;
      const removing = !cut && learners.length && !strange ? gone : [];
      for (const id of removing) {
        classesLib.removeStudent(k, id); unmark(k, 'lmsIn', id);
        for (const p of Object.values(c.projects)) if (p.classId === k.id) p.studentIds = p.studentIds.filter(x => x !== id);
      }
      // Teachers the platform put in and no longer lists, by the same rule. The owner stays.
      const teachers = (k.lmsStaff || []).filter(id => id !== k.teacherId && classesLib.staffRole(k, id)), leaving = !cut && staff.size ? teachers.filter(id => !staff.has(id)) : [];
      // Most of them at once waits for a second answer, an hour later, that agrees
      const fired = leaving.length <= Math.max(1, teachers.length / 2) ? leaving : leaving.filter(id => Date.parse(record.staffHeld?.[id]) < Date.now() - HOUR);
      for (const id of fired) { classesLib.removeTeacher(k, id); unmark(k, 'lmsStaff', id); }
      return { added, removed: removing, staffOut: fired, staffHeld: leaving.filter(id => !fired.includes(id)), total: learners.length, held: gone.length - removing.length };
    });
    if (!out) throw new HttpError(404, 'That class isn’t on Visor anymore.');
    for (const id of out.removed) await endClassSessions(id, cls.id);
    await repo.updateRecord('lticontext', record.id, x => { const was = x.staffHeld || {}; x.syncedAt = now(); x.syncedCount = out.total; x.staffHeld = Object.fromEntries(out.staffHeld.map(id => [id, was[id] || now()])); x.updatedAt = now(); });
    return { added: out.added, removed: out.removed.length, staffOut: out.staffOut.length, staffHeld: out.staffHeld.length, total: out.total, held: out.held };
  }

  /* ---- what a platform sends, for whoever is setting it up ---- */
  // Which parts of a launch were there, never what was in them, and the last few
  // reasons one was refused. A launch is hard to look inside from the outside, so
  // this is how a facilitator finds out that names aren't shared, or that the
  // gradebook service isn't on.
  const noted = new Map(), notedParts = new Map();
  const diagnostics = (platform, fn) => repo.withRecords(async t => {
    const r = (await t.get('ltidiag', platform.id)) || { id: platform.id, projectId: platform.orgId || null, seen: {}, problems: [] };
    fn(r);
    r.updatedAt = now();
    t.put('ltidiag', r);
  }).catch(err => console.warn('lti diagnostics:', err.message));
  async function noteLaunch(platform, launch) {
    const kind = launch.roles.kind === 'teacher' ? 'teacher' : launch.roles.kind === 'student' ? 'student' : null, deep = launch.type === lti.MESSAGES.DEEP;
    if (!kind) return;
    const raw = launch.custom.visor_due;
    if (deep) { if (due(noted, `${platform.id}|deep`, 60 * 1000)) await diagnostics(platform, r => { r.seen.addMaterials = now(); }); return; }
    const part = {
      name: !!(launch.given || launch.family || launch.name), email: !!launch.email, course: !!launch.context, gradebook: canScoreWith(launch.ags), classList: !!launch.nrps, organization: !!launch.platform.guid,
      // Only an assignment made by Visor's own form asks for it
      dueDate: !launch.custom.visor_assignment ? null : raw && !raw.startsWith('$') ? 'sent' : raw ? 'blank' : 'none'
    };
    // Now and then, or soon after something about it changed
    const key = `${platform.id}|${kind}`, text = JSON.stringify(part), changed = notedParts.get(key) !== text;
    if (!due(noted, key, changed ? 1000 : 60 * 1000)) return;
    if (notedParts.size > 2000) notedParts.clear();
    notedParts.set(key, text);
    await diagnostics(platform, r => { r.seen[kind] = { at: now(), ...part }; });
  }
  async function noteProblem(platform, code) {
    if (!due(noted, `${platform.id}|problem|${code}`, 10 * 1000)) return;
    await diagnostics(platform, r => { r.problems = [{ at: now(), code: String(code).slice(0, 40) }, ...r.problems].slice(0, 15); });
  }
  const diagnosticsOf = async pid => { const r = await repo.getRecord('ltidiag', pid); return r ? { seen: r.seen, problems: r.problems } : null; };

  /* ---- connecting an installation to a school ---- */
  async function makeConnectCode(platform, dep, launch) {
    const code = crypto.randomBytes(24).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 16).toUpperCase();
    if (code.length < 16) return makeConnectCode(platform, dep, launch);
    await repo.putRecord('lticode', {
      id: key40('code', code), docId: dep.id, platformId: platform.id, deploymentKey: dep.id, deploymentId: dep.deploymentId, course: launch.context?.title || '', by: launch.name || `${launch.given} ${launch.family}`.trim(), lmsName: launch.platform.name,
      expiresAt: new Date(Date.now() + CODE_DAYS * DAY).toISOString(), updatedAt: now()
    });
    return { code, url: `${siteUrl()}/lms/connect/${code}` };
  }
  async function codeRecord(code) {
    const r = await repo.getRecord('lticode', key40('code', String(code || '').toUpperCase()));
    if (!r || Date.parse(r.expiresAt) < Date.now()) throw new HttpError(404, 'That connection link has expired or was already used. Open Visor in your platform again to get a new one.');
    return r;
  }

  return {
    lti, LMS, SHARED, allowLocal, toolKeys, signingKey, services, keyFor, seal, unseal, useNonce, sharedPlatform, platformById, deploymentsOf, deploymentsFor, markVerified, removePlatform, platformsOf, linkDeployment, forgetDeployment, signOutPlatform, blockPerson, blockPeople, checkBlock, unblockPerson,
    orgOf, openLaunch, itemView, noteLaunch, noteProblem, diagnosticsOf, rememberLink, pageToken, fromToken, teacherToken, makeAssignment, copyAssignment, itemFor, docChanged, resend, scoreState, syncRoster, makeConnectCode, codeRecord, teachesFor,
    accountIdFor: async (platform, orgId, sub, kind) => accountId(await idSecret(platform.id), orgId, sub, kind)
  };
}

module.exports = { createLti, LMS, PURPOSE, STATE_MS, PAGE_MS, SHARED, LIMITS, deploymentKey, contextKey, linkKey, secretId, nameFor, standing, key40 };
