# Runbook del tablero privado de turnos

## Estado

El tablero, la API Pages y el RPC de solo lectura están implementados y validados localmente. Todavía no se
aplicaron las migraciones `0003_reply_correlation.sql`, `0004_operational_maintenance_indexes.sql` y
`0005_operational_incidents.sql`, `0006_phone_hash_pepper_identity.sql` y
`0007_canonical_reply_privacy_guard.sql`, `0008_single_reminder_per_occurrence.sql` y
`0009_queue_payload_integrity.sql`, ni se configuró el Service Binding en producción.

No desplegar la versión nueva del Worker antes de aplicar esas migraciones siguiendo
`docs/whatsapp-reminders-runbook.md`.

## Arquitectura

```text
navegador
  -> GET /api/admin/appointments
  -> Cloudflare Access + whitelist backend
  -> Pages Function
  -> Service Binding RPC REMINDERS_OPERATIONS
  -> entrypoint nombrado RemindersOperations
  -> Google Calendar + REMINDERS_DB
```

- `/admin/turnos/` y `/api/admin/*` permanecen protegidos por Cloudflare Access.
- `functions/_middleware.ts` intercepta tanto HTML estático como APIs administrativas, valida el email permitido y
  deja pasar las rutas públicas. `public/_routes.json` limita las invocaciones Pages Functions a las rutas que
  realmente las necesitan.
- `RemindersOperations` no implementa `fetch` y no agrega una ruta HTTP a `workers.dev`.
- Google Calendar sigue siendo la fuente de verdad del turno.
- `REMINDERS_DB` aporta únicamente estado de entrega y respuestas operativas correlacionadas.

## Contrato de privacidad

La respuesta del RPC contiene solamente:

- versión fija del contrato RPC (`contract_version: 1`);
- nombre operativo tomado de `WA_NAME`;
- fecha y hora;
- estado de entrega;
- estado de respuesta correlacionada;
- estado de integridad y señal de atención.
- dos señales globales: automatización habilitada y safety hold activo.

No devuelve teléfono, descripción completa, resumen de Calendar, texto libre, diagnóstico, motivo de consulta ni
contenido clínico.

`WA_NAME` se acepta solamente como nombre operativo corto y estructurado. Si está duplicado, excede los límites o
parece una etiqueta/frase por su estructura, el RPC no lo expone y el tablero muestra una causa cerrada y accionable:
`invalid_operational_name`, `invalid_whatsapp_phone`, `duplicate_whatsapp_data` o `missing_whatsapp_data`. Esta
barrera no reemplaza la regla operativa de no cargar información clínica en Calendar.

Antes de activar recordatorios, revisar el rango completo que alcanzará el próximo descubrimiento y dejar en cero los
turnos con esas causas. El horario permite identificar el evento afectado sin devolver su descripción, teléfono ni
contenido libre.

Pages valida y reconstruye en runtime cada respuesta RPC mediante una allowlist estricta antes de serializarla.
Los campos inesperados se descartan y una respuesta malformada, con estados desconocidos o más de 500 turnos
se rechaza con un `502` genérico. El rango devuelto también debe coincidir exactamente con el solicitado.

El tablero muestra una alerta global cuando la automatización está pausada o existe un safety hold, pero nunca
expone la razón interna del incidente.

Una respuesta sin `reminder_id` correlacionado nunca modifica el estado visible del turno. Un cambio de teléfono
entre Calendar y el recordatorio se muestra como `recipient_changed`, descarta entrega/respuestas históricas y
requiere revisión.

## Configuración del Service Binding

Pages debe recibir un Service Binding con estos valores:

```text
binding: REMINDERS_OPERATIONS
service: appointment-reminders-whatsapp-reminders
entrypoint: RemindersOperations
```

La configuración equivalente en Wrangler es:

```json
{
  "services": [
    {
      "binding": "REMINDERS_OPERATIONS",
      "service": "appointment-reminders-whatsapp-reminders",
      "entrypoint": "RemindersOperations"
    }
  ]
}
```

El binding se configura en el proyecto Pages, no en `workers/whatsapp-reminders/wrangler.jsonc`. Si se usa el
dashboard, agregarlo en **Workers & Pages > proyecto Pages > Settings > Bindings** y redeplegar Pages.

## Orden de despliegue

1. Ejecutar `pnpm release:check` sobre el árbol exacto que se publicará.
2. Mantener `REMINDER_AUTOMATION_ENABLED=false` y `REMINDER_RETENTION_ENABLED=false`.
3. Ejecutar íntegramente el único procedimiento autorizado de backup, prechecks y migraciones remotas:
   `docs/whatsapp-reminders-runbook.md`. No aplicar migraciones directamente desde este runbook.
4. Ejecutar los postchecks de `docs/whatsapp-reminders-integrity.md`.
5. Desplegar `appointment-reminders-whatsapp-reminders`.
6. Inicializar la identidad mediante el bootstrap temporal documentado en `docs/whatsapp-reminders-runbook.md`,
   eliminar esa compuerta y confirmar que `/health` sigue respondiendo `phone_hash_identity_ok: true`.
7. Configurar `REMINDERS_OPERATIONS` hacia el entrypoint nombrado y verificar explícitamente en Cloudflare que el
   destino sea `appointment-reminders-whatsapp-reminders`, entrypoint `RemindersOperations`, en producción.
8. Desplegar Pages.
9. Ingresar por Cloudflare Access y ejecutar un smoke test autenticado de `GET /api/admin/appointments`; debe
   responder `200`, `contract_version: 1` y el rango solicitado desde el Worker productivo esperado antes de
   considerar disponible el tablero.
10. Probar `/admin/turnos/`.
11. Validar un rango corto con casos confirmado, ausencia, sin respuesta y sin recordatorio.
12. Confirmar que la respuesta de `/api/admin/appointments` no contiene teléfonos ni descripciones.
13. Confirmar que `/admin/turnos/` usa `no-store`, `no-referrer`, anti-framing y CSP privada.
14. Confirmar que `/admin/turnos/` no aparece en `sitemap-0.xml` ni carga GA/GTM.

La activación de recordatorios puede permanecer deshabilitada durante toda la validación del tablero.

## API administrativa

```text
GET /api/admin/appointments
GET /api/admin/appointments?from=2026-06-08&to=2026-06-16
```

- `from` es inclusivo y `to` exclusivo.
- Sin parámetros se consultan ocho días desde la fecha actual de Argentina.
- El rango máximo es 31 días.
- Rango inválido: `400`.
- Binding ausente: `503`.
- Fallo de Calendar, D1, RPC o timeout de 10 segundos: `502` genérico, sin detalles internos.
- Toda respuesta usa `Cache-Control: no-store`.

## Rollback

- Revertir Pages o retirar el binding oculta el tablero sin afectar cron, Queue, webhooks ni envíos.
- Mientras Pages permanezca desplegado, el Worker debe conservar el entrypoint nombrado `RemindersOperations`; si
  se necesita retirarlo, ocultar primero el tablero o retirar el binding.
- No revertir el Worker a una versión anterior a `0009_queue_payload_integrity.sql`: D1 rechazará tanto intentos
  de persistir respuestas no canónicas como filas `queued` sin huella de payload. El rollback de proveedor
  soportado usa Meta sobre la misma baseline endurecida.
- No retirar `/webhooks/meta` mientras Meta siga siendo el rollback operativo documentado.

## Verificación local

```powershell
pnpm check
pnpm test:unit
pnpm test:integration
pnpm test:e2e
pnpm build
npx wrangler deploy --dry-run --config workers/whatsapp-reminders/wrangler.jsonc
```

Referencias oficiales:

- https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
- https://developers.cloudflare.com/pages/functions/bindings/
- https://developers.cloudflare.com/workers/wrangler/configuration/
