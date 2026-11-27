// The condition form (FR-04) with the consent summary. One screen, prefilled with the defaults the
// server computed for this user, so on a phone the shortest path is: pick a category, tick, submit.
import { useState, type FormEvent, type ReactNode } from 'react';
import type { MatchConditionsInput, MatchOptions } from '../../shared/api.ts';
import {
  CATEGORIES,
  DISTRICTS,
  GENDER_MIXES,
  MATCH_FORMATS,
  REGIONS,
  SKILL_LEVELS,
  type CategoryId,
  type DistrictId,
  type MatchFormat,
} from '../../shared/domain.ts';
import { consentTerms } from '../../shared/match-text.ts';
import { seoulInstant } from '../../shared/time.ts';
import { Button, Field } from '../components/ui.tsx';

const TRAVEL_CHOICES = [15, 30, 45, 60, 90, 120, 180];

type Errors = Record<string, string>;

function ErrorText({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p className="field-error" id={id} role="alert">
      {error}
    </p>
  ) : null;
}

/** A row of radio buttons styled as a segmented control. */
function Segmented<T extends string | number>({
  name,
  value,
  choices,
  onChange,
}: {
  name: string;
  value: T;
  choices: readonly { id: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented segmented-wrap">
      {choices.map((c) => (
        <label key={String(c.id)} className={value === c.id ? 'selected' : ''}>
          <input type="radio" name={name} value={String(c.id)} checked={value === c.id} onChange={() => onChange(c.id)} />
          {c.label}
        </label>
      ))}
    </div>
  );
}

/** 필수 / 선호 toggle (default 선호). */
function RequiredToggle({ name, required, onChange }: { name: string; required: boolean; onChange: (required: boolean) => void }) {
  return (
    <div className="required-toggle" role="radiogroup" aria-label="필수 또는 선호">
      <Segmented
        name={name}
        value={required ? 'required' : 'preferred'}
        choices={[
          { id: 'preferred', label: '선호' },
          { id: 'required', label: '필수' },
        ]}
        onChange={(v) => onChange(v === 'required')}
      />
    </div>
  );
}

function Group({ legend, error, errorId, children }: { legend: ReactNode; error?: string; errorId: string; children: ReactNode }) {
  return (
    <fieldset className="field" aria-describedby={error ? errorId : undefined}>
      <legend>{legend}</legend>
      {children}
      <ErrorText id={errorId} error={error} />
    </fieldset>
  );
}

const sizeChoices = (min: number, max: number) => Array.from({ length: max - min + 1 }, (_, i) => min + i);

export function MatchForm({
  options,
  today,
  busy,
  errors,
  onSubmit,
}: {
  options: MatchOptions;
  today: string;
  busy: boolean;
  errors: Errors;
  onSubmit: (input: MatchConditionsInput, consent: boolean) => void;
}) {
  const [form, setForm] = useState<MatchConditionsInput>(options.defaults.futsal);
  const [consent, setConsent] = useState(false);
  const update = <K extends keyof MatchConditionsInput>(key: K, value: MatchConditionsInput[K]) => {
    setForm({ ...form, [key]: value });
    setConsent(false);
  };

  // A new category takes its own defaults for skill, travel and cost but keeps the chosen times and partners.
  function chooseCategory(category: CategoryId) {
    const d = options.defaults[category];
    setForm({
      ...d,
      windows: form.windows,
      ageMin: form.ageMin,
      ageMax: form.ageMax,
      ageRequired: form.ageRequired,
      genderMix: form.genderMix,
      genderRequired: form.genderRequired,
      sizeMin: form.sizeMin,
      sizeMax: form.sizeMax,
    });
    setConsent(false);
  }

  function chooseFormat(format: MatchFormat) {
    const first = CATEGORIES.find((c) => c.format === format);
    if (first && format !== form.format) chooseCategory(first.id);
  }

  const setWindow = (index: number, patch: Partial<MatchConditionsInput['windows'][number]>) =>
    update(
      'windows',
      form.windows.map((w, i) => (i === index ? { ...w, ...patch } : w)),
    );

  // A new window starts as a copy of the last one, to be adjusted.
  const addWindow = () => update('windows', [...form.windows, ...form.windows.slice(-1)]);

  const offline = form.format === 'offline';
  const minutes = options.meetingMinutes[form.category];
  const preview = form.windows.flatMap((w) => {
    const start = seoulInstant(w.date, w.start);
    const end = seoulInstant(w.date, w.end);
    return start && end && end > start ? [{ start: start.toISOString(), end: end.toISOString() }] : [];
  });
  const terms = consentTerms(
    { ...form, windows: preview },
    {
      escrowTokens: options.escrowTokens,
      tokenPriceKrw: options.tokenPriceKrw,
      freeCancellationHours: options.freeCancellationHours,
      noShowPenaltyPoints: options.noShowPenaltyPoints,
      meetingMinutes: minutes,
    },
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit(form, consent);
  }

  const invalid = (name: string) => (errors[name] ? { 'aria-invalid': true as const, 'aria-describedby': `match-${name}-error` } : {});

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <Group legend="방식" error={errors.format} errorId="match-format-error">
        <Segmented name="format" value={form.format} choices={MATCH_FORMATS} onChange={chooseFormat} />
      </Group>
      <Group legend="종목" error={errors.category} errorId="match-category-error">
        <Segmented
          name="category"
          value={form.category}
          choices={CATEGORIES.filter((c) => c.format === form.format)}
          onChange={chooseCategory}
        />
      </Group>

      <Group legend={`가능한 시간 (모임 ${minutes}분)`} error={errors.windows} errorId="match-windows-error">
        <ul className="window-list">
          {form.windows.map((w, i) => (
            <li key={i} className="window-row">
              <label className="window-date">
                <span className="sr-only">{i + 1}번째 날짜</span>
                <input type="date" min={today} value={w.date} onChange={(e) => setWindow(i, { date: e.target.value })} {...invalid(`windows.${i}`)} />
              </label>
              <label>
                <span className="sr-only">시작 시각</span>
                <input type="time" step={1800} value={w.start} onChange={(e) => setWindow(i, { start: e.target.value })} {...invalid(`windows.${i}`)} />
              </label>
              <label>
                <span className="sr-only">끝 시각</span>
                <input type="time" step={1800} value={w.end} onChange={(e) => setWindow(i, { end: e.target.value })} {...invalid(`windows.${i}`)} />
              </label>
              {form.windows.length > 1 && (
                <Button variant="ghost" aria-label={`${i + 1}번째 시간대 삭제`} onClick={() => update('windows', form.windows.filter((_, j) => j !== i))}>
                  삭제
                </Button>
              )}
              <ErrorText id={`match-windows.${i}-error`} error={errors[`windows.${i}`]} />
            </li>
          ))}
        </ul>
        {form.windows.length < options.limits.windowsMax && (
          <Button variant="secondary" onClick={addWindow}>
            시간대 추가
          </Button>
        )}
      </Group>

      <div className="form-grid">
        <Group legend="희망 인원 (나 포함)" error={errors.size} errorId="match-size-error">
          <div className="range-row">
            <select aria-label="최소 인원" value={form.sizeMin} onChange={(e) => update('sizeMin', Number(e.target.value))} {...invalid('size')}>
              {sizeChoices(options.limits.sizeMin, options.limits.sizeMax).map((n) => (
                <option key={n} value={n}>
                  최소 {n}명
                </option>
              ))}
            </select>
            <select aria-label="최대 인원" value={form.sizeMax} onChange={(e) => update('sizeMax', Number(e.target.value))} {...invalid('size')}>
              {sizeChoices(options.limits.sizeMin, options.limits.sizeMax).map((n) => (
                <option key={n} value={n}>
                  최대 {n}명
                </option>
              ))}
            </select>
          </div>
        </Group>

        <Group legend="내 숙련도" error={errors.skill ?? errors.skillRequired} errorId="match-skill-error">
          <Segmented name="skill" value={form.skill} choices={SKILL_LEVELS.map((n) => ({ id: n, label: String(n) }))} onChange={(v) => update('skill', v)} />
          <p className="muted small">필수로 하면 숙련도 차이가 1 이하인 사람과만 모입니다.</p>
          <RequiredToggle name="skillRequired" required={form.skillRequired} onChange={(v) => update('skillRequired', v)} />
        </Group>

        <Group legend="상대 연령대" error={errors.ageRange ?? errors.ageRequired} errorId="match-ageRange-error">
          <div className="range-row">
            <label>
              <span className="sr-only">최소 나이</span>
              <input type="number" inputMode="numeric" min={options.limits.ageMin} max={options.limits.ageMax} value={form.ageMin} onChange={(e) => update('ageMin', Number(e.target.value))} {...invalid('ageRange')} />
            </label>
            <span aria-hidden="true">~</span>
            <label>
              <span className="sr-only">최대 나이</span>
              <input type="number" inputMode="numeric" min={options.limits.ageMin} max={options.limits.ageMax} value={form.ageMax} onChange={(e) => update('ageMax', Number(e.target.value))} {...invalid('ageRange')} />
            </label>
            <span>세</span>
          </div>
          <RequiredToggle name="ageRequired" required={form.ageRequired} onChange={(v) => update('ageRequired', v)} />
        </Group>

        <Group legend="성별 구성" error={errors.genderMix ?? errors.genderRequired} errorId="match-genderMix-error">
          <Segmented name="genderMix" value={form.genderMix} choices={GENDER_MIXES} onChange={(v) => update('genderMix', v)} />
          <RequiredToggle name="genderRequired" required={form.genderRequired} onChange={(v) => update('genderRequired', v)} />
        </Group>
      </div>

      {offline && (
        <div className="form-grid">
          <Field label="출발 구·군" htmlFor="match-departure" error={errors.departure}>
            <select id="match-departure" value={form.departure ?? ''} onChange={(e) => update('departure', e.target.value as DistrictId)} {...invalid('departure')}>
              {REGIONS.map((r) => (
                <optgroup key={r.id} label={r.label}>
                  {DISTRICTS.filter((d) => d.region === r.id).map((d) => (
                    <option key={d.id} value={d.id}>
                      {r.label} {d.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="이동 범위 (샘플 이동시간 기준)" htmlFor="match-travel" error={errors.maxTravelMinutes}>
            <select id="match-travel" value={form.maxTravelMinutes ?? ''} onChange={(e) => update('maxTravelMinutes', Number(e.target.value))} {...invalid('maxTravelMinutes')}>
              {TRAVEL_CHOICES.filter((m) => m <= options.limits.travelMax).map((m) => (
                <option key={m} value={m}>
                  최대 {m}분
                </option>
              ))}
            </select>
          </Field>
          <Field label="추가 비용 한도 (1인, 원)" htmlFor="match-cost" error={errors.maxExtraCostKrw}>
            <input
              id="match-cost"
              type="number"
              inputMode="numeric"
              min={0}
              max={options.limits.costMax}
              step={1000}
              value={form.maxExtraCostKrw ?? ''}
              onChange={(e) => update('maxExtraCostKrw', Number(e.target.value))}
              {...invalid('maxExtraCostKrw')}
            />
          </Field>
        </div>
      )}

      <section className="consent" aria-labelledby="consent-title">
        <h3 id="consent-title">대기열 등록 전 확인</h3>
        <ul>
          {preview.length === 0 && <li>일정: 날짜와 시간을 확인해 주세요</li>}
          {terms.slice(preview.length === 0 ? 1 : 0).map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        <label className="check">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-describedby={errors.consent ? 'match-consent-error' : undefined} />
          위 내용을 확인했고 동의합니다
        </label>
        <ErrorText id="match-consent-error" error={errors.consent} />
      </section>

      <Button type="submit" block disabled={busy || !consent}>
        {busy ? '등록 중…' : `대기열 등록 (예치금 ${options.escrowTokens}토큰)`}
      </Button>
      <p className="muted small">사용 가능 {options.available.toLocaleString('ko-KR')}토큰 · 토큰은 매칭이 성사될 때만 예치됩니다.</p>
    </form>
  );
}
