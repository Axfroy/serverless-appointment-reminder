import cloudflareAccessPlugin, { type PluginData } from '@cloudflare/pages-plugin-cloudflare-access';

import { ADMIN_MUTATION_HEADER_NAME, ADMIN_MUTATION_HEADER_VALUE } from '../../src/utils/admin';
import { parseAllowedAdminEmails } from '../../src/utils/intake';
import { isSameOriginRequest, jsonResponse } from './http';

export interface AdminAccessEnv {
  CF_PAGES?: string;
  CF_ACCESS_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ADMIN_ALLOWED_EMAILS?: string;
}

export type AdminAccessData = PluginData & {
  adminEmail?: string;
};

type AdminAccessContext = EventContext<AdminAccessEnv, string, AdminAccessData>;

const ADMIN_PAGE_CSP =
  "default-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'self'";
const ADMIN_API_CSP = "default-src 'none'; frame-ancestors 'none'";

function isLocalRequest(request: Request, env: AdminAccessEnv): boolean {
  const url = new URL(request.url);
  return (
    env.CF_PAGES !== '1' && url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  );
}

function normalizeAccessDomain(value: string | undefined): `https://${string}.cloudflareaccess.com` | '' {
  const normalized = value?.trim().replace(/\/+$/g, '') ?? '';
  if (!normalized) return '';
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/i.test(normalized)) return '';

  return normalized as `https://${string}.cloudflareaccess.com`;
}

function forbiddenResponse(request: Request): Response {
  if (new URL(request.url).pathname.startsWith('/api/')) {
    return jsonResponse({ error: 'No autorizado.' }, 403);
  }

  return new Response('No autorizado.', {
    status: 403,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=UTF-8',
    },
  });
}

function unavailableResponse(request: Request): Response {
  if (new URL(request.url).pathname.startsWith('/api/')) {
    return jsonResponse({ error: 'El panel no está disponible por una configuración pendiente.' }, 503);
  }

  return new Response('El panel no está disponible por una configuración pendiente.', {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=UTF-8',
    },
  });
}

function withAdminSecurityHeaders(response: Response, request: Request): Response {
  const secured = new Response(response.body, response);
  const pathname = new URL(request.url).pathname;
  const isApi = pathname === '/api/admin' || pathname.startsWith('/api/admin/');
  secured.headers.set('Cache-Control', 'no-store');
  secured.headers.set('Content-Security-Policy', isApi ? ADMIN_API_CSP : ADMIN_PAGE_CSP);
  secured.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  secured.headers.set('Referrer-Policy', 'no-referrer');
  secured.headers.set('X-Content-Type-Options', 'nosniff');
  secured.headers.set('X-Frame-Options', 'DENY');
  secured.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
  return secured;
}

export async function requireAdminAccess(context: AdminAccessContext): Promise<Response> {
  const domain = normalizeAccessDomain(context.env.CF_ACCESS_DOMAIN);
  const aud = context.env.CF_ACCESS_AUD?.trim() ?? '';
  const allowedEmails = parseAllowedAdminEmails(context.env.ADMIN_ALLOWED_EMAILS);

  if (!domain || !aud) {
    if (isLocalRequest(context.request, context.env)) {
      context.data.adminEmail = 'local-admin@example.test';
      return withAdminSecurityHeaders(await context.next(), context.request);
    }

    return withAdminSecurityHeaders(unavailableResponse(context.request), context.request);
  }

  if (allowedEmails.length === 0) {
    return withAdminSecurityHeaders(unavailableResponse(context.request), context.request);
  }

  const accessMiddleware = cloudflareAccessPlugin({ domain, aud });
  const response = await accessMiddleware({
    ...context,
    next: async () => {
      const email = context.data.cloudflareAccess?.JWT.payload.email?.trim().toLowerCase() ?? '';
      if (!email || !allowedEmails.includes(email)) {
        return forbiddenResponse(context.request);
      }

      context.data.adminEmail = email;
      return context.next();
    },
  } as EventContext<AdminAccessEnv, string, PluginData>);

  const finalResponse =
    response.status === 302 && new URL(context.request.url).pathname.startsWith('/api/')
      ? jsonResponse({ error: 'No autorizado.' }, 401)
      : response;

  return withAdminSecurityHeaders(finalResponse, context.request);
}

export function getAdminEmail(data: Partial<AdminAccessData>): string {
  return data.adminEmail?.trim().toLowerCase() ?? '';
}

export function isTrustedAdminMutationRequest(request: Request): boolean {
  return (
    isSameOriginRequest(request) && request.headers.get(ADMIN_MUTATION_HEADER_NAME) === ADMIN_MUTATION_HEADER_VALUE
  );
}
