import { expect, test } from '@playwright/test';

import { onRequestPost } from '../../functions/api/contact';

type EnvShape = {
  TURNSTILE_SECRET_KEY?: string;
  EMAIL_SERVICE?: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  };
};

function buildRequest(
  body: unknown,
  options: { contentLength?: number; includeContentLength?: boolean; includeOrigin?: boolean } = {},
): Request {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = new Headers({
    'Content-Type': 'application/json',
  });
  if (options.includeContentLength ?? true) {
    headers.set('Content-Length', String(options.contentLength ?? new TextEncoder().encode(payload).byteLength));
  }

  if (options.includeOrigin ?? true) {
    headers.set('Origin', 'https://example.com');
  }

  return new Request('https://example.com/api/contact', {
    method: 'POST',
    headers,
    body: payload,
  });
}

async function invokeContactEndpoint(request: Request, env: EnvShape): Promise<Response> {
  return onRequestPost({
    request,
    env: env as never,
  } as never);
}

test.describe('contact API contract', () => {
  test('returns 403 for cross-origin requests', async () => {
    const payload = {
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-ok-token',
    };
    const request = new Request('https://example.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://otro-dominio.com',
      },
      body: JSON.stringify(payload),
    });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(403);
    expect(json.error).toBe('No fue posible procesar la solicitud.');
  });

  test('returns 415 for non-JSON payloads', async () => {
    const request = new Request('https://example.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://example.com',
      },
      body: 'a=b',
    });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(415);
    expect(json.error).toBe('Solicitud inválida.');
  });

  test('rejects misleading JSON-like content types and malformed UTF-8', async () => {
    const misleading = new Request('https://example.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json-malformed',
        Origin: 'https://example.com',
      },
      body: '{}',
    });
    const malformedUtf8 = new Request('https://example.com/api/contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://example.com',
      },
      body: new Uint8Array([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
    });

    const misleadingResponse = await invokeContactEndpoint(misleading, {});
    const malformedResponse = await invokeContactEndpoint(malformedUtf8, {});

    expect(misleadingResponse.status).toBe(415);
    expect(malformedResponse.status).toBe(400);
  });

  test('returns 400 for malformed JSON payloads', async () => {
    const request = buildRequest('{"broken_json":', { contentLength: 32 });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(400);
    expect(json.error).toBe('Solicitud inválida.');
  });

  test('returns 413 when the request payload exceeds configured max bytes', async () => {
    const request = buildRequest({}, { contentLength: 16_385 });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(413);
    expect(json.error).toBe('Solicitud inválida.');
  });

  test('enforces the byte limit while streaming Unicode without Content-Length', async () => {
    const request = buildRequest({ oversized: 'á'.repeat(9_000) }, { includeContentLength: false });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(413);
    expect(json.error).toBe('Solicitud inválida.');
  });

  test('returns 400 when turnstile token is missing after passing validation', async () => {
    const request = buildRequest({
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
    });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(400);
    expect(json.error).toBe('Completá la verificación de seguridad.');
  });

  test('returns 400 with fieldErrors for invalid validated payloads', async () => {
    const request = buildRequest({
      tutor_nombre: '',
      email: 'correo-invalido',
      telefono: '1234',
      motivo: 'Cu',
      autorizacion_contacto: '',
      cta_variant: 'a',
      'bot-field': '',
    });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as {
      error: string;
      fieldErrors?: Record<string, string>;
    };

    expect(response.status).toBe(400);
    expect(json.error).toBe('Datos inválidos');
    expect(json.fieldErrors).toMatchObject({
      tutor_nombre: 'Ingresá nombre completo.',
      email: 'Ingresá un correo electrónico válido.',
      telefono: 'Ingresá los 10 dígitos locales. Ej: 11 2233-4455.',
      motivo: 'El motivo debe tener al menos 5 caracteres.',
      autorizacion_contacto: 'Necesitás aceptar la autorización de contacto.',
    });
  });

  test('returns 200 and short-circuits processing when honeypot field is filled', async () => {
    const request = buildRequest({
      'bot-field': 'spam bot',
    });

    const response = await invokeContactEndpoint(request, {});
    const json = (await response.json()) as { ok: boolean };

    expect(response.status).toBe(200);
    expect(json.ok).toBe(true);
  });

  test('returns 503 when Turnstile secret is missing after receiving token', async () => {
    const request = buildRequest({
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-ok-token',
    });

    const response = await invokeContactEndpoint(request, { TURNSTILE_SECRET_KEY: '   ' });
    const json = (await response.json()) as { error: string };

    expect(response.status).toBe(503);
    expect(json.error).toContain('configuración pendiente');
  });

  test('returns 403 when Turnstile verification fails', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const request = buildRequest({
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-bad-token',
    });

    try {
      const response = await invokeContactEndpoint(request, { TURNSTILE_SECRET_KEY: 'secret-key' });
      const json = (await response.json()) as { error: string };

      expect(response.status).toBe(403);
      expect(json.error).toContain('verificación de seguridad falló');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('returns 503 when email service is not configured after successful Turnstile', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const request = buildRequest({
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-ok-token',
    });

    try {
      const response = await invokeContactEndpoint(request, { TURNSTILE_SECRET_KEY: 'secret-key' });
      const json = (await response.json()) as { error: string };

      expect(response.status).toBe(503);
      expect(json.error).toContain('configuración pendiente');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('returns 502 when email service responds with non-OK status', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    const env: EnvShape = {
      TURNSTILE_SECRET_KEY: 'secret-key',
      EMAIL_SERVICE: {
        fetch: async () => new Response('', { status: 500 }),
      },
    };

    const request = buildRequest({
      tutor_nombre: 'María García',
      email: 'maria@example.com',
      telefono: '+5491100000000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'a',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-ok-token',
    });

    try {
      const response = await invokeContactEndpoint(request, env);
      const json = (await response.json()) as { error: string };

      expect(response.status).toBe(502);
      expect(json.error).toContain('No fue posible enviar la consulta');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('returns 200 with valid payload and sends normalized data to email service', async () => {
    const turnstileCalls: RequestInit[] = [];
    const emailCalls: RequestInit[] = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      turnstileCalls.push(init ?? {});
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const env: EnvShape = {
      TURNSTILE_SECRET_KEY: 'secret-key',
      EMAIL_SERVICE: {
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          emailCalls.push(init ?? {});
          return new Response('', { status: 200 });
        },
      },
    };

    const request = buildRequest({
      tutor_nombre: 'María',
      nino_nombre: 'Leo',
      nino_edad: '08',
      email: 'MARIA@EXAMPLE.COM',
      telefono: '11 0000-0000',
      motivo: 'Quisiera coordinar una primera entrevista.',
      autorizacion_contacto: 'on',
      cta_variant: 'c',
      'bot-field': '',
      'cf-turnstile-response': 'turnstile-ok-token',
    });

    try {
      const response = await invokeContactEndpoint(request, env);
      const json = (await response.json()) as { ok: boolean };

      expect(response.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(turnstileCalls).toHaveLength(1);
      expect(emailCalls).toHaveLength(1);
      expect(String(emailCalls[0].body)).toContain('Tutor/a: María');
      expect(String(emailCalls[0].body)).toContain('Teléfono: +5491100000000');
      expect(String(emailCalls[0].body)).toContain('Nombre del niño/a: Leo');
      expect(String(emailCalls[0].body)).toContain('Variante CTA: c');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
