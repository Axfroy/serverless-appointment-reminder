import { getAdminEmail, type AdminAccessData } from '../../_shared/admin-access';
import { jsonResponse } from '../../_shared/http';
import {
  getDefaultAppointmentRange,
  parseAppointmentRange,
  projectAppointmentListResponse,
  type AppointmentListResponse,
  type AppointmentRange,
} from '../../../src/utils/appointments';

export const APPOINTMENTS_RPC_TIMEOUT_MS = 10_000;

export interface RemindersOperationsBinding {
  listAppointments(input: Partial<AppointmentRange>): Promise<AppointmentListResponse>;
}

interface Env {
  REMINDERS_OPERATIONS?: RemindersOperationsBinding;
}

type AdminContext = EventContext<Env, string, AdminAccessData>;

function getRequestedRange(request: Request): AppointmentRange {
  const url = new URL(request.url);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (!from && !to) return getDefaultAppointmentRange();
  if (!from || !to) throw new Error('Both range boundaries are required.');
  return parseAppointmentRange({ from, to });
}

export async function callAppointmentsBinding(
  binding: RemindersOperationsBinding,
  range: AppointmentRange,
  timeoutMs = APPOINTMENTS_RPC_TIMEOUT_MS,
): Promise<AppointmentListResponse> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      binding.listAppointments(range),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Appointments RPC timed out.')), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export const onRequestGet: PagesFunction<Env, string, AdminAccessData> = async (context: AdminContext) => {
  if (!getAdminEmail(context.data)) {
    return jsonResponse({ error: 'No autorizado.' }, 401);
  }

  if (!context.env.REMINDERS_OPERATIONS) {
    return jsonResponse({ error: 'La consulta de turnos no está disponible.' }, 503);
  }

  let range: AppointmentRange;
  try {
    range = getRequestedRange(context.request);
  } catch {
    return jsonResponse({ error: 'Rango de fechas inválido.' }, 400);
  }

  try {
    return jsonResponse(
      projectAppointmentListResponse(await callAppointmentsBinding(context.env.REMINDERS_OPERATIONS, range), range),
    );
  } catch {
    return jsonResponse({ error: 'No se pudieron consultar los turnos.' }, 502);
  }
};
