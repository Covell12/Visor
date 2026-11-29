// A stand-in for Schoology: a real HTTP server with its own signing key, sign-in
// page, token endpoint, gradebook and class list, checking what Visor sends it the
// way a platform would. Nothing here reaches the internet.
'use strict';
const http = require('http');
const crypto = require('crypto');
const { signJwt, newKey, decodeJwt, checkSignature } = require('../../lib/lti');

const C = n => `https://purl.imsglobal.org/spec/lti/claim/${n}`;
const SCORE = 'https://purl.imsglobal.org/spec/lti-ags/scope/score', NRPS = 'https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly';
const R = { teacher: ['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor'], student: ['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'], admin: ['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator'], ta: ['http://purl.imsglobal.org/vocab/lis/v2/membership/Instructor#TeachingAssistant'], mentor: ['http://purl.imsglobal.org/vocab/lis/v2/membership#Mentor'] };

class FakeLms {
  constructor({ clientId = '1234567', deploymentId = 'dep-1' } = {}) {
    this.clientId = clientId; this.deploymentId = deploymentId;
    this.keys = [newKey()];
    this.scores = [];
    this.members = [];
    this.pageSize = 2;
    this.down = false;       // the services answer 503
    this.rejectScores = 0;   // answer this many score posts with an error
    this.tokens = new Map();
    this.assertions = [];
    this.tokenCount = 0;
    this.seenTokens = new Set();
  }
  async start() {
    this.server = http.createServer((req, res) => this.handle(req, res).catch(e => { res.writeHead(500); res.end(e.message); }));
    await new Promise(r => this.server.listen(0, '127.0.0.1', r));
    this.server.keepAliveTimeout = 120000;
    this.base = `http://127.0.0.1:${this.server.address().port}`;
    this.issuer = this.base;
  }
  stop() { return new Promise(r => this.server.close(r)); }
  // What a facilitator types about it, once they've been given Visor's addresses
  config() { return { name: 'Fake Schoology', issuer: this.issuer, clientId: this.clientId, authUrl: `${this.base}/auth`, tokenUrl: `${this.base}/token`, jwksUrl: `${this.base}/jwks` }; }
  async handle(req, res) {
    const u = new URL(req.url, this.base);
    let body = '';
    for await (const c of req) body += c;
    const answer = (status, v, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)); };
    if (u.pathname === '/jwks') { this.jwksCalls = (this.jwksCalls || 0) + 1; return answer(200, { keys: this.keys.map(k => k.publicJwk) }); }
    if (this.down) return answer(503, { error: 'down' });
    if (this.tokenDown && u.pathname === '/token') return answer(404, { error: 'no' });
    if (u.pathname === '/token') {
      const p = new URLSearchParams(body);
      const a = decodeJwt(p.get('client_assertion'));
      this.assertions.push({ claims: a.payload, scope: p.get('scope'), grant: p.get('grant_type'), type: p.get('client_assertion_type') });
      // A platform checks Visor's signature with Visor's published keys
      const keys = (await (await fetch(this.toolJwks)).json()).keys, key = keys.find(k => k.kid === a.header.kid);
      const ok = p.get('grant_type') === 'client_credentials' && p.get('client_assertion_type') === 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' && checkSignature(a, key) && a.payload.iss === this.clientId && a.payload.sub === this.clientId && a.payload.aud === `${this.base}/token` && a.payload.exp * 1000 > Date.now();
      if (!ok || this.seenTokens.has(a.payload.jti)) return answer(400, { error: 'invalid_client' });
      this.seenTokens.add(a.payload.jti);
      const token = crypto.randomBytes(12).toString('hex');
      this.tokens.set(token, p.get('scope'));
      this.tokenCount++;
      return answer(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, scope: p.get('scope') });
    }
    const scope = this.tokens.get(String(req.headers.authorization || '').replace('Bearer ', '')) || '';
    if (u.pathname.endsWith('/scores') && req.method === 'POST') {
      if (!scope.includes(SCORE)) return answer(401, { error: 'scope' });
      const wait = this.delays?.length ? this.delays.shift() : this.delayMs;
      if (wait) await new Promise(r => setTimeout(r, wait));
      if (this.forbid > 0) { this.forbid--; return answer(403, { error: 'slow down' }); }
      if (this.unknown?.has(JSON.parse(body).userId)) return answer(404, { error: 'no such student' });
      if (this.gone?.has(u.pathname.replace(/\/scores$/, ''))) { this.deadTries = (this.deadTries || 0) + 1; return answer(404, { error: 'gone' }); }
      if (this.rejectScores > 0) { this.rejectScores--; return answer(500, { error: 'nope' }); }
      if (req.headers['content-type'] !== 'application/vnd.ims.lis.v1.score+json') return answer(415, {});
      this.scores.push({ lineitem: u.pathname.replace(/\/scores$/, ''), query: u.search, ...JSON.parse(body) });
      return answer(200, {});
    }
    if (u.pathname === '/members') {
      if (!scope.includes(NRPS)) return answer(401, { error: 'scope' });
      const from = Number(u.searchParams.get('from')) || 0, list = this.members.slice(from, from + this.pageSize), next = from + this.pageSize < this.members.length ? `${this.base}/members?from=${from + this.pageSize}` : null;
      return answer(200, { id: 'x', context: { id: 'c1' }, members: list }, next ? { Link: `<${next}>; rel="next"` } : {});
    }
    answer(404, { error: 'not found' });
  }
  // Someone in the course: what a launch says about them
  user(sub, role = 'student', extra = {}) { return { sub, roles: R[role] || role, given_name: extra.given ?? sub, family_name: extra.family ?? 'Tester', name: `${extra.given ?? sub} ${extra.family ?? 'Tester'}`, email: extra.email ?? `${sub}@school.test`, ...extra }; }
  claims({ user, type = 'LtiResourceLinkRequest', context = { id: 'c1', title: 'English 10: Period 3', label: 'ENG10' }, link = null, custom = {}, deployment = this.deploymentId, deep = null, ags = null, nrps = true, guid = 'org-guid-1', nonce, target, exp = 300, extra = {} }) {
    const t = Math.floor(Date.now() / 1000);
    const c = { iss: this.issuer, aud: this.clientId, sub: user.sub, exp: t + exp, iat: t, nonce, name: user.name, given_name: user.given_name, family_name: user.family_name, email: user.email, [C('version')]: '1.3.0', [C('message_type')]: type, [C('deployment_id')]: deployment, [C('target_link_uri')]: target, [C('roles')]: user.roles, [C('tool_platform')]: { guid, name: 'Fake Schoology', product_family_code: 'schoology' }, ...extra };
    if (context) c[C('context')] = context;
    if (link) c[C('resource_link')] = link;
    if (Object.keys(custom).length) c[C('custom')] = custom;
    if (ags) c['https://purl.imsglobal.org/spec/lti-ags/claim/endpoint'] = ags;
    if (nrps) c['https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice'] = { context_memberships_url: `${this.base}/members`, service_versions: ['2.0'] };
    if (deep) c['https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings'] = { accept_types: ['ltiResourceLink'], accept_multiple: false, deep_link_return_url: `${this.base}/dl-return`, data: 'opaque-data', ...deep };
    return c;
  }
  sign(claims, key = this.keys[0]) { return signJwt(claims, key); }
}

// What a browser does: start the login, let the platform answer, post the launch.
// Returns { status, html, data, login }.
async function launch(tool, lms, opts) {
  const target = opts.target || `${tool}/lti/launch`;
  const q = new URLSearchParams({ iss: opts.iss || lms.issuer, login_hint: 'hint-1', target_link_uri: target, lti_message_hint: 'mh' });
  if (opts.clientId !== null) q.set('client_id', opts.clientId || lms.clientId);
  const login = await fetch(`${lms.loginUrl || `${tool}/lti/login`}?${q}`, { redirect: 'manual', method: opts.loginMethod || 'GET', headers: {} });
  if (login.status !== 302) return { status: login.status, html: await login.text(), data: null, login };
  const to = new URL(login.headers.get('location')), state = to.searchParams.get('state'), nonce = to.searchParams.get('nonce');
  const claims = lms.claims({ ...opts, nonce: opts.nonce ?? nonce, target });
  let token = lms.sign(claims, opts.signKey);
  if (opts.mangle) token = opts.mangle(token);
  const form = new URLSearchParams({ id_token: token, state: opts.state ?? state });
  // (Where the platform was told to send it, as a real one would)
  const r = await fetch(opts.postTo || to.searchParams.get('redirect_uri'), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual' });
  const html = await r.text(), m = /<script type="application\/json" id="lti-data">([\s\S]*?)<\/script>/.exec(html);
  return { status: r.status, html, data: m ? JSON.parse(m[1]) : null, login, headers: r.headers, form, to };
}
module.exports = { FakeLms, launch, R, C };
