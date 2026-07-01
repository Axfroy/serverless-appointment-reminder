export async function hasOptOut(db: D1Database, phoneHash: string): Promise<boolean> {
  const row = await db.prepare('SELECT phone_hash FROM reminder_opt_outs WHERE phone_hash = ?').bind(phoneHash).first();
  return Boolean(row);
}

export async function recordOptOut(
  db: D1Database,
  input: { phoneHash: string; sourceMetaMessageId: string; createdAt: Date },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO reminder_opt_outs (phone_hash, source_meta_message_id, created_at)
       VALUES (?, ?, ?)`,
    )
    .bind(input.phoneHash, input.sourceMetaMessageId, input.createdAt.toISOString())
    .run();
}
