import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { NextAction } from '../../shared/next-action.ts';
import { api, errorMessage } from '../api.ts';
import { Button, Card, Notice } from './ui.tsx';
export function NextActionCard({ userId }: { userId: string }) {
  const [action, setAction] = useState<NextAction | null>(null),
    [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setAction(await api<NextAction>('GET', `/api/users/${userId}/next-action`));
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [userId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);
  return (
    <Card title="다음 할 일">
      {error && (
        <Notice tone="error">
          <p>{error}</p>
          <Button onClick={() => void load()}>다시 시도</Button>
        </Notice>
      )}
      {action ? (
        <>
          <p>{action.description}</p>
          <Link className="btn btn-primary btn-block" to={action.href}>
            {action.label}
          </Link>
        </>
      ) : (
        <p>불러오는 중…</p>
      )}
    </Card>
  );
}
