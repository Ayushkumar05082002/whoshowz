/**
 * The conversation: Froggy's comic speech bubbles (typing dots → words pop in) and the user's
 * neon "me" bubbles. Screen readers get Froggy's lines through a polite role="log"; the current
 * question is a focusable heading instead.
 */
import { h, plain, reducedMotion, rich, wait } from '../../shared/dom.ts';

/** Lets a newer step cancel an older step's still-typing sequence. */
export interface Token {
  cancelled: boolean;
}

const LOG_MAX = 40;
let promptSeq = 0;

function wordify(frag: DocumentFragment): DocumentFragment {
  let i = 0;
  const walk = (node: Node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        const out = document.createDocumentFragment();
        for (const part of (child.textContent ?? '').split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) out.append(part);
          else out.append(h('span', { class: 'fg-w', text: part, style: { '--i': String(i++) } }));
        }
        child.replaceWith(out);
      } else {
        walk(child);
      }
    }
  };
  walk(frag);
  return frag;
}

export class Thread {
  constructor(
    readonly el: HTMLElement,
    private readonly log: HTMLElement,
  ) {}

  /** Clears the thread (the previous step's bubbles slide away). */
  clear(): void {
    for (const b of [...this.el.children]) b.remove();
  }

  /** Mirrors a line into the screen-reader log (polite). */
  announce(text: string): void {
    this.log.append(h('p', { text: plain(text) }));
    while (this.log.childElementCount > LOG_MAX) this.log.firstElementChild?.remove();
  }

  /**
   * Froggy says something. Shows typing dots for a beat, then the words pop in.
   * `prompt` makes it the step's heading (focusable, labelled) instead of a log line.
   * Resolves with the bubble, or null if the step was abandoned meanwhile.
   */
  async froggy(text: string, token: Token, opts: { prompt?: boolean; small?: boolean; typing?: boolean } = {}): Promise<HTMLElement | null> {
    if (token.cancelled || !text) return null;
    const reduced = reducedMotion();
    const typingMs = reduced || opts.typing === false ? 0 : Math.min(1000, 320 + plain(text).length * 11);

    const bubble = h('div', { class: `fg-bubble fg-froggy${opts.prompt ? ' fg-prompt' : ''}${opts.small ? ' fg-small' : ''}` });
    if (typingMs) {
      bubble.classList.add('is-typing');
      bubble.append(h('span', { class: 'fg-dots', attrs: { 'aria-hidden': 'true' } }, h('i'), h('i'), h('i')));
      bubble.setAttribute('aria-hidden', 'true');
      this.el.append(bubble);
      this.scroll(bubble);
      await wait(typingMs);
      if (token.cancelled) {
        bubble.remove();
        return null;
      }
      bubble.replaceChildren();
      bubble.classList.remove('is-typing');
    } else {
      this.el.append(bubble);
    }

    const body = wordify(rich(text));
    if (opts.prompt) {
      const id = `fg-q-${++promptSeq}`;
      bubble.removeAttribute('aria-hidden');
      bubble.append(h('h3', { class: 'fg-q', attrs: { id, tabindex: -1 } }, body));
      bubble.dataset.promptId = id;
    } else {
      bubble.setAttribute('aria-hidden', 'true');
      bubble.append(h('p', {}, body));
      this.announce(text);
    }
    bubble.classList.add('is-in');
    this.scroll(bubble);
    if (!reduced) await wait(Math.min(700, 120 + bubble.querySelectorAll('.fg-w').length * 30));
    return token.cancelled ? null : bubble;
  }

  /** The user's answer, as a neon bubble on the right. */
  me(text: string): HTMLElement {
    const bubble = h('div', { class: 'fg-bubble fg-me is-in', attrs: { 'aria-hidden': 'true' } }, rich(text));
    this.el.append(bubble);
    this.scroll(bubble);
    return bubble;
  }

  /** Any custom block (chapter card, result card) in the flow of the thread. */
  block(node: HTMLElement): HTMLElement {
    node.classList.add('is-in');
    this.el.append(node);
    this.scroll(node);
    return node;
  }

  /** Keeps a new bubble in view by scrolling the chat panel only (never the dialog or page). */
  private scroll(node: HTMLElement): void {
    requestAnimationFrame(() => {
      const chat = this.el.closest<HTMLElement>('.fg-chat');
      if (!chat || !node.isConnected) return;
      const bottom = offsetIn(chat, node) + node.offsetHeight + 16;
      if (bottom > chat.scrollTop + chat.clientHeight) {
        chat.scrollTo({ top: bottom - chat.clientHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
      }
    });
  }
}

/** `el`'s top edge in `scroller`'s scrolled content coordinates. */
export function offsetIn(scroller: HTMLElement, el: HTMLElement): number {
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}
