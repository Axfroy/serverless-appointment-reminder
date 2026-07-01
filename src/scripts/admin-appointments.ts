import type {
  AppointmentDeliveryStatus,
  AppointmentListResponse,
  AppointmentOperationsStatus,
  AppointmentSummary,
} from '../utils/appointments';
import type {
  ReminderDiscoveryRunResult,
  ReminderOperationalStatusResponse,
} from '../utils/reminder-operational-status';

type AppointmentFilter = 'all' | 'attention' | 'confirmed' | 'no_response';
type AppointmentDayFilter = 'all' | 'today' | 'tomorrow';
type ReminderVisualState = 'attention' | 'error' | 'healthy' | 'loading' | 'paused';

const REMINDER_PANEL_BASE_CLASS = 'mt-7 border-y px-4 py-6 transition-colors md:px-6';
const REMINDER_PANEL_STATE_CLASSES: Record<ReminderVisualState, string> = {
  attention: 'border-[#dfb9a8] bg-[#f8eee8]',
  error: 'border-[#d9a18e] bg-[#f7ece7]',
  healthy: 'border-[#b9d0c4] bg-[#f3faf6]',
  loading: 'border-[#d8e2dc] bg-[#f7faf8]',
  paused: 'border-[#d7cfbb] bg-[#faf7ef]',
};
const REMINDER_BADGE_CLASSES: Record<ReminderVisualState, string> = {
  attention: 'inline-flex w-fit rounded-full bg-[#f4e5dd] px-3 py-1.5 text-xs font-bold text-[#8c4636]',
  error: 'inline-flex w-fit rounded-full bg-[#f4e5dd] px-3 py-1.5 text-xs font-bold text-[#8c4636]',
  healthy: 'inline-flex w-fit rounded-full bg-[#dcebe3] px-3 py-1.5 text-xs font-bold text-[#315f52]',
  loading: 'inline-flex w-fit rounded-full bg-[#e5ece8] px-3 py-1.5 text-xs font-bold text-[#60746c]',
  paused: 'inline-flex w-fit rounded-full bg-[#f0e9d8] px-3 py-1.5 text-xs font-bold text-[#7c6128]',
};
const REMINDER_BADGE_LABELS: Record<ReminderVisualState, string> = {
  attention: 'Requiere atención',
  error: 'No pude consultar',
  healthy: 'Sano',
  loading: 'Consultando',
  paused: 'Pausado',
};
const REMINDER_RUN_RESULT_LABELS: Record<ReminderDiscoveryRunResult, string> = {
  completed: 'Completada',
  failed: 'Fallida',
  held: 'Detenida por safety hold',
  running: 'En curso',
};

const dayFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  month: 'long',
  timeZone: 'America/Argentina/Buenos_Aires',
  weekday: 'long',
});
const timeFormatter = new Intl.DateTimeFormat('es-AR', {
  hour: '2-digit',
  hour12: false,
  minute: '2-digit',
  timeZone: 'America/Argentina/Buenos_Aires',
});
const updatedFormatter = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  month: '2-digit',
  timeZone: 'America/Argentina/Buenos_Aires',
});
const localDateFormatter = new Intl.DateTimeFormat('en-CA', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'America/Argentina/Buenos_Aires',
  year: 'numeric',
});

function getRequiredElement<T extends HTMLElement>(id: string, constructor: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof constructor)) throw new Error(`Missing appointments element: ${id}`);
  return element;
}

function setText(element: HTMLElement, value: string) {
  element.textContent = value;
}

function setHidden(element: HTMLElement, hidden: boolean) {
  element.hidden = hidden;
  element.classList.toggle('hidden', hidden);
}

function getLocalDate(value: Date): string {
  const parts = localDateFormatter.formatToParts(value);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  return `${byType.get('year')}-${byType.get('month')}-${byType.get('day')}`;
}

function getDeliveryLabel(status: AppointmentDeliveryStatus): string {
  const labels: Record<AppointmentDeliveryStatus, string> = {
    not_scheduled: 'Sin recordatorio',
    queued: 'Programado',
    sending: 'Enviando',
    sent: 'Enviado',
    delivered: 'Entregado',
    read: 'Leído',
    failed: 'Falló el envío',
    skipped: 'Omitido',
  };
  return labels[status];
}

function formatTimestamp(value: string | null): string {
  return value ? updatedFormatter.format(new Date(value)) : 'Nunca';
}

function getReminderVisibleState(status: ReminderOperationalStatusResponse): ReminderVisualState {
  if (!status.operations.automation_enabled) return 'paused';
  if (status.system_status === 'needs_attention') return 'attention';
  return 'healthy';
}

function getReminderHeadline(status: ReminderOperationalStatusResponse): string {
  const state = getReminderVisibleState(status);
  if (state === 'paused') return 'Recordatorios pausados';
  if (state === 'attention') return 'Revisar recordatorios';
  return 'Recordatorios funcionando';
}

function getReminderSummary(status: ReminderOperationalStatusResponse): string {
  if (status.operations.safety_hold_active) {
    return 'Hay un safety hold activo. Conviene revisar antes del próximo envío.';
  }
  if (!status.operations.automation_enabled) {
    return 'No se crearán nuevos recordatorios automáticos.';
  }
  if (status.system_status === 'needs_attention') {
    return 'Hay señales para revisar antes del próximo envío.';
  }
  return 'Automatización activa y sin alertas recientes.';
}

function formatCount(value: number, singular: string, plural: string): string {
  return `${value} ${value === 1 ? singular : plural}`;
}

function getReviewCount(status: ReminderOperationalStatusResponse): number {
  return status.message_counts.failed + status.message_counts.ambiguous;
}

function getReminderLastRunFact(status: ReminderOperationalStatusResponse): string {
  if (!status.last_discovery_run) return 'Sin búsquedas';
  return `${formatTimestamp(status.last_discovery_run.started_at)} · ${
    REMINDER_RUN_RESULT_LABELS[status.last_discovery_run.result]
  }`;
}

function getReminderMessagesFact(status: ReminderOperationalStatusResponse): string {
  return `${formatCount(status.message_counts.sent, 'enviado', 'enviados')} · ${formatCount(
    status.message_counts.pending,
    'pendiente',
    'pendientes',
  )}`;
}

function getReminderReviewNotice(status: ReminderOperationalStatusResponse): string | null {
  const reviewCount = getReviewCount(status);
  if (reviewCount === 0) return null;

  const parts: string[] = [];
  if (status.message_counts.failed > 0) {
    parts.push(formatCount(status.message_counts.failed, 'fallido', 'fallidos'));
  }
  if (status.message_counts.ambiguous > 0) {
    parts.push(formatCount(status.message_counts.ambiguous, 'ambiguo', 'ambiguos'));
  }

  return `${formatCount(reviewCount, 'mensaje para revisar', 'mensajes para revisar')}: ${parts.join(' · ')}`;
}

function applyReminderVisualState(panel: HTMLElement, badge: HTMLElement, state: ReminderVisualState) {
  panel.dataset.state = state;
  panel.className = `${REMINDER_PANEL_BASE_CLASS} ${REMINDER_PANEL_STATE_CLASSES[state]}`;
  badge.className = REMINDER_BADGE_CLASSES[state];
  badge.textContent = REMINDER_BADGE_LABELS[state];
}

function getPrimaryStatus(appointment: AppointmentSummary): { className: string; label: string } {
  if (appointment.integrity_status === 'recipient_changed') {
    return { className: 'bg-[#f4e5dd] text-[#8c4636]', label: 'Cambió el destinatario' };
  }
  if (appointment.integrity_status === 'missing_whatsapp_data') {
    return { className: 'bg-[#f0e9d8] text-[#7c6128]', label: 'Faltan datos de WhatsApp' };
  }
  if (appointment.integrity_status === 'invalid_operational_name') {
    return { className: 'bg-[#f0e9d8] text-[#7c6128]', label: 'Nombre operativo inválido' };
  }
  if (appointment.integrity_status === 'invalid_whatsapp_phone') {
    return { className: 'bg-[#f0e9d8] text-[#7c6128]', label: 'Teléfono de WhatsApp inválido' };
  }
  if (appointment.integrity_status === 'duplicate_whatsapp_data') {
    return { className: 'bg-[#f0e9d8] text-[#7c6128]', label: 'Datos de WhatsApp duplicados' };
  }
  if (appointment.reply_status === 'review_required') {
    return { className: 'bg-[#f4e5dd] text-[#8c4636]', label: 'Revisar respuesta' };
  }
  if (appointment.reply_status === 'absence') {
    return { className: 'bg-[#f4e5dd] text-[#8c4636]', label: 'No puede asistir' };
  }
  if (appointment.delivery_status === 'failed' || appointment.delivery_status === 'skipped') {
    return { className: 'bg-[#f4e5dd] text-[#8c4636]', label: getDeliveryLabel(appointment.delivery_status) };
  }
  if (appointment.stale_sending) {
    return { className: 'bg-[#f4e5dd] text-[#8c4636]', label: 'Revisar envío' };
  }
  if (appointment.delivery_status === 'not_scheduled') {
    return { className: 'bg-[#f0e9d8] text-[#7c6128]', label: 'Sin recordatorio' };
  }
  if (appointment.reply_status === 'confirmed') {
    return { className: 'bg-[#dcebe3] text-[#315f52]', label: 'Confirmado' };
  }
  return { className: 'bg-[#e5ece8] text-[#60746c]', label: 'Sin respuesta' };
}

function matchesFilter(appointment: AppointmentSummary, filter: AppointmentFilter): boolean {
  if (filter === 'attention') return appointment.requires_attention;
  if (filter === 'confirmed') return appointment.reply_status === 'confirmed';
  if (filter === 'no_response') return appointment.reply_status === 'none';
  return true;
}

function matchesDayFilter(appointment: AppointmentSummary, filter: AppointmentDayFilter): boolean {
  if (filter === 'all') return true;
  const today = new Date();
  const target = filter === 'today' ? today : new Date(today.getTime() + 86_400_000);
  return getLocalDate(new Date(appointment.start_at)) === getLocalDate(target);
}

function createAppointmentRow(appointment: AppointmentSummary): HTMLElement {
  const article = document.createElement('article');
  article.className =
    'grid gap-4 border-b border-[#d8e2dc] py-5 transition hover:bg-[#edf3ef] md:grid-cols-[5rem_minmax(0,1fr)_auto] md:items-center md:px-3';

  const time = document.createElement('p');
  time.className = 'font-serif text-2xl font-bold text-[#28483e]';
  time.textContent = timeFormatter.format(new Date(appointment.start_at));

  const identity = document.createElement('div');
  const name = document.createElement('h3');
  name.className = 'font-serif text-xl font-bold text-[#2f5147]';
  name.textContent = appointment.name ?? 'Turno sin nombre operativo';
  const delivery = document.createElement('p');
  delivery.className = 'mt-1 text-xs font-bold uppercase tracking-[0.14em] text-[#75887f]';
  delivery.textContent = getDeliveryLabel(appointment.delivery_status);
  identity.appendChild(name);
  identity.appendChild(delivery);

  const status = getPrimaryStatus(appointment);
  const badge = document.createElement('span');
  badge.className = `inline-flex w-fit rounded-full px-3 py-1.5 text-xs font-bold ${status.className}`;
  badge.textContent = status.label;

  article.appendChild(time);
  article.appendChild(identity);
  article.appendChild(badge);
  return article;
}

function renderAppointments(
  appointments: readonly AppointmentSummary[],
  filter: AppointmentFilter,
  dayFilter: AppointmentDayFilter,
  list: HTMLElement,
) {
  list.replaceChildren();
  const visible = appointments.filter(
    (appointment) => matchesFilter(appointment, filter) && matchesDayFilter(appointment, dayFilter),
  );
  const byDay = new Map<string, AppointmentSummary[]>();

  for (const appointment of visible) {
    const day = getLocalDate(new Date(appointment.start_at));
    const rows = byDay.get(day) ?? [];
    rows.push(appointment);
    byDay.set(day, rows);
  }

  for (const rows of byDay.values()) {
    const section = document.createElement('section');
    section.className = 'grid border-b border-[#cbd9d1] py-3 lg:grid-cols-[13rem_minmax(0,1fr)]';
    const heading = document.createElement('h3');
    heading.className = 'py-4 text-xs font-bold uppercase tracking-[0.18em] text-[#668073]';
    heading.textContent = dayFormatter.format(new Date(rows[0].start_at));
    const dayRows = document.createElement('div');
    for (const appointment of rows) dayRows.appendChild(createAppointmentRow(appointment));
    section.appendChild(heading);
    section.appendChild(dayRows);
    list.appendChild(section);
  }

  return visible.length;
}

function renderOperationsStatus(status: AppointmentOperationsStatus, alert: HTMLElement) {
  if (status.safety_hold_active) {
    setText(alert, 'Los envíos automáticos están detenidos por una revisión de seguridad.');
    alert.classList.remove('hidden');
    return;
  }

  if (!status.automation_enabled) {
    setText(alert, 'Los recordatorios automáticos están pausados.');
    alert.classList.remove('hidden');
    return;
  }

  alert.classList.add('hidden');
  setText(alert, '');
}

export function initAdminAppointments() {
  const list = getRequiredElement('appointmentsList', HTMLDivElement);
  const loading = getRequiredElement('appointmentsLoading', HTMLParagraphElement);
  const empty = getRequiredElement('appointmentsEmpty', HTMLDivElement);
  const error = getRequiredElement('appointmentsError', HTMLParagraphElement);
  const refreshButton = getRequiredElement('refreshAppointmentsButton', HTMLButtonElement);
  // Workers and browser DOM typings disagree on HTMLSelectElement.remove; only this property is needed here.
  const dayFilter = getRequiredElement('appointmentDayFilter', HTMLElement) as HTMLElement & { value: string };
  const filters = Array.from(document.querySelectorAll<HTMLButtonElement>('.appointment-filter'));
  const todayCount = getRequiredElement('appointmentsTodayCount', HTMLElement);
  const confirmedCount = getRequiredElement('appointmentsConfirmedCount', HTMLElement);
  const attentionCount = getRequiredElement('appointmentsAttentionCount', HTMLElement);
  const updatedAt = getRequiredElement('appointmentsUpdatedAt', HTMLParagraphElement);
  const operationalAlert = getRequiredElement('appointmentsOperationalAlert', HTMLParagraphElement);
  const reminderStatusPanel = getRequiredElement('reminderStatusPanel', HTMLElement);
  const reminderStatusBadge = getRequiredElement('reminderStatusBadge', HTMLElement);
  const reminderStatusTitle = getRequiredElement('reminderStatusTitle', HTMLElement);
  const reminderStatusSummary = getRequiredElement('reminderStatusSummary', HTMLParagraphElement);
  const reminderStatusError = getRequiredElement('reminderStatusError', HTMLParagraphElement);
  const refreshReminderStatusButton = getRequiredElement('refreshReminderStatusButton', HTMLButtonElement);
  const reminderStatusBody = getRequiredElement('reminderStatusBody', HTMLElement);
  const reminderAutomationFact = getRequiredElement('reminderAutomationFact', HTMLElement);
  const reminderLastRunFact = getRequiredElement('reminderLastRunFact', HTMLElement);
  const reminderMessagesFact = getRequiredElement('reminderMessagesFact', HTMLElement);
  const reminderReviewNotice = getRequiredElement('reminderReviewNotice', HTMLParagraphElement);
  const reminderStatusDetails = getRequiredElement('reminderStatusDetails', HTMLDetailsElement);
  const reminderSystemStatus = getRequiredElement('reminderSystemStatus', HTMLElement);
  const reminderRetentionStatus = getRequiredElement('reminderRetentionStatus', HTMLElement);
  const reminderSafetyHoldStatus = getRequiredElement('reminderSafetyHoldStatus', HTMLElement);
  const reminderPanelUpdatedAt = getRequiredElement('reminderPanelUpdatedAt', HTMLElement);
  const reminderLastRunAt = getRequiredElement('reminderLastRunAt', HTMLElement);
  const reminderLastRunResult = getRequiredElement('reminderLastRunResult', HTMLElement);
  const reminderScannedAppointments = getRequiredElement('reminderScannedAppointments', HTMLElement);
  const reminderQueuedCount = getRequiredElement('reminderQueuedCount', HTMLElement);
  const reminderSkippedCount = getRequiredElement('reminderSkippedCount', HTMLElement);
  const reminderSentCount = getRequiredElement('reminderSentCount', HTMLElement);
  const reminderPendingCount = getRequiredElement('reminderPendingCount', HTMLElement);
  const reminderFailedCount = getRequiredElement('reminderFailedCount', HTMLElement);
  const reminderAmbiguousCount = getRequiredElement('reminderAmbiguousCount', HTMLElement);
  const reminderLastError = getRequiredElement('reminderLastError', HTMLElement);

  let appointments: AppointmentSummary[] = [];
  let activeFilter: AppointmentFilter = 'all';
  let activeDayFilter: AppointmentDayFilter = 'all';
  let activeRequest: AbortController | null = null;
  let activeReminderStatusRequest: AbortController | null = null;

  const render = () => {
    const visibleCount = renderAppointments(appointments, activeFilter, activeDayFilter, list);
    empty.classList.toggle('hidden', visibleCount > 0);
  };

  const updateCounts = () => {
    const today = getLocalDate(new Date());
    setText(
      todayCount,
      String(appointments.filter((appointment) => getLocalDate(new Date(appointment.start_at)) === today).length),
    );
    setText(
      confirmedCount,
      String(appointments.filter((appointment) => appointment.reply_status === 'confirmed').length),
    );
    setText(attentionCount, String(appointments.filter((appointment) => appointment.requires_attention).length));
  };

  const renderReminderStatus = (payload: ReminderOperationalStatusResponse) => {
    applyReminderVisualState(reminderStatusPanel, reminderStatusBadge, getReminderVisibleState(payload));
    setText(reminderStatusTitle, getReminderHeadline(payload));
    setText(reminderStatusSummary, getReminderSummary(payload));
    setHidden(reminderStatusError, true);
    setHidden(reminderStatusBody, false);
    setText(reminderAutomationFact, payload.operations.automation_enabled ? 'Activa' : 'Pausada');
    setText(reminderLastRunFact, getReminderLastRunFact(payload));
    setText(reminderMessagesFact, getReminderMessagesFact(payload));

    const reviewNotice = getReminderReviewNotice(payload);
    if (reviewNotice) {
      setText(reminderReviewNotice, reviewNotice);
      setHidden(reminderReviewNotice, false);
    } else {
      setText(reminderReviewNotice, '');
      setHidden(reminderReviewNotice, true);
    }

    setText(reminderSystemStatus, payload.system_status === 'healthy' ? 'Sano' : 'Requiere atención');
    setText(reminderRetentionStatus, payload.operations.retention_enabled ? 'Activa' : 'Apagada');
    setText(reminderSafetyHoldStatus, payload.operations.safety_hold_active ? 'Activo' : 'Inexistente');
    setText(reminderPanelUpdatedAt, formatTimestamp(payload.generated_at));
    setText(reminderLastRunAt, formatTimestamp(payload.last_discovery_run?.started_at ?? null));
    setText(
      reminderLastRunResult,
      payload.last_discovery_run ? REMINDER_RUN_RESULT_LABELS[payload.last_discovery_run.result] : 'Sin ejecuciones',
    );
    setText(reminderScannedAppointments, String(payload.last_discovery_run?.scanned_appointments ?? 0));
    setText(reminderQueuedCount, String(payload.last_discovery_run?.queued_reminders ?? 0));
    setText(reminderSkippedCount, String(payload.last_discovery_run?.skipped_reminders ?? 0));
    setText(reminderSentCount, String(payload.message_counts.sent));
    setText(reminderPendingCount, String(payload.message_counts.pending));
    setText(reminderFailedCount, String(payload.message_counts.failed));
    setText(reminderAmbiguousCount, String(payload.message_counts.ambiguous));
    setText(reminderLastError, payload.last_error?.message ?? 'Sin errores recientes');
  };

  const loadReminderStatus = async () => {
    activeReminderStatusRequest?.abort();
    const request = new AbortController();
    activeReminderStatusRequest = request;
    setHidden(reminderStatusError, true);
    setHidden(reminderStatusBody, true);
    setHidden(reminderReviewNotice, true);
    reminderStatusDetails.open = false;
    refreshReminderStatusButton.disabled = true;
    applyReminderVisualState(reminderStatusPanel, reminderStatusBadge, 'loading');
    setText(reminderStatusTitle, 'Consultando recordatorios');
    setText(reminderStatusSummary, 'Consultando el estado de los envíos…');

    try {
      const response = await fetch('/api/admin/reminders/status', {
        headers: { Accept: 'application/json' },
        signal: request.signal,
      });
      if (!response.ok) {
        throw new Error('reminder-status-unavailable');
      }

      renderReminderStatus((await response.json()) as ReminderOperationalStatusResponse);
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      applyReminderVisualState(reminderStatusPanel, reminderStatusBadge, 'error');
      setText(reminderStatusTitle, 'No pude consultar recordatorios');
      setText(reminderStatusSummary, 'La agenda sigue disponible.');
      setText(reminderStatusError, '');
      setHidden(reminderStatusError, true);
      setHidden(reminderStatusBody, true);
      setHidden(reminderReviewNotice, true);
      reminderStatusDetails.open = false;
    } finally {
      if (activeReminderStatusRequest === request) {
        activeReminderStatusRequest = null;
        refreshReminderStatusButton.disabled = false;
      }
    }
  };

  const loadAppointments = async () => {
    activeRequest?.abort();
    activeRequest = new AbortController();
    error.classList.add('hidden');
    loading.classList.remove('hidden');
    empty.classList.add('hidden');
    refreshButton.disabled = true;

    try {
      const response = await fetch('/api/admin/appointments', {
        headers: { Accept: 'application/json' },
        signal: activeRequest.signal,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? 'No se pudo cargar la agenda.');
      }

      const payload = (await response.json()) as AppointmentListResponse;
      appointments = payload.appointments;
      renderOperationsStatus(payload.operations, operationalAlert);
      updateCounts();
      setText(updatedAt, `Actualizado ${updatedFormatter.format(new Date(payload.generated_at))}`);
      render();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      setText(error, caught instanceof Error ? caught.message : 'No se pudo cargar la agenda.');
      error.classList.remove('hidden');
      setText(updatedAt, 'La última actualización no pudo completarse.');
    } finally {
      loading.classList.add('hidden');
      refreshButton.disabled = false;
    }
  };

  for (const filterButton of filters) {
    filterButton.addEventListener('click', () => {
      activeFilter = (filterButton.dataset.filter ?? 'all') as AppointmentFilter;
      for (const candidate of filters) {
        const selected = candidate === filterButton;
        candidate.setAttribute('aria-pressed', String(selected));
        candidate.classList.toggle('bg-[#315f52]', selected);
        candidate.classList.toggle('text-[#f5faf7]', selected);
        candidate.classList.toggle('text-[#587067]', !selected);
      }
      render();
    });
  }

  refreshButton.addEventListener('click', () => void loadAppointments());
  refreshReminderStatusButton.addEventListener('click', () => void loadReminderStatus());
  dayFilter.addEventListener('change', () => {
    activeDayFilter = dayFilter.value as AppointmentDayFilter;
    render();
  });
  void loadReminderStatus();
  void loadAppointments();
}
