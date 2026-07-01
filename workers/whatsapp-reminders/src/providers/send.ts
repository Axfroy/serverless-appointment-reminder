import type { ReminderConfig, ReminderQueueMessage } from '../types.ts';
import { sendMetaTemplate, type MetaSendFailureClassification } from './meta.ts';
import { sendYCloudTemplate, type YCloudSendFailureClassification } from './ycloud.ts';

export type WhatsAppSendFailureClassification = MetaSendFailureClassification | YCloudSendFailureClassification;

export async function sendWhatsAppTemplate(config: ReminderConfig, message: ReminderQueueMessage): Promise<string> {
  return config.whatsappProvider === 'ycloud'
    ? await sendYCloudTemplate(config, message)
    : await sendMetaTemplate(config, message);
}

export function getSendFailureClassification(error: unknown): WhatsAppSendFailureClassification {
  if (error && typeof error === 'object' && 'classification' in error) {
    return (error as { classification: WhatsAppSendFailureClassification }).classification;
  }

  return {
    code: 'network_error',
    fatal: true,
    message: 'WhatsApp send request failed before provider confirmation.',
  };
}
