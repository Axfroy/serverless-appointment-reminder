# Serverless Appointment Reminders

Plataforma web + automatización serverless para la gestión de turnos de un consultorio. Combina un sitio público,
un panel administrativo privado y un sistema de recordatorios automáticos por WhatsApp, todo sobre el edge de
Cloudflare.

> Pieza de portfolio técnico. El contenido, los datos de contacto y la identidad son ficticios; el foco está en la
> arquitectura, la automatización y la calidad de ingeniería.

## Arquitectura

El sistema está dividido en cuatro dominios principales:

- **Sitio público y contacto**: Astro, Cloudflare Pages Functions, Turnstile y un Worker privado de email.
- **Panel administrativo**: rutas privadas protegidas con Cloudflare Access y whitelist backend.
- **Admisiones**: generación de enlaces únicos, tokens opacos, persistencia mínima en D1 y envío administrativo por email.
- **Recordatorios WhatsApp**: cron, Google Calendar, D1, Cloudflare Queues, YCloud/Meta webhooks y tablero operativo privado.

![Arquitectura serverless del sistema](docs/assets/arquitectura-serverless-turnos.png)

La documentación técnica detallada se separa por flujo:

- [Diagrama de admisiones](docs/sequence-admissions.md)
- [Diagrama de recordatorios WhatsApp](docs/sequence-whatsapp-reminders.md)
- [Diagrama del tablero privado](docs/sequence-admin-dashboard.md)

## Stack

- **Astro 6** con renderizado estático + Cloudflare Pages Functions para los endpoints.
- **TypeScript estricto** en todo el código (sitio, functions y workers).
- **Tailwind CSS v4** para el sistema de estilos.
- **Cloudflare Pages / Workers / D1**: hosting, lógica serverless y base de datos SQLite distribuida.

## Features técnicas destacables

- **Recordatorios automáticos por WhatsApp**: integración con la API oficial de WhatsApp de Meta (Cloud API). Los
  envíos se desacoplan mediante **Cloudflare Queues** y los estados de entrega/respuesta se procesan vía **webhooks**
  firmados, con reintentos y cola de mensajes fallidos (DLQ). El dominio del worker está separado por
  responsabilidad (Calendar, Queue, providers, webhooks, RPC y D1).
- **Panel administrativo protegido con Cloudflare Access**: rutas privadas detrás de Access + allowlist en backend,
  fuera del sitemap, sin tracking y con respuestas `no-store`. Incluye tablero de turnos y administración de enlaces
  de admisión de un solo uso (tokens).
- **CI/CD con deploy selectivo por componente**: los Workers se publican de forma automática e independiente desde
  `main`, desplegando únicamente el componente afectado por cada cambio. Los pull requests pasan los mismos gates de
  calidad en modo solo lectura, sin secretos.
- **Testing en capas**: pruebas **unitarias** de la lógica de workers y reglas operativas, **de integración** contra
  migraciones y contratos D1 sobre SQLite local, y **E2E** con Playwright sobre las rutas públicas y privadas.

## Requisitos

- Node.js 22
- pnpm 10

## Variables de entorno

Crear un archivo `.env` local:

```bash
PUBLIC_SITE_URL=https://tu-dominio.com
PUBLIC_TURNSTILE_SITE_KEY=tu_site_key_de_turnstile
TURNSTILE_SECRET_KEY=tu_turnstile_secret_key
```

`PUBLIC_SITE_URL` define:

- `astro.config.mjs -> site`
- canonical por defecto en el layout
- `SITE.url` para metadatos SEO

`PUBLIC_TURNSTILE_SITE_KEY` define:

- la clave pública del widget de Cloudflare Turnstile
- el widget que se inserta en el formulario debe estar configurado en modo invisible en Cloudflare

`TURNSTILE_SECRET_KEY` define:

- la clave secreta usada por `functions/api/contact.ts`
- nunca debe quedar hardcodeada en el código ni subirse al repo

## Scripts

- `pnpm dev`: desarrollo local
- `pnpm build`: build de producción
- `pnpm preview`: preview local de build
- `pnpm typecheck`: chequeo Astro/TypeScript
- `pnpm lint`: lint con ESLint (Astro + TS)
- `pnpm format`: formatea con Prettier
- `pnpm format:check`: valida formato
- `pnpm check`: typecheck + lint + format check
- `pnpm test:unit`: pruebas unitarias
- `pnpm test:integration`: migraciones y contratos D1 sobre SQLite local
- `pnpm test:e2e`: smoke e2e con Playwright
- `pnpm check:worker`: genera el bundle del Worker sin desplegarlo
- `pnpm validate`: ejecuta todos los gates locales anteriores y el build
- `pnpm release:check`: exige un árbol de publicación consolidado, rechaza vulnerabilidades altas y luego ejecuta
  `pnpm validate` con automatización y retención apagadas
- `pnpm release:activation`: valida deliberadamente automatización habilitada y retención apagada
- `pnpm release:retention-activation`: valida deliberadamente automatización y retención habilitadas

## Estructura

```text
src/
  assets/images/        # imágenes fuente locales (optimizadas por astro:assets)
  components/           # componentes presentacionales
  data/home.ts          # contenido tipado de home (SSOT)
  layouts/BaseLayout.astro
  pages/                # rutas públicas
  styles/global.css
  utils/                # constantes globales, tipos compartidos, SEO helpers
functions/              # Cloudflare Pages Functions públicas y administrativas
workers/
  email-service/        # envío privado de emails
  whatsapp-reminders/   # Calendar, Queue, WhatsApp, webhooks, RPC y D1 separados por dominio/operación
docs/                   # arquitectura y runbooks operativos
tests/e2e/              # smoke tests Playwright
tests/unit/             # tests unitarios de Workers y reglas operativas
```

## Rutas públicas

- `/`
- `/gracias`
- `/blog`
- `/privacidad`
- `/terminos`
- `/emergencias`

## Rutas privadas y operativas

- `/admin/`: inicio privado.
- `/admin/turnos/`: tablero operativo de turnos.
- `/admin/admisiones/`: administración de enlaces únicos.
- `/inicio-terapia/`: formulario administrativo mediante token.

Las rutas administrativas requieren Cloudflare Access y whitelist backend. Todas las rutas privadas están fuera del
sitemap, sin tracking y con respuestas `no-store`.

## Convenciones del proyecto

- Contenido de UI en `src/data/home.ts`, no hardcodeado dentro de componentes.
- `src/utils/constants.ts` solo para configuración global (`SITE`, branding).
- Imágenes clave locales en `src/assets/images` usando `astro:assets`.
- Política de fallback declarada en `src/data/home.ts` (`IMAGE_POLICY`) y placeholder en `public/images/fallback/placeholder.svg`.
- Formularios con nombres de campos y validaciones compartidas centralizadas.

## Despliegue

- El sitio estático y `functions/` se despliegan mediante Cloudflare Pages.
- Los Workers se despliegan automáticamente e independientemente desde `main` mediante
  `.github/workflows/deploy-workers.yml`: sólo se publica el componente afectado por el cambio.
- Bindings, secrets, migraciones y procedimientos operativos se documentan en `docs/`.
- `.github/workflows/quality.yml` define los mismos gates para pull requests y pushes a `main`, con permisos de solo
  lectura y sin desplegar ni usar secretos.
- `pnpm check:worker` realiza un dry-run estricto de los Workers de recordatorios y email.

La configuración, rollback y matriz de rutas del pipeline se documentan en
`docs/worker-deployment-pipeline.md`. Antes de integrar cambios:

```bash
pnpm validate
```

Para los recordatorios, seguir `docs/whatsapp-reminders-runbook.md` y
`docs/whatsapp-reminders-integrity.md`.

Para desplegar el tablero privado y su Service Binding RPC, seguir
`docs/admin-appointments-runbook.md`.
