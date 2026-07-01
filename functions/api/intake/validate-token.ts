import { jsonResponse, isSameOriginRequest, parseJsonBody } from '../../_shared/http';
import {
  findIntakeLinkByHash,
  getTokenFailureMessage,
  requireIntakeDb,
  requireTokenPepper,
} from '../../_shared/intake-db';
import { hashIntakeToken, INTAKE_FIELD_LIMITS, isValidIntakeToken } from '../../../src/utils/intake';

interface Env {
  INTAKE_DB?: D1Database;
  INTAKE_TOKEN_PEPPER?: string;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'No fue posible procesar la solicitud.' }, 403);
    }

    const rawBody = await parseJsonBody<{ token?: unknown }>(request, INTAKE_FIELD_LIMITS.payloadMaxBytes);
    const token = typeof rawBody.token === 'string' ? rawBody.token.trim() : '';

    if (!isValidIntakeToken(token)) {
      return jsonResponse({ error: 'El enlace de admisión no es válido o ya no está disponible.' }, 404);
    }

    const db = requireIntakeDb(env);
    const pepper = requireTokenPepper(env);
    const tokenHash = await hashIntakeToken(token, pepper);
    const row = await findIntakeLinkByHash(db, tokenHash);
    const now = new Date();

    if (row && row.status === 'pending' && new Date(row.expires_at) > now) {
      return jsonResponse({
        ok: true,
        expires_at: row.expires_at,
      });
    }

    if (row && row.status === 'locked' && row.locked_until && new Date(row.locked_until) <= now) {
      return jsonResponse({
        ok: true,
        expires_at: row.expires_at,
      });
    }

    const failure = getTokenFailureMessage(row, now);
    return jsonResponse({ error: failure.error }, failure.status);
  } catch (error) {
    if (error instanceof Response) return error;
    return jsonResponse({ error: 'Error interno.' }, 500);
  }
};
