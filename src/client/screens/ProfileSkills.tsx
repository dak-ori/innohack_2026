// 종목별 숙련도: each selectable category on/off with a level 1–4. Categories from before the pivot
// that are still stored are listed read-only as "이전 기록".
import type { Interest } from '../../shared/api.ts';
import {
  categoryLabel,
  categoryOf,
  meetingKindLabel,
  SKILL_LEVELS,
  skillTier,
  skillTierLabel,
  type SelectableCategoryId,
} from '../../shared/domain.ts';
import { Chip, FieldGroup, Segmented } from '../components/ui.tsx';
import type { SkillChoice } from './profile-form.ts';

const LEVEL_CHOICES = SKILL_LEVELS.map((level) => ({ id: level, label: String(level) }));

export function ProfileSkills({
  value,
  legacy,
  error,
  rowErrors,
  onChange,
}: {
  value: SkillChoice[];
  legacy: Interest[];
  /** The `interests` field error. */
  error?: string;
  /** `interests.<i>` errors by category. */
  rowErrors: Partial<Record<SelectableCategoryId, string>>;
  onChange: (value: SkillChoice[]) => void;
}) {
  const update = (category: SelectableCategoryId, patch: Partial<SkillChoice>) =>
    onChange(value.map((choice) => (choice.category === category ? { ...choice, ...patch } : choice)));

  return (
    <FieldGroup legend="하는 종목과 숙련도 (1–4)" id="profile-interests" error={error}>
      <p className="muted small">
        하는 종목을 켜고 숙련도를 고르세요. 숙련도 1–2는 {skillTierLabel('beginner')}, 3–4는 {skillTierLabel('other')}
        로 구분하며, 시연용 적합도 기준(파고·풍속 상한)이 이 구분에 따라 달라집니다.
      </p>
      <ul className="skill-list">
        {value.map((choice) => {
          const category = categoryOf(choice.category);
          const rowError = rowErrors[choice.category];
          const errorId = `profile-interest-${choice.category}-error`;
          return (
            <li key={choice.category} className={`skill-row${choice.on ? ' skill-row-on' : ''}`}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={choice.on}
                  aria-describedby={rowError ? errorId : undefined}
                  onChange={(e) => update(choice.category, { on: e.target.checked })}
                />
                <span>{category.label}</span>
                <Chip>{meetingKindLabel(category.kind)}</Chip>
              </label>
              {choice.on && (
                <div className="skill-level" role="radiogroup" aria-label={`${category.label} 숙련도`}>
                  <Segmented
                    name={`profile-skill-${choice.category}`}
                    value={choice.skill}
                    choices={LEVEL_CHOICES}
                    onChange={(skill) => update(choice.category, { skill })}
                  />
                  <span className="muted small">
                    숙련도 {choice.skill} · {skillTierLabel(skillTier(choice.skill))}
                  </span>
                </div>
              )}
              {rowError && (
                <p className="field-error" id={errorId} role="alert">
                  {rowError}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {legacy.length > 0 && (
        <div className="legacy-interests">
          <p className="muted small">이전 기록 — 전환 이전에 저장된 종목입니다. 수정할 수 없고 새 신청에는 쓰이지 않습니다.</p>
          <div className="chips">
            {legacy.map((interest) => (
              <Chip key={interest.category}>
                {categoryLabel(interest.category)} · 숙련도 {interest.skill} · 이전 기록
              </Chip>
            ))}
          </div>
        </div>
      )}
    </FieldGroup>
  );
}
