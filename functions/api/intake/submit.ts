import { normalizeSingleLineInput } from '../../../src/utils/contact-form';
import {
  addMinutes,
  buildIntakeEmailText,
  hashIntakeToken,
  INTAKE_FIELD_LIMITS,
  validateIntakeFormSubmission,
} from '../../../src/utils/intake';
import {
  jsonResponse,
  isSameOriginRequest,
  normalizeTurnstileToken,
  parseJsonBody,
  verifyTurnstileToken,
} from '../../_shared/http';
import {
  claimIntakeLinkDelivery,
  findIntakeLinkByHash,
  getTokenFailureMessage,
  lockIntakeLink,
  markIntakeLinkSubmitted,
  releaseIntakeLinkLock,
  requireIntakeDb,
  requireTokenPepper,
} from '../../_shared/intake-db';

interface Env {
  EMAIL_SERVICE?: Fetcher;
  INTAKE_DB?: D1Database;
  INTAKE_TOKEN_PEPPER?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let deliveryClaimed = false;
  let lockedLinkId = '';

  try {
    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'No fue posible procesar la solicitud.' }, 403);
    }

    const rawBody = await parseJsonBody<Record<string, unknown>>(request, INTAKE_FIELD_LIMITS.payloadMaxBytes);
    const honeypot = normalizeSingleLineInput(String(rawBody['bot-field'] ?? ''));
    if (honeypot) {
      return jsonResponse({ ok: true });
    }

    const validation = validateIntakeFormSubmission(rawBody);
    if (!validation.isValid) {
      return jsonResponse({ error: 'Datos inválidos', fieldErrors: validation.fieldErrors }, 400);
    }

    const turnstileToken = normalizeTurnstileToken(rawBody['cf-turnstile-response']);
    if (!turnstileToken) {
      return jsonResponse({ error: 'Completá la verificación de seguridad.' }, 400);
    }

    const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
    if (!turnstileSecretKey) {
      return jsonResponse(
        { error: 'El formulario no está disponible temporalmente por una configuración pendiente.' },
        503,
      );
    }

    if (!env.EMAIL_SERVICE) {
      return jsonResponse(
        { error: 'El formulario no está disponible temporalmente por una configuración pendiente.' },
        503,
      );
    }

    const turnstileOk = await verifyTurnstileToken(
      turnstileSecretKey,
      turnstileToken,
      request.headers.get('CF-Connecting-IP') ?? '',
    );
    if (!turnstileOk) {
      return jsonResponse({ error: 'La verificación de seguridad falló. Recargá la página e intentá de nuevo.' }, 403);
    }

    const db = requireIntakeDb(env);
    const pepper = requireTokenPepper(env);
    const tokenHash = await hashIntakeToken(validation.values.token, pepper);
    const now = new Date();
    const lockedLink = await lockIntakeLink(db, {
      tokenHash,
      now: now.toISOString(),
      lockedUntil: addMinutes(now, INTAKE_FIELD_LIMITS.lockMinutes).toISOString(),
    });

    if (!lockedLink) {
      const currentLink = await findIntakeLinkByHash(db, tokenHash);
      const failure = getTokenFailureMessage(currentLink, now);
      return jsonResponse({ error: failure.error }, failure.status);
    }

    lockedLinkId = lockedLink.id;
    deliveryClaimed = await claimIntakeLinkDelivery(db, {
      id: lockedLink.id,
      now: new Date().toISOString(),
    });
    if (!deliveryClaimed) {
      await releaseIntakeLinkLock(db, { id: lockedLink.id });
      lockedLinkId = '';
      return jsonResponse({ error: 'Este enlace no está disponible temporalmente.' }, 409);
    }

    const emailResponse = await env.EMAIL_SERVICE.fetch('https://email-service/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject: `Datos de inicio de terapia - ${validation.values.adulto_nombre}`,
        text: buildIntakeEmailText(validation.values, lockedLink.reference_label),
        replyTo: validation.values.adulto_email,
      }),
    });

    if (!emailResponse.ok) {
      return jsonResponse(
        { error: 'No se pudo confirmar el envío. Contactá al consultorio antes de volver a intentar.' },
        502,
      );
    }

    const submitted = await markIntakeLinkSubmitted(db, {
      id: lockedLink.id,
      submittedAt: new Date().toISOString(),
    });
    if (!submitted) {
      throw new Error('Intake delivery confirmation was not persisted.');
    }

    deliveryClaimed = false;
    lockedLinkId = '';

    return jsonResponse({ ok: true });
  } catch (error) {
    if (lockedLinkId && !deliveryClaimed) {
      try {
        if (env.INTAKE_DB) {
          await releaseIntakeLinkLock(env.INTAKE_DB, { id: lockedLinkId });
        }
      } catch {
        // No se registran datos personales ni tokens en errores.
      }
    }

    if (error instanceof Response) return error;
    return jsonResponse({ error: 'Error interno. Intentá de nuevo más tarde.' }, 500);
  }
};
