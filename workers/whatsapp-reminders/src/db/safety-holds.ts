export const REMINDER_SAFETY_HOLD_ID = 'meta_sending_hold';

export async function hasReminderSafetyHold(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM reminder_safety_holds WHERE id = ?')
    .bind(REMINDER_SAFETY_HOLD_ID)
    .first();
  return Boolean(row);
}

export async function createReminderSafetyHold(db: D1Database, reason: string, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO reminder_safety_holds (id, reason, created_at)
       VALUES (?, ?, ?)`,
    )
    .bind(REMINDER_SAFETY_HOLD_ID, reason.slice(0, 500), now.toISOString())
    .run();
}
