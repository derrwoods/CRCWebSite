import { formatBriefingPhone } from './briefing-phone';

const emailPattern = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;
const headerBreak = /[\r\n]/;
const maximumBodyBytes = 24_000;
const rateWindow = 60_000;
const recent = new Map<string, { count: number; expires: number }>();

export const briefingConfirmation = 'Thank you for contacting Cyber Reliant. We look forward to discussing your data security needs. A member of our team will be in touch.';

export const briefingFields = {
  fullName: { label: 'Full name', max: 160 },
  email: { label: 'Work email', max: 254 },
  organization: { label: 'Organization', max: 160 },
  phone: { label: 'Phone number', max: 50 },
  message: { label: 'How can we help?', max: 2000 },
};

type Fields = Record<keyof typeof briefingFields, string>;
const fieldNames = Object.keys(briefingFields) as (keyof Fields)[];
type Result = {
  status: number;
  state: 'error' | 'preview' | 'sent';
  message: string;
  values?: Fields;
};

function error(status: number, message: string, values?: Fields): Result {
  return { status, state: 'error', message, values };
}

// Defense in depth for warm functions and local runs. The Vercel Firewall
// applies the deployment-wide limit before a request reaches a function.
function withinInstanceLimit(address: string, now: number) {
  for (const [key, entry] of recent) {
    if (entry.expires <= now) recent.delete(key);
  }
  const entry = recent.get(address);
  if (entry) return ++entry.count <= 10;
  if (recent.size >= 1024) return false;
  recent.set(address, { count: 1, expires: now + rateWindow });
  return true;
}

async function readForm(request: Request) {
  if (Number(request.headers.get('content-length')) > maximumBodyBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing form body');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new URLSearchParams(body + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maximumBodyBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function emailConfigured(env = process.env) {
  return Boolean(env.RESEND_API_KEY?.trim() && env.BRIEFING_FROM_EMAIL?.trim() && env.BRIEFING_TO_EMAIL?.trim());
}

export async function submitBriefing(
  request: Request,
  address: string,
  env = process.env,
  send = fetch,
): Promise<Result> {
  const submittedAt = new Date();
  const origin = request.headers.get('origin');
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
    return error(403, 'Please submit the form from this website.');
  }
  if (!withinInstanceLimit(address, submittedAt.getTime())) {
    return error(429, 'Too many requests. Please wait a minute and try again.');
  }
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded') {
    return error(415, 'Please submit a valid form.');
  }

  let form: URLSearchParams | null;
  try {
    form = await readForm(request);
  } catch {
    return error(400, 'Please submit a valid form.');
  }
  if (!form) return error(413, 'Your submission is too large.');
  if (form.getAll('website').some(value => value.trim())) {
    return error(400, 'Unable to accept this submission.');
  }

  const values = Object.fromEntries(fieldNames.map(name => {
    const value = form.get(name) ?? '';
    return [name, value.trim().slice(0, briefingFields[name].max)];
  })) as Fields;
  const invalidField = fieldNames.find(name => {
    const entries = form.getAll(name);
    return entries.length > 1 || (entries[0]?.trim().length ?? 0) > briefingFields[name].max;
  });
  if (invalidField) {
    return error(400, `Please check the ${briefingFields[invalidField].label.toLowerCase()} field.`, values);
  }
  if (!values.fullName || !values.organization || !emailPattern.test(values.email) || headerBreak.test(form.get('email') ?? '')) {
    return error(400, 'Enter your full name, a valid work email address and your organization.', values);
  }
  if ([values.fullName, values.organization, values.phone].some(value => /[\u0000-\u001f\u007f]/.test(value))) {
    return error(400, 'Enter single-line values for your name, organization and phone number.', values);
  }

  values.phone = formatBriefingPhone(values.phone);

  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.BRIEFING_FROM_EMAIL?.trim();
  const to = env.BRIEFING_TO_EMAIL?.trim();
  if (!apiKey || !from || !to) {
    return { status: 200, state: 'preview', message: 'Your details passed validation. This form is in preview mode and no request was sent.', values };
  }

  try {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: values.email,
        subject: 'New Cyber Reliant Briefing Request',
        text: [
          `Submitted at (UTC): ${submittedAt.toISOString()}`,
          ...fieldNames.map(name => `${briefingFields[name].label}: ${values[name] || 'Not provided'}`),
        ].join('\n\n'),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const acceptance = await response.json();
      if (typeof acceptance?.id === 'string' && acceptance.id.trim()) {
        return { status: 200, state: 'sent', message: briefingConfirmation };
      }
    }
  } catch {
    // Provider responses and submission data can contain personal information.
  }

  return error(503, 'We could not confirm that your request was sent. Please try again later.', values);
}
