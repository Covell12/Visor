/* Visor Classroom — Schoology and other LMSs (LTI). Where a school's facilitator
   connects one, the page a connection link opens, and what a class and an
   assignment from an LMS show. The rules are in lib/lti-service.js. */

'use strict';

const LMS_KINDS = { schoology: 'Schoology', other: 'Another LMS (Canvas, Moodle, …)' };
const lm = { data: null, kind: 'schoology' };

VisorRouter.add('/school/lms', async el => {
  VisorRouter.title('LMS connections');
  el.innerHTML = VisorRouter.skeleton('page');
  const mine = VisorRouter.seq();
  lm.data = await api('/api/school/lms');
  if (mine === VisorRouter.seq()) lmsDraw();
});

const lmsTime = iso => (iso ? timeAgo(iso) : 'never');
function lmsDraw() {
  const d = lm.data, draft = d.drafts.find(x => x.lms === lm.kind);
  $('routeView').innerHTML = `<div class="page narrow lms-page">
    <header class="lms-head"><a href="/school" data-link class="tiny">Your School</a><h1>LMS connections</h1>
      <p class="muted">Connect Schoology, or another LMS, so teachers can add Visor assignments to their courses, students are signed in for them, and scores go to the gradebook. You need to be able to add an app in your LMS.</p></header>
    ${d.platforms.length || d.shared ? `${d.platforms.map(lmsCardHtml).join('')}${lmsSharedHtml(d.shared)}` : '<div class="callout">Nothing is connected yet. The steps below take about 10 minutes.</div>'}
    ${d.blocked.length ? `<section class="card card-pad lms-card"><h2>Taken out of Visor</h2><p class="muted small">These people from your LMS can’t open Visor. Their work stays.</p><ul class="lms-installs">${d.blocked.map(b => `<li><span class="grow">${esc(b.name)}</span><span class="tiny muted">${esc(timeAgo(b.at))}</span><button class="linklike" onclick="lmsRestore('${esc(b.id)}')">Let them back</button></li>`).join('')}</ul></section>` : ''}
    <section class="card card-pad lms-setup"><h2>${d.platforms.length ? 'Add another connection' : 'Set it up'}</h2>
      <div class="field"><label for="lmsKind">Your LMS</label><select id="lmsKind" class="input" onchange="lm.kind=this.value;lmsDraw()">${Object.entries(LMS_KINDS).map(([k, t]) => `<option value="${k}" ${k === lm.kind ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      ${draft ? lmsStepsHtml(draft) : `<p>First get this connection’s own addresses. You’ll put them in your LMS, then come back with the client ID it gives you.</p><button class="btn btn-primary" onclick="lmsStart()">Get Visor’s addresses</button>`}</section></div>`;
}
async function lmsStart() {
  try { await api('/api/school/lms', { method: 'POST', body: { lms: lm.kind } }); lm.data = await api('/api/school/lms'); lmsDraw(); }
  catch (e) { toast(e.message, 'err'); }
}
const lmsCopy = (label, value) => `<div class="lms-copy"><div><div class="tiny muted">${label}</div><code>${esc(value)}</code></div><button class="btn btn-ghost btn-sm" onclick="copyText('${esc(value)}','Copied')">Copy</button></div>`;
function lmsStepsHtml(draft) {
  const t = draft.urls, k = lm.kind;
  const fields = `${lmsCopy('OIDC login initiation URL', t.login)}${lmsCopy('Redirect URL', t.redirect)}${lmsCopy('Public keys (JWKS) URL', t.jwks)}`;
  const where = k === 'schoology' ? `<li>In Schoology, go to <b>App Center</b>, then <b>My Developer Apps</b>, then <b>Add App</b>. (This needs the “Develop apps” permission, which a system administrator gives.)</li>
      <li>Under <b>Type of App</b> choose <b>LTI 1.3 External Tool</b>. Set <b>Category</b> to Technology, and <b>Can be installed for</b> to <b>Courses</b>, with <b>Course Materials</b> and <b>External Tool</b> on.</li>
      <li>Turn on all three <b>LTI Advantage Extensions</b>: Assignment and Grade Services, Deep Linking, and Names and Roles. Choose <b>JWKS URL</b>, then paste these:${fields}</li>
      <li>In <b>Domain</b>, enter <code>${esc(t.domain)}</code>. Leave <b>Custom Parameters</b> empty. Tick the box agreeing to Schoology’s terms, then <b>Submit</b>.</li>
      <li>Choose <b>Options</b>, then <b>API Info</b>, and copy the <b>Client ID</b> from the LTI 1.3 section. Paste it here:</li>`
    : `<li>In your LMS, add an LTI 1.3 tool named Visor. Where it asks, use these:${fields}</li>
      <li>Turn on Deep Linking, Assignment and Grade Services, and Names and Roles.</li>
      <li>Copy its <b>client ID</b> here, along with the addresses your LMS lists for itself:</li>`;
  const more = k === 'other' ? ['issuer:Issuer (platform ID)', 'authUrl:Sign-in address (OIDC authorization)', 'tokenUrl:Token address', 'jwksUrl:Public keys address (JWKS)'].map(x => { const [f, l] = x.split(':'); return `<div class="field"><label for="lmsF-${f}">${l}</label><input id="lmsF-${f}" class="input" placeholder="https://" /></div>`; }).join('') : '';
  return `<ol class="lms-steps">${where}</ol>
    ${k === 'other' ? '<div class="field"><label for="lmsName">What to call it</label><input id="lmsName" class="input" maxlength="60" placeholder="Moodle" /></div>' : ''}
    <div class="field"><label for="lmsClient">Client ID</label><input id="lmsClient" class="input" maxlength="255" autocomplete="off" spellcheck="false" /></div>${more}
    <div id="lmsErr" class="form-error hidden"></div>
    <button class="btn btn-primary" onclick="lmsSave('${draft.id}')">Save connection</button>
    <p class="muted small lms-next">Then install the app in ${k === 'other' ? 'your LMS' : 'Schoology'}${k === 'schoology' ? ' under <b>App Center</b>, <b>Organization Apps</b>, for the courses that should have it' : ''}. Open it from a course as a teacher: Visor shows a link there, and you open it here to confirm, once.</p>`;
}
async function lmsSave(id) {
  const body = { clientId: $('lmsClient').value.trim(), name: $('lmsName')?.value || '' };
  for (const f of ['issuer', 'authUrl', 'tokenUrl', 'jwksUrl']) if ($(`lmsF-${f}`)) body[f] = $(`lmsF-${f}`).value.trim();
  try { await api(`/api/school/lms/${id}`, { method: 'PATCH', body }); lm.data = await api('/api/school/lms'); lmsDraw(); toast('Connection saved'); }
  catch (e) { formError('lmsErr', e.message); }
}
// Addresses again, for looking at the connection in the LMS
const lmsUrlsHtml = p => `<details class="lms-diag"><summary>Its addresses</summary>${lmsCopy('OIDC login initiation URL', p.urls.login)}${lmsCopy('Redirect URL', p.urls.redirect)}${lmsCopy('Public keys (JWKS) URL', p.urls.jwks)}</details>`;
const lmsInstallsHtml = (list, pid) => `<ul class="lms-installs">${list.map(i => `<li><span class="pill ${i.status === 'linked' ? 'pill-green' : 'pill-amber'}">${i.status === 'linked' ? 'Connected' : 'Waiting for a link'}</span><span class="grow">${esc(i.name || 'Installation')}</span><span class="tiny muted">opened ${lmsTime(i.lastLaunchAt)}</span>${i.status === 'linked' ? `<button class="linklike" onclick="lmsForget('${pid}','${i.id}')">Disconnect</button>` : ''}</li>`).join('')}</ul>`;
// An app listed for every school: there's nothing to register, only installations
function lmsSharedHtml(s) {
  return s ? `<section class="card card-pad lms-card"><h2>${esc(s.name)} (Visor’s own app)</h2><p class="tiny muted">Connected by opening Visor from your LMS.</p>${lmsInstallsHtml(s.deployments, 'shared-schoology')}</section>` : '';
}
async function lmsRestore(id) {
  try { await api(`/api/school/lms/people/${id}/restore`, { method: 'POST', body: {} }); lm.data = await api('/api/school/lms'); lmsDraw(); toast('They can open Visor again'); }
  catch (e) { toast(e.message, 'err'); }
}
// What the LMS has sent lately, as a list of what's there and what isn't. Only
// whether each part was there: Visor doesn't keep what was in it.
const LMS_CODES = {
  signature: 'A launch wasn’t signed with the LMS’s key. Check the JWKS address in the LMS.', 'unknown-key': 'The LMS signed with a key Visor couldn’t find. Check the JWKS address, or wait a minute if it just changed its keys.', iss: 'A launch came from another LMS.', aud: 'A launch was for a different client ID.',
  expired: 'Someone opened an old launch.', iat: 'Someone opened an old launch.', nonce: 'A launch didn’t match the request Visor started.', state: 'A sign-in took longer than 10 minutes.', replay: 'A launch was opened twice.', anonymous: 'The LMS didn’t say who someone was. Check its privacy setting.', deployment: 'A launch didn’t say which installation it was from.',
  keys: 'Visor couldn’t reach the LMS’s keys address.', version: 'The LMS used an older version of LTI.', message: 'The LMS opened Visor in a way it doesn’t handle.', target: 'The LMS asked for an address that isn’t Visor’s.', 'login-client': 'Someone opened an app with another client ID. Check the one in the LMS against the one saved here.', 'login-iss': 'A launch came from an LMS other than the one saved here.', full: 'Visor is full: it can’t take more people from your school.', data: 'The LMS sent something Visor couldn’t send back.', 'return-url': 'The LMS didn’t say where to send a new assignment.', 'platform-error': 'The LMS stopped the sign-in itself.', installations: 'Too many installations are waiting to be linked.'
};
function lmsDiagHtml(d) {
  if (!d) return '<p class="muted small">Nobody has opened Visor from this LMS yet. What it sends shows here once someone does.</p>';
  const t = d.seen.teacher, s = d.seen.student, row = (ok, label, hint) => `<li><span class="lms-check ${ok === true ? 'ok' : ok === false ? 'no' : 'wait'}">${ok === true ? I.check : ok === false ? I.x : '–'}</span><span class="grow">${label}${hint ? `<span class="tiny muted">${hint}</span>` : ''}</span></li>`;
  const each = (k, good, bad) => (t?.[k] === true || s?.[k] === true ? row(true, good) : (t || s) ? row(false, good, bad) : row(null, good));
  const items = [
    t || s ? row(!!t, 'A teacher opened Visor', t ? ` ${timeAgo(t.at)}` : '') : row(null, 'A teacher opened Visor'),
    s ? row(true, 'A student opened Visor', ` ${timeAgo(s.at)}`) : row(null, 'A student opened Visor'),
    row(d.seen.addMaterials ? true : null, 'Add Materials worked', d.seen.addMaterials ? '' : ' Not tried yet. A teacher adds Visor from a course’s Add Materials menu.'),
    each('name', 'Names are shared', ' Students show as “Student #1a2b”. Allow names in the LMS’s privacy setting for Visor.'),
    each('email', 'Email addresses are shared', ' Optional. Visor works without them.'),
    each('course', 'The course is sent', ' Open it from inside a course.'),
    each('gradebook', 'Scores can go to the gradebook', ' Turn on Assignment and Grade Services, and add the item through Add Materials so it has a column.'),
    each('classList', 'Class lists can be read', ' Turn on Names and Roles.'),
    each('organization', 'The LMS names its organization', ' New installations will need linking one by one.'),
    ...(t?.dueDate ? [t.dueDate === 'sent' ? row(true, 'Due dates come from the LMS') : row(null, 'Due dates come from the LMS', t.dueDate === 'blank' ? ' The LMS sent no date for that item. That’s expected if it has none.' : ' Set due dates in Visor.')] : [])
  ];
  const probs = (d.problems || []).slice(0, 6);
  return `<details class="lms-diag" ${probs.length ? 'open' : ''}><summary>What it sends Visor${probs.length ? ` <span class="pill pill-amber">${vcPlural(probs.length, 'recent problem')}</span>` : ''}</summary><ul class="lms-checks">${items.join('')}</ul>
    ${probs.length ? `<h3 class="lms-probs-h">Recent problems</h3><ul class="lms-probs">${probs.map(p => `<li><span class="grow">${esc(LMS_CODES[p.code] || `A launch was refused (${p.code}).`)}</span><span class="tiny muted">${esc(timeAgo(p.at))}</span></li>`).join('')}</ul>` : ''}</details>`;
}
function lmsCardHtml(p) {
  const on = p.status === 'active';
  return `<section class="card card-pad lms-card"><div class="lms-card-h"><div><h2>${esc(p.name)}</h2><div class="tiny muted">Client ID ${esc(p.clientId)} · ${vcPlural(p.courses, 'course')} in Visor</div></div>
      <span class="pill ${on ? 'pill-green' : 'pill-gray'}">${on ? 'On' : 'Off'}</span>
      ${on ? '' : `<button class="linklike" onclick="lmsRemove('${p.id}')">Remove</button>`}<button class="btn btn-ghost btn-sm" onclick="lmsTurn('${p.id}',${!on})">${on ? 'Turn off' : 'Turn on'}</button></div>
    ${p.deployments.length ? lmsInstallsHtml(p.deployments, p.id)
      : `<p class="muted small">No installations yet. Install the app, then open it from a course.</p>`}
    ${lmsDiagHtml(p.diagnostics)}${lmsUrlsHtml(p)}</section>`;
}
async function lmsTurn(id, on) {
  if (!on && !await confirmModal('Turn this connection off?', 'Nobody will be able to open Visor from that LMS, and scores won’t be sent. Classes and essays stay.', { okLabel: 'Turn off' })) return;
  try { await api(`/api/school/lms/${id}`, { method: 'PATCH', body: { status: on ? 'active' : 'disconnected' } }); lm.data = await api('/api/school/lms'); lmsDraw(); }
  catch (e) { toast(e.message, 'err'); }
}
async function lmsRemove(id) {
  if (!await confirmModal('Remove this connection?', 'Nobody can open Visor through it again, and its installations are forgotten. Classes and essays stay. To use this LMS again, add a new connection.', { okLabel: 'Remove', danger: true })) return;
  try { await api(`/api/school/lms/${id}`, { method: 'DELETE' }); lm.data = await api('/api/school/lms'); lmsDraw(); toast('Connection removed'); }
  catch (e) { toast(e.message, 'err'); }
}
async function lmsForget(id, dep) {
  if (!await confirmModal('Disconnect this installation?', 'It has to be linked again before anyone can open Visor from it. Classes and essays stay.', { okLabel: 'Disconnect' })) return;
  try { await api(`/api/school/lms/${id}/deployments/${dep}`, { method: 'DELETE' }); lm.data = await api('/api/school/lms'); lmsDraw(); }
  catch (e) { toast(e.message, 'err'); }
}

/* ---- the link a teacher is shown inside the LMS ---- */
VisorRouter.add('/lms/connect/:code', async (el, { code }) => {
  VisorRouter.title('Connect your LMS');
  el.innerHTML = VisorRouter.skeleton('page');
  const mine = VisorRouter.seq();
  let v;
  try { v = await api(`/api/lti/connect/${encodeURIComponent(code)}`); } catch (e) { el.innerHTML = `<div class="page narrow"><div class="card card-pad"><h1>This link can’t be used</h1><p class="muted">${esc(e.message)}</p></div></div>`; return; }
  if (mine !== VisorRouter.seq()) return;
  el.innerHTML = `<div class="page narrow"><div class="card card-pad lms-connect"><h1>Connect ${esc(v.lms)} to your school?</h1>
    <p>${v.by ? `${esc(v.by)} opened Visor` : 'Visor was opened'} from ${v.course ? `“${esc(v.course)}”` : 'a course'} in ${esc(v.lms)}${v.lmsName && v.lmsName !== v.lms ? ` (${esc(v.lmsName)})` : ''}. Connecting lets its teachers and students use Visor under <b>${esc(v.school?.name || 'your school')}</b>. They’ll get accounts in it, and its teachers can see your school’s list of people.</p>
    ${v.problem ? `<div class="callout amber">${esc(v.problem)}</div>` : `<button class="btn btn-primary" onclick="lmsConnect('${esc(code)}')">Connect</button>`}
    <div id="lmsErr" class="form-error hidden"></div></div></div>`;
});
async function lmsConnect(code) {
  try {
    const r = await api(`/api/lti/connect/${encodeURIComponent(code)}`, { method: 'POST', body: {} });
    $('routeView').innerHTML = `<div class="page narrow"><div class="card card-pad"><h1>Connected</h1><p>Open Visor again from the course. It now belongs to <b>${esc(r.school.name)}</b>.</p><a class="btn btn-primary" href="/school/lms" data-link>Your connections</a></div></div>`;
  } catch (e) { formError('lmsErr', e.message); }
}

/* ---- a class, and an assignment, that came from an LMS ---- */
async function classLmsLoad(id) {
  let v;
  try { v = (await api(`/api/classes/${id}/lms`)).lms; } catch { return; }
  const el = $('classLms');
  if (!el || !v) return;
  el.innerHTML = `<b>From ${esc(v.name)}.</b> Students get in by opening an assignment there${v.course ? ` (“${esc(v.course)}”)` : ''}. ${v.syncedAt ? `Class list updated ${esc(timeAgo(v.syncedAt))}: ${vcPlural(v.syncedCount, 'student')}.` : ''} People you add here stay until you take them out.
    ${v.canSync ? `<button class="btn btn-ghost btn-sm" onclick="classLmsSync('${id}')">Update class list</button>` : ''}`;
}
async function classLmsSync(id) {
  try {
    const r = await api(`/api/classes/${id}/lms/sync`, { method: 'POST', body: {} });
    toast(`Class list: ${vcPlural(r.total, 'student')}. ${r.added ? `${r.added} added. ` : ''}${r.removed ? `${r.removed} taken out. ` : ''}${r.held ? `${r.held} left in, because the list looked wrong. ` : ''}${r.staffHeld ? `${vcPlural(r.staffHeld, 'teacher')} no longer in the course kept, because that’s most of them.` : ''}`);
    VisorRouter.render();
  } catch (e) { toast(e.message, 'err'); }
}
async function assignmentLmsLoad(id) {
  let v;
  try { v = (await api(`/api/assignments/${id}/lms`)).lms; } catch { return; }
  const el = $('asgLms');
  if (!el || !v) return;
  const waiting = v.waiting + v.failed.length;
  el.innerHTML = `<section class="side-box"><div class="side-box-h"><span>${esc(v.name)}</span></div><div class="side-box-b">
    ${v.points && v.column ? `<div class="side-stat"><span>Worth</span><b>${v.points} points</b></div>` : ''}
    ${v.column ? `<div class="side-stat"><span>Gradebook</span><b>${vcPlural(v.sent, 'score')} sent</b></div>${waiting ? `<div class="side-stat"><span>Not sent yet</span><b>${waiting}</b></div>${v.gone ? `<p class="small muted">${esc(v.name)} can’t find this item’s column. Scores are still in Visor. If the item was deleted there, add this assignment to your course again.</p>` : ''}<button class="btn btn-ghost btn-sm" onclick="assignmentLmsResend('${id}')">Send again</button>` : ''}`
      : `<div class="small muted">${v.off ? `The connection to ${esc(v.name)} is off, so scores are only in Visor.` : 'This item has no gradebook column, so scores stay in Visor.'}</div>`}</div></section>`;
}
async function assignmentLmsResend(id) {
  try { const r = await api(`/api/assignments/${id}/lms/resend`, { method: 'POST', body: {} }); toast(r.sent ? `${vcPlural(r.sent, 'score')} sent` : 'Still couldn’t be sent'); assignmentLmsLoad(id); }
  catch (e) { toast(e.message, 'err'); }
}
