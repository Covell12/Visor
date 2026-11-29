// Visor's LTI routes: what an LMS calls (login, launch, keys), the pages inside its
// frame, and the connections a school's facilitator runs. lib/lti-service.js has
// the rules; lib/lti-pages.js the pages.
//
//   GET|POST /lti/login        a platform starts a launch
//   POST     /lti/launch       the platform's signed launch comes back
//   GET      /lti/jwks.json    Visor's public keys
//   POST     /lti/open         a page in the frame opens Visor in its own tab
//   POST     /lti/api/…        what the frame's pages ask for (X-Visor-LTI)
//   /api/school/lms…, /api/lti/connect/…, /api/…/lms   used by the site itself
//
// Nothing in /lti/ reads the sign-in cookie except /lti/open, which checks that the
// request came from one of our own pages.
'use strict';
const express = require('express');
const crypto = require('crypto');
const schools = require('./schools');
const classesLib = require('./classes');
const ltiHttp = require('./lti-http');
const pages = require('./lti-pages');
const { createLti, LMS, PURPOSE, STATE_MS, platformId, key40 } = require('./lti-service');

const own = (obj, key) => (key != null && Object.prototype.hasOwnProperty.call(obj, String(key)) ? obj[String(key)] : undefined);
const oneLine = (v, max) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const now = () => new Date().toISOString();

module.exports = function ltiRoutes(app, deps) {
  const { repo, ah, HttpError, requireAuth, currentUser, signIn, meOrThrow, fullName, publicOrg, siteUrl, schoolFor, throttle, teacherClass, teacherAssignment } = deps;
  const throttleAllow = throttle.allow;
  const lti = createLti(deps);
  const P = lti.lti;

  // ---- /lti headers and bodies ----
  app.use('/lti', (req, res, next) => { pages.headers(res); next(); });
  app.use('/lti', express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 60 }));
  const origin = () => new URL(siteUrl()).origin;
  const self = path => `${siteUrl()}${path}`;
  const problem = (res, title, body, code, status = 400) => pages.page(res, pages.notice(title, body, { code }), { title, status });

  // A launch that can't go ahead, as a page. Details go to the log, never to the person.
  function refuse(res, err) {
    const known = err && (err instanceof P.LtiError || err instanceof HttpError);
    if (!known) console.error('lti:', err); else console.warn('lti launch refused:', err.code || err.status, err.message);
    problem(res, known ? 'Visor couldn’t open' : 'Something went wrong', known ? err.message : 'Try again in a moment.', known ? err.code : 'server', known ? err.status || 400 : 500);
  }

  // ---- starting a launch ----
  const login = async (req, res) => {
    const q = { ...req.query, ...(req.body || {}) };
    const issuer = oneLine(q.iss, 300), clientId = oneLine(q.client_id, 255), target = oneLine(q.target_link_uri, 2000), hint = typeof q.login_hint === 'string' ? q.login_hint.slice(0, 4000) : '';
    if (!issuer || !hint || !target) return problem(res, 'Visor couldn’t open', 'That request isn’t complete.', 'login-request');
    const platform = await lti.platformForLogin(issuer, clientId);
    if (!platform) return pages.page(res, { view: 'unknown', issuer, clientId }, { status: 404 });
    if (platform.status === 'disconnected') return problem(res, 'This connection is turned off', 'Ask your school’s Visor facilitator to turn it back on.', 'disconnected', 403);
    let ok = false;
    // Any address on this site: some platforms send the app's own address for a launch
    // from a menu. It's only checked; where a launch goes doesn't depend on it.
    try { ok = new URL(target).origin === origin(); } catch {}
    if (!ok) return problem(res, 'Visor couldn’t open', 'That address isn’t one Visor opens.', 'target');
    if (!throttleAllow(`lti:${platform.id}`, 3000, 5 * 60 * 1000)) return problem(res, 'Too many launches at once', 'Wait a minute, then open it again.', 'busy', 429);
    const nonce = crypto.randomBytes(24).toString('base64url');
    const state = await lti.seal({ n: nonce, p: platform.id, h: crypto.createHash('sha256').update(hint).digest('hex').slice(0, 16) }, PURPOSE.state, STATE_MS);
    res.redirect(302, P.loginUrl(platform, { loginHint: hint, messageHint: typeof q.lti_message_hint === 'string' ? q.lti_message_hint.slice(0, 4000) : '', redirectUri: self('/lti/launch'), state, nonce }));
  };
  app.get('/lti/login', ah(login));
  app.post('/lti/login', ah(login));

  // ---- the launch itself ----
  app.post('/lti/launch', ah(async (req, res) => {
    let from = null; // the platform, once it's known
    try {
      const b = req.body || {};
      if (b.error) throw new P.LtiError(400, 'platform-error', 'Your platform didn’t finish signing you in. Open it again from your course.');
      const state = await lti.unseal(b.state, PURPOSE.state);
      if (!state) throw new P.LtiError(400, 'state', 'That launch took too long. Open it again from your course.');
      const platform = await lti.platformById(state.p);
      if (!platform || platform.status === 'disconnected') throw new P.LtiError(403, 'disconnected', 'This connection is turned off.');
      from = platform;
      const claims = await P.checkLaunch({ idToken: b.id_token, platform, nonce: state.n, keyFor: lti.keyFor });
      if (!(await lti.useNonce(platform, state.n))) throw new P.LtiError(400, 'replay', 'That launch has already been opened. Open it again from your course.');
      const launch = P.readLaunch(claims);
      await lti.noteLaunch(platform, launch);
      const opened = await lti.openLaunch(platform, launch);
      const lmsName = platform.name || LMS[platform.lms]?.label || 'your LMS';
      if (opened.view === 'notice') return pages.page(res, { ...pages.notice(opened.title, opened.body), lms: lmsName });
      if (opened.view === 'pending') {
        let connect = null;
        if (opened.canConnect && throttleAllow(`lticode:${opened.dep.id}`, 30, 60 * 60 * 1000)) connect = await lti.makeConnectCode(platform, opened.dep, launch);
        return pages.page(res, { view: 'pending', lms: lmsName, connect: connect ? connect.url : null, canConnect: opened.canConnect });
      }
      await drawLaunch(res, launch, opened, lmsName);
    } catch (err) {
      if (from) await lti.noteProblem(from, err.code || err.status || 'server');
      refuse(res, err);
    }
  }));

  async function drawLaunch(res, launch, opened, lmsName) {
    const item = await lti.itemView(launch, opened);
    if (item.view === 'notice') return pages.page(res, { ...item, lms: lmsName });
    const who = `${opened.user.firstName} ${opened.user.lastName}`.trim();
    const base = { lms: lmsName, me: who, course: opened.record.title || opened.cls.name, className: opened.cls.name, classId: opened.cls.id, teacher: opened.teacher, formAction: '/lti/open' };
    const token = extra => lti.pageToken(opened, extra);
    if (item.view === 'missing') return pages.page(res, { view: 'notice', title: 'This isn’t set up yet', body: 'Your teacher hasn’t chosen a Visor assignment for it.', lms: lmsName });
    if (item.view === 'copy') return pages.page(res, { ...base, view: 'copy', token: await token({ ca: item.assignment.id, l: linkOf(launch) }), assignment: { title: item.assignment.title }, canCopy: item.canCopy });
    if (item.view === 'choose') return pages.page(res, { ...base, view: 'choose', token: await token({ l: linkOf(launch) }), list: await pickList(opened.cls), gone: item.gone });
    if (item.view === 'deep') {
      const d = await saveDeep(opened, launch);
      return pages.page(res, { ...base, view: 'deep', token: await token({ dl: d.id }), list: await pickList(opened.cls), multiple: launch.deep.multiple }, { formTo: [d.origin] });
    }
    if (item.view === 'class') return pages.page(res, { ...base, view: 'class', token: await token() });
    return pages.page(res, { ...base, view: opened.teacher ? 'teacher' : 'student', token: await token({ a: item.assignment.id }), ...(await assignmentData(item.assignment, opened)) });
  }
  const linkOf = launch => ({ id: launch.link.id, title: launch.link.title, ags: launch.ags });
  // The class's published assignments, for picking one that already exists
  async function pickList(cls) {
    return (await repo.listRecords('assignment', { classId: cls.id })).filter(a => a.publishedAt).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 100)
      .map(a => ({ id: a.id, title: a.title, type: a.type, dueAt: a.dueAt || null }));
  }
  async function saveDeep(opened, launch) {
    let ok = null;
    try { ok = new URL(launch.deep.returnUrl); } catch {}
    if (launch.deep.badData) throw new P.LtiError(400, 'data', 'Your platform sent something Visor can’t send back.');
    if (!ok || !(ok.protocol === 'https:' || (lti.allowLocal() && ok.protocol === 'http:'))) throw new P.LtiError(400, 'return-url', 'Your platform didn’t say where to send the assignment.');
    const rec = { id: crypto.randomBytes(16).toString('hex'), platformId: opened.platform.id, deploymentId: opened.dep.deploymentId, returnUrl: ok.toString(), data: launch.deep.data, multiple: launch.deep.multiple, userId: opened.user.id, classId: opened.cls.id, contextId: launch.context.id, updatedAt: now() };
    await repo.putRecord('ltideep', rec);
    return { id: rec.id, origin: ok.origin };
  }
  // What the page shows about one assignment
  async function assignmentData(a, opened) {
    const w = a.writing || {}, out = { assignment: { id: a.id, title: a.title, type: a.type, dueAt: a.dueAt || null, published: !!a.publishedAt, mode: w.mode || null, timeLimitMin: w.timeLimitMin || null, needsExtension: !!w.requireExtension } };
    if (opened.teacher) {
      const docs = a.type === 'writing' ? await repo.listRecords('doc', { assignmentId: a.id }) : [];
      const mine = new Set(opened.cls.studentIds), count = s => docs.filter(d => mine.has(d.studentId) && d.status === s).length;
      return { ...out, counts: a.type === 'writing' ? { students: mine.size, inProgress: count('in-progress'), submitted: count('submitted'), returned: count('returned') } : { students: mine.size }, scores: a.type === 'writing' ? await lti.scoreState(a.id) : null, canSync: !!opened.record?.nrpsUrl, syncDue: !!opened.record?.nrpsUrl && !(Date.parse(opened.record.syncedAt || 0) > Date.now() - 12 * 60 * 60 * 1000) };
    }
    const doc = a.type === 'writing' ? (await repo.listRecords('doc', { assignmentId: a.id, studentId: opened.user.id }))[0] : null;
    return { ...out, doc: doc ? { status: doc.status, submittedAt: doc.submittedAt || null, score: doc.status === 'returned' && !doc.reopened ? doc.feedback?.score ?? null : null, outOf: doc.feedback?.outOf ?? null } : null };
  }

  // ---- pages in the frame asking for things ----
  const tok = req => req.headers['x-visor-lti'];
  const deepFor = async got => {
    const rec = got.token.dl ? await repo.getRecord('ltideep', got.token.dl) : null;
    if (!rec || rec.userId !== got.user.id || rec.classId !== got.cls.id || Date.parse(rec.updatedAt) < Date.now() - 2 * 60 * 60 * 1000) throw new HttpError(410, 'This page has expired. Open it again from your course.');
    return rec;
  };
  const pickOrMake = async (got, body) => {
    if (body.choice === 'existing') {
      const a = await repo.getRecord('assignment', String(body.assignmentId || ''));
      if (!a || a.classId !== got.cls.id || !a.publishedAt) throw new HttpError(404, 'That assignment isn’t in this class anymore.');
      return a;
    }
    return lti.makeAssignment(got.cls, got.user, body.form || {});
  };

  // Deep linking: make or pick an assignment, and answer with the signed item
  app.post('/lti/api/deep-link', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), rec = await deepFor(got);
    const a = await pickOrMake(got, req.body || {});
    const jwt = P.deepLinkJwt({ platform: got.platform, deploymentId: rec.deploymentId, data: rec.data, items: [lti.itemFor(a)], key: await lti.signingKey() });
    res.json({ url: rec.returnUrl, jwt, assignment: { id: a.id, title: a.title } });
  }));
  // An item that wasn't made by deep linking: say which assignment it is
  app.post('/lti/api/choose', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), l = got.token.l;
    if (!l) throw new HttpError(409, 'Open the item from your course first.');
    const a = await pickOrMake(got, req.body || {});
    await lti.rememberLink(got.platform, got.dep, { context: { id: got.record.contextId }, link: { id: l.id, title: l.title }, ags: l.ags }, a);
    res.json({ assignment: { id: a.id, title: a.title } });
  }));
  // A copied course: make this class its own copy of the assignment
  app.post('/lti/api/copy', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), l = got.token.l, a = got.token.ca ? await repo.getRecord('assignment', got.token.ca) : null;
    if (!a || !l || !lti.teachesFor(got.core, a, got.user.id)) throw new HttpError(403, 'Only someone who teaches the class it came from can copy it.');
    const copy = await lti.copyAssignment(got, a);
    await lti.rememberLink(got.platform, got.dep, { context: { id: got.record.contextId }, link: { id: l.id, title: l.title }, ags: l.ags }, copy);
    res.json({ assignment: { id: copy.id, title: copy.title } });
  }));
  // What's on the page now: a frame that's been left open asks again when it's looked at
  app.post('/lti/api/status', ah(async (req, res) => {
    const got = await lti.fromToken(tok(req));
    if (!throttleAllow(`ltistatus:${got.user.id}:${got.token.a || ''}`, 40, 60 * 1000)) throw new HttpError(429, 'Wait a moment.');
    const a = got.token.a ? await repo.getRecord('assignment', got.token.a) : null;
    if (!a || a.classId !== got.cls.id || (!got.teacher && !a.publishedAt)) return res.json({ gone: true });
    res.json({ view: got.teacher ? 'teacher' : 'student', ...(await assignmentData(a, { ...got, user: got.user })) });
  }));
  app.post('/lti/api/sync', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req));
    if (!throttleAllow(`ltisync:${got.cls.id}`, 4, 60 * 1000)) throw new HttpError(429, 'That was just updated. Wait a minute.');
    res.json(await lti.syncRoster(got.core, got.platform, got.record, got.cls));
  }));
  app.post('/lti/api/resend', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), a = got.token.a;
    if (!a) throw new HttpError(404, 'no assignment');
    res.json({ ...(await lti.resend(a, { all: true })), state: await lti.scoreState(a) });
  }));

  // ---- opening Visor in its own tab ----
  // The form post carries the page's token, and only works from our own pages: the
  // browser says which page a form came from (Origin, or Sec-Fetch-Site where Origin
  // is withheld), and another site can't fake either. The token says who; the cookie
  // (first-party here, in a tab of its own) is how Visor remembers. If someone else
  // is signed in on this browser, it asks before switching.
  app.post('/lti/open', ah(async (req, res) => {
    const from = req.get('origin');
    if (from !== origin() && !((!from || from === 'null') && req.get('sec-fetch-site') === 'same-origin')) { pages.headers(res); return problem(res, 'Visor couldn’t open', 'Open it from your course.', 'origin', 403); }
    let got;
    try { got = await lti.fromToken(req.body?.token); } catch (err) { return refuse(res, err); }
    const { token, user, cls, teacher, core } = got;
    // The assignment has to still be in this class
    const a = token.a ? await repo.getRecord('assignment', token.a) : null;
    const path = a && a.classId === cls.id ? openPath(a.id, req.body?.to, teacher) : `/class/${cls.id}`;
    const now = currentUser(req, core);
    if (now && now.id !== user.id && req.body?.switch !== '1') {
      return pages.page(res, { view: 'switch', me: `${user.firstName} ${user.lastName}`.trim(), other: fullName(now), token: req.body.token, to: oneLine(req.body?.to, 20) });
    }
    signIn(req, user);
    res.redirect(303, path);
  }));
  // Where in Visor a page may send someone
  function openPath(assignmentId, to, teacher) {
    const a = encodeURIComponent(assignmentId);
    if (!teacher) return to === 'assignment' ? `/a/${a}` : `/write/${a}`;
    return to === 'live' ? `/a/${a}?tab=live` : to === 'class' ? `/a/${a}?tab=submissions` : `/a/${a}`;
  }

  // ---- Visor's public keys ----
  app.get('/lti/jwks.json', ah(async (req, res) => {
    const keys = await lti.toolKeys();
    res.set({ 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
    res.json(P.jwks(keys));
  }));

  // ═══ the site's own side ═══

  // ---- connections a school's facilitator runs ----
  const toolInfo = () => ({ login: self('/lti/login'), redirect: self('/lti/launch'), jwks: self('/lti/jwks.json'), domain: new URL(siteUrl()).host });
  const publicPlatform = async (p, core) => {
    const deps = await lti.deploymentsOf(p.id), classes = Object.values(core.classes).filter(c => c.lms?.platformId === p.id);
    return { id: p.id, lms: p.lms, name: p.name, diagnostics: await lti.diagnosticsOf(p.id), issuer: p.issuer, clientId: p.clientId, status: p.status, createdAt: p.createdAt, courses: classes.length,
      deployments: deps.map(d => ({ id: d.id, name: d.lmsName || '', status: d.status, linkedAt: d.linkedAt || null, lastLaunchAt: d.lastLaunchAt, mine: d.orgId === p.orgId || !d.orgId })) };
  };
  app.get('/api/school/lms', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true });
    const list = await lti.platformsOf(org.id);
    res.json({ platforms: await Promise.all(list.map(p => publicPlatform(p, core))), tool: toolInfo(), lms: Object.fromEntries(Object.entries(LMS).map(([id, l]) => [id, { label: l.label, ...(l.issuer ? { known: true } : {}) }])) });
  }));
  const URL_FIELDS = [['issuer', 'The issuer'], ['authUrl', 'The sign-in address'], ['tokenUrl', 'The token address'], ['jwksUrl', 'The public keys address']];
  function platformBody(b) {
    const lmsId = own(LMS, b.lms) ? b.lms : null;
    if (!lmsId) throw new HttpError(400, 'Pick your LMS.');
    const known = LMS[lmsId].issuer ? LMS[lmsId] : null, clientId = oneLine(b.clientId, 255);
    if (!clientId || /\s/.test(clientId)) throw new HttpError(400, 'Enter the client ID your LMS shows for Visor.');
    const out = { lms: lmsId, name: oneLine(b.name, 60) || LMS[lmsId].label, clientId };
    for (const [k, label] of URL_FIELDS) {
      const v = known ? known[k] : oneLine(b[k], 500);
      if (!v) throw new HttpError(400, `${label} is needed.`);
      try { ltiHttp.checkUrl(v, lti.allowLocal()); } catch { throw new HttpError(400, `${label} must be a public https address.`); }
      out[k] = v.replace(/\/+$/, k === 'issuer' ? '' : '$&');
    }
    return out;
  }
  app.post('/api/school/lms', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { me, org } = schoolFor(req, core, { run: true }), p = platformBody(req.body || {});
    const id = platformId(p.issuer, p.clientId);
    if (!throttleAllow(`ltireg:${org.id}`, 20, 60 * 60 * 1000)) throw new HttpError(429, 'Too many connections. Try again later.');
    const shared = lti.sharedPlatform();
    if (shared && shared.id === id) throw new HttpError(409, 'That connection is already set up by Visor. Open Visor in your LMS to link it.');
    const had = await repo.getRecord('ltiplatform', id);
    // Someone else's. Not saying whose: only that this app's ID is taken.
    if (had && had.orgId !== org.id) throw new HttpError(409, 'Another school on Visor already uses that client ID.');
    if (!had && (await lti.platformsOf(org.id)).length >= 10) throw new HttpError(409, 'A school can have at most 10 connections.');
    const saved = { ...(had || { id, createdBy: me.id, createdAt: now() }), ...p, orgId: org.id, projectId: org.id, status: 'active', updatedAt: now() };
    await repo.putRecord('ltiplatform', saved);
    res.json({ platform: await publicPlatform(saved, core) });
  }));
  const myPlatform = async (req, org) => {
    const p = await repo.getRecord('ltiplatform', req.params.id);
    if (!p || p.orgId !== org.id) throw new HttpError(404, 'connection not found');
    return p;
  };
  // Turn a connection off (nobody can launch through it) or on again
  app.patch('/api/school/lms/:id', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true });
    const p = await myPlatform(req, org);
    if (!['active', 'disconnected'].includes(req.body?.status)) throw new HttpError(400, 'Turn it on or off.');
    const saved = await repo.updateRecord('ltiplatform', p.id, x => { x.status = req.body.status; x.updatedAt = now(); });
    // Off means off now, not when people's two-week sign-ins run out
    if (req.body.status === 'disconnected') await lti.signOutAll(p.id);
    res.json({ platform: await publicPlatform(saved, core) });
  }));
  // Forget an installation: the next launch from it asks to be linked again
  app.delete('/api/school/lms/:id/deployments/:dep', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true }), p = await myPlatform(req, org);
    const d = await repo.getRecord('ltideployment', req.params.dep);
    if (!d || d.platformId !== p.id || (d.orgId && d.orgId !== org.id)) throw new HttpError(404, 'installation not found');
    await repo.updateRecord('ltideployment', d.id, x => { x.status = 'pending'; x.orgId = null; x.linkedBy = null; x.updatedAt = now(); });
    res.json({ platform: await publicPlatform(p, core) });
  }));

  // ---- linking an installation, with the code shown inside the LMS ----
  // Anyone signed in can look, so a teacher can check what the link is. Only a
  // facilitator of the school it would join can confirm.
  async function connectView(core, me, code) {
    const r = await lti.codeRecord(code), platform = await lti.platformById(r.platformId);
    if (!platform || platform.status === 'disconnected') throw new HttpError(409, 'That connection is turned off.');
    const org = me.orgId ? own(core.orgs, me.orgId) : null, runs = !!org && schools.isFacilitator(org, me.id);
    const mine = platform.orgId == null || platform.orgId === org?.id;
    const why = !runs ? 'Only a school’s Visor facilitator can connect it. Send this page’s address to yours.' : !mine ? 'This connection was set up by another school.' : null;
    const d = await repo.getRecord('ltideployment', r.deploymentKey);
    return { r, platform, d, org, problem: d?.status === 'linked' ? 'This installation is already connected.' : why };
  }
  app.get('/api/lti/connect/:code', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), me = meOrThrow(req, core), v = await connectView(core, me, req.params.code);
    res.json({ lms: v.platform.name || LMS[v.platform.lms]?.label || 'LMS', lmsName: v.r.lmsName || '', course: v.r.course, by: v.r.by, school: publicOrg(v.org), problem: v.problem });
  }));
  app.post('/api/lti/connect/:code', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), me = meOrThrow(req, core), v = await connectView(core, me, req.params.code);
    if (v.problem) throw new HttpError(v.problem.startsWith('Only') ? 403 : 409, v.problem);
    await repo.deleteRecord('lticode', key40('code', String(req.params.code).toUpperCase()));
    await lti.linkDeployment(v.d.id, v.org.id, me.id);
    res.json({ ok: true, school: publicOrg(v.org) });
  }));

  // ---- what the site's pages show about a class or assignment from an LMS ----
  app.get('/api/classes/:id/lms', requireAuth, ah(async (req, res) => {
    const got = teacherClass(req, await repo.readCore()), lms = got.cls.lms;
    if (!lms) return res.json({ lms: null });
    const [platform, rec] = [await lti.platformById(lms.platformId), (await repo.listRecords('lticontext', { classId: got.cls.id }))[0]];
    res.json({ lms: { name: platform?.name || LMS[lms.kind]?.label || 'your LMS', status: platform?.status || 'gone', course: rec?.title || lms.title || '', canSync: !!rec?.nrpsUrl, syncedAt: rec?.syncedAt || null, syncedCount: rec?.syncedCount ?? null } });
  }));
  app.post('/api/classes/:id/lms/sync', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), got = teacherClass(req, core), rec = got.cls.lms ? (await repo.listRecords('lticontext', { classId: got.cls.id }))[0] : null;
    if (!rec) throw new HttpError(409, 'This class isn’t connected to an LMS.');
    const platform = await lti.platformById(rec.platformId);
    if (!platform || platform.status === 'disconnected') throw new HttpError(409, 'That connection is turned off.');
    if (!throttleAllow(`ltisync:${got.cls.id}`, 4, 60 * 1000)) throw new HttpError(429, 'That was just updated. Wait a minute.');
    res.json(await lti.syncRoster(core, platform, rec, got.cls));
  }));
  app.get('/api/assignments/:id/lms', requireAuth, ah(async (req, res) => {
    const got = await teacherAssignment(req, await repo.readCore());
    const links = await repo.listRecords('ltilink', { assignmentId: got.a.id });
    if (!links.length) return res.json({ lms: null });
    const platform = await lti.platformById(links[0].platformId), first = await lti.scoreState(got.a.id);
    // A quiet second try for what couldn't be sent
    if (first.waiting || first.failed.some(f => f.attempts < 5)) await Promise.race([lti.resend(got.a.id), new Promise(r => setTimeout(r, 2500))]);
    res.json({ lms: { name: platform?.name || LMS[platform?.lms]?.label || 'your LMS', ...(await lti.scoreState(got.a.id)) } });
  }));
  app.post('/api/assignments/:id/lms/resend', requireAuth, ah(async (req, res) => {
    const got = await teacherAssignment(req, await repo.readCore());
    if (!throttleAllow(`ltiresend:${got.a.id}`, 6, 60 * 1000)) throw new HttpError(429, 'Wait a minute before trying again.');
    const r = await lti.resend(got.a.id, { all: true });
    res.json({ ...r, ...(await lti.scoreState(got.a.id)) });
  }));

  return { docChanged: lti.docChanged };
};
