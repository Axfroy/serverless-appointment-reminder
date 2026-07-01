import {
  type IntakeLinkPublic,
  type IntakeLinkPublicSource,
  type IntakeLinkRow,
  type IntakeLinkStatus,
  toPublicIntakeLink,
} from '../../src/utils/intake';
import { jsonResponse } from './http';

export interface IntakeDbEnv {
  INTAKE_DB?: D1Database;
  INTAKE_TOKEN_PEPPER?: string;
}

export function requireIntakeDb(env: IntakeDbEnv): D1Database {
  if (!env.INTAKE_DB) {
    throw jsonResponse({ error: 'La base de admisión no está configurada.' }, 503);
  }

  return env.INTAKE_DB;
}

export function requireTokenPepper(env: IntakeDbEnv): string {
  const pepper = env.INTAKE_TOKEN_PEPPER?.trim() ?? '';
  if (!pepper) {
    throw jsonResponse({ error: 'La seguridad de enlaces no está configurada.' }, 503);
  }

  return pepper;
}

export async function listIntakeLinks(db: D1Database, now = new Date()): Promise<IntakeLinkPublic[]> {
  const result = await db
    .prepare(
      `SELECT id, status, created_by_email, expires_at, locked_until, reference_label
       FROM intake_links
       ORDER BY created_at DESC
       LIMIT 100`,
    )
    .all<IntakeLinkPublicSource>();

  return (result.results ?? []).map((row) => toPublicIntakeLink(row, now));
}

export async function findIntakeLinkByHash(db: D1Database, tokenHash: string): Promise<IntakeLinkRow | null> {
  return await db
    .prepare(
      `SELECT id, token_hash, status, created_at, created_by_email, expires_at, locked_until, submitted_at,
        revoked_at, revoked_by_email, reference_label
       FROM intake_links
       WHERE token_hash = ?`,
    )
    .bind(tokenHash)
    .first<IntakeLinkRow>();
}

export async function createIntakeLink(
  db: D1Database,
  input: {
    id: string;
    tokenHash: string;
    createdAt: string;
    createdByEmail: string;
    expiresAt: string;
    referenceLabel: string;
  },
): Promise<IntakeLinkPublic> {
  await db
    .prepare(
      `INSERT INTO intake_links (
        id, token_hash, status, created_at, created_by_email, expires_at, locked_until, submitted_at,
        revoked_at, revoked_by_email, reference_label
      )
      VALUES (?, ?, 'pending', ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
    )
    .bind(input.id, input.tokenHash, input.createdAt, input.createdByEmail, input.expiresAt, input.referenceLabel)
    .run();

  const row = await findIntakeLinkByHash(db, input.tokenHash);
  if (!row) {
    throw jsonResponse({ error: 'No fue posible crear el enlace.' }, 500);
  }

  return toPublicIntakeLink(row);
}

export async function revokeIntakeLink(
  db: D1Database,
  input: { id: string; revokedAt: string; revokedByEmail: string },
): Promise<IntakeLinkPublic | null> {
  const row = await db
    .prepare(
      `UPDATE intake_links
       SET status = 'revoked', revoked_at = ?, revoked_by_email = ?, locked_until = NULL
       WHERE id = ?
        AND (
          status = 'pending'
          OR (status = 'locked' AND locked_until IS NOT NULL AND locked_until <= ?)
        )
       RETURNING id, status, created_by_email, expires_at, locked_until, reference_label`,
    )
    .bind(input.revokedAt, input.revokedByEmail, input.id, input.revokedAt)
    .first<IntakeLinkPublicSource>();

  return row ? toPublicIntakeLink(row) : null;
}

export async function lockIntakeLink(
  db: D1Database,
  input: { tokenHash: string; now: string; lockedUntil: string },
): Promise<IntakeLinkRow | null> {
  return await db
    .prepare(
      `UPDATE intake_links
       SET status = 'locked', locked_until = ?
       WHERE token_hash = ?
        AND expires_at > ?
        AND (
          status = 'pending'
          OR (status = 'locked' AND locked_until IS NOT NULL AND locked_until <= ?)
        )
       RETURNING id, token_hash, status, created_at, created_by_email, expires_at, locked_until, submitted_at,
        revoked_at, revoked_by_email, reference_label`,
    )
    .bind(input.lockedUntil, input.tokenHash, input.now, input.now)
    .first<IntakeLinkRow>();
}

export async function claimIntakeLinkDelivery(db: D1Database, input: { id: string; now: string }): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE intake_links
       SET locked_until = NULL
       WHERE id = ? AND status = 'locked' AND locked_until IS NOT NULL AND locked_until > ?
       RETURNING id`,
    )
    .bind(input.id, input.now)
    .first<{ id: string }>();

  return row?.id === input.id;
}

export async function markIntakeLinkSubmitted(
  db: D1Database,
  input: { id: string; submittedAt: string },
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE intake_links
       SET status = 'submitted', submitted_at = ?, locked_until = NULL
       WHERE id = ? AND status = 'locked' AND locked_until IS NULL
       RETURNING id`,
    )
    .bind(input.submittedAt, input.id)
    .first<{ id: string }>();

  return row?.id === input.id;
}

export async function releaseIntakeLinkLock(db: D1Database, input: { id: string }): Promise<void> {
  await db
    .prepare(
      `UPDATE intake_links
       SET status = 'pending', locked_until = NULL
       WHERE id = ? AND status = 'locked' AND locked_until IS NOT NULL`,
    )
    .bind(input.id)
    .run();
}

export function getTokenFailureMessage(row: IntakeLinkRow | null, now = new Date()): { status: number; error: string } {
  if (!row) {
    return { status: 404, error: 'El enlace de admisión no es válido o ya no está disponible.' };
  }

  if (row.status === 'revoked') {
    return { status: 410, error: 'Este enlace fue revocado. Pedí un nuevo enlace para cargar los datos.' };
  }

  if (row.status === 'submitted') {
    return { status: 409, error: 'Este enlace ya fue utilizado. Si necesitás corregir datos, pedí un nuevo enlace.' };
  }

  if (row.status === 'locked' && !row.locked_until) {
    return {
      status: 409,
      error: 'Este enlace ya inició un envío y necesita revisión antes de volver a utilizarse.',
    };
  }

  if (new Date(row.expires_at) <= now) {
    return { status: 410, error: 'Este enlace venció. Pedí un nuevo enlace para cargar los datos.' };
  }

  if (row.status === 'locked' && row.locked_until && new Date(row.locked_until) > now) {
    return {
      status: 409,
      error: 'Este enlace está procesando un envío. Esperá unos minutos antes de intentar de nuevo.',
    };
  }

  return { status: 409, error: 'Este enlace no está disponible temporalmente.' };
}

export function isVisibleStatus(value: string): value is IntakeLinkStatus {
  return value === 'pending' || value === 'locked' || value === 'submitted' || value === 'revoked';
}
