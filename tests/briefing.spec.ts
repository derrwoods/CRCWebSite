import { test, expect } from '@playwright/test';
import { briefingConfirmation, submitBriefing } from '../src/lib/briefing';

const env = {
  RESEND_API_KEY: 'test-key',
  BRIEFING_FROM_EMAIL: 'briefing@example.com',
  BRIEFING_TO_EMAIL: 'office@example.com',
};
const fields = {
  fullName: 'Taylor Prospect',
  email: 'taylor@example.org',
  organization: 'Example Organization',
  phone: '+1 555 0100',
  message: 'We would like to discuss data security.',
};

function submission(values = fields) {
  return new Request('https://example.com/request-briefing', {
    method: 'POST',
    body: new URLSearchParams(values),
  });
}

test('acceptance sends one notification with each field, a UTC timestamp and reply-to', async () => {
  const deliveries: { url: string; init?: RequestInit }[] = [];
  const provider: typeof fetch = async (url, init) => {
    deliveries.push({ url: String(url), init });
    return Response.json({ id: 'mock-acceptance' });
  };
  const result = await submitBriefing(submission(), 'delivery', env, provider);
  expect(result).toEqual({ state: 'sent', status: 200, message: briefingConfirmation });
  expect(deliveries).toHaveLength(1);
  const [{ url, init }] = deliveries;
  expect(url).toBe('https://api.resend.com/emails');
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-key');
  const payload = JSON.parse(String(init?.body));
  expect(payload).toMatchObject({
    from: env.BRIEFING_FROM_EMAIL,
    to: [env.BRIEFING_TO_EMAIL],
    reply_to: fields.email,
    subject: 'New Cyber Reliant Briefing Request',
  });
  expect(payload.text).toMatch(/Submitted at \(UTC\): \d{4}-\d{2}-\d{2}T[\d:.]+Z/);
  for (const value of Object.values(fields)) expect(payload.text).toContain(value);
});

test('partial or missing configuration never calls Resend', async () => {
  const provider: typeof fetch = async () => {
    throw new Error('Unexpected delivery attempt');
  };
  for (const key of Object.keys(env)) {
    const result = await submitBriefing(submission(), 'preview', { ...env, [key]: '' }, provider);
    expect(result).toMatchObject({ status: 200, state: 'preview' });
    expect(result.message).toContain('no request was sent');
  }
});

test('invalid values, header injection, honeypot and oversized bodies never reach Resend', async () => {
  let calls = 0;
  const provider: typeof fetch = async () => {
    calls++;
    return Response.json({ id: 'mock' });
  };
  const trapped = { ...fields, website: 'https://example.com' };
  const invalid = [
    submission({ ...fields, fullName: '' }),
    submission({ ...fields, email: 'invalid' }),
    submission({ ...fields, email: 'taylor@example.org\r\nBcc: other@example.org' }),
    submission({ ...fields, email: '\r\ntaylor@example.org' }),
    submission({ ...fields, phone: '123\r\n456' }),
    submission(trapped),
  ];
  for (const request of invalid) {
    expect(await submitBriefing(request, 'invalid', env, provider)).toMatchObject({ state: 'error', status: 400 });
  }
  expect(await submitBriefing(submission({ ...fields, message: 'x'.repeat(25000) }), 'invalid', env, provider))
    .toMatchObject({ state: 'error', status: 413 });
  expect(calls).toBe(0);
});

test('provider rejection, malformed acceptance and transport errors report failure', async () => {
  const providers: (typeof fetch)[] = [
    async () => Response.json({ message: 'private provider details' }, { status: 429 }),
    async () => Response.json({}),
    async () => new Response('unexpected response'),
    async () => { throw new Error('private network details'); },
  ];
  for (const provider of providers) {
    const result = await submitBriefing(submission(), 'failure', env, provider);
    expect(result).toMatchObject({ state: 'error', status: 503, values: fields });
    expect(result.message).not.toMatch(/private|Thank you/);
  }
});

test('a warm instance throttles repeated submissions while allowing other addresses', async () => {
  for (let index = 0; index < 10; index++) {
    expect(await submitBriefing(submission(), 'limited', {})).toMatchObject({ status: 200 });
  }
  expect(await submitBriefing(submission(), 'limited', {})).toMatchObject({ status: 429 });
  expect(await submitBriefing(submission(), 'unrelated', {})).toMatchObject({ status: 200 });
});
