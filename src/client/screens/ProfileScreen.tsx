// FR-01 profile: 닉네임, 출생연도, 성별, 주 활동 권역, 구·군. Validation messages come from the server.
import { useState, type FormEvent } from 'react';
import { districtsOf, GENDERS, NICKNAME_MAX, providerLabel, REGIONS, type DistrictId, type Gender, type RegionId } from '../../shared/domain.ts';
import type { UserProfile } from '../../shared/api.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Button, Card, Field, Notice, PageHeader, SourceLabel } from '../components/ui.tsx';
import { useSession } from '../session.tsx';
import { ReputationCard } from './ReputationCard.tsx';

interface FormState {
  nickname: string;
  birthYear: string;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
}

const toForm = (user: UserProfile): FormState => ({
  nickname: user.nickname,
  birthYear: String(user.birthYear),
  gender: user.gender,
  region: user.region,
  district: user.district,
});

export function ProfileScreen() {
  const { state, refresh } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const [form, setForm] = useState<FormState | null>(session ? toForm(session.user) : null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  if (!session || !form) return null;
  const { user, provider } = session;

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm({ ...form, [key]: value });

  function changeRegion(region: RegionId) {
    if (!form) return;
    const first = districtsOf(region)[0];
    if (!first) throw new Error(`No districts for region ${region}`);
    setForm({ ...form, region, district: first.id });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage(null);
    setFieldErrors({});
    // Sent as typed; the server validates (a non-numeric year arrives as null and is reported as a field error).
    const input = { ...form, birthYear: Number(form.birthYear) };
    try {
      const { user: saved } = await api<{ user: UserProfile }>('PUT', `/api/users/${user.id}/profile`, input);
      setForm(toForm(saved));
      setMessage({ tone: 'success', text: '프로필을 저장했습니다.' });
      await refresh();
    } catch (error) {
      if (error instanceof ApiError) setFieldErrors(error.fields);
      setMessage({ tone: 'error', text: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await api('POST', '/api/auth/logout');
    await refresh();
  }

  const invalid = (name: string) =>
    fieldErrors[name] ? { 'aria-invalid': true, 'aria-describedby': `profile-${name}-error` } : {};

  return (
    <div className="screen narrow">
      <PageHeader title="프로필" description="매칭에 사용되는 기본 정보입니다." />
      <ReputationCard userId={user.id}/>
      <Card>
        <form className="stack" onSubmit={(e) => void save(e)} noValidate>
          <Field label="닉네임" htmlFor="profile-nickname" error={fieldErrors.nickname}>
            <input
              id="profile-nickname"
              value={form.nickname}
              maxLength={NICKNAME_MAX}
              autoComplete="nickname"
              onChange={(e) => update('nickname', e.target.value)}
              {...invalid('nickname')}
            />
          </Field>
          <Field label="출생연도" htmlFor="profile-birthYear" error={fieldErrors.birthYear}>
            <input
              id="profile-birthYear"
              inputMode="numeric"
              value={form.birthYear}
              onChange={(e) => update('birthYear', e.target.value)}
              {...invalid('birthYear')}
            />
          </Field>
          <fieldset className="field" aria-describedby={fieldErrors.gender ? 'profile-gender-error' : undefined}>
            <legend>성별</legend>
            <div className="segmented">
              {GENDERS.map((g) => (
                <label key={g.id} className={form.gender === g.id ? 'selected' : ''}>
                  <input type="radio" name="gender" value={g.id} checked={form.gender === g.id} onChange={() => update('gender', g.id)} />
                  {g.label}
                </label>
              ))}
            </div>
            {fieldErrors.gender && (
              <p className="field-error" id="profile-gender-error" role="alert">
                {fieldErrors.gender}
              </p>
            )}
          </fieldset>
          <fieldset className="field" aria-describedby={fieldErrors.region ? 'profile-region-error' : undefined}>
            <legend>주 활동 권역</legend>
            <div className="segmented">
              {REGIONS.map((r) => (
                <label key={r.id} className={form.region === r.id ? 'selected' : ''}>
                  <input type="radio" name="region" value={r.id} checked={form.region === r.id} onChange={() => changeRegion(r.id)} />
                  {r.label}
                </label>
              ))}
            </div>
            {fieldErrors.region && (
              <p className="field-error" id="profile-region-error" role="alert">
                {fieldErrors.region}
              </p>
            )}
          </fieldset>
          <Field label="구·군" htmlFor="profile-district" error={fieldErrors.district}>
            <select
              id="profile-district"
              value={form.district}
              onChange={(e) => update('district', e.target.value as DistrictId)}
              {...invalid('district')}
            >
              {districtsOf(form.region).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </Field>
          {message && <Notice tone={message.tone}>{message.text}</Notice>}
          <Button type="submit" block disabled={saving}>
            {saving ? '저장 중…' : '저장'}
          </Button>
        </form>
      </Card>
      <Card title="계정">
        <div className="row">
          <span>{provider ? `${providerLabel(provider)} 계정` : '데모 패널에서 전환한 사용자'}</span>
          <SourceLabel>모의 로그인</SourceLabel>
        </div>
        <Button variant="secondary" block onClick={() => void logout().catch((e: unknown) => setMessage({ tone: 'error', text: errorMessage(e) }))}>
          로그아웃
        </Button>
      </Card>
    </div>
  );
}
