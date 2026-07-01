/// <reference types="@cloudflare/workers-types" />

import {
  CONTACT_FIELD_LIMITS,
  normalizeSingleLineInput,
  validateContactFormSubmission,
} from '../../src/utils/contact-form';
import type {
  ContactFormErrorResponse,
  ContactFormRequestPayload,
  ContactFormSuccessResponse,
} from '../../src/utils/types';
import { normalizeTurnstileToken, parseJsonBody, verifyTurnstileToken } from '../_shared/http';

interface Env {
  EMAIL_SERVICE?: Fetcher;
  TURNSTILE_SECRET_KEY: string;
}

function jsonResponse(body: ContactFormErrorResponse | ContactFormSuccessResponse, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
    },
  });
}

function isSameOriginRequest(request: Request): boolean {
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

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'No fue posible procesar la solicitud.' }, 403);
    }

    let rawBody: Partial<Record<keyof ContactFormRequestPayload, unknown>>;
    try {
      rawBody = await parseJsonBody<Record<string, unknown>>(request, CONTACT_FIELD_LIMITS.payloadMaxBytes);
    } catch (error) {
      if (error instanceof Response) {
        const payload = (await error.json()) as ContactFormErrorResponse;
        return jsonResponse(payload, error.status);
      }

      return jsonResponse({ error: 'Solicitud inválida.' }, 400);
    }

    const honeypot = normalizeSingleLineInput(String(rawBody['bot-field'] ?? ''));
    if (honeypot) {
      return jsonResponse({ ok: true }, 200);
    }

    const validation = validateContactFormSubmission(rawBody);
    if (!validation.isValid) {
      return jsonResponse(
        {
          error: 'Datos inválidos',
          fieldErrors: validation.fieldErrors,
        },
        400,
      );
    }

    const turnstileToken = normalizeTurnstileToken(rawBody['cf-turnstile-response']);
    if (!turnstileToken) {
      return jsonResponse({ error: 'Completá la verificación de seguridad.' }, 400);
    }

    const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim();
    if (!turnstileSecretKey) {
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

    const { values } = validation;
    const childDetails: string[] = [];

    if (values.nino_nombre) {
      childDetails.push(`Nombre del niño/a: ${values.nino_nombre}`);
    }

    if (values.nino_edad) {
      childDetails.push(`Edad del niño/a: ${values.nino_edad} años`);
    }

    const subject = `Nueva consulta de ${values.tutor_nombre} - ejemplo.com`;
    const text = [
      'Nueva consulta desde el formulario web',
      '',
      `Tutor/a: ${values.tutor_nombre}`,
      `Email: ${values.email}`,
      `Teléfono: ${values.telefono}`,
      ...(childDetails.length > 0 ? ['', ...childDetails] : []),
      '',
      'Motivo de consulta:',
      values.motivo,
      '',
      '---',
      `Variante CTA: ${values.cta_variant || 'no registrada'}`,
    ].join('\n');

    if (!env.EMAIL_SERVICE) {
      return jsonResponse(
        { error: 'El formulario no está disponible temporalmente por una configuración pendiente.' },
        503,
      );
    }

    const emailResponse = await env.EMAIL_SERVICE.fetch('https://email-service/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject,
        text,
        replyTo: values.email,
      }),
    });

    if (!emailResponse.ok) {
      return jsonResponse({ error: 'No fue posible enviar la consulta. Intentá de nuevo en unos minutos.' }, 502);
    }

    return jsonResponse({ ok: true }, 200);
  } catch {
    return jsonResponse({ error: 'Error interno. Intentá de nuevo más tarde.' }, 500);
  }
};
