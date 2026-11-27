import { isDeepStrictEqual } from 'node:util';
import { CATEGORIES, REGIONS } from '../shared/domain.ts';
import { snapshotData } from '../server/db.ts';
import { findSession, listPersonas, mockLogin } from '../server/services/auth.ts';
import { advanceClock, resetDemo } from '../server/services/demo.ts';
import { listUsers, updateProfile } from '../server/services/users.ts';
import { check, type Scenario } from './harness.ts';

export const smoke: Scenario = {
  id: 'smoke',
  title: '기본 동작: 시드, 모의 로그인, 프로필, 시간 넘기기, 초기화',
  run({ app, fact }) {
    // 1. Seed
    const users = listUsers(app);
    const categories = new Set(users.flatMap((u) => u.interests.map((i) => i.category)));
    const regions = new Set(users.map((u) => u.region));
    const districts = new Set(users.map((u) => u.district));
    fact('users', users.length);
    fact('categories', categories.size);
    fact('regions', regions.size);
    fact('districts', districts.size);
    check(users.length >= 60, `expected at least 60 seeded users, got ${users.length}`);
    check(categories.size === CATEGORIES.length, `expected ${CATEGORIES.length} categories, got ${categories.size}`);
    check(regions.size === REGIONS.length, `expected ${REGIONS.length} regions, got ${regions.size}`);
    check(districts.size >= 12, `expected at least 12 districts, got ${districts.size}`);
    const seedState = snapshotData(app.db);

    // 2. Mock login as a featured persona
    const persona = listPersonas(app)[0];
    check(persona !== undefined, 'no featured persona in the seed');
    const session = mockLogin(app, { provider: 'kakao', userId: persona.id });
    check(findSession(app, session.id)?.userId === persona.id, 'login did not create a session for the persona');
    fact('login', `${persona.id}/kakao`);

    // 3. Profile update
    const updated = updateProfile(app, persona.id, {
      nickname: '스모크테스트',
      birthYear: 1995,
      gender: persona.gender,
      region: 'ulsan',
      district: 'ulsan-nam',
    });
    check(updated.nickname === '스모크테스트' && updated.district === 'ulsan-nam', 'profile update was not stored');
    fact('profile_updated', true);

    // 4. Demo clock
    const before = app.clock.now().getTime();
    const clock = advanceClock(app, { minutes: 90 });
    const advancedMinutes = (Date.parse(clock.now) - before) / 60_000;
    check(advancedMinutes === 90, `clock advanced ${advancedMinutes} minutes instead of 90`);
    fact('clock_advanced_minutes', advancedMinutes);

    // 5. Reset
    resetDemo(app);
    const restored = isDeepStrictEqual(snapshotData(app.db), seedState) && app.clock.offsetMs() === 0;
    check(restored, 'reset did not restore the seed state and real time');
    fact('reset_restored', restored);
  },
};
