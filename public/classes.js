/* Visor Classroom — the sidebar's lists, Home (the greeting, classes and
   right-hand column), and the class pages: the course frame,
   Assignments (folders and assignments in the teacher's order), People and
   Settings. Announcements and Home's Activity are updates.js; the
   assignment page (inside the same frame) is assignments.js.

   Also the small helpers every Visor Classroom page shares (dates, page
   headers, breadcrumbs, dropdown menus, course colours). Uses app.js
   helpers: $, esc, api, toast, openModal… */

'use strict';

/* ====================== shared helpers ====================== */
const vcDate = iso => (iso ? new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '');
const vcDateTime = iso => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const vcTime = iso => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '');
// "1h 05m", "4m 12s", "38s"
function vcDur(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m) return `${m}m ${String(r).padStart(2, '0')}s`;
  return `${r}s`;
}
// "12:04" style clock for timers
function vcClock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
const vcPlural = (n, word, plural) => `${n} ${n === 1 ? word : (plural || word + 's')}`;
// A local calendar day as "2026-10-16"
const vcDayKey = d => { d = new Date(d); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// "Today", "Tomorrow", "Yesterday" or "Thursday, October 16"
function vcDayLabel(d) {
  const k = vcDayKey(d), now = new Date();
  const off = n => vcDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  if (k === off(0)) return 'Today';
  if (k === off(1)) return 'Tomorrow';
  if (k === off(-1)) return 'Yesterday';
  return new Date(d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(new Date(d).getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
// "Due Thu, Oct 16 at 11:59 PM"
const vcDue = iso => (iso ? `Due ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${vcTime(iso)}` : 'No due date');

const TYPE_LABEL = { writing: 'Writing', group: 'Group project', discussion: 'Discussion' };
const TYPE_PILL = { writing: 'pill-blue', group: 'pill-violet', discussion: 'pill-amber' };
const typePill = t => `<span class="pill ${TYPE_PILL[t] || 'pill-gray'}">${esc(TYPE_LABEL[t] || t)}</span>`;
const STATUS_LABEL = { 'not-started': 'Not started', 'in-progress': 'In progress', submitted: 'Submitted', returned: 'Returned' };
const STATUS_PILL = { 'not-started': 'pill-gray', 'in-progress': 'pill-blue', submitted: 'pill-green', returned: 'pill-violet' };
const statusPillDoc = s => `<span class="pill ${STATUS_PILL[s] || 'pill-gray'}">${esc(STATUS_LABEL[s] || s)}</span>`;
const isDone = status => status === 'submitted' || status === 'returned';
// A writing assignment the student hasn't handed in, past its due date
// "in 3 days", "today", "2 days ago", counted in whole calendar days
function vcRelative(iso) {
  if (!iso) return '';
  const day = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const n = Math.round((day(iso) - day(Date.now())) / 864e5);
  return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n > 0 ? `in ${n} days` : `${-n} days ago`;
}
const relTone = iso => { const left = Date.parse(iso) - Date.now(); return left < 0 ? 'late' : left < 2 * 864e5 ? 'soon' : ''; };
// A bar split by status. parts: [[count, tone, label], ...]; the rest stays empty.
function stackBar(parts, total) {
  const seen = parts.filter(([n]) => n > 0);
  const text = seen.map(([n, , label]) => `${n} ${label}`).join(', ') || 'None yet';
  return `<span class="sbar" role="img" aria-label="${esc(text)}" title="${esc(text)}">${seen.map(([n, tone]) => `<i class="s-${tone}" style="width:${(100 * n / Math.max(total, 1)).toFixed(2)}%"></i>`).join('')}</span>`;
}
// A row of key numbers: { label, value, note, tone, bar }
const kpiRow = (items, layout = '') => `<div class="kpis ${layout}">${items.map(k => `<div class="kpi k-${k.tone}"><span class="kpi-k">${esc(k.label)}</span><b class="kpi-v">${esc(String(k.value))}</b>${k.bar || ''}<span class="kpi-n">${esc(k.note || '')}</span></div>`).join('')}</div>`;
const classParts = (returned, review, going) => [[returned, 'done', 'returned'], [review, 'review', 'to review'], [going, 'going', 'in progress']];
const statusLegend = () => `<div class="skey" aria-hidden="true">${[['done', 'Returned'], ['review', 'To review'], ['going', 'In progress'], ['rest', 'Not started']].map(([k, t]) => `<span><i class="s-${k}"></i>${t}</span>`).join('')}</div>`;
const isOverdue = (dueAt, status) => !!dueAt && Date.parse(dueAt) < Date.now() && !!status && !isDone(status);

// Icons the portal adds to app.js's set
const PI = {
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  megaphone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 15-6v14L3 13z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/><path d="M18 9a3 3 0 0 1 0 6"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2.5 6.5A2.5 2.5 0 0 1 5 4h3.9c.66 0 1.3.26 1.77.73L12.2 6.3H19a2.5 2.5 0 0 1 2.5 2.5v8.7A2.5 2.5 0 0 1 19 20H5a2.5 2.5 0 0 1-2.5-2.5z"/></svg>',
  folderPlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6M9 14h6"/></svg>',
  move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m13 11 3 3-3 3M8 14h8"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  grip: '<svg viewBox="0 0 12 18" fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/><circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.8V4h6v6.8l3 3.2v2H6v-2z"/></svg>',
  dots: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.9 17.9A10 10 0 0 1 12 20c-6.5 0-10-8-10-8a18 18 0 0 1 5.1-6"/><path d="M9.9 4.2A9 9 0 0 1 12 4c6.5 0 10 8 10 8a18 18 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M2 2l20 20"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></svg>',
  live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4M7.8 16.2a6 6 0 0 1 0-8.4M19.1 4.9a10 10 0 0 1 0 14.2M4.9 19.1a10 10 0 0 1 0-14.2"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5v14M15 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5v14l11-7z"/></svg>',
  clockPlus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 0-9 9"/><path d="M12 7v5l3 2M19 16v6M16 19h6"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'
};
const TYPE_ICON = { writing: I.edit, group: I.users, discussion: I.chat };
const typeIcon = (t, extra = '') => `<span class="mat-ic t-${esc(t)} ${extra}" aria-hidden="true">${TYPE_ICON[t] || I.doc}</span>`;

function crumbs(list) {
  return `<nav class="crumbs" aria-label="Breadcrumb">${list.map(([label, href], i) => (href && i < list.length - 1 ? `<a href="${href}" data-link>${esc(label)}</a>` : `<span aria-current="page">${esc(label)}</span>`)).join('<span class="sep" aria-hidden="true">/</span>')}</nav>`;
}
function pageTabs(tabs, active, onclickFn) {
  return `<div class="tabs" role="tablist">${tabs.map(([k, label, count]) => `<button class="tab ${k === active ? 'active' : ''}" role="tab" aria-selected="${k === active}" onclick="${onclickFn}('${k}')">${label}${count != null ? ` <span class="count">${count}</span>` : ''}</button>`).join('')}</div>`;
}
async function copyText(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label); } catch { toast(text); }
}
// Run a dialog's save with its buttons switched off, so a double click (or
// Enter twice) saves once. A second call while one is running does nothing.
async function modalBusy(fn) {
  const btns = [...document.querySelectorAll('#modalFooter button')];
  if (btns.some(b => b.dataset.busy)) return;
  btns.forEach(b => { b.dataset.busy = b.disabled ? 'was' : '1'; b.disabled = true; });
  try { return await fn(); }
  finally { btns.forEach(b => { if (b.dataset.busy !== 'was') b.disabled = false; delete b.dataset.busy; }); }
}

// Escape closes an open dropdown first; otherwise a dialog that has a close
// button, unless it's a form (a stray Escape shouldn't throw away a
// half-written assignment)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (ddOpen) { ddClose(true); return; }
  const root = $('modalRoot');
  if (root?.querySelector('.mh .btn-icon') && !root.querySelector('.modal[data-keep], .modal input:not([type=checkbox]):not([type=radio]), .modal textarea')) closeModal();
});

/* ---- dropdown menus: a button that shows a panel of actions or links ----
   ddHtml({ id, btn, items, right, btnClass, label }) where items are
   { label, icon, onclick (code), href, danger, disabled, note }, 'sep' or
   { header }. One menu is open at a time; Escape, a click outside or
   choosing an item closes it. */
let ddOpen = null; // { menu, btn }
function ddHtml({ id, btn, items, right = false, btnClass = 'btn btn-ghost btn-sm', label = '' }) {
  return `<div class="dd"><button type="button" class="${btnClass}" aria-haspopup="true" aria-expanded="false" aria-controls="${id}" ${label ? `aria-label="${esc(label)}" title="${esc(label)}"` : ''} onclick="ddToggle('${id}', this)">${btn}</button>
    <div class="dd-menu ${right ? 'right' : ''} hidden" id="${id}">${items.filter(Boolean).map(ddItem).join('')}</div></div>`;
}
function ddItem(it) {
  if (it === 'sep') return '<div class="dd-sep"></div>';
  if (it.header) return `<div class="dd-label">${esc(it.header)}</div>`;
  const inner = `${it.icon || ''}<span>${esc(it.label)}</span>${it.note ? `<span class="dd-note">${esc(it.note)}</span>` : ''}`;
  if (it.href) return `<a class="dd-item ${it.danger ? 'danger' : ''}" href="${it.href}" data-link>${inner}</a>`;
  return `<button type="button" class="dd-item ${it.danger ? 'danger' : ''}" ${it.disabled ? 'disabled' : ''} onclick="ddClose();${it.onclick}">${inner}</button>`;
}
function ddToggle(id, btn) {
  const m = $(id);
  if (!m) return;
  const wasOpen = ddOpen?.menu === m;
  ddClose();
  if (wasOpen) return;
  m.classList.remove('hidden');
  btn.setAttribute('aria-expanded', 'true');
  ddOpen = { menu: m, btn };
  // Open upwards when there's no room below
  m.style.top = ''; m.style.bottom = '';
  const r = m.getBoundingClientRect(), b = btn.getBoundingClientRect();
  const up = r.bottom > window.innerHeight - 8 && b.top > r.height + 8;
  // A table that scrolls sideways would cut the menu off, so it floats above the page
  if (m.closest('.roster-card')) Object.assign(m.style, { position: 'fixed', left: 'auto', right: `${window.innerWidth - b.right}px`, top: up ? `${b.top - r.height - 4}px` : `${b.bottom + 4}px` });
  else if (up) { m.style.top = 'auto'; m.style.bottom = 'calc(100% + 4px)'; }
}
function ddClose(focusButton = false) {
  if (!ddOpen) return;
  const { menu, btn } = ddOpen;
  ddOpen = null;
  menu.classList.add('hidden');
  Object.assign(menu.style, { position: '', left: '', right: '' });
  btn.setAttribute('aria-expanded', 'false');
  if (focusButton) btn.focus();
}
const ddItems = m => [...m.querySelectorAll('.dd-item:not(:disabled), .cm-item, .cm-foot .btn')];
document.addEventListener('click', e => {
  if (ddOpen && !ddOpen.menu.parentElement.contains(e.target)) ddClose();
});
document.addEventListener('keydown', e => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const btn = e.target.closest?.('[aria-haspopup="true"]');
  const menu = ddOpen?.menu;
  if (btn && !menu && e.key === 'ArrowDown') { e.preventDefault(); btn.click(); setTimeout(() => ddOpen && ddItems(ddOpen.menu)[0]?.focus(), 0); return; }
  if (!menu || !(menu.contains(e.target) || e.target === ddOpen.btn)) return;
  e.preventDefault();
  const list = ddItems(menu), i = list.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? list[(i + 1) % list.length] : list[(i - 1 + list.length) % list.length];
  next?.focus();
});
document.addEventListener('focusin', e => { if (ddOpen && !ddOpen.menu.parentElement.contains(e.target)) ddClose(); });
window.addEventListener('scroll', () => { if (ddOpen?.menu.style.position === 'fixed') ddClose(); }, true); // it would stay behind

/* ---- course colours and pictures ----
   The server picks a colour for every class (the teacher can change it); the
   pattern comes from the class id, so each class looks the same everywhere. */
const COURSE_COLORS = ['teal', 'green', 'navy', 'violet', 'magenta', 'red', 'orange', 'gold', 'slate', 'forest'];
const COLOR_NAME = { teal: 'Teal', green: 'Green', navy: 'Navy', violet: 'Violet', magenta: 'Magenta', red: 'Red', orange: 'Orange', gold: 'Gold', slate: 'Slate', forest: 'Forest' };
const hashStr = s => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h); };
const courseColor = c => (COURSE_COLORS.includes(c?.color) ? c.color : COURSE_COLORS[hashStr(c?.id) % COURSE_COLORS.length]);
const coursePattern = c => hashStr(`${c?.id}:pattern`) % 6;
// "English 10 – Period 3" → "E10", "AP Biology" → "AB"
function courseInitials(name) {
  const words = String(name || '').split(/[\s\-–—:/,]+/).filter(w => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return '?';
  const first = [...words[0]].find(ch => /[\p{L}\p{N}]/u.test(ch)) || '';
  const second = words[1] ? (/^\d/.test(words[1]) ? words[1].match(/^\d{1,3}/)[0] : [...words[1]].find(ch => /[\p{L}]/u.test(ch)) || '') : '';
  return (first + second).toUpperCase();
}
// A class's teachers, owner first ([{ id, name, avatarColor, owner }]); older
// payloads only have `teacher`
const teachersOf = c => (c?.teachers?.length ? c.teachers : c?.teacher ? [{ ...c.teacher, owner: true }] : []);
const teacherNames = c => teachersOf(c).map(t => (t.id === me?.id ? 'You' : t.title ? `${t.name} (${t.title})` : t.name)).join(', ');
// The banner: the class colour with its lens art, or a background the
// teachers chose (one of Visor's designs, or their own picture, centred at
// pos% down; the colour stays underneath while the picture loads)
const BG_NAME = { sunrise: 'Sunrise', ocean: 'Ocean', meadow: 'Meadow', night: 'Night sky', chalkboard: 'Chalkboard', blueprint: 'Blueprint', library: 'Library', aurora: 'Aurora' };
const courseArt = (c, extra = '', tag = 'div', attrs = '') => {
  const b = c?.background;
  const bg = b?.kind === 'preset' && BG_NAME[b.preset] ? ` has-bg bg-${b.preset}` : b?.kind === 'upload' && b.url ? ' has-bg bg-photo' : '';
  const style = bg === ' has-bg bg-photo' ? ` style="--bg-img:url('${esc(b.url)}');--bg-pos:${Math.min(100, Math.max(0, Number(b.pos) || 0))}%"` : '';
  return `<${tag} class="course-art cc-${courseColor(c)} pat-${coursePattern(c)}${bg} ${extra}"${style} ${attrs}><span class="course-initials" aria-hidden="true">${esc(courseInitials(c?.name))}</span></${tag}>`;
};

/* ---- signing out ----
   Every page keeps what it loaded (the class page draws a class it has seen
   straight away). On sign-out all of it goes, so nothing of one account is
   ever drawn for the next person to sign in on this tab. */
function resetPortal() {
  ddClose();
  cp = null; ap = null; af = null; upd = null; act = null; cal = null; coursesCache = null;
  updSeen.clear();
  home = { data: null, view: 'dashboard', showArchived: false, upcoming: null };
  if ($('routeView')) $('routeView').innerHTML = '';
  if ($('navClasses')) $('navClasses').innerHTML = '';
  if ($('projectList')) $('projectList').innerHTML = '';
}

/* ====================== the sidebar ======================
   Home and Calendar are in index.html. Classes are listed here and projects
   in app.js (renderProjectList); router.js marks the current one. On a phone
   the sidebar is a drawer behind the menu button. */
let coursesCache = null; // { at, list }
const forgetCourses = () => { coursesCache = null; navRefresh(); };
async function loadCourses(force = false) {
  if (!force && coursesCache && Date.now() - coursesCache.at < 20000) return coursesCache.list;
  const r = await api('/api/classes');
  coursesCache = { at: Date.now(), list: r.classes };
  return r.classes;
}
// A class's letter in the sidebar: the first letter or digit of its name
const courseLetter = c => [...String(c?.name || '')].find(ch => /[\p{L}\p{N}]/u.test(ch))?.toUpperCase() || '?';
const courseSmall = c => `<span class="vtile cc-${courseColor(c)}" aria-hidden="true">${esc(courseLetter(c))}</span>`;
function navPaint(list) {
  const teacher = me.role === 'teacher';
  const active = list.filter(c => !c.archived && c.term?.state !== 'past'), archived = list.filter(c => c.archived).length;
  $('navClasses').innerHTML = active.map(c => `<a class="vnav-item" href="/class/${c.id}" data-link data-class="${c.id}" title="${esc(c.name)}">${courseSmall(c)}<span class="vnav-t">${esc(c.name)}</span>${c.toReview ? `<span class="vnav-n" title="${vcPlural(c.toReview, 'essay')} to review">${c.toReview}</span>` : ''}${c.activeSessions ? `<i class="live-dot" title="${vcPlural(c.activeSessions, 'student')} writing now"></i>` : ''}</a>`).join('')
    + (!active.length ? `<div class="vnav-empty">${archived ? 'All your classes are archived.' : teacher ? 'No classes.' : 'No classes.'}</div>` : '')
    + (archived ? `<a class="vnav-more" href="/?archived=1" data-link>Archived (${archived})</a>` : '');
  const add = $('navAddClass');
  add.textContent = teacher ? '+ Add' : '+ Join';
  add.onclick = teacher ? openCreateClass : openJoinClass;
  VisorRouter.paintNav();
}
async function navRefresh() {
  if (!me) return;
  try { navPaint(await loadCourses()); } catch {}
  try { projects = (await api('/api/projects')).projects; renderProjectList(); } catch {}
}
function toggleNav(open = !document.body.classList.contains('nav-open')) {
  document.body.classList.toggle('nav-open', open);
  $('vnavBtn')?.setAttribute('aria-expanded', String(open));
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('nav-open')) { toggleNav(false); $('vnavBtn')?.focus(); } });

/* ====================== home ====================== */
let home = { data: null, view: 'dashboard', showArchived: false, upcoming: null, term: '' };
const homeViewKey = () => `visor.homeView.${me?.id || ''}`;

VisorRouter.add('/', async (el, params, query) => {
  VisorRouter.title('Home');
  let saved = null;
  try { saved = localStorage.getItem(homeViewKey()); } catch {}
  home.view = query.get('view') || saved || 'dashboard';
  if (!['dashboard', 'activity'].includes(home.view)) home.view = 'dashboard';
  home.showArchived = query.get('archived') === '1';
  el.innerHTML = VisorRouter.skeleton('home');
  const mine = VisorRouter.seq();
  const [cls, dash] = await Promise.all([api('/api/classes'), api('/api/dashboard')]);
  if (mine !== VisorRouter.seq()) return;
  coursesCache = { at: Date.now(), list: cls.classes };
  navPaint(cls.classes);
  home.data = { classes: cls.classes, dash };
  home.upcoming = null;
  renderHome();
  loadHomeUpcoming();
  const t = setInterval(async () => {
    // Keep "Live now" fresh while the page is open
    if (me.role !== 'teacher' || document.hidden) return;
    try {
      const d = await api('/api/dashboard'); home.data.dash = d;
      const box = $('happeningBox'); if (box) box.outerHTML = happeningBoxHtml(d.happeningNow);
      if ($('homeSummary')) $('homeSummary').textContent = homeSummary();
    } catch {}
  }, 20000);
  return () => clearInterval(t);
});

function homeView(view) {
  home.view = view;
  try { localStorage.setItem(homeViewKey(), view); } catch {}
  history.replaceState(null, '', view === 'dashboard' ? '/' : '/?view=activity');
  renderHome();
}

const homeHello = () => 'Home';
// Today, and what's open: a count from the dashboard, never a judgment
function homeSummary() {
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const d = home.data.dash;
  if (me.role === 'teacher') {
    const live = d.happeningNow?.length || 0, read = d.needsReview?.length || 0;
    return [today, live ? `${live} live` : '', read ? `${read} to review` : ''].filter(Boolean).join(' · ');
  }
  const now = Date.now();
  const due = (d.todo || []).filter(t => t.dueAt && !isDone(t.status) && Date.parse(t.dueAt) >= now && Date.parse(t.dueAt) < now + 7 * 864e5).length;
  return [today, due ? `${due} due this week` : ''].filter(Boolean).join(' · ');
}
function homeKpis() {
  const list = home.data.classes.filter(c => !c.archived && !inPastTerm(c)), sum = k => list.reduce((t, c) => t + (c[k] || 0), 0);
  const week = Date.now() + 7 * 864e5;
  if (me.role === 'teacher') {
    const expected = sum('expected'), handed = sum('handedIn');
    const next = list.flatMap(c => c.upcoming || []).filter(u => Date.parse(u.dueAt) >= Date.now()).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))[0];
    return kpiRow([
      { label: 'Classes', value: list.length, note: vcPlural(sum('assignmentCount'), 'assignment'), tone: 'blue' },
      { label: 'Students', value: sum('studentCount'), note: `${sum('words').toLocaleString()} words written`, tone: 'blue' },
      { label: 'Writing now', value: sum('activeSessions'), note: sum('inProgress') ? `${sum('inProgress')} in progress` : 'None in progress', tone: 'green' },
      { label: 'To review', value: sum('toReview'), note: `${sum('returned')} returned`, tone: 'amber' },
      { label: 'Handed in', value: expected ? `${Math.round(100 * handed / expected)}%` : '–', note: `${handed} of ${expected}`, tone: 'green',
        bar: stackBar(classParts(sum('returned'), handed - sum('returned'), sum('inProgress')), expected) },
      { label: 'Due in 7 days', value: sum('dueThisWeek'), note: next ? `Next ${vcRelative(next.dueAt)}` : 'Nothing scheduled', tone: 'amber' }
    ]);
  }
  const todo = home.data.dash.todo || [], writing = todo.filter(t => t.status), n = s => writing.filter(t => t.status === s).length;
  const due = todo.filter(t => t.dueAt && !isDone(t.status) && Date.parse(t.dueAt) >= Date.now() && Date.parse(t.dueAt) < week);
  const late = writing.filter(t => isOverdue(t.dueAt, t.status)).length, handed = n('submitted') + n('returned');
  return kpiRow([
    { label: 'Classes', value: list.length, note: vcPlural(todo.length, 'assignment'), tone: 'blue' },
    { label: 'Due in 7 days', value: due.length, note: due[0] ? `Next ${vcRelative(due[0].dueAt)}` : 'Nothing scheduled', tone: 'amber' },
    { label: 'Overdue', value: late, note: late ? 'Past the due date' : 'None', tone: 'red' },
    { label: 'In progress', value: n('in-progress'), note: 'Started, not handed in', tone: 'green' },
    { label: 'Handed in', value: writing.length ? `${Math.round(100 * handed / writing.length)}%` : '–', note: `${handed} of ${writing.length}`, tone: 'green',
      bar: stackBar([[n('returned'), 'done', 'returned'], [n('submitted'), 'review', 'submitted'], [n('in-progress'), 'going', 'in progress']], writing.length) }
  ]);
}
// A student's next piece of work: the soonest not done, then any without a date
function nextUpHtml() {
  const todo = (home.data.dash.todo || []).filter(t => !isDone(t.status));
  const t = todo.find(x => x.dueAt && Date.parse(x.dueAt) >= Date.now()) || todo.find(x => !x.dueAt);
  if (!t) return '';
  const label = t.status === 'in-progress' ? 'Continue' : 'Open';
  return `<section class="next-up" aria-label="Next up">
    <div class="next-up-t"><span class="next-up-k">Next due · ${esc(t.className)}</span><h2>${esc(t.title)}</h2><p>${esc(TYPE_LABEL[t.type] || '')} · ${esc(vcDue(t.dueAt))}</p></div>
    <a class="btn next-up-btn" href="/a/${t.assignmentId}" data-link>${label}${PI.arrow}</a>
  </section>`;
}

function renderHome() {
  const el = $('routeView');
  const teacher = me.role === 'teacher';
  el.innerHTML = `<div class="portal">
    <header class="home-hello">
      <div><h1>${esc(homeHello())}</h1><p id="homeSummary">${esc(homeSummary())}</p></div>
      <div class="head-actions">
        <div class="seg" role="group" aria-label="Home view">
          <button aria-pressed="${home.view === 'dashboard'}" onclick="homeView('dashboard')">Classes</button>
          <button aria-pressed="${home.view === 'activity'}" onclick="homeView('activity')">Activity</button>
        </div>
        ${teacher ? `<button class="btn btn-primary" onclick="openCreateClass()">${I.plusSm}Create class</button>` : `<button class="btn btn-ghost" onclick="openJoinClass()">${I.plusSm}Join a class</button>`}
      </div>
    </header>
    ${homeSchoolHtml()}
    ${homeKpis()}
    ${teacher ? happeningBoxHtml(home.data.dash.happeningNow) : nextUpHtml()}
    <div class="home-grid">
      <div class="home-main"><div class="home-h-row"><h2 class="home-h">${home.view === 'activity' ? 'Activity' : 'Classes'}</h2>${home.view === 'activity' ? '' : `<span class="home-h-tools">${homeTermSelect()}${me.role === 'teacher' ? '<button class="btn btn-ghost btn-sm" onclick="openTerms()">Terms</button>' : ''}</span>`}</div><div id="homeBody"></div></div>
      <aside class="home-right" aria-label="To do">${teacher ? teacherHomeRight() : studentHomeRight()}</aside>
    </div>
  </div>`;
  if (home.view === 'activity' && window.renderActivity) renderActivity($('homeBody'), home.data.classes);
  else $('homeBody').innerHTML = dashboardHtml();
  if ($('homeSchool')) mountSchoolPicker('homeSchool', null);
  if (!teacher) homeExtStatus();
}

// Classes by term: what's running or coming up, unless a past term is picked
const inPastTerm = c => c.term?.state === 'past';
function homeTermSelect() {
  const terms = new Map(home.data.classes.filter(c => c.term).map(c => [c.term.id, c.term]));
  if (![...terms.values()].some(t => t.state === 'past') && terms.size < 2) return '';
  return `<select class="input home-term" aria-label="Term" onchange="home.term=this.value;$('homeBody').innerHTML=dashboardHtml()"><option value="">Current classes</option>${[...terms.values()].sort((a, b) => (a.startsOn < b.startsOn ? 1 : -1)).map(t => `<option value="${esc(t.id)}" ${home.term === t.id ? 'selected' : ''}>${esc(t.name)}${t.state === 'past' ? ' (past)' : ''}</option>`).join('')}<option value="all" ${home.term === 'all' ? 'selected' : ''}>All terms</option></select>`;
}
function dashboardHtml() {
  const { classes: all } = home.data;
  const list = home.term === 'all' ? all : home.term ? all.filter(c => c.term?.id === home.term) : all.filter(c => !inPastTerm(c));
  const teacher = me.role === 'teacher';
  const active = list.filter(c => !c.archived), archived = list.filter(c => c.archived);
  const empty = !active.length ? (archived.length
    ? `<div class="feed-empty" style="margin-bottom:18px;"><b>All your classes are archived</b>${teacher ? 'Restore one in its Settings, or create a new class.' : 'Join a class with the class code your teacher gives you.'}</div>`
    : `<div class="feed-empty" style="margin-bottom:18px;"><b>${'No classes'}</b>${teacher ? 'A class holds your roster, its assignments (in-class essays, group projects and discussions, in folders if you like) and its announcements. You can share it with other teachers.' : 'Ask your teacher for the class code, then join with it.'}</div>`) : '';
  return `${empty}<div class="course-tiles">${active.map(courseTile).join('')}</div>
    ${archived.length ? `<div class="home-more"><button class="btn btn-ghost btn-sm" aria-expanded="${home.showArchived}" onclick="home.showArchived=!home.showArchived;$('homeBody').innerHTML=dashboardHtml()">${home.showArchived ? 'Hide' : 'Show'} archived classes (${archived.length})</button></div>
      ${home.showArchived ? `<div class="course-tiles" style="margin-top:14px;">${archived.map(courseTile).join('')}</div>` : ''}` : ''}`;
}

function courseTile(c) {
  const next = (c.upcoming || []).find(u => Date.parse(u.dueAt) >= Date.now());
  const flags = [c.archived ? '<span class="ct-flag">Archived</span>' : '',
    c.activeSessions ? `<span class="ct-flag"><i class="live-dot"></i>${c.activeSessions} writing</span>` : '',
    c.toReview ? `<span class="ct-flag">${c.toReview} to review</span>` : ''].join('');
  return `<a class="course-tile cc-${courseColor(c)} ${c.archived ? 'archived' : ''}" href="/class/${c.id}" data-link>
    ${courseArt(c)}
    ${flags ? `<span class="ct-flags">${flags}</span>` : ''}
    <span class="ct-body"><span class="ct-name">${esc(c.name)}</span>
      <span class="ct-next ${next ? relTone(next.dueAt) : ''}">${next ? `<b>${esc(next.title)}</b><em>Due ${esc(vcRelative(next.dueAt))}</em>` : 'Nothing due'}</span></span>
  </a>`;
}

/* ---- Home's right-hand column ---- */
function teacherHomeRight() {
  const review = home.data.dash.needsReview || [];
  return `<section class="side-box" id="upcomingBox">${upcomingBoxInner()}</section>
    <section class="side-box"><div class="side-box-h"><span>To review</span>${review.length ? `<span class="side-n">${review.length}</span>` : ''}</div>
      ${review.length ? `<div class="side-box-b">${review.slice(0, 6).map(r => `<a class="up-row" href="/review/${r.docId}" data-link>${avatarHtml({ name: r.student }, 'avatar-sm')}<span class="ev-main"><span class="ev-title">${esc(r.student)}</span><span class="ev-meta">${esc(r.title)} · ${esc(r.className)}</span></span><span class="up-when">${esc(timeAgo(r.submittedAt))}</span></a>`).join('')}
        ${review.length > 6 ? `<div class="side-empty">and ${review.length - 6} more: see each assignment’s Submissions.</div>` : ''}</div>`
        : `<div class="side-empty">No submissions to review.</div>`}</section>`;
}
// The live sessions, each a band across the top of Home
function happeningBoxHtml(list) {
  if (!list?.length) return '<div id="happeningBox"></div>';
  return `<div id="happeningBox" class="live-bands">${list.map(h => `<section class="live-band" aria-label="Live now">
      <span class="live-tag"><i></i>LIVE</span>
      <span class="live-band-t"><b>${esc(h.className)}: ${esc(h.title)}</b><span> · ${h.live} of ${h.students} writing</span></span>
      <a class="btn btn-primary" href="/a/${h.assignmentId}?tab=live" data-link>Open live view${PI.arrow}</a>
    </section>`).join('')}</div>`;
}
function studentHomeRight() {
  const todo = home.data.dash.todo || [];
  const overdue = todo.filter(t => t.type === 'writing' && isOverdue(t.dueAt, t.status)).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
  return `<section class="side-box"><div class="side-box-h"><span>Visor extension</span></div><div class="side-box-p" id="homeExt"><span class="muted small">Checking…</span></div></section>
    ${overdue.length ? `<section class="side-box"><div class="side-box-h red"><span>Overdue</span><span class="side-n">${overdue.length}</span></div><div class="side-box-b">
      ${overdue.map(t => `<a class="ev-row" href="/a/${t.assignmentId}" data-link><span class="ev-main"><span class="ev-title">${esc(t.title)}</span><span class="ev-meta red">${esc(vcDue(t.dueAt))}</span><span class="ev-meta">${esc(t.className)} · ${esc(STATUS_LABEL[t.status] || '')}</span></span></a>`).join('')}</div></section>` : ''}
    <section class="side-box" id="upcomingBox">${upcomingBoxInner()}</section>`;
}
async function homeExtStatus() {
  const box = $('homeExt');
  if (!box || !window.VisorExt) return;
  const p = await VisorExt.ping();
  if (!$('homeExt')) return;
  const ok = p.installed && p.connected && p.user?.id === me.id;
  box.innerHTML = ok ? `<div class="ext-line ok">${I.check}Connected to your account</div><div class="tiny muted" style="margin-top:4px;">Ready for locked sessions and one-click citations.</div>`
    : `<div class="ext-line">${I.puzzle}${p.installed ? 'Installed, not connected' : 'Not connected'}</div><div class="tiny muted" style="margin:4px 0 10px;">Some writing sessions need the Visor Chrome extension.</div><a class="btn btn-ghost btn-sm" href="/extension/connect" data-link>${p.installed ? 'Connect it' : 'Set it up'}</a>`;
}

// Upcoming: the next two weeks from the calendar (due dates, discussions,
// writing windows), across every class
async function loadHomeUpcoming() {
  const from = new Date(), to = new Date(Date.now() + 14 * 864e5);
  try { home.upcoming = (await api(`/api/calendar?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`)).events; }
  catch { home.upcoming = []; }
  const box = $('upcomingBox');
  if (box) box.innerHTML = upcomingBoxInner();
}
function upcomingBoxInner() {
  const head = `<div class="side-box-h"><span>Upcoming</span><a href="/calendar" data-link>Calendar</a></div>`;
  if (home.upcoming === null) return `${head}<div class="side-empty"><span class="spinner"></span></div>`;
  const list = home.upcoming.filter(e => me.role === 'teacher' || !isDone(e.status));
  if (!list.length) return `${head}<div class="side-empty">Nothing due in the next two weeks.</div>`;
  return `${head}<div class="side-box-b">${list.slice(0, 6).map(ev => upRowHtml(ev, { showClass: true })).join('')}</div>`;
}

const EVENT_KIND = { due: 'Due', discussion: 'Discussion', opens: 'Writing opens', closes: 'Writing closes' };
// One event in a right-hand column: its date in a lens, then what it is
function upRowHtml(ev, { showClass = false } = {}) {
  const d = new Date(ev.at), overdue = ev.kind === 'due' && isOverdue(ev.at, ev.status);
  const meta = [`${EVENT_KIND[ev.kind] || ''} ${vcTime(ev.at)}`, vcRelative(ev.at), showClass ? ev.className : '', ev.published === false ? 'Not published' : '', isDone(ev.status) ? STATUS_LABEL[ev.status] : ''].filter(Boolean);
  return `<a class="up-row cc-${esc(ev.color || 'slate')}" href="/a/${ev.assignmentId}" data-link><span class="up-date" aria-hidden="true"><i>${esc(d.toLocaleDateString(undefined, { month: 'short' }))}</i><b>${d.getDate()}</b></span><span class="ev-main"><span class="sr-only">${esc(vcDayLabel(ev.at))}: </span><span class="ev-title">${esc(ev.title)}</span><span class="ev-meta ${overdue ? 'red' : ''}">${esc(meta.join(' · '))}</span></span></a>`;
}
/* ---- create and join ---- */
function openCreateClass() {
  if (!me.org) return openModal({ title: 'Classes belong to a school', body: '<p>Create your school, or ask to join it, and you can make classes straight away.</p>',
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="closeModal();VisorRouter.go('/school')">Go to Your School</button>` });
  openModal({ title: 'Create a class', sub: `Part of ${esc(me.org.name)}. Students there join with its class code, or you add them.`, body: `<div class="field"><label for="ncTerm">Term</label><select id="ncTerm" class="input" onchange="$('ncNewTerm').classList.toggle('hidden', this.value !== 'new')"></select></div><div id="ncNewTerm" class="hidden">${termFieldsHtml()}</div><div class="field"><label for="ncName">Class name</label><input id="ncName" class="input" placeholder="English 10 – Period 3" maxlength="120" /></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="createClass()">Create class</button>` });
  fillTermSelect('ncTerm', null, null, true);
  setTimeout(() => $('ncName')?.focus(), 50);
  $('ncName').addEventListener('keydown', e => { if (e.key === 'Enter') createClass(); });
}
async function createClass() {
  const name = $('ncName').value.trim();
  if (!name) return $('ncName').classList.add('error');
  await modalBusy(async () => {
    try {
      const termId = $('ncTerm').value === 'new' ? (await api('/api/terms', { method: 'POST', body: termFields() })).term.id : $('ncTerm').value || undefined;
      const r = await api('/api/classes', { method: 'POST', body: { name, termId } }); forgetCourses(); closeModal(); VisorRouter.go(`/class/${r.class.id}?tab=people`); toast('Class created. Add your students.');
    } catch (e) { toast(e.message, 'err'); }
  });
}

/* ---- a teacher's own terms ---- */
const TERM_PILL = { current: ['Now', 'pill-green'], upcoming: ['Upcoming', 'pill-blue'], past: ['Past', 'pill-gray'] };
const termDate = d => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
let myTerms = [];
// Your terms, or a class owner's, in a <select>, on the given term or the one running now
async function fillTermSelect(id, chosen, classId, canAdd) {
  try {
    const { terms, current } = await api(`/api/terms${classId ? `?classId=${classId}` : ''}`), el = $(id);
    if (!el) return;
    el.innerHTML = terms.map(t => `<option value="${esc(t.id)}">${esc(t.name)}${t.state === 'past' ? ' (past)' : ''}</option>`).join('') + (canAdd ? '<option value="new">New term…</option>' : '');
    el.value = chosen || current;
  } catch { $(id)?.closest('.field')?.classList.add('hidden'); }
}
const termFieldsHtml = t => `<div class="field"><label for="teName">Term name</label><input id="teName" class="input" maxlength="60" value="${esc(t?.name || '')}" placeholder="Fall 2026" /></div>
    <div class="input-row"><div class="field"><label for="teStart">Starts</label><input id="teStart" class="input" type="date" value="${esc(t?.startsOn || '')}" /></div>
      <div class="field"><label for="teEnd">Ends</label><input id="teEnd" class="input" type="date" value="${esc(t?.endsOn || '')}" /></div></div>`;
const termFields = () => ({ name: $('teName').value, startsOn: $('teStart').value, endsOn: $('teEnd').value });
async function openTerms() {
  try { myTerms = (await api('/api/terms')).terms; } catch (e) { return toast(e.message, 'err'); }
  openModal({ title: 'Your terms', sub: 'Put each of your classes in a term. A class in a past term moves off Home and keeps working.',
    body: `<div class="term-list">${myTerms.map(t => `<button type="button" class="term-chip" onclick="openTermEdit('${esc(t.id)}')"><b>${esc(t.name)}</b><span class="pill ${TERM_PILL[t.state][1]}">${TERM_PILL[t.state][0]}</span><span class="tiny muted">${termDate(t.startsOn)} to ${termDate(t.endsOn)} · ${vcPlural(t.classes, 'class', 'classes')}</span></button>`).join('')}</div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Close</button><button class="btn btn-primary" onclick="openTermEdit()">Add term</button>` });
}
function openTermEdit(id) {
  const t = id ? myTerms.find(x => x.id === id) : null;
  openModal({ title: t ? `Edit ${esc(t.name)}` : 'Add a term', body: `${termFieldsHtml(t)}<div id="teErr" class="form-error hidden"></div>`,
    footer: `${t ? `<button class="btn btn-ghost" style="margin-right:auto;" onclick="deleteTerm('${esc(t.id)}')">Delete</button>` : ''}<button class="btn btn-ghost" onclick="openTerms()">Cancel</button><button class="btn btn-primary" onclick="saveTerm(${t ? `'${esc(t.id)}'` : ''})">Save</button>` });
}
async function saveTerm(id) {
  try { await api(id ? `/api/terms/${id}` : '/api/terms', { method: id ? 'PATCH' : 'POST', body: termFields() }); VisorRouter.render(); await openTerms(); }
  catch (e) { formError('teErr', e.message); }
}
async function deleteTerm(id) {
  try { await api(`/api/terms/${id}`, { method: 'DELETE' }); VisorRouter.render(); await openTerms(); }
  catch (e) { formError('teErr', e.message); }
}
function openJoinClass() {
  openModal({ title: 'Join a class', sub: 'Type the 6-character class code your teacher gave you.', body: `<div class="field"><label for="jcCode">Class code</label><input id="jcCode" class="input mono" maxlength="6" autocomplete="off" style="text-transform:uppercase;font-size:20px;letter-spacing:.2em;" /></div><div id="jcErr" class="form-error hidden"></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="joinClass()">Join</button>` });
  setTimeout(() => $('jcCode')?.focus(), 50);
  $('jcCode').addEventListener('keydown', e => { if (e.key === 'Enter') joinClass(); });
}
async function joinClass() {
  await modalBusy(async () => {
    try { const r = await api('/api/classes/join', { method: 'POST', body: { code: $('jcCode').value } }); forgetCourses(); closeModal(); toast(`You joined ${r.class.name}`); VisorRouter.go(`/class/${r.class.id}`); }
    catch (e) {
      if (!e.data?.needsSchool) return formError('jcErr', e.message);
      const { school, classId } = e.data.needsSchool;
      formError('jcErr', '');
      $('modalBody').innerHTML = `<p>${esc(e.message)}</p><p class="muted small">Its facilitator decides who joins. If they approve you, you’ll be in this class too.</p><div class="field"><label for="jcNote">Add a note <span class="label-note">optional</span></label><input id="jcNote" class="input" maxlength="300" placeholder="Who you are, and whose class this is" /></div><div id="jcErr" class="form-error hidden"></div>`;
      $('modalFooter').innerHTML = `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="askToJoinSchool('${esc(school.id)}','${esc(classId)}')">Ask to join ${esc(school.name)}</button>`;
    }
  });
}
async function askToJoinSchool(schoolId, classId) {
  try {
    const r = await api(`/api/schools/${schoolId}/request`, { method: 'POST', body: { classId, note: $('jcNote')?.value || '' } });
    me = r.user; closeModal(); toast(`Your request went to ${me.schoolRequest?.school.name || 'the school'}`); VisorRouter.render();
  } catch (e) { formError('jcErr', e.message); }
}
// For someone not in a school: find theirs and ask, or (teachers) create one
const schoolAskHtml = id => `<div class="field"><label for="${id}Input">Your school</label><div id="${id}" class="school-picker"></div></div><div id="${id}Err" class="form-error hidden"></div><button class="btn btn-primary" onclick="askForSchool('${id}')">Continue</button>`;
async function askForSchool(id) {
  const choice = schoolChoice(id);
  if (!choice.schoolId && !choice.schoolName) return formError(`${id}Err`, 'Find your school first.');
  try {
    const r = choice.schoolId ? await api(`/api/schools/${choice.schoolId}/request`, { method: 'POST', body: {} }) : await api('/api/school', { method: 'POST', body: { name: choice.schoolName } });
    me = r.user; paintSchool();
    if (me.org && me.role === 'teacher') return VisorRouter.go('/school');
    VisorRouter.render();
  } catch (e) { formError(`${id}Err`, e.message); }
}
async function withdrawSchoolRequest() {
  try { me = (await api('/api/school-request', { method: 'DELETE' })).user; VisorRouter.render(); }
  catch (e) { toast(e.message, 'err'); }
}
// What someone with no school sees at the top of Home
function homeSchoolHtml() {
  if (me.org) return '';
  const r = me.schoolRequest;
  if (r?.status === 'pending') return `<div class="callout school-wait"><b>Your request to join ${esc(r.school.name)} is with its facilitator.</b> You’ll see it here once they answer. <button class="linklike" onclick="withdrawSchoolRequest()">Withdraw it</button></div>`;
  return `<section class="school-ask">
    <div><h2>${r?.status === 'declined' ? `${esc(r.school.name)} didn’t add you` : 'Join your school'}</h2><p class="muted small">Classes belong to a school. ${r?.status === 'declined' ? 'Check with its facilitator, or ask again.' : me.role === 'teacher' ? 'Ask to join yours, or create it.' : 'Ask to join yours. Its facilitator decides, or use the invite they sent you.'}</p></div>
    ${schoolAskHtml('homeSchool')}</section>`;
}

/* ====================== the course frame ======================
   The class's cover (its banner across the top of the sheet, with its name
   and teachers), pill tabs for its pages, then the page with an optional
   right-hand column. The assignment page uses the compact form: one bar with
   the class's tile, its name and the tabs. */
function courseFrame(c, { active = '', main = '', right = '', compact = false }) {
  VisorRouter.markClass(c.id);
  return `<div class="course cc-${courseColor(c)} ${right ? '' : 'no-right'}${compact ? ' compact' : ''}">
    ${compact ? courseBarHtml(c, active) : courseHeroHtml(c, active)}
    ${classSchoolNotice(c)}
    <div class="course-body">
      <div class="course-main">${main}</div>
      ${right ? `<aside class="course-right">${right}</aside>` : ''}
    </div>
  </div>`;
}
// The class's pages, as pill tabs
// A class from before classes had to be in a school
function classSchoolNotice(c) {
  if (c.school || !c.isTeacher) return '';
  return `<div class="callout class-school-note">This class isn’t in a school yet. ${me.org ? `<button class="btn btn-primary btn-sm" onclick="addClassToSchool('${c.id}')">Add it to ${esc(me.org.name)}</button>` : '<a href="/school" data-link>Set up your school</a> to add it.'}</div>`;
}
async function addClassToSchool(id) {
  try { const r = await api(`/api/classes/${id}/school`, { method: 'POST', body: {} }); cp.cls = { ...cp.cls, ...r.class }; forgetCourses(); renderClassPage(); toast(`Added to ${r.class.school.name}`); }
  catch (e) { toast(e.message, 'err'); }
}
function courseTabsHtml(c, active) {
  const teachers = teachersOf(c);
  const link = (key, href, icon, label, count) => `<a href="${href}" data-link class="${active === key ? 'active' : ''}" ${active === key ? 'aria-current="page"' : ''}>${icon}<span>${label}</span>${count != null ? `<span class="count">${count}</span>` : ''}</a>`;
  return `<nav class="course-tabs" aria-label="Class pages">
      ${link('materials', `/class/${c.id}`, PI.list, 'Assignments')}
      ${link('updates', `/class/${c.id}?tab=announcements`, PI.megaphone, 'Announcements')}
      ${c.isTeacher ? link('members', `/class/${c.id}?tab=people`, I.users, 'People', (c.studentCount ?? c.students?.length ?? 0) + teachers.length + (c.advisors?.length ?? c.advisorCount ?? 0)) : ''}
      ${c.archived ? '' : link('calendar', `/calendar?class=${c.id}`, PI.cal, 'Calendar')}
      ${c.isTeacher ? link('settings', `/class/${c.id}?tab=settings`, I.gear, 'Settings') : ''}
    </nav>`;
}
function courseHeroHtml(c, active) {
  const teachers = teachersOf(c);
  const who = c.isTeacher
    ? `${c.term ? `${esc(c.term.name)} · ` : ''}${vcPlural(c.studentCount ?? c.students?.length ?? 0, 'student')} · ${teachers.length > 1 ? 'Teachers' : 'Teacher'}: ${esc(teacherNames(c))}`
    : `${c.term ? `${esc(c.term.name)} · ` : ''}${teachers.length > 1 ? 'Teachers' : 'Teacher'}: ${esc(teacherNames(c))}`;
  // A teacher's way to bring people in: their school's list, or the class code
  const invite = !c.isTeacher || c.archived ? ''
    : me?.org ? `<button type="button" class="glass-btn" onclick="openAddFromSchool('${c.id}')">${I.users}<span>Add people</span></button>`
      : c.joinCode ? `<button type="button" class="glass-btn code" onclick="copyText('${esc(c.joinCode)}','Class code copied')" title="${c.joinOpen === false ? 'Joining with the code is closed' : 'Students join with this code. Click to copy it.'}"><span class="glass-k">Class code</span><span class="mono">${esc(c.joinCode)}</span>${I.copy}</button>` : '';
  return `<header class="course-hero">
      ${courseArt(c, 'course-cover')}
      <div class="course-hero-text"><div class="course-name">${esc(c.name)}${c.archived ? ' <span class="pill pill-gray">Archived</span>' : ''}</div>
        <div class="course-who">${avatarStack(teachers)}<span>${who}</span></div>${heroStats(c)}</div>
      <div class="course-hero-tools">${invite}${c.isTeacher ? `<button type="button" class="glass-btn icon" onclick="openClassBanner('${c.id}')" aria-label="Change the banner" title="Change the banner">${I.edit}</button>` : ''}</div>
    </header>
    ${courseTabsHtml(c, active)}`;
}
function heroStats(c) {
  const item = (v, k) => `<span class="hs"><b>${esc(String(v))}</b>${esc(k)}</span>`;
  if (!c.isTeacher) return `<div class="hero-stats">${item(c.assignmentCount ?? 0, 'Assignments')}${item(c.submitted ?? 0, 'Handed in')}${item(c.upcomingCount ?? 0, 'Upcoming')}</div>`;
  if (c.expected == null) return '';
  return `<div class="hero-stats">${item(c.studentCount ?? 0, 'Students')}${item(c.published ?? 0, 'Published')}${item(c.expected ? `${Math.round(100 * c.handedIn / c.expected)}%` : '–', 'Handed in')}${item(c.toReview ?? 0, 'To review')}${item(c.activeSessions ?? 0, 'Writing now')}${item((c.words || 0).toLocaleString(), 'Words')}</div>`;
}
function courseBarHtml(c, active) {
  return `<header class="course-bar">
      <a class="course-bar-id" href="/class/${c.id}" data-link>${courseSmall(c)}<span class="course-bar-name">${esc(c.name)}</span></a>
      ${courseTabsHtml(c, active)}
    </header>`;
}
const avatarStack = list => `<span class="avatar-stack" aria-hidden="true">${list.slice(0, 4).map(t => avatarHtml(t, 'avatar-xs')).join('')}</span>`;

// The banner's pencil (and Settings): the class's banner. A background (the
// class colour, one of Visor's designs, or a picture) and the colour, which
// also marks the class's calendar events and stays under any picture.
let bn = null; // { classId, c, color, bg: { kind: 'none'|'preset'|'upload'|'file', preset, pos, url, blob } }
function openClassBanner(classId) {
  const c = cp?.cls?.id === classId ? cp.cls : ap?.data?.class?.id === classId ? ap.data.class : null;
  if (!c) return;
  const b = c.background;
  bn = { classId, c, color: courseColor(c), bg: b?.kind === 'preset' ? { kind: 'preset', preset: b.preset } : b?.kind === 'upload' ? { kind: 'upload', url: b.url, pos: b.pos ?? 50 } : { kind: 'none' } };
  bn.was = JSON.stringify([bn.color, bn.bg]);
  const tile = (key, label, art) => `<button type="button" role="radio" class="bn-tile" data-bg="${key}" aria-checked="false" aria-label="${esc(label)}">${art}<span class="bn-name">${esc(label)}</span></button>`;
  openModal({ title: 'Class banner', sub: 'Everyone in the class sees it: on the class page and its tile on Home.', wide: true,
    body: `<div class="bn-preview" id="bnPreview"></div>
      <div class="bn-k" id="bnBgLabel">Background</div>
      <div class="bn-grid" role="radiogroup" aria-labelledby="bnBgLabel" id="bnGrid">
        ${tile('none', 'Class color', courseArt({ ...c, background: null, color: bn.color }, 'bn-art'))}
        ${Object.entries(BG_NAME).map(([k, l]) => tile(k, l, courseArt({ ...c, background: { kind: 'preset', preset: k } }, 'bn-art'))).join('')}
        <span id="bnPhotoTile"></span>
        <button type="button" class="bn-tile bn-upload" id="bnUpload">${I.upload}<span class="bn-name">Upload a picture</span></button>
        <input type="file" id="bnFile" accept="image/png,image/jpeg,image/webp" hidden />
      </div>
      <div class="bn-pos" id="bnPosWrap"><div class="bn-pos-in"><div class="bn-pos-pad">
        <label for="bnPos" class="bn-k" style="margin:0;">Picture position</label>
        <div class="bn-pos-row"><span class="tiny muted">Top</span><input type="range" id="bnPos" min="0" max="100" step="1" /><span class="tiny muted">Bottom</span></div>
        <div class="hint">Choose which part of the picture shows. Wide pictures (about 3 to 1) fit best.</div>
      </div></div></div>
      <div class="bn-k" id="bnColorLabel">Color <span class="label-note">also marks the class on the calendar</span></div>
      ${swatchesHtml('bnColor', bn.color, false)}
      <div id="bnErr" class="form-error hidden"></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="bnSave">Save</button>` });
  wireSwatches('bnColor', v => { bn.color = v; bnPaint(); });
  $('bnGrid').addEventListener('click', e => {
    const t = e.target.closest('[data-bg]'); if (!t) return;
    const k = t.dataset.bg;
    bn.bg = k === 'none' ? { kind: 'none' } : k === 'photo' ? bn.photo : { kind: 'preset', preset: k };
    bnPaint();
  });
  // Arrow keys move through the backgrounds, as in any radio group
  $('bnGrid').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) || !e.target.matches('[data-bg]')) return;
    e.preventDefault();
    const all = [...$('bnGrid').querySelectorAll('[data-bg]')], i = all.indexOf(e.target);
    const n = all[(i + (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1) + all.length) % all.length];
    n.click(); n.focus();
  });
  $('bnUpload').onclick = () => $('bnFile').click();
  $('bnFile').onchange = () => { const f = $('bnFile').files[0]; $('bnFile').value = ''; if (f) bnPickFile(f); };
  $('bnPos').addEventListener('input', e => { if (bn.bg.kind === 'upload' || bn.bg.kind === 'file') { bn.bg.pos = Number(e.target.value); bnPaint(true); } });
  $('bnSave').onclick = () => modalBusy(bnSave);
  // A picture already there gets its own tile
  if (bn.bg.kind === 'upload') bn.photo = bn.bg;
  bnPaint();
}
// Redraw the preview and the choices (light: just the picture's position, while dragging)
function bnPaint(light) {
  const b = bn.bg;
  const shown = { ...bn.c, color: bn.color, background: b.kind === 'none' ? null : b.kind === 'preset' ? b : { kind: 'upload', url: b.url, pos: b.pos } };
  if (light) { [$('bnPreview').firstElementChild, $('bnGrid').querySelector('[data-bg="photo"] .course-art')].forEach(art => art?.style.setProperty('--bg-pos', `${b.pos}%`)); return; }
  $('bnPreview').innerHTML = courseArt(shown, 'bn-big') + `<div class="bn-cap"><b>${esc(bn.c.name)}</b><span>${esc(b.kind === 'none' ? 'Class color' : b.kind === 'preset' ? BG_NAME[b.preset] : 'Your picture')}</span></div>`;
  $('bnPhotoTile').outerHTML = bn.photo ? `<button type="button" role="radio" class="bn-tile" data-bg="photo" id="bnPhotoTile" aria-checked="false" aria-label="Your picture">${courseArt({ ...bn.c, background: { kind: 'upload', url: bn.photo.url, pos: bn.photo.pos } }, 'bn-art')}<span class="bn-name">Your picture</span></button>` : '<span id="bnPhotoTile"></span>';
  // The colour tile follows the colour picked
  const none = $('bnGrid').querySelector('[data-bg="none"] .course-art');
  if (none) none.outerHTML = courseArt({ ...bn.c, background: null, color: bn.color }, 'bn-art');
  const key = b.kind === 'none' ? 'none' : b.kind === 'preset' ? b.preset : 'photo';
  $('bnGrid').querySelectorAll('[data-bg]').forEach(t => { const on = t.dataset.bg === key; t.setAttribute('aria-checked', String(on)); t.tabIndex = on ? 0 : -1; });
  const photo = b.kind === 'upload' || b.kind === 'file';
  $('bnPosWrap').classList.toggle('open', photo);
  $('bnPosWrap').querySelector('.bn-pos-in').toggleAttribute('inert', !photo);
  if (photo) $('bnPos').value = b.pos ?? 50;
}
// A picture from the computer: checked and shrunk here (at most 2000 pixels
// wide, as a JPEG), and only uploaded on Save
async function bnPickFile(file) {
  formError('bnErr', '');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return formError('bnErr', 'Use a PNG, JPEG or WebP picture.');
  if (file.size > 30 * 1024 * 1024) return formError('bnErr', 'That picture is too large. Use one under 30 MB.');
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / bmp.width, 1400 / bmp.height);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(bmp.width * scale)); cv.height = Math.max(1, Math.round(bmp.height * scale));
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); // (transparent PNGs on white)
    g.drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close?.();
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.86));
    if (!blob) throw new Error('shrink failed');
    if (bn.photo?.kind === 'file') URL.revokeObjectURL(bn.photo.url);
    bn.photo = { kind: 'file', blob, url: URL.createObjectURL(blob), pos: 50 };
    bn.bg = bn.photo;
    bnPaint();
  } catch { formError('bnErr', 'Visor couldn’t read that picture. Try another one.'); }
}
async function bnSave() {
  const { classId, c, bg } = bn;
  if (JSON.stringify([bn.color, bg]) === bn.was) { closeModal(); return; }
  const before = c.background;
  try {
    if (bn.color !== courseColor(c)) await api(`/api/classes/${classId}`, { method: 'PATCH', body: { color: bn.color } });
    if (bg.kind === 'none' && before) await api(`/api/classes/${classId}/background`, { method: 'DELETE' });
    if (bg.kind === 'preset' && !(before?.kind === 'preset' && before.preset === bg.preset)) await api(`/api/classes/${classId}/background`, { method: 'PUT', body: { preset: bg.preset } });
    if (bg.kind === 'file') {
      const r = await fetch(`/api/classes/${classId}/background`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: bg.blob });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Upload failed (${r.status})`);
      if (bg.pos !== 50) await api(`/api/classes/${classId}/background`, { method: 'PUT', body: { pos: bg.pos } });
    }
    if (bg.kind === 'upload' && before?.kind === 'upload' && bg.pos !== before.pos) await api(`/api/classes/${classId}/background`, { method: 'PUT', body: { pos: bg.pos } });
    if (bn.photo?.kind === 'file') URL.revokeObjectURL(bn.photo.url);
    closeModal(); forgetCourses(); toast('Banner saved');
    VisorRouter.render();
  } catch (e) { formError('bnErr', e.message); }
}
// A row of colour buttons (radio group). withNone adds "no colour" first.
function swatchesHtml(id, current, withNone) {
  const opts = [...(withNone ? [null] : []), ...COURSE_COLORS];
  return `<div class="swatches" role="radiogroup" aria-label="Color" id="${id}">${opts.map(k => `<button type="button" role="radio" class="swatch ${k ? 'cc-' + k : 'none'}" data-v="${k || ''}" aria-checked="${(current || null) === k}" aria-label="${k ? COLOR_NAME[k] : 'No colour'}" title="${k ? COLOR_NAME[k] : 'No colour'}">${I.check}</button>`).join('')}</div>`;
}
function wireSwatches(id, onPick) {
  const box = $(id);
  box.querySelectorAll('.swatch').forEach(b => b.addEventListener('click', () => {
    box.querySelectorAll('.swatch').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    onPick(b.dataset.v || null);
  }));
}

/* ====================== class page ======================
   /class/:id                    Assignments (the top level)
   /class/:id?folder=<id>        a folder
   /class/:id?tab=announcements  Announcements (updates.js)
   /class/:id?tab=people         People: teachers and students (teacher)
   /class/:id?tab=settings       Settings (teacher)
   (The older names ?tab=updates, members and students still work.) */
let cp = null; // { cls, assignments, folders, tab, folder }

VisorRouter.add('/class/:id', async (el, { id }, query) => {
  // Inside, the pages keep their first names: materials, updates, members
  let tab = { assignments: 'materials', announcements: 'updates', people: 'members', students: 'members' }[query.get('tab')] || query.get('tab') || 'materials';
  const folder = tab === 'materials' ? query.get('folder') || null : null;
  // Same class as last time: draw it straight away, then refresh
  const cached = cp?.cls?.id === id;
  if (cached) { cp.tab = tab; cp.folder = folder; renderClassPage(); }
  else el.innerHTML = VisorRouter.skeleton('class');
  const before = cached ? classSnapshot() : null;
  const mine = VisorRouter.seq();
  const r = await api(`/api/classes/${id}`);
  if (mine !== VisorRouter.seq()) return; // left while it loaded
  setClass(r, tab, folder);
  if (!cached || classSnapshot() !== before) renderClassPage();
});

const classSnapshot = () => JSON.stringify([cp.cls, cp.assignments, cp.folders]);
function setClass(r, tab, folder) {
  cp = { cls: r.class, assignments: r.assignments || [], folders: r.folders || [], tab, folder };
  if (!cp.cls.isTeacher && !['materials', 'updates'].includes(cp.tab)) {
    cp.tab = 'materials';
    if (location.pathname === `/class/${cp.cls.id}`) history.replaceState(null, '', `/class/${cp.cls.id}`);
  }
}
async function loadClass(id, tab, folder) { setClass(await api(`/api/classes/${id}`), tab, folder); }
// After a change on the page: reload the class and draw it again, in the
// same place (unless the person has moved on in the meantime)
async function refreshClass() {
  if (!cp) return;
  const id = cp.cls.id, mine = VisorRouter.seq();
  let r;
  try { r = await api(`/api/classes/${id}`); } catch (e) { toast(e.message, 'err'); return; }
  if (mine !== VisorRouter.seq() || cp?.cls?.id !== id) return;
  setClass(r, cp.tab, cp.folder);
  if (location.pathname === `/class/${id}`) renderClassPage();
}

function renderClassPage() {
  const c = cp.cls;
  VisorRouter.title(c.name);
  if (cp.folder && !cp.folders.some(f => f.id === cp.folder)) {
    // The folder is gone (deleted, or not visible): back to the top
    cp.folder = null;
    history.replaceState(null, '', `/class/${c.id}`);
  }
  const tab = cp.tab;
  let main = '', right = '';
  if (tab === 'members' && c.isTeacher) main = membersHtml();
  else if (tab === 'settings' && c.isTeacher) { main = classSettingsHtml(); setTimeout(() => fillTermSelect('csTerm', c.term?.id, c.id), 0); }
  else if (tab === 'updates') { main = `${courseHead(c, 'Announcements')}<div id="classUpdates"></div>`; right = classRightHtml(); }
  else { main = materialsHtml(); right = classRightHtml(); }
  $('routeView').innerHTML = courseFrame(c, { active: tab === 'updates' || tab === 'members' || tab === 'settings' ? tab : 'materials', main, right });
  if (tab === 'updates' && window.renderClassUpdates) renderClassUpdates($('classUpdates'), c);
  if (tab === 'materials' && c.isTeacher) wireMaterialsDnD();
}

// The heading at the top of a course page: the course (or a folder in it)
function courseHead(c, title, { trail = [], actions = '', sub = '' } = {}) {
  return `<header class="course-head"><div style="min-width:0;flex:1;">
      ${trail.length ? crumbs([...trail, [title]]) : ''}
      <h1>${esc(title)}</h1>${sub ? `<div class="course-sub">${sub}</div>` : ''}</div>
    ${actions ? `<div class="head-actions">${actions}</div>` : ''}</header>`;
}

/* ---- the right-hand column on a course page ---- */
function classRightHtml() {
  const c = cp.cls, list = cp.assignments;
  const now = Date.now(), soon = now + 21 * 864e5;
  const events = [];
  for (const a of list) {
    if (!a.publishedAt && !c.isTeacher) continue;
    const base = { assignmentId: a.id, title: a.title, type: a.type, color: courseColor(c), published: !!a.publishedAt, status: a.status || null };
    if (a.dueAt) events.push({ ...base, kind: 'due', at: a.dueAt });
    if (a.discussionDate) events.push({ ...base, kind: 'discussion', at: a.discussionDate });
  }
  const upcoming = events.filter(e => Date.parse(e.at) >= now && Date.parse(e.at) < soon && (c.isTeacher || !isDone(e.status))).sort((a, b) => (a.at < b.at ? -1 : 1));
  const upBox = `<section class="side-box"><div class="side-box-h"><span>Upcoming</span>${c.archived ? '' : `<a href="/calendar?class=${c.id}" data-link>Calendar</a>`}</div>
    ${upcoming.length ? `<div class="side-box-b">${upcoming.slice(0, 6).map(ev => upRowHtml(ev)).join('')}</div>` : '<div class="side-empty">Nothing due in the next three weeks.</div>'}</section>`;
  if (!c.isTeacher) {
    const overdue = list.filter(a => a.type === 'writing' && isOverdue(a.dueAt, a.status || 'not-started'));
    return `${overdue.length ? `<section class="side-box"><div class="side-box-h red"><span>Overdue</span><span class="side-n">${overdue.length}</span></div><div class="side-box-b">
      ${overdue.map(a => `<a class="ev-row" href="/a/${a.id}" data-link><span class="ev-main"><span class="ev-title">${esc(a.title)}</span><span class="ev-meta red">${esc(vcDue(a.dueAt))}</span></span></a>`).join('')}</div></section>` : ''}${upBox}`;
  }
  const live = list.filter(a => a.stats?.live);
  const review = list.filter(a => a.stats?.submitted);
  return `${live.length ? `<section class="side-box"><div class="side-box-h live"><span><i class="live-dot"></i> Live now</span></div><div class="side-box-b">
      ${live.map(a => `<a class="ev-row" href="/a/${a.id}?tab=live" data-link><span class="ev-main"><span class="ev-title">${esc(a.title)}</span><span class="ev-meta">${a.stats.live} of ${c.studentCount} writing</span></span></a>`).join('')}</div></section>` : ''}
    <section class="side-box"><div class="side-box-h"><span>To review</span></div>
      ${review.length ? `<div class="side-box-b">${review.map(a => `<a class="side-stat" href="/a/${a.id}?tab=submissions" data-link><span>${esc(a.title)}</span><b>${a.stats.submitted}</b></a>`).join('')}</div>` : '<div class="side-empty">Nothing waiting for you.</div>'}</section>
    ${upBox}`;
}

/* ====================== materials ====================== */
// Where an item sits in its level: the teacher's order, else newest first
// (the same rule as lib/materials.js)
const matPos = x => (Number.isFinite(x.position) ? x.position : -Date.parse(x.createdAt) / 1000);
function levelItems(folderId) {
  const fid = folderId || null;
  const items = [
    ...cp.folders.filter(f => (f.parentId || null) === fid).map(f => ({ kind: 'folder', id: f.id, x: f })),
    ...cp.assignments.filter(a => (a.folderId || null) === fid).map(a => ({ kind: 'assignment', id: a.id, x: a }))
  ];
  return items.sort((p, q) => matPos(p.x) - matPos(q.x) || (p.x.createdAt < q.x.createdAt ? 1 : p.x.createdAt > q.x.createdAt ? -1 : 0) || (p.id < q.id ? -1 : 1));
}
const folderById = id => cp.folders.find(f => f.id === id) || null;
// The folders from the top down to this one
function folderTrail(id) {
  const out = [];
  for (let f = folderById(id), guard = 0; f && guard < 10; f = folderById(f.parentId), guard++) out.unshift(f);
  return out;
}
const folderDepth = id => folderTrail(id).length; // top level = 0
function folderHeight(id) { // 1 for a folder with no folders inside
  const kids = cp.folders.filter(f => f.parentId === id);
  return 1 + (kids.length ? Math.max(...kids.map(k => folderHeight(k.id))) : 0);
}
const inSubtree = (id, rootId) => folderTrail(id).some(f => f.id === rootId);

function materialsHtml() {
  const c = cp.cls, fid = cp.folder;
  const folder = fid ? folderById(fid) : null;
  const trail = folder ? folderTrail(fid) : [];
  const items = levelItems(fid);
  const addMenu = c.isTeacher ? ddHtml({ id: 'addMat', btnClass: 'btn btn-primary btn-sm', btn: `${I.plusSm}New ${PI.down}`, right: true, items: [
    { header: folder ? `New in ${folder.name}` : 'New in this class' },
    { label: 'Writing assignment', icon: I.edit, onclick: `openAssignmentForm('${c.id}','writing',null,{folderId:${fid ? `'${fid}'` : 'null'}})` },
    { label: 'Group project', icon: I.users, onclick: `openAssignmentForm('${c.id}','group',null,{folderId:${fid ? `'${fid}'` : 'null'}})` },
    { label: 'Discussion', icon: I.chat, onclick: `openAssignmentForm('${c.id}','discussion',null,{folderId:${fid ? `'${fid}'` : 'null'}})` },
    'sep',
    { label: 'Folder', icon: PI.folderPlus, onclick: 'openFolderForm()', disabled: folderDepth(fid) >= 3, note: folderDepth(fid) >= 3 ? '3 deep at most' : '' }
  ] }) : '';
  const head = folder
    ? `<header class="course-head"><div style="min-width:0;flex:1;">${crumbsDrop([['Assignments', `/class/${c.id}`, ''], ...trail.slice(0, -1).map(f => [f.name, `/class/${c.id}?folder=${f.id}`, f.id]), [folder.name]])}
        <h1><span class="mat-ic t-folder ${folder.color ? 'fc-' + folder.color : ''}" style="width:auto;height:auto;vertical-align:-5px;margin-right:6px;" aria-hidden="true">${PI.folder}</span>${esc(folder.name)}</h1></div>
        <div class="head-actions">${c.isTeacher ? folderMenuHtml(folder, 'Head') : ''}${addMenu}</div></header>`
    : `<header class="course-head"><div style="min-width:0;flex:1;"><h1>Assignments</h1><div class="course-sub">${vcPlural(cp.assignments.filter(a => c.isTeacher || a.publishedAt).length, 'assignment')}${c.isTeacher && cp.assignments.some(a => !a.publishedAt) ? ` (${cp.assignments.filter(a => !a.publishedAt).length} unpublished)` : ''}</div>${c.isTeacher ? statusLegend() : ''}</div>
        ${addMenu ? `<div class="head-actions">${addMenu}</div>` : ''}</header>`;
  const desc = folder?.description ? `<div class="folder-desc">${esc(folder.description).replace(/\n/g, '<br>')}</div>` : '';
  const archived = c.archived ? `<div class="callout amber" style="margin-bottom:12px;">This class is archived. ${c.isTeacher ? 'Restore it in Settings to post announcements again.' : ''}</div>` : '';
  if (!items.length) {
    const msg = folder ? (c.isTeacher ? 'This folder is empty. Use New, or drag things onto it in the folder above.' : 'Nothing here yet.')
      : (c.isTeacher ? 'Use New for a writing assignment (an in-class essay or homework), a group project, a discussion, or a folder to keep units together.' : 'Your teacher hasn’t published anything here yet.');
    return `${head}${archived}${desc}<div class="mat-list"><div class="mat-empty"><b>${folder ? 'Empty folder' : 'No assignments yet'}</b>${msg}</div></div>`;
  }
  return `${head}${archived}${desc}<div class="mat-list" id="matList" role="list">${items.map(it => (it.kind === 'folder' ? folderRowHtml(it.x) : assignmentRowHtml(it.x))).join('')}</div>
    ${c.isTeacher && items.length > 1 ? '<div class="tiny muted mat-hint" style="margin-top:8px;">Drag the rows to reorder them, or drop one onto a folder (or onto a folder name above) to move it.</div>' : ''}`;
}
// Breadcrumbs whose folders accept dropped rows: [label, href, folderId ('' = top)]
function crumbsDrop(list) {
  return `<nav class="crumbs" aria-label="Breadcrumb">${list.map(([label, href, fid], i) => (href && i < list.length - 1 ? `<a href="${href}" data-link class="crumb-drop" data-drop-folder="${fid}">${esc(label)}</a>` : `<span aria-current="page">${esc(label)}</span>`)).join('<span class="sep" aria-hidden="true">/</span>')}</nav>`;
}

function folderRowHtml(f) {
  const c = cp.cls;
  const n = levelItems(f.id).length;
  return `<div class="mat-row mat-folder" role="listitem" data-kind="folder" data-id="${f.id}" ${c.isTeacher ? 'draggable="true"' : ''}>
    ${c.isTeacher ? `<span class="mat-grip" aria-hidden="true">${PI.grip}</span>` : ''}
    <span class="mat-ic t-folder ${f.color ? 'fc-' + f.color : ''}" aria-hidden="true">${PI.folder}</span>
    <div class="mat-body"><a class="mat-title" href="/class/${c.id}?folder=${f.id}" data-link draggable="false">${esc(f.name)}</a>
      <div class="mat-meta"><span>Folder · ${vcPlural(n, 'item')}</span>${f.description ? `<span>${esc(f.description.split('\n')[0].slice(0, 120))}</span>` : ''}</div></div>
    ${c.isTeacher ? `<div class="mat-side">${folderMenuHtml(f, 'Row')}</div>` : ''}
  </div>`;
}
function folderMenuHtml(f, where) {
  const items = levelItems(f.parentId), i = items.findIndex(x => x.id === f.id);
  return ddHtml({ id: `fm${where}-${f.id}`, btnClass: 'btn-icon', btn: I.gear, label: `Folder options: ${f.name}`, right: true, items: [
    { label: 'Edit folder', icon: I.edit, onclick: `openFolderForm('${f.id}')` },
    { label: 'Move to…', icon: PI.move, onclick: `openMoveModal('folder','${f.id}')` },
    where === 'Row' ? { label: 'Move up', icon: PI.up, onclick: `moveStep('folder','${f.id}',-1)`, disabled: i <= 0 } : null,
    where === 'Row' ? { label: 'Move down', icon: PI.down, onclick: `moveStep('folder','${f.id}',1)`, disabled: i >= items.length - 1 } : null,
    'sep',
    { label: 'Delete folder', icon: I.trash, onclick: `deleteFolder('${f.id}')`, danger: true }
  ] });
}

// What kind of session it is, at a glance
function matChips(a) {
  const chips = [];
  if (a.mode) chips.push([a.mode === 'locked' ? 'Locked' : 'Open', a.mode === 'locked' ? 'locked' : 'open']);
  if (a.timeLimitMin) chips.push([`${a.timeLimitMin} min`, '']);
  if (a.minWords || a.maxWords) chips.push([`${a.minWords || 0}–${a.maxWords || '∞'} words`, '']);
  if (a.groups) chips.push([vcPlural(a.groups, 'group'), '']);
  return chips.map(([t, k]) => `<em class="mchip ${k}">${esc(t)}</em>`).join('');
}
function assignmentRowHtml(a) {
  const c = cp.cls;
  const when = a.type === 'discussion' && a.discussionDate ? `Meets ${vcDateTime(a.discussionDate)}` : vcDue(a.dueAt);
  const status = !c.isTeacher && a.type === 'writing' ? a.status || 'not-started' : null;
  const overdue = status && isOverdue(a.dueAt, status);
  const dueOn = a.type === 'discussion' ? a.discussionDate : a.dueAt;
  let side = '';
  if (c.isTeacher) {
    const s = a.stats;
    const line = [s?.live ? `<span class="mat-stat live-dot-text"><i class="live-dot"></i>${s.live} writing</span>` : '', s?.submitted ? `<span class="mat-stat"><b>${s.submitted}</b> to review</span>` : ''].join('');
    const bar = s && a.publishedAt && c.studentCount ? `<span class="mat-progress">${stackBar(classParts(s.returned, s.submitted, s.inProgress), c.studentCount)}${s.submitted + s.returned}/${c.studentCount}</span>` : '';
    side = `${a.publishedAt ? '' : '<span class="pill pill-gray">Not published</span>'}${bar ? `<span class="mat-nums">${line ? `<span class="mat-nums-t">${line}</span>` : ''}${bar}</span>` : ''}`;
  } else if (status) side = `${overdue ? '<span class="pill pill-red">Overdue</span>' : ''}${statusPillDoc(status)}`;
  return `<div class="mat-row ${a.publishedAt ? '' : 'is-draft'}" role="listitem" data-kind="assignment" data-id="${a.id}" ${c.isTeacher ? 'draggable="true"' : ''}>
    ${c.isTeacher ? `<span class="mat-grip" aria-hidden="true">${PI.grip}</span>` : ''}
    ${typeIcon(a.type)}
    <div class="mat-body"><a class="mat-title" href="/a/${a.id}" data-link draggable="false">${esc(a.title)}</a>
      <div class="mat-meta"><span>${esc(TYPE_LABEL[a.type] || '')}</span><span class="${overdue ? 'overdue' : ''}">${esc(when)}</span>${dueOn ? `<span class="rel ${relTone(dueOn)}">${esc(vcRelative(dueOn))}</span>` : ''}${matChips(a)}</div></div>
    ${side || c.isTeacher ? `<div class="mat-side">${side}${c.isTeacher ? assignmentMenuHtml(a) : ''}</div>` : ''}
  </div>`;
}
function assignmentMenuHtml(a) {
  const items = levelItems(a.folderId), i = items.findIndex(x => x.id === a.id);
  return ddHtml({ id: `am-${a.id}`, btnClass: 'btn-icon', btn: I.gear, label: `Options: ${a.title}`, right: true, items: [
    { label: 'Edit', icon: I.edit, onclick: `editAssignmentById('${a.id}')` },
    { label: a.publishedAt ? 'Unpublish' : 'Publish', icon: a.publishedAt ? PI.eyeOff : I.eye, onclick: `publishFromList('${a.id}', ${!a.publishedAt})` },
    { label: 'Move to…', icon: PI.move, onclick: `openMoveModal('assignment','${a.id}')` },
    { label: 'Move up', icon: PI.up, onclick: `moveStep('assignment','${a.id}',-1)`, disabled: i <= 0 },
    { label: 'Move down', icon: PI.down, onclick: `moveStep('assignment','${a.id}',1)`, disabled: i >= items.length - 1 },
    { label: 'Duplicate…', icon: I.copy, onclick: `openDuplicate('${a.id}')` },
    'sep',
    { label: 'Delete', icon: I.trash, onclick: `deleteAssignmentById('${a.id}')`, danger: true }
  ] });
}

/* ---- actions on the list ---- */
async function editAssignmentById(id) {
  try { const d = await api(`/api/assignments/${id}`); openAssignmentForm(d.class.id, d.assignment.type, d.assignment); }
  catch (e) { toast(e.message, 'err'); }
}
async function publishFromList(id, published) {
  try { await api(`/api/assignments/${id}/publish`, { method: 'POST', body: { published } }); toast(published ? 'Published. Students can see it now.' : 'Unpublished: students can’t see it now'); refreshClass(); }
  catch (e) { toast(e.message, 'err'); }
}
async function deleteAssignmentById(id) {
  const a = cp.assignments.find(x => x.id === id);
  if (!a) return;
  if (!await confirmModal('Delete this assignment?', `"${a.title}" and all student work, sessions and research${a.type === 'group' ? ', group projects' : ''}${a.type === 'discussion' ? ', recordings' : ''} in it will be deleted. This cannot be undone.`, { okLabel: 'Delete', danger: true })) return;
  try { await api(`/api/assignments/${id}`, { method: 'DELETE' }); toast('Assignment deleted'); refreshClass(); }
  catch (e) { toast(e.message, 'err'); }
}

// Move up/down one place in its level
function moveStep(kind, id, dir) {
  const parent = kind === 'folder' ? folderById(id)?.parentId : cp.assignments.find(a => a.id === id)?.folderId;
  const items = levelItems(parent);
  const i = items.findIndex(x => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  saveOrder(parent || null, items);
}
// Save a level's order: shown at once, then sent; reloaded if it fails
async function saveOrder(folderId, items) {
  items.forEach((it, k) => { it.x.position = k; });
  renderClassPage();
  try { await api(`/api/classes/${cp.cls.id}/materials/order`, { method: 'PUT', body: { folderId, items: items.map(it => ({ kind: it.kind, id: it.id })) } }); }
  catch (e) { toast(e.message, 'err'); }
  refreshClass();
}
// Into a folder (null: the top of the class)
async function moveItem(kind, id, folderId) {
  try {
    if (kind === 'assignment') await api(`/api/assignments/${id}`, { method: 'PATCH', body: { folderId } });
    else await api(`/api/folders/${id}`, { method: 'PATCH', body: { parentId: folderId } });
    toast(`Moved to ${folderId ? folderById(folderId)?.name || 'the folder' : 'the top of the class'}`);
  } catch (e) { toast(e.message, 'err'); }
  if (ap && location.pathname === `/a/${ap.data.assignment.id}`) reloadAssignment().catch(() => {});
  refreshClass();
}

// Move to…: pick a folder (or the top of the class)
function openMoveModal(kind, id) {
  const item = kind === 'folder' ? folderById(id) : cp.assignments.find(a => a.id === id);
  if (!item) return;
  const current = (kind === 'folder' ? item.parentId : item.folderId) || '';
  const height = kind === 'folder' ? folderHeight(id) : 0;
  // A folder can't go inside itself, and nothing may end up more than 3 deep
  const allowed = f => kind !== 'folder' || (!f || (f.id !== id && !inSubtree(f.id, id) && folderDepth(f.id) + height <= 3));
  const rows = [];
  const walk = (parentId, depth) => levelItems(parentId).filter(x => x.kind === 'folder').forEach(({ x: f }) => {
    const ok = allowed(f);
    rows.push(`<label class="${ok ? '' : 'dim'}" style="padding-left:${8 + depth * 22}px;"><input type="radio" name="mvTo" value="${f.id}" ${f.id === current ? 'checked' : ''} ${ok ? '' : 'disabled'} /><span class="${f.color ? 'fc-' + f.color : ''}" style="display:inline-flex;">${PI.folder}</span>${esc(f.name)}</label>`);
    walk(f.id, depth + 1);
  });
  walk(null, 0);
  openModal({ title: `Move “${esc(kind === 'folder' ? item.name : item.title)}”`, sub: 'It goes to the top of the folder you pick.',
    body: `<div class="folder-tree"><label><input type="radio" name="mvTo" value="" ${current === '' ? 'checked' : ''} /><span style="display:inline-flex;">${PI.list}</span>${esc(cp.cls.name)} (top level)</label>${rows.join('')}</div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="mvGo">Move</button>` });
  $('mvGo').onclick = () => {
    const to = document.querySelector('input[name=mvTo]:checked')?.value ?? '';
    closeModal();
    if (to === current) return;
    moveItem(kind, id, to || null);
  };
}

/* ---- folders ---- */
function openFolderForm(id = null) {
  const f = id ? folderById(id) : null;
  let color = f?.color || null;
  openModal({ title: f ? 'Edit folder' : 'New folder', sub: f ? '' : cp.folder ? `Inside ${esc(folderById(cp.folder)?.name || 'this folder')}.` : 'Folders keep a unit’s assignments together. Students see a folder once something in it is published.',
    body: `<div class="field"><label for="fName">Name</label><input id="fName" class="input" maxlength="120" value="${esc(f?.name || '')}" placeholder="e.g. Unit 1: The Great Gatsby" /></div>
      <div class="field"><label>Color</label>${swatchesHtml('fColor', color, true)}</div>
      <div class="field"><label for="fDesc">Description <span class="label-note">optional</span></label><textarea id="fDesc" class="input" maxlength="1000" style="min-height:80px;" placeholder="Shown at the top of the folder.">${esc(f?.description || '')}</textarea></div>
      <div id="fErr" class="form-error hidden"></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="fSave">${f ? 'Save' : 'Create folder'}</button>` });
  wireSwatches('fColor', v => { color = v; });
  setTimeout(() => $('fName')?.focus(), 50);
  const save = () => modalBusy(async () => {
    const body = { name: $('fName').value, color, description: $('fDesc').value };
    try {
      if (f) await api(`/api/folders/${f.id}`, { method: 'PATCH', body });
      else await api(`/api/classes/${cp.cls.id}/folders`, { method: 'POST', body: { ...body, parentId: cp.folder || null } });
      closeModal(); toast(f ? 'Folder saved' : 'Folder created'); refreshClass();
    } catch (e) { formError('fErr', e.message); }
  });
  $('fSave').onclick = save;
  $('fName').addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
}
async function deleteFolder(id) {
  const f = folderById(id);
  if (!f) return;
  const n = levelItems(id).length;
  const parent = f.parentId ? folderById(f.parentId)?.name : 'the top of the class';
  if (!await confirmModal(`Delete the folder “${f.name}”?`, n ? `${n === 1 ? 'The item in it moves' : `The ${n} items in it move`} up to ${parent}. No assignments or student work are deleted.` : 'It’s empty. Nothing else is deleted.', { okLabel: 'Delete folder', danger: true })) return;
  try {
    await api(`/api/folders/${id}`, { method: 'DELETE' });
    toast('Folder deleted');
    if (cp.folder === id || inSubtree(cp.folder, id)) { cp.folder = f.parentId || null; history.replaceState(null, '', `/class/${cp.cls.id}${cp.folder ? '?folder=' + cp.folder : ''}`); }
    refreshClass();
  } catch (e) { toast(e.message, 'err'); }
}

/* ---- drag and drop: reorder a level, or drop onto a folder ---- */
let matDrag = null; // { kind, id }
function wireMaterialsDnD() {
  const list = $('matList');
  if (!list) return;
  const clear = () => document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach(x => x.classList.remove('drop-before', 'drop-after', 'drop-into'));
  const zone = (row, e) => {
    const r = row.getBoundingClientRect(), y = e.clientY - r.top;
    if (row.dataset.kind === 'folder' && row.dataset.id !== matDrag.id && y > r.height * 0.25 && y < r.height * 0.75) return 'into';
    return y < r.height / 2 ? 'before' : 'after';
  };
  list.querySelectorAll('.mat-row[draggable="true"]').forEach(row => {
    row.addEventListener('dragstart', e => {
      if (e.target.closest('.dd')) { e.preventDefault(); return; }
      matDrag = { kind: row.dataset.kind, id: row.dataset.id };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', `${matDrag.kind}:${matDrag.id}`);
      requestAnimationFrame(() => row.classList.add('dragging'));
    });
    row.addEventListener('dragend', () => { row.classList.remove('dragging'); clear(); matDrag = null; });
    row.addEventListener('dragover', e => {
      if (!matDrag || row.dataset.id === matDrag.id) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const z = zone(row, e);
      clear(); row.classList.add(`drop-${z}`);
    });
    row.addEventListener('dragleave', e => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop-before', 'drop-after', 'drop-into'); });
    row.addEventListener('drop', e => {
      if (!matDrag || row.dataset.id === matDrag.id) return;
      e.preventDefault();
      const z = zone(row, e), drag = matDrag;
      clear(); matDrag = null;
      if (z === 'into') return moveItem(drag.kind, drag.id, row.dataset.id);
      const items = levelItems(cp.folder);
      const from = items.findIndex(x => x.id === drag.id);
      if (from < 0) return;
      const [moved] = items.splice(from, 1);
      let to = items.findIndex(x => x.id === row.dataset.id);
      if (z === 'after') to++;
      items.splice(to, 0, moved);
      saveOrder(cp.folder || null, items);
    });
  });
  // The breadcrumbs: drop a row onto a folder above this one (or the class)
  document.querySelectorAll('.course-head [data-drop-folder]').forEach(a => {
    a.addEventListener('dragover', e => { if (!matDrag) return; e.preventDefault(); clear(); a.classList.add('drop-into'); });
    a.addEventListener('dragleave', () => a.classList.remove('drop-into'));
    a.addEventListener('drop', e => {
      if (!matDrag) return;
      e.preventDefault();
      const drag = matDrag; clear(); matDrag = null;
      moveItem(drag.kind, drag.id, a.dataset.dropFolder || null);
    });
  });
}

/* ====================== people (teacher) ======================
   The class's teachers (the owner, who made it, then co-teachers and assistant
   teachers), its advisors, its students with their accommodations, then
   pending invites. Only the class's staff get the advisors. */
const STAFF_ROLES = {
  teacher: { label: 'Co-teacher', phrase: 'a co-teacher', hint: 'Listed as a teacher. Can do everything you can, except delete the class.' },
  assistant: { label: 'Assistant teacher', phrase: 'an assistant teacher', hint: 'Listed as a teacher. Can do everything except delete the class or add and remove teachers and advisors.' },
  advisor: { label: 'Advisor', phrase: 'an advisor', hint: 'Can do everything a co-teacher can, but isn’t listed as a teacher, so students don’t see them on the class.' }
};
const staffRoleOptions = () => Object.entries(STAFF_ROLES).map(([k, r]) => `<option value="${k}">${r.label}</option>`).join('');
const writingDue = c => (c.studentCount ? Math.round((c.expected || 0) / c.studentCount) : 0);
function membersHtml() {
  const c = cp.cls;
  const acc = c.accommodations || {};
  const gcOk = !!CFG.classroomImport;
  const teachers = teachersOf(c), advisors = c.advisors || [];
  const school = me?.org;
  const actions = ddHtml({ id: 'addMem', btnClass: 'btn btn-primary btn-sm', btn: `${I.plusSm}Add people ${PI.down}`, right: true, items: [
    school ? { label: `From ${school.name}…`, icon: I.school, onclick: `openAddFromSchool('${c.id}')` }
      : { label: 'From your school…', icon: I.school, disabled: true, note: 'choose your school in Profile settings' },
    { label: 'Add students by email…', icon: I.users, onclick: 'openAddMembers()' },
    ...(c.canManageStaff ? [{ label: 'Add a teacher or advisor…', icon: I.school, onclick: 'openAddTeacher()' }] : []),
    { label: 'Import students from Google Classroom', icon: I.school, onclick: 'importFromClassroom()', disabled: !gcOk, note: gcOk ? '' : 'not set up' },
    'sep',
    { label: 'Copy the class code', icon: I.copy, onclick: `copyText('${esc(c.joinCode)}','Class code copied')` },
    { label: 'New class code', icon: I.refresh, onclick: 'rotateCode()' },
    { label: c.joinOpen ? 'Close joining with the code' : 'Open joining with the code', icon: I.hash, onclick: `setJoinOpen(${!c.joinOpen})` }
  ] });
  const staffTable = (list, pill) => `<div class="card roster-card"><table class="roster staff-table">
      <thead><tr><th>Name</th><th>Role</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${list.map(t => {
        const self = t.id === me.id;
        const items = t.owner ? [] : self ? [{ label: 'Leave this class', icon: I.x, onclick: 'leaveClass()', danger: true }] : c.canManageStaff ? [{ label: 'Remove from class', icon: I.x, onclick: `removeTeacher('${t.id}')`, danger: true }] : [];
        return `<tr>
        <td><div class="roster-name">${avatarHtml(t, 'avatar-sm')}<span><b>${esc(t.name)}${self ? ' (you)' : ''}</b>${t.title ? `<div class="tiny muted">${esc(t.title)}</div>` : ''}${t.email ? `<div class="tiny muted">${esc(t.email)}</div>` : ''}</span></div></td>
        <td>${pill(t)}</td>
        <td class="row-actions">${items.length ? ddHtml({ id: `tm-${t.id}`, btnClass: 'btn-icon', btn: I.gear, label: `Options: ${t.name}`, right: true, items }) : ''}</td>
      </tr>`; }).join('')}</tbody></table></div>`;
  const teacherRows = staffTable(teachers, t => (t.owner ? '<span class="pill pill-blue">Owner</span>' : `<span class="pill pill-gray">${t.assistant ? 'Assistant teacher' : 'Co-teacher'}</span>`));
  const advisorRows = advisors.length ? `<h2 class="section-title people-h">Advisors <span class="muted">${advisors.length}</span></h2>
    ${staffTable(advisors, () => '<span class="pill pill-gray">Advisor</span>')}
    <div class="tiny muted" style="margin-top:6px;">Advisors can do everything a teacher can, but they aren’t listed as teachers, so students don’t see them on the class. Anything an advisor posts shows their name.</div>` : '';
  const roster = c.students.length ? `<div class="card roster-card"><table class="roster">
      <thead><tr><th>Name</th><th>Handed in</th><th>Words</th><th>Last active</th><th>Extra time</th><th>Accommodation note</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${c.students.map(s => { const st = c.rosterStats?.[s.id] || {}, due = writingDue(c); return `<tr>
        <td><div class="roster-name">${avatarHtml(s, 'avatar-sm')}<span><b>${esc(s.name)}</b><div class="tiny muted">${esc(s.email)}</div></span></div></td>
        <td class="roster-num"><b>${st.handedIn || 0}</b> of ${due}${stackBar([[st.handedIn || 0, 'done', 'handed in'], [st.inProgress || 0, 'going', 'in progress']], due)}</td>
        <td class="roster-num">${(st.words || 0).toLocaleString()}</td>
        <td class="roster-num">${st.lastActive ? esc(timeAgo(st.lastActive)) : '–'}</td>
        <td><select class="input input-sm" aria-label="Extra time for ${esc(s.name)}" onchange="saveAccommodation('${s.id}')" id="accM-${s.id}">${[1, 1.25, 1.5, 2, 2.5, 3].map(m => `<option value="${m}" ${(acc[s.id]?.timeMultiplier || 1) === m ? 'selected' : ''}>${m === 1 ? 'None' : m + '×'}</option>`).join('')}</select></td>
        <td><input class="input input-sm" id="accN-${s.id}" aria-label="Accommodation note for ${esc(s.name)}" value="${esc(acc[s.id]?.note || '')}" placeholder="e.g. IEP, 504 plan" maxlength="300" onchange="saveAccommodation('${s.id}')" /></td>
        <td class="row-actions">${ddHtml({ id: `mm-${s.id}`, btnClass: 'btn-icon', btn: I.gear, label: `Options: ${s.name}`, right: true, items: [
          { label: 'Remove from class', icon: I.x, onclick: `removeClassStudent('${s.id}')` },
          { label: 'Delete their work in this class', icon: I.trash, onclick: `deleteStudentData('${s.id}')`, danger: true }] })}</td>
      </tr>`; }).join('')}</tbody></table></div>`
    : `<div class="mat-list"><div class="mat-empty"><b>No students yet</b>${c.archived ? 'This class is archived. Restore it in Settings to add students.' : school ? `Add them from ${esc(school.name)} with <button type="button" class="linklike" onclick="openAddFromSchool('${c.id}')">Add people</button>, or give anyone else the class code <b class="mono" style="display:inline;">${esc(c.joinCode)}</b>.` : `Give students the class code <b class="mono" style="display:inline;">${esc(c.joinCode)}</b>, or use Add people to add them by email.`}</div></div>`;
  const invites = (c.pendingInvites || []).length ? `<h2 class="section-title people-h">Invited, not signed up yet</h2>
    <div class="card list-card">${c.pendingInvites.map(i => `<div class="list-row"><span class="grow mono small">${esc(i.email)}</span><span class="tiny muted">invited ${esc(timeAgo(i.invitedAt))}</span><button class="btn-icon" aria-label="Cancel invite for ${esc(i.email)}" data-email="${esc(i.email)}" onclick="removeInvite(this.dataset.email)">${I.x}</button></div>`).join('')}</div>
    <div class="tiny muted" style="margin-top:6px;">They join this class automatically when they create their Visor account with that email.</div>` : '';
  const codeLine = `class code <b class="mono">${esc(c.joinCode)}</b> · ${c.archived ? 'the class is archived, so the code doesn’t work' : c.joinOpen ? 'joining with the code is open' : 'joining with the code is closed (students you add still join)'}`;
  if (c.fromLms) setTimeout(() => classLmsLoad(c.id), 0);
  return `${courseHead(c, 'People', { actions, sub: school ? `Add people from ${esc(school.name)}. For anyone else: ${codeLine}` : codeLine.replace(/^c/, 'C') })}
    ${c.fromLms ? '<div id="classLms" class="callout class-lms"></div>' : ''}
    <h2 class="section-title people-h" style="margin-top:0;">Teachers <span class="muted">${teachers.length}</span></h2>
    ${teacherRows}
    <div class="tiny muted" style="margin-top:6px;">Everyone here can do all of the class’s teaching work. Only the owner can delete the class, and assistant teachers can’t add or remove teachers or advisors.</div>
    ${advisorRows}
    <h2 class="section-title people-h">Students <span class="muted">${c.students.length}</span></h2>
    ${roster}${invites}`;
}
function openAddMembers() {
  openModal({ title: 'Add students by email', sub: 'Students with a Visor account join now. Anyone else joins when they sign up with that address.',
    body: `<textarea id="addEmails" class="input" style="min-height:120px;" placeholder="One or more addresses, separated by commas or new lines" aria-label="Student email addresses"></textarea>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="addClassStudents()">Add students</button>` });
  setTimeout(() => $('addEmails')?.focus(), 50);
}
function openAddTeacher() {
  openModal({ title: 'Add a teacher or advisor', sub: `They can work on everything in ${esc(cp.cls.name)}: assignments, announcements, people, live sessions and review. Only the owner can delete the class.`,
    body: `<div class="field"><label for="atEmail">Their Visor teacher account’s email</label><input id="atEmail" class="input" type="email" autocomplete="off" placeholder="colleague@school.org" /></div>
      <div class="field"><label for="atRole">Role</label><select id="atRole" class="input">${staffRoleOptions()}</select><div id="atRoleHint" class="hint">${STAFF_ROLES.teacher.hint}</div></div>
      <div id="atErr" class="form-error hidden"></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="atGo">Add to class</button>` });
  $('atRole').addEventListener('change', e => { $('atRoleHint').textContent = STAFF_ROLES[e.target.value].hint; });
  const go = () => modalBusy(async () => {
    const role = $('atRole').value;
    try { const r = await api(`/api/classes/${cp.cls.id}/teachers`, { method: 'POST', body: { email: $('atEmail').value, role } }); cp.cls = { ...cp.cls, ...r.class }; closeModal(); forgetCourses(); renderClassPage(); toast(`${STAFF_ROLES[role].label} added`); }
    catch (e) { formError('atErr', e.message); }
  });
  $('atGo').onclick = go;
  $('atEmail').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  setTimeout(() => $('atEmail')?.focus(), 50);
}
/* ---- Add people from your school ----
   Everyone at the teacher's school (as each person chose it), students and
   teachers on two tabs, with a search. Picks are kept across tabs and
   searches; students join the class, teachers join in the role picked, and
   an assistant teacher only gets the students. */
let sp = null; // { classId, role, q, picked: Map(id -> role), seq }
function openAddFromSchool(classId) {
  if (!me?.org) return toast('Choose your school in Profile settings first.', 'err');
  const cls = cp?.cls?.id === classId ? cp.cls : ap?.data?.class?.id === classId ? ap.data.class : null;
  const canStaff = cls?.canManageStaff !== false;
  sp = { classId, role: 'student', q: '', picked: new Map(), seq: 0, timer: 0 };
  const tab = (k, label) => `<button type="button" role="tab" data-role="${k}" aria-selected="${k === 'student'}" tabindex="${k === 'student' ? 0 : -1}">${label}</button>`;
  openModal({ title: `Add people from ${esc(me.org.name)}`, sub: `Students join ${cls ? esc(cls.name) : 'the class'} right away.${canStaff ? ' Teachers join in the role you pick.' : ''} Only people who chose ${esc(me.org.name)} as their school are listed.`, wide: true,
    body: `<div class="sp-top">${canStaff ? `<div class="seg sp-tabs" role="tablist" aria-label="Who to show">${tab('student', 'Students')}${tab('teacher', 'Teachers')}</div>` : ''}
        <input id="spQ" class="input sp-q" type="search" placeholder="Search by name or email" aria-label="Search people at ${esc(me.org.name)}" autocomplete="off" /></div>
      <div id="spAsRow" class="sp-as hidden"><label for="spAs">Add teachers as</label><select id="spAs" class="input input-sm">${staffRoleOptions()}</select></div>
      <div class="sp-bar"><label class="sp-all"><input type="checkbox" id="spAll" /> <span>Select everyone shown</span></label><span id="spShown" class="tiny muted" aria-live="polite"></span></div>
      <div id="spList" class="sp-list" role="group" aria-label="People"><div class="sp-empty"><span class="spinner spinner-sm"></span></div></div>
      <div id="spErr" class="form-error hidden"></div>`,
    footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button><button class="btn btn-primary" id="spGo" disabled>Add</button>` });
  const body = $('modalBody');
  const tabs = [...body.querySelectorAll('.sp-tabs [data-role]')];
  const show = k => {
    sp.role = k;
    tabs.forEach(b => { const on = b.dataset.role === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    $('spAsRow').classList.toggle('hidden', k !== 'teacher');
    spLoad();
  };
  tabs.forEach(b => b.addEventListener('click', () => show(b.dataset.role)));
  $('spAs').addEventListener('change', spLabel);
  body.querySelector('.sp-tabs')?.addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault(); const n = tabs.find(b => b.dataset.role !== sp.role); show(n.dataset.role); n.focus();
  });
  $('spQ').addEventListener('input', () => { clearTimeout(sp.timer); sp.timer = setTimeout(() => { sp.q = $('spQ').value.trim(); spLoad(); }, 220); });
  $('spQ').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  $('spAll').addEventListener('change', e => {
    $('spList').querySelectorAll('input[type=checkbox]:not(:disabled)').forEach(cb => { cb.checked = e.target.checked; spPick(cb); });
  });
  $('spList').addEventListener('change', e => { if (e.target.matches('input[type=checkbox]')) { spPick(e.target); spSyncAll(); } });
  $('spGo').onclick = () => modalBusy(spAdd);
  spLoad();
  setTimeout(() => $('spQ')?.focus(), 60);
}
async function spLoad() {
  const seq = ++sp.seq, { classId, role, q } = sp;
  formError('spErr', '');
  try {
    const r = await api(`/api/classes/${classId}/school-people?role=${role}&q=${encodeURIComponent(q)}`);
    if (!sp || seq !== sp.seq || !$('spList')) return;
    const who = role === 'teacher' ? 'teachers' : 'students';
    const school = esc(r.school?.name || me.org.name);
    $('spList').innerHTML = r.people.length ? r.people.map(p => `<label class="sp-row${p.inClass ? ' in' : ''}">
        <input type="checkbox" value="${esc(p.id)}" data-role="${esc(p.role)}" ${p.inClass ? 'checked disabled' : sp.picked.has(p.id) ? 'checked' : ''} aria-label="${esc(p.name)}${p.inClass ? ', already in this class' : ''}" />
        ${avatarHtml(p, 'avatar-sm')}<span class="sp-who"><b>${esc(p.name)}</b><span class="tiny muted">${esc(p.email)}</span></span>
        ${p.inClass ? '<span class="pill pill-gray">In this class</span>' : ''}</label>`).join('')
      : `<div class="sp-empty">${q ? `No ${who} at ${school} match “${esc(q)}”.` : role === 'teacher' ? `No other teachers at ${school} are on Visor yet.` : `No students at ${school} are on Visor yet. Students choose their school when they sign up; give them the class code instead.`}</div>`;
    $('spShown').textContent = r.more ? `Showing the first ${r.people.length} of ${r.total.toLocaleString()}. Search to find others.` : r.total ? `${vcPlural(r.total, role === 'teacher' ? 'teacher' : 'student')}` : '';
    spSyncAll();
  } catch (e) { if (sp && seq === sp.seq) { $('spList').innerHTML = ''; formError('spErr', e.message); } }
}
function spPick(cb) {
  if (cb.disabled) return;
  if (cb.checked) sp.picked.set(cb.value, cb.dataset.role); else sp.picked.delete(cb.value);
  spLabel();
}
const spRoleName = () => STAFF_ROLES[$('spAs').value].label.toLowerCase();
function spLabel() {
  const n = [...sp.picked.values()], st = n.filter(r => r === 'student').length, te = n.length - st;
  const label = [st ? vcPlural(st, 'student') : '', te ? vcPlural(te, spRoleName()) : ''].filter(Boolean).join(' and ');
  $('spGo').disabled = !n.length;
  $('spGo').textContent = n.length ? `Add ${label}` : 'Add';
}
function spSyncAll() {
  const boxes = [...$('spList').querySelectorAll('input[type=checkbox]:not(:disabled)')], all = $('spAll');
  all.disabled = !boxes.length;
  all.checked = boxes.length > 0 && boxes.every(b => b.checked);
  all.indeterminate = !all.checked && boxes.some(b => b.checked);
}
async function spAdd() {
  const classId = sp.classId, roleName = spRoleName();
  try {
    const r = await api(`/api/classes/${classId}/school-people`, { method: 'POST', body: { userIds: [...sp.picked.keys()], as: $('spAs').value } });
    closeModal(); forgetCourses();
    if (cp?.cls?.id === classId) { cp.cls = { ...cp.cls, ...r.class }; renderClassPage(); }
    const parts = [r.students ? `${vcPlural(r.students, 'student')} added` : '', r.teachers ? `${vcPlural(r.teachers, roleName)} added` : '', r.skipped.length ? `${r.skipped.length} skipped (${[...new Set(r.skipped.map(x => x.why))].join(', ')})` : ''].filter(Boolean);
    toast(parts.join(' · ') || 'Nobody new to add', r.students || r.teachers ? '' : 'err');
  } catch (e) { formError('spErr', e.message); }
}

async function removeTeacher(id) {
  const advisor = (cp.cls.advisors || []).find(x => x.id === id);
  const t = advisor || teachersOf(cp.cls).find(x => x.id === id);
  if (!await confirmModal(`Remove this ${advisor ? 'advisor' : 'teacher'}?`, `${t?.name || 'They'} will no longer see ${cp.cls.name} or anything in it. Their announcements stay.`, { okLabel: 'Remove', danger: true })) return;
  try { const r = await api(`/api/classes/${cp.cls.id}/teachers/${id}`, { method: 'DELETE' }); cp.cls = { ...cp.cls, ...r.class }; forgetCourses(); renderClassPage(); toast(`${advisor ? 'Advisor' : 'Teacher'} removed`); }
  catch (e) { toast(e.message, 'err'); }
}
async function leaveClass() {
  if (!await confirmModal(`Leave ${cp.cls.name}?`, 'You’ll no longer see the class or anything in it. The owner can add you again.', { okLabel: 'Leave class', danger: true })) return;
  try { await api(`/api/classes/${cp.cls.id}/teachers/${me.id}`, { method: 'DELETE' }); forgetCourses(); cp = null; toast('You left the class'); VisorRouter.go('/'); }
  catch (e) { toast(e.message, 'err'); }
}

async function classPatch(body, msg) {
  try { const r = await api(`/api/classes/${cp.cls.id}`, { method: 'PATCH', body }); cp.cls = { ...cp.cls, ...r.class }; forgetCourses(); renderClassPage(); if (msg) toast(msg); }
  catch (e) { toast(e.message, 'err'); }
}
const setJoinOpen = open => classPatch({ joinOpen: open }, open ? 'Joining is open' : 'Joining is closed');
async function rotateCode() {
  if (!await confirmModal('Make a new class code?', 'The old code stops working. Students already in the class stay in it.', { okLabel: 'New code' })) return;
  try { const r = await api(`/api/classes/${cp.cls.id}/rotate-code`, { method: 'POST' }); cp.cls = { ...cp.cls, ...r.class }; renderClassPage(); toast('New class code ready'); } catch (e) { toast(e.message, 'err'); }
}
// emails: a list (Google Classroom import), or the Add by email box
async function addClassStudents(list) {
  const emails = list || ($('addEmails')?.value || '').split(/[\s,;]+/).filter(Boolean);
  if (!emails.length) return toast('Type at least one email address', 'err');
  if (!list) return modalBusy(() => addClassStudentsNow(emails, false));
  return addClassStudentsNow(emails, true);
}
async function addClassStudentsNow(emails, list) {
  try {
    const r = await api(`/api/classes/${cp.cls.id}/students`, { method: 'POST', body: { emails } });
    if (!list) closeModal();
    cp.cls = { ...cp.cls, ...r.class }; forgetCourses(); renderClassPage();
    const parts = [r.added.length ? `${r.added.length} added` : '', r.invited.length ? `${r.invited.length} invited (no account yet)` : '', r.skipped.length ? `${r.skipped.length} skipped: ${r.skipped.map(s => `${s.email} (${s.why})`).join(', ')}` : ''].filter(Boolean);
    toast(parts.join(' · ') || 'Nothing to add', r.skipped.length && !r.added.length && !r.invited.length ? 'err' : '');
  } catch (e) { toast(e.message, 'err'); }
}
async function removeClassStudent(id) {
  const s = cp.cls.students.find(x => x.id === id);
  if (!await confirmModal('Remove student?', `Remove ${s?.name || 'this student'} from ${cp.cls.name}? Their work stays until you delete it.`, { okLabel: 'Remove', danger: true })) return;
  try { const r = await api(`/api/classes/${cp.cls.id}/students/${id}`, { method: 'DELETE' }); cp.cls = { ...cp.cls, ...r.class }; forgetCourses(); renderClassPage(); } catch (e) { toast(e.message, 'err'); }
}
async function deleteStudentData(id) {
  const s = cp.cls.students.find(x => x.id === id);
  if (!await confirmModal('Delete this student’s work?', `Every document, writing session and research record ${s?.name || 'this student'} has in ${cp.cls.name} will be deleted. This cannot be undone.`, { okLabel: 'Delete their work', danger: true })) return;
  try { await api(`/api/classes/${cp.cls.id}/students/${id}/data`, { method: 'DELETE' }); toast('Deleted'); } catch (e) { toast(e.message, 'err'); }
}
async function removeInvite(email) {
  try { const r = await api(`/api/classes/${cp.cls.id}/invites`, { method: 'DELETE', body: { email } }); cp.cls = { ...cp.cls, ...r.class }; renderClassPage(); } catch (e) { toast(e.message, 'err'); }
}
async function saveAccommodation(id) {
  const m = Number($(`accM-${id}`).value), note = $(`accN-${id}`).value;
  try { const r = await api(`/api/classes/${cp.cls.id}`, { method: 'PATCH', body: { accommodations: { [id]: { timeMultiplier: m, note } } } }); cp.cls = { ...cp.cls, ...r.class }; toast('Saved'); }
  catch (e) { toast(e.message, 'err'); }
}

/* ====================== settings (teacher) ====================== */
function classSettingsHtml() {
  const c = cp.cls;
  return `${courseHead(c, 'Settings')}
  <div class="stack" style="max-width:680px;">
    <section class="card card-pad">
      <h2 class="section-title" style="font-size:16px;margin-bottom:14px;">Class details</h2>
      <div class="field"><label for="csName">Class name</label><input id="csName" class="input" value="${esc(c.name)}" maxlength="120" /></div>
      <div class="field"><label for="csTerm">Term</label><select id="csTerm" class="input" onchange="classPatch({ termId: this.value }, 'Term changed')"><option>${esc(c.term?.name || '')}</option></select><div class="hint">A class in a past term keeps working; it just moves off Home.${c.isOwner ? ' <button type="button" class="linklike" onclick="openTerms()">Your terms</button>' : ''}</div></div>
      <div class="field"><label>Banner</label>
        <div class="color-preview cs-banner">${courseArt(c, '', 'div', 'id="csPreview"')}<div><div class="small">${esc(c.background?.kind === 'preset' ? BG_NAME[c.background.preset] : c.background?.kind === 'upload' ? 'Your picture' : 'Class color')} · ${esc(COLOR_NAME[courseColor(c)] || '')}</div>
          <button type="button" class="btn btn-ghost btn-sm" style="margin-top:6px;" onclick="openClassBanner('${c.id}')">${I.edit}Change background and color</button>
          <div class="hint">On the class page and its tile on Home. The color also marks its calendar events.</div></div></div></div>
      <div class="field"><label for="csRetention">Keep research records for</label>
        <div style="display:flex;gap:8px;align-items:center;"><input id="csRetention" class="input" type="number" min="1" max="3650" value="${c.researchRetentionDays || 180}" style="max-width:120px;" /><span class="muted small">days</span></div>
        <div class="hint">Searches, pages and copies the extension recorded during writing sessions are deleted after this. Essays and their writing history are kept.</div></div>
      <button class="btn btn-primary" onclick="saveClassSettings()">Save</button>
    </section>
    <section class="card card-pad">
      <h2 class="section-title" style="font-size:16px;margin-bottom:6px;">${c.archived ? 'Archived' : 'Archive'}</h2>
      <p class="small muted" style="margin:0 0 12px;">${c.archived ? 'This class is archived: it’s hidden from Home and the sidebar, but nothing is deleted.' : 'Archiving hides the class from Home and the sidebar (for everyone on its staff). Nothing is deleted, and you can bring it back.'}</p>
      <button class="btn btn-ghost" onclick="classPatch({ archived: ${!c.archived} }, '${c.archived ? 'Class restored' : 'Class archived'}')">${c.archived ? 'Restore class' : 'Archive class'}</button>
    </section>
    ${c.isOwner === false ? `<section class="card card-pad danger-zone">
      <h2 class="section-title" style="font-size:16px;margin-bottom:6px;color:var(--red);">Leave class</h2>
      <p class="small muted" style="margin:0 0 12px;">You’re ${STAFF_ROLES[c.staffRole]?.phrase || 'a co-teacher'} here. Leaving takes the class off your Home; nothing in it is deleted. Only the owner can delete the class.</p>
      <button class="btn btn-danger" onclick="leaveClass()">${I.x}Leave class</button>
    </section>` : `<section class="card card-pad danger-zone">
      <h2 class="section-title" style="font-size:16px;margin-bottom:6px;color:var(--red);">Delete class</h2>
      <p class="small muted" style="margin:0 0 12px;">Deletes every assignment, folder, announcement, essay, writing session, research record, discussion recording, piece of feedback and group project in this class, for every teacher and student in it.</p>
      <div class="field"><label for="csConfirm">Type <b>${esc(c.name)}</b> to confirm</label><input id="csConfirm" class="input" autocomplete="off" /></div>
      <button class="btn btn-danger" onclick="deleteClass()">${I.trash}Delete class</button>
    </section>`}
  </div>`;
}
function saveClassSettings() { classPatch({ name: $('csName').value, researchRetentionDays: Number($('csRetention').value) }, 'Saved'); }
async function deleteClass() {
  const confirmName = $('csConfirm').value.trim();
  if (confirmName !== cp.cls.name) return toast('Type the class name exactly to delete it.', 'err');
  try { await api(`/api/classes/${cp.cls.id}`, { method: 'DELETE', body: { confirmName } }); forgetCourses(); cp = null; toast('Class deleted'); VisorRouter.go('/'); }
  catch (e) { toast(e.message, 'err'); }
}

/* ---- Google Classroom roster import (only when the server turns it on) ----
   The browser asks Google for a short-lived token with read-only Classroom
   scopes, lists the teacher's courses, and sends the chosen course's student
   emails to the normal "add by email" route. The token never reaches Visor's
   server. */
const CLASSROOM_SCOPES = 'https://www.googleapis.com/auth/classroom.courses.readonly https://www.googleapis.com/auth/classroom.rosters.readonly https://www.googleapis.com/auth/classroom.profile.emails';
async function classroomFetch(token, path) {
  const r = await fetch(`https://classroom.googleapis.com/v1/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || `Google Classroom said no (${r.status})`);
  return data;
}
async function importFromClassroom() {
  try {
    await loadScriptOnce('https://accounts.google.com/gsi/client');
    const token = await new Promise((resolve, reject) => {
      google.accounts.oauth2.initTokenClient({ client_id: CFG.googleSignIn, scope: CLASSROOM_SCOPES,
        callback: r => (r.error ? reject(new Error(r.error_description || r.error)) : resolve(r.access_token)),
        error_callback: () => reject(new Error('Google sign-in didn’t finish.')) }).requestAccessToken();
    });
    const { courses = [] } = await classroomFetch(token, 'courses?teacherId=me&courseStates=ACTIVE&pageSize=100');
    if (!courses.length) return toast('No active Google Classroom courses where you teach.', 'err');
    openModal({ title: 'Import from Google Classroom', sub: 'Pick the course whose students should join this class.', body: `<div class="stack">${courses.map(c => `<button class="choice" style="text-align:left;" data-course="${esc(c.id)}"><div class="t">${esc(c.name)}</div><div class="d">${esc(c.section || '')}</div></button>`).join('')}</div>`, footer: `<button class="btn btn-ghost" onclick="closeModal()">Cancel</button>` });
    document.querySelectorAll('[data-course]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try {
        const emails = []; let page = '';
        do {
          const r = await classroomFetch(token, `courses/${encodeURIComponent(b.dataset.course)}/students?pageSize=100${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
          for (const s of r.students || []) if (s.profile?.emailAddress) emails.push(s.profile.emailAddress);
          page = r.nextPageToken || '';
        } while (page);
        closeModal();
        if (!emails.length) return toast('That course has no students with visible email addresses.', 'err');
        addClassStudents(emails);
      } catch (e) { toast(e.message, 'err'); b.disabled = false; }
    });
  } catch (e) { toast(e.message, 'err'); }
}
