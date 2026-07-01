export interface ProviderSendFailureClassification {
  code: string;
  fatal: boolean;
  message: string;
}

export function normalizeProviderFailureCode(value: string | number | undefined, status: number): string {
  const normalized = String(value ?? '');
  return /^\d{1,8}$/.test(normalized) ? normalized : `http_${status}`;
}
