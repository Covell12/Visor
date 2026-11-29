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
  function openForm(label, to, kind = 'btn-primary btn-lg') {
    const f = el('form', { method: 'post', action: d.formAction || '/lti/open', target: framed ? '_blank' : '_self', class: 'lti-open' },
      el('input', { type: 'hidden', name: 'token', value: d.token }), el('input', { type: 'hidden', name: 'to', value: to || '' }),
      el('button', { type: 'submit', class: `btn ${kind}` }, label));
    return f;
  }
  const head = title => [el('header', { class: 'lti-head' },
    el('img', { src: '/logo.png', alt: 'Visor', width: 28, height: 28 }),
    el('div', {}, el('h1', {}, title), d.course ? el('p', { class: 'muted small' }, d.course) : null))];
  const asWho = () => (d.me ? el('p', { class: 'lti-who muted small' }, `${d.teacher ? 'Teacher' : 'Student'}: ${d.me} (from ${d.lms})`) : null);
  const show = (...kids) => { root.replaceChildren(...kids.flat().filter(Boolean)); };
  const message = () => el('div', { id: 'ltiMsg', class: 'callout hidden', role: 'status' });
  const say = (text, kind = '') => { const m = $('ltiMsg'); m.className = `callout ${kind}`; m.textContent = text; m.classList.remove('hidden'); };

  // ── the pages ───────────────────────────────────────────────────────────
  const pages = {
    notice() {
      show(...head(d.title), el('p', { class: 'lti-lead' }, d.body), d.code ? el('p', { class: 'muted tiny' }, `Code: ${d.code}`) : null);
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
      const label = { 'not-started': 'Start writing', 'in-progress': 'Keep writing', submitted: 'Open your essay', returned: 'See feedback' }[st] || 'Open in Visor';
      const facts = [];
      if (a.type === 'writing') facts.push(w === 'locked' ? 'Locked session' : 'Open session');
      if (a.timeLimitMin) facts.push(`${plural(a.timeLimitMin, 'minute')}`);
      if (a.dueAt) facts.push(`Due ${when(a.dueAt)}`);
      const states = { 'not-started': ['Not started', 'pill-gray'], 'in-progress': ['In progress', 'pill-blue'], submitted: ['Submitted', 'pill-green'], returned: ['Returned', 'pill-green'] };
      const [name, pill] = states[st] || states['not-started'];
      show(...head(a.title), asWho(),
        el('div', { class: 'lti-row' }, el('span', { class: `pill ${pill}` }, name), score ? el('span', { class: 'pill pill-violet' }, `Score ${score}`) : null, el('span', { class: 'muted small' }, facts.join(' · '))),
        el('p', { class: 'lti-lead' }, a.needsExtension && st !== 'returned' ? 'It opens in its own tab and takes over the screen. You’ll need the Visor Chrome extension, which Visor helps you set up.' : 'It opens in its own tab.'),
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
      const draw = s => { line.textContent = !s ? '' : !s.column ? `Scores stay in Visor: ${d.lms} didn’t give this item a gradebook column.` : `Gradebook in ${d.lms}: ${plural(s.sent, 'score')} sent${s.failed.length ? `, ${s.failed.length} couldn’t be sent` : ''}${s.waiting ? `, ${s.waiting} waiting` : ''}.`; };
      draw(s);
      if (s?.failed?.length) box.append(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async e => { e.target.disabled = true; try { const r = await api('/lti/api/resend'); draw(r.state); say(r.sent ? 'Sent.' : 'Still couldn’t be sent. Visor will keep trying.'); } catch (err) { say(err.message, 'red'); } e.target.disabled = false; } }, 'Send again'));
      if (d.canSync) box.append(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async e => { e.target.disabled = true; try { const r = await api('/lti/api/sync'); say(`Class list: ${plural(r.total, 'student')}. ${r.added ? `${r.added} added.` : ''} ${r.removed ? `${r.removed} taken out.` : ''} ${r.held ? `${r.held} left in, because the list looked wrong.` : ''}`, 'green'); } catch (err) { say(err.message, 'red'); } e.target.disabled = false; } }, 'Update class list'));
    },
    copy() {
      show(...head('This assignment is from another course'), el('p', { class: 'lti-lead' }, d.teacher ? (d.canCopy ? `“${d.assignment.title}” belongs to a different class in Visor. Make a copy in this class so your students can use it.` : 'It belongs to a class you don’t teach. Ask whoever made it, or choose another assignment.') : 'Your teacher needs to set this up for your class.'),
        d.canCopy ? el('button', { class: 'btn btn-primary', type: 'button', onclick: async e => { e.target.disabled = true; try { await api('/lti/api/copy'); show(...head('Copied'), el('p', { class: 'lti-lead' }, `“${d.assignment.title}” is now in this class. Reload this page to open it.`)); } catch (err) { e.target.disabled = false; say(err.message, 'red'); } } }, 'Make a copy') : null, message());
    },
    deep() { picker('Add a Visor assignment', 'Visor gives you an item to add to your course.', async (choice) => {
      const r = await api('/lti/api/deep-link', choice);
      // The answer goes back to the LMS as a form, the way LTI does it
      const f = el('form', { method: 'post', action: r.url, target: '_self' }, el('input', { type: 'hidden', name: 'JWT', value: r.jwt }));
      document.body.append(f);
      f.submit();
    }); },
    choose() { picker(d.gone ? 'That assignment isn’t in Visor anymore' : 'Choose an assignment', 'This item isn’t pointing at a Visor assignment yet.', async choice => {
      const r = await api('/lti/api/choose', choice);
      show(...head('Ready'), el('p', { class: 'lti-lead' }, `“${r.assignment.title}” is what this item opens now. Reload this page to open it.`));
    }); }
  };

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
      const presets = el('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of session' }, [['in-class', 'In-class essay (locked)'], ['homework', 'Homework essay (open)']].map(([k, t]) => el('button', { type: 'button', 'data-p': k, 'aria-pressed': String(k === preset), onclick: () => { preset = k; presets.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.p === k))); $('ltiLimitF').classList.toggle('hidden', k !== 'in-class'); } }, t)));
      const lim = field('ltiLimit', 'Time limit (minutes)', inp('ltiLimit', { type: 'number', min: 1, max: 600, value: 45 }), 'Per student, across all their sessions.');
      lim.id = 'ltiLimitF';
      const form = el('form', { class: 'lti-form', onsubmit: e => {
        e.preventDefault();
        const due = $('ltiDue').value;
        const btn = form.querySelector('button[type=submit]');
        go({ target: btn }, { choice: 'new', form: { preset, title: $('ltiTitle').value, instructions: $('ltiText').value, points: $('ltiPoints').value, dueAt: due ? new Date(due).toISOString() : null, timeLimitMin: preset === 'in-class' ? $('ltiLimit').value : null, blockAiSites: $('ltiAi').checked } });
      } },
        field('ltiTitle', 'Title', inp('ltiTitle', { maxlength: 200, required: true, placeholder: 'Essay on The Giver' })),
        presets,
        field('ltiText', 'Instructions', el('textarea', { id: 'ltiText', class: 'input', rows: 4, maxlength: 20000, placeholder: 'What should students write about?' })),
        el('div', { class: 'input-row' }, field('ltiPoints', 'Points', inp('ltiPoints', { type: 'number', min: 1, max: 10000, value: 100 })), field('ltiDue', 'Due', inp('ltiDue', { type: 'datetime-local' }), `Or set it in ${d.lms}.`)),
        lim,
        el('label', { class: 'check-row' }, el('input', { id: 'ltiAi', type: 'checkbox', checked: true }), ' Block AI sites during the session'),
        el('p', { class: 'muted small' }, 'Everything else (sites allowed, word counts, citations) uses Visor’s usual settings. Change them in Visor once it’s added.'),
        el('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Add assignment'));
      return form;
    }
  }

  (pages[d.view] || pages.notice)();
})();
