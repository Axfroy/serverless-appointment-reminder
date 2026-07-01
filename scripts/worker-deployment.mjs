import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

export const EMAIL_WORKER_NAME = 'appointment-reminders-email-service';
export const REMINDERS_WORKER_NAME = 'appointment-reminders-whatsapp-reminders';
export const REMINDERS_HEALTH_URL = 'https://appointment-reminders-whatsapp-reminders.example.workers.dev/health';

const EMAIL_CONFIG = 'workers/email-service/wrangler.jsonc';
const REMINDERS_CONFIG = 'workers/whatsapp-reminders/wrangler.jsonc';
const REMINDERS_DATABASE = 'appointment-reminders-whatsapp-reminders-production';
function cleanOutput(value) {
  return value.trim();
}

export function parseHealthPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Reminder health response must be an object.');
  }

  const requiredBooleans = [
    'automation_enabled',
    'ok',
    'phone_hash_identity_ok',
    'retention_enabled',
    'restricted_to_test_phone',
  ];
  for (const key of requiredBooleans) {
    if (typeof value[key] !== 'boolean') throw new Error(`Reminder health response is missing ${key}.`);
  }
  if (value.provider !== 'meta' && value.provider !== 'ycloud') {
    throw new Error('Reminder health response has an invalid provider.');
  }

  return {
    automation_enabled: value.automation_enabled,
    ok: value.ok,
    phone_hash_identity_ok: value.phone_hash_identity_ok,
    provider: value.provider,
    retention_enabled: value.retention_enabled,
    restricted_to_test_phone: value.restricted_to_test_phone,
  };
}

export function assertHealthyReminderState(actual, expected = actual) {
  if (!actual.ok || !actual.phone_hash_identity_ok) {
    throw new Error('Reminder Worker health is not operational.');
  }

  for (const key of ['automation_enabled', 'provider', 'retention_enabled', 'restricted_to_test_phone']) {
    if (actual[key] !== expected[key]) {
      throw new Error(`Reminder Worker changed ${key} during deployment.`);
    }
  }
}

export function selectActiveVersion(deployments) {
  if (!Array.isArray(deployments) || deployments.length === 0) {
    throw new Error('No Worker deployments were returned.');
  }

  const latest = deployments.toSorted((left, right) =>
    String(right.created_on ?? '').localeCompare(String(left.created_on ?? '')),
  )[0];
  const activeVersions = Array.isArray(latest?.versions)
    ? latest.versions.filter((version) => version?.percentage === 100 && typeof version.version_id === 'string')
    : [];

  if (activeVersions.length !== 1) {
    throw new Error('Worker must have exactly one version receiving 100% of traffic before deployment.');
  }

  return activeVersions[0].version_id;
}

export function assertNoPendingMigrations(output) {
  if (!cleanOutput(output).includes('No migrations to apply!')) {
    throw new Error('Pending D1 migrations block automatic Worker deployment.');
  }
}

function requireCloudflareCredentials() {
  for (const key of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']) {
    if (!process.env[key]?.trim()) throw new Error(`${key} is required for Worker deployment.`);
  }
}

function pnpmCommand() {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

function runWrangler(args, { capture = false } = {}) {
  const result = spawnSync(pnpmCommand(), ['exec', 'wrangler', ...args], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: process.env,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    windowsHide: true,
  });

  if (result.status !== 0) {
    throw new Error(cleanOutput(result.stderr || result.stdout || 'Wrangler command failed.'));
  }
  if (capture && result.stderr) process.stderr.write(result.stderr);
  if (capture && result.stdout) process.stdout.write(result.stdout);
  return result.stdout ?? '';
}

function readActiveVersion(workerName, config) {
  const output = runWrangler(['deployments', 'list', '--name', workerName, '--config', config, '--json'], {
    capture: true,
  });
  return selectActiveVersion(JSON.parse(cleanOutput(output)));
}

async function waitForActiveVersion(workerName, config, predicate, attempts = 6, delayMs = 5_000) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const activeVersion = readActiveVersion(workerName, config);
    if (predicate(activeVersion)) return activeVersion;
    if (attempt < attempts) await delay(delayMs);
  }

  throw new Error(`Worker ${workerName} did not expose the expected active version.`);
}

async function readHealth(url) {
  const response = await globalThis.fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Reminder health returned HTTP ${response.status}.`);
  return parseHealthPayload(await response.json());
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => globalThis.setTimeout(resolveDelay, milliseconds));
}

async function waitForHealth(expected, attempts = 6, delayMs = 10_000) {
  let lastError = new Error('Reminder health verification did not run.');

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const health = await readHealth(REMINDERS_HEALTH_URL);
      assertHealthyReminderState(health, expected);
      return health;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error('Reminder health verification failed.');
      if (attempt < attempts) await delay(delayMs);
    }
  }

  throw lastError;
}

async function rollback(workerName, config, versionId, reason) {
  runWrangler(['rollback', versionId, '--name', workerName, '--config', config, '--message', reason, '--yes']);
  await waitForActiveVersion(workerName, config, (activeVersion) => activeVersion === versionId);
}

function deploymentMessage(component) {
  const sha = process.env.GITHUB_SHA?.trim() || 'local';
  return `Automated ${component} deployment from ${sha}`;
}

export async function deployReminderWorker() {
  requireCloudflareCredentials();
  const beforeHealth = await readHealth(REMINDERS_HEALTH_URL);
  assertHealthyReminderState(beforeHealth);
  const previousVersion = readActiveVersion(REMINDERS_WORKER_NAME, REMINDERS_CONFIG);
  const migrations = runWrangler(
    ['d1', 'migrations', 'list', REMINDERS_DATABASE, '--remote', '--config', REMINDERS_CONFIG],
    { capture: true },
  );
  assertNoPendingMigrations(migrations);

  let deployed = false;
  try {
    runWrangler([
      'deploy',
      '--config',
      REMINDERS_CONFIG,
      '--strict',
      '--keep-vars',
      '--message',
      deploymentMessage('whatsapp-reminders'),
      '--var',
      `REMINDER_AUTOMATION_ENABLED:${beforeHealth.automation_enabled}`,
      '--var',
      `REMINDER_RETENTION_ENABLED:${beforeHealth.retention_enabled}`,
    ]);
    deployed = true;
    await waitForActiveVersion(
      REMINDERS_WORKER_NAME,
      REMINDERS_CONFIG,
      (activeVersion) => activeVersion !== previousVersion,
    );
    await waitForHealth(beforeHealth);
  } catch (error) {
    if (deployed) {
      await rollback(
        REMINDERS_WORKER_NAME,
        REMINDERS_CONFIG,
        previousVersion,
        `Automatic rollback after failed health check for ${process.env.GITHUB_SHA?.trim() || 'local'}`,
      );
      await waitForHealth(beforeHealth);
    }
    throw error;
  }
}

export async function deployEmailWorker() {
  requireCloudflareCredentials();
  const previousVersion = readActiveVersion(EMAIL_WORKER_NAME, EMAIL_CONFIG);
  let deployed = false;

  try {
    runWrangler([
      'deploy',
      '--config',
      EMAIL_CONFIG,
      '--strict',
      '--keep-vars',
      '--message',
      deploymentMessage('email-service'),
    ]);
    deployed = true;
    await waitForActiveVersion(EMAIL_WORKER_NAME, EMAIL_CONFIG, (activeVersion) => activeVersion !== previousVersion);
  } catch (error) {
    if (deployed) {
      await rollback(
        EMAIL_WORKER_NAME,
        EMAIL_CONFIG,
        previousVersion,
        `Automatic rollback after failed deployment verification for ${process.env.GITHUB_SHA?.trim() || 'local'}`,
      );
    }
    throw error;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const [component] = process.argv.slice(2);
  if (component === 'whatsapp-reminders') {
    await deployReminderWorker();
  } else if (component === 'email-service') {
    await deployEmailWorker();
  } else {
    throw new Error('Usage: node scripts/worker-deployment.mjs <whatsapp-reminders|email-service>');
  }
}
