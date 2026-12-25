import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { sendProfessionalInviteEmail } from './smtp-mailer.js';

const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
const original = new Map();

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
    sendProfessionalInviteEmail('professional@example.test', 'Professional', 'https://useagendeai.vercel.app/?invite=test', 48),
    /SMTP is not configured for secure delivery/
  );
});
