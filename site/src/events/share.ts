/** "send to the group chat": the native share sheet, else WhatsApp (India's group chat). */
export type ShareResult = 'shared' | 'whatsapp' | 'cancelled';

export function whatsappUrl(text: string, url: string): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`;
}

export async function shareLink(o: { title: string; text: string; url: string }): Promise<ShareResult> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share(o);
      return 'shared';
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return 'cancelled';
      // NotAllowedError etc.: fall through to WhatsApp
    }
  }
  window.open(whatsappUrl(o.text, o.url), '_blank', 'noopener');
  return 'whatsapp';
}
