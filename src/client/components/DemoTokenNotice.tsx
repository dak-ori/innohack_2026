// The "데모 토큰" marker shown wherever tokens appear: they are demo tokens, never money.
import type { ReactNode } from 'react';
import '../styles/demo-token.css';

export function DemoTokenNotice({ children }: { children: ReactNode }) {
  return (
    <div className="token-notice" role="note">
      <strong className="token-notice-mark">데모 토큰</strong>
      <div className="token-notice-body">{children}</div>
    </div>
  );
}
