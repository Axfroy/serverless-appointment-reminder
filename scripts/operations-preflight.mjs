import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';

import { parse, printParseErrorCode } from 'jsonc-parser';

const WORKER_CONFIG_PATH = 'workers/whatsapp-reminders/wrangler.jsonc';
const WORKER_MIGRATIONS_PATH = 'workers/whatsapp-reminders/migrations';
const WORKER_RUNBOOK_PATH = 'docs/whatsapp-reminders-runbook.md';
const QUALITY_WORKFLOW_PATH = '.github/workflows/quality.yml';
const WORKER_DEPLOYMENT_WORKFLOW_PATH = '.github/workflows/deploy-workers.yml';
const SECONDARY_RUNBOOK_PATHS = ['docs/whatsapp-reminders-integrity.md', 'docs/admin-appointments-runbook.md'];
const PAGES_ROUTES_PATH = 'public/_routes.json';
const REQUIRED_PAGES_FUNCTION_ROUTES = [
  '/admin',
  '/admin/*',
  '/api/admin',
  '/api/admin/*',
  '/api/contact',
  '/api/intake/*',
];
const FORBIDDEN_NESTED_ADMIN_MIDDLEWARE = ['functions/admin/_middleware.ts', 'functions/api/admin/_middleware.ts'];

const REQUIRED_MIGRATIONS = [
  '0001_whatsapp_reminders.sql',
  '0002_button_reply_tracking.sql',
  '0003_reply_correlation.sql',
  '0004_operational_maintenance_indexes.sql',
  '0005_operational_incidents.sql',
  '0006_phone_hash_pepper_identity.sql',
  '0007_canonical_reply_privacy_guard.sql',
  '0008_single_reminder_per_occurrence.sql',
  '0009_queue_payload_integrity.sql',
];

const REQUIRED_CRONS = ['0 13 * * *', '*/15 * * * *', '30 12 * * *'];
const PRIMARY_QUEUE = 'appointment-reminders-whatsapp-reminders';
const DLQ = 'appointment-reminders-whatsapp-reminders-dlq';
const REMINDERS_DATABASE_ID = '<your-d1-database-id>';

const PUBLICATION_CRITICAL_PREFIXES = [
  '.github/',
  'docs/',
  'functions/',
  'migrations/',
  'public/',
  'scripts/',
  'src/',
  'tests/',
  'workers/',
];

const PUBLICATION_CRITICAL_FILES = new Set([
  '.gitignore',
  'NEXT_STEPS.md',
  'README.md',
  'astro.config.mjs',
  'eslint.config.mjs',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
]);

const RELEASE_PROFILES = {
  paused: {
    automationEnabled: 'false',
    retentionEnabled: 'false',
  },
  activation: {
    automationEnabled: 'true',
    retentionEnabled: 'false',
  },
  'retention-activation': {
    automationEnabled: 'true',
    retentionEnabled: 'true',
  },
};

function inferReleaseProfile(config) {
  const vars = config?.vars ?? {};
  return (
    Object.entries(RELEASE_PROFILES).find(
      ([, profile]) =>
        vars.REMINDER_AUTOMATION_ENABLED === profile.automationEnabled &&
        vars.REMINDER_RETENTION_ENABLED === profile.retentionEnabled,
    )?.[0] ?? 'paused'
  );
}

const FORBIDDEN_PLAINTEXT_VARS = new Set([
  'GOOGLE_PRIVATE_KEY',
  'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY',
  'META_APP_SECRET',
  'META_ACCESS_TOKEN',
  'META_WEBHOOK_APP_SECRET',
  'PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN',
  'PHONE_HASH_PEPPER',
  'REMINDER_ONLY_PHONE',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_VERIFY_TOKEN',
  'YCLOUD_API_KEY',
  'YCLOUD_SENDER_PHONE',
  'YCLOUD_WEBHOOK_SECRET',
]);

const ALLOWED_PLAINTEXT_VARS = new Set([
  'MAX_MESSAGES_PER_RUN',
  'REMINDER_AUTOMATION_ENABLED',
  'REMINDER_RETENTION_ENABLED',
  'SEND_DELAY_MS',
  'SEND_JITTER_MS',
  'WHATSAPP_GRAPH_VERSION',
  'WHATSAPP_PROVIDER',
  'WHATSAPP_TEMPLATE_LANG',
  'WHATSAPP_TEMPLATE_NAME',
]);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizePath(path) {
  return path.replaceAll('\\', '/').replace(/^\.\/+/, '');
}

function sameStringSet(actual, expected) {
  return actual.length === expected.length && expected.every((value) => actual.includes(value));
}

function requireEqual(errors, actual, expected, label) {
  if (actual !== expected) {
    errors.push(`${label} must be ${JSON.stringify(expected)}.`);
  }
}

function validateConsumer(errors, consumer, expected) {
  if (!consumer) {
    errors.push(`Missing Queue consumer ${expected.queue}.`);
    return;
  }

  for (const [key, value] of Object.entries(expected)) {
    requireEqual(errors, consumer[key], value, `Queue consumer ${expected.queue}.${key}`);
  }
}

export function validateWorkerConfig(config, { releaseProfile = 'paused' } = {}) {
  const errors = [];
  const vars = config?.vars ?? {};
  const queues = config?.queues ?? {};
  const producers = asArray(queues.producers);
  const consumers = asArray(queues.consumers);
  const d1Databases = asArray(config?.d1_databases);
  const crons = asArray(config?.triggers?.crons);
  const expectedProfile = RELEASE_PROFILES[releaseProfile];

  if (!expectedProfile) {
    return [`Unknown release profile ${JSON.stringify(releaseProfile)}.`];
  }

  requireEqual(errors, config?.name, 'appointment-reminders-whatsapp-reminders', 'Worker name');
  requireEqual(errors, config?.main, 'src/index.ts', 'Worker entrypoint');
  requireEqual(errors, config?.workers_dev, true, 'Worker workers_dev');
  requireEqual(errors, config?.preview_urls, false, 'Worker preview_urls');
  requireEqual(
    errors,
    vars.REMINDER_AUTOMATION_ENABLED,
    expectedProfile.automationEnabled,
    `REMINDER_AUTOMATION_ENABLED for ${releaseProfile} profile`,
  );
  requireEqual(
    errors,
    vars.REMINDER_RETENTION_ENABLED,
    expectedProfile.retentionEnabled,
    `REMINDER_RETENTION_ENABLED for ${releaseProfile} profile`,
  );

  if (Object.keys(config?.env ?? {}).length > 0) {
    errors.push('Environment-specific Wrangler configuration is not covered by this preflight.');
  }

  if (!['meta', 'ycloud'].includes(vars.WHATSAPP_PROVIDER)) {
    errors.push('WHATSAPP_PROVIDER must be either "meta" or "ycloud".');
  }

  for (const key of Object.keys(vars)) {
    if (FORBIDDEN_PLAINTEXT_VARS.has(key)) {
      errors.push(`${key} must be configured as a secret, not a plaintext Worker var.`);
    } else if (!ALLOWED_PLAINTEXT_VARS.has(key)) {
      errors.push(`${key} is not approved as a plaintext Worker var.`);
    }
  }

  if (!sameStringSet(crons, REQUIRED_CRONS)) {
    errors.push(`Worker crons must be exactly: ${REQUIRED_CRONS.join(', ')}.`);
  }

  if (producers.length !== 1 || producers[0]?.binding !== 'REMINDER_QUEUE' || producers[0]?.queue !== PRIMARY_QUEUE) {
    errors.push(`Worker must expose only REMINDER_QUEUE as producer for ${PRIMARY_QUEUE}.`);
  }

  if (consumers.length !== 2) {
    errors.push('Worker must have exactly the primary and DLQ consumers.');
  }

  validateConsumer(
    errors,
    consumers.find((consumer) => consumer?.queue === PRIMARY_QUEUE),
    {
      queue: PRIMARY_QUEUE,
      max_batch_size: 1,
      max_batch_timeout: 5,
      max_retries: 0,
      max_concurrency: 1,
      dead_letter_queue: DLQ,
    },
  );
  const dlqConsumer = consumers.find((consumer) => consumer?.queue === DLQ);
  validateConsumer(errors, dlqConsumer, {
    queue: DLQ,
    max_batch_size: 1,
    max_batch_timeout: 5,
    max_retries: 10,
    retry_delay: 300,
    max_concurrency: 1,
  });
  if (dlqConsumer && 'dead_letter_queue' in dlqConsumer) {
    errors.push(`${DLQ} must not retain failed quarantine payloads in another dead-letter Queue.`);
  }

  const remindersDatabase = d1Databases.find((database) => database?.binding === 'REMINDERS_DB');
  if (d1Databases.length !== 1 || !remindersDatabase) {
    errors.push('Worker must expose exactly one D1 binding named REMINDERS_DB.');
  } else {
    requireEqual(
      errors,
      remindersDatabase.database_name,
      'appointment-reminders-whatsapp-reminders-production',
      'REMINDERS_DB database_name',
    );
    requireEqual(errors, remindersDatabase.database_id, REMINDERS_DATABASE_ID, 'REMINDERS_DB database_id');
    requireEqual(errors, remindersDatabase.migrations_dir, 'migrations', 'REMINDERS_DB migrations_dir');
  }

  return errors;
}

export function validateMigrationNames(names) {
  const errors = [];
  const sortedNames = [...names].sort();
  const ids = [];

  for (const name of sortedNames) {
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
    if (!match) {
      errors.push(`Invalid Worker migration filename: ${name}.`);
      continue;
    }
    ids.push(Number(match[1]));
  }

  for (let index = 0; index < ids.length; index += 1) {
    if (ids[index] !== index + 1) {
      errors.push(`Worker migrations must be sequential from 0001; found ${String(ids[index]).padStart(4, '0')}.`);
      break;
    }
  }

  for (const required of REQUIRED_MIGRATIONS) {
    if (!sortedNames.includes(required)) {
      errors.push(`Missing required Worker migration ${required}.`);
    }
  }

  return errors;
}

export function validatePagesRoutes(config) {
  const errors = [];
  const includes = asArray(config?.include);
  const excludes = asArray(config?.exclude);

  requireEqual(errors, config?.version, 1, `${PAGES_ROUTES_PATH} version`);
  if (!sameStringSet(includes, REQUIRED_PAGES_FUNCTION_ROUTES)) {
    errors.push(`${PAGES_ROUTES_PATH} include routes must be exactly: ${REQUIRED_PAGES_FUNCTION_ROUTES.join(', ')}.`);
  }
  if (excludes.length !== 0) {
    errors.push(`${PAGES_ROUTES_PATH} must not exclude private or API routes.`);
  }

  return errors;
}

export function isPublicationCriticalPath(path) {
  const normalized = normalizePath(path);
  return (
    PUBLICATION_CRITICAL_FILES.has(normalized) ||
    PUBLICATION_CRITICAL_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

export function findChangedCriticalPaths(statusOutput) {
  const paths = new Set();
  const entries = statusOutput.split('\0');

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;

    const status = entry.slice(0, 2);
    const path = normalizePath(entry.slice(3));
    if (isPublicationCriticalPath(path)) paths.add(path);

    if (/[RC]/u.test(status)) {
      const previousPath = normalizePath(entries[index + 1] ?? '');
      if (isPublicationCriticalPath(previousPath)) paths.add(previousPath);
      index += 1;
    }
  }

  return [...paths].sort();
}

function readRequiredFile(rootDir, relativePath, errors) {
  const absolutePath = resolve(rootDir, relativePath);
  if (!existsSync(absolutePath)) {
    errors.push(`Missing required file ${relativePath}.`);
    return '';
  }
  return readFileSync(absolutePath, 'utf8');
}

function validateSourceContracts(rootDir) {
  const errors = [];
  const contracts = [
    {
      path: 'workers/whatsapp-reminders/src/index.ts',
      patterns: [
        [/\bexport class RemindersOperations extends WorkerEntrypoint/u, 'named RemindersOperations RPC entrypoint'],
        [/\blistAppointments\(/u, 'listAppointments RPC method'],
      ],
    },
    {
      path: 'functions/api/admin/appointments.ts',
      patterns: [
        [/\bREMINDERS_OPERATIONS\b/u, 'private REMINDERS_OPERATIONS binding'],
        [/\bprojectAppointmentListResponse\(/u, 'runtime privacy projection'],
        [/\bAPPOINTMENTS_RPC_TIMEOUT_MS\b/u, 'bounded RPC timeout'],
      ],
    },
    {
      path: 'src/utils/appointments.ts',
      patterns: [
        [/\bAPPOINTMENTS_RPC_CONTRACT_VERSION = 1\b/u, 'versioned appointments RPC contract'],
        [/value\.contract_version !== APPOINTMENTS_RPC_CONTRACT_VERSION/u, 'appointments RPC version validation'],
      ],
    },
    {
      path: 'docs/admin-appointments-runbook.md',
      patterns: [
        [/\bGET \/api\/admin\/appointments\b/u, 'authenticated appointments API smoke test'],
        [/\bWorker productivo esperado\b/u, 'Service Binding target verification'],
        [/\b0009_queue_payload_integrity\.sql\b/u, 'minimum compatible rollback baseline'],
        [/\bconservar[\s\S]{0,100}entrypoint nombrado `RemindersOperations`/u, 'RPC-aware Pages rollback contract'],
      ],
    },
    {
      path: 'docs/whatsapp-reminders-integrity.md',
      patterns: [
        [/Restaurar D1 no revierte mensajes ya aceptados/u, 'external-state restoration warning'],
        [/\bqueues pause-delivery appointment-reminders-whatsapp-reminders\b/u, 'primary Queue restoration pause'],
        [/\bqueues purge appointment-reminders-whatsapp-reminders\b/u, 'reconciled Queue restoration purge'],
        [/\bDesconectar en YCloud y Meta ambos webhooks productivos\b/u, 'webhook restoration isolation'],
        [/Reaplicar las migraciones requeridas/u, 'post-restoration migration contract'],
        [/\bREMINDER_ONLY_PHONE\b/u, 'restricted post-restoration verification'],
      ],
    },
    {
      path: 'functions/_middleware.ts',
      patterns: [
        [/\brequireAdminAccess\b/u, 'root admin access middleware'],
        [/pathname === '\/admin'/u, 'exact admin root protection'],
        [/\bpathname\.startsWith\('\/admin\/'\)/u, 'admin page subtree protection'],
        [/pathname === '\/api\/admin'/u, 'exact admin API root protection'],
        [/\bpathname\.startsWith\('\/api\/admin\/'\)/u, 'admin API subtree protection'],
        [/return await context\.next\(\)/u, 'public route passthrough'],
      ],
    },
    {
      path: 'functions/_shared/admin-access.ts',
      patterns: [
        [/if \(!domain \|\| !aud\)/u, 'fail-closed Access configuration'],
        [/allowedEmails\.length === 0/u, 'fail-closed admin allowlist'],
        [/X-Robots-Tag/u, 'private admin response headers'],
      ],
    },
    {
      path: 'public/_headers',
      patterns: [
        [/\/admin\/\*/u, 'private admin page headers'],
        [/\/api\/admin\/\*/u, 'private admin API headers'],
        [/X-Robots-Tag: noindex, nofollow/u, 'admin search exclusion'],
      ],
    },
    {
      path: 'src/utils/sitemap.mjs',
      patterns: [[/pathname\.startsWith\('\/admin\/'\)/u, 'private admin sitemap exclusion']],
    },
    {
      path: 'workers/whatsapp-reminders/src/db/reminder-replies.ts',
      patterns: [
        [/\bCANONICAL_REPLY_TEXT_BY_KIND\b/u, 'canonical operational reply allowlist'],
        [/\bassertCanonicalReply\(/u, 'runtime canonical reply persistence guard'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/migrations/0007_canonical_reply_privacy_guard.sql',
      patterns: [
        [/DELETE FROM reminder_replies\s+WHERE kind = 'other'/u, 'legacy free-text reply cleanup'],
        [/CREATE TRIGGER IF NOT EXISTS reminder_replies_canonical_insert/u, 'canonical reply insert trigger'],
        [/CREATE TRIGGER IF NOT EXISTS reminder_replies_canonical_update/u, 'canonical reply update trigger'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/migrations/0008_single_reminder_per_occurrence.sql',
      patterns: [
        [
          /CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_messages_occurrence\s+ON reminder_messages \(calendar_event_id, event_start_at\)/u,
          'single reminder per occurrence guard',
        ],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/migrations/0009_queue_payload_integrity.sql',
      patterns: [
        [/ADD COLUMN queue_payload_hash TEXT/u, 'persisted Queue payload integrity hash'],
        [/failure_code = 'queue_payload_unverifiable'/u, 'fail-closed historical Queue payload cleanup'],
        [/CREATE TRIGGER IF NOT EXISTS reminder_messages_queue_payload_hash_insert/u, 'required Queue payload hash'],
        [/CREATE TRIGGER IF NOT EXISTS reminder_messages_queue_payload_hash_update/u, 'immutable Queue payload hash'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/src/db/phone-hash-identity.ts',
      patterns: [[/if \(!options\.allowInitialize\)/u, 'fail-closed phone hash identity bootstrap guard']],
    },
    {
      path: 'workers/whatsapp-reminders/src/jobs/send-reminder.ts',
      patterns: [
        [/assertPhoneHashPepperIdentity/u, 'Queue consumer phone hash identity verification'],
        [/hashReminderQueueMessage/u, 'complete Queue payload integrity verification'],
        [/hashPhone\(message\.recipient_phone, phoneHashPepper\)/u, 'Queue recipient phone hash integrity check'],
        [/holdQueuePayloadMismatch/u, 'fail-closed Queue payload mismatch handling'],
        [/Queue payload referenced a missing reminder/u, 'fail-closed missing Queue reminder handling'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/src/db/reminder-messages.ts',
      patterns: [
        [/failure_code = 'queue_payload_mismatch'/u, 'persisted Queue payload mismatch classification'],
        [/export async function holdQueuePayloadMismatch[\s\S]*await db\.batch/u, 'atomic Queue payload mismatch hold'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/src/operations/queue.ts',
      patterns: [
        [/\bisReminderQueueMessage\(/u, 'runtime Queue payload validation'],
        [/INVALID_QUEUE_PAYLOAD_HOLD_REASON/u, 'fail-closed invalid Queue payload hold'],
      ],
    },
    {
      path: 'workers/whatsapp-reminders/src/handlers/fetch.ts',
      patterns: [
        [
          /env\.PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN\?\.trim\(\)/u,
          'explicit health-only phone hash identity bootstrap gate',
        ],
        [/\bsecureEqualStrings\(/u, 'secure phone hash identity bootstrap token comparison'],
      ],
    },
    {
      path: 'package.json',
      patterns: [
        [
          /"test:unit:reminders": "node --experimental-strip-types --test tests\/unit\/appointments\.test\.ts/u,
          'reminder-specific unit test script',
        ],
        [/"test:e2e:site": "playwright test tests\/e2e\/smoke\.spec\.ts/u, 'site-specific E2E test script'],
        [/"test:e2e:admin": "playwright test tests\/e2e\/admin-shell\.spec\.ts/u, 'admin-specific E2E test script'],
        [
          /"check:worker": "pnpm check:reminders-worker && pnpm check:email-worker"/u,
          'dry-run validation for both Workers',
        ],
        [
          /"release:check": "pnpm preflight:publish && pnpm audit:high && pnpm validate"/u,
          'release gate that checks publication completeness and dependencies before validation',
        ],
        [
          /"release:activation": "pnpm preflight:publish:activation && pnpm audit:high && pnpm validate:activation"/u,
          'explicit automation activation release gate',
        ],
        [
          /"release:retention-activation": "pnpm preflight:publish:retention-activation && pnpm audit:high && pnpm validate:retention-activation"/u,
          'explicit retention activation release gate',
        ],
      ],
    },
    {
      path: 'scripts/worker-deployment.mjs',
      patterns: [
        [/assertNoPendingMigrations\(migrations\)/u, 'pending D1 migration deployment guard'],
        [/--keep-vars/u, 'Worker variable preservation'],
        [/REMINDER_AUTOMATION_ENABLED:/u, 'automation state preservation'],
        [/REMINDER_RETENTION_ENABLED:/u, 'retention state preservation'],
        [/await rollback\(/u, 'verified automatic rollback'],
        [/waitForHealth\(beforeHealth\)/u, 'post-deployment health verification'],
        [/activeVersion !== previousVersion/u, 'email deployment version verification'],
      ],
    },
  ];

  for (const contract of contracts) {
    const source = readRequiredFile(rootDir, contract.path, errors);
    for (const [pattern, description] of contract.patterns) {
      if (source && !pattern.test(source)) {
        errors.push(`${contract.path} is missing ${description}.`);
      }
    }
  }

  return errors;
}

export function validateQualityWorkflow(source) {
  const errors = [];
  const requiredPatterns = [
    [/pull_request:/u, 'pull request trigger'],
    [/push:\s*[\s\S]*branches:\s*[\s\S]*- main/u, 'main push trigger'],
    [/fetch-depth: 0/u, 'complete history for path detection'],
    [/node scripts\/quality-changes\.mjs/u, 'path-aware quality classification'],
    [/name: Validate application and Worker/u, 'stable required check name'],
    [/needs: changes/u, 'quality gate depends on path classification'],
    [/pnpm test:e2e:site/u, 'site-only E2E path'],
    [/pnpm test:e2e:admin/u, 'admin-only E2E path'],
    [/pnpm check:reminders-worker/u, 'reminders-only Worker validation'],
    [/pnpm check:email-worker/u, 'email-only Worker validation'],
    [/needs\.changes\.outputs\.full == 'true'/u, 'full validation fallback'],
  ];

  for (const [pattern, description] of requiredPatterns) {
    if (!pattern.test(source)) {
      errors.push(`${QUALITY_WORKFLOW_PATH} is missing ${description}.`);
    }
  }

  if (/name: Validate Worker bundle\s*\n\s*run: pnpm check:worker/u.test(source)) {
    errors.push(`${QUALITY_WORKFLOW_PATH} must not run all Worker bundle checks unconditionally.`);
  }

  return errors;
}

export function validateWorkerDeploymentWorkflow(source) {
  const errors = [];
  const requiredPatterns = [
    [/push:\s*[\s\S]*branches:\s*[\s\S]*- main/u, 'pushes to main trigger'],
    [/cancel-in-progress: false/u, 'non-cancelling deployment concurrency'],
    [/fetch-depth: 0/u, 'complete history for path detection'],
    [/run: pnpm release:check/u, 'single complete release gate'],
    [/environment: production-whatsapp/u, 'WhatsApp production environment'],
    [/environment: production-email/u, 'email production environment'],
    [/secrets\.CLOUDFLARE_API_TOKEN/u, 'environment-scoped Cloudflare API token'],
    [/secrets\.CLOUDFLARE_ACCOUNT_ID/u, 'environment-scoped Cloudflare account ID'],
    [/node scripts\/worker-changes\.mjs/u, 'Worker path classification'],
    [/src\/utils\/reminder-operational-status\.ts/u, 'reminder operational status shared dependency'],
    [/node scripts\/worker-deployment\.mjs whatsapp-reminders/u, 'reminders deployment helper'],
    [/node scripts\/worker-deployment\.mjs email-service/u, 'email deployment helper'],
  ];

  for (const [pattern, description] of requiredPatterns) {
    if (!pattern.test(source)) {
      errors.push(`${WORKER_DEPLOYMENT_WORKFLOW_PATH} is missing ${description}.`);
    }
  }
  if (/\bpull_request:/u.test(source)) {
    errors.push(`${WORKER_DEPLOYMENT_WORKFLOW_PATH} must not deploy from pull requests.`);
  }

  return errors;
}

function validateOrderedRunbookSection(path, label, source, stages) {
  const errors = [];
  const positions = new Map();

  if (!source) {
    return [`${path} is missing the ${label} section.`];
  }

  for (const [marker, description] of stages) {
    const position = source.indexOf(marker);
    positions.set(marker, position);
    if (position === -1) {
      errors.push(`${path} ${label} is missing ${description}.`);
    }
  }

  const orderedMarkers = stages.map(([marker]) => marker);
  for (let index = 1; index < orderedMarkers.length; index += 1) {
    const previous = orderedMarkers[index - 1];
    const current = orderedMarkers[index];
    const previousPosition = positions.get(previous);
    const currentPosition = positions.get(current);
    if (previousPosition !== -1 && currentPosition !== -1 && previousPosition > currentPosition) {
      errors.push(`${path} ${label} must place ${JSON.stringify(previous)} before ${JSON.stringify(current)}.`);
    }
  }

  return errors;
}

export function validateReleaseRunbook(source) {
  const errors = [];
  const sectionStart = source.indexOf('### Despliegue controlado');
  const sectionEnd = source.indexOf('### Activación', sectionStart + 1);
  const rollout = sectionStart === -1 ? '' : source.slice(sectionStart, sectionEnd === -1 ? undefined : sectionEnd);
  const requiredStages = [
    ['pnpm release:check', 'release gate'],
    ['REMINDER_AUTOMATION_ENABLED=false', 'disabled automation verification'],
    ['REMINDER_RETENTION_ENABLED=false', 'disabled retention verification'],
    ['Registrar un bookmark de Time Travel', 'Time Travel bookmark'],
    ['exportar una copia SQL', 'SQL backup'],
    ['HAVING COUNT(*) > 1', 'occurrence duplicate precheck'],
    ['npx wrangler d1 migrations apply', 'remote migration apply command'],
    ['Estos resultados son bloqueantes', 'blocking postcheck results'],
    ['PRAGMA foreign_key_check', 'foreign key postcheck'],
    ['npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc', 'Worker deploy command'],
    [
      'Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health',
      'health verification',
    ],
    ['npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN', 'bootstrap secret removal'],
  ];
  errors.push(...validateOrderedRunbookSection(WORKER_RUNBOOK_PATH, 'controlled rollout', rollout, requiredStages));

  const healthMarker = 'Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health';
  const bootstrapDelete = rollout.indexOf('npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN');
  const lastHealth = rollout.lastIndexOf(healthMarker);
  if (bootstrapDelete !== -1 && lastHealth <= bootstrapDelete) {
    errors.push(
      `${WORKER_RUNBOOK_PATH} controlled rollout must verify health again after deleting the bootstrap secret.`,
    );
  }

  if (/\+\d{10,15}\b/u.test(source)) {
    errors.push(`${WORKER_RUNBOOK_PATH} must not contain compact E.164 phone numbers.`);
  }

  const activationStart = source.indexOf('### Activación');
  const rollbackStart = source.indexOf('## Rollback y limpieza');
  const activation =
    activationStart === -1 ? '' : source.slice(activationStart, rollbackStart === -1 ? undefined : rollbackStart);
  const rollback = rollbackStart === -1 ? '' : source.slice(rollbackStart);
  errors.push(
    ...validateOrderedRunbookSection(WORKER_RUNBOOK_PATH, 'activation', activation, [
      ['REMINDER_ONLY_PHONE', 'restricted activation secret'],
      ['restricted_to_test_phone=true', 'pre-activation restricted health verification'],
      ['/admin/turnos/', 'appointments prevalidation'],
      ['invalid_operational_name', 'actionable Calendar integrity review'],
      ['pnpm release:activation', 'restricted activation release gate'],
    ]),
    ...validateOrderedRunbookSection(WORKER_RUNBOOK_PATH, 'rollback', rollback, [
      ['REMINDER_AUTOMATION_ENABLED=false', 'paused automation before provider rollback'],
      ['pnpm release:check', 'paused rollback release gate'],
      ['confirmar `/health` con automatización apagada', 'paused rollback health verification'],
      ['reminder_messages', 'provider/D1 reconciliation before reactivation'],
      ['REMINDER_ONLY_PHONE', 'restricted rollback secret'],
      ['restricted_to_test_phone=true', 'pre-activation rollback restriction verification'],
      ['pnpm release:activation', 'restricted rollback activation gate'],
    ]),
  );

  errors.push(...validateWranglerD1Config(WORKER_RUNBOOK_PATH, source));

  return errors;
}

export function validateRestorationRunbook(path, source) {
  const sectionStart = source.indexOf('### Restauración por bookmark');
  const sectionEnd = source.indexOf('## Checklist antes del tablero', sectionStart + 1);
  const restoration = sectionStart === -1 ? '' : source.slice(sectionStart, sectionEnd === -1 ? undefined : sectionEnd);

  const errors = validateOrderedRunbookSection(path, 'restoration', restoration, [
    ['REMINDER_AUTOMATION_ENABLED=false', 'disabled automation'],
    ['REMINDER_RETENTION_ENABLED=false', 'disabled retention'],
    ['eliminar temporalmente los tres', 'Cron Trigger isolation'],
    ['no quede una ejecución en vuelo', 'in-flight cron verification'],
    ['Desconectar en YCloud y Meta ambos webhooks productivos', 'webhook isolation'],
    ['queues pause-delivery appointment-reminders-whatsapp-reminders ', 'primary Queue pause'],
    ['queues pause-delivery appointment-reminders-whatsapp-reminders-dlq ', 'DLQ pause'],
    ['queues purge appointment-reminders-whatsapp-reminders ', 'primary Queue purge'],
    ['queues purge appointment-reminders-whatsapp-reminders-dlq ', 'DLQ purge'],
    ['npx wrangler d1 time-travel restore', 'D1 restore command'],
    ['Reaplicar las migraciones requeridas', 'required migration reapplication'],
    ['Ejecutar todos los postchecks', 'complete post-restoration checks'],
    ['queued_without_payload_hash = 0', 'Queue payload integrity postcheck'],
    ['invalid_replies = 0', 'canonical reply postcheck'],
    ['PRAGMA foreign_key_check', 'post-restoration integrity check'],
    ['Confirmar la identidad de', 'phone hash identity verification'],
    ['npx wrangler secret put PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN', 'conditional identity bootstrap'],
    [
      'Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health',
      'bootstrap health verification',
    ],
    ['npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN', 'bootstrap secret removal'],
    ['Reconciliar nuevamente', 'post-restoration external-state reconciliation'],
    ['pnpm release:check', 'paused baseline release gate'],
    ['npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc', 'paused baseline redeploy'],
    ['restaurar los tres Cron Triggers', 'Cron Trigger restoration'],
    ['Confirmar los triggers esperados y `/health`', 'Cron Trigger and health verification'],
    ['Reconectar los webhooks YCloud y Meta', 'webhook reconnection'],
    ['restricted_to_test_phone=true', 'restricted restoration test verification'],
    ['queues resume-delivery appointment-reminders-whatsapp-reminders ', 'primary Queue resume'],
    ['queues resume-delivery appointment-reminders-whatsapp-reminders-dlq ', 'DLQ resume'],
  ]);

  const healthMarker = 'Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health';
  const bootstrapDelete = restoration.indexOf('npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN');
  const lastHealth = restoration.lastIndexOf(healthMarker);
  if (bootstrapDelete !== -1 && lastHealth <= bootstrapDelete) {
    errors.push(`${path} restoration must verify health again after deleting the bootstrap secret.`);
  }

  return errors;
}

export function validateWranglerD1Config(path, source) {
  const errors = [];
  const commands = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('npx wrangler d1 '));

  for (const command of commands) {
    if (!command.includes('--config workers/whatsapp-reminders/wrangler.jsonc')) {
      errors.push(`${path} must give every Wrangler D1 command the reminders Worker config explicitly.`);
      break;
    }
  }
  const remoteCommands = commands.filter((command) =>
    [
      'npx wrangler d1 execute ',
      'npx wrangler d1 export ',
      'npx wrangler d1 migrations apply ',
      'npx wrangler d1 migrations list ',
    ].some((prefix) => command.startsWith(prefix)),
  );
  if (remoteCommands.some((command) => !command.includes('--remote'))) {
    errors.push(`${path} must mark every production Wrangler D1 command as remote explicitly.`);
  }

  return errors;
}

export function validateSecondaryRunbook(path, source) {
  const errors = [];

  if (!source.includes(WORKER_RUNBOOK_PATH)) {
    errors.push(`${path} must delegate production migration rollout to ${WORKER_RUNBOOK_PATH}.`);
  }
  if (source.includes('npx wrangler d1 migrations apply')) {
    errors.push(`${path} must not contain a direct remote migration apply command.`);
  }
  if (path === 'docs/whatsapp-reminders-integrity.md') {
    errors.push(...validateRestorationRunbook(path, source));
  }
  errors.push(...validateWranglerD1Config(path, source));

  return errors;
}

export function validateSecondaryRunbooks(rootDir) {
  const errors = [];

  for (const path of SECONDARY_RUNBOOK_PATHS) {
    const source = readRequiredFile(rootDir, path, errors);
    if (!source) continue;
    errors.push(...validateSecondaryRunbook(path, source));
  }

  return errors;
}

export function validateSecretIgnorePolicy(source) {
  const rules = new Set(
    source
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  );
  const requiredRules = ['.env*', '!.env.example', '**/.dev.vars*', '**/.wrangler/', 'backups/'];

  return requiredRules
    .filter((rule) => !rules.has(rule))
    .map((rule) => `.gitignore must contain ${JSON.stringify(rule)} to protect local secrets and backups.`);
}

export function findTrackedSensitivePaths(trackedFiles) {
  return trackedFiles
    .map(normalizePath)
    .filter((path) => {
      const segments = path.split('/');
      const basename = segments.at(-1) ?? '';
      const extension = basename.includes('.') ? basename.slice(basename.lastIndexOf('.')).toLowerCase() : '';

      if (path === '.env.example') return false;
      return (
        basename === '.env' ||
        basename.startsWith('.env.') ||
        basename === '.dev.vars' ||
        basename.startsWith('.dev.vars.') ||
        path.startsWith('backups/') ||
        segments.includes('.wrangler') ||
        ['.key', '.p12', '.pem', '.pfx'].includes(extension)
      );
    })
    .sort();
}

function parseWorkerConfig(rootDir) {
  const source = readFileSync(resolve(rootDir, WORKER_CONFIG_PATH), 'utf8');
  const parseErrors = [];
  const config = parse(source, parseErrors, { allowTrailingComma: true });
  if (parseErrors.length > 0) {
    throw new Error(
      `Invalid ${WORKER_CONFIG_PATH}: ${parseErrors.map((error) => printParseErrorCode(error.error)).join(', ')}.`,
    );
  }
  return config;
}

function getGitStatus(rootDir) {
  const result = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
  });

  if (result.status !== 0) {
    throw new Error(`Unable to inspect Git status: ${result.stderr.trim() || 'git status failed'}.`);
  }

  return result.stdout;
}

function getGitTrackedFiles(rootDir) {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
  });

  if (result.status !== 0) {
    throw new Error(`Unable to inspect tracked files: ${result.stderr.trim() || 'git ls-files failed'}.`);
  }

  return result.stdout.split('\0').filter(Boolean);
}

/**
 * @param {{ rootDir?: string, requireClean?: boolean, releaseProfile?: string, gitStatus?: string, trackedFiles?: string[] }} [options]
 */
export function runPreflight({
  rootDir = resolve('.'),
  requireClean = false,
  releaseProfile,
  gitStatus,
  trackedFiles,
} = {}) {
  const errors = [];

  try {
    const workerConfig = parseWorkerConfig(rootDir);
    errors.push(
      ...validateWorkerConfig(workerConfig, {
        releaseProfile: releaseProfile ?? inferReleaseProfile(workerConfig),
      }),
    );
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'Unable to parse Worker configuration.');
  }

  const migrationsDir = resolve(rootDir, WORKER_MIGRATIONS_PATH);
  if (!existsSync(migrationsDir)) {
    errors.push(`Missing required directory ${WORKER_MIGRATIONS_PATH}.`);
  } else {
    const migrationNames = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
      .map((entry) => entry.name);
    errors.push(...validateMigrationNames(migrationNames));
  }

  errors.push(...validateSourceContracts(rootDir));
  errors.push(...validateQualityWorkflow(readRequiredFile(rootDir, QUALITY_WORKFLOW_PATH, errors)));
  errors.push(...validateWorkerDeploymentWorkflow(readRequiredFile(rootDir, WORKER_DEPLOYMENT_WORKFLOW_PATH, errors)));
  try {
    errors.push(...validatePagesRoutes(JSON.parse(readRequiredFile(rootDir, PAGES_ROUTES_PATH, errors))));
  } catch {
    errors.push(`Invalid ${PAGES_ROUTES_PATH}.`);
  }
  for (const path of FORBIDDEN_NESTED_ADMIN_MIDDLEWARE) {
    if (existsSync(resolve(rootDir, path))) {
      errors.push(`${path} must not duplicate the root admin middleware.`);
    }
  }
  errors.push(...validateReleaseRunbook(readRequiredFile(rootDir, WORKER_RUNBOOK_PATH, errors)));
  errors.push(...validateSecondaryRunbooks(rootDir));
  errors.push(...validateSecretIgnorePolicy(readRequiredFile(rootDir, '.gitignore', errors)));

  try {
    const sensitivePaths = findTrackedSensitivePaths(trackedFiles ?? getGitTrackedFiles(rootDir));
    if (sensitivePaths.length > 0) {
      errors.push(`Git tracks sensitive local files:\n  - ${sensitivePaths.join('\n  - ')}`);
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'Unable to inspect tracked files.');
  }

  if (requireClean) {
    try {
      const changed = findChangedCriticalPaths(gitStatus ?? getGitStatus(rootDir));
      if (changed.length > 0) {
        errors.push(`Publication-critical files have uncommitted changes:\n  - ${changed.join('\n  - ')}`);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Unable to inspect publication completeness.');
    }
  }

  return errors;
}

function printResult(errors, requireClean, releaseProfile) {
  if (errors.length === 0) {
    console.log(
      `Operations preflight passed for ${releaseProfile} profile${requireClean ? ' with a clean publication tree' : ''}.`,
    );
    return;
  }

  console.error('Operations preflight failed:');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exitCode = 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const profileArgument = process.argv.slice(2).find((argument) => argument.startsWith('--profile='));
  const releaseProfile = profileArgument?.slice('--profile='.length) || 'paused';
  const unknownArguments = process.argv
    .slice(2)
    .filter((argument) => argument !== '--require-clean' && !argument.startsWith('--profile='));
  if (unknownArguments.length > 0) {
    printResult([`Unknown argument(s): ${unknownArguments.join(', ')}.`], false, releaseProfile);
  } else {
    const requireClean = process.argv.includes('--require-clean');
    printResult(runPreflight({ requireClean, releaseProfile }), requireClean, releaseProfile);
  }
}
