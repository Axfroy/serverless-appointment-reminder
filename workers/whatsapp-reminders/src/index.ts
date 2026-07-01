import { WorkerEntrypoint } from 'cloudflare:workers';

import type { AppointmentListResponse, AppointmentRange } from '../../../src/utils/appointments.ts';
import type { ReminderOperationalStatusResponse } from '../../../src/utils/reminder-operational-status.ts';
import { listOperationalAppointments } from './operations/appointments.ts';
import { handleReminderQueueBatch } from './operations/queue.ts';
import { runScheduledReminderJob } from './operations/schedule.ts';
import { getReminderOperationalStatus } from './operations/status.ts';
import { handleFetch } from './handlers/fetch.ts';
import type { Env, ReminderQueueMessage } from './types.ts';

export class RemindersOperations extends WorkerEntrypoint<Env> {
  async listAppointments(input: Partial<AppointmentRange>): Promise<AppointmentListResponse> {
    return await listOperationalAppointments(this.env, input);
  }

  async getReminderOperationalStatus(): Promise<ReminderOperationalStatusResponse> {
    return await getReminderOperationalStatus(this.env);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return await handleFetch(request, env, ctx);
  },

  async queue(batch: MessageBatch<ReminderQueueMessage>, env: Env): Promise<void> {
    await handleReminderQueueBatch(batch, env);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledReminderJob(env, controller.cron, new Date(controller.scheduledTime)));
  },
} satisfies ExportedHandler<Env, ReminderQueueMessage>;
