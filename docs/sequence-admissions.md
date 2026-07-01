# Diagrama de secuencia: admisiones

Este diagrama resume el flujo privado de creación de enlaces de admisión y la carga del formulario mediante token único.

```mermaid
sequenceDiagram
  autonumber

  actor Admin as Profesional / Admin
  actor Familia as Familia / Paciente

  participant Sitio as Astro / Navegador
  participant Pages as Cloudflare Pages Functions
  participant Access as Cloudflare Access
  participant IntakeDB as D1 INTAKE_DB
  participant EmailWorker as Worker Email Service
  participant Email as Cloudflare Email

  rect rgb(235, 245, 255)
    Note over Admin,IntakeDB: Creación privada del enlace de admisión

    Admin->>Sitio: Ingresa a /admin/admisiones/
    Sitio->>Pages: GET /admin/admisiones/
    Pages->>Access: Valida Cloudflare Access
    Access-->>Pages: Email autenticado
    Pages->>Pages: Valida ADMIN_ALLOWED_EMAILS

    alt Admin no autorizado
      Pages-->>Sitio: 401 / 403 / 503
    else Admin autorizado
      Pages-->>Sitio: Panel privado no-store / noindex

      Admin->>Sitio: Crea enlace de admisión
      Sitio->>Pages: POST /api/admin/intake-links
      Pages->>Pages: Valida same-origin y header administrativo
      Pages->>Pages: Genera token único
      Pages->>Pages: Calcula token_hash con INTAKE_TOKEN_PEPPER
      Pages->>IntakeDB: Guarda link status pending
      IntakeDB-->>Pages: Link creado
      Pages-->>Sitio: Devuelve /inicio-terapia/#t=TOKEN
      Sitio-->>Admin: Muestra URL una sola vez
    end
  end

  rect rgb(240, 255, 240)
    Note over Familia,Email: Carga del formulario de inicio de terapia

    Familia->>Sitio: Abre /inicio-terapia/#t=TOKEN
    Sitio->>Sitio: Lee token y lo elimina de la URL visible
    Sitio->>Pages: POST /api/intake/validate-token

    Pages->>Pages: Valida formato del token
    Pages->>Pages: Calcula token_hash
    Pages->>IntakeDB: Busca link por token_hash

    alt Token inválido, vencido, revocado o usado
      IntakeDB-->>Pages: No disponible
      Pages-->>Sitio: 404 / 409 / 410
      Sitio-->>Familia: Muestra enlace no disponible
    else Token vigente
      IntakeDB-->>Pages: Link pendiente
      Pages-->>Sitio: 200 OK
      Sitio-->>Familia: Habilita formulario

      Familia->>Sitio: Envía formulario
      Sitio->>Pages: POST /api/intake/submit
      Pages->>Pages: Valida same-origin, campos, honeypot y Turnstile
      Pages->>IntakeDB: Bloquea link temporalmente

      alt No puede bloquear link
        Pages-->>Sitio: Error de disponibilidad
      else Link bloqueado
        Pages->>IntakeDB: Reclama entrega del link
        Pages->>EmailWorker: POST /send con datos administrativos
        EmailWorker->>Email: Envía email a profesional

        alt Email enviado y persistencia OK
          Email-->>EmailWorker: OK
          EmailWorker-->>Pages: 200
          Pages->>IntakeDB: Marca link como submitted
          Pages-->>Sitio: 200 OK
          Sitio-->>Familia: Muestra confirmación
        else Falla o resultado ambiguo
          Pages-->>Sitio: Error / revisar envío
          Note over IntakeDB: El link no se reabre automáticamente para evitar duplicados
        end
      end
    end
  end
```
