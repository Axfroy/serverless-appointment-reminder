import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  findTrackedSensitivePaths,
  findChangedCriticalPaths,
  isPublicationCriticalPath,
  runPreflight,
  validateMigrationNames,
  validatePagesRoutes,
  validateQualityWorkflow,
  validateReleaseRunbook,
  validateRestorationRunbook,
  validateSecondaryRunbooks,
  validateSecondaryRunbook,
  validateSecretIgnorePolicy,
  validateWranglerD1Config,
  validateWorkerConfig,
  validateWorkerDeploymentWorkflow,
} from '../../scripts/operations-preflight.mjs';

function validWorkerConfig() {
  return {
    name: 'appointment-reminders-whatsapp-reminders',
    main: 'src/index.ts',
    workers_dev: true,
    preview_urls: false,
    vars: {
      REMINDER_AUTOMATION_ENABLED: 'false',
      REMINDER_RETENTION_ENABLED: 'false',
      WHATSAPP_PROVIDER: 'ycloud',
    },
    triggers: {
      crons: ['0 13 * * *', '*/15 * * * *', '30 12 * * *'],
    },
    queues: {
      producers: [{ binding: 'REMINDER_QUEUE', queue: 'appointment-reminders-whatsapp-reminders' }],
      consumers: [
        {
          queue: 'appointment-reminders-whatsapp-reminders',
          max_batch_size: 1,
          max_batch_timeout: 5,
          max_retries: 0,
          max_concurrency: 1,
          dead_letter_queue: 'appointment-reminders-whatsapp-reminders-dlq',
        },
        {
          queue: 'appointment-reminders-whatsapp-reminders-dlq',
          max_batch_size: 1,
          max_batch_timeout: 5,
          max_retries: 10,
          retry_delay: 300,
          max_concurrency: 1,
        },
      ],
    },
    d1_databases: [
      {
        binding: 'REMINDERS_DB',
        database_name: 'appointment-reminders-whatsapp-reminders-production',
        database_id: '<your-d1-database-id>',
        migrations_dir: 'migrations',
      },
    ],
  };
}

function validReleaseRunbook() {
  return `
    ### Despliegue controlado
    pnpm release:check
    REMINDER_AUTOMATION_ENABLED=false
    REMINDER_RETENTION_ENABLED=false
    Registrar un bookmark de Time Travel
    exportar una copia SQL
    SELECT calendar_event_id, event_start_at, COUNT(*) FROM reminder_messages
    GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1
    npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc
    Estos resultados son bloqueantes
    PRAGMA foreign_key_check
    npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc
    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
    npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN
    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
    ### Activación
    REMINDER_ONLY_PHONE
    restricted_to_test_phone=true
    /admin/turnos/
    invalid_operational_name
    pnpm release:activation
    ## Rollback y limpieza
    REMINDER_AUTOMATION_ENABLED=false
    pnpm release:check
    confirmar \`/health\` con automatización apagada
    reminder_messages
    REMINDER_ONLY_PHONE
    restricted_to_test_phone=true
    pnpm release:activation
  `;
}

function validRestorationRunbook() {
  return `
    ### Restauración por bookmark
    REMINDER_AUTOMATION_ENABLED=false
    REMINDER_RETENTION_ENABLED=false
    eliminar temporalmente los tres Cron Triggers
    no quede una ejecución en vuelo
    Desconectar en YCloud y Meta ambos webhooks productivos
    npx wrangler queues pause-delivery appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
    npx wrangler queues pause-delivery appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
    npx wrangler queues purge appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
    npx wrangler queues purge appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
    npx wrangler d1 time-travel restore reminders --config workers/whatsapp-reminders/wrangler.jsonc
    Reaplicar las migraciones requeridas
    Ejecutar todos los postchecks
    queued_without_payload_hash = 0
    invalid_replies = 0
    PRAGMA foreign_key_check
    Confirmar la identidad de PHONE_HASH_PEPPER
    npx wrangler secret put PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
    npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc
    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health
    Reconciliar nuevamente
    pnpm release:check
    npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc
    restaurar los tres Cron Triggers
    Confirmar los triggers esperados y \`/health\`
    Reconectar los webhooks YCloud y Meta
    restricted_to_test_phone=true
    npx wrangler queues resume-delivery appointment-reminders-whatsapp-reminders --config workers/whatsapp-reminders/wrangler.jsonc
    npx wrangler queues resume-delivery appointment-reminders-whatsapp-reminders-dlq --config workers/whatsapp-reminders/wrangler.jsonc
    ## Checklist antes del tablero
  `;
}

describe('operations publication preflight', () => {
  it('accepts the current fail-closed local contracts', () => {
    assert.deepEqual(runPreflight({ rootDir: resolve('.') }), []);
  });

  it('requires a main-only, validated and environment-scoped Worker deployment workflow', () => {
    const validWorkflow = `
      on:
        push:
          branches:
            - main
      concurrency:
        cancel-in-progress: false
      fetch-depth: 0
      run: node scripts/worker-changes.mjs before after
      run: pnpm release:check
      environment: production-whatsapp
      environment: production-email
      CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
      CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      src/utils/reminder-operational-status.ts
      run: node scripts/worker-deployment.mjs whatsapp-reminders
      run: node scripts/worker-deployment.mjs email-service
    `;

    assert.deepEqual(validateWorkerDeploymentWorkflow(validWorkflow), []);
    const errors = validateWorkerDeploymentWorkflow(`${validWorkflow}\npull_request:`);
    assert.ok(errors.some((error) => error.includes('must not deploy from pull requests')));
    assert.ok(
      validateWorkerDeploymentWorkflow(validWorkflow.replace('run: pnpm release:check', '')).some((error) =>
        error.includes('complete release gate'),
      ),
    );
  });

  it('requires path-aware quality gates with stable required check naming', () => {
    const validWorkflow = `
      on:
        pull_request:
        push:
          branches:
            - main
      fetch-depth: 0
      run: node scripts/quality-changes.mjs before after
      validate:
        name: Validate application and Worker
        needs: changes
      if: needs.changes.outputs.full == 'true'
      run: pnpm test:e2e:site
      run: pnpm test:e2e:admin
      run: pnpm check:reminders-worker
      run: pnpm check:email-worker
    `;

    assert.deepEqual(validateQualityWorkflow(validWorkflow), []);
    assert.ok(
      validateQualityWorkflow(validWorkflow.replace('run: node scripts/quality-changes.mjs before after', '')).some(
        (error) => error.includes('path-aware quality classification'),
      ),
    );
    assert.ok(
      validateQualityWorkflow(`${validWorkflow}\nname: Validate Worker bundle\nrun: pnpm check:worker`).some((error) =>
        error.includes('unconditionally'),
      ),
    );
  });

  it('rejects enabled automation, plaintext secrets, environment overrides, and a retained final Queue payload', () => {
    const config = validWorkerConfig();
    config.vars.REMINDER_AUTOMATION_ENABLED = 'true';
    Object.assign(config.vars, {
      GOOGLE_PRIVATE_KEY: 'must-not-live-here',
      PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN: 'must-not-live-here',
      REMINDER_ONLY_PHONE: '+5491112345678',
      UNREVIEWED_SETTING: 'value',
      YCLOUD_API_KEY: 'must-not-live-here',
    });
    Object.assign(config, { env: { production: { vars: { REMINDER_AUTOMATION_ENABLED: 'true' } } } });
    config.queues.consumers[1].dead_letter_queue = 'appointment-reminders-whatsapp-reminders-quarantine-failures';

    const errors = validateWorkerConfig(config);

    assert.ok(errors.some((error) => error.includes('REMINDER_AUTOMATION_ENABLED')));
    assert.ok(errors.some((error) => error.includes('GOOGLE_PRIVATE_KEY')));
    assert.ok(errors.some((error) => error.includes('PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN')));
    assert.ok(errors.some((error) => error.includes('REMINDER_ONLY_PHONE')));
    assert.ok(errors.some((error) => error.includes('UNREVIEWED_SETTING')));
    assert.ok(errors.some((error) => error.includes('YCLOUD_API_KEY')));
    assert.ok(errors.some((error) => error.includes('Environment-specific')));
    assert.ok(errors.some((error) => error.includes('must not retain failed quarantine payloads')));
  });

  it('accepts only the exact Worker flags for each explicit release profile', () => {
    const activation = validWorkerConfig();
    activation.vars.REMINDER_AUTOMATION_ENABLED = 'true';

    assert.deepEqual(validateWorkerConfig(activation, { releaseProfile: 'activation' }), []);
    assert.ok(
      validateWorkerConfig(activation, { releaseProfile: 'paused' }).some((error) =>
        error.includes('REMINDER_AUTOMATION_ENABLED for paused profile'),
      ),
    );

    const retentionActivation = validWorkerConfig();
    retentionActivation.vars.REMINDER_AUTOMATION_ENABLED = 'true';
    retentionActivation.vars.REMINDER_RETENTION_ENABLED = 'true';

    assert.deepEqual(validateWorkerConfig(retentionActivation, { releaseProfile: 'retention-activation' }), []);
    assert.deepEqual(validateWorkerConfig(retentionActivation, { releaseProfile: 'unknown' }), [
      'Unknown release profile "unknown".',
    ]);
  });

  it('rejects Queue drift and missing migration history', () => {
    const config = validWorkerConfig();
    config.queues.consumers[0].max_retries = 2;

    assert.ok(validateWorkerConfig(config).some((error) => error.includes('max_retries')));
    assert.ok(
      validateMigrationNames([
        '0001_whatsapp_reminders.sql',
        '0002_button_reply_tracking.sql',
        '0004_operational_maintenance_indexes.sql',
      ]).some((error) => error.includes('sequential')),
    );
  });

  it('requires a narrow Pages Functions routing contract for static admin protection', () => {
    assert.deepEqual(
      validatePagesRoutes({
        version: 1,
        include: ['/admin', '/admin/*', '/api/admin', '/api/admin/*', '/api/contact', '/api/intake/*'],
        exclude: [],
      }),
      [],
    );
    assert.ok(
      validatePagesRoutes({
        version: 1,
        include: ['/*'],
        exclude: [],
      }).some((error) => error.includes('include routes must be exactly')),
    );
  });

  it('rejects a rollout runbook that deploys the new Worker before required migrations', () => {
    const invalidRunbook = validReleaseRunbook().replace(
      'npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc\n    Estos resultados son bloqueantes\n    PRAGMA foreign_key_check\n    npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc',
      'npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc\n    npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc\n    Estos resultados son bloqueantes\n    PRAGMA foreign_key_check',
    );

    assert.ok(
      validateReleaseRunbook(invalidRunbook).some((error) =>
        error.includes(
          'must place "PRAGMA foreign_key_check" before "npx wrangler deploy --config workers/whatsapp-reminders/wrangler.jsonc"',
        ),
      ),
    );
  });

  it('rejects a rollout runbook that applies the occurrence guard before checking historical duplicates', () => {
    const invalidRunbook = validReleaseRunbook().replace(
      'GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1\n    npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc',
      'npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote --config workers/whatsapp-reminders/wrangler.jsonc\n    GROUP BY calendar_event_id, event_start_at HAVING COUNT(*) > 1',
    );

    assert.ok(
      validateReleaseRunbook(invalidRunbook).some((error) =>
        error.includes('must place "HAVING COUNT(*) > 1" before "npx wrangler d1 migrations apply"'),
      ),
    );
  });

  it('requires backup, postchecks, bootstrap cleanup, safe rollback, and secret hygiene in the rollout runbook', () => {
    assert.deepEqual(validateReleaseRunbook(validReleaseRunbook()), []);

    const invalidRunbook = validReleaseRunbook()
      .replace('Registrar un bookmark de Time Travel', '')
      .replace('Estos resultados son bloqueantes', '')
      .replace('PRAGMA foreign_key_check', '')
      .replace('npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN', '')
      .replaceAll('pnpm release:activation', '')
      .concat('\n+541100000000\n');
    const errors = validateReleaseRunbook(invalidRunbook);

    assert.ok(errors.some((error) => error.includes('Time Travel bookmark')));
    assert.ok(errors.some((error) => error.includes('blocking postcheck results')));
    assert.ok(errors.some((error) => error.includes('foreign key postcheck')));
    assert.ok(errors.some((error) => error.includes('bootstrap secret removal')));
    assert.ok(errors.some((error) => error.includes('restricted rollback activation gate')));
    assert.ok(errors.some((error) => error.includes('compact E.164 phone numbers')));
  });

  it('requires a second health check after bootstrap cleanup and ordered restricted activation', () => {
    const missingSecondHealth = validReleaseRunbook().replace(
      'npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN\n    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health',
      'npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN',
    );
    assert.ok(
      validateReleaseRunbook(missingSecondHealth).some((error) =>
        error.includes('must verify health again after deleting the bootstrap secret'),
      ),
    );

    const unsafeActivation = validReleaseRunbook().replace(
      '### Activación\n    REMINDER_ONLY_PHONE\n    restricted_to_test_phone=true\n    /admin/turnos/\n    invalid_operational_name\n    pnpm release:activation',
      '### Activación\n    REMINDER_ONLY_PHONE\n    pnpm release:activation\n    restricted_to_test_phone=true\n    /admin/turnos/\n    invalid_operational_name',
    );
    assert.ok(
      validateReleaseRunbook(unsafeActivation).some(
        (error) => error.includes('activation must place') && error.includes('before "pnpm release:activation"'),
      ),
    );

    const missingCalendarPrevalidation = validReleaseRunbook().replace('    /admin/turnos/\n', '');
    assert.ok(
      validateReleaseRunbook(missingCalendarPrevalidation).some((error) =>
        error.includes('missing appointments prevalidation'),
      ),
    );

    const lateCalendarReview = validReleaseRunbook().replace(
      '    invalid_operational_name\n    pnpm release:activation',
      '    pnpm release:activation\n    invalid_operational_name',
    );
    assert.ok(
      validateReleaseRunbook(lateCalendarReview).some((error) =>
        error.includes('must place "invalid_operational_name" before "pnpm release:activation"'),
      ),
    );

    const unsafeRollback = validReleaseRunbook().replace(
      'confirmar `/health` con automatización apagada\n    reminder_messages\n    REMINDER_ONLY_PHONE\n    restricted_to_test_phone=true\n    pnpm release:activation',
      'confirmar `/health` con automatización apagada\n    reminder_messages\n    REMINDER_ONLY_PHONE\n    pnpm release:activation\n    restricted_to_test_phone=true',
    );
    assert.ok(
      validateReleaseRunbook(unsafeRollback).some((error) =>
        error.includes('rollback must place "restricted_to_test_phone=true" before "pnpm release:activation"'),
      ),
    );
  });

  it('requires secondary runbooks to delegate remote migration rollout to the primary runbook', () => {
    assert.deepEqual(validateSecondaryRunbooks(resolve('.')), []);
    assert.deepEqual(
      validateSecondaryRunbook(
        'docs/secondary.md',
        'npx wrangler d1 migrations apply appointment-reminders-whatsapp-reminders-production --remote',
      ),
      [
        'docs/secondary.md must delegate production migration rollout to docs/whatsapp-reminders-runbook.md.',
        'docs/secondary.md must not contain a direct remote migration apply command.',
        'docs/secondary.md must give every Wrangler D1 command the reminders Worker config explicitly.',
      ],
    );
  });

  it('requires every documented Wrangler D1 command to select the reminders Worker config explicitly', () => {
    assert.deepEqual(
      validateWranglerD1Config(
        'docs/runbook.md',
        'npx wrangler d1 execute reminders --remote --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT 1"',
      ),
      [],
    );
    assert.deepEqual(validateWranglerD1Config('docs/runbook.md', 'npx wrangler d1 execute reminders --remote'), [
      'docs/runbook.md must give every Wrangler D1 command the reminders Worker config explicitly.',
    ]);
    assert.deepEqual(
      validateWranglerD1Config(
        'docs/runbook.md',
        'npx wrangler d1 execute reminders --config workers/whatsapp-reminders/wrangler.jsonc --command "SELECT 1"',
      ),
      ['docs/runbook.md must mark every production Wrangler D1 command as remote explicitly.'],
    );
  });

  it('requires a complete ordered restoration that isolates cron, webhooks, and both Queues', () => {
    assert.deepEqual(validateRestorationRunbook('docs/integrity.md', validRestorationRunbook()), []);

    const unsafeRestoration = validRestorationRunbook()
      .replace('npx wrangler queues pause-delivery appointment-reminders-whatsapp-reminders-dlq', '')
      .replace('npx wrangler queues resume-delivery appointment-reminders-whatsapp-reminders-dlq', '')
      .replace('Ejecutar todos los postchecks', '')
      .replace('restaurar los tres Cron Triggers', '')
      .replace('Confirmar los triggers esperados y `/health`', '')
      .replace(
        'npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc\n    Invoke-RestMethod https://appointment-reminders-whatsapp-reminders.example.workers.dev/health',
        'npx wrangler secret delete PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN --config workers/whatsapp-reminders/wrangler.jsonc',
      )
      .replace(
        'eliminar temporalmente los tres Cron Triggers\n    no quede una ejecución en vuelo',
        'no quede una ejecución en vuelo\n    eliminar temporalmente los tres Cron Triggers',
      );
    const errors = validateRestorationRunbook('docs/integrity.md', unsafeRestoration);

    assert.ok(errors.some((error) => error.includes('DLQ pause')));
    assert.ok(errors.some((error) => error.includes('DLQ resume')));
    assert.ok(errors.some((error) => error.includes('complete post-restoration checks')));
    assert.ok(errors.some((error) => error.includes('Cron Trigger restoration')));
    assert.ok(errors.some((error) => error.includes('Cron Trigger and health verification')));
    assert.ok(errors.some((error) => error.includes('must verify health again after deleting the bootstrap secret')));
    assert.ok(
      errors.some((error) =>
        error.includes('must place "eliminar temporalmente los tres" before "no quede una ejecución en vuelo"'),
      ),
    );
  });

  it('rejects a Git ignore policy that could expose local secrets or backups', () => {
    assert.deepEqual(validateSecretIgnorePolicy('.env\nbackups/\n'), [
      '.gitignore must contain ".env*" to protect local secrets and backups.',
      '.gitignore must contain "!.env.example" to protect local secrets and backups.',
      '.gitignore must contain "**/.dev.vars*" to protect local secrets and backups.',
      '.gitignore must contain "**/.wrangler/" to protect local secrets and backups.',
    ]);
  });

  it('detects sensitive local files even when they were force-added to Git', () => {
    assert.deepEqual(
      findTrackedSensitivePaths([
        '.env.example',
        '.env.local',
        'backups/reminders.sql',
        'workers/whatsapp-reminders/.dev.vars.production',
        'workers/whatsapp-reminders/.wrangler/state.json',
        'credentials/service-account.pem',
        'src/index.ts',
      ]),
      [
        '.env.local',
        'backups/reminders.sql',
        'credentials/service-account.pem',
        'workers/whatsapp-reminders/.dev.vars.production',
        'workers/whatsapp-reminders/.wrangler/state.json',
      ],
    );
  });

  it('identifies every changed publication-critical file from null-delimited Git status', () => {
    assert.equal(isPublicationCriticalPath('workers/whatsapp-reminders/src/index.ts'), true);
    assert.equal(isPublicationCriticalPath('playwright.config.ts'), true);
    assert.equal(isPublicationCriticalPath('tsconfig.json'), true);
    assert.equal(isPublicationCriticalPath('notes-local.txt'), false);
    assert.deepEqual(
      findChangedCriticalPaths(
        [
          ' M workers/whatsapp-reminders/src/index.ts',
          '?? workers/whatsapp-reminders/src/jobs/send-reminder.ts',
          '?? notes-local.txt',
          'R  docs/new-runbook.md',
          'docs/old-runbook.md',
          '',
        ].join('\0'),
      ),
      [
        'docs/new-runbook.md',
        'docs/old-runbook.md',
        'workers/whatsapp-reminders/src/index.ts',
        'workers/whatsapp-reminders/src/jobs/send-reminder.ts',
      ],
    );
  });

  it('fails publication completeness when any critical change remains outside HEAD', () => {
    const errors = runPreflight({
      rootDir: resolve('.'),
      requireClean: true,
      gitStatus: [' M workers/whatsapp-reminders/src/index.ts', '?? notes-local.txt', ''].join('\0'),
    });

    assert.equal(errors.length, 1);
    assert.match(errors[0], /Publication-critical files have uncommitted changes/u);
    assert.doesNotMatch(errors[0], /notes-local/u);
  });
});
