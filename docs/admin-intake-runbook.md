# Runbook operativo del admin de admision

Este documento cubre operacion diaria, validaciones post-deploy e incidentes del flujo privado de enlaces de admision. La arquitectura tecnica vive en `docs/admin-intake-architecture.md`.

## Configuracion esperada

- Cloudflare Access protege:
  - `ejemplo.com/admin*`
  - `ejemplo.com/api/admin*`
  - `www.ejemplo.com/admin*`
  - `www.ejemplo.com/api/admin*`
- Metodo de login: Cloudflare Access One-time PIN.
- Policy: `Allow` solo por emails exactos.
- Emails permitidos:
  - `contacto@ejemplo.com`
  - `admin@ejemplo.com`
- Pages usa estos bindings, variables y secrets:
  - `INTAKE_DB`
  - `EMAIL_SERVICE`
  - `CF_ACCESS_DOMAIN`
  - `CF_ACCESS_AUD`
  - `ADMIN_ALLOWED_EMAILS`
  - `INTAKE_TOKEN_PEPPER`
  - `TURNSTILE_SECRET_KEY`
  - `PUBLIC_TURNSTILE_SITE_KEY`

No configurar `Everyone` ni una policy basada solo en `Login Method: One-time PIN`, porque eso permitiria que cualquier email con OTP valido llegue al panel.
`ADMIN_ALLOWED_EMAILS` es obligatorio y debe contener emails validos separados por coma. Si falta o queda vacio, el
backend falla cerrado y el panel no queda disponible.

## Checklist post-deploy

1. Abrir `https://ejemplo.com/admin/` en una ventana privada.
2. Confirmar que redirige a Cloudflare Access.
3. Ingresar con un email permitido y confirmar que llega el OTP.
4. Abrir **Admisiones** o `https://ejemplo.com/admin/admisiones/` y crear un enlace con una referencia
   administrativa breve.
5. Abrir el enlace generado en una ventana privada distinta.
6. Completar y enviar el formulario.
7. Confirmar que llega el email administrativo.
8. Volver al panel y confirmar que el enlace queda `submitted`.
9. Probar un email no permitido: no deberia recibir OTP ni ver el panel.
10. Abrir `https://ejemplo.com/api/admin/intake-links` sin sesion y confirmar que redirige a Access.
11. Confirmar que `/admin/`, `/admin/admisiones/` y `/admin/turnos/` responden con `Cache-Control: no-store`,
    `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` y una CSP con `frame-ancestors 'none'`.
12. Confirmar que el sitemap no contiene `/admin/` ni `/inicio-terapia/` y que `robots.txt` las bloquea.

El comportamiento esperado para un email fuera de la whitelist es que no reciba codigo. Cloudflare puede mostrar un mensaje generico para evitar revelar que emails tienen acceso.

Los headers privados deben verificarse sobre una sesion autorizada: Pages Functions los aplica desde
`requireAdminAccess`, no dependen solamente de `public/_headers`.

## Operacion diaria

- Crear enlaces solo para familias cuyo inicio de terapia ya fue confirmado.
- Usar referencias administrativas breves, sin diagnosticos ni detalles clinicos.
- Copiar el enlace completo en el momento de crearlo; el token no vuelve a mostrarse.
- Si una familia necesita corregir datos, crear un enlace nuevo.
- Si un enlace se compartio por error o ya no corresponde, revocarlo desde el panel.

## Consultas utiles en D1

Usar Cloudflare Dashboard -> D1 -> `appointment-reminders-intake-production` -> Console.

Ver ultimos enlaces:

```sql
SELECT id, status, reference_label, created_by_email, created_at, expires_at, submitted_at, revoked_at
FROM intake_links
ORDER BY created_at DESC
LIMIT 20;
```

Contar enlaces por estado:

```sql
SELECT status, COUNT(*) AS total
FROM intake_links
GROUP BY status
ORDER BY status;
```

Buscar una referencia:

```sql
SELECT id, status, reference_label, created_at, expires_at, submitted_at, revoked_at
FROM intake_links
WHERE reference_label LIKE '%Familia%'
ORDER BY created_at DESC;
```

No pegar tokens completos en consultas, tickets, chats ni logs.

## Backup y recuperacion

Antes de cambios de infraestructura o rotaciones, exportar D1:

```bash
npx wrangler d1 export appointment-reminders-intake-production --remote --output backups/appointment-reminders-intake-production-YYYY-MM-DD.sql
```

Notas:

- El export requiere una sesion/API token de Cloudflare con permisos sobre D1.
- No commitear exports si contienen auditoria operativa real.
- Cloudflare D1 tambien ofrece Time Travel para recuperacion punto-en-tiempo. Antes de restaurar, exportar el estado actual y anotar fecha, hora y motivo.

## Incidentes

### Enlace compartido con la persona equivocada

1. Revocar el enlace desde `/admin/admisiones/`.
2. Crear un enlace nuevo si corresponde.
3. Avisar por el mismo canal donde se envio el enlace original que el link anterior quedo sin efecto.
4. No intentar reutilizar el enlace viejo.

### Una familia necesita corregir datos

1. Crear un enlace nuevo.
2. Pedir que carguen nuevamente la informacion.
3. No modificar datos enviados por email; el sistema no guarda el contenido del formulario en D1.

### No llega el email administrativo

1. Revisar Pages Functions logs.
2. Revisar el Worker/binding `EMAIL_SERVICE`.
3. Confirmar que Turnstile no este fallando.
4. Si el panel muestra `Revisar envio`, no pedir un reintento: verificar primero el proveedor y el email recibido,
   porque el envio pudo haber sido aceptado aunque la confirmacion local fallara.
5. Un enlace en `Revisar envio` no se revoca ni se reabre automaticamente. Resolver el incidente y crear un enlace
   nuevo solamente si se confirma que hace falta otra carga.

### La profesional no puede entrar al admin

1. Confirmar que esta entrando a `https://ejemplo.com/admin/` o
   `https://ejemplo.com/admin/admisiones/`.
2. Confirmar que usa `contacto@ejemplo.com`.
3. Revisar spam/promociones por el OTP.
4. Revisar que la policy de Access mantenga el email permitido exacto.
5. Revisar que `CF_ACCESS_AUD` coincida con el `Application Audience (AUD) Tag`.
6. Revisar que `CF_ACCESS_DOMAIN` tenga el formato `https://<team>.cloudflareaccess.com`.
7. Si se cambiaron variables de Pages, hacer un redeploy.

### Un email no permitido intenta entrar

1. Confirmar que no ve el panel.
2. Confirmar que no recibe OTP.
3. Revisar Access logs si hay dudas.
4. No agregar el email salvo que sea una decision explicita de administracion.

### D1 no responde o el panel muestra error de configuracion

1. Revisar que el binding `INTAKE_DB` exista en Production.
2. Revisar que apunte a `appointment-reminders-intake-production`.
3. Ejecutar la consulta de conteo por estado para confirmar que la tabla existe.
4. Revisar Pages Functions logs.
5. Si el binding fue corregido, hacer redeploy.

### Rotar `INTAKE_TOKEN_PEPPER`

Impacto: los enlaces pendientes existentes dejan de validar, porque los tokens se buscan por HMAC. La rotacion debe tratarse como invalidacion de enlaces abiertos.

1. Exportar D1.
2. Listar enlaces `pending` y `locked`.
3. Revocar enlaces abiertos o registrar que quedaran inutilizables.
4. Cambiar `INTAKE_TOKEN_PEPPER` en Pages.
5. Hacer redeploy.
6. Crear enlaces nuevos para las familias que todavia deban cargar datos.
7. Probar happy path completo.

## Referencias

- Cloudflare Access One-time PIN: https://developers.cloudflare.com/cloudflare-one/identity/one-time-pin/
- Cloudflare Access policies: https://developers.cloudflare.com/cloudflare-one/access-controls/policies/
- Cloudflare D1 export: https://developers.cloudflare.com/d1/wrangler-commands/#d1-export
- Cloudflare D1 Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/
