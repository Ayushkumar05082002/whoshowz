/* whoShowz landing page — interactions (vanilla, no dependencies) */
(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---------------- toast ---------------- */
  const toastEl = $('#toast');
  let toastT;
  function toast(html, ms = 3200) {
    toastEl.innerHTML = html;
    toastEl.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  /* ---------------- confetti ---------------- */
  const COLORS = ['#F4F83A', '#1B9FF5', '#FFFFFF', '#0B0B0C', '#E4EA12'];
  function confetti(x, y, n = 60) {
    if (reduce) return;
    const bits = [];
    for (let k = 0; k < n; k++) {
      const el = document.createElement('i');
      el.className = 'cf';
      const s = 6 + Math.random() * 8;
      el.style.width = s + 'px';
      el.style.height = s * (0.4 + Math.random() * 0.6) + 'px';
      el.style.background = COLORS[(Math.random() * COLORS.length) | 0];
      document.body.appendChild(el);
      const a = Math.random() * Math.PI * 2;
      const v = 5 + Math.random() * 9;
      bits.push({ el, x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 7, r: Math.random() * 360, vr: -14 + Math.random() * 28, life: 1 });
    }
    let last = performance.now();
    const tick = (t) => {
      const dt = Math.min((t - last) / 16.667, 3);
      last = t;
      let alive = false;
      for (const b of bits) {
        if (b.life <= 0) continue;
        b.vy += 0.42 * dt; b.vx *= 0.985;
        b.x += b.vx * dt; b.y += b.vy * dt; b.r += b.vr * dt;
        b.life -= 0.0085 * dt;
        if (b.life <= 0 || b.y > innerHeight + 40) { b.life = 0; b.el.remove(); continue; }
        alive = true;
        b.el.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${b.r}deg)`;
        b.el.style.opacity = Math.min(1, b.life * 1.6);
      }
      if (alive) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const burstFrom = (el, n) => { const r = el.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top + r.height / 2, n); };

  /* ---------------- nav + mobile menu ---------------- */
  const nav = $('#nav');
  const bar = $('#progress');
  const burger = $('#burger');
  const menu = $('#menu');
  menu.inert = true;

  function setMenu(open) {
    document.body.classList.toggle('menu-open', open);
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    menu.setAttribute('aria-hidden', String(!open));
    menu.inert = !open;
    document.documentElement.style.overflow = open ? 'hidden' : '';
  }
  burger.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
  $$('#menu a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
  addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  matchMedia('(min-width: 1101px)').addEventListener('change', (e) => { if (e.matches) setMenu(false); });

  /* ---------------- split words / letters ---------------- */
  function splitWords(node) {
    [...node.childNodes].forEach((n) => {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach((part) => {
          if (!part) return;
          if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); return; }
          const s = document.createElement('span');
          s.className = 'wd';
          s.textContent = part;
          frag.appendChild(s);
        });
        n.replaceWith(frag);
      } else if (n.nodeType === 1) {
        splitWords(n);
      }
    });
  }
  const statement = $('[data-words]');
  let words = [];
  if (statement) {
    splitWords(statement);
    words = $$('.wd', statement);
    if (reduce) words.forEach((w) => w.classList.add('on'));
  }

  let li = 0;
  $$('[data-letters]').forEach((el) => {
    const words = el.textContent.trim().split(/\s+/);
    el.textContent = '';
    words.forEach((word, wi) => {
      if (wi) el.appendChild(document.createTextNode(' '));
      const w = document.createElement('span');
      w.className = 'wrd';
      for (const ch of word) {
        const s = document.createElement('span');
        s.className = 'lt';
        s.style.setProperty('--i', li++);
        s.textContent = ch;
        w.appendChild(s);
      }
      el.appendChild(w);
    });
  });

  /* ---------------- reveal on scroll ---------------- */
  const countUp = (el) => {
    const target = parseFloat(el.dataset.count);
    if (reduce) { el.textContent = target; return; }
    const t0 = performance.now();
    const dur = 1500;
    const step = (t) => {
      const p = Math.min((t - t0) / dur, 1);
      el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    };
    el.textContent = '0';
    requestAnimationFrame(step);
  };

  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const el = en.target;
      el.classList.add('in');
      $$('[data-count]', el).forEach(countUp);
      io.unobserve(el);
    });
  }, { threshold: 0.14, rootMargin: '0px 0px -6% 0px' });
  $$('[data-reveal], .join-title').forEach((el) => io.observe(el));

  /* ---------------- googly eyes ---------------- */
  const eyes = $$('.eye');
  let lastMove = 0;
  let pending = null;
  function lookAt(x, y) {
    eyes.forEach((eye) => {
      const r = eye.getBoundingClientRect();
      if (r.bottom < -50 || r.top > innerHeight + 50) return;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = x - cx;
      const dy = y - cy;
      const a = Math.atan2(dy, dx);
      const max = r.width * 0.2;
      const d = Math.min(max, Math.hypot(dx, dy) / 10);
      eye.firstElementChild.style.transform = `translate(${(Math.cos(a) * d).toFixed(2)}px, ${(Math.sin(a) * d).toFixed(2)}px)`;
    });
  }
  addEventListener('pointermove', (e) => {
    lastMove = performance.now();
    if (pending) return;
    pending = requestAnimationFrame(() => { lookAt(e.clientX, e.clientY); pending = null; });
  }, { passive: true });
  // wander when idle (and on touch devices)
  setInterval(() => {
    if (reduce || performance.now() - lastMove < 2500) return;
    lookAt(Math.random() * innerWidth, Math.random() * innerHeight);
  }, 1800);
  // blink
  const eyeGroups = $$('.eyes');
  (function blinkLoop() {
    setTimeout(() => {
      if (!reduce) {
        eyeGroups.forEach((g) => { g.classList.add('blink'); setTimeout(() => g.classList.remove('blink'), 240); });
      }
      blinkLoop();
    }, 2600 + Math.random() * 3000);
  })();

  /* ---------------- scroll-driven bits ---------------- */
  const steps = $$('.step');
  let ticking = false;
  function onScroll() {
    ticking = false;
    const y = scrollY;
    nav.classList.toggle('scrolled', y > 24);
    const max = document.documentElement.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${max > 0 ? clamp(y / max, 0, 1) : 0})`;

    // word-by-word light up
    if (statement && !reduce) {
      const r = statement.getBoundingClientRect();
      const vh = innerHeight;
      const p = clamp((vh * 0.88 - r.top) / (vh * 0.33 + r.height), 0, 1);
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.classList.toggle('on', i < lit));
    }

    // stacking cards
    if (!reduce) {
      steps.forEach((s, i) => {
        const n = steps[i + 1];
        if (!n) return;
        const r = s.getBoundingClientRect();
        const nr = n.getBoundingClientRect();
        const p = clamp((r.bottom - nr.top) / r.height, 0, 1);
        s.style.setProperty('--stack', p.toFixed(3));
      });
    }
  }
  const requestTick = () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } };
  addEventListener('scroll', requestTick, { passive: true });
  addEventListener('resize', requestTick);
  onScroll();

  /* ---------------- hero parallax ---------------- */
  const hero = $('.hero');
  const floats = $$('[data-depth]');
  if (fine && !reduce && hero) {
    hero.addEventListener('pointermove', (e) => {
      const x = e.clientX / innerWidth - 0.5;
      const y = e.clientY / innerHeight - 0.5;
      floats.forEach((f) => {
        const d = parseFloat(f.dataset.depth);
        f.style.transform = `translate3d(${(x * d).toFixed(1)}px, ${(y * d).toFixed(1)}px, 0)`;
      });
    });
    hero.addEventListener('pointerleave', () => floats.forEach((f) => (f.style.transform = '')));
  }

  /* ---------------- magnetic buttons + tilt ---------------- */
  if (fine && !reduce) {
    $$('[data-magnet]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        el.style.translate = `${(dx * 0.2).toFixed(1)}px ${(dy * 0.28).toFixed(1)}px`;
      });
      el.addEventListener('pointerleave', () => (el.style.translate = ''));
    });
    $$('[data-tilt]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5;
        const py = (e.clientY - r.top) / r.height - 0.5;
        el.style.setProperty('--ry', `${(px * 10).toFixed(2)}deg`);
        el.style.setProperty('--rx', `${(-py * 10).toFixed(2)}deg`);
      });
      el.addEventListener('pointerleave', () => { el.style.removeProperty('--rx'); el.style.removeProperty('--ry'); });
    });
  }

  /* ---------------- step 03 countdown ---------------- */
  const cd = $('#countdown');
  if (cd) {
    let secs = 12 * 3600;
    const pad = (n) => String(n).padStart(2, '0');
    const render = () => {
      cd.textContent = `${pad((secs / 3600) | 0)}:${pad(((secs % 3600) / 60) | 0)}:${pad(secs % 60)}`;
    };
    render();
    setInterval(() => { secs = secs <= 0 ? 12 * 3600 : secs - 1; render(); }, 1000);
  }

  /* ---------------- step 04 hearts ---------------- */
  const clicked = $('#clicked');
  if (clicked) {
    const mutual = $('.mutual', clicked);
    const txt = $('.mutual-txt', clicked);
    let mt;
    $$('.heart', clicked).forEach((btn) => {
      btn.addEventListener('click', () => {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        btn.setAttribute('aria-pressed', String(on));
        clearTimeout(mt);
        const picked = $$('.heart[aria-pressed="true"]', clicked).map((b) => b.dataset.name);
        if (!picked.length) { mutual.classList.remove('show'); return; }
        mutual.classList.remove('show');
        mt = setTimeout(() => {
          const who = picked.length === 1 ? picked[0] : picked.slice(0, -1).join(', ') + ' & ' + picked[picked.length - 1];
          txt.textContent = `${who} tapped you too → another table or a blind date for two?`;
          mutual.classList.add('show');
          if (on) burstFrom(btn, 26);
        }, 450);
      });
    });
  }

  /* ---------------- group chat sequence ---------------- */
  const chat = $('#chat');
  if (chat) {
    const items = $$('.sys, .msg', chat);
    const typing = $('.typing', chat);
    const showAll = () => items.forEach((m) => m.classList.add('shown'));
    if (reduce || !('IntersectionObserver' in window)) {
      showAll();
    } else {
      const cio = new IntersectionObserver(async (entries) => {
        if (!entries[0].isIntersecting) return;
        cio.disconnect();
        for (const m of items) {
          if (m.classList.contains('msg')) {
            typing.classList.toggle('me', m.classList.contains('me'));
            typing.classList.add('shown');
            await wait(m.classList.contains('me') ? 700 : 950);
            typing.classList.remove('shown');
          }
          m.classList.add('shown');
          await wait(m.classList.contains('sys') ? 350 : 420);
        }
      }, { threshold: 0.35 });
      cio.observe(chat);
    }
  }

  /* ---------------- vibe check mini quiz ---------------- */
  const QUIZ = [
    { q: "friday night. you're…", opts: [['🪩', 'first on the dance floor', 'spark'], ['🗣️', 'deep convo in the corner', 'deep'], ['🍟', 'wherever the snacks are', 'chill']] },
    { q: 'your humour is…', opts: [['💀', 'unhinged memes only', 'spark'], ['🙃', 'dry & deadpan', 'deep'], ['😂', 'laughing before the punchline', 'chill']] },
    { q: "pick tonight's plan:", opts: [['🥂', 'drinks, then the after-party', 'spark'], ['☕', 'chai and a three-hour talk', 'deep'], ['🍝', 'big dinner, bigger dessert debate', 'chill']] },
  ];
  const RESULTS = {
    spark: { emo: '🪩', name: 'the spark', desc: "you get the table talking. we'd seat you with people who match the energy — and keep up." },
    deep: { emo: '🌙', name: 'the deep-talker', desc: "you skip the small talk. we'd find you five people who actually want the 2am conversation." },
    chill: { emo: '🍟', name: 'the comfort pick', desc: "everyone's favourite seat. we'd build a table that feels like you've known them for years." },
  };
  const stage = $('#quizStage');
  const qCount = $('#qCount');
  const qDots = $$('.q-dots i');
  let answers = [];
  let interacted = false;

  function renderQ(i) {
    const item = QUIZ[i];
    stage.innerHTML = `<div class="q-anim"><p class="q-title">${item.q}</p><div class="q-opts">${item.opts
      .map((o) => `<button class="q-opt" type="button" data-k="${o[2]}"><span class="emo" aria-hidden="true">${o[0]}</span>${o[1]}</button>`)
      .join('')}</div></div>`;
    qCount.textContent = `${i + 1} / ${QUIZ.length}`;
    qDots.forEach((d, k) => d.classList.toggle('on', k <= i));
    $$('.q-opt', stage).forEach((b) => b.addEventListener('click', () => pick(b, i)));
    if (interacted) $('.q-opt', stage).focus({ preventScroll: true });
  }
  function pick(btn, i) {
    interacted = true;
    if (stage.dataset.busy) return;
    stage.dataset.busy = '1';
    btn.classList.add('picked');
    answers[i] = btn.dataset.k;
    setTimeout(() => {
      delete stage.dataset.busy;
      if (i + 1 < QUIZ.length) renderQ(i + 1);
      else renderResult();
    }, reduce ? 50 : 380);
  }
  function renderResult() {
    const tally = {};
    answers.forEach((k) => (tally[k] = (tally[k] || 0) + 1));
    const best = Math.max(...Object.values(tally));
    const key = [...answers].reverse().find((k) => tally[k] === best);
    const r = RESULTS[key];
    stage.innerHTML = `<div class="q-result q-anim">
        <span class="q-emo" aria-hidden="true">${r.emo}</span>
        <p class="q-kick">your table energy</p>
        <p class="q-name">${r.name}</p>
        <p class="q-desc">${r.desc}</p>
        <div class="q-actions">
          <a class="pill pill-neon" href="#join">save my seat <svg class="ic"><use href="#i-arrow"/></svg></a>
          <button class="q-retake" type="button">retake</button>
        </div>
      </div>`;
    qCount.textContent = 'done ✱';
    qDots.forEach((d) => d.classList.add('on'));
    $('.q-retake', stage).addEventListener('click', () => { answers = []; renderQ(0); });
    burstFrom($('.q-name', stage), 50);
  }
  if (stage) renderQ(0);

  /* ---------------- cities → prefill the form ---------------- */
  const join = $('#join');
  const form = $('#joinForm');
  const email = $('#email');
  const city = $('#city');
  $$('.city').forEach((btn) => {
    btn.addEventListener('click', () => {
      city.value = btn.dataset.city;
      const label = city.options[city.selectedIndex].text;
      join.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      setTimeout(() => {
        email.focus({ preventScroll: true });
        form.classList.remove('flash');
        void form.offsetWidth;
        form.classList.add('flash');
      }, reduce ? 0 : 750);
      toast(`repping <b>${label}</b> — drop your email 👀`);
    });
  });

  /* ---------------- waitlist form ---------------- */
  if (form) {
    form.addEventListener('submit', (e) => {
      if (!form.checkValidity()) {
        e.preventDefault();
        form.reportValidity();
        return;
      }
      // native GET submit opens the Google Form in a new tab, pre-filled with email + city
      burstFrom($('button[type="submit"]', form), 70);
      toast('opening the form — <b>finish there</b> to lock your spot 👀', 4200);
    });
  }

  /* ---------------- easter eggs ---------------- */
  console.log('%cyou found the kitchen 👀', 'background:#F4F83A;color:#0B0B0C;font-weight:800;font-size:14px;padding:6px 14px;border-radius:100px');
  let typed = '';
  addEventListener('keydown', (e) => {
    if (e.key.length !== 1 || /input|select|textarea/i.test(document.activeElement.tagName)) return;
    typed = (typed + e.key.toLowerCase()).slice(-5);
    if (typed === 'table') { typed = ''; confetti(innerWidth / 2, innerHeight / 2, 120); toast('a table for you, specially 🍽️'); }
  });
  let logoClicks = 0;
  $('#logo').addEventListener('click', (e) => {
    logoClicks += 1;
    if (logoClicks >= 5) { logoClicks = 0; confetti(e.clientX, e.clientY, 90); }
  });
  const bigmark = $('#bigmark');
  if (bigmark) bigmark.addEventListener('click', (e) => confetti(e.clientX, e.clientY, 40));
})();
