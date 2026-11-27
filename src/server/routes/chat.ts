import type {
  ChatMembersResponse,
  ChatMessageResponse,
  ChatMessagesResponse,
  ChatReadResponse,
  ChatRoomResponse,
  ChatRoomsResponse,
} from '../../shared/api.ts';
import { userRoute } from '../http/router.ts';
import { getRoom, listMembers, listMessages, listRooms, markRoomRead, parseSeq, postMessage } from '../services/chat.ts';

// Members-only chat rooms: a room, its messages and its members are visible only to its confirmed
// members (403 for anyone else, 401 without a session). Live delivery is the WebSocket at /api/ws.
export const chatRoutes = [
  userRoute('GET', '/api/chat/rooms', (c): ChatRoomsResponse => listRooms(c.app, c.session.userId)),
  userRoute('GET', '/api/chat/rooms/:roomId', (c): ChatRoomResponse => getRoom(c.app, c.session.userId, c.params.roomId ?? '')),
  userRoute('GET', '/api/chat/rooms/:roomId/members', (c): ChatMembersResponse => ({
    members: listMembers(c.app, c.session.userId, c.params.roomId ?? ''),
  })),
  userRoute('GET', '/api/chat/rooms/:roomId/messages', (c): ChatMessagesResponse => ({
    messages: listMessages(c.app, c.session.userId, c.params.roomId ?? '', parseSeq(c.query.get('afterSeq') ?? '0', 'afterSeq')),
  })),
  userRoute('POST', '/api/chat/rooms/:roomId/messages', (c): ChatMessageResponse => ({
    message: postMessage(c.app, c.session.userId, c.params.roomId ?? '', c.body),
  })),
  userRoute('POST', '/api/chat/rooms/:roomId/read', (c): ChatReadResponse => markRoomRead(c.app, c.session.userId, c.params.roomId ?? '', c.body)),
];
