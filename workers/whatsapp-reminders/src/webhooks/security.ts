import { hmacHex, type HmacValue, verifyHmacHex } from '../security/hmac.ts';

export const DEFAULT_YCLOUD_WEBHOOK_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export interface WebhookPayload {
  bytes: Uint8Array;
  text: string;
}

export function webhookJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
    },
    status,
  });
}

export async function readWebhookPayload(request: Request): Promise<WebhookPayload | null> {
  const contentLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) return null;
  if (!request.body) return { bytes: new Uint8Array(), text: '' };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      byteLength += value.byteLength;
      if (byteLength > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes: body, text: textDecoder.decode(body) };
}

export async function readWebhookBody(request: Request): Promise<string | null> {
  return (await readWebhookPayload(request))?.text ?? null;
}

export async function verifyMetaSignature(request: Request, appSecret: string, rawBody: HmacValue): Promise<boolean> {
  const signatureHeader = request.headers.get('X-Hub-Signature-256') ?? '';
  const expectedPrefix = 'sha256=';
  if (!signatureHeader.startsWith(expectedPrefix)) return false;

  const signature = signatureHeader.slice(expectedPrefix.length);
  if (!SHA256_HEX_PATTERN.test(signature)) return false;

  return await verifyHmacHex(appSecret, rawBody, signature);
}

export async function createYCloudSignature(rawBody: string, secret: string, timestamp: number): Promise<string> {
  return `t=${timestamp},s=${await hmacHex(secret, createYCloudSignedPayload(timestamp, rawBody))}`;
}

export async function verifyYCloudSignature(
  rawBody: HmacValue,
  signatureHeader: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = DEFAULT_YCLOUD_WEBHOOK_TOLERANCE_SECONDS,
): Promise<boolean> {
  if (!signatureHeader) return false;

  const parts = new Map<string, string>();
  for (const component of signatureHeader.split(',')) {
    const pair = component.trim().split('=', 2);
    if (pair.length !== 2 || !pair[0] || !pair[1] || parts.has(pair[0])) return false;
    parts.set(pair[0], pair[1]);
  }

  const timestamp = Number(parts.get('t'));
  const signature = parts.get('s') ?? '';
  if (
    parts.size !== 2 ||
    !Number.isInteger(timestamp) ||
    !SHA256_HEX_PATTERN.test(signature) ||
    Math.abs(nowSeconds - timestamp) > toleranceSeconds
  ) {
    return false;
  }

  return await verifyHmacHex(secret, createYCloudSignedPayload(timestamp, rawBody), signature);
}

function createYCloudSignedPayload(timestamp: number, rawBody: HmacValue): Uint8Array {
  const prefix = textEncoder.encode(`${timestamp}.`);
  const body = typeof rawBody === 'string' ? textEncoder.encode(rawBody) : rawBody;
  const signedPayload = new Uint8Array(prefix.byteLength + body.byteLength);
  signedPayload.set(prefix);
  signedPayload.set(body, prefix.byteLength);
  return signedPayload;
}
