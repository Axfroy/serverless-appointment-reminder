# Configuración de Google Analytics & GTM

## Estado Actual

✅ **GA4 configurado**: `G-NMKZGQ7HS0`
✅ **Google Tag Manager**: `GTM-TQMJ4W86`
✅ **Google Search Console**: ejemplo.com

## Integraciones Implementadas

### 1. Google Analytics 4 (GA4)

- Script de GA4 agregado en `BaseLayout.astro` (head) **solo como fallback cuando GTM no está configurado**
- Tracking automático de pageviews y sesiones
- Eventos de conversión disponibles

### 2. Google Tag Manager (GTM)

- Script GTM agregado en `BaseLayout.astro` (head)
- Fallback noscript en body
- Listo para mapear eventos desde GA4

### 3. Tracking de Formulario de Contacto

- **Evento**: `form_submission`
- **Categoría**: `contact`
- **Datos capturados**: sin datos personales (evento agregado)
- Se dispara al envío exitoso del formulario

## Próximos Pasos en Google Console

### 1. Validar GA4 está recibiendo datos

1. Ve a [Google Analytics Console](https://analytics.google.com)
2. Selecciona la propiedad `ejemplo.com`
3. Ve a **Informes > Tiempo real**
4. Verificar que ves active users

### 2. Configurar Conversiones en GA4

1. Ve a **Admin > Conversiones**
2. Crea una conversión llamada **Contact Form Submission**
   - Tipo: Evento
   - Nombre del evento: `form_submission`
   - Valor de conversión: Dejar vacío o poner 1

### 3. Crear Audiencias en GA4

Para segmentación futura (opcional):

1. Ve a **Admin > Audiencias**
2. Crea audiencia para "Form Submitters"
   - Filtro: Evento = `form_submission`

### 4. Verificar GTM está funcionando

1. Ve a [Google Tag Manager Console](https://tagmanager.google.com)
2. Selecciona contenedor `GTM-TQMJ4W86`
3. Haz clic en **Vista previa** para ver eventos en tiempo real
4. Visita tu sitio y valida que aparecen eventos

### 5. Crear Variables en GTM (opcional pero recomendado)

Si querés ampliar medición:

1. En GTM, ve a **Variables > Variables definidas por el usuario**
2. Crea variable tipo "Datalayer Variable":
   - Nombre: `Event Category`
   - Nombre de clave: `event_category`
3. Repetí para `event_label`

### 6. Crear Etiquetas de Evento en GTM

Para mapear eventos personalizados (opcional):

1. Ve a **Etiquetas > Nueva**
2. Tipo: Google Analytics: Event
3. Configuración:
   - Nombre del evento: `form_submission`
   - Parámetros (agregar):
     - `event_category`: `{{Event Category}}`
     - `event_label`: `{{Event Label}}`
4. Activador: Evento personalizado = `form_submission`

## Archivo de Configuración

Las variables de entorno están en `.env.example`:

```env
PUBLIC_GOOGLE_ANALYTICS_ID=G-NMKZGQ7HS0
PUBLIC_GOOGLE_TAG_MANAGER_ID=GTM-TQMJ4W86
```

**Importante**: Asegúrate de que estas variables también estén en tu archivo `.env` local.

## Módulo de Tracking (src/utils/gtag.ts)

Funciones disponibles para trackear otros eventos:

```typescript
// Envío de formulario (ya integrado)
trackFormSubmission();

// Errores de validación
trackFormError(fieldName, errorMessage);

// Interacción con campos
trackFormInteraction(fieldName);

// Navegación a secciones
trackSectionNavigation(sectionId);

// Clicks en enlaces externos
trackExternalLink(label, url);

// Apertura de modales
trackModalOpen(modalName);
```

## Verificación de Datos

### En GA4:

- Informes > Tiempo real → ver usuarios activos
- Informes > Ciclo de vida > Conversiones → ver form_submission

### En GTM Preview:

- Modo de vista previa activado (esquina inferior derecha)
- Visita el sitio y verifica que aparecen eventos en la consola

## Troubleshooting

### "No veo datos en GA4"

1. Verifica que `PUBLIC_GOOGLE_ANALYTICS_ID` esté en `.env`
2. Abre DevTools > Console, no debería haber errores
3. Espera 24-48h para que GA4 procese datos iniciales

### "GTM no dispara eventos"

1. Verifica `PUBLIC_GOOGLE_TAG_MANAGER_ID` en `.env`
2. En GTM: activa modo vista previa
3. Abre tu sitio en incógnito y verifica eventos

### "Conversión no se registra"

1. Crea manualmente la conversión en GA4
2. Verifica que el evento sea `form_submission` (exactamente)
3. Espera a que GA4 procese (puede tardar horas)

## Recursos

- [GA4 Documentation](https://support.google.com/analytics/answer/10089681)
- [GTM Documentation](https://support.google.com/tagmanager/answer/6103696)
- [Custom Events in GA4](https://support.google.com/analytics/answer/9322688)
