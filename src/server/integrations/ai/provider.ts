import {
  AI_TIMEOUT_MS, AiServiceError, OPENING_FIELDS, REPLY_FIELDS, safeAiFailure,
  type AiClient, type AiFailure, type AiInput, type AiReplyInput, type AiRequest, type AiResult, type OpeningText, type ReplyText,
} from './contracts.ts';
import { createOpenAiClient, safeModel, type AiConfig } from './openai.ts';
import { createOpenAiParseClient, type ParseClient } from './parse.ts';
import { aiRequest } from './prompt.ts';

export interface AiStatus {
  configured: boolean;
  model: string;
  lastResult: { source: 'generated' | 'prepared'; reason: AiFailure | null; latencyMs: number } | null;
}
/** What a parse call returned: the model's unchecked JSON, or why there is none. */
export type ParseOutcome = { ok: true; value: unknown } | { ok: false; reason: AiFailure };

export interface AiProviderOptions {
  config: AiConfig;
  client?: AiClient;
  /** The 자연어 조건 파싱 call; tests inject a fake. */
  parseClient?: ParseClient;
  timeoutMs?: number;
  now?: () => number;
  scheduleTimeout?: (callback: () => void, milliseconds: number) => () => void;
}

function checkedText<T>(value: unknown, fields: readonly string[], key: string | undefined): T {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new AiServiceError('invalid_response');
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== fields.length) throw new AiServiceError('invalid_response');
  const result: Record<string, string> = {};
  for (const field of fields) {
    const text = object[field];
    if (typeof text !== 'string' || !text.trim() || text.length > 1200 || (key && text.includes(key))) {
      throw new AiServiceError('invalid_response');
    }
    result[field] = text.trim();
  }
  return result as T;
}

/** Only generates text. Call from the app job queue, then persist if the room still exists. */
export function createAiProvider(options: AiProviderOptions) {
  const key = options.config.apiKey?.trim() || undefined;
  const config = { apiKey: key, model: options.config.model };
  const model = safeModel(config);
  const client = options.client ?? createOpenAiClient(config);
  const parseClient = options.parseClient ?? createOpenAiParseClient(config);
  const timeoutMs = options.timeoutMs ?? AI_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) throw new Error('AI 시간 제한 설정이 올바르지 않습니다.');
  const now = options.now ?? (() => performance.now());
  const schedule = options.scheduleTimeout ?? ((callback, milliseconds) => {
    const timer = setTimeout(callback, milliseconds);
    return () => clearTimeout(timer);
  });
  const tails = new Map<string, Promise<void>>();
  let lastResult: AiStatus['lastResult'] = null;

  /** Runs one call under the timeout; the call's signal is aborted when it ends either way. */
  async function withDeadline<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let cancel = () => {};
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        cancel = schedule(() => {
          controller.abort();
          reject(new AiServiceError('timeout'));
        }, timeoutMs);
      });
      return await Promise.race([Promise.resolve().then(() => call(controller.signal)), deadline]);
    } finally {
      cancel();
      controller.abort();
    }
  }

  async function generate<T>(request: AiRequest, fields: readonly string[], prepared: () => Promise<T>): Promise<AiResult<T>> {
    const started = now();
    let reason: AiFailure = 'no_key';
    if (key) {
      try {
        if (request.input.includes(key)) throw new AiServiceError('error');
        const answer = await withDeadline((signal) => client(request, signal));
        const text = checkedText<T>(answer, fields, key);
        const result: AiResult<T> = { source: 'generated', label: 'AI 생성', text, reason: null, latencyMs: Math.max(0, Math.round(now() - started)) };
        lastResult = { source: result.source, reason: null, latencyMs: result.latencyMs };
        return result;
      } catch (error) {
        reason = error instanceof AiServiceError ? safeAiFailure(error.code) : 'error';
      }
    }
    // The existing prepared writer is injected, not copied into this module.
    // A broken prepared writer is a visible failure, never a fabricated success.
    let text: T;
    try { text = checkedText<T>(await prepared(), fields, key); }
    catch { throw new AiServiceError('error'); }
    const result: AiResult<T> = { source: 'prepared', label: '준비된 문장', text, reason, latencyMs: Math.max(0, Math.round(now() - started)) };
    lastResult = { source: result.source, reason, latencyMs: result.latencyMs };
    return result;
  }

  function enqueue<T>(roomId: string, request: AiRequest, fields: readonly string[], prepared: () => Promise<T>): Promise<AiResult<T>> {
    if (typeof roomId !== 'string' || !roomId || roomId.length > 200) throw new Error('AI 채팅방 식별자가 올바르지 않습니다.');
    const task = (tails.get(roomId) ?? Promise.resolve()).then(() => generate(request, fields, prepared));
    const tail = task.then(() => {}, () => {}); // queue bookkeeping only; caller still receives rejection
    tails.set(roomId, tail);
    void tail.then(() => { if (tails.get(roomId) === tail) tails.delete(roomId); });
    return task;
  }

  return {
    opening(roomId: string, input: AiInput, prepared: () => Promise<OpeningText>) {
      return enqueue(roomId, aiRequest('opening', input), OPENING_FIELDS, prepared);
    },
    reply(roomId: string, input: AiReplyInput, prepared: () => Promise<ReplyText>) {
      return enqueue(roomId, aiRequest('reply', input), REPLY_FIELDS, prepared);
    },
    /** 자연어 조건 파싱. No fallback text: the caller shows the direct form instead. */
    async parse(input: string): Promise<ParseOutcome> {
      if (!key) return { ok: false, reason: 'no_key' };
      try {
        if (input.includes(key)) throw new AiServiceError('error');
        return { ok: true, value: await withDeadline((signal) => parseClient(input, signal)) };
      } catch (error) {
        return { ok: false, reason: error instanceof AiServiceError ? safeAiFailure(error.code) : 'error' };
      }
    },
    status(): AiStatus {
      return { configured: Boolean(key), model, lastResult: lastResult ? { ...lastResult } : null };
    },
  };
}
