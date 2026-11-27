import type { AppContext } from '../context.ts';
import { PRESETS, type ActivePreset } from '../../shared/presets.ts';
import type { CategoryId } from '../../shared/domain.ts';
import { addDays, seoulDateKey } from '../../shared/time.ts';
import { forbidden, HttpError, validationError } from '../http/errors.ts';
import { resetDemo, setClock } from './demo.ts';
import { topup } from './ledger.ts';
import { registerRequest, matchDefaults, listRequests } from './match-requests.ts';
import { checkinWindow, meetingRow } from './attendance.ts';

const loading = new WeakSet<AppContext>();
export async function loadPreset(app: AppContext, input: unknown): Promise<ActivePreset> {
  if (!app.demoMode) throw forbidden('데모 모드에서만 사용할 수 있습니다.');
  const id = (input as { id?: unknown } | undefined)?.id;
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) throw validationError({ id: '시연 시나리오를 선택해 주세요.' });
  if (loading.has(app))
    throw new HttpError(409, 'preset_loading', '다른 시나리오를 준비 중입니다. 잠시 후 다시 시도해 주세요.');
  loading.add(app);
  try {
    resetDemo(app);
    const users = ['u01', 'u02', 'u03', 'u04'];
    const all = preset.id === 'escrow-failure' ? [...users, 'u05', 'u06', 'u07'] : users;
    for (const userId of all)
      topup(app, {
        userId,
        amount: preset.id === 'escrow-failure' && userId === 'u04' ? 6 : 20,
        idempotencyKey: `preset:${preset.id}:${userId}`,
      });
    const category: CategoryId = preset.id === 'online-normal' ? 'online-study' : 'futsal';
    function register(userId: string, kind: CategoryId) {
      const c = matchDefaults(app, userId)[kind];
      registerRequest(app, userId, {
        ...c,
        consent: true,
        windows: [{ date: addDays(seoulDateKey(app.clock.now()), 3), start: '19:00', end: '22:00' }],
        sizeMin: 4,
        sizeMax: 4,
        ageMin: 14,
        ageMax: 80,
        ageRequired: false,
        genderRequired: false,
        genderMix: 'any',
        skill: 2,
        skillRequired: false,
        ...(kind !== 'online-study'
          ? { departure: 'busan-haeundae', maxTravelMinutes: 180, maxExtraCostKrw: 200000 }
          : {}),
      });
    }
    const resume = app.jobs.hold();
    try {
      if (preset.id === 'escrow-failure') {
        for (const userId of ['u05', 'u06', 'u07']) register(userId, 'boardgame');
        for (const userId of users.slice(0, 3)) register(userId, 'futsal');
        register('u04', 'boardgame');
        register('u04', 'futsal');
      } else
        for (const userId of preset.id === 'insufficient-people' ? users.slice(0, 3) : users)
          register(userId, category);
    } finally {
      resume();
    }
    await app.jobs.queuedIdle();
    const meeting = listRequests(app, 'u01').requests.find((r) => r.category === category)?.meeting;
    const meetingId = meeting?.id ?? null;
    if (meetingId) {
      const row = meetingRow(app, meetingId);
      setClock(app, {
        at: category === 'online-study' ? row.starts_at : new Date(checkinWindow(row).open).toISOString(),
      });
    }
    const result: ActivePreset = { ...preset, presenterId: 'u01', userIds: users, meetingId };
    app.db
      .prepare('INSERT INTO app_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('active_preset', JSON.stringify(result));
    return result;
  } finally {
    loading.delete(app);
  }
}
export function activePreset(app: AppContext): ActivePreset | null {
  const row = app.db.prepare("SELECT value FROM app_state WHERE key='active_preset'").get() as
    | { value: string }
    | undefined;
  return row ? (JSON.parse(row.value) as ActivePreset) : null;
}
