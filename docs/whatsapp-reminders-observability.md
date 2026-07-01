# Observabilidad de recordatorios WhatsApp

## Objetivo

Diagnosticar discovery, Queue, proveedor y webhooks sin registrar nombres, teléfonos, descripciones de Calendar,
contenido de mensajes ni información clínica.

El Worker usa Workers Logs y trazas compatibles con OpenTelemetry desde `wrangler.jsonc`. Por el volumen bajo se
persiste el 100% de logs y trazas. Revisar muestreo y costos antes de aumentar tráfico.

## Eventos estructurados

Todos los eventos propios incluyen:

- `service: appointment-reminders-whatsapp-reminders`;
- `schema_version`;
- `event`;
- `observed_at`;
- identificadores operativos aleatorios cuando corresponda: `run_id` o `reminder_id`.

Eventos principales:

| Evento                              | Significado                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| `reminder.discovery.started`        | Comenzó la lectura diaria de Calendar.                                            |
| `reminder.discovery.completed`      | Finalizó y expone cantidades escaneadas, encoladas y omitidas.                    |
| `reminder.discovery.failed`         | Falló el discovery y la ejecución D1 quedó en `failed`.                           |
| `reminder.send.started`             | Queue reclamó un recordatorio y comenzó el envío.                                 |
| `reminder.send.accepted`            | El proveedor aceptó el mensaje.                                                   |
| `reminder.send.failed`              | El proveedor rechazó el envío; `failure_code` conserva sólo el código sanitizado. |
| `reminder.send.blocked`             | Una barrera de integridad impidió enviar.                                         |
| `reminder.queue.quarantined`        | La DLQ aisló un mensaje y activó safety hold.                                     |
| `reminder.webhook.delivery_updated` | Un webhook válido actualizó o no pudo correlacionar una entrega.                  |
| `reminder.webhook.rejected`         | Webhook rechazado por tamaño, firma o formato.                                    |

## Consulta en Cloudflare

1. Abrir **Workers & Pages**.
2. Entrar en `appointment-reminders-whatsapp-reminders`.
3. Abrir **Observability** y luego **Logs** o **Traces**.
4. Filtrar por `event`, `run_id`, `reminder_id`, `failure_code`, `provider` o `status`.

Investigación mínima de un envío fallido:

1. Buscar `event = reminder.send.failed`.
2. Copiar `reminder_id` y revisar su secuencia `send.started`, `send.failed` y webhooks.
3. Confirmar en D1 el estado de `reminder_messages` y `reminder_safety_holds`.
4. Corregir proveedor o plantilla antes de eliminar el safety hold.

## Privacidad

`OperationalLogFields` es una allowlist TypeScript. No agregar campos de texto libre. Están prohibidos:

- nombre o teléfono;
- resumen o descripción del evento;
- contenido del mensaje o respuesta;
- payloads completos de Queue o webhooks;
- errores crudos del proveedor, porque pueden contener datos personales.

Los errores persistidos y observados deben continuar usando las clasificaciones sanitizadas existentes.

## Datadog

No se incorpora Datadog en esta etapa:

- Cloudflare ya cubre logs, trazas, errores y búsqueda para este volumen;
- la integración clásica de logs Cloudflare -> Datadog mediante Logpush exige Cloudflare Enterprise;
- Cloudflare exporta logs por OTLP a Datadog, pero su documentación todavía marca las trazas OTLP de Datadog como
  pendientes de disponibilidad.

La instrumentación usa conceptos OpenTelemetry y campos estructurados, por lo que puede exportarse posteriormente a
Grafana Cloud, Honeycomb, Axiom, Sentry o Datadog sin cambiar la lógica de negocio.

Referencias:

- Cloudflare Workers Logs: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Cloudflare Workers Traces: https://developers.cloudflare.com/workers/observability/traces/
- Exportación OpenTelemetry: https://developers.cloudflare.com/workers/observability/exporting-opentelemetry-data/
- Integración Cloudflare de Datadog: https://docs.datadoghq.com/integrations/cloudflare/
