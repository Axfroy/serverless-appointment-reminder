import { expect, test, type Page, type Route } from '@playwright/test';

import { onRequestPost as createIntakeLink } from '../../functions/api/admin/intake-links';
import { onRequestPost as revokeIntakeLink } from '../../functions/api/admin/intake-links/[id]/revoke';
import { onRequestPost as submitIntake } from '../../functions/api/intake/submit';
import { onRequestPost as validateIntakeToken } from '../../functions/api/intake/validate-token';
import { onRequest as routeRootMiddleware } from '../../functions/_middleware';
import { requireAdminAccess } from '../../functions/_shared/admin-access';
import { ADMIN_MUTATION_HEADER_NAME, ADMIN_MUTATION_HEADER_VALUE } from '../../src/utils/admin';
import {
  generateIntakeToken,
  hashIntakeToken,
  isValidIntakeLinkId,
  parseAllowedAdminEmails,
  toPublicIntakeLink,
  type IntakeLinkPublic,
  type IntakeLinkRow,
} from '../../src/utils/intake';

type DataShape = {
  adminEmail?: string;
};

type EnvShape = {
  INTAKE_DB?: D1Database;
  INTAKE_TOKEN_PEPPER?: string;
  TURNSTILE_SECRET_KEY?: string;
  EMAIL_SERVICE?: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  };
};

type FakePrepared = {
  bind: (...args: unknown[]) => {
    all: <T>() => Promise<{ results: T[] }>;
    first: <T>() => Promise<T | null>;
    run: () => Promise<{ success: boolean }>;
  };
};

type FakeD1Options = {
  failSubmittedWrite?: boolean;
};

function buildRequest(path: string, body: unknown, method = 'POST'): Request {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request(`https://example.com${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(new TextEncoder().encode(payload).byteLength),
      Origin: 'https://example.com',
    },
    body: payload,
  });
}

function buildAdminMutationRequest(path: string, body: unknown = {}): Request {
  const request = buildRequest(path, body);
  request.headers.set(ADMIN_MUTATION_HEADER_NAME, ADMIN_MUTATION_HEADER_VALUE);
  return request;
}

function createContext(
  request: Request,
  env: EnvShape = {},
  data: DataShape = {},
  params: Record<string, string> = {},
) {
  return {
    request,
    env,
    data,
    params,
    functionPath: '',
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next: async () => new Response(null, { status: 404 }),
  } as never;
}

function createMiddlewareContext(request: Request, env: Record<string, string> = {}) {
  return {
    request,
    env,
    data: {},
    params: {},
    functionPath: '',
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next: async () => new Response('next-ok', { status: 200 }),
  } as never;
}

function createFakeD1(initialRows: IntakeLinkRow[] = [], options: FakeD1Options = {}) {
  const rows = [...initialRows];
  const db = {
    prepare(query: string): FakePrepared {
      return {
        bind: (...args: unknown[]) => ({
          async all<T>() {
            if (query.includes('ORDER BY created_at DESC')) {
              return {
                results: [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at)) as T[],
              };
            }

            return { results: [] };
          },
          async first<T>() {
            if (query.includes('WHERE token_hash = ?') && query.trim().startsWith('SELECT')) {
              const [tokenHash] = args;
              return (rows.find((row) => row.token_hash === tokenHash) ?? null) as T | null;
            }

            if (query.includes("SET status = 'locked'")) {
              const [lockedUntil, tokenHash, now] = args as [string, string, string, string];
              const row = rows.find((candidate) => candidate.token_hash === tokenHash);
              if (
                row &&
                row.expires_at > now &&
                (row.status === 'pending' || (row.status === 'locked' && row.locked_until && row.locked_until <= now))
              ) {
                row.status = 'locked';
                row.locked_until = lockedUntil;
                return row as T;
              }

              return null;
            }

            if (query.includes('SET locked_until = NULL')) {
              const [id, now] = args as [string, string];
              const row = rows.find((candidate) => candidate.id === id);
              if (row && row.status === 'locked' && row.locked_until && row.locked_until > now) {
                row.locked_until = null;
                return { id } as T;
              }

              return null;
            }

            if (query.includes("SET status = 'submitted'")) {
              if (options.failSubmittedWrite) {
                throw new Error('D1 submitted write failed');
              }

              const [submittedAt, id] = args as [string, string];
              const row = rows.find((candidate) => candidate.id === id);
              if (row && row.status === 'locked' && row.locked_until === null) {
                row.status = 'submitted';
                row.submitted_at = submittedAt;
                return { id } as T;
              }

              return null;
            }

            if (query.includes("SET status = 'revoked'")) {
              const [revokedAt, revokedByEmail, id, now] = args as [string, string, string, string];
              const row = rows.find((candidate) => candidate.id === id);
              if (
                row &&
                (row.status === 'pending' ||
                  (row.status === 'locked' && Boolean(row.locked_until && row.locked_until <= now)))
              ) {
                row.status = 'revoked';
                row.revoked_at = revokedAt;
                row.revoked_by_email = revokedByEmail;
                row.locked_until = null;
                return row as T;
              }

              return null;
            }

            return null;
          },
          async run() {
            if (query.includes('INSERT INTO intake_links')) {
              const [id, tokenHash, createdAt, createdByEmail, expiresAt, referenceLabel] = args as [
                string,
                string,
                string,
                string,
                string,
                string,
              ];
              rows.push({
                id,
                token_hash: tokenHash,
                status: 'pending',
                created_at: createdAt,
                created_by_email: createdByEmail,
                expires_at: expiresAt,
                locked_until: null,
                submitted_at: null,
                revoked_at: null,
                revoked_by_email: null,
                reference_label: referenceLabel,
              });
            }

            if (query.includes("SET status = 'pending'")) {
              const [id] = args as [string];
              const row = rows.find((candidate) => candidate.id === id);
              if (row && row.status === 'locked' && row.locked_until !== null) {
                row.status = 'pending';
                row.locked_until = null;
              }
            }

            return { success: true };
          },
        }),
      };
    },
  } as unknown as D1Database;

  return { db, rows };
}

function validIntakePayload(token: string) {
  return {
    token,
    adulto_nombre: 'María García',
    adulto_documento: '30111222',
    adulto_email: 'maria@example.com',
    adulto_telefono: '+5491100000000',
    adulto_vinculo: 'madre',
    paciente_nombre: 'Leo García',
    paciente_fecha_nacimiento: '2015-05-20',
    paciente_obra_social: 'OSDE',
    necesita_factura: 'on',
    factura_nombre: 'María García',
    factura_identificacion: '20301112223',
    factura_condicion_iva: 'consumidor_final',
    factura_domicilio: 'Calle Falsa 123',
    factura_email: 'facturas@example.com',
    autorizacion_datos: 'on',
    confirmacion_urgencias: 'on',
    'bot-field': '',
    'cf-turnstile-response': 'turnstile-ok-token',
  };
}

async function seedLink(token: string, overrides: Partial<IntakeLinkRow> = {}) {
  const now = new Date();
  return {
    id: overrides.id ?? crypto.randomUUID(),
    token_hash: overrides.token_hash ?? (await hashIntakeToken(token, 'pepper-secret')),
    status: overrides.status ?? 'pending',
    created_at: overrides.created_at ?? now.toISOString(),
    created_by_email: overrides.created_by_email ?? 'local-admin@example.test',
    expires_at: overrides.expires_at ?? new Date(now.getTime() + 86400_000).toISOString(),
    locked_until: overrides.locked_until ?? null,
    submitted_at: overrides.submitted_at ?? null,
    revoked_at: overrides.revoked_at ?? null,
    revoked_by_email: overrides.revoked_by_email ?? null,
    reference_label: overrides.reference_label ?? 'Familia García',
  } satisfies IntakeLinkRow;
}

test('intake tokens are opaque and hashed before storage', async () => {
  const token = generateIntakeToken();
  const hash = await hashIntakeToken(token, 'pepper-secret');

  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(hash).not.toBe(token);
  await expect(hashIntakeToken(token, 'pepper-secret')).resolves.toBe(hash);
});

test('intake link ids only accept generated UUID v4 values', () => {
  expect(isValidIntakeLinkId(crypto.randomUUID())).toBe(true);
  expect(isValidIntakeLinkId('not-a-uuid')).toBe(false);
  expect(isValidIntakeLinkId('00000000-0000-1000-8000-000000000000')).toBe(false);
});

test('admin email allowlist fails closed and normalizes configured addresses', () => {
  expect(parseAllowedAdminEmails(undefined)).toEqual([]);
  expect(parseAllowedAdminEmails(' ADMIN@example.com,invalid,Admin@example.com ')).toEqual(['admin@example.com']);
});

test('delivery-ambiguous intake links never degrade to expired', async () => {
  const link = await seedLink(generateIntakeToken(), {
    expires_at: '2000-01-01T00:00:00.000Z',
    locked_until: null,
    status: 'locked',
  });

  expect(toPublicIntakeLink(link).is_expired).toBe(false);
});

test('public intake links expose only the fields required by the admin interface', async () => {
  const link = await seedLink(generateIntakeToken(), {
    status: 'revoked',
    revoked_at: new Date().toISOString(),
    revoked_by_email: 'local-admin@example.test',
  });

  expect(Object.keys(toPublicIntakeLink(link)).sort()).toEqual(
    ['id', 'status', 'created_by_email', 'expires_at', 'locked_until', 'reference_label', 'is_expired'].sort(),
  );
});

test('admin API creates a one-time intake link without storing the raw token', async () => {
  const fake = createFakeD1();
  const response = await createIntakeLink(
    createContext(
      buildAdminMutationRequest('/api/admin/intake-links', {
        reference_label: 'Familia García',
        expires_in_days: 14,
      }),
      { INTAKE_DB: fake.db, INTAKE_TOKEN_PEPPER: 'pepper-secret' },
      { adminEmail: 'admin@ejemplo.com' },
    ),
  );
  const json = (await response.json()) as { intake_url: string; link: IntakeLinkPublic };
  const token = new URL(json.intake_url).hash.replace('#t=', '');

  expect(response.status).toBe(201);
  expect(json.intake_url).toContain('/inicio-terapia/#t=');
  expect(fake.rows).toHaveLength(1);
  expect(fake.rows[0].token_hash).not.toBe(token);
  expect(fake.rows[0].token_hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(json.link.reference_label).toBe('Familia García');
});

test('admin API rejects untrusted mutations before creating an intake link', async () => {
  const fake = createFakeD1();
  const env = { INTAKE_DB: fake.db, INTAKE_TOKEN_PEPPER: 'pepper-secret' };
  const data = { adminEmail: 'admin@ejemplo.com' };
  const payload = { reference_label: 'Familia García', expires_in_days: 14 };
  const missingHeaderResponse = await createIntakeLink(
    createContext(buildRequest('/api/admin/intake-links', payload), env, data),
  );
  const crossOriginRequest = buildAdminMutationRequest('/api/admin/intake-links', payload);
  crossOriginRequest.headers.set('Origin', 'https://attacker.example');
  const crossOriginResponse = await createIntakeLink(createContext(crossOriginRequest, env, data));

  expect(missingHeaderResponse.status).toBe(403);
  expect(crossOriginResponse.status).toBe(403);
  expect(fake.rows).toHaveLength(0);
});

test('admin API rejects direct calls without an authorized admin email', async () => {
  const fake = createFakeD1();
  const response = await createIntakeLink(
    createContext(
      buildAdminMutationRequest('/api/admin/intake-links', {
        reference_label: 'Familia García',
        expires_in_days: 14,
      }),
      { INTAKE_DB: fake.db, INTAKE_TOKEN_PEPPER: 'pepper-secret' },
    ),
  );

  expect(response.status).toBe(401);
});

test('admin API only revokes intake links through a trusted mutation with a valid id', async () => {
  const token = generateIntakeToken();
  const link = await seedLink(token);
  const fake = createFakeD1([link]);
  const env = { INTAKE_DB: fake.db };
  const data = { adminEmail: 'admin@ejemplo.com' };
  const validResponse = await revokeIntakeLink(
    createContext(buildAdminMutationRequest(`/api/admin/intake-links/${link.id}/revoke`), env, data, { id: link.id }),
  );
  const malformedResponse = await revokeIntakeLink(
    createContext(buildAdminMutationRequest('/api/admin/intake-links/not-a-uuid/revoke'), env, data, {
      id: 'not-a-uuid',
    }),
  );
  const missingHeaderResponse = await revokeIntakeLink(
    createContext(buildRequest(`/api/admin/intake-links/${link.id}/revoke`, {}), env, data, { id: link.id }),
  );

  expect(validResponse.status).toBe(200);
  expect(fake.rows[0].status).toBe('revoked');
  expect(malformedResponse.status).toBe(400);
  expect(missingHeaderResponse.status).toBe(403);
});

test('admin API does not revoke active or delivery-ambiguous intake links', async () => {
  const token = generateIntakeToken();
  const active = await seedLink(token, {
    id: crypto.randomUUID(),
    locked_until: new Date(Date.now() + 60_000).toISOString(),
    status: 'locked',
  });
  const ambiguous = await seedLink(generateIntakeToken(), {
    id: crypto.randomUUID(),
    locked_until: null,
    status: 'locked',
  });
  const fake = createFakeD1([active, ambiguous]);
  const env = { INTAKE_DB: fake.db };
  const data = { adminEmail: 'admin@ejemplo.com' };

  for (const link of [active, ambiguous]) {
    const response = await revokeIntakeLink(
      createContext(buildAdminMutationRequest(`/api/admin/intake-links/${link.id}/revoke`), env, data, {
        id: link.id,
      }),
    );
    expect(response.status).toBe(409);
  }

  expect(fake.rows.map((row) => row.status)).toEqual(['locked', 'locked']);
});

test('admin middleware only allows local bypass when Access config is missing', async () => {
  const remoteResponse = await requireAdminAccess(createMiddlewareContext(new Request('https://example.com/admin/')));
  const localResponse = await requireAdminAccess(createMiddlewareContext(new Request('http://127.0.0.1:4321/admin/')));
  const pagesHostSpoofResponse = await requireAdminAccess(
    createMiddlewareContext(new Request('http://127.0.0.1:4321/admin/'), { CF_PAGES: '1' }),
  );
  const secureLocalResponse = await requireAdminAccess(
    createMiddlewareContext(new Request('https://127.0.0.1:4321/admin/')),
  );
  const localApiResponse = await requireAdminAccess(
    createMiddlewareContext(new Request('http://127.0.0.1:4321/api/admin/intake-links')),
  );

  expect(remoteResponse.status).toBe(503);
  expect(localResponse.status).toBe(200);
  expect(pagesHostSpoofResponse.status).toBe(503);
  expect(secureLocalResponse.status).toBe(503);
  await expect(localResponse.text()).resolves.toBe('next-ok');
  expect(remoteResponse.headers.get('Cache-Control')).toBe('no-store');
  expect(localResponse.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  expect(localResponse.headers.get('Content-Security-Policy')).toContain("connect-src 'self'");
  expect(localResponse.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(localResponse.headers.get('X-Frame-Options')).toBe('DENY');
  expect(localResponse.headers.get('X-Robots-Tag')).toContain('noindex');
  expect(localApiResponse.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
});

test('root middleware protects only the static admin and admin API route trees', async () => {
  for (const path of ['/admin', '/admin/', '/admin/turnos/', '/api/admin', '/api/admin/appointments']) {
    const response = await routeRootMiddleware(createMiddlewareContext(new Request(`https://example.com${path}`)));
    expect(response.status).toBe(503);
    if (path.startsWith('/api/admin')) {
      expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    }
  }

  for (const path of ['/', '/administrator', '/api/administrator', '/api/contact', '/api/intake/submit']) {
    const response = await routeRootMiddleware(createMiddlewareContext(new Request(`https://example.com${path}`)));
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe('next-ok');
  }
});

test('intake APIs enforce the byte limit while streaming Unicode without Content-Length', async () => {
  const payload = JSON.stringify({ token: 'á'.repeat(13_000) });
  const request = new Request('https://example.com/api/intake/validate-token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://example.com',
    },
    body: payload,
  });

  const response = await validateIntakeToken(createContext(request));
  const json = (await response.json()) as { error: string };

  expect(response.status).toBe(413);
  expect(json.error).toBe('Solicitud inválida.');
});

test('public token validation distinguishes pending, used and expired links', async () => {
  const token = generateIntakeToken();
  const pendingLink = await seedLink(token);
  const fake = createFakeD1([pendingLink]);
  const env = { INTAKE_DB: fake.db, INTAKE_TOKEN_PEPPER: 'pepper-secret' };

  const pendingResponse = await validateIntakeToken(
    createContext(buildRequest('/api/intake/validate-token', { token }), env),
  );
  expect(pendingResponse.status).toBe(200);

  fake.rows[0].status = 'submitted';
  const usedResponse = await validateIntakeToken(
    createContext(buildRequest('/api/intake/validate-token', { token }), env),
  );
  expect(usedResponse.status).toBe(409);

  fake.rows[0].status = 'pending';
  fake.rows[0].expires_at = '2000-01-01T00:00:00.000Z';
  const expiredResponse = await validateIntakeToken(
    createContext(buildRequest('/api/intake/validate-token', { token }), env),
  );
  expect(expiredResponse.status).toBe(410);
});

test('intake submit marks the link as submitted and sends administrative data by email', async () => {
  const token = generateIntakeToken();
  const fake = createFakeD1([await seedLink(token)]);
  const emailCalls: RequestInit[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 });

  const response = await submitIntake(
    createContext(buildRequest('/api/intake/submit', validIntakePayload(token)), {
      INTAKE_DB: fake.db,
      INTAKE_TOKEN_PEPPER: 'pepper-secret',
      TURNSTILE_SECRET_KEY: 'secret-key',
      EMAIL_SERVICE: {
        fetch: async (_input, init) => {
          emailCalls.push(init ?? {});
          return new Response('', { status: 200 });
        },
      },
    }),
  );

  globalThis.fetch = originalFetch;
  expect(response.status).toBe(200);
  expect(fake.rows[0].status).toBe('submitted');
  expect(emailCalls).toHaveLength(1);
  expect(String(emailCalls[0].body)).toContain('Datos administrativos para inicio de terapia');
  expect(String(emailCalls[0].body)).toContain('Factura: sí');
});

test('intake submit never reopens a link when email delivery cannot be confirmed', async () => {
  const token = generateIntakeToken();
  const fake = createFakeD1([await seedLink(token)]);
  let emailCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 });

  const env = {
    INTAKE_DB: fake.db,
    INTAKE_TOKEN_PEPPER: 'pepper-secret',
    TURNSTILE_SECRET_KEY: 'secret-key',
    EMAIL_SERVICE: {
      fetch: async () => {
        emailCalls += 1;
        return new Response('', { status: 500 });
      },
    },
  };
  const response = await submitIntake(
    createContext(buildRequest('/api/intake/submit', validIntakePayload(token)), env),
  );
  const retryResponse = await submitIntake(
    createContext(buildRequest('/api/intake/submit', validIntakePayload(token)), env),
  );

  globalThis.fetch = originalFetch;
  expect(response.status).toBe(502);
  expect(retryResponse.status).toBe(409);
  expect(emailCalls).toBe(1);
  expect(fake.rows[0].status).toBe('locked');
  expect(fake.rows[0].locked_until).toBeNull();
});

test('intake submit never reopens a link after email acceptance becomes locally ambiguous', async () => {
  const token = generateIntakeToken();
  const fake = createFakeD1([await seedLink(token)], { failSubmittedWrite: true });
  let emailCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
  const env = {
    INTAKE_DB: fake.db,
    INTAKE_TOKEN_PEPPER: 'pepper-secret',
    TURNSTILE_SECRET_KEY: 'secret-key',
    EMAIL_SERVICE: {
      fetch: async () => {
        emailCalls += 1;
        return new Response('', { status: 200 });
      },
    },
  };

  const firstResponse = await submitIntake(
    createContext(buildRequest('/api/intake/submit', validIntakePayload(token)), env),
  );
  const retryResponse = await submitIntake(
    createContext(buildRequest('/api/intake/submit', validIntakePayload(token)), env),
  );

  globalThis.fetch = originalFetch;
  expect(firstResponse.status).toBe(500);
  expect(retryResponse.status).toBe(409);
  expect(emailCalls).toBe(1);
  expect(fake.rows[0].status).toBe('locked');
  expect(fake.rows[0].locked_until).toBeNull();
});

test('admin page creates and revokes intake links with mocked API responses', async ({ page }) => {
  const links: IntakeLinkPublic[] = [];
  const linkId = 'a0fdc78e-a9b8-4dde-945c-96ed0c3827a8';
  await page.route('**/api/admin/intake-links', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ links }) });
      return;
    }

    expect(route.request().headers()[ADMIN_MUTATION_HEADER_NAME.toLowerCase()]).toBe(ADMIN_MUTATION_HEADER_VALUE);
    const link: IntakeLinkPublic = {
      id: linkId,
      status: 'pending',
      created_by_email: 'admin@ejemplo.com',
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
      locked_until: null,
      reference_label: 'Familia García',
      is_expired: false,
    };
    links.unshift(link);
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ link, intake_url: 'https://example.com/inicio-terapia/#t=abc' }),
    });
  });
  await page.route(`**/api/admin/intake-links/${linkId}/revoke`, async (route) => {
    expect(route.request().headers()[ADMIN_MUTATION_HEADER_NAME.toLowerCase()]).toBe(ADMIN_MUTATION_HEADER_VALUE);
    links[0] = { ...links[0], status: 'revoked' };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ link: links[0] }) });
  });

  await page.goto('/admin/admisiones/');
  await page.getByLabel('Referencia administrativa').fill('Familia García');
  await page.getByRole('button', { name: 'Crear enlace único' }).click();
  await expect(page.getByLabel('Enlace único creado')).toHaveValue('https://example.com/inicio-terapia/#t=abc');
  await expect(page.getByRole('cell', { name: 'Familia García' })).toBeVisible();

  await page.getByRole('button', { name: 'Revocar' }).click();
  await expect(page.getByText('Revocado')).toBeVisible();
});

test('intake page validates token and submits the administrative form with mocked APIs', async ({ page }) => {
  await mockIntakeApis(page);
  await page.goto(`/inicio-terapia/#t=${'a'.repeat(43)}`);

  await expect(page.getByRole('heading', { name: 'Datos para iniciar el espacio terapéutico' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enviar datos administrativos' })).toBeVisible();

  await fillIntakeForm(page);
  await page.locator('#intakeForm').evaluate((form) => {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'cf-turnstile-response';
    input.value = 'turnstile-test-token';
    form.appendChild(input);
  });
  await page.getByRole('button', { name: 'Enviar datos administrativos' }).click();

  await expect(page.getByRole('heading', { name: 'Datos enviados' })).toBeVisible();
});

async function mockIntakeApis(page: Page) {
  await page.route('**/api/intake/validate-token', async (route: Route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/intake/submit', async (route: Route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
}

async function fillIntakeForm(page: Page) {
  await page.getByLabel('Nombre y apellido').first().fill('María García');
  await page.getByLabel('DNI / CUIL / CUIT').first().fill('30111222');
  await page.getByLabel('Vínculo con el paciente').selectOption('madre');
  await page.getByLabel('Email de contacto').fill('maria@example.com');
  await page.getByLabel('Teléfono de contacto').fill('1100000000');
  await page.getByLabel('Nombre y apellido').nth(1).fill('Leo García');
  await page.getByLabel('Fecha de nacimiento').fill('2015-05-20');
  await page.getByLabel('Obra social o prepaga').fill('OSDE');
  await page.getByLabel('Necesito factura para reintegro o presentación').check();
  await page.getByLabel('Nombre o razón social').fill('María García');
  await page.getByLabel('DNI / CUIL / CUIT').nth(1).fill('20301112223');
  await page.getByLabel('Condición frente al IVA').selectOption('consumidor_final');
  await page.getByLabel('Domicilio fiscal').fill('Calle Falsa 123');
  await page.getByLabel('Email para factura').fill('facturas@example.com');
  await page.getByLabel(/autorizo su uso/i).check();
  await page.getByLabel(/no es un canal de urgencias/i).check();
}
