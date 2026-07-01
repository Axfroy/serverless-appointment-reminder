import { assertPhoneHashPepperIdentity, hashPhone } from '../db/phone-hash-identity.ts';
import { recordOptOut } from '../db/opt-outs.ts';
import { findCorrelatedReminderId, recordReply } from '../db/reminder-replies.ts';
import { normalizeWhatsAppPhone } from '../domain/phones.ts';
import { getInboundMessageReference, getRecognizedReply, type InboundMessage } from '../domain/replies.ts';

function getInboundReplyText(message: InboundMessage): string | null {
  if (message.type === 'text') return message.text?.body ?? '';
  if (message.type === 'button') return message.button?.payload || message.button?.text || '';

  if (message.type === 'interactive') {
    if (message.interactive?.button_reply) {
      return message.interactive.button_reply.id || message.interactive.button_reply.title || '';
    }

    if (message.interactive?.list_reply) {
      return message.interactive.list_reply.id || message.interactive.list_reply.title || '';
    }
  }

  return null;
}

function getCanonicalInboundPhone(value: string): string | null {
  const withCountryPrefix = value.trim().startsWith('+') ? value.trim() : `+${value.trim()}`;
  return normalizeWhatsAppPhone(withCountryPrefix);
}

export async function processRecognizedInboundMessage(
  db: D1Database,
  phoneHashPepper: string,
  message: InboundMessage,
  receivedAt: Date,
): Promise<void> {
  if (!message.from || (!message.id && !message.wamid)) return;

  const text = getInboundReplyText(message);
  const recognizedReply = text === null ? null : getRecognizedReply(text);
  const canonicalPhone = getCanonicalInboundPhone(message.from);
  if (!recognizedReply || !canonicalPhone) return;

  await assertPhoneHashPepperIdentity(db, phoneHashPepper, { now: receivedAt });
  const reference = getInboundMessageReference(message);
  const providerMessageId = reference.inboundMessageId || '';
  const phoneHash = await hashPhone(canonicalPhone, phoneHashPepper);
  const reminderId = reference.referencedMessageId
    ? await findCorrelatedReminderId(db, reference.referencedMessageId, phoneHash)
    : null;
  await recordReply(db, {
    kind: recognizedReply.kind,
    metaMessageId: providerMessageId,
    phoneHash,
    receivedAt,
    referencedMessageId: reference.referencedMessageId,
    reminderId: reminderId ?? undefined,
    replyText: recognizedReply.canonicalText,
  });

  if (recognizedReply.kind === 'opt_out') {
    await recordOptOut(db, {
      createdAt: receivedAt,
      phoneHash,
      sourceMetaMessageId: providerMessageId,
    });
  }
}
