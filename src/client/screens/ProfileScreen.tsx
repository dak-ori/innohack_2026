// FR-01 프로필: 닉네임·출생연도·성별, 주 활동 권역 → 구·군, 출발지, 종목별 숙련도, 근무 형태와 근무표.
// The server validates every field; its Korean messages are shown next to the inputs.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { districtsOf, REGIONS, type DistrictId } from '../../shared/domain.ts';
import type { UserProfile } from '../../shared/api.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { ProfileBasics } from '../components/ProfileBasics.tsx';
import { Button, Card, Chip, Field, Notice, PageHeader } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import { legacyInterests, NO_ERRORS, placeErrors, toForm, toSubmission, type ProfileErrors, type ProfileForm } from './profile-form.ts';
import { ProfileSkills } from './ProfileSkills.tsx';
import { ProfileWork } from './ProfileWork.tsx';
import { ReputationCard } from './ReputationCard.tsx';
import '../styles/profile.css';

export function ProfileScreen() {
  const { state, refresh } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const [form, setForm] = useState<ProfileForm | null>(() => (session ? toForm(session.user) : null));
  const [errors, setErrors] = useState<ProfileErrors>(NO_ERRORS);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // After a refused save, bring the first message next to an input into view (the form is long on a phone).
  useEffect(() => {
    formRef.current?.querySelector('.field-error')?.scrollIntoView({ block: 'center' });
  }, [errors]);

  if (!session || !form) return null;
  const { user, operator } = session;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage(null);
    setErrors(NO_ERRORS);
    const submission = toSubmission(form);
    try {
      const { user: saved } = await api<{ user: UserProfile }>('PUT', `/api/users/${user.id}/profile`, submission.body);
      setForm(toForm(saved));
      setMessage({ tone: 'success', text: '프로필을 저장했습니다.' });
      await refresh();
    } catch (error) {
      if (error instanceof ApiError) setErrors(placeErrors(error.fields, submission));
      setMessage({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await api('POST', '/api/auth/logout');
    await refresh();
  }

  return (
    <div className="screen narrow">
      <PageHeader title="프로필" description="매칭에 쓰는 내 정보입니다. 권역·출발지·숙련도·근무표로 갈 수 있는 날과 장소를 찾습니다." />
      <ReputationCard userId={user.id} />
      <form ref={formRef} className="stack" onSubmit={(e) => void save(e)} noValidate>
        <Card title="기본 정보">
          <ProfileBasics
            idPrefix="profile"
            value={form.basics}
            errors={errors.fields}
            onChange={(basics) => setForm({ ...form, basics })}
          />
          <Field label="출발지" htmlFor="profile-departure" error={errors.fields.departure}>
            <select
              id="profile-departure"
              value={form.departure}
              aria-invalid={errors.fields.departure ? true : undefined}
              aria-describedby={errors.fields.departure ? 'profile-departure-error' : undefined}
              onChange={(e) => setForm({ ...form, departure: e.target.value as DistrictId })}
            >
              {REGIONS.map((region) => (
                <optgroup key={region.id} label={region.label}>
                  {districtsOf(region.id).map((d) => (
                    <option key={d.id} value={d.id}>
                      {region.label} {d.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <p className="muted small">포인트·구장까지의 이동시간을 출발지에서부터 계산합니다. 주 활동 권역 밖이어도 됩니다.</p>
        </Card>

        <Card title="종목별 숙련도">
          <ProfileSkills
            value={form.skills}
            legacy={legacyInterests(user)}
            error={errors.fields.interests}
            rowErrors={errors.skills}
            onChange={(skills) => setForm({ ...form, skills })}
          />
        </Card>

        <Card title="근무 형태와 근무표">
          <ProfileWork
            value={form.work}
            errors={{
              workType: errors.fields['work.workType'],
              dayWork: errors.fields['work.dayWork'],
              shifts: errors.fields['work.shifts'],
              rows: errors.shifts,
            }}
            onChange={(work) => setForm({ ...form, work })}
          />
        </Card>

        {message && (
          <Notice tone={message.tone}>
            <p>{message.text}</p>
            {errors.other.length > 0 && (
              <ul className="error-list">
                {errors.other.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}
        <Button type="submit" block disabled={saving}>
          {saving ? '저장 중…' : '저장'}
        </Button>
      </form>

      <Card title="계정">
        <div className="row">
          <span>
            데모 계정 <span className="muted small">({user.id})</span>
          </span>
          {operator && <Chip>운영자 모드</Chip>}
        </div>
        <p className="muted small">시연용 계정입니다. 실제 계정이나 비밀번호를 쓰지 않습니다.</p>
        {logoutError && <Notice tone="error">{logoutError}</Notice>}
        <Button variant="secondary" block onClick={() => void logout().catch((e: unknown) => setLogoutError(errorMessage(e)))}>
          로그아웃
        </Button>
      </Card>
    </div>
  );
}
