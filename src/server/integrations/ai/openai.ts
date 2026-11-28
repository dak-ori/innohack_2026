import { AiServiceError, DEFAULT_AI_MODEL, OPENING_FIELDS, REPLY_FIELDS, type AiClient, type AiRequest } from './contracts.ts';
import { AI_INSTRUCTIONS } from './prompt.ts';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
export type AiFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface AiConfig { apiKey?: string; model?: string }

/** Copy only the two named variables, never retain the environment object. No implicit .env reads. */
export function aiConfig(env: { OPENAI_API_KEY?: string; OPENAI_MODEL?: string }): AiConfig {
  return { apiKey: env.OPENAI_API_KEY?.trim() || undefined, model: env.OPENAI_MODEL?.trim() || DEFAULT_AI_MODEL };
}

export function safeModel(config: AiConfig): string {
  const model = config.model ?? DEFAULT_AI_MODEL;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model) || (config.apiKey && model.includes(config.apiKey))) {
    throw new Error('OPENAI_MODEL 설정이 올바르지 않습니다.');
  }
  return model;
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function responseText(value: unknown): unknown {
  if (!record(value) || value.status !== 'completed' || !Array.isArray(value.output)) throw new AiServiceError('invalid_response');
  const texts: string[] = [];
  let messages = 0;
  for (const item of value.output) {
    if (!record(item)) throw new AiServiceError('invalid_response');
    if (item.type === 'reasoning') continue;
    if (item.type !== 'message' || ++messages !== 1 || item.role !== 'assistant' || item.status !== 'completed'
      || !Array.isArray(item.content) || item.content.length !== 1) throw new AiServiceError('invalid_response');
    for (const part of item.content) {
      if (!record(part)) throw new AiServiceError('invalid_response');
      if (part.type === 'refusal') throw new AiServiceError('refusal');
      if (part.type !== 'output_text' || typeof part.text !== 'string') throw new AiServiceError('invalid_response');
      texts.push(part.text);
    }
  }
  try { return JSON.parse(texts.join('')) as unknown; }
  catch { throw new AiServiceError('invalid_response'); }
}

function body(request: AiRequest, model: string): string {
  const fields = request.kind === 'opening' ? OPENING_FIELDS : REPLY_FIELDS;
  return JSON.stringify({
    model, store: false, stream: false, max_output_tokens: 1600,
    // The documented default supports none; other configured models keep their own API defaults.
    ...(model === DEFAULT_AI_MODEL ? { reasoning: { effort: 'none' } } : {}),
    instructions: AI_INSTRUCTIONS,
    input: [{ role: 'user', content: request.input }],
    text: { format: {
      type: 'json_schema', name: `meeting_${request.kind}`, strict: true,
      schema: {
        type: 'object', additionalProperties: false, required: fields,
        properties: Object.fromEntries(fields.map((name) => [name, { type: 'string' }])),
      },
    } },
  });
}

/**
 * One Responses API call to the fixed HTTPS destination; redirects refused; no retries beyond the
 * caller's budget. Returns the parsed JSON of the single assistant message.
 */
export async function postResponses(key: string, body: string, signal: AbortSignal, fetcher: AiFetch): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(OPENAI_RESPONSES_URL, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body,
    });
  } catch { throw new AiServiceError(signal.aborted ? 'timeout' : 'network'); }
  if (!response.ok) {
    // Cancel, don't read or retain the provider's error body (it can echo request credentials).
    try { await response.body?.cancel(); } catch { /* Cleanup only; the safe HTTP failure remains. */ }
    throw new AiServiceError(response.status === 401 || response.status === 403 ? 'authentication' : response.status === 429 ? 'rate_limit' : 'http');
  }
  try { return responseText(await response.json()); }
  catch (error) {
    if (error instanceof AiServiceError) throw error;
    throw new AiServiceError(signal.aborted ? 'timeout' : 'invalid_response');
  }
}

/** Fixed HTTPS destination; redirects refused; no retries beyond the caller's 8-second budget. */
export function createOpenAiClient(config: AiConfig, fetcher: AiFetch = fetch): AiClient {
  const key = config.apiKey?.trim();
  const model = safeModel({ model: config.model, apiKey: key });
  return async (request, signal) => {
    if (!key) throw new AiServiceError('no_key');
    if (request.input.includes(key)) throw new AiServiceError('error');
    return postResponses(key, body(request, model), signal, fetcher);
  };
}
