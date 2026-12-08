/* whoShowz landing page — interactions. Froggy (the save-my-seat chat) loads on demand. */
import { burstFrom, confetti } from '../shared/confetti.ts';
import { $, $$, clamp, finePointer, must, reducedMotion, wait } from '../shared/dom.ts';
import { toast } from '../shared/toast.ts';
import { initFroggyLauncher } from '../shared/froggy-launcher.ts';
import { loadSiteContent } from '../shared/content.ts';

const reduce = reducedMotion();
const fine = finePointer();
const froggyOpen = () => document.querySelector('dialog.fg[open]') !== null;

/* ---------------- nav + mobile menu ---------------- */
const nav = must('#nav');
const bar = must('#progress');
const burger = must<HTMLButtonElement>('#burger');
const menu = must('#menu');
menu.inert = true;

function setMenu(open: boolean): void {
  document.body.classList.toggle('menu-open', open);
  burger.setAttribute('aria-expanded', String(open));
  burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  menu.setAttribute('aria-hidden', String(!open));
  menu.inert = !open;
  document.documentElement.style.overflow = open ? 'hidden' : '';
}
burger.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
$$('#menu a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') setMenu(false);
});
matchMedia('(min-width: 1101px)').addEventListener('change', (e) => {
  if (e.matches) setMenu(false);
});

/* ---------------- split words / letters ---------------- */
function splitWords(node: Node): void {
  [...node.childNodes].forEach((n) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const frag = document.createDocumentFragment();
      (n.textContent ?? '').split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) {
          frag.appendChild(document.createTextNode(part));
          return;
        }
        const s = document.createElement('span');
        s.className = 'wd';
        s.textContent = part;
        frag.appendChild(s);
      });
      (n as ChildNode).replaceWith(frag);
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      splitWords(n);
    }
  });
}
const statement = $('[data-words]');
let words: HTMLElement[] = [];
if (statement) {
  splitWords(statement);
  words = $$('.wd', statement);
  if (reduce) words.forEach((w) => w.classList.add('on'));
}

let li = 0;
$$('[data-letters]').forEach((el) => {
  const ws = (el.textContent ?? '').trim().split(/\s+/);
  el.textContent = '';
  ws.forEach((word, wi) => {
    if (wi) el.appendChild(document.createTextNode(' '));
    const w = document.createElement('span');
    w.className = 'wrd';
    for (const ch of word) {
      const s = document.createElement('span');
      s.className = 'lt';
      s.style.setProperty('--i', String(li++));
      s.textContent = ch;
      w.appendChild(s);
    }
    el.appendChild(w);
  });
});

/* ---------------- reveal on scroll ---------------- */
function countUp(el: HTMLElement): void {
  const target = parseFloat(el.dataset.count ?? '0');
  if (reduce) {
    el.textContent = String(target);
    return;
  }
  const t0 = performance.now();
  const dur = 1500;
  const step = (t: number) => {
    const p = Math.min((t - t0) / dur, 1);
    el.textContent = String(Math.round(target * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(step);
  };
  el.textContent = '0';
  requestAnimationFrame(step);
}

const io = new IntersectionObserver(
  (entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      const el = en.target as HTMLElement;
      el.classList.add('in');
      $$('[data-count]', el).forEach(countUp);
      io.unobserve(el);
    });
  },
  { threshold: 0.14, rootMargin: '0px 0px -6% 0px' },
);
$$('[data-reveal], .join-title').forEach((el) => io.observe(el));

/* ---------------- googly eyes ---------------- */
const eyes = $$('.eye');
let lastMove = 0;
let pending = 0;
function lookAt(x: number, y: number): void {
  eyes.forEach((eye) => {
    const r = eye.getBoundingClientRect();
    if (r.bottom < -50 || r.top > innerHeight + 50) return;
    const dx = x - (r.left + r.width / 2);
    const dy = y - (r.top + r.height / 2);
    const a = Math.atan2(dy, dx);
    const d = Math.min(r.width * 0.2, Math.hypot(dx, dy) / 10);
    const pupil = eye.firstElementChild as HTMLElement | null;
    if (pupil) pupil.style.transform = `translate(${(Math.cos(a) * d).toFixed(2)}px, ${(Math.sin(a) * d).toFixed(2)}px)`;
  });
}
addEventListener(
  'pointermove',
  (e) => {
    lastMove = performance.now();
    if (pending || froggyOpen()) return;
    pending = requestAnimationFrame(() => {
      lookAt(e.clientX, e.clientY);
      pending = 0;
    });
  },
  { passive: true },
);
// wander when idle (and on touch devices)
setInterval(() => {
  if (reduce || document.hidden || froggyOpen() || performance.now() - lastMove < 2500) return;
  lookAt(Math.random() * innerWidth, Math.random() * innerHeight);
}, 1800);
// blink
const eyeGroups = $$('.eyes');
(function blinkLoop() {
  setTimeout(
    () => {
      if (!reduce && !document.hidden) {
        eyeGroups.forEach((g) => {
          g.classList.add('blink');
          setTimeout(() => g.classList.remove('blink'), 240);
        });
      }
      blinkLoop();
    },
    2600 + Math.random() * 3000,
  );
})();

/* ---------------- scroll-driven bits ---------------- */
const steps = $$('.step');
let ticking = false;
function onScroll(): void {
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
      s.style.setProperty('--stack', clamp((r.bottom - nr.top) / r.height, 0, 1).toFixed(3));
    });
  }
}
const requestTick = () => {
  if (!ticking) {
    ticking = true;
    requestAnimationFrame(onScroll);
  }
};
addEventListener('scroll', requestTick, { passive: true });
addEventListener('resize', requestTick);
onScroll();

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
    el.addEventListener('pointerleave', () => {
      el.style.removeProperty('--rx');
      el.style.removeProperty('--ry');
    });
  });
}

/* ---------------- step 03 countdown ---------------- */
const cd = $('#countdown');
if (cd) {
  let secs = 12 * 3600;
  const pad = (n: number) => String(n).padStart(2, '0');
  const render = () => {
    cd.textContent = `${pad((secs / 3600) | 0)}:${pad(((secs % 3600) / 60) | 0)}:${pad(secs % 60)}`;
  };
  render();
  setInterval(() => {
    secs = secs <= 0 ? 12 * 3600 : secs - 1;
    render();
  }, 1000);
}

/* ---------------- step 04 hearts ---------------- */
const clicked = $('#clicked');
if (clicked) {
  const mutual = must('.mutual', clicked);
  const txt = must('.mutual-txt', clicked);
  let mt: ReturnType<typeof setTimeout> | undefined;
  $$<HTMLButtonElement>('.heart', clicked).forEach((btn) => {
    btn.addEventListener('click', () => {
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      clearTimeout(mt);
      const picked = $$<HTMLButtonElement>('.heart[aria-pressed="true"]', clicked).map((b) => b.dataset.name ?? '');
      mutual.classList.remove('show');
      if (!picked.length) return;
      mt = setTimeout(() => {
        const who = picked.length === 1 ? picked[0] : `${picked.slice(0, -1).join(', ')} & ${picked[picked.length - 1]}`;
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
  if (reduce || !typing) {
    showAll();
  } else {
    const cio = new IntersectionObserver(
      async (entries) => {
        if (!entries[0]?.isIntersecting) return;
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
      },
      { threshold: 0.35 },
    );
    cio.observe(chat);
  }
}

/* ---------------- vibe check mini quiz ---------------- */
type Vibe = 'spark' | 'deep' | 'chill';
const QUIZ: Array<{ q: string; opts: Array<[emoji: string, label: string, vibe: Vibe]> }> = [
  { q: "friday night. you're…", opts: [['🪩', 'first on the dance floor', 'spark'], ['🗣️', 'deep convo in the corner', 'deep'], ['🍟', 'wherever the snacks are', 'chill']] },
  { q: 'your humour is…', opts: [['💀', 'unhinged memes only', 'spark'], ['🙃', 'dry & deadpan', 'deep'], ['😂', 'laughing before the punchline', 'chill']] },
  { q: "pick tonight's plan:", opts: [['🥂', 'drinks, then the after-party', 'spark'], ['☕', 'chai and a three-hour talk', 'deep'], ['🍝', 'big dinner, bigger dessert debate', 'chill']] },
];
const RESULTS: Record<Vibe, { emo: string; name: string; desc: string }> = {
  spark: { emo: '🪩', name: 'the spark', desc: "you get the table talking. we'd seat you with people who match the energy — and keep up." },
  deep: { emo: '🌙', name: 'the deep-talker', desc: "you skip the small talk. we'd find you five people who actually want the 2am conversation." },
  chill: { emo: '🍟', name: 'the comfort pick', desc: "everyone's favourite seat. we'd build a table that feels like you've known them for years." },
};
const stage = $('#quizStage');
const qCount = $('#qCount');
const qDots = $$('.q-dots i');
let answers: Vibe[] = [];
let interacted = false;

function renderQ(i: number): void {
  const item = QUIZ[i];
  if (!stage || !item) return;
  stage.innerHTML = `<div class="q-anim"><p class="q-title">${item.q}</p><div class="q-opts">${item.opts
    .map((o) => `<button class="q-opt" type="button" data-k="${o[2]}"><span class="emo" aria-hidden="true">${o[0]}</span>${o[1]}</button>`)
    .join('')}</div></div>`;
  if (qCount) qCount.textContent = `${i + 1} / ${QUIZ.length}`;
  qDots.forEach((d, k) => d.classList.toggle('on', k <= i));
  $$<HTMLButtonElement>('.q-opt', stage).forEach((b) => b.addEventListener('click', () => pick(b, i)));
  if (interacted) $('.q-opt', stage)?.focus({ preventScroll: true });
}
function pick(btn: HTMLButtonElement, i: number): void {
  if (!stage) return;
  interacted = true;
  if (stage.dataset.busy) return;
  stage.dataset.busy = '1';
  btn.classList.add('picked');
  answers[i] = btn.dataset.k as Vibe;
  setTimeout(
    () => {
      delete stage.dataset.busy;
      if (i + 1 < QUIZ.length) renderQ(i + 1);
      else renderResult();
    },
    reduce ? 50 : 380,
  );
}
function renderResult(): void {
  if (!stage) return;
  const tally: Partial<Record<Vibe, number>> = {};
  answers.forEach((k) => (tally[k] = (tally[k] ?? 0) + 1));
  const best = Math.max(...Object.values(tally));
  const key = [...answers].reverse().find((k) => tally[k] === best) ?? 'chill';
  const r = RESULTS[key];
  stage.innerHTML = `<div class="q-result q-anim">
      <span class="q-emo" aria-hidden="true">${r.emo}</span>
      <p class="q-kick">your table energy</p>
      <p class="q-name">${r.name}</p>
      <p class="q-desc">${r.desc}</p>
      <div class="q-actions">
        <a class="pill pill-neon" href="#join" data-froggy="mini-quiz">save my seat <svg class="ic"><use href="#i-arrow"/></svg></a>
        <button class="q-retake" type="button">retake</button>
      </div>
    </div>`;
  if (qCount) qCount.textContent = 'done ✱';
  qDots.forEach((d) => d.classList.add('on'));
  $('.q-retake', stage)?.addEventListener('click', () => {
    answers = [];
    renderQ(0);
  });
  const name = $('.q-name', stage);
  if (name) burstFrom(name, 50);
}
if (stage) renderQ(0);

/* ---------------- save my seat → Froggy ---------------- */
// Every [data-froggy] CTA (nav, menu, ticket, join, footer, city list, mini-quiz result) opens the
// chat; their href="#join" stays as the no-JS fallback.
initFroggyLauncher();

/* ---------------- easter eggs ---------------- */
// eslint-disable-next-line no-console -- the console easter egg is the point
console.log('%cyou found the kitchen 👀', 'background:#FFE903;color:#0B0B0C;font-weight:800;font-size:14px;padding:6px 14px;border-radius:100px');
let typed = '';
addEventListener('keydown', (e) => {
  const active = document.activeElement;
  if (e.key.length !== 1 || froggyOpen() || (active && /input|select|textarea/i.test(active.tagName))) return;
  typed = (typed + e.key.toLowerCase()).slice(-5);
  if (typed === 'table') {
    typed = '';
    confetti(innerWidth / 2, innerHeight / 2, 120);
    toast('a table for you, specially 🍽️');
  }
});
let logoClicks = 0;
must('#logo').addEventListener('click', (e) => {
  logoClicks += 1;
  if (logoClicks >= 5) {
    logoClicks = 0;
    confetti(e.clientX, e.clientY, 90);
  }
});
$('#bigmark')?.addEventListener('click', (e) => confetti(e.clientX, e.clientY, 40));

/* ---------------- banners + FAQ from hq (once idle; the static HTML stays if this fails) ---------------- */
loadSiteContent('landing');
