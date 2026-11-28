// 닉네임, 출생연도, 성별, 주 활동 권역 → 구·군: the fields a new demo account and the profile share.
// Values are sent as entered; the server validates and its Korean messages appear next to each input.
import {
  districtsOf,
  GENDERS,
  NICKNAME_MAX,
  NICKNAME_MIN,
  REGIONS,
  type DistrictId,
  type Gender,
  type RegionId,
} from '../../shared/domain.ts';
import { Field, FieldGroup, Segmented } from './ui.tsx';

export interface BasicFields {
  nickname: string;
  /** As typed; sent as a number. */
  birthYear: string;
  /** Null until chosen (a new account starts with nothing selected). */
  gender: Gender | null;
  region: RegionId | null;
  district: DistrictId | null;
}

export const EMPTY_BASICS: BasicFields = { nickname: '', birthYear: '', gender: null, region: null, district: null };

/** The request body fields of `BasicFields`. */
export const basicsBody = (value: BasicFields) => ({
  nickname: value.nickname,
  birthYear: Number(value.birthYear),
  gender: value.gender,
  region: value.region,
  district: value.district,
});

export function ProfileBasics({
  idPrefix,
  value,
  errors,
  onChange,
}: {
  /** Prefix of the input ids, unique per form on the page. */
  idPrefix: string;
  value: BasicFields;
  /** Server field errors keyed `nickname`, `birthYear`, `gender`, `region`, `district`. */
  errors: Record<string, string>;
  onChange: (value: BasicFields) => void;
}) {
  const invalid = (name: string) =>
    errors[name] ? { 'aria-invalid': true, 'aria-describedby': `${idPrefix}-${name}-error` } : {};

  // A 구·군 belongs to one 권역: choosing another 권역 moves to its first 구·군.
  function changeRegion(region: RegionId) {
    const first = districtsOf(region)[0];
    if (!first) throw new Error(`No districts for region ${region}`);
    onChange({ ...value, region, district: first.id });
  }

  return (
    <>
      <Field label={`닉네임 (${NICKNAME_MIN}~${NICKNAME_MAX}자)`} htmlFor={`${idPrefix}-nickname`} error={errors.nickname}>
        <input
          id={`${idPrefix}-nickname`}
          value={value.nickname}
          maxLength={NICKNAME_MAX}
          autoComplete="nickname"
          onChange={(e) => onChange({ ...value, nickname: e.target.value })}
          {...invalid('nickname')}
        />
      </Field>
      <Field label="출생연도" htmlFor={`${idPrefix}-birthYear`} error={errors.birthYear}>
        <input
          id={`${idPrefix}-birthYear`}
          inputMode="numeric"
          placeholder="예: 1994"
          value={value.birthYear}
          onChange={(e) => onChange({ ...value, birthYear: e.target.value })}
          {...invalid('birthYear')}
        />
      </Field>
      <FieldGroup legend="성별" id={`${idPrefix}-gender`} error={errors.gender}>
        <Segmented
          name={`${idPrefix}-gender`}
          value={value.gender}
          choices={GENDERS}
          onChange={(gender) => onChange({ ...value, gender })}
        />
      </FieldGroup>
      <FieldGroup legend="주 활동 권역" id={`${idPrefix}-region`} error={errors.region}>
        <Segmented name={`${idPrefix}-region`} value={value.region} choices={REGIONS} onChange={changeRegion} />
      </FieldGroup>
      <Field label="구·군" htmlFor={`${idPrefix}-district`} error={errors.district}>
        <select
          id={`${idPrefix}-district`}
          value={value.district ?? ''}
          disabled={value.region === null}
          onChange={(e) => onChange({ ...value, district: e.target.value as DistrictId })}
          {...invalid('district')}
        >
          {value.region === null ? (
            <option value="">주 활동 권역을 먼저 선택하세요</option>
          ) : (
            districtsOf(value.region).map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))
          )}
        </select>
      </Field>
    </>
  );
}
