export interface NextState {
  balance: number;
  /** Demo tokens a new meeting escrows per member, from the policy. */
  escrow: number;
  request: 'none' | 'waiting' | 'matched';
  meetingId?: string;
  attendance?: string;
  windowOpen?: boolean;
  canRate?: boolean;
}
export interface NextAction {
  label: string;
  description: string;
  href: string;
}
export function nextAction(state: NextState): NextAction {
  const meeting = `/meetings/${state.meetingId}`;
  if (state.meetingId && state.attendance === 'unverified')
    return {
      label: '출석 결과 확인 · 이의 신청',
      description: '출석 미확인은 최종 노쇼 판정이 아닙니다.',
      href: meeting,
    };
  if (state.meetingId && state.canRate)
    return { label: '함께한 멤버 평가하기', description: '모임이 끝났습니다. 함께한 멤버를 평가해 주세요.', href: meeting };
  if (state.meetingId && state.windowOpen && state.attendance === 'pending')
    return { label: '모임 출석 확인하기', description: '출석을 확인하면 예치금이 반환됩니다.', href: meeting };
  if (state.meetingId && state.request === 'matched')
    return {
      label: '채팅방에서 인사하기',
      description: '모임 일정과 장소를 멤버들과 확인하세요.',
      href: `/chat/${state.meetingId}`,
    };
  // Demo tokens are never bought: the wallet shows the balance, and only an operator re-grants.
  if (state.balance < state.escrow)
    return {
      label: '데모 토큰 부족',
      description: `매칭 예치에 데모 토큰 ${state.escrow}개가 필요합니다. 운영자에게 관리자 재지급을 요청해 주세요.`,
      href: '/wallet',
    };
  if (state.request === 'waiting')
    return { label: '대기 중인 요청 보기', description: '매칭을 기다리는 요청의 상태를 확인하세요.', href: '/match' };
  return { label: '매칭 조건 입력하기', description: '함께할 종목과 시간을 선택해 주세요.', href: '/match' };
}
