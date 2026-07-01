# Auditoría de completitud de la plataforma operativa

Fecha de la evidencia local: 2026-06-14.

Este documento contrasta el objetivo de la plataforma con evidencia verificable. No reemplaza los runbooks ni
autoriza acciones productivas. Un requisito marcado como pendiente productivo no puede considerarse completado por
pruebas locales.

## Resultado actual

- La implementación local del Worker endurecido, correlación, modularización, RPC privado, API administrativa y
  tablero está completa y validada.
- El repositorio conserva automatización y retención apagadas.
- No se ejecutaron migraciones remotas, despliegues, cambios de secrets, commits ni publicaciones.
- `pnpm release:check` debe continuar fallando mientras existan archivos críticos fuera de `HEAD`.
- El objetivo completo permanece pendiente hasta consolidar el árbol y superar los gates productivos.

## Matriz de evidencia

| Requisito                             | Estado local        | Evidencia local autoritativa                                                                                                              | Evidencia productiva requerida                                                                |
| ------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Integridad del Worker                 | Validado            | `pnpm validate`; tests unitarios e integración; migraciones `0004` a `0009`; `docs/whatsapp-reminders-integrity.md`                       | Migraciones remotas, postchecks, `/health`, Queue/DLQ, cron, alertas y ensayo de restauración |
| Correlación confiable de respuestas   | Validado            | `tests/integration/whatsapp-reminders-d1.test.ts`; `db/reminder-replies.ts`; migraciones `0003` y `0007`                                  | Webhooks YCloud y rollback Meta controlados sobre D1 productivo                               |
| Modularización incremental            | Validado            | `tests/unit/reminders-architecture.test.ts`; módulos bajo `calendar/`, `db/`, `domain/`, `handlers/`, `jobs/`, `providers/` y `webhooks/` | Despliegue del Worker y observación controlada sin regresiones                                |
| API administrativa privada por RPC    | Validado            | `RemindersOperations`; `/api/admin/appointments`; proyección runtime; tests unitarios y E2E                                               | Service Binding `REMINDERS_OPERATIONS` y smoke test autenticado                               |
| Tablero privado de turnos             | Validado            | `/admin/turnos/`; estados operativos y causas cerradas; E2E mobile/desktop                                                                | Despliegue Pages y acceso real mediante Cloudflare Access                                     |
| Privacidad sin almacenamiento clínico | Validado localmente | texto libre descartado; D1 canónico; DTO allowlist; logs sanitizados; metadatos Calendar fail-closed                                      | Revisión de configuración, permisos, logs y datos reales durante rollout restringido          |
| Flujos existentes preservados         | Validado localmente | `pnpm validate`: sitio público, contacto, admisiones, Worker, integración y E2E                                                           | Smokes productivos de sitio, admisiones, email, páginas privadas y recordatorios              |
| Publicación coherente                 | Pendiente           | `preflight:publish` detecta cualquier archivo crítico fuera de `HEAD`                                                                     | Commit/PR completo, CI verde y `pnpm release:check` sobre el `HEAD` exacto                    |

## Evidencia local reproducible

Ejecutar sobre el árbol local:

```powershell
pnpm validate
pnpm audit:high
git diff --check
```

La verificación local más reciente pasó con:

- 80 pruebas unitarias;
- 29 pruebas de integración;
- 71 pruebas E2E;
- typecheck, lint y formato;
- build de Astro;
- dry-run de Wrangler con `REMINDER_AUTOMATION_ENABLED=false` y `REMINDER_RETENTION_ENABLED=false`;
- ninguna vulnerabilidad conocida reportada por `pnpm audit:high`.

Después de consolidar todos los archivos críticos en `HEAD`, ejecutar:

```powershell
pnpm release:check
```

Antes de la consolidación, el fallo de `preflight:publish` es el resultado correcto.

## Criterios de detención

Detener el rollout y conservar ambas compuertas apagadas ante cualquiera de estas condiciones:

- `pnpm release:check` no pasa sobre el commit exacto;
- existen ocurrencias históricas duplicadas;
- algún postcheck de migración devuelve filas inesperadas;
- `phone_hash_identity_ok` no es `true`;
- el tablero muestra metadatos inválidos o duplicados para el rango del próximo discovery;
- el Service Binding apunta a un Worker distinto del esperado;
- Cloudflare Access o la allowlist backend no rechazan una identidad no autorizada;
- Queue, DLQ, proveedor y D1 no pueden reconciliarse;
- aparece un safety hold o un estado `sending` ambiguo sin resolver.

## Gates restantes

La secuencia productiva autorizada vive exclusivamente en:

- `docs/whatsapp-reminders-runbook.md`;
- `docs/whatsapp-reminders-integrity.md`;
- `docs/admin-appointments-runbook.md`;
- `NEXT_STEPS.md`.

La implementación local no prueba por sí sola configuración de Cloudflare Access, secrets, Service Bindings,
recursos Queue/DLQ, alertas, estado de D1 remoto ni comportamiento real de YCloud/Meta.
