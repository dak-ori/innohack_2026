// Server-only boundary: no database rows, session objects or environment maps cross it.
export const DEFAULT_AI_MODEL = 'gpt-6-luna';
export const AI_TIMEOUT_MS = 8_000;
export const OPENING_FIELDS = ['icebreaker', 'venue', 'weather', 'summary'] as const;
export const REPLY_FIELDS = ['reply'] as const;
export type OpeningText = Record<(typeof OPENING_FIELDS)[number], string>;
export type ReplyText = { reply: string };

/** Structurally compatible with the chat task's BotFacts; only these fields are projected. */
export interface AiMeetingFacts {
  category: string;
  online: boolean;
  marine: boolean;
  startsAt: string;
  endsAt: string;
  members: readonly { nickname: string; skill: number; district: string }[];
  venue: { name: string; district: string; costKrw: number; travel: readonly { nickname: string; minutes: number }[] } | null;
  alternatives: readonly { name: string; district: string; costKrw: number; worstMinutes: number }[];
  weather: {
    source: 'sample' | 'live'; basis: 'venue' | 'members'; date: string; district: string;
    temperatureC: number; precipitationChancePct: number; windMs: number; waveHeightM: number | null;
  };
}

export interface AiInput {
  facts: AiMeetingFacts;
  /** Human-readable computed reasons, kept visible by the caller alongside the generated summary. */
  reasons: readonly string[];
}
export interface AiReplyInput extends AiInput {
  /** Oldest first; only the last 12 messages are sent, as untrusted user data. */
  recentMessages: readonly { nickname: string; body: string }[];
}

export type AiFailure = 'no_key' | 'timeout' | 'authentication' | 'rate_limit' | 'http' | 'network' | 'invalid_response' | 'refusal' | 'error';
export const AI_FAILURE_LABELS: Record<AiFailure, string> = {
  no_key: '키 없음', timeout: '시간 초과', authentication: '인증 오류', rate_limit: '요청 한도 초과',
  http: '서비스 오류', network: '연결 오류', invalid_response: '응답 형식 오류', refusal: '응답 거절', error: '오류',
};
export function safeAiFailure(value: unknown): AiFailure {
  return typeof value === 'string' && Object.hasOwn(AI_FAILURE_LABELS, value) ? value as AiFailure : 'error';
}
export type AiResult<T> =
  | { source: 'generated'; label: 'AI 생성'; text: T; reason: null; latencyMs: number }
  | { source: 'prepared'; label: '준비된 문장'; text: T; reason: AiFailure; latencyMs: number };

/** Safe codes only. Never attach upstream errors, HTTP bodies or request headers. */
export class AiServiceError extends Error {
  readonly code: AiFailure;
  constructor(code: AiFailure) {
    const safeCode = safeAiFailure(code);
    super(AI_FAILURE_LABELS[safeCode]);
    this.name = 'AiServiceError';
    this.code = safeCode;
  }
}

export interface AiRequest {
  kind: 'opening' | 'reply';
  /** Already projected JSON containing only meeting facts and, for replies, recent text. */
  input: string;
}
export type AiClient = (request: AiRequest, signal: AbortSignal) => Promise<unknown>;
