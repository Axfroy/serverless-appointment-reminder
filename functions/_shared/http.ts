import { normalizeSingleLineInput } from '../../src/utils/contact-form';

const textDecoder = new TextDecoder('utf-8', { fatal: true });

export interface JsonErrorResponse {
  error: string;
  fieldErrors?: Record<string, string>;
}

export function jsonResponse(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

export function isSameOriginRequest(request: Request): boolean {
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get('Origin');
  if (origin) {
    return origin === requestOrigin;
  }

  const referer = request.headers.get('Referer');
  if (!referer) {
    return false;
  }

  try {
    return new URL(referer).origin === requestOrigin;
  } catch {
    return false;
  }
}

function isJsonContentType(value: string): boolean {
  const mediaType = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || (mediaType.startsWith('application/') && mediaType.endsWith('+json'));
}

export async function parseJsonBody<T extends Record<string, unknown>>(
  request: Request,
  payloadMaxBytes: number,
): Promise<T> {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!isJsonContentType(contentType)) {
    throw jsonResponse({ error: 'Solicitud inválida.' }, 415);
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isInteger(contentLength) || contentLength < 0) {
      throw jsonResponse({ error: 'Solicitud inválida.' }, 400);
    }
    if (contentLength > payloadMaxBytes) {
      throw jsonResponse({ error: 'Solicitud inválida.' }, 413);
    }
  }

  if (!request.body) {
    throw jsonResponse({ error: 'Solicitud inválida.' }, 400);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      byteLength += value.byteLength;
      if (byteLength > payloadMaxBytes) {
        await reader.cancel().catch(() => undefined);
        throw jsonResponse({ error: 'Solicitud inválida.' }, 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (byteLength === 0) {
    throw jsonResponse({ error: 'Solicitud inválida.' }, 400);
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let rawBody: string;
  try {
    rawBody = textDecoder.decode(bytes);
  } catch {
    throw jsonResponse({ error: 'Solicitud inválida.' }, 400);
  }

  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid JSON shape');
    }

    return parsed as T;
  } catch {
    throw jsonResponse({ error: 'Solicitud inválida.' }, 400);
  }
}

export function normalizeTurnstileToken(value: unknown): string {
  return normalizeSingleLineInput(typeof value === 'string' ? value : '');
}

export async function verifyTurnstileToken(secretKey: string, token: string, remoteIp: string): Promise<boolean> {
  const turnstileRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      secret: secretKey,
      response: token,
      remoteip: remoteIp,
    }),
  });

  const turnstileData = (await turnstileRes.json()) as { success?: boolean };
  return Boolean(turnstileData.success);
}
