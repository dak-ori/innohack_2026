import { isDeepStrictEqual } from 'node:util';
import { REGIONS } from '../shared/domain.ts';
import { snapshotData } from '../server/db.ts';
import { advanceClock, resetDemo } from '../server/services/demo.ts';
import { listUsers } from '../server/services/users.ts';
import { check, type Scenario } from './harness.ts';

export const smoke: Scenario = {
  id: 'smoke',
  title: '기본 동작: 시드, 시간 넘기기, 초기화',
  run({ app, fact }) {
    // 1. Seed
    const users = listUsers(app);
    const regions = new Set(users.map((u) => u.region));
    fact('users', users.length);
    fact('regions', regions.size);
    check(users.length > 0, 'the seed has no users');
    check(regions.size === REGIONS.length, `expected ${REGIONS.length} regions, got ${regions.size}`);
    const seedState = snapshotData(app.db);

    // 2. Demo clock
    const before = app.clock.now().getTime();
    const clock = advanceClock(app, { minutes: 90 });
    const advancedMinutes = (Date.parse(clock.now) - before) / 60_000;
    check(advancedMinutes === 90, `clock advanced ${advancedMinutes} minutes instead of 90`);
    fact('clock_advanced_minutes', advancedMinutes);

    // 3. Reset
    resetDemo(app);
    const restored = isDeepStrictEqual(snapshotData(app.db), seedState) && app.clock.offsetMs() === 0;
    check(restored, 'reset did not restore the seed state and real time');
    fact('reset_restored', restored);
  },
};
