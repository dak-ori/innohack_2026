// Self-signed TLS certificate for `npm run start:https` (local demo only; no browser trusts it).
// Validity uses real wall-clock time passed in by main.ts, never the demo clock: browsers check
// a certificate against their own real clock.
import { createPrivateKey, X509Certificate, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate } from 'selfsigned';

/** Git-ignored (inside data/), relative to the project root. */
export const DEFAULT_CERT_DIR = 'data/https';
export const CERT_VALIDITY_DAYS = 30;
/** A certificate this close to expiry is replaced at start so it cannot expire during a demo. */
const RENEW_BEFORE_MS = 24 * 60 * 60 * 1000;
/** Tolerates a phone whose clock is slightly behind this PC. */
const BACKDATE_MS = 60 * 60 * 1000;

export interface CertificateRequest {
  dir: string;
  /** DNS names and IP addresses the certificate must name (subject alternative names). */
  dnsNames: readonly string[];
  ips: readonly string[];
  now: Date;
}

export interface LocalCertificate {
  key: string;
  cert: string;
  outcome: 'created' | 'reused' | 'renewed';
  /** Why an existing certificate was replaced (Korean). */
  renewReason?: string;
  validTo: Date;
  fingerprint256: string;
}

/** Unusable certificate material. The message names the files and the fix, never their contents. */
export class CertificateError extends Error {
  override name = 'CertificateError';
}

export async function loadOrCreateCertificate(request: CertificateRequest): Promise<LocalCertificate> {
  const keyPath = join(request.dir, 'key.pem');
  const certPath = join(request.dir, 'cert.pem');
  const hasKey = existsSync(keyPath);
  const hasCert = existsSync(certPath);
  if (!hasKey && !hasCert) return create(request, 'created');
  const fix = `${request.dir} 폴더를 삭제하고 다시 실행하면 새 인증서를 만듭니다.`;
  if (!hasKey || !hasCert) {
    throw new CertificateError(`HTTPS 인증서 파일 중 ${hasKey ? 'cert.pem' : 'key.pem'}이 없습니다. ${fix}`);
  }

  const readPem = (path: string): string => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      throw new CertificateError(`HTTPS 파일(${path})을 읽을 수 없습니다. 파일 형식과 읽기 권한을 확인하세요. ${fix}`);
    }
  };
  const keyPem = readPem(keyPath);
  const certPem = readPem(certPath);
  let cert: X509Certificate;
  let key: KeyObject;
  try {
    cert = new X509Certificate(certPem);
  } catch {
    throw new CertificateError(`HTTPS 인증서(${certPath})를 읽을 수 없습니다. ${fix}`);
  }
  try {
    key = createPrivateKey(keyPem);
  } catch {
    throw new CertificateError(`HTTPS 개인 키(${keyPath})를 읽을 수 없습니다. ${fix}`);
  }
  if (!cert.checkPrivateKey(key)) {
    throw new CertificateError(`HTTPS 개인 키와 인증서가 서로 맞지 않습니다. ${fix}`);
  }

  const renewReason = staleReason(cert, request);
  if (renewReason) return create(request, 'renewed', renewReason);
  return { key: keyPem, cert: certPem, outcome: 'reused', validTo: cert.validToDate, fingerprint256: cert.fingerprint256 };
}

function staleReason(cert: X509Certificate, request: CertificateRequest): string | undefined {
  const now = request.now.getTime();
  if (now < cert.validFromDate.getTime()) return '인증서 유효 기간이 아직 시작되지 않았습니다(PC 시계 확인).';
  if (now >= cert.validToDate.getTime() - RENEW_BEFORE_MS) return '인증서가 만료되었거나 곧 만료됩니다.';
  const missing = [
    ...request.dnsNames.filter((name) => cert.checkHost(name) === undefined),
    ...request.ips.filter((ip) => cert.checkIP(ip) === undefined),
  ];
  if (missing.length > 0) return `인증서에 현재 주소(${missing.join(', ')})가 없습니다.`;
  return undefined;
}

async function create(
  request: CertificateRequest,
  outcome: 'created' | 'renewed',
  renewReason?: string,
): Promise<LocalCertificate> {
  const now = request.now.getTime();
  const pems = await generate(
    [
      { name: 'commonName', value: 'localhost' },
      { name: 'organizationName', value: 'Local demo only (self-signed, untrusted)' },
    ],
    {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notBeforeDate: new Date(now - BACKDATE_MS),
      notAfterDate: new Date(now + CERT_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        {
          name: 'subjectAltName',
          altNames: [
            ...request.dnsNames.map((value) => ({ type: 2 as const, value })),
            ...request.ips.map((ip) => ({ type: 7 as const, ip })),
          ],
        },
      ],
    },
  );

  mkdirSync(request.dir, { recursive: true, mode: 0o700 });
  // Write both files beside their targets first, then rename, so a crash never leaves a half-written PEM.
  // The key is created owner-only (0600 on POSIX; on Windows the folder's ACL applies).
  const keyTmp = join(request.dir, 'key.pem.tmp');
  const certTmp = join(request.dir, 'cert.pem.tmp');
  rmSync(keyTmp, { force: true });
  writeFileSync(keyTmp, pems.private, { mode: 0o600, flag: 'wx' });
  writeFileSync(certTmp, pems.cert);
  renameSync(keyTmp, join(request.dir, 'key.pem'));
  renameSync(certTmp, join(request.dir, 'cert.pem'));

  const cert = new X509Certificate(pems.cert);
  return {
    key: pems.private,
    cert: pems.cert,
    outcome,
    renewReason,
    validTo: cert.validToDate,
    fingerprint256: cert.fingerprint256,
  };
}
