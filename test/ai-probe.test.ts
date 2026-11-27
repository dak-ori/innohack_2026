import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { probeAi } from '../scripts/check-ai.ts';
import { GENERATED_OPENING } from './fixtures/ai-meeting.ts';

test('manual probe reports safe metadata and omits the generated text and configured credential', async () => {
  const key = 'fabricated-probe-credential';
  const report = await probeAi({ apiKey: key }, async () => GENERATED_OPENING);
  assert.equal(report.outcome, 'success');
  assert.equal(report.source, 'generated');
  assert.equal(report.errorClass, null);
  assert.ok(!JSON.stringify(report).includes(key));
  assert.ok(!JSON.stringify(report).includes(GENERATED_OPENING.icebreaker));
});

test('manual probe with no key does not contact the provider and reports failure', async () => {
  const report = await probeAi({}, async () => assert.fail('must not call network'));
  assert.equal(report.errorClass, 'no_key');
  assert.equal(report.outcome, 'failure');
});

test('CLI without a key exits nonzero with Korean guidance (no env file loaded)', () => {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_MODEL;
  const result = spawnSync(process.execPath, [resolve('scripts/check-ai.ts')], { env, encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout) as { errorClass: string; message: string };
  assert.equal(report.errorClass, 'no_key');
  assert.equal(report.message, '키 없음');
  assert.equal(result.stderr, '');
});
