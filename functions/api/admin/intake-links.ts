import { getAdminEmail, isTrustedAdminMutationRequest, type AdminAccessData } from '../../_shared/admin-access';
import { jsonResponse, parseJsonBody } from '../../_shared/http';
import { createIntakeLink, listIntakeLinks, requireIntakeDb, requireTokenPepper } from '../../_shared/intake-db';
import {
  addDays,
  generateIntakeToken,
  hashIntakeToken,
  INTAKE_FIELD_LIMITS,
  validateAdminCreateInput,
} from '../../../src/utils/intake';

interface Env {
  INTAKE_DB?: D1Database;
  INTAKE_TOKEN_PEPPER?: string;
}

type AdminContext = EventContext<Env, string, AdminAccessData>;

function requireAdminEmail(context: AdminContext): string {
  const adminEmail = getAdminEmail(context.data);
  if (!adminEmail) {
    throw jsonResponse({ error: 'No autorizado.' }, 401);
  }

  return adminEmail;
}

export const onRequestGet: PagesFunction<Env, string, AdminAccessData> = async (context) => {
  try {
    requireAdminEmail(context);
    const db = requireIntakeDb(context.env);
    const links = await listIntakeLinks(db);

    return jsonResponse({ links });
  } catch (error) {
    if (error instanceof Response) return error;
    return jsonResponse({ error: 'Error interno.' }, 500);
  }
};

export const onRequestPost: PagesFunction<Env, string, AdminAccessData> = async (context) => {
  try {
    const adminEmail = requireAdminEmail(context);
    if (!isTrustedAdminMutationRequest(context.request)) {
      return jsonResponse({ error: 'No fue posible procesar la solicitud.' }, 403);
    }

    const db = requireIntakeDb(context.env);
    const pepper = requireTokenPepper(context.env);
    const rawBody = await parseJsonBody<Partial<Record<'reference_label' | 'expires_in_days', unknown>>>(
      context.request,
      INTAKE_FIELD_LIMITS.payloadMaxBytes,
    );
    const validation = validateAdminCreateInput(rawBody);

    if (!validation.isValid) {
      return jsonResponse({ error: 'Datos inválidos', fieldErrors: validation.fieldErrors }, 400);
    }

    const now = new Date();
    const token = generateIntakeToken();
    const tokenHash = await hashIntakeToken(token, pepper);
    const link = await createIntakeLink(db, {
      id: crypto.randomUUID(),
      tokenHash,
      createdAt: now.toISOString(),
      createdByEmail: adminEmail,
      expiresAt: addDays(now, validation.values.expires_in_days).toISOString(),
      referenceLabel: validation.values.reference_label,
    });
    const intakeUrl = new URL('/inicio-terapia/', context.request.url);
    intakeUrl.hash = `t=${token}`;

    return jsonResponse(
      {
        link,
        intake_url: intakeUrl.toString(),
      },
      201,
    );
  } catch (error) {
    if (error instanceof Response) return error;
    return jsonResponse({ error: 'Error interno.' }, 500);
  }
};
