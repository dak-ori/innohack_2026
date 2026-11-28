import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { HealthResponse } from '../src/shared/api.ts';
import { FIXED_DEMO_EPOCH, createIsolatedContext } from '../src/server/context.ts';
import { afterCommit, LEGACY_SCHEMA_VERSION, openDatabase, tableNames, transaction } from '../src/server/db.ts';
import { startTestServer } from './helpers.ts';

const countState = (db: ReturnType<typeof openDatabase>) =>
  (db.prepare('SELECT COUNT(*) AS n FROM app_state').get() as { n: number }).n;

test('schema is applied automatically when the database opens', () => {
  const db = openDatabase(':memory:');
  const tables = tableNames(db);
  // The tables of the marine-weather pivot come after those of earlier records; later tasks add more.
  for (const added of ['work_shifts', 'token_grants']) assert.ok(tables.includes(added), added);
  const earlier = [
    'app_state',
    'users',
    'user_interests',
    'sessions',
    'ledger_accounts',
    'ledger_entries',
    'idempotency_keys',
    'refunds',
    'venues',
    'travel_times',
    'meetings',
    'match_requests',
    'meeting_members',
    'chat_rooms',
    'chat_room_members',
    'chat_messages',
    'notifications',
    'meeting_checkin',
    'attendance',
    'attendance_attempts',
    'online_intervals',
    'objections',
    'objection_confirmations',
    'penalties',
    'settlement_allocations',
    'ruling_corrections',
    'unavailable_venues',
    'demo_locations',
    'meeting_summaries',
    'meeting_weather',
    'peer_ratings',
  ];
  assert.deepEqual([...tables].sort(), [...new Set([...earlier, ...tables])].sort(), 'no earlier table is missing');
  const prePivot = openDatabase(':memory:', { migrateTo: LEGACY_SCHEMA_VERSION });
  assert.deepEqual(tableNames(prePivot), earlier);
  prePivot.close();
  db.close();
});

test('afterCommit runs once the outermost transaction commits, and never after a rollback', () => {
  const db = openDatabase(':memory:');
  const ran: string[] = [];
  afterCommit(db, () => ran.push('outside'));
  assert.deepEqual(ran, ['outside'], 'outside a transaction it runs at once');

  transaction(db, () => {
    afterCommit(db, () => ran.push('outer'));
    transaction(db, () => afterCommit(db, () => ran.push('nested')));
    assert.deepEqual(ran, ['outside'], 'nothing runs before the commit');
  });
  assert.deepEqual(ran, ['outside', 'outer', 'nested']);

  ran.length = 0;
  transaction(db, () => {
    afterCommit(db, () => ran.push('kept'));
    assert.throws(() =>
      transaction(db, () => {
        afterCommit(db, () => ran.push('rolled back savepoint'));
        throw new Error('inner failure');
      }),
    );
  });
  assert.deepEqual(ran, ['kept'], 'a rolled-back savepoint discards its callbacks');

  ran.length = 0;
  assert.throws(() =>
    transaction(db, () => {
      afterCommit(db, () => ran.push('rolled back'));
      throw new Error('outer failure');
    }),
  );
  transaction(db, () => undefined);
  assert.deepEqual(ran, [], 'a rolled-back transaction discards its callbacks for good');
  db.close();
});

test('transaction commits every write together', () => {
  const db = openDatabase(':memory:');
  transaction(db, () => {
    db.prepare("INSERT INTO app_state (key, value) VALUES ('a', '1')").run();
    db.prepare("INSERT INTO app_state (key, value) VALUES ('b', '2')").run();
  });
  assert.equal(countState(db), 2);
  db.close();
});

test('transaction rolls back every write when the callback throws', () => {
  const db = openDatabase(':memory:');
  assert.throws(
    () =>
      transaction(db, () => {
        db.prepare("INSERT INTO app_state (key, value) VALUES ('a', '1')").run();
        db.prepare("INSERT INTO app_state (key, value) VALUES ('b', '2')").run();
        throw new Error('boom');
      }),
    /boom/,
  );
  assert.equal(countState(db), 0, 'nothing may be written');
  assert.equal(db.isTransaction, false);
  db.close();
});

test('a nested transaction rolls back only its own writes; an outer failure rolls back everything', () => {
  const db = openDatabase(':memory:');
  transaction(db, () => {
    db.prepare("INSERT INTO app_state (key, value) VALUES ('outer', '1')").run();
    assert.throws(() =>
      transaction(db, () => {
        db.prepare("INSERT INTO app_state (key, value) VALUES ('inner', '1')").run();
        throw new Error('inner failure');
      }),
    );
  });
  assert.deepEqual(
    db
      .prepare('SELECT key FROM app_state')
      .all()
      .map((r) => r.key),
    ['outer'],
  );

  assert.throws(() =>
    transaction(db, () => {
      transaction(db, () => db.prepare("INSERT INTO app_state (key, value) VALUES ('x', '1')").run());
      throw new Error('outer failure');
    }),
  );
  assert.equal(countState(db), 1);
  db.close();
});

test('the original error survives when SQLite has already ended the transaction', () => {
  const db = openDatabase(':memory:');
  assert.throws(
    () =>
      transaction(db, () => {
        db.prepare("INSERT INTO app_state (key, value) VALUES ('a', '1')").run();
        db.exec('ROLLBACK'); // stands in for SQLite aborting the transaction itself
        throw new Error('original cause');
      }),
    /original cause/,
  );
  assert.equal(countState(db), 0);
  assert.equal(db.isTransaction, false);
  db.close();
});

test('an async transaction callback is refused and rolled back', () => {
  const db = openDatabase(':memory:');
  assert.throws(
    () =>
      transaction(db, () => {
        db.prepare("INSERT INTO app_state (key, value) VALUES ('a', '1')").run();
        return Promise.resolve();
      }),
    /synchronous/,
  );
  assert.equal(countState(db), 0);
  db.close();
});

test('GET /api/health returns ok with the demo-mode flag and the demo time', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const res = await server.client().get<HealthResponse>('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, demoMode: true, now: new Date(FIXED_DEMO_EPOCH).toISOString() });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('unknown API paths return a JSON 404 and wrong methods 405', async () => {
  const server = await startTestServer();
  after(() => server.close());
  const client = server.client();
  assert.equal((await client.get('/api/nope')).status, 404);
  assert.equal((await client.post('/api/health')).status, 405);
});

test('isolated contexts do not share data', () => {
  const a = createIsolatedContext();
  const b = createIsolatedContext();
  a.db.prepare("UPDATE users SET nickname = '격리확인' WHERE id = 'u01'").run();
  const row = b.db.prepare("SELECT nickname FROM users WHERE id = 'u01'").get() as { nickname: string };
  assert.notEqual(row.nickname, '격리확인');
  a.db.close();
  b.db.close();
});
