// 근무 형태와 근무표: 주간 (요일 + 시작·종료, optional) or 교대 (a dated shift table).
// An end time at or before the start means the work ends on the next day (자정을 넘는 근무); every
// row shows the interval that will be stored. The schedule is private to its owner.
import { WORK_TYPES } from '../../shared/domain.ts';
import { workInterval } from '../../shared/schedule.ts';
import { addDays, formatSeoulRange, seoulInstant } from '../../shared/time.ts';
import { Button, FieldGroup, Segmented } from '../components/ui.tsx';
import { nextRowKey, type ShiftRow, type WorkForm } from './profile-form.ts';

/** Monday first, as Korean calendars and rosters list the week. Ids are 0 = 일요일 … 6 = 토요일. */
const WEEKDAYS = [
  { id: 1, label: '월' },
  { id: 2, label: '화' },
  { id: 3, label: '수' },
  { id: 4, label: '목' },
  { id: 5, label: '금' },
  { id: 6, label: '토' },
  { id: 0, label: '일' },
] as const;

const OVERNIGHT = '다음 날 종료 · 자정을 넘는 근무';

const isTime = (value: string): boolean => seoulInstant('2026-01-01', value) !== null;
const isDate = (value: string): boolean => seoulInstant(value, '00:00') !== null;

function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours > 0 && `${hours}시간`, rest > 0 && `${rest}분`].filter(Boolean).join(' ');
}

/** The interval a shift row stands for, or null while the row is incomplete. */
function describeShift(row: ShiftRow): { text: string; overnight: boolean } | null {
  if (!isDate(row.date) || !isTime(row.start) || !isTime(row.end)) return null;
  const interval = workInterval(row.date, row.start, row.end);
  if (!interval) return null;
  return {
    text: `${formatSeoulRange(new Date(interval.start), new Date(interval.end))} · ${durationText((interval.end - interval.start) / 60_000)}`,
    overnight: row.end <= row.start,
  };
}

export interface WorkErrors {
  workType?: string;
  dayWork?: string;
  shifts?: string;
  /** `work.shifts.<i>` errors by row key. */
  rows: Record<number, string>;
}

function DayWorkEditor({
  value,
  error,
  set,
}: {
  value: WorkForm;
  error?: string;
  set: (patch: Partial<WorkForm>) => void;
}) {
  const toggleDay = (day: number, on: boolean) =>
    set({ weekdays: on ? [...value.weekdays, day] : value.weekdays.filter((d) => d !== day) });
  const timesReady = isTime(value.dayStart) && isTime(value.dayEnd);
  const overnight = timesReady && value.dayEnd <= value.dayStart;
  const invalid = error ? { 'aria-invalid': true, 'aria-describedby': 'profile-dayWork-error' } : {};

  return (
    <FieldGroup legend="주간 근무 시간" id="profile-dayWork" error={error}>
      <label className="check">
        <input type="checkbox" checked={value.dayEntered} onChange={(e) => set({ dayEntered: e.target.checked })} />
        근무 요일과 시간을 입력합니다
      </label>
      {!value.dayEntered ? (
        <p className="muted small">
          근무표 미입력 — 근무 시간과 겹치는지 확인하지 않고 모임 시간을 찾습니다. 나중에 입력해도 됩니다.
        </p>
      ) : (
        <>
          <div className="segmented weekday-grid" role="group" aria-label="근무 요일">
            {WEEKDAYS.map((day) => {
              const on = value.weekdays.includes(day.id);
              return (
                <label key={day.id} className={on ? 'selected' : ''}>
                  <input type="checkbox" checked={on} onChange={(e) => toggleDay(day.id, e.target.checked)} />
                  {day.label}
                </label>
              );
            })}
          </div>
          <div className="time-pair">
            <label className="time-cell">
              <span className="cell-caption">시작</span>
              <input type="time" value={value.dayStart} onChange={(e) => set({ dayStart: e.target.value })} {...invalid} />
            </label>
            <label className="time-cell">
              <span className="cell-caption">종료</span>
              <input type="time" value={value.dayEnd} onChange={(e) => set({ dayEnd: e.target.value })} {...invalid} />
            </label>
          </div>
          <p className="small work-summary">
            {timesReady ? (
              <>
                선택한 요일마다 {value.dayStart}–{value.dayEnd}
                {overnight && <span className="overnight-chip">{OVERNIGHT}</span>}
              </>
            ) : (
              <span className="muted">시작·종료 시각을 입력해 주세요.</span>
            )}
          </p>
          <p className="muted small">종료 시각이 시작 시각과 같거나 이르면 다음 날 끝나는 근무로 저장합니다.</p>
        </>
      )}
    </FieldGroup>
  );
}

function ShiftRowEditor({
  row,
  index,
  error,
  onChange,
  onRemove,
}: {
  row: ShiftRow;
  index: number;
  error?: string;
  onChange: (patch: Partial<ShiftRow>) => void;
  onRemove: () => void;
}) {
  const described = describeShift(row);
  const errorId = `profile-shift-${row.key}-error`;
  const invalid = error ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
  return (
    <li className="shift-row">
      <div className="shift-head">
        <strong>근무 {index + 1}</strong>
        <Button variant="ghost" aria-label={`근무 ${index + 1} 삭제`} onClick={onRemove}>
          삭제
        </Button>
      </div>
      <label className="time-cell shift-wide">
        <span className="cell-caption">시작 날짜</span>
        <input type="date" value={row.date} onChange={(e) => onChange({ date: e.target.value })} {...invalid} />
      </label>
      <label className="time-cell">
        <span className="cell-caption">시작</span>
        <input type="time" value={row.start} onChange={(e) => onChange({ start: e.target.value })} {...invalid} />
      </label>
      <label className="time-cell">
        <span className="cell-caption">종료</span>
        <input type="time" value={row.end} onChange={(e) => onChange({ end: e.target.value })} {...invalid} />
      </label>
      <label className="time-cell shift-wide">
        <span className="cell-caption">메모 (선택)</span>
        <input value={row.label} placeholder="예: 야간" onChange={(e) => onChange({ label: e.target.value })} {...invalid} />
      </label>
      <p className="small shift-wide work-summary">
        {described ? (
          <>
            {described.text}
            {described.overnight && <span className="overnight-chip">{OVERNIGHT}</span>}
          </>
        ) : (
          <span className="muted">날짜와 시작·종료 시각을 입력하면 저장될 근무 시간이 표시됩니다.</span>
        )}
      </p>
      {error && (
        <p className="field-error shift-wide" id={errorId} role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function ShiftEditor({
  value,
  errors,
  set,
}: {
  value: WorkForm;
  errors: WorkErrors;
  set: (patch: Partial<WorkForm>) => void;
}) {
  // A new row continues the roster: the day after the last row, with the same hours and memo.
  function addShift() {
    const last = value.shifts.at(-1);
    const next: ShiftRow = last
      ? { ...last, key: nextRowKey(), date: isDate(last.date) ? addDays(last.date, 1) : '' }
      : { key: nextRowKey(), date: '', start: '', end: '', label: '' };
    set({ shifts: [...value.shifts, next] });
  }
  const change = (key: number, patch: Partial<ShiftRow>) =>
    set({ shifts: value.shifts.map((row) => (row.key === key ? { ...row, ...patch } : row)) });
  const remove = (key: number) => set({ shifts: value.shifts.filter((row) => row.key !== key) });

  return (
    <FieldGroup legend="교대 근무표" id="profile-shifts" error={errors.shifts}>
      <p className="muted small">
        근무가 시작하는 날짜별로 시작·종료 시각을 넣습니다. 종료 시각이 시작 시각과 같거나 이르면 다음 날 끝나는
        근무(자정을 넘는 근무)로 저장합니다. 예: 22:00 시작, 06:00 종료 → 다음 날 06:00까지.
      </p>
      {value.shifts.length === 0 ? (
        <p className="muted small">
          근무표 미입력 — 입력한 근무가 없습니다. 근무 시간과 겹치는지 확인하지 않고 모임 시간을 찾습니다.
        </p>
      ) : (
        <ol className="shift-list">
          {value.shifts.map((row, index) => (
            <ShiftRowEditor
              key={row.key}
              row={row}
              index={index}
              error={errors.rows[row.key]}
              onChange={(patch) => change(row.key, patch)}
              onRemove={() => remove(row.key)}
            />
          ))}
        </ol>
      )}
      <Button variant="secondary" onClick={addShift}>
        근무 추가
      </Button>
    </FieldGroup>
  );
}

export function ProfileWork({
  value,
  errors,
  onChange,
}: {
  value: WorkForm;
  errors: WorkErrors;
  onChange: (value: WorkForm) => void;
}) {
  const set = (patch: Partial<WorkForm>) => onChange({ ...value, ...patch });
  return (
    <>
      <p className="privacy-note" role="note">
        <strong>비공개</strong> 근무표는 본인만 볼 수 있습니다. 다른 참여자에게 공개되지 않으며, 모임 시간이 근무와
        겹치지 않는지 확인하는 데만 씁니다.
      </p>
      <FieldGroup legend="근무 형태" id="profile-workType" error={errors.workType}>
        <Segmented
          name="profile-workType"
          value={value.workType}
          choices={WORK_TYPES}
          onChange={(workType) => set({ workType })}
        />
        <p className="muted small">저장하면 선택한 근무 형태의 근무표만 남습니다.</p>
      </FieldGroup>
      {value.workType === 'day' ? (
        <DayWorkEditor value={value} error={errors.dayWork} set={set} />
      ) : (
        <ShiftEditor value={value} errors={errors} set={set} />
      )}
    </>
  );
}
