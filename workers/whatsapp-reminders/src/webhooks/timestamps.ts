function clampToReceiptTime(candidate: Date, receivedAt: Date): Date {
  return Number.isNaN(candidate.getTime()) || candidate.getTime() > receivedAt.getTime() ? receivedAt : candidate;
}

export function dateFromProviderIsoTimestamp(value: string | undefined, receivedAt = new Date()): Date {
  return clampToReceiptTime(value ? new Date(value) : receivedAt, receivedAt);
}

export function dateFromProviderUnixSeconds(value: string | undefined, receivedAt = new Date()): Date {
  const seconds = Number(value);
  return clampToReceiptTime(Number.isFinite(seconds) ? new Date(seconds * 1000) : receivedAt, receivedAt);
}
