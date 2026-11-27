// Typed HTTP errors. Services throw these; the router turns them into JSON error bodies.

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const unauthenticated = () => new HttpError(401, 'unauthenticated', '로그인이 필요합니다.');
export const forbidden = (message = '접근 권한이 없습니다.') => new HttpError(403, 'forbidden', message);
export const notFound = (message = '찾을 수 없습니다.') => new HttpError(404, 'not_found', message);
export const validationError = (fields: Record<string, string>) =>
  new HttpError(400, 'validation', '입력값을 확인해 주세요.', fields);
