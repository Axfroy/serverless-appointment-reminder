import type { CalendarConfig, DateWindow, GoogleCalendarEvent } from '../types.ts';

export const GOOGLE_CALENDAR_READONLY_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const MAX_CALENDAR_EVENT_PAGES = 5;

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const textEncoder = new TextEncoder();

interface GoogleCalendarEventsResponse {
  items?: GoogleCalendarEvent[];
  nextPageToken?: string;
}

interface GoogleTokenResponse {
  access_token?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function jsonToBase64Url(value: unknown): string {
  return bytesToBase64Url(textEncoder.encode(JSON.stringify(value)));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes.buffer;
}

async function signGoogleJwt(config: CalendarConfig, now = new Date()): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const header = jsonToBase64Url({ alg: 'RS256', typ: 'JWT' });
  const claims = jsonToBase64Url({
    aud: GOOGLE_OAUTH_TOKEN_URL,
    exp: iat + 3600,
    iat,
    iss: config.googleServiceAccountEmail,
    scope: GOOGLE_CALENDAR_READONLY_SCOPE,
  });
  const unsignedToken = `${header}.${claims}`;
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(config.googlePrivateKey),
    { hash: 'SHA-256', name: 'RSASSA-PKCS1-v1_5' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, textEncoder.encode(unsignedToken));

  return `${unsignedToken}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function getGoogleAccessToken(config: CalendarConfig): Promise<string> {
  const assertion = await signGoogleJwt(config);
  const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    body: new URLSearchParams({
      assertion,
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    }),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    method: 'POST',
  });
  const data = (await response.json()) as GoogleTokenResponse;

  if (!response.ok || !data.access_token) {
    throw new Error(`Google token request failed with status ${response.status}.`);
  }

  return data.access_token;
}

export async function listCalendarEvents(
  config: CalendarConfig,
  accessToken: string,
  window: DateWindow,
): Promise<GoogleCalendarEvent[]> {
  const events: GoogleCalendarEvent[] = [];
  let pageToken = '';

  for (let page = 0; page < MAX_CALENDAR_EVENT_PAGES; page += 1) {
    const url = new URL(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(config.googleCalendarId)}/events`,
    );
    url.searchParams.set('maxResults', '250');
    url.searchParams.set('orderBy', 'startTime');
    url.searchParams.set('showDeleted', 'false');
    url.searchParams.set('singleEvents', 'true');
    url.searchParams.set('timeMax', window.timeMax);
    url.searchParams.set('timeMin', window.timeMin);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = (await response.json()) as GoogleCalendarEventsResponse;

    if (!response.ok) {
      throw new Error(`Google Calendar request failed with status ${response.status}.`);
    }

    events.push(...(data.items ?? []));
    if (!data.nextPageToken) return events;
    if (page === MAX_CALENDAR_EVENT_PAGES - 1) {
      throw new Error('Google Calendar response exceeded the safe page limit.');
    }
    pageToken = data.nextPageToken;
  }

  throw new Error('Google Calendar response exceeded the safe page limit.');
}
