import { EmailMessage } from 'cloudflare:email';

interface Env {
  EMAIL: {
    send(message: EmailMessage): Promise<void>;
  };
}

interface EmailDispatchRequest {
  replyTo?: string;
  subject?: string;
  text?: string;
}

const RECIPIENT = 'contacto@ejemplo.com';
const SENDER = 'formulario@ejemplo.com';
const textEncoder = new TextEncoder();

function jsonResponse(body: { error?: string; ok?: boolean }, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
    },
  });
}

function encodeMimeHeader(value: string): string {
  const sanitized = value.replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(sanitized)) {
    return sanitized;
  }

  let binary = '';
  for (const byte of textEncoder.encode(sanitized)) {
    binary += String.fromCharCode(byte);
  }

  return `=?UTF-8?B?${btoa(binary)}?=`;
}

function createRawEmailMessage(subject: string, text: string, replyTo?: string): string {
  const headers = [
    `From: ${SENDER}`,
    `To: ${RECIPIENT}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodeMimeHeader(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
  ];

  return headers.join('\r\n');
}

async function parseBody(request: Request): Promise<EmailDispatchRequest | null> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return null;
  }

  try {
    const body = (await request.json()) as EmailDispatchRequest;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return null;
    }

    return body;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed.' }, 405);
    }

    const url = new URL(request.url);
    if (url.pathname !== '/send') {
      return jsonResponse({ error: 'Not found.' }, 404);
    }

    const body = await parseBody(request);
    if (!body) {
      return jsonResponse({ error: 'Invalid request body.' }, 400);
    }

    const subject = body.subject?.trim();
    const text = body.text?.trim();
    const replyTo = body.replyTo?.trim();

    if (!subject || !text) {
      return jsonResponse({ error: 'Missing email payload.' }, 400);
    }

    const message = new EmailMessage(SENDER, RECIPIENT, createRawEmailMessage(subject, text, replyTo));

    try {
      await env.EMAIL.send(message);
      return jsonResponse({ ok: true }, 200);
    } catch {
      return jsonResponse({ error: 'Unable to send email.' }, 500);
    }
  },
};
