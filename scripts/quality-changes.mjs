import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

import { classifyWorkerChanges } from './worker-changes.mjs';

const FULL_VALIDATION_FILES = new Set([
  '.github/workflows/deploy-workers.yml',
  '.github/workflows/quality.yml',
  'eslint.config.mjs',
  'package.json',
  'playwright.config.ts',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/operations-preflight.mjs',
  'scripts/quality-changes.mjs',
  'scripts/worker-changes.mjs',
  'scripts/worker-deployment.mjs',
  'tsconfig.json',
]);

const SITE_FILES = new Set(['astro.config.mjs']);

const ADMIN_PREFIXES = [
  'functions/_',
  'functions/api/admin/',
  'functions/api/intake/',
  'functions/_shared/',
  'migrations/',
  'src/layouts/AdminLayout.astro',
  'src/pages/admin',
  'src/scripts/admin-',
  'src/utils/admin.ts',
  'src/utils/appointments.ts',
  'src/utils/intake.ts',
  'src/utils/reminder-operational-status.ts',
];

const SITE_PREFIXES = ['functions/', 'public/', 'src/'];

function normalizePath(path) {
  return path.replaceAll('\\', '/').replace(/^\.\/+/, '');
}

function startsWithAny(path, prefixes) {
  return prefixes.some((prefix) => path.startsWith(prefix));
}

export function classifyQualityChanges(paths) {
  const normalizedPaths = paths.map(normalizePath).filter(Boolean);
  const workerChanges = classifyWorkerChanges(normalizedPaths);
  let admin = false;
  let full = false;
  let site = false;

  for (const path of normalizedPaths) {
    if (FULL_VALIDATION_FILES.has(path) || path.startsWith('tests/')) {
      full = true;
    }
    if (SITE_FILES.has(path) || startsWithAny(path, SITE_PREFIXES)) {
      site = true;
    }
    if (startsWithAny(path, ADMIN_PREFIXES)) {
      admin = true;
    }
  }

  if (full) {
    return {
      admin: true,
      docs_only: false,
      email: true,
      full: true,
      reminders: true,
      site: true,
      worker: true,
    };
  }

  const worker = workerChanges.email || workerChanges.reminders;
  const docsOnly = normalizedPaths.length > 0 && !admin && !site && !worker;

  return {
    admin,
    docs_only: docsOnly,
    email: workerChanges.email,
    full,
    reminders: workerChanges.reminders,
    site,
    worker,
  };
}

export function parseChangedPaths(output) {
  return output.split('\0').map(normalizePath).filter(Boolean);
}

function gitChangedPaths(before, after) {
  const allZeroBefore = /^0+$/u.test(before);
  const args = allZeroBefore
    ? ['show', '--pretty=', '--name-only', '-z', after]
    : ['diff', '--name-only', '-z', before, after];
  const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true });

  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || 'Unable to inspect changed paths.');
  }

  return parseChangedPaths(result.stdout);
}

function writeGithubOutputs(changes) {
  const lines = Object.entries(changes)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const outputPath = process.env.GITHUB_OUTPUT?.trim();

  if (outputPath) {
    appendFileSync(outputPath, `${lines}\n`, 'utf8');
  } else {
    process.stdout.write(`${lines}\n`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const [before, after] = process.argv.slice(2);
  if (!before || !after) {
    throw new Error('Usage: node scripts/quality-changes.mjs <before-sha> <after-sha>');
  }

  const paths = gitChangedPaths(before, after);
  const changes = classifyQualityChanges(paths);
  process.stdout.write(`Changed paths:\n${paths.map((path) => `- ${path}`).join('\n')}\n`);
  writeGithubOutputs(changes);
}
