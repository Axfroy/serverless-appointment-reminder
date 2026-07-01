# Admin seguro para enlaces de admisión

## Objetivo

El flujo de admisión permite que la profesional genere enlaces únicos para pacientes/familias cuyo inicio de terapia ya fue confirmado. El formulario es administrativo: datos de contacto, datos mínimos del paciente y facturación condicional. No debe usarse para historia clínica, diagnóstico, medicación, archivos ni urgencias.

## Arquitectura

- `/admin/`: inicio del panel privado, protegido por Cloudflare Access y sin tracking.
- `/admin/admisiones/`: herramienta privada para crear, listar y revocar enlaces.
- `/api/admin/*`: APIs privadas para crear, listar y revocar enlaces. Además de Cloudflare Access, validan el email permitido en backend. Las mutaciones exigen mismo origen y la cabecera administrativa acordada con el cliente.
- `/inicio-terapia/`: página no indexable que lee el token desde `#t=TOKEN`, lo quita de la barra de direcciones y habilita el formulario solo si el token está vigente.
- `/api/intake/*`: APIs públicas de validación/envío. Requieren same-origin, token válido, Turnstile y validación server-side.
- `INTAKE_DB`: D1 guarda solo metadatos del enlace y auditoría mínima; no guarda el contenido enviado por el formulario.
- `EMAIL_SERVICE`: el envío final se hace por email de texto plano a la profesional.

## Seguridad

- Los tokens se generan con 32 bytes aleatorios y se muestran una sola vez.
- D1 guarda solo `token_hash`, calculado con HMAC-SHA-256 y `INTAKE_TOKEN_PEPPER`.
- Crear y revocar requieren mismo origen y `X-Appointment-Reminders-Admin-Request: 1`; la cabecera no es un secreto, pero evita mutaciones cross-origin simples y vuelve explícito el contrato.
- La revocación acepta únicamente identificadores UUID v4 generados por la aplicación antes de consultar D1.
- Estados de enlace: `pending`, `locked`, `submitted`, `revoked`.
- La expiración por defecto es de 14 días y el máximo permitido es de 30 días.
- `locked_until` con fecha representa una validación temporal previa al envío; `locked_until = NULL` representa una
  entrega externa iniciada o ambigua que nunca se reabre automáticamente.
- Una vez iniciado el llamado externo, ningún error reabre automáticamente el enlace: incluso un `500` puede ser
  ambiguo. Sólo la confirmación exitosa más la persistencia D1 lo lleva a `submitted`; cualquier otro resultado queda
  bloqueado para revisión y no puede reenviar datos.
- Revocar sólo puede actuar sobre enlaces `pending` o locks temporales ya vencidos; nunca interrumpe una entrega activa
  ni una entrega ambigua.
- `/admin/*`, `/inicio-terapia` y APIs sensibles usan `Cache-Control: no-store`.
- `/admin/*` e `/inicio-terapia` usan modo privado: `noindex`, `nofollow`, `no-referrer`, sin canonical, Open Graph,
  Twitter cards, sitemap ni conexiones de tracking.
- `/admin/*` aplica una CSP específica con `frame-ancestors 'none'` y conexiones limitadas al mismo origen.
- El middleware raíz `functions/_middleware.ts` aplica `requireAdminAccess` tanto al HTML estático `/admin/*` como
  a `/api/admin/*`; `public/_routes.json` limita esa ejecución a rutas administrativas y APIs reales.
- `requireAdminAccess` aplica los headers privados directamente a toda respuesta administrativa; `_headers` queda
  como defensa adicional para archivos estáticos.
- El bypass de desarrollo sólo funciona sobre `http://localhost` o `http://127.0.0.1` cuando `CF_PAGES` no indica un
  entorno Pages; un hostname local por sí solo no habilita acceso.
- `ADMIN_ALLOWED_EMAILS` es obligatorio y falla cerrado: si falta, está vacío o sólo contiene direcciones inválidas,
  el panel responde como configuración no disponible y no recupera una allowlist hardcodeada.
- Los cuerpos JSON se leen como streams con límites de bytes reales, incluso si falta `Content-Length`.
- El listado administrativo selecciona en D1 y entrega al navegador sólo los campos que usa la interfaz; no expone
  hashes de tokens, marcas de auditoría ni la identidad de quien revocó un enlace.
- No se envían datos personales ni tokens a GA/GTM; estas páginas usan `enableTracking={false}`.

## Configuración Cloudflare

1. Crear una aplicación Cloudflare Access self-hosted para `ejemplo.com/admin*`, `ejemplo.com/api/admin*`, `www.ejemplo.com/admin*` y `www.ejemplo.com/api/admin*`.
2. Configurar One-time PIN como proveedor de identidad.
3. Permitir solo `contacto@ejemplo.com` e `admin@ejemplo.com`.
4. Configurar variables/secrets en Pages:
   - `CF_ACCESS_DOMAIN`
   - `CF_ACCESS_AUD`
   - `ADMIN_ALLOWED_EMAILS`
   - `INTAKE_TOKEN_PEPPER`
   - `TURNSTILE_SECRET_KEY`
5. Crear y bindear D1 como `INTAKE_DB`, separando producción y preview.
6. Aplicar `migrations/0001_intake_links.sql`.

## Operación

- Crear enlaces desde `/admin/admisiones/` con una referencia administrativa breve.
- Copiar el link completo al momento de crearlo; el token no se vuelve a mostrar.
- Revocar enlaces pendientes si se compartieron por error o ya no corresponden.
- Si una familia necesita corregir datos, generar un nuevo enlace.
- Ver el runbook operativo en `docs/admin-intake-runbook.md`.
