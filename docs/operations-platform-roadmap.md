# Hoja de ruta de la plataforma operativa

## Objetivo

Evolucionar el proyecto actual hacia un panel operativo privado para el consultorio sin convertirlo en una historia
clínica ni alterar el funcionamiento estable del sitio público, admisión, emails o recordatorios.

El próximo resultado funcional será un tablero de turnos que permita consultar:

- turnos próximos provenientes de Google Calendar;
- estado de envío del recordatorio;
- confirmación, ausencia informada o falta de respuesta;
- problemas operativos que requieren atención.
- pausa global de automatización o safety hold activo, sin exponer detalles internos.

La evolución debe preservar privacidad, trazabilidad, despliegues independientes y capacidad de rollback.

## Alcance esperado

Esta arquitectura está orientada a una única profesional y un volumen de consultorio. No busca resolver todavía:

- múltiples profesionales o consultorios;
- historia clínica, diagnóstico, notas de sesión o archivos;
- almacenamiento de conversaciones completas;
- cobros o procesamiento directo de medios de pago;
- automatización de reprogramaciones sin revisión humana.

## Estado actual

- Astro genera el sitio público y las páginas privadas.
- Cloudflare Pages Functions implementa APIs públicas y administrativas.
- Cloudflare Access protege `/admin/*` y `/api/admin/*`.
- `INTAKE_DB` guarda metadatos mínimos de enlaces de admisión.
- `EMAIL_SERVICE` centraliza los envíos de email.
- `whatsapp-reminders` consulta Google Calendar, agenda mensajes, envía plantillas, procesa webhooks y guarda
  estados operativos en `REMINDERS_DB`.
- Google Calendar continúa siendo la fuente de verdad de los turnos.
- D1 no guarda historias clínicas ni conversaciones libres.
- La integridad de webhooks, estados monotónicos y claim de Queue está cubierta por pruebas unitarias e integración
  local.
- Mantenimiento, retención y descubrimiento tienen cron independientes; el claim vuelve a comprobar safety hold y
  opt-out atómicamente, y los incidentes operativos mínimos no almacenan PII.
- La correlación por referencia del proveedor y `phone_hash`, junto con su migración aditiva, está implementada y
  validada localmente, pero todavía no fue migrada ni probada en producción.
- La identidad de ocurrencia está impuesta localmente por índice único sobre
  `calendar_event_id + event_start_at`; cambiar teléfono o plantilla no crea un segundo recordatorio.
- Antes de enviar, el consumer cruza ocurrencia, plantilla, idioma y hash del teléfono de Queue contra D1; cualquier
  discrepancia falla cerrada con `queue_payload_mismatch` y safety hold atómico.
- `0009_queue_payload_integrity.sql` protege además el payload completo mediante HMAC versionado, sin persistir
  nombre, teléfono ni etiquetas; D1 exige esa huella y la mantiene inmutable.
- El consumer verifica además la huella persistida de `PHONE_HASH_PEPPER`; una identidad ausente o rotada nunca puede
  llegar al proveedor.
- Los metadatos operativos de Calendar se inspeccionan mediante causas cerradas. Valores faltantes, teléfonos o
  nombres inválidos y cualquier etiqueta duplicada, incluso vacía, impiden persistencia y Queue; el tablero permite
  corregirlos por horario sin exponer descripción ni teléfono.

## Decisiones arquitectónicas

### Repositorio y despliegues

- Mantener un único repositorio y el workspace existente.
- Mantener despliegues independientes para Pages, email y recordatorios.
- No crear un Worker nuevo hasta que exista una responsabilidad operativa que no pertenezca claramente al
  Worker de recordatorios.

### Propiedad de datos

- Google Calendar es la fuente de verdad para fecha, horario y existencia del turno.
- `REMINDERS_DB` es la fuente de verdad para envíos, entregas, respuestas operativas y opt-out.
- `INTAKE_DB` continúa dedicado exclusivamente a enlaces de admisión.
- Una futura `OPERATIONS_DB` solo se incorporará cuando existan lista de espera, tareas administrativas o pagos
  que necesiten estado propio.

### Acceso al tablero

- El navegador consultará exclusivamente `/api/admin/*`.
- Pages Functions validará Cloudflare Access y la lista de emails permitidos.
- Pages Functions consultará al Worker de recordatorios mediante un Service Binding RPC privado.
- El Worker expondrá un `WorkerEntrypoint` nombrado de solo lectura, no una ruta HTTP.
- Ninguna operación administrativa interna se incorporará a `handleFetch` ni será accesible mediante `workers.dev`.

### Privacidad

- El tablero mostrará únicamente información administrativa necesaria para operar los turnos.
- No se almacenarán mensajes libres, diagnósticos, motivos de consulta, medicación ni notas de sesión.
- No se enviarán datos administrativos a GA/GTM.
- Las rutas administrativas usarán `noindex`, `no-store` y Cloudflare Access.
- Un middleware raíz acotado por `public/_routes.json` protegerá también el HTML estático administrativo, no sólo
  las Pages Functions descendientes.
- Sitemap y `robots.txt` excluirán explícitamente rutas administrativas y formularios privados.
- El middleware administrativo aplicará los headers privados incluso cuando `_headers` no participe en respuestas
  de Pages Functions.
- Logs y errores no incluirán nombres, teléfonos, tokens ni contenido de mensajes.

## Invariantes que no deben romperse

1. Un mismo evento no debe recibir recordatorios duplicados.
2. Desactivar `REMINDER_AUTOMATION_ENABLED` debe detener descubrimiento y envío.
3. Un safety hold debe impedir nuevos envíos.
4. Los opt-outs deben seguir bloqueando mensajes posteriores.
5. Solo se deben persistir respuestas operativas reconocidas.
6. Un texto libre recibido por WhatsApp debe descartarse.
7. Los enlaces de admisión deben continuar siendo opacos, de un solo uso y almacenados únicamente como hash.
8. Los endpoints administrativos deben rechazar usuarios no autorizados aunque Cloudflare Access esté mal
   configurado.
9. Google Calendar debe continuar funcionando como fuente de verdad del turno.
10. Cada fase debe poder desplegarse o revertirse sin exigir completar la fase siguiente.
11. Los estados de entrega no deben retroceder por webhooks duplicados o fuera de orden.
12. Un webhook solo debe recibir respuesta exitosa después de persistir sus cambios.
13. Una respuesta solo puede asociarse a un turno si la referencia del proveedor y el teléfono corresponden.
14. La paginación de Calendar debe completar el rango o fallar explícitamente; nunca debe truncar turnos en silencio.
15. Un payload de Queue solo puede enviarse si su ocurrencia, plantilla, idioma y hash del teléfono coinciden con D1.
16. Un evento con metadatos WhatsApp faltantes, inválidos o duplicados nunca debe crear ni encolar un recordatorio.

## Plan de implementación

### Fase 0A: integridad operativa sin cambios de esquema, API o UI

Objetivo: consolidar el comportamiento vigente y corregir riesgos de integridad antes de mover código.

Estado: implementación y pruebas locales completadas, incluyendo detección de `sending` estancados, claim atómico
frente a hold/opt-out, DLQ sin replay, descarte final de payloads que no pudieron ponerse en cuarentena e incidentes
mínimos. La retención es transaccional, independiente y permanece deshabilitada por defecto. Quedan validación
controlada de YCloud, revisión de Queues y ensayo de restauración en producción.

Tareas:

- Mantener `pnpm check`, `pnpm test:unit` y los E2E relevantes en verde.
- Agregar tests para D1, descubrimiento, envío, webhooks duplicados y webhooks fuera de orden.
- Definir y aplicar una máquina de estados monotónica para entregas.
- Persistir el procesamiento de webhooks antes de responder exitosamente.
- Agregar límites conservadores al tamaño de webhooks.
- Sanitizar errores externos antes de persistirlos.
- Definir la identidad operativa de un turno, reprogramaciones, reenvíos y envíos ambiguos.
- Definir política de retención para mensajes, respuestas y errores operativos.
- Documentar backup, D1 Time Travel, validaciones posteriores y restauración de `REMINDERS_DB`.
- Documentar el tratamiento de mensajes `sending` estancados, fallos de Queue y ausencia de reintentos.
- Consolidar y validar la transición a YCloud antes de retirar Meta.
- Validar las migraciones existentes sobre una base con datos de prueba.
- Definir tipos públicos de la futura API operativa.
- Documentar bindings, secrets, migraciones y comandos de despliegue actuales.
- Corregir documentación obsoleta de despliegue.

Criterios de aceptación:

- Los webhooks duplicados o fuera de orden no degradan estados.
- Un fallo D1 durante un webhook no devuelve éxito silencioso.
- Automatización deshabilitada, safety hold y opt-out siguen bloqueando envíos.
- El texto libre nunca se persiste.
- Las migraciones existentes se validan sin pérdida sobre datos de prueba.
- Existe un procedimiento documentado de backup y restauración.
- El comportamiento estable queda cubierto antes de cualquier refactor.
- Durante esta fase no se modifica el esquema productivo ni contratos exitosos existentes. Los errores de webhooks
  pueden endurecerse para evitar confirmaciones falsas.
- Los comandos de validación y despliegue pueden ejecutarse siguiendo documentación del repositorio.

### Fase 0B: baseline para correlación

Objetivo: definir y cubrir con pruebas el contrato necesario para correlacionar respuestas, sin migrar todavía.

Estado: contrato, migración aditiva e implementación completados y validados localmente. La migración productiva
permanece pendiente y debe preceder al despliegue del código dependiente.

Tareas:

- Conservar y validar la referencia al mensaje original provista por Meta/YCloud.
- Exigir coincidencia entre la referencia citada y `phone_hash`.
- Definir precedencia cuando una persona responde más de una vez.
- Definir qué respuestas históricas o ambiguas permanecerán sin correlación.
- Diseñar migración aditiva, postchecks y rollback operativo.

Criterios de aceptación:

- El contrato de correlación no depende únicamente del teléfono.
- Una respuesta ambigua nunca modifica el estado visible de un turno.
- Los tests cubren respuestas duplicadas, contradictorias y sin referencia.

### Fase 1: extracciones pequeñas del Worker de recordatorios

Objetivo: separar responsabilidades sin cambiar comportamiento observable.

Estado: extracción incremental completada y validada. Los contratos compartidos viven en `types.ts`, la lectura de
configuración y feature gates en `config.ts`, la normalización telefónica en `domain/phones.ts`, y autenticación,
paginación y lectura de Google Calendar en `calendar/google-calendar.ts`. Las reglas puras de respuestas viven en
`domain/replies.ts`, los campos administrativos extraídos de Calendar en `domain/calendar-fields.ts`, las reglas de
fecha/hora argentina en `domain/argentina-time.ts` y la máquina de estados y demoras en `domain/reminders.ts`. La
identidad hash y su guard persistido viven en `db/phone-hash-identity.ts`; ejecuciones, mensajes, respuestas,
opt-outs y safety holds tienen repositorios D1 separados. Los clientes de envío Meta/YCloud viven en `providers/`,
con selección y normalización de fallos compartidas. Las primitivas HMAC viven en `security/hmac.ts`, mientras que
firmas, límite de cuerpo y respuestas de webhooks viven en `webhooks/security.ts`; los contratos runtime mínimos
viven en `webhooks/payloads.ts` y el procesamiento entrante compartido en `webhooks/inbound.ts`.

Discovery y envío viven en `jobs/`; salud y webhooks se enrutan mediante `handlers/`. `index.ts`, Queue, scheduler y
el RPC consumen esas fronteras directamente. `reminders.ts` queda únicamente como barrel de compatibilidad, sin SQL
ni lógica runtime, y tests de arquitectura impiden reintroducir esas dependencias.

Estructura implementada relevante:

```text
workers/whatsapp-reminders/src/
  calendar/
    google-calendar.ts
  db/
    opt-outs.ts
    phone-hash-identity.ts
    reminder-messages.ts
    reminder-replies.ts
    reminder-runs.ts
    safety-holds.ts
  domain/
    argentina-time.ts
    calendar-fields.ts
    phones.ts
    replies.ts
    reminders.ts
  handlers/
    fetch.ts
    meta-webhook.ts
    ycloud-webhook.ts
  jobs/
    discover-reminders.ts
    send-reminder.ts
  providers/
    failures.ts
    meta.ts
    send.ts
    ycloud.ts
  security/
    hmac.ts
  webhooks/
    inbound.ts
    payloads.ts
    security.ts
  config.ts
  types.ts
  index.ts
```

La estructura se ajustó durante la implementación para evitar abstracciones artificiales. Las extracciones se
realizaron de forma incremental y conservaron los contratos observables.

Tareas completadas:

- Extraer primero tipos, configuración y funciones puras.
- Extraer acceso a D1 detrás de funciones tipadas.
- Extraer clientes de Google Calendar y proveedores WhatsApp.
- Mantener `index.ts` como adaptador de `fetch`, `scheduled` y `queue`.
- Evitar cambios simultáneos de esquema o funcionalidad.

Criterios de aceptación:

- Los endpoints, cron, Queue, plantillas y estados mantienen su comportamiento.
- Tests actuales y nuevos pasan.
- Ningún secreto ni dato personal cambia de ubicación o exposición.
- Los errores de Google Calendar y OAuth conservan sólo estado operativo, sin mensajes libres del proveedor.
- El archivo principal deja de concentrar integración, persistencia y reglas de negocio.

Rollback:

- La fase se implementará en cambios pequeños que puedan revertirse sin migraciones.

### Fase 2: correlación confiable entre respuesta y turno

Objetivo: asociar cada confirmación o ausencia con el recordatorio y evento correctos.

Estado: implementación local completada junto con Fase 0B; pendiente de backup, migración, postchecks y prueba
controlada en producción.

Tareas:

- Investigar y utilizar la referencia al mensaje original incluida por Meta/YCloud cuando esté disponible.
- Agregar `reminder_id` nullable a `reminder_replies` mediante una nueva migración.
- Guardar la referencia citada del proveedor para auditoría operativa mínima.
- Resolver el recordatorio por identificador del mensaje citado o contexto del proveedor y validar `phone_hash`.
- No inferir la relación solo por teléfono.
- Mantener respuestas sin correlación como registros operativos auditables, sin asignarlas a un turno incorrecto.
- Aplicar la política definida para respuestas posteriores contradictorias.
- Incorporar índices para consultas por `reminder_id` y fecha.
- Ejecutar backup, postchecks y prueba de restauración antes del despliegue productivo.

Criterios de aceptación:

- Una respuesta correlacionada identifica inequívocamente el recordatorio y evento.
- Una respuesta ambigua nunca cambia el estado visible de un turno.
- Webhooks duplicados siguen siendo idempotentes.
- Migración compatible con filas históricas.

Rollback:

- La columna nueva será nullable y el código anterior podrá seguir funcionando durante el despliegue.
- El rollback operativo utilizará backup o D1 Time Travel según el runbook validado.

### Fase 3: API operativa privada por RPC

Objetivo: ofrecer al panel una vista administrativa mínima y confiable.

Estado: implementación y pruebas locales completadas. Existe el entrypoint nombrado de solo lectura
`RemindersOperations`, la API `/api/admin/appointments` y el DTO mínimo. Queda configurar el Service Binding
`REMINDERS_OPERATIONS` y validar el flujo en producción.

Tareas:

- Agregar al Worker un `WorkerEntrypoint` RPC nombrado de solo lectura para consultar turnos por rango acotado.
- Consultar Google Calendar en vivo para existencia, fecha y horario.
- Cruzar los eventos con estados y respuestas correlacionadas de `REMINDERS_DB`.
- Devolver un DTO mínimo, sin descripción completa del evento ni teléfono sin necesidad operativa.
- Crear `/api/admin/appointments` en Pages Functions.
- Conectar Pages Functions al entrypoint mediante Service Binding RPC.
- Validar rango de fechas, límites, timeout y respuestas degradadas.

Criterios de aceptación:

- Solo administradores autorizados pueden consultar el endpoint Pages.
- No existe ruta HTTP pública para la operación interna.
- El rango consultable tiene límites conservadores.
- Los fallos de Calendar o D1 producen estados claros sin filtrar secretos.
- No se exponen descripciones completas ni mensajes libres.

Rollback:

- El endpoint es aditivo y no modifica el flujo de recordatorios.

### Fase 4: estructura del panel administrativo

Objetivo: preparar el frontend privado para varias herramientas.

Estado: implementación y pruebas locales completadas. `/admin/` funciona como inicio privado,
`/admin/admisiones/` conserva los flujos de enlaces y `/admin/turnos/` contiene el tablero. El modo privado elimina
tracking y metadatos de descubrimiento, endurece headers y excluye todas las rutas administrativas del sitemap.
Las mutaciones de Admisiones requieren mismo origen, una cabecera administrativa explícita e identificadores UUID v4
válidos antes de consultar D1. La allowlist backend falla cerrado si `ADMIN_ALLOWED_EMAILS` no está configurada y una
entrega de email aceptada o ambigua nunca vuelve automáticamente a `pending`.
Queda validación controlada después del despliegue de Pages.

Estructura propuesta:

```text
src/pages/admin/
  index.astro
  turnos.astro
  admisiones.astro
src/layouts/AdminLayout.astro
src/components/admin/
src/scripts/admin/
```

Tareas:

- Mantener `/admin/` como inicio y navegación principal.
- Mover admisiones a `/admin/admisiones/` preservando funcionalidad.
- Crear layout y componentes administrativos reutilizables.
- Mantener páginas sin tracking, sin indexación y sin caché.
- Agregar estados de carga, vacío, error y acceso no disponible.

Criterios de aceptación:

- Admisiones conserva todos sus flujos y pruebas.
- Crear y revocar enlaces rechazan mutaciones no confiables antes de acceder a D1.
- Un fallo local posterior a la aceptación del email conserva el enlace bloqueado para revisión y evita reenvíos.
- Navegación por teclado y mobile funcionan correctamente.
- No se incorpora un framework cliente adicional sin necesidad demostrada.

Rollback:

- `/admin/` permanece como acceso estable a ambas herramientas; cada herramienta puede revertirse de manera
  independiente.

### Fase 5: tablero de turnos

Objetivo: transformar datos operativos en acciones claras para el consultorio.

Estado: primera versión funcional implementada y validada localmente. Incluye próximos ocho días, filtros por día y
estado, actualización manual, estados degradados, señal de atención y proyección runtime estricta de la respuesta
RPC antes de exponerla al navegador. Queda validación controlada con datos productivos después de migrar y
configurar el binding privado. También muestra causas cerradas para metadatos operativos inválidos y el preflight
exige revisarlas antes de activar discovery.

Funciones iniciales:

- turnos de hoy, mañana y próximos días;
- estados `confirmado`, `no puede asistir`, `sin respuesta`, `falló el mensaje` y `sin recordatorio`;
- filtros por fecha y estado;
- actualización manual;
- acceso a acciones administrativas explícitas.

Criterios de aceptación:

- Los estados visibles provienen de correlaciones confiables.
- El tablero nunca interpreta una respuesta ambigua como confirmación o ausencia.
- La interfaz evita exponer datos innecesarios.
- El panel funciona en mobile y desktop.
- La falla del tablero no afecta recordatorios ni sitio público.

### Fase 6: funciones operativas posteriores

Estas funciones requieren una evaluación separada antes de implementarse:

- lista de espera;
- seguimiento administrativo de pagos;
- tareas pendientes y resolución manual;
- reportes semanales agregados.

Antes de esta fase se decidirá si corresponde crear `OPERATIONS_DB`.

## Estrategia de pruebas

- Unitarias para normalización, reglas, correlación y DTOs.
- Integración para queries D1 y migraciones.
- Contrato para Service Binding y errores degradados.
- E2E para autorización, admisiones y tablero.
- Smoke test de Worker para `health` y webhooks, más tests de contrato para el RPC privado.
- Verificación manual controlada antes de habilitar automatizaciones productivas.

Cada fase debe finalizar con:

```powershell
pnpm validate
```

`pnpm validate` comienza con `pnpm preflight`, que verifica configuración fail-closed, topología de Queues,
migraciones secuenciales y contratos privados. Antes de publicar también debe ejecutarse `pnpm preflight:publish`;
ese modo adicional falla si cualquier archivo crítico conserva cambios fuera de `HEAD`, para impedir publicar un
commit parcial. `pnpm release:check` compone los gates en el orden seguro: primero exige que el árbol de publicación
esté consolidado, luego consulta advisories para rechazar vulnerabilidades altas y finalmente ejecuta la validación
integral con automatización y retención apagadas. Las activaciones deliberadas usan
`pnpm release:activation` o `pnpm release:retention-activation`; ambos exigen el perfil exacto de compuertas, el
mismo árbol consolidado, auditoría y validación integral. No consultan infraestructura propia ni reemplazan los
gates productivos.

El workflow `.github/workflows/quality.yml` reproduce los gates no productivos en pull requests y pushes a `main`.
Usa permisos de solo lectura, no recibe secretos y no contiene pasos de migración remota ni despliegue.
También ejecuta `pnpm audit:high`; los overrides de `esbuild`, `ws` y `yaml` deben retirarse cuando sus consumidores
declaren directamente versiones parcheadas compatibles.

Los tests que dependan de infraestructura remota deben documentarse y ejecutarse de manera controlada.
`docs/operations-completion-audit.md` mantiene la matriz de evidencia que separa lo demostrado localmente de los
gates que sólo pueden probarse en producción.

## Seguridad e integridad

- Aplicar mínimo privilegio a bindings y credenciales.
- Separar autenticación administrativa de autorización entre servicios mediante RPC privado.
- Limitar métodos, rutas, rangos de fechas, tamaños de payload y tiempos de espera.
- Mantener validación server-side aunque exista validación en frontend.
- Proyectar mediante allowlists runtime los DTOs privados antes de exponerlos al navegador.
- Usar migraciones aditivas antes de cambios destructivos.
- Evitar joins o inferencias por teléfono cuando exista una identidad de mensaje o recordatorio.
- Verificar mediante huella persistida que `PHONE_HASH_PEPPER` no cambió antes de derivar identidades.
- Exigir un bootstrap explícito y temporal para crear por primera vez la huella de `PHONE_HASH_PEPPER`; las
  operaciones normales sólo pueden verificarla.
- Leer sólo la configuración requerida por cada webhook para no perder eventos firmados por fallos no relacionados.
- Mantener consultas parametrizadas.
- No registrar cuerpos de webhooks, tokens ni datos personales.
- Documentar backups, restauración, rollback y safety holds.
- Evitar persistir mensajes de error externos sin sanitización.
- Responder exitosamente a webhooks únicamente después de completar la persistencia requerida.
- Definir estados monotónicos, precedencia de respuestas y recuperación de operaciones estancadas.

## Contratos definidos en Fase 0A y 0B

### Identidad del turno

La identidad operativa aplicada es una ocurrencia concreta:

```text
calendar_event_id + event_start_at
```

La política cubre:

- cambio de horario;
- cambio de teléfono;
- cambio de plantilla;
- cancelación y recreación;
- reenvío manual.

El índice único de `0008_single_reminder_per_occurrence.sql` impide duplicados por cambios de teléfono o plantilla.
Una reprogramación crea otra ocurrencia y requiere revisión manual si el recordatorio anterior ya fue enviado.

### Estados de entrega

Los estados deben avanzar de forma monotónica. Un webhook tardío no puede reemplazar un estado más avanzado.
Los fallos, reintentos y operaciones `sending` estancadas deben tener una política explícita.

### Respuestas

La correlación debe utilizar la referencia al mensaje original y validar la identidad operativa del destinatario.
Debe definirse precedencia para respuestas posteriores, por ejemplo una ausencia informada después de confirmar.

### Entrega durable

Debe definirse cómo se tratan:

- fallos D1 durante webhooks;
- respuestas exitosas del proveedor con persistencia local fallida;
- mensajes de Queue sin reintentos;
- mensajes `sending` estancados;
- eventos duplicados.

## Política de retención

Se establecieron plazos explícitos para:

- ejecuciones de recordatorios;
- estados y errores de mensajes;
- respuestas operativas;
- opt-outs, que deben conservarse mientras sean necesarios para respetar la baja.

La limpieza diaria transaccional preserva opt-outs, safety holds, mensajes activos y respuestas ligadas a mensajes
todavía retenidos. No elimina información requerida para evitar envíos indebidos.

## Criterio para considerar adecuada la arquitectura

La arquitectura será adecuada si:

- mantiene un único repositorio con módulos y despliegues claramente delimitados;
- permite sumar el tablero sin duplicar acceso a Google Calendar;
- preserva las invariantes actuales;
- correlaciona respuestas sin inferencias inseguras;
- mantiene las rutas administrativas protegidas en dos capas;
- permite desplegar cada fase de forma independiente;
- conserva tests, documentación operativa y rollback verificable;
- evita introducir almacenamiento clínico o exposición adicional de datos.
