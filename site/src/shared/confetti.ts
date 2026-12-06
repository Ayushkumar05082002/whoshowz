import { reducedMotion } from './dom.ts';

const COLORS = ['#F4F83A', '#1B9FF5', '#FFFFFF', '#0B0B0C', '#E4EA12'];

interface Bit {
  el: HTMLElement;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  vr: number;
  life: number;
}

/**
 * Confetti burst from (x, y) in viewport coordinates. `host` defaults to <body>; pass an open
 * modal <dialog> so the pieces render in the top layer above it.
 */
export function confetti(x: number, y: number, n = 60, host: HTMLElement = document.body): void {
  if (reducedMotion()) return;
  const bits: Bit[] = [];
  for (let k = 0; k < n; k++) {
    const el = document.createElement('i');
    el.className = 'cf';
    el.setAttribute('aria-hidden', 'true');
    const s = 6 + Math.random() * 8;
    el.style.width = `${s}px`;
    el.style.height = `${s * (0.4 + Math.random() * 0.6)}px`;
    el.style.background = COLORS[(Math.random() * COLORS.length) | 0] ?? '#F4F83A';
    host.appendChild(el);
    const a = Math.random() * Math.PI * 2;
    const v = 5 + Math.random() * 9;
    bits.push({ el, x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 7, r: Math.random() * 360, vr: -14 + Math.random() * 28, life: 1 });
  }
  let last = performance.now();
  const tick = (t: number) => {
    const dt = Math.min((t - last) / 16.667, 3);
    last = t;
    let alive = false;
    for (const b of bits) {
      if (b.life <= 0) continue;
      b.vy += 0.42 * dt;
      b.vx *= 0.985;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.r += b.vr * dt;
      b.life -= 0.0085 * dt;
      if (b.life <= 0 || b.y > innerHeight + 40) {
        b.life = 0;
        b.el.remove();
        continue;
      }
      alive = true;
      b.el.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${b.r}deg)`;
      b.el.style.opacity = String(Math.min(1, b.life * 1.6));
    }
    if (alive) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export function burstFrom(el: Element, n?: number, host?: HTMLElement): void {
  const r = el.getBoundingClientRect();
  confetti(r.left + r.width / 2, r.top + r.height / 2, n, host);
}
