// v4-foundation (t01): profile departure and work schedule, operator sessions and demo-token grants.
export const sql = `
  -- 출발지 (a district id; NULL means the profile's own district) and 근무 형태.
  ALTER TABLE users ADD COLUMN departure TEXT;
  ALTER TABLE users ADD COLUMN work_type TEXT NOT NULL DEFAULT 'day' CHECK (work_type IN ('day', 'shift'));
  -- 주간 근무: JSON { weekdays: number[] (0 = 일요일), start: "HH:MM", end: "HH:MM" }; NULL = 근무표 미입력.
  ALTER TABLE users ADD COLUMN day_work TEXT;

  -- 교대 근무표: one row per shift, keyed by the Seoul date the shift starts on.
  -- end_time at or before start_time means the shift ends on the next day (자정을 넘는 근무).
  CREATE TABLE work_shifts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    work_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, work_date, start_time)
  );

  -- An operator session was switched on explicitly from the demo control panel (DEMO_MODE only).
  ALTER TABLE sessions ADD COLUMN operator INTEGER NOT NULL DEFAULT 0 CHECK (operator IN (0, 1));

  -- Demo-token grants. The tokens move through the ledger (entry_id, type 'topup'); this row says
  -- why: 'signup' once per new account, 'admin' a 관리자 재지급 with its operator and reason.
  CREATE TABLE token_grants (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('signup', 'admin')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    reason TEXT NOT NULL,
    -- 처리자: the operator session's user. NULL for a signup grant.
    operator_id TEXT,
    entry_id INTEGER NOT NULL UNIQUE REFERENCES ledger_entries(id),
    created_at TEXT NOT NULL,
    CHECK ((kind = 'admin') = (operator_id IS NOT NULL))
  );
  CREATE UNIQUE INDEX token_grants_signup ON token_grants(user_id) WHERE kind = 'signup';
  CREATE INDEX token_grants_user ON token_grants(user_id, id);
`;
