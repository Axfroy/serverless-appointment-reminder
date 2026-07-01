import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

describe('reminder Worker architecture contract', () => {
  it('keeps SQL and runtime logic out of the reminder compatibility barrel', () => {
    const source = readFileSync(resolve('workers/whatsapp-reminders/src/reminders.ts'), 'utf8');

    assert.doesNotMatch(source, /\.prepare\(/);
    assert.doesNotMatch(source, /\.batch\(/);
    assert.doesNotMatch(source, /(?:^|\n)import /);
    assert.doesNotMatch(source, /\bfunction\s/);
    assert.match(source, /export \{ handleFetch \} from ['"]\.\/handlers\/fetch\.ts['"]/);
    assert.match(source, /export \{ scheduleReminderDiscovery \} from ['"]\.\/jobs\/discover-reminders\.ts['"]/);
    assert.match(source, /export \{ sendQueuedReminder \} from ['"]\.\/jobs\/send-reminder\.ts['"]/);
  });

  it('keeps persistence repositories independent from the orchestration module', () => {
    for (const file of ['opt-outs.ts', 'reminder-messages.ts', 'reminder-replies.ts', 'reminder-runs.ts']) {
      const source = readFileSync(resolve('workers/whatsapp-reminders/src/db', file), 'utf8');
      assert.doesNotMatch(source, /from ['"]\.\.\/reminders(?:\.ts)?['"]/);
    }
  });

  it('connects Queue and scheduler directly to their jobs', () => {
    const queue = readFileSync(resolve('workers/whatsapp-reminders/src/operations/queue.ts'), 'utf8');
    const schedule = readFileSync(resolve('workers/whatsapp-reminders/src/operations/schedule.ts'), 'utf8');

    assert.doesNotMatch(queue, /from ['"]\.\.\/reminders(?:\.ts)?['"]/);
    assert.doesNotMatch(schedule, /from ['"]\.\.\/reminders(?:\.ts)?['"]/);
    assert.match(queue, /from ['"]\.\.\/jobs\/send-reminder\.ts['"]/);
    assert.match(schedule, /from ['"]\.\.\/jobs\/discover-reminders\.ts['"]/);
  });

  it('keeps runtime entrypoints independent from the compatibility barrel', () => {
    for (const file of ['index.ts', 'operations/queue.ts', 'operations/schedule.ts']) {
      const source = readFileSync(resolve('workers/whatsapp-reminders/src', file), 'utf8');
      assert.doesNotMatch(source, /from ['"].*\/reminders(?:\.ts)?['"]/);
    }
  });

  it('normalizes provider timestamps through one shared webhook boundary', () => {
    for (const file of ['meta-webhook.ts', 'ycloud-webhook.ts']) {
      const source = readFileSync(resolve('workers/whatsapp-reminders/src/handlers', file), 'utf8');
      assert.match(source, /from ['"]\.\.\/webhooks\/timestamps\.ts['"]/);
    }
  });

  it('keeps phone hash identity initialization exclusive to the health handler', () => {
    const healthHandler = readFileSync(resolve('workers/whatsapp-reminders/src/handlers/fetch.ts'), 'utf8');
    assert.match(healthHandler, /env\.PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN/);
    assert.match(healthHandler, /\bsecureEqualStrings\(/);

    for (const file of ['jobs/discover-reminders.ts', 'operations/appointments.ts', 'webhooks/inbound.ts']) {
      const source = readFileSync(resolve('workers/whatsapp-reminders/src', file), 'utf8');
      assert.doesNotMatch(source, /\ballowInitialize\b/);
      assert.match(source, /\bassertPhoneHashPepperIdentity\b/);
    }
  });

  it('enables structured logs and OpenTelemetry traces in Wrangler', () => {
    const config = readFileSync(resolve('workers/whatsapp-reminders/wrangler.jsonc'), 'utf8');

    assert.match(config, /"observability"\s*:/);
    assert.match(config, /"logs"\s*:\s*\{\s*"enabled"\s*:\s*true/s);
    assert.match(config, /"traces"\s*:\s*\{\s*"enabled"\s*:\s*true/s);
    assert.match(config, /"head_sampling_rate"\s*:\s*1/);
  });
});
