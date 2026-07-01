import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const SHARED_WORKER_PATHS = new Set(['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json']);

const REMINDERS_PATHS = new Set([
  'scripts/operations-preflight.mjs',
  'src/utils/appointments.ts',
  'src/utils/reminder-operational-status.ts',
]);

function normalizePath(path) {
  return path.replaceAll('\\', '/').replace(/^\.\/+/, '');
}

export function classifyWorkerChanges(paths) {
  let email = false;
  let reminders = false;

  for (const input of paths) {
    const path = normalizePath(input);
    if (!path) continue;

    if (SHARED_WORKER_PATHS.has(path)) {
      email = true;
      reminders = true;
    }
    if (path.startsWith('workers/email-service/')) email = true;
    if (path.startsWith('workers/whatsapp-reminders/') || REMINDERS_PATHS.has(path)) reminders = true;
  }

  return { email, reminders };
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
  const lines = [`email=${changes.email}`, `reminders=${changes.reminders}`].join('\n');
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
    throw new Error('Usage: node scripts/worker-changes.mjs <before-sha> <after-sha>');
  }

  const paths = gitChangedPaths(before, after);
  const changes = classifyWorkerChanges(paths);
  process.stdout.write(`Changed paths:\n${paths.map((path) => `- ${path}`).join('\n')}\n`);
  writeGithubOutputs(changes);
}
