import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classifyQualityChanges, parseChangedPaths } from '../../scripts/quality-changes.mjs';

describe('path-aware quality gate classification', () => {
  it('keeps landing-only changes out of Worker checks', () => {
    assert.deepEqual(classifyQualityChanges(['src/data/home.ts', 'src/components/ApproachSection.astro']), {
      admin: false,
      docs_only: false,
      email: false,
      full: false,
      reminders: false,
      site: true,
      worker: false,
    });
  });

  it('runs admin checks without deploying unrelated Workers', () => {
    assert.deepEqual(
      classifyQualityChanges([
        'functions/api/admin/reminders/status.ts',
        'migrations/0001_intake_links.sql',
        'src/pages/admin/turnos.astro',
      ]),
      {
        admin: true,
        docs_only: false,
        email: false,
        full: false,
        reminders: false,
        site: true,
        worker: false,
      },
    );
  });

  it('tracks reminder Worker dependencies outside workers/', () => {
    assert.deepEqual(classifyQualityChanges(['src/utils/reminder-operational-status.ts']), {
      admin: true,
      docs_only: false,
      email: false,
      full: false,
      reminders: true,
      site: true,
      worker: true,
    });
  });

  it('promotes shared toolchain and test changes to full validation', () => {
    for (const path of ['package.json', 'pnpm-lock.yaml', '.github/workflows/quality.yml', 'tests/e2e/smoke.spec.ts']) {
      assert.deepEqual(classifyQualityChanges([path]), {
        admin: true,
        docs_only: false,
        email: true,
        full: true,
        reminders: true,
        site: true,
        worker: true,
      });
    }
  });

  it('keeps docs-only changes on the lightweight contract path', () => {
    assert.deepEqual(classifyQualityChanges(['docs/worker-deployment-pipeline.md', 'README.md']), {
      admin: false,
      docs_only: true,
      email: false,
      full: false,
      reminders: false,
      site: false,
      worker: false,
    });
  });

  it('parses null-delimited paths consistently with git output', () => {
    assert.deepEqual(parseChangedPaths('src\\data\\home.ts\0workers/email-service/src/index.ts\0'), [
      'src/data/home.ts',
      'workers/email-service/src/index.ts',
    ]);
  });
});
