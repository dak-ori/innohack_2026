// Live delivery registry (NFR-02): every open WebSocket of every user and the rooms each one is
// subscribed to. It knows nothing about the transport or the database; services decide who may
// receive what and call it after their transaction commits (see `afterCommit` in db.ts).
import type { ServerFrame } from '../shared/api.ts';

export interface RealtimeConnection {
  readonly userId: string;
  /** The session the socket authenticated with; ending that session closes the socket. */
  readonly sessionId: string;
  send(frame: ServerFrame): void;
  close(code: number, reason: string): void;
}

/** Close code sent when the socket's session ends (logout or user switch). */
export const SESSION_ENDED_CLOSE_CODE = 4401;

export class RealtimeHub {
  /** Every open connection with the rooms it subscribed to. */
  #connections = new Map<RealtimeConnection, Set<string>>();

  add(conn: RealtimeConnection): void {
    this.#connections.set(conn, new Set());
  }

  remove(conn: RealtimeConnection): void {
    this.#connections.delete(conn);
  }

  subscribe(conn: RealtimeConnection, roomId: string): void {
    this.#connections.get(conn)?.add(roomId);
  }

  unsubscribe(conn: RealtimeConnection, roomId: string): void {
    this.#connections.get(conn)?.delete(roomId);
  }

  /** Pushes to every connection of `userId`. */
  toUser(userId: string, frame: ServerFrame): void {
    for (const conn of this.#connections.keys()) if (conn.userId === userId) conn.send(frame);
  }

  /**
   * Pushes to the connections subscribed to `roomId` whose user is in `memberIds` (the room's
   * current members, so a stale subscription never receives another room's messages). The frame
   * is built per recipient because a message view depends on the viewer.
   */
  toRoom(roomId: string, memberIds: ReadonlySet<string>, frameFor: (viewerId: string) => ServerFrame): void {
    for (const [conn, rooms] of this.#connections) {
      if (rooms.has(roomId) && memberIds.has(conn.userId)) conn.send(frameFor(conn.userId));
    }
  }

  /** Closes every socket of an ended session. */
  closeSession(sessionId: string): void {
    for (const conn of [...this.#connections.keys()]) {
      if (conn.sessionId === sessionId) {
        this.remove(conn);
        conn.close(SESSION_ENDED_CLOSE_CODE, 'session ended');
      }
    }
  }

  /** Closes every socket (server shutdown). */
  closeAll(): void {
    for (const conn of [...this.#connections.keys()]) {
      this.remove(conn);
      conn.close(1001, 'server shutting down');
    }
  }
}
