// 데모 패널의 운영자 도구: 현재 세션의 운영자 모드 스위치와, 켜져 있는 동안의 관리자 재지급.
// A grant is an explicit operator action (never automatic); the server refuses it outside an
// operator session (`operator_only`) and when DEMO_MODE is off (`demo_mode_off`).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { districtLabel, tokenGrantKindLabel } from '../../shared/domain.ts';
import type {
  PublicProfile,
  SessionResponse,
  TokenGrantInput,
  TokenGrantResponse,
  TokenGrantsResponse,
  TokenGrantView,
} from '../../shared/api.ts';
import { formatSeoulDateTime } from '../../shared/time.ts';
import { api, ApiError, errorMessage } from '../api.ts';
import { Button, Card, Chip, Field, Notice } from '../components/ui.tsx';
import { DEMO_DATA_RESET } from '../demo-events.ts';
import { newIdempotencyKey } from '../idempotency.ts';
import { useSession } from '../session.tsx';
import '../styles/operator.css';

const tokens = (n: number) => `${n.toLocaleString('ko-KR')}토큰`;

/** Field errors the form has an input for; any other one is listed with the result message. */
const FORM_FIELDS = ['userId', 'amount', 'reason'];

interface Message {
  tone: 'success' | 'error';
  text: string;
  /** Messages of fields the form has no input for. */
  details: string[];
  /** The request may or may not have reached the server: repeating it unchanged is safe. */
  retryable: boolean;
}

/** No answer or a server fault: the outcome is unknown, unlike a refusal (4xx), which stored nothing. */
const outcomeUnknown = (error: unknown): boolean =>
  !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

function GrantRow({ grant, nicknameOf }: { grant: TokenGrantView; nicknameOf: (userId: string) => string | undefined }) {
  const operatorName = grant.operatorId ? nicknameOf(grant.operatorId) : undefined;
  return (
    <li className="grant-row">
      <dl className="facts">
        <dt>대상</dt>
        <dd className="row">
          <strong>{grant.nickname}</strong> <span className="muted small">({grant.userId})</span>
          <Chip>{tokenGrantKindLabel(grant.kind)}</Chip>
        </dd>
        <dt>수량</dt>
        <dd>
          <strong>{tokens(grant.amount)}</strong>
        </dd>
        <dt>사유</dt>
        <dd>{grant.reason}</dd>
        <dt>처리자</dt>
        <dd>
          {grant.operatorId ? (
            <>
              {operatorName ?? grant.operatorId}
              {operatorName && <span className="muted small"> ({grant.operatorId})</span>}
            </>
          ) : (
            <span className="muted">없음 (가입 시 자동 지급)</span>
          )}
        </dd>
        <dt>시각</dt>
        <dd>{formatSeoulDateTime(grant.createdAt)}</dd>
      </dl>
    </li>
  );
}

/** The server no longer treats this session as an operator session, or demo mode is off. */
const sessionRefused = (error: unknown): boolean =>
  error instanceof ApiError && (error.code === 'operator_only' || error.code === 'demo_mode_off');

/** The 관리자 재지급 form and the recorded grants. Rendered only while the session is in 운영자 mode. */
function TokenGrants({
  users,
  onGranted,
  onRefused,
}: {
  users: PublicProfile[] | null;
  onGranted: () => void;
  /** `operator_only` / `demo_mode_off`: the owner shows the message and re-reads the session. */
  onRefused: (message: string) => void;
}) {
  const [data, setData] = useState<TokenGrantsResponse | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  /** Null until the operator types: the field then shows the server's default amount. */
  const [amountText, setAmountText] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  // One key per intent: a retry of the same form reuses it; changing an input or a success renews it.
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<TokenGrantsResponse>('GET', '/api/operator/token-grants'));
      setListError(null);
    } catch (error) {
      if (sessionRefused(error)) onRefused(errorMessage(error));
      else setListError(errorMessage(error));
    }
  }, [onRefused]);

  // Also after a demo reset, which clears the recorded grants.
  useEffect(() => {
    void load();
    const reload = () => void load();
    window.addEventListener(DEMO_DATA_RESET, reload);
    return () => window.removeEventListener(DEMO_DATA_RESET, reload);
  }, [load]);

  const amount = amountText ?? (data ? String(data.defaultAmount) : '');
  const nicknameOf = (id: string) => users?.find((u) => u.id === id)?.nickname;

  function edit(apply: () => void) {
    apply();
    setIdempotencyKey(newIdempotencyKey());
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    // Sent as typed; the server checks the target, the positive whole amount and the reason.
    const input: TokenGrantInput = { userId, amount: Number(amount), reason, idempotencyKey };
    try {
      const { grant, balances } = await api<TokenGrantResponse>('POST', '/api/operator/token-grants', input);
      setMessage({
        tone: 'success',
        text: `${grant.nickname}님에게 ${tokens(grant.amount)}을 재지급했습니다. 지금 사용 가능 ${tokens(balances.available)} · 예치 중 ${tokens(balances.escrow)}.`,
        details: [],
        retryable: false,
      });
      setReason('');
      setIdempotencyKey(newIdempotencyKey());
      onGranted();
      await load();
    } catch (error) {
      if (sessionRefused(error)) {
        onRefused(errorMessage(error));
        return;
      }
      const fields = error instanceof ApiError ? error.fields : {};
      setFieldErrors(fields);
      setMessage({
        tone: 'error',
        text: errorMessage(error),
        details: Object.entries(fields)
          .filter(([name]) => !FORM_FIELDS.includes(name))
          .map(([, text]) => text),
        retryable: outcomeUnknown(error),
      });
    } finally {
      setBusy(false);
    }
  }

  const invalid = (name: string) =>
    fieldErrors[name] ? { 'aria-invalid': true, 'aria-describedby': `grant-${name}-error` } : {};

  return (
    <>
      <form className="stack grant-form" onSubmit={(e) => void submit(e)} noValidate>
        <h3 className="operator-heading">관리자 재지급</h3>
        <p className="muted small">
          데모 토큰이 부족한 사용자에게 운영자가 직접 지급합니다. 자동으로 채워지지 않으며, 지급 내역은 대상·수량·사유·
          처리자·시각과 함께 기록됩니다. 재지급은 매칭 제한을 풀지 않습니다.
        </p>
        <Field label="대상 사용자" htmlFor="grant-userId" error={fieldErrors.userId}>
          <select id="grant-userId" value={userId} onChange={(e) => edit(() => setUserId(e.target.value))} {...invalid('userId')}>
            <option value="">{users ? '대상을 선택하세요' : '사용자 목록을 불러오는 중…'}</option>
            {users?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.nickname} ({u.id}) · {districtLabel(u.district)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="수량 (토큰, 1 이상의 정수)" htmlFor="grant-amount" error={fieldErrors.amount}>
          <input
            id="grant-amount"
            inputMode="numeric"
            value={amount}
            onChange={(e) => edit(() => setAmountText(e.target.value))}
            {...invalid('amount')}
          />
        </Field>
        <Field label="사유" htmlFor="grant-reason" error={fieldErrors.reason}>
          <input
            id="grant-reason"
            value={reason}
            placeholder="예: 시연 중 예치 토큰 부족"
            onChange={(e) => edit(() => setReason(e.target.value))}
            {...invalid('reason')}
          />
        </Field>
        {message && (
          <Notice tone={message.tone}>
            <p>{message.text}</p>
            {message.details.map((text) => (
              <p key={text}>{text}</p>
            ))}
            {message.retryable && (
              <p className="small">입력을 바꾸지 않고 다시 누르면 같은 요청으로 처리되어 한 번만 지급됩니다.</p>
            )}
          </Notice>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? '지급 중…' : '재지급'}
        </Button>
      </form>

      <section className="stack" aria-labelledby="grant-records">
        <div className="card-head">
          <h3 id="grant-records" className="operator-heading">
            지급 기록
          </h3>
          <Button variant="secondary" onClick={() => void load()}>
            새로고침
          </Button>
        </div>
        {listError && <Notice tone="error">{listError}</Notice>}
        {!data && !listError && <p className="muted">불러오는 중…</p>}
        {data?.grants.length === 0 && <p className="muted">기록된 지급이 없습니다.</p>}
        {data && data.grants.length > 0 && (
          <ul className="grant-list">
            {data.grants.map((grant) => (
              <GrantRow key={grant.id} grant={grant} nicknameOf={nicknameOf} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function DemoOperator({
  users,
  onGranted,
}: {
  /** Every demo user, for the target select and the 처리자 names; null while loading. */
  users: PublicProfile[] | null;
  /** A grant changed the ledger. */
  onGranted: () => void;
}) {
  const { state, refresh } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const operator = session?.operator === true;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A grant request was refused because the session is not (or no longer) an operator session:
  // keep the server's message here and show the switch as the server holds it.
  const refused = useCallback(
    (message: string) => {
      setError(message);
      void refresh();
    },
    [refresh],
  );

  async function setOperator(enabled: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api<SessionResponse>('POST', '/api/demo/operator-session', { enabled });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      // Read the session back either way: the switch always shows what the server holds.
      await refresh();
      setBusy(false);
    }
  }

  return (
    <Card title="운영자 모드">
      <p className="muted small">
        현재 세션을 운영자로 바꿔 관리자 재지급을 할 수 있게 합니다. 기본은 꺼짐이며, 사용자를 전환하거나 다시
        로그인하면 꺼진 상태로 시작합니다.
      </p>
      {session ? (
        <div className="operator-switch">
          <button
            type="button"
            role="switch"
            aria-checked={operator}
            className={`switch${operator ? ' switch-on' : ''}`}
            disabled={busy}
            onClick={() => void setOperator(!operator)}
          >
            <span className="switch-track" aria-hidden="true">
              <span className="switch-thumb" />
            </span>
            <span>운영자 모드 {operator ? '켜짐' : '꺼짐'}</span>
          </button>
          <p role="status">
            {operator ? (
              <>
                <strong>{session.user.nickname}</strong> <span className="muted small">({session.user.id})</span> 님이
                운영자로 행동하고 있습니다.
              </>
            ) : (
              <span className="muted">
                {session.user.nickname} ({session.user.id}) — 일반 사용자 세션입니다.
              </span>
            )}
          </p>
        </div>
      ) : (
        <Notice>운영자 모드는 로그인한 세션에서만 켤 수 있습니다. 아래 사용자 전환에서 사용자를 먼저 고르세요.</Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {operator && <TokenGrants users={users} onGranted={onGranted} onRefused={refused} />}
    </Card>
  );
}
