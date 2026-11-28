// "데모 토큰 부족": tokens are never bought. The only way to more is a 관리자 재지급 by the demo
// operator, so this notice explains that and never links to a payment or charge screen.
import type { ReactNode } from 'react';
import { Notice } from './ui.tsx';

export function TokenShortage({
  detail,
  children,
}: {
  /** What the tokens are short for, e.g. "새 모임 예치에 1인 10토큰이 필요합니다." */
  detail: string;
  /** Follow-up actions such as 다시 대기열에 넣기. */
  children?: ReactNode;
}) {
  return (
    <Notice tone="error">
      <p>
        <strong>데모 토큰 부족</strong> — {detail}
      </p>
      <p>데모 운영자에게 관리자 재지급을 요청해 주세요. 데모 토큰은 구매할 수 없습니다.</p>
      {children}
    </Notice>
  );
}
