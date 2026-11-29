/* visor-ed.com/about. Four small drawings, all made here: a visor that shows how
   an essay was written, a replay to drag, a locked session to leave, and a class
   writing. Nothing is loaded or sent. They only move while they're on screen, and
   hold still for people who've asked for less motion. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // Calls draw(now, dt) each frame while `node` is on screen
  function whileSeen(node, draw) {
    let on = false, last = 0;
    const tick = t => { if (!on) return; draw(t, Math.min(50, last ? t - last : 16)); last = t; requestAnimationFrame(tick); };
    new IntersectionObserver(([e]) => { const was = on; on = e.isIntersecting; if (on && !was) { last = 0; requestAnimationFrame(tick); } }).observe(node);
  }
  function fit(canvas) {
    const r = canvas.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), w = Math.round(r.width * d), h = Math.round(r.height * d);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const c = canvas.getContext('2d');
    c.setTransform(d, 0, 0, d, 0, 0);
    return { c, w: r.width, h: r.height };
  }

  /* ---- 1. the visor ---- */
  (() => {
    // [text, when it was written (1 first, 4 last), pasted?] or a mark: what was there before
    const ESSAY = [
      ['Victor calls the creature a monster', 1], { gone: 'before it’s even done anything' }, [' the night it opens its eyes. Before it has spoken or touched anyone, he has already decided: ', 2],
      { note: 'pasted from gutenberg.org' }, ['“I beheld the wretch—the miserable monster whom I had created.”', 2, true],
      [' The word ', 3], ['created', 3, false, true], [' is the one that', 3], { gone: 'stands out to' }, [' bothers me. He made it, and a second later he is out of the room.', 3],
      { note: 'written last' }, [' I don’t think the book wants us to forgive him for that.', 4],
      [' The creature learns to talk by listening through a wall to a family that would scream if they saw it.', 1], [' Victor doesn’t listen to it', 2], { gone: 'ever' }, [' until chapter ten.', 4]
    ];
    const fill = marks => {
      const p = document.createElement('p');
      for (const x of ESSAY) {
        const n = document.createElement('span');
        if (Array.isArray(x)) { n.textContent = x[0]; n.className = `t${x[1]}${x[2] ? ' paste' : ''}`; if (x[3]) n.style.fontStyle = 'italic'; }
        else { n.className = `g${x.note ? ' note' : ''}`; if (marks) n.dataset.x = x.gone || x.note; }
        p.append(n);
      }
      return p;
    };
    const paper = $('paper'), under = $('under'), svg = $('visor');
    $('clean').append(fill(false)); under.append(fill(true));

    // The visor of the logo, in its own 512 × 346 box
    const SHAPE = [['M', 15, 95], ['C', 15, 70, 32, 47, 58, 41], ['Q', 256, -12, 455, 39], ['C', 481, 46, 500, 72, 497, 100], ['L', 455, 278], ['C', 449, 300, 436, 313, 414, 318], ['Q', 375, 327, 335, 331], ['C', 315, 332, 302, 322, 296, 307], ['C', 288, 290, 274, 280, 257, 280], ['C', 239, 280, 225, 290, 217, 307], ['C', 209, 323, 197, 332, 178, 330], ['Q', 138, 327, 98, 318], ['C', 76, 312, 62, 297, 56, 275], ['Z']];
    const path = (s, ox, oy, k = 1) => SHAPE.map(([c, ...n]) => c + n.map((v, i) => { const mid = i % 2 ? 168 : 256, off = i % 2 ? oy : ox; return (off + (mid + (v - mid) * k) * s).toFixed(1); }).join(' ')).join('');
    $('visorFrame').setAttribute('d', path(1, 0, 0) + path(1, 0, 0, .9));

    let x = 0, y = 0, vx = 0, vy = 0, hand = null, size = 340, box = { w: 0, h: 0 };
    const measure = () => { box = { w: paper.clientWidth, h: paper.clientHeight }; size = clamp(box.w * .58, 220, 350); svg.style.width = `${size}px`; svg.style.height = `${size * 346 / 512}px`; };
    const put = () => {
      const s = size / 512, left = x - size / 2, top = y - size * 346 / 1024;
      under.style.clipPath = `path("${path(s, left, top, .9)}")`;
      svg.style.transform = `translate(${left}px, ${top}px) rotate(${clamp(vx * .4, -5, 5)}deg)`;
    };
    measure();
    x = box.w * .4; y = box.h * .36; put();
    addEventListener('resize', () => { measure(); x = clamp(x, 0, box.w); y = clamp(y, 0, box.h); put(); });
    const reach = e => { const r = paper.getBoundingClientRect(); hand = { x: e.clientX - r.left, y: e.clientY - r.top }; paper.classList.add('touched'); if (still) { x = hand.x; y = hand.y; put(); } };
    paper.addEventListener('pointermove', reach); paper.addEventListener('pointerdown', reach);
    paper.addEventListener('pointerleave', () => { hand = null; });
    // On its own it reads the page: along a line, down, and back along the next
    let read = .1;
    if (!still) whileSeen(paper, (t, dt) => {
      let tx, ty;
      if (hand) { tx = hand.x; ty = hand.y; } else {
        read = (read + dt / 15000) % 1;
        const rows = 4, r = read * rows, row = Math.floor(r), f = r - row, ease = f * f * (3 - 2 * f), go = row % 2 ? 1 - ease : ease;
        tx = box.w * (.24 + .52 * go); ty = box.h * (.2 + .62 * (row + Math.max(0, f - .86) / .14) / rows);
      }
      const k = hand ? .16 : .04, damp = hand ? .66 : .78, step = dt / 16;
      vx = (vx + (tx - x) * k * step) * Math.pow(damp, step); vy = (vy + (ty - y) * k * step) * Math.pow(damp, step);
      x += vx * step; y += vy * step; put();
    });
    $('showAll').addEventListener('click', e => { const all = paper.classList.toggle('all'); e.target.setAttribute('aria-pressed', String(all)); e.target.textContent = all ? 'Back to the visor' : 'Show the whole draft'; });
  })();

  /* ---- 2. the replay ---- */
  (() => {
    const SCRIPT = [
      ['type', 'The creature is the only person in the book who '], ['stop', 9], ['type', 'is actually alone.'], ['stop', 24], ['cut', 18], ['stop', 5], ['type', 'reads to learn how to be one. '], ['stop', 41],
      ['paste', 'I found that these people possessed a method of communicating their experience and feelings', 'gutenberg.org'], ['stop', 14], ['type', ' He is amazed'], ['cut', 6], ['type', 'moved that talking even exists.']
    ];
    // Seconds into the writing, and what happened then
    const acts = []; let at = 0, seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const [kind, what, from] of SCRIPT) {
      if (kind === 'stop') at += what;
      else if (kind === 'paste') { at += 1; acts.push({ t: at, kind, text: what, from }); at += 1; }
      else for (const ch of kind === 'cut' ? ' '.repeat(what) : what) { at += kind === 'cut' ? .16 : .2 + rnd() * .3 + (ch === ' ' ? .14 : 0); acts.push({ t: at, kind, text: ch, k: rnd() }); }
    }
    const END = at + 3, text = $('rpText'), canvas = $('rpTrace'), slide = $('rpAt'), now = $('rpNow'), btn = $('rpPlay'), root = $('replay');
    let t = 0, playing = false, begun = false;
    const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    function page() {
      const run = []; let last = null;
      for (const a of acts) {
        if (a.t > t) break;
        last = a;
        if (a.kind === 'paste') run.push({ paste: true, text: a.text, from: a.from });
        else if (a.kind === 'cut') { const r = run.at(-1); if (r && !r.paste) r.text = r.text.slice(0, -1); }
        else { const r = run.at(-1); if (r && !r.paste) r.text += a.text; else run.push({ text: a.text }); }
      }
      text.replaceChildren(...run.flatMap(r => {
        const s = document.createElement('span'); s.textContent = r.text;
        if (!r.paste) return [s];
        s.className = 'paste'; const f = document.createElement('span'); f.className = 'src'; f.textContent = `pasted from ${r.from}`; return [s, f];
      }), Object.assign(document.createElement('span'), { className: 'caret' }));
      const idle = last ? t - last.t : 0;
      now.textContent = `${clock(t)}  ${!last ? 'before the first word' : idle > 3 ? `stopped for ${Math.floor(idle)}s` : last.kind === 'cut' ? 'deleting' : last.kind === 'paste' ? 'pasting' : 'typing'}`;
      slide.value = Math.round(t / END * 1000); slide.setAttribute('aria-valuetext', now.textContent);
    }
    function trace() {
      const { c, w, h } = fit(canvas), mid = h * .58, X = s => 20 + s / END * (w - 40);
      c.clearRect(0, 0, w, h); c.lineCap = 'round';
      c.strokeStyle = 'rgba(255,255,255,.16)'; c.lineWidth = 1; c.beginPath(); c.moveTo(20, mid); c.lineTo(w - 20, mid); c.stroke();
      for (const a of acts) {
        const past = a.t <= t, px = X(a.t), fresh = past ? Math.max(0, 1 - (t - a.t) / 2.5) : 0;
        c.globalAlpha = past ? 1 : .28;
        if (a.kind === 'paste') { c.fillStyle = '#4DBEDC'; c.fillRect(px - 4, mid - h * .48, 8, h * .48); continue; }
        c.strokeStyle = a.kind === 'cut' ? '#F08A7E' : '#7BC288'; c.lineWidth = 1.5;
        const tall = (a.kind === 'cut' ? 13 : -(8 + a.k * 17)) * (1 + fresh * .7);
        c.beginPath(); c.moveTo(px, mid); c.lineTo(px, mid + tall); c.stroke();
      }
      c.globalAlpha = 1; c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.moveTo(X(t), 10); c.lineTo(X(t), h - 10); c.stroke();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(X(t), 10, 5, 0, 7); c.fill();
    }
    const show = () => { page(); trace(); };
    const play = on => { playing = on; btn.textContent = on ? 'Pause' : t >= END ? 'Again' : 'Play'; };
    btn.addEventListener('click', () => { if (!playing && t >= END) t = 0; begun = true; play(!playing); });
    slide.addEventListener('input', () => { begun = true; play(false); t = slide.value / 1000 * END; show(); });
    addEventListener('resize', trace);
    if (still) { t = END; begun = true; play(false); }
    show();
    whileSeen(root, (_, dt) => {
      if (!begun) { begun = true; play(true); }
      if (!playing) return;
      // Long stops go by faster
      const next = acts.find(a => a.t > t), gap = next && next.t - t > 1.5;
      t = Math.min(END, t + dt / 1000 * (gap ? 14 : 4.2));
      show();
      if (t >= END) play(false);
    });
  })();

  /* ---- 3. the locked session ---- */
  (() => {
    const box = $('lock'), p = $('lkText'), btn = $('lkBtn'), log = $('lkLog'), away = $('lkAway');
    const words = 'Walton writes to his sister the whole way north and she never once writes back. I used to think that was just how the book was set up. Now I think he’s the first of three people in it who talk to someone who isn’t there.';
    words.split(' ').forEach((w, i, all) => {
      const s = document.createElement('span'); s.className = 'ch'; s.textContent = w + (i < all.length - 1 ? ' ' : '');
      s.style.setProperty('--d', String((i * 37) % 260)); s.style.setProperty('--y', String((i * 53) % 120)); s.style.setProperty('--r', String(((i * 29) % 80) - 40));
      p.append(s);
    });
    let left = 44 * 60 + 12, out = 0;
    setInterval(() => {
      if (document.hidden) return;
      if (out) away.textContent = Math.round((Date.now() - out) / 1000);
      else { left = left > 60 ? left - 1 : 44 * 60 + 12; $('lkTime').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; }
    }, 1000);
    btn.addEventListener('click', () => {
      if (!out) { out = Date.now(); away.textContent = '0'; box.dataset.state = 'out'; btn.textContent = 'Go back'; log.textContent = ''; return; }
      const s = Math.max(1, Math.round((Date.now() - out) / 1000)); out = 0;
      box.dataset.state = 'in'; btn.textContent = 'Try leaving'; log.textContent = `Your teacher sees: left full screen, ${s} ${s === 1 ? 'second' : 'seconds'}`;
    });
  })();

  /* ---- 4. the class ---- */
  (() => {
    const canvas = $('room'), N = 28, KEEP = 90;
    const COLOR = { w: '#4DBEDC', p: '#F0B04A', d: '#7BC288' };
    const kids = Array.from({ length: N }, (_, i) => ({ state: i % 9 === 4 ? 'p' : i % 11 === 7 ? 'd' : 'w', pace: .5 + (i * 37 % 50) / 50, hold: 1500 + i * 410 % 6000, line: Array.from({ length: KEEP }, (_, j) => ((i * 13 + j * 7) % 10 > 3 ? ((i * 31 + j * 17) % 100) / 100 : 0)), beat: 0 }));
    const shown = {};
    function counts() { for (const [k, id] of [['w', 'nW'], ['p', 'nP'], ['d', 'nD']]) { const n = kids.filter(x => x.state === k).length; if (shown[k] !== n) { shown[k] = n; $(id).textContent = n; } } }
    function draw() {
      const { c, w, h } = fit(canvas), cols = w < 520 ? 3 : w < 820 ? 5 : 7, rows = Math.ceil(N / cols), cw = w / cols, rh = h / rows;
      c.clearRect(0, 0, w, h); c.lineJoin = 'round'; c.lineWidth = 1.6;
      kids.forEach((k, i) => {
        const x0 = (i % cols) * cw, base = Math.floor(i / cols) * rh + rh * .74, wide = cw - 26, amp = rh * .5;
        c.strokeStyle = COLOR[k.state]; c.globalAlpha = k.state === 'd' ? .75 : 1;
        c.beginPath();
        k.line.forEach((v, j) => { const px = x0 + j / (KEEP - 1) * wide, py = base - v * amp * (j % 2 ? 1 : .25); j ? c.lineTo(px, py) : c.moveTo(px, py); });
        c.stroke();
        c.globalAlpha = 1; c.fillStyle = COLOR[k.state]; c.beginPath(); c.arc(x0 + wide + 5, base, k.state === 'p' ? 4.4 : 3.2, 0, 7); c.fill();
      });
    }
    function step(dt) {
      kids.forEach((k, i) => {
        k.hold -= dt;
        if (k.hold < 0) {
          const r = Math.random(), done = kids.filter(x => x.state === 'd').length, stopped = kids.filter(x => x.state === 'p').length;
          k.state = k.state === 'w' ? (r < .12 && done < 6 ? 'd' : r < .5 && stopped < 5 ? 'p' : 'w') : k.state === 'p' ? 'w' : done > 3 ? 'w' : 'd';
          k.hold = k.state === 'p' ? 2500 + Math.random() * 5000 : 3500 + Math.random() * 9000;
        }
        k.beat += dt * k.pace;
        while (k.beat > 55) { k.beat -= 55; if (k.state !== 'd') { k.line.shift(); k.line.push(k.state === 'w' && Math.random() > .22 ? .25 + Math.random() * .75 : 0); } }
      });
    }
    counts(); draw();
    addEventListener('resize', draw);
    if (!still) whileSeen(canvas, (_, dt) => { step(dt); draw(); counts(); });
  })();
})();
