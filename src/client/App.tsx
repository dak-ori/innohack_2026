import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { ComingSoon } from './components/ui.tsx';
import { DemoPanel } from './screens/DemoPanel.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';
import { LoginScreen } from './screens/LoginScreen.tsx';
import { ProfileScreen } from './screens/ProfileScreen.tsx';
import { WalletScreen } from './screens/WalletScreen.tsx';
import { SessionProvider, useSession } from './session.tsx';

/** Screens behind login. AppShell renders routes only once the session state is ready. */
function RequireSession() {
  const { state } = useSession();
  return state.status === 'ready' && state.session ? <Outlet /> : <Navigate to="/login" replace />;
}

function GuestOnly() {
  const { state } = useSession();
  return state.status === 'ready' && state.session ? <Navigate to="/" replace /> : <Outlet />;
}

export function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/demo" element={<DemoPanel />} />
            <Route element={<GuestOnly />}>
              <Route path="/login" element={<LoginScreen />} />
            </Route>
            <Route element={<RequireSession />}>
              <Route index element={<HomeScreen />} />
              <Route path="/match" element={<ComingSoon title="매칭" description="조건을 입력하고 AI 그룹 매칭을 받는 화면이 이곳에 열립니다." />} />
              <Route path="/chat" element={<ComingSoon title="채팅" description="매칭이 확정된 멤버 전용 채팅방이 이곳에 열립니다." />} />
              <Route path="/wallet" element={<WalletScreen />} />
              <Route path="/profile" element={<ProfileScreen />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </SessionProvider>
    </BrowserRouter>
  );
}
