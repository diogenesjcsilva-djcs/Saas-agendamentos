import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSmtpReply,
  sendProfessionalInviteEmail,
  SmtpDeliveryError
} from './smtp-mailer.js';

const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
const original = new Map<string, string | undefined>();

before(() => {
  for (const key of keys) original.set(key, process.env[key]);
  for (const key of keys) delete process.env[key];
});
after(() => {
  for (const key of keys) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('invitation mailer refuses to send without explicit TLS SMTP configuration', async () => {
  await assert.rejects(
    sendProfessionalInviteEmail('professional@example.test', 'Professional', 'https://useagendeai.vercel.app/#invite=test', 48),
    (error: unknown) => error instanceof SmtpDeliveryError && error.phase === 'configuration' && error.code === undefined
  );
});

test('SMTP multiline replies are complete only when the final response line arrives', () => {
  assert.equal(parseSmtpReply('250-smtp.gmail.com\\r\\n250-AUTH LOGIN\\r\\n'), null);
  assert.equal(parseSmtpReply('250-smtp.gmail.com\\r\\n250-AUTH LOGIN\\r\\n250 SIZE 35882577\\r\\n'), 250);
  assert.equal(parseSmtpReply('535 5.7.8 Username and Password not accepted\\r\\n'), 535);
});

test('SMTP diagnostic errors expose only a safe phase and protocol/error code', () => {
  const error = new SmtpDeliveryError('auth', '535');
  assert.deepEqual({ phase: error.phase, code: error.code }, { phase: 'auth', code: '535' });
  assert.equal(error.message, 'SMTP delivery failed.');
  assert.equal(new SmtpDeliveryError('tls_connect', 'password=secret').code, undefined);
});

test('invalid invitation content is rejected before opening an SMTP connection', async () => {
  await assert.rejects(
    sendProfessionalInviteEmail('not-an-email', 'Professional', 'https://example.test/#invite=x', 48),
    (error: unknown) => error instanceof SmtpDeliveryError && error.phase === 'validation'
  );
});
