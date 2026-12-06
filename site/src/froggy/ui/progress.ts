/** Lily-pad progress: a track, a neon fill and Froggy's head hopping along it. */
import frogHead from '../../../assets/img/froggy/froggy-head-128.webp';
import { h } from '../../shared/dom.ts';

export class Progress {
  readonly el: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly marker: HTMLElement;
  private readonly pads: HTMLElement[] = [];
  private last = -1;

  /** `checkpoints`: where the lily pads sit (0..1), e.g. chapter starts + basics + finish. */
  constructor(checkpoints: number[] = [0.25, 0.5, 0.75, 1]) {
    this.fill = h('span', { class: 'fg-prog-fill' });
    this.marker = h('span', { class: 'fg-prog-frog' }, h('img', { attrs: { src: frogHead, alt: '', width: 128, height: 128, decoding: 'async' } }));
    const track = h('span', { class: 'fg-prog-track' }, this.fill);
    for (const c of checkpoints) {
      const pad = h('span', { class: 'fg-prog-pad', style: { left: `${c * 100}%` } });
      this.pads.push(pad);
      track.append(pad);
    }
    track.append(this.marker);
    this.el = h('div', {
      class: 'fg-prog',
      attrs: { role: 'progressbar', 'aria-label': 'your progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 },
    }, track);
  }

  setCheckpoints(points: number[]): void {
    this.pads.forEach((p, i) => {
      const c = points[i];
      p.hidden = c == null;
      if (c != null) p.style.left = `${c * 100}%`;
    });
  }

  set(value: number, text?: string): void {
    const v = Math.max(0, Math.min(1, value));
    this.el.style.setProperty('--p', String(v));
    this.el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    if (text) this.el.setAttribute('aria-valuetext', text);
    else this.el.removeAttribute('aria-valuetext');
    for (const pad of this.pads) pad.classList.toggle('is-reached', parseFloat(pad.style.left) / 100 <= v + 1e-6);
    if (v > this.last && this.last >= 0) {
      this.marker.classList.remove('hop');
      void this.marker.offsetWidth;
      this.marker.classList.add('hop');
    }
    this.last = v;
  }
}
