# Diagrama de secuencia: recordatorios WhatsApp

Este diagrama resume el flujo de recordatorios automáticos por WhatsApp: discovery desde Google Calendar, persistencia en D1, desacople mediante Queue, envío por proveedor y procesamiento de webhooks.

```mermaid
sequenceDiagram
  autonumber

  actor Paciente as Paciente
  participant Cron as Cloudflare Cron
  participant Worker as Worker whatsapp-reminders
  participant Calendar as Google Calendar
  participant DB as D1 REMINDERS_DB
  participant Queue as Cloudflare Queue
  participant DLQ as Dead Letter Queue
  participant Provider as YCloud o Meta WhatsApp

  rect rgb(255, 250, 235)
    Note over Cron,Queue: Discovery diario de turnos y encolado de recordatorios

    Cron->>Worker: Ejecuta scheduled cron diario
    Worker->>Worker: Verifica REMINDER_AUTOMATION_ENABLED

    alt Automatización deshabilitada
      Worker-->>Worker: No consulta Calendar ni encola mensajes
    else Automatización habilitada
      Worker->>DB: Verifica identidad de PHONE_HASH_PEPPER
      Worker->>DB: Crea reminder_run
      Worker->>DB: Verifica safety hold activo

      alt Safety hold activo
        Worker->>DB: Finaliza reminder_run como held
      else Sin safety hold
        Worker->>Calendar: Solicita access token
        Worker->>Calendar: Consulta eventos del rango objetivo
        Calendar-->>Worker: Eventos del calendario

        loop Por cada evento
          Worker->>Worker: Descarta eventos cancelados o incompletos
          Worker->>Worker: Extrae WA_PHONE y WA_NAME desde la descripción
          Worker->>Worker: Valida teléfono, nombre operativo y metadata duplicada
          Worker->>DB: Verifica opt-out y duplicado por ocurrencia

          alt Evento inválido, duplicado u opt-out
            Worker-->>Worker: Omite evento
          else Evento válido
            Worker->>Worker: Genera reminder_id
            Worker->>Worker: Construye payload privado de Queue
            Worker->>Worker: Calcula queue_payload_hash
            Worker->>DB: Inserta reminder_messages en estado queued
            Worker->>Queue: Encola mensaje con delay
          end
        end

        Worker->>DB: Finaliza reminder_run como completed
      end
    end
  end

  rect rgb(245, 255, 250)
    Note over Queue,Provider: Envío desacoplado por Queue

    Queue->>Worker: Entrega mensaje encolado
    Worker->>Worker: Valida estructura runtime del payload
    Worker->>DB: Busca reminder por reminder_id

    alt Reminder inexistente
      Worker->>DB: Crea safety hold
      Worker-->>Queue: Finaliza sin enviar
    else Reminder encontrado
      Worker->>Worker: Verifica que el estado sea queued

      alt Estado distinto de queued
        Worker-->>Queue: Finaliza de forma idempotente
      else Estado queued
        Worker->>Worker: Revalida automatización activa
        Worker->>DB: Verifica identidad de PHONE_HASH_PEPPER
        Worker->>Worker: Compara payload contra D1
        Worker->>DB: Revalida safety hold y opt-out

        alt Validación falla
          Worker->>DB: Marca skipped o crea safety hold
          Worker-->>Queue: Finaliza sin enviar
        else Validación OK
          Worker->>DB: Claim atómico de queued a sending
          Worker->>Provider: Envía template WhatsApp

          alt Proveedor rechaza el envío
            Provider-->>Worker: Error clasificado
            Worker->>DB: Marca failed con código operativo
            opt Error fatal
              Worker->>DB: Crea safety hold
            end
          else Proveedor acepta el envío
            Provider-->>Worker: providerMessageId
            Worker->>DB: Guarda providerMessageId
            Note over DB: Meta puede quedar en sent y YCloud queda en sending hasta webhook
          end
        end
      end
    end
  end

  rect rgb(250, 240, 255)
    Note over Provider,DB: Webhooks de entrega y respuestas

    Provider->>Worker: POST /webhooks/ycloud o /webhooks/meta
    Worker->>Worker: Valida tamaño máximo del body
    Worker->>Worker: Verifica firma del proveedor
    Worker->>Worker: Parsea y valida estructura del payload

    alt Webhook inválido
      Worker-->>Provider: 400, 403 o 413
    else Webhook válido
      alt Evento de entrega
        Worker->>Worker: Normaliza estado del proveedor
        Worker->>DB: Actualiza sent, delivered, read o failed
        Worker-->>Provider: 200 después de persistir
      else Mensaje entrante
        Paciente-->>Provider: Confirmo, No puedo asistir o Baja
        Worker->>Worker: Reconoce respuesta operativa
        Worker->>DB: Busca correlación por mensaje citado y phone_hash

        alt Respuesta correlacionada
          Worker->>DB: Guarda reply con reminder_id
        else Respuesta ambigua
          Worker->>DB: Guarda reply sin reminder_id
          Note over DB: No modifica el estado visible del turno
        end

        opt Respuesta de baja
          Worker->>DB: Registra opt-out
        end

        Worker-->>Provider: 200 después de procesar
      end
    end
  end

  rect rgb(255, 240, 240)
    Note over Queue,DLQ: Cuarentena ante fallos no resueltos

    Queue->>DLQ: Envía mensaje fallido a DLQ
    DLQ->>Worker: Entrega payload al consumer de cuarentena
    Worker->>Worker: Valida estructura del payload

    alt Payload inválido
      Worker->>DB: Crea safety hold genérico
    else Payload válido
      Worker->>DB: Registra incidente queue_quarantine
      Worker->>DB: Marca failed si todavía estaba queued
      Worker->>DB: Crea safety hold
    end

    Note over Worker,DLQ: La DLQ nunca reintenta el envío al proveedor
  end
```

## Decisiones relevantes

- El cron diario no envía mensajes directamente: descubre eventos, valida condiciones operativas, persiste en D1 y recién después encola.
- Google Calendar es la fuente de verdad para fecha, horario y existencia del turno.
- `REMINDERS_DB` guarda estados operativos, entregas, respuestas reconocidas, opt-outs, safety holds e incidentes mínimos.
- La Queue desacopla el discovery del envío real.
- Antes de enviar, el consumer vuelve a validar automatización, safety hold, opt-out e integridad del payload.
- Los mensajes libres recibidos por WhatsApp se descartan y no se persisten.
- Las respuestas solo impactan el tablero si pueden correlacionarse por referencia del mensaje original y `phone_hash`.
- La DLQ no reenvía mensajes: solo cuarentena, registra incidente y activa safety hold.
