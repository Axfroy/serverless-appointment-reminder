# Recordatorios WhatsApp

Los contratos de integridad, estados, recuperación y retención se documentan en
`docs/whatsapp-reminders-integrity.md`.

## Objetivo

Enviar recordatorios administrativos desde el número profesional conectado mediante YCloud Coexistence, usando Google Calendar como agenda y evitando guardar conversaciones normales o datos sensibles en D1.

El endpoint Meta se mantiene temporalmente como rollback durante la validación de YCloud.

## Formato del evento

Usar el calendario dedicado y cargar en la descripción del evento:

```txt
WA_PHONE: +54 9 11 2233-4455
WA_NAME: Nombre
```

`WA_NAME` debe contener únicamente el nombre operativo o preferido que se usará en el saludo: entre 2 y 60
caracteres, hasta cuatro palabras, sin números, etiquetas ni frases. Los campos duplicados, valores largos o nombres
que no cumplan esa estructura se rechazan completos, no se truncan, y el turno queda para revisión sin encolar un
recordatorio.

Esta validación estructural reduce errores de carga, pero no puede determinar el significado del texto. Si el teléfono
está en el evento, el sistema asume que el consentimiento operativo ya fue obtenido. No cargar diagnósticos, motivos
de consulta, DNI, historia clínica ni datos sensibles.

## Plantilla en YCloud

En YCloud, entrar en **Manage templates** y crear `recordatorio_turno_v1`:

- Categoría: `Utility (Custom)`.
- Idioma: Spanish (ARG) / `es_AR`.
- Encabezado y pie: ninguno.
- Botones de respuesta rápida: `Confirmo` y `No puedo asistir`.
- Validez: 6 horas, si está disponible.

```txt
Hola {{1}}, espero que estés bien.
Te recuerdo tu sesión de mañana {{2}} a las {{3}}.
Por favor confirmá tu asistencia. Si no podés asistir, avisame por acá.
```

Esperar el estado `APPROVED` antes de enviar pruebas desde el número real.

La operación de logs, trazas y búsqueda de incidentes se documenta en
`docs/whatsapp-reminders-observability.md`.

## Infraestructura

Worker: `workers/whatsapp-reminders`

Recursos Cloudflare:

- D1: `appointment-reminders-whatsapp-reminders-production`
- Queue: `appointment-reminders-whatsapp-reminders`
- DLQ con consumer exclusivo de cuarentena: `appointment-reminders-whatsapp-reminders-dlq`
- Cron: `0 13 * * *`, equivalente a 10:00 en Argentina
- Cron de mantenimiento: `*/15 * * * *`
- Cron de retención: `30 12 * * *`, equivalente a 09:30 en Argentina
- Webhook YCloud: `/webhooks/ycloud`
- Webhook Meta temporal: `/webhooks/meta`

La migración a YCloud no requirió una migración D1 específica. Las columnas históricas llamadas `meta_message_id`
y `source_meta_message_id` almacenan identificadores del proveedor activo por compatibilidad.

La correlación confiable de respuestas sí agrega la migración `0003_reply_correlation.sql`. El código que persiste
respuestas correlacionadas depende de esas columnas, por lo que la migración debe aplicarse antes de desplegar esa
versión del Worker.

La migración aditiva `0004_operational_maintenance_indexes.sql` agrega índices para detección de `sending`
estancados y retención. Aplicarla antes de habilitar el cron de mantenimiento.

La migración aditiva `0005_operational_incidents.sql` agrega incidentes mínimos sin PII para `sending` estancados y
cuarentenas de Queue. Aplicarla antes de desplegar el código que ejecuta mantenimiento o consume la DLQ.

La migración aditiva `0006_phone_hash_pepper_identity.sql` guarda una huella HMAC no reversible del pepper vigente.
Aplicarla antes de desplegar el guard. La identidad ausente falla cerrado y sólo `/health` puede inicializarla
cuando recibe la cabecera `X-Appointment-Reminders-Phone-Hash-Bootstrap` correspondiente al secret temporal
`PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN`.

La migración `0007_canonical_reply_privacy_guard.sql` normaliza respuestas operativas históricas, elimina filas
`other` heredadas y agrega triggers que rechazan en D1 cualquier texto no canónico. Aplicarla antes de desplegar:
es el límite de privacidad que permanece activo incluso ante una reversión accidental de código.

La migración `0008_single_reminder_per_occurrence.sql` agrega el índice único que impide más de un recordatorio para
el mismo evento y horario aunque cambien teléfono o plantilla. Falla cerrada si existen duplicados históricos:
reconciliarlos manualmente con backup vigente antes de volver a aplicar migraciones.

La migración `0009_queue_payload_integrity.sql` agrega una huella HMAC del payload completo encolado, marca
`skipped` cualquier fila histórica todavía `queued` que no pueda verificarse y agrega triggers que exigen una huella
válida e inmutable. Aplicarla con automatización apagada antes de desplegar el consumer nuevo.

## Configuración

`WHATSAPP_PROVIDER` está configurado como `ycloud` en `workers/whatsapp-reminders/wrangler.jsonc`.

`REMINDER_AUTOMATION_ENABLED` funciona como interruptor general:

- `false`: el cron no lee ni encola eventos. Cualquier mensaje antiguo recibido por Queue se marca como `skipped` sin enviarse.
- `true`: habilita el descubrimiento y envío automático.
- Si falta o contiene otro valor, se interpreta como `false`.

`REMINDER_RETENTION_ENABLED` es un interruptor separado para la limpieza destructiva de 180 días. Mantenerlo en
`false` durante migraciones y validaciones; habilitarlo sólo después de verificar backup, postchecks y el cron
independiente. Si falta o contiene otro valor, se interpreta como `false`.

`REMINDER_ONLY_PHONE` es una barrera adicional para pruebas controladas. Cuando está cargado, el cron y la Queue solamente permiten ese número y marcan cualquier otro destinatario como `skipped`. Cargarlo como secret, porque es un dato personal:

```powershell
npx wrangler secret put REMINDER_ONLY_PHONE --config workers/whatsapp-reminders/wrangler.jsonc
```

Secrets requeridos para YCloud:

```powershell
npx wrangler secret put YCLOUD_API_KEY --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler secret put YCLOUD_SENDER_PHONE --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler secret put YCLOUD_WEBHOOK_SECRET --config workers/whatsapp-reminders/wrangler.jsonc
```

Obtener `YCLOUD_SENDER_PHONE` desde la configuración operativa aprobada de YCloud. No publicar el número real, la
API key ni el signing secret en Git, archivos `.env`, capturas o conversaciones.

Variables y secrets comunes:

- `GOOGLE_CALENDAR_ID`
- `GOOGLE_SERVICE_ACCOUNT_EMAIL`
- `GOOGLE_PRIVATE_KEY`
- `PHONE_HASH_PEPPER`, identidad operativa inmutable; no rotar sin una migración dual-pepper explícita
- `PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN`, token aleatorio temporal de un solo uso para inicializar la huella después
  de `0006`; eliminarlo inmediatamente después
- `REMINDER_AUTOMATION_ENABLED`, mantener `false` durante el despliegue controlado
- `REMINDER_RETENTION_ENABLED`, mantener `false` hasta validar la limpieza controlada
- `REMINDER_ONLY_PHONE`, usar durante la prueba con número propio
- `WHATSAPP_TEMPLATE_NAME`, usar `recordatorio_turno_v1`
- `WHATSAPP_TEMPLATE_LANG`, default `es_AR`
- `SEND_DELAY_MS`, default `30000`, mínimo efectivo `15000`
- `SEND_JITTER_MS`, default `5000`
- `MAX_MESSAGES_PER_RUN`, default `30`, máximo efectivo `30`

Secrets Meta temporales para rollback:

- `META_APP_SECRET`
- `WHATSAPP_ACCESS_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`
- `WHATSAPP_VERIFY_TOKEN`
- `WHATSAPP_GRAPH_VERSION`

## Webhook YCloud

Después de desplegar el Worker, crear un endpoint en YCloud:

```txt
https://appointment-reminders-whatsapp-reminders.example.workers.dev/webhooks/ycloud
```

Seleccionar exclusivamente:

- `whatsapp.inbound_message.received`
- `whatsapp.message.updated`

No seleccionar historial, ecos de mensajes, conversaciones ni eventos de cuenta.

Copiar el signing secret generado por YCloud, cargarlo como `YCLOUD_WEBHOOK_SECRET` y volver a desplegar. El Worker valida `YCloud-Signature` con HMAC-SHA256 y rechaza solicitudes con más de cinco minutos de antigüedad.

La documentación de YCloud confirma reintentos automáticos, pero no especifica si cada reintento renueva el
timestamp firmado. Antes de activar recordatorios, validar ese comportamiento con un reintento controlado o con
soporte de YCloud. Si conserva una firma con más de cinco minutos, mantener la automatización apagada y revisar la
política de tolerancia antes del despliegue.

## Superficie pública

`workers_dev: true` es intencional mientras YCloud y Meta entreguen webhooks a `workers.dev`. La superficie HTTP
pública se limita a `/health`, `/webhooks/ycloud` y `/webhooks/meta`; el RPC administrativo no tiene ruta HTTP.
Las firmas protegen integridad, pero no sustituyen controles de abuso. Antes de activar automatización, configurar
alertas de volumen/error y rate limiting calibrado donde la cuenta Cloudflare lo permita. Si los webhooks migran a
un dominio controlado, desactivar `workers.dev` y actualizar el preflight.

## Privacidad de respuestas

El Worker procesa y guarda únicamente estas acciones:

- `Confirmo` se guarda como `CONFIRMO`.
- `No puedo asistir` se guarda como `NO_PUEDO_ASISTIR`.
- `BAJA`, `STOP`, `CANCELAR` y `SALIR` se guardan como `BAJA` y generan opt-out.

Cualquier otro mensaje entrante se descarta sin almacenarlo ni escribir su contenido en logs.

## Seguridad operativa

- El cron solo encola mensajes; la Queue los entrega con delay y el consumer procesa de a un mensaje.
- El consumer usa `max_batch_size: 1`, `max_concurrency: 1` y `max_retries: 0`.
- Las excepciones no resueltas pasan a `appointment-reminders-whatsapp-reminders-dlq`; su consumer sólo crea cuarentena y safety
  hold, reintenta esa persistencia cada cinco minutos y nunca invoca el flujo de envío.
- Si la cuarentena agota sus reintentos, Cloudflare descarta el payload después del fallo final para no conservar
  indefinidamente nombre y teléfono. Alertar sobre fallos del consumer DLQ y revisar D1/proveedor de inmediato.
- Cada quince minutos se detectan mensajes `sending` con treinta minutos o más, se registra un incidente mínimo y se
  activa un safety hold.
- Antes del claim, el consumer exige que ocurrencia, plantilla, idioma, hash HMAC del teléfono y huella HMAC
  versionada del payload completo de Queue coincidan con D1. Una discrepancia marca `queue_payload_mismatch`, activa
  un safety hold atómicamente y no persiste el payload, nombre, etiquetas ni teléfono.
- Los consumers validan la estructura runtime de Queue antes de enviar o poner en cuarentena; un payload inválido
  activa un safety hold genérico y su contenido nunca se persiste.
- Un payload válido cuyo `reminder_id` no existe en D1 activa un safety hold genérico sin persistir el identificador
  ni el contenido; una entrega duplicada de una fila terminal continúa siendo idempotente.
- El claim que decide enviar vuelve a comprobar safety hold y opt-out atómicamente.
- `/health`, discovery, consumer de Queue, respuestas entrantes y tablero verifican la huella persistida de
  `PHONE_HASH_PEPPER` y fallan cerrado ante una rotación accidental.
- Los webhooks de entrega requieren sólo firma, D1 y los datos específicos del evento; no dependen de Calendar,
  plantilla ni credenciales de envío para persistir un estado firmado.
- Mantenimiento, retención y descubrimiento usan cron independientes; una falla de limpieza no bloquea discovery.
- La retención transaccional de 180 días sólo corre con `REMINDER_RETENTION_ENABLED=true`.
- YCloud recibe `externalId = reminder_id`, `filterUnsubscribed = true` y `filterBlocked = true`.
- La protección de duplicados existente evita reenviar el mismo evento.
- D1 permite como máximo un recordatorio por `calendar_event_id + event_start_at`; un cambio de teléfono o plantilla
  posterior al descubrimiento se omite y aparece como cambio de destinatario en el tablero.
- Errores de autenticación, rate limit, template, remitente, calidad o servidor crean un safety hold.
- Para reactivar después de revisar el problema, resolver primero todas las filas afectadas y recién entonces borrar
  manualmente la fila de `reminder_safety_holds`.

## Despliegue y prueba

Los cambios normales de código se publican desde `main` mediante `.github/workflows/deploy-workers.yml`. El pipeline
ejecuta el release gate completo, bloquea el despliegue si D1 tiene migraciones pendientes, conserva los valores
productivos de automatización y retención y revierte a la versión anterior si `/health` no recupera exactamente el
estado previo. No aplicar migraciones desde ese workflow.

El procedimiento siguiente queda reservado para una migración controlada, una recuperación o un cambio deliberado
de compuertas. La operación automática completa se documenta en `docs/worker-deployment-pipeline.md`.

### Despliegue controlado

Antes de desplegar una versión que incluya `0003_reply_correlation.sql`, `0004_operational_maintenance_indexes.sql`,
`0005_operational_incidents.sql`, `0006_phone_hash_pepper_identity.sql` y
`0007_canonical_reply_privacy_guard.sql`, `0008_single_reminder_per_occurrence.sql` y
`0009_queue_payload_integrity.sql`:

1. Ejecutar `pnpm release:check` sobre el árbol exacto que se publicará.
2. Confirmar en la versión actualmente desplegada que `REMINDER_AUTOMATION_ENABLED=false` y
   `REMINDER_RETENTION_ENABLED=false`. Si todavía están habilitados, pausarlos usando la revisión productiva
   conocida y volver a verificar `/health`. No desplegar este árbol nuevo antes de aplicar `0003` a `0009`.
3. Registrar un bookmark de Time Travel y exportar una copia SQL siguiendo
   `docs/whatsapp-reminders-integrity.md`.
4. Consultar las migraciones pendientes:

```powershell
npx wrangler d1 migrations list appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc
```

5. Confirmar que no existen ocurrencias duplicadas. Si devuelve filas, no aplicar `0008`: mantener la automatización
   apagada y reconciliar cada caso con D1 y el proveedor bajo backup vigente.

```powershell
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT calendar_event_id, event_start_at, COUNT(*) AS total FROM reminder_messages GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1"
```

6. Aplicar las migraciones antes del código:

```powershell
npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc
```

7. Confirmar que existen la Queue primaria y la DLQ. Configurar alertas para backlog y fallos del consumer DLQ;
   la DLQ no debe encadenarse a otra Queue que retenga el payload con PII.

8. Verificar columnas, índices e integridad. Estos resultados son bloqueantes: no desplegar si alguna consulta
   falla, si las consultas de duplicados, `queued_without_payload_hash`, `invalid_replies` o
   `PRAGMA foreign_key_check` devuelven filas/valores distintos de cero, si no aparecen los triggers `insert` y
   `update` esperados, o si faltan columnas e índices requeridos por `0003` a `0009`.

```powershell
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA table_info(reminder_replies)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_replies)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_messages)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT calendar_event_id, event_start_at, COUNT(*) AS total FROM reminder_messages GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA table_info(reminder_incidents)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_incidents)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA table_info(reminder_integrity_settings)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT COUNT(*) AS queued_without_payload_hash FROM reminder_messages WHERE status = 'queued' AND queue_payload_hash IS NULL"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'reminder_messages_queue_payload_hash_%'"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'reminder_replies_canonical_%'"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT COUNT(*) AS invalid_replies FROM reminder_replies WHERE NOT ((kind = 'confirmation' AND reply_text = 'CONFIRMO') OR (kind = 'absence' AND reply_text = 'NO_PUEDO_ASISTIR') OR (kind = 'opt_out' AND reply_text = 'BAJA'))"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA foreign_key_check"
```

Recién después puede desplegarse el Worker:

```powershell
$bootstrapBytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bootstrapBytes)
$bootstrapToken = [Convert]::ToBase64String($bootstrapBytes)
$bootstrapToken | npx wrangler secret put PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc
```

Invocar `/health` inmediatamente después con el token temporal. Debe responder `200` con
`phone_hash_identity_ok: true`; un `503` bloquea el despliegue y exige revisar migración y pepper antes de continuar.
Una consulta normal a `/health`, un webhook, un cron o un RPC nunca pueden inicializar la identidad.

Verificar:

```powershell
Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health -Headers @{ 'X-Appointment-Reminders-Phone-Hash-Bootstrap' = $bootstrapToken }
npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
Remove-Variable bootstrapToken, bootstrapBytes
Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
```

La respuesta debe indicar:

```json
{
  "automation_enabled": false,
  "ok": true,
  "phone_hash_identity_ok": true,
  "provider": "ycloud",
  "retention_enabled": false,
  "restricted_to_test_phone": false
}
```

Durante esta etapa el webhook puede recibir estados, pero el Worker no descubre ni envía recordatorios.
Probar una respuesta correlacionada por YCloud y una por Meta antes de considerar disponible el rollback.
La segunda consulta de `/health`, realizada después de eliminar el secret de bootstrap, debe continuar respondiendo
`phone_hash_identity_ok: true`.

### Activación

1. Confirmar que la plantilla YCloud está `APPROVED`.
2. Crear la API key de YCloud y cargar los tres secrets.
3. Configurar el webhook YCloud con solo los dos eventos indicados.
4. Cargar `REMINDER_ONLY_PHONE` con el número propio.
5. Con automatización todavía apagada, confirmar en `/health` que `restricted_to_test_phone=true` y
   `phone_hash_identity_ok=true`. Si la restricción no aparece, no activar.
6. Abrir `/admin/turnos/`, revisar todo el rango del próximo descubrimiento y dejar en cero los turnos con
   `invalid_operational_name`, `invalid_whatsapp_phone`, `duplicate_whatsapp_data` o `missing_whatsapp_data`.
7. Cambiar `REMINDER_AUTOMATION_ENABLED` a `true`, mantener `REMINDER_RETENTION_ENABLED=false`, ejecutar
   `pnpm release:activation` sobre el árbol exacto y desplegar para la prueba restringida.
8. Confirmar en `/health` que `automation_enabled`, `restricted_to_test_phone` y `phone_hash_identity_ok` sean `true`.
9. Probar con un evento de calendario del número permitido.
10. Confirmar en D1 que el mensaje avanza por `sending`, `sent`, `delivered` y `read`.
11. Probar `Confirmo`, `No puedo asistir` y un texto libre. El texto libre no debe aparecer en D1.
12. Confirmar que el cron no duplica el recordatorio probado.
13. Confirmar que mantenimiento y retención no ejecutan discovery, y que un `sending` de prueba activa hold e
    incidente sin cambiar su estado.
14. Confirmar que la DLQ sólo crea cuarentena, que no puede reenviar, que no encadena otra dead-letter Queue y que
    sus fallos finales generan una alerta operativa.
15. Probar la retención con backup vigente; recién entonces cambiar `REMINDER_RETENTION_ENABLED` a `true`, ejecutar
    `pnpm release:retention-activation` y desplegar para la prueba restringida.
16. Después de la prueba, volver ambas compuertas a `false`, ejecutar `pnpm release:check`, desplegar y eliminar
    `REMINDER_ONLY_PHONE`.
17. Después de revisar los resultados, activar producción con uno de estos perfiles y ejecutar su gate antes de
    desplegar:
    - `pnpm release:activation` para automatización habilitada y retención deshabilitada.
    - `pnpm release:retention-activation` para automatización y retención habilitadas.

## Rollback y limpieza

El rollback de proveedor nunca debe comenzar con automatización activa. Para volver temporalmente al envío directo
por Meta:

1. Cambiar `REMINDER_AUTOMATION_ENABLED=false`, `REMINDER_RETENTION_ENABLED=false` y `WHATSAPP_PROVIDER=meta`.
2. Verificar que los secrets Meta, el webhook firmado y la correlación de respuestas continúen disponibles.
3. Ejecutar `pnpm release:check`, desplegar la baseline endurecida y confirmar `/health` con automatización apagada.
4. Reconciliar `reminder_messages` con D1 y el panel del proveedor antes de considerar cualquier nuevo envío.
5. Cargar `REMINDER_ONLY_PHONE` y confirmar en `/health` que `restricted_to_test_phone=true` con automatización
   todavía apagada.
6. Cambiar sólo `REMINDER_AUTOMATION_ENABLED=true`, ejecutar `pnpm release:activation` y desplegar una prueba
   restringida.
7. Confirmar envío, entrega, respuesta correlacionada y ausencia de duplicados.
8. Volver a pausar, retirar `REMINDER_ONLY_PHONE` y reactivar Meta globalmente sólo después de revisar los
   resultados mediante el perfil de release correspondiente.

Las migraciones `0003_reply_correlation.sql`, `0004_operational_maintenance_indexes.sql`,
`0005_operational_incidents.sql`, `0006_phone_hash_pepper_identity.sql` y
`0007_canonical_reply_privacy_guard.sql`, `0008_single_reminder_per_occurrence.sql` y
`0009_queue_payload_integrity.sql` pueden permanecer aplicadas
durante ese cambio de proveedor.

No revertir el Worker a una versión anterior a `0009`: las versiones anteriores a `0007` intentan persistir texto
libre y las versiones anteriores a `0009` no generan la huella obligatoria del payload encolado. D1 rechazará ambos
casos para preservar privacidad e integridad. El rollback operativo soportado es cambiar a Meta usando esta misma
baseline endurecida. Ante una emergencia que exija código anterior, mantener automatización apagada y desconectar
webhooks entrantes hasta restaurar una baseline compatible.

Después de validar YCloud:

1. Retirar `/webhooks/meta`.
2. Eliminar los secrets Meta que ya no se utilicen.
3. Mantener el webhook público inicial en `workers.dev` por confiabilidad.
