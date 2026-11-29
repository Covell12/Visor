/* Visor inside an LMS's frame. The server puts what to draw in #lti-data
   (lib/lti-pages.js); this draws it. There's no sign-in here (browsers block
   cookies in frames): each page carries a short-lived token, and Visor itself
   opens in its own tab. */
(() => {
  'use strict';
  const root = document.getElementById('lti');
  const d = JSON.parse(document.getElementById('lti-data').textContent);
  const $ = id => document.getElementById(id);
  const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();

  // ── small helpers ───────────────────────────────────────────────────────
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k === 'html') n.innerHTML = v; else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  };
  const when = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  async function api(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Visor-LTI': d.token }, body: JSON.stringify(body || {}) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'That didn’t work. Try again.');
    return data;
  }
  // A form that opens Visor. A new tab from a frame, the same tab if it already has one.
  // (Browsers can block the new tab, so it's offered in this one as well.)
  const tried = new Set(); // (the page may have been drawn again since it was pressed)
  function openForm(label, to, kind = 'btn-primary btn-lg') {
    const hint = framed ? el('p', { class: `lti-blocked muted small${tried.has(to) ? '' : ' hidden'}`, 'data-to': to }, 'Nothing opened? Your browser may have blocked the new tab. ') : null;
    if (hint) hint.append(el('button', { type: 'button', class: 'linklike', onclick: () => { const g = f.cloneNode(true); g.target = '_top'; g.style.display = 'none'; document.body.append(g); g.submit(); } }, 'Open it here instead'));
    const f = el('form', { method: 'post', action: d.formAction || '/lti/open', target: framed ? '_blank' : '_self', class: 'lti-open' },
      el('input', { type: 'hidden', name: 'token', value: d.token }), el('input', { type: 'hidden', name: 'to', value: to || '' }),
      el('button', { type: 'submit', class: `btn ${kind}` }, label));
    if (hint) { f.addEventListener('submit', () => setTimeout(() => { tried.add(to); for (const h of root.querySelectorAll('.lti-blocked')) if (h.dataset.to === to) h.classList.remove('hidden'); }, 2500)); f.append(hint); }
    return f;
  }
  const head = title => [el('header', { class: 'lti-head' },
    el('img', { src: '/logo.png', alt: 'Visor', width: 28, height: 28 }),
    el('div', {}, el('h1', {}, title), d.course ? el('p', { class: 'muted small' }, d.course) : null))];
  const asWho = () => (d.me ? el('p', { class: 'lti-who muted small' }, `${d.teacher ? 'Teacher' : 'Student'}: ${d.me} (from ${d.lms})`) : null);
  const show = (...kids) => { root.replaceChildren(...kids.flat().filter(Boolean)); };
  const message = () => el('div', { id: 'ltiMsg', class: 'callout hidden', role: 'status' });
  const say = (text, kind = '') => { const m = $('ltiMsg'); m.className = `callout ${kind}`; m.textContent = text; m.classList.remove('hidden'); };

  let autoSynced = false, autoSent = false, asked = 0;
  const STAFF_HELD = n => `${plural(n, 'teacher')} no longer in the course ${n === 1 ? 'was' : 'were'} kept, because that’s most of them. If they’ve left, take them off the class in Visor, or update the list again after an hour.`;
  // ── the pages ───────────────────────────────────────────────────────────
  const pages = {
    notice() {
      show(...head(d.title), el('p', { class: 'lti-lead' }, d.body), d.code ? el('p', { class: 'muted tiny' }, `Code: ${d.code}`) : null);
    },
    // A platform (or an app's client ID) nobody has registered
    unknown() {
      const fact = (label, sent, saved) => el('div', {}, el('span', { class: 'muted small' }, label), el('code', {}, sent || '(not sent)'), saved && saved !== sent ? el('span', { class: 'small' }, 'Saved in Visor: ', el('code', {}, saved)) : null);
      show(...head('Visor isn’t connected here yet'), el('p', { class: 'lti-lead' }, d.saved ? 'This app isn’t the one your school’s Visor facilitator saved. Ask them to check it under Your School, then LMS.' : 'Your school’s Visor facilitator needs to finish this connection under Your School, then LMS.'),
        el('p', { class: 'muted small' }, 'What it sent:'),
        el('div', { class: 'lti-facts' }, fact('Client ID', d.clientId, d.saved?.clientId), fact('Issuer', d.issuer, d.saved?.issuer)));
    },
    // Waiting for the school's facilitator to connect this LMS
    pending() {
      const kids = [...head('Visor isn’t connected yet'), el('p', { class: 'lti-lead' }, d.connect
        ? `Your school’s Visor facilitator needs to connect ${d.lms} to your school once. Send them this link, or open it yourself if that’s you.`
        : 'Your school is still setting up Visor. Try again later, or ask your teacher.')];
      if (d.connect) {
        const input = el('input', { class: 'input', id: 'ltiLink', readonly: true, value: d.connect, 'aria-label': 'Connection link' });
        kids.push(el('div', { class: 'lti-copy' }, input, el('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => { input.select(); try { await navigator.clipboard.writeText(d.connect); say('Link copied.', 'green'); } catch { document.execCommand('copy'); say('Link copied.', 'green'); } } }, 'Copy link')),
          el('p', { class: 'muted small' }, 'It works for 7 days, once. The facilitator signs in to Visor with their own account and confirms.'), message());
      }
      show(...kids);
    },
    // Another account is signed in on this browser
    switch() {
      const f = el('form', { method: 'post', action: '/lti/open', target: '_self', class: 'lti-open' },
        el('input', { type: 'hidden', name: 'token', value: d.token }), el('input', { type: 'hidden', name: 'to', value: d.to || '' }), el('input', { type: 'hidden', name: 'switch', value: '1' }),
        el('button', { class: 'btn btn-primary' }, `Continue as ${d.me}`));
      show(...head(`Continue as ${d.me}?`), el('p', { class: 'lti-lead' }, `Someone else, ${d.other}, is signed in to Visor on this browser. Continuing switches this browser to ${d.me}.`), f, el('p', { class: 'muted small' }, 'If that isn’t you, close this tab.'));
    },
    class() {
      show(...head(d.course || d.className), asWho(), el('p', { class: 'lti-lead' }, d.teacher ? 'Your class in Visor. Assignments, students and grades are there, in their own tab.' : 'Your class in Visor opens in its own tab.'), openForm('Open in Visor', 'class'), d.teacher ? null : null);
    },
    student() {
      const a = d.assignment, w = a.mode, doc = d.doc, st = doc?.status || 'not-started';
      const score = st === 'returned' && doc.score != null ? `${doc.score}${doc.outOf ? ` / ${doc.outOf}` : ''}` : '';
      const label = a.type !== 'writing' ? 'Open in Visor' : { 'not-started': 'Start writing', 'in-progress': 'Keep writing', submitted: 'Open your essay', returned: 'See feedback' }[st] || 'Open in Visor';
      const facts = [];
      if (a.type === 'writing') facts.push(w === 'locked' ? 'Locked session' : 'Open session');
      if (a.timeLimitMin) facts.push(`${plural(a.timeLimitMin, 'minute')}`);
      if (a.dueAt) facts.push(`Due ${when(a.dueAt)}`);
      const states = { 'not-started': ['Not started', 'pill-gray'], 'in-progress': ['In progress', 'pill-blue'], submitted: ['Submitted', 'pill-green'], returned: ['Returned', 'pill-green'] };
      const [name, pill] = states[st] || states['not-started'];
      show(...head(a.title), asWho(),
        el('div', { class: 'lti-row' }, a.type === 'writing' ? el('span', { class: `pill ${pill}` }, name) : null, score ? el('span', { class: 'pill pill-violet' }, `Score ${score}`) : null, el('span', { class: 'muted small' }, facts.join(' · '))),
        el('p', { class: 'lti-lead' }, st === 'submitted' ? 'You’ve handed this in. Your essay stays hidden until your teacher returns it.' : a.needsExtension && st !== 'returned' ? 'It opens in its own tab and takes over the screen. You’ll need the Visor Chrome extension, which Visor helps you set up.' : 'It opens in its own tab.'),
        openForm(label, a.type === 'writing' ? 'write' : 'assignment'));
    },
    teacher() {
      const a = d.assignment, c = d.counts || {}, s = d.scores, box = el('div', { class: 'lti-sync', id: 'ltiGrades' });
      show(...head(a.title), asWho(),
        el('div', { class: 'lti-row' }, el('span', { class: 'pill pill-blue' }, a.type === 'writing' ? (a.mode === 'locked' ? 'Locked session' : 'Open session') : a.type), a.dueAt ? el('span', { class: 'muted small' }, `Due ${when(a.dueAt)}`) : null, a.published ? null : el('span', { class: 'pill pill-amber' }, 'Not published')),
        a.type === 'writing' ? el('p', { class: 'lti-lead' }, `${c.submitted + c.returned || 0} of ${c.students} handed in, ${c.inProgress || 0} writing now.`) : el('p', { class: 'lti-lead' }, plural(c.students || 0, 'student')),
        el('div', { class: 'lti-actions' }, openForm('Open in Visor', 'assignment', 'btn-primary'), a.type === 'writing' ? openForm('Live view', 'live', 'btn-ghost') : null),
        box, message());
      const line = el('p', { class: 'muted small' });
      box.append(line);
      const draw = s => { line.textContent = !s ? '' : s.gone ? `${d.lms} can’t find this item’s gradebook column, so scores are only in Visor. If the item was deleted there, add this assignment to your course again.` : s.off ? `The connection to ${d.lms} is off, so scores are only in Visor.` : !s.column ? `Scores stay in Visor: ${d.lms} didn’t give this item a gradebook column.` : `Gradebook in ${d.lms}: ${plural(s.scored, 'score')} sent${s.failed.length ? `, ${s.failed.length} couldn’t be sent` : ''}${s.waiting ? `, ${s.waiting} waiting` : ''}.`; };
      draw(s);
      if (s?.failed?.length || s?.waiting) box.append(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async e => { e.target.disabled = true; try { const r = await api('/lti/api/resend'); draw(r.state); say(r.sent ? 'Sent.' : 'Still couldn’t be sent. Visor will keep trying.'); } catch (err) { say(err.message, 'red'); } e.target.disabled = false; } }, 'Send again'));
      const sync = async (btn, quiet) => {
        if (btn) btn.disabled = true;
        try {
          const r = await api('/lti/api/sync');
          if (!quiet || r.added || r.removed || r.staffOut || r.staffHeld) say(`Class list: ${plural(r.total, 'student')}. ${r.added ? `${r.added} added.` : ''} ${r.removed ? `${r.removed} taken out.` : ''} ${r.held ? `${r.held} left in, because the list looked wrong.` : ''} ${r.staffHeld ? STAFF_HELD(r.staffHeld) : ''}`, 'green');
          asked = 0; refresh();
        } catch (err) { if (!quiet) say(err.message, 'red'); }
        if (btn) btn.disabled = false;
      };
      if (d.canSync) box.append(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: e => sync(e.target) }, 'Update class list'));
      // What couldn't be sent before (the connection was off, say) goes once the page is open
      if (s?.waiting && !autoSent) { autoSent = true; api('/lti/api/resend').then(r => { d.scores = r.state; draw(r.state); }).catch(() => {}); }
      // The class list is read twice a day at most, so Live starts with everyone
      if (d.syncDue && !autoSynced) { autoSynced = true; sync(null, true); }
    },
    copy() {
      // An item can be pointed at something else, which is all a teacher can do about one
      // that came from a class they don't teach
      if (d.teacher && !d.canCopy) return chooser('This assignment is from another course', 'It belongs to a class you don’t teach, so it can’t be opened or copied from here. Choose or make another for this item.');
      show(...head('This assignment is from another course'), el('p', { class: 'lti-lead' }, d.teacher ? `“${d.assignment.title}” belongs to a different class in Visor. Make a copy in this class so your students can use it.` : 'Your teacher needs to set this up for your class.'),
        d.canCopy ? el('div', { class: 'lti-actions lti-either' }, el('button', { class: 'btn btn-primary', type: 'button', onclick: async e => { e.target.disabled = true; try { await api('/lti/api/copy'); show(...head('Copied'), el('p', { class: 'lti-lead' }, `“${d.assignment.title}” is now in this class. Reload this page to open it.`)); } catch (err) { e.target.disabled = false; say(err.message, 'red'); } } }, 'Make a copy'),
          el('button', { class: 'linklike', type: 'button', onclick: () => chooser('Choose another assignment', 'This item will open it instead.') }, 'Use a different assignment')) : null, message());
    },
    deep() { picker('Add a Visor assignment', 'Visor gives you an item to add to your course.', async (choice) => {
      const r = await api('/lti/api/deep-link', choice);
      // The answer goes back to the LMS as a form, the way LTI does it
      const f = el('form', { method: 'post', action: r.url, target: '_self' }, el('input', { type: 'hidden', name: 'JWT', value: r.jwt }));
      document.body.append(f);
      f.submit();
    }); },
    choose() { chooser(d.gone ? 'That assignment isn’t in Visor anymore' : 'Choose an assignment', 'This item isn’t pointing at a Visor assignment yet.'); }
  };
  // Says which assignment this item opens
  function chooser(title, lead) {
    picker(title, lead, async choice => {
      const r = await api('/lti/api/choose', choice);
      show(...head('Ready'), el('p', { class: 'lti-lead' }, `“${r.assignment.title}” is what this item opens now. Reload this page to open it.`));
    });
  }

  // ── picking or making an assignment ─────────────────────────────────────
  function picker(title, lead, submit) {
    const list = d.list || [];
    const pane = el('div', { id: 'ltiPane' });
    const tabs = el('div', { class: 'seg', role: 'group', 'aria-label': 'Where it comes from' });
    const which = k => { tabs.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === k))); pane.replaceChildren(k === 'new' ? newForm() : existing()); };
    for (const [k, t] of [['new', 'New assignment'], ['existing', `Already in this class (${list.length})`]]) tabs.append(el('button', { type: 'button', 'data-k': k, 'aria-pressed': 'false', disabled: k === 'existing' && !list.length, onclick: () => which(k) }, t));
    show(...head(title), el('p', { class: 'lti-lead muted' }, lead), tabs, pane, message());
    which('new');

    async function go(e, choice) {
      e.target.disabled = true;
      try { await submit(choice); } catch (err) { e.target.disabled = false; say(err.message, 'red'); }
    }
    function existing() {
      return el('div', { class: 'lti-list' }, list.map(a => el('div', { class: 'lti-item' }, el('div', {}, el('b', {}, a.title), el('div', { class: 'muted tiny' }, a.type === 'writing' ? 'Writing' : a.type === 'group' ? 'Group project' : 'Discussion', a.dueAt ? ` · due ${when(a.dueAt)}` : '')), el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: e => go(e, { choice: 'existing', assignmentId: a.id }) }, 'Use this'))));
    }
    function newForm() {
      const field = (id, label, input, hint) => el('div', { class: 'field' }, el('label', { for: id }, label), input, hint ? el('div', { class: 'hint' }, hint) : null);
      const inp = (id, attrs) => el('input', { id, class: 'input', ...attrs });
      let preset = 'in-class';
      const opt = (v, t) => el('option', { value: v }, t);
      const presets = el('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of session' }, [['in-class', 'In-class essay (locked)'], ['homework', 'Homework essay (open)']].map(([k, t]) => el('button', { type: 'button', 'data-p': k, 'aria-pressed': String(k === preset), onclick: () => { preset = k; presets.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.p === k))); $('ltiLimitF').classList.toggle('hidden', k !== 'in-class'); } }, t)));
      const lim = field('ltiLimit', 'Time limit (minutes)', inp('ltiLimit', { type: 'number', min: 1, max: 600, value: 45 }), 'Per student, across all their sessions.');
      lim.id = 'ltiLimitF';
      const form = el('form', { class: 'lti-form', onsubmit: e => {
        e.preventDefault();
        const due = $('ltiDue').value;
        const btn = form.querySelector('button[type=submit]');
        go({ target: btn }, { choice: 'new', form: { preset, title: $('ltiTitle').value, instructions: $('ltiText').value, points: $('ltiPoints').value, dueAt: due ? new Date(due).toISOString() : null, timeLimitMin: preset === 'in-class' ? $('ltiLimit').value : null, blockAiSites: $('ltiAi').checked, graded: $('ltiGraded').checked,
          ...($('ltiMin').value ? { minWords: $('ltiMin').value } : {}), ...($('ltiMax').value ? { maxWords: $('ltiMax').value } : {}), ...($('ltiSites').value.trim() ? { allowedSites: $('ltiSites').value.split(/[\s,]+/).filter(Boolean) } : {}), ...($('ltiPaste').value ? { allowPaste: $('ltiPaste').value } : {}) } });
      } },
        field('ltiTitle', 'Title', inp('ltiTitle', { maxlength: 200, required: true, placeholder: 'Essay on The Giver' })),
        presets,
        field('ltiText', 'Instructions', el('textarea', { id: 'ltiText', class: 'input', rows: 4, maxlength: 20000, placeholder: 'What should students write about?' })),
        el('div', { class: 'input-row' }, Object.assign(field('ltiPoints', 'Points', inp('ltiPoints', { type: 'number', min: 1, max: 10000, value: 100 })), { id: 'ltiPointsF' }), field('ltiDue', 'Due', inp('ltiDue', { type: 'datetime-local' }), `Or set it in ${d.lms}.`)),
        lim,
        el('label', { class: 'check-row' }, el('input', { id: 'ltiAi', type: 'checkbox', checked: true }), ' Block AI sites during the session'),
        el('label', { class: 'check-row' }, el('input', { id: 'ltiGraded', type: 'checkbox', checked: true, onchange: () => $('ltiPointsF').classList.toggle('hidden', !$('ltiGraded').checked) }), ` Add it to the ${d.lms} gradebook`),
        el('details', { class: 'lti-more' }, el('summary', {}, 'More settings'),
          el('div', { class: 'input-row' }, field('ltiMin', 'At least (words)', inp('ltiMin', { type: 'number', min: 1 })), field('ltiMax', 'At most (words)', inp('ltiMax', { type: 'number', min: 1 }))),
          field('ltiSites', 'Sites allowed during a locked session', el('textarea', { id: 'ltiSites', class: 'input', rows: 2, placeholder: 'en.wikipedia.org, cdc.gov' }), 'One per line, or separated by commas. Leave empty for none.'),
          field('ltiPaste', 'Pasting', el('select', { id: 'ltiPaste', class: 'input' }, opt('', 'Visor’s usual setting'), opt('allow', 'Allowed'), opt('internal-only', 'Only from their own essay'), opt('block', 'Not allowed')))),
        el('p', { class: 'muted small' }, 'Anything else can be changed in Visor once it’s added.'),
        el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Add assignment'));
      return form;
    }
  }

  (pages[d.view] || pages.notice)();

  // Someone who wrote or submitted in the other tab comes back to a page that
  // knows. Teachers' numbers move while they watch.
  async function refresh() {
    if (!['student', 'teacher'].includes(d.view) || document.hidden || Date.now() - asked < 8000) return;
    asked = Date.now();
    try {
      const r = await api('/lti/api/status');
      if (r.gone) return;
      // Nothing new: nothing is drawn again
      const changed = Object.keys(r).some(k => k !== 'syncDue' && JSON.stringify(r[k]) !== JSON.stringify(d[k]));
      Object.assign(d, r);
      if (changed) redraw();
    } catch {} // an expired page says so when its button is used
  }
  // Never between a press and its release: coming back to this page is usually done by
  // pressing a button on it, and one drawn again under the pointer isn't clicked.
  let pressed = false, waiting = false;
  function redraw() {
    if (pressed) { waiting = true; return; }
    const parts = () => [...root.querySelectorAll('button, input, summary')], name = x => x.textContent || x.id, at = parts().indexOf(document.activeElement), was = at >= 0 ? name(document.activeElement) : '';
    const m = $('ltiMsg'), said = m && !m.classList.contains('hidden') ? [m.textContent, m.className.replace('callout', '').trim()] : null;
    pages[d.view]();
    const now = parts();
    if (at >= 0) (now[at] && name(now[at]) === was ? now[at] : now.find(x => name(x) === was) || now[at])?.focus({ preventScroll: true });
    if (said && $('ltiMsg')) say(...said);
  }
  const press = () => { pressed = true; };
  // (After the click that the release makes)
  const release = () => setTimeout(() => { pressed = false; if (waiting) { waiting = false; redraw(); } }, 0);
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') press(); }, true);
  for (const e of ['pointerup', 'pointercancel', 'keyup']) document.addEventListener(e, release, true);
  addEventListener('blur', release);
  document.addEventListener('visibilitychange', refresh);
  addEventListener('focus', refresh);
  if (d.view === 'teacher') setInterval(refresh, 30000);

  // Ask the LMS for the height this needs (those that listen for it)
  if (framed) {
    let last = 0;
    const size = () => { const h = Math.ceil(document.body.scrollHeight + 4); if (h !== last) { last = h; try { window.parent.postMessage({ subject: 'lti.frameResize', height: h }, '*'); } catch {} } };
    if (window.ResizeObserver) new ResizeObserver(size).observe(document.body);
    size();
  }
})();
