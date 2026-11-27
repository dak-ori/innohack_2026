import type { AppContext } from '../server/context.ts';
import { registerRequest, withdrawRequest } from '../server/services/match-requests.ts';
import { submitRating } from '../server/services/ratings.ts';
import { meetingRow, confirmationEnd } from '../server/services/attendance.ts';
import { processMeetingClock } from '../server/services/settlement.ts';
import { check, type Scenario } from './harness.ts';
import { attendanceFixture, verifyFixtureMember } from './attendance.ts';
import { dayKey, fixtureUser, form, requestOf, factLedger, type FixtureUser } from './match-fixtures.ts';

export function finishFixture(app: AppContext, id: string, users: FixtureUser[]) {
  app.clock.set(new Date(meetingRow(app, id).starts_at));
  for (const u of users) verifyFixtureMember(app, id, u.id);
  app.clock.set(new Date(meetingRow(app, id).ends_at));
  processMeetingClock(app);
}
export const ratingFeedback: Scenario = {
  id: 'rating-feedback',
  title: '상호 평가로 다음 매칭 선택 변화',
  async run(run) {
    const { app, fact } = run;
    const history = await attendanceFixture(app, 'futsal', ['X', 'Y', 'Z', 'P']);
    finishFixture(app, history.id, history.users);
    const p = history.users[3]!;
    submitRating(app, history.id, history.users[0]!.id, p.id, { manner: 5, punctuality: 5, skillFit: 0 });
    const abc = ['A', 'B', 'C'].map((label) => fixtureUser(app, label, { tokens: 20 }));
    const q = fixtureUser(app, 'Q', { tokens: 20 });
    async function round() {
      const gate = app.jobs.hold();
      try {
        for (const u of [...abc, q, p])
          registerRequest(
            app,
            u.id,
            form(app, u, 'futsal', {
              windows: [{ date: dayKey(app, 3), start: '19:00', end: '22:00' }],
              sizeMin: 4,
              sizeMax: 4,
            }),
          );
      } finally {
        gate();
      }
      await app.jobs.idle();
      const meeting = requestOf(app, abc[0]!, 'futsal').meeting;
      check(meeting !== null, 'round missing');
      return meeting;
    }
    const first = await round();
    const pickedP = first.members.some((m) => m.nickname === '매칭P');
    check(pickedP, 'higher-rated later P not picked');
    fact('first_pick', 'P');
    withdrawRequest(app, q.id, requestOf(app, q, 'futsal').id);
    finishFixture(app, first.id, [...abc, p]);
    for (const u of abc) submitRating(app, first.id, u.id, p.id, { manner: 1, punctuality: 1, skillFit: 0 });
    let duplicate = false;
    try {
      submitRating(app, first.id, abc[0]!.id, p.id, { manner: 1, punctuality: 1, skillFit: 0 });
    } catch {
      duplicate = true;
    }
    check(duplicate, 'duplicate allowed');
    fact('duplicate_rating', 'rejected');
    const second = await round();
    check(
      second.members.some((m) => m.nickname === '매칭Q'),
      'new ratings did not pick Q',
    );
    fact('second_pick', 'Q');
    const missing = await attendanceFixture(app, 'futsal', ['N', 'J', 'K', 'L']);
    const m = meetingRow(app, missing.id);
    app.clock.set(new Date(confirmationEnd(m) + 1));
    processMeetingClock(app);
    let rejected = false;
    try {
      submitRating(app, missing.id, missing.users[0]!.id, missing.users[1]!.id, {
        manner: 3,
        punctuality: 3,
        skillFit: 0,
      });
    } catch {
      rejected = true;
    }
    check(rejected, 'no-show rated');
    fact('noshow_rating', 'rejected');
    factLedger(run);
  },
};
