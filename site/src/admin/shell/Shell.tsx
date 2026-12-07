/** The frame around every hq page: sidebar, top bar (search, city, test mode, you), content. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ROLE_INFO } from '@shared/admin-perms.ts';
import froggyHead from '../../../assets/img/froggy/froggy-head-128.webp';
import { useQuery } from '../query.ts';
import { route } from '../router.ts';
import { api, can, city, me, services, setCity, testMode } from '../session.ts';
import { Kbd, Toaster } from '../ui/core.tsx';
import { Icon } from '../ui/icons.tsx';
import { Menu } from '../ui/overlay.tsx';
import { NAV } from './nav.ts';
import { Palette } from './Palette.tsx';

export function Shell({ children }: { children: ComponentChildren }) {
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const r = route.value;
  const here = r.parts[0] ?? '';
  const nav = NAV.filter((n) => can(n.perm));
  const cities = useQuery('cities', () => api().cities.list());
  const staff = me.value!.staff;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]');
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setDrawer(false), [r.path]);

  let lastSection = '';
  return (
    <div class={`shell${drawer ? ' nav-open' : ''}`}>
      <a class="skip" href="#main">skip to content</a>
      <aside class="side" aria-label="hq">
        <a class="brand" href="#/">
          <img src={froggyHead} alt="" width={34} height={34} />
          <span class="brand-text">whoShowz <b>hq</b></span>
        </a>
        <nav class="side-nav" aria-label="sections">
          {nav.map((n) => {
            const head = n.section !== lastSection ? n.section : null;
            lastSection = n.section;
            const active = here === n.match;
            return (
              <div key={n.path}>
                {head ? <p class="side-section">{head}</p> : null}
                <a class={`side-link${active ? ' is-active' : ''}`} href={`#${n.path}`} aria-current={active ? 'page' : undefined} title={n.label}>
                  <Icon name={n.icon} size={19} />
                  <span class="side-label">{n.label}</span>
                </a>
              </div>
            );
          })}
        </nav>
        <div class="side-foot">
          <span class="side-role" title={ROLE_INFO[staff.role].blurb}>
            <Icon name="shield" size={15} /> <span class="side-label">{staff.role}</span>
          </span>
        </div>
      </aside>
      <button type="button" class="scrim" aria-label="close menu" tabIndex={-1} onClick={() => setDrawer(false)} />

      <div class="frame">
        <header class="top">
          <button type="button" class="icon-btn top-menu" aria-label="menu" aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>
            <Icon name="menu" />
          </button>
          <button type="button" class="top-search" onClick={() => setPalette(true)}>
            <Icon name="search" size={16} />
            <span>search people, events, payments…</span>
            <Kbd>⌘K</Kbd>
          </button>
          <div class="top-side">
            {testMode.value ? <span class="test-badge" title="Razorpay is using test keys: no real money moves">test mode</span> : null}
            {services().backend.kind === 'mock' ? <span class="test-badge is-mock" title="in-browser demo data">demo data</span> : null}
            <label class="city-switch">
              <span class="sr-only">city</span>
              <Icon name="globe" size={15} />
              <select class="input select input-sm" value={city.value ?? ''} onChange={(e) => setCity(e.currentTarget.value || null)}>
                <option value="">all cities</option>
                {(cities.data ?? []).map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
              </select>
            </label>
            <Menu
              label="your account"
              buttonLabel={staff.email?.split('@')[0] ?? 'you'}
              items={[
                { label: `${staff.email ?? ''} · ${staff.role}`, icon: 'user', onSelect: () => undefined, disabled: true },
                { label: 'sign out', icon: 'logout', onSelect: () => void services().backend.signOut() },
              ]}
            />
          </div>
        </header>
        <main id="main" class="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} nav={nav} />
      <Toaster />
    </div>
  );
}
