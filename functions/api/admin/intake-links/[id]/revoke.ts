import { getAdminEmail, isTrustedAdminMutationRequest, type AdminAccessData } from '../../../../_shared/admin-access';
import { jsonResponse } from '../../../../_shared/http';
import { requireIntakeDb, revokeIntakeLink } from '../../../../_shared/intake-db';
import { isValidIntakeLinkId } from '../../../../../src/utils/intake';

interface Env {
  INTAKE_DB?: D1Database;
}

export const onRequestPost: PagesFunction<Env, 'id', AdminAccessData> = async (context) => {
  try {
    const adminEmail = getAdminEmail(context.data);
    if (!adminEmail) {
      return jsonResponse({ error: 'No autorizado.' }, 401);
    }

    if (!isTrustedAdminMutationRequest(context.request)) {
      return jsonResponse({ error: 'No fue posible procesar la solicitud.' }, 403);
    }

    const rawId = context.params.id;
    const id = Array.isArray(rawId) ? rawId[0]?.trim() : rawId?.trim();
    if (!id || !isValidIntakeLinkId(id)) {
      return jsonResponse({ error: 'Solicitud inválida.' }, 400);
    }

    const db = requireIntakeDb(context.env);
    const link = await revokeIntakeLink(db, {
      id,
      revokedAt: new Date().toISOString(),
      revokedByEmail: adminEmail,
    });

    if (!link) {
      return jsonResponse({ error: 'No fue posible revocar este enlace.' }, 409);
    }

    return jsonResponse({ link });
  } catch (error) {
    if (error instanceof Response) return error;
    return jsonResponse({ error: 'Error interno.' }, 500);
  }
};
