const textEncoder = new TextEncoder();
export type HmacValue = string | Uint8Array;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function importHmacKey(secret: string, keyUsages: KeyUsage[]): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { hash: 'SHA-256', name: 'HMAC' },
    false,
    keyUsages,
  );
}

function toBytes(value: HmacValue): Uint8Array<ArrayBuffer> {
  return typeof value === 'string' ? textEncoder.encode(value) : Uint8Array.from(value);
}

export async function hmacBytes(secret: string, value: HmacValue): Promise<Uint8Array> {
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, toBytes(value));
  return new Uint8Array(signature);
}

export async function hmacBase64Url(secret: string, value: HmacValue): Promise<string> {
  return bytesToBase64Url(await hmacBytes(secret, value));
}

export async function hmacHex(secret: string, value: HmacValue): Promise<string> {
  return Array.from(await hmacBytes(secret, value))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyHmacHex(secret: string, value: HmacValue, signatureHex: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/i.test(signatureHex)) return false;

  const signature = new Uint8Array(32);
  for (let index = 0; index < signature.length; index += 1) {
    signature[index] = Number.parseInt(signatureHex.slice(index * 2, index * 2 + 2), 16);
  }

  const key = await importHmacKey(secret, ['verify']);
  return await crypto.subtle.verify('HMAC', key, signature, toBytes(value));
}

export async function secureEqualStrings(left: string, right: string): Promise<boolean> {
  if (!left || !right) return false;

  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(left)),
    crypto.subtle.digest('SHA-256', textEncoder.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftDigest);
  const rightBytes = new Uint8Array(rightDigest);
  let difference = 0;

  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }

  return difference === 0;
}
