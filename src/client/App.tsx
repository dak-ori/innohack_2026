import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { RealtimeProvider } from './realtime.tsx';
import { MeetingScreen } from './screens/MeetingScreen.tsx';
import { ChatListScreen } from './screens/ChatListScreen.tsx';
import { ChatRoomScreen } from './screens/ChatRoomScreen.tsx';
import { NotificationsScreen } from './screens/NotificationsScreen.tsx';
import { DemoPanel } from './screens/DemoPanel.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';
import { LoginScreen } from './screens/LoginScreen.tsx';
import { MatchScreen } from './screens/MatchScreen.tsx';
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
        <RealtimeProvider>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/demo" element={<DemoPanel />} />
            <Route element={<GuestOnly />}>
              <Route path="/login" element={<LoginScreen />} />
            </Route>
            <Route element={<RequireSession />}>
              <Route index element={<HomeScreen />} />
              <Route path="/match" element={<MatchScreen />} />
              <Route path="/chat" element={<ChatListScreen />} />
              <Route path="/chat/:roomId" element={<ChatRoomScreen />} />
              <Route path="/notifications" element={<NotificationsScreen />} />
              <Route path="/meetings/:meetingId" element={<MeetingScreen />} />
              <Route path="/wallet" element={<WalletScreen />} />
              <Route path="/profile" element={<ProfileScreen />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
        </RealtimeProvider>
      </SessionProvider>
    </BrowserRouter>
  );
}
