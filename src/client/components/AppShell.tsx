// Responsive shell: top bar with the 데모 모드 badge on every screen, plus the main navigation —
// a bottom tab bar below 768 px and a side navigation from 768 px up (see styles.css).
import { Link, NavLink, Outlet } from 'react-router';
import { useLayoutEffect, useRef } from 'react';
import { useSession } from '../session.tsx';
import { useRealtime } from '../realtime.tsx';
import { Button, DemoBadge, Notice } from './ui.tsx';

const TABS = [
  { to: '/', label: '홈', icon: 'M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z' },
  {
    to: '/match',
    label: '매칭',
    icon: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c0-3 3-5 6-5s6 2 6 5m-2-4.6c1-.3 2.4-.4 4-.4 3 0 6 2 6 5',
  },
  { to: '/chat', label: '채팅', icon: 'M4 5h16v11H9l-5 4z' },
  { to: '/wallet', label: '지갑', icon: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm0 0 13-3v3m1 7h.01' },
  { to: '/profile', label: '프로필', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9c0-4 4-6 8-6s8 2 8 6' },
] as const;

function TabIcon({ path }: { path: string }) {
  return (
    <svg
      className="tab-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

export function AppShell() {
  const shellRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () =>
      shellRef.current?.style.setProperty('--measured-topbar-height', `${header.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  const { state, refresh } = useSession();
  const { unread } = useRealtime();
  const signedIn = state.status === 'ready' && state.session !== null;
  const demoMode = state.status === 'ready' && state.demoMode;

  return (
    <div ref={shellRef} className={`shell${signedIn ? ' shell-nav' : ''}`}>
      <header ref={headerRef} className="topbar">
        <Link to="/" className="brand">
          부울경 매칭
        </Link>
        <DemoBadge />
        <span className="topbar-spacer" />
        {signedIn && (
          <Link
            to="/notifications"
            className="topbar-link notification-bell"
            aria-label={`알림함, 읽지 않은 알림 ${unread}개`}
          >
            알림 {unread > 0 && <span className="count-badge">{unread}</span>}
          </Link>
        )}
        {demoMode && (
          <Link to="/demo" className="topbar-link">
            데모 패널
          </Link>
        )}
      </header>
      {signedIn && (
        <nav className="tabs" aria-label="주요 메뉴">
          {TABS.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end={tab.to === '/'} className="tab">
              <TabIcon path={tab.icon} />
              <span>{tab.label}</span>
            </NavLink>
          ))}
        </nav>
      )}
      <main className="content">
        {state.status === 'loading' && <p className="muted">불러오는 중…</p>}
        {state.status === 'error' && (
          <Notice tone="error">
            <p>{state.message}</p>
            <Button variant="secondary" onClick={() => void refresh()}>
              다시 시도
            </Button>
          </Notice>
        )}
        {state.status === 'ready' && <Outlet />}
      </main>
    </div>
  );
}
