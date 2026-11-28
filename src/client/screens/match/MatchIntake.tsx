// 새 모임 조건: 문장 한 줄 → 자연어로 채우기 (AI, 서버에서 검증) → 수정 가능한 양식 → "이 조건으로 등록".
// Nothing is stored before the user presses the register button; the parse call changes nothing.
// When the AI is unavailable the form opens empty with the reason, and that entry is sent as 직접 입력.
import { useEffect, useState, type FormEvent } from 'react';
import type { MatchRequestResponse } from '../../../shared/api.ts';
import {
  BASEBALL_ZONES,
  districtsOf,
  FISHING_TRAITS,
  isMarineCategory,
  REGIONS,
  SELECTABLE_CATEGORIES,
  SKILL_LEVELS,
  type BaseballZone,
  type DistrictId,
  type FishingTrait,
  type SelectableCategoryId,
  type SkillLevel,
} from '../../../shared/domain.ts';
import type {
  DraftField,
  MatchConditionsInput,
  MatchDraft,
  MatchOptions,
  MatchRegistrationInput,
  ParseResponse,
  RequestSource,
} from '../../../shared/matching.ts';
import { formatSeoulDateTime } from '../../../shared/time.ts';
import { api, ApiError, errorMessage } from '../../api.ts';
import { Button, Card, Field, FieldGroup, Notice, Segmented } from '../../components/ui.tsx';

interface FormState {
  category: SelectableCategoryId | null;
  from: string;
  to: string;
  anyTime: boolean;
  timeStart: string;
  timeEnd: string;
  skill: SkillLevel | null;
  sizeMin: string;
  sizeMax: string;
  departure: DistrictId;
  maxTravelMinutes: string;
  fishingTrait: FishingTrait | null;
  preferredPlaceId: string;
  gameId: string;
  zone: BaseballZone | null;
}

const MISSING_LABELS: Record<DraftField, string> = {
  category: '종목',
  period: '희망 기간',
  skill: '숙련도',
  gameId: '경기',
  zone: '응원 구역',
};

const sizeDefault = (options: MatchOptions, category: SelectableCategoryId | null) =>
  String(category === 'baseball' ? options.defaults.baseballSize : options.defaults.size);

/** The direct-entry form: policy and profile defaults only. */
function emptyForm(options: MatchOptions): FormState {
  return {
    category: null,
    from: options.defaults.period.from,
    to: options.defaults.period.to,
    anyTime: false,
    timeStart: options.defaults.timeBand.start,
    timeEnd: options.defaults.timeBand.end,
    skill: null,
    sizeMin: sizeDefault(options, null),
    sizeMax: sizeDefault(options, null),
    departure: options.profile.departure,
    maxTravelMinutes: String(options.defaults.maxTravelMinutes),
    fishingTrait: null,
    preferredPlaceId: '',
    gameId: '',
    zone: null,
  };
}

/** The AI draft over the defaults. A 희망 기간 the sentence did not give stays empty. */
function draftForm(options: MatchOptions, draft: MatchDraft): FormState {
  const base = emptyForm(options);
  const size = sizeDefault(options, draft.category);
  return {
    ...base,
    category: draft.category,
    from: draft.period.from ?? '',
    to: draft.period.to ?? '',
    timeStart: draft.timeBand?.start ?? base.timeStart,
    timeEnd: draft.timeBand?.end ?? base.timeEnd,
    skill: draft.skill ?? (draft.category ? (options.profile.skills[draft.category] ?? null) : null),
    sizeMin: draft.sizeMin !== null ? String(draft.sizeMin) : draft.sizeMax !== null ? String(Math.min(draft.sizeMax, Number(size))) : size,
    sizeMax: draft.sizeMax !== null ? String(draft.sizeMax) : draft.sizeMin !== null ? String(Math.max(draft.sizeMin, Number(size))) : size,
    departure: draft.departure ?? base.departure,
    maxTravelMinutes: draft.maxTravelMinutes !== null ? String(draft.maxTravelMinutes) : base.maxTravelMinutes,
    fishingTrait: draft.fishingTrait,
    preferredPlaceId: draft.preferredPlaceId ?? '',
    gameId: draft.gameId ?? '',
    zone: draft.zone,
  };
}

/** What is sent; the server validates every value again. A blank number is sent as NaN → refused there. */
function conditionsOf(form: FormState): MatchConditionsInput | null {
  if (!form.category) return null;
  const sizeMin = Number(form.sizeMin);
  const sizeMax = Number(form.sizeMax);
  if (form.category === 'baseball') {
    return { kind: 'fixed', category: 'baseball', gameId: form.gameId, zone: form.zone as BaseballZone, sizeMin, sizeMax };
  }
  return {
    kind: 'conditional',
    category: form.category,
    period: { from: form.from, to: form.to },
    timeBand: form.anyTime ? null : { start: form.timeStart, end: form.timeEnd },
    skill: form.skill as SkillLevel,
    sizeMin,
    sizeMax,
    departure: form.departure,
    maxTravelMinutes: Number(form.maxTravelMinutes),
    fishingTrait: form.category === 'fishing' ? form.fishingTrait : null,
    preferredPlaceId: form.preferredPlaceId || null,
  };
}

type Intro =
  | { kind: 'ai'; missing: DraftField[] }
  | { kind: 'unavailable'; message: string }
  | { kind: 'direct' };

export function MatchIntake({ userId, onRegistered }: { userId: string; onRegistered: () => Promise<void> }) {
  const [options, setOptions] = useState<MatchOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [source, setSource] = useState<RequestSource>('form');
  const [intro, setIntro] = useState<Intro>({ kind: 'direct' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function loadOptions() {
    try {
      setOptions(await api<MatchOptions>('GET', '/api/match/options'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }
  useEffect(() => {
    void loadOptions();
  }, []);

  if (!options) {
    return (
      <Card title="새 모임 조건">
        {loadError ? (
          <Notice tone="error">
            <p>{loadError}</p>
            <Button variant="secondary" onClick={() => void loadOptions()}>
              다시 시도
            </Button>
          </Notice>
        ) : (
          <p className="muted">불러오는 중…</p>
        )}
      </Card>
    );
  }
  const opts = options;

  function open(next: FormState, nextSource: RequestSource, nextIntro: Intro) {
    setForm(next);
    setSource(nextSource);
    setIntro(nextIntro);
    setFields({});
    setError(null);
    setDone(null);
  }

  async function parse() {
    setParsing(true);
    setError(null);
    setFields({});
    try {
      const answer = await api<ParseResponse>('POST', '/api/match/parse', { text });
      if (answer.status === 'parsed') open(draftForm(opts, answer.draft), 'ai', { kind: 'ai', missing: answer.missing });
      else open(emptyForm(opts), 'form', { kind: 'unavailable', message: answer.message });
    } catch (e) {
      if (e instanceof ApiError && e.fields.text) setFields({ text: e.fields.text });
      else setError(errorMessage(e));
    } finally {
      setParsing(false);
    }
  }

  async function register(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const conditions = conditionsOf(form);
    if (!conditions) {
      setFields({ category: '종목을 선택해 주세요.' });
      return;
    }
    setSaving(true);
    setError(null);
    setFields({});
    try {
      const body: MatchRegistrationInput = { conditions, source, confirmed: true };
      await api<MatchRequestResponse>('POST', `/api/users/${userId}/match-requests`, body);
      setForm(null);
      setText('');
      setIntro({ kind: 'direct' });
      setDone('대기열에 등록했습니다. 조건이 맞는 모임이 생기면 제안이 도착합니다. 토큰은 아직 예치되지 않았습니다.');
      await onRegistered();
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length > 0) setFields(e.fields);
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const update = (patch: Partial<FormState>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const chooseCategory = (category: SelectableCategoryId) =>
    setForm((f) => {
      if (!f) return f;
      const kindChanged = (f.category === 'baseball') !== (category === 'baseball');
      return {
        ...f,
        category,
        skill: opts.profile.skills[category] ?? f.skill,
        fishingTrait: category === 'fishing' ? f.fishingTrait : null,
        preferredPlaceId: opts.points.some((p) => p.id === f.preferredPlaceId && p.category === category) ? f.preferredPlaceId : '',
        ...(kindChanged ? { sizeMin: sizeDefault(opts, category), sizeMax: sizeDefault(opts, category) } : {}),
      };
    });

  const restricted = opts.restrictedUntil;
  const marine = form?.category ? isMarineCategory(form.category) : false;
  const games = opts.games.filter((g) => g.selectable);

  return (
    <Card title="새 모임 조건">
      {restricted && (
        <Notice tone="error">노쇼로 인한 매칭 제한 중입니다. {formatSeoulDateTime(restricted)}까지 새 요청을 등록할 수 없습니다.</Notice>
      )}
      {done && <Notice tone="success">{done}</Notice>}
      <Field label="원하는 모임을 한 문장으로" htmlFor="match-text" error={fields.text}>
        <textarea
          id="match-text"
          value={text}
          maxLength={300}
          rows={3}
          placeholder="예: 이번 주말 오전에 송정에서 서핑 초보 3명, 해운대구 출발"
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <div className="button-row">
        <Button disabled={parsing || text.trim() === ''} onClick={() => void parse()}>
          {parsing ? '정리 중…' : '자연어로 채우기'}
        </Button>
        <Button variant="secondary" disabled={parsing} onClick={() => open(emptyForm(opts), 'form', { kind: 'direct' })}>
          직접 입력
        </Button>
      </div>
      {error && !form && <Notice tone="error">{error}</Notice>}

      {form && (
        <form className="stack intake-form" onSubmit={(e) => void register(e)} noValidate>
          {intro.kind === 'ai' && (
            <Notice>
              <p>AI가 문장을 조건으로 정리했습니다. 아래 값을 확인하고 필요하면 고친 뒤 등록하세요.</p>
              {intro.missing.length > 0 && (
                <p>
                  <strong>직접 입력이 필요한 항목:</strong> {intro.missing.map((m) => MISSING_LABELS[m]).join(', ')}
                </p>
              )}
            </Notice>
          )}
          {intro.kind === 'unavailable' && (
            <Notice tone="error">
              <p>{intro.message}</p>
            </Notice>
          )}
          {intro.kind === 'direct' && <p className="muted small">직접 입력: 기본값이 채워져 있습니다. 확인하고 고친 뒤 등록하세요.</p>}

          <FieldGroup legend="종목" id="intake-category" error={fields.category}>
            <Segmented
              name="intake-category"
              value={form.category}
              choices={SELECTABLE_CATEGORIES.map((c) => ({ id: c.id, label: c.label }))}
              onChange={chooseCategory}
            />
          </FieldGroup>

          {marine && (
            <>
              <FieldGroup legend={`희망 기간 (오늘부터 ${opts.limits.lastDate}까지)`} id="intake-period" error={fields['period.from'] ?? fields['period.to']}>
                <div className="row">
                  <input
                    type="date"
                    aria-label="시작일"
                    value={form.from}
                    min={opts.today}
                    max={opts.limits.lastDate}
                    onChange={(e) => update({ from: e.target.value })}
                  />
                  <span>~</span>
                  <input
                    type="date"
                    aria-label="종료일"
                    value={form.to}
                    min={form.from || opts.today}
                    max={opts.limits.lastDate}
                    onChange={(e) => update({ to: e.target.value })}
                  />
                </div>
              </FieldGroup>
              <FieldGroup legend="시간대" id="intake-time" error={fields.timeBand}>
                <label className="row small">
                  <input type="checkbox" checked={form.anyTime} onChange={(e) => update({ anyTime: e.target.checked })} /> 시간 무관
                </label>
                {!form.anyTime && (
                  <div className="row">
                    <input type="time" aria-label="시작 시각" value={form.timeStart} onChange={(e) => update({ timeStart: e.target.value })} />
                    <span>~</span>
                    <input type="time" aria-label="종료 시각" value={form.timeEnd} onChange={(e) => update({ timeEnd: e.target.value })} />
                  </div>
                )}
              </FieldGroup>
              <FieldGroup legend="내 숙련도 (1 입문 ~ 4 숙련)" id="intake-skill" error={fields.skill}>
                <Segmented
                  name="intake-skill"
                  value={form.skill}
                  choices={SKILL_LEVELS.map((s) => ({ id: s, label: String(s) }))}
                  onChange={(skill) => update({ skill })}
                />
              </FieldGroup>
            </>
          )}

          {form.category === 'baseball' && (
            <>
              <Field label="경기" htmlFor="intake-game" error={fields.gameId}>
                <select id="intake-game" value={form.gameId} onChange={(e) => update({ gameId: e.target.value })}>
                  <option value="">경기를 선택해 주세요</option>
                  {games.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.homeTeam} vs {g.awayTeam} · {formatSeoulDateTime(g.startsAt)} · {g.stadium.name}
                    </option>
                  ))}
                </select>
              </Field>
              {games[0]?.syntheticLabel && <p className="muted small">{games[0].syntheticLabel}</p>}
              <FieldGroup legend="응원 구역" id="intake-zone" error={fields.zone}>
                <Segmented
                  name="intake-zone"
                  value={form.zone}
                  choices={BASEBALL_ZONES.map((z) => ({ id: z.id, label: z.label }))}
                  onChange={(zone) => update({ zone })}
                />
              </FieldGroup>
            </>
          )}

          {form.category && (
            <FieldGroup legend={`인원 (나 포함, ${opts.limits.sizeMin}~${opts.limits.sizeMax}명)`} id="intake-size" error={fields.size}>
              <div className="row">
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="최소 인원"
                  min={opts.limits.sizeMin}
                  max={opts.limits.sizeMax}
                  value={form.sizeMin}
                  onChange={(e) => update({ sizeMin: e.target.value })}
                />
                <span>~</span>
                <input
                  type="number"
                  inputMode="numeric"
                  aria-label="최대 인원"
                  min={opts.limits.sizeMin}
                  max={opts.limits.sizeMax}
                  value={form.sizeMax}
                  onChange={(e) => update({ sizeMax: e.target.value })}
                />
                <span>명</span>
              </div>
            </FieldGroup>
          )}

          {marine && form.category && (
            <>
              <Field label="출발지" htmlFor="intake-departure" error={fields.departure}>
                <select id="intake-departure" value={form.departure} onChange={(e) => update({ departure: e.target.value as DistrictId })}>
                  {REGIONS.map((r) => (
                    <optgroup key={r.id} label={r.label}>
                      {districtsOf(r.id).map((d) => (
                        <option key={d.id} value={d.id}>
                          {r.label} {d.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
              <Field
                label={`최대 편도 이동시간 (${opts.limits.travelMin}~${opts.limits.travelMax}분)`}
                htmlFor="intake-travel"
                error={fields.maxTravelMinutes}
              >
                <input
                  id="intake-travel"
                  type="number"
                  inputMode="numeric"
                  min={opts.limits.travelMin}
                  max={opts.limits.travelMax}
                  value={form.maxTravelMinutes}
                  onChange={(e) => update({ maxTravelMinutes: e.target.value })}
                />
              </Field>
              {form.category === 'fishing' && (
                <FieldGroup legend="장소 특성 (선택)" id="intake-trait" error={fields.fishingTrait}>
                  <Segmented
                    name="intake-trait"
                    value={form.fishingTrait ?? 'any'}
                    choices={[{ id: 'any', label: '상관없음' }, ...FISHING_TRAITS.map((t) => ({ id: t.id, label: t.label }))]}
                    onChange={(v) => update({ fishingTrait: v === 'any' ? null : v })}
                  />
                </FieldGroup>
              )}
              <Field label="희망 포인트 (선택)" htmlFor="intake-point" error={fields.preferredPlaceId}>
                <select id="intake-point" value={form.preferredPlaceId} onChange={(e) => update({ preferredPlaceId: e.target.value })}>
                  <option value="">상관없음</option>
                  {opts.points
                    .filter((p) => p.category === form.category)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </Field>
            </>
          )}

          <p className="muted small">
            등록할 때는 토큰이 움직이지 않습니다. 모임 제안을 확인하고 동의할 때 데모 토큰 {opts.escrowTokens}개가 예치됩니다. (사용 가능{' '}
            {opts.available}토큰)
          </p>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="button-row">
            <Button type="submit" disabled={saving || restricted !== null || !form.category}>
              {saving ? '등록 중…' : '이 조건으로 등록'}
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => setForm(null)}>
              닫기
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
