# Despliegue automático de Workers

## Alcance

`.github/workflows/deploy-workers.yml` se ejecuta únicamente ante pushes a `main`. Primero valida el commit completo
con `pnpm release:check` y luego publica sólo los Workers afectados:

| Cambio                                                                                                       | Recordatorios | Email |
| ------------------------------------------------------------------------------------------------------------ | ------------- | ----- |
| `workers/whatsapp-reminders/**`                                                                              | Sí            | No    |
| `workers/email-service/**`                                                                                   | No            | Sí    |
| `src/utils/appointments.ts`, `src/utils/reminder-operational-status.ts` o `scripts/operations-preflight.mjs` | Sí            | No    |
| `package.json`, lockfile, workspace o `tsconfig.json`                                                        | Sí            | Sí    |

Los pull requests no despliegan. La concurrencia no cancela una publicación en curso.

## Configuración de GitHub

Crear estos Environments sin reglas de aprobación manual:

- `production-whatsapp`
- `production-email`

Guardar en cada Environment los secrets `CLOUDFLARE_ACCOUNT_ID` y `CLOUDFLARE_API_TOKEN`. Usar un token diferente
por Environment, con el menor alcance que permita Cloudflare para desplegar el Worker correspondiente. El token de
recordatorios también necesita leer deployments y consultar las migraciones de su D1; el de email no necesita acceso
a D1.

No guardar estos valores como secrets generales del repositorio. Así, cada job recibe únicamente las credenciales
del recurso que administra.

## Comportamiento de recordatorios

Antes de publicar, `scripts/worker-deployment.mjs` exige un `/health` operativo, registra la versión activa y verifica
que no haya migraciones D1 pendientes. El deploy usa `--strict`, `--keep-vars` y vuelve a declarar con sus valores
actuales `REMINDER_AUTOMATION_ENABLED` y `REMINDER_RETENTION_ENABLED`.

Después confirma que Cloudflare activó una versión nueva y espera hasta un minuto por `/health`. Deben conservarse
`provider`, identidad del pepper, restricción al teléfono de prueba y ambas compuertas. Si algo cambia o la salud
falla, restaura la versión anterior, comprueba que quedó activa y hace fallar el workflow.

Una migración pendiente bloquea la publicación sin modificar producción. Debe aplicarse mediante el despliegue
controlado de `docs/whatsapp-reminders-runbook.md` y recién después volver a integrar o reejecutar el workflow.

## Comportamiento de email

El Worker de email no tiene un endpoint público y no se envían correos como smoke test. El pipeline registra la
versión activa, hace el deploy estricto y consulta deployments hasta observar una versión nueva. Si no aparece,
restaura la versión anterior y verifica la restauración.

## Cloudflare Pages

Pages sigue conectado a GitHub. En **Workers & Pages > appointment-reminders-landing > Settings > Build > Build watch paths**,
configurar rutas incluidas para el sitio y Functions:

```text
src/*
public/*
functions/*
astro.config.mjs
package.json
pnpm-lock.yaml
pnpm-workspace.yaml
tsconfig.json
```

Configurar como rutas excluidas:

```text
workers/*
docs/*
tests/*
.github/*
scripts/*
README.md
NEXT_STEPS.md
NEXT-AGENT-CONTEXT.txt
PROJECT_CONTEXT.md
```

Los archivos compartidos quedan incluidos deliberadamente porque pueden afectar el build de Pages. Confirmar con un
PR de prueba que un cambio exclusivo bajo `workers/*` no crea un deployment de `appointment-reminders-landing`.

## Diagnóstico

1. Abrir la ejecución **Deploy changed Workers** en GitHub Actions.
2. Si falla **Validate release candidate**, corregir el commit; ningún deploy comenzó.
3. Si recordatorios informa migraciones pendientes, seguir el runbook y no forzar el job.
4. Si aparece un rollback, revisar el error original y confirmar en Cloudflare que la versión anterior recibe 100 %
   del tráfico.
5. No reejecutar un job de deploy hasta entender si el commit ya quedó activo; la automatización es idempotente en
   compuertas, pero cada deploy crea una versión nueva.
