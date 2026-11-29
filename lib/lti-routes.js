// Visor's LTI routes: what an LMS calls (login, launch, keys), the pages inside its
// frame, and the connections a school's facilitator runs. lib/lti-service.js has
// the rules; lib/lti-pages.js the pages.
//
//   GET|POST /lti/login/<id>    a platform starts a launch (each registration its own)
//   POST     /lti/launch/<id>   the platform's signed launch comes back
//   GET      /lti/jwks/<id>     a registration's public keys
//   POST     /lti/open          a page in the frame opens Visor in its own tab
//   POST     /lti/api/…         what the frame's pages ask for (X-Visor-LTI)
//   /api/school/lms…, /api/lti/connect/…, /api/…/lms   used by the site itself
//
// Nothing in /lti/ reads the sign-in cookie except /lti/open, which checks that the
// request came from one of our own pages.
'use strict';
const express = require('express');
const crypto = require('crypto');
const schools = require('./schools');
const ltiHttp = require('./lti-http');
const pages = require('./lti-pages');
const { createLti, LMS, PURPOSE, STATE_MS, SHARED, key40 } = require('./lti-service');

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
  // Where a registration's launches come back to: its own address, which its LMS has
  // to have been given. One registered with someone else's client ID is refused by
  // their LMS, which was never given this address.
  const launchUrl = platform => self(platform.shared ? '/lti/launch' : `/lti/launch/${platform.id}`);
  const problem = (res, title, body, code, status = 400) => pages.page(res, pages.notice(title, body, { code }), { title, status });

  // A launch that can't go ahead, as a page. Details go to the log, never to the person.
  function refuse(res, err) {
    const known = err && (err instanceof P.LtiError || err instanceof HttpError || (err.name === 'ClassError' || err.status >= 400 && err.status < 500) && typeof err.message === 'string');
    if (!known) console.error('lti:', err); else console.warn('lti launch refused:', err.code || err.status, err.message);
    problem(res, known ? 'Visor couldn’t open' : 'Something went wrong', known ? err.message : 'Try again in a moment.', known ? err.code : 'server', known ? err.status || 400 : 500);
  }

  // ---- starting a launch ----
  const login = pid => ah(async (req, res) => {
    const q = { ...req.query, ...(req.body || {}) };
    const issuer = oneLine(q.iss, 300), clientId = oneLine(q.client_id, 255), target = oneLine(q.target_link_uri, 2000), hint = typeof q.login_hint === 'string' ? q.login_hint.slice(0, 4000) : '';
    if (!issuer || !hint || !target) return problem(res, 'Visor couldn’t open', 'That request isn’t complete.', 'login-request');
    const platform = await lti.platformById(pid(req));
    const named = { issuer, clientId };
    if (!platform || platform.status === 'draft') return pages.page(res, { view: 'unknown', ...named }, { status: 404 });
    if (platform.status === 'disconnected') return problem(res, 'This connection is turned off', 'Ask your school’s Visor facilitator to turn it back on.', 'disconnected', 403);
    if (issuer !== platform.issuer || (clientId && clientId !== platform.clientId)) {
      await lti.noteProblem(platform, issuer !== platform.issuer ? 'login-iss' : 'login-client');
      return pages.page(res, { view: 'unknown', ...named, saved: { clientId: platform.clientId, issuer: platform.issuer } }, { status: 404 });
    }
    // Any address on this site: some platforms send the app's own address for a launch
    // from a menu. It's only checked; where a launch goes doesn't depend on it.
    let ok = false;
    try { ok = new URL(target).origin === origin(); } catch {}
    if (!ok) return problem(res, 'Visor couldn’t open', 'That address isn’t one Visor opens.', 'target');
    // (By address as well as by platform, so that someone flooding this can only
    // keep themselves out. A whole school can share an address, so it's generous.)
    if (!throttleAllow(`lti:${platform.id}:${req.ip}`, 6000, 5 * 60 * 1000)) return problem(res, 'Too many launches at once', 'Wait a minute, then open it again.', 'busy', 429);
    const nonce = crypto.randomBytes(24).toString('base64url');
    const state = await lti.seal({ n: nonce, p: platform.id, h: crypto.createHash('sha256').update(hint).digest('hex').slice(0, 16) }, PURPOSE.state, STATE_MS);
    res.redirect(302, P.loginUrl(platform, { loginHint: hint, messageHint: typeof q.lti_message_hint === 'string' ? q.lti_message_hint.slice(0, 4000) : '', redirectUri: launchUrl(platform), state, nonce }));
  });
  // A registration's id, as made by Visor: anything else isn't one
  const PID = ':pid([a-z0-9]{24})', mine = req => req.params.pid;
  app.get(`/lti/login/${PID}`, login(mine));
  app.post(`/lti/login/${PID}`, login(mine));
  // The app every school shares, if there is one, keeps a plain address
  app.get('/lti/login', login(() => SHARED));
  app.post('/lti/login', login(() => SHARED));

  // ---- the launch itself ----
  const launched = pid => ah(async (req, res) => {
    let from = null; // the platform, once it's known
    try {
      const b = req.body || {};
      if (b.error) throw new P.LtiError(400, 'platform-error', 'Your platform didn’t finish signing you in. Open it again from your course.');
      const state = await lti.unseal(b.state, PURPOSE.state);
      if (!state) throw new P.LtiError(400, 'state', 'That launch took too long. Open it again from your course.');
      // (A launch that comes back to one registration's address was started for it)
      if (state.p !== pid(req)) throw new P.LtiError(400, 'state', 'That launch was for another connection. Open it again from your course.');
      const platform = await lti.platformById(state.p);
      if (!platform || platform.status !== 'active') throw new P.LtiError(403, 'disconnected', 'This connection is turned off.');
      from = platform;
      const claims = await P.checkLaunch({ idToken: b.id_token, platform, nonce: state.n, keyFor: lti.keyFor });
      if (!(await lti.useNonce(platform, state.n))) throw new P.LtiError(400, 'replay', 'That launch has already been opened. Open it again from your course.');
      await lti.markVerified(platform);
      const launch = P.readLaunch(claims);
      // Never worth holding up a class of launches for
      await Promise.race([lti.noteLaunch(platform, launch), new Promise(r => setTimeout(r, 300))]);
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
  });
  app.post(`/lti/launch/${PID}`, launched(mine));
  app.post('/lti/launch', launched(() => SHARED));

  async function drawLaunch(res, launch, opened, lmsName) {
    const item = await lti.itemView(launch, opened);
    if (item.view === 'notice') return pages.page(res, { ...item, lms: lmsName });
    const who = `${opened.user.firstName} ${opened.user.lastName}`.trim();
    const base = { lms: lmsName, me: who, course: opened.record.title || opened.cls.name, className: opened.cls.name, classId: opened.cls.id, teacher: opened.teacher, formAction: '/lti/open' };
    const token = extra => lti.pageToken(opened, extra);
    if (item.view === 'missing') return pages.page(res, { view: 'notice', title: 'This isn’t set up yet', body: 'Your teacher hasn’t chosen a Visor assignment for it.', lms: lmsName });
    // (`ca`, not `a`: a page for an assignment in another class can't open it)
    if (item.view === 'copy') return pages.page(res, { ...base, view: 'copy', token: await token({ ...(item.canCopy ? { ca: item.assignment.id } : {}), l: linkOf(launch) }), assignment: item.canCopy ? { title: item.assignment.title } : null, canCopy: item.canCopy, list: opened.teacher ? await pickList(opened.cls) : [] });
    if (item.view === 'choose') return pages.page(res, { ...base, view: 'choose', token: await token({ l: linkOf(launch) }), list: await pickList(opened.cls), gone: item.gone });
    if (item.view === 'deep') {
      const d = await saveDeep(opened, launch);
      // A platform may send the answer on to another address of its own
      return pages.page(res, { ...base, view: 'deep', token: await token({ dl: d.id }), list: await pickList(opened.cls), multiple: launch.deep.multiple }, { formTo: lti.allowLocal() ? ['https:', 'http:'] : ['https:'] });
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
    if (launch.deep.badData) throw new P.LtiError(400, 'data', 'Your platform sent something Visor can’t send back.');
    let ok = null;
    try { ok = new URL(launch.deep.returnUrl); } catch {}
    if (!ok || !(ok.protocol === 'https:' || (lti.allowLocal() && ok.protocol === 'http:'))) throw new P.LtiError(400, 'return-url', 'Your platform didn’t say where to send the assignment.');
    const rec = { id: crypto.randomBytes(16).toString('hex'), platformId: opened.platform.id, deploymentId: opened.dep.deploymentId, returnUrl: ok.toString(), data: launch.deep.data, multiple: launch.deep.multiple, userId: opened.user.id, classId: opened.cls.id, contextId: launch.context.id, updatedAt: now() };
    await repo.putRecord('ltideep', rec);
    return { id: rec.id };
  }
  // What the page shows about one assignment
  async function assignmentData(a, opened) {
    const w = a.writing || {}, out = { assignment: { id: a.id, title: a.title, type: a.type, dueAt: a.dueAt || null, published: !!a.publishedAt, mode: w.mode || null, timeLimitMin: w.timeLimitMin || null, needsExtension: !!w.requireExtension } };
    if (opened.teacher) {
      const docs = a.type === 'writing' ? await repo.listRecords('doc', { assignmentId: a.id }) : [];
      const here = new Set(opened.cls.studentIds), count = s => docs.filter(d => here.has(d.studentId) && d.status === s).length;
      return { ...out, counts: a.type === 'writing' ? { students: here.size, inProgress: count('in-progress'), submitted: count('submitted'), returned: count('returned') } : { students: here.size }, scores: a.type === 'writing' ? await lti.scoreState(a.id, docs) : null, canSync: !!opened.record?.nrpsUrl, syncDue: !!opened.record?.nrpsUrl && !(Date.parse(opened.record.syncedAt || 0) > Date.now() - 12 * 60 * 60 * 1000) };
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
    if (!throttleAllow(`ltimake:${got.user.id}`, 60, 60 * 60 * 1000)) throw new HttpError(429, 'Wait a while before adding more.');
    return lti.makeAssignment(got.cls, got.user, body.form || {});
  };

  // Deep linking: make or pick an assignment, and answer with the signed item
  app.post('/lti/api/deep-link', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), rec = await deepFor(got);
    const a = await pickOrMake(got, req.body || {});
    const jwt = P.deepLinkJwt({ platform: got.platform, deploymentId: rec.deploymentId, data: rec.data, items: [lti.itemFor(a, launchUrl(got.platform))], key: await lti.signingKey(got.platform.id) });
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
    if (!throttleAllow(`ltimake:${got.user.id}`, 60, 60 * 60 * 1000)) throw new HttpError(429, 'Wait a while before adding more.');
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
    res.json({ view: got.teacher ? 'teacher' : 'student', ...(await assignmentData(a, got)) });
  }));
  app.post('/lti/api/sync', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req));
    if (!throttleAllow(`ltisync:${got.cls.id}`, 4, 60 * 1000)) throw new HttpError(429, 'That was just updated. Wait a minute.');
    res.json(await lti.syncRoster(got.core, got.platform, got.dep, got.record, got.cls));
  }));
  app.post('/lti/api/resend', ah(async (req, res) => {
    const got = await lti.teacherToken(tok(req)), a = got.token.a;
    if (!a) throw new HttpError(404, 'no assignment');
    if (!throttleAllow(`ltiresend:${a}`, 6, 60 * 1000)) throw new HttpError(429, 'Wait a minute before trying again.');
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
    if (from !== origin() && !((!from || from === 'null') && req.get('sec-fetch-site') === 'same-origin')) return problem(res, 'Visor couldn’t open', 'Open it from your course.', 'origin', 403);
    let got;
    try { got = await lti.fromToken(req.body?.token); } catch (err) { return refuse(res, err); }
    const { token, user, cls, teacher, core } = got;
    // The assignment has to still be in this class
    const a = token.a ? await repo.getRecord('assignment', token.a) : null;
    const path = a && a.classId === cls.id ? openPath(a.id, req.body?.to, teacher) : `/class/${cls.id}`;
    const here = currentUser(req, core);
    if (here && here.id !== user.id && req.body?.switch !== '1') {
      return pages.page(res, { view: 'switch', me: `${user.firstName} ${user.lastName}`.trim(), other: fullName(here), token: req.body.token, to: oneLine(req.body?.to, 20) });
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

  // ---- a registration's public keys ----
  const jwksFor = pid => ah(async (req, res) => {
    const id = pid(req), platform = await lti.platformById(id);
    if (!platform) return problem(res, 'Not found', 'There’s no connection at this address.', 'unknown-platform', 404);
    const { keys } = await lti.toolKeys(id);
    res.set({ 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
    res.json(P.jwks(keys));
  });
  app.get(`/lti/jwks/${PID}`, jwksFor(mine));
  app.get('/lti/jwks', jwksFor(() => SHARED));

  // ═══ the site's own side ═══

  // ---- connections a school's facilitator runs ----
  const addressesOf = id => ({ login: self(`/lti/login/${id}`), redirect: self(`/lti/launch/${id}`), jwks: self(`/lti/jwks/${id}`), domain: new URL(siteUrl()).host });
  const publicDep = (d, orgId) => ({ id: d.id, name: d.lmsName || '', status: d.status === 'forgotten' ? 'pending' : d.status, linkedAt: d.linkedAt || null, lastLaunchAt: d.lastLaunchAt, mine: d.orgId === orgId || !d.orgId });
  const publicPlatform = async (p, core) => {
    const deps = await lti.deploymentsOf(p.id), classes = Object.values(core.classes).filter(c => c.lms?.platformId === p.id);
    return { id: p.id, lms: p.lms, name: p.name, diagnostics: await lti.diagnosticsOf(p.id), issuer: p.issuer, clientId: p.clientId, status: p.status, createdAt: p.createdAt, courses: classes.length, urls: addressesOf(p.id), deployments: deps.map(d => publicDep(d, p.orgId)) };
  };
  app.get('/api/school/lms', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true });
    const list = (await lti.platformsOf(org.id)).filter(p => p.status !== 'gone');
    const shared = (await lti.deploymentsFor(org.id)).filter(d => d.platformId === SHARED);
    // (One entry for each of their accounts; a person is shown once)
    const blocked = [...new Map(Object.entries(org.lmsBlocked || {}).map(([id, b]) => [b.person || id, { id, name: b.name, at: b.at }])).values()];
    res.json({
      platforms: await Promise.all(list.filter(p => p.status !== 'draft').map(p => publicPlatform(p, core))), drafts: list.filter(p => p.status === 'draft').map(p => ({ id: p.id, lms: p.lms, urls: addressesOf(p.id) })),
      shared: shared.length ? { name: LMS.schoology.label, deployments: shared.map(d => publicDep(d, org.id)) } : null, blocked, lms: Object.fromEntries(Object.entries(LMS).map(([id, l]) => [id, { label: l.label, ...(l.issuer ? { known: true } : {}) }]))
    });
  }));
  const URL_FIELDS = [['issuer', 'The issuer'], ['authUrl', 'The sign-in address'], ['tokenUrl', 'The token address'], ['jwksUrl', 'The public keys address']];
  // What a facilitator typed about their LMS, checked. A known LMS's addresses are
  // Visor's, whatever is sent; another's can't be one of theirs.
  const KNOWN_HOSTS = Object.values(LMS).filter(l => l.issuer).flatMap(l => [l.issuer, l.authUrl, l.tokenUrl, l.jwksUrl]).map(u => new URL(u).hostname.split('.').slice(-2).join('.'));
  function platformBody(p, b) {
    const known = LMS[p.lms].issuer ? LMS[p.lms] : null, clientId = oneLine(b.clientId, 255);
    if (!clientId || /\s/.test(clientId)) throw new HttpError(400, 'Enter the client ID your LMS shows for Visor.');
    const out = { name: oneLine(b.name, 60) || LMS[p.lms].label, clientId };
    for (const [k, label] of URL_FIELDS) {
      const v = known ? known[k] : oneLine(b[k], 500);
      if (!v) throw new HttpError(400, `${label} is needed.`);
      let u;
      try { u = ltiHttp.checkUrl(v, lti.allowLocal()); } catch { throw new HttpError(400, `${label} must be a public https address.`); }
      const host = u.hostname.replace(/\.$/, '');
      if (!known && KNOWN_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) throw new HttpError(400, 'Choose Schoology above: Visor already has its addresses.');
      out[k] = v;
    }
    // One LMS signs people in, hands out tokens and publishes its keys in one place.
    // Keys from one place with tokens from another would let whoever wrote the keys
    // make launches up, and have Visor use the real LMS's tokens for them.
    if (!known && new Set(['authUrl', 'tokenUrl', 'jwksUrl'].map(k => new URL(out[k]).host.replace(/\.(?=$|:)/, ''))).size > 1) throw new HttpError(400, 'The sign-in, token and public keys addresses must all be on the same site.');
    // The app every school shares has its own connection
    const shared = lti.sharedPlatform();
    if (shared && shared.issuer === out.issuer && shared.clientId === out.clientId) throw new HttpError(409, 'That’s Visor’s own app, which is already connected. Open Visor in your LMS to link it.');
    return out;
  }
  // Start one: its addresses, to put in the LMS before there's a client ID. Each has
  // its own key, so what's registered for one school is no use to another.
  app.post('/api/school/lms', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { me, org } = schoolFor(req, core, { run: true }), kind = own(LMS, req.body?.lms) ? req.body.lms : null;
    if (!kind) throw new HttpError(400, 'Pick your LMS.');
    if (!throttleAllow(`ltireg:${org.id}`, 20, 60 * 60 * 1000)) throw new HttpError(429, 'Too many connections. Try again later.');
    const all = (await lti.platformsOf(org.id)).filter(p => p.status !== 'gone'), draft = all.find(p => p.status === 'draft' && p.lms === kind);
    if (draft) return res.json({ platform: { id: draft.id, lms: kind, status: 'draft', urls: addressesOf(draft.id) } });
    if (all.length >= 10) throw new HttpError(409, 'A school can have at most 10 connections. Remove one you don’t use.');
    const id = crypto.randomBytes(18).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 24).toLowerCase();
    await repo.putRecord('ltiplatform', { id, orgId: org.id, projectId: org.id, lms: kind, name: LMS[kind].label, status: 'draft', clientId: '', createdBy: me.id, createdAt: now(), updatedAt: now() });
    res.json({ platform: { id, lms: kind, status: 'draft', urls: addressesOf(id) } });
  }));
  const myPlatform = async (req, org) => {
    const p = await repo.getRecord('ltiplatform', req.params.id);
    if (!p || p.orgId !== org.id || p.status === 'gone') throw new HttpError(404, 'connection not found');
    return p;
  };
  // Finish one (its client ID and, for other LMSs, its addresses), or turn it off
  // (nobody can launch through it) or on again
  app.patch('/api/school/lms/:id', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true });
    const p = await myPlatform(req, org), b = req.body || {};
    if (b.clientId !== undefined) {
      const fields = platformBody(p, b);
      // Once it's been used, its addresses and client ID are what its key, its accounts
      // and its linked installations were made for
      if (p.verifiedAt && ['issuer', 'clientId', 'authUrl', 'tokenUrl', 'jwksUrl'].some(k => fields[k] !== p[k])) throw new HttpError(409, 'This connection has been used, so its client ID and addresses can’t change. Add a new connection instead.');
      const saved = await repo.updateRecord('ltiplatform', p.id, x => { Object.assign(x, fields); if (x.status === 'draft') x.status = 'active'; x.updatedAt = now(); });
      return res.json({ platform: await publicPlatform(saved, core) });
    }
    if (!['active', 'disconnected'].includes(b.status) || p.status === 'draft') throw new HttpError(400, 'Turn it on or off.');
    const saved = await repo.updateRecord('ltiplatform', p.id, x => { x.status = b.status; x.updatedAt = now(); });
    // Off means off now, not when people's two-week sign-ins run out
    if (b.status === 'disconnected') await lti.signOutPlatform(p.id);
    res.json({ platform: await publicPlatform(saved, core) });
  }));
  // Remove one that isn't on: its installations, codes and key go with it. Its classes
  // and essays stay, but nobody can open Visor through it again.
  app.delete('/api/school/lms/:id', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true }), p = await myPlatform(req, org);
    if (p.status === 'active') throw new HttpError(409, 'Turn this connection off first.');
    await lti.removePlatform(p);
    res.json({ ok: true });
  }));
  // Forget an installation: everyone from it is signed out, and it has to be linked
  // again before anyone can open Visor from it. Nothing links it back by itself.
  app.delete('/api/school/lms/:id/deployments/:dep', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), { org } = schoolFor(req, core, { run: true });
    const shared = req.params.id === SHARED, p = shared ? lti.sharedPlatform() : await myPlatform(req, org);
    const d = await repo.getRecord('ltideployment', req.params.dep);
    if (!p || !d || d.platformId !== p.id || d.orgId !== org.id) throw new HttpError(404, 'installation not found');
    await lti.forgetDeployment(d);
    res.json({ ok: true, platform: shared ? null : await publicPlatform(p, core) });
  }));
  // Someone a facilitator took out of Visor: let back, next time they open it
  app.post('/api/school/lms/people/:userId/restore', requireAuth, ah(async (req, res) => {
    const { org } = schoolFor(req, await repo.readCore(), { run: true });
    if (!own(org.lmsBlocked || {}, req.params.userId)) throw new HttpError(404, 'not found');
    await lti.unblockPerson(org.id, req.params.userId);
    res.json({ ok: true });
  }));

  // ---- linking an installation, with the code shown inside the LMS ----
  // Anyone signed in can look, so a teacher can check what the link is. Only a
  // facilitator of the school it would join can confirm.
  async function connectView(core, me, code) {
    const r = await lti.codeRecord(code), platform = await lti.platformById(r.platformId);
    if (!platform || platform.status !== 'active') throw new HttpError(409, 'That connection is turned off.');
    const org = me.orgId ? own(core.orgs, me.orgId) : null, runs = !!org && schools.isFacilitator(org, me.id);
    const mineToo = platform.orgId == null || platform.orgId === org?.id;
    const why = !runs ? 'Only a school’s Visor facilitator can connect it. Send this page’s address to yours.' : !mineToo ? 'This connection was set up by another school.' : null;
    const d = await repo.getRecord('ltideployment', r.deploymentKey);
    return { r, platform, d, org, problem: d?.status === 'linked' ? 'This installation is already connected.' : why };
  }
  app.get('/api/lti/connect/:code', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), me = meOrThrow(req, core), v = await connectView(core, me, req.params.code);
    res.json({ lms: v.platform.name || LMS[v.platform.lms]?.label || 'LMS', lmsName: v.r.lmsName || '', course: v.r.course, by: v.r.by, shared: !!v.platform.shared, school: publicOrg(v.org), problem: v.problem });
  }));
  app.post('/api/lti/connect/:code', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), me = meOrThrow(req, core), v = await connectView(core, me, req.params.code);
    if (v.problem) throw new HttpError(v.problem.startsWith('Only') ? 403 : 409, v.problem);
    // (One use: every code for this installation goes, not just this one)
    await repo.deleteRecords('lticode', { docId: v.d.id });
    await lti.linkDeployment(v.d.id, v.org.id, me.id);
    res.json({ ok: true, school: publicOrg(v.org) });
  }));

  // ---- what the site's pages show about a class or assignment from an LMS ----
  app.get('/api/classes/:id/lms', requireAuth, ah(async (req, res) => {
    const got = teacherClass(req, await repo.readCore()), lms = got.cls.lms;
    if (!lms) return res.json({ lms: null });
    const [platform, rec] = [await lti.platformById(lms.platformId), (await repo.listRecords('lticontext', { classId: got.cls.id }))[0]];
    const dep = rec?.depId ? await repo.getRecord('ltideployment', rec.depId) : null;
    res.json({ lms: { name: platform?.name || LMS[lms.kind]?.label || 'your LMS', status: platform?.status || 'gone', course: rec?.title || lms.title || '', canSync: !!rec?.nrpsUrl && platform?.status === 'active' && dep?.status === 'linked' && dep.orgId === got.cls.orgId, syncedAt: rec?.syncedAt || null, syncedCount: rec?.syncedCount ?? null } });
  }));
  app.post('/api/classes/:id/lms/sync', requireAuth, ah(async (req, res) => {
    const core = await repo.readCore(), got = teacherClass(req, core), rec = got.cls.lms ? (await repo.listRecords('lticontext', { classId: got.cls.id }))[0] : null;
    if (!rec) throw new HttpError(409, 'This class isn’t connected to an LMS.');
    const platform = await lti.platformById(rec.platformId), dep = rec.depId ? await repo.getRecord('ltideployment', rec.depId) : null;
    if (!platform || platform.status !== 'active' || dep?.status !== 'linked') throw new HttpError(409, 'That connection is turned off.');
    if (!throttleAllow(`ltisync:${got.cls.id}`, 4, 60 * 1000)) throw new HttpError(429, 'That was just updated. Wait a minute.');
    res.json(await lti.syncRoster(core, platform, dep, rec, got.cls));
  }));
  app.get('/api/assignments/:id/lms', requireAuth, ah(async (req, res) => {
    const got = await teacherAssignment(req, await repo.readCore());
    const links = await repo.listRecords('ltilink', { assignmentId: got.a.id });
    if (!links.length) return res.json({ lms: null });
    const platform = await lti.platformById(links[0].platformId), first = await lti.scoreState(got.a.id);
    // A quiet second try for what couldn't be sent, worked out from the essays now
    await Promise.race([lti.resend(got.a.id), new Promise(r => setTimeout(r, 2500))]).catch(() => {});
    res.json({ lms: { name: platform?.name || LMS[platform?.lms]?.label || 'your LMS', points: got.a.lmsPoints || null, ...(first.column ? await lti.scoreState(got.a.id) : first) } });
  }));
  app.post('/api/assignments/:id/lms/resend', requireAuth, ah(async (req, res) => {
    const got = await teacherAssignment(req, await repo.readCore());
    if (!throttleAllow(`ltiresend:${got.a.id}`, 6, 60 * 1000)) throw new HttpError(429, 'Wait a minute before trying again.');
    const r = await lti.resend(got.a.id, { all: true });
    res.json({ ...r, ...(await lti.scoreState(got.a.id)) });
  }));

  // Nothing else is here (the site's own pages aren't served under /lti)
  app.use('/lti', (req, res) => problem(res, 'Not found', 'There’s nothing at this address.', 'not-found', 404));

  return { docChanged: lti.docChanged, blockPerson: lti.blockPerson, blockPeople: lti.blockPeople, checkBlock: lti.checkBlock };
};
