// UI building blocks. Screens compose these instead of styling raw elements.
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({
  variant = 'primary',
  block = false,
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; block?: boolean }) {
  const classes = ['btn', `btn-${variant}`, block ? 'btn-block' : '', className].filter(Boolean).join(' ');
  return <button type={type} className={classes} {...props} />;
}

export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="card-head">
          {title && <h2 className="card-title">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <header className="page-header">
      <h1>{title}</h1>
      {description && <p className="muted">{description}</p>}
    </header>
  );
}

/** Label + control + Korean validation message. `htmlFor` must match the control's id. */
export function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className={`field${error ? ' field-invalid' : ''}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error && (
        <p className="field-error" id={`${htmlFor}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'success' | 'error'; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

/**
 * Source label shown next to every mocked or real external result, e.g. "모의 로그인".
 * Use the exact label text fixed in the product constraints.
 */
export function SourceLabel({ children, tone = 'mock' }: { children: string; tone?: 'mock' | 'real' }) {
  return <span className={`source-label source-${tone}`}>{children}</span>;
}

export function DemoBadge() {
  return (
    <span className="demo-badge" title="시연용 데모입니다. 실제 결제·계정·개인정보를 사용하지 않습니다.">
      데모 모드
    </span>
  );
}

/** Plain placeholder for screens a later feature fills. */
export function ComingSoon({ title, description }: { title: string; description: string }) {
  return (
    <div className="screen">
      <PageHeader title={title} />
      <Card>
        <div className="coming-soon">
          <strong>준비 중</strong>
          <p className="muted">{description}</p>
        </div>
      </Card>
    </div>
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return <span className="chip">{children}</span>;
}
