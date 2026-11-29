// Visor as an LTI tool: the part that knows about Visor. lib/lti.js is the
// protocol (launches, signed messages, the gradebook and class list services) and
// lib/lti-pages.js draws the pages that show inside the platform's frame.
//
// How it fits together
//   A platform (Schoology, Canvas, …) is registered by a school's facilitator:
//   its issuer, the client ID its app has there, and its addresses. A launch is a
//   signed message from that platform saying who someone is, which course they're
//   in and what they do there. Visor trusts it for that school and no other.
//
//   Records
//     ltikey        the tool's signing key (its public half is /lti/jwks.json)
//     ltiplatform   a registered platform, owned by a school (or shared, orgId null)
//     ltideployment an installation of Visor in that platform. A facilitator links
//                   it to their school once, with a code shown inside the platform.
//     lticontext    a course in that platform, and the Visor class it became
//     ltilink       an item in a course, and the assignment it opens
//     ltiscore      what a student's work says now, and what the gradebook was told
//     ltideep, lticode, ltinonce   short-lived: a deep linking request, a connect
//                                  code, a nonce that's been used
//
//   Accounts are made by launching. They belong to the platform, not to an email
//   address: the account's id comes from the platform and the person's id there,
//   it has no password and no sign-in email, and it's never matched to another
//   account by email. (An email the platform sends is kept only to show to the
//   class's teachers: what a school's platform says about an address isn't proof of
//   anything.) Someone who studies in one course and teaches another has two.
//
//   Being in a linked school's platform counts as being in the school, the same
//   way an invite from its facilitator does.
//
// Nothing here uses the sign-in cookie inside the frame, where browsers block it.
// The pages carry a short-lived token instead; Visor itself opens in its own tab.
'use strict';
const crypto = require('crypto');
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
const STATE_MS = 10 * 60 * 1000, PAGE_MS = HOUR, CODE_DAYS = 7, MAX_DEPLOYMENTS = 200;
const PURPOSE = { state: 'lti-state', page: 'lti-page' };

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

// A uuid-shaped id from what makes something unique, so that two launches at the
// same moment make the same account or class, not two.
const idFrom = (kind, ...parts) => {
  const h = crypto.createHash('sha256').update([kind, ...parts].join('\u0000')).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const s = h.toString('hex');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};
const key40 = (...parts) => sha(parts.join('\u0000')).slice(0, 40);
const platformId = (issuer, clientId) => key40('platform', issuer, clientId);
const deploymentKey = (pid, deploymentId) => key40('deployment', pid, deploymentId);
const contextKey = (pid, deploymentId, contextId) => key40('context', pid, deploymentId, contextId);
const linkKey = (pid, deploymentId, contextId, linkId) => key40('link', pid, deploymentId, contextId, linkId);
const accountId = (pid, sub, kind) => idFrom('lti-user', pid, sub, kind);
const classIdFor = ctxKey => idFrom('lti-class', ctxKey);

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

/* ---------------- the service ---------------- */

function createLti(deps) {
  const { repo, sign, verify, getSecret, siteUrl, HttpError, fullName, classMaterials, termForClass, endClassSessions } = deps;
  const allowLocal = () => !IS_PROD && process.env.LTI_ALLOW_LOCAL === '1';
  const http = { json: (url, opts = {}) => ltiHttp.json(url, { ...opts, allowPrivate: allowLocal() }) };
  const keyFor = lti.keyStore({ getJson: url => http.json(url) });

  /* ---- the tool's key ---- */
  let keysCache = { at: 0, keys: null };
  async function toolKeys() {
    if (keysCache.keys && Date.now() - keysCache.at < 5 * 60 * 1000) return keysCache.keys;
    const saved = await repo.withRecords(async t => {
      const r = await t.get('ltikey', 'current');
      if (r) return r;
      const fresh = { id: 'current', keys: [lti.newKey()], updatedAt: now() };
      t.put('ltikey', fresh);
      return fresh;
    });
    keysCache = { at: Date.now(), keys: saved.keys };
    return saved.keys;
  }
  const signingKey = async () => (await toolKeys())[0];
  const services = lti.services({ http, getKey: signingKey });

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

  /* ---- platforms and deployments ---- */
  // A shared platform (no school) can come from the environment, for an app that's
  // listed for every school rather than registered by one: LTI_SCHOOLOGY_CLIENT_ID.
  function sharedPlatform() {
    const clientId = (process.env.LTI_SCHOOLOGY_CLIENT_ID || '').trim();
    return clientId ? { id: platformId(LMS.schoology.issuer, clientId), orgId: null, lms: 'schoology', name: LMS.schoology.label, ...LMS.schoology, clientId, status: 'active', shared: true } : null;
  }
  async function platformById(id) {
    const shared = sharedPlatform();
    if (shared && shared.id === id) return shared;
    return repo.getRecord('ltiplatform', id);
  }
  async function platformForLogin(issuer, clientId) {
    if (clientId) return platformById(platformId(issuer, clientId));
    const shared = sharedPlatform(), list = (await repo.listRecords('ltiplatform', {})).filter(p => p.issuer === issuer);
    if (shared && shared.issuer === issuer && !list.some(p => p.id === shared.id)) list.push(shared);
    return list.length === 1 ? list[0] : null;
  }
  // (`projectId` is one of the few fields records can be listed by; here it holds
  // the platform's id, and on a platform its school's)
  const deploymentsOf = pid => repo.listRecords('ltideployment', { projectId: pid });
  const platformsOf = orgId => repo.listRecords('ltiplatform', { projectId: orgId });
  const linkDeployment = (id, orgId, by) => repo.updateRecord('ltideployment', id, x => { x.orgId = orgId; x.status = 'linked'; x.linkedBy = by; x.linkedAt = now(); x.updatedAt = now(); });

  // Which installation a launch is from. A new one waits for a facilitator, unless
  // another installation in the same organization (the platform's own id for it)
  // is already linked.
  async function deploymentFor(platform, launch) {
    const id = deploymentKey(platform.id, launch.deploymentId), at = now();
    const found = await repo.getRecord('ltideployment', id);
    if (found) {
      if (found.status === 'linked' && found.guid === launch.platform.guid && Date.parse(found.lastLaunchAt) > Date.now() - HOUR) return found;
      const twin = found.status === 'pending' && launch.platform.guid ? await twinOf(platform, id, launch.platform.guid) : null;
      return repo.updateRecord('ltideployment', id, x => {
        x.lastLaunchAt = at; x.updatedAt = at;
        if (launch.platform.guid) x.guid = launch.platform.guid;
        if (launch.platform.name) x.lmsName = launch.platform.name;
        if (twin && x.status === 'pending') { x.orgId = twin.orgId; x.status = 'linked'; x.linkedBy = 'same-organization'; x.linkedAt = at; }
      });
    }
    const all = await deploymentsOf(platform.id);
    // A platform that keeps inventing installations isn't kept for long
    if (platform.orgId && all.length >= MAX_DEPLOYMENTS) throw new LtiError(429, 'installations', 'This LMS has too many unfinished connections. Ask your school’s Visor facilitator to check it.');
    const twin = launch.platform.guid ? all.find(d => d.id !== id && d.status === 'linked' && d.guid && d.guid === launch.platform.guid) || null : null;
    const d = { id, projectId: platform.id, platformId: platform.id, deploymentId: launch.deploymentId, orgId: twin ? twin.orgId : null, status: twin ? 'linked' : 'pending', guid: launch.platform.guid, lmsName: launch.platform.name, firstSeenAt: at, lastLaunchAt: at, updatedAt: at, ...(twin ? { linkedBy: 'same-organization', linkedAt: at } : {}) };
    await repo.putRecord('ltideployment', d);
    return d;
  }
  const twinOf = async (platform, id, guid) => (await deploymentsOf(platform.id)).find(d => d.id !== id && d.status === 'linked' && d.guid && d.guid === guid) || null;
  // The school a launch opens into: its installation is linked to one that still exists
  const orgOf = (core, dep) => (dep?.status === 'linked' && dep.orgId ? own(core.orgs, dep.orgId) || null : null);

  /* ---- accounts and classes ---- */
  // Whether an account already matches what the platform says about someone
  function accountCurrent(core, platform, org, who, kind) {
    const u = own(core.users, accountId(platform.id, who.sub, kind));
    if (!u || u.orgId !== org.id) return null;
    const named = nameFor(who, kind);
    if (named.named && (u.firstName !== named.firstName || u.lastName !== named.lastName)) return null;
    return (who.email || '') === (u.lms?.email || '') || !who.email ? u : null;
  }
  // Finds or makes the account for someone in the platform, admitted to `org`.
  // Only ever called inside withCore.
  function accountIn(core, platform, org, who, kind) {
    const id = accountId(platform.id, who.sub, kind), named = nameFor(who, kind);
    let u = own(core.users, id);
    if (!u) {
      u = { id, email: null, firstName: named.firstName, lastName: named.lastName, role: kind === 'teacher' ? 'teacher' : 'student', orgId: org.id, lms: { platformId: platform.id, sub: who.sub }, tutorialSeen: true, createdAt: now() };
      core.users[id] = u;
    } else if (named.named) { u.firstName = named.firstName; u.lastName = named.lastName; }
    u.orgId = org.id;
    delete u.schoolRequest;
    if (who.email) u.lms.email = who.email;
    return u;
  }
  // The class a course became: made the first time one of its teachers opens it
  function classIn(core, platform, launch, teacher, assistant, ctx) {
    const id = classIdFor(ctx);
    let cls = own(core.classes, id);
    if (!cls) {
      if (!teacher) return null;
      cls = classesLib.createClass(core, teacher, launch.context.title || launch.context.label || 'Class');
      delete core.classes[cls.id];
      Object.assign(cls, { id, joinOpen: false, lms: { platformId: platform.id, kind: platform.lms, context: ctx, title: launch.context.title } });
      cls.termId = termForClass(teacher);
      core.classes[id] = cls;
    } else if (teacher && !classesLib.staffRole(cls, teacher.id)) classesLib.assignTeacher(cls, teacher.id, assistant ? 'assistant' : 'teacher');
    return cls;
  }

  /* ---- courses, items and launches ---- */
  // The course's record, written only when something about it changed
  async function courseRecord(platform, dep, launch, classId) {
    const id = contextKey(platform.id, dep.deploymentId, launch.context.id), want = { title: launch.context.title, label: launch.context.label, nrpsUrl: launch.nrps?.url };
    const found = await repo.getRecord('lticontext', id);
    const stale = !found || (classId && found.classId !== classId) || (want.title && want.title !== found.title) || (want.nrpsUrl && want.nrpsUrl !== found.nrpsUrl);
    if (!stale) return found;
    const at = now();
    return repo.withRecords(async t => {
      const r = (await t.get('lticontext', id)) || { id, platformId: platform.id, deploymentId: dep.deploymentId, contextId: launch.context.id, classId: null, createdAt: at };
      for (const k of ['title', 'label', 'nrpsUrl']) if (want[k]) r[k] = want[k];
      if (classId) r.classId = classId;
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
    const found = await repo.getRecord('ltilink', id);
    if (found && found.assignmentId === assignment.id && (!lineitem || (found.lineitem === lineitem && found.canScore === canScoreWith(launch.ags)))) return found;
    return repo.withRecords(async t => {
      const r = (await t.get('ltilink', id)) || { id, platformId: platform.id, deploymentId: dep.deploymentId, contextId: launch.context.id, linkId: launch.link.id, createdAt: at };
      Object.assign(r, { assignmentId: assignment.id, classId: assignment.classId, title: launch.link.title || r.title || '', updatedAt: at });
      if (lineitem) { r.lineitem = lineitem; r.canScore = canScoreWith(launch.ags); }
      t.put('ltilink', r);
      return r;
    });
  }
  const findLink = (platform, dep, launch) => (launch.link ? repo.getRecord('ltilink', linkKey(platform.id, dep.deploymentId, launch.context.id, launch.link.id)) : null);

  const notice = (title, body) => ({ view: 'notice', title, body });

  // A launch, admitted: the person's account, the class their course became, and
  // what they're doing there. Or a page saying why not.
  async function openLaunch(platform, launch) {
    const core = await repo.readCore(), dep = await deploymentFor(platform, launch), org = orgOf(core, dep), { kind, assistant } = launch.roles;
    // Who's shown the link that connects it. An app shared by every school (no owner
    // of its own) can only be connected by someone who runs the platform: any teacher
    // could otherwise tie their whole district to a school of theirs.
    if (!org) return { view: 'pending', dep, canConnect: platform.orgId ? kind === 'teacher' || kind === 'admin' : !!launch.roles.admin };
    if (kind === 'mentor') return notice('Visor is for students and teachers', 'Open the assignment from a teacher or student account. Parents and observers can ask the teacher to show them the work.');
    if (kind === 'admin') return notice('Visor opens inside a course', 'You’re an administrator here, not a teacher or student of this course. Open Visor as someone who teaches it or takes it.');
    if (kind === 'unknown') return notice('Visor couldn’t tell your role', 'Your platform didn’t say whether you teach this course or take it. Open Visor from inside the course, or ask your administrator.');
    if (!launch.context) return notice('Open Visor from a course', 'Visor needs to know which course it’s in. Open it from a course’s materials.');
    const teacher = kind === 'teacher', ctx = contextKey(platform.id, dep.deploymentId, launch.context.id);
    // Most launches change nothing, so they don't write to the account list
    const known = accountCurrent(core, platform, org, launch, kind), had = own(core.classes, classIdFor(ctx));
    const inClass = known && had && (teacher ? !!classesLib.staffRole(had, known.id) : had.studentIds.includes(known.id));
    let user = known, cls = had || null;
    if (!known || (!cls && teacher) || (cls && !cls.archived && !inClass)) {
      const out = await repo.withCore(c => {
        const orgNow = own(c.orgs, org.id);
        if (!orgNow) throw new HttpError(404, 'That school isn’t on Visor anymore.');
        const u = accountIn(c, platform, orgNow, launch, teacher ? 'teacher' : 'student');
        const k = classIn(c, platform, launch, teacher ? u : null, assistant, ctx);
        if (k && !teacher && !k.archived) classesLib.enroll(k, u.id);
        return { user: u, cls: k };
      });
      user = out.user; cls = out.cls;
    }
    const record = await courseRecord(platform, dep, launch, cls?.id);
    if (!cls) return notice('Your teacher hasn’t set up Visor for this course yet', 'Ask them to open Visor from this course once. Then you’ll be able to come back here.');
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
    // another class. Nobody sees it from here; its teacher may copy it across.
    if (a.classId !== cls.id) return { view: 'copy', assignment: a, teacher, canCopy: teacher && teachesFor(await repo.readCore(), a, user.id) };
    await rememberLink(platform, dep, launch, a);
    if (!teacher && !a.publishedAt) return notice('This assignment isn’t open yet', 'Your teacher has put it away for now.');
    return { view: 'assignment', assignment: await followDue(a, launch, teacher) };
  }

  // Everyone who signs in through a platform is signed out of Visor, everywhere, and
  // their extensions disconnected. Used when a school turns the platform off.
  async function signOutAll(pid) {
    const ids = await repo.withCore(c => {
      const list = Object.values(c.users).filter(u => u.lms?.platformId === pid);
      for (const u of list) u.sessionEpoch = (u.sessionEpoch || 0) + 1;
      return list.map(u => u.id);
    });
    for (let i = 0; i < ids.length; i += 20) await Promise.all(ids.slice(i, i + 20).map(id => repo.deleteRecords('exttoken', { studentId: id }).catch(() => {})));
    return ids.length;
  }

  /* ---- pages inside the frame ---- */
  // What one page may do: the launch it came from, for an hour
  const pageToken = (opened, extra = {}) => seal({ u: opened.user.id, t: opened.teacher ? 1 : 0, p: opened.platform.id, d: opened.dep.id, c: opened.cls.id, x: opened.record.id, ...extra }, PURPOSE.page, PAGE_MS);
  const EXPIRED = 'This page has expired. Open it again from your course.';
  async function fromToken(raw) {
    const t = await unseal(raw, PURPOSE.page);
    if (!t) throw new HttpError(401, EXPIRED);
    const core = await repo.readCore(), user = own(core.users, t.u), cls = own(core.classes, t.c);
    const [platform, dep] = [await platformById(t.p), await repo.getRecord('ltideployment', t.d)];
    if (!user?.lms || user.lms.platformId !== t.p || !platform || platform.status === 'disconnected' || dep?.status !== 'linked' || !cls || !orgOf(core, dep)) throw new HttpError(401, EXPIRED);
    if (t.t && !classesLib.isClassTeacher(cls, user.id)) throw new HttpError(403, 'You don’t teach this class anymore.');
    if (!t.t && !cls.studentIds.includes(user.id)) throw new HttpError(403, 'You aren’t in this class anymore.');
    return { token: t, core, user, cls, dep, platform, record: await repo.getRecord('lticontext', t.x), teacher: !!t.t };
  }
  const teacherToken = async raw => { const got = await fromToken(raw); if (!got.teacher) throw new HttpError(403, 'Only teachers can do that.'); return got; };

  /* ---- making assignments from inside a platform ---- */
  // The form a teacher filled in, as a writing assignment
  const PRESET_WRITING = { 'in-class': assignmentsLib.PRESETS['in-class'].writing, homework: assignmentsLib.PRESETS.homework.writing };
  async function makeAssignment(cls, user, form = {}, { fromLms = true } = {}) {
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
    a.publishedAt = now(); a.publishedBy = user.id;
    if (graded) a.lmsPoints = points;
    else a.lmsUngraded = true;
    if (fromLms) a.dueFromLms = true;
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
  function itemFor(a) {
    return lti.contentItem({
      title: a.title, url: `${siteUrl()}/lti/launch`, points: a.type === 'writing' && !a.lmsUngraded ? a.lmsPoints || 100 : null, lineItem: a.type === 'writing' && !a.lmsUngraded, dueAt: a.dueAt,
      // Schoology fills in the last one, with the due date set there, at every launch
      custom: { visor_assignment: a.id, visor_due: '$com.schoology.Assignment.dueDateIso' }
    });
  }

  /* ---- the gradebook ---- */
  const tries = (link, u) => link.platformId === u.lms.platformId && !!link.lineitem && link.canScore !== false;
  // Called after anything that changes what a student's work says. Finds out what
  // the gradebook should be told, and tells it. Never throws: what couldn't be sent
  // waits, and is tried again from the teacher's page or at the next change.
  async function docChanged(docId, { wait = 2500 } = {}) {
    try {
      const doc = await repo.getRecord('doc', docId);
      if (!doc) return;
      const links = await repo.listRecords('ltilink', { assignmentId: doc.assignmentId });
      if (!links.length) return;
      const u = own((await repo.readCore()).users, doc.studentId);
      if (!u?.lms || !links.some(l => tries(l, u))) return;
      const a = await repo.getRecord('assignment', doc.assignmentId);
      if (!a || a.classId !== doc.classId) return;
      const r = await repo.withRecords(async t => {
        const had = await t.get('ltiscore', docId);
        const want = standing(doc, a.lmsPoints, had?.sent);
        if (!want) return null;
        const hash = sha(JSON.stringify(want)).slice(0, 24);
        if (had && had.hash === hash && had.status === 'sent') return null;
        const rec = { ...(had || { id: docId, docId, assignmentId: doc.assignmentId, classId: doc.classId, studentId: doc.studentId, attempts: 0 }), want, hash, status: 'waiting', updatedAt: now() };
        if (had?.hash !== hash) rec.attempts = 0;
        t.put('ltiscore', rec);
        return rec;
      });
      if (r) await Promise.race([send(r, links, u), new Promise(res => setTimeout(res, wait))]);
    } catch (err) { console.warn('lti score:', err.message); }
  }
  async function send(r, links, u) {
    const targets = links.filter(l => tries(l, u));
    try {
      for (const l of targets) {
        const platform = await platformById(l.platformId);
        if (!platform || platform.status === 'disconnected') throw new Error('disconnected');
        await services.postScore(platform, l.lineitem, { userId: u.lms.sub, activity: r.want.activity, grading: r.want.grading, given: r.want.given, max: r.want.max });
      }
      await repo.updateRecord('ltiscore', r.id, x => { if (x.hash === r.hash) { x.status = 'sent'; x.sent = r.want; x.sentAt = now(); x.error = null; } x.updatedAt = now(); });
      return true;
    } catch (err) {
      await repo.updateRecord('ltiscore', r.id, x => { if (x.hash === r.hash) { x.status = 'failed'; x.attempts = (x.attempts || 0) + 1; x.error = String(err.code || err.reason || err.message).slice(0, 120); } x.updatedAt = now(); });
      return false;
    }
  }
  // Tries again what hasn't been sent for an assignment (all of it, or what failed)
  async function resend(assignmentId, { all = false, limit = 60 } = {}) {
    const list = (await repo.listRecords('ltiscore', { assignmentId })).filter(x => x.status !== 'sent' && (all || (x.attempts || 0) < 5)).slice(0, limit);
    const links = await repo.listRecords('ltilink', { assignmentId }), core = await repo.readCore();
    let sent = 0;
    for (let i = 0; i < list.length; i += 4) {
      const part = await Promise.all(list.slice(i, i + 4).map(r => { const u = own(core.users, r.studentId); return u?.lms ? send(r, links, u) : false; }));
      sent += part.filter(Boolean).length;
    }
    return { tried: list.length, sent };
  }
  // Where an assignment stands in the platform, for its teacher
  async function scoreState(assignmentId) {
    const [scores, links] = await Promise.all([repo.listRecords('ltiscore', { assignmentId }), repo.listRecords('ltilink', { assignmentId })]);
    const count = s => scores.filter(x => x.status === s).length;
    return { linked: links.length > 0, column: links.some(l => l.lineitem && l.canScore !== false), sent: count('sent'), waiting: count('waiting'), failed: scores.filter(x => x.status === 'failed').map(x => ({ studentId: x.studentId, error: x.error, attempts: x.attempts || 0 })) };
  }

  /* ---- the class list ---- */
  // Adds the course's students to its class, and takes out those the platform no
  // longer lists (only people it put there). Needs the names and roles service.
  async function syncRoster(core, platform, record, cls) {
    if (!record?.nrpsUrl) throw new HttpError(409, 'Your platform isn’t sharing class lists with Visor. Turn on “Names and Roles” for it, then open Visor again from the course.');
    const org = own(core.orgs, cls.orgId);
    if (!org) throw new HttpError(409, 'This class isn’t in a school.');
    let list;
    try { list = await services.members(platform, record.nrpsUrl); } catch (err) { throw new HttpError(502, 'Visor couldn’t read the class list from your platform just now. Try again in a moment.'); }
    const learners = list.members.filter(m => m.active && m.roles.kind === 'student');
    const out = await repo.withCore(c => {
      const orgNow = own(c.orgs, org.id), k = own(c.classes, cls.id);
      if (!orgNow || !k) return null;
      const keep = new Set();
      let added = 0;
      for (const m of learners) {
        const u = accountIn(c, platform, orgNow, { sub: m.id, given: m.given, family: m.family, name: m.name, email: m.email }, 'student');
        if (!k.studentIds.includes(u.id)) { classesLib.enroll(k, u.id); added += 1; }
        keep.add(u.id);
      }
      // Who it put in, and no longer lists. Not if the list was cut short, is empty,
      // or drops most of the class at once: that's more likely a bad answer.
      const mine = k.studentIds.filter(id => own(c.users, id)?.lms?.platformId === platform.id), gone = mine.filter(id => !keep.has(id));
      const strange = gone.length > 5 && gone.length > mine.length / 2;
      const removing = list.complete && learners.length && !strange ? gone : [];
      for (const id of removing) {
        classesLib.removeStudent(k, id);
        for (const p of Object.values(c.projects)) if (p.classId === k.id) p.studentIds = p.studentIds.filter(x => x !== id);
      }
      return { added, removed: removing, total: learners.length, held: gone.length - removing.length };
    });
    if (!out) throw new HttpError(404, 'That class isn’t on Visor anymore.');
    for (const id of out.removed) await endClassSessions(id, cls.id);
    await repo.updateRecord('lticontext', record.id, x => { x.syncedAt = now(); x.syncedCount = out.total; x.updatedAt = now(); });
    return { added: out.added, removed: out.removed.length, total: out.total, held: out.held };
  }

  /* ---- what a platform sends, for whoever is setting it up ---- */
  // Which parts of a launch were there, never what was in them, and the last few
  // reasons one was refused. A launch is hard to look inside from the outside, so
  // this is how a facilitator finds out that names aren't shared, or that the
  // gradebook service isn't on.
  const noted = new Map(), notedParts = new Map();
  const due = (key, ms) => { const t = Date.now(); if (t - (noted.get(key) || 0) < ms) return false; if (noted.size > 5000) noted.clear(); noted.set(key, t); return true; };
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
    if (deep) { if (due(`${platform.id}|deep`, 60 * 1000)) await diagnostics(platform, r => { r.seen.addMaterials = now(); }); return; }
    const part = {
      name: !!(launch.given || launch.family || launch.name), email: !!launch.email, course: !!launch.context, gradebook: canScoreWith(launch.ags), classList: !!launch.nrps, organization: !!launch.platform.guid,
      // Only an assignment made by Visor's own form asks for it
      dueDate: !launch.custom.visor_assignment ? null : raw && !raw.startsWith('$') ? 'sent' : raw ? 'blank' : 'none'
    };
    // Now and then, or soon after something about it changed
    const key = `${platform.id}|${kind}`, text = JSON.stringify(part), changed = notedParts.get(key) !== text;
    if (!due(key, changed ? 1000 : 60 * 1000)) return;
    notedParts.set(key, text);
    await diagnostics(platform, r => { r.seen[kind] = { at: now(), ...part }; });
  }
  async function noteProblem(platform, code) {
    if (!due(`${platform.id}|problem|${code}`, 10 * 1000)) return;
    await diagnostics(platform, r => { r.problems = [{ at: now(), code: String(code).slice(0, 40) }, ...r.problems].slice(0, 15); });
  }
  const diagnosticsOf = async pid => { const r = await repo.getRecord('ltidiag', pid); return r ? { seen: r.seen, problems: r.problems } : null; };

  /* ---- connecting an installation to a school ---- */
  async function makeConnectCode(platform, dep, launch) {
    const code = crypto.randomBytes(24).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 16).toUpperCase();
    if (code.length < 16) return makeConnectCode(platform, dep, launch);
    await repo.putRecord('lticode', {
      id: key40('code', code), platformId: platform.id, deploymentKey: dep.id, deploymentId: dep.deploymentId, course: launch.context?.title || '', by: launch.name || `${launch.given} ${launch.family}`.trim(), lmsName: launch.platform.name,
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
    lti, LMS, allowLocal, toolKeys, signingKey, services, keyFor, seal, unseal, useNonce, sharedPlatform, platformById, platformForLogin, deploymentsOf, platformsOf, signOutAll, linkDeployment,
    orgOf, openLaunch, itemView, noteLaunch, noteProblem, diagnosticsOf, rememberLink, pageToken, fromToken, teacherToken, makeAssignment, copyAssignment, itemFor, docChanged, resend, scoreState, syncRoster, makeConnectCode, codeRecord, teachesFor
  };
}

module.exports = { createLti, LMS, PURPOSE, STATE_MS, PAGE_MS, platformId, deploymentKey, contextKey, linkKey, accountId, classIdFor, nameFor, standing, key40 };
