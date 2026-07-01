# Diagrama de secuencia: tablero privado de turnos

Este diagrama resume cómo el panel administrativo consulta turnos próximos y cruza información de Google Calendar con los estados operativos guardados en `REMINDERS_DB`.

```mermaid
sequenceDiagram
  autonumber

  actor Admin as Profesional / Admin

  participant Browser as Navegador
  participant Pages as Cloudflare Pages
  participant Access as Cloudflare Access
  participant AdminAPI as Pages Function /api/admin/appointments
  participant RPC as Service Binding REMINDERS_OPERATIONS
  participant Worker as Worker whatsapp-reminders
  participant Calendar as Google Calendar
  participant DB as D1 REMINDERS_DB

  rect rgb(235, 245, 255)
    Note over Admin,Access: Acceso privado al tablero

    Admin->>Browser: Abre /admin/turnos/
    Browser->>Pages: GET /admin/turnos/
    Pages->>Access: Valida sesión de Cloudflare Access
    Access-->>Pages: JWT con email autenticado
    Pages->>Pages: Valida ADMIN_ALLOWED_EMAILS

    alt Usuario no autorizado
      Pages-->>Browser: 401, 403 o 503
      Browser-->>Admin: No muestra el panel
    else Usuario autorizado
      Pages-->>Browser: HTML privado no-store y noindex
      Browser-->>Admin: Renderiza shell del tablero
    end
  end

  rect rgb(245, 255, 250)
    Note over Browser,DB: Consulta operativa de turnos

    Browser->>AdminAPI: GET /api/admin/appointments
    AdminAPI->>AdminAPI: Verifica adminEmail desde middleware
    AdminAPI->>AdminAPI: Parsea rango o usa rango default

    alt Rango inválido
      AdminAPI-->>Browser: 400 rango inválido
    else Rango válido
      AdminAPI->>RPC: listAppointments(range) con timeout
      RPC->>Worker: Ejecuta RemindersOperations.listAppointments

      Worker->>Worker: Valida configuración operativa
      Worker->>DB: Verifica identidad de PHONE_HASH_PEPPER
      Worker->>Calendar: Solicita access token
      Worker->>Calendar: Consulta eventos del rango
      Calendar-->>Worker: Eventos de turnos

      Worker->>DB: Consulta reminder_messages del rango
      Worker->>DB: Consulta reminder_replies correlacionadas
      Worker->>DB: Consulta safety hold activo

      Worker->>Worker: Cruza eventos con mensajes por ocurrencia
      Worker->>Worker: Valida metadata WA_PHONE y WA_NAME
      Worker->>Worker: Detecta cambios de destinatario
      Worker->>Worker: Deriva estado de entrega
      Worker->>Worker: Deriva estado de respuesta
      Worker->>Worker: Calcula requires_attention

      Worker-->>RPC: AppointmentListResponse mínimo
      RPC-->>AdminAPI: Respuesta RPC
      AdminAPI->>AdminAPI: Proyecta y valida DTO público

      alt RPC, Calendar o D1 fallan
        AdminAPI-->>Browser: 502 genérico
      else Respuesta válida
        AdminAPI-->>Browser: 200 JSON sin teléfono ni descripción completa
        Browser-->>Admin: Muestra turnos, estados, filtros y alertas
      end
    end
  end
```

## Información que muestra el tablero

- Nombre operativo tomado de `WA_NAME`.
- Fecha y hora del turno.
- Estado de entrega del recordatorio.
- Estado de respuesta correlacionada.
- Estado de integridad del evento.
- Señal de atención administrativa.
- Señales globales de automatización y safety hold.

## Información que no expone

- Teléfono completo.
- Descripción completa del evento de Calendar.
- Texto libre de conversaciones.
- Diagnósticos, motivos de consulta o información clínica.
- IDs internos del proveedor, hashes o secretos.
- Razón interna del safety hold.

## Decisiones relevantes

- El navegador no llama directamente al Worker de recordatorios.
- Pages consulta al Worker mediante un Service Binding RPC privado.
- El Worker no expone una ruta HTTP pública para esta operación administrativa.
- Google Calendar sigue siendo la fuente de verdad del turno.
- `REMINDERS_DB` aporta únicamente estados operativos y respuestas correlacionadas.
- Una respuesta ambigua nunca modifica el estado visible del turno.
- Si el teléfono del evento cambió respecto del recordatorio guardado, el tablero muestra revisión manual.
