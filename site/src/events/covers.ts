/**
 * Card covers: the event's own cover_url, else the category's cover (set in hq), else the bundled
 * cover for a built-in format (scripts/build-event-covers.mjs), else dinner's.
 */
import type { BuiltinFormat, EventFormat } from '@shared/rules.ts';
import { formatInfo } from './copy.ts';
import activity480 from '../../assets/img/events/activity-480.webp';
import activity800 from '../../assets/img/events/activity-800.webp';
import afterParty480 from '../../assets/img/events/after_party-480.webp';
import afterParty800 from '../../assets/img/events/after_party-800.webp';
import cafe480 from '../../assets/img/events/cafe-480.webp';
import cafe800 from '../../assets/img/events/cafe-800.webp';
import dinner480 from '../../assets/img/events/dinner-480.webp';
import dinner800 from '../../assets/img/events/dinner-800.webp';
import drinks480 from '../../assets/img/events/drinks-480.webp';
import drinks800 from '../../assets/img/events/drinks-800.webp';

const COVERS: Record<BuiltinFormat, [string, string]> = {
  dinner: [dinner480, dinner800],
  drinks: [drinks480, drinks800],
  cafe: [cafe480, cafe800],
  activity: [activity480, activity800],
  after_party: [afterParty480, afterParty800],
};

export interface Cover {
  src: string;
  srcset: string | null;
}

export function coverFor(e: { format: EventFormat; coverUrl: string | null }): Cover {
  if (e.coverUrl) return { src: e.coverUrl, srcset: null };
  const categoryCover = formatInfo(e.format).coverUrl;
  if (categoryCover) return { src: categoryCover, srcset: null };
  const [small, large] = COVERS[e.format as BuiltinFormat] ?? COVERS.dinner;
  return { src: small, srcset: `${small} 480w, ${large} 800w` };
}
