// v4-matching (t03): group proposals. The engine (조건 탐색형) or a game group (일정 고정형) proposes a
// date, a place and the members; the proposal waits for every member's answer and then becomes a
// meeting through confirmMeeting, or is released and its members return to the queue.
// Additive only: CREATE TABLE / CREATE INDEX.
export const sql = `
  CREATE TABLE match_proposals (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('conditional', 'fixed')),
    category TEXT NOT NULL,
    -- The 활동 포인트 or 구장.
    place_id TEXT NOT NULL REFERENCES venues(id),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    -- 일정 고정형 (야구): the game and the 응원 구역.
    game_id TEXT,
    zone TEXT,
    -- JSON MatchFacts: the computed facts behind the proposal (scores, travel, availability, 기상 근거).
    facts TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'declined', 'expired', 'invalidated')),
    -- The meeting a confirmed proposal became.
    meeting_id TEXT REFERENCES meetings(id),
    created_at TEXT NOT NULL,
    -- Unanswered at this time, the proposal lapses.
    expires_at TEXT NOT NULL,
    closed_at TEXT,
    CHECK ((status = 'pending') = (closed_at IS NULL)),
    CHECK ((status = 'confirmed') = (meeting_id IS NOT NULL))
  );
  CREATE INDEX match_proposals_status ON match_proposals(status, id);

  -- One row per member. skill and travel_minutes are what the proposal was computed with.
  CREATE TABLE match_proposal_members (
    proposal_id INTEGER NOT NULL REFERENCES match_proposals(id),
    request_id INTEGER NOT NULL REFERENCES match_requests(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    skill INTEGER NOT NULL CHECK (skill BETWEEN 1 AND 4),
    -- One-way travel time; NULL when it does not apply (일정 고정형).
    travel_minutes INTEGER CHECK (travel_minutes >= 0),
    response TEXT NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined')),
    responded_at TEXT,
    PRIMARY KEY (proposal_id, user_id),
    UNIQUE (proposal_id, request_id),
    CHECK ((response = 'pending') = (responded_at IS NULL))
  );
  CREATE INDEX match_proposal_members_user ON match_proposal_members(user_id, proposal_id);
  CREATE INDEX match_proposal_members_request ON match_proposal_members(request_id, proposal_id);
`;
