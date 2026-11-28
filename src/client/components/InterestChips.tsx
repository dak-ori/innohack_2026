// 종목별 숙련도 as chips. A category from before the pivot is still shown, marked "이전 기록".
import type { Interest } from '../../shared/api.ts';
import { categoryLabel, categoryOf } from '../../shared/domain.ts';
import { Chip } from './ui.tsx';

export function InterestChips({ interests }: { interests: Interest[] }) {
  if (interests.length === 0) return null;
  return (
    <span className="chips">
      {interests.map((i) => (
        <Chip key={i.category}>
          {categoryLabel(i.category)} · 숙련도 {i.skill}
          {!categoryOf(i.category).selectable && ' · 이전 기록'}
        </Chip>
      ))}
    </span>
  );
}
