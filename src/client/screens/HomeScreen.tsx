import { Link } from 'react-router';
import { categoryLabel, districtLabel, genderLabel, providerLabel } from '../../shared/domain.ts';
import { Card, Chip, PageHeader, SourceLabel } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import { NextActionCard } from '../components/NextActionCard.tsx';

export function HomeScreen() {
  const { state } = useSession();
  if (state.status !== 'ready' || !state.session) return null;
  const { user, provider } = state.session;

  return (
    <div className="screen">
      <PageHeader title={`안녕하세요, ${user.nickname}님`} description="오늘 함께할 모임을 찾아보세요." />
      <NextActionCard userId={user.id} />
      <div className="grid">
        <Card
          title="내 정보"
          actions={
            <Link to="/profile" className="text-link">
              수정
            </Link>
          }
        >
          <dl className="facts">
            <dt>활동 지역</dt>
            <dd>{districtLabel(user.district)}</dd>
            <dt>출생연도 · 성별</dt>
            <dd>
              {user.birthYear}년 · {genderLabel(user.gender)}
            </dd>
            <dt>접속 방식</dt>
            <dd className="row">
              {provider ? providerLabel(provider) : '데모 패널 사용자 전환'}
              <SourceLabel>모의 로그인</SourceLabel>
            </dd>
          </dl>
          <div className="chips">
            {user.interests.map((i) => (
              <Chip key={i.category}>
                {categoryLabel(i.category)} · 숙련도 {i.skill}
              </Chip>
            ))}
          </div>
        </Card>
        <Card title="모임 찾기">
          <p className="muted">종목·시간·인원·이동 범위를 입력하면 조건이 맞는 사람들과 그룹을 만들어 드립니다.</p>
          <Link to="/match" className="btn btn-primary btn-block">
            매칭 화면으로
          </Link>
        </Card>
      </div>
    </div>
  );
}
