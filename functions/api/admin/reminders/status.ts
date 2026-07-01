import { getAdminEmail, type AdminAccessData } from '../../../_shared/admin-access';
import { jsonResponse } from '../../../_shared/http';
import {
  projectReminderOperationalStatusResponse,
  type ReminderOperationalStatusResponse,
} from '../../../../src/utils/reminder-operational-status';

export const REMINDER_STATUS_RPC_TIMEOUT_MS = 10_000;

export interface RemindersStatusBinding {
  getReminderOperationalStatus(): Promise<ReminderOperationalStatusResponse>;
}

interface Env {
  REMINDERS_OPERATIONS?: RemindersStatusBinding;
}

type AdminContext = EventContext<Env, string, AdminAccessData>;

export async function callReminderStatusBinding(
  binding: RemindersStatusBinding,
  timeoutMs = REMINDER_STATUS_RPC_TIMEOUT_MS,
): Promise<ReminderOperationalStatusResponse> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      binding.getReminderOperationalStatus(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Reminder status RPC timed out.')), timeoutMs);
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
    return jsonResponse({ error: 'El estado de recordatorios no está disponible.' }, 503);
  }

  try {
    return jsonResponse(
      projectReminderOperationalStatusResponse(await callReminderStatusBinding(context.env.REMINDERS_OPERATIONS)),
    );
  } catch {
    return jsonResponse({ error: 'No se pudo consultar el estado de recordatorios.' }, 502);
  }
};
