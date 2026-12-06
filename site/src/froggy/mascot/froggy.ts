/**
 * Froggy, the mascot. One illustration, brought to life with layers:
 *   body moves (Web Animations, transform only) · eyelids painted in his skin tone (blink, wink,
 *   squint, sleepy) · eye overlays (hearts, stars, dizzy) · wearables (hats, glasses, headphones,
 *   chai) · floating particles · comic bursts · and the tongue-catches-a-fly gag.
 * Everything respects prefers-reduced-motion (no travel, just fades).
 */
import frog480png from '../../../assets/img/froggy/froggy-480.png';
import frog480 from '../../../assets/img/froggy/froggy-480.webp';
import frog768 from '../../../assets/img/froggy/froggy-768.webp';
import { h, reducedMotion } from '../../shared/dom.ts';
import { MOVES, resolveAction, type ACTIONS, type Lids, type Move } from './actions.ts';
import { EYE_D, EYE_L, EYE_R, FLY_SPOT, MOUTH_CORNER } from './geometry.ts';
import { BURST, EYE_FX, FLOATS, FLY, WEARABLES, type EyeFx, type FloatKind, type Wearable } from './props.ts';

export const FROG_SOURCES = { webp480: frog480, webp768: frog768, png480: frog480png };

const pct = (n: number) => `${n}%`;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pickOne = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)]!;

export interface FroggyOptions {
  /** Called when someone pokes (clicks/taps) Froggy, with the running count. */
  onPoke?: (count: number) => void;
  /** Accessible label for the poke button. */
  pokeLabel?: string;
}

export class Froggy {
  readonly el: HTMLElement;
  private readonly mover: HTMLElement;
  private readonly lean: HTMLElement;
  private readonly breathe: HTMLElement;
  private readonly lids: [HTMLElement, HTMLElement];
  private readonly eyeFx: [HTMLElement, HTMLElement];
  private readonly wearLayer: HTMLElement;
  private readonly fx: HTMLElement;
  private moveAnim: Animation | null = null;
  private wearing: { name: Wearable; el: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;
  private eyeFxTimer: ReturnType<typeof setTimeout> | undefined;
  private lidBusyUntil = 0;
  private lastAction = 0;
  private active = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private pokes = 0;
  private gagRunning = false;

  constructor(private readonly opts: FroggyOptions = {}) {
    const img = h('img', {
      class: 'fm-img',
      attrs: {
        src: frog480png,
        srcset: `${frog480} 480w, ${frog768} 768w`,
        sizes: '(min-width: 900px) 380px, 220px',
        width: 480,
        height: 720,
        alt: '',
        draggable: 'false',
        decoding: 'async',
      },
    });

    const eye = (pos: { x: number; y: number }, side: string) =>
      h('span', { class: `fm-eye fm-eye-${side}`, style: { left: pct(pos.x), top: pct(pos.y), width: pct(EYE_D) } }, h('i', { class: 'fm-lid' }));
    const eyeL = eye(EYE_L, 'l');
    const eyeR = eye(EYE_R, 'r');
    const fxSlot = (pos: { x: number; y: number }) =>
      h('span', { class: 'fm-eyefx', style: { left: pct(pos.x), top: pct(pos.y), width: pct(EYE_D * 1.18) } });
    this.eyeFx = [fxSlot(EYE_L), fxSlot(EYE_R)];
    this.lids = [eyeL.firstElementChild as HTMLElement, eyeR.firstElementChild as HTMLElement];
    this.wearLayer = h('div', { class: 'fm-wear' });

    this.breathe = h('div', { class: 'fm-breathe' }, img, eyeL, eyeR, ...this.eyeFx, this.wearLayer);
    this.lean = h('div', { class: 'fm-lean' }, this.breathe);
    this.mover = h('div', { class: 'fm-move' }, this.lean);
    this.fx = h('div', { class: 'fm-fx', attrs: { 'aria-hidden': 'true' } });
    const poke = h('button', {
      class: 'fm-poke',
      attrs: { type: 'button', 'aria-label': opts.pokeLabel ?? 'poke froggy' },
      on: { click: () => this.poke() },
    });
    this.el = h('div', { class: 'fm' }, this.mover, this.fx, poke);
  }

  /* ------------------------------------------------------------ lifecycle */

  /** Starts idle life (breathing, blinking, little idle bits). */
  start(): void {
    if (this.active) return;
    this.active = true;
    this.el.classList.add('is-live');
    this.scheduleBlink();
    this.scheduleIdle();
  }

  stop(): void {
    this.active = false;
    this.el.classList.remove('is-live');
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private later(fn: () => void, ms: number): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  private scheduleBlink(): void {
    this.later(() => {
      if (!this.active) return;
      if (!document.hidden) this.blink(Math.random() < 0.18);
      this.scheduleBlink();
    }, rnd(2400, 5600));
  }

  private scheduleIdle(): void {
    this.later(() => {
      if (!this.active) return;
      if (!document.hidden && performance.now() - this.lastAction > 6000) {
        const r = Math.random();
        if (r < 0.28) void this.tongueGag();
        else if (r < 0.55) void this.move('tilt');
        else if (r < 0.75) void this.move('nod');
        else this.blink(true);
      }
      this.scheduleIdle();
    }, rnd(8000, 14000));
  }

  /* --------------------------------------------------------------- actions */

  /** Plays an action by id (unknown ids hop). Resolves when the body move ends. */
  async play(id: string | null | undefined): Promise<void> {
    const a = resolveAction(id);
    this.lastAction = performance.now();
    if (a.tongue) {
      await this.tongueGag();
      return;
    }
    if (a.wear) this.wear(a.wear, a.hold ?? 3600);
    if (a.lids) this.setLids(a.lids, a.hold ?? 1500);
    if (a.eyeFx) this.showEyeFx(a.eyeFx, a.hold ?? 1800);
    if (a.float) this.floats(a.float);
    if (a.burst) this.burst(pickOne(a.burst));
    if (a.move) await this.move(a.move);
  }

  /** Runs a body move; interrupts the current one. */
  move(name: Move): Promise<void> {
    const m = MOVES[name];
    this.moveAnim?.cancel();
    if (reducedMotion() && name !== 'enter') return Promise.resolve();
    if (reducedMotion()) {
      // entrance without travel
      this.moveAnim = this.mover.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
      return this.moveAnim.finished.then(() => undefined, () => undefined);
    }
    this.mover.style.transformOrigin = m.origin ?? '50% 100%';
    this.moveAnim = this.mover.animate(m.frames, { duration: m.ms, easing: m.easing ?? 'cubic-bezier(.2,.8,.2,1)' });
    return this.moveAnim.finished.then(
      () => undefined,
      () => undefined,
    );
  }

  enter(): Promise<void> {
    return this.move('enter');
  }

  blink(double = false): void {
    if (performance.now() < this.lidBusyUntil) return;
    const frames: Keyframe[] = [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)', offset: 0.45 }, { transform: 'scaleY(0)' }];
    for (const lid of this.lids) {
      const a = lid.animate(frames, { duration: 170, easing: 'ease-in-out' });
      if (double) a.finished.then(() => lid.animate(frames, { duration: 170, delay: 90, easing: 'ease-in-out' })).catch(() => {});
    }
  }

  private setLids(kind: Lids, hold: number): void {
    const level = { wink: 1, squint: 0.55, sleepy: 0.62, sad: 0.38 }[kind];
    const targets = kind === 'wink' ? [this.lids[1]] : this.lids;
    const ms = kind === 'wink' ? 520 : hold;
    this.lidBusyUntil = performance.now() + ms + 200;
    for (const lid of targets) {
      lid.animate(
        [
          { transform: 'scaleY(0)' },
          { transform: `scaleY(${level})`, offset: 0.12 },
          { transform: `scaleY(${level})`, offset: 0.88 },
          { transform: 'scaleY(0)' },
        ],
        { duration: ms, easing: 'ease-in-out' },
      );
    }
  }

  private showEyeFx(kind: EyeFx, hold: number): void {
    clearTimeout(this.eyeFxTimer);
    for (const slot of this.eyeFx) {
      slot.innerHTML = EYE_FX[kind];
      slot.classList.remove('out');
      slot.classList.add('on', `fx-${kind}`);
    }
    this.eyeFxTimer = setTimeout(() => {
      for (const slot of this.eyeFx) {
        slot.classList.add('out');
        slot.classList.remove('on');
        setTimeout(() => {
          slot.className = 'fm-eyefx';
          slot.innerHTML = '';
        }, 260);
      }
    }, hold);
  }

  /** Puts on a wearable for `ms` (replacing whatever he had on). */
  wear(name: Wearable, ms = 3600): void {
    if (this.wearing) {
      clearTimeout(this.wearing.timer);
      const old = this.wearing.el;
      old.classList.add('out');
      setTimeout(() => old.remove(), 300);
    }
    const w = WEARABLES[name];
    const el = h('span', {
      class: `fm-prop fm-prop-${name}`,
      style: {
        left: pct(w.box.x),
        top: pct(w.box.y),
        width: pct(w.box.w),
        '--ax': pct(w.box.ax),
        '--ay': pct(w.box.ay),
        '--rot': `${w.box.rot}deg`,
      },
    });
    el.innerHTML = w.svg;
    this.wearLayer.append(el);
    const timer = setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
      if (this.wearing?.el === el) this.wearing = null;
    }, ms);
    this.wearing = { name, el, timer };
  }

  /** Floating particles around his head. Emoji strings work too (e.g. '📍'). */
  floats(kind: FloatKind | FloatKind[] | string, count?: number): void {
    const kinds = Array.isArray(kind) ? kind : [kind];
    const n = count ?? (kinds.length > 1 ? 4 : 3);
    for (let i = 0; i < n; i++) {
      const k = kinds[i % kinds.length]!;
      const isSvg = k in FLOATS;
      const el = h('span', { class: `fm-float${isSvg ? '' : ' is-emoji'}` });
      if (isSvg) el.innerHTML = FLOATS[k as FloatKind];
      else el.textContent = k;
      const left = i % 2 ? rnd(72, 96) : rnd(4, 28);
      el.style.left = pct(left);
      el.style.top = pct(rnd(-2, 14));
      this.fx.append(el);
      const drift = (left > 50 ? 1 : -1) * rnd(6, 22);
      const anim = reducedMotion()
        ? el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: 1400 })
        : el.animate(
            [
              { transform: 'translate(-50%, 0) scale(.4) rotate(0deg)', opacity: 0 },
              { transform: `translate(calc(-50% + ${drift * 0.3}px), -18px) scale(1) rotate(${drift / 3}deg)`, opacity: 1, offset: 0.2 },
              { transform: `translate(calc(-50% + ${drift}px), -90px) scale(.9) rotate(${drift}deg)`, opacity: 0 },
            ],
            { duration: rnd(1300, 1800), delay: i * 140, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' },
          );
      anim.finished.then(() => el.remove(), () => el.remove());
    }
  }

  /** A comic starburst with a word ("BOING!"). */
  burst(word: string): void {
    const el = h('span', { class: 'fm-burst' }, h('span', { class: 'fm-burst-word', text: word }));
    el.insertAdjacentHTML('afterbegin', BURST);
    el.style.setProperty('--tilt', `${rnd(-12, 8).toFixed(1)}deg`);
    this.fx.querySelector('.fm-burst')?.remove();
    this.fx.append(el);
    const anim = reducedMotion()
      ? el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1300 })
      : el.animate(
          [
            { transform: 'translate(-50%,-50%) rotate(var(--tilt)) scale(0)', opacity: 0 },
            { transform: 'translate(-50%,-50%) rotate(var(--tilt)) scale(1.18)', opacity: 1, offset: 0.14 },
            { transform: 'translate(-50%,-50%) rotate(var(--tilt)) scale(1)', opacity: 1, offset: 0.26 },
            { transform: 'translate(-50%,-50%) rotate(var(--tilt)) scale(1)', opacity: 1, offset: 0.82 },
            { transform: 'translate(-50%,-60%) rotate(var(--tilt)) scale(.7)', opacity: 0 },
          ],
          { duration: 1350, easing: 'ease-out' },
        );
    anim.finished.then(() => el.remove(), () => el.remove());
  }

  /** The signature gag: a fly buzzes in, the tongue snaps out, gulp. */
  async tongueGag(): Promise<void> {
    if (this.gagRunning || reducedMotion()) return;
    this.gagRunning = true;
    this.lastAction = performance.now();
    try {
      const box = this.fx.getBoundingClientRect();
      if (box.width < 40) return;
      const target = FLY_SPOT;
      const MOUTH = MOUTH_CORNER;
      const fly = h('span', { class: 'fm-fly', style: { left: pct(target.x), top: pct(target.y) } });
      fly.innerHTML = FLY;
      this.fx.append(fly);
      const buzz = fly.animate(
        [
          { transform: 'translate(220%, -160%) rotate(-10deg)' },
          { transform: 'translate(40%, 60%) rotate(8deg)', offset: 0.3 },
          { transform: 'translate(-120%, -80%) rotate(-12deg)', offset: 0.55 },
          { transform: 'translate(60%, -40%) rotate(10deg)', offset: 0.8 },
          { transform: 'translate(-50%, -50%) rotate(0deg)' },
        ],
        { duration: 1700, easing: 'ease-in-out', fill: 'forwards' },
      );
      this.setLids('squint', 1700);
      await buzz.finished;

      const mx = (MOUTH.x / 100) * box.width;
      const my = (MOUTH.y / 100) * box.height;
      const fx = (target.x / 100) * box.width;
      const fy = (target.y / 100) * box.height;
      const len = Math.hypot(fx - mx, fy - my);
      const angle = (Math.atan2(fy - my, fx - mx) * 180) / Math.PI;
      const tongue = h('span', {
        class: 'fm-tongue',
        style: { left: pct(MOUTH.x), top: pct(MOUTH.y), width: `${len}px`, '--angle': `${angle}deg` },
      });
      this.fx.append(tongue);
      const lick = tongue.animate(
        [
          { transform: `rotate(${angle}deg) scaleX(0)` },
          { transform: `rotate(${angle}deg) scaleX(1)`, offset: 0.4 },
          { transform: `rotate(${angle}deg) scaleX(1)`, offset: 0.5 },
          { transform: `rotate(${angle}deg) scaleX(0)` },
        ],
        { duration: 520, easing: 'cubic-bezier(.5,0,.3,1)' },
      );
      setTimeout(() => {
        buzz.cancel();
        fly.animate(
          [
            { transform: 'translate(-50%,-50%)', left: pct(target.x), top: pct(target.y), opacity: 1 },
            { transform: 'translate(-50%,-50%) scale(.6)', left: pct(MOUTH.x), top: pct(MOUTH.y), opacity: 0 },
          ],
          { duration: 230, easing: 'ease-in', fill: 'forwards' },
        );
      }, 230);
      await lick.finished;
      tongue.remove();
      fly.remove();
      void this.move('gulp');
      this.burst(pickOne(['YUM!', 'GULP', 'SNACK!']));
    } finally {
      this.gagRunning = false;
    }
  }

  /** Leans a little toward the pointer (viewport coords). */
  lookAt(x: number, y: number): void {
    if (reducedMotion()) return;
    const r = this.el.getBoundingClientRect();
    if (!r.width) return;
    const dx = (x - (r.left + r.width / 2)) / Math.max(innerWidth / 2, 1);
    const dy = (y - (r.top + r.height * 0.15)) / Math.max(innerHeight, 1);
    this.lean.style.setProperty('--lean', `${Math.max(-1, Math.min(1, dx)) * 3.5}deg`);
    this.lean.style.setProperty('--lean-y', `${Math.max(-1, Math.min(1, dy)) * 1.5}%`);
  }

  private poke(): void {
    this.pokes += 1;
    this.opts.onPoke?.(this.pokes);
    if (this.pokes % 7 === 0) {
      void this.play('crown');
      this.later(() => void this.move('backflip'), 650);
      return;
    }
    const options: Array<keyof typeof ACTIONS> = ['laugh', 'shock', 'dizzy', 'wink', 'double_hop', 'love', 'nervous', 'tongue'];
    void this.play(pickOne(options));
  }
}
