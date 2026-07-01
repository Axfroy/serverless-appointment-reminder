export async function createReminderRun(db: D1Database, runId: string, targetDate: string, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT INTO reminder_runs (id, target_date, started_at, status, scanned_events, queued_messages, skipped_messages)
       VALUES (?, ?, ?, 'running', 0, 0, 0)`,
    )
    .bind(runId, targetDate, now.toISOString())
    .run();
}

export async function finishReminderRun(
  db: D1Database,
  input: {
    completedAt: Date;
    failureMessage?: string;
    queuedMessages: number;
    runId: string;
    scannedEvents: number;
    skippedMessages: number;
    status: 'completed' | 'failed' | 'held';
  },
): Promise<void> {
  await db
    .prepare(
      `UPDATE reminder_runs
       SET completed_at = ?, status = ?, scanned_events = ?, queued_messages = ?, skipped_messages = ?,
        failure_message = ?
       WHERE id = ?`,
    )
    .bind(
      input.completedAt.toISOString(),
      input.status,
      input.scannedEvents,
      input.queuedMessages,
      input.skippedMessages,
      input.failureMessage?.slice(0, 500) ?? null,
      input.runId,
    )
    .run();
}
