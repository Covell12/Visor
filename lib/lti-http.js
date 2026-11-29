// JSON over HTTPS to an LMS (Schoology, Canvas, …). Every address here came from
// a school's registration form or from a signed launch, so it's treated like any
// other address people type: https only, port 443, no credentials, no redirects,
// 8 seconds and 2 MB at most, and a DNS lookup at connect time that refuses
// private, loopback, link-local and similar addresses (lib/cite-lookup.js).
// allowPrivate turns the https, port and address checks off; it's for tests and
// a local demo, and can't be turned on in production (lib/lti.js).
'use strict';
const http = require('http');
const https = require('https');
const { isPrivate, safeLookup } = require('./cite-lookup');

const LIMITS = { TIMEOUT_MS: 8000, MAX_BYTES: 2 * 1024 * 1024 };

// status and reason are for logs and tests; nothing here is shown to a person
class LtiHttpError extends Error {
  constructor(reason) { super(reason); this.name = 'LtiHttpError'; this.reason = reason; }
}

function checkUrl(raw, allowPrivate = false) {
  let u;
  try { u = new URL(raw); } catch { throw new LtiHttpError('not a URL'); }
  if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new LtiHttpError(`scheme ${u.protocol}`);
  if (u.username || u.password) throw new LtiHttpError('credentials in the URL');
  if (!allowPrivate && u.port && u.port !== '443') throw new LtiHttpError(`port ${u.port}`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && /^[\d.]+$|:/.test(host) && isPrivate(host)) throw new LtiHttpError('private address');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || !host.includes('.'))) throw new LtiHttpError('private host');
  return u;
}

// -> { status, headers, text }. Throws LtiHttpError if it can't be reached or is too big.
function request(url, { method = 'GET', headers = {}, body = null, allowPrivate = false, timeoutMs = LIMITS.TIMEOUT_MS, maxBytes = LIMITS.MAX_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = checkUrl(url, allowPrivate); } catch (e) { return reject(e); }
    const mod = u.protocol === 'http:' ? http : https;
    const payload = body == null ? null : Buffer.from(body);
    let done = false;
    const finish = (err, value) => { if (done) return; done = true; clearTimeout(timer); err ? reject(err) : resolve(value); };
    const req = mod.request(u, { method, headers: { 'User-Agent': 'VisorClassroom/7', Accept: 'application/json', ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) }, lookup: safeLookup(allowPrivate), agent: false }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); return finish(new LtiHttpError('response too big')); }
        chunks.push(c);
      });
      res.on('end', () => {
        // A redirect is treated as an answer, never followed
        if (res.statusCode >= 300 && res.statusCode < 400) return finish(new LtiHttpError(`redirect ${res.statusCode}`));
        finish(null, { status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', e => finish(new LtiHttpError(e.message)));
    });
    const timer = setTimeout(() => { req.destroy(); finish(new LtiHttpError('timed out')); }, timeoutMs);
    req.on('error', e => finish(new LtiHttpError(e.code === 'EBLOCKED' ? 'private address' : e.code || e.message)));
    if (payload) req.write(payload);
    req.end();
  });
}

// JSON in, JSON out. Anything but a 2xx is an error.
async function json(url, opts = {}) {
  const r = await request(url, opts);
  if (r.status < 200 || r.status > 299) throw new LtiHttpError(`answered ${r.status}`);
  try { return { data: r.text ? JSON.parse(r.text) : null, headers: r.headers, status: r.status }; } catch { throw new LtiHttpError('answer isn’t JSON'); }
}

module.exports = { request, json, checkUrl, LtiHttpError, LIMITS };
