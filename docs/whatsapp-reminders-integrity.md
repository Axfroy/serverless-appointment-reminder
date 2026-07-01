# Integridad operativa de recordatorios

Este documento define los contratos que deben preservar los recordatorios WhatsApp y el tablero privado de turnos.
Complementa `docs/whatsapp-reminders-runbook.md` y `docs/operations-platform-roadmap.md`.

## Estado de implementación

Implementado:

- los estados de entrega solo avanzan mediante transiciones permitidas;
- un webhook tardío no puede degradar `delivered` o `read`;
- los webhooks YCloud se confirman después de persistir sus cambios;
- Meta y YCloud rechazan cuerpos mayores a 256 KiB;
- los errores externos se persisten como mensajes operativos genéricos, sin detalles provistos por el proveedor;
- los textos libres recibidos siguen descartándose;
- el repositorio D1 de respuestas rechaza en runtime cualquier combinación que no pertenezca a la allowlist
  canónica `CONFIRMO`, `NO_PUEDO_ASISTIR` o `BAJA`, antes de ejecutar una escritura;
- `0007_canonical_reply_privacy_guard.sql` normaliza respuestas operativas históricas, elimina filas `other` y
  agrega triggers que rechazan texto no canónico incluso si se revierte accidentalmente el código;
- `0008_single_reminder_per_occurrence.sql` impone en D1 un único recordatorio por
  `calendar_event_id + event_start_at`, aunque cambien teléfono o plantilla;
- las migraciones se ejecutan en integración sobre SQLite con datos históricos de prueba;
- las respuestas reconocidas se correlacionan solo por referencia del proveedor y `phone_hash` coincidente;
- las respuestas ambiguas se conservan sin `reminder_id`;
- un reintento idéntico puede enriquecer una respuesta inicialmente ambigua cuando su referencia pasa a ser
  correlacionable, sin aceptar cambios de identidad, tipo o texto;
- la correlación se cubre para YCloud y para el webhook Meta mantenido como rollback.
- el claim atómico vuelve a comprobar safety hold y opt-out en la misma escritura que decide `sending` o `skipped`;
- un cron de mantenimiento detecta cada quince minutos mensajes `sending` con treinta minutos o más, conserva su
  estado ambiguo y activa un safety hold sin sobrescribir un incidente previo;
- los errores inesperados de Queue se envían a `appointment-reminders-whatsapp-reminders-dlq`, cuyo consumer sólo pone el mensaje
  en cuarentena y nunca lo reenvía;
- `reminder_incidents` conserva sólo `reminder_id`, tipo y timestamp para identificar incidentes sin PII;
- la retención de 180 días tiene un cron independiente, una compuerta deshabilitada por defecto y un batch
  transaccional que preserva envíos activos, opt-outs y safety holds;
- una falla de mantenimiento o retención no bloquea el cron diario de descubrimiento;
- el tablero deriva `stale_sending` como señal de atención sin exponer timestamps, IDs del proveedor ni diagnósticos.
- el tablero descarta entrega y respuestas históricas cuando el teléfono actual no coincide con el destinatario del
  recordatorio, y muestra `recipient_changed` para revisión.
- `0006_phone_hash_pepper_identity.sql` guarda sólo una huella HMAC del pepper; `/health`, discovery, consumer de
  Queue, respuestas y tablero fallan cerrado si `PHONE_HASH_PEPPER` cambia accidentalmente. Una identidad ausente
  también falla cerrado: sólo `/health` puede inicializarla y exige una cabecera que coincida con el token temporal
  `PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN`.
- la derivación de `phone_hash` y el guard de identidad persistida comparten una única frontera D1, consumida
  directamente por el tablero y el Worker para evitar implementaciones divergentes.
- los webhooks firmados leen configuración mínima por tipo de evento: una falla de Calendar o de credenciales de
  envío no impide persistir estados de entrega válidos.
- el cliente Calendar encapsula OAuth y paginación, y sus errores omiten mensajes libres devueltos por Google.
- los clientes Meta/YCloud encapsulan payloads y envío; la clasificación compartida persiste únicamente códigos
  normalizados y mensajes operativos genéricos, nunca detalles libres devueltos por el proveedor.
- la seguridad HTTP de webhooks encapsula firmas HMAC y límites por bytes UTF-8; rechaza componentes duplicados,
  inesperados o digests SHA-256 malformados antes de interpretar JSON o acceder a D1;
- las firmas se verifican mediante Web Crypto sobre los bytes exactos recibidos, y los payloads firmados pasan una
  validación runtime de estructuras y escalares consumidos antes de iterar sus estructuras;
- Meta procesa únicamente cambios cuyo `phone_number_id` coincide con el número configurado;
- los estados YCloud que identifican el número remitente se aíslan además por `YCLOUD_SENDER_PHONE`; los eventos
  de otro remitente se ignoran aunque compartan endpoint y signing secret;
- un webhook YCloud firmado puede promover atómicamente el `id` inicial al `wamid` definitivo cuando también
  acredita el mismo `externalId`, sin perder estados de entrega.
- Meta y YCloud conservan timestamps históricos válidos, pero reemplazan timestamps inválidos o posteriores a la
  recepción por la hora de recepción para impedir que un valor futuro congele estado, reconciliación o retención.
- los campos operativos de Calendar fallan cerrados ante valores faltantes, teléfonos o nombres inválidos y
  etiquetas duplicadas, incluso vacías; el tablero expone sólo una causa cerrada y discovery no persiste ni encola
  esos eventos.

El esquema histórico permitía `kind='other'` y `reply_text` libre. La migración `0007` elimina esa compatibilidad
intencionalmente y `0009` exige la huella íntegra de cada nuevo payload encolado. Después de aplicarlas, D1 rechaza
versiones viejas que intenten guardar conversaciones o filas `queued` sin huella. Por eso no se admite rollback de
código anterior a `0009`; el rollback de proveedor soportado usa Meta sobre la misma baseline endurecida.

Implementado y validado localmente, pendiente de migración y prueba controlada en producción:

- migración aditiva `0003_reply_correlation.sql`;
- migración de privacidad `0007_canonical_reply_privacy_guard.sql`;
- migración de identidad de ocurrencia `0008_single_reminder_per_occurrence.sql`;
- migración de integridad completa del payload privado de Queue `0009_queue_payload_integrity.sql`;
- persistencia de `referenced_message_id` y `reminder_id`;
- precedencia de respuestas contradictorias para la vista administrativa.
- paginación de Calendar con fallo explícito antes de truncar silenciosamente eventos.

Pendiente de validación productiva:

- verificar mantenimiento, DLQ y retención después de aplicar `0004_operational_maintenance_indexes.sql` y
  `0005_operational_incidents.sql`;
- aplicar `0006_phone_hash_pepper_identity.sql`, desplegar con el pepper vigente y confirmar
  `phone_hash_identity_ok: true` en `/health`;
- configurar alertas de backlog y fallos del consumer DLQ antes del despliegue;
- configurar una rutina operativa de revisión diaria de safety holds y métricas de Queue/DLQ;
- ensayar reconciliación manual y restauración sin reenviar mensajes ambiguos.

## Identidad del turno

La identidad conceptual se divide en:

- **linaje del turno:** `calendar_event_id`;
- **ocurrencia:** `calendar_event_id + event_start_at`;
- **destinatario operativo:** `recipient_phone_hash`.

La política aplicada para el sistema de una única profesional es enviar como máximo un recordatorio automático por
ocurrencia. `0008_single_reminder_per_occurrence.sql` agrega un índice único por
`calendar_event_id + event_start_at`; cambiar teléfono o plantilla después del descubrimiento no crea otro envío.

Antes del claim, el consumer también cruza el payload privado de Queue con la fila D1: exige la misma ocurrencia,
plantilla, idioma y hash HMAC del teléfono, además de una huella HMAC versionada del payload canónico completo. La
huella cubre también nombre, etiquetas de fecha/hora e identificadores sin persistir esos datos. Una discrepancia se
clasifica como `queue_payload_mismatch`, marca el recordatorio `skipped` y crea un safety hold en un único batch D1.

`0009_queue_payload_integrity.sql` marca como `skipped` las filas históricas que todavía estaban `queued`, porque no
pueden verificarse de forma retroactiva. Sus triggers exigen una huella válida para cada nueva fila `queued` y la
mantienen inmutable incluso ante un rollback accidental de código.

La migración falla cerrada si detecta duplicados históricos. Antes de aplicarla, consultar las ocurrencias
duplicadas, mantener la automatización apagada y reconciliar cada caso con D1 y el proveedor bajo backup vigente.

Una reprogramación cambia `event_start_at` y constituye otra ocurrencia. Si se realiza después de un envío, revisar
manualmente antes de reactivar automatización. Ante una corrección masiva de agenda, mantener
`REMINDER_AUTOMATION_ENABLED=false`.

## Máquina de estados

Transiciones permitidas:

```text
queued -> sending | sent | delivered | read | failed | skipped
sending -> sent | delivered | read | failed
sent -> delivered | read | failed
delivered -> read
read -> terminal
failed -> terminal
skipped -> terminal
```

Un evento repetido con el mismo estado solo puede actualizar la fila si su `updated_at` no es anterior. Cuando un
estado avanza, `updated_at` conserva el timestamp más reciente.

Decisiones:

- `failed` puede reemplazar `queued`, `sending` o `sent`, pero nunca `delivered` o `read`;
- `skipped` solo puede reemplazar `queued`;
- un webhook tardío `sent` no puede reemplazar `delivered` o `read`;
- una actualización duplicada no debe degradar ni reabrir estados terminales.

## Entrega durable y fallos ambiguos

### Webhooks

- Meta y YCloud validan firma antes de procesar.
- YCloud responde `200` únicamente después de terminar las escrituras D1 necesarias.
- Si D1 falla, el Worker debe fallar la solicitud para permitir que el proveedor aplique su política de reintentos.
- Los webhooks duplicados deben permanecer idempotentes por identificador de proveedor y máquina de estados.
- Un error fatal solo puede crear safety hold si el evento actualizó efectivamente un recordatorio correlacionado.

### Envíos

Un fallo antes de recibir confirmación del proveedor se considera ambiguo. No debe reintentarse automáticamente
porque el proveedor podría haber aceptado el mensaje aunque la respuesta no haya llegado al Worker.

La configuración mantiene `max_retries: 0` para evitar reenvíos automáticos ambiguos y envía excepciones no
resueltas a `appointment-reminders-whatsapp-reminders-dlq`.

- el claim atómico decide `sending` o `skipped` consultando safety hold y opt-out en la misma sentencia; sólo una
  fila que retorna `sending` puede llegar al proveedor;
- antes del claim, el consumer verifica contra D1 ocurrencia, plantilla, idioma y hash del teléfono del payload de
  Queue; cualquier discrepancia activa un safety hold y nunca llega al proveedor;
- un payload estructuralmente válido que referencia un recordatorio inexistente activa un safety hold genérico sin
  persistir su identificador ni contenido;
- un fallo de envío crea estado `failed`;
- un fallo fatal crea safety hold;
- si el proveedor acepta el mensaje pero falla su persistencia local, la fila permanece `sending`, se intenta crear
  un safety hold y el Worker informa el fallo;
- un mensaje `sending` con treinta minutos o más activa un safety hold y aparece como atención en el tablero;
- no se debe reenviar manualmente sin verificar primero el panel del proveedor y D1.

### DLQ, cuarentena y reconciliación manual

La DLQ tiene un consumer dedicado de cuarentena. El dispatch por nombre de Queue impide que ese consumer invoque el
flujo de envío:

- si la fila todavía está `queued`, la marca `failed` con un error operativo genérico porque el proveedor nunca
  pudo recibirla;
- si la fila ya está `sending`, conserva ese estado ambiguo;
- persiste un incidente mínimo con identidad del recordatorio, tipo y timestamp, sin nombre, teléfono ni payload;
- crea un safety hold sin sobrescribir un incidente previo;
- no persiste nombre ni teléfono y elimina el payload de la DLQ al completar la cuarentena;
- reintenta únicamente la cuarentena cada cinco minutos si D1 no está disponible, nunca el envío;
- no encadena una segunda dead-letter Queue: si la cuarentena agota sus reintentos, el payload se descarta para no
  conservar indefinidamente nombre y teléfono.

Restringir igualmente el acceso a Queues: mientras está en tránsito, el payload contiene nombre operativo y
teléfono necesarios para enviar. Alertar sobre backlog y fallos del consumer DLQ; ante un safety hold o fallo final,
comparar D1 con el panel del proveedor.

- Si el proveedor confirma aceptación, recuperar el estado real mediante webhook o reconciliación controlada; no
  reenviar.
- Si el proveedor confirma inequívocamente que nunca aceptó el mensaje, registrar el resultado antes de decidir un
  nuevo contacto manual.
- Revisar diariamente los safety holds y métricas de Queue; retirar el hold sólo después de resolver todas las filas
  afectadas.

## Correlación de respuestas

El tablero no debe inferir confirmaciones o ausencias únicamente por teléfono.

La correlación implementada exige:

1. referencia al mensaje original provista por Meta/YCloud;
2. resolución de esa referencia a un único `reminder_id`;
3. coincidencia entre el `phone_hash` de la respuesta y el recordatorio;
4. persistencia idempotente del mensaje entrante.

Una respuesta sin referencia válida o con identidad inconsistente permanecerá sin correlación y nunca cambiará el
estado visible del turno.

Si Calendar contiene un teléfono diferente al `recipient_phone_hash` de los recordatorios existentes, el tablero no
hereda su entrega ni sus respuestas: muestra `recipient_changed`, `not_scheduled` y `none` hasta revisión manual.

El adaptador normaliza los contratos específicos de proveedor: Meta entrega la referencia como `context.id` y
YCloud como `context.message_id`.

Precedencia implementada para respuestas correlacionadas:

- usar la respuesta válida más reciente por `received_at`;
- una ausencia posterior puede reemplazar una confirmación anterior;
- una confirmación posterior a una ausencia debe quedar marcada para revisión manual, no reabrir automáticamente
  el turno;
- `opt_out` no es un estado del turno y siempre conserva su efecto de bloqueo.

Esta precedencia está cubierta por pruebas unitarias. El tablero deberá consumir únicamente respuestas con
`reminder_id` y aplicar esta función de dominio.

## Retención

Política aplicada para una única profesional:

- `reminder_runs`: 180 días;
- `reminder_messages`: 180 días;
- `reminder_replies`: 180 días;
- `reminder_incidents`: 180 días;
- `reminder_safety_holds`: hasta resolución manual;
- `reminder_opt_outs`: conservar mientras sea necesario respetar la baja.

El cron independiente `30 12 * * *` sólo ejecuta la limpieza cuando `REMINDER_RETENTION_ENABLED=true`. Esta
compuerta permanece en `false` durante despliegues y validaciones. El descubrimiento diario nunca llama
mantenimiento ni retención.

La limpieza elimina en un único batch:

1. incidentes operativos vencidos;
2. respuestas vencidas que no pertenezcan a un mensaje todavía retenido;
3. mensajes `sent`, `delivered`, `read`, `failed` o `skipped` vencidos, nunca `queued` ni `sending`;
4. ejecuciones completadas, fallidas o retenidas que hayan quedado huérfanas.

La operación es transaccional: si falla una sentencia, no se conserva una limpieza parcial. Nunca se guardan
conversaciones libres para luego limpiarlas: se descartan al recibirlas.

## Identidad de `PHONE_HASH_PEPPER`

`PHONE_HASH_PEPPER` define la identidad persistida de destinatarios, respuestas y opt-outs. No debe rotarse como un
secret ordinario: cambiarlo sin migración haría que las bajas existentes dejaran de coincidir.

La migración `0006_phone_hash_pepper_identity.sql` crea `reminder_integrity_settings`. El Worker guarda allí sólo una
huella HMAC derivada del pepper vigente, nunca el pepper. Una fila ausente no se inicializa automáticamente:
discovery, respuestas entrantes y tablero fallan cerrado, y `/health` sólo puede crearla mientras el secret temporal
`PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN` existe y la solicitud presenta su valor en
`X-Appointment-Reminders-Phone-Hash-Bootstrap`. Después de inicializar, eliminar ese secret y confirmar que `/health` sigue
respondiendo correctamente. Una identidad diferente responde `503` con `phone_hash_identity_ok: false`.

Ante sospecha de compromiso:

1. Mantener `REMINDER_AUTOMATION_ENABLED=false`.
2. No reemplazar `PHONE_HASH_PEPPER` directamente.
3. Conservar backup y revisar opt-outs/correlaciones afectados.
4. Diseñar una migración dual-pepper o una reidentificación explícita antes de cualquier cambio.

Excepción acotada: una respuesta operativa canónica ligada a un mensaje `queued` o `sending` puede superar los 180
días mientras ese incidente siga sin resolverse. Al llevar el mensaje a un estado terminal, la siguiente limpieza
diaria puede eliminar ambos registros.

## Backup y recuperación de REMINDERS_DB

Base productiva:

```text
appointment-reminders-whatsapp-reminders-production
```

El único procedimiento autorizado para aplicar migraciones remotas es `docs/whatsapp-reminders-runbook.md`, que
incluye el precheck obligatorio de ocurrencias duplicadas antes de aplicar `0008`. Esta sección conserva criterios
de backup, postchecks y restauración; no debe usarse para aplicar migraciones directamente.

Antes del rollout:

1. Ejecutar `pnpm release:check` sobre el árbol exacto que se publicará.
2. Confirmar en la revisión actualmente desplegada que `REMINDER_AUTOMATION_ENABLED=false` y
   `REMINDER_RETENTION_ENABLED=false`.
3. Si alguna compuerta está habilitada, pausarla usando la revisión productiva conocida y verificar `/health`.
   No desplegar el código nuevo, que depende de `0003` a `0009`, antes de aplicar esas migraciones.
4. Obtener y registrar el bookmark actual de Time Travel.
5. Exportar una copia SQL.
6. Seguir íntegramente la aplicación y sus prechecks en `docs/whatsapp-reminders-runbook.md`.
7. Ejecutar postchecks.
8. Desplegar el código que depende de la migración.
9. Cargar un `PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN` aleatorio temporal, desplegar e invocar `/health` inmediatamente
   con su cabecera y el pepper vigente para confirmar `phone_hash_identity_ok: true`.
10. Eliminar `PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN` y volver a confirmar `/health` sin la cabecera.
11. Ejecutar pruebas controladas de YCloud y del rollback Meta.
12. Reactivar solamente después de revisar resultados.

Comandos:

```powershell
npx wrangler d1 time-travel info appointment-reminders-whatsapp-reminders-production --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler d1 export appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --output backups/appointment-reminders-whatsapp-reminders-production-YYYY-MM-DD.sql
npx wrangler d1 migrations list appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler secret put PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
```

`backups/` y `.wrangler/` están ignorados por Git. Las exportaciones siguen siendo datos operativos: deben
protegerse, conservarse solo durante el procedimiento y eliminarse cuando ya no sean necesarias.

Postchecks mínimos:

```powershell
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT status, COUNT(*) AS total FROM reminder_messages GROUP BY status"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT kind, COUNT(*) AS total FROM reminder_replies GROUP BY kind"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA table_info(reminder_replies)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_replies)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_messages)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT calendar_event_id, event_start_at, COUNT(*) AS total FROM reminder_messages GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT COUNT(*) AS queued_without_payload_hash FROM reminder_messages WHERE status = 'queued' AND queue_payload_hash IS NULL"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'reminder_messages_queue_payload_hash_%'"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA table_info(reminder_incidents)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA index_list(reminder_incidents)"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT key, created_at FROM reminder_integrity_settings"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'reminder_replies_canonical_%'"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT COUNT(*) AS invalid_replies FROM reminder_replies WHERE NOT ((kind = 'confirmation' AND reply_text = 'CONFIRMO') OR (kind = 'absence' AND reply_text = 'NO_PUEDO_ASISTIR') OR (kind = 'opt_out' AND reply_text = 'BAJA'))"
npx wrangler d1 execute appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "PRAGMA foreign_key_check"
```

### Restauración por bookmark

Restaurar D1 no revierte mensajes ya aceptados por Meta/YCloud, payloads en Queue ni webhooks en tránsito. Antes de
restaurar:

1. Mantener `REMINDER_AUTOMATION_ENABLED=false` y `REMINDER_RETENTION_ENABLED=false` sobre una baseline compatible
   con `0009`.
2. En **Workers & Pages > appointment-reminders-whatsapp-reminders > Triggers > Cron Triggers**, eliminar temporalmente los tres
   Cron Triggers. Confirmar que la lista quede vacía, esperar un intervalo de mantenimiento y verificar en logs que
   no quede una ejecución en vuelo antes de restaurar.
3. Desconectar en YCloud y Meta ambos webhooks productivos; verificar que no continúen entregando eventos antes de
   restaurar.
4. Pausar la entrega de la Queue primaria y la DLQ:

```powershell
npx wrangler queues pause-delivery appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler queues pause-delivery appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
```

5. Consultar backlog, comparar D1 con el panel del proveedor y registrar los envíos aceptados que no deban
   reenviarse.
6. Después de reconciliar cada payload pendiente y con aprobación explícita para descartarlo, purgar ambas Queues.
   No usar `--force`: la confirmación interactiva es una barrera deliberada.

```powershell
npx wrangler queues purge appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler queues purge appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
```

7. Registrar un bookmark nuevo del estado previo a la restauración y conservar el backup SQL vigente.
8. Ejecutar la restauración únicamente después de confirmar el impacto.

```powershell
npx wrangler d1 time-travel restore appointment-reminders-whatsapp-reminders-production --bookmark=BOOKMARK_REGISTRADO --config workers/whatsapp-reminders/wrangler.jsonc
```

Después de restaurar:

1. Mantener automatización y retención apagadas.
2. Reaplicar las migraciones requeridas siguiendo exclusivamente `docs/whatsapp-reminders-runbook.md`.
3. Ejecutar todos los postchecks, incluidos duplicados, `queued_without_payload_hash = 0`, `invalid_replies = 0`,
   triggers esperados y `PRAGMA foreign_key_check` sin filas.
4. Confirmar la identidad de `PHONE_HASH_PEPPER`. Si el bookmark restaurado no contiene la fila de identidad, crear
   un `PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN` temporal y ejecutar la secuencia completa; una identidad distinta exige
   detenerse y reconciliar, nunca sobrescribirla:

```powershell
$bootstrapBytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bootstrapBytes)
$bootstrapToken = [Convert]::ToBase64String($bootstrapBytes)
$bootstrapToken | npx wrangler secret put PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health -Headers @{ 'X-Appointment-Reminders-Phone-Hash-Bootstrap' = $bootstrapToken }
npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
Remove-Variable bootstrapToken, bootstrapBytes
Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
```

5. Reconciliar nuevamente D1, Queue/DLQ y el proveedor; resolver cada estado ambiguo sin reenvío automático.
6. Ejecutar `pnpm release:check` y desplegar nuevamente la baseline pausada con
   `npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc` para restaurar los tres Cron Triggers.
   Confirmar los triggers esperados y `/health` antes de continuar.
7. Reconectar los webhooks YCloud y Meta sólo después de confirmar migraciones, identidad y postchecks; comprobar
   su persistencia con automatización apagada.
8. Cargar `REMINDER_ONLY_PHONE`, confirmar `restricted_to_test_phone=true` en `/health` y recién entonces reanudar
   la entrega:

```powershell
npx wrangler queues resume-delivery appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
npx wrangler queues resume-delivery appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
```

9. Ejecutar una prueba restringida.
10. Reactivar sólo después de confirmar que la restauración no puede duplicar contactos.

Referencias oficiales:

- https://developers.cloudflare.com/d1/reference/time-travel/
- https://developers.cloudflare.com/d1/wrangler-commands/
- https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
- https://developers.cloudflare.com/queues/configuration/dead-letter-queues/
- https://developers.cloudflare.com/queues/configuration/batching-retries/

## Checklist antes del tablero

- [ ] YCloud validado en despliegue controlado.
- [x] Estados duplicados y fuera de orden cubiertos por integración local.
- [x] Correlación por referencia y `phone_hash` implementada y validada localmente.
- [ ] Migración `0003_reply_correlation.sql` aplicada y validada en producción.
- [ ] Migración `0004_operational_maintenance_indexes.sql` aplicada y validada en producción.
- [ ] Migración `0005_operational_incidents.sql` aplicada y validada en producción.
- [ ] Migración `0006_phone_hash_pepper_identity.sql` aplicada y `/health` validado con la identidad vigente.
- [ ] Migración `0007_canonical_reply_privacy_guard.sql` aplicada; triggers presentes e `invalid_replies = 0`.
- [ ] Migración `0008_single_reminder_per_occurrence.sql` aplicada; índice presente y sin ocurrencias duplicadas.
- [ ] Migración `0009_queue_payload_integrity.sql` aplicada; triggers presentes y sin filas `queued` sin huella.
- [ ] Backup y restauración ensayados.
- [x] Política para `sending` estancado implementada y validada localmente.
- [x] Estrategia de Queue/DLQ con consumer de cuarentena, sin segunda DLQ que retenga PII, validada localmente.
- [x] Retención transaccional, independiente y protegida por compuerta, validada localmente.
- [x] RPC administrativo privado implementado localmente sin ruta HTTP pública.
- [x] Metadatos inválidos o duplicados de Calendar diagnosticados sin PII y descartados antes de D1/Queue.
- [ ] Service Binding `REMINDERS_OPERATIONS` configurado y validado en producción.
