import { CATEGORIES } from '../shared/domain.ts';
import { attendanceFixture, verifyFixtureMember } from './attendance.ts';
import { meetingRow, onlinePresence, getAttendance } from '../server/services/attendance.ts';
import { processMeetingClock } from '../server/services/settlement.ts';
import { getRoom } from '../server/services/chat.ts';
import { getBalances } from '../server/services/ledger.ts';
import { factLedger } from './match-fixtures.ts';
import { check, type Scenario } from './harness.ts';
export const categoryTour: Scenario = {
  id: 'category-tour',
  title: '다섯 종목 정상 흐름',
  async run(run) {
    const { app, fact } = run;
    const completed: string[] = [];
    let marine = false;
    for (const category of CATEGORIES) {
      const { id, users } = await attendanceFixture(app, category.id);
      const meeting = meetingRow(app, id);
      app.clock.set(new Date(meeting.starts_at));
      const room = getRoom(app, users[0]!.id, id);
      check(room.members.length === 4, 'room missing');
      if (category.id === 'surfing') marine = room.messages.some((m) => m.body.includes('파고'));
      if (category.id === 'online-study') {
        for (const u of users) onlinePresence(app, id, u.id, { action: 'join' });
        app.clock.set(
          new Date(Date.parse(meeting.starts_at) + (Date.parse(meeting.ends_at) - Date.parse(meeting.starts_at)) * 0.6),
        );
        processMeetingClock(app);
      } else for (const u of users) verifyFixtureMember(app, id, u.id);
      for (const u of users) {
        check(getAttendance(app, id, u.id).own.status === 'verified', 'attendance failed');
        check(getBalances(app, u.id).available === 20 && getBalances(app, u.id).escrow === 0, 'return failed');
      }
      completed.push(category.id);
    }
    check(marine, 'surfing wave missing');
    fact('completed', completed.join(','));
    fact('marine_briefing', 'wave_height_included');
    factLedger(run);
  },
};
