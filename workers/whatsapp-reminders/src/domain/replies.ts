import type { AppointmentReplyStatus } from '../../../../src/utils/appointments.ts';

export type { AppointmentReplyStatus } from '../../../../src/utils/appointments.ts';

export type ReplyKind = 'confirmation' | 'absence' | 'opt_out';

export interface RecognizedReply {
  canonicalText: 'BAJA' | 'CONFIRMO' | 'NO_PUEDO_ASISTIR';
  kind: ReplyKind;
}

export interface InboundMessage {
  button?: { payload?: string; text?: string };
  context?: { id?: string; message_id?: string };
  from?: string;
  id?: string;
  interactive?: {
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
    type?: string;
  };
  text?: { body?: string };
  timestamp?: string;
  type?: string;
  wamid?: string;
}

export interface InboundMessageReference {
  inboundMessageId?: string;
  referencedMessageId?: string;
}

export interface CorrelatedReplyEvent {
  kind: ReplyKind;
  receivedAt: string;
}

function normalizeReplyText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function isOptOutText(value: string): boolean {
  const normalized = normalizeReplyText(value)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase();

  return normalized === 'BAJA' || normalized === 'STOP' || normalized === 'CANCELAR' || normalized === 'SALIR';
}

export function isConfirmationText(value: string): boolean {
  return normalizeReplyText(value).toUpperCase() === 'CONFIRMO';
}

export function isAbsenceText(value: string): boolean {
  const normalized = normalizeReplyText(value)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase();

  return normalized === 'NO PUEDO ASISTIR' || normalized === 'NO_PUEDO_ASISTIR';
}

export function getRecognizedReply(text: string): RecognizedReply | null {
  if (isOptOutText(text)) return { canonicalText: 'BAJA', kind: 'opt_out' };
  if (isConfirmationText(text)) return { canonicalText: 'CONFIRMO', kind: 'confirmation' };
  if (isAbsenceText(text)) return { canonicalText: 'NO_PUEDO_ASISTIR', kind: 'absence' };
  return null;
}

export function getInboundMessageReference(message: InboundMessage): InboundMessageReference {
  return {
    inboundMessageId: message.wamid || message.id,
    referencedMessageId: message.context?.message_id || message.context?.id,
  };
}

export function deriveAppointmentReplyStatus(replies: readonly CorrelatedReplyEvent[]): AppointmentReplyStatus {
  let status: AppointmentReplyStatus = 'none';
  const operationalReplies = replies
    .filter((reply) => reply.kind !== 'opt_out')
    .toSorted((left, right) => left.receivedAt.localeCompare(right.receivedAt));

  for (const reply of operationalReplies) {
    if (status === 'review_required') continue;

    if (reply.kind === 'confirmation') {
      status = status === 'absence' ? 'review_required' : 'confirmed';
      continue;
    }

    status = 'absence';
  }

  return status;
}
