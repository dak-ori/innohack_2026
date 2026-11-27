import type { ChatMessageView } from '../../shared/api.ts';

/** Display name of a message's sender; the bot is the AI manager. */
export const senderName = (message: ChatMessageView): string => (message.kind === 'bot' ? 'AI 매니저' : (message.sender ?? '알 수 없음'));
