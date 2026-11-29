// LTI 1.3 and LTI Advantage, as the tool: what Schoology, Canvas and other
// learning platforms use to open Visor, sign people in, add Visor assignments to
// a course, send scores to the gradebook and read the class list.
//
// This file is the protocol only: keys, signed messages (JWTs), launches, deep
// linking answers, and the two services. It keeps nothing and knows nothing about
// Visor's accounts or classes (lib/lti-service.js does), so it can be tested on
// its own. Everything that reaches out goes through `http` (lib/lti-http.js).
//
// The specs: https://www.imsglobal.org/spec/lti/v1p3, the security framework,
// Deep Linking 2.0, Assignment and Grade Services 2.0, Names and Roles 2.0.
'use strict';
const crypto = require('crypto');

const CLAIM = {
  version: 'https://purl.imsglobal.org/spec/lti/claim/version',
  messageType: 'https://purl.imsglobal.org/spec/lti/claim/message_type',
  deploymentId: 'https://purl.imsglobal.org/spec/lti/claim/deployment_id',
  targetLinkUri: 'https://purl.imsglobal.org/spec/lti/claim/target_link_uri',
  roles: 'https://purl.imsglobal.org/spec/lti/claim/roles',
  context: 'https://purl.imsglobal.org/spec/lti/claim/context',
  resourceLink: 'https://purl.imsglobal.org/spec/lti/claim/resource_link',
  custom: 'https://purl.imsglobal.org/spec/lti/claim/custom',
  toolPlatform: 'https://purl.imsglobal.org/spec/lti/claim/tool_platform',
  lis: 'https://purl.imsglobal.org/spec/lti/claim/lis',
  ags: 'https://purl.imsglobal.org/spec/lti-ags/claim/endpoint',
  nrps: 'https://purl.imsglobal.org/spec/lti-nrps/claim/namesroleservice',
  dlSettings: 'https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings',
  dlContentItems: 'https://purl.imsglobal.org/spec/lti-dl/claim/content_items',
  dlData: 'https://purl.imsglobal.org/spec/lti-dl/claim/data',
  dlMsg: 'https://purl.imsglobal.org/spec/lti-dl/claim/msg'
};
const MESSAGES = { RESOURCE: 'LtiResourceLinkRequest', DEEP: 'LtiDeepLinkingRequest' };
const SCOPE = {
  score: 'https://purl.imsglobal.org/spec/lti-ags/scope/score',
  nrps: 'https://purl.imsglobal.org/spec/lti-nrps/scope/contextmembership.readonly'
};
const ROLE = { membership: 'http://purl.imsglobal.org/vocab/lis/v2/membership', institution: 'http://purl.imsglobal.org/vocab/lis/v2/institution/person', system: 'http://purl.imsglobal.org/vocab/lis/v2/system/person' };

const LEEWAY_S = 60;        // how far two clocks may differ
const LAUNCH_AGE_S = 600;   // how old a launch may be
const TOKEN_MAX = 64 * 1024;
const SUB_MAX = 255;

// code: a short machine word for logs and tests. message: what a person may see.
class LtiError extends Error {
  constructor(status, code, message) { super(message); this.name = 'LtiError'; this.status = status; this.code = code; }
}
const bad = (code, message) => new LtiError(400, code, message);

const b64 = v => Buffer.from(v).toString('base64url');
const unb64 = v => Buffer.from(String(v), 'base64url');
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
// Text someone else wrote: one line, no control characters (some stores refuse
// them) and none of the invisible ones that flip or hide text
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g, HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(CONTROL, ' ').replace(HIDDEN, '').trim().replace(/\s+/g, ' ').slice(0, max).trim() : '');
// An id as the platform gives it, or '' if it isn't one
const idText = (v, max = 255) => (typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : '');
// A web address of at most 2,000 characters, or ''
const urlText = v => { if (typeof v !== 'string' || v.length > 2000 || /[\u0000-\u0020\u007f]/.test(v)) return ''; try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? v : ''; } catch { return ''; } };

/* ---------------- the tool's own key ---------------- */

// A fresh RSA key. { kid, privatePem, publicJwk, createdAt }
const keyFrom = ({ privateKey, publicKey }, at) => {
  const jwk = publicKey.export({ format: 'jwk' });
  const kid = crypto.createHash('sha256').update(JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n })).digest('base64url').slice(0, 32);
  return { kid, privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicJwk: { kty: jwk.kty, n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' }, createdAt: at };
};
const newKey = (at = new Date().toISOString()) => keyFrom(crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), at);
// The same, without holding up the server while it's made
const newKeyAsync = (at = new Date().toISOString()) => new Promise((res, rej) => crypto.generateKeyPair('rsa', { modulusLength: 2048 }, (err, publicKey, privateKey) => (err ? rej(err) : res(keyFrom({ privateKey, publicKey }, at)))));
// What /lti/jwks.json serves. An older key stays listed so its signatures still check.
const jwks = keys => ({ keys: keys.map(k => k.publicJwk) });

/* ---------------- signed messages ---------------- */

function signJwt(payload, key) {
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: key.kid })), body = b64(JSON.stringify(payload));
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key.privatePem).toString('base64url')}`;
}
function decodeJwt(token) {
  if (typeof token !== 'string' || token.length > TOKEN_MAX) throw bad('token', 'That launch can’t be read.');
  const parts = token.split('.');
  if (parts.length !== 3) throw bad('token', 'That launch can’t be read.');
  try {
    const header = JSON.parse(unb64(parts[0]).toString('utf8')), payload = JSON.parse(unb64(parts[1]).toString('utf8'));
    if (!isObject(header) || !isObject(payload)) throw new Error('not objects');
    return { header, payload, signed: `${parts[0]}.${parts[1]}`, signature: unb64(parts[2]) };
  } catch { throw bad('token', 'That launch can’t be read.'); }
}
// Checks a signature against one public key (an RSA JWK of at least 2048 bits)
function checkSignature(decoded, jwk) {
  if (!jwk || jwk.kty !== 'RSA' || (jwk.use && jwk.use !== 'sig')) return false;
  let key;
  try { key = crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }); } catch { return false; }
  if ((key.asymmetricKeyDetails?.modulusLength || 0) < 2048) return false;
  return crypto.verify('RSA-SHA256', Buffer.from(decoded.signed), key, decoded.signature);
}

/* ---------------- platforms' public keys ---------------- */

// keyFor(platform, kid) -> the JWK, or throws. Kept for an hour. A key id that
// isn't known is fetched for again, but at most once a minute per platform, so
// junk launches can't make Visor hammer a platform.
function keyStore({ getJson, now = () => Date.now() }) {
  const cache = new Map();
  const HOUR = 36e5, MINUTE = 6e4, MAX = 200;
  async function load(url) {
    const { data } = await getJson(url);
    const keys = Array.isArray(data?.keys) ? data.keys.filter(isObject).slice(0, 50) : [];
    cache.set(url, { keys, at: now(), tried: now() });
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return keys;
  }
  return async function keyFor(platform, kid) {
    const url = platform.jwksUrl;
    let hit = cache.get(url);
    const find = keys => keys.find(k => k.kid === kid) || (!kid && keys.length === 1 ? keys[0] : null);
    if (hit && now() - hit.at < HOUR) {
      const found = find(hit.keys);
      if (found) return found;
      if (now() - hit.tried < MINUTE) throw new LtiError(401, 'unknown-key', 'That launch wasn’t signed with a key this platform publishes.');
      hit.tried = now();
    }
    let keys;
    try { keys = await load(url); } catch (e) {
      // An old list is better than none while the platform is unreachable
      const found = hit && find(hit.keys);
      if (found) return found;
      throw new LtiError(503, 'keys', 'Visor couldn’t reach the platform to check that launch. Try again in a moment.');
    }
    const found = find(keys);
    if (!found) throw new LtiError(401, 'unknown-key', 'That launch wasn’t signed with a key this platform publishes.');
    return found;
  };
}

/* ---------------- launches ---------------- */

// Where a login request sends the browser next: the platform's own sign-in page.
function loginUrl(platform, { loginHint, messageHint, redirectUri, state, nonce }) {
  const u = new URL(platform.authUrl);
  const set = (k, v) => { if (v != null && v !== '') u.searchParams.set(k, String(v)); };
  set('scope', 'openid'); set('response_type', 'id_token'); set('response_mode', 'form_post'); set('prompt', 'none');
  set('client_id', platform.clientId); set('redirect_uri', redirectUri); set('login_hint', loginHint);
  set('lti_message_hint', messageHint); set('state', state); set('nonce', nonce);
  return u.toString();
}

// A signed launch, checked. Returns its claims. The caller checks that `nonce`
// belongs to this launch (and that it hasn't been used before).
async function checkLaunch({ idToken, platform, nonce, keyFor, now = Date.now() }) {
  const d = decodeJwt(idToken);
  if (d.header.alg !== 'RS256') throw new LtiError(401, 'alg', 'That launch is signed in a way Visor doesn’t accept.');
  const claims = d.payload, t = Math.floor(now / 1000);
  // Who it's for is checked before anything is fetched on its word
  if (claims.iss !== platform.issuer) throw new LtiError(401, 'iss', 'That launch isn’t from the platform it says it is.');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(platform.clientId)) throw new LtiError(401, 'aud', 'That launch is for a different app.');
  if (aud.length > 1 && claims.azp !== platform.clientId) throw new LtiError(401, 'azp', 'That launch is for a different app.');
  if (claims.azp != null && claims.azp !== platform.clientId) throw new LtiError(401, 'azp', 'That launch is for a different app.');
  const key = await keyFor(platform, d.header.kid);
  if (!checkSignature(d, key)) throw new LtiError(401, 'signature', 'That launch’s signature doesn’t check out.');
  if (typeof claims.exp !== 'number' || claims.exp + LEEWAY_S < t) throw new LtiError(401, 'expired', 'That launch has expired. Open it again from your course.');
  if (typeof claims.iat !== 'number' || claims.iat - LEEWAY_S > t || t - claims.iat > LAUNCH_AGE_S + LEEWAY_S) throw new LtiError(401, 'iat', 'That launch has expired. Open it again from your course.');
  if (typeof claims.nonce !== 'string' || claims.nonce !== nonce) throw new LtiError(401, 'nonce', 'That launch doesn’t match the request Visor started. Open it again from your course.');
  if (claims[CLAIM.version] !== '1.3.0') throw new LtiError(400, 'version', 'Visor needs LTI 1.3.');
  if (!idText(claims[CLAIM.deploymentId])) throw new LtiError(400, 'deployment', 'That launch doesn’t say which installation it’s from.');
  const type = claims[CLAIM.messageType];
  if (type !== MESSAGES.RESOURCE && type !== MESSAGES.DEEP) throw new LtiError(400, 'message', 'Visor doesn’t handle this kind of launch.');
  if (!idText(claims.sub, SUB_MAX)) throw new LtiError(400, 'anonymous', 'Visor needs to know who you are. Ask your school to let Visor receive its users’ names.');
  return claims;
}

// Roles -> what they mean in this course. Context roles decide; a role that's only
// about the institution or the system says nothing about the course. `assistant`:
// helps teach it. `admin`: administers the platform, whatever they do in this course.
function classifyRoles(list) {
  const roles = (Array.isArray(list) ? list : []).filter(r => typeof r === 'string').slice(0, 50);
  const admin = roles.some(r => /[#/](Administrator|SysAdmin)$/.test(r) && (r.startsWith(ROLE.institution) || r.startsWith(ROLE.system)));
  const out = rolesInCourse(roles);
  return admin ? { ...out, admin: true } : out;
}
// A context role is …/membership#Instructor, or a sub-role of one,
// …/membership/Instructor#TeachingAssistant: the part before # is what it's a kind
// of, so …/membership/Learner#Instructor is a learner. Class lists may use short names.
function rolesInCourse(roles) {
  const base = r => (r.startsWith(`${ROLE.membership}/`) ? r.slice(ROLE.membership.length + 1).split('#')[0] : r.startsWith(`${ROLE.membership}#`) ? r.slice(ROLE.membership.length + 1) : r.startsWith('urn:lti:role:ims/lis/') ? r.slice(21).split('/')[0] : !r.includes(':') && !r.includes('#') ? r : null);
  const sub = r => (r.startsWith(`${ROLE.membership}/`) ? r.split('#')[1] || '' : '');
  const here = roles.map(r => ({ base: base(r), sub: sub(r) })).filter(r => r.base);
  const is = name => here.some(r => r.base === name);
  // Platforms send a sub-role along with its parent, so Instructor plus
  // Instructor#TeachingAssistant is an assistant; another sub-role makes a teacher
  const subs = here.filter(r => r.base === 'Instructor' && r.sub).map(r => r.sub), helps = subs.some(x => /TeachingAssistant|Grader/.test(x)), other = subs.some(x => !/TeachingAssistant|Grader/.test(x));
  if (is('Instructor') && (!helps || other)) return { kind: 'teacher', assistant: false };
  if (helps || is('TeachingAssistant') || is('ContentDeveloper')) return { kind: 'teacher', assistant: true };
  if (is('Learner') || is('Student')) return { kind: 'student' };
  if (is('Mentor') || roles.some(r => /[#/]Observer$/.test(r))) return { kind: 'mentor' };
  if (roles.some(r => /[#/](Administrator|SysAdmin)$/.test(r))) return { kind: 'admin' };
  return { kind: 'unknown' };
}

const emailText = v => { const e = oneLine(v, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : ''; };

// The claims Visor uses, with everything else left behind.
function readLaunch(claims) {
  const ctx = isObject(claims[CLAIM.context]) ? claims[CLAIM.context] : {}, link = isObject(claims[CLAIM.resourceLink]) ? claims[CLAIM.resourceLink] : {};
  const platform = isObject(claims[CLAIM.toolPlatform]) ? claims[CLAIM.toolPlatform] : {}, ags = isObject(claims[CLAIM.ags]) ? claims[CLAIM.ags] : {}, nrps = isObject(claims[CLAIM.nrps]) ? claims[CLAIM.nrps] : {};
  const dl = isObject(claims[CLAIM.dlSettings]) ? claims[CLAIM.dlSettings] : null;
  const custom = {};
  if (isObject(claims[CLAIM.custom])) for (const [k, v] of Object.entries(claims[CLAIM.custom]).slice(0, 50)) if (typeof v === 'string' && !['__proto__', 'constructor', 'prototype'].includes(k.toLowerCase())) custom[oneLine(k, 60).toLowerCase()] = oneLine(v, 500);
  return {
    type: claims[CLAIM.messageType], sub: claims.sub, deploymentId: claims[CLAIM.deploymentId], targetLinkUri: typeof claims[CLAIM.targetLinkUri] === 'string' ? claims[CLAIM.targetLinkUri].slice(0, 2000) : '',
    roles: classifyRoles(claims[CLAIM.roles]), given: oneLine(claims.given_name, 60), family: oneLine(claims.family_name, 60), name: oneLine(claims.name, 120), email: emailText(claims.email),
    context: idText(ctx.id) ? { id: ctx.id, title: oneLine(ctx.title, 120), label: oneLine(ctx.label, 80) } : null,
    link: idText(link.id) ? { id: link.id, title: oneLine(link.title, 200) } : null,
    custom,
    platform: { guid: oneLine(platform.guid, 255), name: oneLine(platform.name, 120), family: oneLine(platform.product_family_code, 60) },
    ags: urlText(ags.lineitem) || urlText(ags.lineitems) ? { lineitem: urlText(ags.lineitem) || null, scopes: Array.isArray(ags.scope) ? ags.scope.filter(s => typeof s === 'string').slice(0, 20) : [] } : null,
    nrps: urlText(nrps.context_memberships_url) ? { url: nrps.context_memberships_url } : null,
    deep: dl ? { returnUrl: urlText(dl.deep_link_return_url), data: typeof dl.data === 'string' && dl.data.length <= 8000 && !/[\u0000]/.test(dl.data) ? dl.data : null, badData: typeof dl.data === 'string' && (dl.data.length > 8000 || /[\u0000]/.test(dl.data)), types: Array.isArray(dl.accept_types) ? dl.accept_types : [], multiple: dl.accept_multiple === true, title: oneLine(dl.title, 200) } : null
  };
}

/* ---------------- deep linking ---------------- */

// A Visor assignment, as an item a course can show. `custom` comes back with every
// launch of it. Keys are lowercase: some platforms lose capitals.
function contentItem({ title, url, custom = {}, points = null, dueAt = null, lineItem = true }) {
  const item = { type: 'ltiResourceLink', title, url, custom };
  if (lineItem) item.lineItem = { label: title, scoreMaximum: points ?? 100, resourceId: custom.visor_assignment, tag: 'visor-assignment' };
  if (dueAt) item.submission = { endDateTime: dueAt };
  return item;
}
// The signed answer to a deep linking request
function deepLinkJwt({ platform, deploymentId, data, items, key, now = Date.now() }) {
  const t = Math.floor(now / 1000);
  const claims = {
    iss: platform.clientId, aud: [platform.issuer], iat: t, exp: t + 300, nonce: crypto.randomBytes(16).toString('base64url'), jti: crypto.randomUUID(),
    [CLAIM.messageType]: 'LtiDeepLinkingResponse', [CLAIM.version]: '1.3.0', [CLAIM.deploymentId]: deploymentId,
    [CLAIM.dlContentItems]: items
  };
  if (data != null) claims[CLAIM.dlData] = data;
  return signJwt(claims, key);
}

/* ---------------- the services ---------------- */

// The gradebook and the class list, reached with a token the platform gives Visor
// for its own signature. http: { json, request } (lib/lti-http.js).
function services({ http, getKey, now = () => Date.now(), maxPages = 20 }) {
  const tokens = new Map();
  async function accessToken(platform, scopes) {
    const scope = [...scopes].sort().join(' ');
    const id = [platform.id, platform.tokenUrl, platform.clientId, scope].join('|'), hit = tokens.get(id);
    if (hit && hit.until > now()) return hit.token;
    const t = Math.floor(now() / 1000), key = await getKey(platform);
    const assertion = signJwt({ iss: platform.clientId, sub: platform.clientId, aud: platform.tokenUrl, iat: t, exp: t + 300, jti: crypto.randomUUID() }, key);
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion, scope }).toString();
    let data;
    // (Its own kind of failure: a token that's refused says nothing about a gradebook column)
    try { data = (await http.json(platform.tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, maxBytes: 64 * 1024 })).data; } catch (err) { throw new LtiError(502, 'token', `The platform didn’t give Visor access (${err.reason || err.message}).`); }
    if (!data || typeof data.access_token !== 'string' || data.access_token.length > 8192) throw new LtiError(502, 'token', 'The platform didn’t give Visor access.');
    const life = Math.min(Math.max(Number(data.expires_in) || 3600, 60), 3600);
    if (tokens.size > 500) tokens.clear();
    tokens.set(id, { token: data.access_token, until: now() + (life - 30) * 1000 });
    return data.access_token;
  }
  // `lineitem` may carry a query: the path goes before it
  const scoresUrl = lineitem => { const u = new URL(lineitem); u.pathname = `${u.pathname.replace(/\/$/, '')}/scores`; return u.toString(); };

  // One student's standing on one assignment. score: { userId, activity, grading, given?, max?, comment?, at? }
  async function postScore(platform, lineitem, score) {
    const token = await accessToken(platform, [SCOPE.score]);
    const body = { timestamp: new Date(score.at ?? now()).toISOString(), userId: score.userId, activityProgress: score.activity, gradingProgress: score.grading };
    if (score.given != null) { body.scoreGiven = score.given; body.scoreMaximum = score.max; }
    await http.json(scoresUrl(lineitem), { maxBytes: 64 * 1024, method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/vnd.ims.lis.v1.score+json' }, body: JSON.stringify(body) });
  }

  // Everyone in a course: [{ id, roles, given, family, name, email, active }]
  async function members(platform, url, { limit = 1000 } = {}) {
    const token = await accessToken(platform, [SCOPE.nrps]);
    const out = [];
    let next = url, pages = 0, complete = true;
    while (next) {
      if (++pages > maxPages || out.length >= limit) { complete = false; break; }
      const r = await http.json(next, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.ims.lti-nrps.v2.membershipcontainer+json' } });
      for (const m of Array.isArray(r.data?.members) ? r.data.members : []) {
        if (out.length >= limit) { complete = false; break; }
        if (!m || !idText(m.user_id, SUB_MAX)) continue;
        out.push({ id: m.user_id, roles: classifyRoles(m.roles), given: oneLine(m.given_name, 60), family: oneLine(m.family_name, 60), name: oneLine(m.name, 120), email: emailText(m.email), active: m.status == null || m.status === 'Active' });
      }
      // Paging: the Link header, or the "next" its spec also allows
      const link = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(String(r.headers.link || ''));
      const given = link?.[1] || null;
      if (given && new URL(given, next).host !== new URL(url).host) { complete = false; break; } // a page on another host isn't the platform's
      next = given ? new URL(given, next).toString() : null;
    }
    return { members: out, complete };
  }
  return { postScore, members };
}

module.exports = {
  CLAIM, MESSAGES, SCOPE, LtiError, newKey, newKeyAsync, jwks, signJwt, decodeJwt, checkSignature, keyStore, loginUrl, checkLaunch, classifyRoles, readLaunch, contentItem, deepLinkJwt, services
};
