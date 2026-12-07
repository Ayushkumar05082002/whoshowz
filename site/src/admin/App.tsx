/** hq: sign-in gate, then the shell and the page for the current route. */
import { useEffect, useState } from 'preact/hooks';
import type { Permission } from '@shared/admin-perms.ts';
import type { AuthState } from './backend.ts';
import { errorText } from './format.ts';
import { Analytics } from './pages/Analytics.tsx';
import { Bookings } from './pages/Bookings.tsx';
import { Content } from './pages/Content.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { EventDetail } from './pages/events/Detail.tsx';
import { EventEditor } from './pages/events/Editor.tsx';
import { EventsList } from './pages/events/List.tsx';
import { Messages } from './pages/Messages.tsx';
import { People } from './pages/People.tsx';
import { Person } from './pages/Person.tsx';
import { Payments } from './pages/Payments.tsx';
import { PodBoard } from './pages/pods/Board.tsx';
import { PodsList } from './pages/pods/List.tsx';
import { Settings } from './pages/Settings.tsx';
import { Venues } from './pages/Venues.tsx';
import { clearQueries } from './query.ts';
import { route } from './router.ts';
import { api, can, me, services } from './session.ts';
import { Shell } from './shell/Shell.tsx';
import { SignIn } from './shell/SignIn.tsx';
import { Button, EmptyState } from './ui/core.tsx';

type Stage =
  | { kind: 'loading' }
  | { kind: 'signin'; auth: AuthState | null }
  | { kind: 'ready' }
  | { kind: 'no_access'; email: string | null }
  | { kind: 'suspended' }
  | { kind: 'error'; error: unknown };

function Gate({ title, children }: { title: string; children: preact.ComponentChildren }) {
  return (
    <main class="signin">
      <div class="signin-card">
        <EmptyState title={title}>{children}</EmptyState>
        <Button class="btn-block" onClick={() => void services().backend.signOut().then(() => location.reload())}>sign out</Button>
      </div>
    </main>
  );
}

function Forbidden() {
  return <EmptyState title="your role can't open this page">ask an owner or admin if you need it.</EmptyState>;
}

function Page() {
  const r = route.value;
  const [a, b, c] = r.parts;
  const guard = (perm: Permission, el: preact.JSX.Element) => (can(perm) ? el : <Forbidden />);
  switch (a) {
    case undefined:
      return guard('dashboard.read', <Dashboard />);
    case 'analytics':
      return guard('analytics.read', <Analytics />);
    case 'events':
      if (b === 'new') return guard('events.write', <EventEditor id={null} />);
      if (b && c === 'edit') return guard('events.write', <EventEditor id={b} />);
      if (b) return guard('events.read', <EventDetail id={b} />);
      return guard('events.read', <EventsList />);
    case 'pods':
      return guard('events.read', b ? <PodBoard eventId={b} /> : <PodsList />);
    case 'bookings':
      return guard('bookings.read', <Bookings />);
    case 'venues':
      return guard('events.read', <Venues />);
    case 'people':
      return guard('users.read', b ? <Person id={b} /> : <People />);
    case 'payments':
      return guard('payments.read', <Payments />);
    case 'messages':
      return guard('notifications.read', <Messages />);
    case 'content':
      return guard('events.read', <Content />);
    case 'settings':
      return <Settings />;
    default:
      return <EmptyState title="no such page">check the address, or use the menu.</EmptyState>;
  }
}

export function App() {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' });

  const boot = async () => {
    const { backend } = services();
    try {
      const auth = await backend.auth();
      if (!auth || auth.aal !== 'aal2') return setStage({ kind: 'signin', auth });
      const who = await api().me();
      if (who.staff.status !== 'active') return setStage({ kind: 'suspended' });
      me.value = who;
      setStage({ kind: 'ready' });
    } catch (err) {
      const e = err as { status?: number; code?: string };
      if (e.status === 403 && e.code === 'forbidden') {
        const auth = await backend.auth().catch(() => null);
        return setStage({ kind: 'no_access', email: auth?.email ?? null });
      }
      if (e.status === 401) return setStage({ kind: 'signin', auth: null });
      if (e.code === 'mfa_required') return setStage({ kind: 'signin', auth: await backend.auth().catch(() => null) });
      setStage({ kind: 'error', error: err });
    }
  };

  useEffect(() => {
    services().backend.onSignedOut(() => {
      me.value = null;
      clearQueries();
      setStage({ kind: 'signin', auth: null });
    });
    void boot();
  }, []);

  // move focus to the page on navigation (screen readers hear the new page)
  useEffect(() => {
    if (stage.kind !== 'ready') return;
    const t = setTimeout(() => {
      const main = document.getElementById('main');
      if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true });
      const title = main?.querySelector('h1')?.textContent;
      document.title = title ? `${title} — whoShowz hq` : 'whoShowz hq';
    }, 50);
    return () => clearTimeout(t);
  }, [route.value.path, stage.kind]);

  switch (stage.kind) {
    case 'loading':
      return <div class="boot" role="status"><span class="boot-mark" aria-hidden="true" /><span class="sr-only">loading hq…</span></div>;
    case 'signin':
      return <SignIn initial={stage.auth} onDone={() => { setStage({ kind: 'loading' }); void boot(); }} />;
    case 'no_access':
      return <Gate title="no hq access">{stage.email ?? 'this account'} isn't on the hq team. ask an owner to invite you from settings → staff.</Gate>;
    case 'suspended':
      return <Gate title="your hq access is paused">ask an owner to switch it back on.</Gate>;
    case 'error':
      return (
        <Gate title="hq couldn't start">
          {errorText(stage.error)} <button type="button" class="link-btn" onClick={() => { setStage({ kind: 'loading' }); void boot(); }}>try again</button>
        </Gate>
      );
    case 'ready':
      return (
        <Shell>
          <Page />
        </Shell>
      );
  }
}
